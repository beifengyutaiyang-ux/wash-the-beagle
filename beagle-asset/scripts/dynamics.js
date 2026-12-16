// dynamics.js —— 比格犬灵动次级动态：大耳朵物理反馈（水流冲击 / 吹风机吹起飘动 / 轻柔抚摸弹性）
// + 尾巴状态机（常态微垂持续慢摇 / 碰脸叫一声开心上扬数秒后柔顺回垂 / 触发躺下立即归回常规态不冲突）。
//
// 骨骼管线顺序（与 actions / gaze 保持严格 LIFO 快照-还原，绝不逐帧累积）：
//   apply:   mixer -> actions.applyPose -> input -> gaze.update -> dynamics.update
//   restore: dynamics.restorePose -> gaze.restorePose -> actions.restorePose
//
// 实测 beagle.glb 局部骨骼轴向（绑定姿态）：
// - EarL (+X 侧) / EarR (-X 侧)：-sideSign * rz 为向外/向上如蒲扇般掀开，+rx 为向后掠动；
//   EarTipL / EarTipR 共享相同轴向，采用略柔的二阶滞后弹簧呈现软耳尖波浪翻动。
// - Tail1 / Tail2 / Tail3：restPose 默认上翘在背上；-rx 向后向下垂落（分散到 3 节防尾根夹皮），
//   rz 为左右摇摆；wagPhase 随 dt 连续积分，切换慢摇/开心快摇永不跳相。
import * as THREE from 'three';
import { smoothstep } from './grid.js';

// 耳朵中心在绑定姿态本地空间中的参考坐标（与重绑后的大蒲扇耳瓣几何中心对齐，自动区分左/右耳受风受力）
const EAR_CENTERS = {
  L: new THREE.Vector3( 0.26, 0.44, 0.51),
  R: new THREE.Vector3(-0.26, 0.44, 0.51),
};

const EAR_BONES = {
  L: { base: 'EarL', tip: 'EarTipL', sideSign:  1 },
  R: { base: 'EarR', tip: 'EarTipR', sideSign: -1 },
};

const TAIL_BONES = ['Tail1', 'Tail2', 'Tail3'];

export function createDynamics({ state, model }) {
  const _savedQuats = new Map();
  const _euler = new THREE.Euler(0, 0, 0, 'XYZ');
  const _qDelta = new THREE.Quaternion();
  const _qTarget = new THREE.Quaternion();
  const _tmpV = new THREE.Vector3();
  let applied = false;

  // ---------- 耳朵独立二阶弹簧状态（左右耳各自响应水流 / 吹风 / 抚摸） ----------
  function makeEarState() {
    return {
      lift: 0, velLift: 0, targetLift: 0,
      back: 0, velBack: 0, targetBack: 0,
      tipLift: 0, velTipLift: 0,
      tipBack: 0, velTipBack: 0,
      flutterEnv: 0,
      flutterPhase: Math.random() * Math.PI * 2,
      flutterKind: 'none', // 'water' | 'wind' | 'brush' | 'none'
      lastHitAt: -10,
    };
  }
  const ears = { L: makeEarState(), R: makeEarState() };

  // ---------- 尾巴状态机 ----------
  // - 常态（happyAmt=0）：向下微垂 + 柔和持续小幅度摆动
  // - 开心上扬（happyAmt=1）：碰脸叫一声后上扬约 3.2 秒并欢快摆动；高频连续碰脸只顺延上扬时长，不鬼畜重播
  // - 躺下/起身（state.lying || state.gettingUp）：立刻取消上扬回到常规态，并按 (1 - poseBlend) 让权给 actions.js
  let happyUntil = -1;
  let happyAmt = 0;
  let wagPhase = 0;
  let lastLookYaw = 0;

  function reset() {
    happyUntil = -1;
    happyAmt = 0;
    for (const side of ['L', 'R']) {
      const e = ears[side];
      e.lift = e.velLift = e.targetLift = 0;
      e.back = e.velBack = e.targetBack = 0;
      e.tipLift = e.velTipLift = e.tipBack = e.velTipBack = 0;
      e.flutterEnv = 0;
      e.flutterKind = 'none';
      e.lastHitAt = -10;
    }
  }

  // 碰脸叫一声时触发：进入开心上扬态约 3.2 秒（躺下或起身时不触发）
  function triggerHappyTail(now) {
    if (state.lying || state.gettingUp) return;
    happyUntil = Math.max(happyUntil, now + 3.2);
  }

  // 高频持续摸脸/冲脸时平滑续期，让尾巴在开心期间稳稳保持上扬而不反复抽动
  function sustainHappyTail(now) {
    if (state.lying || state.gettingUp) return;
    if (happyAmt > 0.15 || now < happyUntil) {
      happyUntil = Math.max(happyUntil, now + 2.6);
    }
  }

  // 触发躺下时立刻把尾巴切回常规态，避免上扬与侧躺动作冲突
  function cancelHappyTail() {
    happyUntil = -1;
  }

  // 接收水柱 / 吹风机 / 毛巾 / 抚摸命中信息，按命中点与左右耳距离驱动蒲扇大耳动效
  function applyToolImpulse({ now, local, pushDirLocal, step, mode }) {
    if (!local) return;
    const isWind = mode === 'wash' && step === 3;
    const isWater = mode === 'wash' && step === 1;
    const isBrush = mode === 'pet' || (mode === 'wash' && step === 2);
    // 吹风机气流范围比水柱略宽，吹到头侧/颈侧就能把大蒲扇耳朵扇起飘动
    const reach = isWind ? 0.54 : (isWater ? 0.44 : 0.38);

    for (const side of ['L', 'R']) {
      const center = EAR_CENTERS[side];
      const dist = _tmpV.copy(local).distanceTo(center);
      if (dist >= reach) continue;

      const prox = smoothstep(reach, 0.10, dist);
      const e = ears[side];
      const sgn = EAR_BONES[side].sideSign;
      const px = pushDirLocal ? pushDirLocal.x : 0;
      const py = pushDirLocal ? pushDirLocal.y : 0;
      const pz = pushDirLocal ? pushDirLocal.z : 0;

      e.lastHitAt = now;

      if (isWind) {
        // 吹风机热风：像蒲扇遇风一样向外上方灵动掀开并高频柔软翻飞
        const dirOut = THREE.MathUtils.clamp(px * sgn * 0.22 + py * 0.16, -0.06, 0.24);
        e.targetLift = Math.max(e.targetLift, (0.58 + dirOut) * prox);
        e.targetBack = THREE.MathUtils.clamp((0.26 - pz * 0.30) * prox, -0.22, 0.52);
        e.flutterEnv = Math.max(e.flutterEnv, Math.min(1, 0.42 + prox * 0.85));
        e.flutterKind = 'wind';
      } else if (isWater) {
        // 水流冲击：带有湿重弹性的掀开 + 中频水柱拍打抖动，顺水力略向后压
        const dirOut = THREE.MathUtils.clamp(px * sgn * 0.20 + Math.abs(py) * 0.10, -0.04, 0.22);
        e.targetLift = Math.max(e.targetLift, (0.42 + dirOut) * prox);
        e.targetBack = THREE.MathUtils.clamp((0.30 - pz * 0.36) * prox, -0.22, 0.50);
        e.flutterEnv = Math.max(e.flutterEnv, Math.min(1, 0.32 + prox * 0.72));
        e.flutterKind = 'water';
      } else if (isBrush) {
        // 毛巾擦拭 / 抚摸：轻柔顺手势掀起蒲扇大耳朵再柔和弹性回落
        e.targetLift = Math.max(e.targetLift, (0.28 + Math.max(0, px * sgn) * 0.18) * prox);
        e.targetBack = THREE.MathUtils.clamp((-pz * 0.26 + 0.10) * prox, -0.20, 0.34);
        e.flutterEnv = Math.max(e.flutterEnv, prox * 0.28);
        e.flutterKind = 'brush';
      }
    }
  }

  function snapshotBone(bone) {
    if (!_savedQuats.has(bone)) {
      _savedQuats.set(bone, bone.quaternion.clone());
    } else {
      _savedQuats.get(bone).copy(bone.quaternion);
    }
  }

  function stepSpring(pos, vel, target, stiffness, damping, dt) {
    const acc = (target - pos) * stiffness - vel * damping;
    const nextVel = vel + acc * dt;
    const nextPos = pos + nextVel * dt;
    return [nextPos, nextVel];
  }

  function update({ now, dt, poseBlend = 0, lookYaw = 0 }) {
    applied = false;
    if (!model.bones || model.bones.size === 0 || !model.restPose || model.restPose.size === 0) return;

    const safeDt = Math.min(Math.max(dt, 0.001), 0.04);
    const yawVel = THREE.MathUtils.clamp((lookYaw - lastLookYaw) / safeDt, -4, 4);
    lastLookYaw = lookYaw;

    // 1. 更新左右大耳朵的二阶弹簧与风/水颤动
    const earLayerScale = 1 - 0.35 * poseBlend; // 侧躺时冲/吹上方耳仍保留柔和动效且不破坏贴地姿态
    for (const side of ['L', 'R']) {
      const cfg = EAR_BONES[side];
      const e = ears[side];
      const baseBone = model.bones.get(cfg.base);
      const tipBone = model.bones.get(cfg.tip);
      if (!baseBone || !tipBone) continue;

      // 脱离水流/吹风后目标值迅速归零，由二阶阻尼弹簧自然回弹落回脸颊旁
      const activeHit = (now - e.lastHitAt) < 0.11;
      if (!activeHit) {
        const decay = Math.exp(-safeDt * 12);
        e.targetLift *= decay;
        e.targetBack *= decay;
        e.flutterEnv *= Math.exp(-safeDt * (e.flutterKind === 'wind' ? 4.8 : 6.2));
        if (e.flutterEnv < 0.005) {
          e.flutterEnv = 0;
          e.flutterKind = 'none';
        }
      }

      // 平时也带一点活灵活现的微松弛外展 + 呼吸慢扇 + 转头甩耳惯性 + 开心微微扇耳（摆脱死死贴在脑袋上的僵硬感）
      const phaseOff = side === 'L' ? 0 : 0.85;
      const ambientLift = (0.075 + 0.042 * Math.sin(now * 1.85 + phaseOff) + 0.018 * Math.sin(now * 3.1 + phaseOff * 2.0) + 0.055 * happyAmt) * (1 - poseBlend);
      const ambientBack = (0.022 * Math.sin(now * 1.45 + phaseOff + 0.6)) * (1 - poseBlend);
      const headInertia = THREE.MathUtils.clamp(-yawVel * cfg.sideSign * 0.085, -0.14, 0.22) * (1 - poseBlend);

      const isWind = e.flutterKind === 'wind';
      const isWater = e.flutterKind === 'water';
      const stiff = isWind ? 34 : (isWater ? 24 : 26);
      const damp = isWind ? 6.2 : (isWater ? 5.2 : 5.6);

      [e.lift, e.velLift] = stepSpring(e.lift, e.velLift, e.targetLift + ambientLift + Math.max(0, headInertia), stiff, damp, safeDt);
      [e.back, e.velBack] = stepSpring(e.back, e.velBack, e.targetBack + ambientBack + headInertia * 0.65, stiff * 0.9, damp, safeDt);

      // 软耳尖用略软、略滞后的弹簧追随耳根，呈现像蒲扇一样柔和的波浪跟随
      [e.tipLift, e.velTipLift] = stepSpring(e.tipLift, e.velTipLift, e.lift * 0.92, 20, 4.4, safeDt);
      [e.tipBack, e.velTipBack] = stepSpring(e.tipBack, e.velTipBack, e.back * 1.05, 18, 4.4, safeDt);

      // 连续积分颤动相位（吹风高频 ~16Hz 飘飞，水柱中频 ~10Hz 湿重抖动）
      const flutterFreq = isWind ? 102 : (isWater ? 62 : 30);
      e.flutterPhase += safeDt * flutterFreq;

      const f1 = Math.sin(e.flutterPhase);
      const f2 = Math.sin(e.flutterPhase * 1.63 + 1.1);
      const fTip = Math.sin(e.flutterPhase - 0.85);
      const fTip2 = Math.sin(e.flutterPhase * 1.63 + 0.25);

      const baseFlutAmp = isWind ? 0.13 : (isWater ? 0.08 : 0.025);
      const tipFlutAmp = isWind ? 0.26 : (isWater ? 0.16 : 0.055);

      // 外掀 lift 下限约束在 -0.04，确保大蒲扇耳只向外优雅飘起而不穿进脸颊/脑袋里
      const baseLift = THREE.MathUtils.clamp((e.lift + (f1 * 0.72 + f2 * 0.28) * baseFlutAmp * e.flutterEnv) * earLayerScale, -0.04, 0.76);
      const baseBack = THREE.MathUtils.clamp((e.back + f2 * baseFlutAmp * 0.55 * e.flutterEnv) * earLayerScale, -0.28, 0.62);
      const tipLift = THREE.MathUtils.clamp((e.tipLift * 0.52 + (fTip * 0.7 + fTip2 * 0.3) * tipFlutAmp * e.flutterEnv) * earLayerScale, -0.10, 0.68);
      const tipBack = THREE.MathUtils.clamp((e.tipBack * 0.48 + fTip2 * tipFlutAmp * 0.5 * e.flutterEnv) * earLayerScale, -0.28, 0.56);

      if (Math.abs(baseLift) > 0.0005 || Math.abs(baseBack) > 0.0005) {
        snapshotBone(baseBone);
        _euler.set(baseBack, 0, -cfg.sideSign * baseLift);
        _qDelta.setFromEuler(_euler);
        baseBone.quaternion.multiply(_qDelta);
        applied = true;
      }
      if (Math.abs(tipLift) > 0.0005 || Math.abs(tipBack) > 0.0005) {
        snapshotBone(tipBone);
        _euler.set(tipBack, 0, -cfg.sideSign * tipLift);
        _qDelta.setFromEuler(_euler);
        tipBone.quaternion.multiply(_qDelta);
        applied = true;
      }
    }

    // 2. 更新尾巴动态（常态微垂持续慢摇 + 碰脸开心上扬数秒 + 躺下立即回归常规态无冲突）
    const isLyingOrRising = state.lying || state.gettingUp || poseBlend > 0.02;
    if (isLyingOrRising) {
      // 上扬状态下触发躺下：直接取消上扬并迅速切回常规态
      happyUntil = -1;
    }

    const wantHappy = (!isLyingOrRising && now < happyUntil) ? 1 : 0;
    // 上扬轻快利落（speed 6.8），开心结束后柔顺缓缓垂回常规态（speed 2.2），躺下强制清零干脆（speed 11）
    const happySpeed = isLyingOrRising ? 11.0 : (wantHappy > happyAmt ? 6.8 : 2.2);
    happyAmt += (wantHappy - happyAmt) * (1 - Math.exp(-safeDt * happySpeed));
    if (happyAmt < 0.002 && wantHappy === 0) happyAmt = 0;

    // 连续相位积分：常规态轻柔慢摇（3.4 rad/s），开心上扬态欢快快摇（9.6 rad/s），变速零跳变
    const curWagFreq = THREE.MathUtils.lerp(3.4, 9.6, happyAmt);
    wagPhase = (wagPhase + safeDt * curWagFreq) % (Math.PI * 200);

    // 站立非展示时完全接管尾巴；洗完澡仰天长啸展示期间若处于 happyUntil 开心上扬，也同步高举欢快摇尾；
    // 侧躺/起身时随 (1 - poseBlend) 平滑让权给 actions.js
    const showcaseMute = (state.mode === 'photo' || (state.mode === 'showcase' && now >= happyUntil && happyAmt < 0.02)) ? 0 : 1;
    const tailWeight = (1 - poseBlend) * showcaseMute;

    if (tailWeight > 0.001) {
      const h = smoothstep(0, 1, happyAmt);
      // 配合重定位到真正尾根 (y=0.29) 的三段均匀尾骨：
      // - 常规态：从臀部尾根平顺向后下方渐进垂落（Tail1 -85° 出尾根零夹皮 -> Tail2 -38° 顺垂 -> Tail3 -6° 自然延展），
      //   整条尾巴从根部一气呵成自然垂下，彻底消除半腰折断感；
      // - 开心上扬态：碰脸叫一声后流畅高举呈经典比格犬旗杆尾并欢快摇摆，数秒后柔顺垂回常规态。
      const pitch1 = THREE.MathUtils.lerp(-1.64, -0.18, h);
      const pitch2 = THREE.MathUtils.lerp(-0.74,  0.06, h);
      const pitch3 = THREE.MathUtils.lerp(-0.08,  0.10, h);

      // 三节带相位滞后的柔顺波浪摆尾（越往尾尖幅度越大、滞后越柔和）
      const amp1 = THREE.MathUtils.lerp(0.11, 0.22, h);
      const amp2 = THREE.MathUtils.lerp(0.16, 0.28, h);
      const amp3 = THREE.MathUtils.lerp(0.21, 0.34, h);

      const wag1 = Math.sin(wagPhase) * amp1;
      const wag2 = Math.sin(wagPhase - 0.55) * amp2;
      const wag3 = Math.sin(wagPhase - 1.08) * amp3;

      const pitches = [pitch1, pitch2, pitch3];
      const wags = [wag1, wag2, wag3];

      for (let i = 0; i < TAIL_BONES.length; i++) {
        const name = TAIL_BONES[i];
        const bone = model.bones.get(name);
        const rest = model.restPose.get(name);
        if (!bone || !rest) continue;
        snapshotBone(bone);
        _euler.set(pitches[i], 0, wags[i]);
        _qDelta.setFromEuler(_euler);
        _qTarget.copy(rest.quaternion).multiply(_qDelta);
        bone.quaternion.slerp(_qTarget, tailWeight);
        applied = true;
      }
    }
  }

  function restorePose() {
    if (!applied) return;
    for (const [bone, q] of _savedQuats.entries()) {
      bone.quaternion.copy(q);
    }
    applied = false;
  }

  return {
    reset,
    triggerHappyTail,
    sustainHappyTail,
    cancelHappyTail,
    applyToolImpulse,
    update,
    restorePose,
    get happyAmt() { return happyAmt; },
    get earState() {
      return {
        L: { lift: ears.L.lift, back: ears.L.back, flutter: ears.L.flutterEnv, kind: ears.L.flutterKind },
        R: { lift: ears.R.lift, back: ears.R.back, flutter: ears.R.flutterEnv, kind: ears.R.flutterKind },
      };
    },
  };
}

// actions.js —— 行为动作：碰右侧肚皮两阶段侧躺（站立 -> 趴下 -> 侧翻）与三段式发力起身
// （前腿一前一后撑地 -> 前躯发力翻正微抬 -> 后腿蹬伸完全站起）、重量回弹层、动画 finished 收尾。
//
// 骨骼映射（Three.js GLTFLoader 会经 PropertyBinding.sanitizeNodeName 去掉节点名中的 '.'）：
// - root / pelvis：Root（控制整体 Y 高度与绕 rollAxis 侧翻）、Hips / Spine / Chest（躯干微蜷与起身前躯微抬）
// - legs：FrontThigh{L,R} -> FrontShin{L,R} -> FrontPaw{L,R}、
//         RearThigh{L,R}  -> RearShin{L,R}  -> RearPaw{L,R}（四肢折叠、侧躺前腿前后错位防穿模与起身三段发力）
// - neck / head：Neck、Head（趴下与侧躺时自然放低贴近地面）
// - ears：Ear{L,R}、EarTip{L,R}（侧躺时上方耳向贴地一侧微垂、贴地耳顺草坪展平）
// - tail：Tail1、Tail2、Tail3（躺稳后轻柔摇尾）
//
// 每帧在 mixer.update(dt) 之后按“快照当前骨骼姿态 -> 按阶段从 Idle/RestPose 插值叠加 ->
// 渲染后还原快照”执行，不依赖僵硬的 SideLie clip，也不会产生逐帧累积误差。
//
// 接口：
// reactBelly(now) / startGetUp() / resetPose() / update(now)
// applyPose(now, dt) / restorePose() 骨骼姿态插值叠加及渲染后还原
// headLead(now) 起身先抬头量（弧度，传给 gaze.update）
// weightOffset(now) 落稳回弹/站稳回弹的根节点偏移
// handleAnimFinished(e) 注入 model 的 finished 处理
import * as THREE from 'three';
import { smoothstep } from './grid.js';

const LIE_ANIM_CONFIG = {
  // 侧躺阶段时长（秒）
  crouchDuration: 0.5,          // 侧躺第一阶段：站立 -> 趴下
  rollDuration: 0.6,            // 侧躺第二阶段：趴下 -> 侧翻

  // 三段式起身阶段时长（秒）
  standBraceDuration: 0.35,     // 起身阶段一：躯干保持侧躺，两条前腿先后向地面伸展撑住
  standUpperLegDelay: 0.12,     // 起身阶段一内：上方前腿滞后下方前腿摆动落地的延迟
  standRollUpDuration: 0.45,    // 起身阶段二：前躯发力带动躯干翻正至 0°，前半身微微抬高
  standPushUpDuration: 0.40,    // 起身阶段三：后腿展开着地并向后蹬地，全身升回站立姿态

  // 空间参数（如果穿模或翻反了，只改这里）
  proneOffsetY: -0.40,          // 趴下时根节点下降的相对高度（确保肚皮与折叠四肢贴地、不穿模）
  rollAxis: 'z',                // 侧翻旋转轴（通常是 'z' 或 'x'，视模型朝向而定）
  rollAngleDeg: 85,             // 侧翻角度（正负号决定往左翻还是往右翻）

  // 肢体弯曲角度（度）
  legFoldAngle: 65,             // 趴下时四肢向内折叠的角度
  upperLegRelaxAngle: 25,       // 侧躺后，悬在上方那两条腿自然微弯下垂的角度
  headDropAngle: 15,            // 侧躺时头部贴近地面的微调角度

  // 侧躺前腿错位防穿模角度（度）
  lowerFrontTuckAngle: 14,      // 下方贴地前腿向胸口内收错位角（正值=向胸口内收，负值=向前伸直贴地）
  upperFrontForwardOffset: 20,  // 上方悬空前腿相对下方前腿更往前伸的前后错位偏移量（建议 15~25）
  upperFrontLiftOffset: 8       // 上方悬空前腿微抬角度偏移量，避免下垂后与下方前腿空间重叠
};

// 实际骨骼节点映射表（GLTFLoader 加载后节点名中的 '.' 已被去除）
const BONE_MAP = {
  root: 'Root',
  pelvis: 'Hips',
  spine: ['Spine', 'Chest'],
  neck: 'Neck',
  head: 'Head',
  ears: {
    L: { base: 'EarL', tip: 'EarTipL' },
    R: { base: 'EarR', tip: 'EarTipR' },
  },
  legs: {
    L: {
      front: ['FrontThighL', 'FrontShinL', 'FrontPawL'],
      rear: ['RearThighL', 'RearShinL', 'RearPawL'],
    },
    R: {
      front: ['FrontThighR', 'FrontShinR', 'FrontPawR'],
      rear: ['RearThighR', 'RearShinR', 'RearPawR'],
    },
  },
  tail: ['Tail1', 'Tail2', 'Tail3'],
};

const DEG2RAD = Math.PI / 180;

function easeInOut(x) {
  const t = THREE.MathUtils.clamp(x, 0, 1);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) * 0.5;
}

export function createActions({ state, model, now }) {
  // 碰肚子反应：两阶段侧躺露肚皮，12~16 秒后三段式发力起身
  let lieDownAt = -1;
  let lieDuration = 13;
  let lieLandAt = -1;          // 侧翻落稳的时刻（落地回弹起点）
  let standLandAt = -1;        // 起身站稳的时刻（站稳回弹起点）
  let phase = 'idle';          // 'idle' | 'lying' | 'standingUp'
  let phaseStartAt = -1;
  let standFromCrouch = 1;     // 起身起点进度（支持中途打断平滑接续）
  let standFromRoll = 1;
  let curCrouchP = 0;          // 侧躺第一阶段进度 0=站立 ~ 1=趴下
  let curRollP = 0;            // 侧躺第二阶段进度 0=趴下 ~ 1=侧翻

  // 三段式起身阶段进度（0 ~ 1）
  let standStage1P = 0;        // 阶段一整体进度（前腿撑地）
  let standLowerBraceP = 0;    // 阶段一：下方前腿先伸展撑地进度
  let standUpperBraceP = 0;    // 阶段一：上方前腿延迟摆动落地进度
  let standStage2Raw = 0;      // 阶段二原始线性进度（供翻身防穿地弧线用）
  let standRollUpP = 0;        // 阶段二 Ease-In-Out 进度（前躯发力翻正）
  let standStage3Raw = 0;      // 阶段三原始线性进度（供后腿蹬伸脉冲用）
  let standPushUpP = 0;        // 阶段三 Ease-In-Out 进度（后腿蹬地站起）

  let poseBlend = 0;           // 综合混合权重 0=纯Idle ~ 1=躺姿（供诊断读数）
  let poseApplied = false;

  const _savedQuats = new Map();
  const _savedRootPos = new THREE.Vector3();
  let rootPosSaved = false;

  const _euler = new THREE.Euler(0, 0, 0, 'XYZ');
  const _rootEuler = new THREE.Euler(0, 0, 0, 'XYZ');
  const _qDelta = new THREE.Quaternion();
  const _qTarget = new THREE.Quaternion();
  const _poseBuf = {};

  function resetStandProgress() {
    standStage1P = 0;
    standLowerBraceP = 0;
    standUpperBraceP = 0;
    standStage2Raw = 0;
    standRollUpP = 0;
    standStage3Raw = 0;
    standPushUpP = 0;
  }

  function resetPose() {
    lieDownAt = -1;
    lieLandAt = -1;
    standLandAt = -1;
    phase = 'idle';
    phaseStartAt = -1;
    standFromCrouch = 1;
    standFromRoll = 1;
    curCrouchP = 0;
    curRollP = 0;
    resetStandProgress();
    poseBlend = 0;
  }

  let bonesLogged = false;
  function resolveBoneKey(name) {
    if (!model.bones) return null;
    if (model.bones.has(name)) return name;
    const stripped = name.replace(/\./g, '');
    if (model.bones.has(stripped)) return stripped;
    return null;
  }

  function logBoneBindingsOnce() {
    if (bonesLogged || !model.bones || model.bones.size === 0) return;
    bonesLogged = true;
    const allBones = Array.from(model.bones.keys());
    const legBones = {
      frontL: BONE_MAP.legs.L.front.map((n) => model.bones.get(resolveBoneKey(n)) || null),
      frontR: BONE_MAP.legs.R.front.map((n) => model.bones.get(resolveBoneKey(n)) || null),
      rearL:  BONE_MAP.legs.L.rear.map((n) => model.bones.get(resolveBoneKey(n)) || null),
      rearR:  BONE_MAP.legs.R.rear.map((n) => model.bones.get(resolveBoneKey(n)) || null),
    };
    console.info('[LieSide] Skeleton Bone names:', allBones);
    console.info('[LieSide] Leg bones resolved:', legBones);
  }

  function reactBelly(t) {
    if (state.lying || state.gettingUp || state.mode === 'showcase') return;
    if (model.currentAnimName !== 'Idle') return;
    logBoneBindingsOnce();
    state.lying = true;
    state.gettingUp = false;
    lieDownAt = t;
    lieLandAt = -1;
    lieDuration = 12 + Math.random() * 4;
    phase = 'lying';
    phaseStartAt = t;
    resetStandProgress();
  }

  function startGetUp() {
    if (!state.lying) return;
    state.lying = false;
    state.gettingUp = true;
    phase = 'standingUp';
    phaseStartAt = now();
    standFromCrouch = curCrouchP;
    standFromRoll = curRollP;
    resetStandProgress();
  }

  // 起身三段式先抬头量（弧度，负=抬脸）：阶段一前腿撑地时抬头蓄力，阶段二翻正后随阶段三站起平滑归零
  function headLead(t) {
    if (state.gettingUp && phase === 'standingUp' && phaseStartAt >= 0) {
      const liftIn = standFromRoll > 0.05 ? standStage1P : Math.min(1, (t - phaseStartAt) / 0.18);
      const rollHold = 1 - 0.45 * standRollUpP;
      const pushOut = 1 - standPushUpP;
      return -0.20 * standFromRoll * liftIn * rollHold * pushOut;
    }
    return 0;
  }

  // 每帧推进侧躺两阶段 / 起身三阶段进度与自动起身计时（在 mixer.update 之后调用）
  function update(t) {
    if (state.mode === 'showcase') {
      if (state.lying || state.gettingUp || phase !== 'idle') {
        state.lying = false;
        state.gettingUp = false;
        resetPose();
      }
      return;
    }

    const crouchDur = Math.max(0.05, LIE_ANIM_CONFIG.crouchDuration);
    const rollDur = Math.max(0.05, LIE_ANIM_CONFIG.rollDuration);

    if (state.lying && phase === 'lying') {
      const elapsed = Math.max(0, t - phaseStartAt);
      curCrouchP = THREE.MathUtils.clamp(elapsed / crouchDur, 0, 1);
      curRollP = THREE.MathUtils.clamp((elapsed - crouchDur) / rollDur, 0, 1);
      if (lieLandAt < 0 && elapsed >= crouchDur + rollDur) {
        lieLandAt = t;
      }
      if (lieDownAt >= 0 && t - lieDownAt >= lieDuration) {
        startGetUp();
      }
      poseBlend = Math.max(curCrouchP, curRollP);
    } else if (state.gettingUp && phase === 'standingUp') {
      const elapsed = Math.max(0, t - phaseStartAt);
      const cfgBraceDur = Math.max(0.08, LIE_ANIM_CONFIG.standBraceDuration);
      const cfgDelay = THREE.MathUtils.clamp(LIE_ANIM_CONFIG.standUpperLegDelay, 0, Math.max(0, cfgBraceDur - 0.06));
      const cfgRollUpDur = Math.max(0.08, LIE_ANIM_CONFIG.standRollUpDuration);
      const cfgPushUpDur = Math.max(0.08, LIE_ANIM_CONFIG.standPushUpDuration);

      // 若在侧翻半途被打断起身，阶段一/二时长按已侧翻比例平滑缩放；完整侧躺时 standFromRoll=1 即精确配置时长
      const braceDur = cfgBraceDur * standFromRoll;
      const upperDelay = cfgDelay * standFromRoll;
      const rollUpDur = cfgRollUpDur * standFromRoll;
      const pushUpDur = cfgPushUpDur * Math.max(0.25, standFromCrouch);

      // 阶段一：下方前腿先向地面伸展撑住，延迟 standUpperLegDelay 后上方前腿向前下方摆动落地
      if (braceDur > 1e-4) {
        const lowerSpan = Math.max(0.05, braceDur - upperDelay * 0.5);
        const upperSpan = Math.max(0.05, braceDur - upperDelay);
        standLowerBraceP = easeInOut(elapsed / lowerSpan);
        standUpperBraceP = easeInOut((elapsed - upperDelay) / upperSpan);
        standStage1P = easeInOut(elapsed / braceDur);
      } else {
        standLowerBraceP = 1;
        standUpperBraceP = 1;
        standStage1P = 1;
      }

      // 阶段二：前腿撑稳后，前躯发力带动躯干从侧躺角翻正至 0°，前半身微微抬高
      if (rollUpDur > 1e-4) {
        standStage2Raw = THREE.MathUtils.clamp((elapsed - braceDur) / rollUpDur, 0, 1);
        standRollUpP = easeInOut(standStage2Raw);
      } else {
        standStage2Raw = 1;
        standRollUpP = 1;
      }

      // 阶段三：后腿展开着地并向后蹬伸，Root Y 轴升回站立高度，全身回归初始站立姿态
      const tStage3 = elapsed - braceDur - rollUpDur;
      standStage3Raw = THREE.MathUtils.clamp(tStage3 / pushUpDur, 0, 1);
      standPushUpP = easeInOut(standStage3Raw);

      curRollP = standFromRoll * (1 - standRollUpP) * (1 - standPushUpP);
      curCrouchP = standFromCrouch * (1 - standPushUpP);

      const startWeight = Math.max(standFromCrouch, standFromRoll);
      poseBlend = startWeight * (1 - 0.18 * standRollUpP) * (1 - standPushUpP);

      if (elapsed >= braceDur + rollUpDur + pushUpDur) {
        curRollP = 0;
        curCrouchP = 0;
        resetStandProgress();
        poseBlend = 0;
        state.gettingUp = false;
        phase = 'idle';
        phaseStartAt = -1;
        standLandAt = t;
      }
    } else {
      curCrouchP = 0;
      curRollP = 0;
      resetStandProgress();
      poseBlend = 0;
    }
  }

  // 快照当前帧动画骨骼后，从当前 Idle 姿态平滑插值到 restPose * 程序化偏移
  function blendBoneFromRest(name, rx, ry, rz, blendWeight) {
    const key = resolveBoneKey(name);
    const bone = key ? model.bones.get(key) : null;
    const rest = key ? model.restPose.get(key) : null;
    if (!bone || !rest) return;
    if (!_savedQuats.has(bone)) {
      _savedQuats.set(bone, bone.quaternion.clone());
    } else {
      _savedQuats.get(bone).copy(bone.quaternion);
    }
    _euler.set(rx, ry, rz);
    _qDelta.setFromEuler(_euler);
    _qTarget.copy(rest.quaternion).multiply(_qDelta);
    bone.quaternion.slerp(_qTarget, blendWeight);
  }

  // 计算侧躺任意（crouchP, rollP）对应的目标骨骼角与 Root 偏移（供侧躺直接应用，亦作为起身无缝起点）
  function computeLiePoseTargets(crouchP, rollP, t, breathScale, out) {
    const lerp = THREE.MathUtils.lerp;
    const crouchEase = smoothstep(0, 1, crouchP);
    const legCrouch = Math.sin(crouchP * Math.PI * 0.5);
    const rootDrop = Math.pow(crouchEase, 2.2);

    const rollEase = smoothstep(0, 1, rollP);
    const rollRelax = smoothstep(0.35, 1, rollEase);
    const rollArc = Math.sin(rollEase * Math.PI);

    const rollRad = LIE_ANIM_CONFIG.rollAngleDeg * DEG2RAD;
    const rollSign = Math.sign(rollRad) || 1;
    const foldRad = LIE_ANIM_CONFIG.legFoldAngle * DEG2RAD;
    const relaxRad = LIE_ANIM_CONFIG.upperLegRelaxAngle * DEG2RAD;
    const headDropRad = LIE_ANIM_CONFIG.headDropAngle * DEG2RAD;

    // 前腿空间错位角度：下方前腿微向胸口内收（取负则向前伸直贴地），上方前腿更向前伸并微抬高度
    const lowerTuckRad = LIE_ANIM_CONFIG.lowerFrontTuckAngle * DEG2RAD;
    const upperFwdRad = LIE_ANIM_CONFIG.upperFrontForwardOffset * DEG2RAD;
    const upperLiftRad = LIE_ANIM_CONFIG.upperFrontLiftOffset * DEG2RAD;

    const settle = smoothstep(0.65, 1.0, rollEase) * breathScale;
    const br = Math.sin(t * 1.8) * settle;
    const brLag = Math.sin(t * 1.8 - 0.55) * settle;
    const wag = Math.sin(t * 2.9) * settle;

    const sideSettle = -0.06 * smoothstep(0.5, 1, rollEase) + 0.14 * rollArc;
    out.masterWeight = crouchEase;
    out.legWeight = legCrouch;
    out.rootOffsetY = LIE_ANIM_CONFIG.proneOffsetY * rootDrop + sideSettle;
    out.rootRoll = rollRad * rollEase;

    out.pelvisX = 0.02;
    out.pelvisZ = -0.02 * rollSign * rollEase;
    out.spine0X = 0.05;
    out.spine0Z = -0.04 * rollSign * rollEase;
    out.spine1X = 0.06;
    out.spine1Y = 0.04 * rollSign * rollEase;
    out.spine1Z = -0.04 * rollSign * rollEase;

    // 上方悬空前腿：在放松微弯基础上叠加 upperFrontForwardOffset 向前错开，并微抬 upperFrontLiftOffset 防重叠
    out.uFTx = lerp(-1.10 * foldRad, -0.85 * relaxRad - upperFwdRad, rollRelax);
    out.uFTz = rollSign * (0.70 * relaxRad - upperLiftRad) * rollRelax;
    out.uFSx = lerp(2.05 * foldRad, 1.05 * relaxRad, rollRelax) + 0.024 * br;
    out.uFPx = lerp(0.45 * foldRad, 0.80 * relaxRad, rollRelax) + 0.034 * brLag;

    // 下方贴地前腿：按 lowerFrontTuckAngle 略向胸口内收（或负值向前伸直贴地），与上方前腿前后高低错开
    out.lFTx = lerp(-1.10 * foldRad, -0.60 * foldRad + lowerTuckRad, rollRelax);
    out.lFTz = -rollSign * (0.18 * relaxRad * rollRelax + 0.30 * rollArc);
    out.lFSx = lerp(2.05 * foldRad, 1.02 * foldRad + 0.35 * lowerTuckRad, rollRelax) + 0.014 * br;
    out.lFPx = lerp(0.45 * foldRad, 0.60 * relaxRad, rollRelax);

    // 后肢：上方放松微垂，下方顺地面自然微屈
    out.uRTx = lerp(-1.10 * foldRad, -1.00 * relaxRad, rollRelax);
    out.uRTz = rollSign * 0.45 * relaxRad * rollRelax;
    out.uRSx = lerp(2.05 * foldRad, 1.50 * relaxRad, rollRelax) + 0.022 * br;
    out.uRPx = lerp(0.40 * foldRad, -0.35 * relaxRad, rollRelax) + 0.026 * brLag;

    out.lRTx = lerp(-1.10 * foldRad, -0.45 * foldRad, rollRelax);
    out.lRTz = -rollSign * (0.20 * relaxRad * rollRelax + 0.30 * rollArc);
    out.lRSx = lerp(2.05 * foldRad, 0.80 * foldRad, rollRelax);
    out.lRPx = lerp(0.40 * foldRad, -0.25 * relaxRad, rollRelax);

    // 头颈、耳朵与尾巴
    out.headPitch = lerp(0.55 * headDropRad, 0.25 * headDropRad, rollEase);
    out.headSideYaw = -rollSign * 0.55 * headDropRad * rollEase;
    out.headSideRoll = rollSign * 0.45 * headDropRad * rollEase;

    out.uEarBaseX = 0.10 * rollEase;
    out.uEarBaseZ = rollSign * 0.22 * rollEase;
    out.uEarTipX = 0.05 * rollEase;
    out.uEarTipZ = rollSign * 0.14 * rollEase;
    out.lEarBaseX = 0.04 * rollEase;
    out.lEarBaseZ = -rollSign * 0.18 * rollEase;

    out.tail0X = 0.06 * rollEase;
    out.tail0Z = rollSign * 0.08 * rollEase;
    out.tail1Y = 0.06 * wag;
    out.tail1Z = rollSign * 0.11 * wag;
    out.tail2Y = 0.08 * wag;
    out.tail2Z = rollSign * 0.15 * Math.sin(t * 2.9 - 0.45) * settle;
    return out;
  }

  function applyPose(t, _dt) {
    poseApplied = false;
    rootPosSaved = false;
    if (!model.bones || model.bones.size === 0 || !model.restPose || model.restPose.size === 0) return;
    if (poseBlend < 0.0005 && phase === 'idle') return;

    const lerp = THREE.MathUtils.lerp;
    const rollRad = LIE_ANIM_CONFIG.rollAngleDeg * DEG2RAD;
    const rollSign = Math.sign(rollRad) || 1;
    const rollAxis = LIE_ANIM_CONFIG.rollAxis === 'x' || LIE_ANIM_CONFIG.rollAxis === 'y'
      ? LIE_ANIM_CONFIG.rollAxis
      : 'z';
    const foldRad = LIE_ANIM_CONFIG.legFoldAngle * DEG2RAD;
    const headDropRad = LIE_ANIM_CONFIG.headDropAngle * DEG2RAD;

    // +Z 侧滚时 .R（-X）贴地、.L（+X）悬空；若 rollAngleDeg 取负则自动互换
    const upperKey = rollSign >= 0 ? 'L' : 'R';
    const lowerKey = rollSign >= 0 ? 'R' : 'L';
    const upperLegs = BONE_MAP.legs[upperKey];
    const lowerLegs = BONE_MAP.legs[lowerKey];
    const upperEar = BONE_MAP.ears[upperKey];
    const lowerEar = BONE_MAP.ears[lowerKey];

    let masterWeight, legWeight, rootOffsetY, rootRoll;
    let pelvisX, pelvisZ, spine0X, spine0Z, spine1X, spine1Y, spine1Z;
    let uFTx, uFTz, uFSx, uFPx, lFTx, lFTz, lFSx, lFPx;
    let uRTx, uRTz, uRSx, uRPx, lRTx, lRTz, lRSx, lRPx;
    let neckX, neckY, neckZ, headX, headY, headZ;
    let uEarBaseX, uEarBaseZ, uEarTipX, uEarTipZ, lEarBaseX, lEarBaseZ;
    let tail0X, tail0Z, tail1Y, tail1Z, tail2Y, tail2Z;

    if (phase === 'standingUp' && state.gettingUp) {
      // 以进入起身瞬间的躺姿为严格连续起点，呼吸摇尾在阶段一内自然收止
      const base = computeLiePoseTargets(
        standFromCrouch,
        standFromRoll,
        t,
        (1 - standStage1P) * (1 - standRollUpP),
        _poseBuf
      );
      const rf = standFromRoll;
      const pLow1 = standLowerBraceP;
      const pUp1 = standUpperBraceP;
      const s1 = standStage1P;
      const s2 = standRollUpP;
      const s3 = standPushUpP;

      // 阶段三后段（姿态角已趋近 0）再把混合权重平滑交回实时 Idle 动画，避免提前衰减发力角度
      const idleFade = 1 - smoothstep(0.65, 1.0, s3);
      masterWeight = base.masterWeight * idleFade;
      legWeight = base.legWeight * idleFade;
      if (masterWeight < 0.0005 && legWeight < 0.0005) return;

      // Root 高度与滚转：
      // - 阶段一：躯干保持侧躺，仅随下方前腿撑住有细微发力紧绷
      // - 阶段二：绕 rollAxis 从侧躺角平滑翻正回 0°，中段带防刮地弧线，同时躯干微抬配合前躯撑起
      // - 阶段三：后腿蹬地将 Root Y 平滑升回站立高度 0
      const yStage1 = lerp(base.rootOffsetY, base.rootOffsetY + 0.02 * rf, pLow1);
      const rollArc2 = Math.sin(standStage2Raw * Math.PI) * 0.14 * rf;
      const frontPropY = lerp(base.rootOffsetY, 0.60 * LIE_ANIM_CONFIG.proneOffsetY, rf);
      const yStage2 = lerp(yStage1, frontPropY, s2) + rollArc2;
      rootOffsetY = lerp(yStage2, 0, Math.pow(s3, 0.85));

      const rStage1 = lerp(base.rootRoll, base.rootRoll * 0.97, pUp1 * rf);
      rootRoll = lerp(rStage1, 0, s2) * (1 - s3);

      // 骨盆与脊椎：阶段二前半身（Chest/Spine 相对后端 Hips）仰起微抬高度，阶段三随臀部升起回平
      pelvisX = lerp(lerp(base.pelvisX, lerp(base.pelvisX, -0.18, rf), s2), 0, s3);
      pelvisZ = lerp(base.pelvisZ, 0, s2) * (1 - s3);
      spine0X = lerp(lerp(base.spine0X, lerp(base.spine0X, -0.07, rf), s2), 0, s3);
      spine0Z = lerp(base.spine0Z, 0, s2) * (1 - s3);
      spine1X = lerp(lerp(base.spine1X, lerp(base.spine1X, -0.04, rf), s2), 0, s3);
      spine1Y = lerp(base.spine1Y, 0, s2) * (1 - s3);
      spine1Z = lerp(base.spine1Z, 0, s2) * (1 - s3);

      // 前肢三段式发力：
      // - 阶段一：下方前腿先向地面伸展撑住（pLow1），延迟 standUpperLegDelay 后上方前腿向前下方摆动落地（pUp1），呈一前一后支撑
      // - 阶段二：双前腿稳撑地面发力推动躯干翻正，撑起微抬的前胸
      // - 阶段三：随全身站起平滑伸直回正
      const fShinUnfold = Math.pow(s3, 1.25);

      const lFTx1 = lerp(base.lFTx, lerp(base.lFTx, -0.55 * foldRad, rf), pLow1);
      const lFTz1 = lerp(base.lFTz, lerp(base.lFTz, rollSign * 0.03, rf), pLow1);
      const lFSx1 = lerp(base.lFSx, lerp(base.lFSx, 0.80 * foldRad, rf), pLow1);
      const lFPx1 = lerp(base.lFPx, lerp(base.lFPx, -0.16, rf), pLow1);

      lFTx = lerp(lerp(lFTx1, lerp(base.lFTx, -0.52 * foldRad, rf), s2), 0, s3);
      lFTz = lerp(lFTz1, 0, s2) * (1 - s3);
      lFSx = lerp(lerp(lFSx1, lerp(base.lFSx, 0.94 * foldRad, rf), s2), 0, fShinUnfold);
      lFPx = lerp(lerp(lFPx1, lerp(base.lFPx, -0.38 * foldRad, rf), s2), 0, s3);

      const uFTx1 = lerp(base.uFTx, lerp(base.uFTx, -0.84 * foldRad, rf), pUp1);
      const uFTz1 = lerp(base.uFTz, lerp(base.uFTz, rollSign * 0.46, rf), pUp1);
      const uFSx1 = lerp(base.uFSx, lerp(base.uFSx, 0.58 * foldRad, rf), pUp1);
      const uFPx1 = lerp(base.uFPx, lerp(base.uFPx, -0.18, rf), pUp1);

      uFTx = lerp(lerp(uFTx1, lerp(base.uFTx, -0.56 * foldRad, rf), s2), 0, s3);
      uFTz = lerp(uFTz1, 0, s2) * (1 - s3);
      uFSx = lerp(lerp(uFSx1, lerp(base.uFSx, 0.94 * foldRad, rf), s2), 0, fShinUnfold);
      uFPx = lerp(lerp(uFPx1, lerp(base.uFPx, -0.38 * foldRad, rf), s2), 0, s3);

      // 后肢三段式发力：
      // - 阶段一保持侧躺放松；阶段二随骨盆翻正收拢到腹下蓄力；
      // - 阶段三展开接触地面并向后发力蹬地（pushKick 向后蹬伸脉冲），把后躯顶回站立高度
      const pushKick = Math.sin(standStage3Raw * Math.PI) * standFromCrouch;
      const rShinUnfold = Math.pow(s3, 1.35);

      const uRTx2 = lerp(base.uRTx, lerp(base.uRTx, -0.95 * foldRad, rf), s2);
      const uRSx2 = lerp(base.uRSx, lerp(base.uRSx, 1.65 * foldRad, rf), s2);
      const uRPx2 = lerp(base.uRPx, lerp(base.uRPx, -0.62 * foldRad, rf), s2);
      uRTx = lerp(uRTx2, 0, s3) + 0.14 * pushKick;
      uRTz = lerp(base.uRTz, 0, s2) * (1 - s3);
      uRSx = lerp(uRSx2, 0, rShinUnfold);
      uRPx = lerp(uRPx2, 0, s3) + 0.18 * pushKick;

      const lRTx2 = lerp(base.lRTx, lerp(base.lRTx, -0.92 * foldRad, rf), s2);
      const lRSx2 = lerp(base.lRSx, lerp(base.lRSx, 1.62 * foldRad, rf), s2);
      const lRPx2 = lerp(base.lRPx, lerp(base.lRPx, -0.62 * foldRad, rf), s2);
      lRTx = lerp(lRTx2, 0, s3) + 0.14 * pushKick;
      lRTz = lerp(base.lRTz, 0, s2) * (1 - s3);
      lRSx = lerp(lRSx2, 0, rShinUnfold);
      lRPx = lerp(lRPx2, 0, s3) + 0.18 * pushKick;

      // 头颈、耳朵与尾巴随翻正与站起平滑归位
      const sideHeadFade = (1 - 0.22 * s1) * (1 - s2) * (1 - s3);
      const pitchStage2 = lerp(base.headPitch, 0.18 * headDropRad * rf, s2);
      neckX = lerp(pitchStage2, 0, s3);
      neckY = base.headSideYaw * sideHeadFade;
      neckZ = base.headSideRoll * sideHeadFade;
      headX = neckX;
      headY = neckY;
      headZ = neckZ;

      const earFade = (1 - 0.85 * s2) * (1 - s3);
      uEarBaseX = base.uEarBaseX * earFade;
      uEarBaseZ = base.uEarBaseZ * earFade;
      uEarTipX = base.uEarTipX * earFade;
      uEarTipZ = base.uEarTipZ * earFade;
      lEarBaseX = base.lEarBaseX * earFade;
      lEarBaseZ = base.lEarBaseZ * earFade;

      const tailFade = (1 - 0.7 * s2) * (1 - s3);
      tail0X = base.tail0X * tailFade;
      tail0Z = base.tail0Z * tailFade;
      tail1Y = base.tail1Y * tailFade;
      tail1Z = base.tail1Z * tailFade;
      tail2Y = base.tail2Y * tailFade;
      tail2Z = base.tail2Z * tailFade;
    } else {
      const p = computeLiePoseTargets(curCrouchP, curRollP, t, state.lying ? 1 : 0.25, _poseBuf);
      masterWeight = p.masterWeight;
      legWeight = p.legWeight;
      if (masterWeight < 0.0005 && legWeight < 0.0005) return;

      rootOffsetY = p.rootOffsetY;
      rootRoll = p.rootRoll;
      pelvisX = p.pelvisX;
      pelvisZ = p.pelvisZ;
      spine0X = p.spine0X;
      spine0Z = p.spine0Z;
      spine1X = p.spine1X;
      spine1Y = p.spine1Y;
      spine1Z = p.spine1Z;

      uFTx = p.uFTx; uFTz = p.uFTz; uFSx = p.uFSx; uFPx = p.uFPx;
      lFTx = p.lFTx; lFTz = p.lFTz; lFSx = p.lFSx; lFPx = p.lFPx;
      uRTx = p.uRTx; uRTz = p.uRTz; uRSx = p.uRSx; uRPx = p.uRPx;
      lRTx = p.lRTx; lRTz = p.lRTz; lRSx = p.lRSx; lRPx = p.lRPx;

      neckX = p.headPitch; neckY = p.headSideYaw; neckZ = p.headSideRoll;
      headX = p.headPitch; headY = p.headSideYaw; headZ = p.headSideRoll;

      uEarBaseX = p.uEarBaseX; uEarBaseZ = p.uEarBaseZ;
      uEarTipX = p.uEarTipX;   uEarTipZ = p.uEarTipZ;
      lEarBaseX = p.lEarBaseX; lEarBaseZ = p.lEarBaseZ;

      tail0X = p.tail0X; tail0Z = p.tail0Z;
      tail1Y = p.tail1Y; tail1Z = p.tail1Z;
      tail2Y = p.tail2Y; tail2Z = p.tail2Z;
    }

    poseApplied = true;

    // 1. Root 高度与躯干滚转（与实时 Idle Root 位置按 masterWeight 插值衔接，收尾零跳变）
    const rootBone = model.bones.get(BONE_MAP.root);
    const rootRest = model.restPose.get(BONE_MAP.root);
    if (rootBone && rootRest) {
      _savedRootPos.copy(rootBone.position);
      rootPosSaved = true;
      if (!_savedQuats.has(rootBone)) {
        _savedQuats.set(rootBone, rootBone.quaternion.clone());
      } else {
        _savedQuats.get(rootBone).copy(rootBone.quaternion);
      }
      const targetRootY = rootRest.position.y + rootOffsetY;
      rootBone.position.y = lerp(_savedRootPos.y, targetRootY, masterWeight);

      _rootEuler.set(0, 0, 0);
      _rootEuler[rollAxis] = rootRoll;
      _qDelta.setFromEuler(_rootEuler);
      _qTarget.copy(rootRest.quaternion).multiply(_qDelta);
      rootBone.quaternion.slerp(_qTarget, masterWeight);
    }

    // 2. 骨盆与脊椎
    blendBoneFromRest(BONE_MAP.pelvis, pelvisX, 0, pelvisZ, masterWeight);
    blendBoneFromRest(BONE_MAP.spine[0], spine0X, 0, spine0Z, masterWeight);
    blendBoneFromRest(BONE_MAP.spine[1], spine1X, spine1Y, spine1Z, masterWeight);

    // 3. 四肢
    blendBoneFromRest(upperLegs.front[0], uFTx, 0, uFTz, legWeight);
    blendBoneFromRest(upperLegs.front[1], uFSx, 0, 0, legWeight);
    blendBoneFromRest(upperLegs.front[2], uFPx, 0, 0, legWeight);

    blendBoneFromRest(lowerLegs.front[0], lFTx, 0, lFTz, legWeight);
    blendBoneFromRest(lowerLegs.front[1], lFSx, 0, 0, legWeight);
    blendBoneFromRest(lowerLegs.front[2], lFPx, 0, 0, legWeight);

    blendBoneFromRest(upperLegs.rear[0], uRTx, 0, uRTz, legWeight);
    blendBoneFromRest(upperLegs.rear[1], uRSx, 0, 0, legWeight);
    blendBoneFromRest(upperLegs.rear[2], uRPx, 0, 0, legWeight);

    blendBoneFromRest(lowerLegs.rear[0], lRTx, 0, lRTz, legWeight);
    blendBoneFromRest(lowerLegs.rear[1], lRSx, 0, 0, legWeight);
    blendBoneFromRest(lowerLegs.rear[2], lRPx, 0, 0, legWeight);

    // 4. Neck / Head
    blendBoneFromRest(BONE_MAP.neck, neckX, neckY, neckZ, masterWeight);
    blendBoneFromRest(BONE_MAP.head, headX, headY, headZ, masterWeight);

    // 5. Ears
    blendBoneFromRest(upperEar.base, uEarBaseX, 0, uEarBaseZ, masterWeight);
    blendBoneFromRest(upperEar.tip,  uEarTipX,  0, uEarTipZ,  masterWeight);
    blendBoneFromRest(lowerEar.base, lEarBaseX, 0, lEarBaseZ, masterWeight);

    // 6. Tail
    blendBoneFromRest(BONE_MAP.tail[0], tail0X, 0, tail0Z, masterWeight);
    blendBoneFromRest(BONE_MAP.tail[1], 0, tail1Y, tail1Z, masterWeight);
    blendBoneFromRest(BONE_MAP.tail[2], 0, tail2Y, tail2Z, masterWeight);
  }

  function restorePose() {
    if (!poseApplied) return;
    if (rootPosSaved) {
      const rootBone = model.bones && model.bones.get(BONE_MAP.root);
      if (rootBone) rootBone.position.copy(_savedRootPos);
      rootPosSaved = false;
    }
    for (const [bone, q] of _savedQuats.entries()) {
      bone.quaternion.copy(q);
    }
    poseApplied = false;
  }

  // 躺下落稳 / 起身站稳的微弱重量回弹层（叠在世界对齐的 dogGroup 上）
  function weightOffset(t) {
    let settleY = 0, settleRoll = 0;
    if (lieLandAt >= 0) {
      const st = t - lieLandAt;
      if (st < 1.1) {
        const d = Math.exp(-3.4 * st);
        settleY += -0.014 * d * Math.cos(st * 13);
        settleRoll += 0.022 * d * Math.sin(st * 11);
      }
    }
    if (standLandAt >= 0) {
      const st = t - standLandAt;
      if (st < 1.1) {
        const d = Math.exp(-3.6 * st);
        settleY += 0.012 * d * Math.cos(st * 15);
        settleRoll += 0.016 * d * Math.sin(st * 12);
      }
    }
    return { dip: 0, y: settleY, rotX: 0, rotZ: settleRoll };
  }

  // 动画 finished 的业务处理（model 通过 setAnimFinishedHandler 注入）：
  // 庆祝队列推进；叫/跳播完回 Idle。
  function handleAnimFinished(e) {
    if (model.celebrateQueue.length) {
      model.playAnim(model.celebrateQueue.shift(), 0.25);
    } else if (e.action === model.animActions.Bark || e.action === model.animActions.HappyJump) {
      if (state.mode !== 'showcase') model.playAnim('Idle', 0.4);
    }
  }

  return {
    reactBelly, startGetUp, resetPose, update, applyPose, restorePose,
    headLead, weightOffset, handleAnimFinished,
    get poseBlend() { return poseBlend; },
  };
}

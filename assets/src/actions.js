// actions.js —— 行为动作：碰右侧肚皮侧躺露肚皮、十几秒后起身、
// 躺下/起身变速、四肢/脚腕/脊椎程序化自然微弯层、重量层、动画 finished 收尾。
//
// 原 SideLie clip 里只有 Root 整段绕 Z 侧滚 70°，躺稳时上方大腿/后腿转角是 0°、
// 四只脚腕几乎僵直（4°~8°），单靠变速曲线改不掉“直挺挺四条棍倒下去”的观感。
// 这里在变速之外新增一层非破坏性的程序化关节姿态（applyPose / restorePose）：
//   1) 躺下折叠段：前肢先屈肘折腕、胸椎略先于骨盆扭转入弯，消除“木板侧翻”；
//   2) 躺稳保持段：上方前爪自然垂落软折腕、上下前腿前后错开；上方后腿屈髋屈膝
//      并微微外展敞开肚皮、下方后腿贴草坪自然微曲；上耳随重力垂落，尾巴慢摇，
//      四肢末梢随呼吸轻微起伏；
//   3) 起身撑起段：抬头同时前肢收拢撑地、脊椎解扭平滑融回 Idle。
// 和 gaze.js 同一套“快照纯动画四元数 -> 本帧叠加 -> 渲染后还原”机制，绝不逐帧累积。
//
// 接口：
// reactBelly(now) / startGetUp() / resetPose() / update(now)
// applyPose(now, dt) / restorePose() 四肢与脊椎微弯叠加及渲染后还原
// headLead(now) 起身第一阶段抬头量（弧度，传给 gaze.update）
// weightOffset(now) 躺下沉身/落稳回弹/站稳回弹的根节点偏移
// handleAnimFinished(e) 注入 model 的 finished 处理
import * as THREE from 'three';
import { smoothstep } from './grid.js';

export function createActions({ state, model, now}) {
  // 碰肚子反应：配合地侧躺露肚皮，十几秒后自己起身
  let lieDownAt = -1;
  let lieDuration = 13;
  let lieLandAt = -1;          // 身体倒稳的时刻（落地回弹的起点）
  let standLandAt = -1;        // 起身站稳的时刻（站稳回弹的起点）
  let getUpHeadLeadUntil = -1; // 起身第一阶段（先抬头）的截止时刻
  let poseBlend = 0;           // 0=纯原动画 ~ 1=完整躺姿肢体自然弯曲（跨切回 Idle 时平滑衰减防跳变）
  let foldWave = 0;            // 躺下中途前肢先折/胸椎先导的过渡波 0->1->0
  let pushWave = 0;            // 起身中途前肢撑地的过渡波 0->1->0
  let poseApplied = false;
  const _savedQuats = new Map();
  const _euler = new THREE.Euler(0, 0, 0, 'XYZ');
  const _qDelta = new THREE.Quaternion();

  function resetPose() {
    lieDownAt = -1;
    lieLandAt = -1;
    standLandAt = -1;
    getUpHeadLeadUntil = -1;
    getUpAt = -1;
    poseBlend = 0;
    foldWave = 0;
    pushWave = 0;
  }
  function reactBelly(now) {
    if (state.lying || state.gettingUp || state.mode === 'showcase') return;
    if (model.currentAnimName !== 'Idle') return;
    state.lying = true;
    lieDownAt = now;
    lieLandAt = -1;
    lieDuration = 12 + Math.random() * 4;
    // 交叉淡入压到 0.16 秒：旧的 0.35 秒里 Idle 和 SideLie 各占一半
    // 权重互相拖拽，起势被抹成慢吞吞的“滑倒”，是生硬 + 慢的一大来源
    model.playAnim('SideLie', 0.16);
    const a = model.animActions.SideLie;
    if (a) {
      // 跳过 clip 开头约 0.55 秒的静止段：那段骨骼完全不动，
      // 播出来就是“干站着发呆然后突然开始倒”，是生硬感的第一来源。
      // 真狗躺下是先沉身折前肢、重心前移，再顺势侧倒（慢-快-慢，
      // 且整体约 1 秒落稳，见渲染循环里的变速曲线）。
      a.time = 0.55;
      a.timeScale = 1;
      a.paused = false;
    }
  }
  let getUpAt = -1;
  function startGetUp() {
    if (!state.lying) return;
    state.lying = false;
    state.gettingUp = true;
    getUpAt = now();
    // 起身分两个阶段（参考真狗起身顺序：先抬头 → 滚回胸卧 → 前腿撑起 → 后腿跟上）：
    // 第一阶段约 0.22 秒只抬头，身体冻结在躺姿（抬头量由渲染循环的 headLead 给出）；
    // 之后才倒放 clip 让身体起来，倒放全程变速（见渲染循环）。
    getUpHeadLeadUntil = getUpAt + 0.22;
    const a = model.animActions.SideLie;
    if (a) {
      // 把时间直接拨回“刚滚满”的 2.25 秒：clip 的 2.25~3.0 是躺稳
      // 的静止保持段，从 3.0 倒放要先空转 0.75 秒什么都不动，
      // 是起身显得又慢又僵的一大来源，整段跳过
      a.time = 2.25;
      a.paused = true; // 抬头阶段先冻结，倒放在 startGetUp 的第二阶段才启动
      a.timeScale = 1;
    } else {
      model.playAnim('Idle', 0.6);
      state.gettingUp = false;
      getUpHeadLeadUntil = -1;
    }
  }

  // 起身第一阶段的抬头：负俯仰 = 把脸从地面抬起来，0.22 秒内平滑到位。
  // 只算量不写骨骼，gaze.update 把它和目光角一起走世界空间通道叠加。
  function headLead(t) {
    if (state.gettingUp && getUpHeadLeadUntil > 0) {
      const hp = 1 - Math.max(0, getUpHeadLeadUntil - t) / 0.22;
      return -0.22 * Math.sin(Math.min(1, Math.max(0, hp)) * Math.PI * 0.5);
    }
    return 0;
  }

  // 每帧推进：躺下变速、躺下计时、起身两阶段（main 在 mixer 之后调用）
  function update(t) {
    // ---- 躺下变速：慢-快-慢（沉身慢、顺势倒下快、落稳前慢），并标记落稳时刻 ----
    // 【2026-12-11 提速打磨】实测 clip 本身的 Root 侧滚角几乎是匀速的
    // （0.5~2.1 秒每 0.25 秒约转 11°，机械感就来自这条直线），且旧变速
    // 只有 0.78~1.28 倍、平均约 1.0 倍，全程约 1.6 秒，又慢又匀。
    // 真狗翻肚皮是：约 0.25 秒沉身蓄势 → 重力带着约 0.4 秒加速侧倒 →
    // 落地约 0.3 秒减速回弹，全程约 1 秒。现在把变速拉大到
    // 0.95~2.1 倍（平均约 1.68 倍）：有效段约 0.95 秒走完，
    // 时间弯曲也更明显，匀速直线被弯成沉-倒-稳的节奏。
    if (state.lying && model.currentAnimName === 'SideLie') {
      const a = model.animActions.SideLie;
      if (a && !a.paused) {
        // 有效动作段是 clip 的 0.55s（沉身）→ 2.15s（滚满 70°），按这段算进度
        const p = THREE.MathUtils.clamp((a.time - 0.55) / 1.6, 0, 1);
        a.timeScale = 0.95 + 1.15 * Math.sin(Math.PI * p);
        if (lieLandAt < 0 && a.time >= 2.1) lieLandAt = t;
      }
    }
    // ---- 躺下计时：十几秒后自己起身 ----
    if (state.lying && lieDownAt >= 0 && t - lieDownAt >= lieDuration) startGetUp();
    if (state.gettingUp) {
      const a = model.animActions.SideLie;
      // 第一阶段（只抬头）结束，才解冻倒放让身体起来
      if (a && getUpHeadLeadUntil > 0 && t >= getUpHeadLeadUntil) {
        getUpHeadLeadUntil = -1;
        a.paused = false;
        a.timeScale = -1;
      }
      // 倒放变速：匀速倒放最像“录像倒带”。改成起步慢（滚回胸卧、撑前腿）、
      // 中段快、末段慢（后腿收稳、站住），重量感才出来；
      // 整体倍率从旧的 0.6~1.15 提到 1.3~2.0——真狗起身是“弹”起来的，
      // 旧倍率要两秒多才站好，慢得不像活物
      if (a && !a.paused) {
        const dur = a.getClip().duration;
        const p = dur > 0 ? THREE.MathUtils.clamp(a.time / dur, 0, 1) : 0;
        a.timeScale = -(1.3 + 0.7 * Math.sin(Math.PI * p));
      }
      // 倒放回到 0.6 秒就可以收尾：clip 的 0~0.55 秒是静止段，
      // 倒放穿过它又是约 0.3 秒的空转；到 0.6 时身体已经站直，
      // 直接交叉淡入 Idle 站稳。或超时兜底（倒放没跑起来时强制站起）
      if (!a || (getUpHeadLeadUntil < 0 && a && a.time <= 0.6) || (getUpAt >= 0 && t - getUpAt > 3.2)) {
        if (a) { a.timeScale = 1; a.paused = false; }
        state.gettingUp = false;
        getUpAt = -1;
        getUpHeadLeadUntil = -1;
        standLandAt = t;
        model.playAnim('Idle', 0.35);
      }
    }
  }

  // 程序化躺姿肢体微弯叠加（在 mixer.update 之后、input 射线与 gaze 之前调用）：
  // 轴向经 beagle.glb IBM^-1 实测标定：
  // - 四肢局部 +X 严格朝狗身右侧：-X 向前摆腿（屈髋/前伸）、+X 向后折（屈膝/折前腕）；
  // - 四肢局部 +Z 朝后方（-Z）：在 SideLie（Root 绕 +Z 滚 +70°，.L 在上方悬空、.R 在下方贴草）下，
  //   .L 腿 +Z 旋转顺重力微垂、-Z 旋转向上外展敞开肚皮；.R 腿小幅 -Z 贴稳草面不穿地；
  // - Spine/Chest 局部 +X 向腹侧微蜷、+Y 为脊椎轴向扭转（躺下/起身时胸肩先导骨盆）。
  function addBoneEuler(name, rx, ry, rz) {
    const bone = model.bones && model.bones.get(name);
    if (!bone) return;
    let saved = _savedQuats.get(bone);
    if (!saved) {
      saved = new THREE.Quaternion();
      _savedQuats.set(bone, saved);
    }
    saved.copy(bone.quaternion);
    _euler.set(rx, ry, rz);
    _qDelta.setFromEuler(_euler);
    bone.quaternion.multiply(_qDelta);
  }

  function applyPose(t, dt) {
    poseApplied = false;
    if (!model.bones || model.bones.size === 0) return;

    const a = model.animActions.SideLie;
    let targetBlend = 0;
    foldWave = 0;
    pushWave = 0;

    if (state.lying && model.currentAnimName === 'SideLie' && a) {
      const clipP = THREE.MathUtils.clamp((a.time - 0.55) / 1.60, 0, 1);
      // 前肢比身体更早进入弯曲，躺倒过程有“先屈腿再顺势侧卧”的层次
      targetBlend = smoothstep(0.0, 0.92, clipP);
      foldWave = Math.sin(Math.pow(clipP, 0.72) * Math.PI);
    } else if (state.gettingUp && a) {
      const clipP = THREE.MathUtils.clamp((a.time - 0.60) / 1.65, 0, 1);
      targetBlend = smoothstep(0.0, 0.95, clipP);
      pushWave = Math.sin(clipP * Math.PI);
    }

    const rate = targetBlend > poseBlend ? 12 : 9;
    poseBlend += (targetBlend - poseBlend) * (1 - Math.exp(-dt * rate));
    if (poseBlend < 0.001 && foldWave < 0.001 && pushWave < 0.001) {
      poseBlend = 0;
      return;
    }

    poseApplied = true;
    const w = poseBlend;
    const fw = foldWave;
    const pw = pushWave;
    // 躺稳后的呼吸微动与悠闲慢摇尾巴（只在躺稳占比高时浮现）
    const settle = smoothstep(0.65, 1.0, w) * (state.lying ? 1 : 0.3);
    const br = Math.sin(t * 1.8) * settle;
    const brLag = Math.sin(t * 1.8 - 0.55) * settle;
    const wag = Math.sin(t * 2.9) * settle;

    // 1. 脊椎与胸腔：微微向腹侧蜷拢（+X），躺下/起身瞬间胸肩先于臀部扭转（+Y），消除整块板翻身感
    addBoneEuler('Spine', 0.055 * w + 0.04 * fw, 0.075 * fw - 0.05 * pw, -0.035 * w);
    addBoneEuler('Chest', 0.065 * w + 0.05 * fw, 0.03 * w + 0.11 * fw - 0.08 * pw, -0.035 * w);

    // 2. 上方悬空耳朵（Ear.L）：顺重力自然垂贴脸侧
    addBoneEuler('Ear.L', 0.11 * w, 0, 0.15 * w);

    // 3. 上方前腿（.L，悬空侧）：大臂轻前收并顺重力微垂（+Z），小臂微弯，脚腕软软垂折（狗狗躺着最标志性的软爪）
    addBoneEuler('FrontThigh.L', -0.22 * w - 0.18 * fw - 0.12 * pw, 0, 0.14 * w);
    addBoneEuler('FrontShin.L',   0.18 * w + 0.24 * fw + 0.20 * pw + 0.026 * br, 0, 0);
    addBoneEuler('FrontPaw.L',    0.44 * w + 0.22 * fw + 0.038 * brLag, 0, 0);

    // 4. 下方前腿（.R，贴草侧）：比上方前腿多往前伸一点形成自然前后错位，微抬 -Z 贴稳草面不穿地，脚腕放松微曲
    addBoneEuler('FrontThigh.R', -0.34 * w - 0.20 * fw - 0.16 * pw, 0, -0.08 * w);
    addBoneEuler('FrontShin.R',   0.20 * w + 0.22 * fw + 0.22 * pw + 0.015 * br, 0, 0);
    addBoneEuler('FrontPaw.R',    0.30 * w + 0.15 * fw, 0, 0);

    // 5. 上方后腿（.L，悬空露肚皮侧）：屈髋前收（-X）+ 向上微外展（-Z）自然敞开肚皮，膝盖向后弯折（+X）纠掉原动画的僵直反弓
    addBoneEuler('RearThigh.L',  -0.34 * w - 0.12 * fw, 0, -0.19 * w);
    addBoneEuler('RearShin.L',    0.52 * w + 0.16 * fw + 0.12 * pw + 0.024 * br, 0, 0);
    addBoneEuler('RearPaw.L',    -0.22 * w + 0.028 * brLag, 0, 0);

    // 6. 下方后腿（.R，贴草侧）：与上方后腿错开角度、轻度屈膝放松贴草
    addBoneEuler('RearThigh.R',  -0.14 * w - 0.08 * fw, 0, -0.07 * w);
    addBoneEuler('RearShin.R',    0.28 * w + 0.12 * fw, 0, 0);
    addBoneEuler('RearPaw.R',    -0.13 * w, 0, 0);

    // 7. 尾巴：躺着享受洗澡/摸肚皮时悠闲慢摇
    addBoneEuler('Tail2', 0, 0.06 * wag, 0.11 * wag);
    addBoneEuler('Tail3', 0, 0.08 * wag, 0.15 * Math.sin(t * 2.9 - 0.45) * settle);
  }

  function restorePose() {
    if (!poseApplied) return;
    for (const [bone, q] of _savedQuats.entries()) {
      bone.quaternion.copy(q);
    }
    poseApplied = false;
  }

  // 躺下 / 起身的重量层（叠在 dogGroup 上，是世界对齐的根节点，不存在骨骼轴漂移）：
  // clip 本身只有 Root 绕 Z 的整段侧滚，身体像一整块板倒下去，没有重心转移。
  // 这里补三件 clip 里没有的事：躺下开始先沉身压低（前肢先折、重心前移的观感）、
  // 身体落稳时一次衰减回弹、起身站稳时一次衰减回弹。幅度都压得很小，只卖重量不抢戏。
  // 返回 {dip, y, rotX, rotZ}，main 和呼吸起伏合成后写 dogGroup。
  function weightOffset(t) {
    let lieDip = 0, settleY = 0, settleRoll = 0;
    if (state.lying && lieDownAt >= 0) {
      const lt = t - lieDownAt;
      // 沉身时长跟着躺下提速从 0.8 秒收紧到 0.55 秒，和 clip 的沉身段对齐
      if (lt < 0.55) lieDip = Math.sin(Math.min(1, lt / 0.55) * Math.PI);
    }
    if (lieLandAt >= 0) {
      const st = t - lieLandAt;
      if (st < 1.2) {
        const d = Math.exp(-3.2 * st);
        settleY += -0.016 * d * Math.cos(st * 13);
        settleRoll += 0.026 * d * Math.sin(st * 11);
      }
    }
    if (standLandAt >= 0) {
      const st = t - standLandAt;
      if (st < 1.2) {
        const d = Math.exp(-3.4 * st);
        settleY += 0.013 * d * Math.cos(st * 15);
        settleRoll += 0.018 * d * Math.sin(st * 12);
      }
    }
    return { dip: lieDip, y: -lieDip * 0.03 + settleY, rotX: -lieDip * 0.03, rotZ: settleRoll};
  }

  // 动画 finished 的业务处理（model 通过 setAnimFinishedHandler 注入）：
  // 起身倒放播完回站立；庆祝队列推进；叫/跳播完回 Idle。
  function handleAnimFinished(e) {
    // 起身（SideLie 倒放）播完：恢复正放速度，回站立
    if (e.action === model.animActions.SideLie && e.action.timeScale < 0) {
      e.action.timeScale = 1;
      state.gettingUp = false;
      getUpHeadLeadUntil = -1;
      standLandAt = now();
      model.playAnim('Idle', 0.35);
      return;
    }
    if (model.celebrateQueue.length) {
      model.playAnim(model.celebrateQueue.shift(), 0.25);
    } else if (e.action === model.animActions.Bark || e.action === model.animActions.HappyJump) {
      if (state.mode!== 'showcase') model.playAnim('Idle', 0.4);
    }
  }

  return {
    reactBelly, startGetUp, resetPose, update, applyPose, restorePose,
    headLead, weightOffset, handleAnimFinished,
    get poseBlend() { return poseBlend; },
  };
}

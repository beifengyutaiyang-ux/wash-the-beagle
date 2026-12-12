// actions.js —— 行为动作：碰右侧肚皮两阶段侧躺（站立 -> 趴下 -> 侧翻）与两阶段起身、
// 重量回弹层、动画 finished 收尾。
//
// 骨骼映射（Three.js GLTFLoader 会经 PropertyBinding.sanitizeNodeName 去掉节点名中的 '.'）：
// - root / pelvis：Root（控制整体 Y 高度与绕 rollAxis 侧翻）、Hips / Spine / Chest（躯干微蜷）
// - legs：FrontThigh{L,R} -> FrontShin{L,R} -> FrontPaw{L,R}、
//         RearThigh{L,R}  -> RearShin{L,R}  -> RearPaw{L,R}（四肢弯曲折叠与悬空腿微弯下垂）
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
  // 阶段时长（秒）
  crouchDuration: 0.5,    // 第一阶段：站立 -> 趴下
  rollDuration: 0.6,      // 第二阶段：趴下 -> 侧翻
  
  // 空间参数（如果穿模或翻反了，只改这里）
  proneOffsetY: -0.40,    // 趴下时根节点下降的相对高度（确保肚皮与折叠四肢贴地、不穿模）
  rollAxis: 'z',          // 侧翻旋转轴（通常是 'z' 或 'x'，视模型朝向而定）
  rollAngleDeg: 85,       // 侧翻角度（正负号决定往左翻还是往右翻）
  
  // 肢体弯曲角度（度）
  legFoldAngle: 65,       // 趴下时四肢向内折叠的角度
  upperLegRelaxAngle: 25, // 侧躺后，悬在上方那两条腿自然微弯下垂的角度
  headDropAngle: 15       // 侧躺时头部贴近地面的微调角度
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

export function createActions({ state, model, now }) {
  // 碰肚子反应：两阶段侧躺露肚皮，12~16 秒后两阶段起身
  let lieDownAt = -1;
  let lieDuration = 13;
  let lieLandAt = -1;          // 侧翻落稳的时刻（落地回弹起点）
  let standLandAt = -1;        // 起身站稳的时刻（站稳回弹起点）
  let phase = 'idle';          // 'idle' | 'lying' | 'standingUp'
  let phaseStartAt = -1;
  let standFromCrouch = 1;     // 起身起点进度（支持中途打断平滑接续）
  let standFromRoll = 1;
  let curCrouchP = 0;          // 第一阶段进度 0=站立 ~ 1=趴下
  let curRollP = 0;            // 第二阶段进度 0=趴下 ~ 1=侧翻
  let poseBlend = 0;           // 综合混合权重 0=纯Idle ~ 1=躺姿（供诊断读数）
  let poseApplied = false;

  const _savedQuats = new Map();
  const _savedRootPos = new THREE.Vector3();
  let rootPosSaved = false;

  const _euler = new THREE.Euler(0, 0, 0, 'XYZ');
  const _rootEuler = new THREE.Euler(0, 0, 0, 'XYZ');
  const _qDelta = new THREE.Quaternion();
  const _qTarget = new THREE.Quaternion();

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
  }

  function startGetUp() {
    if (!state.lying) return;
    state.lying = false;
    state.gettingUp = true;
    phase = 'standingUp';
    phaseStartAt = now();
    standFromCrouch = curCrouchP;
    standFromRoll = curRollP;
  }

  // 起身先抬头量（弧度，负=抬脸）：在 StandUp 滚回趴下段平滑抬起再随滚回融出，不硬切
  function headLead(t) {
    if (state.gettingUp && phase === 'standingUp' && phaseStartAt >= 0) {
      const elapsed = Math.max(0, t - phaseStartAt);
      const liftIn = Math.sin(Math.min(1, elapsed / 0.22) * Math.PI * 0.5);
      return -0.22 * liftIn * curRollP;
    }
    return 0;
  }

  // 每帧推进两阶段进度与自动起身计时（在 mixer.update 之后调用）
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
    } else if (state.gettingUp && phase === 'standingUp') {
      const elapsed = Math.max(0, t - phaseStartAt);
      const rollOutDur = rollDur * Math.max(0.15, standFromRoll);
      const crouchOutDur = crouchDur * Math.max(0.15, standFromCrouch);
      if (elapsed < rollOutDur) {
        curRollP = standFromRoll * (1 - THREE.MathUtils.clamp(elapsed / rollOutDur, 0, 1));
        curCrouchP = standFromCrouch;
      } else {
        curRollP = 0;
        const crouchElapsed = elapsed - rollOutDur;
        curCrouchP = standFromCrouch * (1 - THREE.MathUtils.clamp(crouchElapsed / crouchOutDur, 0, 1));
      }
      if (elapsed >= rollOutDur + crouchOutDur) {
        curRollP = 0;
        curCrouchP = 0;
        state.gettingUp = false;
        phase = 'idle';
        phaseStartAt = -1;
        standLandAt = t;
      }
    } else {
      curCrouchP = 0;
      curRollP = 0;
    }

    poseBlend = Math.max(curCrouchP, curRollP);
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

  function applyPose(t, _dt) {
    poseApplied = false;
    rootPosSaved = false;
    if (!model.bones || model.bones.size === 0 || !model.restPose || model.restPose.size === 0) return;
    if (poseBlend < 0.0005) return;

    poseApplied = true;
    const lerp = THREE.MathUtils.lerp;

    // 阶段缓动曲线：
    // - 趴下段四肢先启动折叠（sin ease-out），根节点随后沉身（pow ease-in），确保腿先弯、身体再降
    // - 侧翻段后半程再放松舒展贴地腿与悬空腿，避免翻身半途脚爪扫穿草坪
    const crouchEase = smoothstep(0, 1, curCrouchP);
    const legCrouch = Math.sin(curCrouchP * Math.PI * 0.5);
    const rootDrop = Math.pow(crouchEase, 2.2);

    const rollEase = smoothstep(0, 1, curRollP);
    const rollRelax = smoothstep(0.35, 1, rollEase);
    const rollArc = Math.sin(rollEase * Math.PI);

    // 读取 LIE_ANIM_CONFIG 参数并按正负号自动适配左右侧翻方向
    const rollRad = LIE_ANIM_CONFIG.rollAngleDeg * DEG2RAD;
    const rollSign = Math.sign(rollRad) || 1;
    const rollAxis = LIE_ANIM_CONFIG.rollAxis === 'x' || LIE_ANIM_CONFIG.rollAxis === 'y'
      ? LIE_ANIM_CONFIG.rollAxis
      : 'z';
    const foldRad = LIE_ANIM_CONFIG.legFoldAngle * DEG2RAD;
    const relaxRad = LIE_ANIM_CONFIG.upperLegRelaxAngle * DEG2RAD;
    const headDropRad = LIE_ANIM_CONFIG.headDropAngle * DEG2RAD;

    // +Z 侧滚时 .R（-X）贴地、.L（+X）悬空；若 rollAngleDeg 取负则自动互换
    const upperKey = rollSign >= 0 ? 'L' : 'R';
    const lowerKey = rollSign >= 0 ? 'R' : 'L';
    const upperLegs = BONE_MAP.legs[upperKey];
    const lowerLegs = BONE_MAP.legs[lowerKey];
    const upperEar = BONE_MAP.ears[upperKey];
    const lowerEar = BONE_MAP.ears[lowerKey];

    // 躺稳后的呼吸微动与悠闲慢摇尾巴
    const settle = smoothstep(0.65, 1.0, rollEase) * (state.lying ? 1 : 0.25);
    const br = Math.sin(t * 1.8) * settle;
    const brLag = Math.sin(t * 1.8 - 0.55) * settle;
    const wag = Math.sin(t * 2.9) * settle;

    // 1. Root 高度与躯干滚转（站立->趴下延迟下降 proneOffsetY，侧翻中段微抬防爪穿地、落稳后再贴实草面）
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
      const sideSettle = -0.06 * smoothstep(0.5, 1, rollEase) + 0.14 * rollArc;
      rootBone.position.y = rootRest.position.y + LIE_ANIM_CONFIG.proneOffsetY * rootDrop + sideSettle;

      _rootEuler.set(0, 0, 0);
      _rootEuler[rollAxis] = rollRad * rollEase;
      _qDelta.setFromEuler(_rootEuler);
      _qTarget.copy(rootRest.quaternion).multiply(_qDelta);
      rootBone.quaternion.slerp(_qTarget, crouchEase);
    }

    // 2. 骨盆与脊椎：趴下微屈、侧躺顺地面微蜷舒展
    blendBoneFromRest(BONE_MAP.pelvis, 0.02, 0, -0.02 * rollSign * rollEase, crouchEase);
    blendBoneFromRest(BONE_MAP.spine[0], 0.05, 0, -0.04 * rollSign * rollEase, crouchEase);
    blendBoneFromRest(BONE_MAP.spine[1], 0.06, 0.04 * rollSign * rollEase, -0.04 * rollSign * rollEase, crouchEase);

    // 3. 四肢弯曲折叠与侧躺舒展（用 legCrouch 驱动 slerp 权重，确保腿先弯、身体再降）：
    // - 第一阶段（趴下）：四肢同步向前收大腿、向后折叠小腿、微收脚腕
    // - 第二阶段（侧翻）：悬在上方两条腿（upperLegs）放松为 upperLegRelaxAngle 微弯下垂；
    //   贴地两条腿（lowerLegs）翻滚过半后顺势前后舒展贴草
    const uFrontThighX = lerp(-1.10 * foldRad, -0.85 * relaxRad, rollRelax);
    const uFrontShinX  = lerp( 2.05 * foldRad,  1.35 * relaxRad, rollRelax) + 0.024 * br;
    const uFrontPawX   = lerp( 0.45 * foldRad,  0.95 * relaxRad, rollRelax) + 0.034 * brLag;
    blendBoneFromRest(upperLegs.front[0], uFrontThighX, 0, rollSign * 0.70 * relaxRad * rollRelax, legCrouch);
    blendBoneFromRest(upperLegs.front[1], uFrontShinX,  0, 0, legCrouch);
    blendBoneFromRest(upperLegs.front[2], uFrontPawX,   0, 0, legCrouch);

    const lFrontThighX = lerp(-1.10 * foldRad, -0.60 * foldRad, rollRelax);
    const lFrontShinX  = lerp( 2.05 * foldRad,  0.95 * foldRad, rollRelax) + 0.014 * br;
    const lFrontPawX   = lerp( 0.45 * foldRad,  0.45 * relaxRad, rollRelax);
    blendBoneFromRest(lowerLegs.front[0], lFrontThighX, 0, -rollSign * (0.25 * relaxRad * rollRelax + 0.30 * rollArc), legCrouch);
    blendBoneFromRest(lowerLegs.front[1], lFrontShinX,  0, 0, legCrouch);
    blendBoneFromRest(lowerLegs.front[2], lFrontPawX,   0, 0, legCrouch);

    const uRearThighX = lerp(-1.10 * foldRad, -1.00 * relaxRad, rollRelax);
    const uRearShinX  = lerp( 2.05 * foldRad,  1.50 * relaxRad, rollRelax) + 0.022 * br;
    const uRearPawX   = lerp( 0.40 * foldRad, -0.35 * relaxRad, rollRelax) + 0.026 * brLag;
    blendBoneFromRest(upperLegs.rear[0], uRearThighX, 0, rollSign * 0.45 * relaxRad * rollRelax, legCrouch);
    blendBoneFromRest(upperLegs.rear[1], uRearShinX,  0, 0, legCrouch);
    blendBoneFromRest(upperLegs.rear[2], uRearPawX,   0, 0, legCrouch);

    const lRearThighX = lerp(-1.10 * foldRad, -0.45 * foldRad, rollRelax);
    const lRearShinX  = lerp( 2.05 * foldRad,  0.80 * foldRad, rollRelax);
    const lRearPawX   = lerp( 0.40 * foldRad, -0.25 * relaxRad, rollRelax);
    blendBoneFromRest(lowerLegs.rear[0], lRearThighX, 0, -rollSign * (0.20 * relaxRad * rollRelax + 0.30 * rollArc), legCrouch);
    blendBoneFromRest(lowerLegs.rear[1], lRearShinX,  0, 0, legCrouch);
    blendBoneFromRest(lowerLegs.rear[2], lRearPawX,   0, 0, legCrouch);

    // 4. Neck / Head：趴下时低头，侧躺时向贴地一侧自然放低
    const headPitch = lerp(0.55 * headDropRad, 0.25 * headDropRad, rollEase);
    const headSideYaw = -rollSign * 0.55 * headDropRad * rollEase;
    const headSideRoll = rollSign * 0.45 * headDropRad * rollEase;
    blendBoneFromRest(BONE_MAP.neck, headPitch, headSideYaw, headSideRoll, crouchEase);
    blendBoneFromRest(BONE_MAP.head, headPitch, headSideYaw, headSideRoll, crouchEase);

    // 5. Ears：上方耳向贴地一侧微垂、贴地耳微展避免穿模
    blendBoneFromRest(upperEar.base, 0.10 * rollEase, 0, rollSign * 0.22 * rollEase, crouchEase);
    blendBoneFromRest(upperEar.tip,  0.05 * rollEase, 0, rollSign * 0.14 * rollEase, crouchEase);
    blendBoneFromRest(lowerEar.base, 0.04 * rollEase, 0, -rollSign * 0.18 * rollEase, crouchEase);

    // 6. Tail：躺稳后悠闲慢摇
    blendBoneFromRest(BONE_MAP.tail[0], 0.06 * rollEase, 0, rollSign * 0.08 * rollEase, crouchEase);
    blendBoneFromRest(BONE_MAP.tail[1], 0, 0.06 * wag, rollSign * 0.11 * wag, crouchEase);
    blendBoneFromRest(BONE_MAP.tail[2], 0, 0.08 * wag, rollSign * 0.15 * Math.sin(t * 2.9 - 0.45) * settle, crouchEase);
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

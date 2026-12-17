// gaze.js —— 眨眼/闭眼弧线、碰脸反应、目光跟随镜头（颈部枢纽）。
//
// main 每帧固定顺序：mixer.update（actions）->
// actions.update -> gaze.update -> fur.update -> render ->
// gaze.restorePose。gaze.update 在 mixer 之后把本帧目光角作为绝对量
// 叠加到 Neck/Head，restorePose 在渲染后立刻还原纯动画姿态快照。
// 这一步漏掉或挪走，头就会逐帧累积转圈（陀螺根因，见 update 内长注释）。
//
// 接口：
// eyeCtl 眨眼/目光状态（happyClose 等由 main/actions 写）
// triggerBlink(now) / reactFace(now) 碰脸：闭眼+点头（躺姿抬头）
// update({now, dt, headLead}) 眨眼推进 + 目光叠加（headLead 是
// actions 算的起身抬头量，弧度，负=抬脸；躺姿碰脸抬头在内部算）
// restorePose() 渲染后还原骨骼快照
// lookState / faceReact 诊断读数
import * as THREE from 'three';
import { smoothstep} from './grid.js';
import { playBark} from './audio.js';

export function createGaze({ state, camera, model}) {
  const _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
  /* ================= 眨眼 / 闭眼 / 头部反应状态 =================
     blinkAmt 0=睁眼 1=完全闭眼（弧线全显）。来源有三：
     常态循环眨眼（2.2~5 秒一次，0.22 秒一个来回）、碰脸闭眼
     （闭 0.55 秒 + 头部起伏）、结尾展示的开心闭眼（全程闭）。
     头部起伏 faceBobT 是碰脸后 0~1 的进度，渲染时叠一个正弦点头。 */
  const eyeCtl = {
    amt: 0,
    nextBlinkAt: 2.5,
    blinkStart: -1,
    faceCloseUntil: -1,
    faceHold: false,   // 交互点持续停留在脸上时保持闭眼（离开脸部或松手再睁眼）
    happyClose: false,
    faceBobStart: -1,
    faceLiftStart: -1, // 躺姿碰脸的抬头起点（站姿不用，幅度见渲染循环）
    barkStart: -1,     // 程序化张嘴叫声起点
    barkCount: 1,      // 连叫声数（1 或 2 声）
    barkPeak: 0.34,    // 单次最大张嘴弧度
    howlStart: -1,     // 洗完澡仰天长啸起点（抬头仰天 + 绵长“嗷呜”张嘴）
    howlDur: 2.35,     // 仰天长啸总时长（秒）
    jawOpen: 0,        // 当前帧实际张嘴总弧度（供诊断读数）
    lookYaw: 0, lookPitch: 0,
    targetYaw: 0, targetPitch: 0, // 本帧算出的目标角（诊断钩子用）
  };
  // 目光与张嘴叠加的姿态快照：每帧在 mixer 更新后存下 Neck / Head / Jaw 的纯动画
  // 四元数，叠加本帧绝对角度、渲染完立刻还原（见渲染循环里的根因说明）。
  // 没有这一步，增量会被 mixer 的“值没变就不写回”行为留下来逐帧累积。
  const _neckBaseQ = new THREE.Quaternion();
  const _headBaseQ = new THREE.Quaternion();
  const _jawBaseQ = new THREE.Quaternion();
  let gazeApplied = false; // 本帧是否已叠加目光角（渲染后据此还原）
  let jawApplied = false;  // 本帧是否已叠加下颌张嘴角（渲染后据此还原）
  // 目光叠加用的四元数临时量（世界空间组合，见渲染循环里的说明）
  const _qYaw = new THREE.Quaternion(), _qPitch = new THREE.Quaternion();
  const _qWorldDelta = new THREE.Quaternion(), _qLocalDelta = new THREE.Quaternion();
  const _qParent = new THREE.Quaternion(), _qParentInv = new THREE.Quaternion();
  const _qJaw = new THREE.Quaternion();
  const _axisUp = new THREE.Vector3(0, 1, 0);
  const _axisLocalX = new THREE.Vector3(1, 0, 0);
  // 把一个世界空间的小旋转叠加到指定骨骼上：偏航绕世界 Y 轴、
  // 俯仰绕相机水平右轴（_pitchAxis，每帧在目光跟随处算好）。
  // 世界增量 Δ 换回骨骼局部空间是 P⁻¹·Δ·P（P = 父骨骼世界四元数，
  // getWorldQuaternion 现读现算，含本帧已叠加的上游骨骼姿态），
  // 左乘到骨骼四元数上。这样任何姿态下轴都对着世界，不随姿态漂移。
  const _pitchAxis = new THREE.Vector3(1, 0, 0);
  function applyWorldDelta(bone, yawA, pitchA) {
    if (!bone || (Math.abs(yawA) < 0.0004 && Math.abs(pitchA) < 0.0004)) return;
    _qYaw.setFromAxisAngle(_axisUp, yawA);
    _qPitch.setFromAxisAngle(_pitchAxis, pitchA);
    _qWorldDelta.multiplyQuaternions(_qYaw, _qPitch);
    bone.parent.getWorldQuaternion(_qParent);
    _qParentInv.copy(_qParent).invert();
    _qLocalDelta.multiplyQuaternions(_qParentInv, _qWorldDelta).multiply(_qParent);
    bone.quaternion.premultiply(_qLocalDelta);
  }
  const BLINK_DUR = 0.22;
  function triggerBlink(now) {
    if (eyeCtl.blinkStart < 0) eyeCtl.blinkStart = now;
  }
  function updateEyes(now, dt, eyeGroups, closedEyeGroups) {
    // 常态循环眨眼
    if (now >= eyeCtl.nextBlinkAt) {
      triggerBlink(now);
      eyeCtl.nextBlinkAt = now + 2.2 + Math.random() * 2.8;
    }
    let target = 0;
    if (eyeCtl.happyClose || eyeCtl.faceHold) target = 1;
    else if (now < eyeCtl.faceCloseUntil) target = 1;
    else if (eyeCtl.blinkStart >= 0) {
      const p = (now - eyeCtl.blinkStart) / BLINK_DUR;
      if (p >= 1) eyeCtl.blinkStart = -1;
      else target = Math.sin(p * Math.PI); // 闭-睁一个正弦来回
    }
    const speed = target > eyeCtl.amt ? 15 : 11;
    eyeCtl.amt += (target - eyeCtl.amt) * Math.min(1, dt * speed);
    if (Math.abs(target - eyeCtl.amt) < 0.002) eyeCtl.amt = target;
    const amt = eyeCtl.amt;

    // 单一层自然闭眼笑颜过渡：
    // amt 0 -> 0.50 时黑眼球平滑收拢消失（>=0.52 完全隐藏，绝不留底下那条压扁黑横杠产生双层重影）；
    // amt 0.30 -> 0.85 时贴合眼窝的单层柔和弯月笑眼无缝显现并舒展。
    const eyeOpenFrac = 1 - smoothstep(0.0, 0.52, amt);
    for (const g of eyeGroups) {
      const ball = g.userData.ball, glint = g.userData.glint;
      g.visible = eyeOpenFrac > 0.02;
      if (ball) ball.scale.set(1, Math.max(0.01, eyeOpenFrac), Math.max(0.15, 0.35 + 0.65 * eyeOpenFrac));
      if (glint) glint.visible = amt < 0.28;
    }
    const smileOpacity = smoothstep(0.30, 0.82, amt);
    for (const g of closedEyeGroups) {
      const m = g.userData.arcMat;
      g.visible = smileOpacity > 0.01;
      if (m) m.opacity = smileOpacity;
      const sx = 0.86 + 0.14 * smileOpacity;
      const sy = 0.55 + 0.45 * smileOpacity;
      g.scale.set(sx, sy, 1);
    }
  }
  let lastFaceBarkAt = -10;
  // 触发张嘴叫动作：count 声连叫（每声约 0.34s 张合，间隔 0.08s），peak 为张嘴弧度
  function triggerBark(now, count = 1, peak = 0.44) {
    eyeCtl.barkStart = now;
    eyeCtl.barkCount = Math.max(1, Math.min(3, count | 0));
    eyeCtl.barkPeak = peak;
  }
  // 触发洗完澡庆祝的“仰天长啸”姿态（高高仰头朝向天空 + 眯眼 + 绵长“嗷呜”张嘴）
  function triggerHowl(now, dur = 2.35) {
    eyeCtl.howlStart = now;
    eyeCtl.howlDur = Math.max(1.2, dur);
    eyeCtl.barkStart = -1;
  }
  // 交互点停留在脸上时持续保持闭眼；离开脸部或松手后释放
  function setFaceHold(holding, now = 0) {
    const next = !!holding;
    if (eyeCtl.faceHold && !next && now > 0) {
      eyeCtl.faceCloseUntil = Math.max(eyeCtl.faceCloseUntil, now + 0.12);
    }
    eyeCtl.faceHold = next;
  }
  // 刚碰到脸那一次的反馈：张嘴叫一声 + 轻点头/躺姿抬头 + 闭眼（仅首次进入触发叫声，且冷却期内绝不重复叫）
  function reactFace(now, { allowBark = true } = {}) {
    eyeCtl.faceHold = true;
    const lyingNow = state.lying || state.gettingUp;
    eyeCtl.faceCloseUntil = Math.max(eyeCtl.faceCloseUntil, now + (lyingNow ? 0.65 : 0.38));
    if (!allowBark) return false;
    if (now - lastFaceBarkAt < 1.8) return false;
    lastFaceBarkAt = now;
    playBark(1);
    triggerBark(now, 1, 0.34);
    eyeCtl.faceBobStart = now;
    if (state.lying) eyeCtl.faceLiftStart = now;
    return true;
  }

  // 计算本帧仰天长啸强度 0~1（0.32s 优雅仰头 -> 中段高举长啸微起伏 -> 末尾 0.48s 柔顺回正）
  function computeHowlEnvelope(t) {
    if (eyeCtl.howlStart < 0) return 0;
    const elapsed = t - eyeCtl.howlStart;
    const dur = eyeCtl.howlDur;
    if (elapsed < 0 || elapsed >= dur) {
      if (elapsed >= dur) eyeCtl.howlStart = -1;
      return 0;
    }
    const rise = smoothstep(0, 0.32, elapsed);
    const fall = 1 - smoothstep(Math.max(0.4, dur - 0.48), dur, elapsed);
    const wave = 1 + 0.05 * Math.sin(elapsed * 7.5);
    return THREE.MathUtils.clamp(rise * fall * wave, 0, 1.05);
  }

  // 计算本帧期望的下颌总张嘴弧度（0=闭嘴 ~ 0.48=大张嘴汪汪）：
  // 1) triggerHowl 驱动的洗完澡仰天长啸持续张嘴（圆润“嗷呜”口型 + 轻声带微颤）；
  // 2) triggerBark 驱动的脉冲（碰脸、庆祝连叫）；
  // 3) Bark 动画期间补齐双声“汪-汪！”与开心哈气笑脸。
  function computeDesiredJawOpen(t, howlEnv = 0) {
    let open = 0;
    if (howlEnv > 0.01) {
      const vib = 0.032 * Math.sin((t - eyeCtl.howlStart) * 14.0);
      open = Math.max(open, (0.37 + vib) * Math.min(1, howlEnv));
    }
    if (eyeCtl.barkStart >= 0) {
      const elapsed = t - eyeCtl.barkStart;
      const dur = 0.34, stride = 0.42;
      const total = (eyeCtl.barkCount - 1) * stride + dur;
      if (elapsed >= total) {
        eyeCtl.barkStart = -1;
      } else if (elapsed >= 0) {
        const idx = Math.floor(elapsed / stride);
        const localT = elapsed - idx * stride;
        if (idx < eyeCtl.barkCount && localT < dur) {
          const p = localT / dur;
          // 快张慢合，更有真实狗叫爆发感
          open = Math.max(open, eyeCtl.barkPeak * Math.pow(Math.sin(p * Math.PI), 0.68));
        }
      }
    }
    if (model.currentAnimName === 'Bark' && model.currentAnimAction) {
      const at = model.currentAnimAction.time;
      if (at >= 0.06 && at < 0.42) {
        const p = (at - 0.06) / 0.36;
        open = Math.max(open, 0.46 * Math.pow(Math.sin(p * Math.PI), 0.65));
      } else if (at >= 0.46 && at < 0.88) {
        const p = (at - 0.46) / 0.42;
        open = Math.max(open, 0.41 * Math.pow(Math.sin(p * Math.PI), 0.62));
      } else if (at >= 0.88 && at < 1.92) {
        const fade = 1 - smoothstep(1.55, 1.92, at);
        const pant = 0.22 + 0.05 * Math.sin((at - 0.88) * 11.0);
        open = Math.max(open, pant * fade);
      }
    }
    return THREE.MathUtils.clamp(open, 0, 0.50);
  }

  // 目光跟随 + 眨眼推进。headLead 由 actions 传入（起身第一阶段抬头），
  // 其余量（bob 点头、faceLift 躺姿抬头）都在 eyeCtl 里自己算。
  function update({ now, dt, headLead}) {
    const t = now;
    const headBone = model.headBone, neckBone = model.neckBone, dogGroup = model.dogGroup;
    // ---- 眨眼 / 闭眼弧线 ----
    updateEyes(t, dt, model.eyeGroups, model.closedEyeGroups);
    // ---- 目光跟随镜头（颈部枢纽 + 世界空间四元数 + 绝对量叠加） ----
    // 【为什么以颈部为枢纽】真狗转头是脖子带着整颗头转，枢纽在颈根，
    // 不是头骨自己在原地拧。转角按 Neck 0.55 / Head 0.45 分配：颈先转、
    // 头再补，两根骨都走世界空间通道（applyWorldDelta）；权重已重映射
    // 到 Neck→Head 链，整块头皮带牵扯地一起转，耳朵和后脑勺不掉队。
    // 【陀螺转圈的根因，2026-12-11 实测定位】旧版每帧 premultiply 把
    // 增量叠到骨骼四元数上，指望下一帧 mixer.update 覆盖回动画姿态。
    // 但 Three.js 的 PropertyMixer 只在动画值与上一帧不同才写回骨骼：
    // Idle 里 Neck 的旋转关键帧全程恒定（73 帧同一个值）、Head 也有
    // 大段恒定区间，这些时段写回根本不发生，增量就逐帧累积——lookYaw
    // 只有 0.3 rad，60fps 下一秒也能叠出十几 rad，头从进场第一帧起
    // 就越转越快成陀螺，耳朵翻起、挂在 Head 上的眼球跟着错位。
    // 【现在的修法：绝对量 + 渲染后还原】mixer 更新后先把 Neck / Head
    // 的纯动画四元数快照下来，再把本帧目光角（绝对量，不是增量）叠
    // 上去；渲染完立刻把两根骨还原成快照。下一帧无论 mixer 写不写回，
    // 起点都是干净的动画姿态，累积在结构上不可能发生，头转多少只由
    // lookYaw 这一个被限幅的量决定。
    // 【偏航连续化】diff 先用 atan2(sin,cos) 包到 [-π, π]（最短路径），
    // 再在 |diff| 超过约 135° 后把目标角平滑收回 0：镜头绕到背后时
    // 头回正中间，而不是在 ±π 接缝处从 +0.55 突然跳到 -0.55 反向猛摆。
    // 【防摆】平滑是单调趋近的指数阻尼（步长 = 差值 × kk，kk<1，
    // 数学上不可能越过目标），不存在目标附近来回摆的相位条件；
    // 再加 0.01 rad 死区和 1.6 rad/s 限速，镜头微抖进不来。
    if (headBone && neckBone) {
      dogGroup.updateMatrixWorld(true); // 先刷新，读到的才是本帧姿态
      const lyingPose = state.lying || state.gettingUp;
      // 躺姿下头是枕在地上的：真狗露肚皮时头贴地放松，不会拧着脖子追镜头；
      // 而且躺姿下头的世界朝向已不由 dogGroup.rotation.y 决定（Root 多滚了 70°），
      // 下面的目标角公式根本不成立。所以躺下 / 起身全程目光量衰减到 0，
      // 只保留碰脸点头和起身抬头，两者也走同一条世界空间通道。
      const gazeScale = lyingPose ? 0 : (state.mode === 'showcase' ? 0.35 : 1);
      const headW = _v3.setFromMatrixPosition(headBone.matrixWorld);
      const dx = camera.position.x - headW.x;
      const dz = camera.position.z - headW.z;
      const dy = camera.position.y - headW.y;
      const rawDiff = Math.atan2(dx, dz) - dogGroup.rotation.y;
      // 最短路径包裹：等价于把差值折进 [-π, π]，不跨接缝跳变
      const diff = Math.atan2(Math.sin(rawDiff), Math.cos(rawDiff));
      // 正面 / 侧面 1:1 跟随并限幅 ±0.55；绕到背后（|diff|→π）平滑回 0
      let yawAim = THREE.MathUtils.clamp(diff, -0.55, 0.55);
      yawAim *= 1 - smoothstep(2.35, 2.95, Math.abs(diff));
      let targetYaw = yawAim * gazeScale;
      const horiz = Math.max(0.4, Math.hypot(dx, dz));
      let targetPitch = THREE.MathUtils.clamp(-Math.atan2(dy, horiz) + 0.12, -0.3, 0.34) * gazeScale;
      // 死区：目标差不到 0.01 rad 就当已对准，镜头微抖不进头
      if (Math.abs(targetYaw - eyeCtl.lookYaw) < 0.01) targetYaw = eyeCtl.lookYaw;
      if (Math.abs(targetPitch - eyeCtl.lookPitch) < 0.01) targetPitch = eyeCtl.lookPitch;
      eyeCtl.targetYaw = targetYaw;
      eyeCtl.targetPitch = targetPitch;
      // 帧率无关的指数阻尼 + 限速（单调趋近，不 overshoot、不会摆）
      const kk = 1 - Math.exp(-dt * 7);
      const maxStep = 1.6 * dt;
      eyeCtl.lookYaw += THREE.MathUtils.clamp((targetYaw - eyeCtl.lookYaw) * kk, -maxStep, maxStep);
      eyeCtl.lookPitch += THREE.MathUtils.clamp((targetPitch - eyeCtl.lookPitch) * kk, -maxStep, maxStep);
      // 硬限幅兜底：无论目标怎么算，实际叠加量永远出不了这个范围
      eyeCtl.lookYaw = THREE.MathUtils.clamp(eyeCtl.lookYaw, -0.58, 0.58);
      eyeCtl.lookPitch = THREE.MathUtils.clamp(eyeCtl.lookPitch, -0.36, 0.4);
      // 碰脸后的头部起伏：0.55 秒里一个先低头再抬头的正弦（只压在 Head 上）
      let bob = 0;
      if (eyeCtl.faceBobStart >= 0) {
        const bp = (t - eyeCtl.faceBobStart) / 0.55;
        if (bp >= 1) eyeCtl.faceBobStart = -1;
        else bob = Math.sin(bp * Math.PI * 2) * 0.1 * (1 - bp * 0.4);
      }
      // 起身第一阶段的抬头量 headLead 由 actions 算好传入（负 = 抬脸）
      // 躺姿碰脸的抬头：和 headLead 同一条俯仰通道、同方向（负 = 抬脸），
      // 0.7 秒一个抬起-落回的正弦，幅度 0.26 rad——躺着被冲到脸 / 摸到脸时
      // 狗会把头抬起来一下再枕回去，配合拉长的闭眼，反馈明确可见，
      // 不会因为躺下就“没反应”
      let faceLift = 0;
      if (eyeCtl.faceLiftStart >= 0) {
        const lp = (t - eyeCtl.faceLiftStart) / 0.7;
        if (lp >= 1) eyeCtl.faceLiftStart = -1;
        else faceLift = -0.26 * Math.sin(lp * Math.PI);
      }
      // 相机水平右轴：俯仰绕它转，脸始终在“镜头—头”的竖直平面内抬 / 低，
      // 不会因为相机绕到侧面就变成歪头
      _v4.setFromMatrixColumn(camera.matrixWorld, 0); _v4.y = 0;
      if (_v4.lengthSq() < 0.001) _v4.set(1, 0, 0); else _v4.normalize();
      _pitchAxis.copy(_v4);
      // 先转颈（枢纽，承担 55%），再转头（补 45% + 点头 / 抬头）。
      // Head 的父骨骼就是 Neck，算 Head 的局部增量时父级世界四元数
      // 现读现算，自动包含颈刚叠加的新姿态，合成角就是目标总角。
      // 叠加前先快照纯动画姿态：渲染完在 animate 末尾按快照还原，
      // 这是防累积转圈的关键一步（根因见上方长注释）。
      _neckBaseQ.copy(neckBone.quaternion);
      _headBaseQ.copy(headBone.quaternion);
      gazeApplied = true;
      // 张嘴叫声同步带一点点欢快扬头（负俯仰 = 微微扬起鼻头）；
      // 洗完澡仰天长啸时绕狗身自身局部水平右轴高高仰头向天（约 38°），不随相机视角偏歪
      const howlEnv = computeHowlEnvelope(t);
      const desiredJaw = computeDesiredJawOpen(t, howlEnv);
      const barkHeadPerk = -0.09 * desiredJaw * (1 - Math.min(1, howlEnv));
      const gazeDamp = 1 - 0.85 * Math.min(1, howlEnv);
      const NECK_SHARE = 0.55;
      applyWorldDelta(neckBone, eyeCtl.lookYaw * NECK_SHARE * gazeDamp, eyeCtl.lookPitch * NECK_SHARE * gazeDamp);
      applyWorldDelta(headBone, eyeCtl.lookYaw * (1 - NECK_SHARE) * gazeDamp, eyeCtl.lookPitch * (1 - NECK_SHARE) * gazeDamp + bob + headLead + faceLift + barkHeadPerk);

      if (howlEnv > 0.001) {
        // 狗身正前方在 dogGroup 局部 +Z，局部水平右轴为 dogGroup 局部 +X（转成世界方向），
        // 绕狗身左/右轴负角旋转即为头颈笔直向上仰望天空
        _v4.set(1, 0, 0).applyQuaternion(dogGroup.quaternion);
        _v4.y = 0;
        if (_v4.lengthSq() < 0.001) _v4.set(1, 0, 0); else _v4.normalize();
        _pitchAxis.copy(_v4);
        const skyPitch = -0.66 * howlEnv; // 约 38° 昂首仰天长啸（Neck 55% + Head 45%）
        applyWorldDelta(neckBone, 0, skyPitch * 0.55);
        applyWorldDelta(headBone, 0, skyPitch * 0.45);
      }

      // 下颌张嘴叠加（同样走“快照纯动画姿态 -> 叠加差值 -> 渲染后还原”，防累积）：
      // Jaw 局部 +X 轴即下颌铰链开合轴；先扣掉 Bark clip 当前帧自带的微小张角，避免双倍叠加
      const jawBone = model.jawBone;
      if (jawBone) {
        const restJ = model.restPose.get('Jaw');
        const restAngle = restJ ? 2 * Math.atan2(restJ.quaternion.x, restJ.quaternion.w) : 0.2496;
        const curAngle = 2 * Math.atan2(jawBone.quaternion.x, jawBone.quaternion.w);
        const clipOpen = Math.max(0, curAngle - restAngle);
        const extraOpen = Math.max(0, desiredJaw - clipOpen);
        eyeCtl.jawOpen = Math.max(clipOpen, desiredJaw);
        if (extraOpen > 0.001) {
          _jawBaseQ.copy(jawBone.quaternion);
          jawApplied = true;
          _qJaw.setFromAxisAngle(_axisLocalX, extraOpen);
          jawBone.quaternion.multiply(_qJaw);
        }
      }
    }
  }

  // 渲染完立刻把 Neck / Head / Jaw 还原成本帧的纯动画姿态：叠加角只活
  // 在这一帧的画面里，绝不留在骨骼上被下一帧当成起点再叠一次。
  function restorePose() {
    if (jawApplied && model.jawBone) {
      model.jawBone.quaternion.copy(_jawBaseQ);
      jawApplied = false;
    }
    if (gazeApplied && model.headBone && model.neckBone) {
      model.neckBone.quaternion.copy(_neckBaseQ);
      model.headBone.quaternion.copy(_headBaseQ);
      gazeApplied = false;
    }
  }

  return {
    eyeCtl, triggerBlink, triggerBark, triggerHowl, setFaceHold, reactFace, update, restorePose,
    get lookState() {
      return { yaw: eyeCtl.lookYaw, pitch: eyeCtl.lookPitch, targetYaw: eyeCtl.targetYaw, targetPitch: eyeCtl.targetPitch, jawOpen: eyeCtl.jawOpen, gazeApplied, lying: state.lying, gettingUp: state.gettingUp};
    },
    get faceReact() { return { lastAt: lastFaceBarkAt, closeUntil: eyeCtl.faceCloseUntil, hold: eyeCtl.faceHold, liftStart: eyeCtl.faceLiftStart};},
  };
}

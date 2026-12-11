// actions.js —— 行为动作：碰右侧肚皮侧躺露肚皮、十几秒后起身、
// 躺下/起身变速与重量层、动画 finished 的业务收尾。
//
// main 每帧先 mixer.update，再 actions.update(now)
// （躺下变速、躺下计时、起身两阶段），然后 gaze.update（目光叠加），
// 最后 fur.update。actions 只写动画时间/速度与 state.lying/gettingUp，
// 不直接写骨骼四元数（抬头量 headLead 交给 gaze 走世界空间通道）。
//
// 接口：
// reactBelly(now) / startGetUp() / update(now)
// headLead(now) 起身第一阶段抬头量（弧度，传给 gaze.update）
// weightOffset(now) 躺下沉身/落稳回弹/站稳回弹的根节点偏移
// handleAnimFinished(e) 注入 model 的 finished 处理
import * as THREE from 'three';

export function createActions({ state, model, now}) {
  // 碰肚子反应：配合地侧躺露肚皮，十几秒后自己起身
  let lieDownAt = -1;
  let lieDuration = 13;
  let lieLandAt = -1;          // 身体倒稳的时刻（落地回弹的起点）
  let standLandAt = -1;        // 起身站稳的时刻（站稳回弹的起点）
  let getUpHeadLeadUntil = -1; // 起身第一阶段（先抬头）的截止时刻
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

  return { reactBelly, startGetUp, update, headLead, weightOffset, handleAnimFinished};
}

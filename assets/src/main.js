// main.js —— 组装与状态机：创建各模块、冲洗/擦干/吹干/展示/抚摸
// 的步骤推进、命中后的业务分发（去泥/改湿度/工具/粒子）、每帧 tick。
//
// 【每帧 tick 精确顺序】（骨骼更新管线，改动前先看 README）
//   1. mixer.update(dt)            骨骼动画推进（纯动画姿态）
//   2. actions.update + applyPose  躺下变速/计时 + 四肢/脚腕/脊椎自然微弯叠加（快照）
//   3. input.processPending()      至多一次蒙皮射线（针对弯曲后真实姿态命中），分发 applyScrub/applyPet
//   4. gaze.update(...)            眨眼 + 目光角与张嘴下颌角绝对量叠加（快照）
//   5. 网格节流刷新（约 5Hz）       dirt/wetness 上传纹理+重算统计，查过关
//   6. tools.updateFrame(...)      工具显隐/水管摆位
//   7. fur.update(...)             湿度/飘动/压伏/毛长 uniforms
//   8. scene.updateAmbient + 呼吸/重量层 + 粒子 + controls.update
//   9. renderer.render
//  10. gaze.restorePose() + actions.restorePose() 逆序还原纯动画骨骼姿态（防累积）
// actions -> gaze -> fur 的相对顺序是硬约束：actions 先定动画时间，
// gaze 再叠加目光，fur 最后写 shader 标量；模块间只经 main 传参，
// 不互相 import（无循环依赖，依赖图见 README）。
import * as THREE from 'three';
import { createScene } from './scene.js';
import { createFur, FUR_LEN_DRY, FUR_LEN_WET } from './fur.js';
import { createDirt } from './dirt.js';
import { createWetness, WET_HALF, ZONE_WET_DONE, ZONE_NEED } from './wetness.js';
import { createTools } from './tools.js';
import { createModel, EYES, EYE_R, EYE_SINK } from './model.js';
import { createGaze } from './gaze.js';
import { createActions } from './actions.js';
import { createInput } from './input.js';
import { createUI } from './ui.js';
import { playBark } from './audio.js';
import { GRID_RES, bindLocalFromHit, worldDirToLocal, isFaceLocal, isBellyLocal, zoneOf } from './grid.js';

/* ================= 游戏状态 ================= */
const state = {
  step: 1,               // 1 冲洗 / 2 擦干 / 3 吹干
  done: false,
  mode: 'wash',          // 'wash' 洗澡 / 'showcase' 结尾展示 / 'pet' 抚摸
  lying: false,          // 是否正侧躺露肚皮
  gettingUp: false,      // 是否正在播起身（StandUp）
  petting: false,        // 抚摸模式下是否按住在摸
  washStartAt: 0,        // 本轮洗澡开始时刻（照片上写用时）
  wet: 0,                // 0 干爽 ~ 1 湿透
  cleanliness: 0,        // 0 ~ 1
  scrub: [0, 0, 0, 0],   // 每一步在狗身上的拖动量（模型本地空间距离累计）
  // 擦干 / 吹干按面累计：正面 / 右侧 / 背面 / 左侧各自擦了多少
  zoneScrub: { 2: { front: 0, right: 0, back: 0, left: 0 }, 3: { front: 0, right: 0, back: 0, left: 0 } },
  scrubbing: false,
  wetAvgStart2: 1,       // 进入擦干步时的全身平均湿度（填满为 1）
  wetAvgStart3: 0.62,    // 进入吹干步时的全身平均湿度（擦干过关点附近）
};
const STEP_NAMES = { 1: '冲洗', 2: '擦干', 3: '吹干' };
// 步骤完成门槛（scrub 为模型本地空间距离累计，按 mint 模型尺度标定）
// clean 门槛不能定太高：爪子底、贴台面处等射线打不到的位置也有污渍，
// 清洁度实际封顶就在 0.93 附近，旧门槛 0.93 刚好卡在天花板上过不去；
// scrub1 同理放低——能把泥冲到这个清洁度，拖动量必然早已足够，
// 它只作防误触的下限，不该成为看不见的拦路条件
const GATE = {
  clean1: 0.88, wet1: 0.45, scrub1: 2.5,
  clean2: 0.88, scrub2: 3.2,
  // wet3 必须和下面 ZONE_WET_DONE[3] 同一个数：四个面变绿（每面 ≤0.16）
  // 时全身平均湿度必然 ≤0.16，过关线若再单独压到 0.08，就会出现
  // 2026-12-11 实测的“四面全绿、湿度 10%、进度卡 95% 过不去”
  wet3: 0.16, scrub3: 4.2,
};
// 全身平均湿度的过关线和变绿线用同一个数，不再另设一条更严的隐藏线：
// 四个面全绿时平均湿度必然已达标，必须立刻过关（擦干同理，旧值 0.56
// 比变绿线 0.62 严，四面全绿也可能卡住，一并对齐）
const TOWEL_GATE_AVG = ZONE_WET_DONE[2];

/* ================= 模块组装 ================= */
const clock = new THREE.Clock();
const sceneApi = createScene(document.getElementById('scene'));
const fur = createFur({ eyeCenters: EYES.map((e) => e.center) });
const dirt = createDirt();
const wetness = createWetness();
const tools = createTools(sceneApi.scene, sceneApi.PLATFORM_TOP);
const model = createModel({ sceneApi, fur, dirt, wetness, modelUrl: './assets/beagle.glb' });
const gaze = createGaze({ state, camera: sceneApi.camera, model });
const actions = createActions({ state, model, now: () => clock.elapsedTime });
model.setAnimFinishedHandler(actions.handleAnimFinished);
const ui = createUI({
  state, STEP_NAMES,
  getStepProgress: () => stepProgress(),
  getZoneWetAvg: () => wetness.zoneWetAvg,
  onReset: () => resetWash(),
  onPet: () => enterPetMode(),
});
const input = createInput({
  canvas: sceneApi.renderer.domElement,
  camera: sceneApi.camera,
  sceneApi, model, state,
  // input 只管手势与射线，命中后的业务在这里分发；返回新的 lastLocal
  onHit: (hit, lastLocal) => {
    if (state.mode === 'pet') return applyPet(hit, lastLocal);
    if (!state.done) return applyScrub(hit, lastLocal);
    return lastLocal;
  },
  onBlink: () => gaze.triggerBlink(clock.elapsedTime),
  onGestureEnd: () => tools.resetFlow(),
});
window.addEventListener('resize', () => sceneApi.resize());

/* ================= 命中业务：抚摸 / 洗澡 ================= */
// 抚摸模式的一次触摸：没有工具，只有手——毛发顺拖动方向倒，
// 脸和肚子的反应和洗澡时完全一致
function applyPet(hit, lastLocal) {
  const local = bindLocalFromHit(hit, model.dogMesh);
  const now = clock.elapsedTime;
  if (isFaceLocal(local)) gaze.reactFace(now);
  else if (isBellyLocal(local)) actions.reactBelly(now);
  fur.setToolForce(local, null);
  if (lastLocal) {
    const d = local.distanceTo(lastLocal);
    if (d > 0.004) {
      fur.setToolForce(null, local.clone().sub(lastLocal).normalize());
      state.scrub[0] += d;
      // 摸得开心：偶尔飘一颗小爱心粒子
      if (Math.random() < 0.3) {
        const p = hit.point;
        tools.spawnParticle(p.x, p.y + 0.05, p.z,
        (Math.random() - 0.5) * 0.1, 0.35 + Math.random() * 0.2, (Math.random() - 0.5) * 0.1,
        0.7, 0.06, 1.0, 0.45, 0.55, 0.85, -0.15, 0);
      }
    }
  }
  return local;
}

function applyScrub(hit, lastLocal) {
  const local = bindLocalFromHit(hit, model.dogMesh);
  // 碰脸 / 碰肚子的反应在三个步骤里都生效（洗澡和抚摸一致）
  const nowT = clock.elapsedTime;
  if (isFaceLocal(local)) gaze.reactFace(nowT);
  else if (isBellyLocal(local)) actions.reactBelly(nowT);
  let moved = 0;
  if (lastLocal) moved = local.distanceTo(lastLocal);
  // 沿拖动轨迹补点，保证擦除连续
  // 只有第 1 步水枪能冲掉污渍：判定收得更小、单次强度更低，
  // 同一块要反复冲几下才干净，不会随便冲冲就没了；
  // 第 2 步毛巾只擦水、不再去泥——泥没冲完就进不了第 2 步
  if (state.step === 1 && moved > 0.02) {
    const radius = 0.072;
    const strength = 0.38;
    const steps = Math.min(8, Math.ceil(moved / 0.04));
    for (let s = 1; s <= steps; s++) {
      const p = lastLocal.clone().lerp(local, s / steps);
      dirt.eraseAt(p, radius, strength);
      // 喷到哪儿哪儿变湿：范围比去泥大一圈，水会溅开、洇开
      wetness.modifyAt(p, 0.13, 0.55, 'add', 0);
    }
  } else if (state.step === 1) {
    dirt.eraseAt(local, 0.072, 0.38);
    wetness.modifyAt(local, 0.13, 0.55, 'add', 0);
  }
  // 第 2 / 3 步和去泥同一套逐块清除：沿拖动轨迹补点，每点只清一小块、
  // 单次只清掉一部分，同一块湿毛要反复擦 / 吹几下才到位。
  // 毛巾的下限是半干（WET_HALF），擦得再狠也吹不干，剩下的必须吹风机来
  if (state.step === 2 && moved > 0.02) {
    const steps = Math.min(10, Math.ceil(moved / 0.03));
    for (let s = 1; s <= steps; s++) {
      const p = lastLocal.clone().lerp(local, s / steps);
      wetness.modifyAt(p, 0.09, 0.38, 'clear', WET_HALF);
    }
  } else if (state.step === 2) {
    wetness.modifyAt(local, 0.09, 0.38, 'clear', WET_HALF);
  }
  if (state.step === 3 && moved > 0.02) {
    const steps = Math.min(10, Math.ceil(moved / 0.03));
    for (let s = 1; s <= steps; s++) {
      const p = lastLocal.clone().lerp(local, s / steps);
      wetness.modifyAt(p, 0.095, 0.36, 'clear', 0);
    }
  } else if (state.step === 3) {
    wetness.modifyAt(local, 0.095, 0.36, 'clear', 0);
  }
  // ---- 工具跟随命中点 + 毛发受力方向 ----
  // 工具摆位在 tools.js；水流/气流方向是世界方向，经 grid 换算到
  // 绑定姿态本地方向后喂 fur（毛巾方向已是本地拖动方向）。
  const push = tools.positionForHit(state.step, hit, local, lastLocal, moved, sceneApi.camera);
  const pushDirLocal = push.pushDirLocal
  || (push.pushDirWorld ? worldDirToLocal(push.pushDirWorld, model.dogMesh) : null);
  fur.setToolForce(local, pushDirLocal);
  state.scrub[state.step] += moved;
  // 擦干 / 吹干按面累计：这一下擦到 / 吹到哪个面，就记到哪个面头上
  if ((state.step === 2 || state.step === 3) && moved > 0) {
    state.zoneScrub[state.step][zoneOf(local)] += moved;
  }
  // 湿度不再按拖动距离直接增减：state.wet 由湿度网格的平均值决定，
  // 在主循环里随 wetness.dirty 节流刷新（和清洁度同一节奏）
  tools.spawnStepParticles(state.step, hit);
  ui.refreshUI();
  checkStepDone();
  return local;
}

/* ================= 步骤推进 ================= */
// 当前步的硬门槛是否全部满足（checkStepDone 与进度显示共用同一判断，
// 避免再出现“进度条 100% 了却不给过”的两套口径）
function stepGateMet() {
  if (state.step === 1) return state.cleanliness >= GATE.clean1 && state.wet >= GATE.wet1 && state.scrub[1] >= GATE.scrub1;
  // 擦干：全身平均湿度真擦到过关线以下，且至少 3 个面各自擦到半干线附近
  if (state.step === 2) return state.wet <= TOWEL_GATE_AVG && wetness.zonesDone(2) >= ZONE_NEED;
  // 吹干：全身平均湿度真吹到干爽线以下，且至少 3 个面各自吹干
  if (state.step === 3) return state.wet <= GATE.wet3 && wetness.zonesDone(3) >= ZONE_NEED;
  return false;
}
function stepProgress() {
  const c = state.cleanliness, w = state.wet;
  let raw;
  if (state.step === 1) {
    raw = Math.min(1, 0.45 * Math.min(1, c / GATE.clean1) + 0.3 * Math.min(1, w / GATE.wet1) + 0.25 * Math.min(1, state.scrub[1] / GATE.scrub1));
  } else if (state.step === 2) {
    // 和清洁度一个口径：清掉多少湿气就是多少进度
    raw = wetness.stepFrac(2, TOWEL_GATE_AVG, state.wetAvgStart2);
  } else {
    raw = wetness.stepFrac(3, GATE.wet3, state.wetAvgStart3);
  }
  // 加权平均会四舍五入出假 100%：任一硬门槛没过，显示最多 99%，
  // 只有真的能进下一步了才给 100%
  if (!state.done && !stepGateMet()) return Math.min(raw, 0.99);
  return raw;
}
function checkStepDone() {
  if (state.done) return;
  if (state.step === 1 && stepGateMet()) {
    state.step = 2;
    // 进擦干步时全身都是湿透的：湿度网格填满为 1，
    // 接下来毛巾要像去泥一样一块一块把湿毛擦到半干
    state.wet = wetness.fill(1);
    state.wetAvgStart2 = 1;
    // 擦干时保持站立（继续 Idle，不播 Sit）：坐姿会让腿壳与身体壳在腹股沟处撑开裂缝
    ui.refreshUI();
  } else if (state.step === 2 && stepGateMet()) {
    state.step = 3;
    // 吹干步不清网格：毛巾留下的半干原样带进来，吹风机逐块吹到 0
    state.wetAvgStart3 = state.wet;
    if (state.lying) actions.startGetUp();
    model.playAnim('Idle', 0.45); // 回站立
    ui.refreshUI();
  } else if (state.step === 3 && stepGateMet()) {
    completeGame();
  }
}
function completeGame() {
  state.done = true;
  state.mode = 'showcase';
  state.scrubbing = false;
  if (state.lying || state.gettingUp) {
    state.lying = false;
    state.gettingUp = false;
    actions.resetPose();
  }
  sceneApi.controls.enabled = true;
  ui.refreshUI();
  // ---- 展示动画：闭眼 + 欢快张嘴连叫两声 + 开心跳两下 ----
  gaze.eyeCtl.happyClose = true;
  playBark(2);
  gaze.triggerBark(clock.elapsedTime, 2, 0.45);
  model.celebrateQueue = [];
  model.playAnim('HappyJump', 0.3);
  ui.burstHearts();
  // HappyJump 一遍约 2 秒，正好跳两下；跳完转到开心张嘴正脸，定格拍快照
  setTimeout(() => {
    gaze.eyeCtl.happyClose = false;
    gaze.eyeCtl.faceCloseUntil = clock.elapsedTime + 0.4;
    model.playAnim('Bark', 0.25);
    playBark(1);
    gaze.triggerBark(clock.elapsedTime, 2, 0.44);
  }, 2100);
  setTimeout(() => { takeSnapshot(); }, 2750);
}
// 把当前画面定格成照片：渲染一帧后立刻读 canvas（同一任务内读取不需要 preserveDrawingBuffer）
function takeSnapshot() {
  let url = null;
  try {
    sceneApi.renderer.render(sceneApi.scene, sceneApi.camera);
    url = sceneApi.renderer.domElement.toDataURL('image/png');
  } catch (err) { console.warn('快照失败', err); }
  const secs = Math.max(0, Math.round((performance.now() - state.washStartAt) / 1000));
  ui.showPhoto(url, secs);
  state.mode = 'photo';
  ui.refreshUI();
}
function resetWash() {
  state.cleanliness = dirt.generate();
  state.wet = wetness.fill(0);
  state.step = 1; state.done = false; state.mode = 'wash';
  state.lying = false; state.gettingUp = false; state.petting = false;
  gaze.eyeCtl.happyClose = false;
  gaze.eyeCtl.faceLiftStart = -1;
  gaze.eyeCtl.barkStart = -1;
  actions.resetPose();
  state.wetAvgStart2 = 1; state.wetAvgStart3 = 0.62;
  state.scrub = [0, 0, 0, 0];
  state.zoneScrub = { 2: { front: 0, right: 0, back: 0, left: 0 }, 3: { front: 0, right: 0, back: 0, left: 0 } };
  state.washStartAt = performance.now();
  if (model.animActions.SideLie) { model.animActions.SideLie.timeScale = 1; model.animActions.SideLie.paused = false; }
  model.playAnim('Idle', 0.3);
  ui.showWashPanels();
  ui.refreshUI();
}
function enterPetMode() {
  state.mode = 'pet';
  state.lying = false; state.gettingUp = false;
  gaze.eyeCtl.happyClose = false;
  gaze.eyeCtl.barkStart = -1;
  actions.resetPose();
  if (model.animActions.SideLie) { model.animActions.SideLie.timeScale = 1; model.animActions.SideLie.paused = false; }
  model.playAnim('Idle', 0.35);
  ui.showPetPanel();
}

/* ================= 主循环 ================= */
let lastCleanCheck = 0;
let airDryAcc = 0;
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;
  // 1. 骨骼动画推进
  if (model.mixer) model.mixer.update(dt);
  // 2. 行为动作（躺下变速/计时、起身两阶段）+ 四肢/脚腕/脊椎自然微弯叠加（快照）
  actions.update(t);
  actions.applyPose(t, dt);
  // 3. 输入射线分发（至多一次蒙皮射线检测，落在微弯后的真实肢体位置上）
  input.processPending();
  // 4. 眨眼 + 目光与张嘴下颌角叠加（绝对量，快照在 gaze 内部）
  gaze.update({ now: t, dt, headLead: actions.headLead(t) });
  // 4.5 第 3 步（吹干）自然风干：即使玩家不吹，也会随时间缓慢风干（约 2 秒推进 1% 吹干进度）
  if (state.mode === 'wash' && !state.done && state.step === 3) {
    airDryAcc += dt;
    if (airDryAcc >= 0.25) {
      const span = Math.max(0.20, state.wetAvgStart3 - GATE.wet3);
      // 每秒推进 0.5% 吹干跨度（即 2 秒 1%），均匀作用于贴皮湿度体素，四面与毛色同步自然变干
      wetness.evaporate(span * 0.005 * airDryAcc);
      airDryAcc = 0;
    }
  } else {
    airDryAcc = 0;
  }
  // 5. 网格节流刷新：上传纹理 + 重算清洁度/湿度 + 查过关
  if ((dirt.dirty || wetness.dirty) && t - lastCleanCheck > 0.2) {
    lastCleanCheck = t;
    if (dirt.dirty) state.cleanliness = dirt.refresh();
    if (wetness.dirty) state.wet = wetness.refresh();
    ui.refreshUI();
    checkStepDone();
  }
  // 6. 工具显隐、水管摆位与落点水花 + 湿毛区域水滴下落（擦干完成后即结束）
  const toolActive = tools.updateFrame({
    mode: state.mode, done: state.done, step: state.step,
    scrubbing: state.scrubbing, t, dt,
    camera: sceneApi.camera, controlsTarget: sceneApi.controls.target,
  });
  if (state.mode === 'wash' && !state.done && (state.step === 1 || state.step === 2)) {
    tools.updateWetDrips(dt, model.dogMesh, wetness.sampleLocal, state.wet);
  }
  // 7. 毛发 uniforms：飘动只认吹风机真在吹；压伏吹风弱于水流/毛巾
  const flutterTarget = (state.mode === 'wash' && state.step === 3 && state.scrubbing) ? 1 : 0;
  const pushTarget = toolActive ? (state.step === 3 ? 0.55 : 1.0) : (state.petting ? 0.8 : 0);
  fur.update({ t, dt, wet: state.wet, done: state.done, flutterTarget, pushTarget });
  // 8. 环境动画 + 呼吸/重量层 + 粒子 + 视角阻尼
  sceneApi.updateAmbient(t, dt);
  const breath = Math.sin(t * 1.8);
  model.dogGroup.scale.set(1 + breath * 0.006, 1 + breath * 0.013, 1 + breath * 0.006);
  const w = actions.weightOffset(t);
  model.dogGroup.position.y = sceneApi.PLATFORM_TOP + w.y;
  model.dogGroup.rotation.x = w.rotX;
  model.dogGroup.rotation.z = w.rotZ;
  tools.updateParticles(dt);
  sceneApi.controls.update();
  // 9. 渲染 + 自适应画质
  const t0 = performance.now();
  sceneApi.renderer.render(sceneApi.scene, sceneApi.camera);
  sceneApi.adaptQuality(performance.now() - t0, model.shellMeshes);
  // 10. 逆序还原 Neck/Head/Jaw 与四肢/脊椎的纯动画姿态，绝不留在骨骼上逐帧累积
  gaze.restorePose();
  actions.restorePose();
}

/* ================= 诊断钩子（供检查/自动化读状态） ================= */
window.__beagle = {
  state,
  getCleanliness: () => state.cleanliness,
  playAnim: (name, fade) => model.playAnim(name, fade),
  playBark: (count = 1) => { playBark(count); gaze.triggerBark(clock.elapsedTime, count, 0.44); },
  reactFace: () => gaze.reactFace(clock.elapsedTime),
  reactBelly: () => actions.reactBelly(clock.elapsedTime),
  get blinkAmt() { return gaze.eyeCtl.amt; },
  get lookYaw() { return gaze.eyeCtl.lookYaw; },
  completeGame,
  enterPetMode,
  takeSnapshot,
  get currentAnim() { return model.currentAnimName; },
  get animations() { return Object.keys(model.animActions); },
  // 测试用：直接读整只狗的场景子树（骨骼、眼球、壳层都在里面）
  get scene() { return model.dogGroup; },
  // 测试用：把当前动画直接跳到指定秒数并立即应用姿态（软渲染帧率太低时跳过等待）
  setAnimTime(t) {
    if (!model.currentAnimAction) return false;
    model.currentAnimAction.time = t;
    if (model.mixer) model.mixer.update(0);
    return true;
  },
  getAnimTime() { return model.currentAnimAction ? model.currentAnimAction.time : -1; },
};
window.__beagleDiag = {
  get pixelRatio() { return sceneApi.renderer.getPixelRatio(); },
  get shellCount() { return model.shellMeshes.filter((s) => s.visible).length; },
  get activeShellCount() { return model.shellMeshes.filter((s) => s.visible).length; },
  get totalShellCount() { return sceneApi.SHELL_COUNT; },
  get anisotropy() { return sceneApi.maxAnisotropy; },
  get maxAnisotropy() { return sceneApi.maxAnisotropy; },
  get degraded() { return sceneApi.degradedEver; },
  get hasDegraded() { return sceneApi.degradedEver; },
  get degradeLevel() { return sceneApi.degradeLevel; },
  get isSoftwareGL() { return sceneApi.isSoftwareGL; },
  get dirtRes() { return GRID_RES; },
  get cleanGate1() { return GATE.clean1; },
  get furLengthDry() { return FUR_LEN_DRY; },
  get furLengthWet() { return FUR_LEN_WET; },
  get tools() { return { gun: tools.gunGroup.visible, jet: tools.jetMesh.visible, towel: tools.towelGroup.visible, dryer: tools.dryerGroup.visible }; },
  get zones() { return JSON.parse(JSON.stringify(state.zoneScrub)); },
  get wetAvg() { return state.wet; },
  get zoneWet() { return Object.assign({}, wetness.zoneWetAvg); },
  get towelFrac() { return wetness.stepFrac(2, TOWEL_GATE_AVG, state.wetAvgStart2); },
  get dryerFrac() { return wetness.stepFrac(3, GATE.wet3, state.wetAvgStart3); },
  get stepGateMet() { return stepGateMet(); },
  get stepProgress() { return stepProgress(); },
  get zonesWetDone() { return wetness.zonesDone(state.step === 3 ? 3 : 2); },
  get activePointerCount() { return input.activePointerCount; },
  get wetHalf() { return WET_HALF; },
  get towelGateAvg() { return TOWEL_GATE_AVG; },
  get hosePos() { return tools.gunGroup.position.toArray(); },
  get hoseAimPos() { return tools.hoseAim.toArray(); },
  get pushAmt() { return fur.sharedUniforms.uPushAmt.value; },
  get animations() { return Object.keys(model.animActions); },
  get currentAnim() { return model.currentAnimName; },
  get eyes() {
    return EYES.map((e) => ({ name: e.name, center: e.center.slice(), normal: e.normal.slice(), uv: e.uv.slice(), radius: EYE_R, sink: EYE_SINK }));
  },
  // 眼球在 Head 骨骼下的局部坐标（attach 换算后的结果，供核对）
  get eyesHeadLocal() { return model.eyeGroups.map((g) => g.position.toArray()); },
  // Head 骨的世界四元数与目光量：躺下时目光量应衰减到 0、头姿态应与纯动画一致
  get headWorldQuat() {
    if (!model.headBone) return null;
    const q = model.headBone.getWorldQuaternion(new THREE.Quaternion());
    return [q.x, q.y, q.z, q.w];
  },
  get lookState() { return gaze.lookState; },
  // 最近一次碰脸反应的时刻与闭眼截止时刻：躺姿下冲脸/摸脸后应有更新
  get faceReact() { return gaze.faceReact; },
  get liePoseBlend() { return actions.poseBlend; },
  get jawOpen() { return gaze.eyeCtl.jawOpen; },
  // 蒙皮权重修复的实测结果：焊合组数、头颈区重映射顶点数、后脑链权重、下颌拆分与口腔缝合边数
  get skinRemap() { return Object.assign({}, model.skinRemapInfo); },
  // 骨骼 Rest Pose 缓存是否就绪（骨名 -> 初始姿态）
  get restPoseBones() { return Array.from(model.restPose.keys()); },
};

/* ================= 启动 ================= */
model.load().then(() => {
  state.washStartAt = performance.now();
  state.cleanliness = dirt.cleanliness;
  state.wet = wetness.wet;
  ui.hideLoading();
  ui.refreshUI();
}).catch((err) => {
  console.error(err);
  ui.showLoadingError('小比格没能接过来', '模型加载失败，请刷新页面再试。');
});
animate();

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
import { createModel, EYES, EYE_R, EYE_SINK, PAWS } from './model.js';
import { createGaze } from './gaze.js';
import { createActions } from './actions.js';
import { createDynamics } from './dynamics.js';
import { createInput } from './input.js';
import { createUI } from './ui.js';
import {
  playBark, playHowl, playStepSwitch, initAudio, prefetchAudioAssets,
  toggleBgmMute, toggleSfxMute, isBgmMuted, isSfxMuted,
  updateToolAudio, stopToolAudio,
} from './audio.js';
import { GRID_RES, bindLocalFromHit, worldDirToLocal, isFaceLocal, isBellyLocal, zoneOf } from './grid.js';

/* ================= 游戏状态 ================= */
const state = {
  step: 1,               // 当前选中的工具：1 冲洗 / 2 擦干 / 3 吹干（支持自由来回切换）
  done: false,
  mode: 'wash',          // 'wash' 洗澡 / 'showcase' 结尾展示 / 'pet' 抚摸
  lying: false,          // 是否正侧躺露肚皮
  gettingUp: false,      // 是否正在播起身（StandUp）
  petting: false,        // 抚摸模式下是否按住在摸
  washStartAt: 0,        // 本轮洗澡开始时刻（照片上写用时）
  wet: 0,                // 0 干爽 ~ 1 湿透
  peakWet: 0,            // 冲洗累计达到过的最高全身湿度（切去擦干/吹干再切回时不倒退）
  cleanliness: 0,        // 0 ~ 1
  scrub: [0, 0, 0, 0],   // 每一步在狗身上的独立拖动累计（模型本地空间距离）
  // 擦干 / 吹干按面累计：正面 / 右侧 / 背面 / 左侧各自擦/吹了多少
  zoneScrub: { 2: { front: 0, right: 0, back: 0, left: 0 }, 3: { front: 0, right: 0, back: 0, left: 0 } },
  stepDone: { 1: false, 2: false, 3: false },          // 三步各自当前是否已达标
  stepAutoAdvanced: { 1: false, 2: false, 3: false },  // 仅首次完成某步时自动引导至下一未完成步，避免来回切换时跟玩家抢焦点
  scrubbing: false,
  wetAvgStart2: 1,       // 进入擦干步时的参考起始湿度
  wetAvgStart3: 0.62,    // 进入吹干步时的参考起始湿度
};
const STEP_NAMES = { 1: '冲洗', 2: '擦干', 3: '吹干' };
// 三步各自独立累计的门槛（支持自由切换、互不清空进度，且保持泥污/湿度物理一致性）：
// - 冲洗（step 1）：泥斑冲干净（cleanliness >= 0.88）+ 充分打湿过（peakWet >= 0.45）+ 冲洗量达标
// - 擦干（step 2）：毛巾擦拭总量 & 至少 3 个面各自擦到位，且当前毛发湿度已被擦到半干线（<= 0.62）
// - 吹干（step 3）：吹风总量 & 至少 3 个面各自吹到位，且当前毛发湿度已彻底干爽（<= 0.16）
// 三步同时达标时触发结尾庆祝与宝丽来合影（中途切回冲洗再次弄湿狗身时，湿度实时反映，不会误判干爽过关）。
const GATE = {
  clean1: 0.88, wet1: 0.45, scrub1: 2.5,
  scrub2: 2.8, zoneScrub2: 0.35,
  wet3: 0.16, scrub3: 3.6, zoneScrub3: 0.45,
};
const TOWEL_GATE_AVG = ZONE_WET_DONE[2];

/* ================= 模块组装 ================= */
const clock = new THREE.Clock();
const sceneApi = createScene(document.getElementById('scene'));
const fur = createFur({ eyeCenters: EYES.map((e) => e.center), pawCenters: PAWS.map((p) => p.center) });
const dirt = createDirt();
const wetness = createWetness();
const tools = createTools(sceneApi.scene, sceneApi.PLATFORM_TOP);
const model = createModel({ sceneApi, fur, dirt, wetness, modelUrl: './assets/beagle.glb' });
const gaze = createGaze({ state, camera: sceneApi.camera, model });
const actions = createActions({ state, model, now: () => clock.elapsedTime });
const dynamics = createDynamics({ state, model });
model.setAnimFinishedHandler(actions.handleAnimFinished);
initAudio();
const ui = createUI({
  state,
  getStepProgress: (s) => stepProgress(s),
  isStepDone: (s) => stepGateMet(s),
  isZoneDone: (s, k) => zoneDoneForStep(s, k),
  onSelectStep: (s) => selectStep(s, true),
  onResetView: () => sceneApi.resetCameraView(),
  onToggleBgm: () => toggleBgmMute(),
  onToggleSfx: () => toggleSfxMute(),
  getBgmMuted: () => isBgmMuted(),
  getSfxMuted: () => isSfxMuted(),
  onReset: () => resetWash(),
  onPet: () => enterPetMode(),
});
const input = createInput({
  canvas: sceneApi.renderer.domElement,
  camera: sceneApi.camera,
  sceneApi, model, state,
  // input 只管手势与射线，命中后的业务在这里分发；返回新的 lastLocal
  onHit: (hit, lastLocal) => {
    isHittingDog = true;
    if (state.mode === 'pet') return applyPet(hit, lastLocal);
    if (!state.done) return applyScrub(hit, lastLocal);
    return lastLocal;
  },
  onMiss: (raycaster) => {
    isHittingDog = false;
    releaseFaceHoldOnly(clock.elapsedTime);
    if (state.mode === 'wash' && !state.done && raycaster) {
      tools.positionForAir(state.step, raycaster.ray, sceneApi.camera, sceneApi.controls.target);
    }
  },
  onBlink: () => gaze.triggerBlink(clock.elapsedTime),
  onGestureEnd: () => {
    isHittingDog = false;
    tools.resetFlow();
    scrubFrameMoved = 0;
    scrubSpeedSmooth = 0;
    releaseTouchTargets(clock.elapsedTime);
  },
});
window.addEventListener('resize', () => sceneApi.resize());

/* ================= 命中业务：抚摸 / 洗澡 ================= */
// 碰脸与碰右侧身子持续态：
// 1) 同一次按住拖动期间，交互点首次碰到头部时叫一声+张嘴一次+闭眼；手指不松开来回擦洗（哪怕滑出头部边缘再扫回头部）均不再重复叫，仅在回到脸部时保持闭眼；松手后再次触摸才重新允许叫声。
// 2) 交互点停留在或轻扫在右侧身子区域内累计满 1.0 秒即触发侧躺（轻微滑出边缘有短瞬宽容）。
const BELLY_LIE_HOLD_SEC = 1.0;
let isHittingDog = false;
let isTouchingFace = false;
let faceBarkedInGesture = false;
let isTouchingBelly = false;
let bellyHoldSec = 0;
let bellyMissSec = 0;

function handleFaceTouch(nowT) {
  if (gaze.reactFace(nowT)) {
    dynamics.triggerHappyTail(nowT);
  } else {
    dynamics.sustainHappyTail(nowT);
  }
}

function handleBellyTouch(nowT) {
  actions.reactBelly(nowT);
  if (state.lying || state.gettingUp) dynamics.cancelHappyTail();
}

// 仅离开狗身/空白处时立刻解除闭眼与当前肚皮命中标记，保留 faceBarkedInGesture 与 bellyHoldSec 供同一次手势延续
function releaseFaceHoldOnly(nowT) {
  if (isTouchingFace) {
    isTouchingFace = false;
    gaze.setFaceHold(false, nowT);
  }
  isTouchingBelly = false;
}

function releaseTouchTargets(nowT) {
  releaseFaceHoldOnly(nowT);
  faceBarkedInGesture = false;
  bellyHoldSec = 0;
  bellyMissSec = 0;
}

function updateBodyTouchState(local, nowT) {
  const onFace = isFaceLocal(local);
  const onBelly = !onFace && isBellyLocal(local);

  if (onFace) {
    if (!isTouchingFace) {
      isTouchingFace = true;
      if (!faceBarkedInGesture) {
        faceBarkedInGesture = true;
        handleFaceTouch(nowT);
      } else {
        gaze.setFaceHold(true, nowT);
        dynamics.sustainHappyTail(nowT);
      }
    } else {
      gaze.setFaceHold(true, nowT);
      dynamics.sustainHappyTail(nowT);
    }
  } else if (isTouchingFace) {
    isTouchingFace = false;
    gaze.setFaceHold(false, nowT);
  }

  isTouchingBelly = onBelly;
}

function applyPet(hit, lastLocal) {
  const local = bindLocalFromHit(hit, model.dogMesh);
  const now = clock.elapsedTime;
  updateBodyTouchState(local, now);
  let dirLocal = null;
  fur.setToolForce(local, null);
  if (lastLocal) {
    const d = local.distanceTo(lastLocal);
    if (d > 0.004) {
      dirLocal = local.clone().sub(lastLocal).normalize();
      fur.setToolForce(null, dirLocal);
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
  dynamics.applyToolImpulse({ now, local, pushDirLocal: dirLocal, step: 0, mode: state.mode });
  return local;
}

function applyScrub(hit, lastLocal) {
  const local = bindLocalFromHit(hit, model.dogMesh);
  // 碰脸（持续闭眼+首触叫一声）/ 碰白肚皮（持续 1.5s 侧躺）在三个步骤里都生效
  const nowT = clock.elapsedTime;
  updateBodyTouchState(local, nowT);
  let moved = 0;
  if (lastLocal) moved = local.distanceTo(lastLocal);
  // 记录本帧在狗身上的拖动增量，供毛巾擦干/流水/吹风机连续音效实时响应手速
  if (moved > 0.001) {
    scrubFrameMoved += moved;
    lastScrubMoveAt = nowT;
  } else if (!lastLocal && state.step === 2) {
    // 毛巾刚贴到毛上时给一次极轻的起手摩擦感
    scrubFrameMoved += 0.022;
    lastScrubMoveAt = nowT;
  }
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
      // 喷到哪儿哪儿变湿：范围比去泥大一圈，自由切换模式下也不靠强行 fill(1) 覆盖其他步进度
      wetness.modifyAt(p, 0.15, 0.62, 'add', 0);
    }
  } else if (state.step === 1) {
    dirt.eraseAt(local, 0.072, 0.38);
    wetness.modifyAt(local, 0.15, 0.62, 'add', 0);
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
  dynamics.applyToolImpulse({ now: nowT, local, pushDirLocal, step: state.step, mode: state.mode });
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

/* ================= 步骤自由切换与独立进度 ================= */
const ZONES = ['front', 'right', 'back', 'left'];

// 某一面在指定步骤（2 擦干 / 3 吹干）是否已达标：必须既实际操作过这一面，且该面毛发湿度确实降到门槛下
function zoneDoneForStep(step, k) {
  if (step === 2) {
    return state.zoneScrub[2][k] >= GATE.zoneScrub2 && wetness.zoneWetAvg[k] <= ZONE_WET_DONE[2];
  }
  if (step === 3) {
    return state.zoneScrub[3][k] >= GATE.zoneScrub3 && wetness.zoneWetAvg[k] <= ZONE_WET_DONE[3];
  }
  return false;
}

function zonesClearedCount(step) {
  let n = 0;
  for (let i = 0; i < ZONES.length; i++) {
    if (zoneDoneForStep(step, ZONES[i])) n++;
  }
  return n;
}

// 指定步骤（默认当前步）的硬门槛是否全部满足
function stepGateMet(step = state.step) {
  if (step === 1) {
    return state.cleanliness >= GATE.clean1 && state.peakWet >= GATE.wet1 && state.scrub[1] >= GATE.scrub1;
  }
  if (step === 2) {
    return state.wet <= TOWEL_GATE_AVG && state.scrub[2] >= GATE.scrub2 && zonesClearedCount(2) >= ZONE_NEED;
  }
  if (step === 3) {
    return state.wet <= GATE.wet3 && state.scrub[3] >= GATE.scrub3 && zonesClearedCount(3) >= ZONE_NEED;
  }
  return false;
}

// 每一步各自独立的进度 0~1（切换步骤互不覆盖；若重新冲湿狗身，擦干/吹干会如实反映剩余待干进度）
function stepProgress(step = state.step) {
  let raw = 0;
  if (step === 1) {
    raw = Math.min(
      1,
      0.50 * Math.min(1, state.cleanliness / GATE.clean1) +
      0.25 * Math.min(1, state.peakWet / GATE.wet1) +
      0.25 * Math.min(1, state.scrub[1] / GATE.scrub1)
    );
  } else if (step === 2) {
    const scrubFrac = Math.min(1, state.scrub[2] / GATE.scrub2);
    const zoneFrac = Math.min(1, zonesClearedCount(2) / ZONE_NEED);
    const workFrac = 0.55 * scrubFrac + 0.45 * zoneFrac;
    if (state.wet <= TOWEL_GATE_AVG) {
      raw = workFrac;
    } else {
      const refStart = Math.max(state.wetAvgStart2, state.peakWet, 0.85);
      const wetFrac = THREE.MathUtils.clamp((refStart - state.wet) / Math.max(0.15, refStart - TOWEL_GATE_AVG), 0, 1);
      raw = workFrac * (0.45 + 0.55 * wetFrac);
    }
  } else if (step === 3) {
    const scrubFrac = Math.min(1, state.scrub[3] / GATE.scrub3);
    const zoneFrac = Math.min(1, zonesClearedCount(3) / ZONE_NEED);
    const workFrac = 0.55 * scrubFrac + 0.45 * zoneFrac;
    if (state.wet <= GATE.wet3) {
      raw = workFrac;
    } else {
      const refStart = Math.max(state.wetAvgStart3, state.peakWet, 0.55);
      const wetFrac = THREE.MathUtils.clamp((refStart - state.wet) / Math.max(0.15, refStart - GATE.wet3), 0, 1);
      raw = workFrac * (0.45 + 0.55 * wetFrac);
    }
  }
  // 任一硬门槛没过，显示最多 99%，只有真的达标了才给 100%
  if (!state.done && !stepGateMet(step)) return Math.min(raw, 0.99);
  return raw;
}

// 玩家主动点击顶部按钮或系统顺滑引导时切换当前工具步骤，绝不清空其他步累计进度
function selectStep(targetStep, fromUser = false) {
  if (state.done || state.mode !== 'wash') return;
  const next = Number(targetStep);
  if (next !== 1 && next !== 2 && next !== 3) return;
  if (state.step === next) return;
  state.step = next;
  state.scrubbing = false;
  isHittingDog = false;
  scrubFrameMoved = 0;
  scrubSpeedSmooth = 0;
  releaseTouchTargets(clock.elapsedTime);
  tools.resetFlow();
  if (fromUser) playStepSwitch(next);
  if (next === 2) {
    state.wetAvgStart2 = Math.max(state.wet, TOWEL_GATE_AVG + 0.18);
  } else if (next === 3) {
    state.wetAvgStart3 = Math.max(state.wet, GATE.wet3 + 0.25);
    if (state.lying) actions.startGetUp();
    if (model.currentAnimName !== 'Idle') model.playAnim('Idle', 0.45);
  }
  ui.refreshUI();
}

function checkStepDone() {
  if (state.done) return;
  const d1 = stepGateMet(1);
  const d2 = stepGateMet(2);
  const d3 = stepGateMet(3);
  state.stepDone[1] = d1;
  state.stepDone[2] = d2;
  state.stepDone[3] = d3;

  // 三步全部达标（干净、已充分擦干并彻底吹干）才触发结局庆祝与宝丽来快照
  if (d1 && d2 && d3) {
    completeGame();
    return;
  }

  // 正常游玩体验：某一步首次达标时自动帮玩家切到下一个尚未完成的步骤；
  // 之后如果玩家主动切回已完成的步骤补洗/玩水，不再强行抢走焦点
  if (state.step === 1 && d1 && !state.stepAutoAdvanced[1]) {
    state.stepAutoAdvanced[1] = true;
    selectStep(!d2 ? 2 : 3);
  } else if (state.step === 2 && d2 && !state.stepAutoAdvanced[2]) {
    state.stepAutoAdvanced[2] = true;
    selectStep(!d3 ? 3 : 1);
  } else if (state.step === 3 && d3 && !state.stepAutoAdvanced[3]) {
    state.stepAutoAdvanced[3] = true;
    selectStep(!d1 ? 1 : 2);
  }
}
let celebrateTimers = [];
function clearCelebrateTimers() {
  for (const id of celebrateTimers) clearTimeout(id);
  celebrateTimers = [];
}

function completeGame() {
  clearCelebrateTimers();
  stopToolAudio();
  isHittingDog = false;
  releaseTouchTargets(clock.elapsedTime);
  scrubFrameMoved = 0;
  scrubSpeedSmooth = 0;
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
  // ---- 洗完澡展示演出：先开心跳起撒爱心 -> 站稳昂首仰天长啸一声悠长“嗷呜呜呜~” -> 定格宝丽来合影 ----
  gaze.eyeCtl.happyClose = true;
  model.celebrateQueue = [];
  model.playAnim('HappyJump', 0.28);
  ui.burstHearts();
  // 跳完落地后（约 1.15s）昂首向天发出一声绵长清亮的比格长啸“嗷呜呜呜~”
  celebrateTimers.push(setTimeout(() => {
    if (state.mode !== 'showcase') return;
    model.playAnim('Idle', 0.25);
    gaze.eyeCtl.happyClose = true;
    playHowl();
    gaze.triggerHowl(clock.elapsedTime, 2.08);
    dynamics.triggerHappyTail(clock.elapsedTime);
  }, 1150));
  // 长啸高光尾声定格拍宝丽来快照（完整听完后半段浑厚“嗷呜呜~”且定格时小比格幸福仰头微笑）
  celebrateTimers.push(setTimeout(() => {
    if (state.mode !== 'showcase') return;
    takeSnapshot();
  }, 3150));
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
  clearCelebrateTimers();
  stopToolAudio();
  isHittingDog = false;
  releaseTouchTargets(clock.elapsedTime);
  scrubFrameMoved = 0;
  scrubSpeedSmooth = 0;
  state.cleanliness = dirt.generate();
  state.wet = wetness.fill(0);
  state.peakWet = 0;
  state.step = 1; state.done = false; state.mode = 'wash';
  state.lying = false; state.gettingUp = false; state.petting = false;
  gaze.eyeCtl.happyClose = false;
  gaze.eyeCtl.faceLiftStart = -1;
  gaze.eyeCtl.barkStart = -1;
  gaze.eyeCtl.howlStart = -1;
  actions.resetPose();
  dynamics.reset();
  state.wetAvgStart2 = 1; state.wetAvgStart3 = 0.62;
  state.scrub = [0, 0, 0, 0];
  state.zoneScrub = { 2: { front: 0, right: 0, back: 0, left: 0 }, 3: { front: 0, right: 0, back: 0, left: 0 } };
  state.stepDone = { 1: false, 2: false, 3: false };
  state.stepAutoAdvanced = { 1: false, 2: false, 3: false };
  state.washStartAt = performance.now();
  if (model.animActions.SideLie) { model.animActions.SideLie.timeScale = 1; model.animActions.SideLie.paused = false; }
  model.playAnim('Idle', 0.3);
  ui.showWashPanels();
  ui.refreshUI();
}
function enterPetMode() {
  clearCelebrateTimers();
  stopToolAudio();
  isHittingDog = false;
  releaseTouchTargets(clock.elapsedTime);
  scrubFrameMoved = 0;
  scrubSpeedSmooth = 0;
  state.mode = 'pet';
  state.lying = false; state.gettingUp = false;
  gaze.eyeCtl.happyClose = false;
  gaze.eyeCtl.barkStart = -1;
  gaze.eyeCtl.howlStart = -1;
  actions.resetPose();
  dynamics.reset();
  if (model.animActions.SideLie) { model.animActions.SideLie.timeScale = 1; model.animActions.SideLie.paused = false; }
  model.playAnim('Idle', 0.35);
  ui.showPetPanel();
}

/* ================= 主循环 ================= */
let lastCleanCheck = 0;
let airDryAcc = 0;
let scrubFrameMoved = 0;
let scrubSpeedSmooth = 0;
let lastScrubMoveAt = -10;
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
  // 4.2 若玩家按住水柱/吹风机停在狗身上，持续向耳朵输送水流/气流物理激励；
  // 同时推进“持续碰脸保持闭眼”与“在右侧整块白肚皮区域内持续停留/移动满 1.5 秒触发躺下”计时
  const holdingActive = state.scrubbing && ((state.mode === 'wash' && !state.done) || state.mode === 'pet');
  if (holdingActive) {
    if (isTouchingFace) {
      gaze.setFaceHold(true, t);
      dynamics.sustainHappyTail(t);
    }
    if (isTouchingBelly && !state.lying && !state.gettingUp && state.mode !== 'showcase') {
      bellyMissSec = 0;
      bellyHoldSec += dt;
      if (bellyHoldSec >= BELLY_LIE_HOLD_SEC) {
        bellyHoldSec = 0;
        bellyMissSec = 0;
        isTouchingBelly = false;
        handleBellyTouch(t);
      }
    } else if (!isTouchingBelly && bellyHoldSec > 0) {
      // 在整块白肚皮区域内滑动时若短瞬滑出边缘（<=0.25s），保留已累计计时不立刻清零；
      // 离开超过 0.25s 后再缓慢回退，让区域停留 1.5s 触发躺下自然顺手
      bellyMissSec += dt;
      if (bellyMissSec > 0.25) {
        bellyHoldSec = Math.max(0, bellyHoldSec - dt * 1.1);
      }
    }
    if (isHittingDog) {
      dynamics.applyToolImpulse({
        now: t,
        local: fur.sharedUniforms.uHitLocal.value,
        pushDirLocal: fur.sharedUniforms.uPushDir.value,
        step: state.step,
        mode: state.mode,
      });
    }
  } else if (isTouchingFace || isTouchingBelly || bellyHoldSec > 0) {
    releaseTouchTargets(t);
  }
  // 4.3 大耳朵物理反馈 + 尾巴常态微垂慢摇/碰脸开心上扬/躺下切回常规态（快照在 dynamics 内部）
  dynamics.update({ now: t, dt, poseBlend: actions.poseBlend, lookYaw: gaze.eyeCtl.lookYaw });
  // 4.5 第 3 步（吹干）自然风干：仅当小狗身上有水分时缓慢自然蒸发
  if (state.mode === 'wash' && !state.done && state.step === 3 && state.wet > 0.005) {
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
    if (wetness.dirty) {
      state.wet = wetness.refresh();
      if (state.wet > state.peakWet) state.peakWet = state.wet;
    }
    checkStepDone();
    ui.refreshUI();
  }
  // 6. 工具显隐、水管摆位与落点水花 + 湿毛区域水滴下落（只要毛还较湿就会自然滴水）
  const toolActive = tools.updateFrame({
    mode: state.mode, done: state.done, step: state.step,
    scrubbing: state.scrubbing, t, dt,
    camera: sceneApi.camera, controlsTarget: sceneApi.controls.target,
  });
  // 6.5 实时更新连续洗澡音效（流水声 / 毛巾擦干声 / 吹风机声）：按住且切步/松手自动平滑淡入淡出
  const recentlyMoved = (t - lastScrubMoveAt) < 0.09;
  const rawSpeed = (toolActive && recentlyMoved)
    ? THREE.MathUtils.clamp((scrubFrameMoved / Math.max(dt, 0.008)) / 1.35, 0, 1)
    : 0;
  scrubFrameMoved = 0;
  const speedRate = rawSpeed > scrubSpeedSmooth ? 18 : 14;
  scrubSpeedSmooth += (rawSpeed - scrubSpeedSmooth) * (1 - Math.exp(-dt * speedRate));
  if (scrubSpeedSmooth < 0.004 && rawSpeed === 0) scrubSpeedSmooth = 0;
  updateToolAudio({ active: toolActive, step: state.step, speed: scrubSpeedSmooth, dt });
  if (state.mode === 'wash' && !state.done && state.wet > 0.35) {
    tools.updateWetDrips(dt, model.dogMesh, wetness.sampleLocal, state.wet);
  }
  // 7. 毛发 uniforms：飘动与压伏仅在工具实际命中狗身时生效，喷在空白处不误压狗毛
  const flutterTarget = (state.mode === 'wash' && state.step === 3 && state.scrubbing && isHittingDog) ? 1 : 0;
  const pushTarget = (toolActive && isHittingDog) ? (state.step === 3 ? 0.55 : 1.0) : (state.petting && isHittingDog ? 0.8 : 0);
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
  // 10. 严格逆序还原 dynamics -> gaze -> actions 的纯动画姿态，绝不留在骨骼上逐帧累积
  dynamics.restorePose();
  gaze.restorePose();
  actions.restorePose();
}

/* ================= 诊断钩子（供检查/自动化读状态） ================= */
window.__beagle = {
  state,
  selectStep,
  getCleanliness: () => state.cleanliness,
  playAnim: (name, fade) => model.playAnim(name, fade),
  playBark: (count = 1) => { playBark(count); gaze.triggerBark(clock.elapsedTime, count, 0.44); },
  playHowl: () => { playHowl(); gaze.triggerHowl(clock.elapsedTime, 2.08); dynamics.triggerHappyTail(clock.elapsedTime); },
  reactFace: () => handleFaceTouch(clock.elapsedTime),
  reactBelly: () => handleBellyTouch(clock.elapsedTime),
  get tailHappyAmt() { return dynamics.happyAmt; },
  get earState() { return dynamics.earState; },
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
  get stepsProgress() { return { 1: stepProgress(1), 2: stepProgress(2), 3: stepProgress(3) }; },
  get stepsDone() { return { 1: stepGateMet(1), 2: stepGateMet(2), 3: stepGateMet(3) }; },
  get zonesWetDone() { return zonesClearedCount(state.step === 3 ? 3 : 2); },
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
function startModelLoad() {
  ui.setLoadingProgress(15, '正在接小比格来后花园洗澡…', '已就绪，开始下载小比格模型');
  let audioPrefetched = false;
  model.load((pct, title, sub) => {
    ui.setLoadingProgress(pct, title, sub);
    // 模型字节一下载完（进入本地解析/编译阶段）就提前并发拉取真实狗叫 MP3，确保开局首触即可出真狗声
    if (!audioPrefetched && pct >= 84) {
      audioPrefetched = true;
      prefetchAudioAssets();
    }
  }).then(() => {
    state.washStartAt = performance.now();
    state.cleanliness = dirt.cleanliness;
    state.wet = wetness.wet;
    ui.setLoadingProgress(100, '准备完成！', '欢迎来到午后小花园');
    ui.hideLoading();
    ui.refreshUI();
    // 游戏启动就绪后，屏幕中上部依次弹出两条操作提示对话框
    ui.showStartupGuide();
    // 首屏模型就绪后再静默预拉真实比格犬音频，避免与模型抢占首屏带宽
    prefetchAudioAssets();
  }).catch((err) => {
    console.error(err);
    ui.showLoadingError('小比格路上堵车啦', '网络不太稳定，点下方按钮重试即可。', () => {
      const btn = document.getElementById('loading-retry');
      if (btn) btn.style.display = 'none';
      startModelLoad();
    });
  });
}
startModelLoad();
animate();

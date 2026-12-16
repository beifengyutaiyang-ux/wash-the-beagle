// input.js —— 统一输入与射线分发：Pointer/Touch 事件、双指相机控制
// 的手势仲裁、蒙皮射线检测，全部收口在这里，别的模块不监听指针事件。
//
// 分工：单指 = 操作（冲水/擦/吹/摸，命中后经 onHit 分发给 main），
// 双指 = 视角（OrbitControls 的 TWO=DOLLY_ROTATE，见 scene.js）；
// 第二根手指落下立刻停下单指操作把手势交给视角。pointermove 不直接
// 做射线，只置 pendingHit，main 每帧调 processPending() 至多做一次
// 蒙皮射线检测——手机上不重复付高开销检测的钱。
//
// 接口：
// createInput({canvas, camera, sceneApi, model, state,
// onHit(hit, lastLocal)->newLastLocal, onBlink, onGestureEnd})
// processPending() main 每帧调用（mixer 之后、actions 之前）
// activePointerCount 诊断读数
import * as THREE from 'three';
import { bindLocalFromHit} from './grid.js';

export function createInput({ canvas, camera, sceneApi, model, state, onHit, onMiss, onBlink, onGestureEnd}) {
  const raycaster = new THREE.Raycaster();
  const pointerNDC = new THREE.Vector2();
  let lastLocal = null; // 上一次命中点的绑定姿态本地坐标（拖动距离/方向用）
  let pendingHit = false; // pointermove 只置位，main 每帧 processPending 做一次射线

  // 手指触摸时把射线与工具落点整体上移约 64px（自适应屏幕高度），
  // 这样呼出工具与实际擦洗判定点都位于手指上方，手指绝不挡住小比格模型！
  function setNDC(e) {
    const r = canvas.getBoundingClientRect();
    const touchLiftPx = e.pointerType === 'touch' ? Math.min(72, Math.max(48, r.height * 0.085)) : 0;
    const adjY = e.clientY - touchLiftPx;
    pointerNDC.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    pointerNDC.y = -((adjY - r.top) / r.height) * 2 + 1;
  }
  // 全项目唯一的蒙皮射线检测入口：pointerdown 时一次、拖动时每帧至多
  // 一次（processPending），避免多个模块各自监听、重复做高开销检测。
  function raycastDog() {
    raycaster.setFromCamera(pointerNDC, camera);
    const dogMesh = model.dogMesh;
    if (!dogMesh) return null;
    const hits = raycaster.intersectObject(dogMesh, false);
    return hits.length ? hits[0] : null;
  }

  // 当前落下的指针集合：区分单指操作和双指视角的关键
  const activePointers = new Set();
  let scrubPointerId = null; // 正在洗澡 / 抚摸的那根手指，其余指针的移动不算操作
  // 触摸状态整体复位。【2026-12-11 实测】三指下滑截图后页面动不了：
  // 系统截图手势接管触摸时，抬手 / 取消事件可能根本不回页面，
  // activePointers 和 OrbitControls 内部的 pointers 里就留下了永远
  // 不会消失的旧指针——之后每一根新手指都被误判成“第二根手指”，
  // 洗澡操作永远启动不了，双指视角也进不去。复位时把两边的状态
  // 一起清掉：OrbitControls 内部数组没有清理口子，只能 dispose 后
  // 按原参数重建（相机位置和 target 保留，画面不会跳）。
  function resetPointerState() {
    activePointers.clear();
    scrubPointerId = null;
    pendingHit = false;
    lastLocal = null;
    state.scrubbing = false;
    state.petting = false;
    onGestureEnd();
    sceneApi.resetControls();
  }
  // 兜底一：新落下的手指若是主指针（isPrimary），说明浏览器认为当前
  // 没有别的同类指针按着；此时集合里还有旧指针，必然是系统手势吞掉
  // 抬手事件留下的僵尸，先整体复位再处理这一指。用捕获阶段挂在
  // window 上，保证赶在 canvas 上的 OrbitControls 收到 pointerdown
  // 之前复位，否则它会把新手指叠到僵尸指针上继续卡死。
  window.addEventListener('pointerdown', (e) => {
    if (e.isPrimary && activePointers.size > 0) resetPointerState();
  }, true);
  // 兜底二：页面被系统接管 / 切走时直接复位，不等下一指来发现。
  // 截图浮层、来电、切后台都会触发其中至少一个；正常洗澡时
  // 这些事件不会发生，复位也只清触摸状态，不动游戏进度。
  window.addEventListener('blur', () => { if (activePointers.size > 0) resetPointerState(); });
  window.addEventListener('pagehide', () => { if (activePointers.size > 0) resetPointerState(); });
  document.addEventListener('visibilitychange', () => {
    if (activePointers.size > 0) resetPointerState();
  });
  // 兜底三：touchcancel 是系统明确说“这组触摸被接管了”，
  // 即使 pointercancel 没送到，也按整体复位处理
  window.addEventListener('touchcancel', () => {
    if (activePointers.size > 0) resetPointerState();
  }, { passive: true });
  canvas.addEventListener('pointerdown', (e) => {
    // 桌面鼠标右键/中键交给 OrbitControls 旋转与缩放，不触发工具
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    activePointers.add(e.pointerId);
    setNDC(e);
    onBlink();
    if (state.mode === 'showcase' || state.mode === 'photo') return;
    if (activePointers.size >= 2) {
      // 第二根手指落下：立刻停下单指的洗澡 / 抚摸操作，
      // 这一手势整体交给双指视角（OrbitControls 的 TWO = DOLLY_ROTATE）。
      // 触摸路径全程不关 controls.enabled——单指不转视角靠的是
      // touches.ONE = null，关了 enabled 反而会让 controls 收不到
      // 第二根手指、双指永远进不了旋转状态
      state.scrubbing = false;
      state.petting = false;
      scrubPointerId = null;
      pendingHit = false;
      lastLocal = null;
      onGestureEnd();
      sceneApi.controls.enabled = true;
      return;
    }
    // 无论按在小比格身上还是画面任意空白处，单指/左键一律呼出并启用当前工具，
    // 拖到狗身上即无缝衔接冲水/擦干/吹干/抚摸，拖到空白处也能持续喷水/移动毛巾/吹风。
    state.scrubbing = true;
    scrubPointerId = e.pointerId;
    // 只有鼠标 / 触控笔还走“按住工具时关掉左键旋转”的拦截（桌面可右键转视角）；
    // 触摸单指由 touches.ONE = null 天然不转，不需要关
    if (e.pointerType !== 'touch') sceneApi.controls.enabled = false;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* 兼容非捕获环境 */ }
    const hit = raycastDog();
    if (hit) {
      lastLocal = bindLocalFromHit(hit, model.dogMesh);
      if (state.mode === 'pet') state.petting = true;
      // 命中分发给 main：洗澡/抚摸的业务都在 main，input 只管手势与射线。
      // 回调返回新的 lastLocal（绑定姿态坐标），input 保存供下一次拖动用。
      const nl = onHit(hit, lastLocal);
      if (nl) lastLocal = nl;
    } else {
      lastLocal = null;
      state.petting = false;
      if (onMiss) onMiss(raycaster);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!state.scrubbing || e.pointerId !== scrubPointerId) return;
    setNDC(e);
    pendingHit = true;
  });
  function endScrub() {
    state.scrubbing = false;
    state.petting = false;
    scrubPointerId = null;
    pendingHit = false;
    sceneApi.controls.enabled = true;
    lastLocal = null;
    onGestureEnd();
  }
  function onPointerEnd(e) {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.delete(e.pointerId);
    endScrub();
  }
  // 抬手 / 取消挂在 window 上收：指针捕获被系统收回、手指在面板上
  // 抬起等情况，canvas 不一定收得到，window 一定收得到
  window.addEventListener('pointerup', onPointerEnd);
  window.addEventListener('pointercancel', onPointerEnd);
  // 捕获丢失但没等来 pointerup / pointercancel（系统接管的另一种形态）：
  // 这根指针已经不在了，从集合里摘掉；摘完没指针了就整体复位，
  // 把 OrbitControls 里对应的僵尸指针一并清掉。正常抬手时
  // lostpointercapture 在 pointerup 之后触发，那时集合里已没有它，不会误触发。
  canvas.addEventListener('lostpointercapture', (e) => {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.delete(e.pointerId);
    if (activePointers.size === 0) resetPointerState();
    else endScrub();
  });

  // main 每帧调用：拖动中且有待处理移动时做一次射线并分发命中；
  // 没命中（按在或拖到空白处）就断开 lastLocal，并把当前射线传给 onMiss，
  // 以便工具在空中/草坪上继续实时跟随并喷水/摆位。
  function processPending() {
    if (!state.scrubbing || !pendingHit) return;
    pendingHit = false;
    const hit = raycastDog();
    if (hit) {
      if (state.mode === 'pet') state.petting = true;
      const nl = onHit(hit, lastLocal);
      if (nl) lastLocal = nl;
    } else {
      lastLocal = null;
      state.petting = false;
      if (onMiss) onMiss(raycaster);
    }
  }

  return {
    processPending, raycastDog,
    get activePointerCount() { return activePointers.size;},
  };
}

// scene.js —— 渲染器、相机、双指视角控制器、公园草坪场景、环境动画、
// 自适应画质。只管“舞台”，不管狗和玩法。
//
// 视角只认双指：单指完全留给洗澡操作（冲水 / 擦 / 吹 / 摸），一根
// 手指怎么拖都不转视角；两根手指拖动才转视角、捏合缩放。ONE 设为
// null 后 OrbitControls 对单指触摸进入 STATE.NONE 不做任何事，双指走
// DOLLY_ROTATE（旋转 + 缩放，不平移）。鼠标左键拖动保持原来的旋转
// （桌面没有双指），但拖在狗身上时仍由洗澡操作接管（input.js 关
// controls.enabled）。控制器做成工厂 + resetControls()：触摸状态
// 卡死时要整个重建（见 input.js 的 resetPointerState），因为
// OrbitControls 内部的 pointers 数组没有对外清理的口子。
import * as THREE from 'three';
import { OrbitControls} from 'three/addons/controls/OrbitControls.js';

export function createScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  // 软件渲染（无 GPU）时降低壳层数与分辨率，保证流畅
  let SHELL_COUNT = 14;
  let isSoftwareGL = false;
  let maxAnisotropyValue = 1;
  try {
    const glCtx = renderer.getContext();
    const dbg = glCtx.getExtension('WEBGL_debug_renderer_info');
    const rname = dbg ? String(glCtx.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    if (/swiftshader|llvmpipe|software/i.test(rname)) {
      SHELL_COUNT = 12;
      isSoftwareGL = true;
      renderer.setPixelRatio(0.55);
    }
  } catch (e) { /* 忽略检测失败 */ }
  if (!isSoftwareGL) renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xcdeffb);
  scene.fog = new THREE.Fog(0xcdeffb, 9, 20);

  const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 60);
  // 狗整体往前（+Z，朝默认镜头）挪 DOG_Z，树/长椅/路灯留在后方并再往外放：
  // 让所有高大的景物都落在镜头环绕半径（maxDistance）之外——景物比镜头离狗更远，
  // 就永远不会挡在镜头和狗之间，转到狗背后也不会被树挡住。
  const DOG_Z = 1.8;
  // 狗稍微远一点：机位约 5.1，前景给小水管喷头留出位置，水柱那一段距离也看得出来
  camera.position.set(2.55, 1.85, 4.35 + DOG_Z);

  // 视角只认双指：单指完全留给洗澡操作（冲水 / 擦 / 吹 / 摸），
  // 一根手指怎么拖都不转视角；两根手指拖动才转视角、捏合缩放。
  // ONE 设为 null 后 OrbitControls 对单指触摸进入 STATE.NONE 不做任何事，
  // 双指走 DOLLY_ROTATE（旋转 + 缩放，不平移）。鼠标左键拖动保持
  // 原来的旋转（桌面没有双指），但拖在狗身上时仍由洗澡操作接管。
  // 做成工厂函数是因为触摸状态卡死时要整个重建（见 resetPointerState）：
  // OrbitControls 内部的 pointers 数组没有对外清理的口子，
  // 系统手势把抬手事件吞掉后，旧指针会永远留在里面。
  function createControls() {
    const c = new OrbitControls(camera, canvas);
    c.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE };
    c.target.set(0, 0.85, DOG_Z);
    c.enableDamping = true;
    c.dampingFactor = 0.06;
    c.enablePan = false;
    c.minDistance = 1.7;
    c.maxDistance = 6.2;
    c.maxPolarAngle = 1.53;
    return c;
  }
  let controls = createControls();

  scene.add(new THREE.HemisphereLight(0xeaf7ff, 0xffe3c2, 0.95));
  const sun = new THREE.DirectionalLight(0xffffff, 1.7);
  sun.position.set(2.6, 4.6, 2.2 + DOG_Z);
  sun.target.position.set(0, 0, DOG_Z);
  scene.add(sun.target);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -2.4; sun.shadow.camera.right = 2.4;
  sun.shadow.camera.top = 2.4; sun.shadow.camera.bottom = -2.4;
  sun.shadow.camera.near = 0.5; sun.shadow.camera.far = 14;
  sun.shadow.bias = -0.0006;
  if (isSoftwareGL) sun.castShadow = false; // 软件渲染关阴影，省一遍深度绘制
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xbfe3ff, 0.45);
  fill.position.set(-3, 2, -2.5);
  scene.add(fill);

  // ---------- 公园草坪场景 ----------
  // 草地贴图：绿底 + 深浅草叶短线 + 零星小白点（像草地里的小花），平铺重复
  function makeGrassTexture() {
    const S = 512;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const x = c.getContext('2d');
    x.fillStyle = '#79bd58'; x.fillRect(0, 0, S, S);
    for (let i = 0; i < 5200; i++) {
      const g = 120 + (Math.random() * 90 | 0);
      x.strokeStyle = 'rgb(' + (g * 0.55 | 0) + ',' + g + ',' + (g * 0.42 | 0) + ')';
      x.lineWidth = 1.6;
      const cx = Math.random() * S, cy = Math.random() * S;
      x.beginPath(); x.moveTo(cx, cy); x.lineTo(cx + (Math.random() - 0.5) * 3, cy - 3 - Math.random() * 4); x.stroke();
    }
    for (let i = 0; i < 260; i++) { // 割草条纹的明暗块
      x.fillStyle = 'rgba(255,255,240,0.05)';
      x.fillRect(Math.random() * S, Math.random() * S, 22 + Math.random() * 40, 10 + Math.random() * 18);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(9, 9);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }
  const floor = new THREE.Mesh(
  new THREE.CircleGeometry(17, 48),
  new THREE.MeshStandardMaterial({ map: makeGrassTexture(), roughness: 1 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const PLATFORM_TOP = 0;
  // 狗脚下一块踩得发亮的浅色草皮（代替原来的浴台，落脚点和阴影都读得出）
  const patch = new THREE.Mesh(
  new THREE.CircleGeometry(1.55, 44),
  new THREE.MeshStandardMaterial({ color: 0x93cf72, roughness: 1 })
  );
  patch.rotation.x = -Math.PI / 2;
  patch.position.set(0, 0.005, DOG_Z);
  patch.receiveShadow = true;
  scene.add(patch);

  // 生活感小物：小径、树、灌木、花、长椅、路灯、栅栏、皮球、飞盘、石头、云
  const parkProps = new THREE.Group();
  scene.add(parkProps);
  {
    const sandMat = new THREE.MeshStandardMaterial({ color: 0xe8d9ae, roughness: 1 });
    const path = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 17), sandMat);
    path.rotation.x = -Math.PI / 2; path.rotation.z = 0.5;
    path.position.set(3.4, 0.008, -1.5);
    path.receiveShadow = true;
    parkProps.add(path);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x8a6844, roughness: 1 });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x4f9e46, roughness: 1 });
    const leafMat2 = new THREE.MeshStandardMaterial({ color: 0x63b456, roughness: 1 });
    function makeTree(tx, tz, s) {
      const g = new THREE.Group();
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.09 * s, 0.14 * s, 1.1 * s, 8), trunkMat);
      trunk.position.y = 0.55 * s; trunk.castShadow = true;
      g.add(trunk);
      [[0, 1.55, 0, 0.78], [0.45, 1.25, 0.15, 0.52], [-0.42, 1.3, -0.1, 0.55]].forEach(([ox, oy, oz, r], i) => {
        const f = new THREE.Mesh(new THREE.SphereGeometry(r * s, 14, 12), i % 2 ? leafMat2 : leafMat);
        f.position.set(ox * s, oy * s, oz * s); f.castShadow = true;
        g.add(f);
      });
      g.position.set(tx, 0, tz);
      parkProps.add(g);
    }
    makeTree(-4.6, -4.4, 1.25); makeTree(5.0, -4.0, 1.5); makeTree(-7.2, 1.2, 1.0);
    // 灌木
    [[-2.5, -3.1, 0.42], [2.6, -3.6, 0.5], [5.4, -0.6, 0.38], [-4.4, -1.2, 0.34]].forEach(([bx, bz, r]) => {
      const b = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 10), leafMat2);
      b.position.set(bx, r * 0.72, bz); b.scale.y = 0.78; b.castShadow = true;
      parkProps.add(b);
    });
    // 小花：细茎 + 彩色花头，散在草坪上（避开狗脚下和中间活动区）
    const stemMat = new THREE.MeshStandardMaterial({ color: 0x3f7d33, roughness: 1 });
    const flowerCols = [0xffffff, 0xffd94d, 0xff9fb0, 0xc9a7ff, 0xffffff, 0xffb35c];
    for (let i = 0; i < 42; i++) {
      const a = Math.random() * Math.PI * 2;
      const rr = 2.0 + Math.random() * 3.6;
      const fx = Math.cos(a) * rr, fz = Math.sin(a) * rr - 0.6 + DOG_Z;
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.11, 5), stemMat);
      stem.position.set(fx, 0.055, fz);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 8),
      new THREE.MeshStandardMaterial({ color: flowerCols[i % flowerCols.length], roughness: 0.7 }));
      head.position.set(fx, 0.12, fz);
      parkProps.add(stem, head);
    }
    // 长椅
    const bench = new THREE.Group();
    const woodMat = new THREE.MeshStandardMaterial({ color: 0xa9743f, roughness: 0.9 });
    const ironMat = new THREE.MeshStandardMaterial({ color: 0x44586a, roughness: 0.6, metalness: 0.4 });
    for (let i = 0; i < 3; i++) {
      const seat = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.05, 0.13), woodMat);
      seat.position.set(0, 0.46, -0.14 + i * 0.15); bench.add(seat);
      const back = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.13, 0.045), woodMat);
      back.position.set(0, 0.72 + i * 0.17, -0.32); back.rotation.x = -0.16; bench.add(back);
    }
    [-0.62, 0.62].forEach((lx) => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.46, 0.42), ironMat);
      leg.position.set(lx, 0.23, -0.05); bench.add(leg);
    });
    bench.position.set(-3.8, 0, -4.4); bench.rotation.y = 0.5;
    parkProps.add(bench);
    // 路灯
    const lamp = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 2.3, 10), ironMat);
    pole.position.y = 1.15;
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 10),
    new THREE.MeshStandardMaterial({ color: 0xfff3c4, emissive: 0xffdf8a, emissiveIntensity: 0.55, roughness: 0.4 }));
    bulb.position.y = 2.36;
    lamp.add(pole, bulb);
    lamp.position.set(3.8, 0, -4.2);
    parkProps.add(lamp);
    // 背景白色小栅栏
    const fenceMat = new THREE.MeshStandardMaterial({ color: 0xf4f7f2, roughness: 0.8 });
    for (let fx = -6.4; fx <= 6.4; fx += 0.8) {
      const picket = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.52, 0.04), fenceMat);
      picket.position.set(fx, 0.26, -5.4);
      parkProps.add(picket);
    }
    const rail = new THREE.Mesh(new THREE.BoxGeometry(13.4, 0.06, 0.04), fenceMat);
    rail.position.set(0, 0.38, -5.4);
    parkProps.add(rail);
    // 皮球 + 飞盘 + 石头：狗狗公园的日常
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12),
    new THREE.MeshStandardMaterial({ color: 0xff5a4d, roughness: 0.45 }));
    ball.position.set(1.75, 0.11, 1.55 + DOG_Z); ball.castShadow = true;
    parkProps.add(ball);
    const frisbee = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.15, 0.025, 20),
    new THREE.MeshStandardMaterial({ color: 0xffa726, roughness: 0.5 }));
    frisbee.position.set(-1.8, 0.02, 1.35 + DOG_Z); frisbee.rotation.z = 0.06;
    parkProps.add(frisbee);
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x9aa5a8, roughness: 1 });
    [[-2.2, 1.9, 0.13], [2.5, 2.2, 0.09], [-3.4, 1.4, 0.07]].forEach(([rx, rz, r]) => {
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 0), rockMat);
      rock.position.set(rx, r * 0.55, rz + DOG_Z); rock.rotation.set(rx, rz, rx * 2);
      parkProps.add(rock);
    });
    // 云：几团扁白球挂在天上，慢慢飘（在主循环里动）
    const cloudMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.92 });
    [[-4.5, 4.6, -6.5, 1.1], [3.8, 5.2, -7.5, 1.4], [0.5, 4.9, -8.5, 0.9]].forEach(([cx, cy, cz, cs]) => {
      const cl = new THREE.Group();
      [[0, 0, 0, 0.55], [0.5, -0.06, 0, 0.4], [-0.5, -0.05, 0, 0.42]].forEach(([ox, oy, oz, r]) => {
        const s = new THREE.Mesh(new THREE.SphereGeometry(r * cs, 12, 10), cloudMat);
        s.position.set(ox * cs, oy * cs, oz * cs); s.scale.y = 0.55;
        cl.add(s);
      });
      cl.position.set(cx, cy, cz);
      cl.userData.isCloud = true;
      parkProps.add(cl);
    });
  }

  // 飘浮的花粉 / 蒲公英绒毛（代替原来的浴泡泡，公园里的小生命感）
  const bubbles = [];
  const bubbleMat = new THREE.MeshBasicMaterial({ color: 0xfffbe8, transparent: true, opacity: 0.75 });
  [[-1.15, 0.5, 0.75, 0.02], [1.2, 0.7, 0.55, 0.016], [-0.9, 0.4, -0.95, 0.018], [1.05, 0.9, -0.8, 0.022], [0.25, 0.6, 1.25, 0.015], [-0.4, 1.0, 0.3, 0.014]].forEach(([bx, by, bz, br], i) => {
    const b = new THREE.Mesh(new THREE.SphereGeometry(br, 8, 8), bubbleMat);
    b.position.set(bx, by, bz + DOG_Z);
    b.userData.baseY = by;
    b.userData.phase = i * 1.7;
    scene.add(b); bubbles.push(b);
  });

  // 触摸状态卡死时的控制器重建：保留相机位置和 target，画面不会跳
  function resetControls() {
    const target = controls.target.clone();
    controls.dispose();
    controls = createControls();
    controls.target.copy(target);
    controls.enabled = true;
    controls.update();
  }

  // 环境动画：花粉上下浮、云慢慢飘
  function updateAmbient(t, dt) {
    bubbles.forEach((b) => { b.position.y = b.userData.baseY + Math.sin(t * 1.4 + b.userData.phase) * 0.03;});
    parkProps.children.forEach((c) => {
      if (c.userData.isCloud) {
        c.position.x += dt * 0.05;
        if (c.position.x > 9) c.position.x = -9;
      }
    });
  }

  // 自适应画质：只收壳层层数和关阴影，永不降低像素比（降像素比是糊的主因之一）。
  // 跳过前 90 帧预热（着色器编译耗时不计入）；只有连续 120 帧 EMA 高于 45ms 才降级：
  // 一级收壳层到 12 层，二级收到 8 层并关阴影。
  let renderCostEMA = 0, frameCount = 0, degradeLevel = 0, slowFrameStreak = 0, degradedEver = false;
  const WARMUP_FRAMES = 90, SLOW_STREAK_NEEDED = 120, EMA_LIMIT_MS = 45;
  function adaptQuality(costMs, shellMeshes) {
    frameCount++;
    if (frameCount <= WARMUP_FRAMES) {
      if (frameCount === WARMUP_FRAMES) { renderCostEMA = 0; slowFrameStreak = 0; }
      return;
    }
    renderCostEMA = renderCostEMA ? renderCostEMA * 0.85 + costMs * 0.15 : costMs;
    if (renderCostEMA > EMA_LIMIT_MS) slowFrameStreak++; else slowFrameStreak = 0;
    if (slowFrameStreak < SLOW_STREAK_NEEDED || degradeLevel >= 2) return;
    slowFrameStreak = 0;
    degradeLevel++;
    degradedEver = true;
    if (degradeLevel === 1) {
      shellMeshes.forEach((s, i) => { if (i >= 12) s.visible = false; });
    } else {
      shellMeshes.forEach((s, i) => { if (i >= 8) s.visible = false; });
      sun.castShadow = false;
    }
  }

  function resize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  }

  return {
    renderer, scene, camera, sun, parkProps, bubbles,
    PLATFORM_TOP, SHELL_COUNT, isSoftwareGL, DOG_Z,
    createControls, resetControls, updateAmbient, adaptQuality, resize,
    get controls() { return controls;},
    get maxAnisotropy() { return maxAnisotropyValue;},
    setMaxAnisotropy(v) { maxAnisotropyValue = v;},
    get degradedEver() { return degradedEver;},
    get degradeLevel() { return degradeLevel;},
  };
}

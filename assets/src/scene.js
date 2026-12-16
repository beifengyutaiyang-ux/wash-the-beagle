// scene.js —— 渲染器、相机、双指视角控制器、温馨后花园/小公园场景、环境动画、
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
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function createScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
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
  renderer.toneMappingExposure = 1.06;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xdaf0f8);
  // 暖午后空气透视雾：让远处缓坡、树冠与木栅栏柔和融进暖蓝地平线，拉出自然景深
  scene.fog = new THREE.Fog(0xe6f2ea, 12.5, 31);

  const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 90);
  // 狗整体往前（+Z，朝默认镜头）挪 DOG_Z，高大景物全部留在镜头环绕半径（maxDistance=6.2）之外：
  // 360° 环绕观察小比格时，树冠、狗屋、棚架都不会挡在镜头与狗之间。
  const DOG_Z = 1.8;
  const DEFAULT_CAM_POS = new THREE.Vector3(2.55, 1.85, 4.35 + DOG_Z);
  const DEFAULT_CAM_TARGET = new THREE.Vector3(0, 0.85, DOG_Z);
  camera.position.copy(DEFAULT_CAM_POS);
  let camResetAnim = null;

  function resetCameraView() {
    camResetAnim = {
      startPos: camera.position.clone(),
      startTarget: controls.target.clone(),
      elapsed: 0,
      dur: 0.45,
    };
  }

  function createControls() {
    const c = new OrbitControls(camera, canvas);
    c.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE };
    // 桌面端左键任意处呼出并操控工具，右键拖动旋转视角、滚轮缩放
    c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
    c.target.set(0, 0.85, DOG_Z);
    c.enableDamping = true;
    c.dampingFactor = 0.06;
    c.enablePan = false;
    c.minDistance = 1.7;
    c.maxDistance = 6.2;
    c.maxPolarAngle = 1.50;
    return c;
  }
  let controls = createControls();

  // ---------- 暖午后天空穹顶（渐变天蓝 -> 奶暖地平线 + 柔光太阳光晕） ----------
  const sunDir = new THREE.Vector3(3.6, 5.4, 2.4).normalize();
  {
    const skyGeo = new THREE.SphereGeometry(52, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uSunDir: { value: sunDir },
        uZenith: { value: new THREE.Color(0x6fbce8) },
        uMidSky: { value: new THREE.Color(0xc5eafa) },
        uHorizon: { value: new THREE.Color(0xfff3dc) },
        uGround: { value: new THREE.Color(0xcde2c3) },
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        uniform vec3 uZenith;
        uniform vec3 uMidSky;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        varying vec3 vWorldDir;
        void main() {
          vec3 d = normalize(vWorldDir);
          float h = d.y;
          vec3 col = mix(uHorizon, uMidSky, smoothstep(0.0, 0.34, max(h, 0.0)));
          col = mix(col, uZenith, smoothstep(0.28, 0.88, max(h, 0.0)));
          col = mix(col, uGround, smoothstep(0.0, -0.18, h));
          // 柔和暖阳散射光晕
          float sd = max(dot(d, uSunDir), 0.0);
          col += vec3(1.0, 0.93, 0.74) * (pow(sd, 9.0) * 0.26 + pow(sd, 64.0) * 0.42);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    scene.add(new THREE.Mesh(skyGeo, skyMat));
  }

  // ---------- 温馨午后三点布光 ----------
  scene.add(new THREE.HemisphereLight(0xe4f5ff, 0xd8bd92, 0.95));
  const sun = new THREE.DirectionalLight(0xfff4dd, 1.82);
  sun.position.set(3.4, 5.2, 2.3 + DOG_Z);
  sun.target.position.set(0, 0, DOG_Z);
  scene.add(sun.target);
  sun.castShadow = true;
  sun.shadow.mapSize.set(isSoftwareGL ? 512 : 2048, isSoftwareGL ? 512 : 2048);
  sun.shadow.camera.left = -4.2; sun.shadow.camera.right = 4.2;
  sun.shadow.camera.top = 4.2; sun.shadow.camera.bottom = -4.2;
  sun.shadow.camera.near = 0.5; sun.shadow.camera.far = 18;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.015;
  if (isSoftwareGL) sun.castShadow = false;
  scene.add(sun);

  // 柔和草地反光 + 暖金轮廓辅光（让小比格绒毛边缘带午后阳光质感）
  const fill = new THREE.DirectionalLight(0xcbe8ff, 0.42);
  fill.position.set(-3.6, 2.4, -2.5 + DOG_Z);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffdfb0, 0.36);
  rim.position.set(-2.2, 1.9, -3.4 + DOG_Z);
  scene.add(rim);

  // 确定性伪随机，保证每次打开后花园布景构图稳定、优美
  let _seed = 1337;
  function rand() {
    _seed = (_seed * 16807) % 2147483647;
    return (_seed - 1) / 2147483646;
  }

  // ---------- 画家风草坪纹理（含阳光斑驳、细密草丝与三叶草微点） ----------
  function makeGrassTexture() {
    const S = 512;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const x = c.getContext('2d');
    const bg = x.createLinearGradient(0, 0, S, S);
    bg.addColorStop(0, '#7dc05c');
    bg.addColorStop(0.5, '#71b552');
    bg.addColorStop(1, '#79bc59');
    x.fillStyle = bg;
    x.fillRect(0, 0, S, S);

    // 柔和草坪光影斑驳（像树影与阳光洒在草地上）
    for (let i = 0; i < 65; i++) {
      const gx = rand() * S, gy = rand() * S, gr = 24 + rand() * 58;
      const g = x.createRadialGradient(gx, gy, 2, gx, gy, gr);
      const warm = rand() > 0.45;
      g.addColorStop(0, warm ? 'rgba(235, 245, 165, 0.13)' : 'rgba(54, 112, 46, 0.11)');
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      x.fillStyle = g;
      x.beginPath(); x.arc(gx, gy, gr, 0, Math.PI * 2); x.fill();
    }
    // 细密草叶笔触（按 10 个草绿色桶合批绘制，将 6200 次独立 stroke 缩为 10 次，首屏生成提速 ~15 倍）
    const GRASS_BUCKETS = 10;
    const perBucket = 620;
    for (let b = 0; b < GRASS_BUCKETS; b++) {
      const lum = 116 + Math.round((b / (GRASS_BUCKETS - 1)) * 86);
      x.strokeStyle = `rgb(${(lum * 0.56) | 0},${lum},${(lum * 0.40) | 0})`;
      x.lineWidth = 1.3 + (b % 3) * 0.3;
      x.beginPath();
      for (let i = 0; i < perBucket; i++) {
        const cx = rand() * S, cy = rand() * S;
        x.moveTo(cx, cy);
        x.lineTo(cx + (rand() - 0.5) * 3.5, cy - 3 - rand() * 5);
      }
      x.stroke();
    }
    // 零星小白花与嫩黄芽点
    for (let i = 0; i < 90; i++) {
      x.fillStyle = rand() > 0.35 ? 'rgba(255, 253, 240, 0.42)' : 'rgba(255, 233, 130, 0.42)';
      x.beginPath();
      x.arc(rand() * S, rand() * S, 1.1 + rand() * 1.4, 0, Math.PI * 2);
      x.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(11, 11);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // 石板肌理贴图（暖米白天然庭院石）
  function makeStoneTexture() {
    const S = 256;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const x = c.getContext('2d');
    x.fillStyle = '#e7ddc6';
    x.fillRect(0, 0, S, S);
    for (let i = 0; i < 900; i++) {
      const v = 195 + (rand() * 45 | 0);
      x.fillStyle = 'rgba(' + v + ',' + (v - 10) + ',' + (v - 28) + ',0.32)';
      x.fillRect(rand() * S, rand() * S, 2 + rand() * 6, 2 + rand() * 6);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // 暖木纹贴图（长椅、狗屋、花箱与栅栏）
  function makeWoodTexture(baseHex = '#b57e4a', darkHex = '#8c5c32') {
    const S = 256;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const x = c.getContext('2d');
    x.fillStyle = baseHex;
    x.fillRect(0, 0, S, S);
    x.strokeStyle = darkHex;
    for (let i = 0; i < 42; i++) {
      x.globalAlpha = 0.14 + rand() * 0.16;
      x.lineWidth = 1 + rand() * 2.4;
      const y = rand() * S;
      x.beginPath();
      x.moveTo(0, y);
      x.bezierCurveTo(S * 0.33, y + (rand() - 0.5) * 10, S * 0.66, y + (rand() - 0.5) * 10, S, y);
      x.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // 中心洗护阳光草坪垫纹理（柔和羽化边缘，不再是一块生硬的纯绿圆盘）
  function makeClearingTexture() {
    const S = 256;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const x = c.getContext('2d');
    const g = x.createRadialGradient(S / 2, S / 2, S * 0.08, S / 2, S / 2, S * 0.5);
    g.addColorStop(0, 'rgba(182, 224, 130, 0.72)');
    g.addColorStop(0.62, 'rgba(155, 206, 112, 0.45)');
    g.addColorStop(1, 'rgba(130, 190, 96, 0.0)');
    x.fillStyle = g;
    x.fillRect(0, 0, S, S);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  const grassTex = makeGrassTexture();
  const stoneTex = makeStoneTexture();
  const woodTex = makeWoodTexture('#b8814d', '#87572d');
  const roofWoodTex = makeWoodTexture('#c76a4b', '#96452b');

  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(28, 64),
    new THREE.MeshStandardMaterial({ map: grassTex, roughness: 0.96, metalness: 0 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const PLATFORM_TOP = 0;
  // 狗脚下阳光柔和洒亮的草坪空地（羽化融入大草坪，清晰承接阴影）
  const patch = new THREE.Mesh(
    new THREE.CircleGeometry(1.95, 48),
    new THREE.MeshStandardMaterial({
      map: makeClearingTexture(),
      transparent: true,
      roughness: 1,
      depthWrite: false,
    })
  );
  patch.rotation.x = -Math.PI / 2;
  patch.position.set(0, 0.006, DOG_Z);
  patch.receiveShadow = true;
  scene.add(patch);

  // ---------- 温馨后花园 / 小公园景观组 ----------
  const parkProps = new THREE.Group();
  scene.add(parkProps);

  const swayNodes = [];   // 随微风轻晃的树冠/花枝
  const butterflies = []; // 在花丛上空翩翩起舞的蝴蝶
  let grassInstMesh = null;
  let grassBaseMatrices = null;

  {
    const stoneMat = new THREE.MeshStandardMaterial({ map: stoneTex, color: 0xf4ecd9, roughness: 0.92 });
    const stoneDarkMat = new THREE.MeshStandardMaterial({ map: stoneTex, color: 0xddd2ba, roughness: 0.95 });
    const woodMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.86 });
    const darkWoodMat = new THREE.MeshStandardMaterial({ color: 0x6f4b2a, roughness: 0.92 });
    const roofMat = new THREE.MeshStandardMaterial({ map: roofWoodTex, roughness: 0.82 });
    const ironMat = new THREE.MeshStandardMaterial({ color: 0x3b534c, roughness: 0.55, metalness: 0.35 });
    const fenceMat = new THREE.MeshStandardMaterial({ color: 0xf9f5eb, roughness: 0.82 });
    const terraMat = new THREE.MeshStandardMaterial({ color: 0xc97352, roughness: 0.85 });
    const metalCanMat = new THREE.MeshStandardMaterial({ color: 0x8fb8be, roughness: 0.38, metalness: 0.45 });

    // 1. 远景柔和连绵小山坡（360° 包围地平线，告别悬空绿饼感）
    const hillMats = [
      new THREE.MeshStandardMaterial({ color: 0x6eaf5b, roughness: 1 }),
      new THREE.MeshStandardMaterial({ color: 0x7ebe69, roughness: 1 }),
      new THREE.MeshStandardMaterial({ color: 0x8cc87c, roughness: 1 }),
    ];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + (rand() - 0.5) * 0.2;
      const dist = 17.5 + rand() * 6.5;
      const rx = 5.5 + rand() * 4.5;
      const ry = 1.6 + rand() * 2.1;
      const rz = 4.0 + rand() * 3.5;
      const hill = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), hillMats[i % hillMats.length]);
      hill.scale.set(rx, ry, rz);
      hill.position.set(Math.cos(a) * dist, -0.35, Math.sin(a) * dist + DOG_Z * 0.4);
      hill.rotation.y = rand() * Math.PI;
      parkProps.add(hill);
    }

    // 2. 狗脚下四周一圈圆润庭院汀步石 + 蜿蜒花园石板小径
    const stoneGeo = new THREE.CylinderGeometry(0.24, 0.27, 0.045, 9);
    const ringCount = 16;
    for (let i = 0; i < ringCount; i++) {
      const a = (i / ringCount) * Math.PI * 2 + (rand() - 0.5) * 0.08;
      const rr = 1.72 + (rand() - 0.5) * 0.14;
      const st = new THREE.Mesh(stoneGeo, i % 3 === 0 ? stoneDarkMat : stoneMat);
      st.position.set(Math.cos(a) * rr, 0.012, Math.sin(a) * rr + DOG_Z);
      st.scale.set(0.85 + rand() * 0.45, 1, 0.72 + rand() * 0.42);
      st.rotation.y = rand() * Math.PI;
      st.receiveShadow = true;
      parkProps.add(st);
    }
    // 蜿蜒花园小径（从右前草坪延伸至后方花园拱门）
    for (let i = 0; i < 18; i++) {
      const u = i / 17;
      const pz = -5.8 + u * 11.2;
      const px = 2.65 + Math.sin(u * Math.PI * 1.45) * 1.15;
      const step = new THREE.Mesh(stoneGeo, i % 2 === 0 ? stoneMat : stoneDarkMat);
      step.position.set(px + (rand() - 0.5) * 0.12, 0.015, pz);
      step.scale.set(1.45 + rand() * 0.45, 1, 1.05 + rand() * 0.35);
      step.rotation.y = 0.25 + (rand() - 0.5) * 0.4;
      step.receiveShadow = true;
      parkProps.add(step);
    }

    // 3. 层次丰富的公园大树（带树根、分叉树干与三层明暗阳光树冠，全在环绕半径外）
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x7e5a3b, roughness: 0.96 });
    const leafDeep = new THREE.MeshStandardMaterial({ color: 0x458b42, roughness: 0.92 });
    const leafMid = new THREE.MeshStandardMaterial({ color: 0x5da94f, roughness: 0.9 });
    const leafSun = new THREE.MeshStandardMaterial({ color: 0x89c85e, roughness: 0.88 });
    const blossomMat = new THREE.MeshStandardMaterial({ color: 0xffdfe6, roughness: 0.78 });

    function makeTree(tx, tz, s, hasBlossoms = false) {
      const g = new THREE.Group();
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.11 * s, 0.20 * s, 1.45 * s, 10), trunkMat);
      trunk.position.y = 0.72 * s;
      trunk.castShadow = true;
      trunk.receiveShadow = true;
      g.add(trunk);

      // 树杈
      const br1 = new THREE.Mesh(new THREE.CylinderGeometry(0.05 * s, 0.09 * s, 0.68 * s, 8), trunkMat);
      br1.position.set(0.24 * s, 1.28 * s, 0.08 * s);
      br1.rotation.z = -0.58;
      g.add(br1);
      const br2 = new THREE.Mesh(new THREE.CylinderGeometry(0.045 * s, 0.08 * s, 0.62 * s, 8), trunkMat);
      br2.position.set(-0.22 * s, 1.22 * s, -0.06 * s);
      br2.rotation.z = 0.52;
      g.add(br2);

      // 树冠组（整体可随风微晃）
      const crown = new THREE.Group();
      crown.position.y = 1.45 * s;
      const puffs = [
        [0, 0.55, 0, 0.88, leafMid],
        [-0.58, 0.24, 0.16, 0.62, leafDeep],
        [0.56, 0.28, -0.14, 0.64, leafMid],
        [0.18, 0.78, 0.26, 0.56, leafSun],
        [-0.24, 0.68, -0.28, 0.58, leafDeep],
        [0.42, 0.56, 0.36, 0.46, leafSun],
        [-0.44, 0.48, 0.34, 0.44, hasBlossoms ? blossomMat : leafSun],
      ];
      puffs.forEach(([ox, oy, oz, r, mat]) => {
        const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(r * s, 2), mat);
        puff.position.set(ox * s, oy * s, oz * s);
        puff.scale.set(1.06, 0.88, 1.02);
        puff.castShadow = true;
        crown.add(puff);
      });
      if (hasBlossoms) {
        for (let b = 0; b < 7; b++) {
          const ba = (b / 7) * Math.PI * 2;
          const bl = new THREE.Mesh(new THREE.DodecahedronGeometry(0.18 * s, 1), blossomMat);
          bl.position.set(Math.cos(ba) * 0.72 * s, (0.35 + rand() * 0.45) * s, Math.sin(ba) * 0.68 * s);
          crown.add(bl);
        }
      }
      g.add(crown);
      swayNodes.push({ obj: crown, amp: 0.018 + rand() * 0.01, speed: 0.9 + rand() * 0.45, phase: rand() * 6.28 });
      g.position.set(tx, 0, tz);
      g.rotation.y = rand() * Math.PI * 2;
      parkProps.add(g);
    }

    // 所有大树均距离狗中心 (0, DOG_Z=1.8) >= 7.2，绝不遮挡轨道镜头
    makeTree(-5.8, -4.6, 1.45, true);
    makeTree(6.2, -4.4, 1.6, false);
    makeTree(-8.4, 1.4, 1.25, false);
    makeTree(8.6, 2.2, 1.35, true);
    makeTree(-1.8, -7.2, 1.7, false);
    makeTree(2.8, -7.8, 1.4, false);
    makeTree(-6.4, 7.6, 1.15, false);
    makeTree(7.4, 7.8, 1.2, false);

    // 4. 丰满多层灌木丛（带点缀小花苞）
    const bushSpots = [
      [-3.1, -4.1, 0.56], [2.4, -4.6, 0.62], [5.8, -1.6, 0.52], [-5.2, -1.6, 0.48],
      [-6.8, 4.4, 0.55], [6.6, 4.6, 0.52], [0.4, -5.8, 0.58], [-4.2, -5.4, 0.64],
    ];
    const berryFlowerCols = [0xffa7b8, 0xfff0a6, 0xd4b8ff, 0xffffff];
    bushSpots.forEach(([bx, bz, r], bi) => {
      const bg = new THREE.Group();
      [[0, 0, 0, 1.0, leafMid], [0.52, -0.1, 0.25, 0.72, leafSun], [-0.48, -0.12, -0.2, 0.76, leafDeep]].forEach(([ox, oy, oz, sc, mat]) => {
        const m = new THREE.Mesh(new THREE.IcosahedronGeometry(r * sc, 2), mat);
        m.position.set(ox * r, r * 0.62 + oy * r, oz * r);
        m.scale.y = 0.78;
        m.castShadow = true;
        bg.add(m);
      });
      const fMat = new THREE.MeshStandardMaterial({ color: berryFlowerCols[bi % berryFlowerCols.length], roughness: 0.7 });
      for (let k = 0; k < 5; k++) {
        const fa = rand() * Math.PI * 2;
        const fl = new THREE.Mesh(new THREE.SphereGeometry(0.05, 7, 6), fMat);
        fl.position.set(Math.cos(fa) * r * 0.78, r * (0.65 + rand() * 0.35), Math.sin(fa) * r * 0.78);
        bg.add(fl);
      }
      bg.position.set(bx, 0, bz);
      parkProps.add(bg);
    });

    // 5. 弧形温馨白色花园木栅栏 + 暖黄小彩灯串（后花园氛围灵魂！）
    const fenceGroup = new THREE.Group();
    const fencePosts = [];
    const fenceCount = 26;
    const fRadius = 7.6;
    for (let i = 0; i <= fenceCount; i++) {
      const u = i / fenceCount;
      // 沿狗后方半圆优雅环抱（从左侧绕到右侧，全部位于 maxDistance=6.2 之外）
      const ang = Math.PI * 1.06 + u * Math.PI * 0.88;
      const fx = Math.cos(ang) * fRadius;
      const fz = Math.sin(ang) * fRadius + DOG_Z;
      const rotY = -ang + Math.PI / 2;

      const isMajor = i % 4 === 0;
      const h = isMajor ? 0.92 : 0.72;
      const w = isMajor ? 0.13 : 0.10;
      const picket = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.05), fenceMat);
      picket.position.set(fx, h * 0.5, fz);
      picket.rotation.y = rotY;
      picket.castShadow = true;
      fenceGroup.add(picket);

      // 尖顶木帽
      const cap = new THREE.Mesh(new THREE.ConeGeometry(w * 0.72, 0.10, 4), fenceMat);
      cap.position.set(fx, h + 0.05, fz);
      cap.rotation.y = rotY + Math.PI / 4;
      fenceGroup.add(cap);

      if (isMajor) fencePosts.push(new THREE.Vector3(fx, h + 0.04, fz));

      // 相邻木桩间上下两道横木栏
      if (i < fenceCount) {
        const angNext = Math.PI * 1.06 + ((i + 1) / fenceCount) * Math.PI * 0.88;
        const nx = Math.cos(angNext) * fRadius;
        const nz = Math.sin(angNext) * fRadius + DOG_Z;
        const dx = nx - fx, dz = nz - fz;
        const segLen = Math.hypot(dx, dz) + 0.04;
        const segRot = Math.atan2(dx, dz);
        [0.24, 0.56].forEach((ry) => {
          const rail = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.075, segLen), fenceMat);
          rail.position.set((fx + nx) * 0.5, ry, (fz + nz) * 0.5);
          rail.rotation.y = segRot;
          fenceGroup.add(rail);
        });
      }
    }
    // 挂在栅栏立柱间的暖金灯串（带自然下垂弧度）
    const wireMat = new THREE.MeshBasicMaterial({ color: 0x52524c });
    const bulbMat = new THREE.MeshStandardMaterial({
      color: 0xfff6d4,
      emissive: 0xffca63,
      emissiveIntensity: 0.95,
      roughness: 0.25,
    });
    const bulbGeo = new THREE.SphereGeometry(0.042, 8, 8);
    for (let p = 0; p < fencePosts.length - 1; p++) {
      const a = fencePosts[p], b = fencePosts[p + 1];
      const mid = a.clone().lerp(b, 0.5);
      mid.y -= 0.18;
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      const wire = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.008, 4, false), wireMat);
      fenceGroup.add(wire);
      for (let k = 1; k <= 4; k++) {
        const pt = curve.getPoint(k / 5);
        const bulb = new THREE.Mesh(bulbGeo, bulbMat);
        bulb.position.set(pt.x, pt.y - 0.035, pt.z);
        fenceGroup.add(bulb);
      }
    }
    parkProps.add(fenceGroup);

    // 6. 温馨小红顶木狗屋（放在左后方栅栏前，很有后花园归属感）
    const doghouse = new THREE.Group();
    {
      const body = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.88, 1.32), woodMat);
      body.position.y = 0.44;
      body.castShadow = true; body.receiveShadow = true;
      doghouse.add(body);

      // 人字形暖红木屋顶
      const roofL = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.08, 1.54), roofMat);
      roofL.position.set(-0.32, 1.06, 0); roofL.rotation.z = 0.62; roofL.castShadow = true;
      const roofR = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.08, 1.54), roofMat);
      roofR.position.set(0.32, 1.06, 0); roofR.rotation.z = -0.62; roofR.castShadow = true;
      const ridge = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 1.56, 8), roofMat);
      ridge.rotation.x = Math.PI / 2; ridge.position.set(0, 1.29, 0);
      doghouse.add(roofL, roofR, ridge);

      // 拱形门洞（暗色深邃内腔 + 奶油白门框）
      const doorHole = new THREE.Mesh(
        new THREE.BoxGeometry(0.46, 0.56, 0.06),
        new THREE.MeshStandardMaterial({ color: 0x3b2617, roughness: 1 })
      );
      doorHole.position.set(0, 0.29, 0.65);
      const doorArch = new THREE.Mesh(
        new THREE.CylinderGeometry(0.23, 0.23, 0.06, 14),
        new THREE.MeshStandardMaterial({ color: 0x3b2617, roughness: 1 })
      );
      doorArch.rotation.x = Math.PI / 2;
      doorArch.position.set(0, 0.57, 0.65);
      // 门上方可爱小骨头铭牌
      const plate = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.09, 0.04), fenceMat);
      plate.position.set(0, 0.87, 0.67);
      doghouse.add(doorHole, doorArch, plate);
    }
    doghouse.position.set(-5.0, 0, -2.9);
    doghouse.rotation.y = 0.62;
    parkProps.add(doghouse);

    // 7. 复古铁艺木长椅 + 暖色格纹野餐毯角
    const bench = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const seat = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.055, 0.14), woodMat);
      seat.position.set(0, 0.46, -0.15 + i * 0.16); seat.castShadow = true; bench.add(seat);
      const back = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.13, 0.048), woodMat);
      back.position.set(0, 0.72 + i * 0.17, -0.34); back.rotation.x = -0.18; back.castShadow = true; bench.add(back);
    }
    [-0.68, 0.68].forEach((lx) => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.46, 0.46), ironMat);
      leg.position.set(lx, 0.23, -0.05); leg.castShadow = true; bench.add(leg);
      const arm = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.025, 8, 14, Math.PI), ironMat);
      arm.rotation.y = Math.PI / 2;
      arm.position.set(lx, 0.56, -0.04);
      bench.add(arm);
    });
    // 搭在长椅一角的暖杏色针织毯
    const blanket = new THREE.Mesh(
      new THREE.BoxGeometry(0.46, 0.04, 0.54),
      new THREE.MeshStandardMaterial({ color: 0xf4a261, roughness: 0.95 })
    );
    blanket.position.set(0.38, 0.50, 0.02);
    blanket.rotation.y = 0.08;
    bench.add(blanket);
    bench.position.set(0.2, 0, -4.9);
    bench.rotation.y = -0.08;
    parkProps.add(bench);

    // 8. 欧式花园庭院路灯（带灯罩顶盖与柔和暖光）
    const lamp = new THREE.Group();
    const lampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.15, 0.32, 10), ironMat);
    lampBase.position.y = 0.16;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.052, 2.35, 10), ironMat);
    pole.position.y = 1.32; pole.castShadow = true;
    const bulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.13, 14, 12),
      new THREE.MeshStandardMaterial({ color: 0xfff7d6, emissive: 0xffd275, emissiveIntensity: 0.85, roughness: 0.25 })
    );
    bulb.position.y = 2.58;
    const lampCap = new THREE.Mesh(new THREE.ConeGeometry(0.20, 0.15, 8), ironMat);
    lampCap.position.y = 2.74;
    lamp.add(lampBase, pole, bulb, lampCap);
    lamp.position.set(4.4, 0, -3.9);
    parkProps.add(lamp);

    // 9. 后花园洗护生活小物（均低矮不挡视角）：
    //    (a) 复古铁皮浇花壶
    const can = new THREE.Group();
    const canBody = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.24, 14), metalCanMat);
    canBody.position.y = 0.12; canBody.castShadow = true;
    const canSpout = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.03, 0.26, 8), metalCanMat);
    canSpout.position.set(0.16, 0.16, 0); canSpout.rotation.z = -0.78;
    const canRose = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.022, 0.04, 10), toolGoldMat());
    canRose.position.set(0.26, 0.26, 0); canRose.rotation.z = -0.78;
    const canHandle = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.015, 6, 14, Math.PI * 1.25), metalCanMat);
    canHandle.position.set(-0.11, 0.15, 0); canHandle.rotation.z = Math.PI * 0.45;
    can.add(canBody, canSpout, canRose, canHandle);
    can.position.set(2.55, 0, -0.45 + DOG_Z);
    can.rotation.y = -0.8;
    parkProps.add(can);

    //    (b) 陶土花盆 + 小雏菊花簇
    function makeFlowerPot(px, pz, scale = 1) {
      const pg = new THREE.Group();
      const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.16 * scale, 0.11 * scale, 0.22 * scale, 12), terraMat);
      pot.position.y = 0.11 * scale; pot.castShadow = true;
      const rimP = new THREE.Mesh(new THREE.CylinderGeometry(0.175 * scale, 0.165 * scale, 0.045 * scale, 12), terraMat);
      rimP.position.y = 0.21 * scale;
      const soil = new THREE.Mesh(new THREE.CircleGeometry(0.145 * scale, 12), darkWoodMat);
      soil.rotation.x = -Math.PI / 2; soil.position.y = 0.225 * scale;
      const bush = new THREE.Mesh(new THREE.IcosahedronGeometry(0.15 * scale, 1), leafSun);
      bush.position.y = 0.30 * scale; bush.scale.y = 0.72;
      pg.add(pot, rimP, soil, bush);
      [[-0.07, 0.38, 0.05], [0.07, 0.40, -0.04], [0.0, 0.42, 0.06]].forEach(([ox, oy, oz]) => {
        const fl = new THREE.Mesh(new THREE.SphereGeometry(0.036 * scale, 7, 6), new THREE.MeshStandardMaterial({ color: 0xfff3a8, roughness: 0.6 }));
        fl.position.set(ox * scale, oy * scale, oz * scale);
        pg.add(fl);
      });
      pg.position.set(px, 0, pz);
      parkProps.add(pg);
    }
    makeFlowerPot(-2.55, -0.85 + DOG_Z, 1.05);
    makeFlowerPot(-2.22, -1.20 + DOG_Z, 0.78);
    makeFlowerPot(2.92, -0.82 + DOG_Z, 0.85);

    //    (c) 小木桶沐浴篮 + 黄色小鸭子（点题“户外给比格洗澡”的温馨故事感）
    const caddy = new THREE.Group();
    const tub = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.20, 0.22, 16), woodMat);
    tub.position.y = 0.11; tub.castShadow = true;
    const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.225, 0.012, 6, 20), ironMat);
    hoop.rotation.x = Math.PI / 2; hoop.position.y = 0.16;
    const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.048, 0.19, 10), new THREE.MeshStandardMaterial({ color: 0x79c8e8, roughness: 0.35 }));
    bottle.position.set(-0.07, 0.24, 0.02);
    const duckMat = new THREE.MeshStandardMaterial({ color: 0xffd23f, roughness: 0.35 });
    const duckBody = new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 8), duckMat);
    duckBody.scale.set(1.2, 0.85, 0.9); duckBody.position.set(0.08, 0.24, -0.02);
    const duckHead = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), duckMat);
    duckHead.position.set(0.13, 0.30, -0.02);
    const duckBeak = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.036, 6), new THREE.MeshStandardMaterial({ color: 0xff7b29, roughness: 0.5 }));
    duckBeak.rotation.z = -Math.PI / 2; duckBeak.position.set(0.175, 0.295, -0.02);
    caddy.add(tub, hoop, bottle, duckBody, duckHead, duckBeak);
    caddy.position.set(-2.35, 0, 0.65 + DOG_Z);
    caddy.rotation.y = 0.4;
    parkProps.add(caddy);

    //    (d) 彩色皮球 + 橙色飞盘 + 圆润草坪小石块
    const ball = new THREE.Mesh(
      new THREE.SphereGeometry(0.12, 18, 14),
      new THREE.MeshStandardMaterial({ color: 0xff6b57, roughness: 0.38 })
    );
    ball.position.set(1.92, 0.12, 1.48 + DOG_Z); ball.castShadow = true;
    const ballStripe = new THREE.Mesh(
      new THREE.TorusGeometry(0.118, 0.014, 8, 20),
      new THREE.MeshStandardMaterial({ color: 0xfff3c4, roughness: 0.45 })
    );
    ballStripe.rotation.x = 0.5;
    ball.add(ballStripe);
    parkProps.add(ball);

    const frisbee = new THREE.Mesh(
      new THREE.CylinderGeometry(0.15, 0.16, 0.026, 22),
      new THREE.MeshStandardMaterial({ color: 0xffa73b, roughness: 0.42 })
    );
    frisbee.position.set(-1.95, 0.02, 1.52 + DOG_Z); frisbee.rotation.z = 0.05; frisbee.castShadow = true;
    parkProps.add(frisbee);

    [[-2.6, 2.1, 0.14], [2.7, 2.3, 0.10], [-3.7, 1.5, 0.09], [3.5, 0.6, 0.11]].forEach(([rx, rz, r]) => {
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 1), stoneDarkMat);
      rock.position.set(rx, r * 0.48, rz + DOG_Z);
      rock.scale.set(1.2, 0.72, 1.0);
      rock.rotation.set(rx, rz, rx * 2);
      rock.castShadow = true;
      parkProps.add(rock);
    });

    // 10. 实例化 3D 微风草簇（单次 Draw Call，为草坪增加毛茸茸的立体层次与近景纵深）
    const tuftCount = isSoftwareGL ? 110 : 280;
    const bladeGeo = new THREE.ConeGeometry(0.026, 0.16, 4);
    bladeGeo.translate(0, 0.08, 0);
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x76bc54, roughness: 0.92 });
    grassInstMesh = new THREE.InstancedMesh(bladeGeo, bladeMat, tuftCount);
    grassBaseMatrices = [];
    const dummy = new THREE.Object3D();
    const cTmp = new THREE.Color();
    for (let i = 0; i < tuftCount; i++) {
      const a = rand() * Math.PI * 2;
      const rr = 1.92 + Math.pow(rand(), 0.72) * 5.8;
      const gx = Math.cos(a) * rr;
      const gz = Math.sin(a) * rr + DOG_Z;
      const scY = 0.65 + rand() * 0.95;
      const scXZ = 0.75 + rand() * 0.65;
      const rotY = rand() * Math.PI * 2;
      const tilt = (rand() - 0.5) * 0.26;
      dummy.position.set(gx, 0, gz);
      dummy.rotation.set(tilt, rotY, (rand() - 0.5) * 0.22);
      dummy.scale.set(scXZ, scY, scXZ);
      dummy.updateMatrix();
      grassInstMesh.setMatrixAt(i, dummy.matrix);
      grassBaseMatrices.push({ x: gx, z: gz, rotY, tilt, scXZ, scY, phase: rand() * 6.28 });
      cTmp.setHSL(0.265 + (rand() - 0.5) * 0.04, 0.46 + rand() * 0.12, 0.44 + rand() * 0.12);
      grassInstMesh.setColorAt(i, cTmp);
    }
    grassInstMesh.instanceMatrix.needsUpdate = true;
    if (grassInstMesh.instanceColor) grassInstMesh.instanceColor.needsUpdate = true;
    parkProps.add(grassInstMesh);

    // 11. 精致多瓣野花簇（雏菊、毛茛、粉波斯菊、薰衣草）
    const stemMat = new THREE.MeshStandardMaterial({ color: 0x458638, roughness: 0.95 });
    const petalPalette = [0xffffff, 0xffe26a, 0xffa6b8, 0xcab0ff, 0xffbe73, 0xffffff];
    const centerMat = new THREE.MeshStandardMaterial({ color: 0xffc83b, roughness: 0.6 });
    const petalGeo = new THREE.CircleGeometry(0.022, 6);
    const stemGeo = new THREE.CylinderGeometry(0.007, 0.009, 0.14, 5);
    const centerGeo = new THREE.SphereGeometry(0.015, 6, 6);
    const petalMats = petalPalette.map((col) => new THREE.MeshStandardMaterial({ color: col, roughness: 0.65, side: THREE.DoubleSide }));

    const flowerCount = isSoftwareGL ? 26 : 52;
    for (let i = 0; i < flowerCount; i++) {
      const a = rand() * Math.PI * 2;
      const rr = 2.02 + rand() * 4.4;
      const fx = Math.cos(a) * rr, fz = Math.sin(a) * rr + DOG_Z - 0.3;
      const fg = new THREE.Group();
      const h = 0.09 + rand() * 0.08;
      const stem = new THREE.Mesh(stemGeo, stemMat);
      stem.scale.y = h / 0.14;
      stem.position.y = h * 0.5;
      fg.add(stem);

      const head = new THREE.Group();
      head.position.y = h + 0.01;
      const pMat = petalMats[i % petalMats.length];
      for (let p = 0; p < 5; p++) {
        const pa = (p / 5) * Math.PI * 2;
        const pet = new THREE.Mesh(petalGeo, pMat);
        pet.rotation.x = -Math.PI / 2 + 0.25;
        pet.position.set(Math.cos(pa) * 0.021, 0, Math.sin(pa) * 0.021);
        head.add(pet);
      }
      const ctr = new THREE.Mesh(centerGeo, centerMat);
      ctr.position.y = 0.006;
      head.add(ctr);
      head.rotation.x = (rand() - 0.5) * 0.35;
      head.rotation.z = (rand() - 0.5) * 0.35;
      fg.add(head);
      fg.position.set(fx, 0, fz);
      parkProps.add(fg);
    }

    // 12. 蓬松暖白云朵（多层次柔白球群，缓缓飘过天空）
    const cloudMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xfff5e4,
      emissiveIntensity: 0.25,
      roughness: 1,
      transparent: true,
      opacity: 0.92,
    });
    [
      [-7.5, 6.2, -11.5, 1.35],
      [5.8, 6.8, -12.5, 1.6],
      [0.4, 6.4, -14.5, 1.15],
      [-11.0, 5.6, -6.0, 1.2],
      [10.5, 5.9, -7.2, 1.3],
    ].forEach(([cx, cy, cz, cs]) => {
      const cl = new THREE.Group();
      [[0, 0, 0, 0.72], [0.68, -0.08, 0.08, 0.52], [-0.66, -0.06, -0.05, 0.54], [0.24, 0.28, -0.06, 0.46], [-0.28, 0.22, 0.08, 0.42]].forEach(([ox, oy, oz, r]) => {
        const s = new THREE.Mesh(new THREE.SphereGeometry(r * cs, 14, 10), cloudMat);
        s.position.set(ox * cs, oy * cs, oz * cs);
        s.scale.y = 0.56;
        cl.add(s);
      });
      cl.position.set(cx, cy, cz);
      cl.userData.isCloud = true;
      cl.userData.speed = 0.035 + rand() * 0.03;
      parkProps.add(cl);
    });

    // 13. 两只轻盈花园蝴蝶（双翅扇动，沿 8 字花丛路径巡游）
    const wingGeo = new THREE.PlaneGeometry(0.052, 0.042);
    [0xffd166, 0xffa6c1].forEach((col, bi) => {
      const bGroup = new THREE.Group();
      const wMat = new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide });
      const wL = new THREE.Mesh(wingGeo, wMat);
      wL.position.x = -0.026;
      const wR = new THREE.Mesh(wingGeo, wMat);
      wR.position.x = 0.026;
      const pivL = new THREE.Group(); pivL.add(wL);
      const pivR = new THREE.Group(); pivR.add(wR);
      bGroup.add(pivL, pivR);
      scene.add(bGroup);
      butterflies.push({
        group: bGroup, pivL, pivR,
        cx: bi === 0 ? -2.4 : 2.5,
        cz: DOG_Z + (bi === 0 ? -0.9 : 0.4),
        rx: 0.95 + bi * 0.35,
        rz: 0.75 + bi * 0.25,
        baseY: 0.65 + bi * 0.22,
        speed: 0.45 + bi * 0.14,
        phase: bi * 2.8,
      });
    });

    function toolGoldMat() {
      return new THREE.MeshStandardMaterial({ color: 0xe6be63, roughness: 0.36, metalness: 0.45 });
    }
  }

  // ---------- 飘浮的午后暖金光尘 / 蒲公英绒毛 ----------
  const bubbles = [];
  const moteMat = new THREE.MeshBasicMaterial({ color: 0xfff8d6, transparent: true, opacity: 0.72 });
  const moteCount = isSoftwareGL ? 10 : 18;
  for (let i = 0; i < moteCount; i++) {
    const a = rand() * Math.PI * 2;
    const rr = 0.9 + rand() * 2.8;
    const by = 0.35 + rand() * 1.45;
    const br = 0.011 + rand() * 0.013;
    const b = new THREE.Mesh(new THREE.SphereGeometry(br, 7, 7), moteMat);
    b.position.set(Math.cos(a) * rr, by, Math.sin(a) * rr + DOG_Z);
    b.userData.baseX = b.position.x;
    b.userData.baseY = by;
    b.userData.baseZ = b.position.z;
    b.userData.phase = i * 1.37;
    scene.add(b);
    bubbles.push(b);
  }

  // 触摸状态卡死时的控制器重建：保留相机位置和 target，画面不会跳
  function resetControls() {
    const target = controls.target.clone();
    controls.dispose();
    controls = createControls();
    controls.target.copy(target);
    controls.enabled = true;
    controls.update();
  }

  // 环境动画：光尘轻浮、云缓缓飘、树冠与草簇轻摆、蝴蝶翩翩飞舞
  const _grassDummy = new THREE.Object3D();
  let grassAnimAcc = 0;
  function updateAmbient(t, dt) {
    // 视角一键复位平滑插值动画
    if (camResetAnim) {
      camResetAnim.elapsed += dt;
      const p = Math.min(1, camResetAnim.elapsed / camResetAnim.dur);
      const ease = 1 - Math.pow(1 - p, 3);
      camera.position.lerpVectors(camResetAnim.startPos, DEFAULT_CAM_POS, ease);
      controls.target.lerpVectors(camResetAnim.startTarget, DEFAULT_CAM_TARGET, ease);
      if (p >= 1) camResetAnim = null;
    }
    for (let i = 0; i < bubbles.length; i++) {
      const b = bubbles[i];
      const ph = b.userData.phase;
      b.position.y = b.userData.baseY + Math.sin(t * 1.25 + ph) * 0.06;
      b.position.x = b.userData.baseX + Math.cos(t * 0.75 + ph) * 0.05;
    }
    for (let i = 0; i < parkProps.children.length; i++) {
      const c = parkProps.children[i];
      if (c.userData.isCloud) {
        c.position.x += dt * (c.userData.speed || 0.045);
        if (c.position.x > 16) c.position.x = -16;
      }
    }
    for (let i = 0; i < swayNodes.length; i++) {
      const sn = swayNodes[i];
      sn.obj.rotation.z = Math.sin(t * sn.speed + sn.phase) * sn.amp;
      sn.obj.rotation.x = Math.cos(t * sn.speed * 0.7 + sn.phase) * sn.amp * 0.5;
    }
    for (let i = 0; i < butterflies.length; i++) {
      const bf = butterflies[i];
      const a = t * bf.speed + bf.phase;
      const nx = bf.cx + Math.sin(a) * bf.rx;
      const nz = bf.cz + Math.sin(a * 2) * 0.5 * bf.rz;
      const ny = bf.baseY + Math.sin(a * 2.7) * 0.18;
      const dx = Math.cos(a) * bf.rx * bf.speed;
      const dz = Math.cos(a * 2) * bf.rz * bf.speed;
      bf.group.position.set(nx, ny, nz);
      bf.group.rotation.y = Math.atan2(dx, dz);
      const flap = Math.sin(t * 15.0 + bf.phase) * 0.72;
      bf.pivL.rotation.z = flap;
      bf.pivR.rotation.z = -flap;
    }
    // 节流更新草簇微风摆动（约 24Hz），丝滑且几乎零 CPU 开销
    if (grassInstMesh && grassBaseMatrices) {
      grassAnimAcc += dt;
      if (grassAnimAcc >= 0.042) {
        grassAnimAcc = 0;
        for (let i = 0; i < grassBaseMatrices.length; i++) {
          const g = grassBaseMatrices[i];
          const sway = Math.sin(t * 1.9 + g.phase + g.x * 0.45) * 0.10;
          _grassDummy.position.set(g.x, 0, g.z);
          _grassDummy.rotation.set(g.tilt + sway * 0.5, g.rotY, sway);
          _grassDummy.scale.set(g.scXZ, g.scY, g.scXZ);
          _grassDummy.updateMatrix();
          grassInstMesh.setMatrixAt(i, _grassDummy.matrix);
        }
        grassInstMesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  // 自适应画质：只收壳层层数和关阴影，永不降低像素比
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
    createControls, resetControls, resetCameraView, updateAmbient, adaptQuality, resize,
    get controls() { return controls; },
    get maxAnisotropy() { return maxAnisotropyValue; },
    setMaxAnisotropy(v) { maxAnisotropyValue = v; },
    get degradedEver() { return degradedEver; },
    get degradeLevel() { return degradeLevel; },
  };
}

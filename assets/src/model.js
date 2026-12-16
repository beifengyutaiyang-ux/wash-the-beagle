// model.js —— 比格 GLB 加载、蒙皮权重重写、眼球、骨骼动画播放器、
// Rest Pose 缓存。GLB 内部 Mesh/骨骼名称表与权重重写逻辑见 README。
//
// 接口：
// createModel({sceneApi, fur, dirt, wetness, modelUrl}) 立即返回 api
// 对象（字段先空），await api.load() 后 dogMesh/headBone/neckBone/
// eyeGroups/closedEyeGroups/shellMeshes/mixer/animActions 就绪。
// playAnim(name, fade) / currentAnimName / celebrateQueue（庆祝队列，
// actions 在 finished 时推进）/ restPose（Map: 骨名 -> 初始姿态克隆）
// setAnimFinishedHandler(fn) 注入 actions 的 finished 处理。
// 依赖方向：model -> scene/fur/dirt/wetness（注入），不反向依赖玩法。
import * as THREE from 'three';
import { GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import { smoothstep} from './grid.js';

/* ================= 眼球（独立网格，盖住贴图上画的黑眼睛） =================
   mint 模型的眼睛只是 diffuse 贴图上画的两个黑点，没有眼白、没有眼球几何。
   以下参数为实测值（模型几何局部坐标 = gltf.scene 局部坐标，见 eyes.md）：
   表面中心点 / 表面法线 / 贴图 UV。眼球先按几何局部坐标挂在 gltf.scene 下，
   再用 Head.attach() 改挂到 Head 骨骼下（attach 保持世界变换不变，等于一次
   坐标换算），之后跟随头的骨骼动画；仍自动跟随归一化缩放和呼吸起伏。 */
export const EYES = [
{ name: 'left',  center: [-0.1286, 0.6271, 0.6860], normal: [-0.465, -0.077, 0.882], uv: [0.1059, 0.8986], outward: -1 },
{ name: 'right', center: [ 0.1200, 0.6279, 0.6854], normal: [ 0.384, 0.030, 0.923], uv: [0.9107, 0.6864], outward: 1 },
];
// 眼球尺寸（2026-12-07 按眼窝实测放大）：用 BVH 射线高度场量过眼窝剖面——
// 眼窝 rim 隆起圈半径中位数左 0.054 / 右 0.058（开口直径约 0.11–0.12），
// 表面回到中心切平面在 r≈0.08。旧球 R=0.026 可见帽直径只有约 0.046，
// 连画上去的暗核宽（0.068）都不到，缩在眼窝里像豆豆眼。
// 球 R=0.073、内沉 0.049 时：对切平面帽直径约 0.108，扣掉 rim 隆起后
// 实际可见直径约 0.098，填满眼窝又不越过 rim；帽高约 0.024，是自然的眼球凸度。
// 2026-12-07 再微调缩小一圈：R=0.068（小约 7%）、内沉按比例改 0.046，
// 可见直径约 0.091，仍填满眼窝、坐稳不凸不陷，只是不再撑得满满的。
export const EYE_R = 0.068;      // 眼球半径
export const EYE_SINK = 0.046;   // 球心沿法线向内沉入量

/* ================= 四只脚掌底面梅花粉色肉垫配置（绑定姿态实测坐标） =================
   离线实测 beagle.glb 四只脚掌底面均 100% 刚性绑定在 FrontPaw{L,R} / RearPaw{L,R} 骨骼上，
   且脚底平坦面集中在距中心约 ±0.055 范围、y ≈ -0.874（最低顶点 -0.8773）。
   每只脚掌构建 1 颗三叶心形主掌心垫 + 4 颗扇形圆润小脚趾肉垫，先按绑定姿态定位，
   再 attach 到对应 Paw 骨骼上，躺下露脚底板时饱满立体；并由 fur.js 在脚底核心区清毛防遮挡。 */
export const PAWS = [
  { name: 'FrontPawL', bone: 'FrontPawL', center: [ 0.240, -0.874,  0.352], scale: 1.00 },
  { name: 'FrontPawR', bone: 'FrontPawR', center: [-0.242, -0.874,  0.348], scale: 0.99 },
  { name: 'RearPawL',  bone: 'RearPawL',  center: [ 0.233, -0.874, -0.786], scale: 0.95 },
  { name: 'RearPawR',  bone: 'RearPawR',  center: [-0.231, -0.874, -0.787], scale: 0.95 },
];

// 生成粉色梅花肉垫的程序化渐变色彩贴图与柔和微颗粒凹凸贴图（四只脚掌共享）
function makePawPadMaterials() {
  const S = 256;
  // 1. 娇嫩肉粉色径向渐变 + 极轻微有机血色纹理（中心嫩粉 -> 边缘暖玫瑰粉过渡，自然融入脚底）
  const cCol = document.createElement('canvas');
  cCol.width = cCol.height = S;
  const ctx = cCol.getContext('2d');
  const grad = ctx.createRadialGradient(S * 0.5, S * 0.5, S * 0.04, S * 0.5, S * 0.5, S * 0.5);
  grad.addColorStop(0.00, '#ffc4cf');
  grad.addColorStop(0.45, '#f9a3b3');
  grad.addColorStop(0.78, '#e87e93');
  grad.addColorStop(1.00, '#c25e73');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, S, S);
  // 叠一层极细腻的肉垫肤质柔点
  for (let i = 0; i < 650; i++) {
    const px = Math.random() * S;
    const py = Math.random() * S;
    const r = 1.0 + Math.random() * 2.4;
    ctx.fillStyle = Math.random() > 0.5 ? 'rgba(255,232,238,0.12)' : 'rgba(186,84,106,0.10)';
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const colorTex = new THREE.CanvasTexture(cCol);
  colorTex.colorSpace = THREE.SRGBColorSpace;

  // 2. 真犬脚垫细密微颗粒凹凸贴图（柔润 Q 弹而非塑料光球）
  const cBump = document.createElement('canvas');
  cBump.width = cBump.height = S;
  const bCtx = cBump.getContext('2d');
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, S, S);
  for (let i = 0; i < 1600; i++) {
    const px = Math.random() * S;
    const py = Math.random() * S;
    const r = 1.1 + Math.random() * 2.1;
    const lum = 108 + ((Math.random() * 56) | 0);
    bCtx.fillStyle = `rgb(${lum},${lum},${lum})`;
    bCtx.beginPath();
    bCtx.arc(px, py, r, 0, Math.PI * 2);
    bCtx.fill();
  }
  const bumpTex = new THREE.CanvasTexture(cBump);

  // 主掌心垫与趾垫共享柔和肉感物理材质
  const padMat = new THREE.MeshPhysicalMaterial({
    map: colorTex,
    bumpMap: bumpTex,
    bumpScale: 0.0022,
    roughness: 0.46,
    metalness: 0,
    clearcoat: 0.24,
    clearcoatRoughness: 0.42,
    sheen: 0.38,
    sheenRoughness: 0.65,
    sheenColor: new THREE.Color(0xffd8e1),
  });

  // 脚底嫩肉之间的柔和暖奶杏色底衬（与周围暖奶棕绒毛自然衔接，衬托粉色梅花肉垫干净清爽）
  const underMat = new THREE.MeshStandardMaterial({
    color: 0xe6c8b6,
    roughness: 0.84,
    metalness: 0,
  });

  return { padMat, underMat };
}

// 构造饱满枕头状肉垫曲面：按轮廓函数 contour(theta) 绕中心展开，
// 边缘向上埋入脚掌皮内 +0.0032（防露缝），中心向下（-Y）柔和鼓出 depth
function makePlumpPadGeometry(rx, rz, depth, shapeFn, rings = 12, segs = 32) {
  const pos = [];
  const uvs = [];
  const idx = [];
  const bury = 0.0032; // 边缘轻微嵌入脚底毛皮里，边缘过渡自然无空隙

  // 顶点 0：穹顶中心（最饱满处，朝 -Y）
  pos.push(0, -depth, 0);
  uvs.push(0.5, 0.5);

  for (let r = 1; r <= rings; r++) {
    const rho = r / rings; // 0(中心) -> 1(外缘)
    // 枕头状平滑穹顶：中心丰满圆润、边缘干脆收弧进入脚底
    const dome = Math.pow(Math.max(0, 1 - rho * rho), 0.54);
    const y = bury - (bury + depth) * dome;
    for (let s = 0; s <= segs; s++) {
      const th = (s / segs) * Math.PI * 2;
      const scaleR = shapeFn ? shapeFn(th) : 1.0;
      const x = Math.cos(th) * rx * rho * scaleR;
      const z = Math.sin(th) * rz * rho * scaleR;
      pos.push(x, y, z);
      uvs.push(0.5 + Math.cos(th) * 0.48 * rho, 0.5 + Math.sin(th) * 0.48 * rho);
    }
  }

  const stride = segs + 1;
  // 中心扇面（法线朝 -Y：从下往上看为逆时针，即在 XZ 平面中按 (0, next, curr) 绕序）
  for (let s = 0; s < segs; s++) {
    idx.push(0, 1 + s, 1 + s + 1);
  }
  for (let r = 1; r < rings; r++) {
    const row0 = 1 + (r - 1) * stride;
    const row1 = 1 + r * stride;
    for (let s = 0; s < segs; s++) {
      const a = row0 + s, b = a + 1, c = row1 + s, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

// 构造单只脚掌的五瓣梅花粉色肉垫（1 颗三叶心形主掌垫 + 4 颗扇形圆润趾垫）
function makePawPadGroup(paw, mats) {
  const s = paw.scale;
  const group = new THREE.Group();
  group.name = 'PawPads_' + paw.name;
  group.position.set(paw.center[0], paw.center[1], paw.center[2]);

  // 1. 三叶心形主掌心垫（前顶圆润、后方左右两叶丰满外展、后底缘正中微凹）
  const mainPadShape = (th) => {
    const sinT = Math.sin(th); // +1 朝脚趾(+Z), -1 朝脚跟(-Z)
    const cosT = Math.cos(th);
    // 后方左右双叶外鼓 + 后正中浅心形凹槽 + 前顶圆弧微收
    const backLobes = Math.max(0, -sinT) * 0.24 * Math.pow(Math.abs(cosT), 1.3);
    const backNotch = Math.pow(Math.max(0, -sinT), 3.0) * (1 - Math.min(1, cosT * cosT * 3.8)) * 0.26;
    const frontTip = Math.pow(Math.max(0, sinT), 2.2) * 0.08;
    return 0.94 + backLobes - backNotch + frontTip;
  };
  const mainPadGeo = makePlumpPadGeometry(0.032 * s, 0.0245 * s, 0.0066, mainPadShape, 14, 36);
  const mainPad = new THREE.Mesh(mainPadGeo, mats.padMat);
  mainPad.position.set(0, 0, -0.0155 * s);
  group.add(mainPad);

  // 2. 四颗梅花扇形小脚趾肉垫（内侧两颗靠前饱满，外侧两颗略后外展，构成经典狗爪梅花瓣）
  const toeSpecs = [
    { x: -0.0152, z:  0.0335, rx: 0.0124, rz: 0.0168, rotY:  0.16 }, // 中内趾 L
    { x:  0.0152, z:  0.0335, rx: 0.0124, rz: 0.0168, rotY: -0.16 }, // 中内趾 R
    { x: -0.0365, z:  0.0140, rx: 0.0114, rz: 0.0152, rotY:  0.42 }, // 外侧趾 L
    { x:  0.0365, z:  0.0140, rx: 0.0114, rz: 0.0152, rotY: -0.42 }, // 外侧趾 R
  ];
  const toeShape = (th) => 1.0 + 0.05 * Math.sin(th); // 前端略圆润微宽，像小豆豆
  for (const toe of toeSpecs) {
    const geo = makePlumpPadGeometry(toe.rx * s, toe.rz * s, 0.0060, toeShape, 10, 24);
    const mesh = new THREE.Mesh(geo, mats.padMat);
    mesh.position.set(toe.x * s, 0, toe.z * s);
    mesh.rotation.y = toe.rotY;
    group.add(mesh);
  }

  // 3. 脚心极薄柔和淡粉皮底托（填补主垫与趾垫缝隙处的粉白过渡，不凸出表面）
  const underGeo = makePlumpPadGeometry(0.044 * s, 0.042 * s, 0.0012, null, 8, 24);
  const underMesh = new THREE.Mesh(underGeo, mats.underMat);
  underMesh.position.set(0, 0.0005, 0.004 * s);
  group.add(underMesh);

  return group;
}

// 把贴图上画的旧眼睛重绘成周围毛色：填充色取每只眼 UV 圆环（0.02–0.03）的中值毛色，边缘羽化
function repaintPaintedEyes(furMat) {
  const src = furMat.map;
  if (!src || !src.image) return;
  const img = src.image;
  const W = img.width, H = img.height;
  if (!W || !H) return;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const median = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
  for (const eye of EYES) {
    const cx = eye.uv[0] * W, cy = (1 - eye.uv[1]) * H;
    const rIn = 0.02 * W, rOut = 0.03 * W;
    const rs = [], gs = [], bs = [];
    const x0 = Math.max(0, Math.floor(cx - rOut)), x1 = Math.min(W - 1, Math.ceil(cx + rOut));
    const y0 = Math.max(0, Math.floor(cy - rOut)), y1 = Math.min(H - 1, Math.ceil(cy + rOut));
    // 只回读眼周约 120×120 的小方块像素（~57KB），避免整张 2048×2048（16.7MB）同步回读卡住移动端主线程
    const rw = x1 - x0 + 1, rh = y1 - y0 + 1;
    const px = ctx.getImageData(x0, y0, rw, rh).data;
    for (let y = y0; y <= y1; y += 2) {
      for (let x = x0; x <= x1; x += 2) {
        const dx = x - cx, dy = y - cy;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < rIn || d > rOut) continue;
        const i = ((y - y0) * rw + (x - x0)) * 4;
        rs.push(px[i]); gs.push(px[i + 1]); bs.push(px[i + 2]);
      }
    }
    if (!rs.length) continue;
    const r = median(rs), g = median(gs), b = median(bs);
    const R = 0.027 * W; // 约 55px（2048 贴图），暗核半对角线约 0.0188 UV，实心段（0.72R≈0.0194 UV）刚好盖住，羽化边到 0.027 UV
    const grad = ctx.createRadialGradient(cx, cy, R * 0.55, cx, cy, R);
    grad.addColorStop(0, 'rgba(' + r + ',' + g + ',' + b + ',1)');
    grad.addColorStop(0.72, 'rgba(' + r + ',' + g + ',' + b + ',1)');
    grad.addColorStop(1, 'rgba(' + r + ',' + g + ',' + b + ',0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = src.colorSpace;
  tex.flipY = src.flipY;
  tex.wrapS = src.wrapS; tex.wrapT = src.wrapT;
  tex.offset.copy(src.offset); tex.repeat.copy(src.repeat);
  tex.center.copy(src.center); tex.rotation = src.rotation;
  furMat.map = tex;
  furMat.needsUpdate = true;
}

// 眼球：整颗近黑深棕、亮面（手办“阿比”式）——可见部分全是深色，
// 不留眼白；每只眼睛上部偏外侧贴一个小亮白高光圆点，眼睛的“活”全靠它。
// group 以表面法线为 +Z、+Y 尽量朝上定向
function makeEyeball(eye) {
  const n = new THREE.Vector3(eye.normal[0], eye.normal[1], eye.normal[2]).normalize();
  const center = new THREE.Vector3(eye.center[0], eye.center[1], eye.center[2]).addScaledVector(n, -EYE_SINK);
  const group = new THREE.Group();
  group.position.copy(center);
  const xAxis = new THREE.Vector3(0, 1, 0).cross(n).normalize();
  const yAxis = new THREE.Vector3().crossVectors(n, xAxis);
  group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, n));
  // 整颗球：近黑深棕 + 低粗糙度 + 清漆层，灯光下自带镜面反光，
  // 露出的部分全是这个颜色，没有白色巩膜边
  const ball = new THREE.Mesh(
  new THREE.SphereGeometry(EYE_R, 40, 28),
  new THREE.MeshPhysicalMaterial({
    color: 0x20100a, roughness: 0.12, metalness: 0,
    clearcoat: 1.0, clearcoatRoughness: 0.12,
  })
  );
  // 高光圆点：小白球微微凸出球面（半径 0.007，随眼球等比缩小），
  // 方向从法线朝上偏外侧倾斜（左眼偏左上、右眼偏右上），
  // 用 Basic 材质保证任何角度都亮白，不被光照压暗
  const glintDir = new THREE.Vector3(0, 0, 1)
    .applyEuler(new THREE.Euler(-0.34, eye.outward * 0.30, 0));
  const glint = new THREE.Mesh(
  new THREE.SphereGeometry(0.007, 16, 12),
  new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  glint.position.copy(glintDir).multiplyScalar(EYE_R - 0.002);
  group.add(ball, glint);
  group.userData.ball = ball;
  group.userData.glint = glint;
  return group;
}

// 闭眼弧线：动漫式的 ∩ 形弧线，不是把眼睛变没。
// 和眼球同一套定向（法线为 +Z），弧线贴在眼球表面前方，
// 睁眼时完全隐藏，闭眼量上来后淡入，同时眼球压扁、高光消失
function makeClosedEye(eye) {
  const n = new THREE.Vector3(eye.normal[0], eye.normal[1], eye.normal[2]).normalize();
  const center = new THREE.Vector3(eye.center[0], eye.center[1], eye.center[2]).addScaledVector(n, -EYE_SINK);
  const group = new THREE.Group();
  group.position.copy(center);
  const xAxis = new THREE.Vector3(0, 1, 0).cross(n).normalize();
  const yAxis = new THREE.Vector3().crossVectors(n, xAxis);
  group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, n));
  const arcMat = new THREE.MeshBasicMaterial({ color: 0x2a1608, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
  // TorusGeometry 默认在 XY 平面，弧段 0~PI 正好是上半圈 ∩
  const arc = new THREE.Mesh(new THREE.TorusGeometry(0.042, 0.0075, 10, 24, Math.PI), arcMat);
  arc.position.z = EYE_R * 0.82;
  arc.position.y = -0.012;
  group.add(arc);
  group.userData.arcMat = arcMat;
  group.visible = false;
  return group;
}

export function createModel({ sceneApi, fur, dirt, wetness, modelUrl}) {
  let dogMesh = null;
  const eyeGroups = []; // 两只真眼球的 group（挂在 Head 骨骼下，供诊断钩子读局部坐标）
  const closedEyeGroups = []; // 闭眼弧线 group（同样挂 Head 骨骼）
  let headBone = null; // Head 骨骼：承担目光跟随的小半 + 碰脸点头
  let neckBone = null; // Neck 骨骼：转头的枢纽，承担目光跟随的大半（见 gaze.js）
  let jawBone = null;  // Jaw 骨骼：承担张嘴叫/开心哈气的下颌旋转（见 gaze.js）
  const bones = new Map(); // 骨名 -> Bone 实例（供 actions 程序化肢体微弯快速索引）
  const shellMeshes = [];
  const dogGroup = new THREE.Group();
  dogGroup.position.y = sceneApi.PLATFORM_TOP;
  dogGroup.position.z = sceneApi.DOG_Z || 0;
  dogGroup.rotation.y = 0.55;
  sceneApi.scene.add(dogGroup);
  const restPose = new Map(); // 骨名 -> {position, quaternion, scale} 初始姿态克隆（load 时缓存）
  let animFinishedHandler = null;
  function setAnimFinishedHandler(fn) { animFinishedHandler = fn;}

  /* ================= 骨骼动画 =================
     默认 Idle 循环；擦干步骤也保持站立——Sit clip 留在模型里但不播
     （坐姿会让腿壳与身体壳在腹股沟处撑开裂缝）。庆祝是 HappyJump → Bark → SideLie 的队列，
     最后侧躺露肚皮停住（SideLie 播完不接 Idle，等摸肚皮）。
     切换都用 fadeOut/fadeIn 交叉淡入淡出。Walk 已加载但本玩法不用。 */
  let mixer = null;
  let animActions = {};
  let currentAnimAction = null;
  let currentAnimName = 'idle';
  let celebrateQueue = [];

  function setupAnimations(gltf) {
    mixer = new THREE.AnimationMixer(gltf.scene);
    // 重定位过枢轴的耳朵与尾巴骨骼只保留旋转与缩放轨道，过滤掉原始 .position 轨道，
    // 避免动画 clip 把尾根/耳根枢轴拉回模型旧位置
    const stripPosBones = new Set(['Tail1', 'Tail2', 'Tail3', 'EarL', 'EarTipL', 'EarR', 'EarTipR']);
    for (const clip of gltf.animations) {
      clip.tracks = clip.tracks.filter((tr) => {
        if (!tr.name.endsWith('.position')) return true;
        const bName = tr.name.slice(0, tr.name.length - '.position'.length);
        return !stripPosBones.has(bName);
      });
      const action = mixer.clipAction(clip);
      const loop = clip.name === 'Idle' || clip.name === 'Walk';
      action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
      action.clampWhenFinished = !loop;
      animActions[clip.name] = action;
    }
    if (!animActions.Idle) throw new Error('模型里没有 Idle 动画');
    // finished 的业务处理（起身收尾 / 庆祝队列推进）在 actions.js，
    // 由 main 通过 setAnimFinishedHandler 注入，避免 model 反向依赖玩法状态
    mixer.addEventListener('finished', (e) => { if (animFinishedHandler) animFinishedHandler(e);});
    playAnim('Idle', 0);
  }
  function playAnim(name, fade = 0.35) {
    const next = animActions[name];
    if (!next) return false;
    if (currentAnimAction === next) return true;
    if (name !== 'HappyJump' && name !== 'Bark') celebrateQueue = [];
    if (currentAnimAction) currentAnimAction.fadeOut(fade);
    next.reset().fadeIn(fade).play();
    currentAnimAction = next;
    currentAnimName = name;
    return true;
  }

  /* ================= 蒙皮权重修复：把头当成一整块皮肤 =================
     【实测结论】mint 原始权重的两个毛病（离线按 GLB 逐顶点验过）：
     1) 模型是 148 片没焊合的壳，同一位置的重合顶点有 1043 组权重不一致
        （头颈区 281 组，最大差 1.0：一份 100% Head、双生份 100% Chest），
        头一动双生顶点就分家——画面上就是“头像被切开一样”。
     2) 后脑勺（z 0.28~0.45、y>0.45）顶点权重几乎全在 Chest/Spine 上，
        Head 单独转 0.5 rad 时只有 12% 的后脑顶点跟着动，脸颊 53%、颈部 0%：
        不是耳朵骨不跟（耳朵是 Head 的子骨骼），是耳根、后脑、脸颊
        这些“皮”压根没绑在头/颈链上。
     【修法】加载后在运行时重写 geometry 的 skinIndex/skinWeight
     （底毛与壳层共用同一 geometry，改一处全生效；绑定姿态经离线
     复算不变，权重和恒为 1）：
     第一步按位置把重合顶点的权重取平均焊死，皮肤先成为一整块；
     第二步在头颈区（z 靠前、y 在胸线以上）把除耳朵/下巴（都是 Head
     的子骨骼，本就跟头走）以外的权重质量，按 z 平滑重分配到
     Neck→Head 链上：颈根偏 Neck、头顶偏 Head、中间渐变——转头时
     整块头皮被颈部带着走，接缝处只有牵扯拉伸、没有断裂。
     离线复算：修复后 Neck 转 0.275 + Head 转 0.225（合计 0.5 rad）时，
     后脑 / 脸颊 / 头顶顶点 100% 跟动，颈部皮肤跟着轻微牵扯，
     前腿和身体位移为 0。 */
  const skinRemapInfo = { weldedGroups: 0, zoneVerts: 0, backHeadNeckW: 0, lowerJawVerts: 0, lipSeamEdges: 0, earLVerts: 0, earRVerts: 0, tailVerts: 0 };

  // 将耳朵与尾巴骨骼的枢轴重定位到真实的解剖折线（必须在缓存 restPose 和播动画之前调用）：
  // 1) 原 GLB 的 Tail1 放在 y=0.50（尾巴半腰），向下弯时像从中间折断；
  //    现把 Tail1 移到真正尾根 (0, 0.29, -0.84)，Tail2/Tail3 沿尾巴全长均匀三等分，
  //    重算 skeleton.boneInverses 后绑定姿态顶点位移恒为 0，且尾巴可从根部平滑垂落。
  // 2) 原 GLB 的 EarL/EarR 放在 (±0.10, 0.62, 0.60) 偏脑门内侧；
  //    现移到真正的大蒲扇耳根折线 (±0.175, 0.635, 0.515) 与耳中段 (±0.265, 0.425, 0.515)，
  //    水流冲刷或吹风机吹拂时整片大耳朵绕真实耳根自然向外掀开翻飞。
  function rebindEarAndTailSkeleton(gltfScene, mesh) {
    const skel = mesh.skeleton;
    if (!skel) return;
    gltfScene.updateMatrixWorld(true);
    const byName = new Map(skel.bones.map((b) => [b.name, b]));
    const moveWorldPos = (name, x, y, z) => {
      const bone = byName.get(name);
      if (!bone || !bone.parent) return;
      // 保存所有直接子骨骼当前的世界坐标，避免移动父骨时把子骨顺带拖偏
      const childWorld = bone.children.map((ch) => ({
        ch,
        wp: ch.getWorldPosition(new THREE.Vector3()),
      }));
      const targetLocal = bone.parent.worldToLocal(new THREE.Vector3(x, y, z));
      bone.position.copy(targetLocal);
      gltfScene.updateMatrixWorld(true);
      for (const item of childWorld) {
        item.ch.position.copy(bone.worldToLocal(item.wp));
      }
      gltfScene.updateMatrixWorld(true);
    };
    // 尾巴三节沿全长 [0.29 .. 0.90] 均匀重排（根 -> 中 -> 尖）
    moveWorldPos('Tail1', 0, 0.29, -0.84);
    moveWorldPos('Tail2', 0, 0.45, -0.88);
    moveWorldPos('Tail3', 0, 0.66, -0.86);
    // 左右蒲扇大耳重定位到真实耳根折线与耳中段
    moveWorldPos('EarL',     0.175, 0.635, 0.515);
    moveWorldPos('EarTipL',  0.265, 0.425, 0.515);
    moveWorldPos('EarR',    -0.175, 0.635, 0.515);
    moveWorldPos('EarTipR', -0.265, 0.425, 0.515);

    // 重算骨骼逆绑定矩阵（需把 mesh.bindMatrix 考虑在内，Three.js 默认 calculateInverses 按当前世界矩阵计算）
    gltfScene.updateMatrixWorld(true);
    const meshInv = mesh.matrixWorld.clone().invert();
    for (let i = 0; i < skel.bones.length; i++) {
      const b = skel.bones[i];
      if (!skel.boneInverses[i]) skel.boneInverses[i] = new THREE.Matrix4();
      skel.boneInverses[i].copy(b.matrixWorld).premultiply(meshInv).invert();
    }
    mesh.bind(skel, mesh.matrixWorld.clone());
  }

  // 基于三维焊合拓扑 BFS 精准识别左/右两片悬垂大蒲扇耳朵（完整包含原模型错刷给 Neck 的后半片，
  // 同时严格停在耳根折线与眼窝之外，保证大耳朵自由翻飞时眼睛/脸颊/脖子 0 扯皮）
  function classifyEarFlapVertices(geo) {
    const posA = geo.getAttribute('position');
    const indexA = geo.getIndex();
    const count = posA.count;
    const earSide = new Int8Array(count); // 0=非耳片, 1=左耳(+X), -1=右耳(-X)
    if (!posA || !indexA) return earSide;

    const posMap = new Map();
    const rep = new Int32Array(count);
    for (let i = 0; i < count; i++) {
      const k = Math.round(posA.getX(i) * 10000) + ',' + Math.round(posA.getY(i) * 10000) + ',' + Math.round(posA.getZ(i) * 10000);
      let r = posMap.get(k);
      if (r === undefined) { r = i; posMap.set(k, r); }
      rep[i] = r;
    }

    const adj = new Map();
    const addEdge = (u, v) => {
      if (u === v) return;
      const ux = Math.abs(posA.getX(u)), vx = Math.abs(posA.getX(v));
      const uy = posA.getY(u), vy = posA.getY(v);
      const uz = posA.getZ(u), vz = posA.getZ(v);
      if (ux <= 0.13 || vx <= 0.13 || uy <= 0.18 || vy <= 0.18 || uz <= 0.34 || vz <= 0.34 || uz >= 0.70 || vz >= 0.70) return;
      let lu = adj.get(u); if (!lu) { lu = []; adj.set(u, lu); }
      let lv = adj.get(v); if (!lv) { lv = []; adj.set(v, lv); }
      lu.push(v); lv.push(u);
    };
    const arr = indexA.array;
    for (let t = 0; t < arr.length; t += 3) {
      const a = rep[arr[t]], b = rep[arr[t + 1]], c = rep[arr[t + 2]];
      addEdge(a, b); addEdge(b, c); addEdge(c, a);
    }

    for (const sgn of [1, -1]) {
      const vis = new Set();
      const queue = [];
      for (let i = 0; i < count; i++) {
        if (rep[i] !== i) continue;
        const ax = posA.getX(i) * sgn;
        const py = posA.getY(i), pz = posA.getZ(i);
        if (ax > 0.255 && py > 0.22 && py < 0.56 && pz > 0.40 && pz < 0.62) {
          vis.add(i);
          queue.push(i);
        }
      }
      let head = 0;
      while (head < queue.length) {
        const u = queue[head++];
        const nbs = adj.get(u);
        if (!nbs) continue;
        for (let k = 0; k < nbs.length; k++) {
          const v = nbs[k];
          if (vis.has(v)) continue;
          const px = posA.getX(v), py = posA.getY(v), pz = posA.getZ(v);
          const ax = px * sgn;
          const minAx = py > 0.58 ? 0.165 : (pz > 0.57 ? 0.175 : 0.210);
          if (ax <= minAx || py <= 0.21 || py >= 0.685 || pz <= 0.37 || pz >= 0.655) continue;
          // 眼窝绝对禁区：距离两只眼球中心 < 0.135 的顶点永不划入耳片
          const dEyeL = Math.hypot(px - EYES[0].center[0], py - EYES[0].center[1], pz - EYES[0].center[2]);
          const dEyeR = Math.hypot(px - EYES[1].center[0], py - EYES[1].center[1], pz - EYES[1].center[2]);
          if (Math.min(dEyeL, dEyeR) < 0.135) continue;
          vis.add(v);
          queue.push(v);
        }
      }
      for (let i = 0; i < count; i++) {
        if (vis.has(rep[i])) earSide[i] = sgn;
      }
    }
    return earSide;
  }
  // 按 UV 连通壳识别下颌（Lower Mandible）顶点：
  // 模型原始网格由 148 片 UV 壳拼成，上唇底面（Shell 11742 等，法线朝下 ny<-0.65）
  // 与下巴/下唇（Shell 12036/11221/10939/10130 等，嘴筒区最高到 y≈0.406）
  // 本来就是沿唇线断开的独立 UV 壳！旧版之所以张嘴像“封了一块布”，是因为：
  // 1) 自动刷权重时把上唇垂肉也刷了 ~0.8 的 Jaw 权重，上下唇一起往下扯；
  // 2) 全身重合顶点焊合时把嘴唇开口处的上下唇顶点也焊死了；
  // 3) 模型内部没有口腔、舌头和牙齿。
  // 这里先按几何特征精准识别下颌 UV 壳，供后续“唇缝保留不焊死 + 上下唇权重提纯 + 缝合封闭 3D 口腔”共用。
  function classifyLowerJawVertices(geo) {
    const posA = geo.getAttribute('position');
    const nrmA = geo.getAttribute('normal');
    const indexA = geo.getIndex();
    const count = posA.count;
    const isLower = new Uint8Array(count);
    if (!indexA) return isLower;
    const parent = new Int32Array(count);
    for (let i = 0; i < count; i++) parent[i] = i;
    const find = (x) => {
      while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
      return x;
    };
    const idxArr = indexA.array;
    for (let t = 0; t < idxArr.length; t += 3) {
      let ra = find(idxArr[t]), rb = find(idxArr[t + 1]);
      if (ra !== rb) parent[rb] = ra;
      ra = find(idxArr[t + 1]);
      const rc = find(idxArr[t + 2]);
      if (ra !== rc) parent[rc] = ra;
    }
    const stats = new Map();
    for (let i = 0; i < count; i++) {
      const r = find(i);
      let s = stats.get(r);
      if (!s) {
        s = { minY: 999, snoutMaxY: -999, minZ: 999, maxZ: -999, sumNY: 0, cnt: 0 };
        stats.set(r, s);
      }
      const py = posA.getY(i), pz = posA.getZ(i);
      if (py < s.minY) s.minY = py;
      if (pz > 0.68 && py > s.snoutMaxY) s.snoutMaxY = py;
      if (pz < s.minZ) s.minZ = pz;
      if (pz > s.maxZ) s.maxZ = pz;
      if (nrmA) s.sumNY += nrmA.getY(i);
      s.cnt++;
    }
    for (let i = 0; i < count; i++) {
      const s = stats.get(find(i));
      const avgNY = s.sumNY / Math.max(1, s.cnt);
      // 嘴筒区（maxZ > 0.68）内，凡是在嘴筒段最高不超过唇线（y <= 0.408），
      // 且向下延伸到下巴底/胸腹（minY < 0.355）或属于下唇侧沿（avgNY > -0.45）的壳，即为下颌壳
      if (s.maxZ > 0.68 && s.snoutMaxY <= 0.408) {
        if (s.minY < 0.355 || (s.minZ > 0.70 && avgNY > -0.45)) {
          isLower[i] = 1;
        }
      }
    }
    return isLower;
  }

  function remapHeadSkinWeights(geo, skeleton, isLowerJaw, earSide) {
    const boneNames = skeleton.bones.map((b) => b.name);
    const NB = boneNames.length;
    const iHead = boneNames.indexOf('Head');
    const iNeck = boneNames.indexOf('Neck');
    const iJaw = boneNames.indexOf('Jaw');
    const iHips = boneNames.indexOf('Hips');
    const iEarL = boneNames.indexOf('EarL');
    const iEarTipL = boneNames.indexOf('EarTipL');
    const iEarR = boneNames.indexOf('EarR');
    const iEarTipR = boneNames.indexOf('EarTipR');
    const iTail1 = boneNames.indexOf('Tail1');
    const iTail2 = boneNames.indexOf('Tail2');
    const iTail3 = boneNames.indexOf('Tail3');
    if (iHead < 0 || iNeck < 0) return;
    // GLTFLoader 已剥离节点名里的 '.'，这里使用去点号骨名，防止耳朵权重被误清
    const keepEars = new Set([iEarL, iEarR, iEarTipL, iEarTipR].filter((idx) => idx >= 0));
    const posA = geo.getAttribute('position');
    const idxA = geo.getAttribute('skinIndex');
    const wA = geo.getAttribute('skinWeight');
    if (!posA || !idxA || !wA) return;
    const count = posA.count;
    // 展开成“每顶点 × 每骨骼”的完整权重表
    const W = new Float32Array(count * NB);
    for (let i = 0; i < count; i++) {
      for (let s = 0; s < 4; s++) {
        const b = idxA.getComponent(i, s);
        const w = wA.getComponent(i, s);
        if (b >= 0 && b < NB && w) W[i * NB + b] += w;
      }
    }
    // 第一步：重合顶点（同位置的双生顶点）权重取平均，焊成一整块皮；
    // 【关键例外】嘴角前方（z > 0.722, y < 0.43, |x| < 0.105）的唇缝处，
    // 上唇壳与下颌壳各自内部焊合，绝不跨上下唇焊死！嘴角后方（z <= 0.722）照常焊合作为自然嘴角铰链。
    const groups = new Map();
    for (let i = 0; i < count; i++) {
      const px = posA.getX(i), py = posA.getY(i), pz = posA.getZ(i);
      let k = Math.round(px * 10000) + ',' + Math.round(py * 10000) + ',' + Math.round(pz * 10000);
      if (isLowerJaw && pz > 0.722 && py < 0.43 && Math.abs(px) < 0.105) {
        k += isLowerJaw[i] ? ':L' : ':U';
      }
      let g = groups.get(k);
      if (!g) { g = []; groups.set(k, g); }
      g.push(i);
    }
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      skinRemapInfo.weldedGroups++;
      const avg = new Float32Array(NB);
      for (const i of g) for (let b = 0; b < NB; b++) avg[b] += W[i * NB + b] / g.length;
      for (const i of g) for (let b = 0; b < NB; b++) W[i * NB + b] = avg[b];
    }
    // 第二步：头颈区权重向 Neck→Head 链平滑重分配 + 上下唇 Jaw 分离 + 大蒲扇耳片重绑 + 尾根平滑重绑
    let backSum = 0, backN = 0;
    for (let i = 0; i < count; i++) {
      const px = posA.getX(i), py = posA.getY(i), pz = posA.getZ(i);
      const isLow = isLowerJaw && isLowerJaw[i] === 1;
      const eSide = earSide ? earSide[i] : 0;
      if (isLow && pz > 0.68) skinRemapInfo.lowerJawVerts++;
      const f = smoothstep(0.14, 0.52, pz) * smoothstep(0.02, 0.28, py);
      if (f > 0.001) {
        skinRemapInfo.zoneVerts++;
        let pool = 0;
        for (let b = 0; b < NB; b++) {
          if (eSide !== 0 && keepEars.has(b)) continue;
          // 下颌壳暂保留原 Jaw 权重（下面专门按嘴角到下巴平滑提纯），上唇/脸颊的 Jaw 混入量一律收回池子归 Head
          if (b === iJaw && isLow) continue;
          pool += W[i * NB + b];
        }
        if (pool > 1e-6) {
          const headShare = smoothstep(0.30, 0.56, pz);
          for (let b = 0; b < NB; b++) {
            if ((eSide !== 0 && keepEars.has(b)) || (b === iJaw && isLow)) continue;
            const target = (b === iHead ? headShare : b === iNeck ? 1 - headShare : 0) * pool;
            W[i * NB + b] += (target - W[i * NB + b]) * f;
          }
        }
      }
      // 2a) 大蒲扇耳朵精准重绑（完整涵盖前后耳瓣，耳根折线平滑过渡到 Head，下半片过渡到软耳尖 EarTip）
      if (eSide !== 0 && iEarL >= 0 && iEarR >= 0) {
        const bBase = eSide > 0 ? iEarL : iEarR;
        const bTip = eSide > 0 ? iEarTipL : iEarTipR;
        if (eSide > 0) skinRemapInfo.earLVerts++; else skinRemapInfo.earRVerts++;
        // 从耳根顶部 (y≈0.675) 往下到 y≈0.555 平滑由 Head 过渡到 100% 耳骨；并按距眼窝距离做安全过渡
        const dEyeL = Math.hypot(px - EYES[0].center[0], py - EYES[0].center[1], pz - EYES[0].center[2]);
        const dEyeR = Math.hypot(px - EYES[1].center[0], py - EYES[1].center[1], pz - EYES[1].center[2]);
        const eyeSafe = smoothstep(0.135, 0.175, Math.min(dEyeL, dEyeR));
        const rootBlend = (1 - smoothstep(0.555, 0.675, py)) * smoothstep(0.168, 0.215, Math.abs(px)) * eyeSafe;
        const tipFrac = (bTip >= 0) ? (1 - smoothstep(0.32, 0.50, py)) : 0;
        for (let b = 0; b < NB; b++) W[i * NB + b] = 0;
        W[i * NB + iHead] = 1 - rootBlend;
        W[i * NB + bBase] = rootBlend * (1 - tipFrac);
        if (bTip >= 0) W[i * NB + bTip] = rootBlend * tipFrac;
      } else if (keepEars.size > 0) {
        // 非耳片顶点（例如眼眶/脸颊边缘）若原模型误刷了耳骨权重，全部回收给 Head 防扯眼皮
        let leak = 0;
        for (const eb of keepEars) { leak += W[i * NB + eb]; W[i * NB + eb] = 0; }
        if (leak > 0) W[i * NB + iHead] += leak;
      }
      // 2b) 尾巴从真正尾根 (y≈0.29) 开始平滑三段重绑，彻底消除“半截竖立、中间折断”
      if (iHips >= 0 && iTail1 >= 0 && iTail2 >= 0 && iTail3 >= 0 && pz < -0.73 && Math.abs(px) < 0.125 && py > 0.22) {
        const wTail = smoothstep(0.23, 0.35, py) * smoothstep(-0.73, -0.78, pz);
        if (wTail > 0.001) {
          skinRemapInfo.tailVerts++;
          const f2 = smoothstep(0.38, 0.52, py);
          const f3 = smoothstep(0.59, 0.74, py);
          const wT1 = wTail * (1 - f2);
          const wT2 = wTail * f2 * (1 - f3);
          const wT3 = wTail * f2 * f3;
          // 保留非尾骨原有权重按 (1 - wTail) 衰减，尾根处自然归顺 Hips，绝不撕裂臀部
          let nonTail = 0;
          for (let b = 0; b < NB; b++) {
            if (b === iTail1 || b === iTail2 || b === iTail3) W[i * NB + b] = 0;
            else nonTail += W[i * NB + b];
          }
          if (nonTail > 1e-5) {
            const scale = (1 - wTail) / nonTail;
            for (let b = 0; b < NB; b++) {
              if (b !== iTail1 && b !== iTail2 && b !== iTail3) W[i * NB + b] *= scale;
            }
          } else {
            W[i * NB + iHips] = 1 - wTail;
          }
          W[i * NB + iTail1] += wT1;
          W[i * NB + iTail2] += wT2;
          W[i * NB + iTail3] += wT3;
        }
      }
      // 嘴筒前段上下颌精准分权：
      // 1) 上唇、鼻头、两侧上垂肉（!isLow && pz > 0.62）：清零误刷的 Jaw 权重并转给 Head，张嘴时上唇纹丝不动不拉丝
      if (iJaw >= 0 && !isLow && pz > 0.62 && W[i * NB + iJaw] > 0) {
        W[i * NB + iHead] += W[i * NB + iJaw];
        W[i * NB + iJaw] = 0;
      }
      // 2) 下颌与下巴（isLow && pz > 0.66 && py < 0.42）：从嘴角铰链（z≈0.67~0.735）平滑过渡到 100% Jaw，整块下巴干净张合
      if (iJaw >= 0 && isLow && pz > 0.66 && py < 0.425) {
        let nonEarPool = 0;
        for (let b = 0; b < NB; b++) if (!keepEars.has(b)) nonEarPool += W[i * NB + b];
        if (nonEarPool > 1e-6) {
          const jawShare = smoothstep(0.67, 0.735, pz) * (1 - smoothstep(0.412, 0.435, py));
          for (let b = 0; b < NB; b++) {
            if (keepEars.has(b)) continue;
            if (b === iJaw) W[i * NB + b] = nonEarPool * jawShare;
            else if (b === iHead) W[i * NB + b] = nonEarPool * (1 - jawShare);
            else W[i * NB + b] = 0;
          }
        }
      }
      // 诊断采样：后脑区顶点落在 Neck+Head 链上的平均权重（修复前约 0.05）
      if (pz > 0.28 && pz <= 0.45 && py > 0.45 && Math.abs(px) < 0.22) {
        backSum += W[i * NB + iHead] + W[i * NB + iNeck];
        backN++;
      }
    }
    if (backN) skinRemapInfo.backHeadNeckW = backSum / backN;
    // 写回：每顶点只保留权重最大的 4 根骨骼并归一化
    for (let i = 0; i < count; i++) {
      const order = [];
      for (let b = 0; b < NB; b++) if (W[i * NB + b] > 1e-5) order.push(b);
      order.sort((a, b2) => W[i * NB + b2] - W[i * NB + a]);
      let top = order.slice(0, 4);
      let sum = 0;
      for (const b of top) sum += W[i * NB + b];
      if (sum <= 0) { top = [0]; sum = 1; }
      for (let s = 0; s < 4; s++) {
        const b = s < top.length ? top[s] : top[0];
        idxA.setComponent(i, s, b);
        wA.setComponent(i, s, s < top.length ? W[i * NB + b] / sum : 0);
      }
    }
    idxA.needsUpdate = true;
    wA.needsUpdate = true;
  }

  // 构建无缝封闭的 3D 口腔内壁（蒙皮网格，直接缝合在拆分后的上下唇边缘上）+ 粉色小舌头 + 小犬齿：
  // 闭嘴时完全藏在嘴筒内部 0 穿模、唇线 0 缝隙；张嘴时露出深色口腔、粉红微卷舌头和一排小乳牙，绝不透底穿帮。
  function buildOralInterior(furGeo, skeleton, bindMatrix, parentObj, gltfScene, headB, jawB, isLowerJaw) {
    const boneNames = skeleton.bones.map((b) => b.name);
    const iHead = boneNames.indexOf('Head');
    const iJaw = boneNames.indexOf('Jaw');
    if (iHead < 0 || iJaw < 0) return;

    const posA = furGeo.getAttribute('position');
    const idxA = furGeo.getAttribute('skinIndex');
    const wA = furGeo.getAttribute('skinWeight');
    const indexA = furGeo.getIndex();
    if (!posA || !indexA) return;

    const pKey = (i) => Math.round(posA.getX(i) * 10000) + ',' + Math.round(posA.getY(i) * 10000) + ',' + Math.round(posA.getZ(i) * 10000);
    const upperKeySet = new Set();
    const lowerKeySet = new Set();
    for (let i = 0; i < posA.count; i++) {
      const pz = posA.getZ(i), py = posA.getY(i);
      if (pz > 0.705 && py < 0.44) {
        if (isLowerJaw[i]) lowerKeySet.add(pKey(i));
        else upperKeySet.add(pKey(i));
      }
    }
    const seamKeys = new Set();
    for (const k of lowerKeySet) if (upperKeySet.has(k)) seamKeys.add(k);

    const verts = [];
    const norms = [];
    const sIdx = [];
    const sWgt = [];
    const triIdx = [];

    function pushV(x, y, z, nx, ny, nz, j0, w0, j1 = 0, w1 = 0, j2 = 0, w2 = 0, j3 = 0, w3 = 0) {
      const id = verts.length / 3;
      verts.push(x, y, z);
      norms.push(nx, ny, nz);
      sIdx.push(j0, j1, j2, j3);
      sWgt.push(w0, w1, w2, w3);
      return id;
    }
    function copyMeshVert(vi, nySign) {
      return pushV(
        posA.getX(vi), posA.getY(vi), posA.getZ(vi),
        0, nySign, 0.15,
        idxA.getComponent(vi, 0), wA.getComponent(vi, 0),
        idxA.getComponent(vi, 1), wA.getComponent(vi, 1),
        idxA.getComponent(vi, 2), wA.getComponent(vi, 2),
        idxA.getComponent(vi, 3), wA.getComponent(vi, 3)
      );
    }

    const roofCenter = pushV(0, 0.402, 0.712, 0, -1, 0.2, iHead, 1);
    const floorCenter = pushV(0, 0.372, 0.712, 0, 1, 0.2, iJaw, 1);

    const arr = indexA.array;
    let seamEdgeCount = 0;
    for (let t = 0; t < arr.length; t += 3) {
      const tri = [arr[t], arr[t + 1], arr[t + 2]];
      const low = isLowerJaw[tri[0]] === 1;
      for (let e = 0; e < 3; e++) {
        const v0 = tri[e], v1 = tri[(e + 1) % 3];
        const k0 = pKey(v0), k1 = pKey(v1);
        if (k0 !== k1 && seamKeys.has(k0) && seamKeys.has(k1)) {
          seamEdgeCount++;
          const x0 = posA.getX(v0), y0 = posA.getY(v0), z0 = posA.getZ(v0);
          const x1 = posA.getX(v1), y1 = posA.getY(v1), z1 = posA.getZ(v1);
          if (!low) {
            // 上颚顶棚：外沿 1:1 复刻上唇边缘顶点与蒙皮权重（0 缝隙），向口腔内上方拱起收拢到咽部
            const a = copyMeshVert(v0, -1);
            const b = copyMeshVert(v1, -1);
            const ai = pushV(x0 * 0.46, Math.max(y0 + 0.011, 0.398), 0.718 + (z0 - 0.718) * 0.56, 0, -1, 0.15, iHead, 1);
            const bi = pushV(x1 * 0.46, Math.max(y1 + 0.011, 0.398), 0.718 + (z1 - 0.718) * 0.56, 0, -1, 0.15, iHead, 1);
            triIdx.push(a, b, bi, a, bi, ai, ai, bi, roofCenter);
          } else {
            // 下颚底托：外沿 1:1 复刻下唇边缘顶点与蒙皮权重（0 缝隙），向口腔内下方凹陷承托舌头
            const a = copyMeshVert(v0, 1);
            const b = copyMeshVert(v1, 1);
            const ai = pushV(x0 * 0.46, Math.min(y0 - 0.008, 0.376), 0.718 + (z0 - 0.718) * 0.56, 0, 1, 0.15, iJaw, 1);
            const bi = pushV(x1 * 0.46, Math.min(y1 - 0.008, 0.376), 0.718 + (z1 - 0.718) * 0.56, 0, 1, 0.15, iJaw, 1);
            triIdx.push(a, bi, b, a, ai, bi, ai, floorCenter, bi);
          }
        }
      }
    }
    skinRemapInfo.lipSeamEdges = seamEdgeCount;

    // 咽喉与两侧腮帮暗幕：连接 Head 上颚后弧与 Jaw 下颚后弧，张嘴时随下巴自然伸展，彻底封死后方视线防穿帮
    const ARCH_N = 14;
    for (let s = 0; s < ARCH_N; s++) {
      const a0 = -Math.PI * 0.52 + (s / ARCH_N) * Math.PI * 1.04;
      const a1 = -Math.PI * 0.52 + ((s + 1) / ARCH_N) * Math.PI * 1.04;
      const ux0 = Math.sin(a0) * 0.076, uz0 = 0.712 + (1 - Math.cos(a0)) * 0.075;
      const ux1 = Math.sin(a1) * 0.076, uz1 = 0.712 + (1 - Math.cos(a1)) * 0.075;
      const u0 = pushV(ux0, 0.404, uz0, -Math.sin(a0) * 0.3, 0, 1, iHead, 1);
      const u1 = pushV(ux1, 0.404, uz1, -Math.sin(a1) * 0.3, 0, 1, iHead, 1);
      const l0 = pushV(ux0, 0.370, uz0, -Math.sin(a0) * 0.3, 0, 1, iJaw, 1);
      const l1 = pushV(ux1, 0.370, uz1, -Math.sin(a1) * 0.3, 0, 1, iJaw, 1);
      triIdx.push(u0, u1, l1, u0, l1, l0);
    }

    const oralGeo = new THREE.BufferGeometry();
    oralGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    oralGeo.setAttribute('normal', new THREE.Float32BufferAttribute(norms, 3));
    oralGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(sIdx, 4));
    oralGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sWgt, 4));
    oralGeo.setIndex(triIdx);

    const oralMat = new THREE.MeshStandardMaterial({
      color: 0x4a171e,
      roughness: 0.78,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const oralMesh = new THREE.SkinnedMesh(oralGeo, oralMat);
    oralMesh.bind(skeleton, bindMatrix);
    oralMesh.frustumCulled = false;
    parentObj.add(oralMesh);

    // ---- 3D 粉红小舌头（按绑定姿态局部坐标生成后 attach 到 Jaw 骨骼，随下巴张合） ----
    const tGroup = new THREE.Group();
    const tPos = [], tIdx = [];
    const RINGS = 10, COLS = 9;
    for (let r = 0; r <= RINGS; r++) {
      const v = r / RINGS; // 0 舌根(z=0.735) -> 1 舌尖(z=0.858)
      const z = 0.735 + v * 0.123;
      // 舌头前半圆润收尖，整体严格收在闭嘴唇线内侧（z<=0.858, |x|<=0.030），闭嘴时绝不外露
      const tipRound = v < 0.72 ? 1 : Math.sqrt(Math.max(0.02, 1 - Math.pow((v - 0.72) / 0.28, 2)));
      const halfW = (0.024 + 0.007 * Math.sin(v * Math.PI * 0.8)) * tipRound;
      const archY = 0.380 + 0.010 * Math.sin(v * Math.PI * 0.85) - (v > 0.8 ? (v - 0.8) * 0.012 : 0);
      const thick = 0.0055 * (1 - 0.45 * v * v);
      for (let c = 0; c <= COLS; c++) {
        const th = (c / COLS) * Math.PI * 2; // 绕横截面一圈（上表面带浅浅的中线舌沟）
        const cx = Math.cos(th);
        const sy = Math.sin(th);
        const x = cx * halfW;
        const groove = sy > 0 ? -0.0024 * Math.max(0, 1 - cx * cx * 2.4) * sy : 0;
        const y = archY + sy * thick + groove;
        tPos.push(x, y, z);
      }
    }
    const stride = COLS + 1;
    for (let r = 0; r < RINGS; r++) {
      for (let c = 0; c < COLS; c++) {
        const a = r * stride + c, b = a + 1, d = a + stride, e = d + 1;
        tIdx.push(a, d, b, b, d, e);
      }
    }
    const tongueGeo = new THREE.BufferGeometry();
    tongueGeo.setAttribute('position', new THREE.Float32BufferAttribute(tPos, 3));
    tongueGeo.setIndex(tIdx);
    tongueGeo.computeVertexNormals();
    const tongueMat = new THREE.MeshStandardMaterial({
      color: 0xf07c88,
      roughness: 0.36,
      metalness: 0,
    });
    tGroup.add(new THREE.Mesh(tongueGeo, tongueMat));

    // 下排可爱小犬齿与门牙（随 Jaw 动）
    const toothMat = new THREE.MeshStandardMaterial({ color: 0xfbf7ef, roughness: 0.28, metalness: 0 });
    for (const sx of [-1, 1]) {
      const fang = new THREE.Mesh(new THREE.ConeGeometry(0.0046, 0.011, 10), toothMat);
      fang.position.set(sx * 0.031, 0.389, 0.844);
      fang.rotation.x = 0.12;
      tGroup.add(fang);
    }
    for (let k = -1.5; k <= 1.5; k += 1) {
      const inc = new THREE.Mesh(new THREE.SphereGeometry(0.0031, 8, 6), toothMat);
      inc.scale.set(1, 1.25, 0.85);
      inc.position.set(k * 0.0075, 0.391, 0.855 - Math.abs(k) * 0.0015);
      tGroup.add(inc);
    }
    gltfScene.add(tGroup);

    // 上排两颗小虎牙尖（随 Head 动，藏在上唇内侧，张大嘴时微微露尖）
    const uTeethGroup = new THREE.Group();
    for (const sx of [-1, 1]) {
      const uFang = new THREE.Mesh(new THREE.ConeGeometry(0.0048, 0.011, 10), toothMat);
      uFang.position.set(sx * 0.035, 0.402, 0.842);
      uFang.rotation.x = Math.PI - 0.1;
      uTeethGroup.add(uFang);
    }
    gltfScene.add(uTeethGroup);

    sceneApi.scene.updateMatrixWorld(true);
    if (jawB) jawB.attach(tGroup);
    if (headB) headB.attach(uTeethGroup);
  }

  async function load() {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(modelUrl);

    // 带骨骼的 mint 模型：1 个 SkinnedMesh、1 个材质（diffuse / ORM / normal 三张贴图，
    // 与静态版字节相同）、1 个 skin、26 根骨骼、6 个动画 clip（Idle / Sit / Bark / HappyJump / Walk / SideLie）
    gltf.scene.traverse((o) => { if (o.isMesh && !dogMesh) dogMesh = o; });
    if (!dogMesh) throw new Error('模型里没找到网格');
    if (!dogMesh.isSkinnedMesh || !dogMesh.skeleton) throw new Error('模型没有骨骼');
    // 蒙皮与骨架修复（耳根/尾根枢轴重定位 + 焊合重合顶点 + 头颈区/上下唇/大蒲扇耳片/尾根平滑重绑）：
    // 必须在壳层毛发创建与缓存 restPose 之前做——壳层与底毛共用同一 geometry，一处生效
    rebindEarAndTailSkeleton(gltf.scene, dogMesh);
    const isLowerJaw = classifyLowerJawVertices(dogMesh.geometry);
    const earSide = classifyEarFlapVertices(dogMesh.geometry);
    remapHeadSkinWeights(dogMesh.geometry, dogMesh.skeleton, isLowerJaw, earSide);
    // 缓存骨骼初始 Rest Pose 与骨名索引：此刻还没播任何动画、骨骼处于修复后的绑定姿态。
    restPose.clear();
    bones.clear();
    for (const bone of dogMesh.skeleton.bones) {
      bones.set(bone.name, bone);
      restPose.set(bone.name, {
        position: bone.position.clone(),
        quaternion: bone.quaternion.clone(),
        scale: bone.scale.clone(),
      });
    }
    dogMesh.castShadow = true;
    dogMesh.frustumCulled = false;

    // ---- 归一化：原点在模型中心、脚不在 y=0，按包围盒缩放并抬高，让脚踩在台面上 ----
    const furGeo = dogMesh.geometry;
    furGeo.computeBoundingBox();
    const bb = furGeo.boundingBox;
    const sizeY = Math.max(bb.max.y - bb.min.y, 1e-4);
    const TARGET_H = 1.55; // 与上一版在屏幕上的高度大致一致
    const s = TARGET_H / sizeY;
    gltf.scene.scale.setScalar(s);
    gltf.scene.position.y = -bb.min.y * s;
    dogGroup.add(gltf.scene);

    headBone = gltf.scene.getObjectByName('Head');
    if (!headBone) throw new Error('模型里没找到 Head 骨骼');
    neckBone = gltf.scene.getObjectByName('Neck');
    if (!neckBone) throw new Error('模型里没找到 Neck 骨骼');
    jawBone = gltf.scene.getObjectByName('Jaw');

    // ---- 真眼球 + 3D 口腔/舌头/小犬齿 + 四只脚底梅花粉色肉垫：必须在播任何动画之前、骨骼处于绑定姿态时 attach ----
    for (const eye of EYES) {
      const g = makeEyeball(eye);
      gltf.scene.add(g);
      eyeGroups.push(g);
      const cg = makeClosedEye(eye);
      gltf.scene.add(cg);
      closedEyeGroups.push(cg);
    }
    const pawPadMats = makePawPadMaterials();
    const pawPadEntries = [];
    for (const paw of PAWS) {
      const pg = makePawPadGroup(paw, pawPadMats);
      gltf.scene.add(pg);
      pawPadEntries.push({ group: pg, bone: bones.get(paw.bone) });
    }
    sceneApi.scene.updateMatrixWorld(true);
    for (const g of eyeGroups) headBone.attach(g);
    for (const g of closedEyeGroups) headBone.attach(g);
    for (const entry of pawPadEntries) {
      if (entry.bone) entry.bone.attach(entry.group);
    }
    buildOralInterior(furGeo, dogMesh.skeleton, dogMesh.bindMatrix, dogMesh.parent, gltf.scene, headBone, jawBone, isLowerJaw);

    // ---- 骨骼动画：默认 Idle ----
    setupAnimations(gltf);

    const furMat = Array.isArray(dogMesh.material) ? dogMesh.material[0] : dogMesh.material;
    // ---- 先把贴图上画的旧眼睛重绘成毛色（必须在壳层毛发创建之前，
    // 这样底毛和壳层的 uFurMap 都用新贴图，不会出现“四只眼”或黑边） ----
    repaintPaintedEyes(furMat);
    const furTexture = furMat.map; // 毛色来自 diffuse 贴图（已重绘眼睛）
    // 各向异性过滤拉满：斜视角看狗身时贴图不再发糊
    sceneApi.setMaxAnisotropy(sceneApi.renderer.capabilities.getMaxAnisotropy());
    const maxAnisotropyValue = sceneApi.maxAnisotropy;
    if (furMat.map) { furMat.map.anisotropy = maxAnisotropyValue; furMat.map.needsUpdate = true; }
    if (furMat.normalMap) { furMat.normalMap.anisotropy = maxAnisotropyValue; furMat.normalMap.needsUpdate = true; }

    // ---- 污渍网格：全部顶点用于清洁度统计 ----
    const furVertIndices = [];
    const vcount = furGeo.getAttribute('position').count;
    for (let k = 0; k < vcount; k++) furVertIndices.push(k);
    const furPositions = furGeo.getAttribute('position').array;
    dirt.init(furGeo, furVertIndices, furPositions);
    dirt.generate();
    wetness.init(dirt.bounds, furVertIndices, furPositions, dirt.surfaceIndices);
    wetness.fill(0);
    fur.bindGrids(dirt.grid, wetness.grid);

    fur.patchBaseFur(furMat);

    // ---- 壳层毛发：沿法线多层复制同一网格（与底毛共用同一几何） ----
    const noiseTex = fur.makeFurNoiseTexture();
    for (let i = 1; i <= sceneApi.SHELL_COUNT; i++) {
      const t = i / sceneApi.SHELL_COUNT;
      const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0 });
      fur.patchShell(m, t, furTexture, noiseTex);
      // 壳层毛发也必须是蒙皮网格：与底毛共用同一几何、同一骨架，
      // 否则骨骼动起来时毛发会留在绑定姿态、和身体脱开。
      const shell = new THREE.SkinnedMesh(furGeo, m);
      shell.bind(dogMesh.skeleton, dogMesh.bindMatrix);
      shell.position.copy(dogMesh.position);
      shell.quaternion.copy(dogMesh.quaternion);
      shell.scale.copy(dogMesh.scale);
      shell.frustumCulled = false;
      dogMesh.parent.add(shell);
      shellMeshes.push(shell);
    }

  }

  return {
    load, playAnim, setAnimFinishedHandler,
    dogGroup, eyeGroups, closedEyeGroups, shellMeshes, restPose, bones, skinRemapInfo,
    get dogMesh() { return dogMesh;},
    get headBone() { return headBone;},
    get neckBone() { return neckBone;},
    get jawBone() { return jawBone;},
    get mixer() { return mixer;},
    get animActions() { return animActions;},
    get currentAnimName() { return currentAnimName;},
    get currentAnimAction() { return currentAnimAction; },
    get celebrateQueue() { return celebrateQueue;},
    set celebrateQueue(v) { celebrateQueue = v;},
  };
}

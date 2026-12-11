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
  const px = ctx.getImageData(0, 0, W, H).data;
  const median = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
  for (const eye of EYES) {
    const cx = eye.uv[0] * W, cy = (1 - eye.uv[1]) * H;
    const rIn = 0.02 * W, rOut = 0.03 * W;
    const rs = [], gs = [], bs = [];
    const x0 = Math.max(0, Math.floor(cx - rOut)), x1 = Math.min(W - 1, Math.ceil(cx + rOut));
    const y0 = Math.max(0, Math.floor(cy - rOut)), y1 = Math.min(H - 1, Math.ceil(cy + rOut));
    for (let y = y0; y <= y1; y += 2) {
      for (let x = x0; x <= x1; x += 2) {
        const dx = x - cx, dy = y - cy;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < rIn || d > rOut) continue;
        const i = (y * W + x) * 4;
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
  const shellMeshes = [];
  const dogGroup = new THREE.Group();
  dogGroup.position.y = sceneApi.PLATFORM_TOP;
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
    for (const clip of gltf.animations) {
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
  const skinRemapInfo = { weldedGroups: 0, zoneVerts: 0, backHeadNeckW: 0 };
  function remapHeadSkinWeights(geo, skeleton) {
    const boneNames = skeleton.bones.map((b) => b.name);
    const NB = boneNames.length;
    const iHead = boneNames.indexOf('Head');
    const iNeck = boneNames.indexOf('Neck');
    if (iHead < 0 || iNeck < 0) return;
    const keep = new Set(['Ear.L', 'Ear.R', 'EarTip.L', 'EarTip.R', 'Jaw'].map((n) => boneNames.indexOf(n)));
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
    // 第一步：重合顶点（同位置的双生顶点）权重取平均，焊成一整块皮
    const groups = new Map();
    for (let i = 0; i < count; i++) {
      const k = Math.round(posA.getX(i) * 10000) + ',' + Math.round(posA.getY(i) * 10000) + ',' + Math.round(posA.getZ(i) * 10000);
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
    // 第二步：头颈区权重向 Neck→Head 链平滑重分配（带牵扯的渐变）
    let backSum = 0, backN = 0;
    for (let i = 0; i < count; i++) {
      const px = posA.getX(i), py = posA.getY(i), pz = posA.getZ(i);
      const f = smoothstep(0.14, 0.52, pz) * smoothstep(0.02, 0.28, py);
      if (f > 0.001) {
        skinRemapInfo.zoneVerts++;
        let pool = 0;
        for (let b = 0; b < NB; b++) if (!keep.has(b)) pool += W[i * NB + b];
        if (pool > 1e-6) {
          const headShare = smoothstep(0.30, 0.56, pz);
          for (let b = 0; b < NB; b++) {
            if (keep.has(b)) continue;
            const target = (b === iHead ? headShare : b === iNeck ? 1 - headShare : 0) * pool;
            W[i * NB + b] += (target - W[i * NB + b]) * f;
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

  async function load() {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(modelUrl);

    // 带骨骼的 mint 模型：1 个 SkinnedMesh、1 个材质（diffuse / ORM / normal 三张贴图，
    // 与静态版字节相同）、1 个 skin、26 根骨骼、6 个动画 clip（Idle / Sit / Bark / HappyJump / Walk / SideLie）
    gltf.scene.traverse((o) => { if (o.isMesh && !dogMesh) dogMesh = o; });
    if (!dogMesh) throw new Error('模型里没找到网格');
    if (!dogMesh.isSkinnedMesh || !dogMesh.skeleton) throw new Error('模型没有骨骼');
    // 蒙皮权重修复（焊合重合顶点 + 头颈区权重重分配到 Neck→Head 链）：
    // 必须在壳层毛发创建之前做——壳层与底毛共用同一 geometry，一处生效
    remapHeadSkinWeights(dogMesh.geometry, dogMesh.skeleton);
    // 缓存骨骼初始 Rest Pose：此刻还没播任何动画、骨骼在绑定姿态。
    // gaze 的快照/还原、actions 的姿态判断都以动画姿态为准，restPose
    // 是“出厂姿态”的只读基准（诊断、重置、后续 IK/程序化动作都用它，
    // 不要往里写）。每根骨存 position/quaternion/scale 的克隆。
    restPose.clear();
    for (const bone of dogMesh.skeleton.bones) {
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

    // ---- 骨骼动画：默认 Idle ----
    setupAnimations(gltf);

    // ---- 真眼球：先按几何局部坐标挂在 gltf.scene 下，再 attach 到 Head 骨骼下 ----
    // attach() 保持世界变换不变，等于把表面中心点 / 法线换算到头骨局部坐标；
    // 之后眼球跟随头的骨骼动画（Idle 转头、叫的时候扬头）。
    // 注意：必须在任何动画播放之前、骨骼处于静止姿态时做这一步。
    for (const eye of EYES) {
      const g = makeEyeball(eye);
      gltf.scene.add(g);
      eyeGroups.push(g);
      const cg = makeClosedEye(eye);
      gltf.scene.add(cg);
      closedEyeGroups.push(cg);
    }
    headBone = gltf.scene.getObjectByName('Head');
    if (!headBone) throw new Error('模型里没找到 Head 骨骼');
    neckBone = gltf.scene.getObjectByName('Neck');
    if (!neckBone) throw new Error('模型里没找到 Neck 骨骼');
    sceneApi.scene.updateMatrixWorld(true);
    for (const g of eyeGroups) headBone.attach(g);
    for (const g of closedEyeGroups) headBone.attach(g);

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
    wetness.init(dirt.bounds, furVertIndices, furPositions);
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
    dogGroup, eyeGroups, closedEyeGroups, shellMeshes, restPose, skinRemapInfo,
    get dogMesh() { return dogMesh;},
    get headBone() { return headBone;},
    get neckBone() { return neckBone;},
    get mixer() { return mixer;},
    get animActions() { return animActions;},
    get currentAnimName() { return currentAnimName;},
    get currentAnimAction() { return currentAnimAction; },
    get celebrateQueue() { return celebrateQueue;},
    set celebrateQueue(v) { celebrateQueue = v;},
  };
}

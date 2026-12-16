// model-parts.js —— 比格犬 3D 附件与贴图细节构建（从 model.js 拆出，职责单一）：
// - 眼球（真 3D 亮面眼球 + 高光圆点）、闭眼弧线、原贴图黑眼重绘
// - 四只脚掌底面梅花粉色嫩肉垫（1 颗三叶倒心形主掌垫 + 4 颗扇形小趾垫 + 暖奶杏底衬）
// - 无缝封闭 3D 口腔内壁 + 粉色微卷小舌头 + 上下排小犬齿
import * as THREE from 'three';

/* ================= 眼球参数（绑定姿态实测值） ================= */
export const EYES = [
  { name: 'left',  center: [-0.1286, 0.6271, 0.6860], normal: [-0.465, -0.077, 0.882], uv: [0.1059, 0.8986], outward: -1 },
  { name: 'right', center: [ 0.1200, 0.6279, 0.6854], normal: [ 0.384,  0.030, 0.923], uv: [0.9107, 0.6864], outward:  1 },
];
export const EYE_R = 0.068;      // 眼球半径
export const EYE_SINK = 0.046;   // 球心沿法线向内沉入量

/* ================= 四只脚掌底面梅花粉色肉垫配置（绑定姿态实测坐标） ================= */
export const PAWS = [
  { name: 'FrontPawL', bone: 'FrontPawL', center: [ 0.240, -0.874,  0.352], scale: 1.00 },
  { name: 'FrontPawR', bone: 'FrontPawR', center: [-0.242, -0.874,  0.348], scale: 0.99 },
  { name: 'RearPawL',  bone: 'RearPawL',  center: [ 0.233, -0.874, -0.786], scale: 0.95 },
  { name: 'RearPawR',  bone: 'RearPawR',  center: [-0.231, -0.874, -0.787], scale: 0.95 },
];

// 把贴图上画的旧眼睛重绘成周围毛色：只回读眼周约 120×120 小块像素，避免整张 2048 贴图同步回读卡主线程
export function repaintPaintedEyes(furMat) {
  const src = furMat.map;
  if (!src || !src.image) return;
  const img = src.image;
  const W = img.width, H = img.height;
  if (!W || !H) return;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const median = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
  for (const eye of EYES) {
    const cx = eye.uv[0] * W, cy = (1 - eye.uv[1]) * H;
    const rIn = 0.02 * W, rOut = 0.03 * W;
    const rs = [], gs = [], bs = [];
    const x0 = Math.max(0, Math.floor(cx - rOut)), x1 = Math.min(W - 1, Math.ceil(cx + rOut));
    const y0 = Math.max(0, Math.floor(cy - rOut)), y1 = Math.min(H - 1, Math.ceil(cy + rOut));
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
    const R = 0.027 * W;
    const grad = ctx.createRadialGradient(cx, cy, R * 0.55, cx, cy, R);
    grad.addColorStop(0, `rgba(${r},${g},${b},1)`);
    grad.addColorStop(0.72, `rgba(${r},${g},${b},1)`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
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

// 眼球：近黑深棕亮面清漆材质 + 上偏外侧亮白高光圆点
export function makeEyeball(eye) {
  const n = new THREE.Vector3(eye.normal[0], eye.normal[1], eye.normal[2]).normalize();
  const center = new THREE.Vector3(eye.center[0], eye.center[1], eye.center[2]).addScaledVector(n, -EYE_SINK);
  const group = new THREE.Group();
  group.position.copy(center);
  const xAxis = new THREE.Vector3(0, 1, 0).cross(n).normalize();
  const yAxis = new THREE.Vector3().crossVectors(n, xAxis);
  group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, n));

  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(EYE_R, 32, 22),
    new THREE.MeshPhysicalMaterial({
      color: 0x20100a, roughness: 0.12, metalness: 0,
      clearcoat: 1.0, clearcoatRoughness: 0.12,
    })
  );
  const glintDir = new THREE.Vector3(0, 0, 1)
    .applyEuler(new THREE.Euler(-0.34, eye.outward * 0.30, 0));
  const glint = new THREE.Mesh(
    new THREE.SphereGeometry(0.007, 14, 10),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  glint.position.copy(glintDir).multiplyScalar(EYE_R - 0.002);
  group.add(ball, glint);
  group.userData.ball = ball;
  group.userData.glint = glint;
  return group;
}

// 闭眼笑颜：单一层温柔弯月笑眼弧（两端自然收尖、贴合眼窝球面，
// 闭眼时原眼球彻底收起隐藏，绝不出现“上下双层黑线”重影）
export function makeClosedEye(eye) {
  const n = new THREE.Vector3(eye.normal[0], eye.normal[1], eye.normal[2]).normalize();
  const center = new THREE.Vector3(eye.center[0], eye.center[1], eye.center[2]).addScaledVector(n, -EYE_SINK);
  const group = new THREE.Group();
  group.position.copy(center);
  const xAxis = new THREE.Vector3(0, 1, 0).cross(n).normalize();
  const yAxis = new THREE.Vector3().crossVectors(n, xAxis);
  group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, n));

  // 构造贴合眼窝曲面的单层新月形笑眼几何（中间圆润饱满、两角纤细自然上扬，像真实小狗眯起眼睛的笑颜）
  const SEGS = 28;
  const pos = [];
  const idx = [];
  const rArc = 0.043;
  const surfZ = EYE_R * 0.78;
  for (let i = 0; i <= SEGS; i++) {
    const u = i / SEGS; // 0(左角) -> 1(右角)
    const ang = 0.14 * Math.PI + u * 0.72 * Math.PI; // 柔和开阔的 ∩ 笑眼弧段
    const cx = Math.cos(ang) * rArc;
    const cy = Math.sin(ang) * rArc * 0.76 - 0.015;
    // 中段较厚实、两端自然收尖成柔美睫毛角
    const taper = Math.pow(Math.sin(u * Math.PI), 0.75);
    const halfThick = 0.0012 + 0.0062 * taper;
    // 沿眼球法向略微包裹球面，斜视角看也紧贴眼窝不悬空
    const zCurve = surfZ - (cx * cx + cy * cy) * 1.65;
    const nx = Math.cos(ang), ny = Math.sin(ang);
    // 内缘与外缘两个顶点形成一条极干净的柔润单层笑眼带
    pos.push(cx - nx * halfThick, cy - ny * halfThick, zCurve);
    pos.push(cx + nx * halfThick, cy + ny * halfThick, zCurve + 0.0015);
  }
  for (let i = 0; i < SEGS; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    idx.push(a, b, c, b, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();

  const arcMat = new THREE.MeshStandardMaterial({
    color: 0x261309,
    roughness: 0.62,
    metalness: 0,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const arc = new THREE.Mesh(geo, arcMat);
  group.add(arc);
  group.userData.arcMat = arcMat;
  group.visible = false;
  return group;
}

// 粉色梅花肉垫程序化材质（128×128 轻量化高细粒度贴图，四只脚掌共享）
export function makePawPadMaterials() {
  const S = 128;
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
  // 两桶合批柔点（比逐点 fill 更轻更快）
  ctx.fillStyle = 'rgba(255,232,238,0.13)';
  ctx.beginPath();
  for (let i = 0; i < 160; i++) {
    const px = Math.random() * S, py = Math.random() * S, r = 0.8 + Math.random() * 1.4;
    ctx.moveTo(px + r, py); ctx.arc(px, py, r, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.fillStyle = 'rgba(186,84,106,0.11)';
  ctx.beginPath();
  for (let i = 0; i < 160; i++) {
    const px = Math.random() * S, py = Math.random() * S, r = 0.8 + Math.random() * 1.4;
    ctx.moveTo(px + r, py); ctx.arc(px, py, r, 0, Math.PI * 2);
  }
  ctx.fill();
  const colorTex = new THREE.CanvasTexture(cCol);
  colorTex.colorSpace = THREE.SRGBColorSpace;

  const cBump = document.createElement('canvas');
  cBump.width = cBump.height = S;
  const bCtx = cBump.getContext('2d');
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, S, S);
  const bumpBuckets = ['#6e6e6e', '#7a7a7a', '#8d8d8d', '#9c9c9c'];
  for (let b = 0; b < bumpBuckets.length; b++) {
    bCtx.fillStyle = bumpBuckets[b];
    bCtx.beginPath();
    for (let i = 0; i < 150; i++) {
      const px = Math.random() * S, py = Math.random() * S, r = 0.8 + Math.random() * 1.3;
      bCtx.moveTo(px + r, py); bCtx.arc(px, py, r, 0, Math.PI * 2);
    }
    bCtx.fill();
  }
  const bumpTex = new THREE.CanvasTexture(cBump);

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
  const underMat = new THREE.MeshStandardMaterial({
    color: 0xe6c8b6,
    roughness: 0.84,
    metalness: 0,
  });
  return { padMat, underMat };
}

function makePlumpPadGeometry(rx, rz, depth, shapeFn, rings = 10, segs = 28) {
  const pos = [];
  const uvs = [];
  const idx = [];
  const bury = 0.0032;

  pos.push(0, -depth, 0);
  uvs.push(0.5, 0.5);

  for (let r = 1; r <= rings; r++) {
    const rho = r / rings;
    const dome = Math.pow(Math.max(0, 1 - rho * rho), 0.54);
    const y = bury - (bury + depth) * dome;
    for (let s = 0; s <= segs; s++) {
      const th = (s / segs) * Math.PI * 2;
      const scaleR = shapeFn ? shapeFn(th) : 1.0;
      pos.push(Math.cos(th) * rx * rho * scaleR, y, Math.sin(th) * rz * rho * scaleR);
      uvs.push(0.5 + Math.cos(th) * 0.48 * rho, 0.5 + Math.sin(th) * 0.48 * rho);
    }
  }

  const stride = segs + 1;
  for (let s = 0; s < segs; s++) idx.push(0, 1 + s, 1 + s + 1);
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

// 构造单只脚掌的五瓣梅花粉色肉垫（1 颗三叶心形主掌垫 + 4 颗扇形圆润趾垫 + 暖奶杏底衬）
export function makePawPadGroup(paw, mats) {
  const s = paw.scale;
  const group = new THREE.Group();
  group.name = 'PawPads_' + paw.name;
  group.position.set(paw.center[0], paw.center[1], paw.center[2]);

  const mainPadShape = (th) => {
    const sinT = Math.sin(th);
    const cosT = Math.cos(th);
    const backLobes = Math.max(0, -sinT) * 0.24 * Math.pow(Math.abs(cosT), 1.3);
    const backNotch = Math.pow(Math.max(0, -sinT), 3.0) * (1 - Math.min(1, cosT * cosT * 3.8)) * 0.26;
    const frontTip = Math.pow(Math.max(0, sinT), 2.2) * 0.08;
    return 0.94 + backLobes - backNotch + frontTip;
  };
  const mainPad = new THREE.Mesh(
    makePlumpPadGeometry(0.032 * s, 0.0245 * s, 0.0066, mainPadShape, 12, 32),
    mats.padMat
  );
  mainPad.position.set(0, 0, -0.0155 * s);
  group.add(mainPad);

  const toeSpecs = [
    { x: -0.0152, z:  0.0335, rx: 0.0124, rz: 0.0168, rotY:  0.16 },
    { x:  0.0152, z:  0.0335, rx: 0.0124, rz: 0.0168, rotY: -0.16 },
    { x: -0.0365, z:  0.0140, rx: 0.0114, rz: 0.0152, rotY:  0.42 },
    { x:  0.0365, z:  0.0140, rx: 0.0114, rz: 0.0152, rotY: -0.42 },
  ];
  const toeShape = (th) => 1.0 + 0.05 * Math.sin(th);
  for (const toe of toeSpecs) {
    const mesh = new THREE.Mesh(
      makePlumpPadGeometry(toe.rx * s, toe.rz * s, 0.0060, toeShape, 8, 22),
      mats.padMat
    );
    mesh.position.set(toe.x * s, 0, toe.z * s);
    mesh.rotation.y = toe.rotY;
    group.add(mesh);
  }

  const underMesh = new THREE.Mesh(
    makePlumpPadGeometry(0.044 * s, 0.042 * s, 0.0012, null, 6, 20),
    mats.underMat
  );
  underMesh.position.set(0, 0.0005, 0.004 * s);
  group.add(underMesh);

  return group;
}

// 构建无缝封闭 3D 口腔内壁（蒙皮网格）+ 粉色小舌头 + 上下排小犬齿
export function buildOralInterior({
  furGeo, skeleton, bindMatrix, parentObj, gltfScene, headB, jawB, isLowerJaw, scene, skinRemapInfo,
}) {
  const boneNames = skeleton.bones.map((b) => b.name);
  const iHead = boneNames.indexOf('Head');
  const iJaw = boneNames.indexOf('Jaw');
  if (iHead < 0 || iJaw < 0) return;

  const posA = furGeo.getAttribute('position');
  const idxA = furGeo.getAttribute('skinIndex');
  const wA = furGeo.getAttribute('skinWeight');
  const indexA = furGeo.getIndex();
  if (!posA || !indexA) return;

  const pKey = (i) =>
    Math.round(posA.getX(i) * 10000) + ',' + Math.round(posA.getY(i) * 10000) + ',' + Math.round(posA.getZ(i) * 10000);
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

  const verts = [], norms = [], sIdx = [], sWgt = [], triIdx = [];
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
          const a = copyMeshVert(v0, -1);
          const b = copyMeshVert(v1, -1);
          const ai = pushV(x0 * 0.46, Math.max(y0 + 0.011, 0.398), 0.718 + (z0 - 0.718) * 0.56, 0, -1, 0.15, iHead, 1);
          const bi = pushV(x1 * 0.46, Math.max(y1 + 0.011, 0.398), 0.718 + (z1 - 0.718) * 0.56, 0, -1, 0.15, iHead, 1);
          triIdx.push(a, b, bi, a, bi, ai, ai, bi, roofCenter);
        } else {
          const a = copyMeshVert(v0, 1);
          const b = copyMeshVert(v1, 1);
          const ai = pushV(x0 * 0.46, Math.min(y0 - 0.008, 0.376), 0.718 + (z0 - 0.718) * 0.56, 0, 1, 0.15, iJaw, 1);
          const bi = pushV(x1 * 0.46, Math.min(y1 - 0.008, 0.376), 0.718 + (z1 - 0.718) * 0.56, 0, 1, 0.15, iJaw, 1);
          triIdx.push(a, bi, b, a, ai, bi, ai, floorCenter, bi);
        }
      }
    }
  }
  if (skinRemapInfo) skinRemapInfo.lipSeamEdges = seamEdgeCount;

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

  const oralMesh = new THREE.SkinnedMesh(
    oralGeo,
    new THREE.MeshStandardMaterial({ color: 0x4a171e, roughness: 0.78, metalness: 0, side: THREE.DoubleSide })
  );
  oralMesh.bind(skeleton, bindMatrix);
  oralMesh.frustumCulled = false;
  parentObj.add(oralMesh);

  // 3D 粉红小舌头 + 下排小犬齿
  const tGroup = new THREE.Group();
  const tPos = [], tIdx = [];
  const RINGS = 10, COLS = 9;
  for (let r = 0; r <= RINGS; r++) {
    const v = r / RINGS;
    const z = 0.735 + v * 0.123;
    const tipRound = v < 0.72 ? 1 : Math.sqrt(Math.max(0.02, 1 - Math.pow((v - 0.72) / 0.28, 2)));
    const halfW = (0.024 + 0.007 * Math.sin(v * Math.PI * 0.8)) * tipRound;
    const archY = 0.380 + 0.010 * Math.sin(v * Math.PI * 0.85) - (v > 0.8 ? (v - 0.8) * 0.012 : 0);
    const thick = 0.0055 * (1 - 0.45 * v * v);
    for (let c = 0; c <= COLS; c++) {
      const th = (c / COLS) * Math.PI * 2;
      const cx = Math.cos(th), sy = Math.sin(th);
      const groove = sy > 0 ? -0.0024 * Math.max(0, 1 - cx * cx * 2.4) * sy : 0;
      tPos.push(cx * halfW, archY + sy * thick + groove, z);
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
  tGroup.add(new THREE.Mesh(
    tongueGeo,
    new THREE.MeshStandardMaterial({ color: 0xf07c88, roughness: 0.36, metalness: 0 })
  ));

  const toothMat = new THREE.MeshStandardMaterial({ color: 0xfbf7ef, roughness: 0.28, metalness: 0 });
  const fangGeo = new THREE.ConeGeometry(0.0046, 0.011, 10);
  const incGeo = new THREE.SphereGeometry(0.0031, 8, 6);
  for (const sx of [-1, 1]) {
    const fang = new THREE.Mesh(fangGeo, toothMat);
    fang.position.set(sx * 0.031, 0.389, 0.844);
    fang.rotation.x = 0.12;
    tGroup.add(fang);
  }
  for (let k = -1.5; k <= 1.5; k += 1) {
    const inc = new THREE.Mesh(incGeo, toothMat);
    inc.scale.set(1, 1.25, 0.85);
    inc.position.set(k * 0.0075, 0.391, 0.855 - Math.abs(k) * 0.0015);
    tGroup.add(inc);
  }
  gltfScene.add(tGroup);

  const uTeethGroup = new THREE.Group();
  const uFangGeo = new THREE.ConeGeometry(0.0048, 0.011, 10);
  for (const sx of [-1, 1]) {
    const uFang = new THREE.Mesh(uFangGeo, toothMat);
    uFang.position.set(sx * 0.035, 0.402, 0.842);
    uFang.rotation.x = Math.PI - 0.1;
    uTeethGroup.add(uFang);
  }
  gltfScene.add(uTeethGroup);

  scene.updateMatrixWorld(true);
  if (jawB) jawB.attach(tGroup);
  if (headB) headB.attach(uTeethGroup);
}

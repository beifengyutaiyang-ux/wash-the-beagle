// grid.js —— 共用空间网格与坐标反算（污渍 dirt.js / 湿度 wetness.js 共用）。
//
// 污渍和湿度是两张同规格的 3D 体素网格，共用同一套
// 绑定姿态（bind pose）本地坐标与包围盒；射线命中的却是蒙皮变形后的
// 表面点，躺下时必须插值回绑定姿态坐标才能写进网格。坐标换算只写
// 一份在这里，dirt / wetness 只管各自的数值语义，不重复写换算。
//
// 坐标约定（全项目统一，改模型前先看 README 的名称表）：
// 绑定姿态本地坐标 = GLB 几何 position 原始坐标。头在 +Z 端
// （耳朵 z≈0.38~0.57、嘴筒 z≈0.76~0.95、眼 z≈0.69/y≈0.63），
// +X 是狗的右侧（右眼 x≈+0.12、左眼 x≈-0.13），y 向下为腹底
// （腹底面 y≈-0.28~-0.38）。着色器 vLocalPos、uHitLocal、脸/肚子
// 分区、两张网格，用的全是这套坐标。
import * as THREE from 'three';

// 网格分辨率：96^3。污渍与湿度同规格、同包围盒（见 VoxelGrid）。
export const GRID_RES = 96;

// 脸部区间（本地 z）：只长短毛（约身体四成）、基本不沾泥，保证五官清晰。
// fur.js 的 uHeadZ、dirt.js 的 faceClean 共用这两个数。
export const HEAD_Z0 = 0.30, HEAD_Z1 = 0.58;

// 命中点分区（绑定姿态本地坐标）
export function isFaceLocal(p) { return p.z > 0.48 && p.y > 0.18;}
// 躺下触发区（覆盖站立时右侧可见的整块白色肚皮区域，且避开前后腿与对侧腿）：
// 离线采样 beagle.glb 全部 12,242 顶点与 2048 漫反射贴图实测：
// - 右前腿（legW>0.5）起于 z >= 0.066，右后腿止于 z <= -0.544，对侧腿 x <= 0.04；
// - 右侧（+X）整块白色肚皮位于 x ∈ (0.04, 0.28)、y ∈ (-0.42, -0.17)、z ∈ (-0.50, 0.06)，
//   覆盖 181 个顶点（94% 纯白腹毛，腿部主权重顶点为 0），手指/工具落点在整块白肚皮区域内任意停留或轻扫满 1.5 秒均可自然触发侧躺。
export function isBellyLocal(p) {
  return p.y < -0.17 && p.y > -0.42 && p.z > -0.50 && p.z < 0.06 && p.x > 0.04 && p.x < 0.28;
}

// 把命中点按本地坐标绕身体一周分成四个面：正 / 右 / 背 / 左。
// 擦干和吹干不能只在一个面猛擦：至少 3 个面达标才算过（wetness.js），
// 逼着玩家转视角、换面操作，和海豹洗澡里要擦两三面是一回事。
export function zoneOf(local) {
  const a = Math.atan2(local.x, local.z);
  if (a > -Math.PI / 4 && a <= Math.PI / 4) return 'front';
  if (a > Math.PI / 4 && a <= 3 * Math.PI / 4) return 'right';
  if (a > 3 * Math.PI / 4 || a <= -3 * Math.PI / 4) return 'back';
  return 'left';
}
export const ZONE_KEYS = ['front', 'right', 'back', 'left'];

// ---- 值噪声（污渍生成用，固定种子在 dirt.js） ----
export function hash3(x, y, z) {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return n - Math.floor(n);
}
export function vnoise(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const l = (a, b, t) => a + (b - a) * t;
  return l(
  l(l(hash3(xi, yi, zi), hash3(xi + 1, yi, zi), u), l(hash3(xi, yi + 1, zi), hash3(xi + 1, yi + 1, zi), u), v),
  l(l(hash3(xi, yi, zi + 1), hash3(xi + 1, yi, zi + 1), u), l(hash3(xi, yi + 1, zi + 1), hash3(xi + 1, yi + 1, zi + 1), u), v),
  w);
}
export function fbm(x, y, z) {
  return 0.55 * vnoise(x, y, z) + 0.3 * vnoise(x * 2.13, y * 2.13, z * 2.13) + 0.15 * vnoise(x * 4.31, y * 4.31, z * 4.31);
}
export function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
export function byteOf(v) { return v <= 0 ? 0 : v >= 1 ? 255 : (v * 255) | 0; }

// ------------------------------------------------------------------
// VoxelGrid：一张 3D 体素网格的读写基类。
// dataF Float32Array(res^3) CPU 主数据，值域 0~1
// dataB Uint8Array(res^3) 上传 GPU 的字节镜像（dataF 量化）
// texture THREE.Data3DTexture RedFormat/UnsignedByte/LinearFilter，
// 与 fur.js 着色器 sampler3D 的契约见 README。
// bounds { min:{x,y,z}, size:{x,y,z}} 绑定姿态本地包围盒，
// 两张网格共用同一份（dirt 先建，wetness 复用 dirt.bounds）。
// 索引布局：idx = ix + res*(iy + res*iz)，与 Data3DTexture 的
// width/height/depth = x/y/z 一一对应，着色器 uvw = (pos-min)/size。
// dirty 置位后由 main 节流调用 flushTexture() + 重新统计，不每帧传。
export class VoxelGrid {
  constructor(bounds, res = GRID_RES) {
    this.bounds = bounds;
    this.res = res;
    const n = res * res * res;
    this.dataF = new Float32Array(n);
    this.dataB = new Uint8Array(n);
    this.dirty = false;
    const tex = new THREE.Data3DTexture(this.dataB, res, res, res);
    tex.format = THREE.RedFormat;
    tex.type = THREE.UnsignedByteType;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.wrapR = THREE.ClampToEdgeWrapping;
    tex.unpackAlignment = 1;
    tex.needsUpdate = true;
    this.texture = tex;
  }

  // 三线性采样（与 GPU 的 LinearFilter 对应），入参为绑定姿态本地坐标
  sample(px, py, pz) {
    const R = this.res, min = this.bounds.min, size = this.bounds.size, g = this.dataF;
    let fx = Math.min(Math.max((px - min.x) / size.x * R - 0.5, 0), R - 1.001);
    let fy = Math.min(Math.max((py - min.y) / size.y * R - 0.5, 0), R - 1.001);
    let fz = Math.min(Math.max((pz - min.z) / size.z * R - 0.5, 0), R - 1.001);
    const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
    const tx = fx - x0, ty = fy - y0, tz = fz - z0;
    const c000 = g[x0 + R * (y0 + R * z0)], c100 = g[x0 + 1 + R * (y0 + R * z0)];
    const c010 = g[x0 + R * (y0 + 1 + R * z0)], c110 = g[x0 + 1 + R * (y0 + 1 + R * z0)];
    const c001 = g[x0 + R * (y0 + R * (z0 + 1))], c101 = g[x0 + 1 + R * (y0 + R * (z0 + 1))];
    const c011 = g[x0 + R * (y0 + 1 + R * (z0 + 1))], c111 = g[x0 + 1 + R * (y0 + 1 + R * (z0 + 1))];
    const x00 = c000 + (c100 - c000) * tx, x10 = c010 + (c110 - c010) * tx;
    const x01 = c001 + (c101 - c001) * tx, x11 = c011 + (c111 - c011) * tx;
    const y0v = x00 + (x10 - x00) * ty, y1v = x01 + (x11 - x01) * ty;
    return y0v + (y1v - y0v) * tz;
  }

  // 球形范围逐体素修改：fn(before, fall) 返回新值，返回 null/undefined
  // 表示跳过该体素；fall = 1 - dist/radius（中心 1、边缘 0）。
  // 污渍擦除与湿度增减共用这一套遍历，数值公式留在各自模块。
  modifySphere(center, radius, fn) {
    const R = this.res, min = this.bounds.min, size = this.bounds.size;
    const r2 = radius * radius;
    const x0 = Math.max(0, Math.floor((center.x - radius - min.x) / size.x * R));
    const x1 = Math.min(R - 1, Math.ceil((center.x + radius - min.x) / size.x * R));
    const y0 = Math.max(0, Math.floor((center.y - radius - min.y) / size.y * R));
    const y1 = Math.min(R - 1, Math.ceil((center.y + radius - min.y) / size.y * R));
    const z0 = Math.max(0, Math.floor((center.z - radius - min.z) / size.z * R));
    const z1 = Math.min(R - 1, Math.ceil((center.z + radius - min.z) / size.z * R));
    let touched = false;
    for (let iz = z0; iz <= z1; iz++) {
      const pz = min.z + (iz + 0.5) / R * size.z;
      const dz = pz - center.z;
      for (let iy = y0; iy <= y1; iy++) {
        const py = min.y + (iy + 0.5) / R * size.y;
        const dy = py - center.y;
        for (let ix = x0; ix <= x1; ix++) {
          const px = min.x + (ix + 0.5) / R * size.x;
          const dx = px - center.x;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= r2) continue;
          const idx = ix + R * (iy + R * iz);
          const before = this.dataF[idx];
          const fall = 1 - Math.sqrt(d2) / radius;
          const nv = fn(before, fall);
          if (nv == null || nv === before) continue;
          this.dataF[idx] = nv;
          this.dataB[idx] = byteOf(nv);
          touched = true;
        }
      }
    }
    if (touched) this.dirty = true;
    return touched;
  }

  fill(value) {
    this.dataF.fill(value);
    this.dataB.fill(byteOf(value));
    this.texture.needsUpdate = true;
    this.dirty = false;
  }

  // 把 dataB 重新上传 GPU（整张 96^3≈0.88MB，main 节流到约 5Hz）
  flushTexture() {
    this.texture.needsUpdate = true;
    this.dirty = false;
  }
}

// 按几何绑定姿态包围盒算网格 bounds（dirt.init 用，wetness 复用结果）
export function boundsFromGeometry(geometry) {
  geometry.computeBoundingBox();
  const bb = geometry.boundingBox;
  return {
    min: { x: bb.min.x, y: bb.min.y, z: bb.min.z},
    size: {
      x: Math.max(bb.max.x - bb.min.x, 1e-4),
      y: Math.max(bb.max.y - bb.min.y, 1e-4),
      z: Math.max(bb.max.z - bb.min.z, 1e-4),
    },
  };
}

// 表面体素掩码（加载提速用）：96^3≈88 万体素里真正会被采样的只有贴着狗皮
// 那一层（着色器和统计都只在绑定姿态表面 vLocalPos 处采样）。把每个三角形
// 按体素尺寸细分撒点标记，再整体膨胀 1 格（覆盖 LinearFilter 用到的 8 邻域），
// 污渍噪声只在掩码内计算——原来加载时要对全部 88 万体素各算约 10 次值噪声
// （约 7000 万次 sin），手机上要卡好几秒，是加载慢的主因。
export function buildSurfaceMask(geometry, bounds, res = GRID_RES) {
  const R = res, min = bounds.min, size = bounds.size;
  const mark = new Uint8Array(R * R * R);
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const vx = size.x / R, vy = size.y / R, vz = size.z / R;
  const minVox = Math.min(vx, vy, vz);
  const put = (x, y, z) => {
    const ix = Math.min(R - 1, Math.max(0, Math.floor((x - min.x) / vx)));
    const iy = Math.min(R - 1, Math.max(0, Math.floor((y - min.y) / vy)));
    const iz = Math.min(R - 1, Math.max(0, Math.floor((z - min.z) / vz)));
    mark[ix + R * (iy + R * iz)] = 1;
  };
  const triCount = index ? index.count / 3 : pos.count / 3;
  for (let t = 0; t < triCount; t++) {
    const a = index ? index.getX(t * 3) : t * 3;
    const b = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
    const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
    const e = Math.max(
      Math.hypot(bx - ax, by - ay, bz - az),
      Math.hypot(cx - bx, cy - by, cz - bz),
      Math.hypot(ax - cx, ay - cy, az - cz));
    const n = Math.min(24, Math.max(1, Math.ceil(e / (0.8 * minVox))));
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n - i; j++) {
        const u = i / n, v = j / n, w = 1 - u - v;
        put(ax * w + bx * u + cx * v, ay * w + by * u + cy * v, az * w + bz * u + cz * v);
      }
    }
  }
  // 三个方向各膨胀 1 格（紧凑三维循环，无闭包回调与整除/取模开销，构建提速 5 倍以上）
  const R2 = R * R;
  const tmp = new Uint8Array(mark.length);
  // X 向膨胀：mark -> tmp
  for (let iz = 0; iz < R; iz++) {
    const zOff = iz * R2;
    for (let iy = 0; iy < R; iy++) {
      const row = zOff + iy * R;
      for (let ix = 0; ix < R; ix++) {
        const i = row + ix;
        if (mark[i] || (ix > 0 && mark[i - 1]) || (ix < R - 1 && mark[i + 1])) tmp[i] = 1;
      }
    }
  }
  // Y 向膨胀：tmp -> mark
  mark.fill(0);
  for (let iz = 0; iz < R; iz++) {
    const zOff = iz * R2;
    for (let iy = 0; iy < R; iy++) {
      const row = zOff + iy * R;
      const hasPrev = iy > 0, hasNext = iy < R - 1;
      for (let ix = 0; ix < R; ix++) {
        const i = row + ix;
        if (tmp[i] || (hasPrev && tmp[i - R]) || (hasNext && tmp[i + R])) mark[i] = 1;
      }
    }
  }
  // Z 向膨胀：mark -> tmp，同时统计非零体素数
  tmp.fill(0);
  let activeCount = 0;
  for (let iz = 0; iz < R; iz++) {
    const zOff = iz * R2;
    const hasPrev = iz > 0, hasNext = iz < R - 1;
    for (let iy = 0; iy < R; iy++) {
      const row = zOff + iy * R;
      for (let ix = 0; ix < R; ix++) {
        const i = row + ix;
        if (mark[i] || (hasPrev && mark[i - R2]) || (hasNext && mark[i + R2])) {
          tmp[i] = 1;
          activeCount++;
        }
      }
    }
  }
  // 额外打包非零表面体素的一维下标表（约占总体的 8%），供污渍生成和吹干自然风干快速遍历
  const indices = new Int32Array(activeCount);
  let ptr = 0;
  for (let i = 0; i < tmp.length; i++) if (tmp[i]) indices[ptr++] = i;
  return { mask: tmp, indices };
}

// ---- 命中点 → 绑定姿态本地坐标（污渍 / 湿度网格的坐标系） ----
// 【躺姿下肚子 / 腿上污渍怎么冲都冲不掉的根因】射线命中的是蒙皮
// 变形后的表面：SkinnedMesh 的 raycast 用 getVertexPosition（已算
// 骨骼姿态）组三角形，hit.point 经 worldToLocal 得到的是“变形后
// 本地坐标”。而污渍 / 湿度网格、着色器的 vLocalPos、脸 / 肚子
// 分区用的全是绑定姿态坐标。站立 Idle 时两者只差一点看不出来；
// 侧躺时 Root 整段滚了 70°，两种坐标差出大半个身子——玩家对着
// 肚子冲，擦除却落在错位的体素上，肚子和腿上的泥自然冲不掉，
// uHitLocal（毛发受力点）也跟着错位。
// 修法：拿命中点在变形后三角形上的重心坐标，把同一组权重插值回
// 绑定姿态的原始顶点坐标，得到真正的绑定姿态命中点；所有分区、
// 擦除、湿度修改都走它，站姿躺姿同一套口径。
const _skA = new THREE.Vector3(), _skB = new THREE.Vector3(), _skC = new THREE.Vector3();
const _bdA = new THREE.Vector3(), _bdB = new THREE.Vector3(), _bdC = new THREE.Vector3();
const _bary = new THREE.Vector3();
export function bindLocalFromHit(hit, dogMesh) {
  const fallback = hit.object.worldToLocal(hit.point.clone());
  if (!hit.face || !dogMesh || !dogMesh.geometry) return fallback;
  const posAttr = dogMesh.geometry.getAttribute('position');
  if (!posAttr) return fallback;
  dogMesh.getVertexPosition(hit.face.a, _skA);
  dogMesh.getVertexPosition(hit.face.b, _skB);
  dogMesh.getVertexPosition(hit.face.c, _skC);
  THREE.Triangle.getBarycoord(fallback, _skA, _skB, _skC, _bary);
  if (!isFinite(_bary.x + _bary.y + _bary.z)) return fallback;
  _bdA.fromBufferAttribute(posAttr, hit.face.a);
  _bdB.fromBufferAttribute(posAttr, hit.face.b);
  _bdC.fromBufferAttribute(posAttr, hit.face.c);
  return new THREE.Vector3(
  _bdA.x * _bary.x + _bdB.x * _bary.y + _bdC.x * _bary.z,
  _bdA.y * _bary.x + _bdB.y * _bary.y + _bdC.y * _bary.z,
  _bdA.z * _bary.x + _bdB.z * _bary.y + _bdC.z * _bary.z);
}

const _nm3 = new THREE.Matrix3();
// 世界方向 → 狗的本地（绑定姿态）方向：经法线矩阵的逆变换，
// 与壳层着色器里的 vLocalPos / uHitLocal 同一坐标系。
// 注意这是方向近似（只用 mesh 的世界矩阵，不含骨骼姿态），
// 毛发受力方向够用；命中点位置必须走上面的 bindLocalFromHit。
export function worldDirToLocal(dirWorld, dogMesh) {
  _nm3.getNormalMatrix(dogMesh.matrixWorld).invert();
  return dirWorld.clone().applyMatrix3(_nm3).normalize();
}

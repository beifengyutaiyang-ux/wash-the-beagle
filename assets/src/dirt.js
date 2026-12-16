// dirt.js —— 污渍系统：生成、擦除、清洁度统计。
//
// 污渍量存在一张 3D 体素网格（grid.js 的 VoxelGrid）里：用 3D 值噪声
// 按绑定姿态本地坐标生成泥斑（腿和爪子更脏、脸基本不沾），fur.js
// 着色器按顶点本地位置采样 uDirt3D 混泥色；冲洗时实时衰减命中点
// 附近的体素。清洁度在 CPU 上采样同一网格（全部毛发顶点），和画面
// 一致。网格遍历/采样/坐标换算都在 grid.js，这里只有污渍的数值语义。
//
// 接口（main/model 调用，纹理绑定走 fur.bindGrids）：
// init(geometry, vertIndices, positions) 建网格（bounds 由此产生）
// generate() 重新生成泥斑（固定种子），返回清洁度 0
// eraseAt(localPoint, radius, strength) 擦除一小块
// refresh() 上传纹理 + 重算清洁度，返回清洁度（main 节流调用）
// grid / bounds / dirty 供 fur 绑定与 main 节流判断
import * as THREE from 'three';
import { VoxelGrid, boundsFromGeometry, buildSurfaceMask, fbm, vnoise, smoothstep, byteOf } from './grid.js';

export function createDirt() {
  let grid = null;
  let bounds = null;
  let furVertCount = 0;    // 毛发几何顶点数（连续 0..furVertCount-1 采样，免去额外下标数组）
  let furPositions = null; // 毛发几何 position 属性数组
  let initialDirtSum = 1;
  let cleanliness = 0;
  let surfaceIndices = null; // 只在贴着狗皮的体素里算噪声（加载提速，见 grid.buildSurfaceMask）

  function init(geometry, vertCountOrIndices, positions) {
    bounds = boundsFromGeometry(geometry);
    grid = new VoxelGrid(bounds);
    const surf = buildSurfaceMask(geometry, bounds, grid.res);
    surfaceIndices = surf.indices;
    furVertCount = typeof vertCountOrIndices === 'number'
      ? vertCountOrIndices
      : (vertCountOrIndices ? vertCountOrIndices.length : 0);
    furPositions = positions;
  }

  function generate() {
    if (!grid) return 0;
    const seed = 7.31; // 固定种子：每次打开泥斑位置一致，方便对照验收
    const R = grid.res, R2 = R * R;
    const dirtMinV = bounds.min, dirtSizeV = bounds.size;
    grid.dataF.fill(0);
    grid.dataB.fill(0);
    if (surfaceIndices) {
      for (let m = 0; m < surfaceIndices.length; m++) {
        const idx = surfaceIndices[m];
        const ix = idx % R;
        const iy = ((idx / R) | 0) % R;
        const iz = (idx / R2) | 0;
        const pz = dirtMinV.z + (iz + 0.5) / R * dirtSizeV.z;
        const py = dirtMinV.y + (iy + 0.5) / R * dirtSizeV.y;
        const ny = (py - dirtMinV.y) / dirtSizeV.y;
        const px = dirtMinV.x + (ix + 0.5) / R * dirtSizeV.x;
        // 仅保留眼周、鼻尖与四只脚底板干净：脚底板平贴地面平时冲不到，保持干净避免侧躺时一圈黑脏
        const dEyeL = Math.hypot(px + 0.1286, py - 0.6271, pz - 0.6860);
        const dEyeR = Math.hypot(px - 0.1200, py - 0.6279, pz - 0.6854);
        const eyeKeep = smoothstep(0.095, 0.165, Math.min(dEyeL, dEyeR));
        const noseKeep = 1 - smoothstep(0.78, 0.87, pz) * 0.92;
        const pawD = Math.min(
          Math.hypot(px - 0.240, pz - 0.352),
          Math.hypot(px + 0.242, pz - 0.348),
          Math.hypot(px - 0.233, pz + 0.786),
          Math.hypot(px + 0.231, pz + 0.787)
        );
        const soleMask = (1 - smoothstep(-0.858, -0.818, py)) * (1 - smoothstep(0.062, 0.098, pawD));
        const pawSoleKeep = 1 - soleMask * 0.96;
        const faceMask = eyeKeep * noseKeep * pawSoleKeep;
        const lowBoost = 1 - smoothstep(0.06, 0.48, ny);
        // 胸前与头顶白色毛区略增脏污层次，确保一开始就能一眼看出脏脏的小比格
        const chestWhiteBoost = (pz > 0.18 && pz < 0.60 && py < 0.34) ? 0.22 : 0;
        const nLarge = fbm(px * 3.1 + seed, py * 3.1 + seed * 0.7, pz * 3.1 - seed);
        const nMid = fbm(px * 7.2 - seed, py * 7.2, pz * 7.2 + seed);
        const nFine = fbm(px * 13.5 + seed * 1.7, py * 13.5, pz * 13.5 - seed * 0.5);
        const nSpeck = vnoise(px * 22.0 - seed, py * 22.0 + seed, pz * 22.0);
        let d = smoothstep(0.32, 0.49, nLarge) * 1.0;
        d = Math.max(d, smoothstep(0.38, 0.55, nMid) * 0.95);
        d = Math.max(d, smoothstep(0.46, 0.63, nFine) * 0.88);
        d = Math.max(d, smoothstep(0.64, 0.79, nSpeck) * 0.78);
        d = Math.min(1.0, d + lowBoost * smoothstep(0.40, 0.58, nMid) * 0.46 + lowBoost * smoothstep(0.52, 0.68, nFine) * 0.32 + chestWhiteBoost * smoothstep(0.34, 0.54, nMid));
        d *= faceMask;
        grid.dataF[idx] = d;
        grid.dataB[idx] = byteOf(d);
      }
    }
    grid.flushTexture();
    let sum = 0;
    for (let i = 0; i < furVertCount; i++) {
      const o = i * 3;
      sum += grid.sample(furPositions[o], furPositions[o + 1], furPositions[o + 2]);
    }
    initialDirtSum = Math.max(sum, 0.001);
    cleanliness = 0;
    return cleanliness;
  }

  function refresh() {
    if (!grid) return cleanliness;
    grid.flushTexture();
    let sum = 0;
    for (let i = 0; i < furVertCount; i++) {
      const o = i * 3;
      sum += grid.sample(furPositions[o], furPositions[o + 1], furPositions[o + 2]);
    }
    cleanliness = THREE.MathUtils.clamp(1 - sum / initialDirtSum, 0, 1);
    return cleanliness;
  }

  // 擦除命中点附近的污渍（本地空间球形范围，距离衰减）。
  // 单次只衰减一部分：一块泥要反复冲几下才干净，不会随便冲冲就没了。
  function eraseAt(localPoint, radius, strength) {
    if (!grid) return;
    grid.modifySphere(localPoint, radius, (before, fall) => {
      if (before <= 0) return null;
      return before * (1 - strength * (0.35 + 0.65 * fall));
    });
  }

  return {
    init, generate, refresh, eraseAt,
    get grid() { return grid;},
    get bounds() { return bounds;},
    get surfaceIndices() { return surfaceIndices;},
    get dirty() { return!!(grid && grid.dirty);},
    get cleanliness() { return cleanliness;},
  };
}

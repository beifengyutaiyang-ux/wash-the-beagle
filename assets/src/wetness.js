// wetness.js —— 湿度系统：逐块清除的湿度网格 + 擦干/吹干过关口径。
//
// 湿度和污渍共用同一套包围盒与采样方式（grid.js）：网格里 1=湿透、
// 0.48=半干、0=干爽。冲洗时喷到哪儿哪儿变湿；进入擦干步时全身填满
// 为湿透，毛巾逐块把湿毛擦向半干（擦不到 0，剩下的活归吹风机），
// 吹风机再逐块把半干吹到 0。state.wet 不再按拖动距离增减，而是这张
// 网格在全部毛发顶点上的平均值，和画面上深色的湿毛一致。
//
// 接口（main/model 调用，纹理绑定走 fur.bindGrids）：
// init(bounds, vertIndices, positions) bounds 复用 dirt.bounds
// fill(value) / modifyAt(local, radius, strength, mode, floor)
// refresh() 上传纹理 + 重算统计，返回全身平均湿度
// wet / zoneWetAvg / zonesDone(step) / stepFrac(step, gateAvg, startAvg)
import * as THREE from 'three';
import { VoxelGrid, zoneOf, byteOf } from './grid.js';

export const WET_HALF = 0.48; // 毛巾能擦到的下限：半干
export const ZONE_WET_DONE = { 2: 0.62, 3: 0.16}; // 某个面算擦好 / 吹好的平均湿度上限（变绿线）
export const ZONE_NEED = 3; // 擦干 / 吹干至少要覆盖的面数

export function createWetness() {
  let grid = null;
  let furVertCount = 0;
  let furPositions = null;
  let vertZones = null; // Uint8Array(vcount): 0=front, 1=right, 2=back, 3=left（初始化时一次性算好，运行期零 atan2 / 零 GC）
  const zoneCounts = new Int32Array(4);
  let surfaceIndices = null;
  let wet = 0; // 全身平均湿度 0 干爽 ~ 1 湿透
  const zoneWetAvg = { front: 0, right: 0, back: 0, left: 0 };
  const ZONE_NAMES = ['front', 'right', 'back', 'left'];

  function init(bounds, vertCountOrIndices, positions, surfIndices = null) {
    grid = new VoxelGrid(bounds);
    furVertCount = typeof vertCountOrIndices === 'number'
      ? vertCountOrIndices
      : (vertCountOrIndices ? vertCountOrIndices.length : 0);
    furPositions = positions;
    surfaceIndices = surfIndices;
    vertZones = new Uint8Array(furVertCount);
    zoneCounts.fill(0);
    const tmp = { x: 0, z: 0 };
    for (let i = 0; i < furVertCount; i++) {
      tmp.x = positions[i * 3];
      tmp.z = positions[i * 3 + 2];
      const zk = zoneOf(tmp);
      const zi = zk === 'front' ? 0 : zk === 'right' ? 1 : zk === 'back' ? 2 : 3;
      vertZones[i] = zi;
      zoneCounts[zi]++;
    }
  }

  function sampleLocal(px, py, pz) {
    return grid ? grid.sample(px, py, pz) : 0;
  }

  // 自然风干（第 3 步吹干过程中即使不吹也会随时间缓慢风干）：只遍历贴皮体素，极轻量
  function evaporate(amount) {
    if (!grid || amount <= 0) return;
    const dataF = grid.dataF, dataB = grid.dataB;
    let touched = false;
    if (surfaceIndices) {
      for (let m = 0; m < surfaceIndices.length; m++) {
        const idx = surfaceIndices[m];
        const before = dataF[idx];
        if (before <= 0) continue;
        const nv = before > amount ? before - amount : 0;
        dataF[idx] = nv;
        dataB[idx] = byteOf(nv);
        touched = true;
      }
    } else {
      for (let idx = 0; idx < dataF.length; idx++) {
        const before = dataF[idx];
        if (before <= 0) continue;
        const nv = before > amount ? before - amount : 0;
        dataF[idx] = nv;
        dataB[idx] = byteOf(nv);
        touched = true;
      }
    }
    if (touched) grid.dirty = true;
  }

  // 重新统计全身平均湿度与四个面各自的平均湿度（查预计算分区表，零临时对象与零 atan2）
  const zoneSums = new Float64Array(4);
  function computeStats() {
    if (!grid || !furPositions || !vertZones) return;
    let sum = 0;
    zoneSums.fill(0);
    for (let i = 0; i < furVertCount; i++) {
      const o = i * 3;
      const w = grid.sample(furPositions[o], furPositions[o + 1], furPositions[o + 2]);
      sum += w;
      zoneSums[vertZones[i]] += w;
    }
    const cnt = Math.max(furVertCount, 1);
    wet = THREE.MathUtils.clamp(sum / cnt, 0, 1);
    for (let z = 0; z < 4; z++) {
      zoneWetAvg[ZONE_NAMES[z]] = zoneCounts[z] ? zoneSums[z] / zoneCounts[z] : 0;
    }
  }
  function refresh() {
    if (!grid) return wet;
    grid.flushTexture();
    computeStats();
    return wet;
  }
  function fill(value) {
    if (!grid) return wet;
    grid.fill(value);
    computeStats();
    return wet;
  }

  // 在命中点附近改湿度：mode 'add' 朝湿透涨（冲洗），
  // 'clear' 朝 floor 降（毛巾 floor=半干、吹风 floor=0）。
  // 半径和单次强度都按污渍擦除的量级标定：一块湿毛要反复擦 / 吹几下才清掉
  function modifyAt(localPoint, radius, strength, mode, floor) {
    if (!grid) return;
    grid.modifySphere(localPoint, radius, (before, fall) => {
      const k = strength * (0.35 + 0.65 * fall);
      if (mode === 'add') {
        if (before >= 1) return null;
        return before + (1 - before) * k;
      }
      if (before <= floor) return null;
      return floor + (before - floor) * (1 - k);
    });
  }

  // 已清好的面数：该面平均湿度降到门槛以下才算（擦干看半干线、吹干看干爽线）
  function zonesDone(step) {
    const lim = ZONE_WET_DONE[step];
    return ['front', 'right', 'back', 'left'].filter((k) => zoneWetAvg[k] <= lim).length;
  }
  // 擦干 / 吹干进度 0~1，和过关判断（stepGateMet）同一套口径：
  // 过关要同时满足“全身平均湿度 ≤ 过关线”和“至少 3 个面 ≤ 变绿线”，
  // 进度就取这两项各自完成比例的较小者——哪一项没达标，进度就停在哪一项，
  // 两项都达标时进度正好 100% 并立刻过关，不会再有四面全绿还卡 95% 的情况。
  // 面这一项看第 3 干的那个面（至少 3 面达标的瓶颈面）。
  function stepFrac(step, gateAvg, startAvg) {
    const span = startAvg - gateAvg;
    const avgFrac = span <= 0.001
    ? (wet <= gateAvg ? 1 : 0)
    : THREE.MathUtils.clamp((startAvg - wet) / span, 0, 1);
    const zoneVals = ['front', 'right', 'back', 'left'].map((k) => zoneWetAvg[k]).sort((a, b) => a - b);
    const thirdDriest = zoneVals[ZONE_NEED - 1];
    const zoneSpan = startAvg - ZONE_WET_DONE[step];
    const zoneFracWet = zoneSpan <= 0.001
    ? (thirdDriest <= ZONE_WET_DONE[step] ? 1 : 0)
    : THREE.MathUtils.clamp((startAvg - thirdDriest) / zoneSpan, 0, 1);
    return Math.min(avgFrac, zoneFracWet);
  }

  return {
    init, fill, refresh, modifyAt, evaporate, sampleLocal, zonesDone, stepFrac,
    get grid() { return grid;},
    get dirty() { return!!(grid && grid.dirty);},
    get wet() { return wet;},
    get zoneWetAvg() { return zoneWetAvg;},
  };
}

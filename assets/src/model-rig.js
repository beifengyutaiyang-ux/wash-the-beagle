// model-rig.js —— 比格犬骨架重定位与蒙皮权重修复（从 model.js 拆出，职责单一）：
// 1. rebindEarAndTailSkeleton：将尾根与大蒲扇耳根枢轴移到真实解剖折线并重算 boneInverses；
// 2. classifyLowerJawVertices：按 UV 壳识别下颌顶点，确保张嘴唇缝清晰不拉丝；
// 3. buildWeldMap + classifyEarFlapVertices + remapHeadSkinWeights：
//    共享同一份空间重合顶点焊合表，一次性完成头颈焊合、上下唇分权、大蒲扇耳 BFS 重绑与尾根平滑重绑。
import * as THREE from 'three';
import { smoothstep } from './grid.js';
import { EYES } from './model-parts.js';

// 将耳朵与尾巴骨骼枢轴重定位到真实解剖折线（必须在缓存 restPose 和播动画之前调用）
export function rebindEarAndTailSkeleton(gltfScene, mesh) {
  const skel = mesh.skeleton;
  if (!skel) return;
  gltfScene.updateMatrixWorld(true);
  const byName = new Map(skel.bones.map((b) => [b.name, b]));
  const moveWorldPos = (name, x, y, z) => {
    const bone = byName.get(name);
    if (!bone || !bone.parent) return;
    const childWorld = bone.children.map((ch) => ({
      ch,
      wp: ch.getWorldPosition(new THREE.Vector3()),
    }));
    bone.position.copy(bone.parent.worldToLocal(new THREE.Vector3(x, y, z)));
    gltfScene.updateMatrixWorld(true);
    for (const item of childWorld) {
      item.ch.position.copy(bone.worldToLocal(item.wp));
    }
    gltfScene.updateMatrixWorld(true);
  };
  // 尾巴三节沿全长 [0.29 .. 0.90] 均匀重排（真尾根 -> 中段 -> 尾尖）
  moveWorldPos('Tail1', 0, 0.29, -0.84);
  moveWorldPos('Tail2', 0, 0.45, -0.88);
  moveWorldPos('Tail3', 0, 0.66, -0.86);
  // 左右蒲扇大耳对齐真实耳根折线与耳中段
  moveWorldPos('EarL',     0.175, 0.635, 0.515);
  moveWorldPos('EarTipL',  0.265, 0.425, 0.515);
  moveWorldPos('EarR',    -0.175, 0.635, 0.515);
  moveWorldPos('EarTipR', -0.265, 0.425, 0.515);

  gltfScene.updateMatrixWorld(true);
  const meshInv = mesh.matrixWorld.clone().invert();
  for (let i = 0; i < skel.bones.length; i++) {
    const b = skel.bones[i];
    if (!skel.boneInverses[i]) skel.boneInverses[i] = new THREE.Matrix4();
    skel.boneInverses[i].copy(b.matrixWorld).premultiply(meshInv).invert();
  }
  mesh.bind(skel, mesh.matrixWorld.clone());
}

// 按 UV 连通壳识别下颌（Lower Mandible）顶点
export function classifyLowerJawVertices(geo) {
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
    const ra = find(idxArr[t]), rb = find(idxArr[t + 1]);
    if (ra !== rb) parent[rb] = ra;
    const ra2 = find(idxArr[t + 1]), rc = find(idxArr[t + 2]);
    if (ra2 !== rc) parent[rc] = ra2;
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
    if (s.maxZ > 0.68 && s.snoutMaxY <= 0.408) {
      if (s.minY < 0.355 || (s.minZ > 0.70 && avgNY > -0.45)) {
        isLower[i] = 1;
      }
    }
  }
  return isLower;
}

// 构造重合顶点代表映射表（使用无字符串拼接的纯整数哈希键，启动更快、GC 更少，耳朵 BFS 与权重焊合复用同一份）
function buildSpatialWeldReps(posA) {
  const count = posA.count;
  const rep = new Int32Array(count);
  const posMap = new Map();
  const OFFSET = 32768; // 支持坐标 [-3.27, +3.27] 精度 0.0001
  for (let i = 0; i < count; i++) {
    const ix = Math.round(posA.getX(i) * 10000) + OFFSET;
    const iy = Math.round(posA.getY(i) * 10000) + OFFSET;
    const iz = Math.round(posA.getZ(i) * 10000) + OFFSET;
    // 16bit × 3 = 48bit 精确安全整数（远小于 Number.MAX_SAFE_INTEGER 53bit）
    const k = (ix * 65536 + iy) * 65536 + iz;
    let r = posMap.get(k);
    if (r === undefined) { r = i; posMap.set(k, r); }
    rep[i] = r;
  }
  return rep;
}

// 基于三维焊合拓扑 BFS 精准识别左右两片悬垂大蒲扇耳朵（完整包含前后耳瓣，严格避开眼窝与脖子）
function classifyEarFlapVertices(posA, indexA, rep) {
  const count = posA.count;
  const earSide = new Int8Array(count);
  if (!posA || !indexA) return earSide;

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

// 综合蒙皮权重修复：重合顶点焊合 + 头颈链平滑 + 上下唇分权 + 大蒲扇耳重绑 + 尾根平滑三段重绑
export function remapSkinWeights(geo, skeleton, isLowerJaw, skinRemapInfo) {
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

  const keepEars = new Set([iEarL, iEarR, iEarTipL, iEarTipR].filter((idx) => idx >= 0));
  const posA = geo.getAttribute('position');
  const idxA = geo.getAttribute('skinIndex');
  const wA = geo.getAttribute('skinWeight');
  if (!posA || !idxA || !wA) return;
  const count = posA.count;

  const rep = buildSpatialWeldReps(posA);
  const earSide = classifyEarFlapVertices(posA, geo.getIndex(), rep);

  const W = new Float32Array(count * NB);
  for (let i = 0; i < count; i++) {
    for (let s = 0; s < 4; s++) {
      const b = idxA.getComponent(i, s);
      const w = wA.getComponent(i, s);
      if (b >= 0 && b < NB && w) W[i * NB + b] += w;
    }
  }

  // 第一步：重合顶点焊合（嘴角前方唇缝保留上下唇分离，用整数键直接按 rep 归组）
  const groups = new Map();
  for (let i = 0; i < count; i++) {
    const px = posA.getX(i), py = posA.getY(i), pz = posA.getZ(i);
    let k = rep[i] * 2;
    if (isLowerJaw && pz > 0.722 && py < 0.43 && Math.abs(px) < 0.105 && isLowerJaw[i]) {
      k += 1;
    }
    let g = groups.get(k);
    if (!g) { g = []; groups.set(k, g); }
    g.push(i);
  }
  const avg = new Float32Array(NB);
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    if (skinRemapInfo) skinRemapInfo.weldedGroups++;
    avg.fill(0);
    const inv = 1 / g.length;
    for (let j = 0; j < g.length; j++) {
      const base = g[j] * NB;
      for (let b = 0; b < NB; b++) avg[b] += W[base + b] * inv;
    }
    for (let j = 0; j < g.length; j++) {
      const base = g[j] * NB;
      for (let b = 0; b < NB; b++) W[base + b] = avg[b];
    }
  }

  // 第二步：头颈链、大蒲扇耳、尾根与上下颌精准重分配
  let backSum = 0, backN = 0;
  for (let i = 0; i < count; i++) {
    const base = i * NB;
    const px = posA.getX(i), py = posA.getY(i), pz = posA.getZ(i);
    const isLow = isLowerJaw && isLowerJaw[i] === 1;
    const eSide = earSide[i];
    if (isLow && pz > 0.68 && skinRemapInfo) skinRemapInfo.lowerJawVerts++;

    const f = smoothstep(0.14, 0.52, pz) * smoothstep(0.02, 0.28, py);
    if (f > 0.001) {
      if (skinRemapInfo) skinRemapInfo.zoneVerts++;
      let pool = 0;
      for (let b = 0; b < NB; b++) {
        if ((eSide !== 0 && keepEars.has(b)) || (b === iJaw && isLow)) continue;
        pool += W[base + b];
      }
      if (pool > 1e-6) {
        const headShare = smoothstep(0.30, 0.56, pz);
        for (let b = 0; b < NB; b++) {
          if ((eSide !== 0 && keepEars.has(b)) || (b === iJaw && isLow)) continue;
          const target = (b === iHead ? headShare : b === iNeck ? 1 - headShare : 0) * pool;
          W[base + b] += (target - W[base + b]) * f;
        }
      }
    }

    if (eSide !== 0 && iEarL >= 0 && iEarR >= 0) {
      const bBase = eSide > 0 ? iEarL : iEarR;
      const bTip = eSide > 0 ? iEarTipL : iEarTipR;
      if (skinRemapInfo) {
        if (eSide > 0) skinRemapInfo.earLVerts++; else skinRemapInfo.earRVerts++;
      }
      const dEyeL = Math.hypot(px - EYES[0].center[0], py - EYES[0].center[1], pz - EYES[0].center[2]);
      const dEyeR = Math.hypot(px - EYES[1].center[0], py - EYES[1].center[1], pz - EYES[1].center[2]);
      const eyeSafe = smoothstep(0.135, 0.175, Math.min(dEyeL, dEyeR));
      const rootBlend = (1 - smoothstep(0.555, 0.675, py)) * smoothstep(0.168, 0.215, Math.abs(px)) * eyeSafe;
      const tipFrac = bTip >= 0 ? (1 - smoothstep(0.32, 0.50, py)) : 0;
      for (let b = 0; b < NB; b++) W[base + b] = 0;
      W[base + iHead] = 1 - rootBlend;
      W[base + bBase] = rootBlend * (1 - tipFrac);
      if (bTip >= 0) W[base + bTip] = rootBlend * tipFrac;
    } else if (keepEars.size > 0) {
      let leak = 0;
      for (const eb of keepEars) { leak += W[base + eb]; W[base + eb] = 0; }
      if (leak > 0) W[base + iHead] += leak;
    }

    if (iHips >= 0 && iTail1 >= 0 && iTail2 >= 0 && iTail3 >= 0 && pz < -0.73 && Math.abs(px) < 0.125 && py > 0.22) {
      const wTail = smoothstep(0.23, 0.35, py) * smoothstep(-0.73, -0.78, pz);
      if (wTail > 0.001) {
        if (skinRemapInfo) skinRemapInfo.tailVerts++;
        const f2 = smoothstep(0.38, 0.52, py);
        const f3 = smoothstep(0.59, 0.74, py);
        const wT1 = wTail * (1 - f2);
        const wT2 = wTail * f2 * (1 - f3);
        const wT3 = wTail * f2 * f3;
        let nonTail = 0;
        for (let b = 0; b < NB; b++) {
          if (b === iTail1 || b === iTail2 || b === iTail3) W[base + b] = 0;
          else nonTail += W[base + b];
        }
        if (nonTail > 1e-5) {
          const scale = (1 - wTail) / nonTail;
          for (let b = 0; b < NB; b++) {
            if (b !== iTail1 && b !== iTail2 && b !== iTail3) W[base + b] *= scale;
          }
        } else {
          W[base + iHips] = 1 - wTail;
        }
        W[base + iTail1] += wT1;
        W[base + iTail2] += wT2;
        W[base + iTail3] += wT3;
      }
    }

    if (iJaw >= 0 && !isLow && pz > 0.62 && W[base + iJaw] > 0) {
      W[base + iHead] += W[base + iJaw];
      W[base + iJaw] = 0;
    }
    if (iJaw >= 0 && isLow && pz > 0.66 && py < 0.425) {
      let nonEarPool = 0;
      for (let b = 0; b < NB; b++) if (!keepEars.has(b)) nonEarPool += W[base + b];
      if (nonEarPool > 1e-6) {
        const jawShare = smoothstep(0.67, 0.735, pz) * (1 - smoothstep(0.412, 0.435, py));
        for (let b = 0; b < NB; b++) {
          if (keepEars.has(b)) continue;
          if (b === iJaw) W[base + b] = nonEarPool * jawShare;
          else if (b === iHead) W[base + b] = nonEarPool * (1 - jawShare);
          else W[base + b] = 0;
        }
      }
    }

    if (pz > 0.28 && pz <= 0.45 && py > 0.45 && Math.abs(px) < 0.22) {
      backSum += W[base + iHead] + W[base + iNeck];
      backN++;
    }
  }
  if (backN && skinRemapInfo) skinRemapInfo.backHeadNeckW = backSum / backN;

  // 写回前 4 根最大权重骨骼并归一化（无临时数组排序开销，直接维护 top-4）
  const topB = new Int32Array(4);
  const topW = new Float32Array(4);
  for (let i = 0; i < count; i++) {
    const base = i * NB;
    topB[0] = topB[1] = topB[2] = topB[3] = 0;
    topW[0] = topW[1] = topW[2] = topW[3] = 0;
    for (let b = 0; b < NB; b++) {
      const w = W[base + b];
      if (w <= 1e-5 || w <= topW[3]) continue;
      let p = 3;
      while (p > 0 && w > topW[p - 1]) {
        topW[p] = topW[p - 1];
        topB[p] = topB[p - 1];
        p--;
      }
      topW[p] = w;
      topB[p] = b;
    }
    let sum = topW[0] + topW[1] + topW[2] + topW[3];
    if (sum <= 0) { topB[0] = 0; topW[0] = 1; sum = 1; }
    const inv = 1 / sum;
    for (let s = 0; s < 4; s++) {
      idxA.setComponent(i, s, topW[s] > 0 ? topB[s] : topB[0]);
      wA.setComponent(i, s, topW[s] * inv);
    }
  }
  idxA.needsUpdate = true;
  wA.needsUpdate = true;
}

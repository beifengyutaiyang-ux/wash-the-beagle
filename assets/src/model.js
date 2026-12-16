// model.js —— 比格 GLB 加载、骨架/蒙皮预处理编排、附件挂载、壳层毛发与骨骼动画播放器。
// 3D 附件构建已拆至 model-parts.js，骨架与蒙皮修复已拆至 model-rig.js；
// 对外接口与常量（EYES / EYE_R / EYE_SINK / PAWS / createModel）保持完全向后兼容。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  EYES, EYE_R, EYE_SINK, PAWS,
  repaintPaintedEyes, makeEyeball, makeClosedEye,
  makePawPadMaterials, makePawPadGroup, buildOralInterior,
} from './model-parts.js';
import {
  rebindEarAndTailSkeleton, classifyLowerJawVertices, remapSkinWeights,
} from './model-rig.js';

export { EYES, EYE_R, EYE_SINK, PAWS };

export function createModel({ sceneApi, fur, dirt, wetness, modelUrl }) {
  let dogMesh = null;
  const eyeGroups = [];
  const closedEyeGroups = [];
  let headBone = null;
  let neckBone = null;
  let jawBone = null;
  const bones = new Map();
  const shellMeshes = [];
  const dogGroup = new THREE.Group();
  dogGroup.position.y = sceneApi.PLATFORM_TOP;
  dogGroup.position.z = sceneApi.DOG_Z || 0;
  dogGroup.rotation.y = 0.55;
  sceneApi.scene.add(dogGroup);
  const restPose = new Map();
  let animFinishedHandler = null;
  function setAnimFinishedHandler(fn) { animFinishedHandler = fn; }

  let mixer = null;
  let animActions = {};
  let currentAnimAction = null;
  let currentAnimName = 'idle';
  let celebrateQueue = [];

  const skinRemapInfo = {
    weldedGroups: 0, zoneVerts: 0, backHeadNeckW: 0,
    lowerJawVerts: 0, lipSeamEdges: 0, earLVerts: 0, earRVerts: 0, tailVerts: 0,
  };

  function setupAnimations(gltf) {
    mixer = new THREE.AnimationMixer(gltf.scene);
    // 重定位过枢轴的耳朵与尾巴骨骼只保留旋转与缩放轨道，避免动画 clip 拉回旧位置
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
    mixer.addEventListener('finished', (e) => { if (animFinishedHandler) animFinishedHandler(e); });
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

  const nextFrame = () => new Promise((r) => requestAnimationFrame(r));

  async function fetchArrayBufferWithProgress(url, { onBytes, onRetry, expectedBytes = 1051520, maxRetries = 2, timeoutMs = 28000 } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        if (onRetry) onRetry(attempt, maxRetries);
        await new Promise((r) => setTimeout(r, 700 * attempt));
      }
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : 0;
      try {
        const res = await fetch(url, { signal: ctrl ? ctrl.signal : undefined, cache: 'default' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const headerLen = parseInt(res.headers.get('content-length') || '0', 10);
        const total = headerLen > 0 ? headerLen : expectedBytes;
        if (res.body && res.body.getReader) {
          const reader = res.body.getReader();
          const chunks = [];
          let loaded = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            loaded += value.byteLength;
            if (onBytes) onBytes(loaded, Math.max(total, loaded));
          }
          const merged = new Uint8Array(loaded);
          let off = 0;
          for (let i = 0; i < chunks.length; i++) {
            merged.set(chunks[i], off);
            off += chunks[i].byteLength;
          }
          if (timer) clearTimeout(timer);
          return merged.buffer;
        }
        const buf = await res.arrayBuffer();
        if (onBytes) onBytes(buf.byteLength, buf.byteLength);
        if (timer) clearTimeout(timer);
        return buf;
      } catch (err) {
        if (timer) clearTimeout(timer);
        lastErr = err;
      }
    }
    throw lastErr || new Error('模型下载失败');
  }

  async function load(onProgress) {
    const report = (pct, title, sub) => { if (onProgress) onProgress(pct, title, sub); };
    const loader = new GLTFLoader();
    report(18, '正在接小比格来后花园洗澡…', '正在下载 3D 模型…');
    const buffer = await fetchArrayBufferWithProgress(modelUrl, {
      onBytes: (loaded, total) => {
        const ratio = Math.min(1, loaded / Math.max(total, 1));
        const pct = 18 + Math.round(ratio * 66); // 18% -> 84%
        const kbNow = Math.round(loaded / 1024);
        const kbTot = Math.round(total / 1024);
        report(pct, '正在接小比格来后花园洗澡…', `下载小比格模型 ${kbNow} KB / ${kbTot} KB`);
      },
      onRetry: (attempt, maxRetries) => {
        report(20, '网络稍有波动，正在自动重连…', `第 ${attempt}/${maxRetries} 次重试下载小比格模型`);
      },
    });
    report(86, '小比格到啦，正在梳毛准备…', '解析 3D 骨骼与贴图');
    await nextFrame();
    const gltf = await loader.parseAsync(buffer, './assets/');

    gltf.scene.traverse((o) => { if (o.isMesh && !dogMesh) dogMesh = o; });
    if (!dogMesh) throw new Error('模型里没找到网格');
    if (!dogMesh.isSkinnedMesh || !dogMesh.skeleton) throw new Error('模型没有骨骼');

    // 1. 骨架与蒙皮修复（耳根/尾根重定位 + 焊合 + 头颈/上下唇/大蒲扇耳/尾根重绑）
    rebindEarAndTailSkeleton(gltf.scene, dogMesh);
    const isLowerJaw = classifyLowerJawVertices(dogMesh.geometry);
    remapSkinWeights(dogMesh.geometry, dogMesh.skeleton, isLowerJaw, skinRemapInfo);

    // 2. 缓存骨骼初始 Rest Pose 与索引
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

    // 3. 归一化缩放与落位
    const furGeo = dogMesh.geometry;
    furGeo.computeBoundingBox();
    const bb = furGeo.boundingBox;
    const sizeY = Math.max(bb.max.y - bb.min.y, 1e-4);
    const s = 1.55 / sizeY;
    gltf.scene.scale.setScalar(s);
    gltf.scene.position.y = -bb.min.y * s;
    dogGroup.add(gltf.scene);

    headBone = gltf.scene.getObjectByName('Head');
    if (!headBone) throw new Error('模型里没找到 Head 骨骼');
    neckBone = gltf.scene.getObjectByName('Neck');
    if (!neckBone) throw new Error('模型里没找到 Neck 骨骼');
    jawBone = gltf.scene.getObjectByName('Jaw');

    // 4. 在绑定姿态下挂载 3D 眼球 / 闭眼弧线 / 四只粉色梅花肉垫 / 3D 封闭口腔与舌牙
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
    buildOralInterior({
      furGeo,
      skeleton: dogMesh.skeleton,
      bindMatrix: dogMesh.bindMatrix,
      parentObj: dogMesh.parent,
      gltfScene: gltf.scene,
      headB: headBone,
      jawB: jawBone,
      isLowerJaw,
      scene: sceneApi.scene,
      skinRemapInfo,
    });

    // 5. 骨骼动画播放器
    setupAnimations(gltf);

    // 6. 重绘贴图旧眼 + 各向异性过滤
    report(91, '小比格到啦，正在梳毛准备…', '整理五官与毛发细节');
    await nextFrame();
    const furMat = Array.isArray(dogMesh.material) ? dogMesh.material[0] : dogMesh.material;
    repaintPaintedEyes(furMat);
    const furTexture = furMat.map;
    sceneApi.setMaxAnisotropy(sceneApi.renderer.capabilities.getMaxAnisotropy());
    const maxAnisotropyValue = sceneApi.maxAnisotropy;
    if (furMat.map) { furMat.map.anisotropy = maxAnisotropyValue; furMat.map.needsUpdate = true; }
    if (furMat.normalMap) { furMat.normalMap.anisotropy = maxAnisotropyValue; furMat.normalMap.needsUpdate = true; }

    // 7. 污渍与湿度 3D 体素网格初始化（使用紧凑下标，零多余装箱开销）
    const vcount = furGeo.getAttribute('position').count;
    const furPositions = furGeo.getAttribute('position').array;
    dirt.init(furGeo, vcount, furPositions);
    dirt.generate();
    wetness.init(dirt.bounds, vcount, furPositions, dirt.surfaceIndices);
    wetness.fill(0);
    fur.bindGrids(dirt.grid, wetness.grid);
    fur.patchBaseFur(furMat);

    // 8. 壳层毛发（共享几何、骨架与 Shader Program 缓存键，1 次 GPU 编译复用全部壳层）
    report(96, '马上就好啦…', '准备绒毛与阳光花园场景');
    await nextFrame();
    const noiseTex = fur.makeFurNoiseTexture();
    for (let i = 1; i <= sceneApi.SHELL_COUNT; i++) {
      const t = i / sceneApi.SHELL_COUNT;
      const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0 });
      fur.patchShell(m, t, furTexture, noiseTex);
      const shell = new THREE.SkinnedMesh(furGeo, m);
      shell.bind(dogMesh.skeleton, dogMesh.bindMatrix);
      shell.position.copy(dogMesh.position);
      shell.quaternion.copy(dogMesh.quaternion);
      shell.scale.copy(dogMesh.scale);
      shell.frustumCulled = false;
      dogMesh.parent.add(shell);
      shellMeshes.push(shell);
    }

    // 9. 预编译场景与毛发着色器，避免加载完第一帧交互瞬间卡顿
    try { sceneApi.renderer.compile(sceneApi.scene, sceneApi.camera); } catch (e) { /* 忽略软渲染异常 */ }
    report(100, '准备完成！', '欢迎来到午后小花园');
  }

  return {
    load, playAnim, setAnimFinishedHandler,
    dogGroup, eyeGroups, closedEyeGroups, shellMeshes, restPose, bones, skinRemapInfo,
    get dogMesh() { return dogMesh; },
    get headBone() { return headBone; },
    get neckBone() { return neckBone; },
    get jawBone() { return jawBone; },
    get mixer() { return mixer; },
    get animActions() { return animActions; },
    get currentAnimName() { return currentAnimName; },
    get currentAnimAction() { return currentAnimAction; },
    get celebrateQueue() { return celebrateQueue; },
    set celebrateQueue(v) { celebrateQueue = v; },
  };
}

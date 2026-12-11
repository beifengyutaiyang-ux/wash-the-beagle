// tools.js —— 工具模型（水管 / 毛巾 / 吹风机）、水柱、准星、粒子系统。
//
// 三个工具都用图元拼，跟着当前步骤的命中点走，只在按住拖动时出现
// （水管在整个冲洗步都立在前景）。小水管喷头和吹风机以 +Z 为喷口
// 方向（lookAt 命中点），毛巾以 +Z 为布面正面。
//
// 接口：
// positionForHit(step, hit, local, lastLocal, moved, camera)
// 把当前步工具摆到命中点，返回 { pushDirWorld, pushDirLocal}
// （水流/气流方向是世界方向，main 经 grid.worldDirToLocal 换算
// 后喂 fur.setToolForce；毛巾方向已是本地拖动方向）。
// spawnStepParticles(step, hit) 当前步的粒子（水柱/飞溅/水雾/气流）
// spawnParticle(...) / updateParticles(dt) 粒子池本体
// updateFrame({mode, done, step, scrubbing, t, camera, controlsTarget})
// 每帧工具显隐 + 水管基座摆位，返回 toolActive
// resetFlow() 手势结束/复位时清掉水流方向有效标记
import * as THREE from 'three';

export function createTools(scene, platformTop) {
  /* ================= 工具模型（水枪 / 毛巾 / 吹风机） =================
     三个工具都用图元拼，跟着当前步骤的命中点走，只在按住拖动时出现。
     小水管喷头和吹风机以 +Z 为喷口方向（lookAt 命中点），毛巾以 +Z 为布面正面。 */
  function toolMat(color, rough) {
    return new THREE.MeshStandardMaterial({ color, roughness: rough == null ? 0.55 : rough, metalness: 0.05 });
  }
  // 水管（参考海豹洗澡）：一根立在前景地面上的绿色水管，黄色接口环，
  // 地上盘一圈软管。玩家操控的是管口角度和水柱落点：基座（gunGroup）
  // 不跟着落点跑，只摆在相机与狗之间、画面下方；管口装在枢轴
  // （hosePivot）上，拖动落点时只有枢轴转角度，水柱从出水口
  // （gunTip）长长地喷到落点，角度和落点都看得清清楚楚
  const gunGroup = new THREE.Group();
  const hosePivot = new THREE.Group();
  const gunTip = new THREE.Object3D();
  {
    const pipeMat = toolMat(0x3d9e63, 0.5);
    const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.07, 0.5, 18), pipeMat);
    stand.position.y = 0.25;
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.1, 18), toolMat(0xffc93c, 0.45));
    collar.position.y = 0.5;
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.03, 10, 28), pipeMat);
    coil.rotation.x = Math.PI / 2; coil.position.y = 0.035;
    gunGroup.add(stand, collar, coil);
    hosePivot.position.y = 0.55;
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.052, 0.24, 16), toolMat(0x8a97a5, 0.32));
    nozzle.rotation.x = Math.PI / 2; nozzle.position.set(0, 0, 0.08);
    const nozzleRing = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.05, 16), toolMat(0xffc93c, 0.45));
    nozzleRing.rotation.x = Math.PI / 2; nozzleRing.position.set(0, 0, -0.03);
    gunTip.position.set(0, 0, 0.21);
    hosePivot.add(nozzle, nozzleRing, gunTip);
    gunGroup.add(hosePivot);
  }
  gunGroup.visible = false;
  scene.add(gunGroup);
  // 当前水柱落点（世界坐标）：没喷水时管口默认对着狗身中部
  const hoseAim = new THREE.Vector3(0, 1.05, 0);

  // 吹风机：粉色机身 + 白色扁风嘴 + 手柄
  const dryerGroup = new THREE.Group();
  {
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.066, 0.3, 20), toolMat(0xff8fab, 0.45));
    body.rotation.x = Math.PI / 2;
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.05, 0.13, 16), toolMat(0xfdfefe, 0.4));
    nozzle.rotation.x = Math.PI / 2; nozzle.position.set(0, 0, 0.21);
    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.19, 0.06), toolMat(0xfdfefe, 0.5));
    handle.position.set(0, -0.13, -0.08); handle.rotation.x = 0.18;
    const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.03, 16), toolMat(0x5b7a94, 0.6));
    tail.rotation.x = Math.PI / 2; tail.position.set(0, 0, -0.16);
    dryerGroup.add(body, nozzle, handle, tail);
  }
  const dryerTip = new THREE.Object3D();
  dryerTip.position.set(0, 0, 0.29);
  dryerGroup.add(dryerTip);
  dryerGroup.visible = false;
  scene.add(dryerGroup);

  // 毛巾：带波浪起伏的布面
  const towelGroup = new THREE.Group();
  {
    const tg = new THREE.PlaneGeometry(0.38, 0.3, 12, 9);
    const tp = tg.getAttribute('position');
    for (let i = 0; i < tp.count; i++) {
      const vx = tp.getX(i), vy = tp.getY(i);
      tp.setZ(i, Math.sin(vx * 14) * 0.012 + Math.cos(vy * 11) * 0.01);
    }
    tg.computeVertexNormals();
    const towel = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ color: 0xffe9a8, roughness: 1, side: THREE.DoubleSide }));
    towelGroup.add(towel);
  }
  towelGroup.visible = false;
  scene.add(towelGroup);

  // 水柱：圆柱连接喷嘴与命中点，喷水时才显示；喷头小、水柱也细，
  // 但喷头和狗之间留了约 0.5 的一段距离，细水柱全程看得清落点
  const jetMesh = new THREE.Mesh(
  new THREE.CylinderGeometry(0.014, 0.007, 1, 10, 1, true),
  new THREE.MeshBasicMaterial({ color: 0x8fd4ff, transparent: true, opacity: 0.85, depthWrite: false })
  );
  jetMesh.visible = false;
  scene.add(jetMesh);
  const _jetUp = new THREE.Vector3(0, 1, 0);
  const _jetDir = new THREE.Vector3();
  function aimJet(from, to) {
    _jetDir.copy(to).sub(from);
    const len = Math.max(_jetDir.length(), 0.001);
    jetMesh.position.copy(from).addScaledVector(_jetDir, 0.5);
    jetMesh.scale.set(1, len, 1);
    jetMesh.quaternion.setFromUnitVectors(_jetUp, _jetDir.normalize());
  }

  // 落点准星圈（海豹图里水柱落点处那个白圈）：贴在命中点上、沿法线朝外，
  // 玩家一眼能看出水柱落在哪儿
  const reticle = new THREE.Mesh(
  new THREE.RingGeometry(0.05, 0.072, 28),
  new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false })
  );
  reticle.visible = false;
  scene.add(reticle);

  /* ================= 粒子系统 ================= */
  const P_MAX = 900;
  const pPos = new Float32Array(P_MAX * 3);
  const pCol = new Float32Array(P_MAX * 3);
  const pSize = new Float32Array(P_MAX);
  const pAlpha = new Float32Array(P_MAX);
  const particles = [];
  for (let i = 0; i < P_MAX; i++) particles.push({ alive: false, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 1, grav: 0, drag: 0, grow: 0, a0: 0.8, size: 0.08 });
  let pCursor = 0;
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute('aColor', new THREE.BufferAttribute(pCol, 3));
  pGeo.setAttribute('aSize', new THREE.BufferAttribute(pSize, 1));
  pGeo.setAttribute('aAlpha', new THREE.BufferAttribute(pAlpha, 1));
  const pMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    vertexShader: `
      attribute vec3 aColor; attribute float aSize; attribute float aAlpha;
      varying vec3 vC; varying float vA;
      void main(){
        vC = aColor; vA = aAlpha;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * (320.0 / -mv.z);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vC; varying float vA;
      void main(){
        float d = length(gl_PointCoord - vec2(0.5));
        float a = smoothstep(0.5, 0.1, d) * vA;
        if (a < 0.01) discard;
        gl_FragColor = vec4(vC, a);
      }`,
  });
  const pPoints = new THREE.Points(pGeo, pMat);
  pPoints.frustumCulled = false;
  scene.add(pPoints);

  function spawnParticle(px, py, pz, vx, vy, vz, life, size, r, g, b, alpha, grav, grow) {
    const p = particles[pCursor];
    const i3 = pCursor * 3;
    pPos[i3] = px; pPos[i3 + 1] = py; pPos[i3 + 2] = pz;
    pCol[i3] = r; pCol[i3 + 1] = g; pCol[i3 + 2] = b;
    pSize[pCursor] = size; pAlpha[pCursor] = alpha;
    p.alive = true; p.vx = vx; p.vy = vy; p.vz = vz;
    p.life = life; p.maxLife = life; p.grav = grav; p.grow = grow || 0; p.a0 = alpha;
    pCursor = (pCursor + 1) % P_MAX;
  }
  function updateParticles(dt) {
    for (let i = 0; i < P_MAX; i++) {
      const p = particles[i];
      if (!p.alive) { pAlpha[i] = 0; continue; }
      p.life -= dt;
      if (p.life <= 0) { p.alive = false; pAlpha[i] = 0; continue; }
      const i3 = i * 3;
      p.vy += p.grav * dt;
      pPos[i3] += p.vx * dt; pPos[i3 + 1] += p.vy * dt; pPos[i3 + 2] += p.vz * dt;
      if (pPos[i3 + 1] < platformTop + 0.02 && p.grav < 0) { p.alive = false; pAlpha[i] = 0; continue; }
      const t = p.life / p.maxLife;
      pAlpha[i] = p.a0 * Math.min(1, t * 2.5);
      if (p.grow) pSize[i] += p.grow * dt;
    }
    pGeo.attributes.position.needsUpdate = true;
    pGeo.attributes.aAlpha.needsUpdate = true;
    pGeo.attributes.aSize.needsUpdate = true;
    pGeo.attributes.aColor.needsUpdate = true;
  }

  const _n = new THREE.Vector3();
  const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
  const _zAxis = new THREE.Vector3(0, 0, 1);
  const toolTip = new THREE.Vector3(); // 当前工具喷口的世界坐标
  const toolFlow = new THREE.Vector3(); // 水流/气流的世界方向（喷口→命中点）
  let toolFlowValid = false;
  function resetFlow() { toolFlowValid = false;}

  function positionForHit(step, hit, local, lastLocal, moved, camera) {
    // ---- 工具跟随命中点 + 毛发受力方向（本地空间） ----
    const pW = hit.point;
    let pushDirWorld = null;
    let pushDirLocal = null;
    if (step === 1) {
      // 水管基座不动（在主循环里摆到前景），只有管口枢轴转角度对准落点：
      // 玩家拖到哪儿，水柱落点就到哪儿，管口角度跟着变
      hoseAim.copy(pW);
      hosePivot.lookAt(pW);
      gunGroup.updateWorldMatrix(true, true);
      const tipW = gunTip.getWorldPosition(_v3);
      const flowW = _v4.copy(pW).sub(tipW).normalize();
      toolTip.copy(tipW);
      toolFlow.copy(flowW);
      toolFlowValid = true;
      // 毛发顺水流方向倒伏
      pushDirWorld = flowW.clone();
      aimJet(tipW, pW);
      // 准星圈贴到落点上
      const nW2 = _v2.copy(hit.face ? hit.face.normal : _zAxis).transformDirection(hit.object.matrixWorld);
      reticle.position.copy(pW).addScaledVector(nW2, 0.02);
      reticle.lookAt(_v1.copy(pW).add(nW2));
    } else if (step === 3) {
      const grp = dryerGroup;
      const tipObj = dryerTip;
      const backDist = 0.85;
      const camDir = _v1.copy(pW).sub(camera.position).normalize();
      const right = _v2.crossVectors(camDir, camera.up).normalize();
      grp.position.copy(pW).addScaledVector(camDir, -backDist).addScaledVector(right, 0.1);
      grp.position.y += 0.05;
      grp.lookAt(pW);
      const tipW = tipObj.getWorldPosition(_v3);
      const flowW = _v4.copy(pW).sub(tipW).normalize();
      toolTip.copy(tipW);
      toolFlow.copy(flowW);
      toolFlowValid = true;
      // 毛发顺气流方向倒伏
      pushDirWorld = flowW.clone();
    } else if (step === 2) {
      const nW = _n.copy(hit.face ? hit.face.normal : _zAxis).transformDirection(hit.object.matrixWorld).clone();
      towelGroup.position.copy(pW).addScaledVector(nW, 0.03);
      towelGroup.quaternion.setFromUnitVectors(_zAxis, nW);
      // 毛发顺毛巾拖动的方向倒伏（本地空间的位移方向）
      if (lastLocal && moved > 0.004) {
        pushDirLocal = _v1.copy(local).sub(lastLocal).normalize().clone();
      }
    }
    return { pushDirWorld, pushDirLocal};
  }

  function spawnStepParticles(step, hit) {
    const p = hit.point;
    _n.copy(hit.face ? hit.face.normal : new THREE.Vector3(0, 1, 0)).transformDirection(hit.object.matrixWorld);
    if (step === 1) {
      // 水柱粒子：从管口沿水流方向高速射向落点（管口离狗约 2 个单位，
      // 速度和寿命要够粒子飞完整段水柱）
      if (toolFlowValid) {
        for (let i = 0; i < 7; i++) {
          spawnParticle(
          toolTip.x, toolTip.y, toolTip.z,
          toolFlow.x * (8.5 + Math.random() * 1.5) + (Math.random() - 0.5) * 0.2,
          toolFlow.y * (8.5 + Math.random() * 1.5),
          toolFlow.z * (8.5 + Math.random() * 1.5) + (Math.random() - 0.5) * 0.2,
          0.22 + Math.random() * 0.06, 0.032 + Math.random() * 0.02,
          0.55, 0.8, 1.0, 0.85, -1.2, 0);
        }
      }
      // 命中点飞溅
      for (let i = 0; i < 5; i++) {
        spawnParticle(
        p.x + _n.x * 0.05, p.y + _n.y * 0.05, p.z + _n.z * 0.05,
        _n.x * (0.3 + Math.random() * 0.5) + (Math.random() - 0.5) * 0.5,
        0.5 + Math.random() * 0.7,
        _n.z * (0.3 + Math.random() * 0.5) + (Math.random() - 0.5) * 0.5,
        0.5 + Math.random() * 0.35, 0.05 + Math.random() * 0.045,
        0.3, 0.64, 1.0, 0.9, -3.4, 0);
      }
    } else if (step === 2) {
      for (let i = 0; i < 4; i++) {
        spawnParticle(
        p.x + (Math.random() - 0.5) * 0.12, p.y + Math.random() * 0.06, p.z + (Math.random() - 0.5) * 0.12,
        (Math.random() - 0.5) * 0.25, 0.12 + Math.random() * 0.2, (Math.random() - 0.5) * 0.25,
        0.45 + Math.random() * 0.3, 0.09 + Math.random() * 0.07,
        1.0, 1.0, 1.0, 0.5, 0.25, 0.1);
      }
    } else if (step === 3) {
      // 气流粒子：从吹风机风嘴沿气流方向吹向命中点
      const dir = toolFlowValid ? toolFlow : _v1.set(0, 0, 1);
      const ox = toolFlowValid ? toolTip.x : p.x;
      const oy = toolFlowValid ? toolTip.y : p.y;
      const oz = toolFlowValid ? toolTip.z : p.z;
      for (let i = 0; i < 6; i++) {
        spawnParticle(
        ox + (Math.random() - 0.5) * 0.06,
        oy + (Math.random() - 0.5) * 0.06,
        oz + (Math.random() - 0.5) * 0.06,
        dir.x * (2.4 + Math.random() * 0.9) + (Math.random() - 0.5) * 0.35,
        dir.y * (2.4 + Math.random() * 0.9) + (Math.random() - 0.5) * 0.3,
        dir.z * (2.4 + Math.random() * 0.9) + (Math.random() - 0.5) * 0.35,
        0.28 + Math.random() * 0.15, 0.05 + Math.random() * 0.05,
        0.78, 0.93, 1.0, 0.5, 0, 0);
      }
    }
  }

  function updateFrame({ mode, done, step, scrubbing, t, camera, controlsTarget}) {
    // 工具显隐：毛巾 / 吹风机只在按住拖动时出现；
    // 水管在整个冲洗步都立在前景，让玩家先看清管子在哪儿再上手
    const toolActive = scrubbing &&!done && mode === 'wash';
    gunGroup.visible = mode === 'wash' && !done && step === 1;
    if (gunGroup.visible) {
      // 基座摆在相机与狗之间、画面下方偏右，离狗约 2 个单位：
      // 管口转角度、水柱隔着这段距离喷到落点，和海豹图一个构图
      const camH = _v1.copy(camera.position).sub(controlsTarget); camH.y = 0;
      if (camH.lengthSq() > 0.001) {
        camH.normalize();
        gunGroup.position.set(
        controlsTarget.x + camH.x * 2.05 - camH.z * 0.38,
        0,
        controlsTarget.z + camH.z * 2.05 + camH.x * 0.38);
      }
      if (!toolActive) hoseAim.set(0, 1.05, 0);
      hosePivot.lookAt(hoseAim);
      if (toolActive) {
        gunGroup.updateWorldMatrix(true, true);
        aimJet(gunTip.getWorldPosition(_v3), hoseAim);
      }
    }
    jetMesh.visible = gunGroup.visible && toolActive;
    reticle.visible = jetMesh.visible;
    if (reticle.visible) { const rp = 1 + Math.sin(t * 9) * 0.12; reticle.scale.set(rp, rp, rp); }
    towelGroup.visible = toolActive && step === 2;
    dryerGroup.visible = toolActive && step === 3;
    return toolActive;
  }

  return {
    gunGroup, hosePivot, gunTip, hoseAim, dryerGroup, dryerTip, towelGroup,
    jetMesh, reticle, aimJet,
    spawnParticle, updateParticles, positionForHit, spawnStepParticles,
    updateFrame, resetFlow,
    get toolFlowValid() { return toolFlowValid;},
  };
}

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

  // 水柱：GPU 抛物线 + 表面微不规则波动的柔和真实水流（0 CPU 顶点更新开销）。
  // 几何体是 y∈[0,1] 的单位开底细圆管（12×26 段，仅 624 个三角形），
  // 顶点着色器按二次贝塞尔抛物线（uFrom -> uCtrl -> uTo）弯曲成自然下坠弧线，
  // 并叠加多频行波与轻微水柱摇曳，片元着色器做半透明水纹拉丝与边缘水光。
  const jetUniforms = {
    uFrom: { value: new THREE.Vector3() },
    uCtrl: { value: new THREE.Vector3() },
    uTo: { value: new THREE.Vector3() },
    uTime: { value: 0 },
  };
  const jetGeo = new THREE.CylinderGeometry(1, 1, 1, 12, 26, true);
  jetGeo.translate(0, 0.5, 0); // position.y 直接对应水流进度 u ∈ [0, 1]
  const jetMat = new THREE.ShaderMaterial({
    uniforms: jetUniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      uniform vec3 uFrom;
      uniform vec3 uCtrl;
      uniform vec3 uTo;
      uniform float uTime;
      varying float vU;
      varying float vAng;
      varying float vRim;
      void main() {
        float u = clamp(position.y, 0.0, 1.0);
        float ang = atan(position.z, position.x);
        vU = u;
        vAng = ang;
        float om = 1.0 - u;
        // 二次贝塞尔抛物线中心轴 + 柔和自然抖动
        vec3 center = om * om * uFrom + 2.0 * om * u * uCtrl + u * u * uTo;
        vec3 tang = normalize(2.0 * om * (uCtrl - uFrom) + 2.0 * u * (uTo - uCtrl) + vec3(0.0, 1e-5, 0.0));
        vec3 upRef = abs(tang.y) > 0.94 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
        vec3 right = normalize(cross(tang, upRef));
        vec3 up2 = normalize(cross(right, tang));
        float env = u * om * 4.0;
        center += (right * sin(u * 9.0 - uTime * 10.5) + up2 * cos(u * 7.5 - uTime * 9.0)) * (0.007 * env);
        // 管口紧实、越往前越松散微扩，表面叠加不规则水波起伏
        float baseR = mix(0.015, 0.027, pow(u, 0.78));
        float wave = 1.0
          + 0.15 * sin(u * 17.0 - uTime * 13.0 + ang * 2.0)
          + 0.09 * sin(u * 31.0 - uTime * 18.0 - ang * 3.0)
          + 0.06 * sin(u * 10.0 - uTime * 8.5);
        float r = baseR * wave;
        vec3 radial = right * position.x + up2 * position.z;
        vec3 worldPos = center + radial * r;
        vec3 viewDir = normalize(cameraPosition - worldPos);
        vRim = abs(dot(normalize(radial), viewDir));
        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying float vU;
      varying float vAng;
      varying float vRim;
      void main() {
        // 流动水丝纹理 + 菲涅尔边缘透亮白光
        float streak1 = sin(vU * 24.0 - uTime * 15.5 + sin(vAng * 3.0 + vU * 7.0) * 1.4);
        float streak2 = sin(vU * 41.0 - uTime * 21.0 - vAng * 2.0);
        float foam = smoothstep(0.25, 0.95, 0.6 * streak1 + 0.4 * streak2);
        float edge = pow(1.0 - clamp(vRim, 0.0, 1.0), 1.7);
        vec3 waterCore = vec3(0.46, 0.79, 0.99);
        vec3 waterHi = vec3(0.94, 0.99, 1.0);
        vec3 col = mix(waterCore, waterHi, clamp(edge * 0.65 + foam * 0.45, 0.0, 1.0));
        // 管口饱满、落点处轻微散开淡出接水花粒子
        float endFade = 1.0 - 0.36 * smoothstep(0.86, 1.0, vU);
        float alpha = (0.58 + 0.28 * edge + 0.14 * foam) * endFade;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const jetMesh = new THREE.Mesh(jetGeo, jetMat);
  jetMesh.frustumCulled = false;
  jetMesh.visible = false;
  scene.add(jetMesh);
  const _jetCtrl = new THREE.Vector3();
  const hoseHitNormal = new THREE.Vector3(0, 1, 0);
  function computeArcCtrl(from, to, out) {
    const dist = from.distanceTo(to);
    // 缓和水流的自然抛物线拱高：距离越远弧度越明显，像真实软管出水初速不高时的抛物线
    const lift = THREE.MathUtils.clamp(dist * 0.145, 0.06, 0.30);
    return out.copy(from).add(to).multiplyScalar(0.5).setY((from.y + to.y) * 0.5 + lift * 2.0);
  }
  function aimJet(from, to) {
    computeArcCtrl(from, to, _jetCtrl);
    jetUniforms.uFrom.value.copy(from);
    jetUniforms.uCtrl.value.copy(_jetCtrl);
    jetUniforms.uTo.value.copy(to);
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
  const _airPlane = new THREE.Plane();
  const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(platformTop + 0.02));
  const _airPt = new THREE.Vector3(), _groundPt = new THREE.Vector3(), _airNormal = new THREE.Vector3();
  const _zAxis = new THREE.Vector3(0, 0, 1);
  const _yAxis = new THREE.Vector3(0, 1, 0);
  const toolTip = new THREE.Vector3(); // 当前工具喷口的世界坐标
  const toolFlow = new THREE.Vector3(); // 水流/气流的世界方向（喷口→命中点）
  let toolFlowValid = false;
  function resetFlow() { toolFlowValid = false;}

  // 按在场景空白处（未命中狗身）时，为当前工具算出自然的世界空间瞄准点与朝向：
  // - 水枪（step 1）：瞄准周围草坪时落到地面溅起水花，瞄准天空/远处时落在经过小狗深度的正对相机平面；
  // - 毛巾 / 吹风机（step 2/3）：落在经过小狗深度的正对相机平面，大小比例始终舒适且一滑到狗身上即可无缝衔接。
  function positionForAir(step, ray, camera, controlsTarget) {
    if (!ray) return;
    _airNormal.copy(camera.position).sub(controlsTarget).normalize();
    _airPlane.setFromNormalAndCoplanarPoint(_airNormal, controlsTarget);
    const hasPlane = ray.intersectPlane(_airPlane, _airPt) !== null;
    if (!hasPlane) {
      _airPt.copy(ray.origin).addScaledVector(ray.direction, 3.2);
    }
    const maxR = step === 1 ? 3.8 : 3.2;
    const toTarget = _v1.copy(_airPt).sub(controlsTarget);
    if (toTarget.length() > maxR) {
      toTarget.setLength(maxR);
      _airPt.copy(controlsTarget).add(toTarget);
    }
    const minY = step === 1 ? platformTop + 0.06 : platformTop + 0.14;
    if (_airPt.y < minY) _airPt.y = minY;

    let useNormal = _airNormal;
    if (step === 1 && ray.direction.y < -0.04) {
      if (ray.intersectPlane(_groundPlane, _groundPt) !== null) {
        const gDist = _groundPt.distanceTo(controlsTarget);
        const tGround = _groundPt.distanceTo(ray.origin);
        const tPlane = _airPt.distanceTo(ray.origin);
        if (tGround > 0.6 && gDist <= 4.2 && tGround <= tPlane + 2.2) {
          _airPt.copy(_groundPt);
          useNormal = _yAxis;
        }
      }
    }

    const pW = _airPt;
    if (step === 1) {
      hoseAim.copy(pW);
      gunGroup.updateWorldMatrix(true, true);
      const tipW0 = gunTip.getWorldPosition(_v3);
      computeArcCtrl(tipW0, pW, _jetCtrl);
      hosePivot.lookAt(_jetCtrl);
      gunGroup.updateWorldMatrix(true, true);
      const tipW = gunTip.getWorldPosition(_v3);
      computeArcCtrl(tipW, pW, _jetCtrl);
      const flowW = _v4.copy(pW).sub(_jetCtrl).normalize();
      toolTip.copy(tipW);
      toolFlow.copy(flowW);
      toolFlowValid = true;
      aimJet(tipW, pW);
      hoseHitNormal.copy(useNormal);
      reticle.position.copy(pW).addScaledVector(useNormal, 0.02);
      reticle.lookAt(_v1.copy(pW).add(useNormal));
    } else if (step === 3) {
      const grp = dryerGroup;
      const backDist = 0.85;
      const camDir = _v1.copy(pW).sub(camera.position).normalize();
      const right = _v2.crossVectors(camDir, camera.up).normalize();
      grp.position.copy(pW).addScaledVector(camDir, -backDist).addScaledVector(right, 0.1);
      grp.position.y += 0.05;
      grp.lookAt(pW);
      const tipW = dryerTip.getWorldPosition(_v3);
      const flowW = _v4.copy(pW).sub(tipW).normalize();
      toolTip.copy(tipW);
      toolFlow.copy(flowW);
      toolFlowValid = true;
    } else if (step === 2) {
      towelGroup.position.copy(pW).addScaledVector(useNormal, 0.03);
      towelGroup.quaternion.setFromUnitVectors(_zAxis, useNormal);
    }
  }

  function positionForHit(step, hit, local, lastLocal, moved, camera) {
    // ---- 工具跟随命中点 + 毛发受力方向（本地空间） ----
    const pW = hit.point;
    let pushDirWorld = null;
    let pushDirLocal = null;
    if (step === 1) {
      // 水管基座不动（在主循环里摆到前景），管口枢轴对准抛物线起射切线方向（_jetCtrl），
      // 让弧形水柱顺着喷口轴线自然涌出，不折角
      hoseAim.copy(pW);
      gunGroup.updateWorldMatrix(true, true);
      const tipW0 = gunTip.getWorldPosition(_v3);
      computeArcCtrl(tipW0, pW, _jetCtrl);
      hosePivot.lookAt(_jetCtrl);
      gunGroup.updateWorldMatrix(true, true);
      const tipW = gunTip.getWorldPosition(_v3);
      computeArcCtrl(tipW, pW, _jetCtrl);
      // 落点处的水流切线方向（从抛物线控制点斜向下落到命中点），毛发顺真实落水方向倒伏
      const flowW = _v4.copy(pW).sub(_jetCtrl).normalize();
      toolTip.copy(tipW);
      toolFlow.copy(flowW);
      toolFlowValid = true;
      pushDirWorld = flowW.clone();
      aimJet(tipW, pW);
      // 准星圈贴到落点上，同时记录落点法线供持续轻水花使用
      const nW2 = _v2.copy(hit.face ? hit.face.normal : _zAxis).transformDirection(hit.object.matrixWorld).normalize();
      hoseHitNormal.copy(nW2);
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

  // 落点轻量化水花：每次只溅起 2 颗细小水珠，顺着毛发表面法线轻弹散落
  function emitLandingSplash(p, n) {
    for (let i = 0; i < 2; i++) {
      spawnParticle(
        p.x + n.x * 0.03 + (Math.random() - 0.5) * 0.03,
        p.y + n.y * 0.03 + (Math.random() - 0.5) * 0.03,
        p.z + n.z * 0.03 + (Math.random() - 0.5) * 0.03,
        n.x * (0.22 + Math.random() * 0.28) + (Math.random() - 0.5) * 0.35,
        0.28 + Math.random() * 0.38 + Math.max(0, n.y) * 0.18,
        n.z * (0.22 + Math.random() * 0.28) + (Math.random() - 0.5) * 0.35,
        0.30 + Math.random() * 0.18, 0.026 + Math.random() * 0.018,
        0.72, 0.90, 1.0, 0.82, -3.6, -0.02);
    }
  }

  function spawnStepParticles(step, hit) {
    const p = hit.point;
    _n.copy(hit.face ? hit.face.normal : new THREE.Vector3(0, 1, 0)).transformDirection(hit.object.matrixWorld).normalize();
    if (step === 1) {
      // 水流本体已由抛物线着色器水柱承载，这里只在拖动落点补一点轻巧水花
      hoseHitNormal.copy(_n);
      if (Math.random() < 0.65) emitLandingSplash(p, _n);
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

  let splashAcc = 0;
  let dryerAcc = 0;
  let dripAcc = 0;
  const _dripWorld = new THREE.Vector3();

  // 比格被打湿区域的轻量滴水粒子：只在第 1 步（冲洗）和第 2 步（擦干）生效，
  // 随机抽样几处绑定姿态顶点，若该处局部湿度 > 0.54（尚未被毛巾擦到半干 0.48），
  // 就按当前蒙皮姿态算出真实世界位置滴落一颗小水珠；擦干后自动结束。
  function updateWetDrips(dt, dogMesh, sampleWet, wetAvg) {
    if (!dogMesh || !dogMesh.geometry || wetAvg <= 0.04) return;
    const rate = 4 + wetAvg * 11; // 全湿时约每秒 15 颗小水滴，在场上同时只有 ~7 颗，非常轻量
    dripAcc += dt * rate;
    if (dripAcc < 1) return;
    const drops = Math.min(2, dripAcc | 0);
    dripAcc -= drops;
    const posAttr = dogMesh.geometry.getAttribute('position');
    if (!posAttr) return;
    const count = posAttr.count;
    for (let d = 0; d < drops; d++) {
      let picked = -1;
      for (let tries = 0; tries < 7; tries++) {
        const vi = (Math.random() * count) | 0;
        const bx = posAttr.getX(vi), by = posAttr.getY(vi), bz = posAttr.getZ(vi);
        // 偏向腹部、胸侧、四肢、耳尖和下巴等容易挂水滴落的部位（高背脊较少直接往下滴）
        if (by > 0.42 && Math.random() < 0.65) continue;
        if (sampleWet(bx, by, bz) > 0.54) { picked = vi; break; }
      }
      if (picked < 0) continue;
      dogMesh.getVertexPosition(picked, _dripWorld);
      _dripWorld.applyMatrix4(dogMesh.matrixWorld);
      spawnParticle(
        _dripWorld.x + (Math.random() - 0.5) * 0.015,
        _dripWorld.y - 0.012,
        _dripWorld.z + (Math.random() - 0.5) * 0.015,
        (Math.random() - 0.5) * 0.03,
        -0.04 - Math.random() * 0.06,
        (Math.random() - 0.5) * 0.03,
        0.52 + Math.random() * 0.18,
        0.024 + Math.random() * 0.012,
        0.74, 0.91, 1.0, 0.80, -3.5, -0.01);
    }
  }

  function updateFrame({ mode, done, step, scrubbing, t, dt = 0.016, camera, controlsTarget}) {
    // 工具显隐：毛巾 / 吹风机只在按住拖动时出现；
    // 水管在整个冲洗步都立在前景，让玩家先看清管子在哪儿再上手
    const toolActive = scrubbing &&!done && mode === 'wash';
    jetUniforms.uTime.value = t;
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
      if (!toolActive) {
        hoseAim.set(controlsTarget.x, 1.05, controlsTarget.z);
        hosePivot.lookAt(hoseAim);
      } else {
        gunGroup.updateWorldMatrix(true, true);
        const tipW0 = gunTip.getWorldPosition(_v3);
        computeArcCtrl(tipW0, hoseAim, _jetCtrl);
        hosePivot.lookAt(_jetCtrl);
        gunGroup.updateWorldMatrix(true, true);
        aimJet(gunTip.getWorldPosition(_v3), hoseAim);
        // 按住不动冲同一块泥时，落点也持续溅起细小水花
        splashAcc += dt;
        if (splashAcc >= 0.055) {
          splashAcc = 0;
          emitLandingSplash(hoseAim, hoseHitNormal);
        }
      }
    }
    jetMesh.visible = gunGroup.visible && toolActive;
    reticle.visible = jetMesh.visible;
    if (reticle.visible) { const rp = 1 + Math.sin(t * 9) * 0.12; reticle.scale.set(rp, rp, rp); }
    towelGroup.visible = toolActive && step === 2;
    dryerGroup.visible = toolActive && step === 3;
    // 按住吹风机不动（无论对着小狗还是空白处）也持续从风嘴吹出柔和气流粒子
    if (dryerGroup.visible && toolFlowValid) {
      dryerAcc += dt;
      if (dryerAcc >= 0.045) {
        dryerAcc = 0;
        for (let i = 0; i < 3; i++) {
          spawnParticle(
            toolTip.x + (Math.random() - 0.5) * 0.05,
            toolTip.y + (Math.random() - 0.5) * 0.05,
            toolTip.z + (Math.random() - 0.5) * 0.05,
            toolFlow.x * (2.3 + Math.random() * 0.8) + (Math.random() - 0.5) * 0.3,
            toolFlow.y * (2.3 + Math.random() * 0.8) + (Math.random() - 0.5) * 0.25,
            toolFlow.z * (2.3 + Math.random() * 0.8) + (Math.random() - 0.5) * 0.3,
            0.26 + Math.random() * 0.14, 0.048 + Math.random() * 0.04,
            0.78, 0.93, 1.0, 0.44, 0, 0);
        }
      }
    } else {
      dryerAcc = 0;
    }
    return toolActive;
  }

  return {
    gunGroup, hosePivot, gunTip, hoseAim, dryerGroup, dryerTip, towelGroup,
    jetMesh, reticle, aimJet,
    spawnParticle, updateParticles, positionForHit, positionForAir, spawnStepParticles,
    updateWetDrips, updateFrame, resetFlow,
    get toolFlowValid() { return toolFlowValid;},
  };
}

// fur.js —— 壳层毛发与共享 Shader Uniforms。
//
// 毛发是沿法线多层复制同一蒙皮几何的壳层（shell fur）：底毛 patchBaseFur
// 混泥色/湿色，壳层 patchShell 按噪声贴图 discard 出毛束、外扩、受力
// 倒伏、吹风飘动、眼周无毛、脸部短毛。所有材质共享同一份 sharedUniforms
// 对象（同一 {value} 引用），main 每帧只通过 update() 写一次。
//
// 污渍/湿度网格以 Data3DTexture 形式绑定（bindGrids，
// 只绑一次，纹理对象不变、内容靠 needsUpdate 刷新）：
// uDirt3D / uWet3D sampler3D，.r 通道 0~1，uvw=(vLocalPos-uDirtMin)*uDirtInvSize
// uDirtMin / uDirtInvSize 网格包围盒（两张网格共用，见 grid.js）
// 每帧标量走 update({t, dt, wet, done, flutterTarget, pushTarget})：
// wet 全身平均湿度（内部平滑后写 uWet 并算毛长 uFurLen），
// flutterTarget 吹风飘动目标（只有吹风机真在吹时为 1），
// pushTarget 工具压伏强度。作用点/受力方向走 setToolForce()。
// 完整契约表见 README「网格与 Shader 的数据传递格式」。
import * as THREE from 'three';
import { HEAD_Z0, HEAD_Z1, smoothstep} from './grid.js';

export const FUR_LEN_DRY = 0.042; // 干毛长只比全湿毛长略长一点
export const FUR_LEN_WET = 0.028; // 全湿毛长，湿了贴伏变短

export function createFur({ eyeCenters, pawCenters = [] }) {
  const defaultPaws = [
    [ 0.240, -0.874,  0.352],
    [-0.242, -0.874,  0.348],
    [ 0.233, -0.874, -0.786],
    [-0.231, -0.874, -0.787],
  ];
  const paws = pawCenters.length >= 4 ? pawCenters : defaultPaws;
  const sharedUniforms = {
    uWet: { value: 0 },
    // 深灰偏泥灰：在胸前和头部白毛上清晰醒目，与湿透后的清爽浅灰拉开鲜明层次
    uDirtColor: { value: new THREE.Color(0x2e2f33) },
    uDirt3D: { value: null },
    uWet3D: { value: null },
    uDirtMin: { value: new THREE.Vector3() },
    uDirtInvSize: { value: new THREE.Vector3(1, 1, 1) },
    uFurLen: { value: 0.042 },
    uFlutter: { value: 0 },
    uTime: { value: 0 },
    // 工具作用点（绑定姿态本地坐标）与毛发受力方向：喷水/吹风沿水流、
    // 气流方向，擦拭沿拖动方向，毛发在作用点附近顺该方向倒伏摆动
    uHitLocal: { value: new THREE.Vector3(0, -10, 0) },
    uPushDir: { value: new THREE.Vector3(0, 0, 1) },
    uPushAmt: { value: 0 },
    uHeadZ: { value: new THREE.Vector2(HEAD_Z0, HEAD_Z1) },
    uEyeA: { value: new THREE.Vector3(eyeCenters[0][0], eyeCenters[0][1], eyeCenters[0][2])},
    uEyeB: { value: new THREE.Vector3(eyeCenters[1][0], eyeCenters[1][1], eyeCenters[1][2])},
    uPaw0: { value: new THREE.Vector2(paws[0][0], paws[0][2]) },
    uPaw1: { value: new THREE.Vector2(paws[1][0], paws[1][2]) },
    uPaw2: { value: new THREE.Vector2(paws[2][0], paws[2][2]) },
    uPaw3: { value: new THREE.Vector2(paws[3][0], paws[3][2]) },
  };
  // 毛长曲线：干 0.042 只比全湿 0.028 略长，湿度上来后平滑贴伏变短
  function furLengthForWet(wet) {
    return FUR_LEN_DRY + (FUR_LEN_WET - FUR_LEN_DRY) * smoothstep(0, 0.7, wet);
  }

  let wetSmooth = 0;

  // 污渍/湿度纹理绑定：model 加载建好两张网格后调用一次。
  // 纹理对象此后不变，内容更新走 VoxelGrid.flushTexture()。
  function bindGrids(dirtGrid, wetGrid) {
    sharedUniforms.uDirt3D.value = dirtGrid.texture;
    sharedUniforms.uWet3D.value = wetGrid.texture;
    const { min, size} = dirtGrid.bounds;
    sharedUniforms.uDirtMin.value.set(min.x, min.y, min.z);
    sharedUniforms.uDirtInvSize.value.set(1 / size.x, 1 / size.y, 1 / size.z);
  }

  // 工具作用点（绑定姿态本地坐标）与毛发受力方向（本地方向，已归一化）：
  // 喷水/吹风沿水流、气流方向，擦拭/抚摸沿拖动方向，作用点附近毛发
  // 顺该方向倒伏摆动。main 在 applyScrub/applyPet 里算好后传入，
  // fur 不自己做坐标换算（换算在 grid.js）。
  function setToolForce(hitLocal, pushDirLocal) {
    if (hitLocal) sharedUniforms.uHitLocal.value.copy(hitLocal);
    if (pushDirLocal) sharedUniforms.uPushDir.value.copy(pushDirLocal);
  }

  // 每帧更新标量 uniforms（main tick 里在 actions -> gaze 之后调用）。
  // 毛发飘动（flutter）只属于吹风机正在吹的时候：旧条件里带了
  // “|| state.done”，洗完进入抚摸模式后飘动量永远拉满——摸狗时毛发
  // 还像被吹风机吹一样波动，就是那个 bug。现在 flutterTarget 只认
  // 洗澡模式下第 3 步正按住吹风这一个条件（main 算好传入）。
  function update({ t, dt, wet, done, flutterTarget, pushTarget}) {
    sharedUniforms.uTime.value = t;
    // 毛发状态：湿了贴伏变短变深，干了重新蓬松
    wetSmooth += (wet - wetSmooth) * Math.min(1, dt * 5);
    sharedUniforms.uWet.value = wetSmooth;
    sharedUniforms.uFlutter.value += (flutterTarget - sharedUniforms.uFlutter.value) * Math.min(1, dt * 6);
    // 毛发受力强度：按住时升起、松手平滑回落；吹风的压伏弱于水流和毛巾，
    // 主要靠 flutter 的作用点加成表现飘动（pushTarget 由 main 按步算）
    sharedUniforms.uPushAmt.value += (pushTarget - sharedUniforms.uPushAmt.value) * Math.min(1, dt * 10);
    // 毛长曲线：干 0.042 只比全湿 0.028 略长，湿度上来后平滑贴伏变短
    sharedUniforms.uFurLen.value = furLengthForWet(wetSmooth) * (done? 1.12: 1);
  }

  /* ================= 毛发噪声贴图（壳层用） =================
     256×256 高对比毛束噪声（配合片元 vShellUv * 8.0 保持与 512×512 * 4.0 完全相同的毛束密度）：
     按 12 个亮度桶合批绘制 2600 根毛束，把原本 9000 次独立 stroke 缩减到 12 次合批绘制，
     首屏生成耗时从 ~80ms 降至 <4ms，同时画面毛束根根分明。 */
  function makeFurNoiseTexture() {
    const S = 256;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const x = c.getContext('2d');
    x.fillStyle = '#000'; x.fillRect(0, 0, S, S);
    x.lineCap = 'round';
    const BUCKETS = 12;
    const perBucket = 220;
    for (let b = 0; b < BUCKETS; b++) {
      const v = 142 + Math.round((b / (BUCKETS - 1)) * 113);
      x.strokeStyle = `rgb(${v},${v},${v})`;
      x.lineWidth = 1.45 + (b % 3) * 0.25;
      x.beginPath();
      for (let i = 0; i < perBucket; i++) {
        const cx = Math.random() * S, cy = Math.random() * S;
        const len = 5.5 + Math.random() * 6.0;
        const tilt = (Math.random() - 0.5) * 0.7;
        x.moveTo(cx, cy);
        x.lineTo(cx + Math.sin(tilt) * len, cy + Math.cos(tilt) * len);
      }
      x.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  function patchBaseFur(mat) {
    mat.customProgramCacheKey = () => 'beagle-fur-base-v2';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWet = sharedUniforms.uWet;
      shader.uniforms.uDirtColor = sharedUniforms.uDirtColor;
      shader.uniforms.uDirt3D = sharedUniforms.uDirt3D;
      shader.uniforms.uWet3D = sharedUniforms.uWet3D;
      shader.uniforms.uDirtMin = sharedUniforms.uDirtMin;
      shader.uniforms.uDirtInvSize = sharedUniforms.uDirtInvSize;
      shader.uniforms.uHeadZ = sharedUniforms.uHeadZ;
      shader.uniforms.uPaw0 = sharedUniforms.uPaw0;
      shader.uniforms.uPaw1 = sharedUniforms.uPaw1;
      shader.uniforms.uPaw2 = sharedUniforms.uPaw2;
      shader.uniforms.uPaw3 = sharedUniforms.uPaw3;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vLocalPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLocalPos = position;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vLocalPos;\nuniform float uWet;\nuniform vec3 uDirtColor;\nuniform highp sampler3D uDirt3D;\nuniform highp sampler3D uWet3D;\nuniform vec3 uDirtMin;\nuniform vec3 uDirtInvSize;\nuniform vec2 uHeadZ;\nuniform vec2 uPaw0;\nuniform vec2 uPaw1;\nuniform vec2 uPaw2;\nuniform vec2 uPaw3;')
        .replace('#include <map_fragment>', `#include <map_fragment>
          {
            // 脚底板周边毛色美化：中和原模型脚底发暗发黑的烘焙阴影，润色成温暖干净的浅奶棕色软毛，衬托粉色梅花肉垫
            float pawBaseD = min(
              min( length( vLocalPos.xz - uPaw0 ), length( vLocalPos.xz - uPaw1 ) ),
              min( length( vLocalPos.xz - uPaw2 ), length( vLocalPos.xz - uPaw3 ) )
            );
            float soleClean = ( 1.0 - smoothstep( -0.858, -0.812, vLocalPos.y ) ) * ( 1.0 - smoothstep( 0.058, 0.105, pawBaseD ) );
            vec3 warmPawTan = vec3( 0.72, 0.56, 0.43 );
            diffuseColor.rgb = mix( diffuseColor.rgb, warmPawTan, soleClean * 0.88 );
            // 脏污直接按 3D 网格采样（dirt.js 已保留眼周、鼻尖与脚底板干净），胸前与头部白毛上的深灰泥斑清晰可见
            float dirtA = texture2D( uDirt3D, ( vLocalPos - uDirtMin ) * uDirtInvSize ).r;
            dirtA = pow( dirtA, 0.68 ) * ( 1.0 - soleClean * 0.92 );
            diffuseColor.rgb = mix( diffuseColor.rgb, uDirtColor, dirtA * 0.94 );
            // 湿透态改柔和的清爽浅灰水润感（不再发黑），擦干/吹干后平滑恢复雪白蓬松
            float wetA = texture2D( uWet3D, ( vLocalPos - uDirtMin ) * uDirtInvSize ).r;
            diffuseColor.rgb *= mix( 1.0, 0.76, wetA * ( 1.0 - soleClean * 0.5 ) );
            diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.95, 0.97, 1.0 ), wetA * 0.45 );
          }`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          {
            // 脚底板轻补柔和暖光，中和原贴图 ORM 踩地黑 AO 阴影，侧躺露脚底板时清爽干净不发黑
            float pawEmitD = min(
              min( length( vLocalPos.xz - uPaw0 ), length( vLocalPos.xz - uPaw1 ) ),
              min( length( vLocalPos.xz - uPaw2 ), length( vLocalPos.xz - uPaw3 ) )
            );
            float soleLift = ( 1.0 - smoothstep( -0.858, -0.815, vLocalPos.y ) ) * ( 1.0 - smoothstep( 0.055, 0.102, pawEmitD ) );
            totalEmissiveRadiance += diffuseColor.rgb * ( 0.18 * soleLift );
          }`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
          {
            float wetR = texture2D( uWet3D, ( vLocalPos - uDirtMin ) * uDirtInvSize ).r;
            roughnessFactor = mix( roughnessFactor, 0.42, wetR * 0.65 );
          }`);
    };
  }

  function patchShell(mat, t, furTexture, noiseTexture) {
    // 14 层壳层共用同一份 GLSL 源码，只通过 uniform uShellT 区分层高，统一 cache key 让 GPU 只编译 1 次
    mat.customProgramCacheKey = () => 'beagle-fur-shell-v2';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uShellT = { value: t };
      shader.uniforms.uFurMap = { value: furTexture };
      shader.uniforms.uNoiseMap = { value: noiseTexture };
      shader.uniforms.uWet = sharedUniforms.uWet;
      shader.uniforms.uDirtColor = sharedUniforms.uDirtColor;
      shader.uniforms.uDirt3D = sharedUniforms.uDirt3D;
      shader.uniforms.uWet3D = sharedUniforms.uWet3D;
      shader.uniforms.uDirtMin = sharedUniforms.uDirtMin;
      shader.uniforms.uDirtInvSize = sharedUniforms.uDirtInvSize;
      shader.uniforms.uFurLen = sharedUniforms.uFurLen;
      shader.uniforms.uFlutter = sharedUniforms.uFlutter;
      shader.uniforms.uTime = sharedUniforms.uTime;
      shader.uniforms.uHitLocal = sharedUniforms.uHitLocal;
      shader.uniforms.uPushDir = sharedUniforms.uPushDir;
      shader.uniforms.uPushAmt = sharedUniforms.uPushAmt;
      shader.uniforms.uHeadZ = sharedUniforms.uHeadZ;
      shader.uniforms.uEyeA = sharedUniforms.uEyeA;
      shader.uniforms.uEyeB = sharedUniforms.uEyeB;
      shader.uniforms.uPaw0 = sharedUniforms.uPaw0;
      shader.uniforms.uPaw1 = sharedUniforms.uPaw1;
      shader.uniforms.uPaw2 = sharedUniforms.uPaw2;
      shader.uniforms.uPaw3 = sharedUniforms.uPaw3;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vLocalPos;\nvarying vec2 vShellUv;\nuniform float uShellT;\nuniform float uFurLen;\nuniform float uFlutter;\nuniform float uTime;\nuniform vec2 uHeadZ;\nuniform vec3 uHitLocal;\nuniform vec3 uPushDir;\nuniform float uPushAmt;\nuniform vec3 uEyeA;\nuniform vec3 uEyeB;\nuniform vec2 uPaw0;\nuniform vec2 uPaw1;\nuniform vec2 uPaw2;\nuniform vec2 uPaw3;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vLocalPos = position;
          vShellUv = uv;`)
        .replace('#include <skinning_vertex>', `#include <skinning_vertex>
          {
            // 壳层外扩必须在蒙皮之后做：begin_vertex 时 transformed 还是绑定姿态，
            // 在那里沿法线外扩会被 skinning 再转一次方向（腿抬起时毛会歪）。
            // 这里 transformed 已是当前姿态的本地坐标，objectNormal 也已蒙皮，
            // 沿它外扩才是正确的毛尖方向；vLocalPos 仍是绑定姿态坐标，
            // 脸部掩码和污渍采样用的都是它，和 CPU 端一致。
            // 脸部毛长约为身体的四成：有一点毛茸茸，但比身上短、五官仍清楚
            float furMask = mix( 0.42, 1.0, 1.0 - smoothstep( uHeadZ.x, uHeadZ.y, vLocalPos.z ) );
            // 眼睛周围一小圈完全不长毛：眼球半径 0.068，内圈 0.075 内长度归零，
            // 到 0.135 平滑恢复，避免绒毛糊住、挡住眼睛显得诡异
            float eyeDist = min( distance( vLocalPos, uEyeA ), distance( vLocalPos, uEyeB ) );
            float eyeMask = smoothstep( 0.075, 0.135, eyeDist );
            // 脚底板梅花肉垫无毛区：只压平四只脚底板正中肉垫区的壳层毛发，保留脚掌外圈一圈蓬松白毛包边
            float pawD = min(
              min( length( vLocalPos.xz - uPaw0 ), length( vLocalPos.xz - uPaw1 ) ),
              min( length( vLocalPos.xz - uPaw2 ), length( vLocalPos.xz - uPaw3 ) )
            );
            float soleZone = 1.0 - smoothstep( -0.858, -0.836, vLocalPos.y );
            float pawMask = mix( 1.0, smoothstep( 0.048, 0.072, pawD ), soleZone );
            // 嘴唇内缘无长毛掩码：上唇底面法线朝下，若不压短毛长，张嘴时壳层毛束会挂进嘴缝里挡住舌头
            float lipBox = ( 1.0 - smoothstep( 0.070, 0.105, abs( vLocalPos.x ) ) )
                         * smoothstep( 0.71, 0.75, vLocalPos.z )
                         * ( 1.0 - smoothstep( 0.875, 0.905, vLocalPos.z ) )
                         * ( 1.0 - smoothstep( 0.012, 0.036, abs( vLocalPos.y - 0.390 ) ) );
            furMask *= eyeMask * pawMask * ( 1.0 - 0.85 * lipBox );
            // 工具作用点附近：毛发被压伏（press）并顺受力方向倒伏（pushT），
            // 吹风时同处的飘动也更强（flutter 乘 hitFall 加成）
            float hitFall = exp( -pow( distance( vLocalPos, uHitLocal ) / 0.34, 2.0 ) );
            float flutter = sin( uTime * 34.0 + vLocalPos.x * 40.0 + vLocalPos.y * 30.0 ) * 0.006 * uFlutter * ( 1.0 + hitFall * 2.2 );
            float press = 1.0 - 0.5 * uPushAmt * hitFall;
            transformed += objectNormal * ( ( uShellT * uFurLen + flutter ) * furMask * press );
            vec3 pushT = uPushDir - objectNormal * dot( uPushDir, objectNormal );
            transformed += pushT * ( uPushAmt * hitFall * ( 0.008 + uShellT * 0.045 ) * furMask );
          }`);
      shader.uniforms.uEyeA = sharedUniforms.uEyeA;
      shader.uniforms.uEyeB = sharedUniforms.uEyeB;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vLocalPos;\nvarying vec2 vShellUv;\nuniform float uShellT;\nuniform float uWet;\nuniform highp sampler2D uFurMap;\nuniform highp sampler2D uNoiseMap;\nuniform vec3 uDirtColor;\nuniform highp sampler3D uDirt3D;\nuniform highp sampler3D uWet3D;\nuniform vec3 uDirtMin;\nuniform vec3 uDirtInvSize;\nuniform vec2 uHeadZ;\nuniform vec3 uEyeA;\nuniform vec3 uEyeB;\nuniform vec2 uPaw0;\nuniform vec2 uPaw1;\nuniform vec2 uPaw2;\nuniform vec2 uPaw3;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          {
            // 边缘绒光（fresnel rim）：轮廓处毛尖透光，湿透时仍留柔和亮边避免剪影发黑
            float wetRim = texture2D( uWet3D, ( vLocalPos - uDirtMin ) * uDirtInvSize ).r;
            vec3 rimViewDir = normalize( vViewPosition );
            float rimFres = pow( 1.0 - abs( dot( normalize( normal ), rimViewDir ) ), 3.0 );
            float rimAmt = rimFres * mix( 0.06, 0.5, uShellT ) * ( 1.0 - wetRim * 0.45 );
            totalEmissiveRadiance += diffuseColor.rgb * rimAmt;
          }`)
        .replace('#include <map_fragment>', `
          {
            // 眼周无毛区：壳层片元直接丢弃，和顶点 furMask 归零双保险，眼睛周围干干净净
            float eyeDistF = min( distance( vLocalPos, uEyeA ), distance( vLocalPos, uEyeB ) );
            if ( eyeDistF < 0.088 ) discard;
            // 脚底板梅花肉垫核心区清毛：躺下露出脚底板时粉色嫩肉干干净净、不被毛发盖住
            float pawDF = min(
              min( length( vLocalPos.xz - uPaw0 ), length( vLocalPos.xz - uPaw1 ) ),
              min( length( vLocalPos.xz - uPaw2 ), length( vLocalPos.xz - uPaw3 ) )
            );
            if ( vLocalPos.y < -0.858 && pawDF < 0.056 ) discard;
            float soleEdge = ( 1.0 - smoothstep( -0.856, -0.812, vLocalPos.y ) ) * ( 1.0 - smoothstep( 0.060, 0.105, pawDF ) );
            // 脸上也长毛（长度在顶点阶段已按 furMask 压短），不再整片 discard
            // 毛色取自模型 diffuse 贴图（mint 的毛色在贴图里，不在顶点色里）
            vec3 furCol = texture2D( uFurMap, vShellUv ).rgb;
            furCol = mix( furCol, vec3( 0.76, 0.60, 0.46 ), soleEdge * 0.85 );
            float strand = texture2D( uNoiseMap, vShellUv * 8.0 ).r;
            if ( strand < mix( 0.28, 0.80, uShellT ) ) discard;
            float dirtA = texture2D( uDirt3D, ( vLocalPos - uDirtMin ) * uDirtInvSize ).r;
            dirtA = pow( dirtA, 0.68 ) * ( 1.0 - soleEdge * 0.92 );
            diffuseColor.rgb = furCol * mix( 0.86, 1.08, uShellT );
            diffuseColor.rgb = mix( diffuseColor.rgb, uDirtColor, dirtA * 0.92 );
            // 湿透态改柔和浅灰，擦干半白，吹干后恢复干净雪白
            float wetA = texture2D( uWet3D, ( vLocalPos - uDirtMin ) * uDirtInvSize ).r;
            diffuseColor.rgb *= mix( 1.0, 0.78, wetA );
            diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.95, 0.97, 1.0 ), wetA * 0.42 );
          }`);
    };
  }

  return {
    sharedUniforms, bindGrids, setToolForce, update,
    makeFurNoiseTexture, patchBaseFur, patchShell, furLengthForWet,
    get wetSmooth() { return wetSmooth;},
  };
}

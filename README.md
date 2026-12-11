# 洗洗比格犬

一只可互动洗澡的 3D 比格犬小游戏：公园草坪上，用水管冲掉泥点、毛巾擦到半干、吹风机吹干，洗完拍一张宝丽来快照，之后可以继续摸摸小比格。碰脸会闭眼点头，碰右侧肚皮会配合侧躺露肚皮，目光会跟着镜头转头。

模型 "Beagle Dog" by mint.gg，CC0 1.0。Three.js r160 本地打包，无 CDN、无构建工具。

## 本地运行

ES Modules + importmap 不能用 `file://` 直接打开（模块 CORS 会被拦），需要任意静态服务器：

```bash
# 任选一种，在仓库根目录（index.html 所在目录）执行
npx serve .
python3 -m http.server 8000
```

然后打开终端输出的地址（如 `http://localhost:8000`）。GitHub Pages 等静态托管直接可用，入口就是根目录 `index.html`；所有资源引用（importmap、`style.css`、动态 import、`.glb` 模型）都是相对路径 `./assets/...`，没有斜杠开头的绝对路径，所以挂在 `username.github.io/仓库名/` 这样的子路径下也不会 404。

## 目录结构

```text
index.html              页面壳子：DOM + importmap + 动态 import 入口
README.md               本文件（根目录一份，供 GitHub 仓库首页渲染）
assets/
  style.css             全部 UI 样式（从 index.html 抽离）
  beagle.glb            比格模型（带骨骼，见下方名称表）
  vendor/               本地 Three.js r160（three.module.js + addons/）
  src/
    main.js             组装、状态机、步骤推进、命中业务分发、每帧 tick
    scene.js            渲染器/相机/双指视角/公园场景/自适应画质
    model.js            GLB 加载、蒙皮权重重写、眼球、动画播放器、Rest Pose 缓存
    fur.js              壳层毛发 shader、共享 uniforms
    grid.js             共用空间网格 VoxelGrid、绑定姿态坐标反算、分区判定
    dirt.js             污渍生成/擦除/清洁度
    wetness.js          湿度网格、擦干/吹干过关口径
    tools.js            水管/毛巾/吹风机模型、水柱、粒子
    input.js            统一 Pointer/Touch 输入与射线分发
    gaze.js             眨眼/闭眼弧线、碰脸反应、目光跟随（颈部枢纽）
    actions.js          碰肚皮躺下/起身、变速与重量层、动画 finished 收尾
    ui.js               DOM 界面、完成弹层、分享
    audio.js            叫声占位（无声，等真实音频接入，只改这一个文件）
  README.md             与根目录 README.md 内容相同的副本（Muse 空间只对外提供 assets/）；改说明时两份一起改
```

为什么模块在 `assets/src/` 而不是仓库根 `src/`：这个页面同时跑在 Muse 静态空间里，空间只对外提供 `index.html` 和 `assets/`。保持这个布局，空间、本地静态服务器、GitHub Pages 三处都不用改路径。

入口为什么是动态 `import('./assets/src/main.js')` 而不是 `<script type="module" src>`：Muse 私有渲染不接受本地 module script。模块内部全是标准静态 `import`，裸模块名 `three` / `three/addons/` 由 `index.html` 里的 importmap 指向 `assets/vendor/`。在普通静态托管下换成 module script 也能跑，但没必要。

## 模块依赖（无循环 import）

```text
main ──> scene, fur, dirt, wetness, tools, model, gaze, actions, input, ui, audio, grid
model ──> scene/fur/dirt/wetness（工厂注入）、grid（smoothstep）
gaze ──> grid, audio        actions ──> （只靠注入的 state/model）
input ──> grid              ui ──> wetness（ZONE_WET_DONE 常量）
dirt / wetness / fur ──> grid
scene / tools / audio ──> three（+ addons）
```

约定：

- 每个模块导出一个工厂 `createX(deps)`（或纯函数/常量），依赖由 `main.js` 注入，模块之间不互相 import 业务对象，避免循环依赖。
- `state`（玩法状态）只在 `main.js` 创建，注入给 gaze/actions/input/ui；数值语义归各自模块（如清洁度归 dirt、湿度归 wetness），main 只把返回值写回 `state`。
- 输入只在 `input.js` 监听指针事件；蒙皮射线检测全项目只有一个入口（`input.raycastDog`），`pointermove` 只置位、每帧至多检测一次。
- 坐标换算只在 `grid.js` 写一份（见下），dirt/wetness 不重复写。

## 每帧 tick 精确顺序（main.js `animate`）

骨骼更新管线是硬约束，顺序不能乱：

| # | 调用 | 做什么 |
|---|------|--------|
| 1 | `model.mixer.update(dt)` | 骨骼动画推进，得到本帧纯动画姿态 |
| 2 | `actions.update(t)` + `actions.applyPose(t, dt)` | 躺下变速、躺下计时、起身两阶段；叠加四肢/脚腕/脊椎/尾巴自然微弯（叠加前快照纯动画四元数） |
| 3 | `input.processPending()` | 至多一次蒙皮射线（针对弯曲后真实姿态命中），分发 `applyScrub`/`applyPet` |
| 4 | `gaze.update({now, dt, headLead})` | 眨眼推进；目光角与张嘴下颌角作为**绝对量**叠加到 Neck/Head/Jaw（叠加前快照纯动画四元数） |
| 4.5 | `wetness.evaporate(...)`（仅第 3 步） | 吹干阶段自然风干：即使不吹也按约 2 秒 1% 均匀衰减贴皮湿度体素 |
| 5 | 网格节流刷新（约 5Hz） | `dirt.refresh()`/`wetness.refresh()` 上传纹理、重算统计、查过关 |
| 6 | `tools.updateFrame(...)` + `updateWetDrips(...)` | 工具显隐、水管基座与抛物线水柱/落点轻水花、湿毛区域水珠滴落（擦干后结束） |
| 7 | `fur.update({t, dt, wet, done, flutterTarget, pushTarget})` | 写 shader 标量 uniforms（湿度平滑、飘动、压伏、毛长） |
| 8 | 环境/呼吸/重量层/粒子/`controls.update()` | 花粉云朵、dogGroup 呼吸与躺下重量偏移、粒子推进、视角阻尼 |
| 9 | `renderer.render` + `scene.adaptQuality(...)` | 渲染；自适应画质只收壳层/关阴影，永不降像素比 |
| 10 | `gaze.restorePose()` + `actions.restorePose()` | 逆序把 Jaw/Neck/Head 与四肢/脊椎还原成纯动画快照（防累积） |

第 4/10 步的快照-还原不能省：Three.js 的 PropertyMixer 只在动画值变化时才写回骨骼，Idle 里 Neck 旋转全程恒定，目光增量若留在骨骼上会逐帧累积，头从进场第一秒起越转越快成陀螺（2026-12-11 实测定位）。`actions -> gaze -> fur` 的相对顺序同理：actions 先定动画时间，gaze 再叠加目光，fur 最后写 shader 标量；风力/湿度/污渍数据都经 main 以参数传入，不跨模块直读。

## GLB 内部结构（assets/beagle.glb）

glTF 2.0，Khronos glTF Blender I/O v4.0.44 导出。1 个 scene、1 个 mesh、1 个材质、1 个 skin、26 根骨骼、6 个动画。

### Mesh / 材质 / 贴图

| 项 | 值 |
|----|----|
| Mesh | `Mesh_0`，1 个 primitive，12242 顶点，59328 索引（19776 三角形） |
| 顶点属性 | POSITION / NORMAL / TEXCOORD_0 / JOINTS_0 / WEIGHTS_0 |
| POSITION 包围盒 | min (-0.367, -0.877, -0.950)，max (0.366, 0.881, 0.945) |
| 材质 | `Material_0`（MeshStandardMaterial，毛色在 diffuse 贴图里，无顶点色） |
| 贴图 | `diffuse` / `normal` / `orm`，均为 JPEG |
| Skin | `BeagleArmature`，26 个 joint（顺序见下） |

绑定姿态本地坐标约定（网格、shader `vLocalPos`、分区判定共用）：头在 +Z 端（耳朵 z≈0.38~0.57、嘴筒 z≈0.76~0.95、眼 z≈0.69/y≈0.63），+X 是狗的右侧（右眼 x≈+0.12、左眼 x≈-0.13），腹底面 y≈-0.28~-0.38。加载时按包围盒归一化到高 1.55、脚踩 y=0，`dogGroup.rotation.y = 0.55`。

### 节点 / 骨骼层级

```text
BeagleArmature (node 27)
├─ Beagle (node 26, mesh=Mesh_0, skin=BeagleArmature)
└─ Root
   └─ Hips
      ├─ Spine
      │  └─ Chest
      │     ├─ Neck
      │     │  └─ Head
      │     │     ├─ Jaw
      │     │     ├─ Ear.L ─ EarTip.L
      │     │     └─ Ear.R ─ EarTip.R
      │     ├─ FrontThigh.L ─ FrontShin.L ─ FrontPaw.L
      │     └─ FrontThigh.R ─ FrontShin.R ─ FrontPaw.R
      ├─ Tail1 ─ Tail2 ─ Tail3
      ├─ RearThigh.L ─ RearShin.L ─ RearPaw.L
      └─ RearThigh.R ─ RearShin.R ─ RearPaw.R
```

Skin joint 顺序（JOINTS_0 下标即此序）：`Root, Hips, Spine, Chest, Neck, Head, Jaw, Ear.L, EarTip.L, Ear.R, EarTip.R, FrontThigh.L, FrontShin.L, FrontPaw.L, FrontThigh.R, FrontShin.R, FrontPaw.R, Tail1, Tail2, Tail3, RearThigh.L, RearShin.L, RearPaw.L, RearThigh.R, RearShin.R, RearPaw.R`。

`model.js` 加载后在播任何动画前缓存每根骨的 Rest Pose（`model.restPose`：骨名 → position/quaternion/scale 克隆），作为只读出厂姿态基准。

### 动画 clip

| Clip | 时长 | 用途 |
|------|------|------|
| Idle | 3s 循环 | 默认站立待机 |
| Walk | 1.33s 循环 | 已加载，本玩法不用 |
| Bark | 2s | 展示收尾 |
| HappyJump | 2s | 洗完开心跳 |
| SideLie | 3s | 侧躺露肚皮（0~0.55s 静止、0.55~2.15s 侧倒、2.25~3s 躺稳保持；起身靠倒放） |
| Sit | 3s | **不要播**：坐姿会让腿壳与身体壳在腹股沟处撑开裂缝 |

每个 clip 78 个 channel（26 骨 × translation/rotation/scale）。

### 蒙皮权重重写（model.js `remapHeadSkinWeights`）

原始权重两个毛病（离线逐顶点验过）：

1. 模型是 148 片没焊合的壳，同一位置的重合顶点有 1043 组权重不一致（头颈区 281 组，最大差 1.0：一份 100% Head、双生份 100% Chest），头一动双生顶点就分家，画面上像头被切开。
2. 后脑勺（z 0.28~0.45、y>0.45）顶点权重几乎全在 Chest/Spine 上，Head 单独转时只有约 12% 的后脑顶点跟着动，耳根/后脑/脸颊这些皮没绑在头颈链上。

加载后运行时重写 geometry 的 skinIndex/skinWeight（底毛与壳层共用同一 geometry，改一处全生效；绑定姿态不变，权重和恒为 1）：

1. **焊合（保留嘴唇开口不跨唇焊死）**：按位置（坐标 ×10000 取整为键）把重合顶点的完整权重表取平均，皮肤先成为一整块；但在嘴角前方（`z > 0.722`）识别上下唇独立 UV 壳，上唇与下颌各自内部焊合、绝不跨唇线焊死。
2. **头颈区重分配与上下颌权重分离提纯**：影响因子 `f = smoothstep(0.14, 0.52, pz) * smoothstep(0.02, 0.28, py)`；除耳朵外把头颈权重平滑重分配到 Neck→Head 链上；同时清零上唇及两侧上垂肉误混入的 `Jaw` 权重归入 `Head`（防止张嘴时上唇像封了一块布被扯变形），并将下颌壳从嘴角铰链（`z≈0.67~0.735`）平滑提纯到 100% `Jaw`。
3. **写回**：每顶点保留权重最大的 4 根骨骼并归一化。
4. **3D 封闭口腔 + 粉红小舌头 + 小犬齿（`buildOralInterior`）**：沿拆分出的唇缝边缘 1:1 复刻蒙皮顶点向内缝合深色上颚/下颚及咽喉暗幕（`SkinnedMesh`，不含毛发壳层），并在绑定姿态下向 `Jaw`/`Head` 挂载 3D 粉红微卷小舌头与上下小犬齿/门牙；闭嘴时完全内藏 0 穿模，叫声/拍照开心张嘴（`gaze.js` 驱动 `Jaw` 快照叠加）时自然露出真实口腔与舌头。
5. **侧躺/起身程序化肢体自然微弯（`actions.js` `applyPose`/`restorePose`）**：在 `SideLie` 变速之上按“快照 -> 叠加 -> 渲染后还原”叠加关节微弯——躺下时前肢先屈肘折腕、胸椎微扭先导；躺稳时上方前爪软折垂腕、上下前腿前后错开，上方后腿屈髋屈膝并微外展敞开肚皮，上耳垂落、尾巴悠闲慢摇且四肢随呼吸微动。

转头因此以颈部为枢纽（gaze.js 转角 Neck 0.55 / Head 0.45），整块头皮带牵扯一起转。诊断读数在 `window.__beagleDiag.skinRemap`（焊合组数、头颈区顶点数、后脑链平均权重，修复前约 0.05、修复后接近 1）。

眼球是独立网格（模型眼睛只是 diffuse 上画的黑点）：`model.js` 的 `EYES` 是实测表面中心/法线/UV，球半径 0.068、内沉 0.046，全黑亮面+高光点，`attach` 到 Head 骨下；贴图上画的旧眼睛先重绘成周围毛色。闭眼是动漫弧线（Torus 上半圈），不是眼睛消失。

## 污渍/湿度网格与 fur.js Shader 的数据传递格式

两张网格同规格、同包围盒，基类在 `grid.js` 的 `VoxelGrid`：

| 项 | 格式 |
|----|----|
| 分辨率 | 96×96×96（`GRID_RES`），索引 `idx = ix + 96*(iy + 96*iz)` |
| CPU 主数据 | `dataF: Float32Array(96^3)`，值域 0~1（污渍 1=最脏；湿度 1=湿透、0.48=半干、0=干爽） |
| GPU 镜像 | `dataB: Uint8Array(96^3)`，`dataF` 量化到 0~255 |
| 纹理 | `THREE.Data3DTexture(dataB, 96, 96, 96)`，`RedFormat` + `UnsignedByteType`，LinearFilter，ClampToEdge，`unpackAlignment=1` |
| 包围盒 | `bounds = {min, size}` 绑定姿态本地坐标；dirt 先按几何包围盒建，wetness 复用同一份 |
| 采样坐标 | `uvw = (vLocalPos - uDirtMin) * uDirtInvSize`，`vLocalPos` 是绑定姿态顶点位置 |
| 更新节奏 | 写入只置 `dirty`；main 节流约 5Hz 调 `refresh()` 整张上传（`needsUpdate`，约 0.88MB）+ CPU 重算统计 |

Uniform 契约（`fur.js` 的 `sharedUniforms`，所有毛发材质共享同一 `{value}` 引用；网格纹理经 `fur.bindGrids(dirt.grid, wetness.grid)` 只绑一次，纹理对象不变、内容靠 `needsUpdate` 刷新）：

| Uniform | 类型 | 含义 / 写入方 |
|---------|------|--------------|
| `uDirt3D` | sampler3D | 污渍网格，`.r` 0~1；bindGrids 绑定 |
| `uWet3D` | sampler3D | 湿度网格，`.r` 0~1；bindGrids 绑定 |
| `uDirtMin` / `uDirtInvSize` | vec3 | 网格包围盒 min 与 1/size；bindGrids 写入 |
| `uDirtColor` | vec3(color) | 泥色 0x452a13 |
| `uHeadZ` | vec2 | 脸部区间 (0.30, 0.58)，脸部短毛/不沾泥掩码 |
| `uEyeA` / `uEyeB` | vec3 | 左右眼中心（绑定姿态），眼周无毛掩码 |
| `uWet` | float | 全身平均湿度（平滑后）；`fur.update` 每帧写 |
| `uFurLen` | float | 当前毛长，干 0.042 / 全湿 0.028 曲线；`fur.update` 写 |
| `uFlutter` | float | 吹风飘动量 0~1；`fur.update` 写（只在吹风机真吹时升起） |
| `uPushAmt` | float | 工具压伏强度 0~1；`fur.update` 写 |
| `uTime` | float | 秒；`fur.update` 写 |
| `uHitLocal` | vec3 | 工具作用点（绑定姿态本地坐标）；`fur.setToolForce` 写 |
| `uPushDir` | vec3 | 毛发受力方向（绑定姿态本地方向）；`fur.setToolForce` 写 |
| `uShellT` / `uFurMap` / `uNoiseMap` | float / sampler2D | 每层壳层私有：层高 0~1、毛色贴图、毛束噪声贴图 |

命中点进网格前必须先反算到绑定姿态：射线命中的是蒙皮变形后表面，`grid.bindLocalFromHit(hit, dogMesh)` 用命中三角形的重心坐标把命中点插值回绑定姿态原始顶点。站姿躺姿同一套口径；跳过这步，躺下后肚子和腿上的泥就冲不掉（2026-12-11 实测根因）。

## 玩法口径（改数值前先看）

- 冲洗过关：清洁度 ≥0.88 且湿度 ≥0.45 且拖动量 ≥2.5（`main.js` 的 `GATE`）。清洁度封顶约 0.93（爪底等射线打不到处也有泥），门槛别再往上抬。水柱采用 GPU 二次贝塞尔缓和抛物线 + 表面多频微波动着色器，落点带轻量水花粒子；第 1/2 步被打湿（局部湿度 >0.54）的毛发区域会持续滴落细小水珠，毛巾擦到半干或擦干步结束即停止滴水。
- 擦干/吹干逐块清除湿度：毛巾只能擦到半干 0.48，吹风机吹到 0；进入第 3 步吹干后自带自然风干（玩家不操作也会按约 2 秒 1% 进度均匀风干）。过关 = 全身平均湿度 ≤ 变绿线（擦干 0.62 / 吹干 0.16）且至少 3 个面各自达标；进度与过关同一套算法（`wetness.stepFrac`），达标即 100%，不要再加隐藏线（四面全绿卡 95% 的教训）。
- 场景防遮挡与加载优化：比格整体前移到 `DOG_Z = 1.8`，所有树木/长椅/路灯外移至相机最大环绕半径（6.2）之外，360° 转视角到狗背后绝不会被树挡住；首屏通过 `preload`/`modulepreload` 并行预取、压缩版 `three.module.js`、GLB 法线/ORM 贴图瘦身、贴皮表面体素掩码（`grid.buildSurfaceMask`，省掉 92% 空白体素噪声计算）以及眼周局部像素回读大幅提速。
- 躺下只认右侧肚皮（`grid.isBellyLocal`，x>0.03 的腹底右半），洗左侧身体不触发；躺下约 12~16 秒后自己起身。
- 单指操作、双指视角；三指系统截图手势会吞抬手事件，`input.js` 有多重触摸状态复位（主指针僵尸检测、blur/pagehide/visibilitychange、touchcancel、lostpointercapture），改输入时别删。
- 叫声无声无字无气泡，`audio.js` 的 `playBark` 是占位。

## 诊断钩子

`window.__beagle`（状态、reactFace/reactBelly、completeGame、动画跳转）和 `window.__beagleDiag`（壳层数、网格分辨率、门槛、分区湿度、目光状态、蒙皮修复读数、Rest Pose 骨名表等）供自动化检查读状态，改模块时保持字段名不变。

## 手机实测清单

构建检查只能看静止初始帧，以下必须真机确认：进场头不转圈、左右转视角整颗头跟随（耳朵后脑不掉队）、双指视角手感、右侧肚皮触发范围、躺下/起身顺滑度、躺姿冲肚子腿去泥、躺姿冲脸抬头、抚摸时毛发不飘、三指截图后能继续操作、四面吹干能进完成展示、快照构图。

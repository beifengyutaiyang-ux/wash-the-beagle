# 比格犬 3D 角色独立资产包（`beagle-asset`）

本目录完整归档了「洗洗比格犬」项目中的**比格犬 3D 角色模型、骨架与蒙皮修复、壳层毛发（Shell Fur）、3D 眼球/闭眼弧线、3D 口腔/舌头/犬齿与张嘴动作、脚底梅花粉色肉垫、蒲扇大耳物理、尾巴动态、侧躺/三段式起身动画，以及真实比格犬叫声与仰天长啸音频**。

今后在任何新的 Three.js 项目中复用这只比格犬时，直接复制本文件夹即可，无需去主业务代码里翻找拆解。

---

## 1. 目录结构

```text
beagle-asset/
├── README.md                  # 本说明文档（骨骼绑定表、轴向约定、附件与接入指南）
├── model/
│   └── beagle.glb             # 原始 3D 模型（12,242 顶点 / 26 根骨骼 / 6 个内置动画 / 3 张 PBR 贴图）
├── scripts/
│   ├── model.js               # 角色加载与装配主入口（编排骨架修复、外挂附件、壳层毛发与动画播放器）
│   ├── model-rig.js           # 骨架枢轴重定位（耳根/尾根）+ 蒙皮权重修复（焊合/头颈/上下唇/大耳/尾根）
│   ├── model-parts.js         # 3D 附件构建（真眼球、闭眼弧线、旧眼重绘、3D 口腔/舌头/小犬齿、梅花粉色肉垫）
│   ├── fur.js                 # 壳层毛发（Shell Fur）着色器、风吹飘动/倒伏、眼周/唇缘/脚底清毛与脚底毛色美化
│   ├── gaze.js                # 眨眼、颈部枢纽世界空间目光跟随、张嘴（Jaw）叫声与仰天长啸动作
│   ├── dynamics.js            # 蒲扇大耳二阶弹簧物理 + 尾巴状态机（尾根自然下垂慢摇 / 开心上扬 / 躺姿让权）
│   ├── actions.js             # 两阶段自然侧躺（LieSide）+ 三段式发力起身（StandUp）+ LIE_ANIM_CONFIG 参数表
│   └── grid.js                # 绑定姿态坐标系约定、VoxelGrid、蒙皮射线反算 bindLocalFromHit 与工具函数
└── audio/
    ├── bark_b.mp3             # 真实比格犬叫声 B（户外撒娇上扬，Freesound Beagle_Boy_Bark by n_audioman, CC BY 3.0）
    ├── bark_c.mp3             # 真实比格犬幼犬叫声 C（可切片轮播，Freesound by Jace, CC0）
    ├── bark_d.mp3             # 真实比格犬叫声 D（户外圆润温厚，n_audioman, CC BY 3.0）
    ├── bark_e.mp3             # 真实比格犬叫声 E（近麦清脆，n_audioman, CC BY 3.0）
    └── beagle_howl.mp3        # 真实比格犬仰天长啸原声（截取后半段约 2.05s 浑厚“嗷呜呜~”，Jace, CC0）
```

> 注：如果在新项目里只用 `gaze.js` 而不接入音频，可以把 `gaze.js` 顶部的 `import { playBark } from './audio.js'` 改为回调或空函数。

---

## 2. 模型本体规格与坐标系约定

- **网格**：1 个 `SkinnedMesh`（`Beagle`），共 `12,242` 个顶点、148 片 UV 壳（加载时经 `model-rig.js` 自动按位置焊合，防转头裂皮）。
- **绑定姿态局部包围盒**：
  - `X ∈ [-0.367, +0.366]`（左右宽；**注意 `+X` 为狗的左肩/左耳 `EarL`，从正面看狗时在画面右侧**）
  - `Y ∈ [-0.8773, +0.8810]`（`-0.8773` 为四只脚底贴地平面，`+0.8810` 为高举尾尖）
  - `Z ∈ [-0.950, +0.945]`（**`+Z` 朝向前方鼻头**，`-Z` 朝向后方尾巴）
- **贴图（内嵌在 `beagle.glb` 中）**：
  - `diffuse`（2048×2048 JPEG）：底毛颜色贴图（加载时由 `repaintPaintedEyes` 擦除原本画在贴图上的黑点假眼）。
  - `normal`（1024×1024 JPEG）：法线贴图。
  - `orm`（JPEG）：AO / Roughness / Metallic 通道贴图（脚底板自带较深踩地 AO，已在 `fur.js` 中补柔光并润色为浅奶棕）。
- **内置动画 Clip（共 6 个，各 78 条轨道）**：
  - `Idle`（循环站立待机）、`Walk`（循环行走）、`Bark`（叫声）、`HappyJump`（开心跳跃）、`SideLie`（原始侧躺）、`Sit`（坐姿，未启用）。
  - **注意**：`model.js` 在 `setupAnimations` 中自动过滤掉了 `Tail1/2/3` 和 `EarL/TipL/R/TipR` 的 `.position` 轨道，防止原动画把重定位后的尾根与耳根枢轴拉回旧位置。

---

## 3. 完整 26 根骨骼绑定表

> **⚠️ 最重要坑点**：`beagle.glb` 内部左右对称骨骼名带点号（如 `Ear.L`、`FrontPaw.R`），但 Three.js `GLTFLoader` 会通过 `PropertyBinding.sanitizeNodeName` **自动剥离所有 `.`**。运行时在 `skeleton.bones`、`model.bones` 与 `model.restPose` 中**必须使用去点号名称**（下表「运行时骨名」列）。

### 3.1 骨骼层级树

```text
BeagleArmature
└── Root (0)
    └── Hips (1)
        ├── Spine (2)
        │   └── Chest (3)
        │       ├── Neck (4)
        │       │   └── Head (5)
        │       │       ├── Jaw (6)                 ← 下巴、3D 下口腔底托、粉色小舌头、下排小犬齿
        │       │       ├── EarL (7) → EarTipL (8)  ← 左侧大蒲扇耳朵（+X 侧）
        │       │       ├── EarR (9) → EarTipR (10) ← 右侧大蒲扇耳朵（-X 侧）
        │       │       └── [挂件] 真3D眼球 + 闭眼弧线 + 上排小虎牙 + 3D 上颚顶棚
        │       ├── FrontThighL (11) → FrontShinL (12) → FrontPawL (13) ← [+X 前脚 + 梅花粉色肉垫]
        │       └── FrontThighR (14) → FrontShinR (15) → FrontPawR (16) ← [-X 前脚 + 梅花粉色肉垫]
        ├── Tail1 (17) → Tail2 (18) → Tail3 (19)    ← 整条尾巴（已重定位到真正尾根）
        ├── RearThighL (20) → RearShinL (21) → RearPawL (22) ← [+X 后脚 + 梅花粉色肉垫]
        └── RearThighR (23) → RearShinR (24) → RearPawR (25) ← [-X 后脚 + 梅花粉色肉垫]
```

### 3.2 逐骨骼绑定部位、坐标与旋转轴明细

| 索引 | GLB 原名 | 运行时骨名 | 父骨骼 | 原始世界坐标 `(X, Y, Z)` | 运行时重定位坐标 | 绑定部位与挂载的外挂物体 | 关键控制与旋转轴说明 |
|---:|---|---|---|---|---|---|---|
| 0 | `Root` | `Root` | `BeagleArmature` | `(0.000, -0.100, 0.000)` | 不变 | 全身根位移与整体翻滚控制 | `position.y` 降落/撑起（趴下约 `-0.40`）；`rotation.z` 侧翻（`+85°` 往 `-X` 侧躺） |
| 1 | `Hips` | `Hips` | `Root` | `(0.000, 0.050, -0.450)` | 不变 | 臀部、骨盆、后腰及尾根过渡区 | 局部 `+Y` 朝前(`+Z`)；`rx` 俯仰（负值抬前躯），`rz` 侧倾 |
| 2 | `Spine` | `Spine` | `Hips` | `(0.000, 0.120, -0.100)` | 不变 | 腰部与中段躯干 | `ry` 轴向脊柱扭转（侧翻/起身前胸领先波浪感） |
| 3 | `Chest` | `Chest` | `Spine` | `(0.000, 0.200, 0.250)` | 不变 | 胸腔、肩背与前胸白毛 | 同 `Spine`，带动颈部与双前肢 |
| 4 | `Neck` | `Neck` | `Chest` | `(0.000, 0.240, 0.450)` | 不变 | 颈部与后脑过渡皮（经 `model-rig.js` 重映射） | 转头主枢纽，承担 **55%** 世界空间目光跟随与仰天长啸仰头 |
| 5 | `Head` | `Head` | `Neck` | `(0.000, 0.320, 0.620)` | 不变 | 头骨、上唇、鼻头、双颊；**挂件**：真 3D 眼球、闭眼弧线、上排虎牙、3D 上颚 | 承担 **45%** 目光跟随 + 碰脸点头/抬头 + 仰天长啸；上唇已清零 `Jaw` 权重防张嘴拉丝 |
| 6 | `Jaw` | `Jaw` | `Head` | `(0.000, 0.220, 0.620)` | 不变 | 下颌、下唇与下巴；**挂件**：3D 粉色小舌头、下排小犬齿/门牙、3D 下颚底托 | **局部 `+X` 正角旋转 = 张嘴**（`0` 闭嘴 ~ `0.48 rad` 大张嘴；`restAngle ≈ 0.2496`） |
| 7 | `Ear.L` | `EarL` | `Head` | `(0.100, 0.620, 0.600)` | `(0.175, 0.635, 0.515)` | 左侧（`+X`）大蒲扇耳上半片（经三维拓扑 BFS 完整重绑，含原误刷给 Neck 的后半片） | **`-rz` 向外向上如蒲扇掀开**，`+rx` 向后掠动；眼窝 `<0.135` 零权重防扯眼皮 |
| 8 | `EarTip.L` | `EarTipL` | `EarL` | `(0.190, 0.380, 0.620)` | `(0.265, 0.425, 0.515)` | 左侧（`+X`）大蒲扇耳下半片与软耳尖 | 同 `EarL` 轴向，用更软滞后弹簧呈现蒲扇波浪翻飞 |
| 9 | `Ear.R` | `EarR` | `Head` | `(-0.100, 0.620, 0.600)` | `(-0.175, 0.635, 0.515)` | 右侧（`-X`）大蒲扇耳上半片（与 `EarL` 镜像对称） | **`+rz` 向外向上如蒲扇掀开**，`+rx` 向后掠动 |
| 10 | `EarTip.R` | `EarTipR` | `EarR` | `(-0.190, 0.380, 0.620)` | `(-0.265, 0.425, 0.515)` | 右侧（`-X`）大蒲扇耳下半片与软耳尖 | 同 `EarR` 轴向 |
| 11 | `FrontThigh.L` | `FrontThighL` | `Chest` | `(0.220, 0.150, 0.350)` | 不变 | 左前大腿（`+X` 侧） | `-rx` 前伸抬腿，`+rx` 后收；`+rz` 侧卧时受重力自然微垂 |
| 12 | `FrontShin.L` | `FrontShinL` | `FrontThighL` | `(0.250, -0.300, 0.250)` | 不变 | 左前小腿/肘关节（`+X` 侧） | `+rx` 屈肘弯折（注意 restPose 自带 `-14.3°` 微反曲，做弯曲时需补偿） |
| 13 | `FrontPaw.L` | `FrontPawL` | `FrontShinL` | `(0.230, -0.620, 0.260)` | 不变 | 左前脚掌（底面顶点 100% 刚性绑定）；**挂件**：`PawPads_FrontPawL` 梅花粉色肉垫 | `+rx` 屈腕垂爪；脚底心 `(0.240, -0.874, 0.352)` |
| 14 | `FrontThigh.R` | `FrontThighR` | `Chest` | `(-0.220, 0.150, 0.350)` | 不变 | 右前大腿（`-X` 侧） | 轴向同 `FrontThighL`，`rz` 方向镜像 |
| 15 | `FrontShin.R` | `FrontShinR` | `FrontThighR` | `(-0.250, -0.300, 0.250)` | 不变 | 右前小腿/肘关节（`-X` 侧） | 轴向同 `FrontShinL` |
| 16 | `FrontPaw.R` | `FrontPawR` | `FrontShinR` | `(-0.230, -0.620, 0.260)` | 不变 | 右前脚掌（底面 100% 绑定）；**挂件**：`PawPads_FrontPawR` 梅花粉色肉垫 | 脚底心 `(-0.242, -0.874, 0.348)` |
| 17 | `Tail1` | `Tail1` | `Hips` | `(0.000, 0.500, -0.930)` | `(0.000, 0.290, -0.840)` | 尾根段（`Y ∈ [0.23, 0.52]`，已从半腰移至真正尾根防折断） | restPose 朝上微前倾；**`-rx` 从尾根自然向后下垂**（常态 `-1.64`，开心 `-0.18`）；`rz` 左右摇尾 |
| 18 | `Tail2` | `Tail2` | `Tail1` | `(0.000, 0.680, -0.880)` | `(0.000, 0.450, -0.880)` | 尾巴中段（`Y ∈ [0.38, 0.74]`） | `-rx` 延续下垂弧度（常态 `-0.74`，开心 `+0.06`）；`rz` 滞后摇摆 |
| 19 | `Tail3` | `Tail3` | `Tail2` | `(0.000, 0.800, -0.830)` | `(0.000, 0.660, -0.860)` | 尾巴末段与白尾尖（`Y ∈ [0.59, 0.90]`） | `-rx` 微垂/舒展（常态 `-0.08`，开心 `+0.10`）；`rz` 最大幅度柔顺摆尾 |
| 20 | `RearThigh.L` | `RearThighL` | `Hips` | `(0.210, 0.120, -0.680)` | 不变 | 左后大腿（`+X` 侧） | `-rx` 前收折叠，`+rx` 向后蹬伸 |
| 21 | `RearShin.L` | `RearShinL` | `RearThighL` | `(0.240, -0.350, -0.720)` | 不变 | 左后小腿/膝关节（`+X` 侧） | `+rx` 屈膝折叠 |
| 22 | `RearPaw.L` | `RearPawL` | `RearShinL` | `(0.230, -0.700, -0.800)` | 不变 | 左后脚掌（底面 100% 绑定）；**挂件**：`PawPads_RearPawL` 梅花粉色肉垫 | 脚底心 `(0.233, -0.874, -0.786)` |
| 23 | `RearThigh.R` | `RearThighR` | `Hips` | `(-0.210, 0.120, -0.680)` | 不变 | 右后大腿（`-X` 侧） | 轴向同 `RearThighL`，`rz` 方向镜像 |
| 24 | `RearShin.R` | `RearShinR` | `RearThighR` | `(-0.240, -0.350, -0.720)` | 不变 | 右后小腿/膝关节（`-X` 侧） | 轴向同 `RearShinL` |
| 25 | `RearPaw.R` | `RearPawR` | `RearShinR` | `(-0.230, -0.700, -0.800)` | 不变 | 右后脚掌（底面 100% 绑定）；**挂件**：`PawPads_RearPawR` 梅花粉色肉垫 | 脚底心 `(-0.231, -0.874, -0.787)` |

---

## 4. 外挂系统与特效说明

### 4.1 眼球与闭眼弧线（`model-parts.js` + `gaze.js`）
- 加载时先调用 `repaintPaintedEyes` 擦除原始贴图上的黑点假眼；
- 生成两颗带清漆反光和高光白点的真 3D 眼球及动漫 `∩` 形闭眼弧线，经 `headBone.attach(...)` 绑定到 `Head`；
- 闭眼时压扁眼球、隐藏高光并淡入闭眼弧线（支持常态随机眨眼、碰脸闭眼、开心眯眼）。

### 4.2 3D 封闭口腔、舌头、犬齿与张嘴/仰天长啸（`model-parts.js` + `model-rig.js` + `gaze.js`）
- `classifyLowerJawVertices` 沿嘴唇 UV 接缝将上下唇彻底分离，焊合时保留唇缝不跨唇焊死，并把上唇的误刷 `Jaw` 权重归还给 `Head`；
- `buildOralInterior` 沿唇缝构建蒙皮封闭口腔内壁，并将 3D 粉色微卷小舌头与下排小犬齿 `attach` 到 `Jaw`、上排小虎牙 `attach` 到 `Head`；
- 动作接口：
  - `gaze.triggerBark(now, count, peak)`：驱动 `Jaw` 快张慢合（露出粉舌头）+ 头部轻微扬起；
  - `gaze.triggerHowl(now, dur)`：驱动比格犬绕狗身自身水平轴高昂头颈约 `38°` 仰望蓝天 + 持续圆润“嗷呜”张嘴微颤。

### 4.3 四只脚底板梅花粉色嫩肉垫（`model-parts.js` + `fur.js`）
- 四只脚掌底面均 100% 刚性绑定在各自 `Paw` 骨骼上，每只脚底挂载 1 颗三叶倒心形主掌心垫 + 4 颗扇形圆润小趾垫 + 暖奶杏底衬，使用程序化樱花粉渐变 + 细密微颗粒凹凸物理材质；
- `fur.js` 在脚底核心区清理壳层毛发（保留四周蓬松毛包边），并将原模型发暗的脚底毛色美化为浅奶棕色。

### 4.4 壳层毛发 Shell Fur（`fur.js`）
- 通过与底毛共享同一份蒙皮几何与骨架、沿蒙皮后 `objectNormal` 外扩 12~14 层半透明噪声毛束实现（统一 `customProgramCacheKey` 让 GPU 只编译 1 份着色器程序）；
- 内置特性：脸部短毛、眼周/嘴唇内缘/脚底肉垫清毛、边缘绒光（Fresnel rim）、吹风飘动（`uFlutter`）、局部受力倒伏（`uHitLocal`/`uPushDir`/`uPushAmt`）、以及可选的 3D 污渍与湿度体素纹理采样（若新项目不需要脏污/湿度，把 `uDirt3D`/`uWet3D` 绑定全 0 的 1×1×1 纹理即可）。

### 4.5 大耳朵物理、尾巴状态机与侧躺起身（`dynamics.js` + `actions.js`）
- `dynamics.js`：左右大蒲扇耳独立二阶弹簧（支持水流/吹风/抚摸外部激励 + 平时柔和呼吸微扇 + 转头甩耳惯性）；尾巴常态从真正尾根自然下垂慢摇，调用 `triggerHappyTail(now)` 高举欢快摇摆约 3.2 秒后柔顺垂回，侧躺时自动让权不冲突。
- `actions.js`：顶部 `LIE_ANIM_CONFIG` 集中暴露全部时长与弯曲角参数，支持两阶段自然侧躺（`reactBelly(now)`）与三段式发力起身（`startGetUp()`）。

---

## 5. 复用接入关键约束（每帧骨骼管线顺序）

为了避免 Three.js `AnimationMixer` 在恒定关键帧区间不写回骨骼导致的**逐帧叠加累积（如头成陀螺转圈）**，所有程序化骨骼叠加模块均采用「**先快照 → 叠加本帧绝对量 → 渲染 → 严格逆序还原**」机制：

```js
// 每帧 animate() 严格顺序：
model.mixer.update(dt);                          // 1. 推进纯动画姿态
actions.update(t);
actions.applyPose(t, dt);                        // 2. 侧躺/起身姿态叠加（快照）
gaze.update({ now: t, dt, headLead: actions.headLead(t) }); // 3. 目光/眨眼/张嘴/长啸（快照）
dynamics.update({ now: t, dt, poseBlend: actions.poseBlend, lookYaw: gaze.eyeCtl.lookYaw }); // 4. 耳/尾物理（快照）
fur.update({ t, dt, wet: 0, done: true, flutterTarget: 0, pushTarget: 0 }); // 5. 更新毛发 uniforms

renderer.render(scene, camera);                  // 6. 渲染本帧

// 7. 必须严格按 LIFO 逆序还原，确保下一帧从干净的动画姿态出发：
dynamics.restorePose();
gaze.restorePose();
actions.restorePose();
```

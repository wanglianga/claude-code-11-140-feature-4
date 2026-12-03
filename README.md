# 体素隧道工坊 · Voxel Tunnel Studio

一个**纯浏览器运行**的积木体素造型应用：React 承载操作界面，TypeScript 实现体积数据与编辑算法，原生 WebGL 绘制三维外露面，Canvas 绘制逐层真实剖面，工程存入浏览器 IndexedDB，可导出/导入带完整语义的 JSON。不依赖任何外部建模服务或后端。

作者可以在 32 / 64 / 128 边长的整数格工作域里旋转视角、点面增删单格、拖框填充、挖盒、使用球形笔刷、选材换色、连续撤销重做，并通过 X/Y/Z 逐层截面检查内部（贯通孔、封闭腔、不同色接面都真实可见）。

应用还内置一个**明确标为虚构构建规则的教学逐层支撑构建器**：在不宣称任何真实 3D 打印工艺认证的前提下，帮作者找出悬空部位需要的临时支撑、在给定预算内生成可逐层承托且可拆的支撑方案，并以独立重读复验保证结论可核查。

---

## 1. 快速开始

环境要求：Node.js 22（本仓库在 Node `v22.14.0` 验证）、npm 10。

```bash
# 安装依赖（如网络受限可使用镜像）
npm install --registry=https://registry.npmmirror.com

# 本地开发（Vite dev server，默认 http://localhost:5173）
npm run dev

# 生产构建（先 tsc 严格类型检查，再 vite build，产物在 dist/）
npm run build

# 以生产产物启动静态服务（http://localhost:8080）
npm run preview
```

> 本工作区的 npm 默认缓存目录有权限问题时，可加 `--cache /tmp/npm-cache`。

### 一键 Docker / Compose

仓库附带 `Dockerfile`（多阶段：`node:22-alpine` 构建 + 运行 `vite preview`）与 `docker-compose.yml`：

```bash
docker compose up --build
# 浏览器打开 http://localhost:8080
```

或直接：

```bash
docker build -t voxel-tunnel-studio .
docker run --rm -p 8080:8080 voxel-tunnel-studio
```

容器内应用是纯静态前端，工程数据保存在**使用者浏览器的 IndexedDB** 中，容器不需要数据库或卷。

### 测试账号

本应用是**无登录、无后端的本地前端**，没有测试账号，也不需要任何账号/密钥：打开页面即用，内置「隧道示范 · 128」工程；所有工程数据只存在当前浏览器的 IndexedDB 与用户主动导出的 JSON 文件中。

---

## 2. 功能与操作

| 能力 | 说明 |
| --- | --- |
| 工作域 | 边长 S ∈ {32, 64, 128}；整数格坐标 `x,y,z ∈ [-S/2, S/2)`（半开）；格 `(x,y,z)` 表示单位立方体 `[x,x+1)×[y,y+1)×[z,z+1)`，格心为 `(x+0.5,y+0.5,z+0.5)` |
| 视角 | 「旋转视角」工具左键拖动；任何工具下**右键拖动 / Shift+左键 / 中键**旋转；滚轮缩放；相机为轨道球模型，射线由相机逆投影构造 |
| 点面增删 | 相机射线经 DDA 找到**第一个实体格的进入面**：删除命中格；增格写入该面的**外邻格**。射线同刻跨多面（棱/角）时按 **X > Y > Z** 优先级确定显示面，且所有共时轴一起步进以进入真实角后格 |
| 起点在实体中 | 射线原点位于实体内时返回 `originInside`，界面提示「先离开实体」，不会用负距离命中背后的格 |
| 越界保护 | 外邻格/笔刷候选超出工作域一律不写入并计入 `outOfDomain`；射线从远处穿过域外空格仍能正确进入域内 |
| 拖框填充 / 挖盒 | 在实体格上按下并拖到目标格，按**半开整数范围** `[lo, hi)` 写入（端点格含、远界不含）；松开为一笔原子编辑；框预览实时显示真实整数范围 |
| 球形笔刷 | 格心到给定中心距离 `≤ radius` 的格纳入（`r²` 判定，含 `1e-12` 容差），与屏幕像素无关；拖动的多个 dab 合并为一次撤销 |
| 材料 | 12 种默认不透明 RGB 材料（id 1..12，id 0 为空），可新增自定义颜色材料；「材料涂色」对已有格换色 |
| 原子历史 | 每次点击/整次拖划/每个基准阶段 = 一条 HistoryEntry，保存逐格 `{key, from, to}` diff、增/删/变色计数与编辑前后选中坐标；撤销恢复全部材料与选中坐标，重做沿同一版本前进；撤销后新编辑清空重做分支 |
| 截面 | 右侧面板 X/Y/Z 三个轴、整数层滑块（含 ± 按钮），Canvas 以 S×S 真实材料栅格放大绘制（最近邻），悬停显示坐标与材料，点击定位选中坐标；**切面只是观察，绝不修改源体积** |
| 3D 切面指示 | 可开关在 WebGL 视图中显示当前剖面层的半透明平面与边框 |
| 持久化 | 编辑后 450ms 防抖自动保存到 IndexedDB（`voxel-tunnel-studio-db` / `projects` store），页面隐藏时立即 flush；顶栏可手动保存、打开工程库（打开/删除）、导出 JSON、导入 JSON |
| 严格导入 | 导入时全量校验：format/version、S∈{32,64,128} 与坐标原点、材料表（id 唯一、RGB 合法）、八叉树结构（根覆盖全域、内部节点恰 8 子、单位格不可再分）、叶子材料必须在材料表中、**逐格 FNV-1a 校验和**；任一失败抛出带路径的错误且当前工程不被替换（不半导入） |
| 性能基准 | 顶栏「示例 / 基准 → 128 性能基准」：新建 S=128 工程，依次执行 空域→64³ 实心盒→24³ 中心封闭腔→12 次反复补删 `(0,0,0)`→穿过 +X 域边界的 8-dab 球笔拖划→穿过盒面 x=−32 的球笔，并测量真实节点/拆并/笔刷访问/几何构建/截面/射线探测代价，弹窗给出完整报告并可复制；每个阶段都是可撤销历史步骤 |

快捷键：`V` 视角，`1..7` 对应七个编辑工具；`Ctrl/Cmd+Z` 撤销，`Ctrl/Cmd+Shift+Z` 或 `Ctrl+Y` 重做。

---

## 2.5 虚构构建规则 · 教学逐层支撑构建器

> **边界声明**：本功能实现的是一套**明确虚构的构建规则**（数据与导出清单均带 `fictional-build-rules-v1` 标识和「非真实 3D 打印工艺认证」声明），仅用于教学演示悬空部位的临时支撑设计与可拆性检查，**不宣称、不暗示任何真实打印工艺认证或物理可行性**。所有结论只在下列整数格规则下成立。

### 规则（权威定义）

| 编号 | 规则 |
| --- | --- |
| R1 平台 | 作者给定整数平台高度 `z0`；模型不得有任何格 `z < z0`，否则方案非法并定位违规格。 |
| R2 天然承托 | 位于 `z = z0` 层的格（模型或支撑）由平台天然承托。 |
| R3 逐层承托 | `z > z0` 的每个模型格/支撑格，必须在 **`z-1` 层**存在一个非空格（模型或支撑），其水平坐标与它相同或仅沿 X/Y **单轴**移一格，即 `|dx|+|dy| ≤ 1`。只降一层，**不允许跨两层，也不允许斜跨两轴**（正下层是十字 5 候选，不是 9 邻域）。 |
| R4 支撑放置 | 支撑只能放原空格、位于工作域内且 `z ≥ z0`；所有支撑链最终落到平台；源模型任何格都不得删除或被占用。 |
| R5 预算 | 支撑格总数不得超过作者给定的最大格数。允许非最优方案，但**不允许只支撑部分模型就标合格**；预算内未找到时保留失败原因与搜索覆盖（处理层数、候选评估数、需求闭合数、迭代数、已放部分支撑），**只说“未找到”，不谎称已证明不存在**。 |
| R6 可拆性 | 模型格不可穿越，空气格与拟建支撑位置视为可移除空间。每个支撑格须能仅沿六邻、经可移除空间到达工作域边界；`z0` 下方是平台、不是出口。封在模型内部到不了边界的支撑判为不可拆，含该格的方案必须排除。 |

### 功能与状态

- **三种独立状态**：支撑设计（参数与方案）、层序验证（独立 `validatePlan` 全规则复验）、实际分层预览（俯视 XY Canvas 分色）。
- **生成策略**：`shared`（低层贪心共用，省格）与 `direct`（各自直柱）；入口 `planSupportWithFallback` 优先选定策略，失败再尝试另一策略。
- **作者交互**：拖分层预览层高（另设「仅当前层」开关，关闭时 3D 显示完整支撑结构）；在 3D 视图或预览 Canvas 点某个悬空格，逐层显示它落到平台的承托路径（中断时定位缺失层）；可单独隐藏源模型只看支撑；面板显示预算/已用、悬空模型格、**接触模型的支撑格**与**不可拆位置**。3D 中支撑画成半透明实体盒加分类描边——只有真实方案格才会被画出，不会把被模型遮住的空间当成已存在支撑。
- **状态机** `idle / generating / valid / failed / stale / confirmed`：源改、平台改或预算收紧（小于已用格数）使旧方案转「待重算」；取消生成不改源；「确认」只锁定临时支撑，「撤销确认」只撤走临时支撑，源八叉树始终不被支撑逻辑写入。异步生成带令牌，**生成中挖墙**会让令牌失效、丢弃过期结果并保留 stale。
- **导出与独立重读**：确认后导出模型与支撑**分开列层**的逐层格清单 JSON（含虚构规则标识、平台、预算、策略、源 checksum）；导出前用 `revalidateManifest` 从清单重建集合并按 R1/R3/R4/R6 重新检查，同时核对源模型一个格都没缺失；不要求先安装任何网格导出。
- **持久化**：方案随工程存入 IndexedDB（`ProjectDoc.support` 可选段），重开经严格校验恢复；`generating` 状态落盘后重开按 stale 处理。

### 题目规定的对照场景（内置教学样例）

- 「支撑教学 · 双悬格」（32 域）：平台 `z=0`、模型仅 `(0,0,3)` 与 `(2,0,3)`、预算 6。`direct` 产出两条直柱共 **6** 格 `(0,0,2..0)`、`(2,0,2..0)`；`shared` 产出共用柱 **3** 格 `(1,0,2)`、`(1,0,1)`、`(1,0,0)`。两种形态都通过逐层承托与可拆校验，程序按选定路线交付。
- 「支撑教学 · 封闭空腔」：四壁加顶板封死、底面由平台充当的密封房间内一个悬空金格；其支撑柱到不了工作域边界，被 R6 判为不可拆并定位具体格，方案被排除。

---

## 3. 架构与选定结构

```
src/
  core/                    与 DOM/框架无关的纯 TypeScript 体积内核（可被 Node 测试直接执行）
    types.ts               领域类型（坐标、材料、PickResult、Diff、HistoryEntry、ProjectDoc）
    coords.ts              坐标语义、半开框、key/coord 互转、FNV-1a
    octree.ts              均匀叶可合并八叉树 OctreeVolume + DenseVolume 对照实现 + 严格反序列化
    ops.ts                 applyBox / applySphere / applySingleCell / mergeDiffs / applyDiff（VoxelStore 接口）
    raycast.ts             角/棱共时 Tie 优先 X>Y>Z 的 DDA 射线拾取、域 slab 裁剪、原点内嵌检测
    geometry.ts            纯表面提取：仅 实体↔空（含域外） 外露面，索引网格 + 绕序校验
    section.ts             纯截面栅格（RGBA + materialIds + 像素↔坐标映射）
    support.ts             虚构构建规则：悬空检测、十字 5 邻域承托、预算内支撑搜索（直柱/共用）、
                           R6 六邻可拆洪水填充、独立校验、承托路径、逐层清单与重读复验、SupportSession 状态机
    supportSection.ts      支撑分层预览栅格（模型/支撑/接触/不可拆/悬空/路径分色）
    history.ts            原子撤销/重做与选中快照
    controller.ts          React 无关的工程控制器（版本令牌 volumeVersion、订阅、保存状态）
    project.ts             ProjectDoc 工厂与 parseAndBuild 全量校验
    samples.ts             隧道示范场景
    benchmark.ts           128 场景阶段定义、逐阶段度量、文本报告
    camera.ts              列主序 mat4（perspective/lookAt/invert）、轨道相机、屏幕射线
  storage/idb.ts            IndexedDB 封装、JSON 导入读取、导出下载
  webgl/
    renderer.ts            原生 WebGL2（WebGL1+uint 索引回退）渲染器：实体光照网格 + 平面叠加通道（含隐藏模型只看支撑）
    overlayGeometry.ts     悬停格/进入面/补格目标/框选/球笔/切面/平台与支撑实体盒、承托路径的纯叠加几何
  ui/                      React 组件
    App.tsx                布局、状态、自动保存、快捷键、工程/示例/基准编排、模态、支撑状态与叠加组装
    Toolbar.tsx            工具组 + 半径 + 材料表/自定义材料
    Viewport.tsx           Canvas + WebGL 生命周期 + 指针交互状态机（点击/拖框/球笔/涂色/轨道/缩放/支撑检查点击）
    SectionPanel.tsx       守卫式异步截面（job id + 版本令牌，旧切片不得盖新造型）
    SupportPanel.tsx       虚构支撑面板：参数/生成/确认/撤销、状态与覆盖、分层预览、承托路径、违规定位、导出
    Panels.tsx             历史面板、结构/代价面板
    Overlays.tsx           Toast、工程库、基准报告、帮助模态
  main.tsx / styles.css
tests/
  core.test.ts             27 项：坐标负侧/边界、八叉树拆并、半开框、球距、全部射线边角情形、
                           异色接面无墙、贯通孔/封闭腔面数、截面映射、整盒撤销与选中恢复、
                           JSON 逐格往返、各类非法导入拒绝、隧道样例
  scenario.test.ts         3 项：128 全流程 vs 稠密 Uint8Array 逐格比对（2,097,152 格）+
                           面数/计数/射线断言、整盒撤销回到空树 checksum、刷新式 JSON 重开
  support.test.ts          24 项：十字 5 邻域、平台/悬空检测、双悬格直柱 6 格与共用 3 格逐层合法、
                           预算失败不部分合格且留覆盖、承托路径与缺层中断、R6 封闭空腔不可拆阻断、
                           平台底非出口、放置合法性、逐层清单独立重读复验、源格不得删除、状态机序列化
  supportController.test.ts 7 项：生成/确认/撤销不改源、生成中挖墙令牌失效、平台/预算 stale、
                           失败不可确认、toDoc/重开严格校验恢复、非法 support 段拒绝、撤销重做失效
scripts/browser-smoke.mjs  Playwright 真实浏览器 E2E（可选，见下）
scripts/support-smoke.mjs  支撑构建器专项 E2E（双悬格两策略、预算失败、承托路径、隐藏模型、
                           导出清单、保存重开、封闭空腔不可拆定位）
verification/              实际验证产物：基准报告文本与浏览器截图
```

**为什么选八叉树**：工作域最大 128³（稠密槽位 2,097,152 字节，本应用也记录该常驻槽位数），而题目场景同时包含大片空腔/整块实心与局部逐格修整。采用「均匀叶可合并八叉树」：空域只有 1 个根叶；64³ 实心盒写入后经 `compact()` 合并为 73 个存活节点（8 个 32³ 实心叶 + 56 个空叶 + 9 个祖先内部节点）；单格修整只拆分路径并在事后按 8 子同质合并。代码中**真实维护并在 UI/报告中记录**：存活节点/叶/内部节点数、占用格（按叶体积求和）、累计 `splitCount`/`mergeCount`、每笔 `visited/changed/outOfDomain`、每次拾取 DDA `probes`、几何构建毫秒与面数、截面构建毫秒。

**表面规则**：遍历非空均匀叶，把每个叶面 Tessellate 到单位补丁，仅当对应**精确单位邻格材料为 0**（或在域外）时输出四边形；两个非空材料相邻（即使颜色不同）不生成任何墙。四边形绕序与法线在 `checkWinding` 中被测试逐三角形校验。

**陈旧任务防护**：控制器每次体积变更递增 `volumeVersion`；截面构建用单调 job id + 版本令牌双重守卫，过期任务即使晚完成也不会绘制；几何在每次提交后由最新体积同步重建；自动保存始终序列化当前控制器（不持有旧快照）。

---

## 4. 工程 JSON 格式

```jsonc
{
  "format": "voxel-tunnel-project",
  "formatVersion": 1,
  "id": "uuid",
  "name": "隧道示范 · 128",
  "domain": {
    "size": 128,
    "coordinateOrigin": [-64, -64, -64],
    "coordinateConvention": "integer cell (x,y,z) is unit cube [x,x+1)...; range [-S/2,S/2)^3; cell centre (x+0.5,...)"
  },
  "materials": [ { "id": 1, "name": "石砖", "rgb": [128, 134, 148] } ],
  "volume": { "encoding": "octree-v1", "root": { "l": 0 } },
  "support": {
    "ruleTag": "fictional-build-rules-v1",
    "platformZ0": 0,
    "budget": 6,
    "strategy": "shared",
    "status": "confirmed",
    "supportCells": [[1, 0, 2], [1, 0, 1], [1, 0, 0]],
    "sourceChecksum": 1509493587,
    "hangingCells": [[0, 0, 3], [2, 0, 3]],
    "contactCells": [[1, 0, 2]],
    "trappedCells": [],
    "reasonCode": "ok",
    "reason": "...",
    "coverage": { "levelsProcessed": 2, "candidatePositionsEvaluated": 10,
      "demandsResolved": 2, "demandsTotal": 2, "iterations": 3, "partialSupport": [] },
    "createdAt": "...",
    "updatedAt": "..."
  },
  "checksum": 1509493587,
  "revision": 18,
  "createdAt": "...",
  "updatedAt": "..."
}
```

八叉树节点：`{ "l": <materialId> }` 为均匀叶（`l:0` 是空区域），`{ "c": [8 个节点] }` 为内部节点（子节点按 `(dx<<2)|(dy<<1)|dz` 排序，覆盖父立方体的八个半区）。`checksum` 是按规范稠密 key 顺序 `((x+S/2)*S+(y+S/2))*S+(z+S/2)` 对全部 S³ 材料字节计算的 FNV-1a 32 位哈希；导入时重建八叉树并重新计算比对，因此「重读核逐格材料」而非只比截图。

可选 `support` 段是虚构支撑方案（旧工程无该段，按无方案处理；存在即被严格校验，`ruleTag` 不符、状态/原因码非法、坐标越界等会整体拒绝导入，绝不静默丢弃）。**逐层清单导出**是另一份独立 JSON：顶层带 `ruleTag`/`notice`/平台/预算/策略/源 checksum，`layers[]` 每层把 `model` 与 `support` 坐标分成两个数组；应用在导出前从这份清单重建集合，按承托（R3）与可拆（R6）规则独立重读复验，并核对源模型格无缺失。

---

## 5. 验证方式与实际执行结果

以下均为本任务在当前容器内**实际执行**的验证（2026-12-03）：

1. **类型与构建**
   - `/opt/node-22/bin/npx tsc --noEmit`：0 错误（strict + noUnusedLocals）。
   - `npm run build`（tsc + vite build）：成功，54 模块；产物 `dist/assets/index-*.js` ≈ 246 KB（gzip ≈ 81 KB）、CSS ≈ 20 KB（gzip ≈ 4.7 KB）。
   - `npm run preview` 后 `curl http://127.0.0.1:8080/` 返回 200 且引用最新哈希资源。

2. **核心自动化测试**：`npm test`（Vitest，Node 环境）——**4 个测试文件、61 个用例全部通过**。
   - 原 30 项覆盖题目点名的全部情形：负侧取格（`(-64,-64,-64)` 等）、射线恰过格边角（三轴共时 → X 优先面）、棱 crossing（X 优先 Y）、贯通孔面数公式（含两端开口扣减）、封闭腔 `6·64²+6·24²=28032` 面、不同色接面无共享墙且绕序正确、整盒撤销回到单根空叶并恢复 checksum/重做还原、刷新式 JSON 重开。
   - `tests/scenario.test.ts` 在 128 域执行完整基准序列，并把同一组阶段函数在独立 `Uint8Array` 稠密参考体上重放，**逐格比对全部 2,097,152 个格且 checksum 一致**。
   - **新增支撑 31 项（`support.test.ts` 24 + `supportController.test.ts` 7）**，关键断言：
     - R3 正下层恰为十字 5 候选（只降一层、`|dx|+|dy|≤1`、排除对角斜跨两轴）；平台层天然承托；低于平台的模型格按 R1 定位拒绝。
     - 题目规定场景：平台 `z=0`、模型仅 `(0,0,3)`/`(2,0,3)`、预算 6——`direct` 两条直柱共 **6 格**、`shared` 共用柱 `(1,0,2)/(1,0,1)/(1,0,0)` 共 **3 格**，两者都通过独立 `validatePlan` 全规则复验；承托路径逐层追踪到平台，抽掉一层后路径中断并定位 `missingAt`。
     - 预算 2（小于最小解）时 `failed/budget-exhausted`，文案明确「不证明不存在」，且保留处理层数/候选评估/需求总数/部分支撑等覆盖证据，部分支撑无法通过复验冒充合格。
     - R6：封闭空腔（5³ 壳、密封房间、竖井对照）内支撑被洪水填充判为不可拆并列出 trapped 格；从空腔挖到工作域边界后同样的柱变为可拆、方案合格；证明平台底面不是出口。
     - 逐层清单导出后 `revalidateManifest` 独立重读按 R1/R3/R4/R6 复验；删一层支撑或抹掉一个源模型格都被定位拒绝；`SupportSession` 序列化往返（含 `generating` 落盘按 stale）、撤销确认只清支撑且源 checksum 不变。
     - 控制器集成：生成/确认/撤销不改源八叉树；生成中挖墙使令牌失效、过期结果被丢弃；平台改/预算收紧转 stale、放宽不失效；失败方案不可确认；非法 `support.ruleTag` 文档被严格整体拒绝；撤销/重做源编辑都使方案失效。
   - 确定性基准报告（`verification/benchmark-report.txt`，本机 Node 运行）关键数字：
     - 空域：1 节点、0 面；
     - 64³ 实心盒：访问/写入 262,144 格，合并后 **73 存活节点**，拆分 37,457 / 合并 37,448，外露面 **24,576**，几何构建 ~45 ms；
     - 24³ 中心腔：访问 13,824，节点 649，拆/并 2,024/1,952，外露面 **28,032**（=24,576+3,456），Y=0 截面 3,520 个非空像素；
     - 12 次单格补删：补金格后 28,038 面（+6）、删除回到 28,032；每次射线探针 38 步命中 `[-32,-20,-20]`、面 `[-1,0,0]`；
     - 穿 +X 域边界球笔：访问 984、变更 221、**越界候选 247**（仅域内写入，`(64,0,0)` 仍为空）；
     - 穿盒面球笔：110 访问/110 变更；最终 1,433 节点、248,596 占用格、累计拆/并 39,618/39,439、checksum `1509493587`。

3. **真实浏览器 E2E**（Playwright + Chromium headless shell 159，SwiftShader WebGL2，1440×900，访问 `http://127.0.0.1:8080`）：
   - 原有 `node scripts/browser-smoke.mjs`（`npm run smoke`）——**19/19 检查通过，0 个 pageerror / 0 条应用控制台错误**：WebGL2 实际激活；中心点击增格与相机矩阵+DDA 手算一致；撤销/重做；剖面真实材料像素；IndexedDB 持久化与整页 reload 后占用格 **360,486 = 样例 360,485 + 1**；浏览器内 128 基准报告与 Node 结果一致。
   - **新增 `node scripts/support-smoke.mjs`（`npm run smoke:support`）——25/25 检查通过，0 pageerror**，实际验证：
     - 双悬格教学样例：顶部出现「虚构构建规则、非真实打印认证」声明；`shared` 在预算 6 内用 **3** 格合格（悬空 2、接触支撑 1、不可拆 0），`direct` 用 **6** 格合格；预算收紧到 2 报失败且保留搜索覆盖、不宣称无解；
     - 确认后在分层预览点悬空格，承托路径显示 `(0,0,3) ↓ (1,0,2) ↓ (1,0,1) ↓ (1,0,0)` 并落到平台；「隐藏源模型只看支撑」生效；
     - 下载的逐层清单带 `fictional-build-rules-v1` 标识、模型 2/支撑 3 且没有任何格同时出现在两类；整页 reload 后方案从 IndexedDB 恢复为「已确认」、支撑仍为 3 格；
     - 封闭空腔样例：方案被判 **2 个不可拆支撑**而失败，原因文案与具体违规格列表都呈现，不能确认。
   - 截图见 `verification/01..06-*.png`（原有功能）与 `verification/support-01..06-*.png`（支撑：共用 3 格、预算失败、承托路径、隐藏模型、封闭空腔不可拆、终态）。headless 容器缺 CJK 字体所以截图中文呈方块，普通桌面浏览器自带中文字体不影响；逻辑断言均基于 DOM 文本与数据，不依赖字体。
   - 复现方式：`npm run build && npm run preview`；本环境用 `apt-get download`（无 root）取 Chromium 运行库并以 `LD_LIBRARY_PATH` 加载，再 `npm run smoke` / `npm run smoke:support`（脚本优先项目内 playwright，找不到时回退 `/tmp/pwtest`）。

4. **Docker**：本验证容器内没有 Docker CLI/守护进程，因此**未实际构建镜像**；`Dockerfile`/`docker-compose.yml` 已按多阶段 + 镜像源参数编写，构建所需的 `npm ci`、`tsc && vite build` 与 `vite preview` 均已在本机等价执行通过（含支撑新代码的生产构建）。

---

## 6. 目录与开发备注

- 所有体积算法为纯 TS、不依赖 React/DOM，可在 Node 下用 Vitest 直接验证；WebGL 层只负责上传 `geometry.ts` 的纯数据。
- 无后端、无外部模型服务、无运行时网络依赖（依赖仅 react/react-dom 与构建/测试工具链）。
- 若在受限网络安装 Playwright 浏览器：`PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright npx playwright install chromium`（本环境中完整 Chromium 可下载；headless-shell 需用官方 `https://cdn.playwright.dev/builds/...`）。

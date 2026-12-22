# 项目说明

本文档说明仓库的目录结构、代码与资产分离方式、构建与测试命令，供开发者快速了解项目。用户使用说明见 [README.md](README.md)。

## 技术栈

- **前端**：原生 HTML / CSS / JavaScript（Canvas 2D、WebGL、Web Audio、IndexedDB），无框架与运行时 npm 依赖。
- **预览服务**：Node.js 原生 `http` 静态服务（`server.mjs`）。
- **构建脚本**：Python 3（`tools/build_web.py`），仅用标准库即可完成基础构建，可选依赖用于媒体重编码与预压缩。

## 目录结构

仓库采用**代码与内容/资产包分离**结构：代码仓库不包含 `assets/`，开发或构建前需先从 Release 获取资产包并解压到 `assets/`。

| 路径 | 说明 |
| --- | --- |
| `public/` | 前端纯代码层（页面、样式、逻辑模块与数据无关的通用效果参数） |
| `assets/` | 内容与资产包目录（已被 `.gitignore` 排除，不纳入代码仓库；可选包含 `manifest.json` 版本清单） |
| `assets/data/` | 随资产包分发的卡池、角色、秘纹、音频映射等数据文件 |
| `server.mjs` | 本地开发与产物预览服务；预览 `public/` 时自动挂载 `assets/` 与 `assets/data/`，并校验 `manifest.json` 结构版本 |
| `tools/build_web.py` | 发布构建脚本（合并 `public/` 与 `assets/`，按配置筛选卡池、裁剪资源、打包与预压缩） |
| `tools/check_repo.py` | 发布前检查脚本（校验代码规范、资产引用完整性、清单版本与字体字形覆盖） |
| `tools/package_release.py` | Release 归档打包脚本（生成代码包、可选资产包、`SHA256SUMS.txt` 与发布说明模板） |
| `web-build.config.json` | 发布构建配置（输出目录、包含/排除卡池、图片与音视频参数） |
| `tests/` | 单元测试、浏览器流程测试与性能测试脚本 |
| `docs/` | README 预览截图 |
| `CHANGELOG.md` | 代码版本与资产包兼容性更新记录 |
| `dist/` | 发布构建输出的独立静态目录（构建时自动重建，不纳入版本控制） |
| `release/` | 打包脚本生成的临时发行归档目录（不纳入版本控制） |

## 模块划分

### 代码层（`public/`）

| 模块 | 职责 |
| --- | --- |
| `index.html`、`style.css` | 页面骨架、主页界面、弹窗及全局样式 |
| `app.js` | 主流程调度（选池、抽取、演出切换、弹窗与首次声明提示） |
| `recruit.js` | 抽卡计算（概率曲线、十抽保底、同组保底继承、重复转化、累计奖励） |
| `save.js` | IndexedDB 读写封装（抽取流水、持有数、保底计数、领奖记录） |
| `canvas-size.js` | 视口适配与画布尺寸计算 |
| `motion.js`、`cover-info.js` | 动态封面合成与当期卡池封面信息层渲染 |
| `traveler.js` | 旅人动画加载与 WebGL 渲染 |
| `disc-card.js`、`disc-surface.js`、`disc-intro.js`、`disc-intro-data.js` | 秘纹卡面分层渲染（内置通用焦距与普通卡面投影参数）、视差交互与首次获得演出曲线 |
| `particles.js`、`particle-scenes.js`、`card-glow.js`、`card-glow-data.js`、`result-beams.js`、`result-beam-data.js` | 通用粒子、十连卡边光效与结算光束渲染及动画参数 |
| `item-details.js`、`item-details.css` | 角色、秘纹与道具详情弹窗 |
| `records.js`、`records.css` | 全局记录页（总览与保底、五星分析、抽卡流水、卡池汇总、获得与图鉴、清空存档） |
| `audio.js` | BGM、音效事件与角色语音播放控制 |
| `reveal-motion.css`、`result-motion.css`、`card-glow.css`、`conversion-motion.css`、`receipt-motion.css` | 揭晓、结算、转化与领奖动画样式 |

### 内容数据层（`assets/data/`）

| 文件 | 职责 |
| --- | --- |
| `catalog.js` | 卡池、物品、概率曲线、奖池权重、保底组、转化与奖励配置 |
| `resources.js` | 封面、立绘、图标、Logo 等静态资源清单 |
| `cover-info-data.js`、`layout.js` | 各卡池动态封面信息层布局与 Logo 锚点 |
| `item-details-data.js`、`trial-poses.js`、`figure-layout.js` | 角色与秘纹详情文案、试用立绘姿态与半身图布局 |
| `travelers.js`、`voices.js` | 旅人待机模型与配音文件清单 |
| `disc-scenes.js` | 各五星秘纹的多层投影配置 |
| `sound-map.js` | 音频事件、音效文件索引与 BGM 循环点 |

## 开发与构建

将资产包放置在 `assets/` 后，在 `web/` 目录下执行：

```sh
# 开发预览（读取 public/ 并挂载 assets/，默认监听 0.0.0.0:4173）
npm run dev

# 指定端口和监听地址
npm run dev -- 4173 127.0.0.1

# 按 web-build.config.json 构建独立发布产物到 dist/
npm run build:web

# 构建但不包含过场影片
npm run build:web:nocutscene

# 查看当前可用的卡池列表
npm run build:web:pools

# 预览 dist/ 构建产物
npm run start:web

# 发布前检查（代码规范、资产引用、manifest 版本与字体字形；仅查代码可加 -- --code-only）
npm run check

# 同步本地 assets/manifest.json（更新卡池后执行）
npm run release:pack -- --sync-manifest

# 打包代码归档到 release/（仅更新代码时）
npm run release:pack

# 同时打包代码归档与资产包归档到 release/（包含新卡池/素材时）
npm run release:pack -- --with-assets
```

### 版本与资产包契约

- `package.json` 中的 `version` 表示模拟器代码版本，`assetsSchemaVersion` 表示代码要求的资产包结构版本。
- 资产包中的 `assets/manifest.json` 记录 `schemaVersion`、`assetsVersion`、`poolCount` 与生成时间；当 `schemaVersion` 不变时，仅更新代码无需重新分发完整资产包。

`tools/build_web.py` 在缺少可选依赖时会输出提示并降级继续构建：

| 可选依赖 | 缺失时的行为 |
| --- | --- |
| Pillow（含 WebP 支持） | 跳过图片缩放与重编码，直接复制原文件 |
| NumPy | 直接复制旅人模型与贴图 |
| FFmpeg | 保留原始音频及配置启用的过场视频 |
| avifenc | 仅输出 WebP，不生成 AVIF 伴随文件 |
| Brotli | 仅生成 gzip 预压缩文件 |

## 预览服务与部署

`server.mjs` 支持 HTTP `Range` 字节范围请求、ETag 缓存验证、`.br` / `.gz` 预压缩与实时压缩，以及按 `Accept` 头的 `.avif` 伴随文件协商。预览 `public/` 时会自动将 `/assets/*` 映射到 `assets/`、将根路径数据脚本映射到 `assets/data/`；预览 `dist/` 时仅读取 `dist/` 内自包含文件。

若使用独立静态服务器或 CDN 部署 `dist/`，建议：

- 开启 HTTP `Range` 支持，以保证影片正常播放与拖动；
- 配置 `.br` / `.gz` 静态压缩及合适的缓存策略（带内容哈希的文件可长期缓存，HTML 与入口清单使用 `no-cache`）。

## 测试

运行测试前需先就位 `assets/`：

```sh
# 抽卡逻辑与静态服务单元测试
npm test

# 可选：浏览器端到端测试与性能测试（需要本机 Chromium 和 playwright-core）
npm run test:browser
npm run test:perf

# 验证缺少可选依赖时的构建与测试回退行为
python3 tests/optional-dependencies.py
```

运行浏览器测试时，默认使用 `/usr/bin/chromium`，可通过环境变量 `CHROMIUM` 和 `PLAYWRIGHT_CORE` 覆盖路径；未检测到依赖时脚本会提示并跳过。

## 存档与存储

- 抽取历史、保底计数、持有物品与奖励领取状态存放在浏览器 IndexedDB（见 `public/save.js`）。
- 首次进入声明确认状态、声音开关等轻量偏好存放在 `localStorage`。

## 协议范围

本仓库源代码采用 [GPL-3.0](LICENSE) 协议；该协议仅适用于代码层，不适用于外部 `assets/` 资产包及任何游戏官方素材。

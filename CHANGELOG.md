# 更新日志

本文件记录模拟器代码版本与外部资产包的兼容性变更。

## [Unreleased]

### 代码更新
- 在 `package.json` 中增加 `version` 与 `assetsSchemaVersion` 声明。
- 新增 `assets/manifest.json` 结构版本校验（`server.mjs` 与 `tools/build_web.py` 在检测到不兼容资产包时给出提示）。
- 新增发布前校验脚本 `tools/check_repo.py`（`npm run check`）与归档打包脚本 `tools/package_release.py`（`npm run release:pack`）。

### 资产包状态
- **兼容 `v1.0.0` 资产包**（`schemaVersion=1`），老用户无需重新下载完整资产包。

---

## [1.0.0] - 2026-12-22

### 代码更新
- 首次开源发布：完成代码与外部资产包分离（`public/` 与 `assets/`）。
- 完整支持旅人与秘纹招募、演出交互、音频控制、卡池详情、单池保底与全局记录统计。
- 新增首次进入非官方同人声明弹窗与全局记录总览信息栏。

### 资产包状态
- 首次发布完整资产包 `StellaSora-Recruit-assets-v1.0.0.zip`（`schemaVersion=1`，收录 81 个卡池）。

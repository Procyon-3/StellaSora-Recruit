#!/usr/bin/env python3
"""Package release archives (simulator code zip, optional assets zip, SHA256SUMS, and release notes)."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
DATA = ASSETS / "data"
DEFAULT_OUT = ROOT / "release"
APP_NAME = "StellaSora-Recruit"

GLOBAL_JS_RE = re.compile(r"^\s*globalThis\.([A-Za-z0-9_$]+)\s*=\s*(.*);\s*$", re.S)
STORED_EXTS = {
    ".webp", ".avif", ".png", ".jpg", ".jpeg",
    ".mp4", ".m4a", ".woff2", ".br", ".gz", ".bin", ".zip",
}
JUNK_FILENAMES = {".DS_Store", "Thumbs.db", "desktop.ini"}
JUNK_EXTS = {".tmp", ".bak", ".swp", ".orig"}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def fmt_bytes(n: int) -> str:
    if n >= 1024 * 1024:
        return f"{n / (1024 * 1024):.2f} MB"
    if n >= 1024:
        return f"{n / 1024:.1f} KB"
    return f"{n} B"


def load_package_meta() -> tuple[str, int]:
    pkg = json.loads((ROOT / "package.json").read_text("utf-8"))
    return str(pkg["version"]), int(pkg.get("assetsSchemaVersion", 1))


def read_pool_count() -> int:
    catalog_path = DATA / "catalog.js"
    if not catalog_path.is_file():
        raise FileNotFoundError(f"缺少 {catalog_path}")
    text = catalog_path.read_text("utf-8")
    m = GLOBAL_JS_RE.match(text)
    if not m:
        raise ValueError(f"无法解析 {catalog_path}")
    catalog = json.loads(m.group(2))
    return len(catalog["pools"])


def read_manifest() -> dict | None:
    path = ASSETS / "manifest.json"
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text("utf-8"))
    except (ValueError, OSError) as exc:
        raise ValueError(f"assets/manifest.json 解析失败: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError("assets/manifest.json 顶层必须是 JSON 对象")
    return data


def sync_manifest(assets_version: str, schema_version: int) -> dict:
    pool_count = read_pool_count()
    manifest = {
        "schemaVersion": schema_version,
        "assetsVersion": assets_version,
        "poolCount": pool_count,
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    manifest_path = ASSETS / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest


def ensure_clean_git() -> None:
    proc = subprocess.run(
        ["git", "-C", str(ROOT), "status", "--porcelain"],
        capture_output=True,
        text=True,
        check=True,
    )
    if proc.stdout.strip():
        raise RuntimeError(
            "当前 git 工作区有未提交的改动，请先提交后再打包代码归档（或传 --allow-dirty 跳过此限制）。"
        )


def build_code_zip(out_dir: Path, version: str) -> Path:
    dest = out_dir / f"{APP_NAME}-v{version}.zip"
    subprocess.run(
        [
            "git",
            "-C",
            str(ROOT),
            "archive",
            "--format=zip",
            f"--prefix={APP_NAME}/",
            "-o",
            str(dest),
            "HEAD",
        ],
        check=True,
    )
    return dest


def build_assets_zip(out_dir: Path, assets_version: str) -> tuple[Path, int]:
    dest = out_dir / f"{APP_NAME}-assets-v{assets_version}.zip"
    files = sorted(
        p for p in ASSETS.rglob("*")
        if p.is_file() and p.name not in JUNK_FILENAMES and p.suffix.lower() not in JUNK_EXTS
    )
    with zipfile.ZipFile(dest, "w") as zf:
        for path in files:
            arcname = f"assets/{path.relative_to(ASSETS).as_posix()}"  # top-level assets/...
            compress_type = zipfile.ZIP_STORED if path.suffix.lower() in STORED_EXTS else zipfile.ZIP_DEFLATED
            zf.write(path, arcname, compress_type=compress_type)
    return dest, len(files)


def render_release_notes(
    version: str,
    schema_version: int,
    code_zip: Path | None,
    assets_zip: Path | None,
    assets_version: str | None,
    pool_count: int | None,
    checksums: list[tuple[str, str]],
) -> str:
    title = f"{APP_NAME} assets-v{assets_version}" if (code_zip is None and assets_zip is not None) else f"{APP_NAME} v{version}"
    lines = [f"## {title}", ""]
    lines.append("### 更新内容")
    lines.append("- （请从 `CHANGELOG.md` 复制本版本改动）")
    lines.append("")
    lines.append("### 资产包兼容性")
    if assets_zip is not None:
        pool_info = f"，收录 {pool_count} 个卡池" if pool_count is not None else ""
        lines.append(
            f"- 本版本包含资产包更新：`{assets_zip.name}`（`assetsVersion={assets_version}`，`schemaVersion={schema_version}`{pool_info}）。"
        )
        lines.append("- 新用户与老用户均请下载并解压覆盖到模拟器根目录下的 `assets/`。")
    else:
        lines.append(
            f"- **本次仅更新代码**（要求 `schemaVersion={schema_version}`），沿用兼容的已有资产包即可，**无需重新下载资产包**。"
        )
        lines.append("- 首次使用的用户请同时从对应资产包版本下载并解压 `assets/` 到模拟器根目录。")
    lines.append("")
    lines.append("### 安装步骤")
    lines.append("1. 解压模拟器本体压缩包。")
    lines.append("2. 将资产包直接解压到模拟器根目录（与 `public/`、`server.mjs` 同级，确保存在 `assets/data/catalog.js`）。")
    lines.append("3. 在模拟器根目录执行 `npm run dev`，打开终端显示的本地地址。")
    lines.append("")
    lines.append("### 校验文件（SHA-256）")
    for name, digest in checksums:
        lines.append(f"- `{name}`：`{digest}`")
    lines.append("- 完整校验和见附件 `SHA256SUMS.txt`。")
    lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="打包模拟器代码归档与可选资产包归档。")
    parser.add_argument("--with-assets", action="store_true", help="同时打包资产包（顶层为 assets/）")
    parser.add_argument("--assets-only", action="store_true", help="仅打包资产包，不打包代码归档")
    parser.add_argument("--sync-manifest", action="store_true", help="写入或更新 assets/manifest.json")
    parser.add_argument("--assets-version", default=None, help="指定资产包版本号（默认读取现有 manifest 或 package.json version）")
    parser.add_argument("--out-dir", default=str(DEFAULT_OUT), help="输出目录（默认 release/）")
    parser.add_argument("--allow-dirty", action="store_true", help="允许在 git 工作区有未提交修改时打包代码归档")
    parser.add_argument("--skip-check", action="store_true", help="跳过打包前的 check_repo.py 校验")
    args = parser.parse_args(argv)

    try:
        version, schema_version = load_package_meta()
    except (ValueError, KeyError, OSError) as exc:
        print(f"[错误] 读取 package.json 失败: {exc}", file=sys.stderr)
        return 1

    need_assets = args.with_assets or args.assets_only
    touch_assets = need_assets or args.sync_manifest

    existing_manifest: dict | None = None
    assets_version = args.assets_version or version
    if touch_assets:
        try:
            existing_manifest = read_manifest()
        except ValueError as exc:
            if not args.sync_manifest:
                print(f"[错误] {exc}（可加 --sync-manifest 重新生成）", file=sys.stderr)
                return 1
            existing_manifest = None
        if args.assets_version is None and isinstance(existing_manifest, dict):
            existing_ver = existing_manifest.get("assetsVersion")
            if isinstance(existing_ver, str) and existing_ver.strip():
                assets_version = existing_ver.strip()

        try:
            current_pool_count = read_pool_count()
        except (FileNotFoundError, ValueError, KeyError, OSError) as exc:
            print(f"[错误] 无法读取资产包卡池数据: {exc}", file=sys.stderr)
            return 1

        manifest_stale = (
            existing_manifest is None
            or existing_manifest.get("assetsVersion") != assets_version
            or isinstance(existing_manifest.get("schemaVersion"), bool)
            or existing_manifest.get("schemaVersion") != schema_version
            or existing_manifest.get("poolCount") != current_pool_count
        )
        if args.sync_manifest or (need_assets and manifest_stale):
            manifest = sync_manifest(assets_version, schema_version)
            print(
                f"[同步] 已写入 assets/manifest.json "
                f"(assetsVersion={manifest['assetsVersion']}, schemaVersion={manifest['schemaVersion']}, poolCount={manifest['poolCount']})"
            )

    if not args.skip_check:
        cmd = [sys.executable, str(ROOT / "tools" / "check_repo.py")]
        if not touch_assets:
            cmd.append("--code-only")
        proc = subprocess.run(cmd, check=False)
        if proc.returncode != 0:
            return proc.returncode

    if args.sync_manifest and not need_assets:
        return 0

    out_dir = Path(args.out_dir)
    if not out_dir.is_absolute():
        out_dir = ROOT / out_dir
    out_dir.mkdir(parents=True, exist_ok=True)

    code_zip: Path | None = None
    assets_zip: Path | None = None
    pool_count: int | None = None

    if not args.assets_only:
        if not args.allow_dirty:
            try:
                ensure_clean_git()
            except RuntimeError as exc:
                print(f"[错误] {exc}", file=sys.stderr)
                return 1
        code_zip = build_code_zip(out_dir, version)
        print(f"[完成] 代码包: {code_zip} ({fmt_bytes(code_zip.stat().st_size)})")

    if need_assets:
        try:
            manifest = read_manifest()
            pool_count = manifest.get("poolCount") if isinstance(manifest, dict) else read_pool_count()
        except (FileNotFoundError, ValueError, KeyError, OSError) as exc:
            print(f"[错误] 读取资产包信息失败: {exc}", file=sys.stderr)
            return 1
        assets_zip, count = build_assets_zip(out_dir, assets_version)
        print(f"[完成] 资产包: {assets_zip} ({fmt_bytes(assets_zip.stat().st_size)}, {count} 个文件)")

    artifacts = [p for p in (code_zip, assets_zip) if p is not None]
    checksums = [(p.name, sha256_file(p)) for p in artifacts]
    sums_lines = [f"{digest}  {name}" for name, digest in checksums]
    sums_path = out_dir / "SHA256SUMS.txt"
    sums_path.write_text("\n".join(sums_lines) + "\n", encoding="utf-8")

    notes_path = out_dir / "RELEASE_NOTES.md"
    notes_path.write_text(
        render_release_notes(version, schema_version, code_zip, assets_zip, assets_version, pool_count, checksums),
        encoding="utf-8",
    )

    print(f"[完成] 校验和: {sums_path}")
    print(f"[完成] 发布模板: {notes_path}")
    upload_args = " ".join(f'"{p}"' for p in artifacts + [sums_path])
    if args.assets_only:
        print(
            f"\n参考发布命令（新资产包独立 tag 或追加到现有 Release）：\n"
            f"  gh release create assets-v{assets_version} {upload_args} --title \"assets-v{assets_version}\" --notes-file \"{notes_path}\"\n"
            f"  # 或追加到已有版本：gh release upload v{version} {upload_args}"
        )
    else:
        print(
            f"\n参考发布命令：\n"
            f"  gh release create v{version} {upload_args} --title \"v{version}\" --notes-file \"{notes_path}\""
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

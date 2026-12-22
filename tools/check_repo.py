#!/usr/bin/env python3
"""Pre-commit and pre-release sanity checks for code hygiene, assets integrity, and font glyphs."""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
ASSETS = ROOT / "assets"
DATA = ASSETS / "data"

DATA_JS_FILES = (
    "catalog.js",
    "resources.js",
    "cover-info-data.js",
    "layout.js",
    "item-details-data.js",
    "trial-poses.js",
    "figure-layout.js",
    "travelers.js",
    "voices.js",
    "disc-scenes.js",
    "sound-map.js",
)
GLOBAL_JS_RE = re.compile(r"^\s*globalThis\.([A-Za-z0-9_$]+)\s*=\s*(.*);\s*$", re.S)
SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$")
HOME_PATH_RE = re.compile(r"(?:/home/|/Users/|[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2})[A-Za-z0-9_.-]+")
FORBIDDEN_TRACKED_PREFIXES = ("assets/", "public/assets/", "dist/", "release/", ".build-cache/")
FORBIDDEN_TRACKED_EXTS = {".zip", ".tgz", ".7z", ".mp4", ".m4a", ".woff2"}
TEXT_EXTS = {".html", ".css", ".js", ".mjs", ".cjs", ".json", ".py", ".md", ".txt", ".yml", ".yaml"}
JUNK_FILENAMES = {".DS_Store", "Thumbs.db", "desktop.ini"}
JUNK_EXTS = {".tmp", ".bak", ".swp", ".orig"}


def load_global_js(path: Path) -> tuple[str, object]:
    text = path.read_text("utf-8")
    m = GLOBAL_JS_RE.match(text)
    if not m:
        raise ValueError(f"Unsupported global JS format: {path}")
    return m.group(1), json.loads(m.group(2))


def strip_js_comments(text: str) -> str:
    """Strip // and /* */ comments while preserving single/double/template string contents."""
    out: list[str] = []
    i = 0
    n = len(text)
    state = "code"
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if state == "code":
            if ch == "/" and nxt == "/":
                state = "line_comment"
                i += 2
            elif ch == "/" and nxt == "*":
                state = "block_comment"
                i += 2
            elif ch in ("'", '"', "`"):
                state = ch
                out.append(ch)
                i += 1
            else:
                out.append(ch)
                i += 1
        elif state == "line_comment":
            if ch == "\n":
                out.append(ch)
                state = "code"
            i += 1
        elif state == "block_comment":
            if ch == "*" and nxt == "/":
                state = "code"
                i += 2
            else:
                i += 1
        else:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(nxt)
                i += 2
            elif ch == state or (state in ("'", '"') and ch == "\n"):
                state = "code"
                i += 1
            else:
                i += 1
    return "".join(out)


def strip_comments(path: Path, text: str) -> str:
    if path.suffix == ".css":
        return re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    if path.suffix == ".html":
        return re.sub(r"<!--.*?-->", "", text, flags=re.S)
    if path.suffix in (".js", ".mjs", ".cjs"):
        return strip_js_comments(text)
    return text


def list_tracked_files() -> list[str]:
    if (ROOT / ".git").exists():
        proc = subprocess.run(
            ["git", "-C", str(ROOT), "ls-files", "--cached", "--others", "--exclude-standard"],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0:
            return sorted({line for line in proc.stdout.splitlines() if line})
    results: list[str] = []
    skip_dirs = {".git", "assets", "dist", "release", ".build-cache", "node_modules", "__pycache__"}
    for p in ROOT.rglob("*"):
        if not p.is_file():
            continue
        rel = p.relative_to(ROOT)
        if any(part in skip_dirs for part in rel.parts):
            continue
        results.append(rel.as_posix())
    return sorted(results)


def check_code(errors: list[str], warnings: list[str]) -> dict:
    pkg_path = ROOT / "package.json"
    pkg: dict = {}
    if not pkg_path.is_file():
        errors.append("缺少 package.json")
        return pkg
    try:
        pkg = json.loads(pkg_path.read_text("utf-8"))
    except ValueError as exc:
        errors.append(f"package.json 解析失败: {exc}")
        return pkg

    version = pkg.get("version")
    if not isinstance(version, str) or not SEMVER_RE.match(version):
        errors.append(f"package.json 的 version 字段无效: {version!r}")

    schema = pkg.get("assetsSchemaVersion")
    if not isinstance(schema, int) or isinstance(schema, bool) or schema < 1:
        errors.append(f"package.json 的 assetsSchemaVersion 必须为正整数: {schema!r}")

    tracked = list_tracked_files()
    for rel in tracked:
        if rel.startswith(FORBIDDEN_TRACKED_PREFIXES):
            errors.append(f"禁止将外部/产物路径纳入版本控制: {rel}")
        ext = Path(rel).suffix.lower()
        if ext in FORBIDDEN_TRACKED_EXTS or rel.endswith(".tar.gz"):
            errors.append(f"禁止将归档或媒体二进制文件纳入版本控制: {rel}")
        if ext == ".webp" and not rel.startswith("docs/"):
            errors.append(f"禁止将非文档图片纳入版本控制: {rel}")
        if ext in TEXT_EXTS and rel != "tools/check_repo.py":
            full = ROOT / rel
            if not full.is_file():
                continue
            text = full.read_text("utf-8", errors="ignore")
            m = HOME_PATH_RE.search(text)
            if m:
                errors.append(f"检测到本机绝对路径残留 ({m.group(0)}): {rel}")
            if (rel.startswith(("public/", "tools/")) or rel == "server.mjs") and "public/assets" in text:
                errors.append(f"代码中仍存在旧路径引用 public/assets: {rel}")

    index_html = PUBLIC / "index.html"
    if not index_html.is_file():
        errors.append("缺少 public/index.html")
    else:
        html = index_html.read_text("utf-8")
        data_set = set(DATA_JS_FILES)
        for src in re.findall(r'<script\b[^>]*\bsrc="([^"]+)"', html):
            if src.startswith(("http://", "https://", "/")):
                continue
            if not (PUBLIC / src).is_file() and src not in data_set:
                errors.append(f"public/index.html 引用了不存在的脚本: {src}")
        for href in re.findall(r'<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"', html):
            if href.startswith(("http://", "https://", "/")):
                continue
            if not (PUBLIC / href).is_file():
                errors.append(f"public/index.html 引用了不存在的样式表: {href}")

    return pkg


def check_assets(pkg: dict, errors: list[str], warnings: list[str]) -> None:
    if not (DATA / "catalog.js").is_file():
        errors.append(f"未检测到资产包（缺少 {DATA / 'catalog.js'}）。若仅检查代码层，请加 --code-only。")
        return

    parsed: dict[str, object] = {}
    for name in DATA_JS_FILES:
        path = DATA / name
        if not path.is_file():
            errors.append(f"缺少资产数据文件: assets/data/{name}")
            continue
        try:
            _, payload = load_global_js(path)
            parsed[name] = payload
        except (ValueError, OSError) as exc:
            errors.append(f"资产数据文件解析失败 assets/data/{name}: {exc}")

    catalog = parsed.get("catalog.js")
    pool_count = len(catalog["pools"]) if isinstance(catalog, dict) and isinstance(catalog.get("pools"), list) else None

    manifest_path = ASSETS / "manifest.json"
    required_schema = pkg.get("assetsSchemaVersion", 1)
    if not manifest_path.is_file():
        warnings.append("缺少 assets/manifest.json（可执行 npm run release:pack -- --sync-manifest 生成）")
    else:
        try:
            manifest = json.loads(manifest_path.read_text("utf-8"))
        except (ValueError, OSError) as exc:
            errors.append(f"assets/manifest.json 解析失败: {exc}")
        else:
            if not isinstance(manifest, dict):
                errors.append("assets/manifest.json 顶层必须是 JSON 对象")
            else:
                schema = manifest.get("schemaVersion")
                if isinstance(schema, bool) or schema != required_schema:
                    errors.append(
                        f"assets/manifest.json 的 schemaVersion={schema!r} "
                        f"与 package.json.assetsSchemaVersion={required_schema!r} 不一致"
                    )
                if not isinstance(manifest.get("assetsVersion"), str) or not manifest["assetsVersion"].strip():
                    errors.append("assets/manifest.json 缺少有效的 assetsVersion")
                if pool_count is not None and manifest.get("poolCount") != pool_count:
                    errors.append(
                        f"assets/manifest.json 的 poolCount={manifest.get('poolCount')!r} "
                        f"与 catalog.js 实际卡池数 ({pool_count}) 不一致（请重新同步 manifest）"
                    )

    # Cross-check referenced files under assets/
    missing_refs: list[str] = []

    art_manifest = parsed.get("resources.js")
    if isinstance(art_manifest, dict):
        for folder, stems in art_manifest.items():
            if not isinstance(stems, list):
                continue
            for stem in stems:
                rel = f"assets/{folder}/{stem}.webp"
                if not (ROOT / rel).is_file():
                    missing_refs.append(rel)

    travelers = parsed.get("travelers.js")
    if isinstance(travelers, list):
        for tid in travelers:
            rel = f"assets/travelers/{tid}/scene.json"
            if not (ROOT / rel).is_file():
                missing_refs.append(rel)

    voices = parsed.get("voices.js")
    if isinstance(voices, list):
        for vid in voices:
            rel = f"assets/voices/{vid}.m4a"
            if not (ROOT / rel).is_file():
                missing_refs.append(rel)

    sound_map = parsed.get("sound-map.js")
    if isinstance(sound_map, dict):
        sounds = sound_map.get("sounds", {})
        if isinstance(sounds, dict):
            seen_files: set[str] = set()
            for entry in sounds.values():
                fid = entry.get("file") if isinstance(entry, dict) else None
                if fid is None or str(fid) in seen_files:
                    continue
                seen_files.add(str(fid))
                rel = f"assets/sfx/{fid}.m4a"
                if not (ROOT / rel).is_file():
                    missing_refs.append(rel)
        music = sound_map.get("music", [])
        if isinstance(music, list):
            for idx in range(len(music)):
                rel = f"assets/media/music{idx}.m4a"
                if not (ROOT / rel).is_file():
                    missing_refs.append(rel)

    disc_scenes = parsed.get("disc-scenes.js")
    if isinstance(disc_scenes, dict):
        cards = disc_scenes.get("cards", {})
        if isinstance(cards, dict):
            seen_srcs: set[str] = set()
            for layers in cards.values():
                if not isinstance(layers, list):
                    continue
                for layer in layers:
                    src = layer.get("src") if isinstance(layer, dict) else None
                    if not isinstance(src, str) or src in seen_srcs:
                        continue
                    seen_srcs.add(src)
                    if not (ROOT / src).is_file():
                        missing_refs.append(src)

    font_path = ASSETS / "ui" / "game.woff2"
    if not font_path.is_file():
        missing_refs.append("assets/ui/game.woff2")

    index_html = PUBLIC / "index.html"
    if index_html.is_file():
        html = index_html.read_text("utf-8")
        for href in re.findall(r'<link\b[^>]*\bhref="(assets/[^"]+)"', html):
            if not (ROOT / href).is_file():
                missing_refs.append(href)

    if missing_refs:
        preview = ", ".join(missing_refs[:10])
        suffix = f" ... 等共 {len(missing_refs)} 项" if len(missing_refs) > 10 else ""
        errors.append(f"资产引用断链: {preview}{suffix}")

    # Junk files under assets/
    junk_found: list[str] = []
    for p in ASSETS.rglob("*"):
        if not p.is_file():
            continue
        if p.name in JUNK_FILENAMES or p.suffix.lower() in JUNK_EXTS:
            junk_found.append(p.relative_to(ROOT).as_posix())
    if junk_found:
        errors.append(f"assets/ 目录中存在临时/系统垃圾文件: {', '.join(junk_found[:10])}")


def check_font_glyphs(errors: list[str], warnings: list[str]) -> None:
    font_path = ASSETS / "ui" / "game.woff2"
    if not font_path.is_file():
        return
    try:
        from fontTools.ttLib import TTFont  # type: ignore
    except (ImportError, OSError):
        warnings.append("未安装 fontTools，已跳过 assets/ui/game.woff2 字形覆盖检查")
        return

    font = TTFont(font_path)
    cmap = set(font.getBestCmap().keys())

    missing_public: dict[str, set[str]] = {}
    for p in sorted(PUBLIC.iterdir()):
        if not p.is_file() or p.suffix not in (".html", ".css", ".js"):
            continue
        cleaned = strip_comments(p, p.read_text("utf-8"))
        for ch in cleaned:
            code = ord(ch)
            if code > 127 and not ch.isspace() and code not in cmap:
                missing_public.setdefault(ch, set()).add(p.name)

    missing_data: dict[str, set[str]] = {}
    for name in ("catalog.js", "item-details-data.js", "cover-info-data.js"):
        p = DATA / name
        if not p.is_file():
            continue
        for ch in p.read_text("utf-8"):
            code = ord(ch)
            if code > 127 and not ch.isspace() and code not in cmap:
                missing_data.setdefault(ch, set()).add(name)

    if missing_public:
        detail = ", ".join(f"'{ch}'({','.join(sorted(files))})" for ch, files in sorted(missing_public.items())[:15])
        errors.append(f"public/ 中存在 game.woff2 缺失字形 ({len(missing_public)} 个): {detail}")
    if missing_data:
        chars = "".join(sorted(missing_data.keys()))[:30]
        errors.append(f"assets/data/ 中存在 game.woff2 缺失字形 ({len(missing_data)} 个): {chars}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="检查代码仓库规范、资产包完整性与字体字形覆盖。")
    parser.add_argument("--code-only", action="store_true", help="仅检查代码层（无需本地 assets/ 目录）")
    parser.add_argument("--strict", action="store_true", help="将警告也视为失败")
    args = parser.parse_args(argv)

    errors: list[str] = []
    warnings: list[str] = []

    pkg = check_code(errors, warnings)
    if not args.code_only:
        check_assets(pkg, errors, warnings)
        check_font_glyphs(errors, warnings)

    for w in warnings:
        print(f"[警告] {w}")
    for e in errors:
        print(f"[错误] {e}", file=sys.stderr)

    if errors or (args.strict and warnings):
        print(f"检查未通过：{len(errors)} 个错误，{len(warnings)} 个警告。", file=sys.stderr)
        return 1

    scope = "代码层" if args.code_only else "代码层 + 资产包 + 字体字形"
    print(f"[通过] {scope}检查全部通过（version={pkg.get('version')}, assetsSchemaVersion={pkg.get('assetsSchemaVersion')}）。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

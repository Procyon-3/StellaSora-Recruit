#!/usr/bin/env python3
"""Build a slimmed, tree-shaken, deduplicated, pre-compressed web deployment in dist/."""
from __future__ import annotations

import argparse
import concurrent.futures
import gzip
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

try:
    import brotli  # type: ignore
except (ImportError, OSError):
    brotli = None

try:
    import numpy as np  # type: ignore
except (ImportError, OSError):
    np = None

try:
    from PIL import Image, features  # type: ignore
    if not features.check("webp"):
        Image = None
except (ImportError, OSError):
    Image = None

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
ASSETS = ROOT / "assets"
DATA = ASSETS / "data"
CACHE_DIR = ROOT / ".build-cache"
DEFAULT_CONFIG = ROOT / "web-build.config.json"


def _load_required_assets_schema() -> int:
    pkg_path = ROOT / "package.json"
    if pkg_path.is_file():
        try:
            data = json.loads(pkg_path.read_text("utf-8"))
            return int(data.get("assetsSchemaVersion", 1))
        except (ValueError, TypeError, OSError):
            pass
    return 1


REQUIRED_ASSETS_SCHEMA = _load_required_assets_schema()

CORE_CSS = ["style.css", "item-details.css"]
CORE_JS = [
    "catalog.js",
    "resources.js",
    "recruit.js",
    "save.js",
    "layout.js",
    "canvas-size.js",
    "motion.js",
    "sound-map.js",
    "audio.js",
    "disc-card.js",
    "particle-scenes.js",
    "particles.js",
    "cover-info-data.js",
    "cover-info.js",
    "item-details.js",
    "changenote.js",
    "app.js",
]
PRESENTATION_CSS = [
    "receipt-motion.css",
    "conversion-motion.css",
    "result-motion.css",
    "card-glow.css",
    "reveal-motion.css",
]
PRESENTATION_JS = [
    "voices.js",
    "disc-scenes.js",
    "disc-intro-data.js",
    "disc-intro.js",
    "figure-layout.js",
    "travelers.js",
    "traveler.js",
    "result-beam-data.js",
    "result-beams.js",
    "card-glow-data.js",
    "card-glow.js",
]
LAZY_FILES = [
    "records.css",
    "records.js",
    "item-details-data.js",
    "trial-poses.js",
    "disc-surface.js",
    "disc-scenes.js",
]
BASE_CURRENCY_ITEMS = {1, 2, 4, 23, 24, 502, 503, 504, 514, 515, 516, 602, 603}
UI_RESIZE_SAFE_FILES = {
    "disc-emblem-shine.webp",
    "reveal-flash.webp",
    "bg_gacha_result.webp",
    "bg_gacha_character_5.webp",
    "bg_gacha_character_4.webp",
    "bg_gacha_character_3.webp",
}
UI_LARGE_NO_RESIZE_FILES = {
    "disc-reveal-fallback.webp",
    "fx_ui_gacha_circle_1.webp",
    "fx_ui_gacha_circle_2.webp",
    "reveal-new-shine.webp",
}
COMPRESSIBLE_EXTS = {".html", ".js", ".css", ".json"}
POOL_UI_RE = re.compile(r"^(?:tab|banner)_gacha_(\d+)(?:_|$)")
COVER_SFX_EVENT_RE = re.compile(r"^ui_recuit_cover\d+$")
NUMERIC_WEBP_RE = re.compile(r"^\d+\.webp$")
GLOBAL_JS_RE = re.compile(r"^\s*globalThis\.([A-Za-z0-9_$]+)\s*=\s*(.*);\s*$", re.S)
MOTION_REG_RE = re.compile(r"^\s*CoverMotion\.register\(\s*(\d+)\s*,\s*(.*)\)\s*;?\s*$", re.S)


def fmt_bytes(n: int) -> str:
    if n >= 1024 * 1024:
        return f"{n / (1024 * 1024):.2f} MB"
    if n >= 1024:
        return f"{n / 1024:.1f} KB"
    return f"{n} B"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def load_global_js(path: Path) -> tuple[str, object]:
    text = path.read_text("utf-8")
    m = GLOBAL_JS_RE.match(text)
    if not m:
        raise ValueError(f"Unsupported global JS format: {path}")
    return m.group(1), json.loads(m.group(2))


def dump_global_js(name: str, data: object) -> str:
    return f"globalThis.{name}={json.dumps(data, ensure_ascii=False, separators=(',', ':'))};\n"


def minify_css(text: str) -> str:
    # Remove block comments and blank/indented lines without altering selector combinators or calc().
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return "\n".join(lines) + "\n"


def first_pkg_item(packages: dict, pkg_id: int | None) -> int | None:
    if not pkg_id:
        return None
    entries = packages.get(str(pkg_id))
    return entries[0][0] if entries else None


def is_disc_pool(pool: dict) -> bool:
    return pool.get("StorageId") in (3, 4)


def require_assets() -> None:
    catalog_file = DATA / "catalog.js"
    if not catalog_file.is_file():
        print(
            f"[错误] 未检测到资产包（缺少 {catalog_file}）。请先从 Releases 下载资产包并解压到 assets/ 目录。",
            file=sys.stderr,
        )
        raise SystemExit(1)
    manifest_file = ASSETS / "manifest.json"
    if manifest_file.is_file():
        try:
            manifest = json.loads(manifest_file.read_text("utf-8"))
        except (ValueError, OSError) as exc:
            print(
                f"[错误] 资产包清单损坏（{manifest_file} 无法解析为 JSON: {exc}）。请重新解压或更新资产包。",
                file=sys.stderr,
            )
            raise SystemExit(1) from exc
        schema = manifest.get("schemaVersion") if isinstance(manifest, dict) else None
        if isinstance(schema, bool) or schema != REQUIRED_ASSETS_SCHEMA:
            print(
                f"[错误] 资产包结构版本不匹配（当前 schemaVersion={schema!r}，当前代码需要 {REQUIRED_ASSETS_SCHEMA}）。"
                "请从 Releases 更新对应版本的资产包。",
                file=sys.stderr,
            )
            raise SystemExit(1)


def list_pools() -> None:
    require_assets()
    _, catalog = load_global_js(DATA / "catalog.js")
    assert isinstance(catalog, dict)
    items = catalog["items"]
    packages = catalog["packages"]
    print(f"{'ID':>6}  {'Storage':>7}  {'Kind':<6}  {'Name':<20}  Featured")
    print("-" * 78)
    for p in catalog["pools"]:
        up_ids = []
        for k in ("ATypeUpPkg", "BTypeUpPkg", "AHistoryUpTypePKg"):
            for tid, _ in packages.get(str(p.get(k)), []):
                up_ids.append(items.get(str(tid), {}).get("name", str(tid)))
        kind = "秘纹" if is_disc_pool(p) else "旅人"
        hidden = " [默认隐藏]" if p["Id"] == 1001 else ""
        print(f"{p['Id']:>6}  {p['StorageId']:>7}  {kind:<6}  {p['Name']:<20}  {', '.join(up_ids)}{hidden}")


def select_pools(catalog: dict, pools_cfg: dict) -> list[dict]:
    all_pools = catalog["pools"]
    by_id = {p["Id"]: p for p in all_pools}
    include = pools_cfg.get("include", "all")
    exclude = set(int(x) for x in pools_cfg.get("exclude", [1001]))

    if include == "all":
        selected = [p for p in all_pools if p["Id"] not in exclude]
    elif isinstance(include, list):
        want = [int(x) for x in include]
        missing = [pid for pid in want if pid not in by_id]
        if missing:
            raise ValueError(f"Unknown pool IDs in config pools.include: {missing}")
        selected = [by_id[pid] for pid in want if pid not in exclude]
    else:
        raise ValueError(f"Invalid pools.include value: {include!r}")

    if not selected:
        raise ValueError("No pools selected after applying include/exclude rules.")
    return selected


def compute_dependencies(
    catalog: dict,
    art_manifest: dict,
    cover_info: dict,
    kept_pools: list[dict],
) -> dict:
    all_pools = catalog["pools"]
    packages = catalog["packages"]
    items = catalog["items"]
    conversions = catalog["conversions"]
    storage_map = catalog["storage"]
    types_map = catalog["types"]
    rewards = catalog["rewards"]

    kept_pool_ids = {p["Id"] for p in kept_pools}
    orig_covers = set(art_manifest["covers"])

    # Resolve cover source for each kept pool (supporting rerun pools that borrow an earlier cover).
    # cover_sources maps target_cover_id (int) -> source_cover_id (int)
    cover_sources: dict[int, int] = {}
    for p in kept_pools:
        pid = p["Id"]
        if str(pid) in orig_covers:
            cover_sources[pid] = pid
            continue
        if p.get("ATypeUpPkg"):
            up0 = first_pkg_item(packages, p["ATypeUpPkg"])
            for other in all_pools:
                if (
                    other["Name"] == p["Name"]
                    and first_pkg_item(packages, other.get("ATypeUpPkg")) == up0
                    and str(other["Id"]) in orig_covers
                ):
                    # If the original pool is already kept, app.js reuses its cover via repeat lookup.
                    if other["Id"] not in kept_pool_ids:
                        cover_sources[pid] = other["Id"]
                    break

    kept_pkg_ids: set[str] = set()
    kept_item_ids: set[int] = {tid for tid in BASE_CURRENCY_ITEMS if str(tid) in items}
    kept_storage_ids: set[str] = set()
    kept_type_ids: set[str] = set()

    for p in kept_pools:
        kept_storage_ids.add(str(p["StorageId"]))
        kept_type_ids.add(str(p["GachaType"]))
        for key in ("ATypePkg", "BTypePkg", "CTypePkg", "ATypeUpPkg", "BTypeUpPkg", "AHistoryUpTypePKg", "BGuaranteePkg"):
            pkg_id = p.get(key)
            if pkg_id:
                kept_pkg_ids.add(str(pkg_id))
                for tid, _ in packages.get(str(pkg_id), []):
                    kept_item_ids.add(int(tid))
        for key in ("GuaranteeTid", "SpecificTid", "ExtraGiveItemID"):
            tid = p.get(key)
            if tid and str(tid) in items:
                kept_item_ids.add(int(tid))

    kept_rewards = [r for r in rewards if r.get("GachaId") in kept_pool_ids]
    for r in kept_rewards:
        if str(r.get("Tid")) in items:
            kept_item_ids.add(int(r["Tid"]))

    for sid in kept_storage_ids:
        st = storage_map.get(sid, {})
        for key in ("DefaultId", "CostId"):
            tid = st.get(key)
            if tid and str(tid) in items:
                kept_item_ids.add(int(tid))
        for raw_json in (st.get("GiveItems"),):
            if raw_json:
                for tid in json.loads(raw_json):
                    if str(tid) in items:
                        kept_item_ids.add(int(tid))
        for raw_list in (st.get("OncePreferred"), st.get("TenTimesPreferred")):
            if raw_list:
                for entry in json.loads(raw_list):
                    for tid in entry:
                        if str(tid) in items:
                            kept_item_ids.add(int(tid))

    for tid_key in kept_type_ids:
        tdef = types_map.get(tid_key, {})
        for coin_id in tdef.get("CoinItem", []):
            if str(coin_id) in items:
                kept_item_ids.add(int(coin_id))

    # Cover-info icon references map back to items via item.icon.
    icon_to_item = {v["icon"]: int(k) for k, v in items.items() if "icon" in v}
    kept_cover_sprites: set[str] = set()
    kept_cover_icons: set[str] = set()
    for src_cid in set(cover_sources.values()):
        cdef = cover_info.get(str(src_cid))
        if not cdef:
            continue
        for node in cdef.get("nodes", []):
            if node.get("sprite"):
                kept_cover_sprites.add(node["sprite"])
            if node.get("icon"):
                kept_cover_icons.add(node["icon"])
                if node["icon"] in icon_to_item:
                    kept_item_ids.add(icon_to_item[node["icon"]])

    # Conversion targets (fragments & overflow vouchers) for every reachable item.
    for tid in list(kept_item_ids):
        conv = conversions.get(str(tid))
        if conv:
            for extra_id in (conv[0], conv[3]):
                if str(extra_id) in items:
                    kept_item_ids.add(int(extra_id))

    kept_char_ids = {tid for tid in kept_item_ids if items[str(tid)].get("character")}
    kept_disc_codes = {
        items[str(tid)]["icon"].replace("outfit_", "")
        for tid in kept_item_ids
        if not items[str(tid)].get("character") and items[str(tid)].get("icon", "").startswith("outfit_")
    }

    return {
        "kept_pool_ids": kept_pool_ids,
        "cover_sources": cover_sources,
        "kept_pkg_ids": kept_pkg_ids,
        "kept_item_ids": kept_item_ids,
        "kept_char_ids": kept_char_ids,
        "kept_disc_codes": kept_disc_codes,
        "kept_storage_ids": kept_storage_ids,
        "kept_type_ids": kept_type_ids,
        "kept_rewards": kept_rewards,
        "kept_cover_sprites": kept_cover_sprites,
        "kept_cover_icons": kept_cover_icons,
        "has_traveler_pool": any(not is_disc_pool(p) for p in kept_pools),
        "has_disc_pool": any(is_disc_pool(p) for p in kept_pools),
    }


def copy_file(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)


def copy_tree(src: Path, dst: Path) -> None:
    if not src.exists():
        return
    for p in src.rglob("*"):
        if p.is_file():
            copy_file(p, dst / p.relative_to(src))


def atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / f".{path.name}.tmp.{os.getpid()}.{threading.get_ident()}"
    tmp.write_bytes(data)
    os.replace(tmp, path)


def dilate_atlas_rgb(rgba: "np.ndarray", radius: int = 4) -> "np.ndarray":
    """Bleed opaque RGB outward into alpha==0 border pixels to prevent bilinear dark halos."""
    out = rgba.copy()
    h, w = out.shape[:2]
    valid = out[:, :, 3] > 0
    rgb = np.zeros((h, w, 3), dtype=np.uint16)
    rgb[valid] = out[valid, :3]
    for _ in range(radius):
        acc = np.zeros((h, w, 3), dtype=np.uint16)
        cnt = np.zeros((h, w), dtype=np.uint8)
        v = valid[:-1, :]
        acc[1:, :] += rgb[:-1, :] * v[:, :, None]
        cnt[1:, :] += v
        v = valid[1:, :]
        acc[:-1, :] += rgb[1:, :] * v[:, :, None]
        cnt[:-1, :] += v
        v = valid[:, :-1]
        acc[:, 1:] += rgb[:, :-1] * v[:, :, None]
        cnt[:, 1:] += v
        v = valid[:, 1:]
        acc[:, :-1] += rgb[:, 1:] * v[:, :, None]
        cnt[:, :-1] += v
        fill = (~valid) & (cnt > 0)
        if not fill.any():
            break
        rgb[fill] = acc[fill] // cnt[fill, None]
        valid[fill] = True
    out[:, :, :3] = rgb.astype(np.uint8)
    return out


def encode_avif_from_image(
    im: "Image.Image",
    quality: int,
    alpha_quality: int,
    speed: int = 6,
) -> bytes:
    with tempfile.TemporaryDirectory() as td:
        in_png = Path(td) / "in.png"
        out_avif = Path(td) / "out.avif"
        im.save(in_png, format="PNG", compress_level=1)
        cmd = [
            "avifenc",
            "-s",
            str(speed),
            "-q",
            str(quality),
            "--qalpha",
            str(alpha_quality),
            "-j",
            "1",
            str(in_png),
            str(out_avif),
        ]
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return out_avif.read_bytes()


def encode_traveler_atlas_bytes(
    src_bytes: bytes,
    quality: int,
    dilate_radius: int = 4,
    max_edge: int | None = None,
    webp_method: int = 6,
    avif_opts: dict | None = None,
) -> tuple[bytes, bytes | None]:
    im = Image.open(io.BytesIO(src_bytes)).convert("RGBA")
    arr = np.asarray(im)
    if max_edge and max(im.size) > max_edge:
        # Pre-bleed 2px before downscaling so Lanczos never pulls black alpha==0 RGB into edges.
        pre = dilate_atlas_rgb(arr, radius=2)
        scale = max_edge / max(im.size)
        im_resized = Image.fromarray(pre, "RGBA").resize(
            (max(1, round(im.width * scale)), max(1, round(im.height * scale))),
            Image.Resampling.LANCZOS,
        )
        arr = np.asarray(im_resized)
    dilated = dilate_atlas_rgb(arr, radius=dilate_radius)
    out_im = Image.fromarray(dilated, "RGBA")
    buf = io.BytesIO()
    out_im.save(
        buf,
        format="WEBP",
        quality=quality,
        method=webp_method,
        exact=True,
    )
    out = buf.getvalue()
    # Keep original lossless bytes if lossy is somehow not smaller
    webp_bytes = out if len(out) < len(src_bytes) else src_bytes
    avif_bytes = None
    if avif_opts and avif_opts.get("enabled"):
        cand = encode_avif_from_image(
            out_im,
            int(avif_opts.get("quality", 68)),
            int(avif_opts.get("alphaQuality", 86)),
            int(avif_opts.get("speed", 6)),
        )
        min_saving = float(avif_opts.get("minSavingRatio", 0.05))
        if len(cand) < len(webp_bytes) * (1.0 - min_saving):
            avif_bytes = cand
    return webp_bytes, avif_bytes


def _process_one_traveler(args: tuple) -> dict:
    src_dir_str, dst_dir_str, cache_dir_str, trav_cfg, img_cfg = args
    src_dir = Path(src_dir_str)
    dst_dir = Path(dst_dir_str)
    cache_dir = Path(cache_dir_str)
    dst_dir.mkdir(parents=True, exist_ok=True)

    atlas_q = trav_cfg.get("atlasQuality", 85)
    atlas_max_edge = trav_cfg.get("atlasMaxEdge")
    atlas_max_edge = int(atlas_max_edge) if atlas_max_edge else None
    dilate_radius = int(trav_cfg.get("dilateRadius", 4))
    idle_comp = str(trav_cfg.get("idleCompression", "gz")).lower()
    use_br = idle_comp == "br" and brotli is not None

    webp_method = int(img_cfg.get("webpMethod", 6)) if isinstance(img_cfg, dict) else 6
    raw_avif = img_cfg.get("avif") if isinstance(img_cfg, dict) else None
    avif_enabled = bool(isinstance(raw_avif, dict) and raw_avif.get("enabled"))
    avif_opts = (
        {
            "enabled": True,
            "quality": int(raw_avif.get("atlasQuality", raw_avif.get("defaultQuality", 68))),
            "alphaQuality": int(raw_avif.get("atlasAlphaQuality", raw_avif.get("defaultAlphaQuality", 86))),
            "speed": int(raw_avif.get("speed", 6)),
            "minSavingRatio": float(raw_avif.get("minSavingRatio", 0.05)),
        }
        if avif_enabled
        else None
    )

    orig_atlas = 0
    new_atlas = 0
    new_atlas_wire = 0
    avif_count = 0
    orig_idle = 0
    new_idle = 0
    cache_hits = 0
    cache_total = 0

    # 1. Process & fingerprint atlases (immutable cache safe)
    atlas_name_map: dict[str, str] = {}
    for p in sorted(src_dir.glob("atlas-*.webp")):
        src_bytes = p.read_bytes()
        orig_atlas += len(src_bytes)
        out_avif: bytes | None = None
        if (atlas_q and int(atlas_q) < 100) or atlas_max_edge or avif_opts:
            cache_total += 1
            meta = json.dumps(
                {
                    "op": "atlas_v3",
                    "q": int(atlas_q or 85),
                    "maxEdge": atlas_max_edge,
                    "r": dilate_radius,
                    "m": webp_method,
                    "exact": True,
                    "avif": avif_opts,
                },
                sort_keys=True,
            ).encode()
            key = hashlib.sha256(src_bytes + meta).hexdigest()[:24]
            cpath = cache_dir / f"atlas_{key}.webp"
            c_avif = cache_dir / f"atlas_{key}.webp.avif"
            c_noavif = cache_dir / f"atlas_{key}.noavif"
            if cpath.exists() and (not avif_opts or c_avif.exists() or c_noavif.exists()):
                out_bytes = cpath.read_bytes()
                if avif_opts and c_avif.exists():
                    out_avif = c_avif.read_bytes()
                cache_hits += 1
            else:
                out_bytes, out_avif = encode_traveler_atlas_bytes(
                    src_bytes, int(atlas_q or 85), dilate_radius, atlas_max_edge, webp_method, avif_opts
                )
                atomic_write_bytes(cpath, out_bytes)
                if avif_opts:
                    if out_avif is not None:
                        atomic_write_bytes(c_avif, out_avif)
                        c_noavif.unlink(missing_ok=True)
                    else:
                        atomic_write_bytes(c_noavif, b"")
                        c_avif.unlink(missing_ok=True)
        else:
            out_bytes = src_bytes
        fp_hash = sha256_bytes(out_bytes + (out_avif or b""))[:10]
        fp_name = f"{p.stem}.{fp_hash}{p.suffix}"
        (dst_dir / fp_name).write_bytes(out_bytes)
        if out_avif is not None:
            (dst_dir / f"{fp_name}.avif").write_bytes(out_avif)
            avif_count += 1
            new_atlas_wire += len(out_avif)
        else:
            new_atlas_wire += len(out_bytes)
        atlas_name_map[p.name] = fp_name
        new_atlas += len(out_bytes)

    # 2. Process & fingerprint scene.json + v3 idle data
    scene_path = src_dir / "scene.json"
    idle_path = src_dir / "idle.gz"
    scene_bytes = scene_path.read_bytes()
    idle_bytes = idle_path.read_bytes()
    orig_idle += len(idle_bytes)
    out_scene_obj = json.loads(scene_bytes.decode("utf-8"))
    if out_scene_obj.get("v") != 3:
        raise ValueError(f"Expected v3 traveler scene in {scene_path}, got v={out_scene_obj.get('v')!r}")

    if use_br:
        cache_total += 1
        meta = json.dumps({"op": "idle_v3_br", "br": 11, "gz": 9}, sort_keys=True).encode()
        key = hashlib.sha256(idle_bytes + meta).hexdigest()[:24]
        c_br = cache_dir / f"idle_v3_{key}.bin.br"
        c_gz = cache_dir / f"idle_v3_{key}.bin.gz"
        if c_br.exists() and c_gz.exists():
            out_br_bytes = c_br.read_bytes()
            out_gz_bytes = c_gz.read_bytes()
            raw_v3_blob = brotli.decompress(out_br_bytes)
            cache_hits += 1
        else:
            raw_v3_blob = gzip.decompress(idle_bytes)
            out_br_bytes = brotli.compress(raw_v3_blob, quality=11)
            out_gz_bytes = gzip.compress(raw_v3_blob, compresslevel=9, mtime=0)
            atomic_write_bytes(c_br, out_br_bytes)
            atomic_write_bytes(c_gz, out_gz_bytes)
        idle_fp = f"idle.{sha256_bytes(out_br_bytes)[:10]}.bin"
        out_scene_obj["idle"] = idle_fp
        (dst_dir / idle_fp).write_bytes(raw_v3_blob)
        (dst_dir / f"{idle_fp}.br").write_bytes(out_br_bytes)
        (dst_dir / f"{idle_fp}.gz").write_bytes(out_gz_bytes)
        new_idle += len(out_br_bytes)
    else:
        cache_total += 1
        meta = json.dumps({"op": "idle_v3_gz", "gz": 9}, sort_keys=True).encode()
        key = hashlib.sha256(idle_bytes + meta).hexdigest()[:24]
        c_idle = cache_dir / f"idle_v3_{key}.gz"
        if c_idle.exists():
            out_idle_bytes = c_idle.read_bytes()
            cache_hits += 1
        else:
            raw_v3_blob = gzip.decompress(idle_bytes)
            out_idle_bytes = gzip.compress(raw_v3_blob, compresslevel=9, mtime=0)
            atomic_write_bytes(c_idle, out_idle_bytes)
        idle_fp = f"idle.{sha256_bytes(out_idle_bytes)[:10]}.gz"
        out_scene_obj["idle"] = idle_fp
        (dst_dir / idle_fp).write_bytes(out_idle_bytes)
        new_idle += len(out_idle_bytes)

    if atlas_name_map and "textures" in out_scene_obj:
        out_scene_obj["textures"] = [atlas_name_map.get(t, t) for t in out_scene_obj["textures"]]
    out_scene_bytes = json.dumps(out_scene_obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    (dst_dir / "scene.json").write_bytes(out_scene_bytes)

    # Copy any unexpected extra files inside traveler dir
    for p in src_dir.iterdir():
        if p.is_file() and p.name not in ("scene.json", "idle.gz") and not p.name.startswith("atlas-"):
            copy_file(p, dst_dir / p.name)

    return {
        "orig_atlas": orig_atlas,
        "new_atlas": new_atlas,
        "new_atlas_wire": new_atlas_wire,
        "avif_count": avif_count,
        "orig_idle": orig_idle,
        "new_idle": new_idle,
        "cache_hits": cache_hits,
        "cache_total": cache_total,
    }


def build_travelers(
    char_ids: list[int],
    dist_assets: Path,
    trav_cfg: dict | bool | None,
    img_cfg: dict | bool | None = None,
) -> dict:
    src_root = ASSETS / "travelers"
    dst_root = dist_assets / "travelers"
    dirs = [src_root / str(cid) for cid in sorted(char_ids) if (src_root / str(cid)).is_dir()]
    summary = {
        "count": len(dirs),
        "orig_atlas": 0,
        "new_atlas": 0,
        "new_atlas_wire": 0,
        "avif_count": 0,
        "orig_idle": 0,
        "new_idle": 0,
        "cache_hits": 0,
        "cache_total": 0,
        "optimized": False,
    }
    if not dirs:
        return summary

    if isinstance(trav_cfg, dict) and trav_cfg and (np is None or Image is None):
        warn("旅人贴图优化需要 NumPy 和支持 WebP 的 Pillow，保留原始模型资源")
        trav_cfg = False
    if not trav_cfg or not isinstance(trav_cfg, dict):
        for d in dirs:
            copy_tree(d, dst_root / d.name)
            for p in d.glob("atlas-*.webp"):
                sz = p.stat().st_size
                summary["orig_atlas"] += sz
                summary["new_atlas"] += sz
                summary["new_atlas_wire"] += sz
            if (d / "idle.gz").exists():
                sz = (d / "idle.gz").stat().st_size
                summary["orig_idle"] += sz
                summary["new_idle"] += sz
        return summary

    summary["optimized"] = True
    cache_dir = CACHE_DIR / "travelers"
    cache_dir.mkdir(parents=True, exist_ok=True)
    jobs = [(str(d), str(dst_root / d.name), str(cache_dir), trav_cfg, img_cfg) for d in dirs]

    workers = min(os.cpu_count() or 4, 8, len(jobs))
    if workers > 1:
        with concurrent.futures.ProcessPoolExecutor(max_workers=workers) as ex:
            results = list(ex.map(_process_one_traveler, jobs))
    else:
        results = [_process_one_traveler(j) for j in jobs]

    for r in results:
        for k in ("orig_atlas", "new_atlas", "new_atlas_wire", "avif_count", "orig_idle", "new_idle", "cache_hits", "cache_total"):
            summary[k] += r[k]
    return summary


def _parse_bitrate_k(rate: str | int | None) -> int | None:
    if not rate:
        return None
    if isinstance(rate, int):
        return rate
    s = str(rate).strip().lower()
    if s.endswith("m"):
        return int(float(s[:-1]) * 1000)
    if s.endswith("k"):
        return int(float(s[:-1]))
    return int(s)


def _encode_one_mp4(args: tuple) -> dict:
    src_str, dst_str, cache_dir_str, media_cfg = args
    src = Path(src_str)
    dst = Path(dst_str)
    cache_dir = Path(cache_dir_str)
    dst.parent.mkdir(parents=True, exist_ok=True)

    src_bytes = src.read_bytes()
    orig_sz = len(src_bytes)

    max_w = int(media_cfg.get("maxWidth", 1920))
    crf = int(media_cfg.get("crf", 24))
    max_br = media_cfg.get("maxBitrate", "2500k")
    audio_br = str(media_cfg.get("audioBitrate", "128k"))
    preset = str(media_cfg.get("preset", "medium"))

    meta = json.dumps(
        {
            "op": "mp4_v1",
            "maxWidth": max_w,
            "crf": crf,
            "maxBitrate": max_br,
            "audioBitrate": audio_br,
            "preset": preset,
        },
        sort_keys=True,
    ).encode()
    key = hashlib.sha256(src_bytes + meta).hexdigest()[:24]
    cpath = cache_dir / f"mp4_{key}.mp4"

    if cpath.exists():
        out_bytes = cpath.read_bytes()
        dst.write_bytes(out_bytes)
        return {"orig": orig_sz, "new": len(out_bytes), "hit": 1}

    tmp_out = cache_dir / f".mp4_{key}.tmp.{os.getpid()}.{threading.get_ident()}.mp4"
    cmd = [
        "ffmpeg",
        "-y",
        "-v",
        "error",
        "-i",
        str(src),
        "-vf",
        f"scale='min({max_w},iw)':-2:flags=lanczos",
        "-c:v",
        "libx264",
        "-preset",
        preset,
        "-crf",
        str(crf),
        "-pix_fmt",
        "yuv420p",
        "-profile:v",
        "high",
        "-level",
        "4.1",
        "-threads",
        "2",
    ]
    max_k = _parse_bitrate_k(max_br)
    if max_k:
        cmd.extend(["-maxrate", f"{max_k}k", "-bufsize", f"{max_k * 2}k"])
    cmd.extend(
        [
            "-c:a",
            "aac",
            "-b:a",
            audio_br,
            "-ac",
            "2",
            "-movflags",
            "+faststart",
            str(tmp_out),
        ]
    )
    subprocess.run(cmd, check=True)
    enc_bytes = tmp_out.read_bytes()
    # Keep smaller of encoded vs original
    final_bytes = enc_bytes if len(enc_bytes) < orig_sz else src_bytes
    if final_bytes is enc_bytes:
        os.replace(tmp_out, cpath)
    else:
        tmp_out.unlink(missing_ok=True)
        atomic_write_bytes(cpath, final_bytes)
    dst.write_bytes(final_bytes)
    return {"orig": orig_sz, "new": len(final_bytes), "hit": 0}


def build_media(
    dist_assets: Path,
    media_cfg: dict | bool | None,
    prune: bool,
    has_traveler_pool: bool,
    has_disc_pool: bool,
) -> dict:
    src_media = ASSETS / "media"
    dst_media = dist_assets / "media"
    dst_media.mkdir(parents=True, exist_ok=True)

    cutscene_enabled = True
    reencode = False
    if isinstance(media_cfg, dict):
        cutscene_enabled = bool(media_cfg.get("cutscene", True))
        reencode = bool(media_cfg.get("reencode", True))
    elif media_cfg is False:
        cutscene_enabled = True
        reencode = False

    mp4_candidates: list[Path] = []
    for p in sorted(src_media.iterdir()):
        if not p.is_file():
            continue
        if p.suffix == ".m4a":
            copy_file(p, dst_media / p.name)
            continue
        if p.suffix == ".mp4":
            if prune:
                if p.name.startswith("gacha_disc") and not has_disc_pool:
                    continue
                if p.name.startswith("Gacha_") and not has_traveler_pool:
                    continue
            mp4_candidates.append(p)
        else:
            copy_file(p, dst_media / p.name)

    orig_total = sum(p.stat().st_size for p in mp4_candidates)
    summary = {
        "cutscene": cutscene_enabled,
        "reencoded": False,
        "count": len(mp4_candidates),
        "orig_bytes": orig_total,
        "new_bytes": 0,
        "cache_hits": 0,
    }
    if not cutscene_enabled:
        return summary

    if not mp4_candidates:
        return summary

    if reencode and not shutil.which("ffmpeg"):
        warn("未找到 FFmpeg，保留原始过场视频")
        reencode = False
    if not reencode:
        for p in mp4_candidates:
            copy_file(p, dst_media / p.name)
        summary["new_bytes"] = orig_total
        return summary

    summary["reencoded"] = True
    cache_dir = CACHE_DIR / "media"
    cache_dir.mkdir(parents=True, exist_ok=True)
    jobs = [(str(p), str(dst_media / p.name), str(cache_dir), media_cfg) for p in mp4_candidates]
    workers = min(max(1, (os.cpu_count() or 4) // 2), 4, len(jobs))
    if workers > 1:
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
            results = list(ex.map(_encode_one_mp4, jobs))
    else:
        results = [_encode_one_mp4(j) for j in jobs]

    summary["new_bytes"] = sum(r["new"] for r in results)
    summary["cache_hits"] = sum(r["hit"] for r in results)
    return summary


def collect_motion_9slice_paths(dist_assets: Path) -> set[Path]:
    """Return paths of motion/cover-sprite textures referenced with 9-slice borders."""
    protected: set[Path] = set()
    motion_root = dist_assets / "motion"
    sprites_dir = dist_assets / "cover-sprites"
    if not motion_root.exists():
        return protected
    for pool_dir in motion_root.iterdir():
        scene_js = pool_dir / "scene.js"
        if not scene_js.is_file():
            continue
        m = MOTION_REG_RE.match(scene_js.read_text("utf-8"))
        if not m:
            continue
        nodes = json.loads(m.group(2))[0]
        for node in nodes:
            if not node.get("border") or not node.get("tex"):
                continue
            tex = node["tex"]
            if node.get("shared"):
                protected.add((sprites_dir / f"{tex}.webp").resolve())
            else:
                protected.add((pool_dir / f"{tex}.webp").resolve())
    return protected


def icon_max_edge(stem: str, rules: dict | None) -> int | None:
    if not isinstance(rules, dict):
        return None
    if stem.startswith("outfit_"):
        if stem.endswith("_gacha"):
            val = rules.get("outfit_gacha")
        elif stem.endswith("_b"):
            val = rules.get("outfit_b")
        else:
            val = rules.get("outfit")
    elif stem.startswith("head_"):
        if stem.endswith("_GC"):
            val = rules.get("head_gc")
        elif stem.endswith("_S"):
            val = rules.get("head_s")
        else:
            val = None
    elif stem.startswith("item_"):
        val = rules.get("item")
    else:
        val = None
    return int(val) if val else None


def _optimize_one_image(args: tuple) -> dict:
    path_str, cache_dir_str, quality, alpha_quality, max_edge, webp_method, avif_opts = args
    p = Path(path_str)
    cache_dir = Path(cache_dir_str)
    raw = p.read_bytes()
    orig_sz = len(raw)

    meta = json.dumps(
        {
            "op": "img_v2",
            "q": quality,
            "aq": alpha_quality,
            "max": max_edge,
            "m": webp_method,
            "avif": avif_opts,
        },
        sort_keys=True,
    ).encode()
    key = hashlib.sha256(raw + meta).hexdigest()[:24]
    cpath = cache_dir / f"img_{key}.webp"
    c_avif = cache_dir / f"img_{key}.webp.avif"
    c_noavif = cache_dir / f"img_{key}.noavif"
    avif_sidecar = p.parent / f"{p.name}.avif"

    if cpath.exists() and (not avif_opts or c_avif.exists() or c_noavif.exists()):
        out_bytes = cpath.read_bytes()
        if len(out_bytes) < orig_sz:
            p.write_bytes(out_bytes)
            webp_sz = len(out_bytes)
        else:
            webp_sz = orig_sz
        if avif_opts and c_avif.exists():
            av_bytes = c_avif.read_bytes()
            avif_sidecar.write_bytes(av_bytes)
            return {"orig": orig_sz, "new": webp_sz, "wire": len(av_bytes), "avif": 1, "hit": 1}
        avif_sidecar.unlink(missing_ok=True)
        return {"orig": orig_sz, "new": webp_sz, "wire": webp_sz, "avif": 0, "hit": 1}

    im = Image.open(io.BytesIO(raw))
    resized = False
    if max_edge and max(im.size) > max_edge:
        scale = max_edge / max(im.size)
        im = im.resize(
            (max(1, round(im.width * scale)), max(1, round(im.height * scale))),
            Image.Resampling.LANCZOS,
        )
        resized = True
    buf = io.BytesIO()
    im.save(buf, format="WEBP", quality=quality, alpha_quality=alpha_quality, method=webp_method)
    enc = buf.getvalue()
    final_bytes = enc if (resized or len(enc) < orig_sz) else raw
    atomic_write_bytes(cpath, final_bytes)
    if final_bytes is enc:
        p.write_bytes(final_bytes)

    wire_sz = len(final_bytes)
    avif_emitted = 0
    if avif_opts and avif_opts.get("enabled"):
        av_cand = encode_avif_from_image(
            im,
            int(avif_opts["quality"]),
            int(avif_opts["alphaQuality"]),
            int(avif_opts["speed"]),
        )
        min_saving = float(avif_opts.get("minSavingRatio", 0.05))
        if len(av_cand) < len(final_bytes) * (1.0 - min_saving):
            atomic_write_bytes(c_avif, av_cand)
            c_noavif.unlink(missing_ok=True)
            avif_sidecar.write_bytes(av_cand)
            wire_sz = len(av_cand)
            avif_emitted = 1
        else:
            atomic_write_bytes(c_noavif, b"")
            c_avif.unlink(missing_ok=True)
            avif_sidecar.unlink(missing_ok=True)

    return {"orig": orig_sz, "new": len(final_bytes), "wire": wire_sz, "avif": avif_emitted, "hit": 0}


def optimize_images(dist_assets: Path, img_cfg: dict | bool | None) -> dict:
    summary = {
        "enabled": False,
        "count": 0,
        "orig_bytes": 0,
        "new_bytes": 0,
        "wire_bytes": 0,
        "avif_count": 0,
        "cache_hits": 0,
        "backdrop_widths": {},
    }
    if not img_cfg or not isinstance(img_cfg, dict):
        return summary
    if Image is None:
        warn("未找到支持 WebP 的 Pillow，保留原始图片")
        return summary

    webp_method = int(img_cfg.get("webpMethod", 6))
    raw_avif = img_cfg.get("avif")
    avif_enabled = bool(isinstance(raw_avif, dict) and raw_avif.get("enabled"))

    def avif_opts_for(folder: str) -> dict | None:
        if not avif_enabled:
            return None
        default_q = int(raw_avif.get("defaultQuality", 68))
        default_aq = int(raw_avif.get("defaultAlphaQuality", 86))
        if folder == "figures":
            q = int(raw_avif.get("figureQuality", default_q))
        elif folder == "backdrops":
            q = int(raw_avif.get("backdropQuality", default_q))
        else:
            q = default_q
        return {
            "enabled": True,
            "quality": q,
            "alphaQuality": default_aq,
            "speed": int(raw_avif.get("speed", 6)),
            "minSavingRatio": float(raw_avif.get("minSavingRatio", 0.05)),
        }

    def opt_edge(key: str, default: int | None = None) -> int | None:
        val = img_cfg.get(key, default)
        return int(val) if val else None

    aq = int(img_cfg.get("alphaQuality", 90))
    motion_q = int(img_cfg.get("motionQuality", img_cfg.get("uiQuality", 84)))
    details_q = int(img_cfg.get("detailsQuality", img_cfg.get("uiQuality", 80)))
    ui_large_q = int(img_cfg.get("uiLargeQuality", 82))
    ui_large_edge = opt_edge("uiLargeMaxEdge")
    icon_rules = img_cfg.get("iconRules")
    nine_slice = collect_motion_9slice_paths(dist_assets)

    # Record original backdrop widths before downscaling so app.js preserves exact CSS sizing.
    backdrop_edge = opt_edge("backdropMaxEdge")
    bd_dir = dist_assets / "backdrops"
    if backdrop_edge and bd_dir.exists():
        for p in sorted(bd_dir.glob("*.webp")):
            with Image.open(p) as im:
                summary["backdrop_widths"][p.stem] = im.width

    # Folder tier map: (folder_name, quality, max_edge_override)
    tiers = [
        ("art", int(img_cfg.get("artQuality", 80)), opt_edge("maxEdge", 960)),
        ("backdrops", int(img_cfg.get("backdropQuality", 78)), backdrop_edge),
        ("covers", int(img_cfg.get("coverQuality", 80)), opt_edge("coverMaxEdge")),
        ("logos", int(img_cfg.get("logoQuality", 85)), None),
        ("motion", motion_q, opt_edge("motionMaxEdge")),
        ("cover-sprites", motion_q, opt_edge("motionMaxEdge")),
        ("details", details_q, opt_edge("detailsMaxEdge", 960)),
        ("figures", int(img_cfg.get("figureQuality", img_cfg.get("uiQuality", 75))), opt_edge("figureMaxEdge")),
        ("discs", int(img_cfg.get("discQuality", img_cfg.get("uiQuality", 82))), opt_edge("discMaxEdge")),
        ("icons", int(img_cfg.get("uiQuality", 82)), None),
    ]

    cache_dir = CACHE_DIR / "images"
    cache_dir.mkdir(parents=True, exist_ok=True)
    jobs: list[tuple] = []
    for folder, q, edge in tiers:
        av = avif_opts_for(folder)
        if q >= 100 and not edge and not av and folder != "icons":
            continue
        fdir = dist_assets / folder
        if not fdir.exists():
            continue
        for p in sorted(fdir.rglob("*.webp")):
            if not p.is_file():
                continue
            if folder == "discs" and p.parent.name == "common":
                continue
            if folder == "details" and not NUMERIC_WEBP_RE.match(p.name):
                continue
            file_edge = edge
            if folder in ("motion", "cover-sprites") and p.resolve() in nine_slice:
                file_edge = None
            elif folder == "icons":
                file_edge = icon_max_edge(p.stem, icon_rules)
            jobs.append((str(p), str(cache_dir), q, aq, file_edge, webp_method, av))

    # Large decorative UI textures (excluding 9-slice border-image chrome & shader noise)
    ui_dir = dist_assets / "ui"
    ui_av = avif_opts_for("ui")
    if ui_dir.exists() and (ui_large_q < 100 or ui_large_edge or ui_av):
        for name in sorted(UI_RESIZE_SAFE_FILES):
            p = ui_dir / name
            if p.is_file():
                jobs.append((str(p), str(cache_dir), ui_large_q, aq, ui_large_edge, webp_method, ui_av))
        for name in sorted(UI_LARGE_NO_RESIZE_FILES):
            p = ui_dir / name
            if p.is_file():
                jobs.append((str(p), str(cache_dir), ui_large_q, aq, None, webp_method, ui_av))

    if not jobs:
        return summary

    summary["enabled"] = True
    summary["count"] = len(jobs)
    workers = min(os.cpu_count() or 4, 8, len(jobs))
    if workers > 1:
        with concurrent.futures.ProcessPoolExecutor(max_workers=workers) as ex:
            results = list(ex.map(_optimize_one_image, jobs))
    else:
        results = [_optimize_one_image(j) for j in jobs]

    summary["orig_bytes"] = sum(r["orig"] for r in results)
    summary["new_bytes"] = sum(r["new"] for r in results)
    summary["wire_bytes"] = sum(r["wire"] for r in results)
    summary["avif_count"] = sum(r["avif"] for r in results)
    summary["cache_hits"] = sum(r["hit"] for r in results)
    return summary


def _encode_one_audio(args: tuple) -> dict:
    path_str, cache_dir_str, bitrate, channels, sample_rate = args
    p = Path(path_str)
    cache_dir = Path(cache_dir_str)
    raw = p.read_bytes()
    orig_sz = len(raw)

    meta = json.dumps(
        {"op": "m4a_v3", "b": bitrate, "ac": channels, "ar": sample_rate},
        sort_keys=True,
    ).encode()
    key = hashlib.sha256(raw + meta).hexdigest()[:24]
    cpath = cache_dir / f"aud_{key}.m4a"
    if cpath.exists():
        out_bytes = cpath.read_bytes()
        if len(out_bytes) < orig_sz:
            p.write_bytes(out_bytes)
            return {"orig": orig_sz, "new": len(out_bytes), "hit": 1}
        return {"orig": orig_sz, "new": orig_sz, "hit": 1}

    tmp_out = cache_dir / f".aud_{key}.tmp.{os.getpid()}.{threading.get_ident()}.m4a"
    cmd = [
        "ffmpeg",
        "-y",
        "-v",
        "error",
        "-i",
        str(p),
        "-vn",
        "-c:a",
        "aac",
        "-b:a",
        bitrate,
    ]
    if channels:
        cmd.extend(["-ac", str(channels)])
    if sample_rate:
        cmd.extend(["-ar", str(sample_rate)])
    cmd.extend(["-movflags", "+faststart", str(tmp_out)])
    subprocess.run(cmd, check=True)
    enc = tmp_out.read_bytes()
    final_bytes = enc if len(enc) < orig_sz else raw
    if final_bytes is enc:
        os.replace(tmp_out, cpath)
        p.write_bytes(final_bytes)
    else:
        tmp_out.unlink(missing_ok=True)
        atomic_write_bytes(cpath, final_bytes)
    return {"orig": orig_sz, "new": len(final_bytes), "hit": 0}


def optimize_audio(dist_assets: Path, audio_cfg: dict | bool | None) -> dict:
    summary = {"enabled": False, "count": 0, "orig_bytes": 0, "new_bytes": 0, "cache_hits": 0}
    if not isinstance(audio_cfg, dict) or not audio_cfg.get("reencode", False):
        return summary
    if shutil.which("ffmpeg") is None:
        warn("未找到 FFmpeg，保留原始音频")
        return summary

    default_br = str(audio_cfg.get("bitrate", "64k"))
    bgm_br = str(audio_cfg.get("bgmBitrate", default_br))
    sfx_br = str(audio_cfg.get("sfxBitrate", "56k"))
    voice_br = str(audio_cfg.get("voiceBitrate", "40k"))
    voice_ac = 1 if audio_cfg.get("voiceMono", True) else None
    voice_sr = audio_cfg.get("voiceSampleRate")
    voice_sr = int(voice_sr) if voice_sr else None

    folder_rules = [
        ("media", bgm_br, None, None),
        ("sfx", sfx_br, None, None),
        ("voices", voice_br, voice_ac, voice_sr),
    ]
    cache_dir = CACHE_DIR / "audio"
    cache_dir.mkdir(parents=True, exist_ok=True)
    jobs: list[tuple] = []
    for folder, br, ac, sr in folder_rules:
        fdir = dist_assets / folder
        if not fdir.exists():
            continue
        for p in sorted(fdir.glob("*.m4a")):
            jobs.append((str(p), str(cache_dir), br, ac, sr))
    if not jobs:
        return summary

    summary["enabled"] = True
    summary["count"] = len(jobs)
    workers = min(os.cpu_count() or 4, 6, len(jobs))
    if workers > 1:
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
            results = list(ex.map(_encode_one_audio, jobs))
    else:
        results = [_encode_one_audio(j) for j in jobs]

    summary["orig_bytes"] = sum(r["orig"] for r in results)
    summary["new_bytes"] = sum(r["new"] for r in results)
    summary["cache_hits"] = sum(r["hit"] for r in results)
    return summary


def collect_motion_shared_sprites(motion_dir: Path) -> set[str]:
    sprites: set[str] = set()
    scene_js = motion_dir / "scene.js"
    if not scene_js.exists():
        return sprites
    m = MOTION_REG_RE.match(scene_js.read_text("utf-8"))
    if not m:
        return sprites
    raw_nodes = json.loads(m.group(2))[0]
    for node in raw_nodes:
        if node.get("shared") and node.get("tex"):
            sprites.add(node["tex"])
    return sprites


def copy_motion_dir(src_dir: Path, dst_dir: Path, target_id: int) -> None:
    dst_dir.mkdir(parents=True, exist_ok=True)
    for p in src_dir.iterdir():
        if not p.is_file():
            continue
        if p.name == "scene.js":
            text = p.read_text("utf-8")
            m = MOTION_REG_RE.match(text)
            if m:
                payload = json.loads(m.group(2))
                rewritten = f"CoverMotion.register({target_id},{json.dumps(payload, ensure_ascii=False, separators=(',', ':'))});\n"
                (dst_dir / "scene.js").write_text(rewritten, "utf-8")
                continue
        copy_file(p, dst_dir / p.name)


def dedupe_motion_and_sprites(
    dist_assets: Path,
    cover_info_data: dict,
    img_cfg: dict | bool | None = None,
) -> tuple[int, int]:
    """Deduplicate identical .webp files across motion/* and cover-sprites/."""
    sprites_dir = dist_assets / "cover-sprites"
    motion_root = dist_assets / "motion"
    sprites_dir.mkdir(parents=True, exist_ok=True)

    # Mix cover-sprite compression settings into the immutable d_<hash> filename so
    # changing image quality invalidates immutable browser/CDN caches.
    img_tag = ""
    if isinstance(img_cfg, dict):
        q = int(img_cfg.get("motionQuality", img_cfg.get("uiQuality", 85)))
        aq = int(img_cfg.get("alphaQuality", 90))
        m_edge = img_cfg.get("motionMaxEdge")
        wm = int(img_cfg.get("webpMethod", 6))
        av = img_cfg.get("avif")
        av_tag = json.dumps(av, sort_keys=True) if isinstance(av, dict) and av.get("enabled") else ""
        if q < 100 or m_edge or av_tag:
            img_tag = f"|img_v2:q={q},aq={aq},edge={m_edge},m={wm},av={av_tag}"

    by_hash: dict[str, list[Path]] = {}
    candidates: list[Path] = []
    if sprites_dir.exists():
        candidates.extend(sorted(sprites_dir.glob("*.webp")))
    if motion_root.exists():
        for pool_dir in sorted(motion_root.iterdir()):
            if pool_dir.is_dir():
                candidates.extend(sorted(pool_dir.glob("*.webp")))

    for path in candidates:
        by_hash.setdefault(sha256_file(path), []).append(path)

    # Map relative path -> canonical deduped sprite stem (in cover-sprites/)
    remap: dict[Path, str] = {}
    sprite_stem_remap: dict[str, str] = {}
    removed_files = 0
    saved_bytes = 0

    for digest, paths in by_hash.items():
        if len(paths) < 2:
            continue
        name_hash = sha256_bytes((digest + img_tag).encode("utf-8"))[:12] if img_tag else digest[:12]
        canonical_stem = f"d_{name_hash}"
        canonical_path = sprites_dir / f"{canonical_stem}.webp"
        if not canonical_path.exists():
            shutil.copy2(paths[0], canonical_path)
        size = paths[0].stat().st_size
        unlinked = 0
        for p in paths:
            remap[p] = canonical_stem
            if p.parent == sprites_dir:
                sprite_stem_remap[p.stem] = canonical_stem
            if p != canonical_path and p.exists():
                p.unlink()
                unlinked += 1
        net_removed = max(0, unlinked - 1)
        removed_files += net_removed
        saved_bytes += size * net_removed

    if not remap:
        return 0, 0

    # Rewrite cover-info-data sprite references.
    if sprite_stem_remap:
        for cdef in cover_info_data.values():
            for node in cdef.get("nodes", []):
                sp = node.get("sprite")
                if sp in sprite_stem_remap:
                    node["sprite"] = sprite_stem_remap[sp]

    # Rewrite motion/*/scene.js nodes whose texture was deduplicated.
    if motion_root.exists():
        for pool_dir in sorted(motion_root.iterdir()):
            scene_js = pool_dir / "scene.js"
            if not scene_js.exists():
                continue
            m = MOTION_REG_RE.match(scene_js.read_text("utf-8"))
            if not m:
                continue
            reg_id = int(m.group(1))
            payload = json.loads(m.group(2))
            nodes = payload[0]
            changed = False
            for node in nodes:
                tex = node.get("tex")
                if not tex:
                    continue
                if node.get("shared"):
                    if tex in sprite_stem_remap:
                        node["tex"] = sprite_stem_remap[tex]
                        changed = True
                else:
                    local_file = pool_dir / f"{tex}.webp"
                    if local_file in remap:
                        node["tex"] = remap[local_file]
                        node["shared"] = 1
                        changed = True
            if changed:
                scene_js.write_text(
                    f"CoverMotion.register({reg_id},{json.dumps(payload, ensure_ascii=False, separators=(',', ':'))});\n",
                    "utf-8",
                )

    return removed_files, saved_bytes


def write_fingerprinted(out_dir: Path, base_name: str, ext: str, content: str) -> str:
    raw = content.encode("utf-8")
    digest = sha256_bytes(raw)[:10]
    filename = f"{base_name}.{digest}{ext}"
    (out_dir / filename).write_bytes(raw)
    return filename


def precompress_tree(out_dir: Path, formats: list[str]) -> tuple[int, int, int]:
    count = 0
    raw_total = 0
    br_total = 0
    for p in sorted(out_dir.rglob("*")):
        if not p.is_file() or p.suffix not in COMPRESSIBLE_EXTS:
            continue
        data = p.read_bytes()
        if len(data) < 1024:
            continue
        count += 1
        raw_total += len(data)
        if "br" in formats and brotli is not None:
            compressed = brotli.compress(data, quality=11)
            (p.parent / (p.name + ".br")).write_bytes(compressed)
            br_total += len(compressed)
        if "gz" in formats:
            compressed_gz = gzip.compress(data, compresslevel=9, mtime=0)
            (p.parent / (p.name + ".gz")).write_bytes(compressed_gz)
    return count, raw_total, br_total


def dir_stats(root: Path, ignore_sidecars: bool = False) -> tuple[int, int, int]:
    files = 0
    total_fallback = 0
    total_modern = 0
    for p in root.rglob("*"):
        if not p.is_file():
            continue
        if ignore_sidecars and p.name.endswith((".br", ".js.gz", ".css.gz", ".html.gz", ".json.gz", ".bin.gz", ".webp.avif")):
            continue
        files += 1
        sz = p.stat().st_size
        if ignore_sidecars and p.suffix in (".bin", ".js", ".css", ".html", ".json"):
            br = p.parent / (p.name + ".br")
            if br.exists():
                sz = br.stat().st_size
        total_fallback += sz
        if ignore_sidecars and p.suffix == ".webp":
            av = p.parent / (p.name + ".avif")
            if av.exists():
                total_modern += av.stat().st_size
                continue
        total_modern += sz
    return files, total_fallback, total_modern


def warn(message: str) -> None:
    print(f"[警告] {message}", file=sys.stderr)


def build(config_path: Path, disable_cutscene_override: bool = False) -> None:
    t0 = time.perf_counter()
    cfg = json.loads(config_path.read_text("utf-8"))
    images = cfg.get("images")
    avif = images.get("avif") if isinstance(images, dict) else None
    if isinstance(avif, dict) and avif.get("enabled") and not shutil.which("avifenc"):
        warn("未找到 avifenc，使用 WebP")
        avif["enabled"] = False

    pre_formats = cfg.get("precompress", ["br", "gz"])
    travelers = cfg.get("travelers")
    idle_br = isinstance(travelers, dict) and str(travelers.get("idleCompression")).lower() == "br"
    if brotli is None and ("br" in pre_formats or idle_br):
        warn("未找到 Brotli，改用 gzip")
        if "br" in pre_formats:
            pre_formats = ["gz"]

    if disable_cutscene_override:
        media_block = dict(cfg.get("media") or {}) if isinstance(cfg.get("media"), dict) else {}
        media_block["cutscene"] = False
        cfg["media"] = media_block
    out_dir = (ROOT / cfg.get("outDir", "dist")).resolve()
    if out_dir in (PUBLIC.resolve(), ASSETS.resolve(), ROOT.resolve()):
        raise ValueError(f"Refusing to overwrite protected directory: {out_dir}")

    # Load structured JS datasets from assets/data/
    require_assets()
    _, catalog = load_global_js(DATA / "catalog.js")
    _, art_manifest = load_global_js(DATA / "resources.js")
    _, travelers_list = load_global_js(DATA / "travelers.js")
    _, voices_list = load_global_js(DATA / "voices.js")
    _, figure_layout = load_global_js(DATA / "figure-layout.js")
    _, item_details = load_global_js(DATA / "item-details-data.js")
    _, trial_poses = load_global_js(DATA / "trial-poses.js")
    _, disc_scenes = load_global_js(DATA / "disc-scenes.js")
    _, layout_data = load_global_js(DATA / "layout.js")
    _, cover_info_data = load_global_js(DATA / "cover-info-data.js")
    _, sound_map = load_global_js(DATA / "sound-map.js")

    pools_cfg = cfg.get("pools", {})
    kept_pools = select_pools(catalog, pools_cfg)
    prune = bool(pools_cfg.get("pruneUnusedAssets", True))

    deps = compute_dependencies(catalog, art_manifest, cover_info_data, kept_pools)
    kept_pool_ids = deps["kept_pool_ids"]
    cover_sources = deps["cover_sources"]

    # Clean output directory
    if out_dir.exists():
        shutil.rmtree(out_dir)
    dist_assets = out_dir / "assets"
    dist_assets.mkdir(parents=True, exist_ok=True)

    # Copy assets (either pruned by pool dependency graph or full copy)
    trav_cfg = cfg.get("travelers")
    media_cfg = cfg.get("media")
    if not prune:
        for p in ASSETS.iterdir():
            if p.name in ("data", "manifest.json", "travelers", "media"):
                continue
            if p.is_dir():
                copy_tree(p, dist_assets / p.name)
            elif p.is_file():
                copy_file(p, dist_assets / p.name)
        trav_stats = build_travelers([int(x) for x in travelers_list], dist_assets, trav_cfg, cfg.get("images"))
        media_stats = build_media(dist_assets, media_cfg, False, True, True)
        out_catalog = dict(catalog)
        out_catalog["pools"] = kept_pools
        out_travelers = travelers_list
        out_voices = voices_list
        out_figure_layout = figure_layout
        out_item_details = item_details
        out_trial_poses = trial_poses
        out_disc_scenes = disc_scenes
        out_layout = layout_data
        out_cover_info = cover_info_data
        out_sound_map = sound_map
    else:
        kept_char_ids = deps["kept_char_ids"]
        kept_disc_codes = deps["kept_disc_codes"]
        kept_item_ids = deps["kept_item_ids"]
        items = catalog["items"]

        # 1. Covers, logos, motion (with rerun cover aliasing)
        motion_shared_sprites = set(deps["kept_cover_sprites"])
        out_layout: dict = {}
        out_cover_info: dict = {}
        for target_cid, src_cid in cover_sources.items():
            src_cover = ASSETS / "covers" / f"{src_cid}.webp"
            if src_cover.exists():
                copy_file(src_cover, dist_assets / "covers" / f"{target_cid}.webp")
            src_logo = ASSETS / "logos" / f"{src_cid}.webp"
            if src_logo.exists():
                copy_file(src_logo, dist_assets / "logos" / f"{target_cid}.webp")
            src_motion = ASSETS / "motion" / str(src_cid)
            if src_motion.exists():
                motion_shared_sprites |= collect_motion_shared_sprites(src_motion)
                copy_motion_dir(src_motion, dist_assets / "motion" / str(target_cid), target_cid)
            if str(src_cid) in layout_data:
                out_layout[str(target_cid)] = layout_data[str(src_cid)]
            if str(src_cid) in cover_info_data:
                out_cover_info[str(target_cid)] = json.loads(json.dumps(cover_info_data[str(src_cid)]))

        # 2. Cover sprites
        for sp in motion_shared_sprites:
            src = ASSETS / "cover-sprites" / f"{sp}.webp"
            if src.exists():
                copy_file(src, dist_assets / "cover-sprites" / f"{sp}.webp")

        # 3. Travelers (optimized in parallel with incremental cache), figures, voices, backdrops
        trav_stats = build_travelers(sorted(kept_char_ids), dist_assets, trav_cfg, cfg.get("images"))
        kept_backdrops: set[str] = set()
        for cid in kept_char_ids:
            fig = ASSETS / "figures" / f"{cid}.webp"
            if fig.exists():
                copy_file(fig, dist_assets / "figures" / f"{cid}.webp")
            for vfile in (ASSETS / "voices").glob(f"vo_{cid}_*.m4a"):
                copy_file(vfile, dist_assets / "voices" / vfile.name)
            bd = items[str(cid)].get("revealBackdrop")
            if bd:
                kept_backdrops.add(bd)
        for bd in kept_backdrops:
            src = ASSETS / "backdrops" / f"{bd}.webp"
            if src.exists():
                copy_file(src, dist_assets / "backdrops" / f"{bd}.webp")

        # 4. Discs & art
        if kept_disc_codes and (ASSETS / "discs/common").exists():
            copy_tree(ASSETS / "discs/common", dist_assets / "discs/common")
        for code in kept_disc_codes:
            ddir = ASSETS / "discs" / code
            if ddir.exists():
                copy_tree(ddir, dist_assets / "discs" / code)
            art_file = ASSETS / "art" / f"{code}_B.webp"
            if art_file.exists():
                copy_file(art_file, dist_assets / "art" / art_file.name)
        for cid in kept_char_ids:
            # Skip unreachable *_CG.webp when a standing figure already exists for this traveler.
            if (ASSETS / "figures" / f"{cid}.webp").exists():
                continue
            art_file = ASSETS / "art" / f"{cid}01_CG.webp"
            if art_file.exists():
                copy_file(art_file, dist_assets / "art" / art_file.name)

        # 5. Details (keep all non-numeric UI files + kept item detail skins)
        kept_skins = {
            str(item_details[str(tid)].get("skin"))
            for tid in kept_item_ids
            if str(tid) in item_details and item_details[str(tid)].get("skin")
        }
        for p in (ASSETS / "details").iterdir():
            if not p.is_file():
                continue
            if NUMERIC_WEBP_RE.match(p.name):
                stem = p.stem
                if stem in kept_skins or (stem.endswith("02") and int(stem[:-2]) in kept_char_ids):
                    copy_file(p, dist_assets / "details" / p.name)
            else:
                copy_file(p, dist_assets / "details" / p.name)

        # 6. Icons (including derived _GC / _S character icons and _gacha / _b disc icons)
        kept_icons = set(deps["kept_cover_icons"]) | {"item_502"}
        for tid in kept_item_ids:
            it = items[str(tid)]
            icon_name = it.get("icon")
            if icon_name:
                kept_icons.add(icon_name)
                if it.get("character"):
                    kept_icons.add(re.sub(r"_XXL$", "_GC", icon_name))
                    kept_icons.add(re.sub(r"_XXL$", "_S", icon_name))
                    kept_icons.add(f"head_{tid}01_GC")
                elif icon_name.startswith("outfit_"):
                    kept_icons.add(icon_name + "_gacha")
                    kept_icons.add(icon_name + "_b")
            if it.get("smallIcon"):
                kept_icons.add(it["smallIcon"])
        for p in kept_pools:
            for key in ("BannerRes", "Icon"):
                if p.get(key):
                    kept_icons.add(p[key])
        for name in kept_icons:
            src = ASSETS / "icons" / f"{name}.webp"
            if src.exists():
                copy_file(src, dist_assets / "icons" / f"{name}.webp")

        # 7. UI (prune tab_gacha_<id>* / banner_gacha_<id>* of excluded pools)
        for p in (ASSETS / "ui").iterdir():
            if not p.is_file():
                continue
            m = POOL_UI_RE.match(p.stem)
            if m and int(m.group(1)) not in kept_pool_ids:
                continue
            copy_file(p, dist_assets / "ui" / p.name)

        # 8. Media (music always; traveler/disc MP4s re-encoded or omitted per config)
        media_stats = build_media(
            dist_assets,
            media_cfg,
            True,
            deps["has_traveler_pool"],
            deps["has_disc_pool"],
        )

        # 9. Prune cover SFX by kept pools' Voice events & copy shared lightweight folders
        kept_cover_voices = {p.get("Voice") for p in kept_pools if p.get("Voice")}
        out_sfx_events = {
            k: v
            for k, v in sound_map["events"].items()
            if not COVER_SFX_EVENT_RE.match(k) or k in kept_cover_voices
        }
        kept_sound_ids = {
            str(act["play"])
            for acts in out_sfx_events.values()
            for act in acts
            if "play" in act
        }
        out_sfx_sounds = {k: v for k, v in sound_map["sounds"].items() if k in kept_sound_ids}
        out_sound_map = {
            "events": out_sfx_events,
            "sounds": out_sfx_sounds,
            "music": sound_map["music"],
        }
        kept_sfx_files = {f"{snd['file']}.m4a" for snd in out_sfx_sounds.values()}
        src_sfx = ASSETS / "sfx"
        if src_sfx.exists():
            for p in src_sfx.iterdir():
                if p.is_file() and p.name in kept_sfx_files:
                    copy_file(p, dist_assets / "sfx" / p.name)
        for folder in ("particles", "conversion", "receipt"):
            copy_tree(ASSETS / folder, dist_assets / folder)

        # 10. Prune structured JS datasets
        out_catalog = {
            "conversions": {k: v for k, v in catalog["conversions"].items() if int(k) in kept_item_ids},
            "pools": kept_pools,
            "packages": {k: v for k, v in catalog["packages"].items() if k in deps["kept_pkg_ids"]},
            "items": {k: v for k, v in catalog["items"].items() if int(k) in kept_item_ids},
            "types": {k: v for k, v in catalog["types"].items() if k in deps["kept_type_ids"]},
            "rewards": deps["kept_rewards"],
            "storage": {k: v for k, v in catalog["storage"].items() if k in deps["kept_storage_ids"]},
            "curves": catalog["curves"],
            "coverText": catalog["coverText"],
        }
        out_travelers = [cid for cid in travelers_list if cid in kept_char_ids]
        out_voices = [v for v in voices_list if int(v.split("_")[1]) in kept_char_ids]
        out_figure_layout = {k: v for k, v in figure_layout.items() if int(k) in kept_char_ids}
        out_item_details = {k: v for k, v in item_details.items() if int(k) in kept_item_ids}
        out_trial_poses = {
            k: v for k, v in trial_poses.items() if k.endswith("02") and int(k[:-2]) in kept_char_ids
        }
        out_disc_scenes = {
            "cards": {
                k: v for k, v in disc_scenes["cards"].items() if k == "common" or k in kept_disc_codes
            },
        }
        if "focal" in disc_scenes:
            out_disc_scenes["focal"] = disc_scenes["focal"]

    # Content-hash deduplication across motion/* and cover-sprites/
    dedup_files, dedup_bytes = (0, 0)
    if cfg.get("dedupe", True):
        dedup_files, dedup_bytes = dedupe_motion_and_sprites(dist_assets, out_cover_info, images if Image is not None else None)

    # Tiered static WebP re-compression (after dedupe so duplicates are never compressed twice)
    img_stats = optimize_images(dist_assets, cfg.get("images"))

    # Optional audio re-encoding
    audio_stats = optimize_audio(dist_assets, cfg.get("audio"))

    # Rebuild RECRUIT_ART manifest strictly from emitted dist/assets/
    out_art_manifest = {}
    for folder in ("art", "covers", "figures", "icons", "logos"):
        fdir = dist_assets / folder
        out_art_manifest[folder] = sorted(p.stem for p in fdir.glob("*.webp")) if fdir.exists() else []

    # Prepare in-memory virtual files for all generated JS datasets
    generated_js: dict[str, str] = {
        "catalog.js": dump_global_js("RECRUIT", out_catalog),
        "resources.js": dump_global_js("RECRUIT_ART", out_art_manifest),
        "travelers.js": dump_global_js("RECRUIT_TRAVELERS", out_travelers),
        "voices.js": dump_global_js("RECRUIT_VOICES", out_voices),
        "figure-layout.js": dump_global_js("FIGURE_LAYOUT", out_figure_layout),
        "item-details-data.js": dump_global_js("RECRUIT_ITEM_DETAILS", out_item_details),
        "trial-poses.js": dump_global_js("TRIAL_POSES", out_trial_poses),
        "disc-scenes.js": dump_global_js("DISC_SCENES", out_disc_scenes),
        "layout.js": dump_global_js("RECRUIT_LAYOUT", out_layout),
        "cover-info-data.js": dump_global_js("RECRUIT_COVERS", out_cover_info),
        "sound-map.js": dump_global_js("RECRUIT_SFX", out_sound_map),
    }

    def read_text_asset(name: str) -> str:
        if name in generated_js:
            return generated_js[name]
        return (PUBLIC / name).read_text("utf-8")

    # Copy fonts or any non-JS/CSS/HTML root files if present (e.g., fonts/)
    for p in PUBLIC.iterdir():
        if p.name == "assets":
            continue
        if p.is_dir():
            copy_tree(p, out_dir / p.name)
        elif p.suffix not in (".js", ".css", ".html"):
            copy_file(p, out_dir / p.name)

    # Bundle or copy JS/CSS & rewrite index.html
    web_config: dict = {}
    if not media_stats["cutscene"]:
        web_config["disableCutscene"] = True
    img_cfg_block = cfg.get("images")
    if isinstance(img_cfg_block, dict) and img_cfg_block.get("lazyFigure", False):
        web_config["lazyFigure"] = True
    if img_stats.get("backdrop_widths"):
        web_config["backdropWidths"] = img_stats["backdrop_widths"]
    web_config_script = (
        f"\n  <script>globalThis.WEB_CONFIG={json.dumps(web_config, separators=(',', ':'))};</script>"
        if web_config
        else ""
    )

    html = (PUBLIC / "index.html").read_text("utf-8")
    if cfg.get("bundle", True):
        core_css = "".join(minify_css(read_text_asset(f)) for f in CORE_CSS)
        core_js = ";\n".join(read_text_asset(f).rstrip() for f in CORE_JS) + "\n"
        pres_css = "".join(minify_css(read_text_asset(f)) for f in PRESENTATION_CSS)
        pres_js = ";\n".join(read_text_asset(f).rstrip() for f in PRESENTATION_JS) + "\n"

        core_css_name = write_fingerprinted(out_dir, "core", ".css", core_css)
        core_js_name = write_fingerprinted(out_dir, "core", ".js", core_js)
        pres_css_name = write_fingerprinted(out_dir, "presentation", ".css", pres_css)
        pres_js_name = write_fingerprinted(out_dir, "presentation", ".js", pres_js)

        lazy_map: dict[str, str] = {}
        for name in LAZY_FILES:
            stem = Path(name).stem
            ext = Path(name).suffix
            content = read_text_asset(name)
            if ext == ".css":
                content = minify_css(content)
            lazy_map[name] = write_fingerprinted(out_dir, stem, ext, content)

        bundles_manifest = {
            "presentation": [pres_css_name, pres_js_name],
            "files": lazy_map,
        }
        manifest_script = (
            f"<script>globalThis.WEB_BUNDLES={json.dumps(bundles_manifest, separators=(',', ':'))};</script>"
        )

        # Rewrite <head> links and scripts cleanly
        html = re.sub(r'\s*<link rel="preload" href="app\.js"[^>]*>', "", html)
        for css_file in CORE_CSS:
            html = re.sub(rf'\s*<link rel="stylesheet" href="{re.escape(css_file)}">', "", html)
        for js_file in CORE_JS:
            html = re.sub(rf'\s*<script[^>]*src="{re.escape(js_file)}"[^>]*></script>', "", html)

        inject = (
            f'\n  <link rel="preload" href="{core_js_name}" as="script" fetchpriority="high">'
            f'\n  <link rel="stylesheet" href="{core_css_name}">'
            f"\n  {manifest_script}"
            f"{web_config_script}"
            f'\n  <script defer fetchpriority="high" src="{core_js_name}"></script>\n'
        )
        html = html.replace("</head>", inject + "</head>")
        (out_dir / "index.html").write_text(html, "utf-8")
    else:
        for p in PUBLIC.iterdir():
            if p.is_file() and p.suffix in (".js", ".css", ".html"):
                if p.name == "index.html" and web_config_script:
                    (out_dir / "index.html").write_text(
                        html.replace("</head>", web_config_script + "\n</head>"), "utf-8"
                    )
                elif p.name in generated_js:
                    (out_dir / p.name).write_text(generated_js[p.name], "utf-8")
                else:
                    copy_file(p, out_dir / p.name)
        for name, content in generated_js.items():
            (out_dir / name).write_text(content, "utf-8")

    # Pre-compress text & JSON files
    pre_count, pre_raw, pre_br = precompress_tree(out_dir, pre_formats)

    # Report
    pub_files, pub_bytes, _ = dir_stats(PUBLIC)
    asset_files, asset_bytes, _ = dir_stats(ASSETS)
    pub_files += asset_files
    pub_bytes += asset_bytes
    dist_files, dist_webp_bytes, dist_modern_bytes = dir_stats(out_dir, ignore_sidecars=True)
    elapsed = time.perf_counter() - t0
    delta_pct = (dist_modern_bytes - pub_bytes) / pub_bytes * 100 if pub_bytes else 0.0

    print(f"=== build:web 完成 ({elapsed:.2f}s) ===")
    print(f"配置文件: {config_path.relative_to(ROOT) if config_path.is_relative_to(ROOT) else config_path}")
    print(f"输出目录: {out_dir.relative_to(ROOT) if out_dir.is_relative_to(ROOT) else out_dir}")
    disc_fx_count = sum(1 for k in out_disc_scenes["cards"] if k != "common")
    print(
        f"包含卡池: {len(kept_pools)} / {len(catalog['pools'])} "
        f"(旅人 {len(out_travelers)} 名, 秘纹 {len(deps['kept_disc_codes'])} 张, 5★动效 {disc_fx_count} 张)"
    )
    print(f"原始体积: {pub_files} 文件, {fmt_bytes(pub_bytes)}")
    if dist_modern_bytes < dist_webp_bytes:
        print(
            f"产物体积: {dist_files} 文件, 现代传输(AVIF+Br) {fmt_bytes(dist_modern_bytes)} ({delta_pct:+.1f}%) "
            f"[WebP 回退 {fmt_bytes(dist_webp_bytes)}]"
        )
    else:
        print(f"产物体积: {dist_files} 文件, {fmt_bytes(dist_modern_bytes)} ({delta_pct:+.1f}%)")
    if trav_stats["optimized"] and trav_stats["count"]:
        t_orig = trav_stats["orig_atlas"] + trav_stats["orig_idle"]
        t_new = trav_stats["new_atlas_wire"] + trav_stats["new_idle"]
        t_pct = (t_new - t_orig) / t_orig * 100 if t_orig else 0.0
        avif_note = f", AVIF {trav_stats['avif_count']}张" if trav_stats.get("avif_count") else ""
        atlas_note = (
            f"{fmt_bytes(trav_stats['orig_atlas'])}->{fmt_bytes(trav_stats['new_atlas_wire'])}"
            + (f" (WebP {fmt_bytes(trav_stats['new_atlas'])}{avif_note})" if avif_note else "")
        )
        print(
            f"旅人瘦身: {trav_stats['count']} 名, {fmt_bytes(t_orig)} -> {fmt_bytes(t_new)} ({t_pct:+.1f}%) "
            f"[贴图 {atlas_note}, 动画 {fmt_bytes(trav_stats['orig_idle'])}->{fmt_bytes(trav_stats['new_idle'])}, "
            f"缓存命中 {trav_stats['cache_hits']}/{trav_stats['cache_total']}]"
        )
    if not media_stats["cutscene"]:
        print(
            f"过场视频: 已关闭 (移除 {media_stats['count']} 个 MP4, 节省 {fmt_bytes(media_stats['orig_bytes'])})"
        )
    elif media_stats["reencoded"] and media_stats["count"]:
        m_pct = (
            (media_stats["new_bytes"] - media_stats["orig_bytes"]) / media_stats["orig_bytes"] * 100
            if media_stats["orig_bytes"]
            else 0.0
        )
        print(
            f"过场视频: {media_stats['count']} 个, {fmt_bytes(media_stats['orig_bytes'])} -> "
            f"{fmt_bytes(media_stats['new_bytes'])} ({m_pct:+.1f}%) "
            f"[缓存命中 {media_stats['cache_hits']}/{media_stats['count']}]"
        )
    if img_stats["enabled"] and img_stats["count"]:
        i_wire = img_stats["wire_bytes"]
        i_pct = (
            (i_wire - img_stats["orig_bytes"]) / img_stats["orig_bytes"] * 100
            if img_stats["orig_bytes"]
            else 0.0
        )
        avif_part = (
            f" (WebP {fmt_bytes(img_stats['new_bytes'])}, AVIF 胜出 {img_stats['avif_count']}/{img_stats['count']})"
            if img_stats.get("avif_count")
            else ""
        )
        print(
            f"静态图片: {img_stats['count']} 张, {fmt_bytes(img_stats['orig_bytes'])} -> "
            f"{fmt_bytes(i_wire)} ({i_pct:+.1f}%){avif_part} "
            f"[缓存命中 {img_stats['cache_hits']}/{img_stats['count']}]"
        )
    if audio_stats["enabled"] and audio_stats["count"]:
        a_pct = (
            (audio_stats["new_bytes"] - audio_stats["orig_bytes"]) / audio_stats["orig_bytes"] * 100
            if audio_stats["orig_bytes"]
            else 0.0
        )
        print(
            f"音频压缩: {audio_stats['count']} 个, {fmt_bytes(audio_stats['orig_bytes'])} -> "
            f"{fmt_bytes(audio_stats['new_bytes'])} ({a_pct:+.1f}%) "
            f"[缓存命中 {audio_stats['cache_hits']}/{audio_stats['count']}]"
        )
    if cfg.get("dedupe", True):
        print(f"去重节省: 移除 {dedup_files} 个重复文件, 节省 {fmt_bytes(dedup_bytes)}")
    if cfg.get("bundle", True):
        print(
            f"核心打包: {core_css_name} ({fmt_bytes((out_dir / core_css_name).stat().st_size)}), "
            f"{core_js_name} ({fmt_bytes((out_dir / core_js_name).stat().st_size)})"
        )
        print(
            f"演出打包: {pres_css_name} ({fmt_bytes((out_dir / pres_css_name).stat().st_size)}), "
            f"{pres_js_name} ({fmt_bytes((out_dir / pres_js_name).stat().st_size)})"
        )
    if pre_count:
        br_note = f", Brotli 后 {fmt_bytes(pre_br)}" if br_total_ok(pre_formats) else ""
        print(f"预压缩: {pre_count} 个文本/JSON 文件 (原文 {fmt_bytes(pre_raw)}{br_note})")


def br_total_ok(formats: list[str]) -> bool:
    return "br" in formats and brotli is not None


def main() -> None:
    parser = argparse.ArgumentParser(description="Build slimmed web deployment from public/ and assets/.")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG, help="Path to build config JSON")
    parser.add_argument("--list-pools", action="store_true", help="List available pool IDs and exit")
    parser.add_argument("--no-cutscene", action="store_true", help="Disable recruitment cutscene MP4s in dist/")
    args = parser.parse_args()
    if args.list_pools:
        list_pools()
        return
    build(args.config.resolve(), disable_cutscene_override=args.no_cutscene)


if __name__ == "__main__":
    main()

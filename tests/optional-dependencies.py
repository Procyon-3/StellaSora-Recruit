"""Exercise the release build and browser entry points without optional tools."""
import filecmp
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class OptionalDependencies(unittest.TestCase):
    def test_build(self):
        config = json.loads((ROOT / "web-build.config.json").read_text())
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dist"
            config["outDir"] = str(out)
            config["media"]["cutscene"] = True
            path = Path(tmp) / "config.json"
            path.write_text(json.dumps(config))
            result = subprocess.run(
                [sys.executable, "-S", "tools/build_web.py", "--config", str(path)],
                cwd=ROOT, env={"PATH": tmp}, capture_output=True, text=True, check=True,
            )
            for name in ["NumPy", "Pillow", "FFmpeg", "avifenc", "Brotli"]:
                self.assertIn(name, result.stderr)
            self.assertTrue((out / "index.html").is_file())
            self.assertTrue(list(out.glob("core.*.js.gz")))
            self.assertIn(f"包含卡池: {len(config['pools']['include'])} /", result.stdout)
            for pattern in ["media/*.mp4", "media/*.m4a", "travelers/*/idle.gz",
                            "travelers/*/atlas-*.webp", "covers/*.webp"]:
                files = list((out / "assets").glob(pattern))
                self.assertTrue(files, pattern)
                for file in files:
                    source = ROOT / file.relative_to(out)
                    self.assertTrue(filecmp.cmp(source, file, shallow=False), file)

    def test_browser(self):
        node = shutil.which("node")
        self.assertIsNotNone(node)
        with tempfile.TemporaryDirectory() as tmp:
            stub = Path(tmp) / "stub.cjs"
            stub.write_text("module.exports = {chromium: {}};")
            for script in ["browser", "startup-performance", "cover-performance"]:
                for module, expected in [(stub, "Chromium"), (stub.with_suffix(".missing"), "Playwright Core")]:
                    result = subprocess.run(
                        [node, f"tests/{script}.mjs"], cwd=ROOT, check=True,
                        env={"PLAYWRIGHT_CORE": str(module), "CHROMIUM": str(Path(tmp) / "missing")},
                        text=True, capture_output=True,
                    )
                    self.assertIn("[警告]", result.stderr)
                    self.assertIn(expected, result.stderr)


if __name__ == "__main__":
    unittest.main()

// Run against the local preview with the same Chromium configuration as tests/browser.mjs.
import assert from "node:assert/strict";
import http from "node:http";
import {chromium, executablePath} from "./chromium.mjs";
import {serve} from "../server.mjs";

const server = http.createServer(serve);
await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({executablePath});
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  await page.addInitScript(() => {
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    window.coverPaints = 0;
    CanvasRenderingContext2D.prototype.clearRect = function(...args) {
      if (this.canvas.parentElement?.id === "scene") window.coverPaints++;
      return clear.apply(this, args);
    };
  });
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.waitForFunction(() => window.coverPaints > 0);
  async function switchTo(id) {
    return page.evaluate(id => new Promise((resolve, reject) => {
      const scene = document.querySelector("#scene");
      const paints = window.coverPaints;
      const timeout = setTimeout(() => { observer.disconnect(); reject(Error("封面未就绪 " + id)); }, 15000);
      const observer = new MutationObserver(() => {
        if (!scene.querySelector("canvas") || window.coverPaints === paints) return;
        observer.disconnect();
        clearTimeout(timeout);
        resolve(performance.now() - start);
      });
      observer.observe(scene, {childList: true});
      const start = performance.now();
      document.querySelector('.tab[data-id="' + id + '"]').click();
    }), id);
  }
  const cold = await switchTo(20161);
  await switchTo(10161);
  const visits = [];
  for (let i = 0; i < 10; i++) {
    visits.push(await switchTo(20161), await switchTo(10161));
  }
  visits.sort((a,b) => a-b);
  const median = (visits[9] + visits[10]) / 2;
  console.log("Chromium", browser.version(), "首次切换 ms", cold, "重复切换中位数 ms", median);
  // The default banner has a four-second intro followed by an eighteen-second idle loop.
  await page.waitForTimeout(4050);
  const paints = await page.evaluate(async () => {
    const before = window.coverPaints;
    await new Promise(resolve => setTimeout(resolve, 18000));
    return window.coverPaints - before;
  });
  assert.ok(paints > 0);
  console.log("18 秒待机循环的封面重绘次数", paints);
} finally {
  await browser?.close();
  server.close();
}

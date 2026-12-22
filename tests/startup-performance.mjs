import assert from "node:assert/strict";
import http from "node:http";
import {chromium, executablePath} from "./chromium.mjs";
import {serve} from "../server.mjs";

const server = http.createServer(serve);
await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({executablePath});
  const url = "http://127.0.0.1:" + server.address().port;
  const cold = [], reload = [], draws = [];
  async function openPage() {
    const context = await browser.newContext({viewport: {width: 1440, height: 900}});
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    await session.send("Network.enable");
    await session.send("Network.emulateNetworkConditions", {
      offline:false, latency:40, downloadThroughput:200000, uploadThroughput:200000
    });
    return {context, page};
  }
  for (let run = 0; run < 5; run++) {
    const {context, page} = await openPage();
    for (const samples of [cold, reload]) {
      if (samples === cold) await page.goto(url, {waitUntil:"domcontentloaded"});
      else await page.reload({waitUntil:"domcontentloaded"});
      const result = await page.evaluate(() => ({
        tabs:document.querySelectorAll(".tab").length,
        ready:typeof document.querySelector(".pull").onclick === "function",
        ms:performance.getEntriesByType("navigation")[0].domContentLoadedEventEnd
      }));
      assert.equal(result.tabs, 72);
      assert.ok(result.ready && result.ms > 0);
      samples.push(result.ms);
      // Wait until the default cover has decoded before repeating the navigation.
      await page.locator("#scene canvas").waitFor({timeout: 60000});
    }
    await context.close();
    // A separate cold visit exercises the first draw while optional assets are still in flight.
    const first = await openPage();
    await first.page.addInitScript(() => {
      window.firstMovie = new Promise(resolve => document.addEventListener("DOMContentLoaded", () => {
        const theater = document.getElementById("theater");
        const observer = new MutationObserver(() => {
          if (!theater.hidden) {
            observer.disconnect();
            resolve(performance.now());
          }
        });
        observer.observe(theater, {attributes:true, attributeFilter:["hidden"]});
        document.querySelector('[data-draw="10"]').click();
      }, {once:true}));
    });
    await first.page.goto(url, {waitUntil:"domcontentloaded"});
    await first.page.locator("#theater").waitFor({state:"visible"});
    const movie = await first.page.evaluate(async () => {
      const ms = await window.firstMovie;
      return {ms, count:(await Save.history(pool.StorageId, 1, 10)).rows.length};
    });
    assert.equal(movie.count, 10);
    draws.push(movie.ms);
    await first.context.close();
    console.log("第", run+1, "轮 ms", cold.at(-1), reload.at(-1), movie.ms);
  }
  const median = xs => xs.sort((a,b) => a-b)[2];
  console.log("Chromium", browser.version(), "1.6 Mbps / 40 ms，首屏交互就绪中位数 ms（冷启动、刷新）",
              median(cold), median(reload));
  console.log("冷启动至十连已存档、演出界面打开，中位数 ms", median(draws));
} finally {
  await browser?.close();
  server.close();
}

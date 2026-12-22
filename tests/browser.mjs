// Run with a local Chromium installation and playwright-core. Uses an isolated browser profile.
import assert from "node:assert/strict";
import {once} from "node:events";
import http from "node:http";
import {chromium, executablePath} from "./chromium.mjs";

import {serve} from "../server.mjs";

const server = http.createServer(serve);
await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({executablePath});
  const url = "http://127.0.0.1:" + server.address().port;
  for (const [width, height, touch] of [[1440, 900, false], [844, 390, true], [1180, 820, true]]) {
    const context = await browser.newContext({viewport: {width, height}, hasTouch: touch, isMobile: touch});
    const page = await context.newPage(), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => {
      if (r.status() >= 400) errors.push(r.status() + " " + r.url());
    });
    const activate = async loc => {
      if (touch)
        await loc.tap();
      else
        await loc.click();
    };
    await page.goto(url);
    assert.equal(await page.title(), "星塔旅人招募模拟器");
    await page.locator("#welcomeNotice").waitFor({state: "visible"});
    const welcomeLink = page.locator('#welcomeNotice a[href="https://space.bilibili.com/97214684"]');
    assert.equal(await welcomeLink.count(), 1);
    assert.equal(await welcomeLink.textContent(), "Bili 97214684");
    const acceptBox = await page.locator("#welcomeNoticeAccept").boundingBox();
    assert.ok(acceptBox.y >= 0 && acceptBox.y + acceptBox.height <= height + 0.5);
    await activate(page.locator("#welcomeNoticeAccept"));
    await page.locator("#welcomeNotice").waitFor({state: "hidden"});
    assert.equal(await page.locator("#pools .tab").count(), 80);
    assert.equal(await page.locator('.tab[data-id="1001"]').count(), 0);
    await activate(page.locator("#recordsBtn"));
    await page.locator("#records .rec-notice-panel").waitFor({state: "visible"});
    const recLink = page.locator('#records .rec-notice-panel a[href="https://space.bilibili.com/97214684"]');
    assert.equal(await recLink.count(), 1);
    assert.equal(await recLink.textContent(), "Bili 97214684");
    assert.equal(await page.locator("#records .rec-main > :first-child").evaluate(el => el.classList.contains("rec-notice-panel")), true);
    await activate(page.locator("#records .rec-back-btn"));
    await page.locator("#records").waitFor({state: "hidden"});
    await activate(page.locator(".tab").last());
    await activate(page.locator(".tab").first());
    await activate(page.locator('.tab[data-id="10161"]'));
    assert.equal(await page.locator("#home").evaluate(home => home.scrollTop), 0);
    assert.ok((await page.locator("header").boundingBox()).y >= 0);
    const coin = page.locator(".coin").last();
    await activate(coin);
    assert.equal(await page.locator("#sampleName").textContent(), await coin.getAttribute("title"));
    assert.equal(await page.locator(".tip-count").textContent(), "库存：∞");
    await activate(page.locator(".tip-close"));
    for (const portrait of await page.locator("#coverInfo button[aria-label]").all()) {
      await activate(portrait);
      assert.equal(await page.locator("#sampleName").textContent(), await portrait.getAttribute("aria-label"));
      await page.locator(".trial-figure").evaluate(im => im.decode());
      await activate(page.locator(".sample-back"));
    }
    await activate(page.locator("#detailBtn"));
    await activate(page.getByRole("button", {name: "概率详情", exact: true}));
    const rates = page.locator(".probabilities tbody tr");
    assert.equal(await rates.count(), 6);
    assert.match(await rates.first().innerText(), /UP/);
    assert.match(await rates.first().innerText(), /\d+\.\d{5}%/);
    assert.equal(await page.getByRole("button", {name: "上一页"}).isDisabled(), true);
    const firstName = await rates.first().locator("td").nth(2).innerText();
    await activate(page.getByRole("button", {name: "下一页"}));
    assert.notEqual(await rates.first().locator("td").nth(2).innerText(), firstName);
    await activate(page.locator("#panelSwitch").getByRole("button", {name: "卡池详情", exact: true}));
    assert.deepEqual(await page.locator("#panelBody h3").allTextContents(),
                     ["UP 旅人！！", "物品清单", "卡池说明", "概率说明", "特殊说明"]);
    await activate(page.locator("#closePanel"));
    const ten = page.locator("[data-draw=\"10\"]");
    const rect = await ten.boundingBox();
    assert.ok(
        rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width + .1 &&
        rect.y + rect.height <= height + .1);
    await activate(ten);
    await page.locator("#theater").waitFor({state: "visible"});
    // Reload before the film ends. The whole ten-pull must be saved exactly once.
    await page.reload();
    assert.ok(await page.locator("#welcomeNotice").isHidden());
    await activate(page.locator("#historyBtn"));
    await activate(page.getByRole("button", {name: "招募记录", exact: true}));
    await page.locator(".history tbody tr").first().waitFor();
    assert.equal(await page.locator(".history tbody tr").count(), 5);
    assert.match(await page.locator("#panelFoot").innerText(), /1 \/ 2/);
    assert.deepEqual(await page.locator(".history th").allTextContents(),
                     ["类型", "品级", "名字", "卡池名称", "时间"]);
    assert.match(await page.locator(".history tbody tr").first().locator("td").last().innerText(),
                 /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/);
    await activate(page.getByRole("button", {name: "下一页"}));
    await page.getByText("2 / 2", {exact: true}).waitFor();
    assert.equal(await page.locator(".history tbody tr").count(), 5);
    await activate(page.locator("#closePanel"));
    await activate(page.locator(".tab[data-id=\"20161\"]"));
    await activate(ten);
    await activate(page.locator("#skip"));
    await page.locator('[data-stage="preview"]').waitFor({state:"attached"});
    await activate(page.locator("#skip"));
    await page.locator("#summary").waitFor({state: "visible"});
    assert.ok(await page.locator("#reveal").isHidden());
    const cards = page.locator(".result-card");
    assert.equal(await cards.count(), 10);
    await cards.last().waitFor({state: "visible"});
    await page.waitForFunction(() => {
      const canvas = document.querySelector('[data-stage="summary"]');
      if (!canvas) return false;
      const ctx = canvas.getContext("2d");
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data.some((v,i) => i%4===3 && v>0);
    });
    assert.equal(await page.locator('[data-stage="preview"]').count(), 0);
    const loaded = await cards.evaluateAll(async buttons => {
      await Promise.all(buttons.flatMap(b => [...b.querySelectorAll("img")].map(im => im.decode())));
      return buttons.every(b => b.getAttribute("aria-label") && getComputedStyle(b).animationName.startsWith("draw-"));
    });
    assert.ok(loaded);
    const firstCard = cards.first();
    await activate(firstCard);
    assert.equal(await page.locator("#sampleName").textContent(), await firstCard.getAttribute("title"));
    await page.locator("#itemDetail .disc-card.loaded").waitFor();
    await activate(page.getByRole("button", {name:"辅位效果"}));
    await activate(page.getByRole("button", {name:"放大卡面"}));
    await page.keyboard.press("Escape");
    await activate(page.locator(".sample-back"));
    assert.ok(await page.locator("#summary").isVisible());
    await page.locator("#summary.settled").waitFor();
    const gifts = page.locator(".gifts:not(:empty)");
    if (await gifts.count()) {
      const giftBox = await gifts.boundingBox();
      assert.ok(giftBox.x < 0 && giftBox.x + giftBox.width < width / 2);
      assert.equal(await gifts.locator("b").innerText(), "获得道具");
    }
    await activate(page.locator(".summary-close"));
    await activate(page.locator('[data-draw="1"]'));
    await activate(page.locator("#skip"));
    await page.locator(".reveal-info h2").waitFor();
    await page.locator('#screenAction[aria-disabled="false"]').waitFor();
    if (touch) {
      const disc = page.locator(".disc-card.loaded");
      const r = await disc.boundingBox();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      const input = await context.newCDPSession(page);
      try {
        await input.send("Input.dispatchTouchEvent", {type:"touchStart", touchPoints:[{x,y}]});
        await input.send("Input.dispatchTouchEvent", {type:"touchMove", touchPoints:[{x:x+60,y:y+25}]});
        await input.send("Input.dispatchTouchEvent", {type:"touchEnd", touchPoints:[]});
      } finally {
        await input.detach();
      }
      assert.ok(await disc.isVisible());
    }
    await activate(page.locator("#screenAction"));
    await page.locator("#theater").waitFor({state: "hidden"});
    // Exercise the real draw entry point while fixing the random stream to the featured traveler.
    await page.evaluate(() => { Math.random = () => 0; });
    await activate(page.locator('.tab[data-id="10161"]'));
    await activate(page.locator('[data-draw="1"]'));
    await activate(page.locator("#skip"));
    await page.locator(".traveler-model").waitFor();
    assert.ok(await page.locator(".card-art.standing").isHidden());
    assert.equal(await page.locator(".traveler-model").evaluate(c => c.getContext("webgl").getError()), 0);
    await page.locator(".reveal-title h2").waitFor();
    assert.equal(await page.locator(".reveal-title h2").innerText(), "优叶");
    const backdrop = page.locator(".traveler-backdrop");
    await backdrop.evaluate(img => img.decode());
    assert.equal(await backdrop.evaluate(img => getComputedStyle(img).opacity), "0.2");
    assert.equal(await page.locator(".traveler-actor").evaluate(el => getComputedStyle(el).animationName),
                 "traveler-actor-5");
    await activate(page.locator('#screenAction[aria-disabled="false"]'));
    await page.locator("#theater").waitFor({state: "hidden"});
    assert.equal(await page.locator(".traveler-model").count(), 0);
    assert.equal(await page.locator("#theater .recruit-particles").count(), 0);
    assert.equal(await page.locator('#homeParticles [data-stage="home"]').count(), 1);
    const priorRows = await page.evaluate(async () => {
      await Save.transact(s => { s.pools[pool.Id].total = 120; return {}; });
      await refresh();
      return (await Save.history(pool.StorageId, 1, 120)).rows.length;
    });
    assert.equal(await page.locator('[data-node="imgGuaranteeBg"],#reward').count(), 0);
    await activate(page.locator("#historyBtn"));
    await activate(page.getByRole("button", {name:"累计招募奖励"}));
    await activate(page.getByRole("button", {name:"点击领取"}));
    await page.locator(".reveal-title h2").waitFor();
    assert.equal(await page.locator(".reveal-new,.gift-tip").count(), 0);
    await activate(page.locator('#screenAction[aria-disabled="false"]'));
    await activate(page.locator(".receipt-item"));
    await activate(page.locator(".sample-back"));
    await activate(page.locator(".receipt-dismiss"));
    await page.locator('#panel[data-view="conversion"]').waitFor();
    await page.locator(".conversion-dismiss:enabled").waitFor();
    const delays = await page.locator(".conversion-step").evaluateAll(steps =>
      steps.map(step => getComputedStyle(step).animationDelay));
    assert.deepEqual(delays, ["0.15s", "0.217s", "0.284s"]);
    const outputs = page.locator(".conversion-dst .conversion-item");
    await activate(outputs.first());
    await activate(page.locator(".tip-close"));
    assert.ok(await page.locator(".conversion-src .reward-stars").isVisible());
    const dismiss = page.locator(".conversion-dismiss");
    if (touch) await dismiss.tap({position:{x:20,y:20}});
    else await dismiss.click({position:{x:20,y:20}});
    await page.reload();
    const claimed = await page.evaluate(async () => ({
      flag:(await Save.transact()).pools[pool.Id].claimed[120],
      rows:(await Save.history(pool.StorageId, 1, 120)).rows.length
    }));
    assert.deepEqual(claimed, {flag:true, rows:priorRows});
    if (!touch) {
      // Reproduce a ten-pull with a four- and a five-star traveler in the same lineup.
      await page.evaluate(() => {
        let seed = 2296;
        const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
        const draw = Recruitment.draw;
        Recruitment.draw = (state, pool, count) => draw(state, pool, count, random);
      });
      await activate(ten);
      await activate(page.locator("#skip"));
      const previewGlow = page.locator("#reveal .card-glow-layer");
      await previewGlow.waitFor({timeout: 5000});
      assert.equal(await previewGlow.getAttribute("data-variants"), "card");
      await page.waitForFunction(() => {
        if (mode === "summary") return true;
        document.getElementById("skip").click();
        return false;
      }, null, {polling:100, timeout:45000});
      const summaryGlow = page.locator("#summary .card-glow-layer");
      await summaryGlow.waitFor({timeout: 5000});
      assert.match(await summaryGlow.getAttribute("data-variants"), /traveler/);
      for (const [star, w, h] of [[4,245,1050], [5,256,1230]]) {
        const card = page.locator('.result-card[data-clip="rtChar' + star + '"]').first();
        const face = await card.evaluate(async n => {
          const base = n.querySelector(".glow-base");
          const edge = n.querySelector(".glow-edge-1");
          const unit = parseFloat(getComputedStyle(n).width) / 204;
          const canvas = document.querySelector("#summary .card-glow-layer");
          const gl = canvas.getContext("webgl");
          const sample = () => new Promise(resolve => requestAnimationFrame(() => {
            const box = canvas.getBoundingClientRect();
            const r = edge.getBoundingClientRect();
            const sx = canvas.width / box.width, sy = canvas.height / box.height;
            const x = Math.max(0, Math.floor((r.left - box.left) * sx));
            const y = Math.max(0, Math.floor(canvas.height - (r.bottom - box.top) * sy));
            const rw = Math.max(1, Math.min(canvas.width - x, Math.ceil(r.width * sx)));
            const rh = Math.max(1, Math.min(canvas.height - y, Math.ceil(r.height * sy)));
            const pixels = new Uint8Array(rw * rh * 4);
            gl.readPixels(x, y, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            resolve(pixels);
          }));
          const before = await sample();
          await new Promise(resolve => setTimeout(resolve, 150));
          const after = await sample();
          const lit = before.some((v, i) => i % 4 !== 3 && v > 30);
          const animated = before.length === after.length && before.some((v, i) => i % 4 !== 3 && Math.abs(v - after[i]) > 2);
          return [Math.round(parseFloat(getComputedStyle(base).width)/unit),
                  Math.round(parseFloat(getComputedStyle(base).height)/unit),
                  n.querySelector(".result-glow").classList.contains("glow-live"),
                  lit, animated];
        });
        assert.deepEqual(face, [w, h, true, true, true]);
      }
      await page.reload();
      await activate(page.locator('.tab[data-id="20155"]'));
      await page.evaluate(() => {
        const draw = Recruitment.draw;
        Recruitment.draw = (state, pool, count) => draw(state, pool, count, () => 0);
      });
      await activate(page.locator('[data-draw="1"]'));
      await activate(page.locator("#skip"));
      const surface = page.locator('.disc-card[aria-label="波光漫游"] .disc-surface');
      await surface.waitFor();
      const moved = await surface.evaluate(async canvas => {
        const gl = canvas.getContext("webgl");
        async function sample(x) {
          const r = canvas.getBoundingClientRect();
          document.querySelector("#screenAction").dispatchEvent(new PointerEvent("pointermove", {
            clientX:r.left+r.width*x, clientY:r.top+r.height/2
          }));
          await new Promise(resolve => requestAnimationFrame(resolve));
          // Sample the character inside the mask, away from the moving frame and title.
          const pixels = new Uint8Array(32*32*4);
          gl.readPixels(Math.floor(canvas.width*.52), Math.floor(canvas.height*.60),
                        32, 32, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          return pixels;
        }
        const flat = await sample(.5), tilted = await sample(.72);
        return gl.getError() === gl.NO_ERROR && flat[3] === 255 && tilted[3] === 255 &&
            flat.some((v,i) => i%4 !== 3 && Math.abs(v-tilted[i]) > 40);
      });
      assert.ok(moved, "波光漫游的人物图层应随卡面移动");
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log(width + "×" + height + " 通过");
  }
} finally {
  if (browser) await browser.close();
  const closed = once(server, "close");
  server.close();
  await closed;
}

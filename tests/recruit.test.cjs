const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
require("../assets/data/catalog.js");
require("../assets/data/resources.js");
require("../assets/data/sound-map.js");
require("../assets/data/voices.js");
require("../assets/data/disc-scenes.js");
require("../assets/data/cover-info-data.js");
require("../assets/data/travelers.js");
require("../assets/data/figure-layout.js");
require("../assets/data/trial-poses.js");
require("../public/disc-card.js");
const engine = require("../public/recruit.js");
const data = globalThis.RECRUIT;
const pool = id => data.pools.find(p => p.Id === id);
const root = path.resolve(__dirname, "..");
const pub = path.join(root, "public");
const assets = path.join(root, "assets");
const exists = (folder, name, ext = "webp") =>
    fs.existsSync(path.join(assets, folder, name + "." + ext));
function seeded(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

test("旅人与动态封面按设备像素绘制，并限制高分屏的总像素数", () => {
  const source = fs.readFileSync(path.join(pub, "canvas-size.js"), "utf8");
  const pointer = {matches: false};
  const env = vm.createContext({matchMedia: () => pointer, devicePixelRatio: 1});
  vm.runInContext(source, env);
  const canvas = {clientWidth: 1920, clientHeight: 1080};
  env.resizeRecruitCanvas(canvas);
  assert.deepEqual([canvas.width, canvas.height], [1920, 1080]);
  env.devicePixelRatio = 2;
  env.resizeRecruitCanvas(canvas);
  assert.deepEqual([canvas.width, canvas.height], [2560, 1440]);
  pointer.matches = true;
  canvas.clientWidth = 844;
  canvas.clientHeight = 390;
  env.devicePixelRatio = 3;
  env.resizeRecruitCanvas(canvas);
  assert.ok(canvas.width * canvas.height <= 2048 * 1280 && canvas.width > 2 * canvas.clientWidth);
  assert.ok(Math.abs(canvas.height - canvas.width * 390 / 844) < 1);
});

test("全部非新手卡池、奖池权重、物品、页签及演出资源", () => {
  assert.equal(new Set(data.pools.map(p => p.Id)).size, data.pools.length);
  const drawItems = new Set();
  for (const p of data.pools) {
    assert.notEqual(p.GachaType, 5);
    assert.ok(exists("icons", p.Icon), p.Name);
    assert.ok(data.types[p.GachaType].Desc2.includes("%"));
    assert.ok(RECRUIT_SFX.events[p.Voice], p.Voice);
    const probabilities = engine.probabilities(p);
    assert.ok(Math.abs([...probabilities.values()].reduce((a, b) => a + b, 0) - 100) < 1e-8);
    for (const [id, pct] of probabilities) {
      assert.ok(pct > 0);
      drawItems.add(id);
      assert.ok(data.items[id]);
    }
  }
  for (const id of drawItems) {
    const item = data.items[id];
    assert.ok(exists("icons", item.icon), item.name);
    const art = item.character ? id + "01_CG" : item.icon.slice(7) + "_B";
    assert.ok(exists("art", art), art);
    assert.ok(exists("icons", item.character ? item.icon.replace(/_XXL$/, "_GC") : item.icon + "_gacha"));
    if (item.character) {
      assert.ok(exists("figures", id), item.name);
      assert.ok(exists("backdrops", item.revealBackdrop), item.name);
      assert.ok(item.newLine && item.repeatLine, item.name);
      for (const event of ["gacha", "gachaNew"]) {
        const voice = "vo_" + id + "_ui_" + event + "_001_cn";
        assert.ok(RECRUIT_VOICES.includes(voice) && exists("voices", voice, "m4a"), voice);
      }
    }
    assert.ok(data.conversions[id][2] > 0);
  }
  for (const sound of Object.values(RECRUIT_SFX.sounds)) assert.ok(exists("sfx", sound.file, "m4a"));
});

test("国服音频事件按对象或父组停止，并保留音乐状态延时和循环点", () => {
  const {events, sounds, music} = RECRUIT_SFX;
  const cover = sounds[events.ui_recuit_cover10161.find(a => a.play).play];
  const click = events.ui_recuit_gacha_click;
  assert.deepEqual(click[0], {stop:cover.group,fade:200,curve:7});
  assert.equal(click.filter(a => a.play).length, 2);
  const glass = events.ui_recuit_gacha_disk_SSR_glass[0].play;
  assert.ok(events.ui_recuit_gacha_disk_SSR_show.some(a => a.stop === glass && a.fade === 500));
  assert.deepEqual(events.music_recruit_rarity_3s, [{music:2,delay:2750}]);
  assert.equal(music[1].loopStart, 428746 / 48000);
  const targets = new Set(Object.values(sounds).map(s => s.group));
  for (const entries of Object.values(events)) {
    for (const a of entries) {
      if (a.play) assert.ok(sounds[a.play]);
      if (a.stop) assert.ok(sounds[a.stop] || targets.has(a.stop));
      if ("music" in a) assert.ok(music[a.music]);
    }
  }
});

test("每个卡池各抽两千次，每次落入已公布的物品清单", () => {
  for (const p of data.pools) {
    const state = engine.newState(), random = seeded(p.Id);
    const possible = engine.probabilities(p);
    for (let n = 0; n < 200; n++) {
      const {cards} = engine.draw(state, p, 10, random);
      assert.equal(cards.length, 10);
      for (const c of cards) assert.ok(possible.has(c.item));
    }
    assert.equal(state.pools[p.Id].total, 2000);
  }
});

test("保底上限、同类池继承、十抽保底的旅人类别", () => {
  for (const [id, cap] of [[1, 160], [2, 120], [1001, 160], [10161, 160], [20161, 120]]) {
    const p = pool(id), state = engine.newState();
    const other = pool(id === 10161 ? 11143 : id === 20161 ? 21143 : id);
    for (let n = 1; n < cap; n++) {
      const card = engine.draw(state, p, 1, () => .9999).cards[0];
      const g = data.items[card.item];
      assert.notEqual(g.star, 5);
      if (n % 10 === 0) {
        assert.equal(g.star, 4);
        assert.equal(g.character, !engine.discPool(p));
      }
    }
    const last = engine.draw(state, other, 1, () => .9999).cards[0];
    assert.equal(data.items[last.item].star, 5);
    if (p.ATypeUpPkg) assert.ok(engine.packageItems(other.ATypeUpPkg).includes(last.item));
    assert.equal(state.groups[p.StorageId].sinceHigh, 0);
  }
});
test("非 UP 五星不重置当期 UP 保底，秘纹与旅人独立", () => {
  const s = engine.newState(), p = pool(10161);
  s.groups[1] = {sinceHigh: 80, sinceTarget: 150, sinceFour: 2};
  const rng = [0, .99, 0];
  engine.draw(s, p, 1, () => rng.shift());
  assert.equal(s.groups[1].sinceHigh, 0);
  assert.equal(s.groups[1].sinceTarget, 151);
  engine.draw(s, pool(20161), 1, () => .99);
  assert.equal(s.groups[1].sinceTarget, 151);
  assert.equal(s.groups[3].sinceTarget, 1);
});
test("120 次领取独立于抽取保底，首十连奖励及重复道具溢出", () => {
  const s = engine.newState(), p = pool(10161);
  assert.throws(() => engine.claim(s, p, 120));
  assert.deepEqual(engine.draw(s, p, 10, () => .999).gifts, [[602, 900]]);
  assert.deepEqual(engine.draw(s, p, 10, () => .999).gifts, [[602, 300]]);
  for (let i = 0; i < 10; i++) engine.draw(s, p, 10, () => .999);
  const old = JSON.stringify(s.groups);
  const firstReward = engine.claim(s, p, 120);
  assert.equal(firstReward.copiesBefore, 0);
  assert.deepEqual(firstReward.extras, []);
  assert.equal(JSON.stringify(s.groups), old);
  assert.throws(() => engine.claim(s, p, 120));
  assert.throws(() => engine.claim(s, pool(11143), 120));
  const c = engine.newState();
  const cards = engine.draw(c, p, 10, () => 0).cards;
  assert.deepEqual(cards[0].extras, []);
  assert.deepEqual(cards[1].extras, [[1610, 60], [24, 200]]);
  assert.deepEqual(cards[6].extras, [[24, 500]]);
  assert.deepEqual(cards.map(x => x.copiesBefore), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const resumed = JSON.parse(JSON.stringify(c));
  assert.equal(engine.draw(resumed, p, 1, () => 0).cards[0].copiesBefore, 10);
});
test("全部秘纹的卡面图层、遮罩、边框和相机投影", () => {
  const ids = new Set(Object.values(data.packages).flatMap(pack => pack.map(([id]) => id)));
  let layered = 0, common = 0;
  assert.ok((DISC_SCENES.focal ?? DISC_PROJECTION.focal) > 0);
  for (const id of ids) {
    const item = data.items[id];
    if (item.character) continue;
    const design = DISC_SCENES.cards[item.icon.slice("outfit_".length)];
    if (item.star === 5) {
      assert.ok(design && design.length >= 3, item.name);
      assert.equal(design.filter(l => l.mask === "write").length, 1);
      layered++;
    } else {
      assert.ok(!design && exists("ui", "rare_outfit_" + item.star));
      common++;
    }
    let inside = false;
    for (const layer of design || DISC_SCENES.cards.common || DISC_PROJECTION.common) {
      if (layer.mask === "write") inside = true;
      if (layer.mask === "read") assert.ok(inside);
      if (!layer.src.startsWith("$")) assert.ok(fs.existsSync(path.join(root, layer.src)), layer.src);
      assert.equal(layer.axes.length, 9);
      assert.ok(layer.axes.every(Number.isFinite) && layer.follow.every(Number.isFinite));
      assert.ok(layer.size.every(n => n > 0));
    }
  }
  assert.ok(layered > 0 && common > 0);
  const rainbow = DISC_SCENES.cards["4038"].find(layer => layer.src.endsWith("4038_Light.webp"));
  assert.ok(rainbow.additive, "波光漫游的黑底光效需要加法混合");
});

test("全部旅人待机模型的贴图、三角形、遮罩和逐帧姿态", () => {
  const travelers = Object.keys(data.items).filter(id => data.items[id].character).map(Number);
  assert.deepEqual([...RECRUIT_TRAVELERS].sort((a,b) => a-b), travelers);
  for (const id of travelers) {
    const dir = path.join(assets, "travelers", String(id));
    const sc = JSON.parse(fs.readFileSync(path.join(dir, "scene.json")));
    assert.ok(FIGURE_LAYOUT[id].length === 6 && FIGURE_LAYOUT[id].every(Number.isFinite));
    for (const file of sc.textures) assert.ok(fs.statSync(path.join(dir, file)).size > 0);
    assert.ok(sc.duration > 0 && sc.frame[2] > 0);
    assert.equal(sc.steps, Math.round(sc.duration * 60), "国服待机片段的采样率");
    assert.equal(sc.meshes.reduce((sum,m) => sum+m[0],0), sc.indices);
    for (const [count, atlas, , mask] of sc.meshes) {
      assert.ok(count % 3 === 0 && sc.textures[atlas] && (mask === -1 || sc.masks[mask]));
    }
    for (const [i, refs] of sc.masks.entries()) {
      const [x,y,x1,y1] = sc.maskBounds[i];
      assert.ok(refs.every(r => sc.meshes[r]) && x1>x && y1>y);
    }
    assert.equal(sc.v, 3, "旅人待机模型应使用 v3 低秩基格式");
    assert.ok(Number.isInteger(sc.rank) && sc.rank >= 1);
    assert.ok(Number.isInteger(sc.basis16) && sc.basis16 >= 0 && sc.basis16 <= sc.rank);
    const bytes = require("node:zlib").gunzipSync(fs.readFileSync(path.join(dir, "idle.gz")));
    const orders = sc.vertices*4 + sc.indices*2;
    const n = sc.steps*sc.meshes.length;
    const headerEnd = orders + n*3;
    const pad4 = (4 - (headerEnd & 3)) & 3;
    const stride = sc.vertices * 2;
    const coeffsOff = headerEnd + pad4;
    const meanOff = coeffsOff + sc.steps * sc.rank * 4;
    const basis16Off = meanOff + stride * 2;
    const basis8Off = basis16Off + sc.basis16 * stride * 2;
    const totalLen = basis8Off + (sc.rank - sc.basis16) * stride;
    assert.equal(bytes.length, totalLen);
    for (let i=sc.vertices*4; i<orders; i+=2) assert.ok(bytes.readUInt16LE(i)<sc.vertices);
    if (id === 158) {
      const alphaStart = orders + n * 2;
      const crowEye = f => bytes[alphaStart + f*sc.meshes.length + 69];
      assert.deepEqual([72, 76, 280, 291].map(crowEye), [255, 0, 0, 255], "乌鸦眼部遵循 Cubism 的可见标志");
    }
    if (id === 161) {
      // Core reference for a rear hair vertex at source frame 275 reconstructed from v3 SVD basis.
      const xy = [0, 0];
      const f = 275;
      for (let axis = 0; axis < 2; axis++) {
        const j = 7190 * 2 + axis;
        let val = bytes.readInt16LE(meanOff + j * 2);
        for (let k = 0; k < sc.rank; k++) {
          const w = bytes.readFloatLE(coeffsOff + (f * sc.rank + k) * 4);
          const b = k < sc.basis16
            ? bytes.readInt16LE(basis16Off + (k * stride + j) * 2)
            : bytes.readInt8(basis8Off + (k - sc.basis16) * stride + j);
          val += w * b;
        }
        xy[axis] = Math.round(val);
      }
      for (const [axis, reference] of [3.87815, -.09115].entries())
        assert.ok(Math.abs(xy[axis]*sc.factor[axis] + sc.center[axis] - reference) < .0006);
    }
    for (let f=0; f<sc.steps; f++) {
      if (id === 161) {
        const length = sc.meshes.length * 2;
        assert.deepEqual(bytes.subarray(orders+f*length, orders+(f+1)*length),
                         bytes.subarray(orders,orders+length), "优叶待机的同层部件应保持原始顺序");
      }
      const seen = new Set();
      for (let i=0; i<sc.meshes.length; i++) {
        const mesh = bytes.readUInt16LE(orders+(f*sc.meshes.length+i)*2);
        assert.ok(mesh < sc.meshes.length);
        seen.add(mesh);
      }
      assert.equal(seen.size,sc.meshes.length);
    }
    let moved = false;
    for (let f = 1; f < sc.steps && !moved; f++) {
      for (let k = 0; k < sc.rank; k++) {
        if (Math.abs(bytes.readFloatLE(coeffsOff + (f * sc.rank + k) * 4) -
                     bytes.readFloatLE(coeffsOff + k * 4)) > 1e-4) {
          moved = true;
          break;
        }
      }
    }
    assert.ok(moved, "待机网格应移动 "+id);
  }
});

test("秘纹池展示使用国服物品图标、属性、原版卡位与入场曲线", () => {
  const layouts = Object.entries(RECRUIT_COVERS).filter(([id]) => engine.discPool(pool(Number(id))));
  assert.deepEqual(layouts.map(([id]) => Number(id)).sort(),
                   data.pools.filter(engine.discPool).map(p => p.Id).sort());
  for (const [id, {nodes, intro}] of layouts) {
    const slots = nodes.filter(n => /^imgOutfit\d$/.test(n.name));
    assert.equal(slots.length, id === "2" || pool(Number(id)).AHistoryUpTypePKg ? 4 : 3);
    for (const node of nodes) {
      if (node.sprite) assert.ok(exists("cover-sprites", node.sprite), node.sprite);
    }
    for (const slot of slots) {
      assert.ok(intro[1].some(([index, key]) => nodes[index] === slot && key === "sx"));
      if (id === "2") assert.ok(Object.values(data.items).some(item => item.icon === slot.icon));
    }
  }
  for (const item of Object.values(data.items).filter(item => item.icon.startsWith("outfit_"))) {
    assert.ok(exists("ui", "icon_common_property_" + item.element));
    assert.ok(exists("icons", item.icon + "_b"));
  }
});

test("旅人池展示当期旅人和首十连提示，首页不展示累计领奖组件", () => {
  const originals = Object.entries(RECRUIT_COVERS).filter(([id]) => pool(Number(id)).StorageId === 1);
  assert.deepEqual(originals.map(([id]) => Number(id)).sort(),
                   data.pools.filter(p => p.StorageId === 1).map(p => p.Id).sort());
  for (const [id, {nodes, intro}] of originals) {
    const special = pool(Number(id)).AHistoryUpTypePKg;
    assert.deepEqual(nodes.filter(n => /^btnCharIcon\d$/.test(n.name)).map(n => n.name).sort(),
                     special ? ["btnCharIcon1", "btnCharIcon2", "btnCharIcon3"] : ["btnCharIcon1", "btnCharIcon2"]);
    for (const name of ["btnUpCharDetail","TMPFirstTenTip"])
      assert.ok(nodes.some(n => n.name === name), name);
    assert.ok(!nodes.some(n => ["imgGuaranteeBg","TMPGuaranteeRemianCount","btnGuaranteeCanGet"].includes(n.name)));
    for (const n of nodes) if (n.sprite) assert.ok(exists("cover-sprites", n.sprite), n.sprite);
    assert.ok(intro[1].some(([i, p]) => nodes[i].name === (special ? "grpSpecialChrRateUpPanel" : "grpChrRateUpPanel") && p === "opacity"));
  }
  for (const p of data.pools.filter(p => p.StorageId === 1)) {
    const sub = engine.packageItems(p.BTypeUpPkg);
    assert.equal(sub.length, 2);
    for (const item of sub.map(id => data.items[id])) {
      assert.ok(exists("icons", item.icon) && exists("ui", "rare_item_a_" + item.star));
      assert.ok(exists("ui", "icon_common_property_" + item.element));
    }
    for (const reward of engine.milestones(p)) assert.ok(exists("icons", data.items[reward.Tid].icon.replace(/_XXL$/, "_S")));
  }
});

test("招募详情能找到全部试用立绘、面板坐标和秘纹效果", () => {
  require("../assets/data/item-details-data.js");
  for (const key of Object.keys(data.conversions)) {
    const item = data.items[key], sample = RECRUIT_ITEM_DETAILS[key].sample;
    assert.ok(sample?.stats.length && sample.tags.length, item.name);
    assert.doesNotMatch(JSON.stringify(sample), /&Param\d+&|##|\{\d+\}/, item.name);
    if (item.character) {
      assert.ok(exists("details", sample.skin) && TRIAL_POSES[sample.skin].every(Number.isFinite), item.name);
      assert.ok(sample.skills.length && sample.desc, item.name);
    } else {
      assert.ok(sample.main[0] && sample.main[1] && sample.notes.length, item.name);
    }
  }
});

test("所有封面动画曲线、层级及图片引用", () => {
  assert.deepEqual([...RECRUIT_ART.covers].sort(), data.pools.map(p => String(p.Id)).sort());
  for (const id of RECRUIT_ART.covers) {
    let seen = false;
    const dir = path.join(assets, "motion", id);
    vm.runInNewContext(fs.readFileSync(path.join(dir, "scene.js"), "utf8"), {
      CoverMotion: {
        register: (poolId, [nodes, clips]) => {
          assert.equal(String(poolId), id);
          seen = true;
          assert.ok(nodes.some(n => n.shared && n.tex.startsWith("shared-zz_gacha_common")));
          nodes.forEach((n, i) => {
            assert.ok(n.parent < i);
            const folder = n.shared ? path.join(assets, "cover-sprites") : dir;
            if (n.tex) assert.ok(fs.existsSync(path.join(folder, n.tex + ".webp")));
          });
          for (const [duration, tracks] of Object.values(clips)) {
            assert.ok(duration >= 0);
            for (const [i, prop, keys] of tracks) {
              assert.ok(nodes[i]);
              assert.ok(Object.hasOwn(nodes[i], prop));
              assert.ok(keys.every(k => k.every(Number.isFinite)));
            }
          }
        }
      }
    });
    assert.ok(seen);
  }
});

test("圣夜限定池的往期五星、点数和自选奖励", () => {
  for (const [id, current, returning, rate, gift] of [[10166,166,158,1,801],[20166,214072,214048,1.5,802]]) {
    const p = pool(id), s = engine.newState(), rates = engine.probabilities(p);
    assert.equal(rates.get(current), rate);
    assert.ok(Math.abs(rates.get(returning) - .2) < 1e-9);
    const rng = [0, .99, 0, 0];
    const draw = engine.draw(s, p, 1, () => rng.shift());
    assert.equal(draw.cards[0].item, returning);
    assert.equal(s.groups[p.StorageId].sinceTarget, 1);
    assert.equal(s.gifts[gift], 1);
    engine.draw(s, p, 10, () => .999);
    assert.equal(s.gifts[gift], 11);
  }
  const p = pool(10166), s = engine.newState();
  for (let i = 0; i < 12; i++) engine.draw(s, p, 10, () => .999);
  assert.throws(() => engine.claim(s, p, 120));
  assert.throws(() => engine.claim(s, p, 120, 161));
  assert.equal(engine.claim(s, p, 120, 158).Tid, 158);
  assert.throws(() => engine.claim(s, p, 120, 166));
});

test("自定义当期 UP 五星基础概率，保留常驻池和默认抽取结果", () => {
  for (const p of data.pools) {
    const base = engine.baseUpRate(p);
    const defaults = engine.probabilities(p);
    assert.deepEqual(engine.probabilities(p, base), defaults);
    assert.deepEqual(engine.draw(engine.newState(), p, 10, seeded(17), 0, base),
                     engine.draw(engine.newState(), p, 10, seeded(17), 0));
    if (!p.ATypeUpPkg) {
      assert.deepEqual(engine.probabilities(p, 10000), defaults);
      continue;
    }
    const ids = engine.packageItems(p.ATypeUpPkg);
    for (const rate of [0, 1, 1234, 9999, 10000]) {
      const probs = engine.probabilities(p, rate);
      const sum = [...probs.values()].reduce((a, b) => a + b, 0);
      assert.ok(Math.abs(sum - 100) < 1e-8);
      assert.ok(Math.abs(ids.reduce((n, id) => n + probs.get(id), 0) - rate / 100) < 1e-8);
    }
    const ten = engine.draw(engine.newState(), p, 10, seeded(34), 0, 10000);
    assert.ok(ten.cards.every(card => ids.includes(card.item)));
  }
});

test("UP 基础概率为零时，连续抽取直到当期保底并重置计数", () => {
  for (const p of data.pools.filter(p => p.ATypeUpPkg)) {
    const ids = engine.packageItems(p.ATypeUpPkg);
    const cap = data.storage[p.StorageId].AUpGuaranteeTimes;
    // Exercise both repeated off-banner five-stars and no five-stars before pity.
    for (const roll of [0, 0.99]) {
      const random = () => roll;
      const state = engine.newState();
      const pull = () => engine.draw(state, p, 1, random, 0, 0).cards[0].item;
      for (let n = 1; n < cap; n++) {
        const item = pull();
        assert.ok(!ids.includes(item));
        assert.equal(state.groups[p.StorageId].sinceTarget, n);
        assert.equal(state.groups[p.StorageId].sinceHigh, roll === 0 ? 0 : n);
      }
      assert.ok(ids.includes(pull()));
      assert.deepEqual(state.groups[p.StorageId], engine.groupState());
      assert.ok(!ids.includes(pull()));
      assert.equal(state.groups[p.StorageId].sinceTarget, 1);
    }
  }
});

test("高优先级对象配置：5★与4★基础概率、UP占比与常驻池", () => {
  for (const id of [10161, 20161, 1, 2]) {
    const p = pool(id);
    const base = engine.defaultRates(p);
    assert.deepEqual(engine.probabilities(p, base), engine.probabilities(p));
    assert.deepEqual(engine.draw(engine.newState(), p, 10, seeded(23), 0, base),
                     engine.draw(engine.newState(), p, 10, seeded(23), 0));

    // 5★ + 4★ > 100% 时自动收敛，概率总和恒为 100%
    const clamped = engine.probabilities(p, {highRate: 9500, fourRate: 1200});
    const sum = [...clamped.values()].reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 100) < 1e-8);
    const fiveSum = [...clamped.entries()].filter(([k]) => data.items[k].star === 5).reduce((a, [, v]) => a + v, 0);
    const fourSum = [...clamped.entries()].filter(([k]) => data.items[k].star === 4).reduce((a, [, v]) => a + v, 0);
    assert.ok(Math.abs(fiveSum - 95) < 1e-8);
    assert.ok(Math.abs(fourSum - 5) < 1e-8);

    // 100% 五星测试（含常驻池）
    const tenFive = engine.draw(engine.newState(), p, 10, seeded(41), 0, {highRate: 10000}).cards;
    assert.ok(tenFive.every(c => data.items[c.item].star === 5));
  }

  // 限时池：拆分的 5★ UP 占比与 4★ UP 占比
  for (const id of [10161, 20161]) {
    const p = pool(id);
    const fiveUpIds = engine.packageItems(p.ATypeUpPkg);
    const fourUpIds = engine.packageItems(p.BTypeUpPkg);

    // 保持 2% 出金但 100% 不歪
    const noLose = engine.probabilities(p, {highRate: 200, upProb: 10000});
    assert.ok(Math.abs([...noLose.values()].reduce((a, b) => a + b, 0) - 100) < 1e-8);
    assert.ok(Math.abs(fiveUpIds.reduce((n, k) => n + noLose.get(k), 0) - 2) < 1e-8);

    // 4★ 100% 且 4★ UP 占比 100% / 0%
    for (const fourUpProb of [0, 5000, 10000]) {
      const probs = engine.probabilities(p, {highRate: 0, fourRate: 10000, fourUpProb});
      assert.ok(Math.abs([...probs.values()].reduce((a, b) => a + b, 0) - 100) < 1e-8);
      for (const v of probs.values()) assert.ok(v >= 0);
      assert.ok(Math.abs(fourUpIds.reduce((n, k) => n + probs.get(k), 0) - fourUpProb / 100) < 1e-8);
    }
    const allFourUp = engine.draw(engine.newState(), p, 10, seeded(77), 0,
        {highRate: 0, fourRate: 10000, fourUpProb: 10000}).cards;
    assert.ok(allFourUp.every(c => fourUpIds.includes(c.item)));
  }
});

test("自定义保底抽数上限与关闭保底模式", () => {
  // 限时池自定义 5★ 硬保底 10 抽、UP 必得 20 抽
  const limited = pool(10161);
  const upIds = engine.packageItems(limited.ATypeUpPkg);
  const s1 = engine.newState();
  const cfg1 = {highRate: 0, upProb: 0, highPity: 10, upPity: 20};
  for (let n = 1; n <= 20; n++) {
    const item = engine.draw(s1, limited, 1, () => 0.99, 0, cfg1).cards[0].item;
    if (n === 10) {
      assert.equal(data.items[item].star, 5);
      assert.ok(!upIds.includes(item));
    } else if (n === 20) {
      assert.ok(upIds.includes(item));
    } else {
      assert.notEqual(data.items[item].star, 5);
    }
  }

  // 常驻池自定义 5★ 硬保底 15 抽，且高于原表 160 抽（如 200 抽）不报错
  const std = pool(1);
  const sStd = engine.newState();
  for (let n = 1; n < 15; n++) {
    assert.notEqual(data.items[engine.draw(sStd, std, 1, () => 0.99, 0, {highRate: 0, highPity: 15}).cards[0].item].star, 5);
  }
  assert.equal(data.items[engine.draw(sStd, std, 1, () => 0.99, 0, {highRate: 0, highPity: 15}).cards[0].item].star, 5);

  const sLong = engine.newState();
  for (let n = 1; n < 200; n++) {
    assert.notEqual(data.items[engine.draw(sLong, std, 1, () => 0.99, 0, {highRate: 0, highPity: 200}).cards[0].item].star, 5);
  }
  assert.equal(data.items[engine.draw(sLong, std, 1, () => 0.99, 0, {highRate: 0, highPity: 200}).cards[0].item].star, 5);

  // 关闭保底：5★、UP、10 抽 4★ 保底均不触发，且重新开启保底后不越界报错
  const sNoPity = engine.newState();
  const noPityCfg = {highRate: 0, fourRate: 0, pityDisabled: true};
  for (let i = 0; i < 25; i++) {
    const cards = engine.draw(sNoPity, limited, 10, seeded(100 + i), 0, noPityCfg).cards;
    assert.ok(cards.every(c => data.items[c.item].star === 3));
  }
  assert.equal(sNoPity.groups[limited.StorageId].sinceHigh, 250);
  assert.equal(sNoPity.groups[limited.StorageId].sinceTarget, 250);
  assert.equal(sNoPity.groups[limited.StorageId].sinceFour, 250);
  // 重新开启保底后下一抽立即触发保底且不抛错
  const recovered = engine.draw(sNoPity, limited, 1, () => 0.99, 0, {highRate: 0}).cards[0].item;
  assert.ok(upIds.includes(recovered));
  assert.equal(sNoPity.groups[limited.StorageId].sinceHigh, 0);
  assert.equal(sNoPity.groups[limited.StorageId].sinceTarget, 0);

  // 关闭保底超出原表后切回旧版数值配置也不抛错，触发超期保底
  const sLegacy = engine.newState();
  for (let i = 0; i < 17; i++) {
    engine.draw(sLegacy, limited, 10, () => 0.99, 0, {highRate: 0, fourRate: 0, pityDisabled: true});
  }
  const legacyRecovered = engine.draw(sLegacy, limited, 1, () => 0.99, 0, 500).cards[0].item;
  assert.ok(upIds.includes(legacyRecovered));
  assert.equal(sLegacy.groups[limited.StorageId].sinceTarget, 0);

  // 非布尔值 pityDisabled（如字符串 "false"）与超界保底值被严格过滤
  const sanitized = engine.resolveRates(limited, {pityDisabled: "false", highPity: engine.MAX_PITY + 1});
  assert.equal(sanitized.pityDisabled, false);
  assert.equal(sanitized.highPity, engine.defaultRates(limited).highPity);
});

const fs = require("fs"), vm = require("vm"), path = require("path");
const {createCanvas, Image} = require(process.env.CANVAS_MODULE || "@napi-rs/canvas");
const root = path.resolve(__dirname, "..");
const pub = path.join(root, "public");
const assets = path.join(root, "assets");
const src = ["canvas-size.js", "motion.js"].map(name => fs.readFileSync(path.join(pub, name), "utf8")).join("\n");
const ids = fs.readdirSync(path.join(assets, "motion")).sort((a, b) => a - b);
async function render(id, w, h) {
  let now = 0, callback, timer, attached;
  class LocalImage extends Image {
    set src(url) {
      this.ready = new Promise((resolve, reject) => {
        this.onload = resolve;
        this.onerror = reject;
      });
      super.src = fs.readFileSync(path.join(root, decodeURIComponent(url)));
    }
    decode() {
      return this.ready;
    }
  }
  const env = {
    Image: LocalImage,
    performance: {now: () => now},
    devicePixelRatio: 1,
    ResizeObserver: class {observe() {}},
    setTimeout(fn, delay) {
      timer = {fn, at:now+delay};
      return 1;
    },
    clearTimeout() {
      timer = null;
    },
    requestAnimationFrame(fn) {
      callback = fn;
      return 1;
    },
    cancelAnimationFrame() {
      callback = null;
    },
    document: {
      createElement(name) {
        if (name !== "canvas") throw Error(name);
        const c = createCanvas(w, h);
        Object.assign(c, {
          setAttribute() {},
          isConnected: false,
          clientWidth: w,
          clientHeight: h,
          remove() {
            this.isConnected = false;
          }
        });
        return c;
      },
      addEventListener() {},
      hidden: false
    },
    matchMedia: () => ({matches: false}),
    $: () => ({
      append(c) {
        c.isConnected = true;
        attached = c;
      }
    })
  };
  vm.createContext(env);
  vm.runInContext(src, env);
  vm.runInContext(fs.readFileSync(path.join(assets, "motion", id, "scene.js"), "utf8"), env);
  await vm.runInContext("CoverMotion.select(" + id + ")", env);
  if (!attached) throw Error("cover missing " + id);
  const frames = [];
  for (const t of [550, 4800, 8500]) {
    now = t;
    if (timer && timer.at <= now) {
      const {fn} = timer;
      timer = null;
      fn();
    }
    if (callback) callback(t);
    const buf = attached.getContext("2d").getImageData(0, 0, w, h).data;
    let opaque = 0;
    for (let i = 3; i < buf.length; i += 4)
      if (buf[i] > 180) opaque++;
    frames.push(opaque / (w * h));
  }
  return frames;
}
(async () => {
  const result = {};
  for (const id of ids) {
    result[id] = {};
    for (const [w, h] of [[480, 300], [422, 195], [442, 307]]) {
      result[id][w] = await render(id, w, h);
    }
  }
  for (const [id, sizes] of Object.entries(result)) {
    for (const [width, coverage] of Object.entries(sizes)) {
      if (coverage[1] < .85) throw Error("Incomplete cover " + id + " at width " + width);
    }
  }
  console.log(ids.length, "covers × 3 landscape ratios × 3 times");
})().catch(e => {
  console.error(e);
  process.exit(1)
});

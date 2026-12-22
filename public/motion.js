// Play the image hierarchy in Unity order. Streamed clip keys store cubic coefficients in seconds.
const CoverMotion = (() => {
  const definitions = new Map(), scripts = new Map();
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  const ctx = canvas.getContext("2d");
  // Keep recent decoded covers for tab switches, bounded by estimated RGBA storage.
  const recent = new Map(), cacheLimit = 128 * 1024 * 1024;
  let cachedBytes = 0, epoch = 0, frame, timer, active = null;
  const observer = new ResizeObserver(() => {
    if (active) paint(active, performance.now());
  });
  function register(id, data) {
    definitions.set(id, data);
  }
  function definition(id) {
    if (definitions.has(id)) return Promise.resolve(definitions.get(id));
    if (!scripts.has(id))
      scripts.set(id, new Promise((resolve, reject) => {
                    const tag = document.createElement("script");
                    tag.src = "assets/motion/" + id + "/scene.js";
                    tag.onload = () => resolve(definitions.get(id));
                    tag.onerror = error => {
                      scripts.delete(id);
                      tag.remove();
                      reject(error);
                    };
                    document.head.append(tag);
                  }));
    return scripts.get(id);
  }
  function keyIndex(keys, time) {
    let i = 0;
    while (i + 1 < keys.length && keys[i + 1][0] <= time) i++;
    return i;
  }
  function valueAt(keys, time, i = keyIndex(keys, time)) {
    const [start, a, b, c, d] = keys[i], delta = Math.max(0, time - start);
    return i === keys.length - 1 ? d : ((a * delta + b) * delta + c) * delta + d;
  }
  function apply(nodes, clip, time) {
    let wake = clip[0];
    for (const [i, key, keys] of clip[1]) {
      const k = keyIndex(keys, time);
      nodes[i][key] = valueAt(keys, time, k);
      if (k === keys.length - 1) continue;
      const [start, a, b, c] = keys[k];
      // A cubic with zero coefficients holds until the next key (which may be a step).
      const next = a || b || c ? Math.max(start, time) : keys[k + 1][0];
      wake = Math.min(wake, next);
    }
    return wake - time;
  }
  function drawSliced(image, border, ppu, x, y, w, h) {
    const [l,b,r,t] = border;
    const dx = Math.min(1/ppu,w/(l+r || 1)), dy = Math.min(1/ppu,h/(t+b || 1));
    const sx = [0,l,image.width-r,image.width], sy = [0,t,image.height-b,image.height];
    const xs = [x,x+l*dx,x+w-r*dx,x+w], ys = [y,y+t*dy,y+h-b*dy,y+h];
    for (let row=0; row<3; row++) {
      for (let col=0; col<3; col++) {
        const sw = sx[col+1]-sx[col], sh = sy[row+1]-sy[row];
        if (sw && sh) ctx.drawImage(image,sx[col],sy[row],sw,sh,xs[col],ys[row],xs[col+1]-xs[col],ys[row+1]-ys[row]);
      }
    }
  }

  function paint(scene, now) {
    stopFrames();
    if (!ctx || !canvas.isConnected || canvas.hidden || document.hidden) return;
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    resizeRecruitCanvas(canvas);
    const cw = canvas.width, ch = canvas.height;
    const elapsed = Math.max(0, now - scene.start) / 1000;
    let delay = Infinity;
    const intro = scene.clips.intro, idle = scene.clips.idle;
    const playingIdle = idle && elapsed >= (intro?.[0] || 0);
    if (playingIdle) {
      if (!scene.idling) {
        scene.nodes.forEach((node, i) => Object.assign(node, scene.defaults[i]));
        scene.idling = true;
      }
      delay = apply(scene.nodes, idle, (elapsed - (intro?.[0] || 0)) % (idle[0] || 1));
    } else if (intro) {
      delay = apply(scene.nodes, intro, Math.min(elapsed, intro[0]));
    }
    ctx.resetTransform();
    ctx.clearRect(0, 0, cw, ch);
    const scale = Math.min(cw / 2160, ch / 1080);
    ctx.setTransform(scale, 0, 0, -scale, cw / 2, ch / 2);
    function draw(i, pw, ph, pp) {
      const n = scene.nodes[i];
      if (n.active < .5 || n.opacity <= .001 || !n.sx || !n.sy) return;
      const w = pw * (n.hi[0] - n.lo[0]) + n.w, h = ph * (n.hi[1] - n.lo[1]) + n.h;
      const x = (n.lo[0] + (n.hi[0] - n.lo[0]) * n.pivot[0] - pp[0]) * pw + n.x;
      const y = (n.lo[1] + (n.hi[1] - n.lo[1]) * n.pivot[1] - pp[1]) * ph + n.y;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(n.angle * Math.PI / 180);
      ctx.scale(n.sx, n.sy);
      ctx.globalAlpha *= Math.min(1, Math.max(0, n.opacity));
      if (n.mask) {
        ctx.beginPath();
        ctx.rect(-w * n.pivot[0], -h * n.pivot[1], w, h);
        ctx.clip();
      }
      if (n.tex && n.alpha > .001) {
        ctx.save();
        ctx.scale(1, -1);
        ctx.globalAlpha *= Math.min(1, n.alpha);
        const source = scene.images.get(n.tex + (n.black ? "#" : ""));
        if (source) {
          const x = -w*n.pivot[0], y = -h*(1-n.pivot[1]);
          if (n.border) drawSliced(source,n.border,n.ppu,x,y,w,h);
          else ctx.drawImage(source,x,y,w,h);
        }
        ctx.restore();
      }
      for (const child of scene.children[i]) draw(child, w, h, n.pivot);
      ctx.restore();
    }
    draw(0, cw / scale, ch / scale, [.5, .5]);
    if (idle || elapsed < (intro?.[0] || 0)) {
      const nextFrame = () => { frame = requestAnimationFrame(t => paint(scene, t)); };
      const wait = now + delay * 1000 - performance.now();
      if (wait > 16) timer = setTimeout(nextFrame, wait);
      else nextFrame();
    }
  }
  function stopFrames() {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  }
  function clear() {
    ++epoch;
    stopFrames();
    active = null;
    canvas.remove();
  }
  async function load(id, current) {
    const def = await definition(id);
    if (current !== epoch || !def) return;
    const [raw, clips] = def, children = raw.map(() => []), images = new Map();
    let bytes = 0;
    raw.forEach((n, i) => {
      if (n.parent >= 0) children[n.parent].push(i);
    });
    const names = [...new Set(raw.map(n => n.tex).filter(Boolean))];
    const shared = new Set(raw.filter(n => n.shared).map(n => n.tex));
    async function loadNext() {
      while (names.length && epoch === current) {
        const name = names.pop();
        const im = new Image();
        const folder = shared.has(name) ? "assets/cover-sprites/" : "assets/motion/" + id + "/";
        im.src = folder + encodeURIComponent(name) + ".webp";
        await im.decode();
        if (current !== epoch) return;
        bytes += im.naturalWidth * im.naturalHeight * 4;
        images.set(name, im);
        if (raw.some(n => n.tex === name && n.black)) {
          const black = document.createElement("canvas");
          black.width = im.naturalWidth;
          black.height = im.naturalHeight;
          const b = black.getContext("2d");
          b.drawImage(im, 0, 0);
          b.globalCompositeOperation = "source-in";
          b.fillRect(0, 0, black.width, black.height);
          images.set(name + "#", black);
          bytes += black.width * black.height * 4;
        }
      }
    }
    await Promise.all(Array.from({length: Math.min(4, names.length)}, loadNext));
    if (current !== epoch) return;
    const scene = {defaults: raw, clips, children, images, bytes};
    while (recent.size && cachedBytes + bytes > cacheLimit) {
      const oldest = recent.keys().next().value;
      cachedBytes -= recent.get(oldest).bytes;
      recent.delete(oldest);
    }
    if (bytes <= cacheLimit) {
      recent.set(id, scene);
      cachedBytes += bytes;
    }
    return scene;
  }
  async function select(id) {
    clear();
    if (!id || !ctx || matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
    const current = epoch;
    try {
      const cached = recent.get(id);
      if (cached) {
        recent.delete(id);
        recent.set(id, cached);
      }
      const scene = cached || await load(id, current);
      if (current !== epoch) return true;
      if (!scene) return false;
      $("scene").append(canvas);
      observer.observe(canvas);
      active = {...scene, nodes: scene.defaults.map(n => ({...n})), start: performance.now()};
      paint(active, active.start);
      return true;
    } catch { /* The independently exported still frame stays visible. */
      return false;
    }
  }
  function suspend() {
    stopFrames();
    canvas.hidden = true;
  }
  function resume() {
    canvas.hidden = false;
    if (active) paint(active, performance.now());
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopFrames();
    else if (active) paint(active, performance.now());
  });
  return {register, select, suspend, resume, valueAt};
})();

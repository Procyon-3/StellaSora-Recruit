// Project each Unity UI sprite into the square render texture of OffScreen2DCamera.
const DISC_PROJECTION = globalThis.DISC_PROJECTION = {
  focal: 935.3074360871938,
  common: [
    {src:"$icon", size:[1700.0,1700.0], axes:[-365.50001,365.50001,0.0,0.43,0.0,0.0,-0.0,-0.43,-0.0], follow:[5.0,-25.0,0.0,0.0], alpha:1.0, additive:false, mask:"none"},
    {src:"$frame", size:[752.0,770.0], axes:[-376.0,384.0,0.0,1.0,0.0,0.0,-0.0,-1.0,-0.0], follow:[5.0,-25.0,0.0,0.0], alpha:1.0, additive:false, mask:"none"}
  ]
};
function createDiscViewer() {
  let current, surface;
  function homography(layer, x, y, offset, follow) {
    const [ax, ay, dx, dy] = follow;
    const pitch = y * ax * Math.PI / 180, yaw = x * ay * Math.PI / 180;
    const cx = Math.cos(pitch), sx = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
    const focal = globalThis.DISC_SCENES?.focal ?? DISC_PROJECTION.focal;
    const project = (i, origin) => {
      const [a, b, c] = layer.axes.slice(i, i + 3);
      const ry = b * cx - c * sx, rz = b * sx + c * cx;
      const rx = a * cy + rz * sy, depth = rz * cy - a * sy;
      const w = depth / focal + origin;
      return [rx + 540 * w + origin * x * dx, -ry + 540 * w - origin * (y * dy + offset), 0, w];
    };
    return new DOMMatrix([...project(3, 0), ...project(6, 0), 0, 0, 1, 0, ...project(0, 1)]);
  }

  function clear() {
    if (!current) return;
    current.observer.disconnect();
    cancelAnimationFrame(current.frame);
    current.surface?.release();
    window.removeEventListener("blur", recenter);
    current = null;
  }

  function render(scene, x, y) {
    const poses = scene.layers.map(({layer, follow}) => homography(layer, x, y, scene.offset, follow));
    if (scene.surface) {
      scene.surface.draw(scene.layers, poses);
      return;
    }
    let inverseMask;
    for (let i = 0; i < scene.layers.length; i++) {
      const {layer, node} = scene.layers[i];
      let matrix = poses[i];
      if (layer.mask === "write") inverseMask = matrix.inverse();
      if (layer.mask === "read") matrix = inverseMask.multiply(matrix);
      node.style.transform = matrix.toString();
    }
  }

  function lostSurface() {
    surface = null;
    if (!current?.surface) return;
    current.surface = null;
    current.host.classList.remove("projected");
    render(current, current.x, current.y);
  }

  function create(item, art) {
    clear();
    const code = item.icon.slice("outfit_".length), cards = globalThis.DISC_SCENES?.cards || {};
    const host = document.createElement("div"), stage = document.createElement("div");
    host.className = "disc-card star-" + item.star;
    host.setAttribute("role", "img");
    host.setAttribute("aria-label", item.name);
    stage.className = "disc-stage";
    const fallback = document.createElement("img");
    fallback.className = "disc-fallback";
    fallback.src = art;
    fallback.alt = "";
    host.append(fallback, stage);
    const layers = [], ready = [];
    let mask, maskFollow;
    for (const layer of cards[code] || cards.common || DISC_PROJECTION.common) {
      const source = layer.src === "$frame" ? "assets/ui/rare_outfit_" + item.star + ".webp" :
                     layer.src === "$icon" ? art : layer.src;
      const im = new Image();
      im.alt = "";
      im.src = source;
      ready.push(im.decode());
      let node = im;
      if (layer.mask === "write") {
        node = mask = document.createElement("div");
        maskFollow = layer.follow;
        mask.style.maskImage = 'url("' + source + '")';
        mask.style.maskSize = "100% 100%";
      }
      const parent = layer.mask === "read" ? mask : stage;
      parent.append(node);
      Object.assign(node.style, {width:layer.size[0]+"px", height:layer.size[1]+"px", opacity:layer.alpha});
      if (layer.additive) node.style.mixBlendMode = "plus-lighter";
      // Zero local gyro factors on a child still inherit its parent's tilt in 3D.
      const follow = layer.mask === "read" && layer.follow.every(v => v === 0) ? maskFollow : layer.follow;
      layers.push({layer, node, image:im, follow});
    }
    const observer = new ResizeObserver(() => {
      stage.style.transform = "scale(" + host.clientWidth / 1080 + ")";
      if (current?.host === host && current.surface) render(current, current.x, current.y);
    });
    observer.observe(host);
    const scene = current = {host, layers, observer, offset: cards[code] ? 0 : -11,
                             frame:0, x:0, y:0, tracking:false, release:null};
    const coarse = matchMedia("(pointer:coarse)").matches && !matchMedia("(prefers-reduced-motion:reduce)").matches;
    const start = performance.now();
    function idle(time) {
      if (current !== scene) return;
      // The touch controller moves its target from -8 to +8 over an eight-second sine tween.
      const idleX = coarse ? -.08 * Math.cos((time-start) * Math.PI / 8000) : 0;
      if (!scene.tracking) {
        scene.x = idleX;
        scene.y = 0;
        if (scene.release) {
          const {x, y, at} = scene.release;
          const t = Math.max(0, Math.min(1, (time-at)/550));
          const weight = (1-t)**2;
          scene.x += (x-idleX) * weight;
          scene.y = y * weight;
          if (t === 1) scene.release = null;
        }
      }
      render(scene, scene.x, scene.y);
      scene.frame = !scene.tracking && (scene.release || coarse) ? requestAnimationFrame(idle) : 0;
    }
    scene.draw = idle;
    window.addEventListener("blur", recenter);
    if (cards[code]) ready.push(loadAsset("disc-surface.js").catch(() => {}));
    Promise.all(ready).then(() => {
      if (current !== scene) return;
      if (cards[code] && typeof createDiscSurface === "function") {
        try {
          surface ||= createDiscSurface(lostSurface);
          surface?.attach(host, layers);
          scene.surface = surface;
          host.classList.toggle("projected", Boolean(surface));
        } catch {
          surface?.release();
        }
      }
      cancelAnimationFrame(scene.frame);
      idle(performance.now());
      host.classList.add("loaded");
    }).catch(() => {});
    return host;
  }

  function recenter() {
    if (!current?.tracking) return;
    current.tracking = false;
    current.release = matchMedia("(prefers-reduced-motion:reduce)").matches ? null :
        {x:current.x, y:current.y, at:performance.now()};
    if (!current.frame) current.frame = requestAnimationFrame(current.draw);
  }

  function move(clientX, clientY) {
    if (!current || !current.host.classList.contains("loaded") ||
        matchMedia("(prefers-reduced-motion:reduce)").matches) return;
    const r = current.host.getBoundingClientRect();
    const x = (clientX - r.left) / r.width * 2 - 1;
    const y = 1 - (clientY - r.top) / r.height * 2;
    if (Math.abs(x) >= .72 || Math.abs(y) >= .72) return recenter();
    current.tracking = true;
    current.release = null;
    current.x = x;
    current.y = y;
    if (!current.frame) current.frame = requestAnimationFrame(current.draw);
  }

  function contains(x, y) {
    if (!current) return false;
    const r = current.host.getBoundingClientRect();
    return Math.abs(x - r.left - r.width / 2) < r.width * .36 &&
           Math.abs(y - r.top - r.height / 2) < r.height * .36;
  }
  return {create, clear, move, contains, recenter};
}
const DiscCard = createDiscViewer();

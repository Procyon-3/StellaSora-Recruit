// Render all four- and five-star card glows on a single shared WebGL surface.
const CardGlow = (() => {
  const canvas = document.createElement('canvas');
  canvas.className = 'recruit-particles card-glow-layer';
  canvas.setAttribute('aria-hidden', 'true');
  const images = new Map(), textures = new Map();
  let renderer, active = null, raf = 0, generation = 0;

  function loadImage(name) {
    if (!images.has(name)) {
      const pending = (async () => {
        const im = new Image();
        im.src = 'assets/ui/' + name + '.webp';
        await im.decode();
        return im;
      })().catch(error => {
        if (images.get(name) === pending) images.delete(name);
        throw error;
      });
      images.set(name, pending);
    }
    return images.get(name);
  }

  function makeTexture(gl, image, wrap) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, axis, wrap);
    for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, filter, gl.LINEAR);
    return tex;
  }

  function prepare(noiseImage) {
    if (renderer) return renderer;
    const gl = canvas.getContext('webgl', {alpha: true, premultipliedAlpha: true, antialias: false, depth: false});
    if (!gl) return null;
    const program = gl.createProgram();
    function compile(type, source) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    compile(gl.VERTEX_SHADER, `
      attribute vec2 corner;
      uniform vec4 rect;
      uniform float flip;
      varying vec2 uv;
      void main() {
        uv = mix(corner, 1. - corner, flip);
        gl_Position = vec4(rect.xy + (corner - 0.5) * rect.zw * vec2(1., -1.), 0., 1.);
      }`);
    compile(gl.FRAGMENT_SHADER, `
      precision highp float;
      uniform sampler2D source, noise;
      uniform vec2 scale;
      uniform vec3 tint;
      uniform float phase, strength, trim, alpha, distort;
      varying vec2 uv;
      void main() {
        vec2 p = uv;
        float mask = 1.;
        if (distort > 0.5) {
          float n = texture2D(noise, vec2(uv.x * scale.x, 1. - (1. - uv.y) * scale.y - phase)).r;
          p.y -= (n * 2. - 1.) * strength;
          mask = step(trim, uv.y);
        }
        vec4 color = texture2D(source, p);
        float a = color.a * mask * alpha;
        gl_FragColor = vec4(color.rgb * tint * a, distort > 0.5 ? 0. : a);
      }`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0,0, 1,0, 0,1, 1,1]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(program, 'corner');
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    const loc = name => gl.getUniformLocation(program, name);
    gl.activeTexture(gl.TEXTURE1);
    makeTexture(gl, noiseImage, gl.REPEAT);
    gl.uniform1i(loc('noise'), 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(loc('source'), 0);
    gl.uniform2fv(loc('scale'), CARD_GLOW.scale);
    gl.uniform1f(loc('strength'), CARD_GLOW.strength);
    gl.enable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    renderer = {
      gl,
      rect: loc('rect'),
      flip: loc('flip'),
      tint: loc('tint'),
      phase: loc('phase'),
      trim: loc('trim'),
      alpha: loc('alpha'),
      distort: loc('distort')
    };
    return renderer;
  }

  async function ensureTextures(names) {
    const unique = [...new Set(names)];
    const loaded = await Promise.all([loadImage(CARD_GLOW.noise), ...unique.map(loadImage)]);
    const layer = prepare(loaded[0]);
    if (!layer) return null;
    const {gl} = layer;
    gl.activeTexture(gl.TEXTURE0);
    for (let i = 0; i < unique.length; i++) {
      const name = unique[i];
      if (!textures.has(name)) textures.set(name, makeTexture(gl, loaded[i + 1], gl.CLAMP_TO_EDGE));
    }
    return layer;
  }

  function preload(needTraveler = false) {
    const names = [CARD_GLOW.edges.card.src, ...Object.values(CARD_GLOW.bases)];
    if (needTraveler) names.push(CARD_GLOW.edges.traveler.src);
    return ensureTextures(names).catch(error => {
      console.warn('招募卡边光效加载失败', error);
      return null;
    });
  }

  function stopLoop() {
    cancelAnimationFrame(raf);
    raf = 0;
  }

  function clear() {
    generation++;
    stopLoop();
    if (active) {
      for (const item of active.items) item.glow.classList.remove('glow-live');
      active = null;
    }
    canvas.remove();
  }

  function paint(state, now) {
    raf = 0;
    if (active !== state || !state.lineup.isConnected) {
      if (active === state) clear();
      return;
    }
    if (document.hidden) return;
    const box = canvas.getBoundingClientRect();
    if (box.width && box.height) {
      const {gl} = state.layer;
      const ratio = Math.min(devicePixelRatio, 2, 2160 / Math.max(box.width, box.height));
      const w = Math.max(1, Math.round(box.width * ratio));
      const h = Math.max(1, Math.round(box.height * ratio));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.activeTexture(gl.TEXTURE0);
      const visible = [];
      for (const item of state.items) {
        const cardStyle = getComputedStyle(item.card);
        if (cardStyle.visibility === 'hidden') continue;
        const glowAlpha = parseFloat(cardStyle.opacity) * parseFloat(getComputedStyle(item.glow).opacity);
        if (glowAlpha <= .001) continue;
        visible.push([item, glowAlpha]);
      }
      let bound = null;
      const drawQuad = (el, texName) => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const tex = textures.get(texName);
        if (bound !== tex) {
          gl.bindTexture(gl.TEXTURE_2D, tex);
          bound = tex;
        }
        gl.uniform4f(
            state.layer.rect,
            2 * (r.left + r.width / 2 - box.left) / box.width - 1,
            1 - 2 * (r.top + r.height / 2 - box.top) / box.height,
            2 * r.width / box.width,
            2 * r.height / box.height);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      };

      // Pass 1: base aura with normal premultiplied source-over blending.
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(state.layer.distort, 0);
      gl.uniform1f(state.layer.flip, 0);
      gl.uniform3f(state.layer.tint, 1, 1, 1);
      for (const [item, glowAlpha] of visible) {
        const baseAlpha = glowAlpha * parseFloat(getComputedStyle(item.base).opacity);
        if (baseAlpha <= .001) continue;
        gl.uniform1f(state.layer.alpha, baseAlpha);
        drawQuad(item.base, item.baseTex);
      }

      // Pass 2: distorted scrolling edges with pure additive output (alpha = 0 in premultiplied space).
      const elapsed = Math.max(0, now - state.start) / 1000;
      const phase = ((elapsed * CARD_GLOW.speed) % 1 + 1) % 1;
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.uniform1f(state.layer.distort, 1);
      gl.uniform1f(state.layer.phase, phase);
      for (const [item, glowAlpha] of visible) {
        for (const edge of item.edges) {
          const edgeAlpha = glowAlpha * parseFloat(getComputedStyle(edge.el).opacity);
          if (edgeAlpha <= .001) continue;
          gl.uniform1f(state.layer.flip, edge.flip);
          gl.uniform1f(state.layer.trim, edge.trim);
          gl.uniform1f(state.layer.alpha, edgeAlpha);
          gl.uniform3fv(state.layer.tint, edge.tint);
          drawQuad(edge.el, edge.tex);
        }
      }
    }
    raf = requestAnimationFrame(t => paint(state, t));
  }

  async function play(lineup) {
    clear();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const glows = lineup.querySelectorAll('.preview-glow[data-tier="4"],.preview-glow[data-tier="5"],.result-glow[data-tier="4"],.result-glow[data-tier="5"]');
    if (!glows.length) return;
    const items = [];
    const needed = [];
    const variants = new Set();
    for (const glow of glows) {
      const card = glow.parentElement;
      const tier = glow.dataset.tier;
      const base = glow.querySelector('.glow-base');
      const baseTex = CARD_GLOW.bases[tier];
      const variant = card.classList.contains('traveler') ? 'traveler' : 'card';
      const spec = CARD_GLOW.edges[variant];
      const edgeNodes = glow.querySelectorAll('.glow-edge');
      if (!base || !baseTex || !spec || !edgeNodes.length) continue;
      variants.add(variant);
      needed.push(baseTex, spec.src);
      const edges = Array.from(edgeNodes, el => {
        const slot = el.classList.contains('glow-edge-2') ? 2 : 1;
        return {
          el,
          tex: spec.src,
          trim: spec.trim,
          flip: slot === 2 ? 1 : 0,
          tint: CARD_GLOW.tints[tier + '-' + slot]
        };
      });
      items.push({card, glow, base, baseTex, edges});
    }
    if (!items.length) return;
    const run = generation;
    let layer;
    try {
      layer = await ensureTextures(needed);
    } catch (error) {
      console.warn('招募卡边光效加载失败', error);
      return;
    }
    if (!layer || run !== generation || !lineup.isConnected) return;
    canvas.dataset.variants = [...variants].sort().join(',');
    (lineup.parentElement?.querySelector('.card-particles') || lineup).before(canvas);
    for (const item of items) item.glow.classList.add('glow-live');
    const state = active = {lineup, layer, items, start: performance.now()};
    paint(state, state.start);
  }

  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    renderer = null;
    textures.clear();
    clear();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLoop();
    else if (active && !raf) raf = requestAnimationFrame(t => paint(active, t));
  });

  return {preload, play, clear};
})();

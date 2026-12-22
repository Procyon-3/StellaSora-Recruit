// Both rarities share a drawing surface behind the result cards.
const ResultBeams = (() => {
  let surface, pending, request = 0, generation = 0;

  function curve(keys, time) {
    let key = keys[0];
    for (const next of keys) {
      if (next[0] > time) break;
      key = next;
    }
    const [start, a, b, c, d] = key;
    const dt = Math.max(0, time - start);
    return ((a * dt + b) * dt + c) * dt + d;
  }

  async function createSurface() {
    const files = ['result-line-4.webp', 'result-line-5.webp', 'result-line-noise.png'];
    const images = await Promise.all(files.map(async file => {
      const image = new Image();
      image.src = 'assets/particles/' + file;
      await image.decode();
      return image;
    }));
    const canvas = document.createElement('canvas');
    canvas.className = 'recruit-particles result-beams';
    canvas.style.mixBlendMode = 'plus-lighter';
    canvas.setAttribute('aria-hidden', 'true');
    const gl = canvas.getContext('webgl', {antialias:false, depth:false, premultipliedAlpha:true});
    if (!gl) return null;
    const program = gl.createProgram();
    function shader(type, source) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    shader(gl.VERTEX_SHADER, `
      attribute vec2 corner;
      uniform vec2 center, size;
      varying vec2 uv;
      void main() {
        uv = corner;
        gl_Position = vec4(center + (corner - 0.5) * size * vec2(1., -1.), 0., 1.);
      }`);
    shader(gl.FRAGMENT_SHADER, `
      precision mediump float;
      uniform sampler2D base, noise;
      uniform vec2 pan;
      uniform float dissolve, edge;
      varying vec2 uv;
      void main() {
        vec4 color = texture2D(base, uv);
        float n = texture2D(noise, uv + pan).g;
        float mask = smoothstep(0., edge, clamp(n + 1. - 2. * max(dissolve, 0.), 0., 1.));
        color *= mask;
        gl_FragColor = vec4(color.rgb * color.a, color.a);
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
    const textures = images.map((image, i) => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
        gl.texParameteri(gl.TEXTURE_2D, axis, i === 2 ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return texture;
    });
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, textures[2]);
    gl.uniform1i(loc('noise'), 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(loc('base'), 0);
    gl.uniform1f(loc('edge'), RESULT_BEAMS.smooth);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    canvas.addEventListener('webglcontextlost', () => {
      clear();
      surface = pending = null;
    });
    surface = {canvas, gl, textures, center:loc('center'), size:loc('size'),
               pan:loc('pan'), dissolve:loc('dissolve')};
    return surface;
  }

  function preload() {
    if (!pending) pending = createSurface().catch(error => {
      console.warn('招募结算光束加载失败', error);
      pending = null;
      return null;
    });
    return pending;
  }
  function clear() {
    generation++;
    cancelAnimationFrame(request);
    surface?.canvas.remove();
  }
  async function play(lineup) {
    clear();
    const run = generation;
    const cards = Array.from(lineup.children, card => ({
      card, clip:RESULT_BEAMS[card.dataset.clip], tier:Number(card.dataset.clip.slice(-1)),
      delay:parseFloat(card.style.getPropertyValue('--delay'))
    })).filter(entry => entry.clip);
    if (!cards.length) return;
    const start = document.timeline.currentTime ?? performance.now();
    const layer = await preload();
    if (!layer || run !== generation || !lineup.isConnected) return;
    const {canvas, gl} = layer;
    (lineup.parentElement?.querySelector('.card-glow-layer, .card-particles') || lineup).before(canvas);
    const end = Math.max(...cards.map(({delay,clip}) => delay + clip.duration));
    function draw(now) {
      const elapsed = (now - start) / 1000;
      if (elapsed >= end || !lineup.isConnected) return clear();
      const box = canvas.getBoundingClientRect();
      if (box.width && box.height) {
        const ratio = Math.min(devicePixelRatio, 2, 2160 / Math.max(box.width, box.height));
        const w = Math.max(1, Math.round(box.width * ratio)), h = Math.max(1, Math.round(box.height * ratio));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          gl.viewport(0, 0, w, h);
        }
        gl.clear(gl.COLOR_BUFFER_BIT);
        const [px, py] = RESULT_BEAMS.pan;
        gl.uniform2f(layer.pan, (now / 1000 * px) % 1, -(now / 1000 * py % 1));
        for (const {card, clip, tier, delay} of cards) {
          const t = elapsed - delay;
          if (t <= clip.start || t >= clip.duration) continue;
          const bounds = card.getBoundingClientRect();
          const scale = bounds.width / 204;
          const height = clip.height * curve(clip.sizeY, (t - clip.start) / clip.life);
          gl.uniform2f(layer.center, 2 * (bounds.x + bounds.width/2 - box.x) / box.width - 1,
                                    1 - 2 * (bounds.y + bounds.height/2 - box.y) / box.height);
          gl.uniform2f(layer.size, 2 * clip.width * scale / box.width, 2 * height * scale / box.height);
          gl.uniform1f(layer.dissolve, curve(clip.dissolve, t));
          gl.bindTexture(gl.TEXTURE_2D, layer.textures[tier - 4]);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      }
      request = requestAnimationFrame(draw);
    }
    request = requestAnimationFrame(draw);
  }
  return {preload, play, clear};
})();

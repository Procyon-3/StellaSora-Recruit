// The two masked graphics in SSROutfitShow use the same circular threshold.
const DiscIntro = (() => {
  const canvas = document.createElement('canvas');
  const mask = new Image();
  canvas.setAttribute('aria-hidden', 'true');
  let renderer, current, raf;

  function prepare() {
    if (renderer) return renderer;
    const gl = canvas.getContext('webgl', {alpha:true, premultipliedAlpha:true, antialias:false, depth:false});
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
      attribute vec2 point;
      varying vec2 uv;
      void main() {
        uv = point;
        gl_Position = vec4(2. * point - 1., 0., 1.);
      }`);
    compile(gl.FRAGMENT_SHADER, `
      precision highp float;
      varying vec2 uv;
      uniform sampler2D artwork, tile;
      uniform vec4 tiling;
      uniform float radiusRange, softness, progress, whiteAlpha;
      void main() {
        vec2 grid = (uv - .5) * tiling.xy;
        vec2 cell = floor(grid) / tiling.xy;
        vec2 ratio = tiling.zw / min(tiling.z, tiling.w);
        float radius = length(cell * ratio) / .7;
        float stretch = max(ratio.x, ratio.y) - 1.;
        float low = -stretch - 1. / radiusRange - 1.01 - softness;
        float high = stretch + softness + 2.01;
        float threshold = mix(low, high, progress) + radius / radiusRange;
        vec4 pattern = texture2D(tile, grid);
        float level = min(pattern.a, max(max(pattern.r, pattern.g), pattern.b));
        float visible = smoothstep(threshold - softness, threshold + softness, level);
        vec4 color = texture2D(artwork, uv);
        float a = color.a * visible;
        float white = floor(whiteAlpha * 255. + .5) / 255. * visible;
        gl_FragColor = vec4(color.rgb * a * (1. - white) + white, a * (1. - white) + white);
      }`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([0,0, 1,0, 0,1, 1,1]),gl.STATIC_DRAW);
    const point = gl.getAttribLocation(program, 'point');
    gl.vertexAttribPointer(point,2,gl.FLOAT,false,0,0);
    gl.enableVertexAttribArray(point);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    const loc = key => gl.getUniformLocation(program, key);
    function texture(slot, name, wrap) {
      gl.activeTexture(slot);
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(loc(name), slot - gl.TEXTURE0);
      for (const axis of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D,axis,wrap);
      for (const filter of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D,filter,gl.LINEAR);
      return texture;
    }
    texture(gl.TEXTURE1, 'tile', gl.REPEAT);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,mask);
    texture(gl.TEXTURE0, 'artwork', gl.CLAMP_TO_EDGE);
    gl.uniform4fv(loc('tiling'),DISC_INTRO.tiling);
    gl.uniform1f(loc('radiusRange'),DISC_INTRO.range);
    gl.uniform1f(loc('softness'),DISC_INTRO.smooth);
    renderer = {gl, progress:loc('progress'),white:loc('whiteAlpha')};
    return renderer;
  }
  function curve(keys, time) {
    const [t,a,b,c,d] = keys.findLast(key => time >= key[0]) || keys[0];
    const dt = Math.max(0,time-t);
    return ((a*dt+b)*dt+c)*dt+d;
  }
  function clear() {
    cancelAnimationFrame(raf);
    current?.classList.remove('masked');
    current = null;
    canvas.remove();
  }
  function preload() {
    if (!mask.src) mask.src = 'assets/ui/disc-reveal-mask.webp';
  }
  async function start(host, art) {
    clear();
    preload();
    current = host;
    try {
      await Promise.all([art.decode(),mask.decode()]);
      if (current !== host || !host.isConnected) return;
      const layer = prepare();
      if (!layer) return;
      const {gl} = layer;
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,art);
      const motion = host.getAnimations()[0];
      host.append(canvas);
      let lastStep, lastWhite;
      function frame() {
        if (!host.isConnected) return clear();
        const ratio = Math.min(devicePixelRatio, 2, 2400 / Math.max(1,host.clientWidth));
        const w = Math.max(1,Math.round(host.clientWidth*ratio)), h = Math.max(1,Math.round(host.clientHeight*ratio));
        const resized = canvas.width !== w || canvas.height !== h;
        if (resized) {
          canvas.width = w;
          canvas.height = h;
          gl.viewport(0,0,w,h);
        }
        const time = (motion?.currentTime || 0) / 1000;
        const step = curve(DISC_INTRO.step,time), white = curve(DISC_INTRO.white,time);
        if (resized || step !== lastStep || white !== lastWhite) {
          gl.uniform1f(layer.progress,step);
          gl.uniform1f(layer.white,white);
          gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
          host.classList.add('masked');
          lastStep = step;
          lastWhite = white;
        }
        raf = requestAnimationFrame(frame);
      }
      frame();
    } catch (error) {
      if (current === host) {
        clear();
        console.warn('秘纹揭晓遮罩加载失败',error);
      }
    }
  }
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    renderer = null;
    clear();
  });
  return {start, clear, preload};
})();

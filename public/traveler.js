// Draw the installed model's baked idle poses. Keep the standing sprite visible while loading.
const Traveler = (() => {
  const canvas = document.createElement('canvas');
  canvas.className = 'traveler-model';
  canvas.setAttribute('aria-hidden', 'true');
  let gl, uniforms, attrs, current, prefetched = null, worker, workerFailed = false, workerSeq = 0;
  const workerJobs = new Map();

  function getWorker() {
    if (worker || workerFailed || typeof Worker === 'undefined' || typeof Blob === 'undefined') return worker;
    try {
      const code = `
        const controllers = new Map();
        self.onmessage = async ({data}) => {
          if (data.cancel) {
            controllers.get(data.cancel)?.abort();
            controllers.delete(data.cancel);
            return;
          }
          const {job, url, gzip} = data;
          const ac = new AbortController();
          controllers.set(job, ac);
          try {
            const res = await fetch(url, {signal: ac.signal});
            if (!res.ok) throw Error('旅人资源 ' + res.status);
            const buf = gzip ?
                await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() :
                await res.arrayBuffer();
            self.postMessage({job, buf}, [buf]);
          } catch (error) {
            self.postMessage({job, error: error?.name === 'AbortError' ? 'AbortError' : String(error)});
          } finally {
            controllers.delete(job);
          }
        };
      `;
      const url = URL.createObjectURL(new Blob([code], {type: 'application/javascript'}));
      worker = new Worker(url);
      URL.revokeObjectURL(url);
      worker.onmessage = ({data}) => {
        const entry = workerJobs.get(data.job);
        if (!entry) return;
        workerJobs.delete(data.job);
        if (data.error) entry.reject(Error(data.error));
        else entry.resolve(data.buf);
      };
      worker.onerror = () => {
        workerFailed = true;
        worker?.terminate();
        worker = null;
        for (const entry of workerJobs.values()) entry.reject(Error('WorkerError'));
        workerJobs.clear();
      };
    } catch {
      workerFailed = true;
      worker = null;
    }
    return worker;
  }

  function prepare() {
    if (gl && uniforms) return true;
    try {
      gl = canvas.getContext(
          'webgl', {alpha: true, premultipliedAlpha: true, antialias: false, depth: false});
      if (!gl) return false;
      const program = gl.createProgram();
      const sources = [
        [
          gl.VERTEX_SHADER, `attribute vec2 a_start,a_end,a_uv;
          uniform vec2 u_factor,u_center;
          uniform float u_t;
          uniform vec4 u_project;
          varying vec2 v_pos,v_uv;
          void main() {
            v_pos = mix(a_start,a_end,u_t)*u_factor+u_center;
            gl_Position = vec4(v_pos*u_project.xy+u_project.zw,0.,1.);
            v_uv = a_uv;
          }`
        ],
        [
          gl.FRAGMENT_SHADER, `precision highp float;
          varying vec2 v_pos,v_uv;
          uniform sampler2D u_atlas,u_masks;
          uniform float u_alpha,u_mode;
          uniform vec4 u_bounds,u_tile;
          void main(){
            vec4 color = texture2D(u_atlas,v_uv);
            float opacity = u_alpha;
            if(u_mode>0.5){
              vec2 p = (v_pos-u_bounds.xy)/(u_bounds.zw-u_bounds.xy);
              float inside = step(0.,p.x)*step(0.,p.y)*step(p.x,1.)*step(p.y,1.);
              float mask = texture2D(u_masks,clamp(p,0.,1.)*u_tile.xy+u_tile.zw).a * inside;
              opacity *= u_mode>1.5 ? 1.-mask : mask;
            }
            color.rgb *= color.a;
            gl_FragColor = color * opacity;
          }`
        ]
      ];
      for (const [type, source] of sources) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);
      uniforms = Object.fromEntries([
        't', 'project', 'alpha', 'mode', 'bounds', 'tile', 'atlas', 'masks', 'factor', 'center'
      ].map(name => [name, gl.getUniformLocation(program, 'u_' + name)]));
      attrs = Object.fromEntries(
          ['start', 'end', 'uv'].map(name => [name, gl.getAttribLocation(program, 'a_' + name)]));
      for (const a of Object.values(attrs)) gl.enableVertexAttribArray(a);
      gl.uniform1i(uniforms.atlas, 0);
      gl.uniform1i(uniforms.masks, 1);
      gl.enable(gl.BLEND);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      // Issue a 1x1 warmup draw so ANGLE/GPU drivers finish backend pipeline compilation early.
      const warmBuf = gl.createBuffer();
      const warmTex = gl.createTexture();
      gl.bindBuffer(gl.ARRAY_BUFFER, warmBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Int16Array(6), gl.STATIC_DRAW);
      gl.vertexAttribPointer(attrs.start, 2, gl.SHORT, false, 0, 0);
      gl.vertexAttribPointer(attrs.end, 2, gl.SHORT, false, 0, 0);
      gl.vertexAttribPointer(attrs.uv, 2, gl.UNSIGNED_SHORT, true, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, warmTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, warmTex);
      gl.uniform1f(uniforms.mode, 1);
      gl.uniform1f(uniforms.alpha, 0);
      gl.uniform4f(uniforms.bounds, 0, 0, 1, 1);
      gl.uniform4f(uniforms.tile, 1, 1, 0, 0);
      gl.uniform4f(uniforms.project, 1, 1, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.deleteBuffer(warmBuf);
      gl.deleteTexture(warmTex);
      return true;
    } catch {
      uniforms = null;
      return false;
    }
  }

  function closeImages(images) {
    if (!images) return;
    for (const im of images) im?.close();
  }

  function disposePrefetch(entry) {
    if (!entry || entry.disposed) return;
    entry.disposed = true;
    entry.abort.abort();
    closeImages(entry.images);
    entry.images = null;
  }

  function clearPreload() {
    if (!prefetched) return;
    disposePrefetch(prefetched);
    prefetched = null;
  }

  function clear() {
    if (!current) return;
    current.abort.abort();
    cancelAnimationFrame(current.raf);
    if (gl && !gl.isContextLost()) {
      for (const t of current.textures) gl.deleteTexture(t);
      for (const b of current.buffers) gl.deleteBuffer(b);
      if (current.fbo) gl.deleteFramebuffer(current.fbo);
    }
    current.still.hidden = false;
    canvas.remove();
    current = null;
  }

  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    clear();
    uniforms = null;
  });

  const AVIF_PROBE = 'data:image/avif;base64,AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUEAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAIAAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAQAAAAEAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBIAAAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAKG1kYXQSAAoHOAAGkBDQaTITGUJjBMPPPPNBIACQQRnsduDvYA==';
  let avifSupported = null;
  function supportsAvif() {
    if (!avifSupported) {
      avifSupported = fetch(AVIF_PROBE)
          .then(r => r.blob())
          .then(b => createImageBitmap(b))
          .then(bm => { bm.close(); return true; })
          .catch(() => false);
    }
    return avifSupported;
  }

  async function read(url, signal, headers) {
    const response = await fetch(url, headers ? {signal, headers} : {signal});
    if (!response.ok) throw Error('旅人资源 ' + response.status);
    return response;
  }

  function unpack(scene, buffer) {
    if (scene.v !== 3) throw Error('不支持的旅人模型格式');
    let offset = 0;
    function take(Type, n) {
      const data = new Type(buffer, offset, n);
      offset += n * Type.BYTES_PER_ELEMENT;
      return data;
    }
    const uv = take(Uint16Array, scene.vertices * 2), indices = take(Uint16Array, scene.indices);
    const count = scene.steps * scene.meshes.length;
    const order = take(Uint16Array, count), opacity = take(Uint8Array, count);
    offset += (4 - (offset & 3)) & 3;
    const stride = scene.vertices * 2, rank = scene.rank, n16 = scene.basis16, n8 = rank - n16;
    const coeffs = take(Float32Array, scene.steps * rank);
    const mean = take(Int16Array, stride);
    const basis16 = take(Int16Array, n16 * stride);
    const basis8 = take(Int8Array, n8 * stride);
    if (offset !== buffer.byteLength) throw Error('旅人网格数据长度不符');
    return {
      uv, indices, order, opacity, coeffs, mean, basis16, basis8, stride, rank, n16,
      scratch: new Float32Array(stride),
      poseBuf: new Int16Array(stride)
    };
  }

  function reconstructFrame(data, f, out) {
    const {mean, coeffs, basis16, basis8, stride, rank, n16, scratch} = data;
    for (let j = 0; j < stride; j++) scratch[j] = mean[j];
    const cOff = f * rank;
    for (let k = 0; k < n16; k++) {
      const w = coeffs[cOff + k];
      const bOff = k * stride;
      for (let j = 0; j < stride; j++) scratch[j] += w * basis16[bOff + j];
    }
    for (let k = n16; k < rank; k++) {
      const w = coeffs[cOff + k];
      const bOff = (k - n16) * stride;
      for (let j = 0; j < stride; j++) scratch[j] += w * basis8[bOff + j];
    }
    for (let j = 0; j < stride; j++) {
      const v = Math.round(scratch[j]);
      out[j] = v < -32768 ? -32768 : v > 32767 ? 32767 : v;
    }
  }

  async function loadMeshData(scene, url, signal) {
    const gzip = url.endsWith('.gz');
    if (gzip && typeof DecompressionStream === 'undefined') throw Error('浏览器不支持 Gzip 解压');
    const w = getWorker();
    if (w) {
      try {
        const buf = await new Promise((resolve, reject) => {
          const job = ++workerSeq;
          const onAbort = () => {
            if (!workerJobs.has(job)) return;
            workerJobs.delete(job);
            w.postMessage({cancel: job});
            reject(Error('AbortError'));
          };
          if (signal.aborted) return reject(Error('AbortError'));
          signal.addEventListener('abort', onAbort, {once: true});
          workerJobs.set(job, {
            resolve: b => {
              signal.removeEventListener('abort', onAbort);
              resolve(b);
            },
            reject: e => {
              signal.removeEventListener('abort', onAbort);
              reject(e);
            }
          });
          w.postMessage({job, url: new URL(url, location.href).href, gzip});
        });
        return unpack(scene, buf);
      } catch (error) {
        if (signal.aborted || error?.message === 'AbortError') throw error;
      }
    }
    const bytes = await read(url, signal).then(
        r => gzip ? new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : r.arrayBuffer());
    return unpack(scene, bytes);
  }

  function fetchBundle(id) {
    const entry = {id, abort: new AbortController(), disposed: false, images: null, promise: null};
    const base = 'assets/travelers/' + id + '/', signal = entry.abort.signal;
    entry.promise = (async () => {
      const images = [];
      try {
        const [scene, avif] = await Promise.all([
          read(base + 'scene.json', signal).then(r => r.json()),
          supportsAvif()
        ]);
        const imgHeaders = avif ? {Accept: 'image/avif,image/webp,*/*'} : undefined;
        const [meshData] = await Promise.all([
          loadMeshData(scene, base + (scene.idle || 'idle.gz'), signal),
          Promise.all(scene.textures.map(async (file, i) => {
            const blob = await (await read(base + file, signal, imgHeaders)).blob();
            const im = await createImageBitmap(blob, {premultiplyAlpha: 'none', colorSpaceConversion: 'none'});
            if (signal.aborted || entry.disposed) {
              im.close();
              return;
            }
            images[i] = im;
          }))
        ]);
        if (signal.aborted || entry.disposed) {
          closeImages(images);
          throw Error('AbortError');
        }
        entry.images = images;
        return {scene, meshData, images};
      } catch (error) {
        closeImages(images);
        if (prefetched === entry) prefetched = null;
        throw error;
      }
    })();
    return entry;
  }

  function preload(id) {
    if (!RECRUIT_TRAVELERS.includes(id)) return null;
    if (prefetched?.id === id && !prefetched.disposed) return prefetched.promise;
    clearPreload();
    prefetched = fetchBundle(id);
    prefetched.promise.catch(() => {});
    return prefetched.promise;
  }

  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));

  async function upload(s, images) {
    const data = s.meshData, scene = s.scene;
    function buffer(target, content, usage) {
      const b = gl.createBuffer();
      s.buffers.push(b);
      gl.bindBuffer(target, b);
      gl.bufferData(target, content, usage);
      return b;
    }
    function texture(wrap = gl.CLAMP_TO_EDGE) {
      const tex = gl.createTexture();
      s.textures.push(tex);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      return tex;
    }
    // Create the mask FBO before uploading large atlases so checkFramebufferStatus does not flush them.
    s.grid = Math.max(1, Math.ceil(Math.sqrt(scene.masks.length)));
    s.tileSize = Math.min(384, Math.floor(gl.getParameter(gl.MAX_TEXTURE_SIZE) / s.grid));
    s.edge = s.grid * s.tileSize;
    gl.activeTexture(gl.TEXTURE0);
    s.maskAtlas = texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, s.edge, s.edge, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    s.blank = texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    s.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.maskAtlas, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw Error('旅人遮罩缓冲区不可用');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    buffer(gl.ARRAY_BUFFER, data.uv, gl.STATIC_DRAW);
    gl.vertexAttribPointer(attrs.uv, 2, gl.UNSIGNED_SHORT, true, 0, 0);
    s.staticIbo = buffer(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW);
    s.batchIndices = new Uint16Array(data.indices.length);
    s.batchIbo = buffer(gl.ELEMENT_ARRAY_BUFFER, data.indices.byteLength, gl.DYNAMIC_DRAW);
    s.batches = null;
    s.batchBase = -1;
    s.batchOther = -1;
    s.batchF = -1;
    s.batchNext = -1;
    s.vbo = [0, 1].map(() => buffer(gl.ARRAY_BUFFER, data.stride * 2, gl.DYNAMIC_DRAW));
    s.frames = [-1, -1];
    let first = 0;
    s.offsets = scene.meshes.map(([n]) => {
      const start = first;
      first += n * 2;
      return start;
    });
    gl.uniform2fv(uniforms.center, scene.center);
    gl.uniform2fv(uniforms.factor, scene.factor);

    // Spread 2048x2048 atlas uploads across frames to avoid freezing the entrance animation.
    s.atlases = [];
    for (let i = 0; i < images.length; i++) {
      if (i > 0) {
        await nextFrame();
        if (current !== s || s.abort.signal.aborted || gl.isContextLost()) return false;
      }
      gl.activeTexture(gl.TEXTURE0);
      // The CN model atlases use bilinear repeat sampling with a single mip level.
      const tex = texture(gl.REPEAT);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, images[i]);
      images[i].close();
      images[i] = null;
      s.atlases.push(tex);
    }
    return true;
  }

  function ensureBatches(s, f, next) {
    if (s.batchF === f && s.batchNext === next) return;
    const sc = s.scene, data = s.meshData, count = sc.meshes.length;
    const base = f * count, other = next * count;
    if (s.batches && s.batchBase >= 0) {
      let same = true;
      for (let n = 0; n < count; n++) {
        const i = data.order[base + n];
        if (i !== data.order[s.batchBase + n] ||
            data.opacity[base + i] !== data.opacity[s.batchBase + i] ||
            data.opacity[other + i] !== data.opacity[s.batchOther + i]) {
          same = false;
          break;
        }
      }
      if (same) {
        s.batchF = f;
        s.batchNext = next;
        return;
      }
    }
    const packed = s.batchIndices, src = data.indices;
    const batches = [];
    let cursor = 0, cur = null;
    for (let n = 0; n < count; n++) {
      const i = data.order[base + n];
      const op0 = data.opacity[base + i], op1 = data.opacity[other + i];
      if (op0 === 0 && op1 === 0) continue;
      const [nIdx, atlas, flags, mask] = sc.meshes[i];
      const blend = (flags & 1) ? 1 : (flags & 2) ? 2 : 0;
      const mode = mask < 0 ? 0 : (flags & 8) ? 2 : 1;
      const srcStart = s.offsets[i] >> 1;
      packed.set(src.subarray(srcStart, srcStart + nIdx), cursor);
      if (cur && cur.atlas === atlas && cur.blend === blend && cur.mode === mode &&
          cur.mask === mask && cur.op0 === op0 && cur.op1 === op1) {
        cur.count += nIdx;
      } else {
        cur = {offset: cursor * 2, count: nIdx, atlas, blend, mode, mask, op0, op1};
        batches.push(cur);
      }
      cursor += nIdx;
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, s.batchIbo);
    gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, packed.subarray(0, cursor));
    s.batches = batches;
    s.batchBase = base;
    s.batchOther = other;
    s.batchF = f;
    s.batchNext = next;
  }

  function draw(s, now) {
    if (current !== s) return;
    const sc = s.scene, data = s.meshData;
    resizeRecruitCanvas(canvas);
    const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
    // A callback queued during rendering can receive the timestamp of a frame that began before upload.
    const elapsed = Math.max(0, now - s.start) / 1000;
    const cursor = s.reduced ? 0 : elapsed % sc.duration / sc.duration * sc.steps;
    const f = Math.floor(cursor), next = (f + 1) % sc.steps, t = cursor - f;
    // Reuse whichever VBO slot already holds f or next so sequential frames upload only once.
    let startSlot = s.frames[0] === f ? 0 : s.frames[1] === f ? 1 : -1;
    let endSlot = s.frames[0] === next ? 0 : s.frames[1] === next ? 1 : -1;
    if (startSlot < 0) {
      startSlot = endSlot === 0 ? 1 : 0;
      reconstructFrame(data, f, data.poseBuf);
      gl.bindBuffer(gl.ARRAY_BUFFER, s.vbo[startSlot]);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.poseBuf);
      s.frames[startSlot] = f;
      if (next === f) endSlot = startSlot;
    }
    if (endSlot < 0) {
      endSlot = startSlot === 0 ? 1 : 0;
      reconstructFrame(data, next, data.poseBuf);
      gl.bindBuffer(gl.ARRAY_BUFFER, s.vbo[endSlot]);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.poseBuf);
      s.frames[endSlot] = next;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, s.vbo[startSlot]);
    gl.vertexAttribPointer(attrs.start, 2, gl.SHORT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.vbo[endSlot]);
    gl.vertexAttribPointer(attrs.end, 2, gl.SHORT, false, 0, 0);
    gl.uniform1f(uniforms.t, t);

    ensureBatches(s, f, next);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, s.blank);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // Live2D Cubism/Mask adds coverage from each source into the target channel.
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.uniform1f(uniforms.mode, 0);
    gl.uniform1f(uniforms.alpha, 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, s.staticIbo);
    let boundAtlas = -1;
    for (const [j, refs] of sc.masks.entries()) {
      const [x, y, x1, y1] = sc.maskBounds[j], w = x1 - x, h = y1 - y;
      gl.viewport(
          j % s.grid * s.tileSize + 1, Math.floor(j / s.grid) * s.tileSize + 1, s.tileSize - 2,
          s.tileSize - 2);
      gl.uniform4f(uniforms.project, 2 / w, 2 / h, -1 - 2 * x / w, -1 - 2 * y / h);
      for (const i of refs) {
        const [n, atlas] = sc.meshes[i];
        if (atlas !== boundAtlas) {
          gl.bindTexture(gl.TEXTURE_2D, s.atlases[atlas]);
          boundAtlas = atlas;
        }
        gl.drawElements(gl.TRIANGLES, n, gl.UNSIGNED_SHORT, s.offsets[i]);
      }
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, s.maskAtlas);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, s.batchIbo);
    const unit = 100 * Math.min(width / 2160, height / 1080), [x, y, zoom] = sc.frame;
    gl.uniform4f(
        uniforms.project, 2 * unit * zoom / width, -2 * unit * zoom / height, 2 * x * unit / width,
        2 * y * unit / height);
    let boundBlend = -1, boundMode = -1, boundMask = -1, boundAlpha = -1;
    const tile = (s.tileSize - 2) / s.edge;
    for (let k = 0; k < s.batches.length; k++) {
      const b = s.batches[k];
      const alpha = b.op0 === b.op1 ? b.op0 / 255 : ((1 - t) * b.op0 + t * b.op1) / 255;
      if (alpha < .001) continue;
      if (alpha !== boundAlpha) {
        gl.uniform1f(uniforms.alpha, alpha);
        boundAlpha = alpha;
      }
      if (b.mode !== boundMode) {
        gl.uniform1f(uniforms.mode, b.mode);
        boundMode = b.mode;
      }
      if (b.mask >= 0 && b.mask !== boundMask) {
        gl.uniform4fv(uniforms.bounds, sc.maskBounds[b.mask]);
        gl.uniform4f(
            uniforms.tile, tile, tile, (b.mask % s.grid * s.tileSize + 1) / s.edge,
            (Math.floor(b.mask / s.grid) * s.tileSize + 1) / s.edge);
        boundMask = b.mask;
      }
      if (b.blend !== boundBlend) {
        if (b.blend === 1)
          gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
        else if (b.blend === 2)
          gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
        else
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        boundBlend = b.blend;
      }
      if (b.atlas !== boundAtlas) {
        gl.bindTexture(gl.TEXTURE_2D, s.atlases[b.atlas]);
        boundAtlas = b.atlas;
      }
      gl.drawElements(gl.TRIANGLES, b.count, gl.UNSIGNED_SHORT, b.offset);
    }
    canvas.style.visibility = 'visible';
    s.still.hidden = true;
    if (!s.reduced) s.raf = requestAnimationFrame(time => draw(s, time));
  }

  async function start(id, still) {
    clear();
    if (!RECRUIT_TRAVELERS.includes(id)) return false;
    let entry;
    if (prefetched?.id === id && !prefetched.disposed) {
      entry = prefetched;
      prefetched = null;
    } else {
      clearPreload();
      entry = fetchBundle(id);
    }
    const s = current = {
      abort: entry.abort,
      textures: [],
      buffers: [],
      still,
      raf: 0,
      reduced: matchMedia('(prefers-reduced-motion:reduce)').matches
    };
    let images = null;
    try {
      if (!prepare()) {
        clear();
        return false;
      }
      const bundle = await entry.promise;
      images = bundle.images;
      entry.images = null;
      if (current !== s) return false;
      s.scene = bundle.scene;
      s.meshData = bundle.meshData;
      if (!await upload(s, images)) return false;
      if (current !== s || gl.isContextLost()) throw Error('旅人模型上传失败');
      canvas.style.visibility = 'hidden';
      still.after(canvas);
      await nextFrame();
      if (current !== s || gl.isContextLost()) return false;
      s.start = performance.now();
      draw(s, s.start);
      return true;
    } catch {
      if (current === s) clear();
      return false;
    } finally {
      closeImages(images);
      if (entry.images) {
        closeImages(entry.images);
        entry.images = null;
      }
    }
  }
  const resize = new ResizeObserver(() => {
    if (current?.reduced && canvas.isConnected) draw(current, performance.now());
  });
  resize.observe(canvas);
  return {prepare, preload, clearPreload, start, clear};
})();

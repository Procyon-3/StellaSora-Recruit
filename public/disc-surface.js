// Project the original sprites directly into the final device-pixel buffer.
// The projected mask is sampled per fragment, so tilting never stretches a masked bitmap.
function createDiscSurface(onLost) {
  const canvas = document.createElement("canvas");
  canvas.className = "disc-surface";
  const gl = canvas.getContext("webgl", {alpha:true, antialias:true, depth:false, premultipliedAlpha:true});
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
    uniform mat3 projection, maskInverse;
    varying highp vec2 uv;
    varying highp vec3 maskPoint;
    void main() {
      vec3 p = projection * vec3(corner, 1.);
      gl_Position = vec4(p.x / 540. - p.z, p.z - p.y / 540., 0., p.z);
      uv = corner;
      maskPoint = maskInverse * p;
    }`);
  shader(gl.FRAGMENT_SHADER, `
    precision highp float;
    uniform sampler2D sprite, mask;
    uniform bool masked;
    uniform float opacity;
    varying vec2 uv;
    varying vec3 maskPoint;
    void main() {
      float alpha = opacity;
      if (masked) {
        vec2 coord = maskPoint.xy / maskPoint.z;
        if (any(lessThan(coord,vec2(0.))) || any(greaterThan(coord,vec2(1.)))) discard;
        alpha *= texture2D(mask, coord).a;
      }
      gl_FragColor = texture2D(sprite, uv) * alpha;
    }`);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0,0, 1,0, 0,1, 1,1]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, "corner");
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  const uniform = name => gl.getUniformLocation(program, name);
  const projection = uniform("projection"), maskInverse = uniform("maskInverse");
  const opacity = uniform("opacity"), masked = uniform("masked");
  gl.uniform1i(uniform("sprite"), 0);
  gl.uniform1i(uniform("mask"), 1);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.enable(gl.BLEND);
  const textures = [];
  function release() {
    for (const texture of textures) gl.deleteTexture(texture);
    textures.length = 0;
    canvas.remove();
  }
  canvas.addEventListener("webglcontextlost", () => { release(); onLost(); });
  function attach(host, layers) {
    release();
    gl.activeTexture(gl.TEXTURE0);
    for (const {image} of layers) {
      const texture = gl.createTexture();
      textures.push(texture);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    }
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw Error("秘纹贴图上传失败");
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, textures[0]);
    gl.activeTexture(gl.TEXTURE0);
    host.append(canvas);
  }
  function matrix(m, w, h) {
    return [m.m11*w,m.m12*w,m.m14*w, m.m21*h,m.m22*h,m.m24*h, m.m41,m.m42,m.m44];
  }
  function draw(layers, poses) {
    resizeRecruitCanvas(canvas);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (let i = 0; i < layers.length; i++) {
      const {layer} = layers[i], [w,h] = layer.size;
      if (layer.mask === "write") {
        const inverse = new DOMMatrix().scale(1/w, 1/h).multiply(poses[i].inverse());
        gl.uniformMatrix3fv(maskInverse, false, matrix(inverse, 1, 1));
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, textures[i]);
        gl.activeTexture(gl.TEXTURE0);
        continue;
      }
      gl.uniform1i(masked, layer.mask === "read");
      gl.uniform1f(opacity, layer.alpha);
      gl.uniformMatrix3fv(projection, false, matrix(poses[i], w, h));
      gl.blendFunc(gl.ONE, layer.additive ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
      gl.bindTexture(gl.TEXTURE_2D, textures[i]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }
  return {attach, draw, release};
}

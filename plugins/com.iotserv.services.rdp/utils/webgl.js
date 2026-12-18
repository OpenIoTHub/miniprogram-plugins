'use strict';

// Minimal WebGL 1.0 desktop renderer.
// Uses gl.texImage2D / gl.texSubImage2D with RGBA UNSIGNED_BYTE Uint8Array so
// Dimina's native C++ rle32-v1 binary canvas bridge transfers pixels without
// pure-JS PNG compression, Base64 encoding, or putImageData JSON arrays.
// Keeps default UNPACK_ALIGNMENT=4 and UNPACK_FLIP_Y_WEBGL=false (flipping Y
// in the vertex shader) so Dimina's fast CanvasTextureUpload stays active.

const VS_SOURCE = [
  'attribute vec2 a_pos;',
  'uniform vec4 u_uv;',
  'varying vec2 v_uv;',
  'void main() {',
  '  vec2 unit = a_pos * 0.5 + 0.5;',
  '  v_uv = vec2(u_uv.x + unit.x * u_uv.z, u_uv.y + (1.0 - unit.y) * u_uv.w);',
  '  gl_Position = vec4(a_pos, 0.0, 1.0);',
  '}',
].join('\n');

const FS_SOURCE = [
  'precision mediump float;',
  'uniform sampler2D u_tex;',
  'varying vec2 v_uv;',
  'void main() {',
  '  gl_FragColor = texture2D(u_tex, v_uv);',
  '}',
].join('\n');

const BLIT_VS_SOURCE = [
  'attribute vec2 a_pos;',
  'uniform vec4 u_dst;',
  'uniform vec4 u_src;',
  'varying vec2 v_uv;',
  'void main() {',
  '  vec2 unit = a_pos * 0.5 + 0.5;',
  '  vec2 ndc = vec2((u_dst.x + unit.x * u_dst.z) * 2.0 - 1.0, (u_dst.y + unit.y * u_dst.w) * 2.0 - 1.0);',
  '  v_uv = vec2(u_src.x + unit.x * u_src.z, u_src.y + unit.y * u_src.w);',
  '  gl_Position = vec4(ndc, 0.0, 1.0);',
  '}',
].join('\n');

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return shader;
}

function linkProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) return null;
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.bindAttribLocation(program, 0, 'a_pos');
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return program;
}

function configureTexture(gl, tex) {
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

function createRenderer(node) {
  if (!node || typeof node.getContext !== 'function') return null;
  let gl = null;
  try {
    gl = node.getContext('webgl', {
      alpha: false,
      depth: false,
      stencil: false,
      antialias: false,
      preserveDrawingBuffer: true,
    });
  } catch (error) {
    gl = null;
  }
  if (!gl) return null;

  const program = linkProgram(gl, VS_SOURCE, FS_SOURCE);
  if (!program) return null;

  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const mainTex = gl.createTexture();
  if (!mainTex) return null;
  configureTexture(gl, mainTex);

  const uUv = gl.getUniformLocation(program, 'u_uv');
  const uTex = gl.getUniformLocation(program, 'u_tex');
  gl.useProgram(program);
  gl.uniform1i(uTex, 0);
  gl.uniform4f(uUv, 0, 0, 1, 1);

  let blitProgram = null;
  let imgTex = null;
  let fbo = null;
  let uBlitDst = null;
  let uBlitSrc = null;

  function ensureBlit() {
    if (blitProgram) return true;
    blitProgram = linkProgram(gl, BLIT_VS_SOURCE, FS_SOURCE);
    if (!blitProgram) return false;
    imgTex = gl.createTexture();
    fbo = gl.createFramebuffer();
    if (!imgTex || !fbo) return false;
    configureTexture(gl, imgTex);
    uBlitDst = gl.getUniformLocation(blitProgram, 'u_dst');
    uBlitSrc = gl.getUniformLocation(blitProgram, 'u_src');
    const uBlitTex = gl.getUniformLocation(blitProgram, 'u_tex');
    gl.useProgram(blitProgram);
    gl.uniform1i(uBlitTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, mainTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return true;
  }

  let width = 0;
  let height = 0;
  let uvX = 0;
  let uvY = 0;
  let uvW = 1;
  let uvH = 1;
  let disposed = false;

  function draw() {
    if (disposed || width <= 0 || height <= 0) return;
    if (fbo) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, mainTex);
    gl.uniform4f(uUv, uvX, uvY, uvW, uvH);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  return {
    get width() { return width; },
    get height() { return height; },
    resize(w, h) {
      if (disposed) return;
      const rw = Math.max(1, w | 0);
      const rh = Math.max(1, h | 0);
      width = rw;
      height = rh;
      node.width = rw;
      node.height = rh;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, mainTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, rw, rh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      if (fbo) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, mainTex, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
      uvX = 0;
      uvY = 0;
      uvW = 1;
      uvH = 1;
    },
    uploadFull(pixels, w, h) {
      if (disposed) return;
      const rw = w | 0;
      const rh = h | 0;
      if (rw !== width || rh !== height) this.resize(rw, rh);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, mainTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, rw, rh, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      draw();
    },
    uploadRect(x, y, w, h, pixels) {
      if (disposed || width <= 0 || height <= 0) return;
      const rx = x | 0;
      const ry = y | 0;
      const rw = w | 0;
      const rh = h | 0;
      if (rx === 0 && ry === 0 && rw === width && rh === height) {
        this.uploadFull(pixels, rw, rh);
        return;
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, mainTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, rx, ry, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      draw();
    },
    drawImageRect(img, sx, sy, sw, sh, imgW, imgH, dx, dy, dw, dh) {
      if (disposed || width <= 0 || height <= 0 || !img || imgW <= 0 || imgH <= 0) return;
      if (!ensureBlit()) return;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, imgTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, width, height);
      gl.useProgram(blitProgram);
      gl.uniform4f(uBlitDst, dx / width, dy / height, dw / width, dh / height);
      gl.uniform4f(uBlitSrc, sx / imgW, sy / imgH, sw / imgW, sh / imgH);
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      draw();
    },
    setUv(x, y, w, h) {
      uvX = x;
      uvY = y;
      uvW = w;
      uvH = h;
      draw();
    },
    draw: draw,
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        gl.deleteTexture(mainTex);
        if (imgTex) gl.deleteTexture(imgTex);
        if (fbo) gl.deleteFramebuffer(fbo);
        gl.deleteBuffer(quad);
        gl.deleteProgram(program);
        if (blitProgram) gl.deleteProgram(blitProgram);
      } catch (error) {
        // already lost
      }
    },
  };
}

module.exports = {
  createRenderer: createRenderer,
};

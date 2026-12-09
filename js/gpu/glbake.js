// GLSL-Einmalberechnungen im WebGPU-Pfad (F4): Die Weltkarte erzeugt Höhen- und Wolkenkarte mit einem GLSL-
// Rauschshader und liest die Höhenkarte SYNCHRON für die Spiellogik zurück (Land/Wasser, Städte, Routen).
// Damit Weltgenerierung und Spielstände bitgleich zum WebGL2-Pfad bleiben, rechnet hier derselbe GLSL-Quelltext
// in einem kleinen, unsichtbaren WebGL2-Hilfskontext (kein three); das Ergebnis geht als DataTexture an WebGPU.
import * as THREE from 'three';

let _gl = null;
function context() {
  if (_gl && !_gl.isContextLost()) return _gl;
  const c = document.createElement('canvas');
  c.width = c.height = 4;
  _gl = c.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
  if (!_gl) throw new Error('WebGL2-Hilfskontext nicht verfügbar');
  return _gl;
}

const VERT = 'attribute vec2 aP; varying vec2 vUv; void main(){ vUv = aP * 0.5 + 0.5; gl_Position = vec4(aP, 0.0, 1.0); }';

/** Rendert ein Vollbild-Viereck (vUv 0..1, y nach oben) mit dem GLSL-ES-1.0-Fragmentshader; uniforms: { name: Zahl | [x,y(,z(,w))] } */
export function bakeGLSL(w, h, fragmentShader, uniforms = {}) {
  const gl = context();
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { const log = gl.getShaderInfoLog(s); gl.deleteShader(s); throw new Error('GLSL-Hilfsshader: ' + log); }
    return s;
  };
  const vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, fragmentShader);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs); gl.attachShader(prog, fs);
  gl.bindAttribLocation(prog, 0, 'aP');
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('GLSL-Hilfsprogramm: ' + gl.getProgramInfoLog(prog));
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.useProgram(prog);
  for (const [name, v] of Object.entries(uniforms)) {
    const loc = gl.getUniformLocation(prog, name);
    if (!loc) continue;
    if (typeof v === 'number') gl.uniform1f(loc, v);
    else if (v.length === 2) gl.uniform2f(loc, v[0], v[1]);
    else if (v.length === 3) gl.uniform3f(loc, v[0], v[1], v[2]);
    else gl.uniform4f(loc, v[0], v[1], v[2], v[3]);
  }
  gl.viewport(0, 0, w, h);
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  const data = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fb); gl.deleteTexture(tex); gl.deleteBuffer(buf); gl.deleteProgram(prog); gl.deleteShader(vs); gl.deleteShader(fs);
  return data;
}

/** Ersatz für ein WebGLRenderTarget mit gebackener Karte: { texture, data, width, height, dispose() } */
export function bakeToTexture(w, h, fragmentShader, uniforms, { wrapS = THREE.RepeatWrapping } = {}) {
  const data = bakeGLSL(w, h, fragmentShader, uniforms);
  const texture = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.wrapS = wrapS; texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false; texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return { texture, data, width: w, height: h, isBakedMap: true, dispose() { texture.dispose(); } };
}

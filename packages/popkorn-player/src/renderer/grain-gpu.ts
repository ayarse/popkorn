import type { ParticleField } from "../scene/particles.js";
import type { GrainMatrix } from "./grains.js";
import { newCanvas } from "./new-canvas.js";
import type { RGBAColor } from "./types.js";

type Paint = RGBAColor | Float32Array | null;

interface Program {
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  ramp: WebGLTexture;
  rampFor: Paint | undefined;
  uniforms: { at: WebGLUniformLocation | null; read: () => number }[];
  at: Record<"m0" | "m1" | "view", WebGLUniformLocation | null>;
  /** Largest grain in scene px; 0 when the formulas move it. */
  largest: () => number;
  used: number;
}

// Vertex attributes guaranteed by WebGL2, less one for the source's colors; four values each.
const MAX_FIXED = 60;
// Grains and fields kept on the GPU before the ones no longer drawn are dropped.
const MAX_HELD = 2_000_000;
const MAX_FIELDS = 32;
// A point is dropped once its centre leaves the viewport, so that reaches past the canvas.
const MARGIN = 512;

/** Runs the grain formulas and the splatting in one WebGL2 draw; same result as GrainRaster. */
// shortcut: 8-bit blending, so grains fainter than 1/255 vanish; use a 16F target if a scene needs haze.
export class GrainGpu {
  /** Off forces the CPU path. */
  static enabled = true;
  private gl: WebGL2RenderingContext | null | undefined;
  private programs = new Map<ParticleField, Program>();
  // Fields this GPU can't run.
  private unfit = new WeakSet<ParticleField>();
  // Biggest point it draws whole (px).
  private maxPoint = 0;
  private clock = 0;

  /** Null when this field or browser needs the CPU path. */
  draw(
    field: ParticleField,
    m: GrainMatrix,
    w: number,
    h: number,
    paint: Paint,
    additive: boolean,
  ): HTMLCanvasElement | null {
    if (!GrainGpu.enabled || w < 1 || h < 1 || field.count === 0) return null;
    if (!paint && !field.source) return null;
    if (this.gl === undefined) this.gl = this.open();
    const { gl } = this;
    if (!gl || gl.isContextLost() || this.unfit.has(field)) return null;
    let p = this.programs.get(field);
    if (!p) {
      const built = this.build(gl, field);
      if (!built) {
        this.unfit.add(field);
        return null;
      }
      p = built;
      this.programs.set(field, p);
      this.trim(gl);
    }
    p.used = ++this.clock;
    const scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
    // NOTE: a size that changes per frame isn't checked; bounding its formula would catch it.
    if (p.largest() * scale + 2 > this.maxPoint) return null;

    const canvas = gl.canvas as HTMLCanvasElement;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(-MARGIN, -MARGIN, w + 2 * MARGIN, h + 2 * MARGIN);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(p.program);
    gl.bindVertexArray(p.vao);
    gl.bindTexture(gl.TEXTURE_2D, p.ramp);
    if (p.rampFor !== paint) {
      p.rampFor = paint;
      this.setRamp(gl, paint);
    }
    for (const u of p.uniforms) gl.uniform1f(u.at, u.read());
    gl.uniform3f(p.at.m0, m.a, m.c, m.e);
    gl.uniform3f(p.at.m1, m.b, m.d, m.f);
    gl.uniform3f(p.at.view, w, h, scale);
    gl.blendFunc(gl.ONE, additive ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.POINTS, 0, field.count);
    return canvas;
  }

  private open(): WebGL2RenderingContext | null {
    const canvas = newCanvas(1, 1);
    const gl = canvas?.getContext("webgl2", { antialias: false, depth: false });
    if (!canvas || !gl) return null;
    gl.enable(gl.BLEND);
    // Past twice the margin, a grain still on screen can have its centre dropped.
    this.maxPoint = Math.min(
      gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1],
      2 * MARGIN,
    );
    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this.programs.clear();
      this.unfit = new WeakSet();
    });
    canvas.addEventListener("webglcontextrestored", () => gl.enable(gl.BLEND));
    return gl;
  }

  private build(
    gl: WebGL2RenderingContext,
    field: ParticleField,
  ): Program | null {
    const s = field.shader();
    if (s.fixed.length > MAX_FIXED) return null;
    const packs = Math.ceil(s.fixed.length / 4);
    const own = field.source !== null;
    const vertex = `#version 300 es
precision highp float;
precision highp sampler2D;
${Array.from({ length: packs }, (_, i) => `layout(location=${i}) in vec4 a${i};`).join("\n")}
${own ? `layout(location=${packs}) in vec3 own;` : ""}
${s.uniforms.map((u) => `uniform float ${u.name};`).join("\n")}
uniform vec3 m0, m1, view;
uniform sampler2D ramp;
flat out vec4 color;
flat out vec3 grain;
float power(float a, float b) {
  if (b == 0.0) return 1.0;
  float r = pow(abs(a), b);
  if (a >= 0.0) return r;
  return fract(b) != 0.0 ? 1e30 : mod(b, 2.0) == 0.0 ? r : -r;
}
void main() {
${s.fixed.map((name, i) => `float ${name}=a${i >> 2}.${"xyzw"[i & 3]};`).join("\n")}
${s.body}
  float d = ${s.roots.size} * view.z;
  float a = min(${s.roots["grain-opacity"]}, 1.0);
  gl_Position = vec4(9.0, 9.0, 9.0, 1.0);
  gl_PointSize = 1.0;
  if (!(a > 0.0) || !(d > 0.0)) return;
  if (d < 1.0) { a *= d * d; d = 1.0; }
  vec3 at = vec3(${s.roots.x}, ${s.roots.y}, 1.0);
  vec2 p = vec2(dot(m0, at), dot(m1, at));
  vec4 c = texelFetch(ramp, ivec2(clamp(${s.roots["fill-position"]}, 0.0, 1.0) * 255.0 + 0.5, 0), 0);
  ${own ? "if (c.a < 0.0) c = vec4(own, 1.0);" : ""}
  a *= c.a;
  color = vec4(c.rgb * a, a);
  grain = vec3(p, d);
  gl_PointSize = ceil(d) + 1.0;
  vec2 at01 = (p + ${MARGIN}.0) / (view.xy + ${2 * MARGIN}.0);
  gl_Position = vec4(at01.x * 2.0 - 1.0, 1.0 - at01.y * 2.0, 0.0, 1.0);
}`;
    // Coverage per pixel, as GrainRaster: a square while small, a circle past 4px.
    const fragment = `#version 300 es
precision highp float;
uniform vec3 view;
flat in vec4 color;
flat in vec3 grain;
out vec4 result;
void main() {
  vec2 off = abs(vec2(gl_FragCoord.x, view.y - gl_FragCoord.y) - grain.xy);
  float r = grain.z * 0.5 + 0.5;
  vec2 side = clamp(r - off, 0.0, 1.0);
  float cover = grain.z > 4.0 ? clamp(r - length(off), 0.0, 1.0) : side.x * side.y;
  if (cover <= 0.0) discard;
  result = color * cover;
}`;
    const program = link(gl, vertex, fragment);
    if (!program) return null;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buffers: WebGLBuffer[] = [];
    const upload = (data: ArrayBufferView, n: number, type: number): void => {
      const at = buffers.length;
      const buffer = gl.createBuffer()!;
      buffers.push(buffer);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, n, type, type !== gl.FLOAT, 0, 0);
    };
    const columns = s.columns();
    const uniformSize = s.uniforms.find((u) => u.name === s.roots.size);
    const sizes = columns[s.fixed.indexOf(s.roots.size)];
    const largest = sizes?.reduce((a, b) => Math.max(a, b), 0) ?? 0;
    const pack = new Float32Array(field.count * 4);
    for (let i = 0; i < packs; i++) {
      for (let j = 0; j < 4; j++) {
        const col = columns[i * 4 + j];
        if (col) for (let k = 0; k < field.count; k++) pack[k * 4 + j] = col[k];
      }
      upload(pack, 4, gl.FLOAT);
    }
    if (field.source) upload(field.source.rgb, 3, gl.UNSIGNED_BYTE);
    const ramp = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, ramp);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const at = (name: string) => gl.getUniformLocation(program, name);
    return {
      program,
      vao,
      buffers,
      ramp,
      rampFor: undefined,
      uniforms: s.uniforms
        .map((u) => ({ at: at(u.name), read: u.read }))
        .filter((u) => u.at),
      at: { m0: at("m0"), m1: at("m1"), view: at("view") },
      largest: uniformSize?.read ?? (() => largest),
      used: this.clock,
    };
  }

  // 256 colors; a negative alpha means "use the source's own".
  private setRamp(gl: WebGL2RenderingContext, paint: Paint): void {
    let data = paint instanceof Float32Array ? paint : new Float32Array(1024);
    if (paint && !(paint instanceof Float32Array)) {
      const { r, g, b, a } = paint;
      data = Float32Array.from(
        { length: 1024 },
        (_, i) => [r / 255, g / 255, b / 255, a][i & 3],
      );
    } else if (!paint) data.fill(-1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32F,
      256,
      1,
      0,
      gl.RGBA,
      gl.FLOAT,
      data,
    );
  }

  private trim(gl: WebGL2RenderingContext): void {
    // Drawn within the last round of every field means still on screen somewhere.
    const live = this.clock - this.programs.size;
    let held = 0;
    for (const f of this.programs.keys()) held += f.count;
    const oldest = [...this.programs].sort((a, b) => a[1].used - b[1].used);
    for (const [f, p] of oldest) {
      if (held <= MAX_HELD && this.programs.size <= MAX_FIELDS) return;
      if (p.used >= live) continue;
      held -= f.count;
      this.programs.delete(f);
      for (const b of p.buffers) gl.deleteBuffer(b);
      gl.deleteVertexArray(p.vao);
      gl.deleteTexture(p.ramp);
      gl.deleteProgram(p.program);
    }
  }
}

function link(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
): WebGLProgram | null {
  const program = gl.createProgram()!;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  const log = (gl.getAttachedShaders(program) ?? [])
    .map((s) => gl.getShaderInfoLog(s))
    .join("");
  console.warn(`[popkorn] particles: drawing on the CPU instead; ${log}`);
  gl.deleteProgram(program);
  return null;
}

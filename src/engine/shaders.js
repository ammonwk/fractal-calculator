// The shader programs around a formula: iterate -> measure -> shade -> compose.
//
//   iterate  advances pixels by a bounded number of steps and saves where they got to, so a frame
//            never has to wait for a slow region however deep it is
//   measure  turns finished pixels into (smooth iteration count, gradient of that count)
//   shade    colours those values; palettes can change or animate without re-iterating anything
//   compose  draws the coloured tiles onto the screen
import { GLSL_MATH, deltaCode, directCode } from './codegen.js';
import { FIRST_LEVEL } from './orbit.js';
import { TILE } from './view.js';

export const RUN = 0;
export const ESCAPED = 1;
export const INSIDE = 2;
export const CAPPED = 3;
export const STUCK = 4;

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray; precision highp usampler2D; precision highp usampler2DArray;
`;

export const QUAD_VERTEX = `${HEAD}
uniform vec4 u_rect;   // x, y, w, h in clip space
const vec2 P[4] = vec2[4](vec2(0, 0), vec2(1, 0), vec2(0, 1), vec2(1, 1));
void main() { gl_Position = vec4(u_rect.xy + P[gl_VertexID] * u_rect.zw, 0.0, 1.0); }`;

const STATUS = `// spelled out because compilers may turn !(x <= y) into x > y, which NaN slips through
bool beyond(float x, float limit) { return x > limit || isnan(x) || isinf(x); }
const uint RUN = 0u, ESCAPED = 1u, INSIDE = 2u, CAPPED = 3u, STUCK = 4u;\n`;

// How far between two whole iterations the escape happened, continuous across iterations.
const SMOOTH = `
uniform float u_lnR, u_logDegree;
float lnmag(vec2 z) {
  float k = max(abs(z.x), abs(z.y));
  if (beyond(k, 1e38)) return 88.0;
  return log(k) + 0.5*log(dot(z/k, z/k));
}
float grow(float lr) { return log(1.0 + (lr > 20.0 ? lr : log(1.0 + exp(lr)))); }
float overshoot(vec2 z, float before) {
  float l = lnmag(z);
  if (u_logDegree > 0.0) return log(max(l / u_lnR, 1e-6)) / u_logDegree;
  float h = grow(l), h0 = grow(before);
  return h - h0 < 1e-6 ? 0.0 : clamp((h - grow(u_lnR)) / (h - h0), 0.0, 1.0);
}
`;

const IO = (live) =>
    `
uniform int u_pass;       // how many times this block has been drawn; 0 starts it
` +
    (live
        ? `
layout(location = 0) out uvec2 o_raw;
void finish(uint status, int n, float part) { o_raw = uvec2(uint(n) | (status << 28), floatBitsToUint(part)); }
`
        : `
uniform usampler2D u_s0, u_s1, u_s2;
layout(location = 0) out uvec4 o_s0;
layout(location = 1) out uvec4 o_s1;
layout(location = 2) out uvec2 o_s2;
// State alternates between two textures. A finished sample is copied across once so both hold it,
// then never drawn again; when a block draws nothing, it's done.
// Every sample carries the stamp of the job it belongs to. A GPU under pressure may drop work; what is
// left behind from an earlier job is then recognised, and started over, instead of passing for this one's.
uniform int u_stamp;
#define STAMPED(st) ((st) | uint(u_stamp) << 3)
uniform usampler2DArray u_known;   // a tile being refined starts from what it already resolved
uniform ivec3 u_knownAt;
bool known(ivec2 p) {
  if (u_knownAt.z < 0) return false;
  ivec2 q = p - 1;
  if (min(q.x, q.y) < 0 || max(q.x, q.y) >= ${TILE + 2}) return false;
  uvec2 v = texelFetch(u_known, u_knownAt + ivec3(q, 0), 0).xy;
  if (v.x >> 28 != ESCAPED && v.x >> 28 != INSIDE) return false;
  o_s0 = uvec4(floatBitsToUint(float(v.y & 1023u) / 1024.0), 0, 0, 0);
  o_s1 = uvec4(0, 0, v.x & 0x0fffffffu, STAMPED(v.x >> 28));
  o_s2 = uvec2(0, u_pass);
  return true;
}
#define SETTLED(st, p) if (st != RUN) { \\
    uvec4 d = texelFetch(u_s2, p, 0); \\
    if (u_pass != int(d.y) + 1) discard; \\
    o_s0 = texelFetch(u_s0, p, 0); o_s1 = texelFetch(u_s1, p, 0); o_s2 = d.xy; return; }
`);

// steps between bookkeeping; a power of two
const BURST = 8;

const COMMON = `
uniform ivec2 u_slot;     // this block's corner in the working texture
uniform vec2 u_org;       // position of its first sample
uniform float u_dx;       // spacing between samples
uniform int u_steps, u_maxIter;   // iterations to advance by now, and to give up at
uniform float u_R2;
#define u_init (u_pass == 0)
`;

export function directShader(program, live) {
    const d = directCode(program);
    const j = program.julia;
    return `${HEAD}${STATUS}${GLSL_MATH}${SMOOTH}${IO(live)}${COMMON}
${program.consts.length ? `uniform vec2 u_k[${program.consts.length}];` : ''}
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec2 pos = u_org + vec2(px - u_slot) * u_dx;
  vec2 z = ${j ? 'pos' : 'vec2(0.0)'}, c = ${j ? 'vec2(0.0)' : 'pos'}, zs = vec2(1e30);
  int n = 0;
  uint status = RUN;
  float before = 0.0;
  ${
      live
          ? ''
          : `uvec4 b = texelFetch(u_s1, px, 0);
  if (u_init || b.w >> 3 != uint(u_stamp)) { if (known(px - u_slot)) return; }
  else {
    uvec4 a = texelFetch(u_s0, px, 0);
    status = b.w & 7u;
    SETTLED(status, px)
    z = uintBitsToFloat(a.xy); zs = uintBitsToFloat(a.zw); n = int(b.z);
  }`
  }
  ${d.hoisted}
  vec2 last = z;
  int goal = n + u_steps;
  while (n < goal) {
    // a burst of bare steps, then the bookkeeping
    int stop = min(n + ${BURST}, u_maxIter);
    while (n < stop) {
      last = z;
      ${d.body}
      z = ${d.result};
      n++;
      if (beyond(dot(z, z), u_R2)) { status = ESCAPED; break; }
    }
    if (status == ESCAPED) break;
    // returning to exactly the same value means it cycles forever: inside the set
    if (z == zs) { status = INSIDE; break; }
    if ((n & (n - 1)) == 0) zs = z;
    if (n >= u_maxIter) { status = CAPPED; break; }
  }
  if (status == RUN && n >= u_maxIter) status = CAPPED;
  float part = status == ESCAPED ? 1.0 - overshoot(z, lnmag(last)) : 0.0;
  ${
      live
          ? 'finish(status, status == ESCAPED ? n - 1 : n, part);'
          : `
  if (status == ESCAPED) { z.x = part; n--; }
  o_s0 = uvec4(floatBitsToUint(z), floatBitsToUint(zs)); o_s1 = uvec4(0, 0, n, STAMPED(status)); o_s2 = uvec2(0, u_pass);`
  }
}`;
}

export function deltaShader(program, live) {
    const d = deltaCode(program);
    const direct = directCode(program);
    const j = program.julia;
    const trees = d.trees.length;
    const cIndex = program.nodes.findIndex((n) => n.op === 'c');
    const hoistedNames = [...direct.hoisted.matchAll(/^\s*vec2 (t\d+)/gm)].map((h) => h[1]);
    const hoisted = direct.hoisted.replace(/vec2 (t\d+ =)/g, '$1');
    const general = !program.simple; // z^n + c needs no fallback: its difference rule is exact at any size
    return `${HEAD}${STATUS}${GLSL_MATH}${d.math}${SMOOTH}${IO(live)}${COMMON}
uniform sampler2D u_orbit, u_ab, u_rare;
uniform sampler2D u_coef, u_square, u_meta;     // jumps: (A, B), D, and (exponents of A and B, radius, exponent of D)
uniform int u_scale;      // positions are in units of 2^u_scale
uniform vec2 u_c;         // the reference's c
uniform ivec3 u_from0, u_fromZ;   // start, end, loop of the orbit from 0 and of the pixel's own orbit
uniform bvec2 u_ended;    // whether each of those orbits ended by escaping
uniform vec2 u_trap;      // how close (log2) to each of them, where it's close to its cycle, there's no way back from
uniform int u_off[32], u_top;
uniform vec4 u_first;     // row 0 of the orbit from 0
${program.consts.length ? `uniform vec2 u_k[${program.consts.length}];` : ''}
${trees ? `uniform vec2 u_tree[${trees}];` : ''}
${d.globals}
float s;
vec4 at(sampler2D t, int i) { return texelFetch(t, ivec2(i & 2047, i >> 11), 0); }
float p2(int e) { return e < -126 ? 0.0 : intBitsToFloat((min(e, 127) + 127) << 23); }
int expo(float x) { return ((floatBitsToInt(x) >> 23) & 255) - 126; }
${d.stepFn}
${d.restFn}
${hoistedNames.map((h) => `vec2 ${h};`).join(' ')}
vec2 straight(vec2 z, vec2 c) {
  ${direct.body}
  return ${direct.result};
}
vec2 w; int E;            // the pixel is at reference + w * 2^E
void rescaleBy(float size, float k) {
  s = size;
  ${d.rescale}
}
void rescale() { rescaleBy(p2(E), p2(u_scale - E)); }
void normalize_w() {
  float m = max(abs(w.x), abs(w.y));
  if (!(m > 0.0) || m > 1e38) return;
  int q = max(expo(m), ${j ? '-100000' : 'u_scale - 8 - E'});
  w *= p2(-q); E += q;
}
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec2 pos = u_org + vec2(px - u_slot) * u_dx;
  vec2 ws = vec2(0.0);
  int Es = 1 << 30, m = 0, n = 0, turns = 0;
  uint status = RUN;
  w = ${j ? 'pos; m = u_fromZ.x' : 'vec2(0.0)'};
  E = u_scale;
  ${
      live
          ? ''
          : `uvec4 b = texelFetch(u_s1, px, 0);
  if (u_init || b.w >> 3 != uint(u_stamp)) { if (known(px - u_slot)) return; }
  else {
    uvec4 a = texelFetch(u_s0, px, 0);
    status = b.w & 7u;
    SETTLED(status, px)
    uvec2 q = texelFetch(u_s2, px, 0).xy;
    w = uintBitsToFloat(a.xy); ws = uintBitsToFloat(a.zw);
    E = int(b.x); m = int(b.y); n = int(b.z); Es = int(q.x); turns = int(q.y);
  }`
  }
  float s0 = p2(u_scale);
  g_cut = false;
  ${d.prepare}
  bool split = g_cut;
  rescale();
  vec2 c = u_c + pos * s0;
  vec4 o = m >= 0 ? at(u_orbit, m) : vec4(0.0);  // reference z; which special row applies, + 0.5 at an orbit's end; jump radius
  ${hoisted}
  vec2 z = m >= 0 ? o.xy + s*w : w, last = z;
  // whether the orbit of 0 is a reference at all: a formula with a pole at 0 leaves it no rows
  bool from0 = !(u_from0.x == u_from0.y && u_ended.x);
  float zz = 0.0, dd = s*s*dot(w, w);
  int goal = n + u_steps;
  while (n < goal) {
    if (n >= u_maxIter) { status = CAPPED; break; }
${
    j
        ? `if (m < 0) {
      // on its own: the pixel is far from the reference, or there is no reference left
      last = w;
      w = straight(w, c);
      z = w;
      n++;
      if (beyond(dot(w, w), u_R2)) { status = ESCAPED; break; }
      if (w == ws) { status = INSIDE; break; }
      if ((++turns & (turns - 1)) == 0) ws = w;
      continue;
    }`
        : ''
}
    float size = max(0.5*log2(dot(w, w)) + float(E), -1e29);
    if (o.w > size && u_top > 0) {
      // jump: the difference is still small enough for the precomputed polynomial
      int k = ${FIRST_LEVEL}, j = (m - 1) >> k, idx = u_off[k] + j;
      vec4 M = at(u_meta, idx);
      while (k < u_top && (j & 1) == 0) {
        int up = u_off[k + 1] + (j >> 1);
        vec4 M2 = at(u_meta, up);
        if (!(M2.z > size) || n + (2 << k) > u_maxIter) break;
        k++; j >>= 1; idx = up; M = M2;
      }
      vec4 K = at(u_coef, idx);
      vec2 D = at(u_square, idx).xy;
      int e1 = int(M.x) + E, e2 = int(M.y) + u_scale, e3 = int(M.w) + 2 * E, e = max(max(e1, e2), e3);
      w = cmul(K.xy, w) * p2(e1 - e) + cmul(D, csqr(w)) * p2(e3 - e)${j ? '' : ' + cmul(K.zw, pos) * p2(e2 - e)'};
      E = e; m += 1 << k; n += 1 << k;
      normalize_w(); rescale();
      last = z;
      o = at(u_orbit, m);
      vec2 d = s * w;
      z = o.xy + d;
      zz = dot(z, z); dd = dot(d, d);
    } else ${
        d.hasRest
            ? `if (o.z >= 1.0) {
      // a special row: near a critical point the derivative is far smaller than a float next to 1
      // can show, or its rounded reference value spoils the formula's own difference rules
      ${program.hasCut ? 'g_cut = split;' : ''}
      int r = 4 * int(o.z) - 4;
      vec4 A = at(u_rare, r + 1), B = at(u_rare, r + 2), T = at(u_rare, r + 3);
      bool taylor = T.w > -1e29;
      // beyond a Taylor radius, or when the pixel's value dominates a tiny reference, the formula
      // itself is well conditioned and evaluates the step more safely than a difference would
      bool direct = ${j ? '(taylor ? !(size < T.w) : (dot(o.xy, o.xy) == 0.0 || size > 0.5*log2(dot(o.xy, o.xy)) + 1.0))' : 'false'};
      if (direct) {
        last = z;
        z = straight(z, c);
        n++;
        m++;
        o = at(u_orbit, m);
        zz = dot(z, z);
        if (beyond(zz, u_R2)) { status = ESCAPED; break; }
        float od = dot(o.xy, o.xy);
        if (fract(o.z) > 0.4 || od > 1e4 * zz) {
          // the reference value is far too large to subtract the pixel from without losing it
          w = z; E = 0;
          if (from0) { m = u_from0.x; o = at(u_orbit, m); dd = dot(w, w); rescaleBy(1.0, s0); continue; }
          m = -1; ws = vec2(1e30, 1e30); Es = 0; turns = 0;
          rescaleBy(1.0, s0);
          continue;
        }
        w = z - o.xy;
        E = 0; rescaleBy(1.0, s0);
        dd = dot(w, w);
      } else {
        vec2 q;
        int e3;
        if (taylor) { q = cmul(T.xy, csqr(w)); e3 = int(T.z) + 2 * E; }
        else { q = restDelta(o.xy, w); e3 = 2 * E; }
        int e1 = int(A.z) + E, e2 = int(B.z) + u_scale, e = max(max(e1, e2), e3);
        w = cmul(A.xy, w) * p2(e1 - e)${j ? '' : ' + cmul(B.xy, pos) * p2(e2 - e)'} + q * p2(e3 - e);
        E = e;
        normalize_w(); rescale();
        m++; n++;
        last = z;
        o = at(u_orbit, m);
        vec2 d = s * w;
        z = o.xy + d;
        zz = dot(z, z); dd = dot(d, d);
        ${program.hasCut ? `if (g_cut) { z = straight(last, c); w = z - o.xy; E = 0; rescale(); zz = dot(z, z); dd = dot(w, w); }` : ''}
      }
    } else `
            : ''
    }{
      // a burst of bare steps, until something needs attention
      int n0 = n - m, stop = min(m + ${BURST}, u_maxIter - n0);
      bool left = false;
      ${d.exact ? 'vec2 slope = pos * p2(u_scale - E);' : ''}
      do {
        ${program.hasCut ? 'g_cut = split;' : ''}
        last = z;
        ${
            general
                ? j
                    ? `if (dd > 0.05) {
          // far from the reference there's nothing to cancel, so iterate the pixel itself from here
          // (unless the orbit of 0 can take it back and keep its precision)
          if (!from0) {
            n = n0 + m;
            w = z; E = 0; m = -1; ws = vec2(1e30, 1e30); Es = 0; turns = 0;
            rescaleBy(1.0, s0);
            left = true;
            break;
          }
          z = straight(z, c);
          m++;
          o = at(u_orbit, m);
          w = z - o.xy;
          if (E != 0) { E = 0; rescaleBy(1.0, s0); ${d.exact ? 'slope = pos * s0;' : ''} }
          zz = dot(z, z); dd = dot(w, w);
          ${program.hasCut ? 'g_cut = false;' : ''}
          continue;
        }`
                    : `if (dd > 0.05) {
          // far from the reference there's nothing to cancel, so just evaluate the formula
          z = straight(z, c);
          m++;
          o = at(u_orbit, m);
          w = z - o.xy;
          if (E != 0) { E = 0; rescaleBy(1.0, s0); ${d.exact ? 'slope = pos * s0;' : ''} }
          zz = dot(z, z); dd = dot(w, w);
          ${program.hasCut ? 'g_cut = false;' : ''}
          continue;
        }`
                : ''
        }
        ${
            d.exact
                ? `vec4 A = at(u_ab, m);
        w = cmul(A.xy, w)${j || cIndex < 0 ? '' : ' + cmul(A.zw, slope)'} + s * restDelta(o.xy, w);`
                : 'w = stepDelta(o.xy, w);'
        }
        m++;
        o = at(u_orbit, m);
        vec2 d = s * w;
        z = o.xy + d;
        zz = dot(z, z); dd = dot(d, d);
      } while (m < stop && zz <= u_R2 && zz >= dd && o.z == 0.0 && !(o.w > size)${program.hasCut ? ' && !g_cut' : ''});
      if (left) continue;
      n = n0 + m;
      ${program.hasCut ? `if (g_cut) { z = straight(last, c); w = z - o.xy; E = 0; rescale(); zz = dot(z, z); dd = dot(w, w); }` : ''}
      float big = max(abs(w.x), abs(w.y));
      if (big > 1e6 || big < 1e-9) { normalize_w(); rescale(); }
    }
    if (beyond(zz, u_R2)) { status = ESCAPED; break; }
    if (o.z == 0.0) {
      // Closer to 0 than to the reference? Then restart from the orbit of 0, where precision is plentiful.
      if (zz < dd) {
        if (from0 || ${!j}) { w = z; E = 0; m = u_from0.x; o = u_first; rescaleBy(1.0, s0); }
        else { w = z; E = 0; m = -1; ws = vec2(1e30, 1e30); Es = 0; turns = 0; rescaleBy(1.0, s0); }
        // landing on exactly the same state twice means it cycles forever: inside the set
        if (w == ws && Es == 0) { status = INSIDE; break; }
        if ((++turns & (turns - 1)) == 0) { ws = w; Es = 0; }
      }
      continue;
    }
    // special rows: a reference value too small for a float, the end of an orbit, or somewhere it is close
    // to a cycle. There, others may be close enough never to get away again. They could go on getting
    // closer forever without ever repeating themselves.
    bool own = ${j ? 'm >= u_fromZ.x' : 'false'}, end = fract(o.z) > 0.4;
    if (${j ? '' : 'u_top > 0 && '}fract(o.z) > 0.0 && 0.5*log2(max(dot(w, w), 1e-37)) + float(E) < (own ? u_trap.y : u_trap.x)) { status = INSIDE; break; }
    bool anchor = zz < dd, tiny = false;
    vec2 zw = w;
    if (o.z >= 1.0) {
      vec4 Z = at(u_rare, 4 * int(o.z) - 4);
      int up = int(Z.z) - E;
      tiny = Z.z < 0.0 && up < 40;
      if (tiny) { zw = Z.xy * p2(up) + w; anchor = dot(zw, zw) < dot(w, w); }
    }
    if (anchor || end) {
      int loop = own ? u_fromZ.z : u_from0.z;
      if (!anchor && loop >= 0) m = loop;
      else if (!anchor && !(own ? u_ended.y : u_ended.x) && dd < 1e-6 * zz) { status = STUCK; break; }
      else if (from0 || ${!j}) { if (tiny) w = zw; else { w = z; E = 0; } m = u_from0.x; }
      else { w = z; E = 0; m = -1; ws = vec2(1e30, 1e30); Es = 0; turns = 0; }
      if (m >= 0 && (tiny || E != 0)) normalize_w();
      rescale();
      if (m >= 0) {
        if (w == ws && E == Es) { status = INSIDE; break; }
        if ((++turns & (turns - 1)) == 0) { ws = w; Es = E; }
        o = at(u_orbit, m);
      }
    }
  }
  if (status == RUN && n >= u_maxIter) status = CAPPED;
  float part = status == ESCAPED ? 1.0 - overshoot(z, lnmag(last)) : 0.0;
  ${
      live
          ? 'finish(status, status == ESCAPED ? n - 1 : n, part);'
          : `
  if (status == ESCAPED) { w.x = part; n--; }
  o_s0 = uvec4(floatBitsToUint(w), floatBitsToUint(ws)); o_s1 = uvec4(E, m, n, STAMPED(status)); o_s2 = uvec2(Es, status == RUN ? turns : u_pass);`
  }
}`;
}

// Packs a finished sample into two 32-bit words:
//   x: iteration count (28 bits) | status (4 bits)
//   y: fraction (10 bits) | log2 of the gradient (11 bits) | its direction (11 bits)
export const measureShader = (live) => `${HEAD}${STATUS}
uniform ivec2 u_from, u_to, u_size;
${live ? '' : 'uniform int u_stamp;'}
${live ? 'uniform usampler2D u_raw;' : 'uniform usampler2D u_s0, u_s1;'}
layout(location = 0) out uvec2 o_value;
uint status(ivec2 p, out int n, out float part) {
  ${
      live
          ? `uvec2 r = texelFetch(u_raw, p, 0).xy;
  n = int(r.x & 0x0fffffffu); part = uintBitsToFloat(r.y); return r.x >> 28;`
          : `uvec4 b = texelFetch(u_s1, p, 0);
  n = int(b.z); part = uintBitsToFloat(texelFetch(u_s0, p, 0).x);
  return b.w >> 3 == uint(u_stamp) ? b.w & 7u : RUN;`
  }
}
int n0; float f0;
vec2 toward(ivec2 p) {          // (difference, whether usable)
  int n; float f;
  if (status(p, n, f) != ESCAPED) return vec2(0.0);
  return vec2(float(n - n0) + (f - f0), 1.0);
}
float slope(vec2 a, vec2 b) {   // a: next - here, b: previous - here; ignore a side that jumps
  if (a.y + b.y == 0.0) return 0.0;
  if (a.y == 0.0) return -b.x;
  if (b.y == 0.0) return a.x;
  float p = a.x, q = -b.x;
  if (abs(p) > 2.5 * abs(q) + 0.002) return q;
  if (abs(q) > 2.5 * abs(p) + 0.002) return p;
  return 0.5 * (p + q);
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) - u_to + u_from;
  uint st = status(p, n0, f0);
  if (st != ESCAPED) { o_value = uvec2(st << 28, 0u); return; }
  ivec2 lo = u_from - ${live ? '0' : '1'}, hi = u_from + u_size - ${live ? '1' : '0'};
  #define NEAR(d) toward(clamp(p + d, lo, hi))
  vec2 g = vec2(slope(NEAR(ivec2(1, 0)), NEAR(ivec2(-1, 0))), slope(NEAR(ivec2(0, 1)), NEAR(ivec2(0, -1))));
  float m = length(g);
  float whole = floor(f0);
  uint part = uint(clamp((f0 - whole) * 1024.0, 0.0, 1023.0));
  uint lm = m > 0.0 ? uint(clamp((log2(m) + 14.0) * 48.0, 1.0, 2047.0)) : 0u;
  uint an = m > 0.0 ? uint(fract(atan(g.y, g.x) / 6.283185307) * 2048.0) & 2047u : 0u;
  o_value = uvec2(uint(max(n0 + int(whole), 0)) | (st << 28), part | (lm << 10) | (an << 21));
}`;

// Nothing here is `flat`, though it might be: Safari has lost the GPU over that.
export const COMPOSE_VERTEX = `${HEAD}
layout(location = 0) in vec4 a_rect;    // x0, y0, x1, y1 in pixels from the centre
layout(location = 1) in vec4 a_tex;     // u, v, size, layer
layout(location = 2) in vec2 a_look;    // opacity, samples per pixel
uniform vec2 u_half;
uniform float u_aspect;
out vec3 v_uv; out vec2 v_look;
const vec2 P[4] = vec2[4](vec2(0, 0), vec2(1, 0), vec2(0, 1), vec2(1, 1));
void main() {
  vec2 q = P[gl_VertexID];
  // neighbouring quads share exactly the same edge values, so no seams open between them
  gl_Position = vec4(vec2(q.x == 0.0 ? a_rect.x : a_rect.z, q.y == 0.0 ? a_rect.y : a_rect.w) / u_half, 0.0, 1.0);
  v_uv = vec3(a_tex.xy + q * a_tex.z * vec2(1.0, u_aspect), a_tex.w);
  v_look = a_look;
}`;

// Averages in linear light over the pixel's footprint, which is what makes fine filaments read as
// smooth lines instead of speckle.
export const COMPOSE_FRAGMENT = `${HEAD}
in vec3 v_uv; in vec2 v_look;
uniform sampler2DArray u_color;
uniform bool u_screen;     // false when drawing into another texture of ours
out vec4 o_color;
// tiles hold the square root of linear light
vec4 tap(vec2 d) { vec4 c = textureLod(u_color, v_uv + vec3(d, 0), 0.0); return vec4(c.rgb * c.rgb, c.a); }
void main() {
  float r = v_look.y;
  vec4 c;
  if (r <= 1.02) c = tap(vec2(0));
  else {
    vec2 h = min(0.25 * r, 0.5) / vec2(textureSize(u_color, 0).xy);
    c = 0.25 * (tap(-h) + tap(vec2(h.x, -h.y)) + tap(vec2(-h.x, h.y)) + tap(h));
  }
  vec3 v = c.rgb / max(c.a, 1e-3);      // samples that aren't known yet are transparent
  // enlarged tiles only speak for places they really know, rather than glowing past their edges
  if (r < 0.9 && c.a < 0.999) c.a *= smoothstep(mix(0.5, 0.92, clamp(-0.2 * log2(r), 0.0, 1.0)), 1.0, c.a);
  if (u_screen) {
    v = mix(12.92 * v, 1.055 * pow(max(v, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), v));
    // a hair of fixed noise hides the steps between 8-bit shades in very gradual gradients
    v += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  } else v = sqrt(v);
  o_color = vec4(v, c.a * v_look.x);
}`;

export { HEAD, STATUS };

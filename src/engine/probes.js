// Asking the GPU about its own results without waiting for it.
//
// Reading GPU memory back stalls the page until everything queued before it has finished. Occlusion
// queries don't: they report, a few frames later, whether a draw touched any pixel. So every question
// here is put as a draw that discards itself when the answer is no, and numbers are sent back one bit
// per query.
import { HEAD, STATUS } from './shaders.js';

/** Runs `prepare(k)` and one draw for each of `count` questions. */
export function ask(gl, count, prepare) {
    return Array.from({ length: count }, (_, k) => {
        prepare(k);
        const query = gl.createQuery();
        gl.beginQuery(gl.ANY_SAMPLES_PASSED, query);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.endQuery(gl.ANY_SAMPLES_PASSED);
        return query;
    });
}

/** The answers as booleans, or null if they aren't in yet. */
export function answers(gl, queries) {
    if (!gl.getQueryParameter(queries[queries.length - 1], gl.QUERY_RESULT_AVAILABLE)) return null;
    return queries.map((query) => { const yes = !!gl.getQueryParameter(query, gl.QUERY_RESULT); gl.deleteQuery(query); return yes; });
}

// What the scheduler wants to know about a finished tile, squeezed into STATS_BITS bits:
//   0-5  2 log2 of the average iteration count      6-8  share of samples still undecided
//   9-10 share that escaped only just before the limit    11  whether part of it is inside the set
export const STATS_BITS = 12;
export const SHARES = [0, 0.01, 0.04, 0.1, 0.2, 0.35, 0.6, 0.9];
export const STATS_FRAGMENT = `${HEAD}${STATUS}
uniform usampler2DArray u_values;
uniform ivec4 u_at[64];       // x, y, layer, iteration limit
layout(location = 0) out uvec4 o_stats;
void main() {
  ivec4 tile = u_at[int(gl_FragCoord.x)];
  uint late = 0u, open = 0u, count = 0u, inside = 0u;
  float sum = 0.0;
  for (int i = 0; i < 100; i++) {
    uint v = texelFetch(u_values, tile.xyz + ivec3((i % 10) * 13 + 5, (i / 10) * 13 + 5, 0), 0).x, n = v & 0x0fffffffu;
    uint st = v >> 28;
    if (st == ESCAPED) { if (n > uint(tile.w) / 2u) late++; sum += float(n); count++; }
    else if (st == INSIDE) inside++;
    else open++;
  }
  uint mean = uint(min(63.0, 2.0 * log2(1.0 + sum / max(float(count), 1.0))));
  uint o = open == 0u ? 0u : open < 3u ? 1u : open < 7u ? 2u : open < 15u ? 3u : open < 28u ? 4u : open < 48u ? 5u : open < 75u ? 6u : 7u;
  uint l = late < 1u ? 0u : late < 3u ? 1u : late < 7u ? 2u : 3u;
  o_stats = uvec4(mean | (o << 6) | (l << 9) | (inside > 3u ? 2048u : 0u), 0, 0, 0);
}`;
// Draws something only where a tile holds detail finer than its samples. In smooth stretches the
// distance estimate guarantees nothing is hiding between samples, so finer tiles can be skipped.
export const DETAIL_FRAGMENT = `${HEAD}${STATUS}
uniform usampler2DArray u_values;
uniform ivec3 u_at;
layout(location = 0) out uvec4 o;
void main() {
  ivec3 p = u_at + ivec3(ivec2(gl_FragCoord.xy), 0);
  uvec2 v = texelFetch(u_values, p, 0).xy;
  uint st = v.x >> 28;
  uvec2 a = texelFetch(u_values, p + ivec3(1, 0, 0), 0).xy, b = texelFetch(u_values, p + ivec3(0, 1, 0), 0).xy;
  if ((st == ESCAPED || st == INSIDE) && a.x >> 28 == st && b.x >> 28 == st) {
    if (st == INSIDE) discard;
    uint lm = (v.y >> 10) & 2047u;
    float slope = lm == 0u ? 0.0 : exp2(float(lm) / 48.0 - 14.0), angle = float(v.y >> 21) / 2048.0 * 6.283185307;
    // smooth means gentle, and the neighbours are where the slope says they should be
    vec2 d = vec2(float(int(a.x) - int(v.x)), float(int(b.x) - int(v.x))) + vec2(float(a.y & 1023u) - float(v.y & 1023u), float(b.y & 1023u) - float(v.y & 1023u)) / 1024.0;
    d = abs(d - slope * vec2(cos(angle), sin(angle)));
    if (slope < 0.125 && max(d.x, d.y) < 0.012 + 0.25 * slope) discard;
  }
  o = uvec4(1);
}`;
export const PROBE_FRAGMENT = `${HEAD}
uniform usampler2D u_stats;
uniform int u_index, u_bit;
layout(location = 0) out uvec4 o;
void main() {
  if (((texelFetch(u_stats, ivec2(u_index, 0), 0).x >> u_bit) & 1u) == 0u) discard;
  o = uvec4(1);
}`;

// The most promising sample to dive towards: near where we're heading, with an iteration count that
// suits the depth. Low counts are empty space; the highest are dust that takes forever and looks like
// noise; between them are the spirals and miniatures. One pixel per tile, then one for the best of
// them: weight (16 bits, always odd) | tile (8 bits) | sample (8 bits).
export const SUMMIT_TILES = 120;
export const SUMMIT_FRAGMENT = `${HEAD}${STATUS}
uniform usampler2DArray u_values;
uniform ivec4 u_at[${SUMMIT_TILES}];     // x, y, layer, unused
uniform vec2 u_place[${SUMMIT_TILES}];   // tile corner relative to where we're heading, in screen heights
uniform float u_step, u_target;
layout(location = 0) out uvec4 o;
void main() {
  int k = int(gl_FragCoord.x);
  uint best = 0u;
  for (int i = 0; i < 225; i++) {
    ivec2 q = ivec2(i % 15, i / 15) * 8 + 8;
    uvec2 v = texelFetch(u_values, ivec3(u_at[k].xy + q, u_at[k].z), 0).xy;
    if (v.x >> 28 != ESCAPED) continue;
    float n = float(v.x & 0x0fffffffu), d = length(u_place[k] + vec2(q) * u_step);
    float w = 3.0 * min(n / u_target, 1.0) - 1.5 * max(0.0, log2(n / u_target) - 0.6) - 4.0 * d;
    best = max(best, ((uint(clamp((w + 12.0) * 4000.0, 1.0, 65534.0)) | 1u) << 16) | (uint(k) << 8) | uint(i));
  }
  o = uvec4(best, 0, 0, 0);
}`;
export const BEST_FRAGMENT = `${HEAD}
uniform usampler2D u_stats;
uniform int u_count;
layout(location = 0) out uvec4 o;
void main() { uint b = 0u; for (int i = 0; i < u_count; i++) b = max(b, texelFetch(u_stats, ivec2(i, 0), 0).x); o = uvec4(b, 0, 0, 0); }`;

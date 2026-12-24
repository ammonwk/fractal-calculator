// Turns measured samples into colour.
//
// Colour depends only on a point's own iteration count, never on what else is in view, so nothing
// changes hue while the picture slides. Counts grow without limit as you descend, so past the first
// hundred or so they are compressed logarithmically.
import { Program } from './gl.js';
import { HEAD, STATUS } from './shaders.js';

export const SCHEMES = [
    'Rainbow',
    'Snowflake',
    'Watercolors',
    'Twinkling Stars',
    'Psychedelics',
    'Fire and Embers',
    'Ocean Waves',
    'Aurora Borealis',
    'The Matrix',
    'Midnight Gold',
    'Ember and Ice',
    'Orchid',
    'Sea Glass',
    'Ink',
];
export const ANIMATED = new Set([
    'Twinkling Stars',
    'Psychedelics',
    'Fire and Embers',
    'Ocean Waves',
    'Aurora Borealis',
    'The Matrix',
]);

export const SHADE_VERTEX = `${HEAD}
layout(location = 0) in vec4 a_rect;   // x, y, w, h in texels, the same in source and target
layout(location = 1) in vec4 a_scale;  // samples per screen pixel; whether undecided samples may still change
uniform vec2 u_size;
flat out float v_scale; flat out float v_open;
const vec2 P[4] = vec2[4](vec2(0, 0), vec2(1, 0), vec2(0, 1), vec2(1, 1));
void main() { v_scale = a_scale.x; v_open = a_scale.y; gl_Position = vec4((a_rect.xy + P[gl_VertexID] * a_rect.zw) / u_size * 2.0 - 1.0, 0.0, 1.0); }`;

// The palettes themselves: colour as a function of iteration count. Needs u_scheme and u_time.
const COLOUR = `
const float TAU = 6.283185307;

vec3 linear(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }

// Eight colours around a loop, blended smoothly.
vec3 ring(vec3 k[8], float x) {
  float f = fract(x) * 8.0;
  int i = int(f);
  float t = f - float(i);
  t = t * t * (3.0 - 2.0 * t);
  return mix(k[i], k[(i + 1) & 7], t);
}
#define C(r, g, b) (vec3(r, g, b) / 255.0)

vec3 scheme(float x) {
  float t = u_time;
  if (u_scheme == 0) return 0.5 + 0.5 * cos(3.0 + x * 0.15 + vec3(0.0, 2.0, 4.0));
  if (u_scheme == 1) { float l = log(1.0 + max(x, 0.0)) / log(800.0); return vec3(1.0 - l, 1.0 - 0.5 * l, 1.0); }
  if (u_scheme == 2) return vec3(0.7 + 0.2 * sin(x * 0.2), 0.5 + 0.3 * cos(x * 0.1), 0.8 + 0.1 * sin(x * 0.3));
  if (u_scheme == 3) {
    float b = x / 400.0;
    vec3 c = mix(mix(vec3(0.0, 0.0, 0.1), vec3(0.0, 0.1, 0.2), b), vec3(0.8, 0.7, 1.0), min(b * 2.0, 1.0));
    return c * mix(1.0, 1.0 + 0.5 * sin(t * 5.0 + x * 2.5), smoothstep(0.2, 0.3, b));
  }
  if (u_scheme == 4) return (0.5 + 0.5 * cos(x * 0.1 + vec3(0.0, 2.0, 4.0))) * abs(sin(t + x * 0.1));
  if (u_scheme == 5) {
    float f = 0.7 + 0.3 * sin(t * 3.9 + x * 5.0);
    vec3 c = f * vec3(1.0, 0.5 * (0.5 + 0.5 * sin(x * 3.0 + t * 1.3)), 0.2 * (0.5 + 0.5 * cos(x * 4.0 - t * 1.95)));
    c = mix(c, vec3(1.0, 0.3, 0.1), smoothstep(0.7, 1.0, sin(t * 6.5 + x * 7.0)) * f);
    return mix(vec3(0.1) + 0.1 * sin(t * 0.5 + x * 0.1), c, smoothstep(4.0, 12.0, x));
  }
  if (u_scheme == 6) {
    float w = 0.6 + 0.4 * sin(t * 2.0 + x * 1.5);
    vec3 c = vec3(0.2 + 0.3 * w, 0.5 + 0.5 * sin(x * 0.3 + t * 2.0) * w, 0.8 + 0.2 * cos(x * 0.5 + t * 3.0) * w);
    return mix(vec3(0.0, 0.1, 0.2) + 0.1 * sin(t * 0.5 + x * 0.2) * vec3(1.0, 0.5, 0.3), c, smoothstep(4.0, 12.0, x));
  }
  if (u_scheme == 7) {
    float h = 0.5 + 0.5 * sin(t + x * 0.8);
    vec3 c = vec3(0.4 + 0.6 * h * (0.5 + 0.5 * cos(x * 1.5 + t * 0.5)), 0.7 + 0.3 * h * (0.5 + 0.5 * sin(x * 1.2 - t * 0.6)), 0.9 + 0.1 * h);
    return mix(vec3(0.0, 0.0, 0.1) + 0.01 * sin(t * 0.1 + x * 0.05), c * smoothstep(0.5, 1.1, abs(sin(t * 0.75 + x * 0.12))) * 0.85, smoothstep(0.8, 2.4, x));
  }
  float loop = x / 62.0;
  if (u_scheme == 9) return ring(vec3[8](C(24, 40, 92), C(34, 88, 160), C(104, 176, 220), C(224, 238, 240), C(252, 222, 150), C(236, 158, 62), C(158, 84, 48), C(64, 44, 84)), loop + 0.06);
  if (u_scheme == 10) return ring(vec3[8](C(72, 20, 44), C(158, 32, 40), C(236, 94, 40), C(254, 194, 98), C(250, 244, 226), C(150, 210, 230), C(58, 130, 188), C(44, 58, 118)), loop + 0.1);
  if (u_scheme == 11) return ring(vec3[8](C(66, 34, 104), C(128, 46, 140), C(206, 82, 160), C(248, 150, 170), C(255, 224, 206), C(214, 186, 236), C(138, 124, 212), C(82, 66, 158)), loop + 0.08);
  if (u_scheme == 12) return ring(vec3[8](C(14, 70, 88), C(22, 118, 126), C(70, 178, 160), C(172, 226, 190), C(250, 248, 224), C(240, 196, 152), C(184, 118, 114), C(72, 76, 112)), loop + 0.08);
  if (u_scheme == 13) return mix(C(246, 242, 232), C(34, 38, 52), 0.5 - 0.5 * cos(TAU * loop * 0.7)) * mix(vec3(1.0), C(250, 244, 236), 0.5);
  float g = step(0.5, abs(sin(t * 3.0 + x * 5.0))) * step(0.9, fract(sin(floor(x * 4.0) * 100.0 + floor(t * 8.0) * 30.0) * 43758.5453));
  return mix(vec3(0.0), vec3(0.0, 0.1 + 0.9 * g, 0.0), smoothstep(0.8, 2.4, x));
}
`;

export const SHADE_FRAGMENT = `${HEAD}${STATUS}
uniform usampler2DArray u_values;
uniform int u_layer, u_scheme;
uniform float u_time, u_shift, u_relief;
flat in float v_scale; flat in float v_open;
layout(location = 0) out vec4 o_color;
${COLOUR}
void main() {
  uvec2 v = texelFetch(u_values, ivec3(ivec2(gl_FragCoord.xy), u_layer), 0).xy;
  uint status = v.x >> 28;
  // Not known yet: leave it clear, so the rougher picture underneath shows instead of a wrong answer.
  if (status == RUN || status == STUCK || (status == CAPPED && v_open > 0.5)) { o_color = vec4(0.0); return; }
  if (status != ESCAPED) { o_color = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float nu = float(v.x & 0x0fffffffu) + float(v.y & 1023u) / 1024.0 - u_shift;
  float x = nu < 120.0 ? nu : 120.0 * (1.0 + log(nu / 120.0));
  vec3 c = linear(scheme(x));

  // The count's gradient gives the distance to the set: 1/gradient, here in screen pixels so every
  // zoom level of tiles agrees. Filaments thinner than a pixel would otherwise be random speckle;
  // fading them by distance draws them as fine lines.
  uint lm = (v.y >> 10) & 2047u;
  if (lm > 0u) {
    float slope = exp2(float(lm) / 48.0 - 14.0) * v_scale, angle = float(v.y >> 21) / 2048.0 * TAU;
    float dist = 0.72 / slope;
    c *= 1.0 - 0.92 * exp(-1.6 * dist);
    float light = cos(angle - 2.35), tilt = u_relief * smoothstep(0.0, 1.0, dist) * smoothstep(0.0004, 0.006, slope);
    c *= 1.0 + 0.5 * tilt * light;
    c += (0.01 + 0.12 * dot(c, vec3(0.3, 0.6, 0.1))) * tilt * pow(max(light, 0.0), 8.0);
  }
  o_color = vec4(sqrt(clamp(c, 0.0, 1.0)), 1.0);     // square root of linear light spends the 10 bits where eyes notice
}`;

// A palette as a small swirling marble: the count climbs by one full loop of colours per turn, like
// the spirals it will be used on.
const LOOPS = {
    Rainbow: 41.888,
    Psychedelics: 62.832,
    'Midnight Gold': 62,
    'Ember and Ice': 62,
    Orchid: 62,
    'Sea Glass': 62,
    Ink: 88.571,
};
const REACH = {
    Snowflake: [3, 420],
    Watercolors: [0, 62],
    'Twinkling Stars': [30, 260],
    'Fire and Embers': [14, 3.2],
    'Ocean Waves': [16, 12],
    'Aurora Borealis': [10, 11],
    'The Matrix': [6, 8],
};
const MARBLE_VERTEX = `${HEAD}
out vec2 v_at;
const vec2 P[4] = vec2[4](vec2(-1, -1), vec2(1, -1), vec2(-1, 1), vec2(1, 1));
void main() { v_at = P[gl_VertexID]; gl_Position = vec4(v_at, 0.0, 1.0); }`;
const MARBLE_FRAGMENT = `${HEAD}
uniform int u_scheme; uniform float u_time, u_loop, u_soft; uniform vec2 u_reach;
in vec2 v_at;
layout(location = 0) out vec4 o_color;
${COLOUR}
vec3 at(vec2 p) {
  float turn = atan(p.y, p.x) / TAU + 0.62 * log2(length(p) + 0.04);
  // palettes that never repeat go there and back instead
  return scheme(u_loop > 0.0 ? 4.0 * u_loop + turn * u_loop : u_reach.x + u_reach.y * abs(fract(turn) * 2.0 - 1.0));
}
void main() {
  vec3 c = vec3(0.0);
  for (int i = 0; i < 16; i++) c += clamp(at(v_at + (vec2(i & 3, i >> 2) - 1.5) * u_soft * 0.25), 0.0, 1.0);
  float r = length(v_at);
  c = c / 16.0 * (1.0 - 0.45 * smoothstep(0.55, 1.0, r)) + 0.16 * smoothstep(0.75, 0.0, length(v_at - vec2(-0.38, 0.42)));
  o_color = vec4(c, 1.0);
}`;

/** Draws every palette's marble, as {name: ImageData}, once the shader has compiled in the background. */
export async function drawMarbles(gl, size) {
    const program = new Program(gl, MARBLE_VERTEX, MARBLE_FRAGMENT);
    while (!program.ready() || document.hidden) {
        if (gl.isContextLost()) return null;
        await new Promise((resolve) => {
            setTimeout(resolve, 30);
        });
    }
    const target = gl.createRenderbuffer();
    const fbo = gl.createFramebuffer();
    const marbles = {};
    gl.bindRenderbuffer(gl.RENDERBUFFER, target);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, size, size);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, target);
    gl.viewport(0, 0, size, size);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    SCHEMES.forEach((name, i) => {
        program.use({
            u_scheme: i,
            u_time: 0.9,
            u_loop: LOOPS[name] || 0,
            u_reach: REACH[name] || [0, 0],
            u_soft: 2 / size,
        });
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const pixels = new Uint8ClampedArray(size * size * 4);
        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        marbles[name] = new ImageData(pixels, size, size);
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    gl.deleteRenderbuffer(target);
    program.dispose();
    return marbles;
}

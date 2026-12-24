// Turns measured samples into colour.
//
// Colour depends only on a point's own iteration count, never on what else is in view, so nothing
// changes hue while the picture slides. Counts grow without limit as you descend, so past the first
// hundred or so they are compressed logarithmically.
import { HEAD, STATUS } from './shaders.js';

export const SCHEMES = ['Rainbow', 'Snowflake', 'Watercolors', 'Twinkling Stars', 'Psychedelics', 'Fire and Embers', 'Ocean Waves', 'Aurora Borealis', 'The Matrix'];
export const ANIMATED = new Set(['Twinkling Stars', 'Psychedelics', 'Fire and Embers', 'Ocean Waves', 'Aurora Borealis', 'The Matrix']);

export const SHADE_VERTEX = `${HEAD}
layout(location = 0) in vec4 a_rect;   // x, y, w, h in texels, the same in source and target
layout(location = 1) in vec4 a_scale;  // samples per screen pixel; whether undecided samples may still change
uniform vec2 u_size;
flat out float v_scale; flat out float v_open;
const vec2 P[4] = vec2[4](vec2(0, 0), vec2(1, 0), vec2(0, 1), vec2(1, 1));
void main() { v_scale = a_scale.x; v_open = a_scale.y; gl_Position = vec4((a_rect.xy + P[gl_VertexID] * a_rect.zw) / u_size * 2.0 - 1.0, 0.0, 1.0); }`;

export const SHADE_FRAGMENT = `${HEAD}${STATUS}
uniform usampler2DArray u_values;
uniform int u_layer, u_scheme;
uniform float u_time, u_shift, u_relief;
flat in float v_scale; flat in float v_open;
layout(location = 0) out vec4 o_color;
const float TAU = 6.283185307;

vec3 linear(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }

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
  float g = step(0.5, abs(sin(t * 3.0 + x * 5.0))) * step(0.9, fract(sin(floor(x * 4.0) * 100.0 + floor(t * 8.0) * 30.0) * 43758.5453));
  return mix(vec3(0.0), vec3(0.0, 0.1 + 0.9 * g, 0.0), smoothstep(0.8, 2.4, x));
}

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
    c += 0.06 * tilt * pow(max(light, 0.0), 8.0);
  }
  o_color = vec4(sqrt(clamp(c, 0.0, 1.0)), 1.0);     // square root of linear light spends the 10 bits where eyes notice
}`;

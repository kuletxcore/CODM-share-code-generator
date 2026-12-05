/*
 * The preview's WebGL shaders: applyGrade from codm.ts as a fragment shader.
 * No imports, so the node tests can load the same GLSL (gpuShader.test.ts).
 *
 * FRAG_LIB holds the precision header, the uniforms and every grade
 * function; FRAG appends the preview's main(). gradeBlock() is the per-pixel
 * grade on scene light, the WebGL twin of makeGradeBlock.
 */

export const VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

export const FRAG_LIB = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec4 uBands;
uniform vec3 uTint[4];
uniform vec4 uP[4];
uniform float uPin;
uniform vec4 uBandsB;
uniform vec3 uTintB[4];
uniform vec4 uPB[4];
uniform vec2 uSize;
uniform float uSplitX;
uniform vec3 uLuma;
uniform float uSmooth;
uniform float uGamma;
uniform float uInvGamma;
uniform float uWhite;
// Game path (PIXEL_TRANSFER + packed keys). The B set is the pinned grade.
uniform float uGame;
uniform vec4 uKey0;
uniform vec4 uKey1Delta;
uniform vec4 uKey2Delta;
uniform vec4 uRamp;
uniform vec4 uKey0B;
uniform vec4 uKey1DeltaB;
uniform vec4 uKey2DeltaB;
uniform vec4 uRampB;
uniform vec3 uLuma709;
uniform float uExposure;
uniform float uTransfer;
uniform vec4 uAces;
uniform float uAcesE;
uniform float uAcesFloor;
uniform float uAcesWhite;
// 1 when a side's code is neutral: the CPU path skips the pixel loop then, so the GPU must too.
uniform float uNeutral;
uniform float uNeutralB;

float luma(vec3 c){ return dot(c, uLuma); }
float smoothB(float a, float b, float x){
  float d = b - a; if (d == 0.0) d = 1e-6;
  float t = clamp((x - a) / d, 0.0, 1.0);
  return uSmooth > 0.5 ? t * t * (3.0 - 2.0 * t) : t;
}
vec3 acesFwd(vec3 x){
  // Clamped from above only, as in codm.ts acesForward: negative lanes go through the curve.
  x = min(x, vec3(uAcesWhite));
  vec3 y = (x * (uAces.x * x + uAces.y)) / (x * (uAces.z * x + uAces.w) + uAcesE);
  return max(y, vec3(uAcesFloor));
}
float acesInv1(float y){
  if (y <= uAcesFloor) return 0.0;
  float cap = uAces.x / uAces.z;
  if (y >= cap) y = cap * (1.0 - 1e-6);
  float A = y * uAces.z - uAces.x;
  float B = y * uAces.w - uAces.y;
  float C = y * uAcesE;
  float disc = max(B * B - 4.0 * A * C, 0.0);
  float s = sqrt(disc);
  float r1 = (-B + s) / (2.0 * A);
  float r2 = (-B - s) / (2.0 * A);
  float x = r1 > 0.0 ? r1 : r2;
  return x > 0.0 ? x : 0.0;
}
vec3 acesInv(vec3 y){ return vec3(acesInv1(y.r), acesInv1(y.g), acesInv1(y.b)); }
vec3 toLinear(vec3 srgb){
  vec3 y = pow(clamp(srgb, 0.0, 1.0), vec3(uGamma));
  if (uTransfer > 0.5) {
    y = min(y, vec3(uWhite));
    return y / max(1.0 - y, vec3(1e-6));
  }
  return acesInv(y);
}
vec3 toEncoded(vec3 v){
  vec3 y = uTransfer > 0.5 ? max(v, 0.0) / (1.0 + max(v, 0.0)) : acesFwd(v);
  // exp2(log2(y) * 0.4545f) as the game encodes; y is at least the floor on the ACES path.
  return exp2(log2(max(y, vec3(1e-30))) * uInvGamma);
}
// Legacy fitted path, kept so USE_GAME_KEY_MODEL can be flipped.
vec3 zone(vec3 v, vec3 tint, vec4 p, float k){
  if (k <= 0.001) return v;
  float l = luma(v);
  v = max(vec3(l) + (v - vec3(l)) * (1.0 + (p.y - 1.0) * k), 0.0);
  return v * (1.0 + (tint - 1.0) * (p.x * k)) * (1.0 + (p.z - 1.0) * k) * (1.0 + (p.w - 1.0) * k);
}
vec3 gradeLegacy(vec3 c, vec4 bands, vec3 tint[4], vec4 p[4]){
  float l0 = luma(c);
  float ws = 1.0 - smoothB(bands.x, bands.y, l0);
  float wh = smoothB(bands.z, bands.w, l0) * (1.0 - ws);
  float wm = max(0.0, 1.0 - ws - wh);
  vec3 v = toLinear(c);
  v = zone(v, tint[0], p[0], ws);
  v = zone(v, tint[1], p[1], wm);
  v = zone(v, tint[2], p[2], wh);
  v = zone(v, tint[3], p[3], 1.0);
  return toEncoded(v);
}
// The grade block on scene light (already divided by E): makeGradeBlock in codm.ts.
vec3 gradeBlock(vec3 v, vec4 k0, vec4 d1, vec4 d2, vec4 ramp){
  float L = dot(v, uLuma709);
  float w1 = clamp(L * ramp.x + ramp.y, 0.0, 1.0);
  float w2 = clamp(L * ramp.z + ramp.w, 0.0, 1.0);
  vec4 key = k0 + d1 * w1 + d2 * w2;
  v = (v * key.w - (L * key.w - L)) * key.rgb;
  v *= max(uExposure, 0.0);
  return toEncoded(v);
}
vec3 gradeGame(vec3 c, vec4 k0, vec4 d1, vec4 d2, vec4 ramp){
  // The decoded screenshot is E times scene light; grade scene light, then apply E again.
  return gradeBlock(toLinear(c) / uExposure, k0, d1, d2, ramp);
}
vec3 grade(vec3 c, bool pin){
  if ((pin ? uNeutralB : uNeutral) > 0.5) return c;
  if (uGame > 0.5) {
    return pin
      ? gradeGame(c, uKey0B, uKey1DeltaB, uKey2DeltaB, uRampB)
      : gradeGame(c, uKey0, uKey1Delta, uKey2Delta, uRamp);
  }
  return pin ? gradeLegacy(c, uBandsB, uTintB, uPB) : gradeLegacy(c, uBands, uTint, uP);
}
`;

const FRAG_MAIN = `
void main(){
  vec3 c = texture2D(uTex, vUv).rgb;
  float col = floor(vUv.x * uSize.x);
  if (uSplitX > 0.0 && col >= uSplitX - 2.0 && col <= uSplitX) {
    gl_FragColor = vec4(1.0, 234.0 / 255.0, 59.0 / 255.0, 1.0);
    return;
  }
  if (col < uSplitX) {
    gl_FragColor = vec4(uPin > 0.5 ? grade(c, true) : c, 1.0);
    return;
  }
  gl_FragColor = vec4(grade(c, false), 1.0);
}
`;

export const FRAG = FRAG_LIB + FRAG_MAIN;

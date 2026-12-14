/*
 * Evo Android Liquid Glass Engine — single shared WebGL2 optical renderer + spring physics.
 * Adapted from bilalgursen/liquid-glass (MIT, https://github.com/bilalgursen/liquid-glass)
 * Copyright (c) 2026 Bilal Abdullah Gürşen — full license text in liquid-glass-LICENSE.txt
 * for zero-dependency vanilla Android Chromium WebView execution.
 *
 * Architecture:
 * - One shared offscreen WebGL2 context renders every visible glass control and blits into
 *   each control's lightweight 2D <canvas>, avoiding WebView WebGL context limits.
 * - Zero idle cost: rAF stops completely when springs and press lights settle, skips
 *   off-screen views, skips identical uniform frames, and pauses when document is hidden.
 * - Automatic CSS fallback when WebGL2 is unavailable or context is lost; prefers-reduced-motion
 *   freezes springs at targets.
 */
(() => {
  "use strict";

  const DESIGN_HEIGHT = 120;
  const DROP_NAMES = ["uDrops[0]", "uDrops[1]", "uDrops[2]", "uDrops[3]"];

  const GLOW = {
    amount: 3.55,
    stack: 3,
    select: 0.45,
    selectReach: 1.6,
    selectSpread: 1.2,
    selectLeave: 0.5,
    reach: 1.65,
    spread: 3,
    hold: 0.2,
    riseSpeed: 60,
    fadeSpeed: 5.5,
    spreadSpeed: 5,
    cover: 0.9,
    coverUntil: 0.1,
    coverFadeSpeed: 10,
    halo: 0.35,
  };

  const GLOW_SMALL = { ...GLOW, reach: 0.7, spread: 0.7, riseSpeed: 24, coverUntil: 0.5 };
  const GLOW_BRIEF = { hold: 0.05, riseSpeed: 90, fadeSpeed: 11, spreadSpeed: 10 };

  const LIGHT = {
    on: true,
    strength: 0.3,
    strengthDark: 0.16,
    press: 1,
    size: 0.9,
    sizeMin: 36,
    sizeMax: 180,
    rise: 0.24,
    riseBounce: 0.2,
    fade: 0.42,
  };

  const MIRROR = {
    line: 1,
    band: 0.7,
    depth: 0.58,
    fall: 1,
    soft: 1,
    gain: 1.8,
    dim: 0.65,
    under: 0.08,
    underFull: 0.24,
    reach: 0.55,
    reachMin: 24,
    reachMax: 96,
    near: 0.25,
    mid: 0.35,
    far: 0.4,
    bounce: 0.6,
    tint: 1,
    fade: 600,
  };

  const SPRINGS = {
    press: { omega: 16, zeta: 0.6 },
    hoverX: { omega: 17, zeta: 0.42 },
    hoverY: { omega: 12, zeta: 0.34 },
    dropletOut: { omega: 5, zeta: 0.72 },
    dropletIn: { omega: 13, zeta: 0.7 },
    budBody: { omega: 9, zeta: 0.6 },
    budOut: { omega: 10.8, zeta: 0.75 },
    budIn: { omega: 31.46, zeta: 1 },
    slide: { omega: 14, zeta: 0.75 },
    drag: { omega: 40, zeta: 0.999 },
  };

  const PULL = {
    on: true,
    smallUntil: 72,
    smallReach: 4,
    smallReachPerPx: 0.15,
    reach: 3,
    reachPerPx: 0.04,
    reachMax: 10,
    resistance: 0.55,
    follow: 0.18,
    followPerPx: 5e-4,
    release: 0.5,
    releaseBounce: 0.42,
    stretch: 0.5,
    stretchPerSpeed: 7e-5,
    stretchPerDrift: 5e-5,
    smallStretchMax: 0.2,
    stretchMax: 0.12,
    driftIn: 12,
    driftOut: 10,
  };

  const COHESION = {
    on: true,
    reach: 1.2,
    reachMin: 2,
    reachMax: 6,
    light: 0.07,
    lightFade: 1,
  };

  const BUD = {
    wait: 0.117,
    lead: 0.05,
    stagger: 0.02,
    from: 0.5,
    seed: 0.35,
    grown: 0.55,
    grownStep: 0.05,
    overshoot: 0.06,
    softness: 0.26,
  };

  const INPUT_SHAKE = { x: [0, -2, 2, -2, 2, 0], ms: 200, ease: "cubic-bezier(.42,0,1,1)" };
  const HANDED_ON = new WeakSet();

  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const smooth = (a, b, v) => {
    const t = clamp((v - a) / (b - a));
    return t * t * (3 - 2 * t);
  };
  const mixRgb = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  const rgbCss = (c) => `rgb(${Math.round(c[0] * 255)} ${Math.round(c[1] * 255)} ${Math.round(c[2] * 255)})`;

  function rubberBand(offset, limit, resistance = 0.55) {
    if (!(limit > 0)) return 0;
    return Math.sign(offset) * limit * (1 - 1 / ((Math.abs(offset) * resistance) / limit + 1));
  }

  function cohesionSoftness(height) {
    if (!COHESION.on) return 0;
    return Math.min(Math.max(COHESION.reach * height, COHESION.reachMin), Math.max(COHESION.reachMin, COHESION.reachMax));
  }

  function stepSpring(s, target, spec, dt) {
    const omega = spec.omega;
    const zeta = spec.zeta;
    const d = s.x - target;
    if (zeta > 0.9995) {
      const b = s.v + omega * d;
      const e = Math.exp(-omega * dt);
      s.x = target + (d + b * dt) * e;
      s.v = (s.v - omega * b * dt) * e;
    } else {
      const wd = omega * Math.sqrt(1 - zeta * zeta);
      const b = (s.v + zeta * omega * d) / wd;
      const e = Math.exp(-zeta * omega * dt);
      const cos = Math.cos(wd * dt);
      const sin = Math.sin(wd * dt);
      const x = (d * cos + b * sin) * e;
      s.x = target + x;
      s.v = e * wd * (b * cos - d * sin) - zeta * omega * x;
    }
    const scale = Math.max(1, Math.abs(target));
    const settled = Math.abs(s.x - target) < 5e-4 * scale && Math.abs(s.v) < 0.005 * scale;
    if (settled) {
      s.x = target;
      s.v = 0;
    }
    return !settled;
  }

  function isVisibleColor(c) {
    return !!c && c !== "transparent" && !/rgba\(.*,\s*0\)$/.test(c) && !/\/\s*0\)$/.test(c);
  }

  function surfaceColorOf(el) {
    for (let a = el; a; a = a.parentElement) {
      const c = getComputedStyle(a).backgroundColor;
      if (isVisibleColor(c)) return c;
    }
    return document.documentElement.dataset.theme === "light" ? "rgb(242, 245, 249)" : "rgb(11, 15, 23)";
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(x, y, w, h, rad);
      return;
    }
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  const sliderOptics = {
    refraction: 37,
    restRefraction: 6,
    bevelWidth: 62,
    cornerRadius: 126,
    magnification: 0,
    dispersion: 0.12,
    blurCenter: 0.35,
    blurEdge: 2.2,
    frostBlur: 4,
    rimIntensity: 0.55,
    topReflection: 0.3,
    innerShading: 0.1,
    causticStrength: 0.08,
    shadowOpacity: 0.12,
    shadowSoftness: 34,
    shadowOffset: 22,
  };

  function scaleOptics(o, k) {
    return {
      ...o,
      refraction: o.refraction * k,
      restRefraction: o.restRefraction * k,
      bevelWidth: o.bevelWidth * k,
      cornerRadius: o.cornerRadius * k,
      shadowSoftness: o.shadowSoftness * k,
      shadowOffset: o.shadowOffset * k,
    };
  }

  function pressedLens(press, rest, lens, frostAtRest, o = sliderOptics) {
    const p = clamp(press, -0.12, 1.15);
    const pc = clamp(press, 0, 1);
    const hx = lerp(rest.w / 2, lens.w / 2, p);
    const hy = lerp(rest.h / 2, lens.h / 2, p);
    const frost = frostAtRest * (1 - pc);
    const clear = 1 - frost;
    return {
      hx,
      hy,
      radius: Math.min(lerp(rest.h / 2, o.cornerRadius, pc), Math.min(hx, hy) - 1),
      bevel: Math.max(lerp(rest.h * 0.42, o.bevelWidth, pc), 2),
      refract: lerp(o.restRefraction, o.refraction, pc) * lerp(0.06, 1, clear),
      mag: o.magnification * pc,
      disp: o.dispersion * clear,
      blurCenter: lerp(o.blurCenter, o.frostBlur, frost),
      blurEdge: lerp(o.blurEdge, o.frostBlur, frost),
      frost,
      strength: lerp(0.04, 1, clear),
      shadowOpacity: o.shadowOpacity * lerp(0.55, 1, pc) * clear,
      shadowSoftness: o.shadowSoftness * lerp(0.6, 1, pc),
      shadowOffset: o.shadowOffset * lerp(0.5, 1, pc),
    };
  }

  const VERTEX = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }
`;

  const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uSize, uCenter, uHalf, uLightDir, uRoom;
uniform float uUnit, uDevicePx, uRadius, uBevel, uBodyX, uBand, uFieldRadius;
uniform vec4 uCorners, uFieldCorners;
uniform vec3 uDrop;
uniform vec4 uDrops[4];
uniform float uDropCount;
uniform vec4 uBlob;
uniform vec2 uBlobShape, uBlobNeck, uBlobFade;
uniform float uRim, uCaustic, uInner, uTopRefl, uTopBase, uRimWidth, uFresnel;
uniform float uShadow, uShadowSoft, uShadowOffset, uShadowFlush;
uniform float uLightMix, uEdgeClear;
uniform vec3 uSurface, uColor, uBorder;
uniform float uBorderWidth, uBorderAlpha;
uniform vec4 uOutline;
uniform float uOutlineWidth;
uniform sampler2D uBack, uFront;
uniform float uTextured, uRefract, uMag, uDisp, uBlurCenter, uBlurEdge, uBlurShift, uFrost, uTintFloor, uFrostBlur, uFrostMix;
uniform vec2 uGlassAlpha;
uniform float uFrostEdge, uSaturation, uBendCurve, uEdgeBand;
uniform vec2 uRadial;
uniform vec4 uBezel;
uniform float uBezelShine;
uniform vec4 uGlow;
uniform vec2 uGlowHalo;
uniform float uGlowBlob;
uniform vec4 uLight;
uniform vec4 uBlobMat;
uniform vec4 uBlobLine;
uniform vec4 uBlobLook;
uniform float uBackSkip;
uniform float uCssPx;
uniform float uNearCount;
uniform vec4 uNear[4], uNearShape[4], uNearTint[4], uNearLine[4], uNearLook[4], uNearShade[4], uNearGlow[4], uNearLight[4];
uniform vec2 uNearPair[4];
uniform float uNearFade;
out vec4 outColor;

vec2 toUv(vec2 d) {
  vec2 q = d * uUnit;
  return clamp(vec2(q.x / uSize.x, 1.0 - q.y / uSize.y), vec2(0.0005), vec2(0.9995));
}
vec3 backdrop(vec2 st, float lod) {
  vec4 c = textureLod(uBack, st, max(lod - uBackSkip, 0.0));
  return c.rgb + (1.0 - c.a) * uSurface;
}
vec3 frosted(vec2 p, float sigma) {
  float lod = max(log2(sigma * 0.9 * uUnit) + 0.15, 0.0);
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = 0; i < 8; i++) {
    float f = float(i) + 0.5;
    float r = sqrt(f / 8.0) * 2.2 * sigma;
    float a = f * 2.39996323;
    float w = exp(-0.5 * r * r / (sigma * sigma));
    sum += backdrop(toUv(p + r * vec2(cos(a), sin(a))), lod) * w;
    total += w;
  }
  return sum / total;
}
vec3 bent(vec2 p, vec2 bend, float split, float lod) {
  return vec3(
    backdrop(toUv(p + bend * (1.0 + split)), lod).r,
    backdrop(toUv(p + bend), lod).g,
    backdrop(toUv(p + bend * (1.0 - split)), lod).b);
}
float roundRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
float bodyRect(vec2 p, vec4 r) {
  return roundRect(p, uHalf, p.x < 0.0 ? (p.y < 0.0 ? r.x : r.w) : (p.y < 0.0 ? r.y : r.z));
}
float melt(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (a - b) / k, 0.0, 1.0);
  return mix(a, b, h) - k * h * (1.0 - h);
}
float bodyShape(vec2 p) {
  float body = bodyRect(p - vec2(uBodyX, 0.0), uCorners);
  if (uDrop.y > 0.0) {
    float d = length(p - vec2(uDrop.x, 0.0)) - uDrop.y;
    float k = max(uDrop.z, 1e-3);
    float h = clamp(0.5 + 0.5 * (d - body) / k, 0.0, 1.0);
    body = mix(d, body, h) - k * h * (1.0 - h);
  }
  for (int i = 0; i < 4; i++) {
    if (float(i) >= uDropCount) break;
    body = melt(length(p - uDrops[i].xy) - uDrops[i].z, body, max(uDrops[i].w, 1e-3));
  }
  return body;
}
float blobSoft(vec2 p) {
  float k = uBlobShape.y;
  if (uBlobNeck.y > 0.0) {
    float n = (p.x - uBlobNeck.x) / uBlobNeck.y;
    k *= exp(0.2 - sqrt(n * n + 0.04));
  }
  if (uBlobFade.x > 0.0) {
    float back = smoothstep(-uHalf.y, -uHalf.y + 2.0 * uHalf.y * max(uBlobFade.y, 0.01), p.y * sign(uBlob.y));
    k *= mix(1.0, back, uBlobFade.x);
  }
  return max(k, 1e-3);
}
float selfShape(vec2 p) {
  float s = bodyShape(p);
  if (uBlobShape.y <= 0.0) return s;
  return melt(roundRect(p - uBlob.xy, uBlob.zw, uBlobShape.x), s, blobSoft(p));
}
float nearBox(int i, vec2 p) {
  return roundRect(p - uNear[i].xy, uNear[i].zw, uNearShape[i].x);
}
float shape(vec2 p) {
  float s = selfShape(p);
  for (int i = 0; i < 4; i++) {
    if (float(i) >= uNearCount) break;
    s = melt(nearBox(i, p), s, max(uNearShape[i].z, 1e-3));
  }
  return s;
}
float caster(vec2 p) {
  return uBlobShape.y > 0.0 && uBlobLine.z > 0.5 ? bodyShape(p) : shape(p);
}
float field(vec2 p) {
  float f = bodyRect(p - vec2(uBodyX, 0.0), uFieldCorners);
  if (uBlobShape.y > 0.0) f = melt(roundRect(p - uBlob.xy, uBlob.zw, uBlobShape.x), f, blobSoft(p));
  for (int i = 0; i < 4; i++) {
    if (float(i) >= uNearCount) break;
    f = melt(roundRect(p - uNear[i].xy, uNear[i].zw, uNearShape[i].y), f, max(uNearShape[i].z, 1e-3));
  }
  return f;
}
float dim(float k) { return pow(clamp(k, 0.0, 1.0), 1.0 / 2.2); }
vec3 dim(vec3 k) { return pow(clamp(k, 0.0, 1.0), vec3(1.0 / 2.2)); }
float height(vec2 p, float bevel) {
  float t = pow(clamp(-shape(p) / bevel, 0.0, 1.0), 1.0 / 1.4);
  return sqrt(1.0 - (1.0 - t) * (1.0 - t));
}
float radialRatio(float d) {
  return clamp(1.0 - abs(d) / (min(uHalf.x, uHalf.y) * uEdgeBand / 0.35), 0.0, 1.0);
}
vec2 radialBend(vec2 q, float d) {
  vec2 c = q - vec2(uBodyX, 0.0);
  float k = pow(radialRatio(d), uBendCurve) * smoothstep(1.5 * uCssPx, -0.5 * uCssPx, d);
  return -c / max(length(c), 1e-4) * k * uRadial;
}

void main() {
  vec2 fc = gl_FragCoord.xy;
  vec2 px = vec2(fc.x, uSize.y - fc.y);
  vec2 local = px / uUnit - uCenter;
  float dist = shape(local);

  float side = -1.0;
  float share = 1.0;
  float mine = dist;
  float nearTotal = 1.0;
  float nearT[4] = float[4](0.0, 0.0, 0.0, 0.0);
  float nearD[4] = float[4](0.0, 0.0, 0.0, 0.0);
  float scale = 1.0;
  float bevel = uBevel;
  float refract = uRefract;
  float blurShift = uBlurShift;
  float shadowAmount = uShadow;
  float shadowSoft = uShadowSoft;
  float shadowOffset = uShadowOffset;
  float ny = local.y / uHalf.y;
  float nx = (local.x - uBodyX) / uHalf.x;
  float ly = local.y;
  vec2 lightDir = uLightDir;
  vec3 lineColor = uBorder;
  float lineAlpha = step(1e-4, uBorderWidth) * uBorderAlpha;
  float lineWidth = uBorderWidth;
  float glowNear = 0.0;
  float lightNear = 0.0;
  float ownLight = 1.0;
  if (uNearCount > 0.0) {
    mine = selfShape(local);
    float nearest = 1e9;
    float sumScale = 1.0;
    float sumBevel = uBevel;
    float sumRefract = uRefract;
    vec3 sumShadow = vec3(uShadow, uShadowSoft, uShadowOffset);
    vec3 sumPlace = vec3(ny, nx, ly);
    vec2 sumDir = uLightDir;
    vec3 sumLine = uBorder * lineAlpha;
    float sumAlpha = lineAlpha;
    float sumWidth = uBorderWidth * lineAlpha;
    float apartAll = 0.0;
    float glowJoined = 0.0;
    float lightJoined = 0.0;
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      float d = nearBox(i, local);
      nearD[i] = d;
      nearest = min(nearest, d);
      float t = clamp(0.5 + (mine - d) / max(uNearShape[i].z, 1e-3), 0.0, 1.0);
      nearT[i] = t;
      float r = t / max(1.0 - t, 1e-4);
      nearTotal += r;
      vec4 n = uNear[i];
      sumScale += r * uNearShade[i].w;
      sumBevel += r * uNearShape[i].w;
      sumRefract += r * uNearLook[i].x;
      sumShadow += r * uNearShade[i].xyz;
      sumPlace += r * vec3((local.y - n.y) / n.w, (local.x - n.x) / n.z, local.y - n.y);
      sumDir += r * vec2(cos(uNearLook[i].w), sin(uNearLook[i].w));
      float a = uNearLine[i].w;
      sumLine += r * a * uNearLine[i].rgb;
      sumAlpha += r * a;
      sumWidth += r * a * uNearLook[i].z;
      float join = uNearPair[i].y * exp(-max(d - mine, 0.0) / max(uHalf.y * uNearFade, 0.5));
      float apart = r * (1.0 - join);
      apartAll += apart;
      vec2 gd = (local - uNearGlow[i].xy) / max(uNearGlow[i].z, 1.0);
      float glow = uNearGlow[i].w * exp(-dot(gd, gd));
      float light = uNearLight[i].w * max(1.0 - length(local - uNearLight[i].xy) / max(uNearLight[i].z, 1e-3), 0.0);
      glowNear += apart * glow;
      lightNear += apart * light;
      glowJoined += join * glow;
      lightJoined += join * light;
    }
    side = mine - nearest;
    share = clamp(0.5 - side / (4.0 * uDevicePx), 0.0, 1.0);
    scale = sumScale / nearTotal;
    bevel = sumBevel / nearTotal;
    refract = sumRefract / nearTotal;
    blurShift = uBlurShift + log2(max(scale, 1e-3));
    shadowAmount = sumShadow.x / nearTotal;
    shadowSoft = sumShadow.y / nearTotal;
    shadowOffset = sumShadow.z / nearTotal;
    ny = sumPlace.x / nearTotal;
    nx = sumPlace.y / nearTotal;
    ly = sumPlace.z / nearTotal;
    if (dot(sumDir, sumDir) > 1e-6) lightDir = normalize(sumDir);
    lineAlpha = sumAlpha / nearTotal;
    if (sumAlpha > 1e-4) {
      lineColor = sumLine / sumAlpha;
      lineWidth = sumWidth / sumAlpha;
    }
    glowNear = glowNear / nearTotal + glowJoined;
    lightNear = lightNear / nearTotal + lightJoined;
    ownLight = 1.0 - apartAll / nearTotal;
  }

  float vFade = smoothstep(-0.1, 0.9, ny) * 0.92 + 0.08;
  float outside = mix(smoothstep(-4.0 * scale, 14.0 * scale, dist), 1.0, uShadowFlush);
  float near = 1.0 - smoothstep(-6.0 * scale, shadowSoft, caster(local - vec2(0.0, shadowOffset)));
  float far = 1.0 - smoothstep(-10.0 * scale, shadowSoft * 1.5, caster(local - vec2(0.0, shadowOffset * 1.6)));
  float border = min(min(px.x - uRoom.x, px.y - uRoom.y), min(uSize.x - px.x - uRoom.x, uSize.y - px.y));
  float sh = clamp((near + far) * shadowAmount * vFade * outside, 0.0, 0.85) * smoothstep(0.0, 14.0, border);

  float stacked = 0.0;
  if (uNearCount > 0.0) {
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      vec4 n = uNear[i];
      float gapX = abs(n.x - uBodyX) - uHalf.x - n.z;
      float gapY = abs(n.y) - uHalf.y - n.w;
      stacked = max(stacked, smoothstep(0.0, 1.0, (gapY - gapX) / max(min(uHalf.y, n.w), 1e-3)));
    }
    if (stacked > 0.0) {
      bool alone = uBlobShape.y > 0.0 && uBlobLine.z > 0.5;
      vec2 nearAt = local - vec2(0.0, uShadowOffset);
      vec2 farAt = local - vec2(0.0, uShadowOffset * 1.6);
      float ownNear = 1.0 - smoothstep(-6.0, uShadowSoft, alone ? bodyShape(nearAt) : selfShape(nearAt));
      float ownFar = 1.0 - smoothstep(-10.0, uShadowSoft * 1.5, alone ? bodyShape(farAt) : selfShape(farAt));
      float ownFade = smoothstep(-0.1, 0.9, local.y / uHalf.y) * 0.92 + 0.08;
      float ownOutside = mix(smoothstep(-4.0, 14.0, mine), 1.0, uShadowFlush);
      float own = clamp((ownNear + ownFar) * uShadow * ownFade * ownOutside, 0.0, 0.85) * smoothstep(0.0, 14.0, border);
      sh = mix(sh, own, stacked);
    }
  }
  vec4 outsideCol = vec4(0.0, 0.0, 0.0, 1.0 - dim(1.0 - sh));

  float glowAt = 0.0;
  if (uGlow.w > 0.0) {
    vec2 gd = (local - uGlow.xy) / max(uGlow.z, 1.0);
    glowAt = uGlow.w * exp(-dot(gd, gd));
    if (uGlowHalo.x > 0.5) {
      float edgeDist = uGlowHalo.x > 1.5 ? roundRect(local - uBlob.xy, uBlob.zw, uBlobShape.x) : bodyRect(local - vec2(uBodyX, 0.0), uCorners);
      float halo = glowAt * uGlowHalo.y * exp(-max(edgeDist, 0.0) / 28.0) * smoothstep(0.0, 14.0, border);
      float pageL = max(dot(uSurface, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
      float pageMax = max(max(uSurface.r, uSurface.g), uSurface.b);
      float cover = clamp((pow(pageL, 1.0 / (1.0 + halo)) / pageL - 1.0) * pageMax / max(1.0 - pageMax, 1e-3), 0.0, 1.0);
      outsideCol = vec4(uSurface / max(pageMax, 1e-3) * cover, cover + outsideCol.a * (1.0 - cover));
    }
  }

  float aa = max(fwidth(dist), 1e-4);
  float mask = 1.0 - smoothstep(-aa, aa, dist);
  float cover = 1.0;
  if (uNearCount > 0.0) {
    outsideCol *= stacked > 0.0 ? mix(share, 1.0, stacked) : share;
    float fade = 4.0 * uCssPx;
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      float s = mine - nearD[i];
      if (uNearPair[i].x > 0.5) cover *= step(s, fade + 2.0 * uDevicePx);
      else cover *= smoothstep(fade, -fade, s);
    }
    if (cover <= 0.0) {
      outColor = outsideCol * (1.0 - mask);
      return;
    }
  }
  vec4 backOutside = (uTextured > 0.5 && uGlassAlpha.x >= 0.0)
    ? texture(uBack, gl_FragCoord.xy / uSize)
    : vec4(0.0);
  vec4 baseOutside = backOutside + outsideCol * (1.0 - backOutside.a);
  if (mask <= 0.0) {
    outColor = baseOutside;
    return;
  }

  float lit = 1.0;
  if (uBlobShape.y > 0.0) lit = 1.0 - smoothstep(-2.0, 8.0, bodyRect(local - vec2(uBodyX, 0.0), uCorners));
  float own = (1.0 - lit) * uBlobLine.z;
  float frostCover = mix(uFrost, uBlobMat.x, own);
  float frostBlur = mix(uFrostBlur, uBlobMat.y, own);
  float bendCurve = mix(uBendCurve, uBlobMat.z, own);
  float edgeBand = mix(uEdgeBand, uBlobMat.w, own);

  float e = 1.25 * scale;
  float h = height(local, bevel);
  vec2 grad = vec2(height(local + vec2(e, 0.0), bevel) - h, height(local + vec2(0.0, e), bevel) - h) / e;
  vec3 normal = normalize(vec3(-grad * 42.0 * scale, 1.0));
  float depth = clamp(1.0 - h, 0.0, 1.0);
  float edge = 1.0 - smoothstep(0.0, bevel * edgeBand, -dist);
  vec2 dir = normalize(vec2(shape(local + vec2(e, 0.0)) - dist, shape(local + vec2(0.0, e)) - dist) + 1e-6);

  vec3 glass;
  if (uTextured > 0.5 && uBezel.x > 0.0) {
    float fd = field(local);
    vec2 way = normalize(vec2(field(local + vec2(e, 0.0)) - fd, field(local + vec2(0.0, e)) - fd) + 1e-6);
    float x = clamp(-dist / uBezel.x, 0.0, 1.0);
    float pull = uBezel.y * (1.0 - sqrt((2.0 - x) * x));
    vec2 middle = uCenter + vec2(uBodyX, 0.0);
    vec2 base = middle + (local - vec2(uBodyX, 0.0)) / uBezel.z - way * pull;
    vec2 spread = way * pull * uBezel.w;
    bool split = dot(spread, spread) * uUnit * uUnit >= 0.04;
    if (frostBlur > 0.0) {
      glass = split
        ? vec3(frosted(base + spread * 0.7778, frostBlur).r, frosted(base, frostBlur).g, frosted(base - spread * 0.7778, frostBlur).b)
        : frosted(base, frostBlur);
    } else if (split) {
      float wide = max(log2(max(length(spread) * uUnit / 3.0, 1.0)), 0.0);
      vec3 a = backdrop(toUv(base + spread), wide);
      vec3 b = backdrop(toUv(base + spread * 0.5), wide);
      vec3 c = backdrop(toUv(base), wide);
      vec3 d = backdrop(toUv(base - spread * 0.5), wide);
      vec3 f = backdrop(toUv(base - spread), wide);
      glass = vec3((a.r + b.r * 0.7 + c.r * 0.3) * 0.5, (b.g * 0.5 + c.g + d.g * 0.5) * 0.5, (c.b * 0.3 + d.b * 0.7 + f.b) * 0.5);
    } else {
      glass = backdrop(toUv(base), 0.0);
    }
    if (uSaturation != 1.0) glass = max(mix(vec3(dot(glass, vec3(0.2126, 0.7152, 0.0722))), glass, uSaturation), 0.0);
  } else if (uTextured > 0.5 && (uRadial.x > 0.0 || uRadial.y > 0.0)) {
    float sharpLod = max(uBlurShift, 0.0);
    glass = bent(uCenter + local, radialBend(local, dist), uDisp * 0.35, sharpLod);
    if (uSaturation != 1.0) glass = max(mix(vec3(dot(glass, vec3(0.2126, 0.7152, 0.0722))), glass, uSaturation), 0.0);
  } else if (uTextured > 0.5) {
    float bendEdge = edge;
    vec2 bendDir = dir;
    if (uBand > 0.0) {
      float fd = field(local);
      bendDir = normalize(vec2(field(local + vec2(e, 0.0)) - fd, field(local + vec2(0.0, e)) - fd) + 1e-6);
      bendEdge = 1.0 - smoothstep(0.0, uBand, -fd);
    }
    vec2 magnified = local / (uMag * h + 1.0);
    vec2 bend = -bendDir * refract * pow(bendEdge, bendCurve);
    float split = uDisp * 0.35 * (1.0 - own);
    float lod = max(mix(uBlurCenter, uBlurEdge, pow(bendEdge, 1.3)) + blurShift, 0.0);
    vec2 at = uCenter + magnified;
    if (frostBlur > 0.0) {
      vec3 frost = frosted(at + bend, frostBlur * mix(1.0, uFrostEdge, pow(bendEdge, 1.3)));
      glass = uFrostMix < 1.0 ? mix(bent(at, bend, split, lod), frost, uFrostMix) : frost;
    } else {
      glass = bent(at, bend, split, lod);
    }
    float vivid = mix(uSaturation, uBlobLook.w, own);
    if (vivid != 1.0) glass = max(mix(vec3(dot(glass, vec3(0.2126, 0.7152, 0.0722))), glass, vivid), 0.0);
  } else {
    glass = mix(uSurface, uColor, 1.0 - edge * uEdgeClear);
  }

  float top = ((1.0 - smoothstep(-0.05, 0.75, ny)) * (1.0 - nx * 0.12) * uTopRefl * 0.6 + uTopBase) * lit;
  vec3 topDim = dim(1.0 - vec3(1.0, 1.0, 0.72) * top);
  glass *= topDim;
  vec3 seenThrough = glass;

  glass = mix(glass, mix(uColor, uBlobLook.rgb, own), max(frostCover, uTintFloor * (1.0 - own)) * step(0.5, uTextured));
  if (uNearCount > 0.0) {
    vec3 sumLook = glass;
    float sumW = 1.0;
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      bool clearNear = uNearLook[i].y > 0.5;
      float t = clearNear == (uTextured > 0.5) ? nearT[i] : (clearNear ? 0.0 : min(1.0, 2.0 * nearT[i]));
      float w = t / max(1.0 - t, 1e-4);
      vec3 look = clearNear ? mix(seenThrough, uNearTint[i].rgb, uNearTint[i].a) : mix(uSurface, uNearTint[i].rgb, 1.0 - edge * uEdgeClear) * topDim;
      sumLook += w * look;
      sumW += w;
    }
    glass = sumLook / sumW;
  }

  float up = clamp(-dir.y, 0.0, 1.0);
  float right = clamp(dir.x, 0.0, 1.0);
  float left = clamp(-dir.x, 0.0, 1.0);
  float down = clamp(dir.y, 0.0, 1.0);
  float inner = uInner * lit;
  float innerBand = smoothstep(bevel * -0.19, bevel * -0.024, dist);
  glass *= dim(1.0 - innerBand * (up + left * 0.6 + right * 0.3 + down * 0.15) * inner * 2.2);
  float deepBand = smoothstep(bevel * -0.73, bevel * -0.13, dist);
  glass *= dim(1.0 - deepBand * left * inner * 2.0);
  float hx = (dist + bevel * 0.45) / (bevel * 0.26);
  float ring = exp(-hx * hx);
  glass *= dim(1.0 - ring * (right * 0.9 + up * 0.5 + left * 0.4 + down * 0.3) * inner * 1.5);

  float fresnel = pow(clamp(1.0 - normal.z, 0.0, 1.0), 6.0);
  float rimW = max(uDevicePx * 1.1, scale) * uRimWidth;
  float rimLine = 1.0 - smoothstep(0.0, rimW * 1.6, abs(dist + rimW * 1.8));
  float fall = exp(-(ly / (30.0 * scale)) * (ly / (30.0 * scale)));
  float studio = right * right * fall * 0.9 + down * down * 0.2 + left * left * 0.55;
  float lightCos = dot(dir, lightDir);
  float facing = clamp(lightCos, 0.0, 1.0);
  float away = clamp(-lightCos, 0.0, 1.0);
  float aimed = facing * facing * 0.9 + away * away * 0.55;
  float lean = uLightMix * 0.4;
  float rimDir = mix(studio, aimed, lean);
  float front = mix(right, facing, lean);
  float back = mix(left, away, lean);
  vec3 rimCol = mix(vec3(1.0), vec3(0.6), back * 0.85);
  glass += rimCol * (rimLine * rimDir * uRim + fresnel * front * uFresnel * step(0.001, uRim)) * lit;

  float glassL = max(dot(glass, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
  float glowHere = glowAt * mix(uGlowBlob, 1.0, lit);
  if (uNearCount > 0.0) glowHere = glowHere * ownLight + glowNear;
  glass *= pow(glassL, 1.0 / (1.0 + glowHere)) / glassL;

  float white = uLight.w > 0.0 ? uLight.w * max(1.0 - length(local - uLight.xy) / max(uLight.z, 1e-3), 0.0) : 0.0;
  if (uNearCount > 0.0) white = white * ownLight + lightNear;
  if (white > 0.0) glass = mix(glass, vec3(1.0), min(white, 1.0));

  glass += vec3(1.0, 0.92, 0.86) * smoothstep(0.72, 0.98, depth) * down * uCaustic * lit;

  glass = mix(glass, lineColor, smoothstep(-lineWidth - aa, -lineWidth + aa, dist) * lineAlpha);
  if (uOutlineWidth > 0.0) glass = mix(glass, uOutline.rgb, smoothstep(-uOutlineWidth - aa, -uOutlineWidth + aa, dist) * uOutline.a);
  if (uBezelShine > 0.0) {
    float toLight = abs(dir.x + dir.y);
    float along = max(-dist, 0.0) / (1.22 * uCssPx * sqrt(max(1.0, toLight)));
    if (along < 1.0) glass = mix(glass, vec3(1.0), uBezelShine * pow(min(1.0, toLight), 1.5) * (1.0 - pow(along, 1.5)));
  }
  glass = mix(glass, vec3(uBlobLine.w), smoothstep(-uBlobLine.x - aa, -uBlobLine.x + aa, dist) * uBlobLine.y * own);

  if (uTextured > 0.5 && uGlassAlpha.x >= 0.0) {
    float gStr = uGlassAlpha.y;
    float bendEdgeT = edge;
    vec2 bendDirT = dir;
    if (uBand > 0.0) {
      float fdT = field(local);
      bendDirT = normalize(vec2(field(local + vec2(e, 0.0)) - fdT, field(local + vec2(0.0, e)) - fdT) + 1e-6);
      bendEdgeT = 1.0 - smoothstep(0.0, uBand, -fdT);
    }
    vec2 magT = local / (uMag * h + 1.0);
    vec2 bendT = -bendDirT * refract * pow(bendEdgeT, bendCurve);
    float splitT = uDisp * 0.35 * (1.0 - own);
    float lodT = max(mix(uBlurCenter, uBlurEdge, pow(bendEdgeT, 1.3)) + blurShift - uBackSkip, 0.0);
    vec2 atT = uCenter + magT;
    vec4 sR = textureLod(uFront, toUv(atT + bendT * (1.0 + splitT)), lodT);
    vec4 sG = textureLod(uFront, toUv(atT + bendT), lodT);
    vec4 sB = textureLod(uFront, toUv(atT + bendT * (1.0 - splitT)), lodT);
    vec3 refrRgb = vec3(sR.r, sG.g, sB.b);
    float refrA = clamp(max(max(sR.a, sG.a), sB.a), 0.0, 1.0);
    vec4 fgT = texture(uFront, gl_FragCoord.xy / uSize);
    vec3 contentRgb = mix(refrRgb, fgT.rgb, uFrost);
    float contentA = mix(refrA, fgT.a, uFrost);
    float bodyA = clamp(uGlassAlpha.x + edge * 0.045 * gStr, 0.0, 0.85);
    vec3 bodyRgb = uColor * bodyA;
    float restTopLip = smoothstep(0.35, 0.85, up) * (1.0 - smoothstep(0.0, max(uCssPx * 1.35, uDevicePx * 1.5), -dist)) * (1.0 - gStr) * (uGlassAlpha.x > 0.25 ? 0.55 : 0.14);
    vec3 rimSpec = rimCol * (rimLine * rimDir * uRim * 1.15 + fresnel * front * uFresnel * 2.0 * step(0.001, uRim)) * lit;
    float topSheen = (1.0 - smoothstep(-0.1, 0.55, ny)) * uTopRefl * 0.14 * lit;
    vec3 causticSpec = vec3(1.0, 0.94, 0.88) * smoothstep(0.70, 0.98, depth) * down * uCaustic * 1.1 * lit;
    vec3 specAdd = clamp(rimSpec + causticSpec + vec3(topSheen + restTopLip + white * 0.35), 0.0, 1.0);
    float specA = max(max(specAdd.r, specAdd.g), specAdd.b);
    vec3 midRgb = contentRgb + bodyRgb * (1.0 - contentA);
    float midA = contentA + bodyA * (1.0 - contentA);
    float finalA = clamp(specA + midA * (1.0 - specA), 0.0, 1.0);
    vec3 finalRgb = min(specAdd + midRgb * (1.0 - specA), vec3(finalA));
    outColor = mix(baseOutside, vec4(finalRgb, finalA), mask * cover);
    return;
  }

  vec4 col = mix(outsideCol, vec4(clamp(glass, 0.0, 1.0), 1.0), mask * cover);
  vec4 fg = texture(uFront, gl_FragCoord.xy / uSize) * mask * cover * uFrost * step(0.5, uTextured);
  outColor = fg + col * (1.0 - fg.a);
}
`;

  function createEngine() {
    const glCanvas = document.createElement("canvas");
    const gl = glCanvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
    });
    if (!gl) return null;

    const compile = (type, src) => {
      const s = gl.createShader(type);
      if (!s) return null;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const vs = compile(gl.VERTEX_SHADER, VERTEX);
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT);
    const program = gl.createProgram();
    if (!vs || !fs || !program) return null;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const attr = gl.getAttribLocation(program, "a");
    gl.enableVertexAttribArray(attr);
    gl.vertexAttribPointer(attr, 2, gl.FLOAT, false, 0, 0);

    const makeLayer = () => {
      const canvas = document.createElement("canvas");
      return { canvas, ctx: canvas.getContext("2d") };
    };
    const filters = (mipmapped) => {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmapped ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    };
    const makeTexture = (mipmapped) => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      filters(mipmapped);
      if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D);
      return tex;
    };
    const ensureRoom = (to, w, h, mipmapped) => {
      if (to.tex && to.w === w && to.h === h) {
        gl.bindTexture(gl.TEXTURE_2D, to.tex);
        return false;
      }
      if (to.tex) gl.deleteTexture(to.tex);
      to.tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, to.tex);
      filters(mipmapped);
      gl.texStorage2D(gl.TEXTURE_2D, mipmapped ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1, gl.RGBA8, w, h);
      to.w = w;
      to.h = h;
      return true;
    };
    const upload = (to, from, mipmapped) => {
      ensureRoom(to, from.width, from.height, mipmapped);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, from);
      if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D);
    };

    const backFallback = makeLayer();
    const frontFallback = makeLayer();
    if (!backFallback.ctx || !frontFallback.ctx) return null;

    const LAYER_SIZES = 12;
    const layersOf = new Map();
    let layerUse = 0;
    const sizedLayer = (w, h) => {
      const l = makeLayer();
      l.canvas.width = w;
      l.canvas.height = h;
      return l;
    };
    const layersFor = (w, h, fw, fh) => {
      const key = `${w}x${h}|${fw}x${fh}`;
      let l = layersOf.get(key);
      if (!l) {
        if (layersOf.size >= LAYER_SIZES) {
          let oldest = "";
          let least = Infinity;
          for (const [k, o] of layersOf) if (o.used < least) [oldest, least] = [k, o.used];
          const gone = layersOf.get(oldest);
          for (const o of gone ? [gone.back, gone.front] : []) if (o) o.canvas.width = o.canvas.height = 0;
          layersOf.delete(oldest);
        }
        layersOf.set(key, (l = { back: sizedLayer(w, h), front: null, used: 0 }));
      }
      if (fw && !l.front) l.front = sizedLayer(fw, fh);
      l.used = ++layerUse;
      return l;
    };

    const painted = new Map();
    const blank = { back: makeTexture(true), front: makeTexture(true) };
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.uniform1i(gl.getUniformLocation(program, "uBack"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "uFront"), 1);

    const locations = new Map();
    const loc = (name) => {
      if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name));
      return locations.get(name) ?? null;
    };
    const sent = [];
    const names = [];
    const sizes = [];
    const set = (name, a, b, c, d) => {
      names.push(name);
      sizes.push(b === undefined ? 1 : c === undefined ? 2 : d === undefined ? 3 : 4);
      sent.push(a, b ?? 0, c ?? 0, d ?? 0);
    };
    const heldUniforms = new Map();
    const sendUniforms = () => {
      for (let i = 0; i < names.length; i++) {
        const at = i * 4;
        const a = sent[at];
        const b = sent[at + 1];
        const c = sent[at + 2];
        const d = sent[at + 3];
        let h = heldUniforms.get(names[i]);
        if (h && h[0] === a && h[1] === b && h[2] === c && h[3] === d) continue;
        if (!h) heldUniforms.set(names[i], [a, b, c, d]);
        else [h[0], h[1], h[2], h[3]] = [a, b, c, d];
        const to = loc(names[i]);
        if (sizes[i] === 1) gl.uniform1f(to, a);
        else if (sizes[i] === 2) gl.uniform2f(to, a, b);
        else if (sizes[i] === 3) gl.uniform3f(to, a, b, c);
        else gl.uniform4f(to, a, b, c, d);
      }
    };

    const shown = new WeakMap();
    const views = new Set();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let dead = false;
    let drawCount = 0;
    let frameCount = 0;

    const probeCanvas = document.createElement("canvas");
    probeCanvas.width = probeCanvas.height = 1;
    const probe = probeCanvas.getContext("2d", { willReadFrequently: true });
    const ABSOLUTE = /^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|black|white|transparent)$/i;
    const resolved = new Map();
    const resolveColor = (css) => {
      if (!probe || !css) return [1, 1, 1, 0];
      const fixed = ABSOLUTE.test(css) && !/currentcolor/i.test(css);
      const known = fixed ? resolved.get(css) : undefined;
      if (known) return [known[0], known[1], known[2], known[3]];
      let computed = css;
      if (!fixed || !/^rgb/.test(css)) {
        const span = document.createElement("span");
        span.style.color = css;
        document.body.appendChild(span);
        computed = getComputedStyle(span).color;
        span.remove();
      }
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = computed;
      probe.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
      const rgba = [r / 255, g / 255, b / 255, a / 255];
      if (fixed) {
        if (resolved.size > 400) resolved.clear();
        resolved.set(css, rgba);
      }
      return [rgba[0], rgba[1], rgba[2], rgba[3]];
    };

    const resolveSurface = (el) => {
      const base = document.documentElement.dataset.theme === "light" ? [242 / 255, 245 / 255, 249 / 255] : [11 / 255, 15 / 255, 23 / 255];
      const layers = [];
      let floor = base;
      for (let a = el; a; a = a.parentElement) {
        const bg = getComputedStyle(a).backgroundColor;
        if (!isVisibleColor(bg)) continue;
        const c = resolveColor(bg);
        if (c[3] < 0.004) continue;
        if (c[3] >= 0.995) {
          floor = [c[0], c[1], c[2]];
          break;
        }
        layers.push(c);
      }
      let rgb = floor;
      for (let i = layers.length - 1; i >= 0; i--) {
        rgb = mixRgb(rgb, layers[i], layers[i][3]);
      }
      return rgb;
    };

    const pointer = { x: 0, y: 0, active: false, moved: false, mix: 0 };
    const beam = { x: 0, y: 0, over: null, id: -1 };
    const lights = new Map();
    let relit = false;
    const hostOf = (v) => v.canvas.parentElement;

    const onBlob = (s) =>
      !!s.blob &&
      Math.abs(beam.x - (s.sx - s.bodyX + s.blob.x)) <= s.blob.hx &&
      Math.abs(beam.y - (s.sy + s.blob.y)) <= s.blob.hy;

    const under = (v, s) => {
      if ((Math.abs(beam.x - s.sx) > s.hx || Math.abs(beam.y - s.sy) > s.hy) && !onBlob(s)) return false;
      if (s.free) return true;
      const host = hostOf(v);
      return !!host && beam.over instanceof Node && host.contains(beam.over) && !host.matches(':disabled, [data-disabled], [aria-disabled="true"]');
    };

    const innermost = (v) => {
      const host = hostOf(v);
      for (const [other, s] of lights) {
        const inner = hostOf(other);
        if (other !== v && !s.free && other.visible && host && inner && inner !== host && host.contains(inner) && under(other, s)) return false;
      }
      return true;
    };

    const stepLight = (v, dt, still) => {
      const s = lights.get(v);
      if (!s) return false;
      const held = s.press || s.key;
      const target = LIGHT.on && held ? LIGHT.press : 0;
      if (still) {
        const changed = s.glow.x !== target;
        s.glow.x = target;
        s.glow.v = 0;
        return changed;
      }
      return stepSpring(
        s.glow,
        target,
        held
          ? { omega: (2 * Math.PI) / Math.max(LIGHT.rise, 0.01), zeta: clamp(1 - LIGHT.riseBounce, 0.05, 1) }
          : { omega: (2 * Math.PI) / Math.max(LIGHT.fade, 0.01), zeta: 1 },
        dt,
      );
    };

    const CHOICES = ':is([role="option"],[role="menuitem"],[data-glass-item],[data-glass-pick])';
    const flashes = new Map();
    const flashTune = (small, brief = false) => {
      if (brief) return { ...flashTune(small, false), ...GLOW_BRIEF };
      if (small <= 0) return GLOW;
      if (small >= 1) return GLOW_SMALL;
      const mixed = { ...GLOW };
      for (const k of Object.keys(mixed)) mixed[k] = lerp(GLOW[k], GLOW_SMALL[k], small);
      return mixed;
    };

    const flash = (v, x, y, choice, onEl, halo = false, brief = false) => {
      const host = hostOf(v);
      if (!host) return null;
      let f = flashes.get(v);
      if (!f) {
        f = {
          glow: { x: 0, v: 0 },
          spread: { x: 0, v: 0 },
          x: 0,
          y: 0,
          hold: 0,
          level: 0,
          small: 0,
          height: 0,
          by: -1,
          key: false,
          choice: false,
          halo: false,
          brief: false,
        };
        flashes.set(v, f);
      }
      const r = host.getBoundingClientRect();
      if (f.glow.x < 0.08) f.spread.x = f.spread.v = 0;
      f.x = x === undefined ? 0 : clamp(x - (r.left + r.width / 2), -r.width / 2, r.width / 2);
      f.y = y === undefined ? 0 : clamp(y - (r.top + r.height / 2), -r.height / 2, r.height / 2);
      f.choice = !!choice;
      f.halo = halo;
      f.brief = brief;
      f.height = (choice ?? onEl ?? host).offsetHeight || r.height || 44;
      f.small = choice ? 0 : 1 - smooth(2, 2.4, ((onEl ?? host).offsetWidth || r.width) / Math.max(f.height, 1));
      const tune = flashTune(f.small, f.brief);
      f.level = Math.min(Math.max(f.glow.x, 0) + (choice ? tune.select : 1), tune.stack);
      f.hold = tune.hold;
      wake();
      return f;
    };

    const stepFlash = (v, dt, still) => {
      const f = flashes.get(v);
      if (!f) return false;
      if (still) {
        const changed = f.glow.x !== 0;
        f.glow.x = f.glow.v = f.spread.x = f.spread.v = f.hold = 0;
        return changed;
      }
      const lit = f.by !== -1 || f.key || f.hold > 0;
      const holding = f.hold > 0;
      f.hold = Math.max(0, f.hold - dt);
      const tune = flashTune(f.small, f.brief);
      const a = stepSpring(f.glow, lit ? f.level : 0, { omega: lit ? tune.riseSpeed : tune.fadeSpeed, zeta: 1 }, dt);
      const b = stepSpring(f.spread, lit || f.glow.x > 0.004 ? 1 : 0, { omega: tune.spreadSpeed, zeta: 1 }, dt);
      return holding || a || (b && f.glow.x > 0.004);
    };

    const flashOf = (v) => {
      const f = flashes.get(v);
      if (!f || f.glow.x <= 0.004) return undefined;
      const tune = flashTune(f.small, f.brief);
      const k = Math.max(0.5, v.grow ?? 1);
      const far = clamp(f.spread.x);
      const reach = f.choice ? tune.selectReach + tune.selectSpread * far : tune.reach + tune.spread * far;
      return {
        x: f.x / k,
        y: f.y / k,
        r: f.height * reach,
        amount: Math.max(0, f.glow.x) * tune.amount,
        blob: 1,
        halo: f.halo ? { around: "body", amount: tune.halo } : undefined,
      };
    };

    const pulls = new Map();
    const pulledOf = (v) => {
      let p = pulls.get(v);
      if (!p) {
        p = { x: { x: 0, v: 0 }, y: { x: 0, v: 0 }, by: null, driftX: 0, driftY: 0, own: null, moved: "", scaled: "" };
        pulls.set(v, p);
      }
      return p;
    };
    const restOf = (host, p) => {
      const r = host.getBoundingClientRect();
      return { x: r.left + r.width / 2 - p.x.x, y: r.top + r.height / 2 - p.y.x };
    };
    const letGo = (v, p) => {
      p.by = null;
      v.held = false;
    };

    const stepPull = (v, dt, still) => {
      const p = pulls.get(v);
      if (!p && v.grow === undefined) return false;
      const host = hostOf(v);
      if (!host) return false;
      const s = p ?? pulledOf(v);
      if (s.by && (v.pull !== true || !PULL.on)) letGo(v, s);
      let sx = 1;
      let sy = 1;
      let moving = false;
      if (still) {
        s.x.x = s.x.v = s.y.x = s.y.v = s.driftX = s.driftY = 0;
      } else if (s.by || s.x.x !== 0 || s.y.x !== 0 || s.x.v !== 0 || s.y.v !== 0 || s.driftX !== 0 || s.driftY !== 0) {
        const w = Math.max(host.offsetWidth, 1);
        const h = Math.max(host.offsetHeight, 1);
        const size = Math.max(w, h);
        const small = size <= PULL.smallUntil;
        let tx = 0;
        let ty = 0;
        const by = s.by;
        if (by) {
          const at = restOf(host, s);
          const dx = small ? by.nowX - by.x - (at.x - by.cx) : by.nowX - clamp(by.nowX, at.x - w / 2, at.x + w / 2);
          const dy = small ? by.nowY - by.y - (at.y - by.cy) : by.nowY - clamp(by.nowY, at.y - h / 2, at.y + h / 2);
          const limit = small ? PULL.smallReach + PULL.smallReachPerPx * size : Math.min(PULL.reachMax, PULL.reach + PULL.reachPerPx * size);
          tx = rubberBand(dx, limit, PULL.resistance);
          ty = rubberBand(dy, limit, PULL.resistance);
          if (dt > 0) {
            s.driftX += ((at.x - by.lastX) / dt - s.driftX) * Math.min(1, dt * PULL.driftIn);
            s.driftY += ((at.y - by.lastY) / dt - s.driftY) * Math.min(1, dt * PULL.driftIn);
          }
          by.lastX = at.x;
          by.lastY = at.y;
        } else {
          s.driftX = Math.abs(s.driftX) < 1 ? 0 : s.driftX * Math.exp(-dt * PULL.driftOut);
          s.driftY = Math.abs(s.driftY) < 1 ? 0 : s.driftY * Math.exp(-dt * PULL.driftOut);
        }
        const spring = by
          ? { omega: (2 * Math.PI) / (PULL.follow + PULL.followPerPx * by.size), zeta: 1 }
          : { omega: (2 * Math.PI) / PULL.release, zeta: 1 - PULL.releaseBounce };
        const mx = stepSpring(s.x, tx, spring, dt);
        const my = stepSpring(s.y, ty, spring, dt);
        const most = small ? PULL.smallStretchMax : PULL.stretchMax;
        const along = (pull, length, drift) =>
          Math.min(most, (PULL.stretch * Math.abs(pull.x)) / length + PULL.stretchPerSpeed * Math.abs(pull.v) + PULL.stretchPerDrift * Math.abs(drift));
        const kx = along(s.x, w, s.driftX);
        const ky = along(s.y, h, s.driftY);
        sx = (1 + kx) / Math.sqrt(1 + ky);
        sy = (1 + ky) / Math.sqrt(1 + kx);
        moving = !!by || mx || my || s.driftX !== 0 || s.driftY !== 0;
      }
      const on = Math.abs(s.x.x) > 0.01 || Math.abs(s.y.x) > 0.01;
      const px = `${s.x.x.toFixed(3)}px`;
      const py = `${s.y.x.toFixed(3)}px`;
      const moved = !on ? "" : s.own ? `calc(${s.own[0]} + ${px}) calc(${s.own[1] ?? "0px"} + ${py})` : `${px} ${py}`;
      const grow = v.grow ?? 1;
      const even = Math.abs(sx - 1) < 1e-4 && Math.abs(sy - 1) < 1e-4;
      const scaled = even ? (grow === 1 ? "" : grow.toFixed(4)) : `${(grow * sx).toFixed(5)} ${(grow * sy).toFixed(5)}`;
      if (moved !== s.moved || scaled !== s.scaled) moving = true;
      if (moved !== s.moved) host.style.translate = s.moved = moved;
      if (scaled !== s.scaled) host.style.scale = s.scaled = scaled;
      const at = v.pulled ?? (v.pulled = { x: 0, y: 0, sx: 1, sy: 1 });
      at.x = on ? s.x.x : 0;
      at.y = on ? s.y.x : 0;
      at.sx = even ? 1 : sx;
      at.sy = even ? 1 : sy;
      return moving;
    };

    const aimOf = (m) => {
      const dx = pointer.x - m.screenX;
      const dy = pointer.y - m.screenY;
      const d = Math.hypot(dx, dy);
      const mix = m.cursorLight ? pointer.mix : 0;
      const aim = mix > 0 && d > 0.5 ? (Math.round(Math.atan2(dy, dx) * (360 / Math.PI)) * Math.PI) / 360 : -Math.PI / 2;
      return { aim, mix };
    };

    const shineOf = (lit, m) => {
      const shine = LIGHT.on && m.pointerLight !== false ? clamp(lit.glow.x) : 0;
      if (shine <= 0) return null;
      const pageL = 0.2126 * m.surface[0] + 0.7152 * m.surface[1] + 0.0722 * m.surface[2];
      const side = lit.onBlob && lit.blob ? Math.max(lit.blob.hx, lit.blob.hy) : Math.max(m.hx, m.hy);
      const span = clamp(LIGHT.size * 2 * side, LIGHT.sizeMin, Math.max(LIGHT.sizeMin, LIGHT.sizeMax));
      return [lit.x, lit.y, span, shine * clamp(lerp(LIGHT.strengthDark, LIGHT.strength, smooth(0.25, 0.6, pageL)))];
    };

    const NEAR = 4;
    const NEAR_NAMES = Array.from({ length: NEAR }, (_, i) =>
      ["uNear", "uNearShape", "uNearTint", "uNearLine", "uNearLook", "uNearShade", "uNearGlow", "uNearLight"].map((n) => `${n}[${i}]`),
    );
    const NEAR_PAIR = Array.from({ length: NEAR }, (_, i) => `uNearPair[${i}]`);
    const NEAR_VALUES = NEAR_NAMES[0].length * 4 + 2;
    const nears = new Map();
    let shownButtons = new Set();
    let meltsChanged = false;

    const measureMelt = (v, m) => {
      const host = hostOf(v);
      if (!host || !m || m.width < 2 || m.height < 2) return null;
      const g = m.scale && m.scale > 0 ? m.scale : 1;
      const radius = Math.max(0, Math.min(m.radius, m.hx - 0.5, m.hy - 0.5));
      const band = m.refraction ? (m.band ?? 0) * m.unit : 0;
      return {
        v,
        m,
        host,
        g,
        sx: m.screenX,
        sy: m.screenY,
        x: m.screenX + m.bodyX * g,
        y: m.screenY,
        hx: Math.max(m.hx, 0.5 * m.unit) * g,
        hy: Math.max(m.hy, 0.5 * m.unit) * g,
        r: radius * g,
        fr: Math.min(Math.max(radius, band), Math.max(0, Math.min(m.hx, m.hy) - 0.5)) * g,
        rest: DESIGN_HEIGHT * m.unit * g,
        du: m.unit * g,
      };
    };

    const stackOf = (host) => Number.parseInt(getComputedStyle(host).zIndex, 10) || 0;

    const nearValues = (a, b, k, join, out) => {
      const to = 1 / a.du;
      const m = b.m;
      const r = m.refraction;
      const width = m.border ? Math.max(0, m.borderWidth ?? 1) : 0;
      const line = m.border ?? m.color;
      out.push((b.x - a.sx) * to, (b.y - a.sy) * to, b.hx * to, b.hy * to);
      out.push(b.r * to, b.fr * to, Math.max(k * to, 1e-3), Math.max(m.bevel, 2) * b.du * to);
      out.push(m.color[0], m.color[1], m.color[2], r ? clamp(r.frost) : 0);
      out.push(line[0], line[1], line[2], width > 0 ? clamp(m.borderAlpha ?? 1) : 0);
      out.push((r?.refract ?? 0) * b.du * to, r ? 1 : 0, width * b.g * to, aimOf(m).aim);
      out.push(m.shadow * m.strength, m.shadowSoftness * b.du * to, m.shadowOffset * b.du * to, b.du * to);
      const glow = m.glow ?? flashOf(b.v);
      if (glow) out.push((b.sx + glow.x * b.g - a.sx) * to, (b.sy + glow.y * b.g - a.sy) * to, glow.r * b.g * to, Math.max(0, glow.amount));
      else out.push(0, 0, 1, 0);
      const lit = lights.get(b.v);
      const light = lit ? shineOf(lit, m) : null;
      if (light) out.push((b.sx + light[0] * b.g - a.sx) * to, (b.sy + light[1] * b.g - a.sy) * to, light[2] * b.g * to, light[3]);
      else out.push(0, 0, 1, 0);
      const [underZ, overZ] = [stackOf(a.host), stackOf(b.host)];
      out.push((underZ !== overZ ? overZ > underZ : a.host.compareDocumentPosition(b.host) & Node.DOCUMENT_POSITION_FOLLOWING) ? 1 : 0, join);
    };

    const cohere = (lensOf) => {
      const pool = [];
      const showing = new Set();
      for (const v of views) {
        if (v.button !== true || !v.visible) continue;
        showing.add(v);
        let m = lensOf.get(v);
        if (m === undefined) lensOf.set(v, (m = v.lens(false)));
        const at = measureMelt(v, m);
        if (at) pool.push(at);
      }
      shownButtons = showing;
      const changed = new Set();
      const regrouped = new Set();
      const melted = new Set();
      for (const a of pool) {
        const found = [];
        for (const b of pool) {
          if (b === a || a.host.contains(b.host) || b.host.contains(a.host)) continue;
          const soft = cohesionSoftness(Math.min(a.rest, b.rest));
          if (soft <= 0) continue;
          const gap = Math.max(Math.abs(b.x - a.x) - a.hx - b.hx, Math.abs(b.y - a.y) - a.hy - b.hy);
          const k = soft * (1 - smooth(0.5, 1, gap / soft));
          if (k > 0.05) found.push({ b, gap, k, join: (1 - smooth(soft / 4, soft / 2, gap)) * clamp(COHESION.light) });
        }
        found.sort((p, q) => p.gap - q.gap);
        const values = [];
        const hosts = [];
        for (const { b, k, join } of found.slice(0, NEAR)) {
          nearValues(a, b, k, join, values);
          hosts.push(b.host);
        }
        const was = nears.get(a.v);
        if ((was?.length ?? 0) !== values.length || values.some((x, i) => x !== was[i])) changed.add(a.v);
        if (values.length) {
          nears.set(a.v, values);
          melted.add(a.v);
        } else nears.delete(a.v);
        const before = a.v.near ?? [];
        if (before.length !== hosts.length || hosts.some((h) => !before.includes(h))) {
          a.v.near = hosts.length ? hosts : undefined;
          regrouped.add(a.v);
        }
      }
      for (const v of [...nears.keys()]) {
        if (melted.has(v)) continue;
        nears.delete(v);
        changed.add(v);
      }
      return { changed, regrouped };
    };

    const SHOWN = { pad: 3, most: 0.85 };
    const shownOf = (m, dpr, devW, devH, melted, halo) => {
      if (m.glassAlpha !== undefined || melted || halo || m.blob || (m.droplet && m.droplet.r > 0) || m.droplets?.length) return null;
      const unit = m.unit;
      const hx = Math.max(m.hx / unit, 0.5);
      const hy = Math.max(m.hy / unit, 0.5);
      let side = hx;
      let up = hy;
      let down = hy;
      if (m.shadow * m.strength > 0) {
        const soft = m.shadowSoftness;
        const off = m.shadowOffset;
        if (!(soft > 0) || !Number.isFinite(off)) return null;
        side = hx + 1.5 * soft;
        up = hy + Math.max(0, soft - off, 1.5 * soft - 1.6 * off);
        down = hy + Math.max(0, soft + off, 1.5 * soft + 1.6 * off);
      }
      const k = unit * dpr;
      const cx = (m.cx + m.bodyX) / unit;
      const cy = m.cy / unit;
      const x0 = Math.max(0, Math.floor((cx - side) * k) - SHOWN.pad);
      const x1 = Math.min(devW, Math.ceil((cx + side) * k) + SHOWN.pad);
      const y0 = Math.max(0, Math.floor((cy - up) * k) - SHOWN.pad);
      const y1 = Math.min(devH, Math.ceil((cy + down) * k) + SHOWN.pad);
      if (!(x1 > x0 && y1 > y0)) return null;
      return (x1 - x0) * (y1 - y0) < SHOWN.most * devW * devH ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
    };

    const REPAINT_EVERY = 500;
    const draw = (v, refresh, repaint, read, kept = false, lightOnly = false) => {
      const m = read !== undefined ? read : v.lens(refresh);
      let on = shown.get(v);
      if (!on) shown.set(v, (on = { sent: [], box: "" }));
      if (!m || m.width < 2 || m.height < 2) {
        if (v.canvas.width && v.canvas.height) v.ctx.clearRect(0, 0, v.canvas.width, v.canvas.height);
        on.sent.length = 0;
        return;
      }
      const box = `${m.left}|${m.top}|${m.width}|${m.height}`;
      if (box !== on.box) {
        on.box = box;
        const st = v.canvas.style;
        st.left = `${m.left}px`;
        st.top = `${m.top}px`;
        st.width = `${m.width}px`;
        st.height = `${m.height}px`;
      }
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const devW = Math.max(2, Math.round(m.width * dpr));
      const devH = Math.max(2, Math.round(m.height * dpr));
      if (v.canvas.width !== devW || v.canvas.height !== devH) {
        v.canvas.width = devW;
        v.canvas.height = devH;
        on.sent.length = 0;
      }

      const unit = m.unit;
      const r = m.refraction;
      let fresh = true;
      let p;
      let layers;
      const fronted = !!r && r.paint.length > 1;
      if (r) {
        p = painted.get(v);
        if (!p) painted.set(v, (p = { back: { tex: null, w: 0, h: 0 }, front: { tex: null, w: 0, h: 0 }, w: 0, h: 0, at: 0 }));
        const now = performance.now();
        const sized = p.w === devW && p.h === devH;
        fresh = !repaint && sized && (kept || lightOnly || now - p.at < REPAINT_EVERY);
        if (!fresh) {
          const l = layersFor(devW, devH, fronted ? devW : 0, fronted ? devH : 0);
          l.back.ctx.setTransform(1, 0, 0, 1, 0, 0);
          l.back.ctx.clearRect(0, 0, devW, devH);
          l.back.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          if (fronted && l.front) {
            l.front.ctx.setTransform(1, 0, 0, 1, 0, 0);
            l.front.ctx.clearRect(0, 0, devW, devH);
            l.front.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          }
          fresh = r.paint(l.back.ctx, (l.front ?? frontFallback).ctx) === false && sized;
          if (!fresh) {
            layers = l;
            p.w = devW;
            p.h = devH;
            p.at = now;
          }
        }
      }

      sent.length = names.length = sizes.length = 0;
      set("uTextured", r ? 1 : 0);
      set("uRefract", r?.refract ?? 0);
      set("uMag", r?.magnify ?? 0);
      set("uDisp", r?.dispersion ?? m.dispersion ?? 0);
      set("uBlurCenter", r?.blurCenter ?? 0);
      set("uBlurEdge", r?.blurEdge ?? 0);
      set("uBlurShift", Math.log2(Math.max((unit * dpr) / 2.27, 1e-3)));
      set("uFrost", r?.frost ?? 0);
      set("uTintFloor", clamp(r?.tintFloor ?? 0));
      set("uGlassAlpha", m.glassAlpha !== undefined ? clamp(m.glassAlpha) : -1, clamp(m.strength ?? 0));
      set("uBackSkip", 0);
      set("uFrostBlur", Math.max(0, r?.blur ?? 0) / unit);
      set("uFrostMix", clamp(r?.blurMix ?? 1));
      const radial = Math.max(0, r?.radial ?? 0);
      set("uRadial", (radial * window.innerWidth) / unit, (radial * window.innerHeight) / unit);
      const bezel = r?.bezel && r.bezel.depth > 0 ? r.bezel : undefined;
      set("uBezel", bezel ? bezel.depth / unit : 0, bezel ? bezel.bend / unit : 0, bezel ? clamp(bezel.zoom ?? 1, 0.25, 8) : 1, bezel ? Math.max(0, bezel.split ?? 0) : 0);
      set("uBezelShine", bezel ? clamp(bezel.shine ?? 0) : 0);
      set("uCssPx", 1 / unit);
      set("uSize", devW, devH);
      set("uRoom", Math.max(0, m.room?.x ?? 0) * dpr, Math.max(0, m.room?.top ?? 0) * dpr);
      set("uUnit", unit * dpr);
      set("uDevicePx", 1 / (unit * dpr));
      set("uCenter", m.cx / unit, m.cy / unit);
      set("uHalf", Math.max(m.hx / unit, 0.5), Math.max(m.hy / unit, 0.5));
      const radius = Math.max(0, Math.min(m.radius, m.hx - 0.5, m.hy - 0.5) / unit);
      set("uRadius", radius);
      const band = r ? (bezel ? bezel.depth / unit : (m.band ?? 0)) : 0;
      set("uBand", band);
      const fieldR = (corner) => Math.min(Math.max(corner, band), Math.max(0, (Math.min(m.hx, m.hy) - 0.5) / unit));
      set("uFieldRadius", fieldR(radius));
      const [tl, tr, br, bl] = m.corners
        ? m.corners.map((c) => Math.max(0, Math.min(c, m.hx - 0.5, m.hy - 0.5) / unit))
        : [radius, radius, radius, radius];
      set("uCorners", tl, tr, br, bl);
      set("uFieldCorners", fieldR(tl), fieldR(tr), fieldR(br), fieldR(bl));
      set("uBodyX", m.bodyX / unit);
      set("uDrop", (m.droplet?.x ?? 0) / unit, (m.droplet?.r ?? 0) / unit, (m.droplet?.k ?? 0) / unit);
      const drops = m.droplets;
      const dropCount = drops ? Math.min(DROP_NAMES.length, drops.length) : 0;
      set("uDropCount", dropCount);
      for (let i = 0; i < dropCount; i++) set(DROP_NAMES[i], drops[i].x / unit, drops[i].y / unit, drops[i].r / unit, drops[i].k / unit);
      const blob = m.blob;
      set("uBlob", (blob?.x ?? 0) / unit, (blob?.y ?? 0) / unit, (blob?.hx ?? 0) / unit, (blob?.hy ?? 0) / unit);
      set("uBlobShape", (blob?.r ?? 0) / unit, (blob?.k ?? 0) / unit);
      set("uBlobNeck", (blob?.neck?.x ?? 0) / unit, (blob?.neck?.w ?? 0) / unit);
      set("uBlobFade", blob?.fade?.amount ?? 0, blob?.fade?.reach ?? 0.5);
      const mat = blob?.material;
      set("uBlobMat", clamp(mat?.frost ?? 0), Math.max(0, mat?.blur ?? 0) / unit, Math.max(0.05, mat?.bendCurve ?? 1.6), 0.35 * Math.max(0.05, mat?.bendDepth ?? 1));
      set("uBlobLine", Math.max(0, mat?.borderWidth ?? 0) / unit, clamp(mat?.borderAlpha ?? 0), mat ? 1 : 0, clamp(mat?.borderShade ?? 1));
      const look = mat?.color ?? m.color;
      set("uBlobLook", look[0], look[1], look[2], Math.max(0, mat?.saturation ?? m.tune?.saturation ?? 1));
      set("uBevel", Math.max(m.bevel, 2));
      const k = m.tune ?? {};
      set("uRim", 0.55 * m.strength * (k.rim ?? 1));
      set("uCaustic", 0.08 * m.strength * (k.caustic ?? 1));
      set("uInner", 0.1 * m.strength * (k.inner ?? 1));
      set("uTopRefl", 0.3 * m.strength * (k.reflection ?? 1));
      set("uTopBase", 0.02 * m.strength * (k.reflection ?? 1));
      set("uRimWidth", Math.max(0.05, k.rimWidth ?? 1));
      set("uFresnel", 0.02 * (k.fresnel ?? 1));
      set("uBendCurve", Math.max(0.05, k.bendCurve ?? 1.6));
      set("uEdgeBand", 0.35 * Math.max(0.05, k.bendDepth ?? 1));
      set("uSaturation", Math.max(0, k.saturation ?? 1));
      set("uFrostEdge", Math.max(0.05, k.frostEdge ?? 1));
      set("uShadow", m.shadow * m.strength);
      set("uShadowSoft", m.shadowSoftness);
      set("uShadowOffset", m.shadowOffset);
      set("uShadowFlush", m.shadowFlush ? 1 : 0);
      set("uSurface", m.surface[0], m.surface[1], m.surface[2]);
      set("uColor", m.color[0], m.color[1], m.color[2]);
      set("uEdgeClear", m.edgeClear);
      const bCol = m.border ?? m.color;
      set("uBorder", bCol[0], bCol[1], bCol[2]);
      const outlined = m.outline && m.outline.alpha > 0 ? Math.max(0, m.outline.width) : 0;
      set("uBorderWidth", m.border ? (Math.max(0, m.borderWidth ?? 1) + outlined) / unit : 0);
      const oCol = m.outline?.color ?? m.color;
      set("uOutline", oCol[0], oCol[1], oCol[2], outlined ? clamp(m.outline.alpha) : 0);
      set("uOutlineWidth", outlined / unit);
      set("uBorderAlpha", clamp(m.borderAlpha ?? 1));
      const { aim, mix: lightMix } = aimOf(m);
      set("uLightDir", Math.cos(aim), Math.sin(aim));
      set("uLightMix", lightMix);
      const glow = m.glow ?? flashOf(v);
      set("uGlow", (glow?.x ?? 0) / unit, (glow?.y ?? 0) / unit, (glow?.r ?? 0) / unit, Math.max(0, glow?.amount ?? 0));
      set("uGlowHalo", glow?.halo ? (glow.halo.around === "blob" && blob ? 2 : 1) : 0, clamp(glow?.halo?.amount ?? 0));
      set("uGlowBlob", clamp(glow?.blob ?? 1));

      let lit = lights.get(v);
      const shared = m.lightOf && m.lightOf !== v ? lights.get(m.lightOf) : undefined;
      if (shared) {
        lit = { ...shared, x: shared.x + shared.sx - shared.bodyX - m.screenX, y: shared.y + shared.sy - m.screenY };
      } else if (LIGHT.on && m.pointerLight !== false) {
        if (!lit) {
          const host = hostOf(v);
          lit = {
            glow: { x: 0, v: 0 },
            x: 0,
            y: 0,
            press: false,
            key: false,
            free: !!host && getComputedStyle(host).pointerEvents === "none",
            sx: 0,
            sy: 0,
            hx: 0,
            hy: 0,
            bodyX: 0,
            blob: null,
            onBlob: false,
          };
          lights.set(v, lit);
        }
        lit.sx = m.screenX + m.bodyX;
        lit.sy = m.screenY;
        lit.hx = m.hx;
        lit.hy = m.hy;
        lit.bodyX = m.bodyX;
        lit.blob = blob ? { x: blob.x, y: blob.y, hx: blob.hx, hy: blob.hy } : null;
        const press = lit.press || (beam.id !== -1 && under(v, lit) && innermost(v));
        if (press !== lit.press) {
          relit = true;
          if (press) {
            lit.x = beam.x - m.screenX;
            lit.y = beam.y - m.screenY;
            lit.onBlob = onBlob(lit) && (Math.abs(beam.x - lit.sx) > lit.hx || Math.abs(beam.y - lit.sy) > lit.hy);
          }
        }
        lit.press = press;
      }
      const light = lit ? shineOf(lit, m) : null;
      if (light) set("uLight", light[0] / unit, light[1] / unit, light[2] / unit, light[3]);
      else set("uLight", 0, 0, 1, 0);

      const near = v.button === true && COHESION.on ? nears.get(v) : undefined;
      const count = near ? Math.min(NEAR, near.length / NEAR_VALUES) : 0;
      set("uNearCount", count);
      if (count) set("uNearFade", Math.max(0.01, COHESION.lightFade));
      for (let i = 0; i < count; i++) {
        const nList = NEAR_NAMES[i];
        for (let j = 0; j < nList.length; j++) {
          const at = i * NEAR_VALUES + j * 4;
          set(nList[j], near[at], near[at + 1], near[at + 2], near[at + 3]);
        }
        set(NEAR_PAIR[i], near[i * NEAR_VALUES + NEAR_VALUES - 2], near[i * NEAR_VALUES + NEAR_VALUES - 1]);
      }

      if (fresh && on.sent.length === sent.length && sent.every((val, i) => val === on.sent[i])) return;
      on.sent = sent.slice();

      if (glCanvas.width < devW || glCanvas.height < devH) {
        glCanvas.width = Math.max(glCanvas.width, devW);
        glCanvas.height = Math.max(glCanvas.height, devH);
      }
      gl.viewport(0, 0, devW, devH);
      gl.activeTexture(gl.TEXTURE0);
      if (p && layers) upload(p.back, layers.back.canvas, true);
      else gl.bindTexture(gl.TEXTURE_2D, p?.back.tex ?? blank.back);
      gl.activeTexture(gl.TEXTURE1);
      if (p && layers?.front && fronted) upload(p.front, layers.front.canvas, true);
      else gl.bindTexture(gl.TEXTURE_2D, (fronted && p?.front.tex) || blank.front);
      sendUniforms();

      const only = shownOf(m, dpr, devW, devH, count, !!glow?.halo);
      if (only) {
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(only.x, devH - only.y - only.h, only.w, only.h);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      v.ctx.clearRect(0, 0, devW, devH);
      if (only) {
        gl.disable(gl.SCISSOR_TEST);
        v.ctx.drawImage(glCanvas, only.x, glCanvas.height - devH + only.y, only.w, only.h, only.x, only.y, only.w, only.h);
      } else {
        v.ctx.drawImage(glCanvas, 0, glCanvas.height - devH, devW, devH, 0, 0, devW, devH);
      }
      drawCount++;
      v.drawn?.();
    };

    const drivers = new Set();
    const stepDrivers = (dt) => {
      let moving = false;
      for (const step of [...drivers]) {
        if (step(dt)) moving = true;
        else drivers.delete(step);
      }
      return moving;
    };

    let raf = 0;
    let last = 0;
    let suspended = false;
    const frame = (now) => {
      raf = 0;
      if (dead || document.hidden) {
        suspended = document.hidden;
        last = 0;
        return;
      }
      frameCount++;
      const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
      last = now;
      const still = reduced.matches;
      const target = pointer.active && !still ? 1 : 0;
      const before = pointer.mix;
      pointer.mix += (target - pointer.mix) * Math.min(1, dt * 6);
      if (Math.abs(pointer.mix - target) < 0.002) pointer.mix = target;
      const relight = pointer.moved || pointer.mix !== before;
      pointer.moved = false;
      let running = pointer.mix !== target;
      if (stepDrivers(dt)) running = true;

      const melting = COHESION.on;
      const due = [];
      let regroup = meltsChanged;
      meltsChanged = false;
      for (const v of views) {
        const stepped = v.step(dt, still);
        const pulled = stepPull(v, dt, still);
        const moving = stepped || pulled;
        const lit = stepLight(v, dt, still);
        const flashing = stepFlash(v, dt, still);
        const glowing = lit || flashing;
        if (moving || glowing) running = true;
        const melts = melting && v.button === true;
        if (melts && v.visible !== shownButtons.has(v)) regroup = true;
        if (!v.visible) continue;
        const again = v.repaint === true;
        if (moving || glowing || v.dirty || again || relight) {
          const refresh = v.dirty;
          v.dirty = false;
          v.repaint = false;
          const lightOnly = !(moving || glowing || refresh || again);
          if (melts) due.push({ v, refresh, repaint: moving || refresh || again, lightOnly });
          else draw(v, refresh, moving || refresh || again, undefined, false, lightOnly);
        }
      }
      if (melting && (due.length || regroup)) {
        const lensOf = new Map();
        for (const d of due) lensOf.set(d.v, d.v.lens(d.refresh));
        const { changed, regrouped } = cohere(lensOf);
        for (const d of due) {
          draw(d.v, d.refresh, d.repaint || regrouped.has(d.v), lensOf.get(d.v), false, d.lightOnly && !changed.has(d.v) && !regrouped.has(d.v));
        }
        for (const v of changed) {
          if (v.visible && !due.some((d) => d.v === v)) draw(v, false, regrouped.has(v), lensOf.get(v));
        }
      }
      if (relit) running = true;
      relit = false;
      if (running) wake();
      else if (!raf) last = 0;
    };

    const wake = () => {
      if (dead) return;
      if (document.hidden) {
        suspended = true;
        return;
      }
      if (!raf) raf = requestAnimationFrame(frame);
    };

    const invalidateAll = () => {
      resolved.clear();
      for (const v of views) v.dirty = true;
      wake();
    };

    const ac = new AbortController();
    const sig = { signal: ac.signal };
    const passiveSig = { passive: true, signal: ac.signal };
    const captureSig = { capture: true, signal: ac.signal };
    const passiveCaptureSig = { passive: true, capture: true, signal: ac.signal };

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && suspended) {
        suspended = false;
        wake();
      }
    }, sig);

    window.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse") return;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
      pointer.moved = true;
      wake();
    }, passiveSig);
    document.documentElement.addEventListener("pointerleave", () => {
      pointer.active = false;
      pointer.moved = true;
      wake();
    }, sig);

    window.addEventListener("pointerdown", (e) => {
      if (!PULL.on || e.button !== 0 || reduced.matches || !(e.target instanceof Node) || HANDED_ON.has(e)) return;
      let held = null;
      let heldHost = null;
      for (const v of views) {
        const host = hostOf(v);
        if (v.pull !== true || !host || !host.contains(e.target) || host.matches(':disabled, [data-disabled], [aria-disabled="true"]')) continue;
        if (pulls.get(v)?.by) return;
        if (!heldHost || heldHost.contains(host)) {
          held = v;
          heldHost = host;
        }
      }
      if (!held || !heldHost) return;
      const p = pulledOf(held);
      if (!p.moved) {
        const own = getComputedStyle(heldHost).translate;
        p.own = !own || own === "none" ? null : own.split(" ");
      }
      const at = restOf(heldHost, p);
      p.by = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        nowX: e.clientX,
        nowY: e.clientY,
        cx: at.x,
        cy: at.y,
        lastX: at.x,
        lastY: at.y,
        size: Math.max(heldHost.offsetWidth, heldHost.offsetHeight),
      };
      p.driftX = p.driftY = 0;
      held.held = true;
      wake();
    }, passiveCaptureSig);

    window.addEventListener("pointermove", (e) => {
      for (const p of pulls.values()) {
        if (p.by?.id !== e.pointerId) continue;
        p.by.nowX = e.clientX;
        p.by.nowY = e.clientY;
        wake();
      }
    }, passiveCaptureSig);

    const unhold = (e) => {
      for (const [v, p] of pulls) {
        if (p.by?.id !== e.pointerId) continue;
        letGo(v, p);
        wake();
      }
    };
    window.addEventListener("pointerup", unhold, passiveCaptureSig);
    window.addEventListener("pointercancel", unhold, passiveCaptureSig);

    const lightMoved = () => {
      pointer.moved = true;
      wake();
    };
    window.addEventListener("pointermove", (e) => {
      if (!LIGHT.on || e.pointerId !== beam.id) return;
      beam.x = e.clientX;
      beam.y = e.clientY;
      beam.over = e.target;
      lightMoved();
    }, passiveCaptureSig);

    window.addEventListener("pointerdown", (e) => {
      if (!LIGHT.on || e.button !== 0 || HANDED_ON.has(e)) return;
      beam.x = e.clientX;
      beam.y = e.clientY;
      beam.over = e.target;
      beam.id = e.pointerId;
      lightMoved();
    }, passiveCaptureSig);

    const lift = (e) => {
      if (e.pointerId !== beam.id) return;
      beam.id = -1;
      for (const s of lights.values()) s.press = false;
      lightMoved();
    };
    window.addEventListener("pointerup", lift, passiveCaptureSig);
    window.addEventListener("pointercancel", lift, passiveCaptureSig);

    window.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || HANDED_ON.has(e) || !(e.target instanceof Node)) return;
      const choice = e.target instanceof Element ? e.target.closest(CHOICES) : null;
      const chosen = choice && !choice.matches('[data-disabled], [aria-disabled="true"]') ? choice : null;
      let hit = null;
      let hitHost = null;
      for (const v of views) {
        const host = hostOf(v);
        if (!host || host.matches(':disabled, [data-disabled], [aria-disabled="true"]')) continue;
        if (v.button === true ? !(v.pressArea ?? host).contains(e.target) : !chosen || v.choices === false || !v.visible || !host.contains(chosen)) continue;
        if (!hitHost || hitHost.contains(host)) {
          hit = v;
          hitHost = host;
        }
      }
      const f = hit && flash(hit, e.clientX, e.clientY, hit.button === true ? undefined : chosen);
      if (f) f.by = e.pointerId;
    }, passiveCaptureSig);

    const unflash = (e) => {
      for (const f of flashes.values()) {
        if (f.by !== e.pointerId) continue;
        f.by = -1;
        wake();
      }
    };
    window.addEventListener("pointerup", unflash, passiveCaptureSig);
    window.addEventListener("pointercancel", unflash, passiveCaptureSig);

    const flashKey = (e) => {
      if (e.key !== " " && e.key !== "Enter") return;
      const down = e.type === "keydown";
      if (down && e.repeat) return;
      if (!down) {
        for (const f of flashes.values()) f.key = false;
        for (const s of lights.values()) s.key = false;
        return wake();
      }
      const focused = document.activeElement;
      if (!focused) return;
      for (const v of views) {
        const host = hostOf(v);
        if (!host || host.matches(':disabled, [data-disabled], [aria-disabled="true"]')) continue;
        if (v.button === true && focused.contains(v.canvas)) {
          const f = flash(v);
          if (f) f.key = true;
        }
      }
      for (const [v, s] of lights) {
        const isHeld = !s.free && focused.contains(v.canvas);
        if (isHeld && !s.key && !s.press) {
          s.x = s.bodyX;
          s.y = 0;
        }
        s.key = isHeld;
      }
      wake();
    };
    window.addEventListener("keydown", flashKey, captureSig);
    window.addEventListener("keyup", flashKey, captureSig);
    window.addEventListener("focusout", () => {
      for (const f of flashes.values()) f.key = false;
      for (const s of lights.values()) s.key = false;
      wake();
    }, captureSig);

    const themeObserver = new MutationObserver(invalidateAll);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "style"],
    });
    const colorSchemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
    colorSchemeQuery.addEventListener("change", invalidateAll, sig);
    window.addEventListener("resize", invalidateAll, passiveSig);

    glCanvas.addEventListener("webglcontextlost", () => {
      dead = true;
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      ac.abort();
      themeObserver.disconnect();
      for (const v of views) {
        v.lost();
        if (v.canvas.width && v.canvas.height) v.ctx.clearRect(0, 0, v.canvas.width, v.canvas.height);
      }
      for (const [v, p] of pulls) {
        const host = hostOf(v);
        v.held = false;
        if (host && p.moved) host.style.translate = "";
        if (host && p.scaled) host.style.scale = "";
      }
      pulls.clear();
      lights.clear();
      flashes.clear();
      drivers.clear();
      views.clear();
      painted.clear();
      cachedEngine = null;
    });

    return {
      add(v) {
        views.add(v);
        meltsChanged = true;
        wake();
      },
      remove(v) {
        views.delete(v);
        lights.delete(v);
        flashes.delete(v);
        if (v.button === true) {
          meltsChanged = true;
          wake();
        }
        nears.delete(v);
        shownButtons.delete(v);
        v.near = undefined;
        const pulled = pulls.get(v);
        if (pulled) {
          pulls.delete(v);
          v.held = false;
          const host = hostOf(v);
          if (host && pulled.moved) host.style.translate = "";
          if (host && pulled.scaled) host.style.scale = "";
        }
        const p = painted.get(v);
        if (!p) return;
        painted.delete(v);
        if (!dead) {
          if (p.back.tex) gl.deleteTexture(p.back.tex);
          if (p.front.tex) gl.deleteTexture(p.front.tex);
        }
      },
      wake,
      invalidateAll,
      light(v, how) {
        if (v.button === true || how?.press) {
          flash(v, undefined, undefined, undefined, how?.on, how?.press === true && v.button !== true, how?.brief);
        } else {
          flash(v, undefined, undefined, how?.on ?? hostOf(v) ?? undefined, undefined, false, how?.brief);
        }
      },
      lit(v) {
        return (flashes.get(v)?.glow.x ?? 0) > 0.004 || (lights.get(v)?.glow.x ?? 0) > 0.004;
      },
      drive(step) {
        drivers.add(step);
        wake();
        return () => void drivers.delete(step);
      },
      resolveColor,
      resolveSurface,
      stats() {
        let visibleViews = 0;
        for (const v of views) if (v.visible) visibleViews++;
        return { webgl: !dead, views: views.size, visibleViews, running: raf !== 0, draws: drawCount, frames: frameCount };
      },
    };
  }

  let cachedEngine;
  function getGlassEngine() {
    if (cachedEngine === undefined) cachedEngine = createEngine();
    return cachedEngine;
  }

  window.EvoLiquidGlass = {
    DESIGN_HEIGHT,
    GLOW,
    GLOW_SMALL,
    GLOW_BRIEF,
    LIGHT,
    MIRROR,
    SPRINGS,
    PULL,
    COHESION,
    BUD,
    INPUT_SHAKE,
    HANDED_ON,
    sliderOptics,
    scaleOptics,
    pressedLens,
    lerp,
    clamp,
    smooth,
    mixRgb,
    rgbCss,
    rubberBand,
    cohesionSoftness,
    stepSpring,
    isVisibleColor,
    surfaceColorOf,
    roundRectPath,
    getGlassEngine,
    stats() {
      return cachedEngine ? cachedEngine.stats() : { webgl: false, views: 0, visibleViews: 0, running: false, draws: 0, frames: 0 };
    },
  };
})();

/**
 * Pure CSS Color 4 OKLCH -> sRGB transpiler for Chromium 108 (Electron 22 on Windows 7).
 * Tailwind CSS v4 emits oklch(...) color tokens which Chromium 108 does not parse
 * (oklch was introduced in Chromium 111). Converting them to exact rgb()/rgba()
 * ensures pixel-accurate rendering on Windows 7 SP1 (32-bit and 64-bit).
 */

function linearToSrgbChannel(c) {
  const clamped = Math.min(1, Math.max(0, c));
  const v =
    clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, v)) * 255);
}

/**
 * Converts OKLCH (L in 0..1, C >= 0, H in degrees) to sRGB [r, g, b] in 0..255.
 */
export function oklchToRgb(L, C, H) {
  const hRad = ((Number.isFinite(H) ? H : 0) * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const rLin = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  return [
    linearToSrgbChannel(rLin),
    linearToSrgbChannel(gLin),
    linearToSrgbChannel(bLin),
  ];
}

function parseAlpha(alphaRaw) {
  if (!alphaRaw) return null;
  const trimmed = alphaRaw.trim();
  if (trimmed.endsWith('%')) {
    const p = Number(trimmed.slice(0, -1));
    return Number.isFinite(p) ? Math.min(1, Math.max(0, p / 100)) : null;
  }
  const n = Number(trimmed);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
}

/**
 * Replaces all oklch(...) expressions in a CSS string with Chromium 108 compatible
 * rgb(...) / rgba(...) values.
 */
export function transpileCssForChromium108(css) {
  let replacedOklch = 0;

  const out = css.replace(
    /oklch\(\s*([0-9.]+%?)\s+([0-9.]+)\s+([0-9.]+|none)(?:\s*\/\s*([^)]+))?\s*\)/gi,
    (fullMatch, lRaw, cRaw, hRaw, alphaRaw) => {
      const L = lRaw.endsWith('%') ? Number(lRaw.slice(0, -1)) / 100 : Number(lRaw);
      const C = Number(cRaw);
      const H = hRaw.toLowerCase() === 'none' ? 0 : Number(hRaw);
      if (!Number.isFinite(L) || !Number.isFinite(C) || !Number.isFinite(H)) {
        return fullMatch;
      }
      const [r, g, b] = oklchToRgb(L, C, H);
      replacedOklch += 1;
      const alpha = parseAlpha(alphaRaw);
      if (alpha !== null && alpha < 1) {
        return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(4))})`;
      }
      return `rgb(${r}, ${g}, ${b})`;
    }
  );

  return {
    css: out,
    replacedOklch,
  };
}

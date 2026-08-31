// Hard clamps on effect parameters in generated pattern code.
//
// WHY THIS EXISTS: the genome's genes are all 0..1, but the musically usable
// range of each Strudel effect is much narrower. Asked to map `space` to
// reverb, a model will naturally emit `.room(0.95)` for space=0.95 — and that
// is a near-infinite tail that rings well past the 32-bar boundary, smearing
// into the following section so it sounds like the previous pattern never
// stopped. `grit=0.9` similarly produced `.distort(0.72).crush(6)`, which is
// simply unlistenable.
//
// The prompt now states these ranges (src/llm/prompt.js), but a prompt is a
// request, not a guarantee. This module is the enforcement: whatever the model
// emits, the values that reach the audio engine are inside sane bounds.
//
// This matters beyond taste. A section rendered as noise or smeared by a
// previous section's reverb tail gets skipped — and the GA records that as a
// strong downvote against the *genome*, when the real fault was the render.
// Technical failures masquerading as aesthetic judgments corrupt the only
// training signal the system has.

/**
 * min/max for each clamped effect. `crush` is inverted: LOWER bit depths are
 * harsher, so it takes a floor rather than a ceiling.
 */
export const EFFECT_LIMITS = {
  room:           { min: 0,  max: 0.35 },
  roomsize:       { min: 0,  max: 2 },
  delay:          { min: 0,  max: 0.25 },
  delayfeedback:  { min: 0,  max: 0.4 },
  delayfb:        { min: 0,  max: 0.4 },
  distort:        { min: 0,  max: 0.30 },
  shape:          { min: 0,  max: 0.4 },
  coarse:         { min: 1,  max: 4 },
  crush:          { min: 10, max: 16 },
};

const CALL_RE = new RegExp(
  `\\.(${Object.keys(EFFECT_LIMITS).join('|')})\\(\\s*(-?\\d*\\.?\\d+)\\s*\\)`,
  'g',
);

/**
 * Clamp every numeric effect argument in `code` to EFFECT_LIMITS.
 *
 * Only plain numeric literals are touched. A mini-notation argument such as
 * `.room("<0.1 0.3>")` does not match and is left alone — rewriting inside a
 * pattern string would risk changing its meaning.
 *
 * @param {string} code
 * @returns {{code: string, adjustments: Array<{effect:string, from:number, to:number}>}}
 */
export function sanitizePattern(code) {
  const adjustments = [];
  const out = code.replace(CALL_RE, (whole, effect, numText) => {
    const value = Number(numText);
    if (!Number.isFinite(value)) return whole;
    const { min, max } = EFFECT_LIMITS[effect];
    const clamped = Math.min(max, Math.max(min, value));
    if (clamped === value) return whole;
    adjustments.push({ effect, from: value, to: clamped });
    return `.${effect}(${clamped})`;
  });
  return { code: out, adjustments };
}

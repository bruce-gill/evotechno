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

// ---------------------------------------------------------------------------
// Note registers
// ---------------------------------------------------------------------------
//
// `note()` takes ABSOLUTE MIDI numbers, and 36 (C3) is the zero point for both kinds of sound:
// an oscillator sounds the number directly (midiToFreq: 36 -> 65.4 Hz), and a sample is
// repitched by `note - 36` semitones (superdough/util.mjs `getCommonSampleInfo`).
//
// So a line that looks like a perfectly reasonable minor tetrachord -- `note("0 3 5 7")` --
// puts an oscillator at 9.7/10.9/12.2 Hz, below the ~20 Hz floor of human hearing, and drops a
// sample by ~33 semitones into the same mud. Every pitched layer in this project was silent
// this way. It hid for as long as it did because `0` is FALSY: superdough's `note || 36`
// fallback sounds the root correctly while every other note in the line vanishes, so a
// completely broken melody presents as "thin mix", not as "no melody".
//
// The prompt and the cheat sheet now teach the registers below, but -- exactly as with the
// effect limits above -- a prompt is a request, not a guarantee. `transposeIntoRegister` is the
// enforcement, and it matters for the same reason: a section whose lead is inaudible gets
// skipped, and the GA records that as a downvote against the GENOME when the fault was the
// render. That corrupts the only training signal the system has.

/** MIDI number that `note()` treats as neutral, for oscillators and samples alike. */
export const NOTE_ZERO_POINT = 36;

/** Lowest MIDI number that is reliably audible as a pitch (~32.7 Hz at 24). */
export const MIN_AUDIBLE_MIDI = 24;

/** Register roots by layer role. Used by the fallback templates and the prompt's examples. */
export const NOTE_REGISTERS = {
  bass:   { root: 36, min: 28, max: 52 },  // C3
  chord:  { root: 48, min: 40, max: 67 },  // C4
  melody: { root: 72, min: 60, max: 88 },  // C6 -- above the chord layer, so the hook is not masked
};

/** Matches a `note("...")` / `note('...')` call and captures its mini-notation body. */
const NOTE_CALL_RE = /\bnote\(\s*(["'])([^"']*)\1\s*\)/g;

/** A bare integer in mini-notation: not part of a note name (c4), not a `*2` / `/2` operator. */
const BARE_NUMBER_RE = /(^|[\s,\[<])(\d{1,3})(?=$|[\s,\]>])/g;

/**
 * Rescue `note("...")` calls whose numbers are so low they are inaudible, by transposing the
 * WHOLE line up in whole octaves.
 *
 * Whole octaves, applied uniformly to every number in one `note()` body, is the only safe
 * correction: it preserves pitch class and every interval, so a rescued line is the same music
 * moved up, never a different chord. Correcting notes individually would destroy the intervals
 * -- and would be actively wrong for the common `note("0 3 5 7")` shape, where `0` already
 * sounds at NOTE_ZERO_POINT via superdough's falsy fallback while `3` sounds at 9.7 Hz.
 *
 * Deliberately a rescue, not a re-voicing. It fires only when a line is genuinely inaudible
 * (minimum below MIN_AUDIBLE_MIDI), and then lifts it just to NOTE_ZERO_POINT -- it does not
 * try to place a layer in its ideal register, because the text alone cannot reliably say
 * whether a given `note()` is the bass, the chords, or the lead. Getting layers into the right
 * register is the prompt's job (see the cheat sheet); this only guarantees audibility.
 *
 * Note names (`c4`), rests (`~`), and the `*2` / `/2` operators are left alone.
 *
 * @param {string} code
 * @returns {{code: string, adjustments: Array<{from:number, to:number, shift:number}>}}
 */
export function transposeIntoRegister(code) {
  const adjustments = [];
  const out = code.replace(NOTE_CALL_RE, (whole, quote, body) => {
    const numbers = [...body.matchAll(BARE_NUMBER_RE)].map((m) => Number(m[2]));
    if (numbers.length === 0) return whole;

    const lowest = Math.min(...numbers);
    if (lowest >= MIN_AUDIBLE_MIDI) return whole;

    let shift = 0;
    while (lowest + shift < NOTE_ZERO_POINT) shift += 12;

    const fixed = body.replace(BARE_NUMBER_RE, (m, lead, numText) => {
      const from = Number(numText);
      const to = from + shift;
      adjustments.push({ from, to, shift });
      return `${lead}${to}`;
    });
    return `note(${quote}${fixed}${quote})`;
  });
  return { code: out, adjustments };
}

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
  // Register guard first, so effect clamping sees the final note text. The two passes are
  // independent (one rewrites `note("...")` bodies, the other `.effect(number)` arguments).
  const { code: registered, adjustments: noteAdjustments } = transposeIntoRegister(code);
  const out = registered.replace(CALL_RE, (whole, effect, numText) => {
    const value = Number(numText);
    if (!Number.isFinite(value)) return whole;
    const { min, max } = EFFECT_LIMITS[effect];
    const clamped = Math.min(max, Math.max(min, value));
    if (clamped === value) return whole;
    adjustments.push({ effect, from: value, to: clamped });
    return `.${effect}(${clamped})`;
  });
  return { code: out, adjustments, noteAdjustments };
}

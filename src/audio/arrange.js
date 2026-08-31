// Section-level arrangement: WHERE a layer sits in the 32 bars, as opposed to what it plays.
//
// Two separate jobs live here, both pure string transforms over pattern code.
//
// ---------------------------------------------------------------------------
// 1. Phase (`withSectionPhase`) -- groundwork, and a bug fix in its own right
// ---------------------------------------------------------------------------
//
// Strudel indexes every cycle-varying construct by ABSOLUTE cycle number. A section swaps in at
// whatever integer cycle the scheduler happens to be at (audioEngine.js `runAtNextBarBoundary`
// targets `Math.ceil(now)`), so a 4-chord progression written `<[a] [b] [c] [d]>` does NOT start
// on [a] -- it starts on whichever chord `startCycle % 4` lands on. Sections are 32 bars and
// 32 % 4 == 0, so it is at least consistent between sections; it is consistently the WRONG
// chord, and it drifts the moment a render misses its deadline (sectionLoop.js retries a bar
// later, making that section 33 bars) or a bpm ramp shifts the timing.
//
// `.late(startCycle)` maps the pattern's own cycle 0 onto the cycle the section actually starts
// at, so section-relative time is what the code means. Applied at PLAYBACK only: the canonical
// code stored in the DB and the memo cache stays section-relative, which is what makes it
// reusable across sections that start at different cycles.
//
// ---------------------------------------------------------------------------
// 2. Melody arrangement (`arrangeSection`)
// ---------------------------------------------------------------------------
//
// A 32-bar section that is identical from bar 1 to bar 32 does not sound like this genre no
// matter how good its sounds are. The cheapest real arrangement device, and the most recognisable
// one, is the lead entering after the groove is established and dropping out before the
// transition. Because the two-call design already hands us the melody as its OWN string, that
// costs no parsing at all.
//
// The envelope MULTIPLIES rather than sets: `.gain(0.5).gain(2)` yields 2 in Strudel (a plain
// override, which would throw away the model's mix decisions), whereas `.gain(0.5).mul(gain(2))`
// yields 1. So `.mul(gain(...))` is the only correct composition operator here -- the model still
// owns the balance between layers, and this only says when the layer is present.

/**
 * Bar counts for the three phases of the melody envelope, for a section of `barCount` bars.
 * Intro is a quarter of the section, outro an eighth, the hook holds the rest.
 */
export function melodyPhases(barCount = 32) {
  const bars = Math.max(4, Math.floor(barCount));
  const intro = Math.max(1, Math.round(bars / 4)); // groove established before the hook arrives
  const outro = Math.max(1, Math.round(bars / 8)); // hook clears out before the next section
  const hold = bars - intro - outro;
  // Degenerate only for very short sections; give the hook whatever is left.
  return hold < 1 ? { intro: 1, hold: bars - 2, outro: 1 } : { intro, hold, outro };
}

/**
 * The melody's gain envelope as mini-notation: one value per bar via `<...>` with `!` replication.
 * For the default 32 bars this is `<0!8 1!20 0!4>` -- silent for 8, present for 20, silent for 4.
 */
export function melodyEnvelope(barCount = 32) {
  const { intro, hold, outro } = melodyPhases(barCount);
  return `<0!${intro} 1!${hold} 0!${outro}>`;
}

/**
 * Combine the FOUNDATION and MELODY calls' outputs into the one pattern that plays, applying the
 * melody's section envelope on the way.
 *
 * @param {string} foundationCode
 * @param {string} melodyCode
 * @param {{barCount?: number}} [opts]
 * @returns {string}
 */
export function arrangeSection(foundationCode, melodyCode, { barCount = 32 } = {}) {
  // Parenthesised so `.mul(...)` applies to the whole melody expression, not just its last call.
  const melody = `(${melodyCode}).mul(gain("${melodyEnvelope(barCount)}"))`;
  return `stack(\n  ${foundationCode},\n  ${melody}\n)`;
}

/**
 * Shift `code` so its cycle 0 is the cycle the section actually starts at. See the note above:
 * without this, every cycle-indexed construct in the pattern -- the chord progression, any
 * `<...>` alternation, the melody envelope -- starts at an arbitrary point in its own period.
 *
 * @param {string} code - section-relative pattern code (the canonical, stored form)
 * @param {number} startCycle - integer cycle the section begins at
 * @returns {string}
 */
export function withSectionPhase(code, startCycle) {
  if (!Number.isFinite(startCycle)) return code;
  const cycle = Math.round(startCycle);
  if (cycle === 0) return code;
  return `(${code}).late(${cycle})`;
}

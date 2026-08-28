// The two hardcoded, deliberately contrasting patterns used by the Phase 0
// spike: different bpm, different drum bank, different feel. Pattern B also
// deliberately uses a different `bank()` sample set than Pattern A so the
// swap is unmistakable on top of the tempo change.
//
// Tempo convention: 1 Strudel cycle = 1 bar = 4 beats, so
//   cps (cycles/sec) = bpm / 60 / 4 = bpm / 240
// This matches the common Strudel community convention of calling
// `setcpm(bpm / 4)` (cycles-per-minute = bpm / 4), just expressed as cps.
// Tempo is driven purely by the scheduler's global cps (see audioEngine.js),
// not baked into the pattern code, so it can be ramped independently of
// which pattern is currently playing.

export function bpmToCps(bpm) {
  return bpm / 240;
}

// NOTE (Phase 0 fix): these originally used .bank("RolandTR909"/"RolandTR808").
// That naming belongs to the tidal-drum-machines pack, NOT to dirt-samples
// which is what audioEngine.js loads. superdough resolves bank+"_"+s, so every
// event asked for "RolandTR909_bd", which is not registered -> silence, with no
// error thrown. dirt-samples DOES ship 808/909 material, just flat-named
// ("909", "808bd", "808hc", ...) rather than bank-prefixed. Verified against
// the live registry: see the [diag] output from diagnoseSounds().
export const PATTERN_A = {
  label: 'A — 120bpm, 909 kick, syncopated',
  bpm: 120,
  code: `stack(
  s("909 ~ ~ 909 ~ ~ 909 ~"),
  s("~ ~ sd ~ ~ ~ sd ~"),
  s("hh*8").gain(0.4)
)`,
};

export const PATTERN_B = {
  label: 'B — 145bpm, 808 kick, four-on-floor',
  bpm: 145,
  code: `stack(
  s("808bd*4"),
  s("~ cp ~ cp").room(0.3),
  s("808hc*16").gain(0.35)
)`,
};

// A deliberately broken pattern string for Phase 0 question (4): unbalanced
// mini-notation brackets. This is valid JS syntax (the `s(...)` call itself
// parses fine) but invalid mini-notation grammar, so it throws inside the
// mini-notation parser at evaluate() time, not at parse-the-JS time.
export const MALFORMED_MININOTATION = 's("bd [sn hh")';

// A deliberately broken pattern string that is not even valid JavaScript.
export const MALFORMED_JS_SYNTAX = 's("bd sn"';

// Valid JS, valid mini-notation, but produces zero onsets -- the "throws OR
// zero events" other half of the rejection rule.
export const EMPTY_PATTERN = 's("~ ~ ~ ~")';

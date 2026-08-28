// Resolve the sample names a pattern actually references against the loaded
// sound registry.
//
// WHY THIS EXISTS (found the hard way in Phase 0): superdough resolves a
// sound as `(value.bank ? value.bank + "_" : "") + value.s`
// (@strudel/webaudio/dist/index.mjs:23). A pattern can be perfectly valid
// JavaScript, parse as valid mini-notation, and produce a full set of haps
// from queryArc -- while every one of those haps names a sample that is not
// registered. The result is total silence with NO thrown error anywhere.
//
// That matters well beyond the spike. PLAN.md section 5 specifies validation as
// "evaluate + queryArc; throws OR zero events => reject". That gate CANNOT
// catch this class of failure: the events exist, they just point at nothing.
// Since Haiku will be inventing sample and bank names every section, an
// unresolvable name would render as a silent section, get skipped, and record
// a strong downvote against a genome whose actual problem was a typo -- a
// technical failure masquerading as an aesthetic judgment, corrupting the only
// training signal the GA has.
//
// This module is deliberately SEPARATE from validate.js. validate.js must stay
// free of any @strudel/webaudio import so it can run headless in Node (Phase 0
// question 3). Sound resolution inherently needs the audio-side registry, so it
// lives here and runs browser-side only.

import { getSound } from '@strudel/webaudio';

/** Collect the fully-qualified sound names a pattern will request. */
export function extractSoundNames(pattern, { cycles = 4 } = {}) {
  const names = new Set();
  for (const hap of pattern.queryArc(0, cycles)) {
    const v = hap?.value;
    if (!v || typeof v.s !== 'string') continue;
    names.add((v.bank ? `${v.bank}_` : '') + v.s);
  }
  return [...names];
}

/** Split the names a pattern requests into resolvable and missing. */
export function checkSoundNames(names) {
  const missing = [];
  const found = [];
  for (const n of names) {
    let ok = false;
    try { ok = Boolean(getSound(n)); } catch { ok = false; }
    (ok ? found : missing).push(n);
  }
  return { found, missing, ok: missing.length === 0 };
}

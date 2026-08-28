// Phase 0, question (3) and (4):
//   (3) Can a pattern be evaluated and queryArc'd for validation WITHOUT
//       routing it to audio output?
//   (4) Does a deliberately malformed pattern string get caught cleanly,
//       without killing the audio context or requiring a page reload?
//
// This is the exact validation strategy PLAN.md settles on (section 0,
// "Decisions made by Opus without asking"): "Validation = evaluate the
// pattern, then queryArc a few cycles. Throws or zero events => reject."
//
// Two things had to be verified against the actual installed package rather
// than assumed (see PHASE0-FINDINGS.md for the source line references):
//   - `evaluate(code)` (from @strudel/core) is async and wraps the code in
//     an `(async () => { ... })()` IIFE before compiling it with the
//     `Function` constructor. That means BOTH a plain JS syntax error (e.g.
//     unbalanced parens) and a mini-notation grammar error (e.g. unbalanced
//     `[` inside a mini-notation string, which throws synchronously inside
//     that IIFE when the string is parsed) surface as a REJECTED PROMISE,
//     not a synchronous throw and not an uncaught exception. A plain
//     try/catch around `await evaluate(code)` catches both.
//   - `Pattern.queryArc()` already has an internal try/catch that logs and
//     swallows query-time errors, returning `[]` instead of throwing. So a
//     pattern that evaluates fine but blows up when queried won't throw at
//     the queryArc call site either -- it'll just silently produce zero
//     events. This is exactly why the plan's rejection rule is "throws OR
//     zero events", not just "throws": zero events is the more common
//     failure signal in practice, and validatePattern() below checks for it
//     explicitly rather than relying on an exception.
//
// Nothing here imports @strudel/webaudio, touches an AudioContext, or
// schedules any sound. That absence is the point: this whole module can run
// in Node under Vitest, proving (3) directly.

import { evaluate } from '@strudel/core';
import { setupStrudelCore } from './strudelSetup.js';

/**
 * Evaluate Strudel pattern-code (a JS string, as returned by the LLM) and
 * query it for a few cycles, entirely without audio.
 *
 * @param {string} code
 * @param {{cycles?: number}} [opts]
 * @returns {Promise<
 *   | { ok: true, hapCount: number, pattern: import('@strudel/core').Pattern }
 *   | { ok: false, reason: 'evaluate-threw' | 'not-a-pattern' | 'queryarc-threw' | 'zero-events', error?: Error }
 * >}
 */
export async function validatePattern(code, { cycles = 4 } = {}) {
  await setupStrudelCore();

  let evalResult;
  try {
    evalResult = await evaluate(code);
  } catch (error) {
    return { ok: false, reason: 'evaluate-threw', error };
  }

  const pattern = evalResult?.pattern;
  if (!pattern || typeof pattern.queryArc !== 'function') {
    return { ok: false, reason: 'not-a-pattern' };
  }

  let haps;
  try {
    haps = pattern.queryArc(0, cycles);
  } catch (error) {
    // Belt-and-braces: queryArc is documented (see comment above) to
    // swallow its own errors and return [], but a future Strudel version
    // could change that, so we still guard the call site.
    return { ok: false, reason: 'queryarc-threw', error };
  }

  const onsets = haps.filter((hap) => hap.hasOnset());
  if (onsets.length === 0) {
    return { ok: false, reason: 'zero-events' };
  }

  return { ok: true, hapCount: onsets.length, pattern };
}

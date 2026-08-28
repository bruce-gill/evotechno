import { describe, it, expect } from 'vitest';
import { validatePattern } from '../src/validate.js';
import {
  PATTERN_A,
  PATTERN_B,
  MALFORMED_MININOTATION,
  MALFORMED_JS_SYNTAX,
  EMPTY_PATTERN,
} from '../src/patterns.js';

// Phase 0 question (3): can a pattern be evaluated and queryArc'd for
// validation WITHOUT routing it to audio output?
//
// Note what's absent: no import of @strudel/webaudio anywhere in this file
// or in src/validate.js / src/strudelSetup.js, no AudioContext, no
// scheduler. These tests run under Vitest's plain Node environment (see
// vite.config.js -- `test.environment: 'node'`), which would be impossible
// if evaluate()/queryArc() required real audio machinery.
describe('question 3: silent evaluate + queryArc validation', () => {
  it('validates the two hardcoded playback patterns with real onsets', async () => {
    const resultA = await validatePattern(PATTERN_A.code);
    expect(resultA.ok).toBe(true);
    expect(resultA.hapCount).toBeGreaterThan(0);

    const resultB = await validatePattern(PATTERN_B.code);
    expect(resultB.ok).toBe(true);
    expect(resultB.hapCount).toBeGreaterThan(0);
  });

  it('returns a real Pattern instance with a working queryArc method', async () => {
    const result = await validatePattern(PATTERN_A.code);
    expect(result.ok).toBe(true);
    expect(result.pattern._Pattern).toBe(true);
    expect(typeof result.pattern.queryArc).toBe('function');
  });

  it('counts more onsets over more cycles for a per-cycle-repeating pattern', async () => {
    const twoCycles = await validatePattern(PATTERN_A.code, { cycles: 2 });
    const fourCycles = await validatePattern(PATTERN_A.code, { cycles: 4 });
    expect(twoCycles.ok).toBe(true);
    expect(fourCycles.ok).toBe(true);
    expect(fourCycles.hapCount).toBe(twoCycles.hapCount * 2);
  });

  it('rejects a syntactically valid pattern that produces zero events (all rests)', async () => {
    const result = await validatePattern(EMPTY_PATTERN);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('zero-events');
  });
});

// Phase 0 question (4): does a deliberately malformed pattern string get
// caught cleanly, without killing the audio context or requiring a page
// reload?
//
// These tests can't demonstrate "doesn't kill the audio context" directly
// (there is no audio context in this file at all -- that's the point of
// running validation through this module rather than the live repl). What
// they demonstrate is the half of (4) an agent actually can check: a
// malformed string produces a clean rejection object, not an uncaught
// exception or a hung promise, for both classes of malformed input.
describe('question 4: malformed pattern strings are caught cleanly', () => {
  it('rejects invalid mini-notation grammar (unbalanced brackets) without throwing', async () => {
    await expect(validatePattern(MALFORMED_MININOTATION)).resolves.toMatchObject({
      ok: false,
      reason: 'evaluate-threw',
    });
  });

  it('rejects invalid JS syntax without throwing', async () => {
    await expect(validatePattern(MALFORMED_JS_SYNTAX)).resolves.toMatchObject({
      ok: false,
      reason: 'evaluate-threw',
    });
  });

  it('captures the underlying error object for logging/debugging', async () => {
    const result = await validatePattern(MALFORMED_MININOTATION);
    expect(result.ok).toBe(false);
    expect(result.error).toBeInstanceOf(Error);
  });

  it('leaves the module reusable afterwards: a bad call does not poison later valid calls', async () => {
    const bad = await validatePattern(MALFORMED_JS_SYNTAX);
    expect(bad.ok).toBe(false);

    // If evaluate() left any global state corrupted (e.g. a half-registered
    // scope, a thrown-and-uncaught rejection that crashed the process),
    // this call would fail or the process would have already exited.
    const good = await validatePattern(PATTERN_A.code);
    expect(good.ok).toBe(true);
  });

  it('running many malformed calls back-to-back never throws out of validatePattern', async () => {
    const inputs = [
      MALFORMED_JS_SYNTAX,
      MALFORMED_MININOTATION,
      's(',
      's("[[[")',
      'this is not js at all !!!',
      '',
    ];
    for (const code of inputs) {
      // The assertion IS that this doesn't throw / doesn't reject the test.
      const result = await validatePattern(code);
      expect(result.ok).toBe(false);
    }
  });
});

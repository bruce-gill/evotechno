import { describe, it, expect, beforeAll } from 'vitest';
import { validatePattern } from '../src/validate.js';
import { extractSoundNames, checkSoundNames } from '../src/soundCheck.js';
import { renderFallback } from '../src/audio/fallback.js';
import { SEED_GENOMES } from '../src/genome/seeds.js';
import { hashGenome } from '../src/genome/schema.js';
import { renderSection, stripMarkdownFences, estimateCost } from '../server/anthropic.js';
import { registerVendoredSamplesHermetically } from './helpers/hermeticSamples.js';
import { arrangeSection } from '../src/audio/arrange.js';

const SYSTEM_PREFIX = 'a stable cached system prefix, unchanged across every call in these tests';

// FOUNDATION and MELODY are now two separate calls (see server/anthropic.js's renderSection and
// src/llm/prompt.js's file header for why: a single call asked to produce an entire section
// reliably produced mush with no discernible beat). Every callModel stub in this file must
// distinguish the two roles, since renderSection always issues the FOUNDATION call first and
// (on success) the MELODY call second, with the SAME systemPrefix both times.
const GOOD_FOUNDATION_CODE = 'stack(s("bd*4"), s("~ cp ~ cp"))';
// Written in a real register (MIDI 36 = C3): `note()` is absolute MIDI, and bare small
// numbers are inaudible — sanitizePattern's register guard would rescue them, which would
// make these ladder assertions about the guard rather than about the retry ladder.
// A valid four-bar phrase: each bracketed bar is 8 steps on the 8th grid with at least two
// rests, which is what the stage-3 melody checks now require (test/structure.test.js).
const GOOD_MELODY_CODE =
  'note("<[72 ~ 75 79 ~ 82 79 ~] [77 ~ 75 72 ~ 70 ~ ~] [75 ~ 79 82 ~ 84 ~ ~] [77 ~ 75 72 ~ ~ ~ ~]>").sound("arpy")';
// Expressed through arrangeSection rather than hardcoded, so these stay assertions about the
// retry ladder's combination step and do not have to be rewritten whenever the melody's
// section envelope changes (test/arrange.test.js is what pins the envelope itself).
const GOOD_COMBINED_CODE = arrangeSection(GOOD_FOUNDATION_CODE, GOOD_MELODY_CODE, {
  barCount: 32,
});
const BROKEN_SYNTAX_CODE = 's("bd sn"'; // unbalanced paren -- fails stage 1
const NONEXISTENT_SAMPLE_CODE = 's("bd").bank("RolandTR909")'; // passes stage 1, fails stage 2
const NONEXISTENT_SAMPLE_MELODY = 'note("36 39 41").sound("bd").bank("RolandTR909")'; // fails stage 2

// No network fetch: see test/helpers/hermeticSamples.js.
beforeAll(() => {
  registerVendoredSamplesHermetically();
});

function usageStub(overrides = {}) {
  return {
    input_tokens: 10,
    output_tokens: 10,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    ...overrides,
  };
}

function isFoundationRequest(userMessage) {
  return userMessage.includes('Your task: FOUNDATION');
}

/**
 * Build a callModel test double that hands out a per-role sequence of canned responses. Each of
 * `foundationResponses` / `melodyResponses` is consumed in order as that role is called again
 * (retries included); the last entry repeats once the sequence is exhausted. Also tracks total
 * call count and every userMessage seen, both overall and per role, for assertions.
 */
function makeCallModel({ foundationResponses, melodyResponses }) {
  const state = { total: 0, userMessages: [], foundationMessages: [], melodyMessages: [], foundationCalls: 0, melodyCalls: 0 };
  const callModel = async ({ systemPrefix, userMessage }) => {
    state.total += 1;
    state.userMessages.push(userMessage);
    if (isFoundationRequest(userMessage)) {
      state.foundationMessages.push(userMessage);
      const i = Math.min(state.foundationCalls, foundationResponses.length - 1);
      state.foundationCalls += 1;
      return { systemPrefix, ...foundationResponses[i] };
    }
    state.melodyMessages.push(userMessage);
    const i = Math.min(state.melodyCalls, melodyResponses.length - 1);
    state.melodyCalls += 1;
    return { systemPrefix, ...melodyResponses[i] };
  };
  return { callModel, state };
}

describe('stripMarkdownFences', () => {
  it('strips a ```js fenced block', () => {
    expect(stripMarkdownFences('```js\ns("bd sn")\n```')).toBe('s("bd sn")');
  });
  it('strips a bare ``` fenced block', () => {
    expect(stripMarkdownFences('```\ns("bd sn")\n```')).toBe('s("bd sn")');
  });
  it('leaves unfenced code untouched (aside from trimming)', () => {
    expect(stripMarkdownFences('  s("bd sn")  ')).toBe('s("bd sn")');
  });
  it('handles non-string input defensively', () => {
    expect(stripMarkdownFences(undefined)).toBe('');
    expect(stripMarkdownFences(null)).toBe('');
  });
});

describe('renderSection: happy path (two calls, both succeed first try)', () => {
  it('returns source "llm", combined foundation+melody code, exactly two calls, no retry', async () => {
    const { callModel, state } = makeCallModel({
      foundationResponses: [{ text: GOOD_FOUNDATION_CODE, usage: usageStub() }],
      melodyResponses: [{ text: GOOD_MELODY_CODE, usage: usageStub() }],
    });
    const result = await renderSection({
      genome: SEED_GENOMES[0],
      systemPrefix: SYSTEM_PREFIX,
      callModel,
    });
    expect(result.source).toBe('llm');
    expect(result.retried).toBe(false);
    expect(result.melodyDropped).toBe(false);
    expect(result.code).toBe(GOOD_COMBINED_CODE);
    expect(state.total).toBe(2); // exactly one FOUNDATION call, one MELODY call
    expect(state.foundationCalls).toBe(1);
    expect(state.melodyCalls).toBe(1);
    expect(result.attempts).toHaveLength(2);
    expect(result.attempts.map((a) => a.call)).toEqual(['foundation', 'melody']);
  });

  it('calls callModel with the SAME systemPrefix bytes on BOTH calls (prerequisite for caching)', async () => {
    const seenPrefixes = [];
    const callModel = async ({ systemPrefix, userMessage }) => {
      seenPrefixes.push(systemPrefix);
      return isFoundationRequest(userMessage)
        ? { text: GOOD_FOUNDATION_CODE, usage: usageStub() }
        : { text: GOOD_MELODY_CODE, usage: usageStub() };
    };
    await renderSection({ genome: SEED_GENOMES[0], systemPrefix: SYSTEM_PREFIX, callModel });
    expect(seenPrefixes).toHaveLength(2);
    expect(seenPrefixes.every((p) => p === SYSTEM_PREFIX)).toBe(true);
  });

  it('the MELODY call is given the FOUNDATION call\'s code and chord tones as context', async () => {
    const melodyUserMessages = [];
    const callModel = async ({ userMessage }) => {
      if (isFoundationRequest(userMessage)) return { text: GOOD_FOUNDATION_CODE, usage: usageStub() };
      melodyUserMessages.push(userMessage);
      return { text: GOOD_MELODY_CODE, usage: usageStub() };
    };
    await renderSection({ genome: SEED_GENOMES[0], systemPrefix: SYSTEM_PREFIX, callModel });
    expect(melodyUserMessages).toHaveLength(1);
    expect(melodyUserMessages[0]).toContain(GOOD_FOUNDATION_CODE);
    expect(melodyUserMessages[0]).toContain('Your task: MELODY');
  });
});

describe('renderSection: FOUNDATION stage-1 failure triggers exactly one retry, then fallback (MELODY never attempted)', () => {
  it('a syntactically broken FOUNDATION response on both attempts falls back deterministically', async () => {
    const { callModel, state } = makeCallModel({
      foundationResponses: [{ text: BROKEN_SYNTAX_CODE, usage: usageStub() }],
      melodyResponses: [{ text: GOOD_MELODY_CODE, usage: usageStub() }],
    });
    const genome = SEED_GENOMES[2]; // psy
    const result = await renderSection({ genome, systemPrefix: SYSTEM_PREFIX, callModel });

    expect(state.foundationCalls).toBe(2); // initial + exactly one retry, never more
    expect(state.melodyCalls).toBe(0); // MELODY is never attempted once FOUNDATION fails outright
    expect(result.retried).toBe(true);
    expect(result.source).toBe('fallback');
    expect(result.melodyDropped).toBe(false);
    expect(result.code).toBe(renderFallback(genome));
  });

  it('recovers on the retry when the second FOUNDATION response validates, then MELODY proceeds normally', async () => {
    const { callModel, state } = makeCallModel({
      foundationResponses: [
        { text: BROKEN_SYNTAX_CODE, usage: usageStub() },
        { text: GOOD_FOUNDATION_CODE, usage: usageStub() },
      ],
      melodyResponses: [{ text: GOOD_MELODY_CODE, usage: usageStub() }],
    });
    const result = await renderSection({ genome: SEED_GENOMES[0], systemPrefix: SYSTEM_PREFIX, callModel });
    expect(state.foundationCalls).toBe(2);
    expect(state.melodyCalls).toBe(1);
    expect(result.source).toBe('llm');
    expect(result.retried).toBe(true);
    expect(result.code).toBe(GOOD_COMBINED_CODE);
  });

  it('the retry prompt names the stage-1 failure reason', async () => {
    const { callModel, state } = makeCallModel({
      foundationResponses: [
        { text: BROKEN_SYNTAX_CODE, usage: usageStub() },
        { text: GOOD_FOUNDATION_CODE, usage: usageStub() },
      ],
      melodyResponses: [{ text: GOOD_MELODY_CODE, usage: usageStub() }],
    });
    await renderSection({ genome: SEED_GENOMES[0], systemPrefix: SYSTEM_PREFIX, callModel });
    expect(state.foundationMessages).toHaveLength(2);
    expect(state.foundationMessages[0]).not.toContain('failed validation');
    expect(state.foundationMessages[1]).toContain('failed validation');
  });

  it('falls back to memoised code for this genome hash when present, in preference to the style template', async () => {
    const genome = SEED_GENOMES[3];
    const memoCode = 's("bd*4")'; // arbitrary stand-in for "previously good code"
    const { callModel } = makeCallModel({
      foundationResponses: [{ text: BROKEN_SYNTAX_CODE, usage: usageStub() }],
      melodyResponses: [{ text: GOOD_MELODY_CODE, usage: usageStub() }],
    });
    const result = await renderSection({
      genome,
      systemPrefix: SYSTEM_PREFIX,
      callModel,
      memoLookup: (hash) => (hash === hashGenome(genome) ? memoCode : null),
    });
    expect(result.source).toBe('cache');
    expect(result.code).toBe(memoCode);
  });
});

describe('renderSection: MELODY stage-1/stage-2 failure ships the FOUNDATION alone (never drops the whole section)', () => {
  it('a syntactically broken MELODY response on both attempts ships the (already-valid) foundation, source "llm"', async () => {
    const { callModel, state } = makeCallModel({
      foundationResponses: [{ text: GOOD_FOUNDATION_CODE, usage: usageStub() }],
      melodyResponses: [{ text: BROKEN_SYNTAX_CODE, usage: usageStub() }],
    });
    const result = await renderSection({ genome: SEED_GENOMES[1], systemPrefix: SYSTEM_PREFIX, callModel });

    expect(state.foundationCalls).toBe(1);
    expect(state.melodyCalls).toBe(2); // initial + exactly one retry
    expect(result.source).toBe('llm'); // NOT 'fallback' -- the foundation is genuinely valid LLM output
    expect(result.melodyDropped).toBe(true);
    expect(result.retried).toBe(true);
    expect(result.code).toBe(GOOD_FOUNDATION_CODE);
  });

  it('a nonexistent-sample MELODY response is rejected, the retry names it, and recovery succeeds', async () => {
    const { callModel, state } = makeCallModel({
      foundationResponses: [{ text: GOOD_FOUNDATION_CODE, usage: usageStub() }],
      melodyResponses: [
        { text: NONEXISTENT_SAMPLE_MELODY, usage: usageStub() },
        { text: GOOD_MELODY_CODE, usage: usageStub() },
      ],
    });
    const result = await renderSection({ genome: SEED_GENOMES[0], systemPrefix: SYSTEM_PREFIX, callModel });

    expect(state.melodyCalls).toBe(2);
    expect(result.source).toBe('llm');
    expect(result.melodyDropped).toBe(false);
    expect(result.retried).toBe(true);
    expect(result.code).toBe(GOOD_COMBINED_CODE);
    // PLAN.md §5: "The retry prompt names the offending sample(s) when stage 2 is what failed."
    expect(state.melodyMessages[1]).toContain('RolandTR909_bd');
  });

  it('ships the foundation alone when the nonexistent-sample MELODY failure persists through the retry', async () => {
    const { callModel } = makeCallModel({
      foundationResponses: [{ text: GOOD_FOUNDATION_CODE, usage: usageStub() }],
      melodyResponses: [{ text: NONEXISTENT_SAMPLE_MELODY, usage: usageStub() }],
    });
    const result = await renderSection({ genome: SEED_GENOMES[4], systemPrefix: SYSTEM_PREFIX, callModel });
    expect(result.source).toBe('llm');
    expect(result.melodyDropped).toBe(true);
    expect(result.code).toBe(GOOD_FOUNDATION_CODE);
    expect(result.lastFailure).toEqual({ stage: 'stage2', missing: ['RolandTR909_bd'] });
  });
});

describe('renderSection: FOUNDATION stage-2 failure (unresolvable sample name) falls back, MELODY never attempted', () => {
  it('falls back when the nonexistent-sample FOUNDATION failure persists through the retry', async () => {
    const { callModel, state } = makeCallModel({
      foundationResponses: [{ text: NONEXISTENT_SAMPLE_CODE, usage: usageStub() }],
      melodyResponses: [{ text: GOOD_MELODY_CODE, usage: usageStub() }],
    });
    const genome = SEED_GENOMES[5];
    const result = await renderSection({ genome, systemPrefix: SYSTEM_PREFIX, callModel });
    expect(state.melodyCalls).toBe(0);
    expect(result.source).toBe('fallback');
    expect(result.code).toBe(renderFallback(genome));
    expect(result.lastFailure).toEqual({ stage: 'stage2', missing: ['RolandTR909_bd'] });
  });
});

// PLAN.md Phase 2 acceptance, verbatim: "A pattern referencing a nonexistent sample (e.g.
// s("bd").bank("RolandTR909") under dirt-samples) is REJECTED by stage 2, and is confirmed to
// pass stage 1 -- assert both in the same test, so the gap §1.2 describes is pinned down by a
// regression test rather than a comment."
describe('regression: the sample-naming trap (PLAN.md §1.2)', () => {
  it('s("bd").bank("RolandTR909") passes stage 1 but is rejected by stage 2', async () => {
    const stage1 = await validatePattern(NONEXISTENT_SAMPLE_CODE);
    expect(stage1.ok).toBe(true);
    expect(stage1.hapCount).toBeGreaterThan(0);

    const names = extractSoundNames(stage1.pattern);
    expect(names).toContain('RolandTR909_bd');

    const stage2 = checkSoundNames(names);
    expect(stage2.ok).toBe(false);
    expect(stage2.missing).toContain('RolandTR909_bd');
  });
});

describe('estimateCost', () => {
  it('a first call (cache write, no cache read) lands within ~2x of the ~$0.004/call target', () => {
    // Representative token counts for this prompt shape: ~2000-token cached prefix (written to
    // cache on the first call of a run), a few hundred volatile input tokens, a few hundred
    // output tokens for a short pattern.
    const usage = usageStub({
      input_tokens: 300,
      output_tokens: 300,
      cache_creation_input_tokens: 2000,
      cache_read_input_tokens: 0,
    });
    const cost = estimateCost(usage);
    expect(cost).toBeGreaterThan(0.004 / 2);
    expect(cost).toBeLessThan(0.004 * 2);
  });

  it('a subsequent call (cache read) is cheaper than the first, and still within ~2x', () => {
    const usage = usageStub({
      input_tokens: 300,
      output_tokens: 300,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 2000,
    });
    const cost = estimateCost(usage);
    expect(cost).toBeGreaterThanOrEqual(0.004 / 2);
    expect(cost).toBeLessThan(0.004 * 2);
  });

  it('is a pure, deterministic function of its usage input', () => {
    const usage = usageStub({ input_tokens: 123, output_tokens: 45 });
    expect(estimateCost(usage)).toBe(estimateCost(usage));
  });

  // Two-call architecture: a section's real cost is the SUM of both calls' usage. Call A pays a
  // cache write (or read, on a warm server) for the prefix; call B, with the byte-identical
  // prefix, should be a cache READ -- much cheaper per prefix-token than call A's write. This
  // does not re-verify the live cache (that's test/liveCache.test.js, opt-in/billed); it pins
  // down that the cost METER correctly reflects two summed calls rather than silently only
  // accounting for one.
  it('summing two calls (foundation cache-write + melody cache-read) reflects the two-call section cost', () => {
    const foundationUsage = usageStub({
      input_tokens: 200,
      output_tokens: 300,
      cache_creation_input_tokens: 5000,
      cache_read_input_tokens: 0,
    });
    const melodyUsage = usageStub({
      input_tokens: 300,
      output_tokens: 150,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 5000,
    });
    const sectionCost = estimateCost(foundationUsage) + estimateCost(melodyUsage);
    // Sanity bounds: definitely more than a single ~$0.004 call, definitely not absurd (< 5c).
    expect(sectionCost).toBeGreaterThan(0.004);
    expect(sectionCost).toBeLessThan(0.05);
    // The melody call (cache read) should cost meaningfully less than the foundation call (cache
    // write) despite similar token counts, since cache reads are ~0.1x and writes ~1.25x input price.
    expect(estimateCost(melodyUsage)).toBeLessThan(estimateCost(foundationUsage));
  });
});

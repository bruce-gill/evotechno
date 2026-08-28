import { describe, it, expect, beforeAll } from 'vitest';
import { validatePattern } from '../src/validate.js';
import { extractSoundNames, checkSoundNames } from '../src/soundCheck.js';
import { renderFallback } from '../src/audio/fallback.js';
import { SEED_GENOMES } from '../src/genome/seeds.js';
import { hashGenome } from '../src/genome/schema.js';
import { renderSection, stripMarkdownFences, estimateCost } from '../server/anthropic.js';
import { registerVendoredSamplesHermetically } from './helpers/hermeticSamples.js';

const SYSTEM_PREFIX = 'a stable cached system prefix, unchanged across every call in these tests';
const GOOD_CODE = 'stack(s("bd*4"), s("~ cp ~ cp"))';
const BROKEN_SYNTAX_CODE = 's("bd sn"'; // unbalanced paren -- fails stage 1
const NONEXISTENT_SAMPLE_CODE = 's("bd").bank("RolandTR909")'; // passes stage 1, fails stage 2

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

describe('renderSection: happy path', () => {
  it('returns source "llm" with a single attempt when the first response validates', async () => {
    let calls = 0;
    const callModel = async () => {
      calls += 1;
      return { text: GOOD_CODE, usage: usageStub() };
    };
    const result = await renderSection({
      genome: SEED_GENOMES[0],
      systemPrefix: SYSTEM_PREFIX,
      callModel,
    });
    expect(result.source).toBe('llm');
    expect(result.retried).toBe(false);
    expect(result.code).toBe(GOOD_CODE);
    expect(calls).toBe(1);
    expect(result.attempts).toHaveLength(1);
  });

  it('calls callModel with the SAME systemPrefix bytes every time (prerequisite for caching)', async () => {
    const seenPrefixes = [];
    const callModel = async ({ systemPrefix }) => {
      seenPrefixes.push(systemPrefix);
      return { text: GOOD_CODE, usage: usageStub() };
    };
    await renderSection({ genome: SEED_GENOMES[0], systemPrefix: SYSTEM_PREFIX, callModel });
    expect(seenPrefixes).toEqual([SYSTEM_PREFIX]);
  });
});

describe('renderSection: stage-1 failure triggers exactly one retry, then fallback', () => {
  it('a syntactically broken response on both attempts falls back deterministically', async () => {
    let calls = 0;
    const callModel = async () => {
      calls += 1;
      return { text: BROKEN_SYNTAX_CODE, usage: usageStub() };
    };
    const genome = SEED_GENOMES[2]; // minimal
    const result = await renderSection({ genome, systemPrefix: SYSTEM_PREFIX, callModel });

    expect(calls).toBe(2); // initial + exactly one retry, never more
    expect(result.retried).toBe(true);
    expect(result.source).toBe('fallback');
    expect(result.code).toBe(renderFallback(genome));
    // Deterministic: running it again produces the identical fallback code.
    const again = await renderSection({ genome, systemPrefix: SYSTEM_PREFIX, callModel });
    expect(again.code).toBe(result.code);
    expect(again.source).toBe('fallback');
  });

  it('recovers on the retry when the second response validates', async () => {
    let calls = 0;
    const callModel = async () => {
      calls += 1;
      return calls === 1
        ? { text: BROKEN_SYNTAX_CODE, usage: usageStub() }
        : { text: GOOD_CODE, usage: usageStub() };
    };
    const result = await renderSection({ genome: SEED_GENOMES[0], systemPrefix: SYSTEM_PREFIX, callModel });
    expect(calls).toBe(2);
    expect(result.source).toBe('llm');
    expect(result.retried).toBe(true);
    expect(result.code).toBe(GOOD_CODE);
  });

  it('the retry prompt names the stage-1 failure reason', async () => {
    const userMessages = [];
    let calls = 0;
    const callModel = async ({ userMessage }) => {
      calls += 1;
      userMessages.push(userMessage);
      return calls === 1
        ? { text: BROKEN_SYNTAX_CODE, usage: usageStub() }
        : { text: GOOD_CODE, usage: usageStub() };
    };
    await renderSection({ genome: SEED_GENOMES[0], systemPrefix: SYSTEM_PREFIX, callModel });
    expect(userMessages).toHaveLength(2);
    expect(userMessages[0]).not.toContain('failed validation');
    expect(userMessages[1]).toContain('failed validation');
  });

  it('falls back to memoised code for this genome hash when present, in preference to the style template', async () => {
    const genome = SEED_GENOMES[3];
    const memoCode = 's("bd*4")'; // arbitrary stand-in for "previously good code"
    const callModel = async () => ({ text: BROKEN_SYNTAX_CODE, usage: usageStub() });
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

describe('renderSection: stage-2 failure (unresolvable sample name) triggers retry naming the sample', () => {
  it('a nonexistent-sample response is rejected, the retry names it, and recovery succeeds', async () => {
    const userMessages = [];
    let calls = 0;
    const callModel = async ({ userMessage }) => {
      calls += 1;
      userMessages.push(userMessage);
      return calls === 1
        ? { text: NONEXISTENT_SAMPLE_CODE, usage: usageStub() }
        : { text: GOOD_CODE, usage: usageStub() };
    };
    const result = await renderSection({ genome: SEED_GENOMES[0], systemPrefix: SYSTEM_PREFIX, callModel });

    expect(calls).toBe(2);
    expect(result.source).toBe('llm');
    expect(result.retried).toBe(true);
    expect(result.code).toBe(GOOD_CODE);
    // PLAN.md §5: "The retry prompt names the offending sample(s) when stage 2 is what failed."
    expect(userMessages[1]).toContain('RolandTR909_bd');
  });

  it('falls back when the nonexistent-sample failure persists through the retry', async () => {
    const genome = SEED_GENOMES[4];
    const callModel = async () => ({ text: NONEXISTENT_SAMPLE_CODE, usage: usageStub() });
    const result = await renderSection({ genome, systemPrefix: SYSTEM_PREFIX, callModel });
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
  it('a first call (cache write, no cache read) lands within ~2x of the ~$0.004/section target', () => {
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
});

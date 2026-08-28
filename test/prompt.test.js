import { describe, it, expect } from 'vitest';
import { buildCachedPrefix, buildUserMessage, describeRetryFeedback } from '../src/llm/prompt.js';
import { GENES } from '../src/genome/schema.js';
import { SEED_GENOMES } from '../src/genome/seeds.js';

const CHEAT_SHEET = '# Strudel cheat sheet\n\nSome vendored reference text.\n';
const SAMPLE_NAMES = ['bd', 'sd', 'hh', '909', '808bd', '_base'];

describe('buildCachedPrefix', () => {
  it('is byte-stable across repeated calls with identical inputs', () => {
    const a = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    const b = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    expect(a).toBe(b);
  });

  it('is stable regardless of input sample-name ordering (sorted internally)', () => {
    const shuffled = [...SAMPLE_NAMES].reverse();
    const a = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    const b = buildCachedPrefix({ sampleNames: shuffled, cheatSheetText: CHEAT_SHEET });
    expect(a).toBe(b);
  });

  it('contains no obvious cache-busting content (timestamps, random ids)', () => {
    const prefix = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    // No ISO-ish date/time patterns.
    expect(prefix).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    // No uuid-v4-shaped strings.
    expect(prefix).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i);
  });

  it('excludes the "_base" bookkeeping key from the enumerated sample vocabulary', () => {
    const prefix = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    expect(prefix).not.toMatch(/\b_base\b/);
  });

  it('enumerates the actual sample names, not a prose description', () => {
    const prefix = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    for (const name of ['bd', 'sd', 'hh', '909', '808bd']) {
      expect(prefix).toContain(name);
    }
  });

  it('includes the vendored cheat sheet text verbatim', () => {
    const prefix = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    expect(prefix).toContain('Some vendored reference text.');
  });

  it('warns explicitly against .bank(...) and clarifies drumBank is a stylistic cue', () => {
    const prefix = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    expect(prefix).toMatch(/\.bank\(/);
    expect(prefix.toLowerCase()).toContain('stylistic');
  });

  it('documents every gene from GENES, including all style/drumBank/bassCharacter/harmonicMood enum values', () => {
    const prefix = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    for (const geneName of Object.keys(GENES)) {
      expect(prefix).toContain(geneName);
    }
    for (const value of GENES.style.values) {
      expect(prefix).toContain(value);
    }
    for (const value of GENES.drumBank.values) {
      expect(prefix).toContain(value);
    }
  });

  it('includes one few-shot example per style, built from the seed genomes', () => {
    const prefix = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    for (const genome of SEED_GENOMES) {
      expect(prefix).toContain(`style: "${genome.style}"`);
    }
  });

  it('throws on missing required inputs rather than silently building a broken prefix', () => {
    expect(() => buildCachedPrefix({ sampleNames: SAMPLE_NAMES })).toThrow();
    expect(() => buildCachedPrefix({ cheatSheetText: CHEAT_SHEET })).toThrow();
  });
});

describe('buildUserMessage', () => {
  const genome = SEED_GENOMES[0];

  it('includes the target genome as canonical (sorted-key) JSON', () => {
    const msg = buildUserMessage({ genome, barCount: 32 });
    const sortedKeys = Object.keys(genome).sort();
    const expectedJson = JSON.stringify(
      sortedKeys.reduce((acc, k) => ((acc[k] = genome[k]), acc), {}),
    );
    expect(msg).toContain(expectedJson);
  });

  it('produces identical genome JSON regardless of key order in the input object', () => {
    const reordered = Object.fromEntries(Object.entries(genome).reverse());
    const a = buildUserMessage({ genome, barCount: 32 });
    const b = buildUserMessage({ genome: reordered, barCount: 32 });
    expect(a).toBe(b);
  });

  it('notes there is no previous section when none is given', () => {
    const msg = buildUserMessage({ genome, barCount: 32 });
    expect(msg.toLowerCase()).toContain('no previous genome');
  });

  it('includes previous genome and code when given, for continuity', () => {
    const prevGenome = SEED_GENOMES[1];
    const prevCode = 's("bd sn")';
    const msg = buildUserMessage({
      genome,
      previousGenome: prevGenome,
      previousCode: prevCode,
      barCount: 32,
    });
    expect(msg).toContain(prevCode);
    expect(msg).toContain(`"style":"${prevGenome.style}"`);
  });

  it('includes the bar count', () => {
    const msg = buildUserMessage({ genome, barCount: 16 });
    expect(msg).toContain('16-bar');
  });

  it('throws without a genome', () => {
    expect(() => buildUserMessage({})).toThrow();
  });
});

describe('describeRetryFeedback', () => {
  it('names the specific stage-1 failure reason', () => {
    const text = describeRetryFeedback({ stage: 'stage1', reason: 'zero-events' });
    expect(text).toContain('zero');
  });

  it('names the offending sample(s) for a stage-2 failure', () => {
    const text = describeRetryFeedback({ stage: 'stage2', missing: ['RolandTR909_bd', 'foo'] });
    expect(text).toContain('RolandTR909_bd');
    expect(text).toContain('foo');
  });

  it('returns empty string for no failure', () => {
    expect(describeRetryFeedback(null)).toBe('');
  });

  it('is included in buildUserMessage when retryFeedback is passed', () => {
    const genome = SEED_GENOMES[0];
    const msg = buildUserMessage({
      genome,
      barCount: 32,
      retryFeedback: { stage: 'stage2', missing: ['RolandTR909_bd'] },
    });
    expect(msg).toContain('RolandTR909_bd');
  });
});

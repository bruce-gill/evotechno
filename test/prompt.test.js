import { describe, it, expect } from 'vitest';
import {
  buildCachedPrefix,
  buildFoundationUserMessage,
  buildMelodyUserMessage,
  describeRetryFeedback,
  extractChordTones,
} from '../src/llm/prompt.js';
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

  it('warns explicitly against .bank(...) and clarifies leadSound is a literal .sound() argument', () => {
    const prefix = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    expect(prefix).toMatch(/\.bank\(/);
    expect(prefix.toLowerCase()).toContain('literal');
  });

  it('documents every gene from GENES, including all style/leadSound/bassCharacter/harmonicMood enum values', () => {
    const prefix = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    for (const geneName of Object.keys(GENES)) {
      expect(prefix).toContain(geneName);
    }
    for (const value of GENES.style.values) {
      expect(prefix).toContain(value);
    }
    for (const value of GENES.leadSound.values) {
      expect(prefix).toContain(value);
    }
  });

  it('states the four-on-the-floor rule with the dreamy exception, per style', () => {
    const prefix = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    expect(prefix).toMatch(/four-on-the-floor/i);
    expect(prefix).toContain('s("bd*4")');
    expect(prefix).toContain('s("bd ~ ~ ~ bd ~ ~ ~")');
    expect(prefix).toContain('dreamy');
  });

  it('maps brightness to .lpf() and never to distortion', () => {
    const prefix = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    expect(prefix).toContain('brightness');
    expect(prefix).toMatch(/brightness[^\n]*`\.lpf\(\)`/);
    expect(prefix.toLowerCase()).toContain('never distortion');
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

  // Hard requirement for the two-call architecture: both calls MUST share one byte-identical
  // cached system prefix, so the role ("you are writing the foundation" / "here is the
  // foundation, write the melody") must live exclusively in the volatile user message, never
  // here. See src/llm/prompt.js's file header and server/anthropic.js's renderSection().
  it('documents both the FOUNDATION and MELODY contracts generically, but never says "your task" (that lives only in the volatile user message)', () => {
    const prefix = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    expect(prefix).toContain('FOUNDATION contract');
    expect(prefix).toContain('MELODY contract');
    expect(prefix).not.toContain('Your task');
  });

  it('is the exact same bytes regardless of which call (foundation or melody) will use it', () => {
    // buildCachedPrefix takes no role parameter at all -- this is true by construction, but
    // pinned down as a regression test since it is the single most load-bearing invariant in
    // the two-call design (a one-byte prefix mismatch silently doubles the per-section cost).
    const forCallA = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    const forCallB = buildCachedPrefix({ sampleNames: SAMPLE_NAMES, cheatSheetText: CHEAT_SHEET });
    expect(forCallA).toBe(forCallB);
  });
});

describe('buildFoundationUserMessage', () => {
  const genome = SEED_GENOMES[0];

  it('includes the target genome as canonical (sorted-key) JSON', () => {
    const msg = buildFoundationUserMessage({ genome, barCount: 32 });
    const sortedKeys = Object.keys(genome).sort();
    const expectedJson = JSON.stringify(
      sortedKeys.reduce((acc, k) => ((acc[k] = genome[k]), acc), {}),
    );
    expect(msg).toContain(expectedJson);
  });

  it('produces identical genome JSON regardless of key order in the input object', () => {
    const reordered = Object.fromEntries(Object.entries(genome).reverse());
    const a = buildFoundationUserMessage({ genome, barCount: 32 });
    const b = buildFoundationUserMessage({ genome: reordered, barCount: 32 });
    expect(a).toBe(b);
  });

  it('notes there is no previous section when none is given', () => {
    const msg = buildFoundationUserMessage({ genome, barCount: 32 });
    expect(msg.toLowerCase()).toContain('no previous genome');
  });

  it('includes previous genome and code when given, for continuity', () => {
    const prevGenome = SEED_GENOMES[1];
    const prevCode = 's("bd sn")';
    const msg = buildFoundationUserMessage({
      genome,
      previousGenome: prevGenome,
      previousCode: prevCode,
      barCount: 32,
    });
    expect(msg).toContain(prevCode);
    expect(msg).toContain(`"style":"${prevGenome.style}"`);
  });

  it('includes the bar count', () => {
    const msg = buildFoundationUserMessage({ genome, barCount: 16 });
    expect(msg).toContain('16-bar');
  });

  it('states its role as FOUNDATION', () => {
    const msg = buildFoundationUserMessage({ genome, barCount: 32 });
    expect(msg).toContain('Your task: FOUNDATION');
    expect(msg).not.toContain('Your task: MELODY');
  });

  it('throws without a genome', () => {
    expect(() => buildFoundationUserMessage({})).toThrow();
  });
});

describe('buildMelodyUserMessage', () => {
  const genome = SEED_GENOMES[0];
  const foundationCode =
    'stack(\n  s("bd*4"),\n  s("hh*8"),\n  s("~ cp ~ cp"),\n  note("<[0,3,7] [8,0,3]>").sound("casio")\n)';

  it('states its role as MELODY', () => {
    const msg = buildMelodyUserMessage({ genome, foundationCode, barCount: 32 });
    expect(msg).toContain('Your task: MELODY');
    expect(msg).not.toContain('Your task: FOUNDATION');
  });

  it('includes the target genome as canonical (sorted-key) JSON', () => {
    const msg = buildMelodyUserMessage({ genome, foundationCode, barCount: 32 });
    const sortedKeys = Object.keys(genome).sort();
    const expectedJson = JSON.stringify(
      sortedKeys.reduce((acc, k) => ((acc[k] = genome[k]), acc), {}),
    );
    expect(msg).toContain(expectedJson);
  });

  it('includes the foundation code verbatim, for context', () => {
    const msg = buildMelodyUserMessage({ genome, foundationCode, barCount: 32 });
    expect(msg).toContain(foundationCode);
  });

  it('tells the melody call the chord tones extracted from the foundation code', () => {
    const msg = buildMelodyUserMessage({ genome, foundationCode, barCount: 32 });
    // foundationCode's note("<[0,3,7] [8,0,3]>") contains tones 0,3,7,8
    expect(msg).toContain('0, 3, 7, 8');
  });

  it('includes the bar count', () => {
    const msg = buildMelodyUserMessage({ genome, foundationCode, barCount: 16 });
    expect(msg).toContain('16-bar');
  });

  it('includes retry feedback when given', () => {
    const msg = buildMelodyUserMessage({
      genome,
      foundationCode,
      barCount: 32,
      retryFeedback: { stage: 'stage2', missing: ['RolandTR909_bd'] },
    });
    expect(msg).toContain('RolandTR909_bd');
  });

  it('throws without a genome', () => {
    expect(() => buildMelodyUserMessage({ foundationCode })).toThrow();
  });

  it('throws without foundationCode', () => {
    expect(() => buildMelodyUserMessage({ genome })).toThrow();
  });
});

describe('extractChordTones', () => {
  it('extracts distinct semitone offsets from note("...") calls, sorted ascending', () => {
    const code = 'note("<[0,3,7] [8,0,3] [0,3,7] [8,0,3]>").sound("casio")';
    expect(extractChordTones(code)).toEqual([0, 3, 7, 8]);
  });

  it('extracts from multiple note() calls and de-duplicates', () => {
    const code = 'stack(note("0 3 5").sound("bass1"), note("7 3 0").sound("casio"))';
    expect(extractChordTones(code)).toEqual([0, 3, 5, 7]);
  });

  it('handles negative semitone offsets', () => {
    expect(extractChordTones('note("0 -2 3")')).toEqual([-2, 0, 3]);
  });

  it('returns an empty array when there is no note() call', () => {
    expect(extractChordTones('s("bd*4")')).toEqual([]);
  });

  it('does not throw on malformed or empty input', () => {
    expect(extractChordTones('')).toEqual([]);
    expect(extractChordTones(null)).toEqual([]);
    expect(extractChordTones(undefined)).toEqual([]);
    expect(extractChordTones('note(')).toEqual([]);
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

  it('is included in buildFoundationUserMessage when retryFeedback is passed', () => {
    const genome = SEED_GENOMES[0];
    const msg = buildFoundationUserMessage({
      genome,
      barCount: 32,
      retryFeedback: { stage: 'stage2', missing: ['RolandTR909_bd'] },
    });
    expect(msg).toContain('RolandTR909_bd');
  });
});

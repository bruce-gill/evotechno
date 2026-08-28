import { describe, it, expect, beforeAll } from 'vitest';
import { validatePattern } from '../src/validate.js';
import { extractSoundNames, checkSoundNames } from '../src/soundCheck.js';
import { FALLBACK_TEMPLATES, renderFallback } from '../src/audio/fallback.js';
import { GENES } from '../src/genome/schema.js';
import { SEED_GENOMES } from '../src/genome/seeds.js';
import { registerVendoredSamplesHermetically } from './helpers/hermeticSamples.js';

// No network fetch: populates the sound registry from the checked-in vendored list
// (docs/sample-names.json) so stage-2 checks below are hermetic. See
// test/helpers/hermeticSamples.js and server/vendoredSamples.js for why.
beforeAll(() => {
  registerVendoredSamplesHermetically();
});

describe('FALLBACK_TEMPLATES', () => {
  it('has exactly one template per style value in GENES.style.values (8 total)', () => {
    expect(Object.keys(FALLBACK_TEMPLATES).sort()).toEqual([...GENES.style.values].sort());
    expect(Object.keys(FALLBACK_TEMPLATES)).toHaveLength(8);
  });

  it('never emits a .bank(...) call for any seed genome (the sample-naming trap)', () => {
    for (const genome of SEED_GENOMES) {
      const code = renderFallback(genome);
      expect(code).not.toMatch(/\.bank\(/);
    }
  });

  // PLAN.md Phase 2 acceptance: "All 8 fallback templates pass both validation stages."
  for (const genome of SEED_GENOMES) {
    describe(`style=${genome.style}`, () => {
      it('passes stage 1 (evaluate + queryArc, real onsets)', async () => {
        const code = renderFallback(genome);
        const result = await validatePattern(code);
        expect(result.ok).toBe(true);
        expect(result.hapCount).toBeGreaterThan(0);
      });

      it('passes stage 2 (every referenced sample name resolves)', async () => {
        const code = renderFallback(genome);
        const result = await validatePattern(code);
        expect(result.ok).toBe(true);
        const names = extractSoundNames(result.pattern);
        expect(names.length).toBeGreaterThan(0);
        const check = checkSoundNames(names);
        expect(check.missing).toEqual([]);
        expect(check.ok).toBe(true);
      });
    });
  }

  it('renderFallback throws for an unknown style rather than returning empty code', () => {
    expect(() => renderFallback({ ...SEED_GENOMES[0], style: 'not-a-real-style' })).toThrow();
  });

  it('is deterministic: same genome always renders identical code', () => {
    const genome = SEED_GENOMES[0];
    expect(renderFallback(genome)).toBe(renderFallback(genome));
  });
});

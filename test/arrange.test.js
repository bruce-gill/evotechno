// Guards section-level arrangement: the melody envelope, and the phase alignment that makes any
// cycle-indexed construct mean what it says.
import { describe, it, expect } from 'vitest';
import {
  melodyPhases,
  melodyEnvelope,
  arrangeSection,
  withSectionPhase,
} from '../src/audio/arrange.js';
import { validatePattern } from '../src/validate.js';

const FOUNDATION = 'stack(s("bd*4").gain(0.95), note("36 39 41 43*2").sound("jvbass").gain(0.7))';
const MELODY = 'note("72 ~ 75 79").sound("supersaw").gain(0.6)';

describe('melody envelope', () => {
  it('covers exactly barCount bars', () => {
    for (const bars of [8, 16, 32, 64]) {
      const { intro, hold, outro } = melodyPhases(bars);
      expect(intro + hold + outro).toBe(bars);
    }
  });

  it('is silent, then present, then silent for a default 32-bar section', () => {
    expect(melodyEnvelope(32)).toBe('<0!8 1!20 0!4>');
  });
});

describe('arrangeSection', () => {
  it('MULTIPLIES the envelope into the melody rather than overriding its gain', async () => {
    // `.gain(0.5).gain(2)` is 2 in Strudel — a plain override would discard the model's mix.
    const code = arrangeSection(FOUNDATION, MELODY, { barCount: 32 });
    expect(code).toContain('.mul(gain("<0!8 1!20 0!4>"))');

    const r = await validatePattern(code, { cycles: 4 });
    expect(r.ok).toBe(true);
    const leadGain = (cycle) => {
      const lead = r.pattern.queryArc(cycle, cycle + 1).filter((h) => h.value.s === 'supersaw');
      return lead.length ? lead[0].value.gain : null;
    };
    expect(leadGain(0)).toBe(0); // intro: silent
    expect(leadGain(10)).toBeCloseTo(0.6); // hook: the model's own 0.6, preserved
    expect(leadGain(30)).toBe(0); // outro: silent again
  });

  it('leaves the foundation untouched at every point in the section', async () => {
    const r = await validatePattern(arrangeSection(FOUNDATION, MELODY), { cycles: 4 });
    for (const cycle of [0, 10, 30]) {
      const kicks = r.pattern.queryArc(cycle, cycle + 1).filter((h) => h.value.s === 'bd');
      expect(kicks).toHaveLength(4);
      expect(kicks[0].value.gain).toBeCloseTo(0.95);
    }
  });
});

describe('withSectionPhase', () => {
  it('is a no-op at cycle 0 and for a non-finite cycle', () => {
    expect(withSectionPhase(FOUNDATION, 0)).toBe(FOUNDATION);
    expect(withSectionPhase(FOUNDATION, NaN)).toBe(FOUNDATION);
  });

  it('makes a progression start on its FIRST chord regardless of the swap cycle', async () => {
    // The live bug: `<[a] [b] [c] [d]>` is indexed by absolute cycle, so a section swapping in at
    // cycle 1007 opens on chord index 1007 % 4 == 3 — the last chord, every time.
    const chords = 'note("<[48,51,55] [56,59,63] [51,54,58] [53,56,60]>").sound("supersaw")';
    const rootsAt = async (code, cycle) => {
      const r = await validatePattern(code, { cycles: 4 });
      expect(r.ok).toBe(true);
      return r.pattern
        .queryArc(cycle, cycle + 1)
        .map((h) => h.value.note)
        .sort((a, b) => a - b);
    };

    const startCycle = 1007;
    expect(await rootsAt(chords, startCycle)).toEqual([53, 56, 60]); // wrong chord, unaligned
    expect(await rootsAt(withSectionPhase(chords, startCycle), startCycle)).toEqual([48, 51, 55]);
  });

  it('aligns the melody envelope so the hook enters at bar 8 of the SECTION', async () => {
    const startCycle = 1007;
    const arranged = withSectionPhase(arrangeSection(FOUNDATION, MELODY, { barCount: 32 }), startCycle);
    const r = await validatePattern(arranged, { cycles: 4 });
    expect(r.ok).toBe(true);
    const leadGain = (bar) => {
      const lead = r.pattern
        .queryArc(startCycle + bar, startCycle + bar + 1)
        .filter((h) => h.value.s === 'supersaw');
      return lead.length ? lead[0].value.gain : null;
    };
    expect(leadGain(7)).toBe(0); // still intro
    expect(leadGain(8)).toBeCloseTo(0.6); // hook enters, section-relative
    expect(leadGain(27)).toBeCloseTo(0.6);
    expect(leadGain(28)).toBe(0); // outro
  });
});

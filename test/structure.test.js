// Guards the stage-3 structural checks. Both faults these catch produce code that passes stage 1
// (evaluates, emits events) and stage 2 (names resolve) and still sounds wrong — and both kept
// recurring after the prompt named them explicitly, which is why they became enforcement.
import { describe, it, expect } from 'vitest';
import {
  checkMelodyIsMonophonic,
  checkChordProgressionMoves,
  checkMelodyGrid,
  checkMelody,
  miniNotationSteps,
  melodyBars,
} from '../src/audio/structure.js';
import { renderFallback } from '../src/audio/fallback.js';
import { SEED_GENOMES } from '../src/genome/seeds.js';

describe('checkMelodyIsMonophonic', () => {
  it('accepts a single monophonic line with rests', () => {
    expect(checkMelodyIsMonophonic('note("72 ~ 75 79 ~ 82 79 75").sound("supersaw")').ok).toBe(true);
  });

  it('rejects the parallel-voice melody that actually shipped', () => {
    const r = checkMelodyIsMonophonic(
      'note("72 ~ 75 79 ~ 82 79 75, 75 ~ 79 82 ~ 86 82 79").sound("supersaw").gain(0.5)',
    );
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/one note at a time/i);
  });

  it('rejects a chord in the melody layer', () => {
    expect(checkMelodyIsMonophonic('note("[72,75,79]").sound("supersaw")').ok).toBe(false);
  });
});

describe('checkChordProgressionMoves', () => {
  it('accepts a progression with three distinct chords', () => {
    expect(
      checkChordProgressionMoves('note("<[48,51,55] [48,51,55] [56,48,51] [53,56,48]>")').ok,
    ).toBe(true);
  });

  it('rejects the one-chord-twice "progression" that actually shipped', () => {
    const r = checkChordProgressionMoves('note("<[48,51,55,58] [48,51,55,58]>")');
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/does not move/i);
  });

  it('rejects four slots holding only two distinct chords', () => {
    expect(
      checkChordProgressionMoves('note("<[48,51,55] [48,51,55] [48,51,55] [53,56,48]>")').ok,
    ).toBe(false);
  });

  it('leaves a single sustained chord alone — legitimate for dreamy/deep', () => {
    expect(checkChordProgressionMoves('note("[48,51,55]").sound("supersaw")').ok).toBe(true);
  });

  it('ignores non-chord note lines such as the bass', () => {
    expect(checkChordProgressionMoves('note("36 39 41 43*2").sound("jvbass")').ok).toBe(true);
  });
});

describe('the fallback templates satisfy the checks they gate', () => {
  // The fallbacks double as the prompt's few-shot examples, so a fallback that would itself be
  // rejected at stage 3 is teaching the model the exact fault the stage exists to catch.
  it.each(SEED_GENOMES.map((g) => [g.style, g]))('%s', (_style, genome) => {
    expect(checkChordProgressionMoves(renderFallback(genome)).ok).toBe(true);
  });
});

describe('checkMelodyGrid — the rhythm complaint', () => {
  // Bruce, listening: "the melodies are too complex they dont line up with the beat and feel
  // rushed". Measured against s("bd*4"): the 17-step melody landed 1 of 11 notes on a kick, the
  // 20-step 1 of 12, and the 19-step 0 of 9. A top-level sequence of N steps divides ONE BAR
  // into N parts, so an odd N cannot line up with four-on-the-floor at all.
  const SHIPPED = {
    17: 'note("72 ~ 75 79 ~ 82 79 75 ~ 79 ~ 82 ~ 75 79 ~ 82").sound("supersaw")',
    20: 'note("72 ~ 75 ~ 79 ~ 82 79 ~ 75 ~ 72 ~ 75 79 ~ 82 ~ 79 75").sound("supersaw")',
    19: 'note("~ 72 ~ 74 ~ 76 ~ 79 ~ 81 ~ 79 ~ 76 ~ 74 ~ 72 ~").sound("supersaw")',
  };

  it.each(Object.entries(SHIPPED))('rejects the %s-step melody that actually shipped', (n, code) => {
    expect(miniNotationSteps(code.match(/note\("([^"]*)"\)/)[1])).toHaveLength(Number(n));
    const r = checkMelodyGrid(code);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/divides ONE BAR/);
  });

  it('accepts 8 and 16 steps', () => {
    expect(checkMelodyGrid('note("72 ~ 75 79 ~ 82 79 75")').ok).toBe(true);
    expect(checkMelodyGrid('note("72 ~ ~ ~ 75 ~ 79 ~ 82 ~ ~ ~ 79 ~ ~ ~")').ok).toBe(true);
  });

  it('rejects a run even when it is on the grid', () => {
    const r = checkMelodyGrid('note("72 74 75 77 79 81 82 84 72 74 75 77 79 81 82 84")');
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/hook/);
  });

  it('counts ! replication as extra steps and *n as subdivision within one', () => {
    expect(miniNotationSteps('~!4 72 ~ 75 ~')).toHaveLength(8);
    expect(miniNotationSteps('36 39 41 43*2')).toHaveLength(4);
    expect(miniNotationSteps('[72 75] ~ 79 ~')).toHaveLength(4);
  });
});

describe('checkMelody runs the grid check before the monophony check', () => {
  it('reports the rhythm problem first when a melody has both faults', () => {
    const r = checkMelody('note("72 ~ 75, 79 ~ 82 ~ 75 79 ~ 82").sound("supersaw")');
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/divides ONE BAR/);
  });
});

describe('four-bar phrases — a one-bar loop is heard ~20 times per section', () => {
  const PHRASE =
    'note("<[72 ~ 75 79 ~ 82 79 ~] [77 ~ 75 72 ~ 70 ~ ~] [75 ~ 79 82 ~ 84 ~ ~] [77 ~ 75 72 ~ ~ ~ ~]>")';

  it('splits an alternation into its bars and a bare line into one', () => {
    expect(melodyBars('<[72 ~ 75 79 ~ 82 79 ~] [77 ~ 75 72 ~ 70 ~ ~]>')).toHaveLength(2);
    expect(melodyBars('72 ~ 75 79 ~ 82 79 ~')).toHaveLength(1);
  });

  it('accepts a four-bar phrase whose every bar is on the grid', () => {
    expect(checkMelodyGrid(PHRASE).ok).toBe(true);
    expect(melodyBars(PHRASE.match(/note\("(.*)"\)/)[1])).toHaveLength(4);
  });

  it('checks the grid PER BAR, naming the offending bar', () => {
    const r = checkMelodyGrid(
      'note("<[72 ~ 75 79 ~ 82 79 ~] [77 ~ 75 72 ~ 70 72 ~ 74] [75 ~ 79 ~] [77 ~ ~ ~]>")',
    );
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/bar 2 of the phrase/);
  });

  it('rejects a phrase that is not 1, 2, 4 or 8 bars', () => {
    const r = checkMelodyGrid('note("<[72 ~ 75 ~ 79 ~ 82 ~] [77 ~ 75 ~ 72 ~ 70 ~] [75 ~ 79 ~ 82 ~ 84 ~]>")');
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/FOUR-bar phrase/);
  });

  it('rejects a wall-to-wall bar even when its step count is legal', () => {
    // 8 sounding notes in 8 steps passes the note cap but is exactly the run the cap targets.
    const r = checkMelodyGrid('note("<[72 74 75 77 79 81 82 84] [77 ~ 75 72 ~ 70 ~ ~] [75 ~ 79 82 ~ 84 ~ ~] [77 ~ 75 ~ ~ ~ ~ ~]>")');
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/rest/);
  });

  it('still accepts a well-formed single bar', () => {
    expect(checkMelody('note("72 ~ 75 79 ~ 82 79 ~").sound("supersaw")').ok).toBe(true);
  });
});

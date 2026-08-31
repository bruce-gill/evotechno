// Guards the effect-parameter clamp. The bug this prevents: a 0..1 gene mapped
// straight onto an effect parameter, producing `.room(0.95)` (a tail that rings
// past the 32-bar boundary and smears the next section) or `.distort(0.72)
// .crush(6)` (unlistenable). Both shipped and both were heard.
import { describe, it, expect } from 'vitest';
import {
  sanitizePattern,
  EFFECT_LIMITS,
  transposeIntoRegister,
} from '../src/audio/sanitize.js';
import { renderFallback } from '../src/audio/fallback.js';
import { GENES } from '../src/genome/schema.js';

describe('effect parameter clamping', () => {
  it('clamps the exact pattern that shipped and was heard as broken', () => {
    const { code, adjustments } = sanitizePattern(
      'stack(s("bd*2").room(0.95).delay(0.6).distort(0.72).crush(6))',
    );
    expect(code).toBe('stack(s("bd*2").room(0.35).delay(0.25).distort(0.3).crush(10))');
    expect(adjustments).toHaveLength(4);
  });

  it('leaves in-range values untouched', () => {
    const ok = 'stack(s("bd*4").room(0.2).distort(0.1).crush(12))';
    const { code, adjustments } = sanitizePattern(ok);
    expect(code).toBe(ok);
    expect(adjustments).toEqual([]);
  });

  it('does not rewrite mini-notation arguments', () => {
    const mini = 's("bd").room("<0.1 0.9>")';
    expect(sanitizePattern(mini).code).toBe(mini);
  });

  it('floors crush rather than capping it (lower bit depth is harsher)', () => {
    expect(sanitizePattern('s("bd").crush(2)').code).toBe('s("bd").crush(10)');
    expect(sanitizePattern('s("bd").crush(14)').code).toBe('s("bd").crush(14)');
  });

  it('every fallback template renders in range across the full gene span', () => {
    const offenders = [];
    for (const style of GENES.style.values) {
      for (const v of [0, 0.25, 0.5, 0.75, 1]) {
        const genome = {
          bpm: 130, style, leadSound: 'saw', density: 0.6,
          bassCharacter: 'offbeat-stab', harmonicMood: 'minor', space: v, brightness: v,
        };
        const { adjustments } = sanitizePattern(renderFallback(genome));
        if (adjustments.length) offenders.push(`${style} @${v}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('limits stay musically sane if someone edits them', () => {
    expect(EFFECT_LIMITS.room.max).toBeLessThanOrEqual(0.5);
    expect(EFFECT_LIMITS.distort.max).toBeLessThanOrEqual(0.4);
    expect(EFFECT_LIMITS.crush.min).toBeGreaterThanOrEqual(8);
  });
});

describe('note register guard (transposeIntoRegister)', () => {
  it('rescues an inaudible line by shifting the WHOLE line up in whole octaves', () => {
    // The exact melody that shipped silent: MIDI 3/5/7/8/10 are 9.7-14.6 Hz.
    const { code, adjustments } = transposeIntoRegister(
      'note("0 ~ 3 5 ~ 7 5 3, ~ ~ ~ ~ 10 ~ 8 ~").sound("supersaw").gain(0.5)',
    );
    expect(code).toBe('note("36 ~ 39 41 ~ 43 41 39, ~ ~ ~ ~ 46 ~ 44 ~").sound("supersaw").gain(0.5)');
    expect(adjustments.every((a) => a.shift === 36)).toBe(true);
  });

  it('preserves every interval — a rescued chord is the same chord, moved up', () => {
    const { code } = transposeIntoRegister('note("<[0,3,7,10] [5,8,0,3]>").sound("supersaw")');
    expect(code).toBe('note("<[36,39,43,46] [41,44,36,39]>").sound("supersaw")');
    const intervalsOf = (s) => {
      const ns = [...s.matchAll(/(\d+)/g)].map((m) => Number(m[1]));
      return ns.map((n) => n - ns[0]);
    };
    expect(intervalsOf('[36,39,43,46]')).toEqual(intervalsOf('[0,3,7,10]'));
  });

  it('leaves already-audible lines alone, including ones merely low', () => {
    for (const code of [
      'note("36 39 41 43*2").sound("jvbass")',
      'note("60,63,67,70").sound("supersaw")',
      'note("28 31 35")',
      'note("c4 eb4 g4").sound("supersaw")',
      's("bd*4").gain(0.95)',
    ]) {
      expect(transposeIntoRegister(code).code).toBe(code);
    }
  });

  it('runs as part of sanitizePattern, alongside effect clamping', () => {
    const { code, adjustments, noteAdjustments } = sanitizePattern(
      'note("0 3 7").sound("supersaw").room(0.95)',
    );
    expect(code).toContain('note("36 39 43")');
    expect(code).toContain('.room(0.35)');
    expect(adjustments).toHaveLength(1);
    expect(noteAdjustments.length).toBeGreaterThan(0);
  });
});

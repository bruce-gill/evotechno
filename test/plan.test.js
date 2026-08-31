// Guards the arrangement layer: the role vocabulary, the deterministic arc that makes a failed
// planner call free, and the validation that keeps a malformed plan from reaching the renderer.
import { describe, it, expect, beforeAll } from 'vitest';
import {
  SECTION_ROLES,
  ROLE_NAMES,
  DEFAULT_ARC,
  deterministicArc,
  validatePlan,
  roleAt,
  roleSpec,
} from '../src/arrangement/plan.js';
import { buildPlannerMessages, parsePlannerResponse } from '../src/llm/planner.js';
import { planArc, renderSection } from '../server/anthropic.js';
import { registerVendoredSamplesHermetically } from './helpers/hermeticSamples.js';

// Stage 2 resolves sound names against the live registry; without this the foundation would
// be rejected and retried, and these tests would be counting retries rather than calls.
beforeAll(() => {
  registerVendoredSamplesHermetically();
});

describe('the role vocabulary', () => {
  it('every role names a kick treatment the prompt and checks can act on', () => {
    for (const name of ROLE_NAMES) {
      expect(['four-on-floor', 'half-time', 'none']).toContain(SECTION_ROLES[name].kick);
      expect(SECTION_ROLES[name].energy).toBeGreaterThanOrEqual(0);
      expect(SECTION_ROLES[name].energy).toBeLessThanOrEqual(1);
    }
  });

  it('the default arc has a real low point and a real peak', () => {
    const energies = DEFAULT_ARC.map((r) => SECTION_ROLES[r].energy);
    expect(Math.max(...energies)).toBe(1);
    expect(Math.min(...energies)).toBeLessThanOrEqual(0.25);
  });

  it('puts a build or a breakdown before every drop — a drop only lands after restraint', () => {
    for (const [i, role] of DEFAULT_ARC.entries()) {
      if (role !== 'drop') continue;
      const before = DEFAULT_ARC[(i - 1 + DEFAULT_ARC.length) % DEFAULT_ARC.length];
      expect(['build', 'breakdown']).toContain(before);
    }
  });
});

describe('deterministicArc / roleAt', () => {
  it('produces a role for any length and start, and never undefined', () => {
    expect(deterministicArc(8)).toEqual(DEFAULT_ARC);
    expect(deterministicArc(3, 6)).toEqual(['drop', 'outro', 'intro']);
    for (const n of [0, 7, 8, 100, -1]) expect(ROLE_NAMES).toContain(roleAt(DEFAULT_ARC, n));
  });

  it('falls back to a known role for a junk plan', () => {
    expect(ROLE_NAMES).toContain(roleAt([], 3));
    expect(roleSpec('nonsense')).toBe(SECTION_ROLES.sustain);
  });
});

describe('validatePlan', () => {
  it('accepts a plan with genuine dynamic range', () => {
    expect(validatePlan(['intro', 'build', 'drop', 'breakdown']).ok).toBe(true);
  });

  it('rejects a flat arc — the exact failure the planner exists to prevent', () => {
    const r = validatePlan(['sustain', 'sustain', 'drop', 'sustain']);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/dynamic range/);
  });

  it('rejects unknown roles, wrong lengths and non-arrays', () => {
    expect(validatePlan(['intro', 'banger']).ok).toBe(false);
    expect(validatePlan(['intro', 'drop'], { length: 4 }).ok).toBe(false);
    expect(validatePlan('intro').ok).toBe(false);
    expect(validatePlan([]).ok).toBe(false);
  });
});

describe('parsePlannerResponse', () => {
  it('tolerates fences and surrounding prose', () => {
    expect(parsePlannerResponse('```json\n["intro","drop"]\n```').plan).toEqual(['intro', 'drop']);
    expect(parsePlannerResponse('Sure: ["intro","drop"] — enjoy').plan).toEqual(['intro', 'drop']);
  });

  it('reports failure rather than throwing', () => {
    expect(parsePlannerResponse('no array here').ok).toBe(false);
    expect(parsePlannerResponse('[not json,]').ok).toBe(false);
    expect(parsePlannerResponse(null).ok).toBe(false);
  });
});

describe('buildPlannerMessages', () => {
  it('tells the planner it does not choose genomes — that is the GA\'s job', () => {
    const { system } = buildPlannerMessages({ length: 8 });
    expect(system).toMatch(/genetic\s+algorithm/i);
    expect(system).toMatch(/must not try/i);
  });

  it('includes recent fitness so the arc can respond to what was skipped', () => {
    const { user } = buildPlannerMessages({
      length: 4,
      recent: [{ role: 'drop', fitness: -2, genome: { style: 'psy', bpm: 142 } }],
    });
    expect(user).toContain('role=drop');
    expect(user).toContain('-2.0');
  });
});

describe('planArc degrades to the deterministic arc on every failure mode', () => {
  const cases = {
    'no planner configured': undefined,
    'call throws': async () => {
      throw new Error('503');
    },
    'unparseable response': async () => ({ text: 'sorry!' }),
    'wrong length': async () => ({ text: '["intro","drop"]' }),
    'flat arc': async () => ({ text: '["sustain","sustain","sustain","sustain"]' }),
  };

  it.each(Object.entries(cases))('%s', async (_label, callPlanner) => {
    const result = await planArc({ length: 4, callPlanner });
    expect(result.source).toBe('default');
    expect(result.plan).toEqual(deterministicArc(4, 0));
  });

  it('uses a valid plan when it gets one', async () => {
    const result = await planArc({
      length: 4,
      callPlanner: async () => ({ text: '["intro","build","drop","breakdown"]', usage: {} }),
    });
    expect(result.source).toBe('llm');
    expect(result.plan).toEqual(['intro', 'build', 'drop', 'breakdown']);
  });
});

describe('lead-less roles skip the MELODY call entirely', () => {
  // `intro` and `outro` are defined by the hook's ABSENCE, and the prompt promises the model that
  // this call is skipped for them. Skipping it is what makes that promise true — and it is what
  // makes the lead's arrival in the following section land.
  const GENOME = {
    bpm: 138,
    style: 'uplifting',
    leadSound: 'supersaw',
    density: 0.7,
    bassCharacter: 'rolling-16th',
    harmonicMood: 'minor',
    space: 0.55,
    brightness: 0.7,
  };
  const FOUNDATION = 'stack(s("bd*4"), s("~ cp ~ cp"))';

  async function render(role) {
    const userMessages = [];
    const result = await renderSection({
      genome: GENOME,
      role,
      systemPrefix: 'prefix',
      callModel: ({ userMessage }) => {
        userMessages.push(userMessage);
        return Promise.resolve({ text: FOUNDATION, usage: {} });
      },
    });
    return { result, userMessages };
  }

  it.each(['intro', 'outro'])('%s renders the foundation alone, in one call', async (role) => {
    const { result, userMessages } = await render(role);
    expect(userMessages).toHaveLength(1);
    expect(userMessages[0]).toContain('Your task: FOUNDATION');
    expect(result.code).toBe(FOUNDATION);
    expect(result.source).toBe('llm');
    expect(result.melodyDropped).toBe(false);
  });

  it.each(['build', 'drop', 'sustain', 'breakdown'])('%s still makes both calls', async (role) => {
    const { userMessages } = await render(role);
    expect(userMessages).toHaveLength(2);
    expect(userMessages[1]).toContain('Your task: MELODY');
  });
});

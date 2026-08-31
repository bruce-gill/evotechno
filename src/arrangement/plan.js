// Multi-section arrangement: the arc ACROSS sections, as opposed to what happens inside one.
//
// WHY THIS EXISTS: a drop is only a drop relative to what preceded it. Everything else in this
// project operates inside a single 32-bar section, and no amount of within-section polish
// produces that -- every section arrived at full energy, so nothing ever built or released. This
// module owns the shape over time.
//
// DIVISION OF LABOUR (the important part). The plan owns the ARC: what role each upcoming section
// plays and how much energy it carries. The GA still owns the SOUND: which genome gets rendered.
// If the planner started choosing genomes the evolutionary machinery would become decorative, so
// it does not get to; it constrains how a genome is voiced, never which one is picked.
//
// Fitness has to know about this. If a listener skips a breakdown, that may be a vote against the
// genome OR against the plan putting a breakdown there -- the same "technical failure
// masquerading as an aesthetic judgment" hazard that src/audio/sanitize.js documents, one level
// up. Every section records the role it was rendered under so the two can be told apart later.

/**
 * The role vocabulary. `energy` is a 0..1 hint used for ordering and display; the other fields
 * are the audible consequences, stated concretely enough that both the prompt and the structural
 * checks can act on them.
 */
export const SECTION_ROLES = {
  intro: {
    energy: 0.25,
    kick: 'four-on-floor',
    lead: false,
    summary: 'establish the groove, no lead yet, filtered and reserved',
  },
  build: {
    energy: 0.6,
    kick: 'four-on-floor',
    lead: true,
    summary: 'rising: the filter opens across the section and percussion thickens toward the end',
  },
  drop: {
    energy: 1.0,
    kick: 'four-on-floor',
    lead: true,
    summary: 'full energy, everything in, the lead at its most present — the payoff',
  },
  sustain: {
    energy: 0.8,
    kick: 'four-on-floor',
    lead: true,
    summary: 'hold the peak groove steady without adding anything new',
  },
  breakdown: {
    energy: 0.2,
    kick: 'none',
    lead: true,
    summary: 'kick drops out entirely; pads and lead exposed, wetter and slower-feeling',
  },
  outro: {
    energy: 0.3,
    kick: 'half-time',
    lead: false,
    summary: 'thin out, half-time kick, clear the way for what follows',
  },
};

export const ROLE_NAMES = Object.keys(SECTION_ROLES);

/**
 * The fallback arc, and the skeleton the planner is asked to vary rather than invent from
 * nothing. This shape is genre convention -- a lookup table encodes it perfectly well, and having
 * it deterministic means a failed planner call costs nothing (see PLAN.md's "never let the
 * deadline pass with nothing queued", applied to the arc).
 */
export const DEFAULT_ARC = [
  'intro',
  'build',
  'drop',
  'sustain',
  'breakdown',
  'build',
  'drop',
  'outro',
];

/**
 * A plan is an array of role names. `deterministicArc` produces one of any length by repeating
 * DEFAULT_ARC from `startIndex`, so section N always has a role even with no planner at all.
 */
export function deterministicArc(length = DEFAULT_ARC.length, startIndex = 0) {
  const out = [];
  for (let i = 0; i < Math.max(0, Math.floor(length)); i++) {
    out.push(DEFAULT_ARC[(startIndex + i) % DEFAULT_ARC.length]);
  }
  return out;
}

/**
 * Validate a plan from the model. Anything malformed is rejected wholesale rather than repaired:
 * a half-understood arc is worse than the known-good default, and the caller always has one.
 *
 * @param {unknown} plan
 * @param {{length?: number}} [opts]
 * @returns {{ok: true, plan: string[]} | {ok: false, reason: string}}
 */
export function validatePlan(plan, { length } = {}) {
  if (!Array.isArray(plan)) return { ok: false, reason: 'plan is not an array' };
  if (plan.length === 0) return { ok: false, reason: 'plan is empty' };
  if (length != null && plan.length !== length) {
    return { ok: false, reason: `plan has ${plan.length} entries, expected ${length}` };
  }
  for (const [i, role] of plan.entries()) {
    if (typeof role !== 'string' || !ROLE_NAMES.includes(role)) {
      return { ok: false, reason: `entry ${i} is not a known role: ${JSON.stringify(role)}` };
    }
  }
  // An arc with no dynamic range is not an arc. This is the one musical property worth enforcing:
  // the model reliably satisfies "plan 8 sections" with eight sustains, which is exactly the
  // flatness the planner exists to remove.
  const energies = plan.map((r) => SECTION_ROLES[r].energy);
  if (Math.max(...energies) - Math.min(...energies) < 0.5) {
    return {
      ok: false,
      reason:
        'the arc has almost no dynamic range — its highest and lowest energy are nearly the ' +
        'same. An arc needs a genuine low point and a genuine peak.',
    };
  }
  return { ok: true, plan };
}

/** The role for absolute section index `n`, wrapping the plan. Never returns undefined. */
export function roleAt(plan, n) {
  const arc = Array.isArray(plan) && plan.length ? plan : DEFAULT_ARC;
  const name = arc[((n % arc.length) + arc.length) % arc.length];
  return ROLE_NAMES.includes(name) ? name : 'sustain';
}

/** Role name plus its definition, for the renderer and the prompt. */
export function roleSpec(name) {
  return SECTION_ROLES[name] ?? SECTION_ROLES.sustain;
}

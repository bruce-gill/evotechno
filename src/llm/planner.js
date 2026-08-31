// The arrangement planner's prompt and response parsing.
//
// This is a SECOND, much rarer call than the section renderer: once per plan (~8 sections)
// instead of twice per section. That changes the economics enough to justify a larger model --
// see PLANNER_MODEL in server/anthropic.js -- because unlike pattern-writing, this is a reasoning
// task over history, and it runs about 1/16th as often.
//
// It is deliberately NOT given the big cached prefix. The planner needs no sample vocabulary and
// no Strudel syntax; it emits role names, not code. A separate short prompt keeps it cheap and
// keeps the renderer's cached prefix byte-stable (see src/llm/prompt.js's header).
//
// Everything it returns is validated against src/arrangement/plan.js and discarded wholesale if
// malformed -- the deterministic arc is always available, so a bad plan costs nothing.

import { ROLE_NAMES, SECTION_ROLES, DEFAULT_ARC } from '../arrangement/plan.js';

/** Compact one-line genome summary — the planner needs character, not every gene. */
function summariseGenome(genome) {
  if (!genome) return 'unknown';
  return `${genome.style} ${genome.bpm}bpm ${genome.harmonicMood} lead=${genome.leadSound}`;
}

/**
 * Build the planner request.
 *
 * @param {object} args
 * @param {number} args.length - how many sections to plan
 * @param {Array<{role?: string, genome: object, fitness: number}>} [args.recent] - most recent
 *   sections, oldest first, with the fitness they actually earned
 * @param {number} [args.startIndex] - absolute index of the first planned section, for context
 * @returns {{system: string, user: string}}
 */
export function buildPlannerMessages({ length = 8, recent = [], startIndex = 0 }) {
  const roleLines = ROLE_NAMES.map(
    (r) => `  - ${r.padEnd(10)} energy ${SECTION_ROLES[r].energy} — ${SECTION_ROLES[r].summary}`,
  );

  const system = [
    'You are the arrangement planner for a generative trance instrument that plays continuously.',
    '',
    'The instrument renders one ~32-bar section at a time and swaps them seamlessly. A genetic',
    'algorithm chooses WHAT each section is made of (tempo, timbre, harmony) from a listener\'s',
    'upvotes and skips. You do not choose that and must not try to. You choose the ARC: what role',
    'each upcoming section plays, so the music goes somewhere instead of sitting at one level.',
    '',
    'The roles available to you, and what each does to a section:',
    ...roleLines,
    '',
    'What makes an arc good:',
    '  - **A drop only lands because the sections before it held back.** A `drop` that does not',
    '    follow a `build` or a `breakdown` is just another loud section. This is the single most',
    '    important thing you control.',
    '  - **Real dynamic range.** An arc of all `sustain` is not an arc. It needs a genuine low',
    '    point (`breakdown` or `intro`) and a genuine peak (`drop`).',
    '  - **Tension takes time.** Each section is roughly a minute of listening. Two or three',
    '    sections of build before a drop is patient; six is a test of endurance.',
    '  - **Do not be mechanical.** Repeating one fixed cycle forever is its own kind of flat.',
    '    Vary where the peaks land and how long the plateaus run.',
    '',
    `A reasonable default shape, for reference: ${DEFAULT_ARC.join(' -> ')}. Improve on it for the`,
    'situation you are given; do not simply echo it back.',
    '',
    'Respond with ONLY a JSON array of role-name strings. No prose, no markdown fences, no',
    'commentary. Example of the required shape:',
    '["intro","build","drop","sustain","breakdown","build","drop","outro"]',
  ].join('\n');

  const userLines = [
    `Plan the next ${length} sections (these will be sections ${startIndex} to ${startIndex + length - 1}).`,
  ];

  if (recent.length) {
    userLines.push(
      '',
      'What has just played, oldest first, with the fitness each section earned from the listener',
      '(upvote +1, skip -2, played-to-completion +0.2 — so negative means they skipped it):',
      ...recent.map(
        (r, i) =>
          `  ${i + 1}. role=${r.role ?? 'unplanned'}  fitness=${(r.fitness ?? 0).toFixed(1)}  ${summariseGenome(r.genome)}`,
      ),
      '',
      'Use this. If the listener skipped several sections in a row, the arc is not working — ' +
        'change its shape rather than repeating it. If a drop earned a strong upvote, the build ' +
        'that set it up was doing its job.',
    );
  } else {
    userLines.push('', 'Nothing has played yet — this is a cold start.');
  }

  userLines.push('', `Respond with a JSON array of exactly ${length} role names.`);
  return { system, user: userLines.join('\n') };
}

/**
 * Parse the planner's raw text into an array of role names. Tolerates a markdown fence and
 * surrounding whitespace; everything else is the caller's problem via validatePlan.
 *
 * @param {string} text
 * @returns {{ok: true, plan: string[]} | {ok: false, reason: string}}
 */
export function parsePlannerResponse(text) {
  if (typeof text !== 'string') return { ok: false, reason: 'response was not text' };
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  // Take the outermost bracketed span, so a stray sentence around the array does not defeat us.
  const start = stripped.indexOf('[');
  const end = stripped.lastIndexOf(']');
  if (start === -1 || end === -1 || end < start) {
    return { ok: false, reason: 'no JSON array found in the response' };
  }
  try {
    return { ok: true, plan: JSON.parse(stripped.slice(start, end + 1)) };
  } catch (err) {
    return { ok: false, reason: `response was not valid JSON: ${err.message}` };
  }
}

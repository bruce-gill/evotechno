// Prompt assembly for the Haiku renderer, split exactly the way PLAN.md §5 requires:
//   - a CACHED, byte-stable prefix (cheat sheet + few-shot examples + gene vocabulary +
//     the live sample-name vocabulary), built once per server run and reused unchanged;
//   - a VOLATILE tail (the target genome, continuity context, retry feedback), built fresh
//     per request.
//
// This module takes all inputs as plain data (strings/objects) rather than reading files or
// touching any registry itself, specifically so it stays free of Node builtins and bundles for
// the browser like everything else under src/. Verify with:
//   npx esbuild src/llm/prompt.js --bundle --platform=browser --outfile=/dev/null
//
// Byte-stability is the whole point of the cached half: no timestamps, no request IDs, no
// Math.random(), and every collection that feeds into it (sample names, gene names) is sorted
// before being joined into text so two calls in the same process — or two different processes
// against the same sample pack — produce identical bytes.

import { GENES } from '../genome/schema.js';
import { FALLBACK_TEMPLATES } from '../audio/fallback.js';
import { SEED_GENOMES } from '../genome/seeds.js';

/** Deterministic, human-readable rendering of the 8-gene vocabulary. */
function describeGenes() {
  const lines = ['## Genome — the 8 genes you will be given a target value for each time', ''];
  for (const name of Object.keys(GENES).sort()) {
    const spec = GENES[name];
    if (spec.type === 'enum') {
      lines.push(`- \`${name}\` (enum): one of ${spec.values.map((v) => `"${v}"`).join(', ')}`);
    } else if (spec.type === 'int') {
      lines.push(`- \`${name}\` (integer): ${spec.min}–${spec.max}`);
    } else if (spec.type === 'float') {
      lines.push(`- \`${name}\` (float): ${spec.min}–${spec.max}`);
    }
  }
  lines.push(
    '',
    'Notes on specific genes:',
    '- `bpm` is transport tempo, set by the host — never write it into the pattern code.',
    '- `drumBank` (`TR909`/`TR808`/`TR707`/`LinnDrum`/`CR78`) is a **stylistic cue for which ' +
      'sample names to favor** (e.g. `909`, the `808*` family), NOT a literal `.bank(...)` ' +
      'argument. This sample pack has no bank namespacing — see the CRITICAL section above.',
    '- `space` maps to reverb/delay wetness (`.room()`, `.delay()`).',
    '- `grit` maps to drive/distortion/bitcrush (`.distort()`, `.crush()`, `.shape()`, `.coarse()`).',
    '- `density` has no direct control — express it via mini-notation repeat (`*n`) and rest density.',
  );
  return lines.join('\n');
}

/**
 * Few-shot examples: one per style, generated from the same skeletal fallback templates used
 * as the retry ladder's last resort, applied to the corresponding hand-authored seed genome.
 * PLAN.md: "[the fallback renderer] doubles as the few-shot examples in the LLM prompt, which
 * is why it earns its keep."
 */
function describeFewShotExamples() {
  const byStyle = new Map(SEED_GENOMES.map((g) => [g.style, g]));
  const lines = [
    '## Examples — one per style, showing valid, dirt-samples-safe patterns',
    '',
    'These are intentionally plain (skeletal) — your output can and should be more musically',
    'interesting, but every sample name it uses must come from the vocabulary list below, and',
    'it must follow the same shape: a single expression, usually `stack(...)` of layers, no',
    '`.bank(...)` calls, no tempo-setting calls.',
    '',
  ];
  for (const style of [...GENES.style.values].sort()) {
    const genome = byStyle.get(style);
    const templateFn = FALLBACK_TEMPLATES[style];
    if (!genome || !templateFn) continue; // defensive; fallback.js already asserts parity
    const code = templateFn(genome);
    lines.push(`### style: "${style}"`, '', `genome: ${JSON.stringify(genome)}`, '', code, '');
  }
  return lines.join('\n');
}

// A curated, best-effort grouping of well-known `dirt-samples` names by role, used only to give
// the model concrete "which sample for which job" guidance. This is intersected against the
// LIVE sample list below at request time — never trusted on its own — so it stays correct (and
// harmless) even if the loaded pack ever differs from the set this was authored against.
const SAMPLE_CATEGORY_HINTS = {
  kicks: ['bd', '808bd', '909', 'clubkick', 'hardkick', 'popkick', 'reverbkick', 'kicklinn'],
  'snares / claps / rims': ['sd', 'sn', 'cp', 'rs', '808sd', 'realclaps'],
  'hats / cymbals': ['hh', 'hh27', '808hc', '808oh', 'cr', 'cc'],
  toms: ['lt', 'mt', 'ht', '808lt', '808mt', '808ht', '808lc', '808mc'],
  bass: ['bass', 'bass0', 'bass1', 'bass2', 'bass3', 'bassdm', 'jvbass', 'jungbass', 'moog'],
  'breaks / loops': ['breaks125', 'breaks152', 'breaks157', 'breaks165', 'amencutup'],
  'pads / leads / melodic': ['arpy', 'casio', 'sitar', 'pluck', 'notes', 'newnotes', 'padlong', 'space'],
  'percussion / fx': ['perc', 'tabla', 'tabla2', 'click', 'tink', 'glitch', 'glitch2', 'rave', 'rave2'],
  'industrial / hardcore / noise': ['gabba', 'gabbaloud', 'gabbalouder', 'industrial', 'hardcore', 'noise', 'noise2'],
};

function describeSampleCategories(availableNames) {
  const available = new Set(availableNames);
  const lines = [];
  for (const category of Object.keys(SAMPLE_CATEGORY_HINTS).sort()) {
    const names = SAMPLE_CATEGORY_HINTS[category].filter((n) => available.has(n));
    if (names.length === 0) continue;
    lines.push(`- ${category}: ${names.join(', ')}`);
  }
  return lines.join('\n');
}

/** Sorted, deduplicated, `_base`-filtered sample-name vocabulary as flat text. */
function describeSampleVocabulary(sampleNames) {
  const names = [...new Set(sampleNames)]
    .filter((n) => n && n !== '_base')
    .sort();
  return [
    '## Sample vocabulary — the ONLY sample names you may pass to `s(...)` / `.sound(...)`',
    '',
    'This is the complete, live list of sample names registered from the loaded pack ' +
      '(`github:tidalcycles/dirt-samples`). Any name not in this list will resolve to nothing ' +
      'and render silently — no error, just missing audio. Do not invent names, do not guess ' +
      'plausible drum-machine names, and do not add a `.bank(...)` prefix to any of them.',
    '',
    'A rough guide to which of these fit which role (use this to translate `drumBank`, ' +
      '`style`, and `bassCharacter` into concrete sample choices — e.g. a `TR808` cue plus ' +
      '`acid303` bass character suggests the `808bd`/`808hc` kit with `jvbass` for the bass ' +
      'line; an `industrial` style suggests the `gabba`/`industrial`/`hardcore` group):',
    '',
    describeSampleCategories(names),
    '',
    'Full list (this is the authority — if a name is not here, it does not exist in this pack):',
    '',
    names.join(', '),
  ].join('\n');
}

/**
 * Build the cached, byte-stable system prefix.
 *
 * @param {object} args
 * @param {string[]} args.sampleNames - every registered sample name, read from soundMap at
 *   server startup (PLAN.md §5: "the cached system prefix must include the actual list of
 *   available sample names ... Enumerate soundMap at startup").
 * @param {string} args.cheatSheetText - the vendored contents of docs/strudel-cheatsheet.md.
 * @returns {string}
 */
export function buildCachedPrefix({ sampleNames, cheatSheetText }) {
  if (!Array.isArray(sampleNames)) {
    throw new Error('buildCachedPrefix requires sampleNames (array of strings)');
  }
  if (typeof cheatSheetText !== 'string' || cheatSheetText.length === 0) {
    throw new Error('buildCachedPrefix requires non-empty cheatSheetText');
  }
  return [
    'You are the pattern renderer inside a generative techno instrument. You receive an 8-gene ' +
      'genome describing one ~32-bar section and must respond with Strudel pattern code that ' +
      'expresses it. You never choose the genome — a genetic algorithm outside this ' +
      'conversation owns that; you only render.',
    '',
    cheatSheetText.trim(),
    '',
    describeGenes(),
    '',
    describeSampleVocabulary(sampleNames),
    '',
    describeFewShotExamples(),
  ].join('\n');
}

/** Canonical, sorted-key JSON so two calls with an identical genome produce identical text. */
function canonicalGenomeJSON(genome) {
  const sorted = Object.keys(genome)
    .sort()
    .reduce((acc, k) => {
      acc[k] = genome[k];
      return acc;
    }, {});
  return JSON.stringify(sorted);
}

/**
 * Describe a validation failure for the one retry PLAN.md §5 allows, naming the specific
 * problem (and the offending sample names, when that was the cause) so the model has concrete,
 * actionable feedback rather than a generic "try again".
 *
 * @param {object} failure
 * @param {'stage1'|'stage2'} failure.stage
 * @param {string} [failure.reason] - validate.js rejection reason (stage1)
 * @param {string[]} [failure.missing] - unresolvable sample names (stage2)
 */
export function describeRetryFeedback(failure) {
  if (!failure) return '';
  if (failure.stage === 'stage2') {
    const missing = failure.missing ?? [];
    return [
      '',
      '## Your previous attempt failed validation (stage 2: sample resolution)',
      '',
      `The following sample name(s) do not exist in the loaded pack and produced silent, ` +
        `unresolvable events: ${missing.map((n) => `"${n}"`).join(', ')}.`,
      'This is very likely a `.bank(...)` call (this pack has none) or an invented name. ' +
        'Rewrite the pattern using only names from the sample vocabulary list above.',
    ].join('\n');
  }
  // stage1
  const reasonText =
    {
      'evaluate-threw': 'the code threw an error when evaluated (a JavaScript or mini-notation syntax error).',
      'not-a-pattern': 'the code did not evaluate to a Strudel Pattern.',
      'queryarc-threw': 'querying the pattern for events threw an error.',
      'zero-events': 'the pattern evaluated fine but produced zero audible events (e.g. all rests).',
    }[failure.reason] ?? `validation failed (${failure.reason ?? 'unknown reason'}).`;
  return [
    '',
    '## Your previous attempt failed validation (stage 1: pattern evaluation)',
    '',
    `Reason: ${reasonText}`,
    'Rewrite the pattern so it is valid JavaScript, valid Strudel mini-notation, and produces ' +
      'at least one audible event per cycle.',
  ].join('\n');
}

/**
 * Build the volatile, per-request user turn: target genome, continuity context, bar count, and
 * (on the single retry) the specific validation failure to fix.
 *
 * @param {object} args
 * @param {object} args.genome - target genome for this section
 * @param {object|null} [args.previousGenome] - previous section's genome, for continuity
 * @param {string|null} [args.previousCode] - previous section's pattern code, for continuity
 * @param {number} [args.barCount] - bars in this section
 * @param {{stage: 'stage1'|'stage2', reason?: string, missing?: string[]}|null} [args.retryFeedback]
 * @returns {string}
 */
export function buildUserMessage({
  genome,
  previousGenome = null,
  previousCode = null,
  barCount = 32,
  retryFeedback = null,
}) {
  if (!genome || typeof genome !== 'object') {
    throw new Error('buildUserMessage requires a genome object');
  }
  const lines = [
    `Render this ${barCount}-bar section.`,
    '',
    `Target genome: ${canonicalGenomeJSON(genome)}`,
  ];
  if (previousGenome && previousCode) {
    lines.push(
      '',
      'For continuity, here is the previous section (this new section follows it directly — ' +
        'reuse compatible sample/instrument choices where it makes musical sense, but always ' +
        'prioritize expressing the TARGET genome above):',
      '',
      `Previous genome: ${canonicalGenomeJSON(previousGenome)}`,
      '',
      'Previous pattern code:',
      previousCode,
    );
  } else {
    lines.push('', 'This is the first section — there is no previous genome or code.');
  }
  const feedback = describeRetryFeedback(retryFeedback);
  if (feedback) lines.push(feedback);
  lines.push('', 'Respond with only the pattern code, per the output contract above.');
  return lines.join('\n');
}

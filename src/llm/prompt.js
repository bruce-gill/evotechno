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
//
// TWO-CALL SECTION GENERATION (post-mush-fix redesign). A single Haiku call asked to produce an
// entire section (drums + chords + melody + movement all at once) reliably produced mush with no
// discernible beat — density and "movement" got conflated, and a worked example that wrapped
// `.every`/`.degradeBy` around the whole `stack(...)` taught the model to randomly delete the
// kick. The fix is architectural, not just a prompt tweak: each section is now rendered by TWO
// sequential Haiku calls —
//   - Call A ("FOUNDATION"): drums + a simple chord progression + at most one movement element.
//   - Call B ("MELODY"): given Call A's code as context, one simple monophonic line on top.
// combined server-side as `stack(foundationCode, melodyCode)` (see server/anthropic.js).
//
// THE CACHED PREFIX BELOW IS BYTE-IDENTICAL FOR BOTH CALLS — this is load-bearing for cost, not
// just tidiness. Haiku 4.5's minimum cacheable prefix is 4096 tokens; if the prefix differs
// between call A and call B even by one byte, the cache misses on call B and the whole section
// costs roughly double, silently (no error, no warning — see test/promptCacheSize.test.js's
// header for the mechanics). So `buildCachedPrefix` below describes BOTH roles' contracts
// generically ("FOUNDATION contract" / "MELODY contract") as reference material present on every
// call regardless of which role is active. The one thing that actually says "you are writing the
// X for THIS request" lives exclusively in the volatile per-call user message —
// `buildFoundationUserMessage` / `buildMelodyUserMessage` below — which is exactly the part that
// is allowed, even expected, to differ between call A and call B.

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
    '- `leadSound` (`supersaw`/`saw`/`square`/`triangle`/`pluck`) is the LITERAL argument to ' +
      '`.sound(...)` for the melody/lead layer (MELODY call) and, where a chord layer exists ' +
      '(FOUNDATION call), that layer too — write it exactly as given, e.g. `leadSound: ' +
      '"supersaw"` in the target genome means `.sound("supersaw")` in your code. ' +
      '`supersaw`/`saw`/`square`/`triangle` are synth oscillator voices (registered via ' +
      '`registerSynthSounds()` — real, resolvable names; see the sample vocabulary below); ' +
      '`pluck` is a `dirt-samples` sample. Never substitute a different sound for the target ' +
      'genome\'s `leadSound` value.',
    '- **Gene values are NOT effect parameters. Never pass a gene value straight into an ' +
      'effect.** Each gene spans 0..1, but the musically usable range of each effect is much ' +
      'narrower. Map the gene across the range below and never exceed the stated maximum, even ' +
      'at gene value 1.0:',
    '  - `space` 0..1 -> `.room()` 0..0.35 and `.delay()` 0..0.25. **Never above 0.35 room.** ' +
      'Sections are 32 bars and swap seamlessly into each other; a long reverb or feedback delay ' +
      'tail rings past the boundary and smears the next section, which sounds like the previous ' +
      'pattern failed to stop. Keep tails shorter than one bar.',
    '  - `brightness` 0..1 -> `.lpf()` **as a filter CUTOFF FREQUENCY IN HZ, not a 0..1 ' +
      'fraction** — map it to roughly 300..4000: brightness=0 -> `.lpf(300)` (dark/closed), ' +
      'brightness=1 -> `.lpf(4000)` (bright/open). **`brightness` means filter movement, never ' +
      'distortion** — this is trance, not techno; do NOT reach for `.distort()`/`.crush()`/' +
      '`.shape()` to express it. A slow filter sweep (see MOVEMENT below) is the idiomatic way ' +
      'to spend this gene, applied to the chord/lead layer.',
    '  At the top of a gene\'s range the result should read as "characterful", never as ' +
      'broken, buried, or painful. If in doubt, use less.',
    '',
    '## The two-call architecture — read this before anything else',
    '',
    'Every section is generated by TWO separate requests to you, run back to back. Call A writes',
    'the FOUNDATION (drums + chord bed); its output is then handed back to you in Call B to write',
    'the MELODY that sits on top. The part of each request below this cached material always',
    'states, in its own opening heading, which of the two roles applies THIS time, and gives the',
    'specific target genome. Both roles\' full contracts are defined here so you have them',
    'regardless of which one is active:',
    '',
    '### FOUNDATION contract',
    '',
    'Write the rhythmic and harmonic bed for one ~32-bar section: a drum pattern plus a simple,',
    '4-chord progression underneath. Respond with ONE `stack(...)` expression containing EXACTLY',
    'these four layers and nothing else — no melody, no separate bass line:',
    '  1. kick',
    '  2. hats',
    '  3. one percussion or clap element',
    '  4. one chord element (the 4-chord progression)',
    'At most ONE slow movement element for the whole section (see MOVEMENT below) — the default,',
    'best choice is a slow filter sweep on the chord layer.',
    '',
    '### MELODY contract',
    '',
    'You will be given the completed foundation\'s pattern code plus the chord tones it uses.',
    'Write exactly ONE simple, monophonic melody line — a hook, not a solo — that fits over those',
    'chords, in the same `harmonicMood` key (see below). Respond with a single expression for the',
    'melody line ONLY: do not repeat, wrap, or modify the foundation code, do not wrap your',
    'answer in `stack(...)`, do not add drums or a second voice. The two are combined into',
    '`stack(foundationCode, melodyCode)` automatically after you respond — you never see or',
    'produce that combination yourself.',
    '',
    'RULE — **the beat is sacred, and it applies PER STYLE, with exactly one exception**',
    '(FOUNDATION only). This is trance/EDM: **four-on-the-floor, literally** — a kick on EVERY',
    'beat, all four of them, every bar. This is the single most important rhythmic property of',
    'the genre and it is NOT a style-dependent stylistic choice: `uplifting`, `progressive`,',
    '`psy`, `tech-trance`, `anthem`, `deep`, and `hard-dance` ALL require the literal',
    'four-on-the-floor pattern below, no exceptions. `dreamy` is the ONE exception — it is the',
    'chill/ambient-trance end of the spectrum and may use a sparser, half-time kick instead.',
    '',
    '  CORRECT for every style except `dreamy` (this is what you must write):',
    '    `s("bd*4")`   (equivalently `s("bd bd bd bd")` — a kick on all four beats)',
    '  INCORRECT for every style except `dreamy` (do NOT write this even though it looks like',
    '  a reasonable kick pattern):',
    '    `s("bd ~ ~ ~ bd ~ ~ ~")`   (only 2 hits/bar — this is a techno/dub-techno half-time',
    '    feel, not trance, and is the single most common mistake made here)',
    '',
    'Check the target genome\'s `style` value before writing the kick line: if it is anything',
    'other than `"dreamy"`, the kick MUST be `s("bd*4")` (density/hats/percussion can still vary',
    'the kick\'s gain or add ghost hits elsewhere, but the four main beats always land). Only for',
    '`"dreamy"` may you use a sparser pattern such as `s("bd ~ ~ ~ bd ~ ~ ~")`.',
    '',
    'Write the kick as this plain, steady pattern and then LEAVE IT ALONE:',
    '  - NEVER wrap the kick in `.degradeBy()`, `.sometimesBy()`, or `.every(...)`.',
    '  - NEVER apply `.degradeBy()`, `.sometimesBy()`, or `.every(...)` to the whole',
    '    `stack(...)` either — that randomly deletes the kick along with everything else. This is',
    '    the single most common way a section has ended up sounding like mush with no',
    '    distinguishable beat. Do not do it, even for "movement" or "variation".',
    'A listener must be able to nod along within two bars, always.',
    '',
    'RULE — **layer budget.** FOUNDATION is exactly 4 layers (see contract above); MELODY is',
    'exactly 1 layer. That is the whole section — 5 layers total, always. Do not add a 5th',
    'foundation layer, do not double up the chord element, do not write a second melodic voice,',
    'even when the genome\'s `density` is high. High `density` means busier hats/percussion',
    'inside the existing layers, never more layers.',
    '',
    'RULE — **movement is ONE element, not everything.** A one- or two-bar pattern repeats ~32',
    'times per section and can get boring, but the fix is NOT more layers or more randomness —',
    'that produces exactly the mush the beat-is-sacred rule warns about. Pick AT MOST one:',
    '  - **A slow filter sweep** (the default, best choice):',
    '    `.lpf(sine.range(500, 2500).slow(16))` on the chord layer. `.slow(8..32)` so it spans',
    '    the section rather than wobbling every bar.',
    '  - **A chord progression that itself changes** across the section is already "movement" on',
    '    its own — you do not also need a filter sweep stacked on top of it.',
    'If in doubt, use the filter sweep alone on the chords and leave everything else static. A',
    'simple groove with one slowly opening filter beats a busy pattern every time.',
    '',
    'RULE — **trance/EDM flavour, not techno.** Four-on-the-floor kick, clear and uplifting, one',
    'simple memorable chord hook, minimal reverb (see `space` guidance above — never more than a',
    'light send). The classic offbeat trance pulse comes from ONE of these, not both at once:',
    '  - offbeat open hats, e.g. `s("hh*4, ~ 808oh ~ 808oh")`, or',
    '  - offbeat chord stabs — place the chord hits on the off-beat rather than sustaining',
    '    through the bar, e.g. `note("~ [0,3,7] ~ [0,3,7]")` instead of a chord on every beat.',
    'Pick one; do not add a layer just to get both.',
    '',
    'MELODY notes. Keep it monophonic and simple — it is a hook, not a solo. Use rests (`~`) so',
    'it breathes; a note on every single step reads as busy rather than catchy.',
    '',
    '**`.scale()` does not exist in this Strudel version — it throws.** Write scale degrees and',
    'chords as explicit semitone offsets in `note()`, choosing the interval set from',
    '`harmonicMood`:',
    '  - `minor`          -> 0 2 3 5 7 8 10',
    '  - `harmonic-minor` -> 0 2 3 5 7 8 11   (the raised 7th is the character — use it in a',
    '      cadence or a melodic run for the Eastern-tinged/psy flavour)',
    '  - `dorian`         -> 0 2 3 5 7 9 10   (the natural 6th is the character)',
    '  - `lydian`         -> 0 2 4 6 7 9 11   (the raised 4th is the character — this is what',
    '      makes it read as "dreamy"/airy rather than plain major; use it)',
    'Stay in one key for the section. Octave shifts are +/-12. Write a chord as a bracketed,',
    'comma-separated group of semitones, e.g. `[0,3,7]` for a triad on the root; alternate one',
    'chord per cycle with `<...>`: `note("<[0,3,7] [0,3,7] [8,0,3] [0,3,7]>")` is a simple',
    '4-chord progression.',
    '',
    '`density` controls how much is happening, but even at density 1.0 the pulse must stay',
    'obvious. High density means busier hats and percussion, NOT a buried kick and not extra',
    'layers beyond the layer budget above.',
    '',
    'Worked example — FOUNDATION for a genome with `style: "uplifting"`, `leadSound: "supersaw"`',
    '(the kick is untouched and literal four-on-the-floor because the style is not `dreamy`; the',
    'only movement is the slow filter sweep on the chords, expressing `brightness` as `.lpf()` in',
    'Hz per the gene notes above, never as distortion; the chord layer uses `leadSound` verbatim',
    'as the `.sound(...)` argument; the offbeat open hats supply the trance pulse):',
    '  stack(',
    '    s("bd*4").gain(0.95),',
    '    s("hh*4, ~ 808oh ~ 808oh").gain(0.3),',
    '    s("~ cp ~ cp").gain(0.5),',
    '    note("<[0,3,7] [0,3,7] [8,0,3] [0,3,7]>").sound("supersaw")',
    '      .lpf(sine.range(500,2500).slow(16)).gain(0.4)',
    '  )',
    '',
    'Worked example — MELODY for the same genome (a simple hook over the chords above,',
    'monophonic, uses rests, no `stack(...)`, no drums; the melody line also uses `leadSound`',
    'verbatim as its `.sound(...)` argument):',
    '  note("0 ~ 3 5 ~ 7 5 3").sound("supersaw").gain(0.5)',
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

// A curated, best-effort grouping of well-known sample/sound names by role, used only to give
// the model concrete "which sample for which job" guidance. This is intersected against the
// LIVE sample list below at request time — never trusted on its own — so it stays correct (and
// harmless) even if the loaded pack ever differs from the set this was authored against. Two
// SOURCES are mixed in here since Task 1 of the trance retarget (PLAN.md §2): most entries are
// `dirt-samples` samples, but the "synth leads" category is oscillator voices from
// `registerSynthSounds()` (re-exported from `superdough`) — both resolve through the same
// `soundMap` / stage-2 check, so no distinction is needed downstream, only in this grouping.
const SAMPLE_CATEGORY_HINTS = {
  kicks: ['bd', '808bd', '909', 'clubkick', 'hardkick', 'popkick', 'reverbkick', 'kicklinn'],
  'snares / claps / rims': ['sd', 'sn', 'cp', 'rs', '808sd', 'realclaps'],
  'hats / cymbals': ['hh', 'hh27', '808hc', '808oh', 'cr', 'cc'],
  toms: ['lt', 'mt', 'ht', '808lt', '808mt', '808ht', '808lc', '808mc'],
  bass: ['bass', 'bass0', 'bass1', 'bass2', 'bass3', 'bassdm', 'jvbass', 'jungbass', 'moog'],
  'breaks / loops': ['breaks125', 'breaks152', 'breaks157', 'breaks165', 'amencutup'],
  'pads / leads / melodic (samples)': ['arpy', 'casio', 'sitar', 'pluck', 'notes', 'newnotes', 'padlong', 'space'],
  'synth leads (oscillators, via registerSynthSounds — these are the `leadSound` gene\'s values)':
    ['sawtooth', 'saw', 'square', 'triangle', 'sine', 'supersaw'],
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
    'This is the complete, live list of registered sound names from TWO sources: the loaded ' +
      'sample pack (`github:tidalcycles/dirt-samples`) AND the synth oscillator voices added by ' +
      '`registerSynthSounds()` (`sawtooth`/`saw`/`square`/`triangle`/`sine`/`supersaw` — these ' +
      'are the `leadSound` gene\'s values). Any name not in this list will resolve to nothing ' +
      'and render silently — no error, just missing audio. Do not invent names, do not guess ' +
      'plausible drum-machine or synth-voice names, and do not add a `.bank(...)` prefix to ' +
      'any of them.',
    '',
    'A rough guide to which of these fit which role (use this to translate `leadSound`, ' +
      '`style`, and `bassCharacter` into concrete sample choices — e.g. `leadSound: "supersaw"` ' +
      'means `.sound("supersaw")` verbatim for the lead/chord layer; `bassCharacter: ' +
      '"rolling-16th"` suggests `jvbass` for a continuous rolling bassline; a `hard-dance` style ' +
      'suggests fuller-gain, brighter kits):',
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
    'You are the pattern renderer inside a generative trance/EDM instrument. You receive an ' +
      '8-gene genome describing one ~32-bar section and must respond with Strudel pattern code ' +
      'that expresses it. You never choose the genome — a genetic algorithm outside this ' +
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
 * Extract the distinct semitone offsets (chord tones) used inside every `note("...")` call in a
 * pattern — used to tell the MELODY call what the FOUNDATION's chord layer is voiced with, "so
 * it does not clash" (the two-call design's requirement). Deliberately a plain regex scan, not a
 * real parse: the FOUNDATION contract guarantees at most one tonal (chord) element and forbids a
 * separate bass line, so every number found inside a `note("...")` string in FOUNDATION code
 * belongs to the chord layer. Pure text processing — no imports — so this stays bundleable for
 * the browser and safe to call on untrusted model output (it can't throw on malformed code; it
 * just finds nothing).
 *
 * @param {string} code - pattern code (normally the FOUNDATION call's validated output)
 * @returns {number[]} distinct semitone offsets, ascending
 */
export function extractChordTones(code) {
  if (typeof code !== 'string' || code.length === 0) return [];
  const tones = new Set();
  // Matches note("..."), note('...'), note(`...`) — non-greedy, same-quote-closed.
  const noteCallRe = /note\((["'`])((?:(?!\1)[\s\S])*)\1\)/g;
  let m;
  while ((m = noteCallRe.exec(code)) !== null) {
    const inner = m[2];
    for (const numMatch of inner.matchAll(/-?\d+/g)) {
      tones.add(Number(numMatch[0]));
    }
  }
  return [...tones].sort((a, b) => a - b);
}

/**
 * Build the volatile, per-request user turn for Call A (FOUNDATION): target genome, continuity
 * context, bar count, and (on the single retry) the specific validation failure to fix.
 *
 * This is the ONLY place the "you are writing the FOUNDATION right now" instruction lives — the
 * cached prefix describes the FOUNDATION contract generically (present on every call, foundation
 * or melody, so the prefix stays byte-identical) but never says "do it now". See the file header.
 *
 * @param {object} args
 * @param {object} args.genome - target genome for this section
 * @param {object|null} [args.previousGenome] - previous section's genome, for continuity
 * @param {string|null} [args.previousCode] - previous section's COMBINED pattern code, for continuity
 * @param {number} [args.barCount] - bars in this section
 * @param {{stage: 'stage1'|'stage2', reason?: string, missing?: string[]}|null} [args.retryFeedback]
 * @returns {string}
 */
export function buildFoundationUserMessage({
  genome,
  previousGenome = null,
  previousCode = null,
  barCount = 32,
  retryFeedback = null,
}) {
  if (!genome || typeof genome !== 'object') {
    throw new Error('buildFoundationUserMessage requires a genome object');
  }
  const lines = [
    '## Your task: FOUNDATION',
    '',
    `Render the FOUNDATION (per the FOUNDATION contract above) for this ${barCount}-bar section.`,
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
      'Previous section pattern code (foundation + melody already combined):',
      previousCode,
    );
  } else {
    lines.push('', 'This is the first section — there is no previous genome or code.');
  }
  const feedback = describeRetryFeedback(retryFeedback);
  if (feedback) lines.push(feedback);
  lines.push(
    '',
    'Respond with only the FOUNDATION pattern code (per the FOUNDATION contract and the output ' +
      'contract above) — no melody, no markdown fences, no commentary.',
  );
  return lines.join('\n');
}

/**
 * Build the volatile, per-request user turn for Call B (MELODY): the target genome, the
 * FOUNDATION call's already-validated code (for context and so the melody doesn't clash), the
 * chord tones extracted from it, and (on the single retry) the specific validation failure to
 * fix. Same byte-identical cached prefix as the FOUNDATION call — see the file header.
 *
 * @param {object} args
 * @param {object} args.genome - target genome for this section (mainly `harmonicMood` matters here)
 * @param {string} args.foundationCode - the FOUNDATION call's validated pattern code
 * @param {number} [args.barCount] - bars in this section
 * @param {{stage: 'stage1'|'stage2', reason?: string, missing?: string[]}|null} [args.retryFeedback]
 * @returns {string}
 */
export function buildMelodyUserMessage({
  genome,
  foundationCode,
  barCount = 32,
  retryFeedback = null,
}) {
  if (!genome || typeof genome !== 'object') {
    throw new Error('buildMelodyUserMessage requires a genome object');
  }
  if (typeof foundationCode !== 'string' || foundationCode.length === 0) {
    throw new Error('buildMelodyUserMessage requires foundationCode');
  }
  const tones = extractChordTones(foundationCode);
  const tonesText = tones.length > 0 ? tones.join(', ') : '(none found — infer from the code below)';
  const lines = [
    '## Your task: MELODY',
    '',
    `Write the MELODY (per the MELODY contract above) for this ${barCount}-bar section, to sit ` +
      'on top of the FOUNDATION below. Do not repeat, wrap, or modify the foundation code — ' +
      'respond with only the melody line.',
    '',
    `Target genome: ${canonicalGenomeJSON(genome)}`,
    '',
    `Chord tones already in use by the foundation's chord layer (semitone offsets): ${tonesText}. ` +
      'Write your melody in the same key and avoid ugly clashes against these, or resolve into ' +
      'them deliberately.',
    '',
    'Foundation pattern code (already validated, already playing beneath your melody — for ' +
      'context only, do not repeat it in your response):',
    foundationCode,
  ];
  const feedback = describeRetryFeedback(retryFeedback);
  if (feedback) lines.push(feedback);
  lines.push(
    '',
    'Respond with only the MELODY pattern code (per the MELODY contract and the output contract ' +
      'above) — a single monophonic expression, no `stack(...)`, no drums, no markdown fences, ' +
      'no commentary.',
  );
  return lines.join('\n');
}

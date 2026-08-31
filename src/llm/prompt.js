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
import { roleSpec } from '../arrangement/plan.js';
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
    'Write the rhythmic and harmonic bed for one ~32-bar section: drums, a bassline, and a simple,',
    '4-chord progression. Respond with ONE `stack(...)` expression containing EXACTLY these four',
    'layers and nothing else — no melody line (that is the MELODY call\'s job):',
    '  1. kick',
    '  2. hats AND clap/percussion TOGETHER in one layer — mini-notation stacks with a comma, so',
    '     `s("hh*8, ~ cp ~ cp")` is ONE layer holding both. Write it this way; do not spend two',
    '     layers on it.',
    '  3. bass — REQUIRED, and voiced per the genome\'s `bassCharacter` (see the gene notes).',
    '     Trance is built on the interplay of kick and bass; a section without one is not this',
    '     genre. Use a bass sample (`jvbass`, `bass0`-`bass3`, `bassdm`, `jungbass`, `moog`) or a',
    '     `sine`/`square` oscillator, in the bass register (MIDI 36-48).',
    '  4. one chord element (the 4-chord progression)',
    'At most ONE slow movement element for the whole section (see MOVEMENT below) — the default,',
    'best choice is a slow filter sweep on the chord layer.',
    '',
    '### Section-role contract',
    '',
    'Every section is rendered with a ROLE, given in the request below the cached material. A',
    'section is one moment in a longer arc, not a self-contained track: a drop only lands because',
    'the sections before it held back. Honour the role even when it means writing something less',
    'immediately impressive than you could — a breakdown that refuses to drop the kick destroys',
    'the drop that follows it.',
    '',
    '  - `intro`     — establish the groove. Four-on-the-floor, but reserved: filter closed-ish,',
    '                  no lead (the MELODY call is skipped for this role), nothing showy.',
    '  - `build`     — rising. The filter should OPEN across the section (a slow `.lpf()` sweep',
    '                  upward is the whole point here) and percussion thickens toward the end.',
    '  - `drop`      — the payoff. Full energy, everything in, lead at its most present. Do not',
    '                  hold anything back; this is the section the arc has been paying for.',
    '  - `sustain`   — hold the peak. Keep the energy of a drop without introducing anything new.',
    '  - `breakdown` — **NO KICK AT ALL.** Drop it entirely. Pads and lead exposed, more space',
    '                  (`.room`/`.delay` toward the top of their allowed range). This is the',
    '                  section that makes the next drop work; it must genuinely feel like a',
    '                  release of tension, not a slightly quieter version of the same thing.',
    '  - `outro`     — thin out. Half-time kick, drop the lead, clear the way.',
    '',
    'The role changes HOW the genome is voiced. It never overrides the genome itself — `bpm`,',
    '`leadSound`, `harmonicMood` and the rest still say what this section is made of.',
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
    'Write the melody as a loop that plays THROUGHOUT the section. Where the hook enters and',
    'leaves is handled for you: the combination step applies a section-level gain envelope that',
    'holds the lead silent for the first eighth of the section and clears it out before the end.',
    'So do NOT write your own long silences, intro rests, or fade to arrange the line in time —',
    'you would be arranging it twice and the hook would barely appear. Short rests WITHIN the',
    'phrase, to make it breathe, are still exactly what you want.',
    '',
    'RULE — **the beat is sacred** (FOUNDATION only). This is trance/EDM: **four-on-the-floor,',
    'literally** — a kick on EVERY beat, all four of them, every bar. This is the single most',
    'important rhythmic property of the genre and it is NOT a stylistic choice: `uplifting`,',
    '`progressive`, `psy`, `tech-trance`, `anthem`, `deep`, and `hard-dance` ALL require the',
    'literal four-on-the-floor pattern below.',
    '',
    'There are exactly TWO ways out of it, and neither is yours to choose freely:',
    '  1. `style: "dreamy"` — the chill/ambient-trance end of the spectrum, which may use a',
    '     sparser half-time kick instead.',
    '  2. **The SECTION ROLE says so** (see the section-role contract below). A `breakdown` has NO',
    '     kick at all and an `outro` is half-time. Those are arrangement instructions handed to',
    '     you, not judgement calls — when the role names a kick treatment, it wins outright.',
    'Absent one of those two, write the literal four-on-the-floor.',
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
    'RULE — **layer budget.** FOUNDATION is exactly 4 layers (kick / hats+clap / bass / chords);',
    'MELODY is exactly 1 layer. That is the whole section — 5 layers total, always. Do not add a',
    '5th foundation layer, do not double up the chord element, do not write a second melodic',
    'voice, even when the genome\'s `density` is high. High `density` means busier hats and',
    'percussion INSIDE the existing layers, never more layers. Note that layer 2 already carries',
    'both hats and clap via the comma — that is the model for spending density: more inside a',
    'layer, not another layer.',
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
    '    through the bar, e.g. `note("~ [48,51,55] ~ [48,51,55]")` instead of a chord every beat.',
    'Pick one; do not add a layer just to get both.',
    '',
    'RULE — **write a FOUR-BAR PHRASE, not a one-bar loop.** This is the difference between a',
    'hook and a jingle. A single bar repeated is heard ~20 times in a row within one section, and',
    'nothing survives that. Write four bars that go somewhere together, as an alternation of',
    'bracketed bars — Strudel plays one bracket per bar:',
    '    note("<[bar1] [bar2] [bar3] [bar4]>")',
    'Give the four bars distinct jobs, so the phrase has an arc:',
    '  1. **statement** — the idea. The most memorable bar; it is what a listener would hum.',
    '  2. **answer** — a reply to it. Related, but resolving differently; often lower.',
    '  3. **departure** — go somewhere new: the highest note of the phrase usually lives here,',
    '     or the rhythm shifts. This is what stops the phrase feeling like a loop.',
    '  4. **resolution** — come home. Frequently sparser than the others, landing on a chord',
    '     tone and leaving space before the phrase begins again.',
    'The four bars must NOT be four copies of one idea, and must not be four unrelated fragments.',
    'Do not reuse the bar-role wording above as literal notes — it describes shape, not pitches;',
    'derive the actual notes from this section\'s `harmonicMood` and chord tones.',
    '',
    'RULE — **the melody\'s step count IS its rhythm. Each bar uses exactly 8 or 16 steps.**',
    'A top-level sequence of N steps divides ONE BAR into N equal parts. So `note("a b c")` is',
    'triplets, and a 17-step line is a seventeen-tuplet — against a four-on-the-floor kick that is',
    'not "slightly loose", it is arithmetically incapable of landing on the beat, and it sounds',
    'rushed and wrong. This is the most common and most damaging mistake made here.',
    '  - Write each BAR with exactly **8 steps** (8th notes) or **16 steps** (16ths). Nothing',
    '    else. Not 12, not 17, not 20. The count is per bracketed bar, not per phrase.',
    '  - Control the RHYTHM with `~` rests, never by changing the number of steps. To play on',
    '    beats 1 and 3 of an 8-step bar, write `note("72 ~ ~ ~ 75 ~ ~ ~")` — still 8 steps.',
    '  - Count your steps before you answer. `~` counts as a step.',
    '',
    'MELODY notes. Keep it monophonic and simple — it is a hook, not a solo: **at most 8 sounding',
    'notes in any one bar, and every bar needs at least 2 `~` rests**. Fewer notes is usually',
    'better; a bar that plays on nearly every step reads as busy rather than catchy. Space is what',
    'makes a hook singable, and it is what lets the four bars read as a phrase rather than a run.',
    '',
    'RULE — **the lead must cut through the chords.** Both layers are voiced with `leadSound`, so',
    'if they also share a register and a gain the hook disappears into the pad and the section',
    'sounds like it has no melody at all. Separate them on BOTH axes, every time:',
    '  - register: chords 48-64, melody 67-84 (roughly an octave apart — see the MIDI rule below)',
    '  - gain + filter: the chord layer sits BACK (gain ~0.35-0.45, and its `.lpf()` is what',
    '    `brightness` drives); the melody sits FORWARD (gain ~0.55-0.7, and no low `.lpf()` on it',
    '    — filtering the lead is what buries it).',
    '',
    'RULE — **`note()` is ABSOLUTE MIDI. Never write bare small numbers.** This is the single',
    'easiest way to produce a section that is silent rather than merely wrong. MIDI 36 is C3 and',
    'is the neutral reference for BOTH kinds of sound: an oscillator sounds the number directly',
    '(36 = 65.4 Hz), and a sample is repitched by `note - 36` semitones. So `note("0 3 5 7")` —',
    'which looks like a perfectly sensible minor tetrachord — puts an oscillator at 9.7-12.2 Hz,',
    'below the floor of human hearing, and drops a sample about 33 semitones into the same mud.',
    'It is inaudible. Write pitches in these registers, ALWAYS as absolute MIDI numbers:',
    '  - bass          -> 36-48   (C3-C4)',
    '  - chords / pads -> 48-64   (C4-E5)',
    '  - melody / lead -> 67-84   (G5-C7)',
    'The melody MUST sit above the chord layer — roughly an octave above — or it is masked by the',
    'pad and cannot be heard as a hook.',
    '',
    '**`.scale()` does not exist in this Strudel version — it throws.** Pick the interval set for',
    '`harmonicMood` and ADD IT TO A ROOT in the register you want:',
    '  - `minor`          -> 0 2 3 5 7 8 10',
    '  - `harmonic-minor` -> 0 2 3 5 7 8 11   (the raised 7th is the character — use it in a',
    '      cadence or a melodic run for the Eastern-tinged/psy flavour)',
    '  - `dorian`         -> 0 2 3 5 7 9 10   (the natural 6th is the character)',
    '  - `lydian`         -> 0 2 4 6 7 9 11   (the raised 4th is the character — this is what',
    '      makes it read as "dreamy"/airy rather than plain major; use it)',
    'Worked through: `minor` on a chord root of 48 gives the triad `[48,51,55]` and the 7th chord',
    '`[48,51,55,58]`. The SAME intervals for a melody sit on root 72: `72 74 75 79`.',
    'Stay in one key for the section. Octave shifts are +/-12. Write a chord as a bracketed,',
    'comma-separated group of absolute MIDI numbers, e.g. `[48,51,55]` for a minor triad on C4;',
    'alternate one chord per cycle with `<...>`:',
    '`note("<[48,51,55] [48,51,55] [56,48,51] [53,56,48]>")` is a simple 4-chord progression.',
    'The progression must actually MOVE: at least THREE of the four chords must be distinct.',
    '`<[48,51,55] [48,51,55]>` is one chord written twice, not a progression — it is rejected.',
    '',
    '`density` controls how much is happening, but even at density 1.0 the pulse must stay',
    'obvious. High density means busier hats and percussion, NOT a buried kick and not extra',
    'layers beyond the layer budget above.',
    '',
    'Worked example — FOUNDATION for a genome with `style: "uplifting"`, `leadSound: "supersaw"`,',
    '`bassCharacter: "rolling-16th"`, `harmonicMood: "minor"`. Note: exactly four layers, with',
    'hats and clap sharing layer 2 via the comma so that layer 3 can be the REQUIRED bass; the',
    'kick is literal four-on-the-floor because the style is not `dreamy`; the only movement is',
    'the slow filter sweep on the chords, expressing `brightness` as `.lpf()` in Hz, never as',
    'distortion; the chord layer uses `leadSound` verbatim and sits BACK at gain 0.4; the chords',
    'are absolute MIDI in 48-64 and three of the four are distinct:',
    '  stack(',
    '    s("bd*4").gain(0.95),',
    '    s("hh*8, ~ 808oh ~ 808oh, ~ cp ~ cp").gain(0.32),',
    '    note("36 39 41 43*2").sound("jvbass").lpf(900).gain(0.7),',
    '    note("<[48,51,55] [48,51,55] [56,48,51] [53,56,48]>").sound("supersaw")',
    '      .lpf(sine.range(500,2500).slow(16)).gain(0.4)',
    '  )',
    '',
    'Worked example — MELODY for the same genome: a simple hook over those chords. Monophonic —',
    'ONE note at a time, no commas anywhere in the `note("...")` string. Uses rests so it',
    'breathes, no `stack(...)`, no drums. It uses `leadSound` verbatim, but sits an octave above',
    'the chord layer (72-84 vs 48-56) and FORWARD of it (gain 0.6 vs 0.4) so it is actually',
    'audible as a hook:',
    '  note("<[bar1] [bar2] [bar3] [bar4]>").sound("supersaw").gain(0.6)',
    'where each [bar] holds exactly 8 steps on the 8th-note grid, at least 2 of them `~` rests,',
    'and the four bars follow the statement / answer / departure / resolution arc above. Compose',
    'the actual pitches yourself from this section\'s chord tones and `harmonicMood` — there is',
    'deliberately no melody written out here to copy, because every section needs its OWN hook.',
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
    'They also group their drums into a nested `stack(...)`, which the FOUNDATION contract does',
    'NOT want — follow the contract (four TOP-LEVEL layers, hats and clap sharing layer 2 via a',
    'comma, bass as layer 3) wherever these examples differ from it. Take the sample and',
    'instrument choices from them, not the layer structure.',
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
export function describeRole(role) {
  if (!role) return [];
  const spec = roleSpec(role);
  const kickText = {
    'four-on-floor': 'literal four-on-the-floor, a kick on every beat',
    'half-time': 'half-time kick (sparser — this role overrides the beat-is-sacred rule)',
    none: 'NO KICK AT ALL — drop it entirely (this role overrides the beat-is-sacred rule)',
  }[spec.kick];
  return [
    '',
    `Section role: **${role}** — ${spec.summary}.`,
    `  - Kick: ${kickText}.`,
    `  - Energy: ${spec.energy} of 1.0.`,
    'Honour this over any instinct to make the section impressive on its own; see the ' +
      'section-role contract above.',
  ];
}

export function describeRetryFeedback(failure) {
  if (!failure) return '';
  if (failure.stage === 'structure') {
    return [
      '',
      '## Your previous attempt was rejected (stage 3: musical structure)',
      '',
      `The code was valid and every sample name resolved, but ${failure.reason}`,
      'Fix exactly that and keep everything else about the pattern the same.',
    ].join('\n');
  }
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
 * @param {{stage: 'stage1'|'stage2'|'structure', reason?: string, missing?: string[]}|null} [args.retryFeedback]
 * @returns {string}
 */
export function buildFoundationUserMessage({
  genome,
  previousGenome = null,
  previousCode = null,
  barCount = 32,
  role = null,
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
  lines.push(...describeRole(role));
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
 * @param {{stage: 'stage1'|'stage2'|'structure', reason?: string, missing?: string[]}|null} [args.retryFeedback]
 * @returns {string}
 */
export function buildMelodyUserMessage({
  genome,
  foundationCode,
  barCount = 32,
  role = null,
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
    ...describeRole(role),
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

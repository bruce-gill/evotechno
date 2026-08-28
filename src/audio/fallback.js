// One skeletal, deterministic Strudel pattern template per `style` gene value.
//
// This is a seatbelt (PLAN.md "Decisions made by Opus without asking"), not a second
// generative engine: every template is a small hand-authored `stack(...)` shaped by the
// genome's numeric/categorical genes through plain branching and interpolation, never by
// randomness or by calling out to the LLM. Two jobs:
//   1. The retry ladder's last resort (src/... consumed by server/anthropic.js) when the LLM
//      fails validation twice and no memoised code exists for this genome hash.
//   2. The few-shot examples baked into the cached LLM prompt (src/llm/prompt.js) — showing
//      the model concrete, valid, dirt-samples-safe patterns for every style up front is cheap
//      prevention against the sample-naming trap described in PLAN.md §1.2.
//
// SAMPLE NAMES: every name used below was confirmed present in the live `dirt-samples`
// registry (see PHASE0-FINDINGS.md / soundCheck.js) — flat names, no `.bank(...)` prefix
// anywhere in this file. That is not a style choice, it is the fix for the exact silent-failure
// trap PLAN.md §1.2 documents: `.bank("RolandTR909")` resolves to "RolandTR909_bd", which does
// not exist in this pack, and produces silence with no thrown error.
//
// Must bundle for the browser (no Node builtins) — this module only ever returns plain
// strings, so that's true by construction. Verify with:
//   npx esbuild src/audio/fallback.js --bundle --platform=browser --outfile=/dev/null

import { GENES } from '../genome/schema.js';

/** Clamp to [0,1], defaulting missing/NaN values to 0.5 (a neutral middle). */
function clamp01(x) {
  if (typeof x !== 'number' || !isFinite(x)) return 0.5;
  return Math.max(0, Math.min(1, x));
}

/** Round to 2 decimal places for compact, deterministic code output. */
function r2(x) {
  return Math.round(x * 100) / 100;
}

/**
 * A bass layer selected by `bassCharacter`, or `null` if the character is "none".
 * Returns a pattern-code fragment (a full chained expression), not a partial.
 */
function bassLayer(genome) {
  const { bassCharacter, harmonicMood, grit } = genome;
  const g = clamp01(grit);
  if (bassCharacter === 'none') return null;

  // Root/interval choice per harmonic mood — small, hand-picked, deterministic sets, not a
  // real scale engine (that's the LLM's job when it's rendering, not the fallback's).
  const notesByMood = {
    minor: '0 3 5 7',
    phrygian: '0 1 3 5',
    dorian: '0 2 3 7',
    atonal: '0 1 6 8',
  };
  const notes = notesByMood[harmonicMood] ?? notesByMood.minor;

  if (bassCharacter === 'acid303') {
    return `note("${notes}*2").sound("jvbass").lpf(${600 + Math.round(g * 1200)}).distort(${r2(g * 0.6)}).gain(0.7)`;
  }
  if (bassCharacter === 'sub-drone') {
    return `note("<0 3>/2").sound("bass0").gain(0.65).lpf(500)`;
  }
  if (bassCharacter === 'offbeat-roll') {
    return `note("~ ${notes.split(' ')[0]} ~ ${notes.split(' ')[1]}").sound("bass1").gain(0.7)`;
  }
  // Unknown bassCharacter (shouldn't happen if the genome validated) — fall back to sub-drone.
  return `note("<0 3>/2").sound("bass0").gain(0.6)`;
}

/** Shared space (room/delay) + grit (distort/crush) tail applied to a drum stack. */
function spaceGritTail(genome) {
  const space = clamp01(genome.space);
  const grit = clamp01(genome.grit);
  const parts = [];
  if (space > 0.02) parts.push(`.room(${r2(space)})`);
  if (space > 0.3) parts.push(`.delay(${r2(space * 0.5)})`);
  if (grit > 0.02) parts.push(`.distort(${r2(grit * 0.8)})`);
  return parts.join('');
}

export const FALLBACK_TEMPLATES = {
  dub: (genome) => {
    const density = clamp01(genome.density);
    const hats = density > 0.5 ? 'hh*8' : 'hh*4';
    const drums = `stack(
  s("bd ~ ~ ~ bd ~ ~ ~"),
  s("~ ~ rs ~ ~ ~ rs ~").gain(0.6),
  s("${hats}").gain(0.3)
)${spaceGritTail(genome)}`;
    const bass = bassLayer(genome);
    return bass ? `stack(\n  ${drums},\n  ${bass}\n)` : drums;
  },

  acid: (genome) => {
    const density = clamp01(genome.density);
    const hats = density > 0.6 ? 'hh*16' : 'hh*8';
    const drums = `stack(
  s("bd*4"),
  s("~ cp ~ cp"),
  s("${hats}").gain(0.35)
)${spaceGritTail(genome)}`;
    const bass = bassLayer(genome) ?? `note("0 3 5 7*2").sound("jvbass").lpf(1200).gain(0.7)`;
    return `stack(\n  ${drums},\n  ${bass}\n)`;
  },

  minimal: (genome) => {
    const density = clamp01(genome.density);
    const kick = density > 0.5 ? 'bd ~ bd ~' : 'bd ~ ~ ~';
    const drums = `stack(
  s("${kick}"),
  s("~ ~ rs ~").gain(0.5),
  s("click*2").gain(0.2)
)${spaceGritTail(genome)}`;
    const bass = bassLayer(genome);
    return bass ? `stack(\n  ${drums},\n  ${bass}\n)` : drums;
  },

  industrial: (genome) => {
    const density = clamp01(genome.density);
    const hats = density > 0.5 ? 'hh*8' : 'hh*4';
    const drums = `stack(
  s("gabba*4"),
  s("~ industrial ~ industrial").gain(0.7),
  s("${hats}").gain(0.3)
)${spaceGritTail(genome)}`;
    const bass = bassLayer(genome);
    return bass ? `stack(\n  ${drums},\n  ${bass}\n)` : drums;
  },

  hardgroove: (genome) => {
    const density = clamp01(genome.density);
    const hats = density > 0.6 ? 'hh*16' : 'hh*8';
    const drums = `stack(
  s("bd*4"),
  s("~ cp ~ cp"),
  s("~ rs ~ rs ~ rs ~ rs").gain(0.4),
  s("${hats}").gain(0.3)
)${spaceGritTail(genome)}`;
    const bass = bassLayer(genome) ?? `note("~ 0 ~ 3").sound("bass1").gain(0.7)`;
    return `stack(\n  ${drums},\n  ${bass}\n)`;
  },

  melodic: (genome) => {
    const notesByMood = {
      minor: '0 3 5 7 5 3',
      phrygian: '0 1 3 5 3 1',
      dorian: '0 2 3 7 3 2',
      atonal: '0 1 6 8 1 6',
    };
    const notes = notesByMood[genome.harmonicMood] ?? notesByMood.minor;
    const density = clamp01(genome.density);
    const hats = density > 0.5 ? 'hh*8' : 'hh*4';
    const drums = `stack(
  s("bd ~ ~ bd ~ ~ bd ~"),
  s("~ ~ rs ~").gain(0.4),
  s("${hats}").gain(0.25)
)${spaceGritTail(genome)}`;
    const lead = `note("${notes}").sound("arpy").gain(0.5).room(${r2(Math.max(0.2, clamp01(genome.space)))})`;
    const bass = bassLayer(genome);
    return bass
      ? `stack(\n  ${drums},\n  ${lead},\n  ${bass}\n)`
      : `stack(\n  ${drums},\n  ${lead}\n)`;
  },

  breaks: (genome) => {
    const density = clamp01(genome.density);
    const chop = density > 0.6 ? 'breaks125*2' : 'breaks125';
    const drums = `stack(
  s("${chop}"),
  s("~ cp ~ cp").gain(0.6)
)${spaceGritTail(genome)}`;
    const bass = bassLayer(genome);
    return bass ? `stack(\n  ${drums},\n  ${bass}\n)` : drums;
  },

  ambient: (genome) => {
    const space = Math.max(0.4, clamp01(genome.space));
    const drums = `stack(
  s("~ ~ ~ ~ bd ~ ~ ~").gain(0.4),
  s("~ ~ ~ ~ ~ ~ rs ~").gain(0.2)
).room(${r2(space)}).delay(${r2(space * 0.6)})`;
    const pad = `note("<0 3 5>/4").sound("padlong").gain(0.4).room(${r2(space)})`;
    const bass = genome.bassCharacter === 'none' ? null : bassLayer(genome);
    return bass ? `stack(\n  ${drums},\n  ${pad},\n  ${bass}\n)` : `stack(\n  ${drums},\n  ${pad}\n)`;
  },
};

// Fail loudly at import time if the template set and the genome's style enum ever drift apart —
// cheaper than discovering it via a missing-key runtime error mid-retry-ladder.
const templateStyles = Object.keys(FALLBACK_TEMPLATES).sort();
const geneStyles = [...GENES.style.values].sort();
if (templateStyles.length !== geneStyles.length || templateStyles.some((s, i) => s !== geneStyles[i])) {
  throw new Error(
    `FALLBACK_TEMPLATES keys [${templateStyles.join(', ')}] do not match GENES.style.values [${geneStyles.join(', ')}]`,
  );
}

/**
 * Render the deterministic fallback pattern for a genome's style.
 * @param {object} genome
 * @returns {string} Strudel pattern code
 */
export function renderFallback(genome) {
  const templateFn = FALLBACK_TEMPLATES[genome.style];
  if (!templateFn) {
    throw new Error(`No fallback template for style "${genome.style}"`);
  }
  return templateFn(genome);
}

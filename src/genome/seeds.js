/**
 * Hand-authored seed genomes, one per style value.
 * These are the starting population for the GA.
 * Per PLAN.md decision #13: cold start from seeds, never from noise.
 */

export const SEED_GENOMES = [
  // 1. dub — high space, moderate density, sub-drone bass
  {
    bpm: 125,
    style: 'dub',
    drumBank: 'TR909',
    density: 0.5,
    bassCharacter: 'sub-drone',
    harmonicMood: 'minor',
    space: 0.8,
    grit: 0.1,
  },

  // 2. acid — lower space, high density, acid303 bass
  {
    bpm: 130,
    style: 'acid',
    drumBank: 'TR808',
    density: 0.7,
    bassCharacter: 'acid303',
    harmonicMood: 'dorian',
    space: 0.2,
    grit: 0.3,
  },

  // 3. minimal — tight drums, low density, atonal
  {
    bpm: 128,
    style: 'minimal',
    drumBank: 'TR707',
    density: 0.3,
    bassCharacter: 'none',
    harmonicMood: 'atonal',
    space: 0.1,
    grit: 0.0,
  },

  // 4. industrial — high grit, moderate density, none bass (noise-focused)
  {
    bpm: 135,
    style: 'industrial',
    drumBank: 'LinnDrum',
    density: 0.6,
    bassCharacter: 'none',
    harmonicMood: 'phrygian',
    space: 0.3,
    grit: 0.9,
  },

  // 5. hardgroove — four-on-floor, offbeat bass, high density
  {
    bpm: 140,
    style: 'hardgroove',
    drumBank: 'TR909',
    density: 0.8,
    bassCharacter: 'offbeat-roll',
    harmonicMood: 'minor',
    space: 0.4,
    grit: 0.5,
  },

  // 6. melodic — moderate space, moderate density, phrygian
  {
    bpm: 122,
    style: 'melodic',
    drumBank: 'CR78',
    density: 0.5,
    bassCharacter: 'sub-drone',
    harmonicMood: 'phrygian',
    space: 0.6,
    grit: 0.2,
  },

  // 7. breaks — high density, low space, complex rhythms
  {
    bpm: 145,
    style: 'breaks',
    drumBank: 'TR808',
    density: 0.9,
    bassCharacter: 'acid303',
    harmonicMood: 'dorian',
    space: 0.1,
    grit: 0.4,
  },

  // 8. ambient — very low density, very high space, minimal grit
  {
    bpm: 120,
    style: 'ambient',
    drumBank: 'CR78',
    density: 0.2,
    bassCharacter: 'sub-drone',
    harmonicMood: 'atonal',
    space: 0.95,
    grit: 0.05,
  },
];

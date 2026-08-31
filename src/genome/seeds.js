/**
 * Hand-authored seed genomes, one per style value.
 * These are the starting population for the GA.
 * Per PLAN.md decision #13: cold start from seeds, never from noise — and per PLAN.md's Task 2
 * note in the trance retarget, these are "the highest-leverage thing in the project": every
 * value below is a deliberate, musically-motivated choice for that style, not a randomly-sampled
 * valid point in the genome's range.
 */

export const SEED_GENOMES = [
  // 1. uplifting — the classic Armin/Above & Beyond sound: a soaring supersaw lead over a
  // rolling 16th-note bassline, minor key, big-but-not-drowning reverb wash, bright open filter.
  {
    bpm: 138,
    style: 'uplifting',
    leadSound: 'supersaw',
    density: 0.7,
    bassCharacter: 'rolling-16th',
    harmonicMood: 'minor',
    space: 0.55,
    brightness: 0.7,
  },

  // 2. progressive — hypnotic and groove-led rather than lead-led: a plucky arpeggiated line,
  // offbeat bass stabs instead of a rolling bass, moodier dorian, tighter space, mid brightness.
  {
    bpm: 132,
    style: 'progressive',
    leadSound: 'pluck',
    density: 0.5,
    bassCharacter: 'offbeat-stab',
    harmonicMood: 'dorian',
    space: 0.4,
    brightness: 0.45,
  },

  // 3. psy — fast, dry, and busy: a rolling acid-adjacent bassline, a simple square lead pushed
  // through aggressive filter movement (high brightness), the exotic harmonic-minor scale for
  // the Eastern-tinged psytrance flavour, and low space (psy stays percussive, not washy).
  {
    bpm: 142,
    style: 'psy',
    leadSound: 'square',
    density: 0.8,
    bassCharacter: 'rolling-16th',
    harmonicMood: 'harmonic-minor',
    space: 0.3,
    brightness: 0.8,
  },

  // 4. tech-trance — the techno/trance hybrid: a driving sub-drone bass (not a melodic rolling
  // line), a plain saw lead, dorian for a colder edge, and dry, tight space like techno rather
  // than trance's usual wash.
  {
    bpm: 140,
    style: 'tech-trance',
    leadSound: 'saw',
    density: 0.65,
    bassCharacter: 'sub-drone',
    harmonicMood: 'dorian',
    space: 0.25,
    brightness: 0.6,
  },

  // 5. anthem — the hands-in-the-air peak-time moment: a huge supersaw over big offbeat chord
  // stabs, minor key, the most reverb wash and the brightest lead of any style (this is the
  // style built to be the loudest, most triumphant one in the set).
  {
    bpm: 138,
    style: 'anthem',
    leadSound: 'supersaw',
    density: 0.6,
    bassCharacter: 'offbeat-stab',
    harmonicMood: 'minor',
    space: 0.65,
    brightness: 0.75,
  },

  // 6. deep — mellow and warm: a soft triangle lead, a sustained sub-drone bass, sparse density,
  // low brightness (a darker, more closed filter) with a fairly generous but gentle reverb tail.
  {
    bpm: 128,
    style: 'deep',
    leadSound: 'triangle',
    density: 0.35,
    bassCharacter: 'sub-drone',
    harmonicMood: 'dorian',
    space: 0.55,
    brightness: 0.3,
  },

  // 7. hard-dance — the hardest, fastest, most aggressive style in the set: a rolling bass at
  // full density, a harsh saw lead, top-of-range bpm and brightness, and the least reverb (tight
  // and in-your-face rather than washy).
  {
    bpm: 142,
    style: 'hard-dance',
    leadSound: 'saw',
    density: 0.85,
    bassCharacter: 'rolling-16th',
    harmonicMood: 'minor',
    space: 0.2,
    brightness: 0.85,
  },

  // 8. dreamy — the chill/ambient-trance end of the spectrum: no bass layer at all, a soft
  // triangle lead, the airy lydian mode (the raised 4th is what makes a mode read as "dreamy"
  // rather than just minor/sad), sparse density, the most reverb wash, and a soft/dark filter.
  // Per PLAN.md's Task 3 note, this is one of the two styles (with `deep`) where a literal
  // four-on-the-floor kick is not mandatory.
  {
    bpm: 126,
    style: 'dreamy',
    leadSound: 'triangle',
    density: 0.3,
    bassCharacter: 'none',
    harmonicMood: 'lydian',
    space: 0.85,
    brightness: 0.4,
  },
];

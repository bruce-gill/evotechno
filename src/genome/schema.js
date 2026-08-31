/**
 * The 8-gene genome schema, transcribed VERBATIM from PLAN.md §2 (genome v2, retargeted from
 * techno to trance/EDM on 2026-08-28 — see PLAN.md §2 for the full rationale per gene).
 * Exactly these genes, exactly these types and ranges, no additions.
 */
export const GENES = {
  bpm: { type: 'int', min: 126, max: 142, step: [1, 4] },
  style: {
    type: 'enum',
    values: [
      'uplifting',
      'progressive',
      'psy',
      'tech-trance',
      'anthem',
      'deep',
      'hard-dance',
      'dreamy',
    ],
  },
  leadSound: { type: 'enum', values: ['supersaw', 'saw', 'square', 'triangle', 'pluck'] },
  density: { type: 'float', min: 0, max: 1 },
  bassCharacter: { type: 'enum', values: ['offbeat-stab', 'rolling-16th', 'sub-drone', 'none'] },
  harmonicMood: { type: 'enum', values: ['minor', 'harmonic-minor', 'dorian', 'lydian'] },
  space: { type: 'float', min: 0, max: 1 }, // reverb + delay wetness
  brightness: { type: 'float', min: 0, max: 1 }, // filter openness / cutoff target
};

/**
 * Validate a genome object.
 * Returns { valid: true } or { valid: false, reason: string, gene?: string }
 *
 * @param {object} g - candidate genome
 * @returns {{ valid: boolean, reason?: string, gene?: string }}
 */
export function validateGenome(g) {
  if (!g || typeof g !== 'object') {
    return { valid: false, reason: 'not-an-object' };
  }

  // Check that g has exactly the 8 required keys
  const keys = Object.keys(g).sort();
  const expectedKeys = Object.keys(GENES).sort();
  if (keys.length !== expectedKeys.length || !keys.every((k, i) => k === expectedKeys[i])) {
    return { valid: false, reason: 'wrong-keys' };
  }

  // Validate each gene
  for (const [name, spec] of Object.entries(GENES)) {
    const value = g[name];

    if (spec.type === 'int') {
      if (!Number.isInteger(value)) {
        return { valid: false, reason: 'not-integer', gene: name };
      }
      if (value < spec.min || value > spec.max) {
        return { valid: false, reason: 'out-of-range', gene: name };
      }
    } else if (spec.type === 'float') {
      if (typeof value !== 'number' || !isFinite(value)) {
        return { valid: false, reason: 'not-a-number', gene: name };
      }
      if (value < spec.min || value > spec.max) {
        return { valid: false, reason: 'out-of-range', gene: name };
      }
    } else if (spec.type === 'enum') {
      if (!spec.values.includes(value)) {
        return { valid: false, reason: 'not-in-enum', gene: name };
      }
    }
  }

  return { valid: true };
}

/**
 * Hash a genome to a stable 16-character hex key.
 * Canonical serialization (sorted keys → JSON) hashed with FNV-1a.
 * No cryptographic strength needed — this is an identity key for at most a few
 * thousand genomes. Must be synchronous and run unmodified in the browser (no imports).
 *
 * @param {object} g - genome
 * @returns {string} - 16-character hex string
 */
export function hashGenome(g) {
  const sorted = Object.keys(g)
    .sort()
    .reduce((acc, k) => {
      acc[k] = g[k];
      return acc;
    }, {});
  const json = JSON.stringify(sorted);

  // FNV-1a hash: split input between two hash states to produce 16 hex chars
  let hash1 = 2166136261; // FNV offset basis for 32-bit
  let hash2 = 2166136261;

  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i);
    if (i % 2 === 0) {
      hash1 ^= c;
      hash1 = (hash1 * 16777619) >>> 0; // Keep it 32-bit unsigned
    } else {
      hash2 ^= c;
      hash2 = (hash2 * 16777619) >>> 0;
    }
  }

  const hex1 = (hash1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (hash2 >>> 0).toString(16).padStart(8, '0');
  return hex1 + hex2;
}

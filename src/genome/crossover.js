import { GENES } from './schema.js';

/**
 * BLX-α crossover for continuous genes.
 * Given two parent values a and b, child is uniformly sampled from
 * [min(a,b) - α*|a-b|, max(a,b) + α*|a-b|], clamped to [min, max].
 *
 * @param {number} a - parent 1 value
 * @param {number} b - parent 2 value
 * @param {number} min - minimum allowed
 * @param {number} max - maximum allowed
 * @param {() => number} random - RNG in [0, 1)
 * @param {number} alpha - BLX parameter (default 0.3)
 * @returns {number} - child value
 */
function blxAlphaCrossover(a, b, min, max, random, alpha = 0.3) {
  const minParent = Math.min(a, b);
  const maxParent = Math.max(a, b);
  const d = Math.abs(b - a);

  const lowerBound = Math.max(min, minParent - alpha * d);
  const upperBound = Math.min(max, maxParent + alpha * d);

  return lowerBound + random() * (upperBound - lowerBound);
}

/**
 * Uniform crossover for categorical genes.
 * Randomly picks one of the two parent values.
 *
 * @param {string} a - parent 1 value
 * @param {string} b - parent 2 value
 * @param {() => number} random - RNG in [0, 1)
 * @returns {string} - child value
 */
function uniformCrossover(a, b, random) {
  return random() < 0.5 ? a : b;
}

/**
 * Crossover two genomes.
 * Per PLAN.md decision #12: uniform on categorical, BLX-α on continuous.
 * NO coherence filtering — incoherent offspring are intentional.
 *
 * @param {object} parentA - parent 1 genome
 * @param {object} parentB - parent 2 genome
 * @param {() => number} random - RNG in [0, 1)
 * @param {number} alpha - BLX-α parameter (default 0.3)
 * @returns {object} - child genome (new object)
 */
export function crossover(parentA, parentB, random, alpha = 0.3) {
  const child = {};

  for (const [geneName, spec] of Object.entries(GENES)) {
    const valueA = parentA[geneName];
    const valueB = parentB[geneName];

    if (spec.type === 'float') {
      child[geneName] = blxAlphaCrossover(valueA, valueB, spec.min, spec.max, random, alpha);
    } else if (spec.type === 'int') {
      child[geneName] = Math.round(
        blxAlphaCrossover(valueA, valueB, spec.min, spec.max, random, alpha)
      );
    } else if (spec.type === 'enum') {
      child[geneName] = uniformCrossover(valueA, valueB, random);
    }
  }

  return child;
}

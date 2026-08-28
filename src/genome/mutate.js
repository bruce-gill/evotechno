import { GENES, validateGenome } from './schema.js';

/**
 * Box-Muller transform to generate normally-distributed random values.
 * Returns a closure that takes a random() function and returns N(0,1) samples.
 *
 * @param {() => number} random - RNG in [0, 1)
 * @returns {() => number} - returns N(0,1) samples
 */
export function makeGaussianSampler(random) {
  let hasSpare = false;
  let spare = 0;

  return function gaussianSample() {
    if (hasSpare) {
      hasSpare = false;
      return spare;
    }

    hasSpare = true;
    let u, v, s;
    do {
      u = 2 * random() - 1;
      v = 2 * random() - 1;
      s = u * u + v * v;
    } while (s >= 1 || s === 0);

    const mul = Math.sqrt(-2 * Math.log(s) / s);
    spare = v * mul;
    return u * mul;
  };
}

/**
 * Mutate a single continuous gene (float or int).
 * Gaussian σ=0.15, clamped to [min, max].
 *
 * @param {number} value - current value
 * @param {number} min - minimum allowed
 * @param {number} max - maximum allowed
 * @param {() => number} gaussian - N(0,1) sampler
 * @param {number} mutationRate - multiplier on σ (default 1.0)
 * @returns {number} - mutated value, clamped
 */
function mutateContinuous(value, min, max, gaussian, mutationRate = 1.0) {
  const sigma = 0.15 * mutationRate;
  const delta = gaussian() * sigma;
  const newValue = value + delta;
  return Math.max(min, Math.min(max, newValue));
}

/**
 * Mutate a single categorical gene.
 * Resamples uniformly from the enum values (marginal-biased in future).
 * Ensures a different value is selected.
 *
 * @param {string} currentValue - current value
 * @param {string[]} values - allowed enum values
 * @param {() => number} random - RNG in [0, 1)
 * @param {object} [marginals] - optional: { value: { mean, n }, ... } for biasing
 * @returns {string}
 */
function mutateCategorical(currentValue, values, random, marginals = null) {
  if (!marginals) {
    // Uniform resample from values other than current
    const others = values.filter((v) => v !== currentValue);
    if (others.length === 0) {
      // Only one value available, must return current (shouldn't happen with real gene specs)
      return currentValue;
    }
    const idx = Math.floor(random() * others.length);
    return others[idx];
  }

  // Marginal-biased: weight by mean fitness (or 0.5 if no data)
  const weights = values.map((v) => {
    // Strongly penalize the current value so we prefer different values
    if (v === currentValue) return 0.01;
    if (!marginals[v]) return 0.5; // Default if we haven't seen this value
    return Math.max(0, marginals[v].mean); // Clamp to non-negative
  });

  const totalWeight = weights.reduce((a, b) => a + b, 0);
  if (totalWeight === 0) {
    // Fallback to uniform selection from others
    const others = values.filter((v) => v !== currentValue);
    if (others.length === 0) return currentValue;
    const idx = Math.floor(random() * others.length);
    return others[idx];
  }

  let r = random() * totalWeight;
  for (let i = 0; i < values.length; i++) {
    r -= weights[i];
    if (r <= 0) {
      return values[i];
    }
  }
  return values[values.length - 1];
}

/**
 * Mutate a single gene given its name.
 *
 * @param {object} genome - the genome to mutate (will NOT be modified)
 * @param {string} geneName - which gene to mutate
 * @param {() => number} random - RNG in [0, 1)
 * @param {() => number} gaussian - N(0,1) sampler
 * @param {number} mutationRate - multiplier on mutation magnitude
 * @param {object} [marginals] - optional marginals for categorical bias
 * @returns {object} - mutated genome (new object)
 */
export function mutateSingleGene(
  genome,
  geneName,
  random,
  gaussian,
  mutationRate = 1.0,
  marginals = null
) {
  const spec = GENES[geneName];
  if (!spec) {
    throw new Error(`Unknown gene: ${geneName}`);
  }

  const mutated = { ...genome };
  const currentValue = genome[geneName];

  if (spec.type === 'float') {
    mutated[geneName] = mutateContinuous(currentValue, spec.min, spec.max, gaussian, mutationRate);
  } else if (spec.type === 'int') {
    if (geneName === 'bpm') {
      // Special handling for bpm: restricted to ±1–4
      const delta = Math.round(gaussian() * 1.5); // ~σ=1, covers ±1–4 roughly
      const newValue = currentValue + Math.max(-4, Math.min(4, delta));
      mutated[geneName] = Math.max(spec.min, Math.min(spec.max, newValue));
    } else {
      // General int gene (if any others exist)
      const continuous = mutateContinuous(currentValue, spec.min, spec.max, gaussian, mutationRate);
      mutated[geneName] = Math.round(continuous);
    }
  } else if (spec.type === 'enum') {
    const geneMarginals = marginals ? marginals[geneName] : null;
    mutated[geneName] = mutateCategorical(currentValue, spec.values, random, geneMarginals);
  }

  return mutated;
}

/**
 * Mutate one or two genes, returning a new genome.
 * Composition: 80% one gene, 20% two genes.
 *
 * @param {object} genome - parent genome (will NOT be modified)
 * @param {() => number} random - RNG in [0, 1)
 * @param {() => number} gaussian - N(0,1) sampler
 * @param {number} mutationRate - adaptive multiplier (default 1.0)
 * @param {object} [marginals] - optional marginals for categorical bias
 * @returns {object} - mutated genome
 */
export function mutate(genome, random, gaussian, mutationRate = 1.0, marginals = null) {
  const geneNames = Object.keys(GENES);

  if (random() < 0.8) {
    // 80%: mutate one gene
    const geneName = geneNames[Math.floor(random() * geneNames.length)];
    return mutateSingleGene(genome, geneName, random, gaussian, mutationRate, marginals);
  } else {
    // 20%: mutate two genes
    let gene1 = geneNames[Math.floor(random() * geneNames.length)];
    let gene2 = geneNames[Math.floor(random() * geneNames.length)];

    // Ensure we pick two different genes (with very low probability they're the same)
    while (gene2 === gene1 && geneNames.length > 1) {
      gene2 = geneNames[Math.floor(random() * geneNames.length)];
    }

    let mutated = mutateSingleGene(genome, gene1, random, gaussian, mutationRate, marginals);
    mutated = mutateSingleGene(mutated, gene2, random, gaussian, mutationRate, marginals);
    return mutated;
  }
}

/**
 * Compute adaptive mutation rate based on recent vote history.
 * Scales toward ~2× after N flat sections (no votes), toward ~0.5× after consecutive upvotes.
 *
 * @param {Array<{type: string}>} recentEvents - events from the last N sections
 * @param {number} flatThreshold - number of no-vote sections that triggers scaling up
 * @returns {number} - mutation rate multiplier (default 1.0)
 */
export function adaptiveMutationRate(recentEvents = [], flatThreshold = 3) {
  if (recentEvents.length === 0) {
    return 1.0;
  }

  const upvotes = recentEvents.filter((e) => e.type === 'upvote').length;
  const skips = recentEvents.filter((e) => e.type === 'skip').length;
  const completes = recentEvents.filter((e) => e.type === 'completed').length;

  // If recent history is mostly upvotes, reduce mutation rate
  if (upvotes > 0 && skips === 0 && completes === 0) {
    return 0.5; // Conservative after good feedback
  }

  // If recent history has no positive feedback at all, increase mutation rate
  if (upvotes === 0) {
    return 2.0; // Explore more after silence
  }

  // Neutral case
  return 1.0;
}

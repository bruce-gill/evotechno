import { GENES, validateGenome, hashGenome } from './schema.js';
import { mutate, makeGaussianSampler } from './mutate.js';
import { crossover } from './crossover.js';

/**
 * Elite archive for the steady-state GA.
 * Per PLAN.md decision #7: size 12, fitness-weighted parent selection,
 * 20% crossover, 10% random exploration.
 */
export class Archive {
  constructor(maxSize = 12) {
    this.maxSize = maxSize;
    this.members = []; // Array of { genome, fitness }
  }

  /**
   * Add a genome and its fitness to the archive.
   * If archive exceeds maxSize, removes the lowest-fitness member.
   *
   * @param {object} genome - the genome
   * @param {number} fitness - fitness score
   */
  addMember(genome, fitness) {
    // Check if we already have this genome (by hash)
    const hash = hashGenome(genome);
    const existingIdx = this.members.findIndex((m) => hashGenome(m.genome) === hash);

    if (existingIdx !== -1) {
      // Update fitness for existing member
      this.members[existingIdx].fitness = fitness;
    } else {
      // Add new member
      this.members.push({ genome, fitness });
    }

    // If over capacity, remove lowest fitness
    if (this.members.length > this.maxSize) {
      this.members.sort((a, b) => a.fitness - b.fitness);
      this.members = this.members.slice(-this.maxSize);
    }
  }

  /**
   * Get all members (for testing, introspection).
   */
  getMembers() {
    return [...this.members];
  }

  /**
   * Fitness-weighted parent selection.
   * Selects a parent proportional to fitness (higher fitness = higher selection probability).
   * Handles negative fitness by shifting the distribution up.
   *
   * @param {() => number} random - RNG in [0, 1)
   * @returns {object} - selected parent genome
   */
  selectParent(random) {
    if (this.members.length === 0) {
      throw new Error('Cannot select parent from empty archive');
    }

    // Shift fitness up so all are non-negative
    const minFitness = Math.min(...this.members.map((m) => m.fitness));
    const shift = Math.max(0, -minFitness + 0.01); // Add 0.01 to avoid degenerate case
    const weights = this.members.map((m) => m.fitness + shift);

    const totalWeight = weights.reduce((a, b) => a + b, 0);
    let r = random() * totalWeight;

    for (let i = 0; i < this.members.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        return this.members[i].genome;
      }
    }

    // Fallback (shouldn't reach here)
    return this.members[this.members.length - 1].genome;
  }

  /**
   * Generate a new candidate using the archive.
   * Operator selection:
   *   - 20% crossover (select 2 parents, cross them)
   *   - 10% random (return a completely random genome)
   *   - 70% mutation (select 1 parent, mutate it)
   *
   * @param {() => number} random - RNG in [0, 1)
   * @param {number} mutationRate - adaptive multiplier for mutation
   * @param {object} [marginals] - optional marginals for categorical bias
   * @returns {object} - new candidate genome
   */
  generateCandidate(random, mutationRate = 1.0, marginals = null) {
    if (this.members.length === 0) {
      throw new Error('Cannot generate candidate from empty archive');
    }

    const r = random();

    if (r < 0.1) {
      // 10% random exploration: generate a random genome
      return this.randomGenome(random);
    } else if (r < 0.3) {
      // 20% crossover
      const parentA = this.selectParent(random);
      const parentB = this.selectParent(random);
      return crossover(parentA, parentB, random, 0.3);
    } else {
      // 70% mutation
      const parent = this.selectParent(random);
      const gaussian = makeGaussianSampler(random);
      return mutate(parent, random, gaussian, mutationRate, marginals);
    }
  }

  /**
   * Generate a completely random genome.
   * Each gene is randomly sampled from its valid range/enum.
   *
   * @param {() => number} random - RNG in [0, 1)
   * @returns {object}
   */
  randomGenome(random) {
    const genome = {};

    for (const [geneName, spec] of Object.entries(GENES)) {
      if (spec.type === 'float') {
        genome[geneName] = spec.min + random() * (spec.max - spec.min);
      } else if (spec.type === 'int') {
        genome[geneName] = Math.floor(spec.min + random() * (spec.max - spec.min + 1));
      } else if (spec.type === 'enum') {
        genome[geneName] = spec.values[Math.floor(random() * spec.values.length)];
      }
    }

    return genome;
  }
}

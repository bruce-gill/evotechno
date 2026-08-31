/**
 * Fitness computation — pure functions over the event log.
 * Per PLAN.md §3, these are derived from raw event data and can be retuned
 * without changing the stored events.
 */
import { GENES } from './genome/schema.js';

/**
 * Fitness weights. Centralized here so the entire history can be recomputed
 * by retuning these constants.
 */
export const WEIGHTS = {
  upvote: 1.0,
  skip: -2.0,
  completed: 0.2,
};

/**
 * Compute fitness for a single section from its events.
 * Each section can receive multiple votes; fitness is the sum.
 *
 * @param {Array<{type: string}>} events - events for this section
 * @returns {number}
 */
export function sectionFitness(events) {
  let fitness = 0;
  for (const event of events) {
    if (event.type === 'upvote') {
      fitness += WEIGHTS.upvote;
    } else if (event.type === 'skip') {
      fitness += WEIGHTS.skip;
    } else if (event.type === 'completed') {
      fitness += WEIGHTS.completed;
    }
  }
  return fitness;
}

/**
 * Compute mean fitness for a genome across all its sections.
 * Events should include genome_hash to identify which events belong to this genome.
 *
 * @param {Array<{section_id: number, genome_hash?: string, type: string}>} allEvents - all events in history (enriched with genome_hash)
 * @param {string} genomeHash - the genome hash to compute fitness for
 * @returns {number} - mean fitness, or 0 if no sections
 */
export function genomeFitness(allEvents, genomeHash) {
  // Determine if events include genome_hash (enriched) or if we need to derive it
  const eventsForGenome = allEvents.filter((e) => {
    // If events have genome_hash field, use it directly
    if ('genome_hash' in e) {
      return e.genome_hash === genomeHash;
    }
    // Otherwise, assume all events in the input are for this genome
    return true;
  });

  if (eventsForGenome.length === 0) {
    return 0;
  }

  // Group events by section_id and compute fitness for each section
  const fitnessPerSection = new Map();
  for (const event of eventsForGenome) {
    if (!fitnessPerSection.has(event.section_id)) {
      fitnessPerSection.set(event.section_id, []);
    }
    fitnessPerSection.get(event.section_id).push(event);
  }

  // Compute fitness for each section and return mean
  const fitnesses = Array.from(fitnessPerSection.values()).map((events) =>
    sectionFitness(events)
  );

  if (fitnesses.length === 0) {
    return 0;
  }
  return fitnesses.reduce((a, b) => a + b, 0) / fitnesses.length;
}

/**
 * Compute per-gene marginals: the mean fitness for each value of each gene,
 * across all genomes and sections.
 * This is a DERIVED, CORRELATIONAL view (per PLAN.md decision #10).
 * It never drives selection, only biases mutation and is displayed.
 *
 * @param {Array<{section_id: number, type: string}>} allEvents
 * @param {Array<{id: number, genome_hash: string, genome_json: string}>} allSections
 * @returns {object} - { gene: { value: { mean, n } } }
 */
export function geneMarginals(allEvents, allSections) {
  const marginals = {};

  // Group sections by genome_hash and compute fitness
  const fitnessPerGenome = new Map();
  for (const section of allSections) {
    const sectionEvents = allEvents.filter((e) => e.section_id === section.id);
    const fitness = sectionFitness(sectionEvents);
    fitnessPerGenome.set(section.genome_hash, {
      fitness,
      genome: JSON.parse(section.genome_json),
    });
  }

  // For each gene, collect {value, fitness} pairs and compute mean. Derived from GENES (the
  // single source of truth, src/genome/schema.js) rather than a hardcoded list, so this stays
  // correct across genome schema changes with no edit needed here — see PLAN.md §2's trance
  // retarget, where a hardcoded list here would have silently kept reporting marginals for two
  // genes ('drumBank', 'grit') that no longer exist.
  const GENE_NAMES = Object.keys(GENES);

  for (const geneName of GENE_NAMES) {
    marginals[geneName] = {};

    for (const { fitness, genome } of fitnessPerGenome.values()) {
      const value = genome[geneName];
      if (!(value in marginals[geneName])) {
        marginals[geneName][value] = { sum: 0, n: 0 };
      }
      marginals[geneName][value].sum += fitness;
      marginals[geneName][value].n += 1;
    }

    // Convert sum to mean
    for (const value in marginals[geneName]) {
      const { sum, n } = marginals[geneName][value];
      marginals[geneName][value] = { mean: sum / n, n };
    }
  }

  return marginals;
}

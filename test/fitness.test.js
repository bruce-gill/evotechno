import { describe, it, expect } from 'vitest';
import { sectionFitness, genomeFitness, geneMarginals, WEIGHTS } from '../src/fitness.js';

describe('fitness: WEIGHTS', () => {
  it('exports the correct weight constants', () => {
    expect(WEIGHTS.upvote).toBe(1.0);
    expect(WEIGHTS.skip).toBe(-2.0);
    expect(WEIGHTS.completed).toBe(0.2);
  });
});

describe('fitness: sectionFitness', () => {
  it('hand-written test cases match expected fitness', () => {
    const testCases = [
      {
        events: [],
        expected: 0,
        name: 'no events',
      },
      {
        events: [{ type: 'completed' }],
        expected: 0.2,
        name: 'single completed',
      },
      {
        events: [{ type: 'upvote' }],
        expected: 1.0,
        name: 'single upvote',
      },
      {
        events: [{ type: 'skip' }],
        expected: -2.0,
        name: 'single skip',
      },
      {
        events: [{ type: 'upvote' }, { type: 'upvote' }],
        expected: 2.0,
        name: 'two upvotes',
      },
      {
        events: [{ type: 'upvote' }, { type: 'completed' }],
        expected: 1.2,
        name: 'upvote + completed',
      },
      {
        events: [{ type: 'skip' }, { type: 'upvote' }],
        expected: -1.0,
        name: 'skip + upvote (mixed)',
      },
      {
        events: [{ type: 'completed' }, { type: 'completed' }, { type: 'completed' }],
        expected: 0.6,
        name: 'three completeds',
      },
      {
        events: [
          { type: 'upvote' },
          { type: 'upvote' },
          { type: 'completed' },
          { type: 'completed' },
        ],
        expected: 2.4,
        name: 'mixed positive',
      },
      {
        events: [{ type: 'skip' }],
        expected: -2.0,
        name: 'skip terminates',
      },
    ];

    for (const testCase of testCases) {
      const result = sectionFitness(testCase.events);
      expect(result).toBeCloseTo(testCase.expected, 10);
    }
  });
});

describe('fitness: genomeFitness', () => {
  it('computes mean fitness across sections', () => {
    const allEvents = [
      { section_id: 1, genome_hash: 'hash123', type: 'upvote' }, // section 1: +1.0
      { section_id: 2, genome_hash: 'hash123', type: 'completed' }, // section 2: +0.2
      { section_id: 3, genome_hash: 'hash456', type: 'skip' }, // section 3: -2.0
    ];

    const fitness123 = genomeFitness(allEvents, 'hash123');
    const expected123 = (1.0 + 0.2) / 2; // mean of two sections
    expect(fitness123).toBe(expected123);

    const fitness456 = genomeFitness(allEvents, 'hash456');
    expect(fitness456).toBe(-2.0); // only one section
  });

  it('returns 0 for unknown genome hash', () => {
    const allEvents = [{ section_id: 1, genome_hash: 'hash123', type: 'upvote' }];

    const fitness = genomeFitness(allEvents, 'unknown');
    expect(fitness).toBe(0);
  });

  it('handles multiple events per section', () => {
    const allEvents = [
      { section_id: 1, genome_hash: 'hash123', type: 'upvote' },
      { section_id: 1, genome_hash: 'hash123', type: 'upvote' },
      { section_id: 1, genome_hash: 'hash123', type: 'completed' },
    ];

    const fitness = genomeFitness(allEvents, 'hash123');
    const expectedSectionFitness = 1.0 + 1.0 + 0.2; // 2.2
    expect(fitness).toBe(expectedSectionFitness); // only 1 section, so mean = that section's fitness
  });
});

describe('fitness: geneMarginals', () => {
  it('computes mean fitness per gene value', () => {
    const allSections = [
      { id: 1, genome_hash: 'hash1', genome_json: JSON.stringify({ style: 'uplifting', brightness: 0.3 }) },
      { id: 2, genome_hash: 'hash2', genome_json: JSON.stringify({ style: 'uplifting', brightness: 0.5 }) },
      {
        id: 3,
        genome_hash: 'hash3',
        genome_json: JSON.stringify({ style: 'deep', brightness: 0.2 }),
      },
    ];

    const allEvents = [
      { section_id: 1, type: 'upvote' }, // hash1: fitness = 1.0
      { section_id: 2, type: 'completed' }, // hash2: fitness = 0.2
      { section_id: 3, type: 'upvote' }, // hash3: fitness = 1.0
    ];

    const marginals = geneMarginals(allEvents, allSections);

    // Check style marginals
    expect(marginals.style.uplifting).toBeDefined();
    expect(marginals.style.deep).toBeDefined();
    expect(marginals.style.uplifting.n).toBe(2); // two genomes with 'uplifting'
    expect(marginals.style.uplifting.mean).toBe((1.0 + 0.2) / 2); // (hash1 + hash2) / 2
    expect(marginals.style.deep.n).toBe(1); // one genome with 'deep'
    expect(marginals.style.deep.mean).toBe(1.0); // just hash3

    // Check brightness marginals
    expect(marginals.brightness).toBeDefined();
  });

  it('returns empty structure for no events', () => {
    const marginals = geneMarginals([], []);
    expect(marginals).toBeDefined();
    expect(Object.keys(marginals).length).toBeGreaterThan(0);
  });

  it('includes all 8 genes', () => {
    const allSections = [
      {
        id: 1,
        genome_hash: 'hash1',
        genome_json: JSON.stringify({
          bpm: 130,
          style: 'uplifting',
          leadSound: 'supersaw',
          density: 0.5,
          bassCharacter: 'rolling-16th',
          harmonicMood: 'minor',
          space: 0.3,
          brightness: 0.2,
        }),
      },
    ];

    const allEvents = [{ section_id: 1, type: 'upvote' }];

    const marginals = geneMarginals(allEvents, allSections);

    const expectedGenes = [
      'bpm',
      'style',
      'leadSound',
      'density',
      'bassCharacter',
      'harmonicMood',
      'space',
      'brightness',
    ];

    for (const gene of expectedGenes) {
      expect(marginals).toHaveProperty(gene);
    }
  });

  it('averages fitness correctly for the same value across genomes', () => {
    // Two different genomes both with style='uplifting' but different fitness
    const allSections = [
      { id: 1, genome_hash: 'hash1', genome_json: JSON.stringify({ style: 'uplifting' }) },
      { id: 2, genome_hash: 'hash2', genome_json: JSON.stringify({ style: 'uplifting' }) },
    ];

    const allEvents = [
      { section_id: 1, type: 'upvote' }, // fitness 1.0
      { section_id: 1, type: 'upvote' },
      { section_id: 1, type: 'upvote' }, // total 3.0
      { section_id: 2, type: 'completed' }, // fitness 0.2
    ];

    const marginals = geneMarginals(allEvents, allSections);
    const acidMean = marginals.style.uplifting.mean;
    // hash1: 3.0, hash2: 0.2, mean = (3.0 + 0.2) / 2 = 1.6
    expect(acidMean).toBe((3.0 + 0.2) / 2);
  });
});

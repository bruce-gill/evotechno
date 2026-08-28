// End-to-end Phase 3 acceptance check: "Every played section has exactly one sections row and
// >=1 events row." Unlike test/sectionLoop.test.js (which mocks recordSectionFn/recordEventFn
// entirely and runs under fake timers), this test drives SectionLoop against a REAL Express app
// (server/app.js) with a REAL in-memory better-sqlite3 database (server/db.js) over REAL HTTP,
// with only the Anthropic call itself mocked (callModel) — so the actual write path (route
// handlers, hashGenome/JSON.stringify on the server, the INSERT statements) is exercised for
// real. No network egress, no billed API call, no file left on disk (':memory:' db).
//
// Uses real timers (not vi.useFakeTimers) with a tiny barsPerSection so a handful of real
// sections play out in a few seconds of actual test time.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createApp } from '../server/app.js';
import { createDb } from '../server/db.js';
import { SectionLoop } from '../src/sectionLoop.js';
import { Archive } from '../src/genome/archive.js';
import { renderFallback } from '../src/audio/fallback.js';
import { registerVendoredSamplesHermetically } from './helpers/hermeticSamples.js';

let server;
let baseUrl;
let db;

const GOOD_CODE = 'stack(s("bd*4"), s("~ cp ~ cp"))';

beforeAll(async () => {
  registerVendoredSamplesHermetically(); // no network fetch for stage-2 validation
  db = createDb(':memory:');
  const callModel = async () => ({
    text: GOOD_CODE,
    usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  });
  const app = await createApp({ loadSamples: false, callModel, db });
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
}, 30000);

afterAll(() => {
  server?.close();
  db?.close();
});

async function apiRenderSection(args) {
  const res = await fetch(`${baseUrl}/api/render`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`render failed: ${res.status}`);
  return res.json();
}

async function apiRecordSection(row) {
  const res = await fetch(`${baseUrl}/api/sections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(row),
  });
  if (!res.ok) throw new Error(`sections insert failed: ${res.status}`);
  const { id } = await res.json();
  return id;
}

async function apiRecordEvent(row) {
  const res = await fetch(`${baseUrl}/api/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(row),
  });
  if (!res.ok) throw new Error(`events insert failed: ${res.status}`);
  const { id } = await res.json();
  return id;
}

it('drives a few real sections through the real HTTP write path: one sections row each, >=1 events row each', async () => {
  const playPatternCalls = [];
  const archive = new Archive(12);

  // barsPerSection=1 keeps each section's nominal boundary short (240000/bpm ms; ~1600-2000ms
  // across the SEED_GENOMES' bpm range of 120-145) so this test finishes in a few real seconds
  // without needing fake timers.
  const loop = new SectionLoop({
    archive,
    barsPerSection: 1,
    renderSectionFn: apiRenderSection,
    fallbackRenderFn: renderFallback,
    recordSectionFn: apiRecordSection,
    recordEventFn: apiRecordEvent,
    playPatternFn: async (code, opts) => {
      playPatternCalls.push({ code, ...opts });
    },
    scheduleBoundarySwap: (cb) => setTimeout(cb, 20),
    onError: (msg, err) => {
      // Surface unexpected failures loudly rather than silently swallowing them in this test.
      // eslint-disable-next-line no-console
      console.error('[loopIntegration]', msg, err);
    },
  });

  await loop.start();

  // Wait for at least 3 swaps (i.e. 3 sections played after the first) using real timers.
  const targetCount = 4;
  const deadline = Date.now() + 25000;
  while (playPatternCalls.length < targetCount && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
  }
  expect(playPatternCalls.length).toBeGreaterThanOrEqual(targetCount);

  // Give the last section's recordSection call (fired right after its own playPatternFn, not
  // awaited by the loop) a moment to land before we query the DB.
  await new Promise((r) => setTimeout(r, 300));

  const sections = db.db.prepare('SELECT * FROM sections ORDER BY id').all();
  const events = db.db.prepare('SELECT * FROM events ORDER BY id').all();

  // Exactly one sections row per played section (no orphans, no duplicates).
  expect(sections.length).toBe(playPatternCalls.length);

  // Every section EXCEPT the one still currently playing (the last one) has been finalized and
  // must have >=1 events row (a synthesized 'completed', since this test never votes).
  for (const section of sections.slice(0, -1)) {
    const rowsForSection = events.filter((e) => e.section_id === section.id);
    expect(rowsForSection.length).toBeGreaterThanOrEqual(1);
  }

  // Schema sanity on one row.
  const s = sections[0];
  expect(typeof s.genome_hash).toBe('string');
  expect(() => JSON.parse(s.genome_json)).not.toThrow();
  expect(['llm', 'fallback', 'cache']).toContain(s.source);
  expect(['seed', 'mutate', 'crossover', 'random']).toContain(s.operator);
  expect(typeof s.started_at).toBe('number');
  expect([0, 1]).toContain(s.blind_mode);

  loop.stop();
}, 30000);

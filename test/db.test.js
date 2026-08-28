// server/db.js — the Phase 3 write path (PLAN.md §4 schema). Direct unit tests against the
// better-sqlite3 handle (':memory:', no file, no network), plus the POST /api/sections and
// POST /api/events route contracts (validation + happy path) against a real Express app wired to
// that same in-memory db.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { SEED_GENOMES } from '../src/genome/seeds.js';
import { registerVendoredSamplesHermetically } from './helpers/hermeticSamples.js';

describe('server/db.js: createDb', () => {
  it('creates the sections/events schema and supports insert + read-back on an in-memory db', () => {
    const store = createDb(':memory:');
    const id = store.insertSection({
      genomeHash: 'abc123',
      genomeJson: JSON.stringify(SEED_GENOMES[0]),
      code: 's("bd*4")',
      source: 'llm',
      parentA: null,
      parentB: null,
      operator: 'seed',
      startedAt: 1000,
      blindMode: false,
    });
    expect(typeof id).toBe('number');

    const row = store.db.prepare('SELECT * FROM sections WHERE id = ?').get(id);
    expect(row.genome_hash).toBe('abc123');
    expect(row.source).toBe('llm');
    expect(row.operator).toBe('seed');
    expect(row.parent_a).toBeNull();
    expect(row.blind_mode).toBe(0); // boolean false -> stored as 0

    const eventId = store.insertEvent({ sectionId: id, type: 'upvote', offsetMs: 500 });
    expect(typeof eventId).toBe('number');
    const eventRow = store.db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
    expect(eventRow.section_id).toBe(id);
    expect(eventRow.type).toBe('upvote');
    expect(eventRow.offset_ms).toBe(500);
    expect(typeof eventRow.created_at).toBe('number');

    store.close();
  });

  it('blindMode: true stores as 1', () => {
    const store = createDb(':memory:');
    const id = store.insertSection({
      genomeHash: 'x',
      genomeJson: '{}',
      code: 'x',
      source: 'fallback',
      operator: 'random',
      startedAt: 0,
      blindMode: true,
    });
    const row = store.db.prepare('SELECT * FROM sections WHERE id = ?').get(id);
    expect(row.blind_mode).toBe(1);
    store.close();
  });

  it('append-only in spirit: two events can reference the same section', () => {
    const store = createDb(':memory:');
    const id = store.insertSection({
      genomeHash: 'x',
      genomeJson: '{}',
      code: 'x',
      source: 'fallback',
      operator: 'random',
      startedAt: 0,
      blindMode: false,
    });
    store.insertEvent({ sectionId: id, type: 'upvote', offsetMs: 100 });
    store.insertEvent({ sectionId: id, type: 'upvote', offsetMs: 200 });
    const rows = store.db.prepare('SELECT * FROM events WHERE section_id = ?').all(id);
    expect(rows).toHaveLength(2);
    store.close();
  });
});

describe('POST /api/sections and POST /api/events', () => {
  let server;
  let baseUrl;
  let db;

  beforeAll(async () => {
    registerVendoredSamplesHermetically();
    db = createDb(':memory:');
    const callModel = async () => ({
      text: 's("bd*4")',
      usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    });
    const app = await createApp({ loadSamples: false, callModel, db });
    await new Promise((resolve) => {
      server = app.listen(0, resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  }, 30000);

  afterAll(() => {
    server?.close();
    db?.close();
  });

  it('POST /api/sections: happy path returns an id and persists the row', async () => {
    const res = await fetch(`${baseUrl}/api/sections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        genome: SEED_GENOMES[0],
        code: 's("bd*4")',
        source: 'llm',
        parentA: null,
        parentB: null,
        operator: 'seed',
        startedAt: Date.now(),
        blindMode: false,
      }),
    });
    expect(res.status).toBe(200);
    const { id } = await res.json();
    expect(typeof id).toBe('number');
    const row = db.db.prepare('SELECT * FROM sections WHERE id = ?').get(id);
    expect(row).toBeTruthy();
    expect(JSON.parse(row.genome_json)).toEqual(SEED_GENOMES[0]);
  });

  it('POST /api/sections: rejects an invalid genome with 400', async () => {
    const res = await fetch(`${baseUrl}/api/sections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ genome: { bpm: 'nope' }, code: 'x', source: 'llm', operator: 'seed', startedAt: 1 }),
    });
    expect(res.status).toBe(400);
  });

  it('POST /api/sections: rejects an invalid operator with 400', async () => {
    const res = await fetch(`${baseUrl}/api/sections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        genome: SEED_GENOMES[0],
        code: 'x',
        source: 'llm',
        operator: 'not-a-real-operator',
        startedAt: 1,
      }),
    });
    expect(res.status).toBe(400);
  });

  it('POST /api/events: happy path returns an id and persists the row', async () => {
    const sectionRes = await fetch(`${baseUrl}/api/sections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        genome: SEED_GENOMES[1],
        code: 'x',
        source: 'fallback',
        operator: 'mutate',
        parentA: 'deadbeefdeadbeef',
        startedAt: Date.now(),
        blindMode: true,
      }),
    });
    const { id: sectionId } = await sectionRes.json();

    const res = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sectionId, type: 'skip', offsetMs: 4200 }),
    });
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const row = db.db.prepare('SELECT * FROM events WHERE id = ?').get(id);
    expect(row.section_id).toBe(sectionId);
    expect(row.type).toBe('skip');
    expect(row.offset_ms).toBe(4200);
  });

  it('POST /api/events: rejects an invalid type with 400', async () => {
    const res = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sectionId: 1, type: 'downvote', offsetMs: 0 }),
    });
    expect(res.status).toBe(400);
  });

  it('POST /api/events: rejects a missing sectionId with 400', async () => {
    const res = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'upvote', offsetMs: 0 }),
    });
    expect(res.status).toBe(400);
  });
});

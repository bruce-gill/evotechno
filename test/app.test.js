import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createApp } from '../server/app.js';
import { SEED_GENOMES } from '../src/genome/seeds.js';
import { renderFallback } from '../src/audio/fallback.js';
import { registerVendoredSamplesHermetically } from './helpers/hermeticSamples.js';

let server;
let baseUrl;

const GOOD_CODE = 'stack(s("bd*4"), s("~ cp ~ cp"))';

beforeAll(async () => {
  // No network fetch: populate the sound registry hermetically (see
  // test/helpers/hermeticSamples.js) instead of createApp's real `loadSamples` fetch, so
  // POST /api/render's stage-2 check can still resolve "bd"/"cp" in GOOD_CODE for real.
  registerVendoredSamplesHermetically();
  const callModel = async () => ({
    text: GOOD_CODE,
    usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  });
  const app = await createApp({ loadSamples: false, callModel });
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
}, 30000);

afterAll(() => {
  server?.close();
});

describe('POST /api/render', () => {
  it('renders a valid genome and returns code, source, usage, cost', async () => {
    const res = await fetch(`${baseUrl}/api/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ genome: SEED_GENOMES[0], barCount: 32 }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.code).toBe(GOOD_CODE);
    expect(body.source).toBe('llm');
    expect(Array.isArray(body.usage)).toBe(true);
    expect(typeof body.estimatedCostUsd).toBe('number');
  });

  it('rejects an invalid genome with 400 rather than attempting to render it', async () => {
    const res = await fetch(`${baseUrl}/api/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ genome: { bpm: 'not-a-number' } }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBeTruthy();
  });

  it('rejects a missing genome with 400', async () => {
    const res = await fetch(`${baseUrl}/api/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/health', () => {
  it('reports the loaded sample count and model', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.sampleCount).toBeGreaterThan(0);
    expect(body.model).toBe('claude-haiku-4-5');
  });
});

describe('POST /api/render: fallback tier reaches the client end-to-end', () => {
  it('a persistently broken model response still returns a playable fallback pattern', async () => {
    const callModel = async () => ({
      text: 's("bd sn"', // broken syntax, both attempts
      usage: { input_tokens: 5, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    });
    const app = await createApp({ loadSamples: false, sampleNames: ['bd', 'sn'], callModel });
    const res = await new Promise((resolve, reject) => {
      const s = app.listen(0, () => {
        const { port } = s.address();
        fetch(`http://127.0.0.1:${port}/api/render`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ genome: SEED_GENOMES[5] }),
        })
          .then((r) => r.json().then((body) => ({ r, body })))
          .then(({ r, body }) => {
            s.close();
            resolve({ status: r.status, body });
          })
          .catch(reject);
      });
    });
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('fallback');
    expect(res.body.code).toBe(renderFallback(SEED_GENOMES[5]));
  });
});

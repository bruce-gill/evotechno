import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createApp } from '../server/app.js';
import { SEED_GENOMES } from '../src/genome/seeds.js';
import { renderFallback } from '../src/audio/fallback.js';
import { registerVendoredSamplesHermetically } from './helpers/hermeticSamples.js';
import { arrangeSection } from '../src/audio/arrange.js';

let server;
let baseUrl;

// Section generation is now TWO sequential calls (FOUNDATION then MELODY -- see
// server/anthropic.js's renderSection); callModel here must answer both roles distinctly. See
// src/llm/prompt.js's file header for why the split exists (a single call reliably produced mush
// with no discernible beat).
const GOOD_FOUNDATION_CODE = 'stack(s("bd*4"), s("~ cp ~ cp"))';
// A valid four-bar phrase: each bracketed bar is 8 steps on the 8th grid with at least two
// rests, which is what the stage-3 melody checks now require (test/structure.test.js).
const GOOD_MELODY_CODE =
  'note("<[72 ~ 75 79 ~ 82 79 ~] [77 ~ 75 72 ~ 70 ~ ~] [75 ~ 79 82 ~ 84 ~ ~] [77 ~ 75 72 ~ ~ ~ ~]>").sound("arpy")';
// Expressed through arrangeSection rather than hardcoded, so these stay assertions about the
// retry ladder's combination step and do not have to be rewritten whenever the melody's
// section envelope changes (test/arrange.test.js is what pins the envelope itself).
const GOOD_COMBINED_CODE = arrangeSection(GOOD_FOUNDATION_CODE, GOOD_MELODY_CODE, {
  barCount: 32,
});
const USAGE_STUB = { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };

beforeAll(async () => {
  // No network fetch: populate the sound registry hermetically (see
  // test/helpers/hermeticSamples.js) instead of createApp's real `loadSamples` fetch, so
  // POST /api/render's stage-2 check can still resolve "bd"/"cp"/"arpy" for real.
  registerVendoredSamplesHermetically();
  const callModel = async ({ userMessage }) => ({
    text: userMessage.includes('Your task: FOUNDATION') ? GOOD_FOUNDATION_CODE : GOOD_MELODY_CODE,
    usage: USAGE_STUB,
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
    expect(body.code).toBe(GOOD_COMBINED_CODE);
    expect(body.source).toBe('llm');
    expect(body.melodyDropped).toBe(false);
    expect(Array.isArray(body.usage)).toBe(true);
    expect(body.usage).toHaveLength(2); // one FOUNDATION call, one MELODY call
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

// The Express app: route wiring, sample-pack loading, and cached-prefix construction.
// Deliberately split from server/index.js (which only does .env loading, the @kabelsalat/web
// resolve-hook registration, and process startup) so this file — and everything it statically
// imports (@strudel/webaudio, the retry ladder, the prompt builder) — can be imported directly
// by tests without going through the hook-registration dance, as long as the test runner
// (Vitest, via vite.config.js's own resolve.alias) already handles that resolution itself. It
// exports a `createApp()` factory with every external dependency injectable, specifically so
// tests can exercise the full request/response cycle with a mocked `callModel` and zero network
// calls or API cost.
//
// TWO DIFFERENT SAMPLE-NAME SOURCES, on purpose — see server/vendoredSamples.js for the full
// story:
//   - The PROMPT's sample vocabulary comes from the VENDORED, checked-in list
//     (docs/sample-names.json via readVendoredSampleNames()). It must be byte-stable for
//     caching to work, so it cannot depend on a live fetch's content or ordering.
//   - The REAL runtime sound registry (used to actually validate — and eventually play — LLM
//     patterns via stage 2 / checkSoundNames) still comes from the live
//     `samples('github:tidalcycles/dirt-samples')` fetch at startup. That dependency is
//     unavoidable and correct: it's what makes stage-2 validation mean anything.

import express from 'express';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { samples, soundMap } from '@strudel/webaudio';
import { validateGenome, hashGenome } from '../src/genome/schema.js';
import { buildCachedPrefix } from '../src/llm/prompt.js';
import { readVendoredSampleNames } from './vendoredSamples.js';
import { createAnthropicClient, callHaiku, renderSection, estimateCost, MODEL } from './anthropic.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

export const DEFAULT_PORT = 3001;
export const SAMPLE_PACK = 'github:tidalcycles/dirt-samples';

export { readVendoredSampleNames };

/**
 * Every registered sample name off the LIVE soundMap (post-fetch), minus the "_base"
 * bookkeeping key (the sample pack's base URL, not a playable sound). Diagnostic only — proves
 * the real registry actually loaded — NOT used to build the prompt; see the file header.
 * @returns {string[]}
 */
export function readLiveSampleNames() {
  const m = typeof soundMap?.get === 'function' ? soundMap.get() : soundMap;
  return Object.keys(m ?? {}).filter((n) => n !== '_base');
}

/** Read the vendored cheat sheet that becomes part of the cached prompt prefix. */
export function readCheatSheetText() {
  return readFileSync(path.join(projectRoot, 'docs', 'strudel-cheatsheet.md'), 'utf8');
}

/**
 * Build the Express app.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.loadSamples] - fetch the real dirt-samples pack at startup, populating
 *   the LIVE registry that stage-2 validation checks patterns against (default true; tests that
 *   pre-populate the registry hermetically — see test/helpers/hermeticSamples.js — set this
 *   false to avoid a redundant real fetch).
 * @param {string[]} [opts.sampleNames] - override the PROMPT's sample vocabulary instead of
 *   reading the vendored list (docs/sample-names.json). Rarely needed; mainly for tests that
 *   want to exercise a deliberately different/smaller vocabulary.
 * @param {string} [opts.cheatSheetText] - override the cheat sheet text instead of reading it
 *   from disk.
 * @param {import('@anthropic-ai/sdk').default} [opts.client] - a pre-built Anthropic client.
 * @param {(req: {systemPrefix: string, userMessage: string}) => Promise<{text:string, usage:object}>} [opts.callModel]
 *   - inject to bypass the real API entirely (tests use this).
 * @param {Map<string,string>} [opts.memoStore] - genome-hash -> code memo cache (in-process
 *   only for Phase 2; PLAN.md decision #9: a deadline safety net, never the normal path).
 */
export async function createApp({
  loadSamples = true,
  sampleNames = null,
  cheatSheetText = null,
  client = null,
  callModel = null,
  memoStore = new Map(),
} = {}) {
  if (loadSamples) {
    // Populates the LIVE registry for real stage-2 validation of rendered patterns. Does NOT
    // feed the prompt — see the file header and server/vendoredSamples.js.
    await samples(SAMPLE_PACK);
  }
  const resolvedSampleNames = sampleNames ?? readVendoredSampleNames();
  const resolvedCheatSheetText = cheatSheetText ?? readCheatSheetText();
  const systemPrefix = buildCachedPrefix({
    sampleNames: resolvedSampleNames,
    cheatSheetText: resolvedCheatSheetText,
  });

  // Only construct a real Anthropic client (which requires resolvable credentials) when no
  // callModel override was supplied — tests always supply one, so they never need a key.
  const anthropicClient = client ?? (callModel ? null : createAnthropicClient());
  const modelCaller =
    callModel ??
    (({ systemPrefix: sp, userMessage }) =>
      callHaiku({ client: anthropicClient, systemPrefix: sp, userMessage }));

  const app = express();
  app.use(express.json());

  app.post('/api/render', async (req, res) => {
    const { genome, previousGenome = null, previousCode = null, barCount = 32 } = req.body ?? {};
    const check = validateGenome(genome);
    if (!check.valid) {
      res.status(400).json({ error: 'invalid genome', reason: check.reason, gene: check.gene });
      return;
    }

    try {
      const result = await renderSection({
        genome,
        previousGenome,
        previousCode,
        barCount,
        systemPrefix,
        callModel: modelCaller,
        memoLookup: (hash) => memoStore.get(hash) ?? null,
      });

      // Populate the memo cache on any successful (LLM-validated) render — the deadline safety
      // net PLAN.md decision #9 describes.
      if (result.source === 'llm') {
        memoStore.set(hashGenome(genome), result.code);
      }

      const usage = result.attempts.map((a) => a.usage);
      const estimatedCostUsd = result.attempts.reduce((sum, a) => sum + estimateCost(a.usage), 0);

      res.json({
        code: result.code,
        source: result.source,
        retried: result.retried,
        usage,
        estimatedCostUsd,
      });
    } catch (err) {
      res.status(500).json({ error: 'render failed', message: err?.message ?? String(err) });
    }
  });

  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      model: MODEL,
      // The prompt's vocabulary size (vendored, always populated).
      sampleCount: resolvedSampleNames.length,
      // The live registry's size (0 if loadSamples was false / not yet fetched) — a real
      // diagnostic of whether the actual sound pack loaded, independent of the prompt.
      liveSampleCount: readLiveSampleNames().length,
    });
  });

  return app;
}

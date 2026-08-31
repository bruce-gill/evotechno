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
import { samples, soundMap, registerSynthSounds } from '@strudel/webaudio';
import { validateGenome, hashGenome } from '../src/genome/schema.js';
import { buildCachedPrefix } from '../src/llm/prompt.js';
import { deterministicArc, ROLE_NAMES } from '../src/arrangement/plan.js';
import { readVendoredSampleNames } from './vendoredSamples.js';
import {
  createAnthropicClient,
  callHaiku,
  callPlannerModel,
  renderSection,
  planArc,
  estimateCost,
  MODEL,
  PLANNER_MODEL,
} from './anthropic.js';
import { createDb } from './db.js';
import { sectionFitness, geneMarginals } from '../src/fitness.js';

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
 * @param {string} [opts.dbPath] - better-sqlite3 file path. Defaults to ':memory:' — deliberately
 *   NOT the real on-disk store, so calling createApp() with no args (as every existing test does)
 *   never touches the filesystem. Real persistence (server/index.js, the actual runtime entry
 *   point) passes DEFAULT_DB_PATH from server/db.js explicitly. Ignored if `opts.db` is supplied.
 * @param {ReturnType<import('./db.js').createDb>} [opts.db] - a pre-built db handle (tests that
 *   want to inspect rows after the request can build one with createDb(':memory:') and pass it
 *   in, then read from it directly).
 */
export async function createApp({
  loadSamples = true,
  sampleNames = null,
  cheatSheetText = null,
  client = null,
  callModel = null,
  // No default: omitted means "make real planner calls", explicit null means "deterministic
  // arc only" (how tests opt out without a credential).
  callPlanner,
  memoStore = new Map(),
  dbPath = ':memory:',
  db = null,
} = {}) {
  if (loadSamples) {
    // Populates the LIVE registry for real stage-2 validation of rendered patterns. Does NOT
    // feed the prompt — see the file header and server/vendoredSamples.js.
    await samples(SAMPLE_PACK);
    // registerSynthSounds() was never called anywhere in this project before Task 1 of the
    // trance retarget (PLAN.md §2): it adds the oscillator-backed sounds (`sawtooth`, `square`,
    // `triangle`, `sine`, `supersaw`, plus a few more — 218 -> 237 registered names) that a real
    // synth lead needs. Without it, `leadSound: 'supersaw'` etc. would be REJECTED by stage 2 as
    // an unresolvable sample name — the system was structurally incapable of a synth lead.
    // Pure synchronous registry bookkeeping (registerSound calls), same as samples() above; no
    // AudioContext is touched until a sound is actually triggered, so this is safe in Node.
    registerSynthSounds();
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

  // The arrangement planner (src/arrangement/plan.js) runs on a larger model, far less often.
  // `callPlanner: null` disables it explicitly, which is how a test asks for the deterministic
  // arc without a credential; omitting it entirely gets the real call.
  const plannerCaller =
    callPlanner === undefined
      ? ({ model, maxTokens, system, userMessage }) =>
          callPlannerModel({ client: anthropicClient, model, maxTokens, system, userMessage })
      : callPlanner;

  // Phase 3 write path (PLAN.md §4 schema; scope note in the file header of server/db.js).
  // `db` lets a test build its own createDb(':memory:') and inspect rows directly afterward;
  // otherwise this opens (or creates) the real on-disk store at DEFAULT_DB_PATH.
  const store = db ?? createDb(dbPath);

  const app = express();
  app.use(express.json());

  app.post('/api/render', async (req, res) => {
    const {
      genome,
      previousGenome = null,
      previousCode = null,
      barCount = 32,
      role = null,
    } = req.body ?? {};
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
        role,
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
        // true when Call B (MELODY) failed validation twice and the section shipped as the
        // FOUNDATION alone (still source 'llm' — see server/anthropic.js's renderSection).
        // Diagnostic only; not persisted to the sections table.
        melodyDropped: Boolean(result.melodyDropped),
        usage,
        estimatedCostUsd,
      });
    } catch (err) {
      res.status(500).json({ error: 'render failed', message: err?.message ?? String(err) });
    }
  });

  // Write path for the `sections` table (PLAN.md §4). Called by the client once a rendered
  // candidate is actually about to start playing (i.e. right before/at the bar-boundary swap),
  // never speculatively for candidates that were generated but never used — so "every PLAYED
  // section has exactly one sections row" (Phase 3 acceptance criterion) holds by construction.
  const VALID_SOURCES = new Set(['llm', 'fallback', 'cache']);
  const VALID_OPERATORS = new Set(['seed', 'mutate', 'crossover', 'random']);
  app.post('/api/sections', (req, res) => {
    const {
      genome,
      code,
      source,
      parentA = null,
      parentB = null,
      operator,
      startedAt,
      blindMode = false,
      usage = null,
      role = null,
    } = req.body ?? {};

    const check = validateGenome(genome);
    if (!check.valid) {
      res.status(400).json({ error: 'invalid genome', reason: check.reason, gene: check.gene });
      return;
    }
    if (typeof code !== 'string' || code.length === 0) {
      res.status(400).json({ error: 'code is required' });
      return;
    }
    if (!VALID_SOURCES.has(source)) {
      res.status(400).json({ error: 'invalid source', allowed: [...VALID_SOURCES] });
      return;
    }
    if (!VALID_OPERATORS.has(operator)) {
      res.status(400).json({ error: 'invalid operator', allowed: [...VALID_OPERATORS] });
      return;
    }
    if (!Number.isFinite(startedAt)) {
      res.status(400).json({ error: 'startedAt (epoch ms) is required' });
      return;
    }
    if (role !== null && !ROLE_NAMES.includes(role)) {
      res.status(400).json({ error: 'invalid role', allowed: ROLE_NAMES });
      return;
    }

    try {
      const id = store.insertSection({
        genomeHash: hashGenome(genome),
        genomeJson: JSON.stringify(genome),
        code,
        source,
        parentA,
        parentB,
        operator,
        startedAt,
        role,
        blindMode: Boolean(blindMode),
        usageJson: usage,
      });
      res.json({ id });
    } catch (err) {
      res.status(500).json({ error: 'insert failed', message: err?.message ?? String(err) });
    }
  });

  // Write path for the `events` table (PLAN.md §4). APPEND ONLY — this route only ever inserts.
  const VALID_EVENT_TYPES = new Set(['upvote', 'skip', 'completed']);
  app.post('/api/events', (req, res) => {
    const { sectionId, type, offsetMs } = req.body ?? {};
    if (!Number.isInteger(sectionId)) {
      res.status(400).json({ error: 'sectionId (integer) is required' });
      return;
    }
    if (!VALID_EVENT_TYPES.has(type)) {
      res.status(400).json({ error: 'invalid type', allowed: [...VALID_EVENT_TYPES] });
      return;
    }
    if (!Number.isFinite(offsetMs) || offsetMs < 0) {
      res.status(400).json({ error: 'offsetMs (non-negative number) is required' });
      return;
    }

    try {
      const id = store.insertEvent({ sectionId, type, offsetMs, createdAt: Date.now() });
      res.json({ id });
    } catch (err) {
      res.status(500).json({ error: 'insert failed', message: err?.message ?? String(err) });
    }
  });

  // Plan the arrangement arc for the next N sections. Separate from /api/render because it runs
  // on a different cadence (once per plan, not once per section) and a different model — and
  // because it must never block a render: the client asks for a plan ahead of time and always
  // has the deterministic arc if this is slow or fails.
  app.post('/api/plan', async (req, res) => {
    const { length = 8, recent = [], startIndex = 0 } = req.body ?? {};
    if (!Number.isFinite(length) || length < 1 || length > 32) {
      res.status(400).json({ error: 'length must be between 1 and 32' });
      return;
    }
    try {
      const result = await planArc({
        length,
        recent: Array.isArray(recent) ? recent : [],
        startIndex: Number.isFinite(startIndex) ? startIndex : 0,
        callPlanner: plannerCaller,
      });
      // Not persisted: /api/state totals cost from sections.usage_json, and a plan is not a
      // section. Planner spend is reported here per call and is ~1/16th the cadence of a
      // render, so it is a small correction to the headline figure rather than part of it.
      const estimatedCostUsd = result.usage
        ? estimateCost(result.usage, { model: PLANNER_MODEL })
        : 0;
      res.json({
        plan: result.plan,
        source: result.source,
        reason: result.reason ?? null,
        estimatedCostUsd,
      });
    } catch (err) {
      // planArc already swallows planner failures into the deterministic arc, so reaching here
      // means something structural broke. Still answer with a usable arc rather than a 500.
      res.json({ plan: deterministicArc(length, startIndex), source: 'default', reason: String(err?.message ?? err), estimatedCostUsd: 0 });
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

  // GET /api/state — the read endpoint for archive, marginals, and cost (Phase 4).
  // Returns archive contents with fitness, per-gene marginals, and total cost.
  app.get('/api/state', (req, res) => {
    try {
      // Query all sections and events from DB.
      const sections = store.db.prepare('SELECT * FROM sections').all();
      const allEvents = store.db.prepare('SELECT * FROM events').all();

      // Build a map of section ID to that section's events.
      const eventsBySection = new Map();
      for (const event of allEvents) {
        if (!eventsBySection.has(event.section_id)) {
          eventsBySection.set(event.section_id, []);
        }
        eventsBySection.get(event.section_id).push(event);
      }

      // Group sections by genome_hash and compute fitness for each.
      const fitnessPerGenome = new Map(); // genome_hash -> {fitness, genome, sectionId}
      for (const section of sections) {
        const sectionEvents = eventsBySection.get(section.id) || [];
        const fitness = sectionFitness(sectionEvents);
        const genome = JSON.parse(section.genome_json);

        if (!fitnessPerGenome.has(section.genome_hash)) {
          fitnessPerGenome.set(section.genome_hash, {
            fitness: 0,
            count: 0,
            genome,
          });
        }

        const entry = fitnessPerGenome.get(section.genome_hash);
        entry.fitness += fitness;
        entry.count += 1;
      }

      // Compute mean fitness for each genome.
      const genomes = Array.from(fitnessPerGenome.entries()).map(([hash, entry]) => ({
        hash,
        genome: entry.genome,
        fitness: entry.fitness / entry.count,
      }));

      // Sort by fitness (descending) and take top 12 (archive size).
      genomes.sort((a, b) => b.fitness - a.fitness);
      const archive = genomes.slice(0, 12);

      // Compute per-gene marginals (correlational view).
      const marginals = geneMarginals(allEvents, sections);

      // Compute total cost from stored usage data.
      let totalEstimatedCostUsd = 0;
      for (const section of sections) {
        if (section.usage_json) {
          try {
            const usages = JSON.parse(section.usage_json);
            // usages is an array of usage objects from the render attempts
            if (Array.isArray(usages)) {
              for (const usage of usages) {
                totalEstimatedCostUsd += estimateCost(usage);
              }
            } else {
              totalEstimatedCostUsd += estimateCost(usages);
            }
          } catch (e) {
            // Silently skip malformed usage JSON
          }
        }
      }

      res.json({
        archive: archive.map((item) => ({
          genome: item.genome,
          fitness: item.fitness,
        })),
        marginals,
        totalEstimatedCostUsd,
        sectionCount: sections.length,
      });
    } catch (err) {
      res.status(500).json({
        error: 'state query failed',
        message: err?.message ?? String(err),
      });
    }
  });

  return app;
}

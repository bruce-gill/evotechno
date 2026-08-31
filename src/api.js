// Thin fetch wrappers around the Node render/persistence server (server/app.js). Relative paths
// only — `vite.config.js` proxies `/api/*` to the server in dev (default http://localhost:3001).
// Pure browser code: no Node builtins, must bundle for the browser. Verify with:
//   npx esbuild src/api.js --bundle --platform=browser --outfile=/dev/null

/**
 * POST /api/render — ask the server to render (and validate, both stages) a Strudel pattern for
 * a genome. Always resolves to *something* playable (llm / cache / fallback source) per the
 * retry ladder in server/anthropic.js — never rejects on a bad model response, only on a
 * transport-level failure (network down, non-2xx, bad JSON), which the caller must handle.
 *
 * @param {object} args
 * @param {object} args.genome
 * @param {object|null} [args.previousGenome]
 * @param {string|null} [args.previousCode]
 * @param {number} [args.barCount]
 * @returns {Promise<{code:string, source:'llm'|'cache'|'fallback', retried:boolean, usage:object[], estimatedCostUsd:number}>}
 */
export async function renderSection({
  genome,
  previousGenome = null,
  previousCode = null,
  barCount = 32,
  role = null,
}) {
  const res = await fetch('/api/render', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ genome, previousGenome, previousCode, barCount, role }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`POST /api/render failed (${res.status}): ${body.error ?? res.statusText}`);
  }
  return res.json();
}

/**
 * POST /api/sections — record one PLAYED section (write path only; PLAN.md §4). Call this once,
 * right as a candidate is about to become the now-playing pattern — never speculatively for
 * candidates that were generated but never used.
 *
 * @param {object} args
 * @param {object} args.genome
 * @param {string} args.code
 * @param {'llm'|'cache'|'fallback'} args.source
 * @param {string|null} args.parentA
 * @param {string|null} args.parentB
 * @param {'seed'|'mutate'|'crossover'|'random'} args.operator
 * @param {number} args.startedAt - epoch ms
 * @param {boolean} args.blindMode
 * @param {Array|object|null} [args.usage] - API usage data for cost tracking
 * @returns {Promise<number>} the new sections row id
 */
export async function recordSection({
  genome,
  code,
  source,
  parentA,
  parentB,
  operator,
  startedAt,
  blindMode,
  usage = null,
  role = null,
}) {
  const res = await fetch('/api/sections', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      genome,
      code,
      source,
      parentA,
      parentB,
      operator,
      startedAt,
      blindMode,
      usage,
      role,
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`POST /api/sections failed (${res.status}): ${body.error ?? res.statusText}`);
  }
  const { id } = await res.json();
  return id;
}

/**
 * POST /api/events — append one event row (upvote / skip / completed). APPEND ONLY.
 *
 * @param {object} args
 * @param {number} args.sectionId
 * @param {'upvote'|'skip'|'completed'} args.type
 * @param {number} args.offsetMs
 * @returns {Promise<number>} the new events row id
 */
export async function recordEvent({ sectionId, type, offsetMs }) {
  const res = await fetch('/api/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sectionId, type, offsetMs }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`POST /api/events failed (${res.status}): ${body.error ?? res.statusText}`);
  }
  const { id } = await res.json();
  return id;
}

/**
 * GET /api/state — read the current archive, marginals, and cost data (Phase 4).
 *
 * @returns {Promise<{
 *   archive: Array<{genome: object, fitness: number}>,
 *   marginals: object,
 *   totalEstimatedCostUsd: number,
 *   sectionCount: number
 * }>}
 */
export async function getState() {
  const res = await fetch('/api/state');
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`GET /api/state failed (${res.status}): ${body.error ?? res.statusText}`);
  }
  return res.json();
}

/**
 * POST /api/plan — ask the server for the arrangement arc covering the next `length` sections.
 *
 * Never on the critical path: the loop always has the deterministic arc, so this only ever
 * upgrades the shape. Callers should not await it before rendering.
 *
 * @param {{length?: number, startIndex?: number, recent?: Array<object>}} args
 * @returns {Promise<{plan: string[], source: 'llm'|'default', reason: string|null, estimatedCostUsd: number}>}
 */
export async function planArc({ length = 8, startIndex = 0, recent = [] }) {
  const res = await fetch('/api/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ length, startIndex, recent }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`POST /api/plan failed (${res.status}): ${body.error ?? res.statusText}`);
  }
  return res.json();
}

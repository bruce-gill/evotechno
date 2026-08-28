// The Claude Haiku call, and the retry ladder that sits on top of it.
//
// PLAN.md §5 in full:
//   generate -> stage 1 (headless validate.js) -> stage 2 (browser-registry soundCheck.js) ->
//   one retry with the SPECIFIC failure named in the prompt -> memoised code for this genome
//   hash -> style fallback template. Never let the deadline pass with nothing queued.
//
// Why stage 2 (sample-name resolution) runs here, server-side, in Node, even though
// soundCheck.js's own header comment says it "runs browser-side only": that comment describes
// *why the module is separate from validate.js* (it needs the live sample registry, which
// validate.js must never touch so it stays audio-free). It is not a claim that the registry can
// only be populated in a browser. `@strudel/webaudio`'s `samples()` / `getSound()` / `soundMap`
// are pure registry bookkeeping — no AudioContext, no AudioWorklet, no browser globals; sample
// *decoding* is lazy and only happens when a sound is actually triggered, which the retry ladder
// never does. Empirically confirmed under Vitest/Node during Phase 2 development: importing
// `@strudel/webaudio`, calling `samples('github:tidalcycles/dirt-samples')`, and calling
// `getSound(name)` all work headlessly in Node once the `@kabelsalat/web` resolution quirk (see
// server/kabelsalatResolveHook.mjs) is worked around — the same quirk vite.config.js already
// works around for `npm test`. Running both validation stages server-side, before code is ever
// sent to the browser, is what makes the retry ladder's behavior (PLAN.md's acceptance
// criteria: deterministic retry-then-fallback, retry prompts naming offending samples)
// automatically testable without a real browser or audio hardware.
//
// eval-of-model-generated-code note (PLAN.md §1.3): validatePattern() below evaluates
// LLM-generated JavaScript via @strudel/core's `evaluate()` (itself a `new Function(...)` call).
// On localhost with your own key this is an accepted risk, not an oversight — see validate.js
// and PLAN.md §1.3 for the full reasoning. It would need real sandboxing before multi-user.

import Anthropic from '@anthropic-ai/sdk';
import { validatePattern } from '../src/validate.js';
import { extractSoundNames, checkSoundNames } from '../src/soundCheck.js';
import { hashGenome } from '../src/genome/schema.js';
import { renderFallback } from '../src/audio/fallback.js';
import { buildUserMessage } from '../src/llm/prompt.js';

// Never substitute a different model — PLAN.md §5 chose this deliberately for cost
// (~$0.004/section, ~25¢/hour at a steady cadence).
export const MODEL = 'claude-haiku-4-5';
export const MAX_TOKENS = 1200;
export const TEMPERATURE = 1.0;

// Haiku 4.5 list pricing, $/million tokens (see claude-api skill's model table). Cache
// read/write are expressed as multiples of the base input price per Anthropic's documented
// caching economics (~0.1x for reads, ~1.25x for writes) — used only for the cost meter's
// estimate, not for billing.
const PRICE_PER_MTOK = {
  input: 1.0,
  output: 5.0,
  cacheWrite: 1.25,
  cacheRead: 0.1,
};

/**
 * Estimate the dollar cost of one API call from its usage block.
 * @param {{input_tokens?: number, output_tokens?: number, cache_creation_input_tokens?: number, cache_read_input_tokens?: number}} usage
 * @returns {number}
 */
export function estimateCost(usage) {
  const {
    input_tokens = 0,
    output_tokens = 0,
    cache_creation_input_tokens = 0,
    cache_read_input_tokens = 0,
  } = usage ?? {};
  return (
    (input_tokens * PRICE_PER_MTOK.input +
      output_tokens * PRICE_PER_MTOK.output +
      cache_creation_input_tokens * PRICE_PER_MTOK.cacheWrite +
      cache_read_input_tokens * PRICE_PER_MTOK.cacheRead) /
    1_000_000
  );
}

/** Construct an Anthropic client. Zero-arg form resolves credentials from the environment. */
export function createAnthropicClient(opts = {}) {
  return new Anthropic(opts);
}

/**
 * Defensively strip a markdown code fence the model may have wrapped the pattern in
 * (```js ... ``` / ```javascript ... ``` / ```strudel ... ``` / bare ``` ... ```), per
 * PLAN.md §5: "Response is pattern code only. Strip markdown fences defensively."
 * @param {string} text
 * @returns {string}
 */
export function stripMarkdownFences(text) {
  if (typeof text !== 'string') return '';
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n?```$/);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * The single real network call. Uses `cache_control` on the system block so the byte-stable
 * prefix built by src/llm/prompt.js is cached across calls (PLAN.md §5). No `thinking` (this is
 * a formatting task, not a reasoning one) — `temperature: 1.0` because variation is the product.
 *
 * @param {object} args
 * @param {Anthropic} args.client
 * @param {string} args.systemPrefix - the cached, byte-stable prefix (unchanged across calls)
 * @param {string} args.userMessage - the volatile per-request tail
 * @returns {Promise<{text: string, usage: {input_tokens:number, output_tokens:number, cache_creation_input_tokens:number, cache_read_input_tokens:number}}>}
 */
export async function callHaiku({ client, systemPrefix, userMessage }) {
  const response = await client.messages.create({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    temperature: TEMPERATURE,
    system: [{ type: 'text', text: systemPrefix, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: userMessage }],
  });
  const textBlock = response.content?.find((b) => b.type === 'text');
  const usage = response.usage ?? {};
  return {
    text: stripMarkdownFences(textBlock?.text ?? ''),
    usage: {
      input_tokens: usage.input_tokens ?? 0,
      output_tokens: usage.output_tokens ?? 0,
      cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
      cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
    },
  };
}

/**
 * The full retry ladder for one section: generate -> stage 1 -> stage 2 -> one retry (with the
 * specific failure named) -> memoised code for this genome hash -> style fallback template.
 * Never throws on a bad LLM response — always resolves to *something* playable, per PLAN.md's
 * "never let the deadline pass with nothing queued".
 *
 * `callModel` is injected (rather than this module constructing the Anthropic client itself) so
 * the ladder's control flow — retry-then-fallback, retry-prompt content — is fully testable
 * without any network access or API cost. The real path passes
 * `({systemPrefix, userMessage}) => callHaiku({client, systemPrefix, userMessage})`.
 *
 * @param {object} args
 * @param {object} args.genome - target genome for this section (already validated by the caller)
 * @param {object|null} [args.previousGenome]
 * @param {string|null} [args.previousCode]
 * @param {number} [args.barCount]
 * @param {string} args.systemPrefix - the cached prefix, built once by src/llm/prompt.js
 * @param {(req: {systemPrefix: string, userMessage: string}) => Promise<{text: string, usage: object}>} args.callModel
 * @param {(genomeHash: string) => string|null} [args.memoLookup] - PLAN.md #9: a deadline
 *   safety net only, never the normal path.
 * @param {number} [args.cycles] - queryArc window for both validation stages
 * @returns {Promise<{
 *   code: string,
 *   source: 'llm'|'cache'|'fallback',
 *   retried: boolean,
 *   attempts: Array<{userMessage: string, code: string, usage: object}>,
 *   lastFailure?: {stage: 'stage1'|'stage2', reason?: string, missing?: string[]},
 * }>}
 */
export async function renderSection({
  genome,
  previousGenome = null,
  previousCode = null,
  barCount = 32,
  systemPrefix,
  callModel,
  memoLookup = () => null,
  cycles = 4,
}) {
  if (!systemPrefix) throw new Error('renderSection requires systemPrefix');
  if (typeof callModel !== 'function') throw new Error('renderSection requires callModel');

  const attempts = [];
  let retryFeedback = null;

  // Exactly two attempts: the initial generation, and the ONE retry PLAN.md §5 allows.
  for (let attempt = 0; attempt < 2; attempt++) {
    const userMessage = buildUserMessage({
      genome,
      previousGenome,
      previousCode,
      barCount,
      retryFeedback,
    });
    const { text, usage } = await callModel({ systemPrefix, userMessage });
    const code = stripMarkdownFences(text);
    attempts.push({ userMessage, code, usage });

    const stage1 = await validatePattern(code, { cycles });
    if (!stage1.ok) {
      retryFeedback = { stage: 'stage1', reason: stage1.reason };
      continue;
    }

    const names = extractSoundNames(stage1.pattern, { cycles });
    const stage2 = checkSoundNames(names);
    if (!stage2.ok) {
      retryFeedback = { stage: 'stage2', missing: stage2.missing };
      continue;
    }

    return { code, source: 'llm', retried: attempt > 0, attempts };
  }

  // Both attempts failed validation. Memoised code for this exact genome is the deadline
  // safety net (PLAN.md decision #9 — never the normal path); the style fallback template is
  // the last resort, guaranteed by test/fallback.test.js to pass both stages for every style.
  const hash = hashGenome(genome);
  const memoCode = memoLookup(hash);
  if (memoCode) {
    return { code: memoCode, source: 'cache', retried: true, attempts, lastFailure: retryFeedback };
  }
  const fallbackCode = renderFallback(genome);
  return { code: fallbackCode, source: 'fallback', retried: true, attempts, lastFailure: retryFeedback };
}

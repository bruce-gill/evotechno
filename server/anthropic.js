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
import { sanitizePattern } from '../src/audio/sanitize.js';
import { checkMelody, checkChordProgressionMoves } from '../src/audio/structure.js';
import { arrangeSection } from '../src/audio/arrange.js';
import { buildPlannerMessages, parsePlannerResponse } from '../src/llm/planner.js';
import { deterministicArc, validatePlan, roleSpec } from '../src/arrangement/plan.js';
import { buildFoundationUserMessage, buildMelodyUserMessage } from '../src/llm/prompt.js';

// Never substitute a different model — PLAN.md §5 chose this deliberately for cost
// (~$0.004/section/call, ~25¢/hour at a steady cadence for ONE call. Section generation is now
// TWO sequential calls — see the "TWO-CALL SECTION GENERATION" note on renderSection() below —
// so the realistic per-section figure is roughly double that at the token level, but call B's
// system prefix is a cache READ (0.1x the base input price), so the actual marginal cost of the
// second call is small: mostly its own (short) output tokens plus a cheap cache-read charge for
// re-presenting the prefix. Never substitute a different model for either call.
export const MODEL = 'claude-haiku-4-5';

// The ARRANGEMENT PLANNER runs on a larger model, and this is NOT a substitution of the rule
// above -- it is a different, much rarer call. The renderer runs twice per section; the planner
// runs once per plan (~8 sections), so it is roughly 1/16th the frequency. It also reasons over
// listening history rather than writing pattern code, which is the kind of task where
// capability actually pays: an A/B on melody writing found phrase STRUCTURE mattered far more
// than model size, but arc planning is genuinely a judgement problem. Amortised, it adds about
// $0.002/section. See PLAN.md §5.
export const PLANNER_MODEL = 'claude-opus-5';
export const PLANNER_MAX_TOKENS = 400;
export const MAX_TOKENS = 1200;
export const TEMPERATURE = 1.0;

// Haiku 4.5 list pricing, $/million tokens (see claude-api skill's model table). Cache
// read/write are expressed as multiples of the base input price per Anthropic's documented
// caching economics (~0.1x for reads, ~1.25x for writes) — used only for the cost meter's
// estimate, not for billing.
// $/million tokens, per model. Cache writes are 1.25x that model's input rate and cache reads
// 0.1x, which is why they are derived rather than typed out. Keyed by the exact model id so a
// mis-typed id is a missing key (and throws below) rather than a silently wrong bill.
const BASE_PRICE_PER_MTOK = {
  'claude-haiku-4-5': { input: 1.0, output: 5.0 },
  'claude-opus-5': { input: 5.0, output: 25.0 },
};

function pricesFor(model) {
  const base = BASE_PRICE_PER_MTOK[model];
  if (!base) throw new Error(`no pricing recorded for model "${model}"`);
  return { ...base, cacheWrite: base.input * 1.25, cacheRead: base.input * 0.1 };
}

/**
 * Estimate the dollar cost of one API call from its usage block.
 *
 * Defaults to the section renderer's model, so every existing call site keeps its meaning; the
 * planner passes its own (see PLANNER_MODEL), which is 5x the input rate and would otherwise be
 * under-reported by a factor of five.
 *
 * @param {{input_tokens?: number, output_tokens?: number, cache_creation_input_tokens?: number, cache_read_input_tokens?: number}} usage
 * @param {{model?: string}} [opts]
 * @returns {number}
 */
export function estimateCost(usage, { model = MODEL } = {}) {
  const PRICE_PER_MTOK = pricesFor(model);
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
 * The planner's network call. Deliberately unlike `callHaiku`: a larger model, no cached prefix
 * (nothing here is reused across calls), and adaptive thinking, because unlike pattern-writing
 * this IS a reasoning task -- it weighs listening history against arc shape.
 *
 * @param {object} args
 * @param {Anthropic} args.client
 * @param {string} args.model
 * @param {number} args.maxTokens
 * @param {string} args.system
 * @param {string} args.userMessage
 * @returns {Promise<{text: string, usage: object}>}
 */
export async function callPlannerModel({ client, model, maxTokens, system, userMessage }) {
  const response = await client.messages.create({
    model,
    max_tokens: maxTokens,
    thinking: { type: 'adaptive' },
    system,
    messages: [{ role: 'user', content: userMessage }],
  });
  const text = response.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim();
  return { text, usage: response.usage };
}

/**
 * Run one "generate -> sanitize -> stage 1 -> stage 2" attempt loop (up to two tries: the
 * initial generation and the ONE retry PLAN.md §5 allows), for whichever call is passed in via
 * `buildUserMessage`. Shared by both the FOUNDATION and MELODY halves of `renderSection` below —
 * the only difference between the two calls is which `buildUserMessage` function is passed and
 * which code gets validated (`codeToValidate`), so the retry/attempt/validate bookkeeping lives
 * here exactly once.
 *
 * @param {object} args
 * @param {string} args.callLabel - 'foundation' | 'melody', recorded on each attempt for logging
 * @param {string} args.systemPrefix
 * @param {(req: {systemPrefix: string, userMessage: string}) => Promise<{text: string, usage: object}>} args.callModel
 * @param {(retryFeedback: object|null) => string} args.buildUserMessage - given the previous
 *   attempt's failure (or null on the first try), returns this attempt's volatile user message
 * @param {(rawModelCode: string) => string} [args.codeToValidate] - maps the sanitized code the
 *   model just returned into the code that actually gets run through stage 1 / stage 2 (identity
 *   for FOUNDATION; wraps into the combined `stack(foundation, melody)` for MELODY)
 * @param {(code: string) => {ok: boolean, reason?: string}} [args.structureCheck] - stage 3:
 *   a musical-structure check on the model's own output, run only after stages 1 and 2 pass.
 *   Unlike those, it judges code that RUNS correctly but sounds wrong (see src/audio/structure.js).
 *   Its failures feed the same single retry.
 * @param {number} [args.cycles]
 * @returns {Promise<{
 *   ok: boolean,
 *   code: string|null,          // the model's own sanitized output (not codeToValidate's wrapping)
 *   validatedCode: string|null, // what actually passed validation (== codeToValidate(code) on success)
 *   attempts: Array<{call: string, userMessage: string, code: string, usage: object}>,
 *   retried: boolean,
 *   lastFailure: {stage: 'stage1'|'stage2', reason?: string, missing?: string[]}|null,
 * }>}
 */
async function runCallWithRetry({
  callLabel,
  systemPrefix,
  callModel,
  buildUserMessage,
  codeToValidate = (code) => code,
  structureCheck = null,
  cycles = 4,
}) {
  const attempts = [];
  let retryFeedback = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    const userMessage = buildUserMessage(retryFeedback);
    const { text, usage } = await callModel({ systemPrefix, userMessage });
    // Clamp effect parameters BEFORE validating, so the code that gets validated, stored, and
    // played is the same code. The prompt states these ranges, but a prompt is a request; this
    // is the guarantee. See src/audio/sanitize.js for why unbounded values are not merely ugly
    // but corrupt the fitness signal.
    const rawCode = stripMarkdownFences(text);
    const { code, adjustments } = sanitizePattern(rawCode);
    if (adjustments.length) {
      console.warn(
        '[sanitize] clamped %d effect arg(s) (%s call): %s',
        adjustments.length,
        callLabel,
        adjustments.map((a) => `${a.effect} ${a.from}->${a.to}`).join(', '),
      );
    }
    attempts.push({ call: callLabel, userMessage, code, usage });

    const candidate = sanitizePattern(codeToValidate(code)).code;
    const stage1 = await validatePattern(candidate, { cycles });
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

    // Stage 3 judges the model's OWN output (`code`), not `candidate`: for the MELODY call the
    // candidate is the combined stack, whose foundation half legitimately contains the chords
    // and the hats+clap comma that the melody half is forbidden.
    const structure = structureCheck ? structureCheck(code) : { ok: true };
    if (!structure.ok) {
      retryFeedback = { stage: 'structure', reason: structure.reason };
      continue;
    }

    return { ok: true, code, validatedCode: candidate, attempts, retried: attempt > 0, lastFailure: null };
  }

  return { ok: false, code: null, validatedCode: null, attempts, retried: true, lastFailure: retryFeedback };
}

/**
 * Combine the FOUNDATION and MELODY calls' outputs into the one pattern that actually plays,
 * applying the melody's section arrangement envelope (src/audio/arrange.js) as it does so. The
 * envelope is part of the CANONICAL code -- stored, memoised and validated with the rest -- while
 * the section-phase shift is applied at playback only.
 * @param {string} foundationCode
 * @param {string} melodyCode
 * @param {number} barCount
 * @returns {string}
 */
function combineFoundationAndMelody(foundationCode, melodyCode, barCount) {
  return arrangeSection(foundationCode, melodyCode, { barCount });
}

/**
 * Render one section via TWO sequential Haiku calls (the split that replaced the original
 * single-call design — see the "TWO-CALL SECTION GENERATION" note at the top of
 * src/llm/prompt.js for why: one call asked to produce an entire section reliably produced mush
 * with no discernible beat).
 *
 *   Call A — FOUNDATION: drums + a simple chord progression, at most one movement element.
 *   Call B — MELODY: given Call A's validated code as context, one monophonic line on top.
 *   Combined as `stack(foundationCode, melodyCode)`.
 *
 * Both calls share the exact same byte-identical `systemPrefix` (load-bearing for the prompt
 * cache — see src/llm/prompt.js's header) and go through the SAME two-stage validation
 * (validatePattern / checkSoundNames) with the SAME one-retry-then-give-up ladder PLAN.md §5
 * specifies, via `runCallWithRetry` above. What differs from the original single-call ladder is
 * what happens on total failure of each half — PLAN.md's "never let the deadline pass with
 * nothing queued" still holds, but now in two tiers:
 *
 *   - FOUNDATION fails twice -> skip MELODY entirely, fall back to memoised code for this exact
 *     genome hash, else the style fallback template (identical to the original single-call
 *     fallback path).
 *   - MELODY fails twice (FOUNDATION already validated and known-good) -> ship the FOUNDATION
 *     ALONE, source 'llm'. A section with no melody is still perfectly listenable; no section is
 *     not. This is deliberately NOT a fallback-tier result — the foundation genuinely is a valid
 *     LLM-rendered section, just a thinner one than intended.
 *
 * `callModel` is injected (rather than this module constructing the Anthropic client itself) so
 * the ladder's control flow is fully testable without any network access or API cost. The real
 * path passes `({systemPrefix, userMessage}) => callHaiku({client, systemPrefix, userMessage})`
 * for BOTH calls — same function, same client, same cached prefix; only the volatile user
 * message differs between them.
 *
 * @param {object} args
 * @param {object} args.genome - target genome for this section (already validated by the caller)
 * @param {object|null} [args.previousGenome]
 * @param {string|null} [args.previousCode] - previous section's COMBINED code, for continuity
 * @param {number} [args.barCount]
 * @param {string} args.systemPrefix - the cached prefix, built once by src/llm/prompt.js, shared
 *   byte-for-byte across both calls
 * @param {(req: {systemPrefix: string, userMessage: string}) => Promise<{text: string, usage: object}>} args.callModel
 * @param {(genomeHash: string) => string|null} [args.memoLookup] - PLAN.md #9: a deadline
 *   safety net only, never the normal path.
 * @param {number} [args.cycles] - queryArc window for both validation stages
 * @returns {Promise<{
 *   code: string,
 *   source: 'llm'|'cache'|'fallback',
 *   retried: boolean,
 *   melodyDropped: boolean,
 *   attempts: Array<{call: string, userMessage: string, code: string, usage: object}>,
 *   lastFailure?: {stage: 'stage1'|'stage2', reason?: string, missing?: string[]},
 * }>}
 */
export async function renderSection({
  genome,
  previousGenome = null,
  previousCode = null,
  barCount = 32,
  role = null,
  systemPrefix,
  callModel,
  memoLookup = () => null,
  cycles = 4,
}) {
  if (!systemPrefix) throw new Error('renderSection requires systemPrefix');
  if (typeof callModel !== 'function') throw new Error('renderSection requires callModel');

  // ---- Call A: FOUNDATION ----
  const foundation = await runCallWithRetry({
    callLabel: 'foundation',
    systemPrefix,
    callModel,
    cycles,
    buildUserMessage: (retryFeedback) =>
      buildFoundationUserMessage({
        genome,
        previousGenome,
        previousCode,
        barCount,
        role,
        retryFeedback,
      }),
    structureCheck: checkChordProgressionMoves,
  });

  if (!foundation.ok) {
    // FOUNDATION itself failed both attempts -> skip MELODY entirely and fall back, exactly like
    // the original single-call ladder: memoised code for this genome hash, else the style
    // template. Never let the deadline pass with nothing queued.
    // Role-scoped: the same genome voiced as a breakdown and as a drop are different music,
    // so a memo keyed on the genome alone would hand back the wrong one.
    const hash = role ? `${hashGenome(genome)}:${role}` : hashGenome(genome);
    const memoCode = memoLookup(hash);
    if (memoCode) {
      return {
        code: memoCode,
        source: 'cache',
        retried: true,
        melodyDropped: false,
        attempts: foundation.attempts,
        lastFailure: foundation.lastFailure,
      };
    }
    const fallbackCode = renderFallback(genome);
    return {
      code: fallbackCode,
      source: 'fallback',
      retried: true,
      melodyDropped: false,
      attempts: foundation.attempts,
      lastFailure: foundation.lastFailure,
    };
  }

  // ---- Call B: MELODY ----
  const foundationCode = foundation.validatedCode;

  // Some roles have no lead at all: an `intro` establishing the groove and an `outro` clearing
  // the way are defined by the hook's ABSENCE (src/arrangement/plan.js), and the section-role
  // contract in the prompt tells the model this call is skipped for them. Skipping it is what
  // makes that true -- and it is what makes the lead's arrival in the next section land. Also
  // saves a call on roughly a quarter of all sections.
  if (role && roleSpec(role).lead === false) {
    return {
      code: foundationCode,
      source: 'llm',
      retried: foundation.retried,
      melodyDropped: false,
      attempts: foundation.attempts,
      lastFailure: null,
    };
  }

  const melody = await runCallWithRetry({
    callLabel: 'melody',
    systemPrefix,
    callModel,
    cycles,
    buildUserMessage: (retryFeedback) =>
      buildMelodyUserMessage({ genome, foundationCode, barCount, role, retryFeedback }),
    codeToValidate: (melodyCode) => combineFoundationAndMelody(foundationCode, melodyCode, barCount),
    structureCheck: checkMelody,
  });

  const attempts = [...foundation.attempts, ...melody.attempts];

  if (!melody.ok) {
    // MELODY failed both attempts, but FOUNDATION already validated on its own — ship it alone
    // rather than dropping the whole section to a fallback template. A section with no melody is
    // still perfectly listenable; no section is not (PLAN.md's "never let the deadline pass with
    // nothing queued", applied one tier down).
    return {
      code: foundationCode,
      source: 'llm',
      retried: true,
      melodyDropped: true,
      attempts,
      lastFailure: melody.lastFailure,
    };
  }

  return {
    code: melody.validatedCode,
    source: 'llm',
    retried: foundation.retried || melody.retried,
    melodyDropped: false,
    attempts,
  };
}


/**
 * Plan the arrangement arc for the next `length` sections.
 *
 * Runs on PLANNER_MODEL (larger than the renderer -- see its declaration for why that is not a
 * violation of PLAN.md §5's "never substitute a different model"). It has no cached prefix and no
 * retry: a failed or malformed plan silently becomes the deterministic arc, which is always
 * musically valid, so there is no failure mode worth spending a second call on.
 *
 * @param {object} args
 * @param {number} [args.length]
 * @param {Array<{role?: string, genome: object, fitness: number}>} [args.recent]
 * @param {number} [args.startIndex]
 * @param {(req: {model: string, maxTokens: number, system: string, userMessage: string}) => Promise<{text: string, usage: object}>} args.callPlanner
 * @returns {Promise<{plan: string[], source: 'llm'|'default', usage: object|null, reason?: string}>}
 */
export async function planArc({ length = 8, recent = [], startIndex = 0, callPlanner }) {
  const fallback = () => deterministicArc(length, startIndex);
  if (typeof callPlanner !== 'function') {
    return { plan: fallback(), source: 'default', usage: null, reason: 'no planner configured' };
  }

  const { system, user } = buildPlannerMessages({ length, recent, startIndex });
  let text;
  let usage = null;
  try {
    const res = await callPlanner({
      model: PLANNER_MODEL,
      maxTokens: PLANNER_MAX_TOKENS,
      system,
      userMessage: user,
    });
    text = res.text;
    usage = res.usage ?? null;
  } catch (err) {
    console.warn('[planner] call failed, using the deterministic arc: %s', err?.message ?? err);
    return { plan: fallback(), source: 'default', usage: null, reason: String(err?.message ?? err) };
  }

  const parsed = parsePlannerResponse(text);
  if (!parsed.ok) {
    console.warn('[planner] unparseable response, using the deterministic arc: %s', parsed.reason);
    return { plan: fallback(), source: 'default', usage, reason: parsed.reason };
  }

  const checked = validatePlan(parsed.plan, { length });
  if (!checked.ok) {
    console.warn('[planner] rejected plan, using the deterministic arc: %s', checked.reason);
    return { plan: fallback(), source: 'default', usage, reason: checked.reason };
  }

  return { plan: checked.plan, source: 'llm', usage };
}

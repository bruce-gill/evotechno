// Live prompt-cache verification against the real Anthropic API, for the two-call section
// architecture (see src/llm/prompt.js's file header and server/anthropic.js's renderSection):
// hard requirement is that Call A (FOUNDATION) and Call B (MELODY) share one byte-identical
// cached system prefix, verified via `usage.cache_read_input_tokens` on the second call.
//
// The system prefix built below comes from the vendored, checked-in sample-name list
// (docs/sample-names.json), not a live GitHub fetch -- see server/vendoredSamples.js. That's
// what makes it byte-stable across the two calls in this test (and across process runs), which
// is the actual precondition for the cache_read assertion below to mean anything.
//
// This test makes exactly the SAME two calls production makes for one section (FOUNDATION, then
// MELODY fed the real FOUNDATION output as context) rather than exercising the full retry
// ladder, specifically to keep this file's real API usage at a fixed, known "at most 2 calls" --
// the retry ladder itself (server/anthropic.js's renderSection) is exercised only with a mocked
// callModel elsewhere (test/renderLadder.test.js), at zero cost and zero network.
//
// Cost discipline, two layers:
//   1. Skipped entirely without ANTHROPIC_API_KEY, same as every other credential-gated test
//      here, so `npm test` stays free and deterministic for anyone without a key.
//   2. ALSO gated behind an explicit EVOTECHNO_LIVE_TESTS=1 opt-in, separate from having a key.
//      A real deployment's .env always has the key (the server needs it to run at all), so
//      gating on the key alone would mean every ordinary `npm test` silently spends real money
//      AND depends on network reachability to Anthropic's API, forever -- exactly the kind of
//      invisible regression this project is trying to avoid (see test/promptCacheSize.test.js).
//      `npm test` must stay hermetic: no billable calls, no network calls of any kind, full stop
//      -- key presence is not consent. This file makes real, billed generation calls (at most
//      2), so it must be opted into on purpose: `npm run test:live`, which sets
//      EVOTECHNO_LIVE_TESTS=1 and runs this file together with promptCacheSize.test.js's exact
//      (also opt-in) check -- both are real network round-trips to Anthropic, so both live under
//      the same gate and the same script even though only this file's calls are billed.
import { describe, it, expect, beforeAll } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from '../server/dotenv.js';
import { createAnthropicClient, callHaiku, stripMarkdownFences } from '../server/anthropic.js';
import { buildCachedPrefix, buildFoundationUserMessage, buildMelodyUserMessage } from '../src/llm/prompt.js';
import { readVendoredSampleNames, readCheatSheetText } from '../server/app.js';
import { validatePattern } from '../src/validate.js';
import { extractSoundNames, checkSoundNames } from '../src/soundCheck.js';
import { sanitizePattern } from '../src/audio/sanitize.js';
import { SEED_GENOMES } from '../src/genome/seeds.js';
import { registerVendoredSamplesHermetically } from './helpers/hermeticSamples.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadDotEnv(path.join(__dirname, '..', '.env'));

const hasKey = Boolean(process.env.ANTHROPIC_API_KEY);
const optedIn = process.env.EVOTECHNO_LIVE_TESTS === '1';
const shouldRun = hasKey && optedIn;

describe.skipIf(!shouldRun)('live two-call section verification (real API, exactly 2 calls)', () => {
  let client;
  let systemPrefix;

  beforeAll(() => {
    registerVendoredSamplesHermetically(); // local stage-2 checks below, no network for this part
    const sampleNames = readVendoredSampleNames();
    const cheatSheetText = readCheatSheetText();
    systemPrefix = buildCachedPrefix({ sampleNames, cheatSheetText });
    client = createAnthropicClient();
  }, 30000);

  it(
    'FOUNDATION then MELODY (fed the real FOUNDATION output) share the cached prefix, and cache_read_input_tokens > 0 on call 2',
    async () => {
      const genome = SEED_GENOMES[0];

      // Call A: FOUNDATION.
      const foundationUserMessage = buildFoundationUserMessage({ genome, barCount: 32 });
      const callA = await callHaiku({ client, systemPrefix, userMessage: foundationUserMessage });
      console.log('[live two-call test] call A (FOUNDATION) usage:', callA.usage);
      const foundationCode = sanitizePattern(stripMarkdownFences(callA.text)).code;
      console.log('[live two-call test] call A (FOUNDATION) code:\n', foundationCode);

      // Call B: MELODY, fed call A's REAL output as context -- exactly what production does.
      const melodyUserMessage = buildMelodyUserMessage({ genome, foundationCode, barCount: 32 });
      const callB = await callHaiku({ client, systemPrefix, userMessage: melodyUserMessage });
      console.log('[live two-call test] call B (MELODY) usage:', callB.usage);
      const melodyCode = sanitizePattern(stripMarkdownFences(callB.text)).code;
      console.log('[live two-call test] call B (MELODY) code:\n', melodyCode);

      // Call A should engage the cache in SOME direction: either a cold write (first time this
      // exact prefix is seen within the ephemeral TTL) or -- if a previous run already warmed
      // it -- a read. Either proves caching is active for this prefix; which one depends on
      // whether a prior run happened in the last few minutes, not on correctness.
      const callACached =
        callA.usage.cache_creation_input_tokens > 0 || callA.usage.cache_read_input_tokens > 0;
      expect(callACached).toBe(true);
      // Call B, with the byte-identical prefix, must read it from cache rather than
      // reprocessing it -- this is the exact hard requirement for the two-call design.
      expect(callB.usage.cache_read_input_tokens).toBeGreaterThan(0);

      expect(typeof callA.text).toBe('string');
      expect(callA.text.length).toBeGreaterThan(0);
      expect(typeof callB.text).toBe('string');
      expect(callB.text.length).toBeGreaterThan(0);

      // Sanity-check the two-call flow actually produces valid, playable output -- entirely
      // local (no further network/API calls): the FOUNDATION alone, and the combined
      // stack(foundation, melody), both through the same two validation stages the real retry
      // ladder uses.
      const foundationCheck = await validatePattern(foundationCode);
      console.log(
        '[live two-call test] FOUNDATION stage 1:',
        foundationCheck.ok ? `OK (${foundationCheck.hapCount} onsets)` : `FAILED (${foundationCheck.reason})`,
      );
      expect(foundationCheck.ok).toBe(true);
      const foundationNames = extractSoundNames(foundationCheck.pattern);
      const foundationStage2 = checkSoundNames(foundationNames);
      console.log('[live two-call test] FOUNDATION stage 2 missing:', foundationStage2.missing);
      expect(foundationStage2.ok).toBe(true);

      const combinedCode = sanitizePattern(`stack(\n  ${foundationCode},\n  ${melodyCode}\n)`).code;
      const combinedCheck = await validatePattern(combinedCode);
      console.log(
        '[live two-call test] COMBINED (foundation+melody) stage 1:',
        combinedCheck.ok ? `OK (${combinedCheck.hapCount} onsets)` : `FAILED (${combinedCheck.reason})`,
      );
      if (combinedCheck.ok) {
        const combinedNames = extractSoundNames(combinedCheck.pattern);
        const combinedStage2 = checkSoundNames(combinedNames);
        console.log('[live two-call test] COMBINED stage 2 missing:', combinedStage2.missing);
      }
      // NOTE: the MELODY call gets no retry in this test (unlike production's renderSection),
      // so an occasional combined-stage failure here is a real signal about the live model's
      // one-shot melody quality, not a test bug -- logged above either way. The FOUNDATION half
      // (which IS asserted above) is the one that must never be allowed to fail, per the
      // "graceful degradation" design: a missing melody still ships a listenable section.
    },
    45000,
  );
});

if (!shouldRun) {
  const why = !hasKey
    ? 'no ANTHROPIC_API_KEY available'
    : "EVOTECHNO_LIVE_TESTS=1 not set -- run `npm run test:live` to opt into real, billed calls";
  console.log(
    `[live two-call test] SKIPPED: ${why}. ` +
      'The prompt-cache assertion (cache_read_input_tokens > 0 on call 2, the MELODY call) is UNVERIFIED against the live API for this run.',
  );
}

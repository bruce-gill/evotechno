// Live prompt-cache verification against the real Anthropic API (PLAN.md §5 acceptance:
// "cache_read_input_tokens > 0 from call 2 onward -- assert it in a test.").
//
// The system prefix built below comes from the vendored, checked-in sample-name list
// (docs/sample-names.json), not a live GitHub fetch -- see server/vendoredSamples.js. That's
// what makes it byte-stable across the two calls in this test (and across process runs), which
// is the actual precondition for the cache_read assertion below to mean anything.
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
import { createAnthropicClient, callHaiku } from '../server/anthropic.js';
import { buildCachedPrefix, buildUserMessage } from '../src/llm/prompt.js';
import { readVendoredSampleNames, readCheatSheetText } from '../server/app.js';
import { SEED_GENOMES } from '../src/genome/seeds.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadDotEnv(path.join(__dirname, '..', '.env'));

const hasKey = Boolean(process.env.ANTHROPIC_API_KEY);
const optedIn = process.env.EVOTECHNO_LIVE_TESTS === '1';
const shouldRun = hasKey && optedIn;

describe.skipIf(!shouldRun)('live prompt cache verification (real API, <= 2 calls)', () => {
  let client;
  let systemPrefix;

  beforeAll(() => {
    const sampleNames = readVendoredSampleNames();
    const cheatSheetText = readCheatSheetText();
    systemPrefix = buildCachedPrefix({ sampleNames, cheatSheetText });
    client = createAnthropicClient();
  }, 30000);

  it(
    'cache_read_input_tokens > 0 on the second call with an identical cached prefix',
    async () => {
      const userMessage1 = buildUserMessage({ genome: SEED_GENOMES[0], barCount: 32 });
      const call1 = await callHaiku({ client, systemPrefix, userMessage: userMessage1 });
      console.log('[live cache test] call 1 usage:', call1.usage);

      const userMessage2 = buildUserMessage({ genome: SEED_GENOMES[1], barCount: 32 });
      const call2 = await callHaiku({ client, systemPrefix, userMessage: userMessage2 });
      console.log('[live cache test] call 2 usage:', call2.usage);

      // Call 1 should engage the cache in SOME direction: either a cold write (first time this
      // exact prefix is seen within the ephemeral TTL) or -- if a previous run already warmed
      // it -- a read. Either proves caching is active for this prefix; which one depends on
      // whether a prior run happened in the last few minutes, not on correctness.
      const call1Cached =
        call1.usage.cache_creation_input_tokens > 0 || call1.usage.cache_read_input_tokens > 0;
      expect(call1Cached).toBe(true);
      // Call 2, with the byte-identical prefix, must read it from cache rather than
      // reprocessing it -- this is the exact assertion PLAN.md §5 requires.
      expect(call2.usage.cache_read_input_tokens).toBeGreaterThan(0);

      expect(typeof call1.text).toBe('string');
      expect(call1.text.length).toBeGreaterThan(0);
    },
    30000,
  );
});

if (!shouldRun) {
  const why = !hasKey
    ? 'no ANTHROPIC_API_KEY available'
    : "EVOTECHNO_LIVE_TESTS=1 not set -- run `npm run test:live` to opt into real, billed calls";
  console.log(
    `[live cache test] SKIPPED: ${why}. ` +
      'The prompt-cache assertion (cache_read_input_tokens > 0 from call 2 onward) is UNVERIFIED against the live API for this run.',
  );
}

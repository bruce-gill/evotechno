// Permanent guard against a silent, invisible cost regression.
//
// Anthropic's minimum cacheable prefix length is NOT the same across models, and is not
// monotonic across generations: most current models need 1024 tokens, but Claude Haiku 4.5
// specifically needs 4096 (see the claude-api skill's shared/prompt-caching.md, and confirmed
// live against this project's real cached prefix during Phase 2 development — see below).
//
// Below that threshold, a request with `cache_control` set doesn't partially cache and doesn't
// error: it silently bills the ENTIRE prefix as plain input on every single call, exactly as if
// caching were never requested at all. There is no exception thrown, no warning logged, and the
// pattern code the model returns looks completely normal — the only symptom is the running API
// bill being ~6-8x higher than PLAN.md's ~$0.004/section model assumes, forever, until someone
// happens to check `cache_read_input_tokens` by hand.
//
// This actually happened during Phase 2 development: the original cached prefix (cheat sheet +
// gene vocabulary + sample vocabulary + few-shot examples) measured ~4070-4100 tokens on real
// callHaiku() calls -- just under the 4096 cliff -- and both calls showed
// cache_creation_input_tokens: 0 and cache_read_input_tokens: 0. The prefix was expanded with
// more cheat-sheet detail and a sample-category breakdown (both genuinely useful content, not
// padding) specifically to clear the cliff with margin; see src/llm/prompt.js and
// docs/strudel-cheatsheet.md.
//
// The threshold is a property of the MODEL, not of this codebase, and nothing in a normal
// review (a diff, a passing `npm test`, a quick read of the prompt) would ever reveal a future
// edit that trims the prefix back under 4096. This test is the only thing that will.
//
// The prefix's sample-name vocabulary is read from the VENDORED, checked-in list
// (docs/sample-names.json via readVendoredSampleNames()), not from a live GitHub fetch --
// otherwise byte-stability itself would depend on a remote resource's content and ordering,
// which is a second, independent way this same cost regression could reappear. See
// server/vendoredSamples.js for the full reasoning and test/vendoredSampleNamesDrift.test.js
// for the opt-in check that the vendored list still matches upstream.
//
// TWO LAYERS, because the precise check alone has a gap:
//
//   1. ALWAYS ON, no credential, no Anthropic network call: a coarse character-length tripwire.
//      This is a PROXY for the real token cliff, not a measurement of it -- 12,500 raw
//      characters is not "4096 tokens" in any exact sense. It exists because the exact check
//      below is opt-in (see below), which means by default that protection is absent -- and
//      absent is exactly where a regression is most likely to slip through unnoticed: CI, a
//      fresh clone, an offline machine. The char-length floor catches the actual failure mode
//      that matters: someone (a future agent "cleaning up" the prompt, or Bruce trimming the
//      cheat sheet) deleting enough material to fall back under the cliff. Nobody accidentally
//      makes prose LESS token-dense -- shrinking char count and shrinking token count move
//      together for prose/code like this -- so a char floor set comfortably under the measured
//      char count at the real 4500-token margin (13,777 chars measured -> ~5021 tokens, ~2.74
//      chars/token) reliably catches a deletion large enough to matter, with zero network
//      dependency on Anthropic's API. Do not "simplify" this block away just because the exact
//      check below looks more rigorous -- it is the only one of the two `npm test` ever runs.
//   2. OPT-IN, gated on BOTH a credential AND EVOTECHNO_LIVE_TESTS=1 (same two-part gate as
//      test/liveCache.test.js, and run together via `npm run test:live`): the exact
//      `count_tokens` measurement. This endpoint is free and non-generating -- it doesn't bill
//      -- but it is still a real network round-trip to Anthropic's API, and `npm test` must stay
//      hermetic (no network of any kind) so it never fails confusingly offline, behind a proxy,
//      or in an egress-restricted CI runner. The natural moment for the precise version of this
//      check is when someone has already opted into hitting the real API and is thinking about
//      spend, not on every routine `npm test`.
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from '../server/dotenv.js';
import { createAnthropicClient, MODEL } from '../server/anthropic.js';
import { buildCachedPrefix } from '../src/llm/prompt.js';
import { readVendoredSampleNames, readCheatSheetText } from '../server/app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadDotEnv(path.join(__dirname, '..', '.env'));

const hasKey = Boolean(process.env.ANTHROPIC_API_KEY);
const optedIn = process.env.EVOTECHNO_LIVE_TESTS === '1';
const shouldRunExact = hasKey && optedIn;

// Haiku 4.5's documented minimum cacheable prefix (see the header comment above and
// shared/prompt-caching.md in the claude-api skill). Assert comfortably above it, not just
// "greater than 4096", so an incremental trim doesn't immediately put the next edit back on the
// cliff with no warning.
const HAIKU_45_CACHE_MINIMUM = 4096;
const REQUIRED_MARGIN_TOKENS = 4500;
// Proxy floor for the always-on check: the measured char count (13,777) at the real ~4500-token
// margin, rounded down with headroom. ~2.74 measured chars/token -> 4500 tokens is ~12,300
// chars; 12,500 sits just above that so the two checks stay consistent with each other.
const REQUIRED_MARGIN_CHARS = 12_500;

describe('cached prefix stays safely above the Haiku 4.5 cache-minimum cliff (always on, no credential, no network)', () => {
  it(`raw prefix length is >= ${REQUIRED_MARGIN_CHARS} characters (proxy for >= ${REQUIRED_MARGIN_TOKENS} tokens)`, () => {
    const sampleNames = readVendoredSampleNames();
    const cheatSheetText = readCheatSheetText();
    const systemPrefix = buildCachedPrefix({ sampleNames, cheatSheetText });

    console.log(`[prompt cache size guard, char proxy] measured ${systemPrefix.length} chars`);
    expect(systemPrefix.length).toBeGreaterThanOrEqual(REQUIRED_MARGIN_CHARS);
  });
});

describe.skipIf(!shouldRunExact)(
  'cached prefix stays safely above the Haiku 4.5 cache-minimum cliff (exact, opt-in)',
  () => {
    it(
      `system prefix measures >= ${REQUIRED_MARGIN_TOKENS} tokens via count_tokens (real minimum is ${HAIKU_45_CACHE_MINIMUM})`,
      async () => {
        const sampleNames = readVendoredSampleNames();
        const cheatSheetText = readCheatSheetText();
        const systemPrefix = buildCachedPrefix({ sampleNames, cheatSheetText });

        const client = createAnthropicClient();
        // count_tokens does not generate a completion -- it is not a sampling call and does not
        // count against this project's real-API-call budget for verifying caching behavior.
        const result = await client.messages.countTokens({
          model: MODEL,
          system: [{ type: 'text', text: systemPrefix, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: '.' }],
        });

        console.log(`[prompt cache size guard, exact] measured ${result.input_tokens} tokens`);
        expect(result.input_tokens).toBeGreaterThanOrEqual(REQUIRED_MARGIN_TOKENS);
      },
      30000,
    );
  },
);

if (!shouldRunExact) {
  const why = !hasKey
    ? 'no ANTHROPIC_API_KEY available'
    : 'EVOTECHNO_LIVE_TESTS=1 not set -- run `npm run test:live` to opt into the exact, network-dependent check';
  console.log(
    `[prompt cache size guard, exact] SKIPPED: ${why}. ` +
      'The always-on char-length proxy still ran; the exact token count is UNVERIFIED for this run.',
  );
}

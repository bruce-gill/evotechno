// Deliberate drift check for docs/sample-names.json against the live dirt-samples pack.
//
// The cached prompt prefix (src/llm/prompt.js) and the hermetic test registry
// (test/helpers/hermeticSamples.js) both read the VENDORED, checked-in sample-name list instead
// of fetching `github:tidalcycles/dirt-samples` live -- see server/vendoredSamples.js for why:
// byte-stability of the cached prefix must not depend on a remote resource's content or
// ordering. That's the right default, but it means the vendored file can silently go stale if
// the upstream pack ever adds/removes/renames samples -- the prompt would keep advertising names
// that no longer exist (stage 2 would start rejecting them) or omit names that now do (missed
// opportunities, not a correctness bug, but worth knowing about).
//
// This test is the deliberate, opt-in way to catch that drift: fetch the real manifest, compare
// its (sorted) name list against docs/sample-names.json, and fail loudly if they differ. It is
// NOT part of `npm test` (same EVOTECHNO_LIVE_TESTS=1 gate as the other real-network checks) --
// discovering drift here, on purpose, when someone runs `npm run test:live`, is the intended
// alternative to discovering it as a mysterious cache miss or a sudden wave of stage-2 rejections
// in production.
//
// No ANTHROPIC_API_KEY needed -- this only talks to GitHub (via @strudel/webaudio's `samples()`),
// not Anthropic's API -- but it's still a real network call, so it stays behind the same opt-in
// as everything else that isn't part of the default hermetic suite.
import { describe, it, expect } from 'vitest';
import { samples, soundMap } from '@strudel/webaudio';
import { readVendoredSampleNames } from '../server/vendoredSamples.js';

const optedIn = process.env.EVOTECHNO_LIVE_TESTS === '1';

describe.skipIf(!optedIn)('vendored sample-name list matches the live dirt-samples pack', () => {
  it('docs/sample-names.json has no drift from a fresh github:tidalcycles/dirt-samples fetch', async () => {
    await samples('github:tidalcycles/dirt-samples');
    const m = typeof soundMap?.get === 'function' ? soundMap.get() : soundMap;
    const liveNames = Object.keys(m ?? {})
      .filter((n) => n !== '_base')
      .sort();

    const vendoredNames = readVendoredSampleNames();

    const missingFromVendored = liveNames.filter((n) => !vendoredNames.includes(n));
    const staleInVendored = vendoredNames.filter((n) => !liveNames.includes(n));

    if (missingFromVendored.length || staleInVendored.length) {
      console.log('[vendored sample drift] live pack added:', missingFromVendored);
      console.log('[vendored sample drift] vendored has stale/removed:', staleInVendored);
      console.log(
        '[vendored sample drift] regenerate docs/sample-names.json from the live fetch, ' +
          'sorted, to resolve this.',
      );
    }

    expect(missingFromVendored).toEqual([]);
    expect(staleInVendored).toEqual([]);
  }, 30000);
});

if (!optedIn) {
  console.log(
    '[vendored sample drift] SKIPPED: EVOTECHNO_LIVE_TESTS=1 not set -- run `npm run test:live` to check ' +
      'docs/sample-names.json against the live pack.',
  );
}

// Deliberate drift check for docs/sample-names.json against the live dirt-samples pack AND the
// live superdough synth-voice library.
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
// Task 1 of the trance retarget (PLAN.md §2) merged a SECOND source into docs/sample-names.json:
// `registerSynthSounds()` (exported by `@strudel/webaudio`, re-exported from `superdough`) adds
// oscillator-backed sounds -- `sawtooth`/`square`/`triangle`/`sine`/`supersaw`/etc, 218 -> 237
// registered names -- that come from the LIBRARY, not the GitHub-hosted sample pack. A naive
// "vendored vs. a fresh GitHub fetch" diff would now permanently flag those 19 names as "stale in
// vendored" (GitHub never has them, and never will -- they don't live there). That would either
// fail every real run of `npm run test:live` (if left as a hard assertion) or -- the wrong fix --
// get "solved" by weakening the assertion into uselessness. Neither is acceptable.
//
// The correct fix: compare each SOURCE against its own live origin. Pack names are diffed against
// a live GitHub fetch (unchanged from before). Library names are diffed against a live
// `registerSynthSounds()` call -- computed dynamically as "whatever registerSynthSounds() adds on
// top of the pack-only registry", not hardcoded, so this test self-adapts if superdough ever
// changes its synth-voice set. A trailing exact-match pin on the known 19 names is kept too, as a
// belt-and-suspenders regression guard distinct from the dynamic diff -- if only the pin fails,
// that's a signal the library's voice set changed upstream, worth surfacing explicitly.
//
// This test is the deliberate, opt-in way to catch drift from either source: fetch the real
// manifest, register the real synth sounds, compare against docs/sample-names.json, and fail
// loudly if they differ. It is NOT part of `npm test` (same EVOTECHNO_LIVE_TESTS=1 gate as the
// other real-network checks) -- discovering drift here, on purpose, when someone runs
// `npm run test:live`, is the intended alternative to discovering it as a mysterious cache miss or
// a sudden wave of stage-2 rejections in production.
//
// No ANTHROPIC_API_KEY needed -- this only talks to GitHub (via @strudel/webaudio's `samples()`),
// not Anthropic's API -- but it's still a real network call, so it stays behind the same opt-in
// as everything else that isn't part of the default hermetic suite.
import { describe, it, expect } from 'vitest';
import { samples, soundMap, registerSynthSounds } from '@strudel/webaudio';
import { readVendoredSampleNames } from '../server/vendoredSamples.js';

const optedIn = process.env.EVOTECHNO_LIVE_TESTS === '1';

// The library names Task 1 verified when registerSynthSounds() was wired up (218 -> 237
// registered names). Used only as a pinned regression guard below, alongside (never instead of)
// the dynamic live diff.
const KNOWN_LIBRARY_NAMES = [
  'brown', 'bus', 'bytebeat', 'crackle', 'one', 'pink', 'pulse', 'saw', 'sawtooth', 'sbd',
  'sin', 'sine', 'sqr', 'square', 'supersaw', 'tri', 'triangle', 'user', 'white',
].sort();

function currentRegisteredNames() {
  const m = typeof soundMap?.get === 'function' ? soundMap.get() : soundMap;
  return new Set(Object.keys(m ?? {}).filter((n) => n !== '_base'));
}

describe.skipIf(!optedIn)(
  'vendored sample-name list matches the live dirt-samples pack + the live synth-voice library',
  () => {
    // Both assertions live in ONE test, not two. soundMap (superdough's registry) is a
    // module-level global singleton -- `samples()` and `registerSynthSounds()` both mutate it in
    // place and neither call is reversible, so a second `it()` in this same process would find
    // registerSynthSounds() already applied from the first test's run and compute an empty
    // "library names" diff. Fetch-then-register must happen exactly once per process; splitting
    // the two assertions across `it()` blocks would silently make the second one vacuous.
    it('docs/sample-names.json has no drift from either live source (pack ∪ library)', async () => {
      // Pack names: a fresh fetch of the live GitHub-hosted sample pack. registerSynthSounds()
      // has deliberately NOT been called yet, so this set is pack-only.
      await samples('github:tidalcycles/dirt-samples');
      const livePackNames = currentRegisteredNames();

      // Library names: whatever registerSynthSounds() adds ON TOP of the pack registry --
      // computed as a live diff, not hardcoded, so this self-adapts if superdough's synth-voice
      // set ever changes.
      registerSynthSounds();
      const liveAllNames = currentRegisteredNames();
      const liveLibraryNames = new Set([...liveAllNames].filter((n) => !livePackNames.has(n)));

      const vendoredNames = new Set(readVendoredSampleNames());

      const missingPackFromVendored = [...livePackNames].filter((n) => !vendoredNames.has(n)).sort();
      const missingLibraryFromVendored = [...liveLibraryNames]
        .filter((n) => !vendoredNames.has(n))
        .sort();
      const staleInVendored = [...vendoredNames].filter((n) => !liveAllNames.has(n)).sort();

      if (missingPackFromVendored.length || missingLibraryFromVendored.length || staleInVendored.length) {
        console.log('[vendored sample drift] live PACK (GitHub) added:', missingPackFromVendored);
        console.log(
          '[vendored sample drift] live LIBRARY (registerSynthSounds) added:',
          missingLibraryFromVendored,
        );
        console.log('[vendored sample drift] vendored has stale/removed:', staleInVendored);
        console.log(
          '[vendored sample drift] regenerate docs/sample-names.json as (pack ∪ library), ' +
            'sorted, to resolve this.',
        );
      }

      expect(missingPackFromVendored).toEqual([]);
      expect(missingLibraryFromVendored).toEqual([]);
      expect(staleInVendored).toEqual([]);

      // Separate, stricter regression guard on top of the dynamic diff above: if superdough's
      // synth-voice set ever changes, THIS fails even in a hypothetical where the dynamic diff
      // above still passes (e.g. docs/sample-names.json was regenerated to match) -- surfacing
      // the upstream change explicitly rather than silently absorbing it.
      expect([...liveLibraryNames].sort()).toEqual(KNOWN_LIBRARY_NAMES);
    }, 30000);
  },
);

if (!optedIn) {
  console.log(
    '[vendored sample drift] SKIPPED: EVOTECHNO_LIVE_TESTS=1 not set -- run `npm run test:live` to check ' +
      'docs/sample-names.json against the live pack + library.',
  );
}

// Populates @strudel/webaudio's live `soundMap` registry from the vendored sample-name list
// (server/vendoredSamples.js), with NO network fetch -- so stage-2 (checkSoundNames) tests can
// exercise real name resolution without depending on GitHub being reachable.
//
// This works because sample REGISTRATION and sample DECODING are separate steps in
// @strudel/webaudio / superdough: `samples('github:...')` fetches a manifest and calls
// `registerSampleSource(key, bank, params)` per entry, which is pure synchronous bookkeeping --
// no fetch, no AudioContext, no decode. Decoding only happens lazily when a sound is actually
// triggered (played), which validation (`checkSoundNames` -> `getSound`) never does. So calling
// `registerSampleSource` directly, with a dummy (never-fetched) URL per name, produces a
// registry that resolves exactly the same names as a real fetch would, without the network call.
// Confirmed against the real registration path during Phase 2 development.
//
// Not a src/ module: this is test-only tooling, imports Node's fs, and is never bundled for the
// browser.

import { registerSampleSource, registerSynthSounds } from '@strudel/webaudio';
import { readVendoredSampleNames } from '../../server/vendoredSamples.js';

let registered = false;

/**
 * Register every vendored sample name into the live soundMap, idempotently, with no network
 * access, AND register the real synth sounds (`registerSynthSounds()` from `@strudel/webaudio`,
 * re-exported from `superdough`) so tests see `sawtooth`/`square`/`triangle`/`sine`/`supersaw`/etc.
 * too — Task 1 of the trance retarget (PLAN.md §2). `registerSynthSounds()` is real (not faked
 * like the sample-source registration below): it's pure `registerSound()` bookkeeping that
 * defines trigger callbacks without invoking them, so it never touches an AudioContext and is
 * exactly as headless-safe in Node/Vitest as `registerSampleSource` already is (confirmed by
 * running it directly in plain Node with no browser globals present).
 * Safe to call from multiple test files' `beforeAll` hooks.
 * @returns {string[]} the vendored sample names that were (or already were) registered
 *   (does NOT include the synth names — those aren't in docs/sample-names.json's pack list;
 *   see docs/sample-names.json's own merged vocabulary for the full 237-name picture)
 */
export function registerVendoredSamplesHermetically() {
  const names = readVendoredSampleNames();
  if (!registered) {
    for (const name of names) {
      registerSampleSource(name, [`vendored://${name}`], {});
    }
    registerSynthSounds();
    registered = true;
  }
  return names;
}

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

import { registerSampleSource } from '@strudel/webaudio';
import { readVendoredSampleNames } from '../../server/vendoredSamples.js';

let registered = false;

/**
 * Register every vendored sample name into the live soundMap, idempotently, with no network
 * access. Safe to call from multiple test files' `beforeAll` hooks.
 * @returns {string[]} the vendored names that were (or already were) registered
 */
export function registerVendoredSamplesHermetically() {
  const names = readVendoredSampleNames();
  if (!registered) {
    for (const name of names) {
      registerSampleSource(name, [`vendored://${name}`], {});
    }
    registered = true;
  }
  return names;
}

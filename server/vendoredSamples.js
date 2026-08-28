// The single source of truth for the sample-name vocabulary baked into the cached prompt
// prefix (src/llm/prompt.js), and for what the test suite treats as "the resolvable sample
// names" when checking stage-2 validation hermetically (no network).
//
// WHY THIS EXISTS: the cached prefix must be byte-stable (PLAN.md §5) or caching silently stops
// working -- see test/promptCacheSize.test.js for the full story of how that nearly happened
// here. Building the prefix's sample vocabulary from a LIVE `samples('github:tidalcycles/dirt-
// samples')` fetch put two requirements in direct tension: the prefix has to enumerate real
// sample names, but it also has to be byte-stable, and "byte-stable" and "derived from whatever
// a remote fetch happened to return, in whatever order it happened to return them" are not the
// same guarantee. Any upstream repo change, or even just non-deterministic key ordering from the
// fetch, would silently change the prefix and kill caching -- a ~6.6x cost regression with no
// error and no failing test.
//
// So the prompt is built from a checked-in, sorted, deterministic file (docs/sample-names.json)
// instead. That file is regenerated deliberately (see the "Add one opt-in test" comment in
// test/vendoredSampleNamesDrift.test.js) rather than implicitly on every server start.
//
// The REAL runtime audio path is unaffected: server/app.js still calls the live
// `samples('github:tidalcycles/dirt-samples')` at startup so the actual sound registry used to
// validate (and eventually play) LLM-generated patterns is the genuine, currently-published pack
// -- that fetch is unavoidable and correct. What this file removes is the PROMPT's and the TEST
// SUITE's dependency on that fetch, not the runtime one.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const VENDORED_SAMPLE_NAMES_PATH = path.join(__dirname, '..', 'docs', 'sample-names.json');

/**
 * The vendored, sorted, deterministic sample-name list.
 * @returns {string[]}
 */
export function readVendoredSampleNames() {
  const json = readFileSync(VENDORED_SAMPLE_NAMES_PATH, 'utf8');
  const names = JSON.parse(json);
  if (!Array.isArray(names) || names.some((n) => typeof n !== 'string')) {
    throw new Error(`${VENDORED_SAMPLE_NAMES_PATH} must contain a JSON array of strings`);
  }
  return names;
}

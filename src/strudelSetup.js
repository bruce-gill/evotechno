// Registers the Strudel globals needed to `evaluate()` pattern-code strings
// (the `s`, `n`, `stack`, `note`, ... functions, plus mini-notation string
// parsing for things like `s("bd sn hh sn")`).
//
// Deliberately does NOT import @strudel/webaudio. This module is safe to use
// in Node (Vitest) as well as the browser, which is what proves Phase 0
// question (3): a pattern can be evaluated and queryArc'd without touching
// audio output at all.
//
// Call `setupStrudelCore()` once before calling `evaluate()`. It is
// idempotent (safe to call multiple times, e.g. once per test file).

import * as core from '@strudel/core';
import * as mini from '@strudel/mini';

let ready;

export function setupStrudelCore() {
  if (!ready) {
    ready = (async () => {
      // Registers every export of @strudel/core and @strudel/mini as a
      // global (this is how `evaluate()`'d code strings can reference `s`,
      // `stack`, `note`, `mini`, etc. as bare identifiers, exactly like
      // pattern code coming back from the LLM will).
      await core.evalScope(core, mini);
      // Makes bare double-quoted strings (e.g. `s("bd sn")`) parse as
      // Strudel mini-notation instead of becoming literal one-value-per-cycle
      // constant patterns. Confirmed via node_modules/@strudel/core source:
      // `reify()` only routes strings through the mini-notation parser once
      // a string parser has been registered with `setStringParser`.
      mini.miniAllStrings();
    })();
  }
  return ready;
}

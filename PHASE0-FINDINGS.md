# Phase 0 findings

Spike app for the seamless-swap unknown flagged in PLAN.md §1.1. Scope was
strictly Phase 0: prove or disprove the four questions, nothing else.

## Versions pinned (`package.json`)

```
@strudel/core     1.2.6
@strudel/mini     1.2.6   (mini-notation parser -- see "packaging surprise" below;
                            not in PLAN.md's original package list, but required:
                            without it, string args to s()/n()/etc. are NOT parsed
                            as mini-notation at all, see "reify" note below)
@strudel/webaudio 1.3.0   (its own package.json pins @strudel/core@1.2.6, so the
                            core version is consistent either way)
```

These were the actual `latest` dist-tags on npm at spike time (`npm view @strudel/core versions`, `npm view @strudel/webaudio versions`) -- there is no newer `@strudel/core` that `@strudel/webaudio@1.3.0` skipped ahead of.

## How to run it

```
npm install
npm test        # automated proof of questions (3) and (4) -- see below
npm run dev      # then open the printed localhost URL
```

In the browser: click **"1. Start"**, wait for "pattern A is playing" in the
log panel, listen to pattern A (120bpm, TR909) for a few bars, then click
**"2. Swap to B at next bar + ramp bpm"**. Pattern B (145bpm, TR808) takes
over at the next bar boundary while cps ramps from A's tempo to B's over 4
seconds. The on-page log timestamps every step (unlock, sample load,
evaluate, boundary target, actual swap cycle, ramp completion) so you can
correlate what you hear against what actually happened.

**What to listen for (this is Bruce's call, not mine -- I cannot hear):**
- Question (1): at the moment pattern B's drums take over, is there a gap of
  silence or an audible click/pop? Or does it sound continuous, like B
  simply started playing at the top of a bar?
- Question (2): does the tempo glide smoothly from 120 to 145 over the ~4
  seconds after the swap, or does it visibly/audibly snap instantly?

I did not mark either of these done. I have no basis to.

## Question 3 -- evaluate + queryArc without audio (VERIFIED, automated)

`npm test` runs `test/validate.test.js`, 9 tests, all passing. They exercise
`src/validate.js`, which does exactly the two-step check PLAN.md's "Decisions
made by Opus without asking" section specifies: *"Validation = evaluate the
pattern, then queryArc a few cycles. Throws or zero events ⇒ reject."*

Exact API used, confirmed by reading `node_modules/@strudel/core/dist/index.mjs`
(not assumed from memory):

- `evaluate(code)` -- exported as `On` internally, source at line 551:
  `const On = async (t, e, n) => { ...; return { mode: 'javascript', pattern: await Bn(t, ...), meta: s }; }`.
  It's async and returns `{ pattern, meta }`. `pattern` is a real `Pattern`
  instance (`pattern._Pattern === true`).
- `Pattern.prototype.queryArc(begin, end)` -- source at line 817, inside the
  `Pattern` class (internal name `f`). Confirmed it is a genuine method on
  every pattern instance, callable with no scheduler, no AudioContext, no
  `@strudel/webaudio` import at all.
- `evalScope(...)` (line 534) -- copies every named export of a module onto
  `globalThis`, which is how `evaluate()`'d code strings can reference bare
  identifiers like `s`, `stack`, `note` (the same functions LLM-generated
  Strudel code will use). Used once in `src/strudelSetup.js`.

`src/validate.js` and `src/strudelSetup.js` import only `@strudel/core` and
`@strudel/mini` -- no `@strudel/webaudio` anywhere in that chain. The
Vitest config (`vite.config.js`) runs tests under `environment: 'node'`,
which has no `AudioContext`/`AudioWorklet` at all, so if silent validation
secretly required audio machinery, the test suite would fail outright rather
than passing. It passes. That is the proof.

Sample assertions from `test/validate.test.js`:
- Both hardcoded patterns validate with `hapCount > 0`.
- Doubling the query window (2 cycles -> 4 cycles) exactly doubles the hap
  count for a per-cycle-repeating pattern -- a real behavioral check, not a
  smoke test.
- A syntactically valid but all-rests pattern (`s("~ ~ ~ ~")`) is correctly
  rejected with `reason: 'zero-events'`.

## Question 4 -- malformed pattern is caught cleanly (VERIFIED, automated)

Same test file, second `describe` block. Two classes of malformed input were
tested, because they fail at different points in the pipeline and I wanted
to confirm both are actually caught, not assumed:

1. **Invalid JS syntax** (`s("bd sn"` -- unbalanced paren). Fails to compile.
2. **Invalid mini-notation grammar inside a valid JS call**
   (`s("bd [sn hh")` -- unbalanced `[`). Compiles fine as JS; throws inside
   the mini-notation (krill) parser when the string literal is reified.

Both surface as a **rejected promise** from `evaluate()`, not an uncaught
exception and not a hung promise -- confirmed by reading the source, then
confirmed again by the tests actually passing:

- `Bn(code, opts)` (line 545) wraps the code as
  `` `(async ()=>${code})()` `` before compiling it with `new Function(...)`.
  Because it's wrapped in an async IIFE, a synchronous throw during either
  compilation-adjacent execution or the mini-notation parse becomes a
  **rejected promise**, and since `On`/`evaluate` is itself `async` and
  `await`s `Bn(...)`, that rejection propagates cleanly out of
  `evaluate()`. A plain `try { await evaluate(code) } catch (e) {...}` at
  the call site catches both classes of malformed input identically.
- **Surprise worth flagging explicitly**: `Pattern.queryArc()` (line 817)
  has its own internal `try/catch` that logs the error and returns `[]`
  rather than re-throwing:
  ```js
  queryArc(e, n, s = {}) {
    try { return this.query(new ut(new B(e, n), s)); }
    catch (r) { zt(r, "query"); return []; }
  }
  ```
  So a pattern that evaluates fine but blows up *when queried* will not
  throw at the `queryArc` call site -- it will just silently produce zero
  events. This is almost certainly *why* PLAN.md's validation rule is
  "throws OR zero events" rather than just "throws": the plan's author had
  already anticipated (or previously discovered) this exact behavior.
  `validatePattern()` treats "queryArc threw" and "queryArc returned zero
  onsets" as two separate rejection reasons and tests both paths.

None of this touches an AudioContext, so "without killing the audio context"
is true by construction in this validation path -- there is no audio context
in it to kill. What the automated tests directly demonstrate is the part an
agent actually can verify: malformed input produces a clean, typed
rejection object every time, never an uncaught exception, never a hang, and
a rejection never corrupts state for the next call (see the "leaves the
module reusable afterwards" and "many malformed calls back-to-back" tests).

## Question 1 & 2 mechanism (built, NOT verified -- 🎧 Bruce's call)

**The core unverified fact, read directly from source:** `Cyclist.setPattern()`
(node_modules/@strudel/core/dist/index.mjs, class `hf`, line ~3039) is:
```js
async setPattern(e, n = !1) {
  this.pattern = e, n && !this.started && await this.start();
}
```
It just reassigns `this.pattern` immediately. **There is no bar-boundary
queuing built into Strudel's scheduler at all.** If you call
`repl.evaluate(codeB)` (which calls `setPattern` internally) at an arbitrary
moment, pattern B starts getting queried from whatever fractional cycle
position the scheduler happens to be at -- which could be mid-bar. This is
exactly the risk PLAN.md §1.1 flags as unverified, and the source confirms
the plan was right to flag it: the "smallest possible" naive approach (just
call setPattern when the button is clicked) would **not** be bar-aligned.

So `src/audioEngine.js` builds the missing piece itself:
`runAtNextBarBoundary(repl, onBoundary)` reads `scheduler.now()` (fractional
cycle position) and `scheduler.cps`, computes the wall-clock delay to the
next integer cycle, and fires `onBoundary` via `setTimeout` at that moment.
This relies on Cyclist's own lookahead scheduling (it queries a window of
upcoming cycle-time on every tick and schedules Web Audio events against
`AudioContext.currentTime`, independent of the JS-timer precision that
triggered the query) to still produce sample-accurate audio -- what matters
is only that our callback fires before Cyclist's next lookahead tick queries
across the boundary, not that `setTimeout` itself is sample-accurate (it
isn't). **I could not verify this holds in practice** -- it depends on
`setTimeout` jitter staying smaller than Cyclist's lookahead window, which
is a browser-runtime, real-audio-hardware question I have no way to check
from here.

For bpm ramping: **Strudel has no native cps/bpm ramp primitive either.**
`Cyclist.setCps(value)` (line ~3042) is also a discrete assignment. What
makes repeated calls to it read as a ramp rather than a jump is Cyclist's
own bookkeeping (`num_ticks_since_cps_change` / `num_cycles_at_cps_change` /
`seconds_at_cps_change`, lines 2987-3004): each `setCps()` call becomes a
new anchor for cycle-position math based on elapsed wall-clock time, not a
retroactive rewrite of committed cycles -- so it doesn't glitch when called
repeatedly. `rampCps()` in `src/audioEngine.js` exploits exactly this,
calling `repl.setCps()` every ~30ms with a linearly-interpolated value over
4 seconds. This is an **approximation** of a ramp (33 discrete steps/sec),
not a true continuous ramp -- worth knowing if Bruce's ear catches stepping
rather than a smooth glide.

Tempo convention chosen (not specified in PLAN.md, needed a concrete value
to build two contrasting patterns): 1 Strudel cycle = 1 bar = 4 beats, so
`cps = bpm / 240`. This matches the common Strudel-community convention of
calling `setcpm(bpm / 4)`. This is a Phase-0-only convention for the spike;
it is not a commitment for Phase 1's genome→cps mapping.

**If Bruce hears a click, gap, or a tempo jump instead of a glide: per
PLAN.md §1.1, that means STOP and revisit the continuous-playback design --
do not let me or a future agent paper over it with a crossfade-over-a-gap or
similar workaround.**

## Packaging surprise not in the plan

`@strudel/core` depends on `@kabelsalat/web@^0.4.1` (an unrelated
signal-graph language, pulled in for a feature Phase 0 doesn't use). That
package's `package.json` has no `"exports"` field, so plain Node ESM
resolution falls back to its CommonJS `main` build. That CJS build is a UMD
bundle that assigns its exports (including `SalatRepl`, which
`@strudel/core` imports) onto a local factory variable rather than directly
onto `exports`/`module.exports`, which Node's static `cjs-module-lexer`
cannot see. Result: a plain `node whatever.mjs` importing `@strudel/core`
throws
`SyntaxError: The requested module '@kabelsalat/web' does not provide an export named 'SalatRepl'`
even though the export genuinely exists. Vitest hits the same problem
because it externalizes `node_modules` dependencies through Node's native
resolver by default.

Worked around in `vite.config.js` with a `resolve.alias` pointing
`@kabelsalat/web` straight at its own ESM build
(`node_modules/@kabelsalat/web/dist/index.mjs`) plus
`test.server.deps.inline: [/@strudel\//, /@kabelsalat\//]` to force Vitest to
route those packages through Vite's resolver (where the alias applies)
instead of Node's native one. Both are commented in place. This is a
resolution-layer workaround only -- it changes nothing about Strudel's
actual runtime API, which is what Phase 0 needed to verify.

Also: importing `@strudel/core` under Node prints
`cannot use window: not in browser?` to stderr (from an unrelated
speech-synthesis helper module checking for browser globals at import time
after `evalScope` pulls in all of core's exports). Confirmed benign --
harmless console warning, does not fail or affect test outcomes.

## Files

- `src/patterns.js` -- the two hardcoded contrasting patterns (120bpm
  TR909 / 145bpm TR808) plus the malformed/empty test fixtures.
- `src/strudelSetup.js` -- registers Strudel globals + mini-notation string
  parsing. No audio import.
- `src/validate.js` -- the evaluate+queryArc validation function (questions
  3 & 4). No audio import.
- `src/audioEngine.js` -- the only file that imports `@strudel/webaudio`:
  sample loading, repl construction, bar-boundary scheduling, cps ramping.
- `src/main.js` -- DOM wiring for the two-button spike UI.
- `test/validate.test.js` -- 9 Vitest assertions covering questions 3 & 4.
- `index.html` -- the spike page.

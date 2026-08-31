# evotechno — implementation plan

An interactive genetic algorithm that evolves continuous techno. A typed genome vector is
mutated/crossed each section; Claude Haiku renders the genome into Strudel pattern code; the
listener votes; votes drive selection.

**This document is the spec.** It was designed with Opus and every decision in it is settled.
Implementation agents (Sonnet/Haiku) should follow it rather than re-deriving choices. If you
believe a decision here is wrong, say so and stop — do not silently substitute a different design.

---

## 0. Settled decisions (do not re-litigate)

| # | Decision |
|---|---|
| 1 | **Strudel** (`@strudel/core` + `@strudel/webaudio` + **`@strudel/mini`**) is the audio engine. Pin exact versions. `@strudel/mini` is **required** — without it `s("bd sn")` does not parse as mini-notation at all. |
| 2 | **Vite** SPA + a small **Node** server that proxies Anthropic calls and holds the API key. Audio runs in the browser; the key never reaches it. |
| 3 | **The GA owns the search; the LLM is only a renderer.** The genome is a typed 8-gene vector. Claude receives the vector and returns Strudel pattern code. Claude never mutates, never selects, never invents genes. |
| 4 | **Playback is continuous.** Sections are 32 bars. Section N+1 is generated while N plays and swaps in at a bar boundary. There is never a gap. |
| 5 | **v1 is localhost, single user.** But the vote store is append-only from day one so multi-user is an addition, not a rewrite. |
| 6 | **8 genes**, listed in §2. Not 7, not 15. |
| 7 | **Steady-state GA with an elite archive** (size 12), fitness-weighted parent selection, 20% crossover, 10% random exploration. |
| 8 | **Up (repeatable) + skip-as-downvote.** Completing a section with no input is weak positive. Raw events are logged; fitness is computed from them at read time. |
| 9 | **Always generate fresh** via Haiku 4.5. The genome→code cache is a deadline safety net only, never the normal path. |
| 10 | Genome-level fitness drives selection. Per-gene marginals are a **derived, correlational view only** — they bias mutation slightly and are displayed, but they never select parents. |
| 11 | Mutation: 80% one gene, 20% two. Gaussian σ=0.15 on continuous, marginal-biased resample on categorical. `bpm` moves ±1–4 only and **ramps** across the boundary. Mutation rate self-tunes on recent vote density. |
| 12 | Crossover: uniform on categorical, BLX-α (α=0.3) on continuous. **No coherence filtering** — incoherent offspring are the point. |
| 13 | Cold start from 6–8 hand-authored seed genomes, never from noise. |
| 14 | SQLite (`better-sqlite3`). Genome visible by default with a blind-mode toggle; each vote records which mode it was cast in. |

### Project invariants (violating these is a bug, not a style choice)

- **`npm test` must never make a billable API call.** Live-API tests require an explicit
  `EVOTECHNO_LIVE_TESTS=1` **in addition to** a credential, and live under `npm run test:live`.
  A credential being present is not consent to spend money — a suite that bills whenever a key
  happens to exist charges on every future run and, in watch mode or CI, bills continuously.
  (Learned in Phase 2: a key-gated live test fired automatically on a routine full-suite run.)
- **Anything under `src/` must bundle for the browser.** Verify with
  `npx esbuild <file> --bundle --platform=browser --outfile=/dev/null`. `npm test` runs in Node and
  is structurally blind to this — a Node-only `crypto` import shipped as a blocker in Phase 1 behind
  a fully green 41-test suite.
- **A guard that only runs when a credential exists is not a guard.** Pair every credential-gated
  assertion with an always-on coarse tripwire, or the protection vanishes in CI and on fresh clones —
  precisely where regressions slip through.

### Decisions made by Opus without asking (overrule freely)

- Repo name `evotechno`; plain JS, not TypeScript (small surface, fewer moving parts for Haiku).
- Vitest for unit tests.
- The fallback renderer is **minimal** — one skeletal template per `style` value, nothing more. It is a
  seatbelt, not a second engine. It doubles as the few-shot examples in the LLM prompt, which is why
  it earns its keep.
- Validation = evaluate the pattern, then `queryArc` a few cycles. Throws or zero events ⇒ reject.
- No auth, no deploy, no multi-user in v1.

---

## 1. Known risks — read before writing code

1. ~~**The seamless-swap unknown.**~~ **RESOLVED — Phase 0 passed, 2026-08-25.** Seamless
   bar-boundary swap confirmed by ear: no gap, no click, no dropped beat. Tempo change is also fine
   at realistic deltas. Two caveats carried forward, because neither primitive is native to Strudel:
   - `Cyclist.setPattern()` does **not** queue to a bar boundary; it reassigns immediately.
     `runAtNextBarBoundary()` in `src/audioEngine.js` supplies the queuing via `setTimeout`.
   - There is **no native cps ramp**. `rampCps()` approximates one with `setCps()` every ~30ms.

   Both are JS-timer-based, and Cyclist ticks at ~100ms (`latency: 0.1`). The margin held under
   spike conditions, but the real loop does main-thread work every section (LLM response parsing,
   pattern evaluation, SQLite writes) — exactly the load that produces timer jitter. **If swaps
   become intermittently glitchy once Phase 3 lands, do not tune the timer.** Express the swap as a
   pattern instead — a combined pattern that plays A through cycle N and B after — so the transition
   lives inside Cyclist's timing domain and is sample-accurate by construction.

   Open simplification: at a realistic ±4bpm delta the ramp may be inaudible. If so, delete
   `rampCps()` — it removes a whole jitter-prone mechanism from the system.
2. **Silent sample-name misses — the validation gate in §5 cannot catch these.** Discovered in
   Phase 0. superdough resolves a sound as `(value.bank ? value.bank + "_" : "") + value.s`
   (`@strudel/webaudio/dist/index.mjs:23`). A pattern can be valid JavaScript, valid mini-notation,
   and return a full set of haps from `queryArc` while every hap names a sample that is not
   registered. Result: **total silence, nothing thrown, nothing logged.**

   This is not a spike accident — it is a permanent hazard here, because Haiku will invent
   plausible-but-nonexistent sample and bank names every session. Left unguarded, such a section
   renders silent, gets skipped, and records a **strong downvote against a genome whose actual
   defect was a typo** — a technical failure corrupting the aesthetic signal the GA exists to
   collect. Guard it in Phase 2 (see §5).

3. **`eval` of model-generated code.** Strudel patterns are JavaScript evaluated at runtime. On
   localhost with your own key this is an acceptable risk you are taking knowingly. It becomes a real
   sandboxing problem the moment this is multi-user. Leave a comment at the eval site saying so.
4. **Agents cannot hear.** Every task below has a **non-auditory acceptance criterion** an agent can
   actually check. Tasks that can only be judged by ear are marked 🎧 and are Bruce's, not an agent's.
   An agent must never mark a 🎧 item done.

---

## 2. The genome — the central artifact

`src/genome/schema.js` exports this and everything else imports it. Ranges live here and nowhere else.

```js
export const GENES = {
  bpm:            { type: 'int',   min: 126, max: 142, step: [1, 4] },
  style:          { type: 'enum',  values: ['uplifting','progressive','psy','tech-trance','anthem','deep','hard-dance','dreamy'] },
  leadSound:      { type: 'enum',  values: ['supersaw','saw','square','triangle','pluck'] },
  density:        { type: 'float', min: 0, max: 1 },
  bassCharacter:  { type: 'enum',  values: ['offbeat-stab','rolling-16th','sub-drone','none'] },
  harmonicMood:   { type: 'enum',  values: ['minor','harmonic-minor','dorian','lydian'] },
  space:          { type: 'float', min: 0, max: 1 },  // reverb + delay wetness
  brightness:     { type: 'float', min: 0, max: 1 },  // filter openness / cutoff target
};
```

**Retargeted to trance/EDM on 2026-08-28** (approved by Bruce; no fitness data was worth preserving).
Was techno-flavoured: `drumBank`, `grit`, `atonal`, bpm 120-150. Rationale for each change:
- `drumBank` -> `leadSound`: in trance the kick is just a 909; the lead timbre carries the identity.
  Only meaningful because of the synth registration below.
- `grit` -> `brightness`: trance wants filter movement, not distortion. `grit` also produced the most
  unlistenable output of any gene — most of its upper range rendered as noise.
- `atonal` dropped: never appropriate for this genre.
- bpm narrowed so the ±1-4 mutation step is musically meaningful rather than negligible.

**`registerSynthSounds()` must be called wherever samples load.** It is exported by superdough and
was never called, so the app had NO oscillators — every melody and pad was built from drum-kit
samples. Worse, stage-2 validation resolves names against `soundMap`, so a proper synth lead was
*rejected* as an unknown sample: the system was structurally incapable of trance. Calling it takes
the registry 218 -> 237 and provides `sawtooth`, `square`, `triangle`, `sine`, and **`supersaw`**.
`note("0,3,7")` gives real chords. These names must also reach the prompt vocabulary and
`docs/sample-names.json`, and the drift test must account for them coming from the library rather
than the GitHub pack.

A genome is a plain object with exactly these 8 keys. `hashGenome(g)` returns a stable 16-hex-char
hash of the canonical serialization (sorted keys → JSON) used as the cache and DB key.

**It must be synchronous and must run unmodified in the browser.** `src/genome/*` is client-side
code — `mutate.js`, `crossover.js`, and `archive.js` all import this module and all run in the page.
That rules out both options a spec reader would reach for first:

- `import crypto from 'crypto'` — Node built-in, **fails to bundle for the browser**. Vitest runs in
  Node, so a full green test suite will not catch this. (It didn't: Phase 1 shipped 41 passing tests
  with this exact bug.)
- `crypto.subtle.digest` — works in both, but is **async**, which would infect every call site in
  the archive, the memo cache, and the DB layer.

So: implement a small synchronous non-cryptographic hash (FNV-1a or equivalent) inline, with **no
imports at all**. This is an identity key for at most a few thousand genomes, not a security
boundary; collision risk at 16 hex chars is negligible and cryptographic strength buys nothing here.

**Any module under `src/` must bundle for the browser.** Verify with
`npx esbuild <file> --bundle --platform=browser --outfile=/dev/null`, not just `npm test`.

**Adding a gene is a design change, not an implementation detail.** Do not add one.

---

## 3. Fitness — a pure function over the event log

`src/fitness.js`. No state, no side effects. Given the event rows for a section:

```
upvote           → +1.0 each (repeatable within a section)
skip             → -2.0   (terminates the section immediately)
completed, no input → +0.2
```

- `sectionFitness(events) → number`
- `genomeFitness(allEvents, genomeHash) → number` — mean over that genome's sections
- `geneMarginals(allEvents, allSections) → { gene: { value: {mean, n} } }` — the correlational view

These constants live in one exported `WEIGHTS` object so they can be retuned and the entire
history recomputed. That recompute-ability is the reason events are stored raw; do not
denormalise fitness into the `sections` table.

---

## 4. Architecture

```
evotechno/
├── PLAN.md
├── package.json
├── vite.config.js
├── index.html
├── server/
│   ├── index.js          Express: POST /api/render, POST /api/events, GET /api/state
│   ├── db.js             better-sqlite3 schema + queries
│   └── anthropic.js      Haiku call, cached prefix, retry
├── src/
│   ├── main.js           bootstrap + the section loop
│   ├── genome/
│   │   ├── schema.js     GENES, validateGenome, hashGenome
│   │   ├── seeds.js      6–8 hand-authored starting genomes
│   │   ├── mutate.js     mutation operators + adaptive rate
│   │   ├── crossover.js  uniform + BLX-α
│   │   └── archive.js    elite archive, selection, ε-exploration
│   ├── fitness.js
│   ├── audio/
│   │   ├── engine.js     Strudel init, bar-boundary swap, bpm ramp
│   │   └── fallback.js   one skeletal template per style
│   ├── llm/
│   │   ├── prompt.js     builds the cached prefix + volatile tail
│   │   └── validate.js   evaluate + queryArc
│   └── ui/
│       ├── nowPlaying.js  genome readout, blind-mode toggle
│       ├── voting.js      up / skip, keyboard bindings
│       ├── archive.js     leaderboard
│       ├── marginals.js   per-gene bars, labelled "correlational"
│       └── cost.js        running $ counter
└── docs/
    └── strudel-cheatsheet.md   vendored; becomes the cached prompt prefix
```

### Database

```sql
CREATE TABLE sections (
  id           INTEGER PRIMARY KEY,
  genome_hash  TEXT NOT NULL,
  genome_json  TEXT NOT NULL,
  code         TEXT NOT NULL,
  source       TEXT NOT NULL,     -- 'llm' | 'fallback' | 'cache'
  parent_a     TEXT, parent_b TEXT,
  operator     TEXT NOT NULL,     -- 'seed' | 'mutate' | 'crossover' | 'random'
  started_at   INTEGER NOT NULL,
  blind_mode   INTEGER NOT NULL
);

CREATE TABLE events (            -- APPEND ONLY. Never UPDATE, never DELETE.
  id          INTEGER PRIMARY KEY,
  section_id  INTEGER NOT NULL REFERENCES sections(id),
  type        TEXT NOT NULL,     -- 'upvote' | 'skip' | 'completed'
  offset_ms   INTEGER NOT NULL,  -- position within the section
  created_at  INTEGER NOT NULL
);
```

`offset_ms` is not used by v1 fitness. It is recorded because per-section-position credit
assignment is a plausible future refinement and the data is free to collect now.

---

## 5. The LLM contract

`server/anthropic.js`. Model `claude-haiku-4-5`. **Never substitute a different model** — it was
chosen deliberately for cost (~$0.004/section, ~25¢/hour).

Request shape:

- `system`: [ Strudel cheat sheet + the 8 fallback templates as few-shot + the gene vocabulary +
  the enumerated sample-name list ] with `cache_control: {type: 'ephemeral'}` on the last block.

  Two independent ways this silently fails, both discovered the hard way in Phase 2:

  1. **The prefix must exceed 4096 tokens.** That is Haiku 4.5's minimum cacheable prefix. The
     minimum is **not monotonic** across models (512 on Opus 5, 1024 on Sonnet 5, **4096 on Haiku
     4.5**), so a figure recalled from another model is worthless here. Below the floor, Anthropic
     does not partially cache — it bills the entire prefix as ordinary input and returns
     `cache_creation_input_tokens: 0` and `cache_read_input_tokens: 0`, with **no error**.

     Counter-intuitively this means a **bigger prefix is far cheaper**: at ~5,200 tokens cached the
     prefix costs ~$0.0005/section; at ~4,070 tokens uncached it costs ~$0.0041/section — about
     6.6× more. **Never "tidy up" or trim the cheat sheet.** If it needs shortening, add useful
     material elsewhere to stay clear of the floor. A guard test asserts the measured count stays
     ≥ 4500; do not weaken or delete it.

     Measure the prefix with `POST /v1/messages/count_tokens`, never with a chars/token estimate —
     it is free, exact, and this is a hard cliff whose only symptom is a silently doubled bill.

  2. **The prefix must be byte-stable** — no timestamps, no request IDs, no unsorted JSON, no
     nondeterministic ordering in the enumerated sample list, or the cache never hits.
- `messages`: one user turn with the target genome, the previous section's genome and code (for
  continuity), and the bar count.
- `temperature: 1.0` (variation is the product), **no thinking** (this is a formatting task),
  `max_tokens: 1200` (output tokens are ~70% of cost — short patterns are cheap patterns).
- Response is pattern code only. Strip markdown fences defensively.

Verify caching works by asserting `usage.cache_read_input_tokens > 0` on the second and subsequent
calls. If it is zero, something in the prefix is varying — find it. Log
`cache_read_input_tokens`, `input_tokens`, `output_tokens` per call for the cost meter.

**Validation is TWO stages. Both are mandatory before a pattern may enter the queue.**

*Stage 1 — headless (`src/validate.js`).* Evaluate the code, `queryArc` a few cycles. Throws OR
zero onsets ⇒ reject. This module must **never** import `@strudel/webaudio` or touch an
AudioContext, so it stays runnable in Node under Vitest. Phase 0 built and proved this.

*Stage 2 — sound resolution (`src/soundCheck.js`).* Extract the fully-qualified sound names the
pattern actually requests (`extractSoundNames`) and resolve every one against the live registry
(`checkSoundNames`). **Any unresolvable name ⇒ reject.** Stage 1 provably cannot catch this — see
§1.2 — and skipping stage 2 silently poisons the fitness data. This runs browser-side because it
needs the audio-side registry; that is why it is a separate module from `validate.js`.

Both modules already exist from Phase 0. Reuse them; do not reimplement.

**Retry ladder:** generate → stage 1 → stage 2. On failure at either stage, one retry with the
specific failure appended to the prompt (naming the unresolvable samples, when that was the cause —
this is high-value feedback the model can act on). On second failure, use the memoised code for this
genome hash if present, else the `style` fallback template. Never let the deadline pass with nothing
queued.

**Give the model the vocabulary.** Since unresolvable names are the dominant failure mode, the
cached system prefix must include the actual list of available sample names from the loaded pack,
not a prose description. Enumerate `soundMap` at startup. Prevention beats the retry ladder.

---

## 5b. Arrangement — the arc across sections

**Added 2026-08-31.** Everything else in this project operates inside one 32-bar section, and no
amount of within-section polish produces the thing the genre runs on: a drop only lands because
the sections before it held back. Every section arrived at full energy, so nothing ever built or
released.

`src/arrangement/plan.js` defines six roles — `intro`, `build`, `drop`, `sustain`, `breakdown`,
`outro` — each with an energy value and a concrete kick treatment. A plan is an array of role
names covering the next 8 sections; the loop renders section N under `plan[N]`.

**Division of labour, and it matters.** The plan owns the ARC: what role each section plays. The
GA still owns the SOUND: which genome gets rendered. If the planner started choosing genomes the
evolutionary machinery would become decorative. It constrains how a genome is voiced, never which
one is picked.

**The planner runs on a larger model, and that is not a violation of §5.** `PLANNER_MODEL` is
`claude-opus-5`. This is a different, much rarer call — once per plan (~8 sections) against twice
per section, so roughly 1/16th the frequency — and it reasons over listening history rather than
writing pattern code. An A/B during development found that for melody writing, phrase STRUCTURE
mattered far more than model size; arc planning is the opposite, a genuine judgement problem.
Measured at ~$0.012 per plan, about $0.0015/section amortised. §5's "never substitute a different
model" still binds the section renderer, which remains Haiku 4.5.

**It is never on the critical path.** The loop is seeded with a deterministic arc
(`DEFAULT_ARC`) and refreshes ahead of time, fire-and-forget. A planner that is absent, slow,
rejecting, or returns junk is invisible: there is always a valid role. Anything malformed is
rejected wholesale rather than repaired — including an arc with no dynamic range, which is the
specific way a model satisfies "plan 8 sections" while defeating the point.

**Roles are recorded on every section row.** A skipped breakdown may be a vote against the genome
OR against the plan putting a breakdown there — the same "technical failure masquerading as an
aesthetic judgment" hazard §3 depends on avoiding, one level up. Fitness cannot currently tell
them apart, but the data to do so is being captured from the start; retrofitting it would mean
discarding history.

`intro` and `outro` skip the MELODY call entirely — they are defined by the hook's absence, and
its absence is what makes its arrival in the next section land.

## 6. Phases

**Status as of 2026-08-28: Phases 0-4 complete. Phase 5 (Bruce listening + tuning) is all that remains.**
Suite: 127 passed / 3 skipped / 0 failed. Read path, archive leaderboard, marginals, cost meter and
blind mode are in. Restart-persistence verified against a real on-disk DB: the archive rebuilds from
the raw event log, as decision #8 intended.
**Schema changes need a migration.** `CREATE TABLE IF NOT EXISTS` is a no-op on an existing table, so
adding a column to SCHEMA does nothing to a real DB and the first query naming it crashes the server
at startup. `:memory:` test DBs are always fresh and never catch this. See `migrate()` in
`server/db.js`; add a line there for every future column.
Phase 3 confirmed by ear under real load: the loop runs continuously and swaps are seamless with
real LLM latency, JSON parsing, and DB writes on the main thread every section. **§1.1's open risk
is resolved in practice** — the pattern-expressed-swap fallback was not needed.
First listening session findings (2026-08-28), both for Phase 5 tuning:
- Most sections were skipped (6,7,8,9 skipped; one upvote). Uniformly negative fitness gives
  selection nothing to climb — this is the cold-start risk of decision #13, and it points at the
  seed genomes and render quality rather than at the GA.
- **The gene→effect mapping looks miscalibrated.** `grit=0.9` rendered as `.distort(0.72).crush(6)`,
  which is close to unlistenable. If most of a gene's range renders as noise, the gene is
  effectively lost — mutations along it get skipped for non-musical reasons. Fix this in the prompt
  / cheat sheet (gene value → effect intensity guidance), not in the GA.
Suite: 104 passed / 3 skipped (all three opt-in live checks) / 0 failed. Cost model **verified live**
against the production vendored prefix: 5,015 cache-write then 5,015 cache-read, prefix measured at
5,021 tokens, ~$0.0036/section (~21¢/hour) — matching the §5 prediction.
Unverified and 🎧 outstanding: whether the seed genomes, fallback templates, or Haiku-generated
patterns actually sound good. Nobody has listened to any generated section yet.

Each phase ends with a checkpoint. Do not start a phase before its predecessor's checkpoint passes.

### Phase 0 — Spike: prove seamless swap 🎧 · **Sonnet**

Smallest possible Vite app. Two hardcoded Strudel patterns. Prove:
1. Pattern B replaces pattern A at a bar boundary with no audible gap or click.
2. bpm can be ramped across the boundary rather than jumping.
3. A pattern can be evaluated and `queryArc`'d for validation **without** routing to audio.
4. A deliberately broken pattern string is caught rather than killing the audio context.

**Accept:** (3) and (4) demonstrated by an automated test. (1) and (2) 🎧 — Bruce listens and says yes.

**If (1) cannot be achieved cleanly: STOP and report.** Do not proceed with a workaround.

### Phase 1 — The GA core · **Haiku**

Pure functions, no audio, no network, no DOM. `schema.js`, `seeds.js`, `mutate.js`,
`crossover.js`, `archive.js`, `fitness.js`.

Ideal Haiku work: fully specified above, deterministic, and completely testable.

**Accept:**
- Every mutation output passes `validateGenome` — property-test 10k mutations, zero out-of-range.
- `bpm` deltas are always within ±4.
- Mutation composition over 10k samples is 80/20 ±2%.
- BLX-α children stay within the α-extended parent interval.
- Archive never exceeds 12; selection frequency correlates with fitness (statistical test).
- Adaptive rate rises after simulated flat votes, falls after simulated upvotes.
- `sectionFitness` matches a hand-written table of cases exactly.
- Seed genomes all pass `validateGenome`. 🎧 whether they *sound* good is Bruce's checkpoint.

### Phase 2 — Renderer + validation · **Sonnet**

Node proxy, prompt assembly, caching, validation, retry ladder, fallback templates.

**Accept:**
- `cache_read_input_tokens > 0` from call 2 onward — assert it in a test.
- Cost per call logged and within ~2× of $0.004.
- Injecting a syntactically broken response triggers retry, then fallback, deterministically.
- All 8 fallback templates pass **both** validation stages. 🎧 whether they sound like their style is Bruce's.
- A pattern referencing a nonexistent sample (e.g. `s("bd").bank("RolandTR909")` under dirt-samples)
  is **rejected by stage 2**, and is confirmed to pass stage 1 — assert both in the same test, so the
  gap §1.2 describes is pinned down by a regression test rather than a comment.
- The retry prompt names the offending sample(s) when stage 2 is what failed.
- API key never appears in any client bundle — grep `dist/` in CI.

### Phase 3 — The loop · **Sonnet**

Prefetch pipeline, deadline handling, wiring GA + LLM + audio together.

**Accept:**
- Simulated 2-hour run with a mocked LLM: zero gaps, zero unhandled rejections.
- With the LLM mocked to exceed the deadline, the current section repeats rather than glitching.
- Skip mid-section immediately advances and logs `skip` with correct `offset_ms`.
- Every played section has exactly one `sections` row and ≥1 `events` row.

### Phase 4 — UI + persistence · **Haiku**

Now-playing readout, voting (mouse + keyboard), archive leaderboard, marginals display, cost meter,
blind-mode toggle.

**Accept:**
- Blind mode hides every gene value; `blind_mode` is recorded correctly on each section.
- Marginals panel is visibly labelled correlational, not causal.
- Kill the server mid-session and restart: the archive and all history reload intact.
- Cost meter matches the summed API usage log.

### Phase 5 — Tuning 🎧 · **Bruce**

Listen for an hour. Retune `WEIGHTS`, σ, the adaptive-rate bounds, the seed genomes. Because fitness
is a pure function over raw events, retuning recomputes the entire history — that is the payoff for
the event-log design.

---

## 7. Model routing

Haiku for Phases 1 and 4 — fully specified, deterministic, unit-testable, no unfamiliar API surface.
Sonnet for Phases 0, 2, 3 — an unverified third-party API, prompt/cache mechanics, and real-time
scheduling with deadlines, all of which reward more capability. Opus is not needed for any
implementation task; the design work is done and is in this document.

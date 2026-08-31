# evotechno

A generative trance instrument that evolves. It renders 32-bar sections of Strudel pattern code
with Claude, plays them back-to-back with no gaps, and runs a genetic algorithm over an 8-gene
"genome" using your listening behaviour as the fitness signal. Upvote what you like, skip what you
don't; the population breeds toward the former.

Design decisions and their rationale live in [PLAN.md](PLAN.md) — that document is authoritative,
and several of its rules exist because the alternative silently broke something. Read it before
changing anything structural.

## Quick start

```bash
npm install
cp .env.example .env          # then add your Anthropic API key
npm run server                # render + persistence server on :3001
npm run dev                   # Vite dev server on :5173 (proxies /api -> :3001)
```

Open <http://localhost:5173> and press **Start**. Both processes need to be running — the browser
does audio and the loop; the server does model calls, validation, and SQLite.

Controls: **Start**, **↑ Upvote** (repeatable — tapping it repeatedly is a scalar), **→ Skip**,
**Stop**, plus a blind-mode toggle that hides the genome so you judge with your ears only.

Costs roughly **$0.0036 per section, ~$0.23/hour** at a steady cadence. An API key is billed
separately from any Claude subscription.

## How it works

### The genome

Eight genes, defined once in [`src/genome/schema.js`](src/genome/schema.js) and mirrored in
PLAN.md §2. `hashGenome()` gives a stable 16-hex-char key used for caching and as the DB key.

| gene | type | notes |
|---|---|---|
| `bpm` | int 126–142 | mutation step ±1–4 |
| `style` | enum | uplifting, progressive, psy, tech-trance, anthem, deep, hard-dance, dreamy |
| `leadSound` | enum | supersaw, saw, square, triangle, pluck |
| `density` | float 0–1 | how much is happening — never more layers |
| `bassCharacter` | enum | offbeat-stab, rolling-16th, sub-drone, none |
| `harmonicMood` | enum | minor, harmonic-minor, dorian, lydian |
| `space` | float 0–1 | reverb + delay wetness |
| `brightness` | float 0–1 | filter cutoff target |

The GA seeds from eight hand-authored genomes (one per style), never from noise. Each new candidate
is 70% mutation of one parent, 20% crossover of two, 10% fresh random, with an adaptive mutation
rate driven by recent fitness.

### Rendering a section: two calls

A single call asked to write drums, bass, chords *and* melody at once reliably produced mush. So
each section is two sequential calls sharing one cached prompt prefix:

- **FOUNDATION** — exactly four layers: kick; hats+clap sharing one layer via a comma; bass;
  a 4-chord progression. At most one movement element (usually a slow filter sweep).
- **MELODY** — given the foundation's validated code as context, one monophonic four-bar phrase.

They're combined as `stack(foundation, melody)` with the melody's arrangement envelope applied
(see below). The prefix is byte-identical across both calls, so call B is a cache read.

### The validation ladder

Model output is never trusted. Every response goes through:

1. **Sanitize** ([`src/audio/sanitize.js`](src/audio/sanitize.js)) — clamp effect parameters into
   musically usable ranges, and rescue `note()` lines that are below the threshold of hearing.
2. **Stage 1** — evaluate the code and `queryArc` a few cycles. Throws or zero events → reject.
3. **Stage 2** — every sample name must resolve in the live registry.
4. **Stage 3** ([`src/audio/structure.js`](src/audio/structure.js)) — musical structure: the melody
   must be monophonic, on an 8th/16th grid, a 1/2/4/8-bar phrase, at most 8 notes and at least 2
   rests per bar; the chord progression must actually move.

A failure feeds one retry with specific feedback. If that fails: memoised code for the same genome
hash (`source: 'cache'`), else a local skeletal template (`source: 'fallback'`). A melody that
fails twice ships the foundation alone rather than dropping the section. **The deadline never
passes with nothing queued.**

Stages 3 and the sanitizer exist for the same reason: a section that renders as noise, or with an
inaudible lead, gets skipped — and the GA records that as a downvote against the *genome* when the
fault was the *render*. Technical failures masquerading as aesthetic judgments corrupt the only
training signal the system has.

### Playback and arrangement

One Strudel cycle is one bar. Sections are 32 bars; section N+1 is generated while N plays and
swaps in at a bar boundary, so there is never a gap. If a render is late, the current pattern keeps
looping and the swap is retried a bar later.

Two things happen to the pattern that the model doesn't write itself
([`src/audio/arrange.js`](src/audio/arrange.js)):

- **The melody envelope**, `.mul(gain("<0!8 1!20 0!4>"))` — the lead is silent for the first
  eighth of the section, plays, then clears out before the transition. It *multiplies* rather than
  sets, because `.gain(0.5).gain(2)` is `2` in Strudel and would discard the model's whole mix.
- **Phase alignment**, `.late(startCycle)` applied at playback. Strudel indexes `<...>` alternations
  by *absolute* cycle, so without this a section's 4-chord progression opens on whichever chord
  `startCycle % 4` happens to land on. Canonical stored code stays section-relative, which is what
  keeps the memo cache reusable.

### Arrangement: the arc across sections

A drop only lands because the sections before it held back, and that is not expressible inside one
section. `src/arrangement/plan.js` defines six roles — `intro`, `build`, `drop`, `sustain`,
`breakdown`, `outro` — each with an energy and a concrete kick treatment (a `breakdown` has no kick
at all; an `outro` is half-time). A *plan* is an array of roles covering the next 8 sections, and
the role is handed to the renderer alongside the genome.

The split is deliberate: **the plan owns the arc, the GA still owns the sound.** The planner never
picks genomes.

Plans come from `POST /api/plan`, which runs a larger model (`claude-opus-5`) over recent sections
and the fitness each earned — roughly once per 8 sections, about $0.0015/section amortised. It is
never on the critical path: the loop holds a deterministic arc, refreshes ahead of time
fire-and-forget, and a planner that is absent, slow, or broken is completely invisible. A plan that
is malformed — or merely flat, with no real dynamic range — is rejected wholesale rather than
repaired.

Every section records the role it was rendered under, because a skipped breakdown may be a vote
against the genome *or* against the plan putting a breakdown there, and that distinction is
impossible to recover later.

### Fitness

A pure function over an append-only event log, so retuning recomputes the entire history:

```js
WEIGHTS = { upvote: 1.0, skip: -2.0, completed: 0.2 }
```

Gene marginals are correlational only — they bias mutation and display, never selection.

## Layout

```
src/
  genome/      schema, seeds, mutation, crossover, archive
  arrangement/plan.js  section roles, the deterministic arc, plan validation
  llm/prompt.js  the cached system prefix + the two per-call user messages
  llm/planner.js the arrangement planner's prompt and response parsing
  audio/       sanitize (clamps), structure (stage 3), arrange (envelope + phase), fallback
  sectionLoop.js  the deadline/swap/retry state machine
  audioEngine.js  Strudel repl, bar-boundary swap, cps ramp
  validate.js, soundCheck.js  stages 1 and 2
server/
  anthropic.js  the two-call renderer and the retry ladder
  app.js, db.js  HTTP API and SQLite (append-only events)
docs/          Strudel cheat sheet + vendored sample names (both feed the prompt)
```

## Testing

```bash
npm test          # 219 tests, hermetic — no network, no credentials
npm run test:live # opt-in, billed: real API calls, exact token counts, sample-pack drift
```

The live tests are skipped by default and say so loudly when they skip. They cover the three things
that can only fail against the real API: that the prompt cache actually hits on call B, that the
prefix clears the cacheable-prefix minimum, and that the vendored sample list still matches the
live pack.

## Things that will bite you

- **`note()` is absolute MIDI, and 36 (C3) is the zero point** for oscillators *and* samples.
  `note("0 3 5 7")` looks like a minor tetrachord and is actually 9–12 Hz — inaudible. It hides
  because `0` is falsy and falls back to 36, so the root sounds and nothing else does.
- **A sequence of N steps divides one bar into N parts.** A 17-step melody is a seventeen-tuplet
  and cannot land on a four-on-the-floor kick. Stage 3 enforces 4/8/16.
- **`registerSynthSounds()` must be called wherever samples load** — browser and server both.
  Without it there are no oscillators at all, and stage 2 rejects a real synth lead as an unknown
  sample name.
- **The cached prefix must exceed the model's minimum** (4096 tokens on Haiku 4.5) and be
  byte-stable. Below the floor nothing caches, with no error and a silently multiplied bill. A
  guard test pins this; don't "tidy up" the cheat sheet.
- **`.gain()` overrides, `.mul(gain())` multiplies.** Getting this backwards silently discards
  every mix decision in the pattern.

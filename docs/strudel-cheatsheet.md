# Strudel pattern cheat sheet (vendored for the LLM prompt)

Strudel patterns are plain JavaScript expressions. The whole response must be a single
expression (usually a `stack(...)` of layers) that evaluates to a Pattern. Do not wrap it in a
function, do not use `import`/`require`, do not use `await`, do not print anything.

## Mini-notation (the strings inside `s("...")`, `n("...")`, `note("...")`)

- Space-separated steps play one per subdivision of a cycle: `"bd sn hh sn"` is 4 evenly-spaced
  events per cycle.
- `~` is a rest (silence) for that step: `"bd ~ sn ~"`.
- `*n` repeats a step n times within its slot: `"hh*4"` plays 4 hats in one quarter-cycle slot.
- `[...]` groups steps into a single slot, so they subdivide that slot: `"bd [sn sn]"` plays a
  kick, then two snares in the time of one.
- `<...>` alternates one value per cycle: `"<bd sn>"` plays `bd` on cycle 0, `sn` on cycle 1,
  `bd` again on cycle 2, etc.
- `,` inside one string stacks sub-patterns: `"bd*4, ~ cp ~ cp"` is two layers in one call.
- `!` repeats the previous step without retriggering timing math: `"bd ! sn"`.
- `@n` gives a step a longer relative duration (weight): `"bd@3 sn"`.
- A trailing number after a name selects a sample index for multi-sample folders, e.g. `"bd:3"`.

## Core functions

- `s("bd sn")` — play samples by name (the *only* required argument for drum layers).
- `n("0 2 4 7")` combined with `.scale("C:minor")` or `note("c e g")` — pitched material.
- `stack(a, b, c)` — layer patterns to play simultaneously. This is how a full section is
  usually built: one `stack(...)` with a drum layer, a bass layer, maybe a chord/lead layer.
- `cat(a, b)` / `seq(a, b)` — play patterns one after another, one per cycle / concatenated.
- `.gain(x)` — volume multiplier, roughly 0–1.5. `.gain("0.8 1 0.6 1")` can be patterned too.
- `.pan(x)` — stereo position, 0 (left) to 1 (right).

## Space (reverb / delay) — maps to the genome's `space` gene

- `.room(x)` — reverb send amount, 0–1.
- `.delay(x)` — delay send amount, 0–1. Can combine with `.delaytime(t)` and `.delayfeedback(f)`.

## Brightness (filter cutoff) — maps to the genome's `brightness` gene

- `.lpf(freq)` — low-pass filter cutoff **in Hz** (e.g. `.lpf(800)`), NOT a 0–1 fraction. This is
  what `brightness` drives: map `brightness` 0..1 onto roughly 300..4000 Hz (0 = dark/closed,
  1 = bright/open). A slow filter sweep (`.lpf(sine.range(500,2500).slow(16))`) is the idiomatic
  way to spend this gene for "movement" across a section.
- `.hpf(freq)` — high-pass filter cutoff in Hz. Rarely needed; `.lpf()` is the primary control.
- These can be patterned too: `.lpf("400 2000")`.
- **`brightness` is filter movement, never distortion.** This is trance, not techno — do not
  reach for `.distort()`/`.crush()`/`.shape()`/`.coarse()` to express `brightness`. Those
  functions exist in Strudel (documented below for completeness) but no gene drives them here.

## Distortion / bitcrush (available functions — not driven by any gene)

- `.distort(x)` — waveshaping drive, roughly 0–1+ (higher = harsher).
- `.crush(x)` — bitcrush; LOWER numbers are MORE crushed (e.g. `.crush(4)` is heavily crushed,
  `.crush(16)` is nearly clean).
- `.shape(x)` — another waveshaping/saturation control, 0–1.
- `.coarse(x)` — sample-rate reduction (bitcrush's cousin), integer steps, higher = grittier.

## Density / rhythmic variation

- `.density` isn't a control — instead use mini-notation repeat (`*n`) and rest density
  (more/fewer `~`) directly in the pattern string to express the genome's `density` gene
  (0 = sparse, 1 = busy).
- Euclidean rhythms: `s("bd(3,8)")` distributes 3 hits evenly across 8 steps — a compact way to
  write syncopated, non-four-on-the-floor kick/perc patterns. `s("bd(3,8,2)")` adds a rotation.
- `.sometimesBy(prob, fn)` — apply a transform (e.g. adding an extra hit, or `x => x.gain(1.4)`)
  to a random fraction (0–1) of cycles. `.sometimes(fn)` is shorthand for probability 0.5.
- `.degradeBy(prob)` — randomly drops a fraction of events each cycle (thins out a busy pattern
  without rewriting the mini-notation). `.degrade()` defaults to 0.5.
- `.every(n, fn)` — applies a transform once every n cycles (e.g. `.every(4, x => x.fast(2))`
  for a fill every 4th bar). Use sparingly — a full section is only ~32 bars.

## Pitched material — `note()` vs `n()`

- `note("c e g")` / `note("0 3 7")` — sets actual pitch (semitone offsets from a sample's root,
  or note names). Use this for anything that should transpose, e.g. a bassline or lead sample.
- `n("0 1 2")` — selects a sample INDEX within a multi-sample folder (e.g. picking which of
  several kick variations to play), NOT pitch. Don't reach for `n()` when you want melody —
  use `note()`.
- Combine a note pattern with `.sound("jvbass")` (or `.s("jvbass")`, the same control) to pick
  which instrument/sample plays those pitches: `note("0 3 5 7").sound("jvbass")`.
- To match the genome's `harmonicMood` gene, hand-pick a small interval set and write it
  directly as semitone numbers rather than relying on a scale name: minor ≈ `0 3 5 7`,
  harmonic-minor ≈ `0 3 7 8` (the flat 6th is the character), dorian ≈ `0 2 3 7`, lydian ≈
  `0 4 7 11` (the raised 4th / major 7th flavour is what reads as "dreamy"/airy).

## Tempo

- **Never set tempo in the pattern.** `bpm` is controlled by the host scheduler outside the
  pattern code. Do not call `.cpm()`, `.setcpm()`, `.slow()`, or `.fast()` to try to hit a
  target bpm — those distort the *pattern's* internal rhythm, not the transport tempo, and will
  make the section drift from the rest of the mix. Write the pattern at a plain 1-cycle-per-bar
  feel and let the host scheduler set the actual speed.

## CRITICAL — sample names have NO drum-machine bank prefix

The loaded sample pack is `github:tidalcycles/dirt-samples`. It registers **flat** sample names
only (`bd`, `sd`, `sn`, `hh`, `cp`, `909`, `808bd`, `808hc`, `808oh`, `gabba`, `breaks125`, ...).

**Do not call `.bank("RolandTR909")`, `.bank("RolandTR808")`, or any `.bank(...)` at all.** This
pack has no bank namespacing. Calling `.bank(...)` changes the sample lookup to
`bank + "_" + sampleName` (e.g. `RolandTR909_bd`), which does not exist in this pack. The
pattern will still evaluate and still "play" — the failure is **silent**: no error, just
missing audio. Only ever pass a plain `s("...")` / `.sound("...")` name that appears in the
sample vocabulary list below — never a `.bank(...)` argument.

The genome's `leadSound` gene (`supersaw`/`saw`/`square`/`triangle`/`pluck`) is different: it is
the **literal** `.sound(...)` argument for the melody/lead layer, not a style cue to interpret —
write it exactly as given, e.g. `leadSound: "supersaw"` means `.sound("supersaw")`. Four of its
five values are synth oscillator voices (registered via `registerSynthSounds()`); `pluck` is a
`dirt-samples` sample. Both resolve the same way through the sample vocabulary list below.

## Output contract

Respond with **only** the pattern code — a single JavaScript expression, no markdown code
fences, no commentary, no leading/trailing prose.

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

## Pitched material — `note()` is ABSOLUTE MIDI, and 36 is the zero point

**Read this carefully — getting it wrong makes the layer inaudible, not merely wrong-sounding.**

`note("...")` takes **absolute MIDI note numbers**. It is NOT a scale degree and NOT an offset
from zero. MIDI 36 is C3, and 36 is the neutral reference for both kinds of sound:

- **Oscillators** (`supersaw`, `saw`, `square`, `triangle`, `sine`, ...): the number is sounded
  directly as a pitch. `note("36")` is 65.4 Hz. `note("3")` is **9.7 Hz — below human hearing.**
- **Samples** (`jvbass`, `pluck`, `bass0`, ...): the sample is repitched by `note - 36` semitones.
  `note("36")` plays it untransposed; `note("3")` drops it **33 semitones**, into inaudible mud.

So `note("0 3 5 7")` — which looks like a sensible minor tetrachord — is silence in both cases.
(`0` is the one exception, and a misleading one: zero is falsy, so it falls back to 36 and sounds
correct. That makes a broken line seem half-working: the root is audible and nothing else is.)

**Write every pitch in one of these registers:**

| layer | MIDI range | notes |
|---|---|---|
| bass | 36–48 | C3–C4 |
| chords / pads | 48–64 | C4–E5 |
| melody / lead | 67–84 | G5–C7; keep it ABOVE the chord layer or it is masked |

- To match `harmonicMood`, pick an interval set and **add it to a root in the right register**.
  With a root of 60: minor = `60,63,67,70`, harmonic-minor = `60,63,67,71`, dorian = `60,62,67,69`,
  lydian = `60,64,67,71`. Same intervals as always — just placed at an audible pitch.
- Note names work too and are self-checking: `note("c4 eb4 g4")`. Prefer these when writing a
  melodic line by hand; the octave digit makes the register obvious.
- `n("0 1 2")` selects a sample INDEX within a multi-sample folder, NOT pitch. Don't reach for
  `n()` when you want melody — use `note()`. (`.scale()` is NOT available in this project.)
- Combine a note pattern with `.sound("jvbass")` (or `.s(...)`, the same control) to pick which
  instrument plays those pitches: `note("36 39 41 43").sound("jvbass")`.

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

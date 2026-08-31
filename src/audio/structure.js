// Structural checks on generated pattern code, run as a third validation stage after stage 1
// (does it evaluate and produce events?) and stage 2 (do its sample names resolve?).
//
// WHY A THIRD STAGE: stages 1 and 2 only ask whether the code RUNS. Both of the faults below
// produce a perfectly valid pattern that plays perfectly audible events -- and sounds wrong.
// They kept recurring even after the prompt spelled each one out explicitly, which is the same
// lesson src/audio/sanitize.js already records: a prompt is a request, not a guarantee. The
// difference here is that these are cheap to detect and the model fixes them readily when told,
// so this stage feeds a retry rather than clamping the code (see server/anthropic.js).
//
// As with sanitize.js, the real cost of NOT checking is not aesthetic. A section whose hook is
// buried under a pad, or whose "progression" is one chord repeated, gets skipped -- and the GA
// records that as a downvote against the GENOME rather than against the render. Technical
// failures masquerading as aesthetic judgments corrupt the only training signal there is.

/** Matches a `note("...")` call and captures its mini-notation body. */
const NOTE_CALL_RE = /\bnote\(\s*(["'`])([^"'`]*)\1\s*\)/g;

/**
 * Does the MELODY call's code play more than one note at a time?
 *
 * A comma inside mini-notation stacks its operands into simultaneous voices, so
 * `note("72 ~ 75, 75 ~ 79")` is two parallel lines, and `note("[72,75,79]")` is a chord. The
 * MELODY contract asks for exactly one monophonic line; the model reaches for the comma anyway,
 * typically to harmonise its own hook in parallel fourths.
 *
 * @param {string} code - the MELODY call's own output (never the combined stack)
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function checkMelodyIsMonophonic(code) {
  for (const [, , body] of code.matchAll(NOTE_CALL_RE)) {
    if (body.includes(',')) {
      return {
        ok: false,
        reason:
          'the melody plays more than one note at a time. A comma inside a `note("...")` string ' +
          'stacks simultaneous voices (a chord, or a second parallel line), and the MELODY ' +
          'contract requires exactly ONE monophonic line.',
      };
    }
  }
  return { ok: true };
}

/** Chord groups — `[48,51,55]` — in the order they appear. */
function chordGroups(body) {
  return [...body.matchAll(/\[([^\]]*)\]/g)]
    .map((m) => m[1].split(',').map((t) => t.trim()).filter(Boolean))
    .filter((tones) => tones.length > 1)
    .map((tones) => tones.join(','));
}

/**
 * Does the FOUNDATION's chord layer actually go anywhere?
 *
 * The contract asks for a 4-chord progression; the model reliably satisfies the letter of it
 * with `<[48,51,55] [48,51,55]>` -- one chord written twice, which over ~32 bars is a drone.
 * Requires at least `minDistinct` distinct chord voicings among the groups it finds.
 *
 * Only fires when there is a recognisable multi-chord alternation to judge (2+ groups). A single
 * sustained chord is a legitimate choice for `dreamy`/`deep` and is left alone; so is a chord
 * layer written without bracketed groups at all.
 *
 * @param {string} code - the FOUNDATION call's code
 * @param {{minDistinct?: number}} [opts]
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function checkChordProgressionMoves(code, { minDistinct = 3 } = {}) {
  for (const [, , body] of code.matchAll(NOTE_CALL_RE)) {
    const groups = chordGroups(body);
    if (groups.length < 2) continue;
    const distinct = new Set(groups);
    if (distinct.size < Math.min(minDistinct, groups.length)) {
      return {
        ok: false,
        reason:
          `the chord progression does not move: ${groups.length} chord slots but only ` +
          `${distinct.size} distinct chord(s). At least ${minDistinct} of the four chords must ` +
          'be different from each other — the same chord repeated is a drone, not a progression.',
      };
    }
  }
  return { ok: true };
}

/** Step counts a melody may use: one bar split into 4, 8 or 16 — quarters, 8ths, 16ths. */
export const ALLOWED_MELODY_STEPS = [4, 8, 16];

/** Most sounding (non-rest) notes a single bar of hook may have. It is a hook, not a solo. */
export const MAX_MELODY_NOTES = 8;

/**
 * Fewest rests a bar must contain. Without this, an 8-step bar of 8 sounding notes passes the
 * note cap while being exactly the wall-to-wall run the cap exists to prevent. The space is
 * what makes a hook singable.
 */
export const MIN_MELODY_RESTS = 2;

/**
 * Split a mini-notation body into TOP-LEVEL steps, treating a bracketed group (`[a b]`,
 * `<a b>`) as one step and expanding `!n` replication, which genuinely adds steps. A `*n` or
 * `/n` modifier subdivides or stretches WITHIN its step and so does not change the count.
 */
export function miniNotationSteps(body) {
  const steps = [];
  let depth = 0;
  let current = '';
  const push = () => {
    const tok = current.trim();
    current = '';
    if (!tok) return;
    // `x!3` occupies three steps; bare `x!` means two.
    const bang = tok.match(/!(\d*)$/);
    const times = bang ? (bang[1] === '' ? 2 : Number(bang[1])) : 1;
    const base = bang ? tok.slice(0, bang.index) : tok;
    for (let i = 0; i < times; i++) steps.push(base);
  };
  for (const ch of body) {
    if (ch === '[' || ch === '<') depth++;
    if (ch === ']' || ch === '>') depth--;
    if (/\s/.test(ch) && depth === 0) push();
    else current += ch;
  }
  push();
  return steps;
}

/** Phrase lengths a melody may span, in bars. 4 is the target; 1 and 2 are tolerated. */
export const ALLOWED_MELODY_BARS = [1, 2, 4, 8];

/**
 * Split a melody body into its BARS.
 *
 * A melody may be either a single bar (`"72 ~ 75 79 ~ 82 79 75"`) or a multi-bar phrase written
 * as an alternation of bracketed bars (`"<[bar1] [bar2] [bar3] [bar4]>"`), which Strudel plays
 * one bar per cycle. The four-bar form is what lets a hook have a shape -- statement, answer,
 * departure, resolution -- instead of being one bar looped twenty times.
 */
export function melodyBars(body) {
  const trimmed = body.trim();
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) {
    const inner = trimmed.slice(1, -1);
    return miniNotationSteps(inner).map((bar) =>
      bar.startsWith('[') && bar.endsWith(']') ? bar.slice(1, -1) : bar,
    );
  }
  return [trimmed];
}

/**
 * Does the MELODY sit on the beat, and is it a hook rather than a run?
 *
 * THIS IS THE ONE THAT MATTERS MOST PERCEPTUALLY. A sequence of N steps divides ONE BAR into N
 * equal parts, so `note("72 ~ 75 79 ~ 82 79 75 ~ 79 ~ 82 ~ 75 79 ~ 82")` -- 17 steps -- is a
 * seventeen-tuplet played against a four-on-the-floor kick. Measured: exactly 1 of its 11 notes
 * landed on a kick, and a 19-step melody managed 0 of 9. It is not "slightly loose", it is
 * arithmetically incapable of lining up, and it reads to a listener as rushed and wrong.
 *
 * The model reached for odd step counts constantly because nothing ever told it that the step
 * count IS the rhythmic grid; it was writing note lists, not rhythms. Restricting the count to
 * 4/8/16 puts every onset on a quarter, 8th or 16th, which is what makes a hook lock to the kick.
 *
 * Checked PER BAR, so a four-bar phrase is judged a bar at a time -- the phrase length is a
 * separate axis from the grid, and both matter.
 *
 * @param {string} code - the MELODY call's own output
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function checkMelodyGrid(code) {
  for (const [, , body] of code.matchAll(NOTE_CALL_RE)) {
    const bars = melodyBars(body);
    if (bars.length === 0) continue;

    if (!ALLOWED_MELODY_BARS.includes(bars.length)) {
      return {
        ok: false,
        reason:
          `the melody phrase is ${bars.length} bars long. Write it as a FOUR-bar phrase: ` +
          '`note("<[bar1] [bar2] [bar3] [bar4]>")`, where each bracketed bar holds its own steps.',
      };
    }

    for (const [i, bar] of bars.entries()) {
      const steps = miniNotationSteps(bar);
      if (steps.length === 0) continue;
      const where = bars.length > 1 ? ` (bar ${i + 1} of the phrase)` : '';

      if (!ALLOWED_MELODY_STEPS.includes(steps.length)) {
        return {
          ok: false,
          reason:
            `the melody has ${steps.length} steps in one bar${where}. A sequence of N steps ` +
            `divides ONE BAR into N equal parts, so ${steps.length} steps means ${steps.length} ` +
            'slots per bar — which does not line up with a four-on-the-floor kick and sounds ' +
            'rushed. Rewrite that bar with exactly 8 steps (8th notes) or 16 (16ths); use `~` ' +
            'rests for the slots that should be silent, so the COUNT stays 8 or 16 no matter ' +
            'how many notes actually sound.',
        };
      }

      const rests = steps.filter((t) => t === '~').length;
      if (rests < MIN_MELODY_RESTS) {
        return {
          ok: false,
          reason:
            `one bar of the melody${where} has only ${rests} rest(s) — it plays on nearly every ` +
            `step, which reads as a run rather than a hook. Give every bar at least ` +
            `${MIN_MELODY_RESTS} \`~\` rests so the line breathes.`,
        };
      }

      const sounding = steps.filter((t) => t !== '~').length;
      if (sounding > MAX_MELODY_NOTES) {
        return {
          ok: false,
          reason:
            `the melody plays ${sounding} notes in a single bar${where}, which is a run rather ` +
            `than a hook. Keep it to at most ${MAX_MELODY_NOTES} sounding notes per bar and make ` +
            'the rest `~` rests — the space is what makes a hook memorable and singable.',
        };
      }
    }
  }
  return { ok: true };
}

/**
 * Every structural check the MELODY call must pass, in the order a listener would notice them:
 * a hook that fights the kick is worse than one that is momentarily two voices thick.
 *
 * @param {string} code - the MELODY call's own output
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function checkMelody(code) {
  for (const check of [checkMelodyGrid, checkMelodyIsMonophonic]) {
    const result = check(code);
    if (!result.ok) return result;
  }
  return { ok: true };
}

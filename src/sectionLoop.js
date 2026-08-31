// The continuous section loop: prefetch pipeline, deadline handling, and GA wiring. PLAN.md §6
// Phase 3. This module owns WHEN and WHETHER a swap happens; it deliberately knows nothing about
// Strudel, the DOM, or the network — every side effect is injected, which is what makes it
// possible to simulate a 2-hour run in a Vitest test with fake timers and a mocked LLM (no real
// audio, no real network, no real waiting). See test/sectionLoop.test.js.
//
// Pure logic + only imports from other src/ modules that already bundle for the browser (the
// genome/* and fitness.js modules). Verify with:
//   npx esbuild src/sectionLoop.js --bundle --platform=browser --outfile=/dev/null
//
// ARCHITECTURE (see PLAN.md §1.1's risk about main-thread work near bar boundaries):
//   - Sections are `barsPerSection` (32) bars. While section N plays, section N+1 is generated
//     ("prefetched") starting immediately at the top of N — as early as possible, never late.
//   - The nominal swap deadline is simply "N bars after N started" (N = barsPerSection),
//     computed in wall-clock ms from the CURRENT bpm (240000/bpm ms per bar, matching the
//     bpm->cps convention in src/patterns.js). At that deadline we check readiness:
//       - ready  -> hand off to `scheduleBoundarySwap` (prod: runAtNextBarBoundary against the
//                   real Strudel scheduler) so the actual pattern swap is sample-aligned.
//       - not ready -> PLAN.md §0 decision #4: never a gap. Do nothing (the current pattern is
//                   already looping on its own; there is nothing to re-trigger). Recheck every
//                   single bar until ready, then swap at the very next opportunity. This is "the
//                   current section repeats" from the Phase 3 acceptance criteria.
//   - The only work done AT the boundary itself is evaluating the (already-validated,
//     already-fetched) pattern string and starting the bpm ramp — both local, no network. The
//     network calls that record the section/event rows are issued right after that, but never
//     AWAITED before it, so a slow DB write cannot introduce audio-thread jitter. See
//     `_performSwap` below.
//   - `renderSectionFn` (the network call) is never allowed to leave "ready" unreachable: on
//     outright rejection (not just slowness) it is immediately replaced with `fallbackRenderFn`'s
//     synchronous local template, which can never fail. Combined with the "recheck every bar"
//     behavior above, this guarantees the loop always makes forward progress even under total,
//     permanent network failure — it just repeats a few extra times first.

import { SEED_GENOMES } from './genome/seeds.js';
import { crossover } from './genome/crossover.js';
import { mutate, makeGaussianSampler, adaptiveMutationRate } from './genome/mutate.js';
import { hashGenome } from './genome/schema.js';
import { sectionFitness, geneMarginals } from './fitness.js';
import { deterministicArc, roleAt } from './arrangement/plan.js';

const RANDOM_RATE = 0.1; // PLAN.md #7: 10% random exploration
const CROSSOVER_RATE = 0.3; // cumulative: 0.1 random + 0.2 crossover
const BLX_ALPHA = 0.3; // PLAN.md #12
const MARGINALS_WINDOW_SECTIONS = 3; // how many recently-completed sections feed adaptiveMutationRate

// How many sections one arrangement plan covers, and how many before it runs out we start
// fetching the next one. The refresh is fired well ahead and is never awaited on the critical
// path: there is ALWAYS a valid role available from the deterministic arc, so a slow or failed
// planner call costs nothing but a less interesting shape (src/arrangement/plan.js).
const PLAN_LENGTH = 8;
const PLAN_REFRESH_LEAD = 3;

export class SectionLoop {
  /**
   * @param {object} deps
   * @param {import('./genome/archive.js').Archive} deps.archive - pre-constructed, EMPTY archive
   *   (this class seeds it from SEED_GENOMES on start(), per PLAN.md decision #13).
   * @param {() => number} [deps.random] - RNG in [0,1). Default Math.random.
   * @param {number} [deps.barsPerSection] - default 32.
   * @param {boolean} [deps.blindMode] - recorded on every `sections` row.
   * @param {(args: {genome:object, previousGenome:object|null, previousCode:string|null, barCount:number}) => Promise<{code:string, source:string}>} deps.renderSectionFn
   *   - the network render call. MAY reject (transport failure) — see `fallbackRenderFn`.
   * @param {(genome:object) => string} deps.fallbackRenderFn - synchronous, never-fails local
   *   template (production: renderFallback from src/audio/fallback.js). The forward-progress
   *   guarantee described above depends on this never throwing.
   * @param {(row: object) => Promise<number>} deps.recordSectionFn - POST /api/sections; the
   *   Phase 3 DB write path. May reject; failures are logged, never fatal to playback.
   * @param {(row: object) => Promise<number>} deps.recordEventFn - POST /api/events. Same failure
   *   contract as recordSectionFn.
   * @param {(code:string, opts:{fromBpm:number, toBpm:number}) => Promise<void>} deps.playPatternFn
   *   - evaluate + start playing `code`, ramping tempo from fromBpm to toBpm. Awaited on the
   *   critical path, so keep it fast and network-free (production: local `evaluate()` + `rampCps`).
   * @param {(callback: () => void) => void} deps.scheduleBoundarySwap - fire `callback` at the
   *   next real, sample-aligned audio boundary (production: runAtNextBarBoundary(repl, callback)).
   * @param {() => number} [deps.now] - wall-clock ms. Default Date.now. Overridden in tests.
   * @param {typeof setTimeout} [deps.setTimeoutFn]
   * @param {typeof clearTimeout} [deps.clearTimeoutFn]
   * @param {(snapshot: object) => void} [deps.onStateChange] - fired after every section begins.
   * @param {(message: string, err?: unknown) => void} [deps.onError] - fired on any recoverable
   *   failure (network, DB write). Never fatal. Default: console.error.
   */
  constructor(deps) {
    this.archive = deps.archive;
    this.random = deps.random ?? Math.random;
    this.barsPerSection = deps.barsPerSection ?? 32;
    this.blindMode = Boolean(deps.blindMode);
    this.renderSectionFn = deps.renderSectionFn;
    this.fallbackRenderFn = deps.fallbackRenderFn;
    this.recordSectionFn = deps.recordSectionFn;
    this.recordEventFn = deps.recordEventFn;
    this.playPatternFn = deps.playPatternFn;
    this.scheduleBoundarySwap = deps.scheduleBoundarySwap;
    // Optional. Omitted or null -> the deterministic arc only, with no planner calls at all.
    this.planArcFn = deps.planArcFn ?? null;
    this._now = deps.now ?? (() => Date.now());
    // MUST be bound to globalThis. In the browser, setTimeout/clearTimeout are
    // WebIDL methods on Window and throw "Illegal invocation" when invoked with
    // any other receiver -- and `this.setTimeoutFn(...)` makes the receiver this
    // SectionLoop instance. In Node they are plain functions with no receiver
    // check, so the unbound form passes the whole test suite and then dies on
    // the first real click in a browser. Same Node-vs-browser blind spot that
    // shipped the `crypto` import in Phase 1; see PLAN.md project invariants.
    this.setTimeoutFn = deps.setTimeoutFn ?? globalThis.setTimeout.bind(globalThis);
    this.clearTimeoutFn = deps.clearTimeoutFn ?? globalThis.clearTimeout.bind(globalThis);
    this.onStateChange = deps.onStateChange ?? null;
    this.onError = deps.onError ?? null;

    this.currentSection = null;
    this._pending = null; // { candidate, resolved: {code, source} | null }
    this._timer = null;
    this._swapInFlight = false;
    this._started = false;
    this._stopped = false;
    this._missedDeadlineStreak = 0;
    this._sectionCounter = 0;
    this._history = { sections: [], events: [] }; // local mirrors, for GA math only (not the DB)
    this.mutationRate = 1.0;
    // The arrangement plan, and the absolute section index its first entry refers to. Seeded
    // with the deterministic arc so a role is available before any planner call resolves.
    this._plan = deterministicArc(PLAN_LENGTH, 0);
    this._planBase = 0;
    this._planInFlight = false;
  }

  /** Begin playback: cold-starts the archive from SEED_GENOMES if it's empty, plays section 1
   * immediately (no boundary to align to — nothing else is playing yet), and kicks off prefetch
   * of section 2. */
  async start() {
    if (this._started) return;
    this._started = true;

    if (this.archive.getMembers().length === 0) {
      for (const seed of SEED_GENOMES) this.archive.addMember(seed, 0);
    }

    const genome = this._pickColdStartGenome();
    const role = this._roleFor(0);
    this._maybeRefreshPlan(0);
    let code, source;
    try {
      const result = await this.renderSectionFn({
        genome,
        previousGenome: null,
        previousCode: null,
        barCount: this.barsPerSection,
        role,
      });
      code = result.code;
      source = result.source;
    } catch (err) {
      this._logError('initial renderSectionFn rejected; using local fallback template', err);
      code = this.fallbackRenderFn(genome);
      source = 'fallback';
    }

    await this.playPatternFn(code, { fromBpm: genome.bpm, toBpm: genome.bpm });
    const startedAt = this._now();
    const sectionIdPromise = this._safeRecordSection({
      genome,
      code,
      source,
      parentA: null,
      parentB: null,
      operator: 'seed',
      startedAt,
      blindMode: this.blindMode,
      role,
    });
    this.currentSection = this._makeSectionState({
      role,
      genome,
      code,
      source,
      operator: 'seed',
      parentA: null,
      parentB: null,
      startedAt,
      sectionIdPromise,
    });
    this._emitState();
    this._prefetchNext();
  }

  /** Repeatable upvote: a scalar falls out of tapping. */
  upvote() {
    if (!this.currentSection) return;
    this.currentSection.hadInput = true;
    const offsetMs = this._now() - this.currentSection.startedAt;
    this._recordAndTrackEvent(this.currentSection, 'upvote', offsetMs);
  }

  /** Strong negative; advances at the very next available boundary rather than waiting out the
   * rest of the current section. */
  skip() {
    if (!this.currentSection) return;
    this.currentSection.hadInput = true;
    const offsetMs = this._now() - this.currentSection.startedAt;
    this._recordAndTrackEvent(this.currentSection, 'skip', offsetMs);
    this._scheduleCheck(0);
  }

  stop() {
    this._stopped = true;
    if (this._timer) {
      this.clearTimeoutFn(this._timer);
      this._timer = null;
    }
  }

  /** Read-only introspection for the UI and for tests. */
  getSnapshot() {
    return {
      genome: this.currentSection?.genome ?? null,
      source: this.currentSection?.source ?? null,
      operator: this.currentSection?.operator ?? null,
      startedAt: this.currentSection?.startedAt ?? null,
      missedDeadlineStreak: this._missedDeadlineStreak,
      archiveSize: this.archive.getMembers().length,
      mutationRate: this.mutationRate,
      historySectionCount: this._history.sections.length,
    };
  }

  // ---- internals ----

  _pickColdStartGenome() {
    const idx = Math.min(Math.floor(this.random() * SEED_GENOMES.length), SEED_GENOMES.length - 1);
    return SEED_GENOMES[idx];
  }

  _msPerBar(bpm) {
    return 240000 / bpm; // 1 cycle = 1 bar = 4 beats; cps = bpm/240 (src/patterns.js convention)
  }

  _makeSectionState({ genome, code, source, operator, parentA, parentB, startedAt, sectionIdPromise, role = null }) {
    this._sectionCounter += 1;
    return {
      localId: this._sectionCounter,
      role,
      genome,
      code,
      source,
      operator,
      parentA,
      parentB,
      startedAt,
      sectionIdPromise,
      localEvents: [],
      hadInput: false,
    };
  }

  _chooseCandidate(mutationRate, marginals) {
    const r = this.random();
    if (r < RANDOM_RATE) {
      const genome = this.archive.randomGenome(this.random);
      return { genome, operator: 'random', parentA: null, parentB: null };
    }
    if (r < CROSSOVER_RATE) {
      const parentA = this.archive.selectParent(this.random);
      const parentB = this.archive.selectParent(this.random);
      const genome = crossover(parentA, parentB, this.random, BLX_ALPHA);
      return { genome, operator: 'crossover', parentA: hashGenome(parentA), parentB: hashGenome(parentB) };
    }
    const parent = this.archive.selectParent(this.random);
    const gaussian = makeGaussianSampler(this.random);
    const genome = mutate(parent, this.random, gaussian, mutationRate, marginals);
    return { genome, operator: 'mutate', parentA: hashGenome(parent), parentB: null };
  }

  /** The arrangement role for absolute section index `n`. Never undefined. */
  _roleFor(n) {
    const offset = n - this._planBase;
    if (offset >= 0 && offset < this._plan.length) return this._plan[offset];
    return roleAt(this._plan, n);
  }

  /**
   * Fetch the next block of plan if section `n` is close to running off the end of the current
   * one. Fire-and-forget by design — the deterministic arc already covers `n`, so this only ever
   * upgrades the shape, and a failure is invisible.
   */
  _maybeRefreshPlan(n) {
    if (!this.planArcFn || this._planInFlight) return;
    const remaining = this._planBase + this._plan.length - n;
    if (remaining > PLAN_REFRESH_LEAD) return;

    const startIndex = this._planBase + this._plan.length;
    this._planInFlight = true;
    Promise.resolve(
      this.planArcFn({ length: PLAN_LENGTH, startIndex, recent: this._recentForPlanner() }),
    )
      .then((result) => {
        const plan = Array.isArray(result?.plan) ? result.plan : null;
        // Only adopt it if nothing moved underneath us while the call was in flight.
        if (plan?.length && startIndex === this._planBase + this._plan.length) {
          this._plan = plan;
          this._planBase = startIndex;
        }
      })
      .catch((err) => this._logError('planArcFn rejected; keeping the deterministic arc', err))
      .finally(() => {
        this._planInFlight = false;
      });
  }

  /** Recent sections with the role they were rendered under and the fitness they earned. */
  _recentForPlanner() {
    const recent = this._history.sections.slice(-PLAN_LENGTH);
    return recent.map((row) => {
      const events = this._history.events.filter((e) => e.section_id === row.id);
      let genome = null;
      try {
        genome = JSON.parse(row.genome_json);
      } catch {
        genome = null;
      }
      return { role: row.role ?? null, genome, fitness: sectionFitness(events) };
    });
  }

  _computeMarginals() {
    if (this._history.sections.length === 0) return null;
    return geneMarginals(this._history.events, this._history.sections);
  }

  _recentWindowEvents() {
    const recentIds = new Set(this._history.sections.slice(-MARGINALS_WINDOW_SECTIONS).map((s) => s.id));
    return this._history.events.filter((e) => recentIds.has(e.section_id));
  }

  _prefetchNext() {
    const marginals = this._computeMarginals();
    const candidate = this._chooseCandidate(this.mutationRate, marginals);
    const prevGenome = this.currentSection.genome;
    const prevCode = this.currentSection.code;
    const nextIndex = this._sectionCounter;
    const role = this._roleFor(nextIndex);
    this._maybeRefreshPlan(nextIndex);

    const pendingRecord = { candidate, role, resolved: null };
    this.renderSectionFn({
      genome: candidate.genome,
      previousGenome: prevGenome,
      previousCode: prevCode,
      barCount: this.barsPerSection,
      role,
    })
      .then((result) => {
        pendingRecord.resolved = { code: result.code, source: result.source, usage: result.usage, role };
      })
      .catch((err) => {
        this._logError('renderSectionFn rejected during prefetch; using local fallback template', err);
        pendingRecord.resolved = {
          code: this.fallbackRenderFn(candidate.genome),
          source: 'fallback',
          usage: null,
          role,
        };
      });
    this._pending = pendingRecord;

    const msPerBar = this._msPerBar(this.currentSection.genome.bpm);
    this._scheduleCheck(this.barsPerSection * msPerBar);
  }

  _scheduleCheck(delayMs) {
    if (this._stopped) return;
    if (this._timer) this.clearTimeoutFn(this._timer);
    this._timer = this.setTimeoutFn(() => {
      this._timer = null;
      this._attemptSwap();
    }, Math.max(0, delayMs));
  }

  _attemptSwap() {
    if (this._stopped || this._swapInFlight) return;
    const outcome = this._pending?.resolved;
    if (outcome) {
      this._missedDeadlineStreak = 0;
      this._swapInFlight = true;
      const candidate = this._pending.candidate;
      this.scheduleBoundarySwap(() => {
        this._performSwap(candidate, outcome)
          .catch((err) => this._logError('swap failed', err))
          .finally(() => {
            this._swapInFlight = false;
          });
      });
    } else {
      // Not ready yet (still in flight). PLAN.md #4: never a gap — the current pattern is
      // already looping on its own, so there is nothing to do except check again next bar.
      this._missedDeadlineStreak += 1;
      const msPerBar = this._msPerBar(this.currentSection.genome.bpm);
      this._scheduleCheck(msPerBar);
    }
  }

  async _performSwap(candidate, outcome) {
    if (this._stopped) return;
    const prevSection = this.currentSection;
    const fromBpm = prevSection.genome.bpm;
    const toBpm = candidate.genome.bpm;

    // Critical path: local evaluation + tempo ramp only, no network, awaited so the caller
    // (scheduleBoundarySwap's callback, firing at the real audio boundary) knows it landed.
    await this.playPatternFn(outcome.code, { fromBpm, toBpm });

    const startedAt = this._now();
    const sectionIdPromise = this._safeRecordSection({
      genome: candidate.genome,
      code: outcome.code,
      source: outcome.source,
      parentA: candidate.parentA,
      parentB: candidate.parentB,
      operator: candidate.operator,
      startedAt,
      blindMode: this.blindMode,
      usage: outcome.usage,
      role: outcome.role ?? null,
    });
    this.currentSection = this._makeSectionState({
      role: outcome.role ?? null,
      genome: candidate.genome,
      code: outcome.code,
      source: outcome.source,
      operator: candidate.operator,
      parentA: candidate.parentA,
      parentB: candidate.parentB,
      startedAt,
      sectionIdPromise,
    });
    this._pending = null;

    // Non-blocking bookkeeping for the section that just ended — never awaited before the
    // critical path above.
    this._finalizePrevious(prevSection, startedAt);
    this._emitState();
    this._prefetchNext();
  }

  _finalizePrevious(prevSection, endedAt) {
    if (!prevSection.hadInput) {
      const offsetMs = endedAt - prevSection.startedAt;
      this._recordAndTrackEvent(prevSection, 'completed', offsetMs);
    }
    const fitness = sectionFitness(prevSection.localEvents);
    this.archive.addMember(prevSection.genome, fitness);
    this._pushHistory(prevSection);
    this.mutationRate = adaptiveMutationRate(this._recentWindowEvents());
  }

  _pushHistory(section) {
    this._history.sections.push({
      id: section.localId,
      genome_hash: hashGenome(section.genome),
      genome_json: JSON.stringify(section.genome),
      role: section.role ?? null,
    });
    for (const e of section.localEvents) {
      this._history.events.push({ section_id: section.localId, type: e.type });
    }
  }

  _recordAndTrackEvent(section, type, offsetMs) {
    section.localEvents.push({ type, offset_ms: offsetMs });
    section.sectionIdPromise
      .then((id) => {
        if (id == null) return undefined;
        return this.recordEventFn({ sectionId: id, type, offsetMs });
      })
      .catch((err) => this._logError(`recordEventFn(${type}) failed`, err));
  }

  /** Never rejects: recordSectionFn failures degrade to a null id (events for that section are
   * then silently dropped from the DB, but never crash playback — see _recordAndTrackEvent). */
  _safeRecordSection(row) {
    return Promise.resolve()
      .then(() => this.recordSectionFn(row))
      .catch((err) => {
        this._logError('recordSectionFn failed', err);
        return null;
      });
  }

  _emitState() {
    try {
      this.onStateChange?.(this.getSnapshot());
    } catch (err) {
      this._logError('onStateChange threw', err);
    }
  }

  _logError(message, err) {
    if (this.onError) {
      try {
        this.onError(message, err);
        return;
      } catch {
        // fall through to console.error
      }
    }
    console.error(`[sectionLoop] ${message}`, err);
  }
}

// Phase 3 acceptance criteria (PLAN.md §6):
//   - Simulated 2-hour run with a mocked LLM: zero gaps, zero unhandled rejections.
//   - With the LLM mocked to exceed the deadline, the current section repeats rather than
//     glitching.
//   - Skip mid-section immediately advances and logs `skip` with correct `offset_ms`.
//
// This file tests src/sectionLoop.js in complete isolation from Strudel/DOM/network — every
// side effect (renderSectionFn, recordSectionFn, recordEventFn, playPatternFn,
// scheduleBoundarySwap) is a plain injected function, so a "2-hour run" is actually a handful of
// milliseconds of real wall-clock test time under Vitest's fake timers. This is also why it can
// assert zero gaps / zero unhandled rejections directly, deterministically, and fast — an
// automated, non-auditory proxy for the un-listenable "does it actually sound continuous"
// question, which is Bruce's (🎧) to judge separately by ear.
//
// Timer-advance pattern used throughout: under `vi.useFakeTimers()`, `loop.start()`'s internal
// `await renderSectionFn(...)` is a real pending Promise wrapping a fake setTimeout, so it will
// never settle unless fake time is advanced WHILE the returned promise is still pending. The
// `startLoop` helper below kicks off `loop.start()` WITHOUT awaiting it immediately, advances
// fake time past that test's first-render delay, and only then awaits the (by-then-settled)
// promise. `renderDelayMs` is a function of the 1-based call count, so a test can give section
// 1's own render a short delay while making later (prefetch) renders slow/rejecting.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SectionLoop } from '../src/sectionLoop.js';
import { Archive } from '../src/genome/archive.js';
import { SEED_GENOMES } from '../src/genome/seeds.js';

class SeededRandom {
  constructor(seed = 1) {
    this.seed = seed;
  }
  next() {
    this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff;
    return this.seed / 0x7fffffff;
  }
}

const GOOD_CODE = 'stack(s("bd*4"), s("~ cp ~ cp"))';

/** A fresh, wired-but-instrumented loop + spies, so each test starts from a clean slate. */
function buildLoop({
  random = (() => {
    const rng = new SeededRandom(7);
    return () => rng.next();
  })(),
  renderDelayMs = () => 100,
  renderShouldReject = () => false,
  barsPerSection = 32,
} = {}) {
  const calls = {
    playPattern: [], // { code, fromBpm, toBpm, at }
    recordSection: [], // the row passed in
    recordEvent: [], // the row passed in
    renderRequests: 0,
  };
  let sectionIdCounter = 0;

  const renderSectionFn = () => {
    calls.renderRequests += 1;
    const n = calls.renderRequests;
    const delay = renderDelayMs(n);
    const shouldReject = renderShouldReject(n);
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        if (shouldReject) reject(new Error('simulated transport failure'));
        else resolve({ code: GOOD_CODE, source: 'llm' });
      }, delay);
    });
  };

  const fallbackRenderFn = () => GOOD_CODE;

  const recordSectionFn = (row) => {
    calls.recordSection.push(row);
    sectionIdCounter += 1;
    return Promise.resolve(sectionIdCounter);
  };

  const recordEventFn = (row) => {
    calls.recordEvent.push(row);
    return Promise.resolve(calls.recordEvent.length);
  };

  const playPatternFn = (code, { fromBpm, toBpm }) => {
    calls.playPattern.push({ code, fromBpm, toBpm, at: Date.now() });
    return Promise.resolve();
  };

  // Simulate "aligning to the next real audio boundary" with a small fixed delay, same order of
  // magnitude as runAtNextBarBoundary would produce for realistic bpm.
  const scheduleBoundarySwap = (cb) => {
    setTimeout(cb, 50);
  };

  const archive = new Archive(12);
  const loop = new SectionLoop({
    archive,
    random,
    barsPerSection,
    renderSectionFn,
    fallbackRenderFn,
    recordSectionFn,
    recordEventFn,
    playPatternFn,
    scheduleBoundarySwap,
    onError: () => {}, // silence expected-failure logging in tests that inject rejections
  });

  return { loop, calls };
}

/**
 * Kick off loop.start() and drive fake time forward until its internal render call settles.
 * `firstDelayMs` must be >= that test's renderDelayMs(1) (extra slack is fine and harmless).
 */
async function startLoop(loop, firstDelayMs = 200) {
  const p = loop.start();
  await vi.advanceTimersByTimeAsync(firstDelayMs);
  await p;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SectionLoop: cold start', () => {
  it('section 1 is a hand-authored seed genome, operator "seed", no parents', async () => {
    const { loop, calls } = buildLoop();
    await startLoop(loop);

    expect(calls.playPattern).toHaveLength(1);
    expect(calls.recordSection).toHaveLength(1);
    const row = calls.recordSection[0];
    expect(row.operator).toBe('seed');
    expect(row.parentA).toBeNull();
    expect(row.parentB).toBeNull();
    expect(SEED_GENOMES).toContainEqual(row.genome);
  });

  it('seeds the archive with all SEED_GENOMES before generating anything', async () => {
    const { loop } = buildLoop();
    await startLoop(loop);
    expect(loop.archive.getMembers().length).toBeGreaterThanOrEqual(SEED_GENOMES.length);
  });
});

describe('SectionLoop: deadline handling — repeat, never a gap', () => {
  it('a next-section render that exceeds the deadline does not swap; once ready, it swaps', async () => {
    // Section 1 (the "n===1" call) renders fast so start() itself resolves quickly. The
    // PREFETCH for section 2 (call 2) is deliberately slower than any seed bpm's nominal
    // section length (max ~52966ms at bpm 145), so the first boundary check must find "not
    // ready" and repeat rather than swap.
    const { loop, calls } = buildLoop({
      renderDelayMs: (n) => (n === 1 ? 100 : 70000),
    });
    await startLoop(loop, 200);
    expect(calls.playPattern).toHaveLength(1);

    const bpm = calls.recordSection[0].genome.bpm;
    const nominalBoundaryMs = 32 * (240000 / bpm);

    // Advance to just past the nominal boundary. The prefetch is still in flight (70s > any
    // seed's nominal boundary), so no swap should have happened yet.
    await vi.advanceTimersByTimeAsync(nominalBoundaryMs + 10);
    expect(calls.playPattern).toHaveLength(1); // still section 1 — repeated, not glitched
    expect(loop.getSnapshot().missedDeadlineStreak).toBeGreaterThan(0);

    // Advance until well after the slow prefetch resolves (70s from when IT started, i.e. from
    // t=0). Once it resolves, the loop rechecks every bar and swaps at the next opportunity.
    await vi.advanceTimersByTimeAsync(70000);
    expect(calls.playPattern.length).toBeGreaterThanOrEqual(2);
    expect(calls.playPattern[1].code).toBe(GOOD_CODE);
  });

  it('an outright render rejection is replaced by the local fallback template, never stalls forever', async () => {
    const { loop, calls } = buildLoop({
      renderDelayMs: () => 10,
      renderShouldReject: (n) => n === 2,
    });
    await startLoop(loop, 100);
    const bpm = calls.recordSection[0].genome.bpm;
    await vi.advanceTimersByTimeAsync(32 * (240000 / bpm) + 200);
    expect(calls.playPattern.length).toBeGreaterThanOrEqual(2);
    expect(calls.recordSection[1].source).toBe('fallback');
  });
});

describe('SectionLoop: skip', () => {
  it('logs a skip event with the correct offset_ms and advances at the next opportunity', async () => {
    const { loop, calls } = buildLoop({ renderDelayMs: () => 50 });
    await startLoop(loop, 50);

    await vi.advanceTimersByTimeAsync(5000);
    loop.skip();

    expect(calls.recordEvent).toHaveLength(0); // event write is async; id resolves next tick
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.recordEvent).toHaveLength(1);
    expect(calls.recordEvent[0].type).toBe('skip');
    expect(calls.recordEvent[0].offsetMs).toBe(5000);

    // The prefetch (50ms delay, started at t=0) already resolved well before the skip at
    // t=5000, so the very next boundary check (delay 0 from skip + 50ms boundary alignment)
    // should swap.
    await vi.advanceTimersByTimeAsync(200);
    expect(calls.playPattern).toHaveLength(2);
  });

  it('does not also record a "completed" event for a skipped section', async () => {
    const { loop, calls } = buildLoop({ renderDelayMs: () => 50 });
    await startLoop(loop, 100);
    await vi.advanceTimersByTimeAsync(1000);
    loop.skip();
    await vi.advanceTimersByTimeAsync(500);
    const types = calls.recordEvent.map((e) => e.type);
    expect(types).toEqual(['skip']);
  });
});

describe('SectionLoop: completion with no input', () => {
  it('records a "completed" event when a section plays through untouched', async () => {
    const { loop, calls } = buildLoop({ renderDelayMs: () => 100 });
    await startLoop(loop, 200);
    const bpm = calls.recordSection[0].genome.bpm;
    await vi.advanceTimersByTimeAsync(32 * (240000 / bpm) + 200);
    expect(calls.playPattern.length).toBeGreaterThanOrEqual(2);
    const completedEvents = calls.recordEvent.filter((e) => e.type === 'completed');
    expect(completedEvents.length).toBeGreaterThanOrEqual(1);
  });

  it('upvote is repeatable within a section', async () => {
    const { loop, calls } = buildLoop({ renderDelayMs: (n) => (n === 1 ? 100 : 100000) });
    await startLoop(loop, 200);
    loop.upvote();
    loop.upvote();
    loop.upvote();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.recordEvent.filter((e) => e.type === 'upvote')).toHaveLength(3);
  });
});

describe('SectionLoop: 2-hour simulated run (mocked LLM)', () => {
  it('zero unhandled rejections, zero stalls, one sections row per played section', async () => {
    const rejections = [];
    const onUnhandledRejection = (reason) => rejections.push(reason);
    process.on('unhandledRejection', onUnhandledRejection);

    // Deterministic pseudo-random latency profile: mostly fast, occasionally exceeds any
    // plausible deadline (forcing the repeat path), occasionally rejects outright (forcing the
    // local-fallback path). Never depends on Math.random, so this is fully reproducible.
    const renderDelayMs = (n) => {
      if (n % 13 === 0) return 90000; // slower than any section's nominal boundary
      if (n % 5 === 0) return 8000;
      return 300;
    };
    const renderShouldReject = (n) => n % 17 === 0;

    const rng = new SeededRandom(99);
    const { loop, calls } = buildLoop({
      random: () => rng.next(),
      renderDelayMs,
      renderShouldReject,
    });

    const startPromise = loop.start();
    const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
    await vi.advanceTimersByTimeAsync(TWO_HOURS_MS);
    await startPromise;

    process.off('unhandledRejection', onUnhandledRejection);

    expect(rejections).toEqual([]);
    // ~50-65s nominal section length at seed bpms (120-150) means ~110-140 sections in 2 hours
    // even with zero repeats; occasional repeats only reduce this. A generous floor rules out
    // "the loop silently stalled after section 1" without being flaky about exact scheduling.
    expect(calls.playPattern.length).toBeGreaterThan(30);
    // Every played section (every playPatternFn call) has exactly one corresponding
    // recordSectionFn call — no orphans, no duplicates.
    expect(calls.recordSection.length).toBe(calls.playPattern.length);
    // The loop is still alive and scheduled to keep going (not stopped, not wedged).
    expect(loop._stopped).toBe(false);
    expect(loop._timer !== null || loop._swapInFlight).toBe(true);
  }, 20000);
});

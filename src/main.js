// Phase 4: bootstrap + the real section loop with UI (archive, marginals, cost meter, blind mode).
// Wiring: src/sectionLoop.js (pure orchestration logic, deadline handling, GA candidate
// selection) is given real implementations of every injected side effect:
//   - renderSectionFn  -> src/api.js's renderSection (POST /api/render), with a local fallback
//                          template on outright transport failure (see below).
//   - recordSectionFn / recordEventFn -> src/api.js (POST /api/sections, POST /api/events) — the
//                          Phase 3 DB write path (now with usage tracking for cost meter).
//   - playPatternFn    -> evaluate the (already-validated) code into the live Strudel repl and
//                          ramp bpm (src/audioEngine.js), exactly the mechanism Phase 0 proved.
//   - scheduleBoundarySwap -> runAtNextBarBoundary(repl, cb) — the sample-aligned swap.

import { getRepl, runAtNextBarBoundary, rampCps, bpmToCps } from './audioEngine.js';
import { withSectionPhase } from './audio/arrange.js';
import {
  renderSection as apiRenderSection,
  recordSection as apiRecordSection,
  recordEvent as apiRecordEvent,
  planArc as apiPlanArc,
  getState,
} from './api.js';
import { deterministicArc } from './arrangement/plan.js';
import { renderFallback } from './audio/fallback.js';
import { SectionLoop } from './sectionLoop.js';
import { Archive } from './genome/archive.js';
import { renderNowPlaying } from './ui/nowPlaying.js';
import { renderArchive } from './ui/archive.js';
import { renderMarginals } from './ui/marginals.js';
import { renderCost } from './ui/cost.js';

const startBtn = document.getElementById('startBtn');
const upvoteBtn = document.getElementById('upvoteBtn');
const skipBtn = document.getElementById('skipBtn');
const stopBtn = document.getElementById('stopBtn');
const blindModeToggle = document.getElementById('blindModeToggle');
const statusEl = document.getElementById('status');
const nowPlayingEl = document.getElementById('nowPlaying');
const costEl = document.getElementById('costMeter');
const archiveEl = document.getElementById('archive');
const marginalsEl = document.getElementById('marginals');

let blindMode = false;
let persistedState = null; // Loaded from GET /api/state

function log(msg) {
  const timestamp = new Date().toISOString().slice(11, 23);
  const line = `[${timestamp}] ${msg}`;
  console.log(line);
  statusEl.textContent += `\n${line}`;
  statusEl.scrollTop = statusEl.scrollHeight;
}

function updateDisplay(snapshot) {
  nowPlayingEl.textContent = renderNowPlaying(snapshot, blindMode);
  if (persistedState) {
    costEl.innerHTML = renderCost(persistedState.totalEstimatedCostUsd, persistedState.sectionCount);
    archiveEl.innerHTML = renderArchive(persistedState.archive, blindMode);
    marginalsEl.innerHTML = renderMarginals(persistedState.marginals, blindMode);
  }
}

let repl;
let loop;

// The bpm ramp duration is fixed regardless of delta size — a reasonable Phase 3 default
// (matches the "realistic delta" preset Bruce judged acceptable in Phase 0); retuning this is
// Phase 5's job, not this phase's.
const RAMP_MS = 2000;

async function playPatternFn(code, { fromBpm, toBpm }) {
  // Align the pattern's own cycle 0 with the cycle this section actually starts at. Strudel
  // indexes `<...>` alternations and cycle-varying signals by ABSOLUTE cycle, so without this a
  // section's 4-chord progression opens on whichever chord `startCycle % 4` lands on, and the
  // melody's arrangement envelope starts partway through itself. This runs at the bar boundary,
  // so the scheduler's current cycle IS the section start. Playback-only: the stored/memoised
  // code stays section-relative. See src/audio/arrange.js.
  const startCycle = Math.round(repl.scheduler?.now?.() ?? 0);
  await repl.evaluate(withSectionPhase(code, startCycle));
  if (fromBpm === toBpm) {
    repl.setCps(bpmToCps(toBpm));
  } else {
    await rampCps(repl, bpmToCps(fromBpm), bpmToCps(toBpm), RAMP_MS, { log });
  }
}

function scheduleBoundarySwap(callback) {
  runAtNextBarBoundary(repl, () => callback(), log);
}

/**
 * PLAN.md's retry ladder (server/anthropic.js) already guarantees POST /api/render resolves to
 * *something* playable (llm / cache / fallback) on any model or validation failure. This wrapper
 * covers the one failure class the server can't: the request itself never arriving (server not
 * running, network down). In that case, fall back to the same local skeletal template the server
 * would have used as its own last resort — sectionLoop.js's deadline/repeat logic also has this
 * as a backstop, but resolving it here immediately (rather than waiting out a repeat) keeps
 * things responsive when the server is simply not up.
 */
async function renderSectionFn(args) {
  try {
    return await apiRenderSection(args);
  } catch (err) {
    log(`[warn] render request failed (${err?.message ?? err}); using local fallback template`);
    return { code: renderFallback(args.genome), source: 'fallback' };
  }
}

/**
 * Ask the server for the next stretch of arrangement arc. Mirrors renderSectionFn's discipline:
 * a failure here is never fatal, because the loop already holds the deterministic arc and only
 * adopts what this returns if it arrives. Never awaited on the critical path.
 */
async function planArcFn({ length, startIndex, recent }) {
  try {
    return await apiPlanArc({ length, startIndex, recent });
  } catch (err) {
    log(`[warn] plan request failed (${err?.message ?? err}); keeping the deterministic arc`);
    return { plan: deterministicArc(length, startIndex), source: 'default' };
  }
}

async function checkServerReachable() {
  try {
    const res = await fetch('/api/health');
    if (!res.ok) throw new Error(`status ${res.status}`);
    const body = await res.json();
    log(`server reachable: model=${body.model} sampleCount=${body.sampleCount}`);
  } catch (err) {
    log(`[warn] could not reach the render server at /api/health (${err?.message ?? err}). ` +
      'Is `npm run server` running in another terminal? Playback will still start, using local ' +
      'fallback templates until it is.');
  }
}

startBtn.addEventListener('click', async () => {
  startBtn.disabled = true;
  try {
    log('starting...');
    await checkServerReachable();

    // Load persisted archive and state from DB (Phase 4 persistence).
    try {
      log('loading archive from database...');
      persistedState = await getState();
      log(`loaded: ${persistedState.sectionCount} section${persistedState.sectionCount !== 1 ? 's' : ''}, archive size ${persistedState.archive.length}`);
    } catch (err) {
      log(`[warn] could not load state (${err?.message ?? err}). Starting with empty archive.`);
      persistedState = { archive: [], marginals: {}, totalEstimatedCostUsd: 0, sectionCount: 0 };
    }

    repl = await getRepl(log);

    const archive = new Archive(12);
    // Seed the archive from persisted state (Phase 4 persistence).
    for (const item of persistedState.archive) {
      archive.addMember(item.genome, item.fitness);
    }

    loop = new SectionLoop({
      archive,
      blindMode,
      renderSectionFn,
      planArcFn,
      fallbackRenderFn: renderFallback,
      recordSectionFn: apiRecordSection,
      recordEventFn: apiRecordEvent,
      playPatternFn,
      scheduleBoundarySwap,
      onStateChange: updateDisplay,
      onError: (msg, err) => log(`[error] ${msg}: ${err?.message ?? err}`),
    });

    log('rendering section 1 (this can take a couple seconds)...');
    await loop.start();
    log('playing. section 2 is prefetching in the background.');

    upvoteBtn.disabled = false;
    skipBtn.disabled = false;
    stopBtn.disabled = false;
  } catch (err) {
    log(`START FAILED: ${err?.stack || err}`);
    startBtn.disabled = false;
  }
});

upvoteBtn.addEventListener('click', () => {
  loop?.upvote();
  log('upvote');
});

skipBtn.addEventListener('click', () => {
  loop?.skip();
  log('skip');
});

stopBtn.addEventListener('click', () => {
  loop?.stop();
  repl?.stop();
  log('stopped.');
  startBtn.disabled = false;
  upvoteBtn.disabled = true;
  skipBtn.disabled = true;
  stopBtn.disabled = true;
});

blindModeToggle.addEventListener('change', (e) => {
  blindMode = e.target.checked;
  log(`blind mode ${blindMode ? 'ON' : 'OFF'}`);
  // Re-render the current display with new blind mode state.
  if (loop) {
    updateDisplay(loop.getSnapshot());
  }
});

// Keyboard bindings: up-arrow to upvote (repeatable), right-arrow to skip. Ignored while
// nothing is playing yet, or while typing wouldn't make sense (no text inputs on this page, but
// guard against modifier keys triggering by accident anyway).
window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    loop?.upvote();
    log('upvote (key)');
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    loop?.skip();
    log('skip (key)');
  }
});

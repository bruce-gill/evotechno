// Phase 0 spike UI. Deliberately tiny: two buttons and a log. This is what
// Bruce runs with `npm run dev` to judge questions (1) and (2) by ear.

import { getRepl, runAtNextBarBoundary, rampCps, bpmToCps, diagnoseSounds } from './audioEngine.js';
import { PATTERN_A, PATTERN_B } from './patterns.js';

const statusEl = document.getElementById('status');
const startBtn = document.getElementById('startBtn');
const swapBtn = document.getElementById('swapBtn');
const stopBtn = document.getElementById('stopBtn');

document.getElementById('patternACode').textContent = PATTERN_A.code;
document.getElementById('patternBCode').textContent = PATTERN_B.code;

function log(msg) {
  const timestamp = new Date().toISOString().slice(11, 23);
  const line = `[${timestamp}] ${msg}`;
  console.log(line);
  statusEl.textContent += `\n${line}`;
  statusEl.scrollTop = statusEl.scrollHeight;
}

let repl;

startBtn.addEventListener('click', async () => {
  startBtn.disabled = true;
  try {
    log('starting...');
    repl = await getRepl(log);
    await diagnoseSounds(log, [PATTERN_A, PATTERN_B]);
    const cpsA = bpmToCps(PATTERN_A.bpm);
    log(`evaluating pattern A at ${PATTERN_A.bpm}bpm (cps=${cpsA.toFixed(4)})`);
    await repl.evaluate(PATTERN_A.code);
    repl.setCps(cpsA);
    log('pattern A is playing. Listen for a bit, then click "swap to B".');
    swapBtn.disabled = false;
    stopBtn.disabled = false;
    for (const b of document.querySelectorAll('button.preset')) b.disabled = false;
  } catch (err) {
    log(`START FAILED: ${err?.stack || err}`);
    startBtn.disabled = false;
  }
});

// The swap is now parameterised so Q2 can be judged at a REALISTIC bpm delta.
// The original preset (120 -> 145 over 4s) is +21% tempo, roughly 6x larger
// than anything the GA can produce -- PLAN.md #11 caps bpm mutation at +/-1-4.
// It was chosen to make the *pattern* swap unmistakable for Q1, which it did;
// it is a bad test for Q2. `rampMs = 0` applies the tempo as a single step, to
// answer the question underneath Q2: at a realistic delta, is a ramp even needed?
let currentBpm = PATTERN_A.bpm;
let onB = false;

function doSwap({ targetBpm, rampMs, alsoSwapPattern }) {
  const fromCps = bpmToCps(currentBpm);
  const toCps = bpmToCps(targetBpm);
  log(
    `swap queued: bpm ${currentBpm} -> ${targetBpm} (delta ${targetBpm - currentBpm}), ` +
      `ramp ${rampMs}ms${rampMs === 0 ? ' (single step)' : ''}, ` +
      `${alsoSwapPattern ? `pattern -> ${onB ? 'A' : 'B'}` : 'pattern unchanged'}`,
  );
  log('LISTEN NOW: gap/click at the swap (Q1), tempo glide vs jump vs rush (Q2).');

  runAtNextBarBoundary(
    repl,
    async (actualCycle, targetCycle) => {
      const drift = actualCycle - targetCycle;
      log(
        `SWAP FIRING at cycle ${actualCycle.toFixed(4)} (target ${targetCycle}, ` +
          `drift ${(drift * 1000).toFixed(1)}m-cycles)`,
      );
      if (alsoSwapPattern) {
        const next = onB ? PATTERN_A : PATTERN_B;
        await repl.evaluate(next.code);
        onB = !onB;
      }
      if (rampMs === 0) {
        repl.setCps(toCps);
        log(`tempo stepped straight to ${targetBpm}bpm.`);
      } else {
        await rampCps(repl, fromCps, toCps, rampMs, { log });
      }
      currentBpm = targetBpm;
      log(`done. now at ${currentBpm}bpm on pattern ${onB ? 'B' : 'A'}.`);
    },
    log,
  );
}

swapBtn.addEventListener('click', () => {
  doSwap({
    targetBpm: Number(document.getElementById('targetBpm').value),
    rampMs: Number(document.getElementById('rampMs').value),
    alsoSwapPattern: document.getElementById('alsoSwapPattern').checked,
  });
});

for (const btn of document.querySelectorAll('button.preset')) {
  btn.addEventListener('click', () => {
    document.getElementById('targetBpm').value = btn.dataset.bpm;
    document.getElementById('rampMs').value = btn.dataset.ramp;
    document.getElementById('alsoSwapPattern').checked = btn.dataset.swap === '1';
    doSwap({
      targetBpm: Number(btn.dataset.bpm),
      rampMs: Number(btn.dataset.ramp),
      alsoSwapPattern: btn.dataset.swap === '1',
    });
  });
}

stopBtn.addEventListener('click', () => {
  repl?.stop();
  log('stopped.');
  startBtn.disabled = false;
  swapBtn.disabled = true;
  stopBtn.disabled = true;
  for (const b of document.querySelectorAll('button.preset')) b.disabled = true;
  currentBpm = PATTERN_A.bpm;
  onB = false;
});

// The arrangement plan seen from the loop: roles must reach the renderer and the sections table,
// and a planner that is absent, slow, or broken must be completely invisible.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SectionLoop } from '../src/sectionLoop.js';
import { Archive } from '../src/genome/archive.js';
import { DEFAULT_ARC, ROLE_NAMES } from '../src/arrangement/plan.js';

const GOOD_CODE = 'stack(s("bd*4"))';

function makeLoop({ planArcFn } = {}) {
  const calls = { renderRequests: [], recordSection: [] };
  let sectionIdCounter = 0;

  const loop = new SectionLoop({
    archive: new Archive(12),
    random: () => 0.5,
    barsPerSection: 32,
    renderSectionFn: (args) => {
      calls.renderRequests.push(args);
      return Promise.resolve({ code: GOOD_CODE, source: 'llm' });
    },
    fallbackRenderFn: () => GOOD_CODE,
    recordSectionFn: (row) => {
      calls.recordSection.push(row);
      sectionIdCounter += 1;
      return Promise.resolve(sectionIdCounter);
    },
    recordEventFn: () => Promise.resolve(1),
    playPatternFn: () => Promise.resolve(),
    scheduleBoundarySwap: (cb) => setTimeout(cb, 50),
    planArcFn,
    onError: () => {},
  });
  return { loop, calls };
}

async function runSections(loop, n) {
  const p = loop.start();
  await vi.advanceTimersByTimeAsync(200);
  await p;
  // 32 bars at the seed bpm, plus swap slack, per section.
  for (let i = 0; i < n; i++) await vi.advanceTimersByTimeAsync(32 * (240000 / 130) + 500);
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

describe('roles reach the renderer and the sections table', () => {
  it('renders section 0 under the arc\'s first role and records it', async () => {
    const { loop, calls } = makeLoop();
    await runSections(loop, 0);
    loop.stop?.();

    expect(calls.renderRequests[0].role).toBe(DEFAULT_ARC[0]);
    expect(calls.recordSection[0].role).toBe(DEFAULT_ARC[0]);
  });

  it('walks the arc across successive sections', async () => {
    const { loop, calls } = makeLoop();
    await runSections(loop, 3);
    loop.stop?.();

    const roles = calls.renderRequests.map((r) => r.role);
    expect(roles.length).toBeGreaterThanOrEqual(3);
    expect(roles.slice(0, 3)).toEqual(DEFAULT_ARC.slice(0, 3));
    for (const role of roles) expect(ROLE_NAMES).toContain(role);
  });
});

describe('the planner is never on the critical path', () => {
  it('runs perfectly well with no planner at all', async () => {
    const { loop, calls } = makeLoop({ planArcFn: undefined });
    await runSections(loop, 2);
    loop.stop?.();
    expect(calls.renderRequests.length).toBeGreaterThanOrEqual(2);
    for (const r of calls.renderRequests) expect(ROLE_NAMES).toContain(r.role);
  });

  it('a rejecting planner changes nothing — every section still gets a valid role', async () => {
    // Far enough in that the refresh actually fires: it triggers only when the current plan is
    // within PLAN_REFRESH_LEAD of running out, not every section.
    const planArcFn = vi.fn(() => Promise.reject(new Error('502 bad gateway')));
    const { loop, calls } = makeLoop({ planArcFn });
    await runSections(loop, 7);
    loop.stop?.();

    expect(planArcFn).toHaveBeenCalled();
    expect(calls.renderRequests.length).toBeGreaterThanOrEqual(3);
    for (const r of calls.renderRequests) expect(ROLE_NAMES).toContain(r.role);
  });

  it('a planner that never settles never blocks a render', async () => {
    const { loop, calls } = makeLoop({ planArcFn: () => new Promise(() => {}) });
    await runSections(loop, 3);
    loop.stop?.();
    expect(calls.renderRequests.length).toBeGreaterThanOrEqual(3);
  });

  it('gives the planner the fitness of what actually played', async () => {
    const planArcFn = vi.fn(() => Promise.resolve({ plan: DEFAULT_ARC, source: 'llm' }));
    const { loop } = makeLoop({ planArcFn });
    await runSections(loop, 7);
    loop.stop?.();

    const call = planArcFn.mock.calls.at(-1)[0];
    expect(call).toHaveProperty('length');
    expect(call).toHaveProperty('startIndex');
    expect(Array.isArray(call.recent)).toBe(true);
    for (const entry of call.recent) {
      expect(entry).toHaveProperty('fitness');
      expect(entry).toHaveProperty('genome');
    }
  });
});

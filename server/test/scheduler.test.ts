import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, closeCtx } from './helpers.js';
import { createSchedule, tickOnce, setScheduleState, getSchedule } from '../src/scheduler.js';
import { openDb } from '../src/db.js';

// PART 12 E — scheduler durability (46): no duplicate execution after restart.

test('due schedule fires once; next run persisted; restart does not re-fire', () => {
  const ctx = makeCtx();
  try {
    const schedule = createSchedule(ctx.db, {
      name: 'every-second-test',
      kind: 'interval',
      spec: { everyMs: 1000 },
      payload: { title: 'Scheduled work' },
    });
    // Force due immediately.
    ctx.db
      .prepare("UPDATE schedules SET next_run_at = '2000-01-01T00:00:00.000Z' WHERE id = ?")
      .run(schedule.id);

    const ran1 = tickOnce(ctx.db, ctx.hub);
    assert.equal(ran1, 1);
    const after1 = getSchedule(ctx.db, schedule.id);
    assert.equal(Number(after1.run_count), 1);
    assert.ok(after1.next_run_at && after1.next_run_at > new Date().toISOString());

    // Immediately ticking again → nothing due (no duplicate).
    assert.equal(tickOnce(ctx.db, ctx.hub), 0);

    // Simulate process restart: reopen the same database file.
    ctx.db.close();
    const db2 = openDb(ctx.cfg.dataDir);
    try {
      assert.equal(tickOnce(db2, ctx.hub), 0); // still not due again
      const row = db2.prepare('SELECT run_count FROM schedules WHERE id = ?').get(schedule.id) as {
        run_count: number;
      };
      assert.equal(Number(row.run_count), 1);
      const tasks = db2
        .prepare("SELECT COUNT(*) AS n FROM tasks WHERE provenance = ?")
        .get(`schedule:${schedule.id}`) as { n: number };
      assert.equal(Number(tasks.n), 1);
    } finally {
      db2.close();
    }
  } finally {
    try {
      ctx.db.close();
    } catch {
      /* already closed */
    }
    closeCtx({ ...ctx, db: null as never });
  }
});

test('pause/resume and once-schedules behave', () => {
  const ctx = makeCtx();
  try {
    const s = createSchedule(ctx.db, {
      name: 'once-test',
      kind: 'once',
      spec: { at: '2000-01-01T00:00:00.000Z' },
      payload: { title: 'once work' },
    });
    assert.equal(tickOnce(ctx.db, ctx.hub), 1);
    const after = getSchedule(ctx.db, s.id);
    assert.equal(after.next_run_at, null); // once → never again
    assert.equal(tickOnce(ctx.db, ctx.hub), 0);

    const daily = createSchedule(ctx.db, {
      name: 'daily-test',
      kind: 'daily',
      spec: { time: '09:00' },
      payload: {},
    });
    const paused = setScheduleState(ctx.db, daily.id, { paused: true });
    assert.equal(Number(paused.paused), 1);
    ctx.db
      .prepare("UPDATE schedules SET next_run_at = '2000-01-01T00:00:00.000Z' WHERE id = ?")
      .run(daily.id);
    assert.equal(tickOnce(ctx.db, ctx.hub), 0); // paused → skipped
  } finally {
    closeCtx(ctx);
  }
});

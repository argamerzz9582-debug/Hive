import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, closeCtx } from './helpers.js';
import { createTask, transitionTask, TaskError, dependenciesSatisfied } from '../src/tasks.js';

// PART 12 C — task ledger (24)

test('24a: dependencies gate transitions', () => {
  const ctx = makeCtx();
  try {
    const dep = createTask(ctx.db, { title: 'dep' });
    const task = createTask(ctx.db, { title: 'child', dependsOn: [dep.id] });
    assert.equal(dependenciesSatisfied(ctx.db, task), false);
    assert.throws(
      () => transitionTask(ctx.db, task.id, 'doing'),
      (err: unknown) => err instanceof TaskError && err.code === 'DEPENDENCIES_BLOCKED'
    );
    transitionTask(ctx.db, dep.id, 'doing');
    transitionTask(ctx.db, dep.id, 'done');
    const moved = transitionTask(ctx.db, task.id, 'doing');
    assert.equal(moved.status, 'doing');
  } finally {
    closeCtx(ctx);
  }
});

test('24b: invalid state transitions rejected', () => {
  const ctx = makeCtx();
  try {
    const t = createTask(ctx.db, { title: 't' });
    transitionTask(ctx.db, t.id, 'doing');
    transitionTask(ctx.db, t.id, 'done');
    assert.throws(
      () => transitionTask(ctx.db, t.id, 'todo'),
      (err: unknown) => err instanceof TaskError && err.code === 'INVALID_TRANSITION'
    );
  } finally {
    closeCtx(ctx);
  }
});

test('24c: optimistic concurrency (version) prevents lost updates', () => {
  const ctx = makeCtx();
  try {
    const t = createTask(ctx.db, { title: 't' });
    const v1 = t.version;
    transitionTask(ctx.db, t.id, 'doing', { expectedVersion: v1 });
    // Second writer with the stale version must fail.
    assert.throws(
      () => transitionTask(ctx.db, t.id, 'blocked', { expectedVersion: v1 }),
      (err: unknown) => err instanceof TaskError && err.code === 'CONFLICT'
    );
  } finally {
    closeCtx(ctx);
  }
});

test('24d: missing dependency id rejected at creation', () => {
  const ctx = makeCtx();
  try {
    assert.throws(
      () => createTask(ctx.db, { title: 'x', dependsOn: ['nope'] }),
      (err: unknown) => err instanceof TaskError && err.code === 'DEPENDENCY_MISSING'
    );
  } finally {
    closeCtx(ctx);
  }
});

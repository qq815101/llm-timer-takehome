import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTimerStore } from '../src/timers.js';

function setup() {
  let now = 1000;
  const store = createTimerStore({ now: () => now });
  const start = (name = 'Tea', durationSeconds = 10) => store.start({ name, durationSeconds });
  return { store, start, advance: (ms) => { now += ms; } };
}

test('a running timer counts down and expires at zero', () => {
  const { store, start, advance } = setup();
  const timer = start(' Tea ');
  assert.deepEqual(timer, { id: timer.id, name: 'Tea', remainingSeconds: 10, status: 'running' });
  advance(2100);
  assert.deepEqual(store.list(), [{ ...timer, remainingSeconds: 8 }]);
  advance(8000);
  assert.deepEqual(store.list(), [{ ...timer, remainingSeconds: 0, status: 'expired' }]);
  assert.throws(() => store.pause({ id: timer.id }), { code: 'INVALID_STATE' });
});

test('pause freezes the countdown; cancel removes the timer', () => {
  const { store, start, advance } = setup();
  const tea = start();
  const pasta = start('Pasta', 30);
  assert.notEqual(tea.id, pasta.id);
  advance(3000);
  const paused = store.pause({ id: tea.id });
  assert.deepEqual(paused, { ...tea, status: 'paused', remainingSeconds: 7 });
  advance(1500);
  assert.deepEqual(store.list(), [paused, { ...pasta, remainingSeconds: 26 }]);
  assert.throws(() => store.pause({ id: tea.id }), { code: 'INVALID_STATE' });
  assert.deepEqual(store.cancel({ id: tea.id }), { id: tea.id });
  assert.deepEqual(store.list().map(({ id }) => id), [pasta.id]);
  assert.throws(() => store.cancel({ id: tea.id }), { code: 'TIMER_NOT_FOUND' });
});

test('rejected starts leave existing timers unchanged', () => {
  const { store, start } = setup();
  const tea = start();
  for (const input of [null, {}, { name: ' ', durationSeconds: 1 }, { name: 'x', durationSeconds: '2' }, { name: 'x', durationSeconds: 0 }, { name: 'x', durationSeconds: 1.5 }, { name: 'x', durationSeconds: Number.MAX_VALUE }]) {
    assert.throws(() => store.start(input), { code: 'INVALID_INPUT' });
  }
  assert.throws(() => start(' tEa '), { code: 'DUPLICATE_NAME' });
  assert.deepEqual(store.list(), [tea]);
});

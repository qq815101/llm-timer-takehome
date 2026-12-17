import { randomUUID } from 'node:crypto';

export class TimerError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function createTimerStore({ now = Date.now } = {}) {
  const timers = new Map();

  function snapshot(timer, time) {
    const ms = timer.pausedMs ?? Math.max(0, timer.deadline - time);
    const status = timer.pausedMs !== null ? 'paused' : ms > 0 ? 'running' : 'expired';
    return { id: timer.id, name: timer.name, remainingSeconds: Math.ceil(ms / 1000), status };
  }

  function find(id) {
    const timer = timers.get(id);
    if (!timer) throw new TimerError('TIMER_NOT_FOUND', 'No timer has that ID.');
    return timer;
  }

  return {
    start(input) {
      const name = typeof input?.name === 'string' ? input.name.trim() : '';
      const duration = input?.durationSeconds;
      const fail = () => new TimerError('INVALID_INPUT', 'Provide a name and a positive whole number of seconds.');
      if (!name || !Number.isSafeInteger(duration) || duration <= 0) throw fail();
      const time = now();
      const deadline = time + duration * 1000;
      if (!Number.isSafeInteger(deadline)) throw fail();
      for (const timer of timers.values()) {
        if (timer.name.toLowerCase() === name.toLowerCase()) {
          throw new TimerError('DUPLICATE_NAME', 'A timer with that name already exists.');
        }
      }
      const timer = { id: randomUUID(), name, deadline, pausedMs: null };
      timers.set(timer.id, timer);
      return snapshot(timer, time);
    },
    list() {
      const time = now();
      return [...timers.values()].map((timer) => snapshot(timer, time));
    },
    pause({ id }) {
      const timer = find(id);
      const time = now();
      if (timer.pausedMs !== null || timer.deadline <= time) {
        throw new TimerError('INVALID_STATE', 'Only a running timer can be paused.');
      }
      timer.pausedMs = timer.deadline - time;
      return snapshot(timer, time);
    },
    cancel({ id }) {
      find(id);
      timers.delete(id);
      return { id };
    },
  };
}

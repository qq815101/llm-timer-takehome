import { TimerError } from './timers.js';

const name = { type: 'string', minLength: 1, description: 'Exact timer name, case-insensitive.' };

function findTimer(store, name) {
  const target = name.trim().toLowerCase();
  const timer = store.list().find((item) => item.name.toLowerCase() === target);
  if (!timer) throw new TimerError('TIMER_NOT_FOUND', 'No timer has that name.');
  return timer;
}

// Keep the public schemas next to the only operations the model can invoke.
const tools = [
  {
    name: 'start_timer',
    description: 'Start a new named countdown. Convert the full duration to seconds.',
    properties: { name, durationSeconds: { type: 'integer', minimum: 1 } },
    run: (store, args) => store.start(args),
  },
  {
    name: 'list_timers',
    description: 'List all current timers with status and remainingSeconds, including paused and expired timers.',
    properties: {},
    run: (store) => store.list(),
  },
  {
    name: 'pause_timer',
    description: 'Pause one running timer by name.',
    properties: { name },
    run: (store, args) => store.pause({ id: findTimer(store, args.name).id }),
  },
  {
    name: 'cancel_timer',
    description: 'Remove one timer by name, regardless of status.',
    properties: { name },
    run(store, args) {
      const { id, name } = findTimer(store, args.name);
      return { ...store.cancel({ id }), name };
    },
  },
];

export const timerTools = tools.map(({ name, description, properties }) => ({
  type: 'function',
  function: {
    name, description,
    parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
  },
}));

function parseArguments(raw, properties) {
  let args;
  try {
    args = JSON.parse(raw);
  } catch {
    throw new TimerError('INVALID_INPUT', 'Arguments must be valid JSON.');
  }
  const keys = Object.keys(properties);
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).length !== keys.length || !keys.every((key) => Object.hasOwn(args, key))) {
    throw new TimerError('INVALID_INPUT', keys.length ? `Provide only the required fields (${keys.join(', ')}).` : 'Expected an empty object.');
  }
  if (properties.name && (typeof args.name !== 'string' || !args.name.trim())) {
    throw new TimerError('INVALID_INPUT', 'Provide a nonblank timer name.');
  }
  return args;
}

export function runTimerTool(store, call, trace) {
  let args = call.arguments;
  let result;
  try {
    const tool = tools.find((item) => item.name === call.name);
    if (!tool) throw new TimerError('UNKNOWN_TOOL', 'Use one of the supplied timer tools.');
    args = parseArguments(call.arguments, tool.properties);
    // The store enforces duration, uniqueness, and state constraints for both chat and HTTP.
    result = tool.run(store, args);
  } catch (error) {
    if (!(error instanceof TimerError)) throw error;
    result = { error: { code: error.code, message: error.message } };
  }
  trace({ tool: call.name, arguments: args, result });
  return result;
}

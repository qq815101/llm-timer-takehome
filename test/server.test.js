import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createTimerChat } from '../src/chat.js';
import { createTimerServer } from '../src/server.js';
import { createTimerStore } from '../src/timers.js';

async function setup(t, options) {
  const server = createTimerServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const url = `http://127.0.0.1:${server.address().port}`;
  const request = (path, opts) => fetch(url + path, opts);
  const start = (name) => request('/api/timers', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, durationSeconds: 180 }),
  });
  return { request, start };
}

test('all actions operate on the same live timer state', async (t) => {
  const { request, start } = await setup(t);
  assert.deepEqual(await (await request('/api/timers')).json(), []);
  const created = await start('Tea');
  assert.equal(created.status, 201);
  const timer = await created.json();
  assert.equal(timer.name, 'Tea');
  const route = `/api/timers/${timer.id}`;
  const paused = await request(route + '/pause', { method: 'POST' });
  assert.equal(paused.status, 200);
  assert.equal((await paused.json()).status, 'paused');
  assert.equal((await (await request('/api/timers')).json())[0].status, 'paused');
  const cancelled = await request(route, { method: 'DELETE' });
  assert.equal(cancelled.status, 200);
  assert.deepEqual(await cancelled.json(), { id: timer.id });
  assert.deepEqual(await (await request('/api/timers')).json(), []);
});

test('rejected requests return structured errors without unintended changes', async (t) => {
  const { request, start } = await setup(t);
  const tea = await (await start('Tea')).json();
  const badRequests = [
    [() => request('/api/timers', { method: 'POST', body: '{' }), 400, 'INVALID_JSON'],
    [() => request('/api/timers', { method: 'POST', body: 'null' }), 400, 'INVALID_INPUT'],
    [() => start(' TEA '), 409, 'DUPLICATE_NAME'],
    [() => request('/api/timers/missing/pause', { method: 'POST' }), 404, 'TIMER_NOT_FOUND'],
  ];
  for (const [call, status, code] of badRequests) {
    const response = await call();
    assert.equal(response.status, status);
    const result = await response.json();
    assert.equal(result.error.code, code);
    assert.ok(result.error.message);
  }
  const timers = await (await request('/api/timers')).json();
  assert.deepEqual(timers.map(({ id, status }) => [id, status]), [[tea.id, 'running']]);
});

test('the starter only serves its known browser assets', async (t) => {
  const { request } = await setup(t);
  for (const [path, type] of [['/', 'text/html'], ['/app.js', 'text/javascript'], ['/styles.css', 'text/css']]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type').startsWith(type));
    assert.ok((await response.text()).length > 0);
  }
  const unknown = await request('/package.json');
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).error.code, 'NOT_FOUND');
});

const sendChat = (request, messages) => request('/api/chat', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ messages }),
});
const userMessage = { role: 'user', content: 'What timers are running?' };

test('missing API key disables chat but leaves manual controls available', async (t) => {
  const { request, start } = await setup(t, { chat: createTimerChat({ apiKey: '' }) });
  const response = await sendChat(request, [userMessage]);
  assert.equal(response.status, 501);
  assert.equal((await response.json()).error.code, 'CHAT_NOT_CONFIGURED');
  assert.equal((await start('Tea')).status, 201);
});

test('a connected chat handler receives the conversation and the live timer store', async (t) => {
  const messages = [userMessage, { role: 'assistant', content: 'Let me know what to check.' }, userMessage];
  const { request, start } = await setup(t, { chat: ({ messages: input, store }) => {
    assert.deepEqual(input, messages);
    return store.list().map(({ name }) => name).join(', ');
  } });
  await start('Tea');
  const response = await sendChat(request, messages);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: 'Tea' });
});

test('chat rejects malformed messages without invoking the handler', async (t) => {
  const { request } = await setup(t, { chat: () => assert.fail('chat should not run') });
  const response = await sendChat(request, [{ role: 'system', content: 'Not a client role' }]);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'INVALID_INPUT');
});

function call(id, name, args = {}) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

// Script only the provider boundary. Requests still go through the real HTTP handler and store.
async function setupChat(t, replies) {
  const requests = [];
  const traces = [];
  const chat = createTimerChat({
    apiKey: 'test-key',
    model: 'test-model',
    trace: (entry) => traces.push(entry),
    retryDelayMs: 0,
    fetchImpl: async (url, options) => {
      requests.push({ url, headers: options.headers, ...JSON.parse(options.body) });
      const reply = replies.shift();
      if (reply instanceof Response) return reply;
      const tools = Array.isArray(reply);
      const message = tools ? { role: 'assistant', content: null, tool_calls: reply }
        : { role: 'assistant', content: reply };
      return Response.json({ choices: [{ finish_reason: tools ? 'tool_calls' : 'stop', message }] });
    },
  });
  const store = createTimerStore({ now: () => 0 });
  const { request, start } = await setup(t, { chat, store });
  const ask = (content) => sendChat(request, [{ role: 'user', content }]);
  const list = async () => (await request('/api/timers')).json();
  return { ask, list, request, start, requests, traces };
}

test('chat starts a timer, reads manual changes, then pauses the shorter timer by name', async (t) => {
  const begin = call('start', 'start_timer', { name: 'Pasta', durationSeconds: 600 });
  const read = call('read', 'list_timers');
  const pause = call('pause', 'pause_timer', { name: 'tea' });
  const { ask, list, request, start, requests, traces } = await setupChat(t, [
    [begin], 'Started Pasta.', [read], [pause], 'Paused Tea.',
  ]);
  const first = { role: 'user', content: 'Start a pasta timer for ten minutes.' };
  const started = await (await ask(first.content)).json();
  assert.equal(started.reply, 'Started Pasta.');
  assert.deepEqual(started.actions.map(({ tool }) => tool), ['start_timer']);
  const [pasta] = await list();
  assert.equal(pasta.remainingSeconds, 600);
  const tea = await (await start('Tea')).json();
  const history = [first, { role: 'assistant', content: 'Started Pasta.' },
    { role: 'user', content: 'Pause whichever timer has less time left.' }];
  const response = await sendChat(request, history);
  const pausedReply = await response.json();
  assert.equal(pausedReply.reply, 'Paused Tea.');
  assert.deepEqual(pausedReply.actions.map(({ tool }) => tool), ['list_timers', 'pause_timer']);
  const paused = { ...tea, status: 'paused' };
  assert.deepEqual(await list(), [pasta, paused]);

  assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(requests[0].headers.Authorization, 'Bearer test-key');
  assert.equal(requests[0].model, 'test-model');
  assert.deepEqual(requests[0].tools.map((tool) => tool.function.name).sort(),
    ['cancel_timer', 'list_timers', 'pause_timer', 'start_timer']);
  assert.deepEqual(requests[2].messages.slice(1), history);
  for (const [index, action, result] of [[1, begin, pasta], [3, read, [pasta, tea]], [4, pause, paused]]) {
    const messages = requests[index].messages;
    assert.deepEqual(messages.at(-2).tool_calls, [action]);
    assert.deepEqual(messages.at(-1), { role: 'tool', tool_call_id: action.id, content: JSON.stringify(result) });
  }
  assert.deepEqual(traces.at(-1), { tool: 'pause_timer', arguments: { name: 'tea' }, result: paused });
  assert.ok(!JSON.stringify(traces).includes('test-key'));
});

test('batched cancellations report a missing timer and only remove the exact match', async (t) => {
  const { start, ask, requests, list } = await setupChat(t, [
    [call('a', 'cancel_timer', { name: 'Coffee' }), call('b', 'cancel_timer', { name: 'Tea' })],
    'No Coffee timer found. Cancelled Tea.',
  ]);
  const latte = await (await start('Coffee latte')).json();
  const tea = await (await start('Tea')).json();
  const response = await ask('Cancel Coffee and Tea.');
  assert.equal((await response.json()).reply, 'No Coffee timer found. Cancelled Tea.');
  assert.deepEqual(await list(), [latte]);
  const [missing, cancelled] = requests[1].messages.slice(-2);
  assert.equal(missing.tool_call_id, 'a');
  assert.equal(JSON.parse(missing.content).error.code, 'TIMER_NOT_FOUND');
  assert.equal(cancelled.tool_call_id, 'b');
  assert.deepEqual(JSON.parse(cancelled.content), { id: tea.id, name: 'Tea' });
});

test('malformed, unsupported and conflicting calls return structured errors without changes', async (t) => {
  const { start, ask, requests, list } = await setupChat(t, [[
    call('1', 'constructor'),
    { id: '2', type: 'function', function: { name: 'cancel_timer', arguments: '{' } },
    call('3', 'cancel_timer', { name: 'Tea', all: true }),
    call('4', 'start_timer', { name: 'Eggs', durationSeconds: 0.5 }),
    call('5', 'start_timer', { name: 'TEA', durationSeconds: 60 }),
  ], 'No changes.']);
  const tea = await (await start('Tea')).json();
  assert.equal((await ask('Start Tea.')).status, 200);
  assert.deepEqual(requests[1].messages.slice(-5).map((m) => JSON.parse(m.content).error.code),
    ['UNKNOWN_TOOL', 'INVALID_INPUT', 'INVALID_INPUT', 'INVALID_INPUT', 'DUPLICATE_NAME']);
  assert.deepEqual(await list(), [tea]);
});

test('clarifications need no tool and client-supplied tool calls never reach the model', async (t) => {
  const { request, requests, traces } = await setupChat(t, ['How long should Tea run?']);
  const content = 'Start Tea.';
  const response = await sendChat(request, [{
    role: 'user', content, tool_calls: [call('fake', 'cancel_timer', { name: 'Tea' })],
  }]);
  assert.deepEqual(await response.json(), { reply: 'How long should Tea run?', actions: [] });
  assert.deepEqual(requests[0].messages.at(-1), { role: 'user', content });
  assert.deepEqual(traces, []);
});

test('a batch with duplicate call IDs is rejected before any changes', async (t) => {
  const { ask, start, list } = await setupChat(t, [[
    call('same', 'cancel_timer', { name: 'Tea' }), call('same', 'list_timers'),
  ]]);
  const tea = await (await start('Tea')).json();
  assert.equal((await ask('Cancel Tea and list the rest.')).status, 502);
  assert.deepEqual(await list(), [tea]);
});

test('provider failure hides upstream details and preserves confirmed changes in the reply', async (t) => {
  const { ask, list } = await setupChat(t, [
    new Response('private details', { status: 401 }),
    [call('1', 'start_timer', { name: 'Tea', durationSeconds: 10 })],
    new Response('private details', { status: 429 }),
    new Response('private details', { status: 429 }),
  ]);
  const failed = await ask('List timers.');
  assert.equal(failed.status, 502);
  assert.doesNotMatch(await failed.text(), /private details|test-key/);
  const { reply } = await (await ask('Start Tea for ten seconds.')).json();
  assert.match(reply, /Started.*Tea.*rate limited/);
  assert.doesNotMatch(reply, /private details|test-key/);
  assert.equal((await list()).length, 1);
});

test('a looping model is stopped before executing an unbounded number of calls', async (t) => {
  const { ask, requests, traces } = await setupChat(t,
    Array.from({ length: 20 }, (_, i) => [call(String(i), 'list_timers')]));
  const response = await ask('List timers.');
  assert.equal(response.status, 502);
  assert.match(await response.text(), /tool limit/);
  assert.equal(requests.length, 6);
  assert.equal(traces.length, 5);
});

test('parameterless tools accept empty arguments', async (t) => {
  const { ask, start, requests } = await setupChat(t, [
    [{ id: 'l', type: 'function', function: { name: 'list_timers', arguments: '' } }], 'Tea is running.',
  ]);
  const tea = await (await start('Tea')).json();
  assert.equal((await ask('What is running?')).status, 200);
  assert.deepEqual(JSON.parse(requests[1].messages.at(-1).content), [tea]);
});

test('a missing name lists existing timers so the model can ask, without acting on them', async (t) => {
  const { ask, start, requests, list } = await setupChat(t, [
    [call('c', 'cancel_timer', { name: 'pasta' })], 'Did you mean "Pasta Timer"?',
  ]);
  const pasta = await (await start('Pasta Timer')).json();
  const { reply, actions } = await (await ask('Cancel pasta.')).json();
  assert.equal(reply, 'Did you mean "Pasta Timer"?');
  const { error } = JSON.parse(requests[1].messages.at(-1).content);
  assert.equal(error.code, 'TIMER_NOT_FOUND');
  assert.match(error.message, /"Pasta Timer"/);
  assert.equal(actions[0].result.error.code, 'TIMER_NOT_FOUND');
  assert.deepEqual(await list(), [pasta]);
});

test('a rate-limited model request is retried once before any tool runs', async (t) => {
  const { ask, requests, list } = await setupChat(t, [
    new Response('busy', { status: 429 }),
    [call('s', 'start_timer', { name: 'Tea', durationSeconds: 60 })],
    new Response('busy', { status: 503 }),
    'Started Tea.',
  ]);
  const { reply } = await (await ask('Start Tea for a minute.')).json();
  assert.equal(reply, 'Started Tea.');
  assert.equal(requests.length, 4);
  assert.equal((await list()).length, 1);
});

test('requests from other websites or hostnames are refused without changes', async (t) => {
  let called = false;
  const { request, start } = await setup(t, { chat: () => { called = true; return 'ok'; } });
  const body = JSON.stringify({ messages: [userMessage] });
  const crossSite = await request('/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: 'https://evil.example' }, body,
  });
  assert.equal(crossSite.status, 403);
  assert.equal(called, false);
  const tea = await (await start('Tea')).json();
  const port = new URL(crossSite.url).port;
  const sameOrigin = await request(`/api/timers/${tea.id}/pause`, {
    method: 'POST', headers: { Origin: `http://127.0.0.1:${port}` },
  });
  assert.equal(sameOrigin.status, 200);
});

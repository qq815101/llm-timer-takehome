import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { loadEnvFile } from 'node:process';
import { pathToFileURL } from 'node:url';
import { createTimerChat } from './chat.js';
import { createTimerStore, TimerError } from './timers.js';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']],
]);
const statuses = {
  INVALID_JSON: 400, INVALID_INPUT: 400, TIMER_NOT_FOUND: 404,
  FORBIDDEN: 403, DUPLICATE_NAME: 409, INVALID_STATE: 409, BODY_TOO_LARGE: 413,
  MODEL_UNAVAILABLE: 502,
};
const localHostnames = new Set(['127.0.0.1', 'localhost', '[::1]']);

function hostOf(value) {
  try {
    return new URL(value).host;
  } catch {
    return null;
  }
}

// Block other websites (CSRF) and DNS-rebinding pages from driving the timers or spending the API key.
function checkCaller(request) {
  const host = request.headers.host ?? '';
  if (!localHostnames.has(hostOf(`http://${host}`)?.replace(/:\d+$/, ''))) {
    throw new TimerError('FORBIDDEN', 'Open the app through 127.0.0.1 or localhost.');
  }
  const origin = request.headers.origin;
  if (request.method !== 'GET' && origin !== undefined && hostOf(origin) !== host) {
    throw new TimerError('FORBIDDEN', 'Cross-origin requests are not allowed.');
  }
}

function json(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= 8192) chunks.push(chunk);
  }
  if (size > 8192) throw new TimerError('BODY_TOO_LARGE', 'Request body is too large.');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new TimerError('INVALID_JSON', 'Send a valid JSON body.');
  }
}

export function createTimerServer({ store = createTimerStore(), chat } = {}) {
  return createServer(async (request, response) => {
    const { method } = request;
    const path = request.url.split('?')[0];
    try {
      checkCaller(request);
      if (method === 'GET' && assets.has(path)) {
        const [file, type] = assets.get(path);
        const body = await readFile(new URL(`../public/${file}`, import.meta.url));
        response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
        return response.end(body);
      }
      if (method === 'POST' && path === '/api/chat') {
        if (!chat) return json(response, 501, {
          error: { code: 'CHAT_NOT_CONFIGURED', message: 'Set OPENROUTER_API_KEY in .env and restart the server to enable chat.' },
        });
        const body = await readJson(request);
        const messages = body?.messages;
        if (!Array.isArray(messages) || messages.at(-1)?.role !== 'user' || messages.some((message) =>
          !['user', 'assistant'].includes(message?.role) || typeof message.content !== 'string' || !message.content.trim())) {
          throw new TimerError('INVALID_INPUT', 'Send a conversation ending with a non-empty user message.');
        }
        // Stop the model loop if the browser goes away before the reply is sent.
        const disconnected = new AbortController();
        response.once('close', () => {
          if (!response.writableFinished) disconnected.abort();
        });
        const result = await chat({ messages, store, signal: disconnected.signal });
        // Handlers may return a plain string or { reply, actions }.
        const { reply, actions } = typeof result === 'string' ? { reply: result } : result ?? {};
        if (typeof reply !== 'string' || !reply.trim()) throw new Error('Chat handler did not return a reply.');
        return json(response, 200, actions ? { reply, actions } : { reply });
      }
      if (path === '/api/timers') {
        if (method === 'GET') return json(response, 200, store.list());
        if (method === 'POST') return json(response, 201, store.start(await readJson(request)));
      }
      const match = /^\/api\/timers\/([a-zA-Z0-9-]+)(\/pause)?$/.exec(path);
      if (match) {
        const [, id, pause] = match;
        if (method === 'POST' && pause) return json(response, 200, store.pause({ id }));
        if (method === 'DELETE' && !pause) return json(response, 200, store.cancel({ id }));
      }
      return json(response, 404, { error: { code: 'NOT_FOUND', message: 'Route not found.' } });
    } catch (error) {
      if (error instanceof TimerError) {
        return json(response, statuses[error.code], { error: { code: error.code, message: error.message } });
      }
      console.error(error);
      return json(response, 500, { error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error.' } });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    loadEnvFile(new URL('../.env', import.meta.url));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const host = '127.0.0.1';
  const server = createTimerServer({ chat: createTimerChat() });
  server.once('error', (error) => {
    if (!['EACCES', 'EADDRINUSE'].includes(error.code)) throw error;
    server.listen(0, host);
  });
  server.once('listening', () => console.log(`Timer Workbench: http://${host}:${server.address().port}`));
  server.listen(3000, host);
}

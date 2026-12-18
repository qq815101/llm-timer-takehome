'use strict';

const form = document.getElementById('start-form');
const nameInput = document.getElementById('name');
const durationInput = document.getElementById('duration');
const startButton = document.getElementById('start');
const startError = document.getElementById('start-error');
const listError = document.getElementById('list-error');
const emptyState = document.getElementById('empty-state');
const timerList = document.getElementById('timer-list');
const rows = new Map();

let pendingActions = 0;
let actionRevision = 0;
let polling = false;
let pollAgain = false;
let pollTimeout;

async function api(path, options) {
  const response = await fetch(path, { cache: 'no-store', ...options });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error?.message || `Request failed (${response.status}).`);
  }
  return response;
}

function showError(element, message = '') {
  if (element.textContent !== message) element.textContent = message;
  element.hidden = !message;
}

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function createRow(id) {
  const element = createElement('li', 'timer');
  const row = createElement('div', 'timer-row');
  const details = createElement('div', 'timer-details');
  const name = createElement('strong');
  const meta = createElement('div', 'timer-meta');
  const actions = createElement('div', 'timer-actions');
  const pause = createElement('button', '', 'Pause');
  const cancel = createElement('button', '', 'Cancel');
  const error = createElement('p', 'error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  pause.type = cancel.type = 'button';
  details.append(name, meta);
  actions.append(pause, cancel);
  row.append(details, actions);
  element.append(row, error);

  const entry = { element, name, meta, pause, cancel, error, busy: false };
  const path = `/api/timers/${encodeURIComponent(id)}`;
  pause.addEventListener('click', () => changeTimer(entry, `${path}/pause`, 'POST'));
  cancel.addEventListener('click', () => changeTimer(entry, path, 'DELETE'));
  timerList.append(element);
  return entry;
}

function renderTimers(timers) {
  const present = new Set();
  for (const timer of timers) {
    const id = String(timer.id);
    present.add(id);
    let row = rows.get(id);
    if (!row) {
      row = createRow(id);
      rows.set(id, row);
    }
    if (row.name.textContent !== timer.name) {
      row.name.textContent = timer.name;
      row.pause.setAttribute('aria-label', `Pause ${timer.name}`);
      row.cancel.setAttribute('aria-label', `Cancel ${timer.name}`);
    }
    const meta = `${timer.remainingSeconds}s remaining · ${timer.status}`;
    if (row.meta.textContent !== meta) row.meta.textContent = meta;
    if (timer.status !== 'running' && document.activeElement === row.pause) row.cancel.focus();
    row.pause.hidden = timer.status !== 'running';
  }
  for (const [id, row] of rows) {
    if (!present.has(id)) {
      if (row.element.contains(document.activeElement)) nameInput.focus();
      row.element.remove();
      rows.delete(id);
    }
  }
  emptyState.textContent = 'No timers yet.';
  emptyState.hidden = timers.length > 0;
}

async function refreshTimers() {
  clearTimeout(pollTimeout);
  if (pendingActions) return;
  if (polling) {
    pollAgain = true;
    return;
  }
  polling = true;
  const revision = actionRevision;
  try {
    const timers = await (await api('/api/timers')).json();
    if (revision !== actionRevision) return;
    if (!Array.isArray(timers)) throw new Error('Unexpected timer list response.');
    renderTimers(timers);
    showError(listError);
  } catch (error) {
    if (revision !== actionRevision) return;
    if (!rows.size) emptyState.hidden = true;
    showError(listError, `Could not load timers: ${error.message}`);
  } finally {
    polling = false;
    const delay = pollAgain ? 0 : 1000;
    pollAgain = false;
    if (!pendingActions) pollTimeout = setTimeout(refreshTimers, delay);
  }
}

function beginAction() {
  pendingActions += 1;
  actionRevision += 1;
}

function endAction() {
  pendingActions -= 1;
  if (!pendingActions) refreshTimers();
}

async function changeTimer(row, path, method) {
  if (row.busy) return;
  const activeButton = method === 'POST' ? row.pause : row.cancel;
  row.busy = true;
  row.pause.setAttribute('aria-disabled', 'true');
  row.cancel.setAttribute('aria-disabled', 'true');
  showError(row.error);
  beginAction();
  try {
    await api(path, { method });
    if (method === 'POST') {
      if (document.activeElement === activeButton) row.cancel.focus();
      row.pause.hidden = true;
    } else {
      if (row.element.contains(document.activeElement)) nameInput.focus();
      row.element.remove();
      for (const [id, entry] of rows) {
        if (entry === row) rows.delete(id);
      }
      if (!rows.size) {
        emptyState.textContent = 'No timers yet.';
        emptyState.hidden = false;
      }
    }
  } catch (error) {
    showError(row.error, error.message);
  } finally {
    row.pause.removeAttribute('aria-disabled');
    row.cancel.removeAttribute('aria-disabled');
    row.busy = false;
    endAction();
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (startButton.disabled) return;
  showError(startError);
  const name = nameInput.value.trim();
  const durationSeconds = durationInput.valueAsNumber;
  if (!name || !Number.isSafeInteger(durationSeconds) || durationSeconds < 1) {
    showError(startError, 'Enter a name and a positive whole number of seconds.');
    (!name ? nameInput : durationInput).focus();
    return;
  }

  startButton.disabled = true;
  nameInput.readOnly = durationInput.readOnly = true;
  beginAction();
  try {
    await api('/api/timers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, durationSeconds }),
    });
    form.reset();
  } catch (error) {
    showError(startError, error.message);
  } finally {
    nameInput.readOnly = durationInput.readOnly = false;
    startButton.disabled = false;
    endAction();
  }
});

refreshTimers();

// Browser-only chat: this knows only the HTTP contract, not the model or its tools.
const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-message');
const chatSend = document.getElementById('chat-send');
const chatLog = document.getElementById('chat-log');
const chatStatus = document.getElementById('chat-status');
const chatError = document.getElementById('chat-error');
const messages = [];

const maxChatBytes = 8000; // The server rejects bodies over 8 KiB.

function describeAction({ tool, arguments: args, result }) {
  const shownArgs = typeof args === 'string' ? args : JSON.stringify(args);
  let outcome;
  if (result?.error) outcome = `✗ ${result.error.code}: ${result.error.message}`;
  else if (Array.isArray(result)) outcome = `✓ ${result.length} timer${result.length === 1 ? '' : 's'}`;
  else outcome = '✓ ok';
  return `${tool}(${shownArgs}) → ${outcome}`;
}

function appendMessage(message, actions = []) {
  const row = createElement('li');
  row.append(createElement('strong', '', message.role === 'user' ? 'You: ' : 'Assistant: '));
  row.append(document.createTextNode(message.content));
  if (actions.length) {
    // Show the tool results next to the reply, so the user doesn't have to trust the model's wording.
    const list = createElement('ul', 'chat-actions');
    list.setAttribute('aria-label', 'Tools used');
    for (const action of actions) list.append(createElement('li', '', describeAction(action)));
    row.append(list);
  }
  chatLog.append(row);
}

// Drop the oldest exchanges until the request fits, always keeping the new message.
function fitHistory(history, latest) {
  const size = (items) => new TextEncoder().encode(JSON.stringify({ messages: items })).length;
  let start = 0;
  while (start < history.length && size([...history.slice(start), latest]) > maxChatBytes) start += 2;
  return [...history.slice(start), latest];
}

chatForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const content = chatInput.value.trim();
  if (!content || chatSend.disabled) return;
  showError(chatError);
  chatSend.disabled = true;
  chatInput.readOnly = true;
  chatStatus.textContent = 'Waiting for a reply…';
  chatStatus.hidden = false;
  const userMessage = { role: 'user', content };
  try {
    const response = await api('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: fitHistory(messages, userMessage) }),
    });
    const { reply, actions } = await response.json();
    if (typeof reply !== 'string' || !reply.trim()) throw new Error('The chat endpoint did not return a reply.');
    const assistantMessage = { role: 'assistant', content: reply };
    messages.push(userMessage, assistantMessage);
    appendMessage(userMessage);
    appendMessage(assistantMessage, Array.isArray(actions) ? actions : []);
    chatInput.value = '';
    refreshTimers();
  } catch (error) {
    showError(chatError, error.message);
  } finally {
    chatStatus.hidden = true;
    chatInput.readOnly = false;
    chatSend.disabled = false;
  }
});

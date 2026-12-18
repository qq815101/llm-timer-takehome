# Timer Workbench

Use the manual controls and Timer chat in the same browser window. Both operate on the same in-memory timers. Restarting the server clears them.

## Run locally

1. Use Node.js 22 or later. There are no packages to install.
2. For chat, create an [OpenRouter API key](https://openrouter.ai/keys). Copy `.env.example` to `.env` in the project root and fill in `OPENROUTER_API_KEY`. Leave `OPENROUTER_MODEL` at [nvidia/nemotron-3.5-lightning:free](https://openrouter.ai/nvidia/nemotron-3.5-lightning:free) for the free option. If it is unavailable, choose another [tool-capable model](https://openrouter.ai/models?supported_parameters=tools) and check its pricing.
3. Run `node src/server.js` or `npm start` and open the URL printed in the terminal. The server tries [port 3000](http://127.0.0.1:3000) first and uses an available local port if needed. Restart after changing `.env`. Exported variables take precedence. Without a key, manual controls still work.

The key stays on the server. Keep `.env` out of Git. Chat sends conversation text and tool results, including timer names, to OpenRouter and the model provider. Use non-sensitive examples. The terminal prints each tool's name, arguments and result as JSON.

## Try it

| Action | What to check |
| --- | --- |
| Ask “Start a pasta timer for ten minutes.” | `start_timer` receives 600 seconds and Pasta appears in the panel. |
| Start Tea manually for 180 seconds. Ask “Which timers are running?” | `list_timers` returns both timers. |
| Ask “Pause whichever timer has less time left.” | The model reads the live list, then calls `pause_timer` for Tea. Pasta keeps counting down. |
| Ask “Cancel the coffee timer.” | With no Coffee timer, chat explains that it couldn't find one. Tea and Pasta stay in the panel. |
| Ask “Cancel Tea.” | `cancel_timer` removes Tea. |

## How chat works

`POST /api/chat` accepts `{"messages":[{"role":"user","content":"What's running?"}]}` and returns `{"reply":"...","actions":[...]}`. Each action is one tool call with its tool name, arguments and result, the same entry the terminal prints. The chat panel lists the actions under each reply, so you can check what really ran without relying on the model's wording. The tab keeps conversation history until reload and drops the oldest exchanges when a request would exceed the 8 KiB limit.

- [src/chat.js](src/chat.js) sends the conversation and four function schemas to OpenRouter. It appends each assistant tool request and the matching result by call ID, then asks the model for its next action or final reply.
- [src/timer-tools.js](src/timer-tools.js) checks the tool and arguments and calls the same store as the manual routes. Names are unique, so pause and cancel resolve an exact case-insensitive name to a live ID. Store errors go back to the model with a code and message.
- If a name is not found, the error lists the existing timer names so the model can ask "Did you mean …?". It never acts on a different timer without confirmation.
- The model is asked for one tool call per response, so it reads `list_timers` before choosing a target.
- Each turn allows up to six model requests, twelve tool calls and a 60-second timeout. The turn also stops if the browser disconnects. A model request that fails with HTTP 429 or 5xx is retried once; this is safe because tools only run after a valid response. If the provider fails after a change, chat reports the confirmed changes. It never replays tool calls.
- The server only accepts requests addressed to `127.0.0.1` or `localhost`, and rejects changes from other origins. This stops other websites (CSRF) and DNS-rebinding pages from changing timers or spending the API key.

Run `node --test` or `npm test` for offline tests. They use scripted OpenRouter responses with the real HTTP server and timer store. Use the examples above to check the live model.

<details>
<summary>Original take-home brief</summary>

# Timer Workbench — developer take-home

The starter is a working local app for named timers. Your task is to **let a real LLM operate those timers through tools**. We provide the browser interface (including an optional chat panel), timer logic, and local HTTP API; you decide how to connect the model.

## Run the starter

Use Node.js 22 or later. The starter has no dependencies to install and needs no API keys.

```sh
npm start
```

Open http://127.0.0.1:3000. Use the manual controls to try starting, pausing, and cancelling timers. All timer state is in memory and clears when the server stops. Run `npm test` to check the starter.

## Your task

Let a user start, list, pause, and cancel timers in plain English. Use the same live state that the manual controls use, so actions are visible in the timer panel. Use the tool results to accurately report what changed or why nothing changed. Make it easy to see which tools ran, what arguments they received, and what they returned; terminal output is fine.

For example:

- “Start a pasta timer for ten minutes.”
- Start another timer manually, then ask “Pause whichever timer has less time left.”
- “Cancel the coffee timer” when there is no coffee timer.

You can extend the browser app or build a companion CLI. Choose your own language, model, and integration approach. The tools only need to operate the timers. No shell or filesystem actions, hosting, or UI polish are expected. AI coding tools are fine; be ready to explain how your implementation works. If model access is a blocker, get in touch.

## Optional no-cost model access

Use any model and provider you prefer; no purchase is required. One option is OpenRouter:

1. Create an [OpenRouter API key](https://openrouter.ai/keys).
2. Copy `.env.example` to `.env` and set `OPENROUTER_API_KEY`. The example suggests `nvidia/nemotron-3.5-lightning:free`, a tool-capable model. You can choose a different model if the free endpoint is unavailable or rate-limited.
3. Run `npm start`. It loads the project’s `.env` automatically if present. Exported environment variables take precedence. Your own server-side handler can read `process.env.OPENROUTER_API_KEY` and `process.env.OPENROUTER_MODEL`.

This only supplies configuration; the starter does not call OpenRouter or any other model. `.env` is ignored by Git. If you can’t get access to a suitable model, get in touch.

## Optional browser chat hook

The chat panel already sends `POST /api/chat`. No model is configured in the starter, so it shows “Chat is not connected yet.” To use it, pass your own `chat` handler into `createTimerServer({ chat: yourHandler })` in `src/server.js`. The handler receives `{ messages, store }`, where `store` is the same timer store used by the manual controls. Return a non-empty reply string; the server responds with `{ "reply": "..." }`.

The request body is JSON, for example `{"messages":[{"role":"user","content":"What timers are running?"}]}`. The browser sends the completed conversation plus the latest user message. History lives in the tab and resets on reload; the starter limits request bodies to 8 KiB. The hook does not provide prompts, tool definitions, model calls, or tool execution. A companion CLI can skip it entirely.

## Timer API

Base URL: `http://127.0.0.1:3000`. The browser and any companion app use the same server.

| Method and route | Request | Response |
| --- | --- | --- |
| `GET /api/timers` | None | `200` and an array of timer snapshots |
| `POST /api/timers` | JSON, e.g. `{"name":"Tea","durationSeconds":180}` | `201` and the new timer snapshot |
| `POST /api/timers/:id/pause` | No body | `200` and the paused snapshot |
| `DELETE /api/timers/:id` | No body | `200` and `{"id":"<timer-id>"}` |

Example snapshot: `{"id":"<timer-id>","name":"Tea","remainingSeconds":180,"status":"running"}`. Status is `running`, `paused`, or `expired`. `remainingSeconds` rounds up while time is left. Only running timers can be paused. Expired timers stay on the list until cancelled. Names must be nonblank and unique (case-insensitive) among listed timers. Duration must be a positive whole number of seconds.

Errors use JSON like `{"error":{"code":"TIMER_NOT_FOUND","message":"No timer has that ID."}}`. Common statuses are `400` for invalid input, `404` for a missing timer, and `409` for a duplicate name or an action that conflicts with the timer's state.

## Submit

You have the weekend to work at your own pace. A simple working solution is enough; extra features are not expected.

1. Clone this starter and push your work to a new repository you own. A separate private Bitbucket repository is fine: give the reviewers read access. You can also submit from another Git host.
2. Add run and configuration instructions and a couple of example requests. Keep credentials out of the repository, browser code, and traces.
3. Send the hiring team your repository link and, if needed, the branch name. Please don't open a PR against the starter.

</details>

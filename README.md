# cf_ai_chat_memory

An AI chat assistant built entirely on Cloudflare. It streams answers from Llama 3.3 on Workers AI, keeps each conversation in its own Durable Object, and uses a Cloudflare Workflow to fold older messages into a long term memory note that is fed back into the model on every turn.

## Architecture

```mermaid
flowchart LR
    U[Browser<br/>Pages chat UI] -- "POST /api/chat (SSE stream)" --> W[Worker<br/>src/index.ts]
    U -- "GET /api/history<br/>POST /api/clear" --> W
    W -- "RPC: chat / history / clear" --> DO[(ChatSession<br/>Durable Object<br/>one per session)]
    DO -- "stream: true" --> AI[Workers AI<br/>Llama 3.3 70B]
    DO -- "every 10 messages<br/>create()" --> WF[SummarizeWorkflow]
    WF -- "load history" --> DO
    WF -- "summarize" --> AI
    WF -- "save memory note" --> DO
```

**Request flow**

1. The Pages UI keeps a session id in `localStorage` and sends `{ sessionId, message }` to the Worker.
2. The Worker validates the input and routes it to the `ChatSession` Durable Object for that id.
3. The Durable Object checks the rate limit, builds the prompt (system prompt + memory note + last 20 messages + new message), and calls Llama 3.3 with streaming on.
4. Tokens are forwarded to the browser as server sent events. When the stream finishes, the user message and the full reply are saved to Durable Object storage.
5. Every 10 stored messages the Durable Object starts `SummarizeWorkflow`. The Workflow reads everything except the 10 most recent messages, asks Llama 3.3 to merge it into the existing memory note, and writes the note back. The summarized messages are then dropped from history, so the prompt stays small while the model still remembers earlier context.

## How the assignment requirements are covered

| Requirement | Where |
| --- | --- |
| **LLM** | Llama 3.3 (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) on Workers AI, called in [`src/chat-session.ts`](src/chat-session.ts) (`chat`) for replies and in [`src/summarize-workflow.ts`](src/summarize-workflow.ts) for memory summaries |
| **Workflow / coordination** | [`SummarizeWorkflow`](src/summarize-workflow.ts) runs three durable steps (load history, summarize with retries and backoff, save memory). The Worker in [`src/index.ts`](src/index.ts) routes requests to the right Durable Object, which coordinates the model call, the stream and the Workflow trigger |
| **User input via chat** | Chat UI on Cloudflare Pages in [`frontend/`](frontend/) with streamed replies, session persistence and a Clear chat button |
| **Memory or state** | [`ChatSession`](src/chat-session.ts) Durable Object stores message history, the long term memory note, sequence numbers and rate limit state. The memory note is added to the system prompt on every call |

**Reliability details**

* Input validation for session id, message length (max 2000 chars) and JSON body ([`src/validation.ts`](src/validation.ts)).
* Workers AI failures return a clean `502` before streaming starts; a failure mid stream sends an `error` event and nothing partial is saved.
* Rate limit of 8 messages per minute for each session, stored in the Durable Object (`429` with `Retry-After`).
* Clearing a chat bumps an epoch counter, so a Workflow that was already running for the old conversation cannot write stale memory into the new one. Sequence numbers make memory updates idempotent if two Workflows overlap.

## API

| Method | Path | Body / query | Response |
| --- | --- | --- | --- |
| `POST` | `/api/chat` | `{ "sessionId": "...", "message": "..." }` | `text/event-stream` with `token`, `done` and `error` events |
| `GET` | `/api/history` | `?sessionId=...` | `{ "messages": [...], "memory": "..." }` |
| `POST` | `/api/clear` | `{ "sessionId": "..." }` | `{ "ok": true }` |

## Run locally

Requirements: Node.js 18+ and a free Cloudflare account (Workers AI runs remotely even in local dev, so `wrangler` needs to be logged in).

```bash
git clone https://github.com/harrishM/cf_ai_chat_memory.git
cd cf_ai_chat_memory
npm install
npx wrangler login

# Terminal 1: Worker API on http://localhost:8787
npm run dev

# Terminal 2: chat UI on http://localhost:8788
npm run pages:dev
```

Open http://localhost:8788 and start chatting. `frontend/config.js` points the UI at `http://localhost:8787` by default.

Quick API check without the UI:

```bash
curl -N -X POST http://localhost:8787/api/chat \
  -H "content-type: application/json" \
  -d '{"sessionId":"test-session-1","message":"Hi, my name is Sam and I like hiking."}'
```

## Deploy

```bash
# 1. Deploy the Worker, Durable Object and Workflow
npm run deploy
# note the URL it prints, e.g. https://cf-ai-chat-memory.<your-subdomain>.workers.dev

# 2. Point the UI at it
#    edit frontend/config.js -> window.API_BASE = "https://cf-ai-chat-memory.<your-subdomain>.workers.dev"

# 3. Deploy the UI to Pages
npm run pages:deploy
```

For production, set `ALLOWED_ORIGIN` in `wrangler.toml` to your `pages.dev` URL instead of `*`.

## Project structure

```
src/
  index.ts               Worker entry: routing, CORS, validation errors
  chat-session.ts        ChatSession Durable Object: history, streaming, rate limit, memory
  summarize-workflow.ts  SummarizeWorkflow: long term memory updates
  validation.ts          Input validation helpers
  types.ts               Env bindings, shared types and constants
frontend/                Pages chat UI (plain HTML, CSS, JS)
wrangler.toml            Workers AI, Durable Object and Workflow bindings
PROMPTS.md               AI prompts used to build this project
```

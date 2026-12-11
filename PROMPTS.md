# AI Prompts Used

This project was built with AI-assisted coding using Claude (Anthropic). The prompts below were given to the assistant as one numbered list and implemented step by step in this order. The result was reviewed, type checked (`tsc --noEmit`) and bundled with `wrangler deploy --dry-run` before moving on.

## Prompt 1: Scaffold

> Scaffold a Cloudflare Workers project in TypeScript for an AI chat app. Include a Worker entry point, a Durable Object class for each chat session, and a wrangler.toml with the Workers AI and Durable Object bindings.

## Prompt 2: Chat with history

> Implement the ChatSession Durable Object. Store message history in Durable Object storage and expose POST /chat. On each call, append the user message, call Llama 3.3 on Workers AI (@cf/meta/llama-3.3-70b-instruct-fp8-fast) with a system prompt plus the last 20 messages, then save and return the reply.

## Prompt 3: Streaming

> Stream the model's reply with server sent events so the response shows up token by token.

## Prompt 4: Long term memory Workflow

> Add a Cloudflare Workflow that runs after every 10 messages. It should summarize the older history into a long term memory note stored in the Durable Object, and that note should be included in the system prompt.

## Prompt 5: Chat UI on Pages

> Build a minimal chat UI on Pages using plain HTML, CSS and JS. Keep a session id in localStorage, send messages to the Worker, render the streamed reply, and add a Clear chat button that resets the session.

## Prompt 6: Hardening

> Add input validation, error handling for Workers AI failures, and a simple rate limit for each session.

## Prompt 7: Documentation

> Write a README with an architecture diagram, a section mapping each assignment requirement to the code, and steps for running locally with wrangler dev and deploying.

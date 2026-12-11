import type { Env } from "./types";
import { ValidationError, readJson, validateMessage, validateSessionId } from "./validation";

export { ChatSession } from "./chat-session";
export { SummarizeWorkflow } from "./summarize-workflow";

function corsHeaders(env: Env): Record<string, string> {
  return {
    "access-control-allow-origin": env.ALLOWED_ORIGIN || "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
  };
}

function withCors(res: Response, env: Env): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(corsHeaders(env))) out.headers.set(k, v);
  return out;
}

function json(body: unknown, status: number, env: Env): Response {
  return withCors(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
    env,
  );
}

function sessionStub(env: Env, sessionId: string) {
  return env.CHAT_SESSION.get(env.CHAT_SESSION.idFromName(sessionId));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    try {
      // POST /api/chat  { sessionId, message }  ->  text/event-stream
      if (url.pathname === "/api/chat" && request.method === "POST") {
        const body = await readJson(request);
        const sessionId = validateSessionId(body.sessionId);
        const message = validateMessage(body.message);
        const res = await sessionStub(env, sessionId).chat(sessionId, message);
        return withCors(res, env);
      }

      // GET /api/history?sessionId=...
      if (url.pathname === "/api/history" && request.method === "GET") {
        const sessionId = validateSessionId(url.searchParams.get("sessionId"));
        return json(await sessionStub(env, sessionId).history(), 200, env);
      }

      // POST /api/clear  { sessionId }
      if (url.pathname === "/api/clear" && request.method === "POST") {
        const body = await readJson(request);
        const sessionId = validateSessionId(body.sessionId);
        await sessionStub(env, sessionId).clear();
        return json({ ok: true }, 200, env);
      }

      if (url.pathname === "/" || url.pathname === "/api/health") {
        return json({ ok: true, service: "cf-ai-chat-memory" }, 200, env);
      }

      return json({ error: "Not found" }, 404, env);
    } catch (err) {
      if (err instanceof ValidationError) {
        return json({ error: err.message }, 400, env);
      }
      console.error("Unhandled error", err);
      return json({ error: "Internal error" }, 500, env);
    }
  },
} satisfies ExportedHandler<Env>;

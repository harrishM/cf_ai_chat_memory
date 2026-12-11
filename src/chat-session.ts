import { DurableObject } from "cloudflare:workers";
import {
  CONTEXT_WINDOW,
  KEEP_RECENT,
  MODEL,
  SUMMARIZE_EVERY,
  type ChatMessage,
  type Env,
  type SummaryInput,
} from "./types";

// Simple per session rate limit: at most RATE_LIMIT messages per RATE_WINDOW_MS
const RATE_LIMIT = 8;
const RATE_WINDOW_MS = 60_000;

const SYSTEM_PROMPT =
  "You are a helpful, concise assistant running on Cloudflare Workers AI. " +
  "Answer clearly, use short paragraphs, and say so when you are not sure about something.";

// A stored message plus a sequence number, so the memory Workflow can tell exactly what it summarized
interface StoredMessage extends ChatMessage {
  seq: number;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

// Pull the text token out of one Workers AI stream chunk (handles both response formats)
function tokenFrom(payload: string): string {
  try {
    const obj = JSON.parse(payload);
    if (typeof obj.response === "string") return obj.response;
    const delta = obj.choices?.[0]?.delta?.content;
    return typeof delta === "string" ? delta : "";
  } catch {
    return "";
  }
}

export class ChatSession extends DurableObject<Env> {
  private async getMessages(): Promise<StoredMessage[]> {
    return (await this.ctx.storage.get<StoredMessage[]>("messages")) ?? [];
  }

  private async getMemory(): Promise<string> {
    return (await this.ctx.storage.get<string>("memory")) ?? "";
  }

  private async getEpoch(): Promise<number> {
    return (await this.ctx.storage.get<number>("epoch")) ?? 0;
  }

  // Sliding window rate limit stored in the Durable Object
  private async checkRateLimit(): Promise<number> {
    const now = Date.now();
    const recent = ((await this.ctx.storage.get<number[]>("rate")) ?? []).filter(
      (t) => now - t < RATE_WINDOW_MS,
    );
    if (recent.length >= RATE_LIMIT) {
      return Math.ceil((RATE_WINDOW_MS - (now - recent[0])) / 1000);
    }
    recent.push(now);
    await this.ctx.storage.put("rate", recent);
    return 0;
  }

  private buildPrompt(memory: string, history: StoredMessage[], userText: string) {
    const system = memory
      ? `${SYSTEM_PROMPT}\n\nLong term memory from earlier in this conversation:\n${memory}`
      : SYSTEM_PROMPT;
    const recent = history.slice(-(CONTEXT_WINDOW - 1)).map(({ role, content }) => ({ role, content }));
    return [{ role: "system", content: system }, ...recent, { role: "user", content: userText }];
  }

  // POST /chat: streams the model reply as server sent events, then saves both messages
  async chat(sessionId: string, userText: string): Promise<Response> {
    const retryAfter = await this.checkRateLimit();
    if (retryAfter > 0) {
      return json(
        { error: `Too many messages. Try again in ${retryAfter}s.` },
        429,
        { "retry-after": String(retryAfter) },
      );
    }

    await this.ctx.storage.put("sessionId", sessionId);
    const [history, memory] = await Promise.all([this.getMessages(), this.getMemory()]);
    const messages = this.buildPrompt(memory, history, userText);

    let aiStream: ReadableStream<Uint8Array>;
    try {
      aiStream = (await this.env.AI.run(MODEL, {
        messages,
        stream: true,
        max_tokens: 1024,
      } as never)) as unknown as ReadableStream<Uint8Array>;
    } catch (err) {
      console.error("Workers AI call failed", err);
      return json({ error: "The AI model is unavailable right now. Please try again." }, 502);
    }

    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();

    const pump = async () => {
      const reader = aiStream.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let reply = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (payload === "[DONE]") continue;
            const token = tokenFrom(payload);
            if (token) {
              reply += token;
              await writer.write(encoder.encode(sse("token", { token })));
            }
          }
        }

        if (!reply.trim()) {
          await writer.write(encoder.encode(sse("error", { error: "The model returned an empty reply." })));
          return;
        }

        const count = await this.saveTurn(userText, reply);
        await writer.write(encoder.encode(sse("done", { count })));

        if (count % SUMMARIZE_EVERY === 0) {
          await this.startSummary(sessionId);
        }
      } catch (err) {
        console.error("Streaming failed", err);
        await writer.write(encoder.encode(sse("error", { error: "The reply was interrupted. Please try again." })));
      } finally {
        await writer.close();
      }
    };

    this.ctx.waitUntil(pump());

    return new Response(readable, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      },
    });
  }

  // Save the user message and the full reply only after the stream succeeded
  private async saveTurn(userText: string, reply: string): Promise<number> {
    const messages = await this.getMessages();
    const nextSeq = ((await this.ctx.storage.get<number>("seq")) ?? 0) + 1;
    const now = Date.now();
    messages.push(
      { role: "user", content: userText, ts: now, seq: nextSeq },
      { role: "assistant", content: reply, ts: now, seq: nextSeq + 1 },
    );
    const count = ((await this.ctx.storage.get<number>("count")) ?? 0) + 2;
    await this.ctx.storage.put({ messages, seq: nextSeq + 1, count });
    return count;
  }

  private async startSummary(sessionId: string): Promise<void> {
    try {
      const epoch = await this.getEpoch();
      await this.env.SUMMARIZE_WORKFLOW.create({ params: { sessionId, epoch } });
    } catch (err) {
      // Memory is a nice to have; a failed Workflow start should never break the chat
      console.error("Could not start summarize Workflow", err);
    }
  }

  // GET /history: messages shown in the UI plus the current memory note
  async history(): Promise<{ messages: ChatMessage[]; memory: string }> {
    const [messages, memory] = await Promise.all([this.getMessages(), this.getMemory()]);
    return { messages: messages.map(({ role, content, ts }) => ({ role, content, ts })), memory };
  }

  // POST /clear: wipe the session; bumping the epoch makes any running Workflow discard its result
  async clear(): Promise<void> {
    const epoch = (await this.getEpoch()) + 1;
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.put("epoch", epoch);
  }

  // Called by the Workflow: everything except the most recent messages gets summarized
  async getSummaryInput(): Promise<SummaryInput & { throughSeq: number }> {
    const [messages, memory, epoch] = await Promise.all([
      this.getMessages(),
      this.getMemory(),
      this.getEpoch(),
    ]);
    const older = messages.slice(0, Math.max(0, messages.length - KEEP_RECENT));
    return {
      epoch,
      memory,
      olderMessages: older.map(({ role, content, ts }) => ({ role, content, ts })),
      throughSeq: older.length ? older[older.length - 1].seq : 0,
    };
  }

  // Called by the Workflow: store the new memory note and drop the messages it now covers
  async applySummary(epoch: number, memory: string, throughSeq: number): Promise<boolean> {
    if (epoch !== (await this.getEpoch())) return false;
    const lastApplied = (await this.ctx.storage.get<number>("memorySeq")) ?? 0;
    if (throughSeq <= lastApplied) return false;
    const messages = (await this.getMessages()).filter((m) => m.seq > throughSeq);
    await this.ctx.storage.put({ memory, messages, memorySeq: throughSeq });
    return true;
  }
}

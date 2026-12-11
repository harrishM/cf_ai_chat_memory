import type { ChatSession } from "./chat-session";

// Bindings declared in wrangler.toml
export interface Env {
  AI: Ai;
  CHAT_SESSION: DurableObjectNamespace<ChatSession>;
  SUMMARIZE_WORKFLOW: Workflow<SummarizeParams>;
  ALLOWED_ORIGIN: string;
}

export type Role = "user" | "assistant";

export interface ChatMessage {
  role: Role;
  content: string;
  ts: number;
}

// Input passed to the summarize Workflow
export interface SummarizeParams {
  sessionId: string;
  epoch: number;
}

// What the Workflow reads from the Durable Object before summarizing
export interface SummaryInput {
  epoch: number;
  memory: string;
  olderMessages: ChatMessage[];
}

export const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

// How many recent messages go into each model call
export const CONTEXT_WINDOW = 20;

// Run the memory Workflow every N stored messages
export const SUMMARIZE_EVERY = 10;

// Messages kept verbatim after a summary; everything older is folded into memory
export const KEEP_RECENT = 10;

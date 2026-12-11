import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { MODEL, type Env, type SummarizeParams } from "./types";

const SUMMARY_PROMPT =
  "You maintain a long term memory note for a chat assistant. " +
  "Merge the existing note with the new conversation excerpt into one updated note. " +
  "Keep facts about the user, their goals, preferences, decisions and open questions. " +
  "Drop small talk. Write at most 12 short bullet points. Reply with the note only.";

// Runs every 10 stored messages: folds older history into a memory note kept in the Durable Object
export class SummarizeWorkflow extends WorkflowEntrypoint<Env, SummarizeParams> {
  async run(event: WorkflowEvent<SummarizeParams>, step: WorkflowStep) {
    const { sessionId, epoch } = event.payload;
    const stub = () => this.env.CHAT_SESSION.get(this.env.CHAT_SESSION.idFromName(sessionId));

    // Step 1: read what needs summarizing (durable, so a retry will not reread a changed session)
    const input = await step.do("load history", async () => {
      const data = await stub().getSummaryInput();
      return {
        epoch: data.epoch,
        memory: data.memory,
        throughSeq: data.throughSeq,
        transcript: data.olderMessages.map((m) => `${m.role}: ${m.content}`).join("\n"),
      };
    });

    if (input.epoch !== epoch || !input.transcript) {
      return { skipped: true };
    }

    // Step 2: ask Llama 3.3 for the updated note, with retries if Workers AI is busy
    const note = await step.do(
      "summarize",
      { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "2 minutes" },
      async () => {
        const result = (await this.env.AI.run(MODEL, {
          messages: [
            { role: "system", content: SUMMARY_PROMPT },
            {
              role: "user",
              content: `Existing note:\n${input.memory || "(empty)"}\n\nNew conversation excerpt:\n${input.transcript}`,
            },
          ],
          max_tokens: 512,
        } as never)) as { response?: string };
        const text = result.response?.trim();
        if (!text) throw new Error("empty summary");
        return text;
      },
    );

    // Step 3: write the note back; the Durable Object ignores it if the chat was cleared meanwhile
    const applied = await step.do("save memory", async () =>
      stub().applySummary(input.epoch, note, input.throughSeq),
    );

    return { applied, throughSeq: input.throughSeq };
  }
}

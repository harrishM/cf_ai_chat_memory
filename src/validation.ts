export const MAX_MESSAGE_CHARS = 2000;

const SESSION_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

export class ValidationError extends Error {}

export function validateSessionId(value: unknown): string {
  if (typeof value !== "string" || !SESSION_ID_RE.test(value)) {
    throw new ValidationError("sessionId must be 8 to 64 letters, digits or dashes");
  }
  return value;
}

export function validateMessage(value: unknown): string {
  if (typeof value !== "string") {
    throw new ValidationError("message must be a string");
  }
  const text = value.trim();
  if (text.length === 0) {
    throw new ValidationError("message cannot be empty");
  }
  if (text.length > MAX_MESSAGE_CHARS) {
    throw new ValidationError(`message cannot be longer than ${MAX_MESSAGE_CHARS} characters`);
  }
  return text;
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) {
    throw new ValidationError("Content-Type must be application/json");
  }
  try {
    const body = await request.json();
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      throw new ValidationError("body must be a JSON object");
    }
    return body as Record<string, unknown>;
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError("body is not valid JSON");
  }
}

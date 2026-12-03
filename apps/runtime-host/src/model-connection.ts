import { requiredRecord, requiredString } from "./request-values.js";
import { CONTROL_PROTOCOL_MAX_LINE_BYTES } from "@sovereign/control-plane-contract";

/** Local Shell control only. Endpoint and credential come from trusted host startup. */
export async function requestModel(
  method: "model.list" | "model.text",
  params: unknown,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<unknown> {
  const configured = environment.SCR_MODEL_BASE_URL;
  if (!configured) throw new Error("Model connection is not configured (SCR_MODEL_BASE_URL).");
  const base = new URL(configured);
  const local = ["127.0.0.1", "[::1]", "localhost"].includes(base.hostname);
  if ((base.protocol !== "https:" && !(base.protocol === "http:" && local)) ||
      base.username || base.password || base.search || base.hash) {
    throw new Error("Model endpoint requires HTTPS or loopback HTTP, without embedded credentials.");
  }
  let body: string | undefined;
  if (method === "model.text") {
    const input = requiredRecord(params, "Model text parameters");
    if (Object.keys(input).some(key => !["model", "text"].includes(key))) {
      throw new Error("Model text accepts only model and text.");
    }
    body = JSON.stringify({
      model: requiredString(input.model, "Model id", 256),
      messages: [{ role: "user", content: requiredString(input.text, "Model text", 32_768) }],
      stream: false,
    });
  }
  const endpoint = new URL(base.href.replace(/\/$/u, "") +
    (method === "model.list" ? "/models" : "/chat/completions"));
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (environment.SCR_MODEL_API_KEY) headers.Authorization = `Bearer ${environment.SCR_MODEL_API_KEY}`;
  let payload: unknown;
  try {
    const response = await fetch(endpoint, {
      method: body === undefined ? "GET" : "POST", headers,
      ...(body === undefined ? {} : { body }),
      redirect: "error", signal: AbortSignal.timeout(310_000),
    });
    if (!response.ok) throw new Error();
    // Keep the local control response below its existing protocol line limit.
    const reader = response.body?.getReader();
    if (!reader) throw new Error();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > CONTROL_PROTOCOL_MAX_LINE_BYTES) throw new Error();
        chunks.push(value);
      }
    } finally { await reader.cancel(); }
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    // Provider errors can contain credentials or request contents.
    throw new Error("Model request failed; check the configured provider locally.");
  }
  const result = requiredRecord(payload, "Model response");
  if (method === "model.list") {
    if (!Array.isArray(result.data)) throw new Error("Model list response is invalid.");
    return { models: result.data.map(item => ({ id: requiredString(requiredRecord(item, "Model").id, "Model id", 256) })) };
  }
  const choice = Array.isArray(result.choices) ? result.choices[0] : undefined;
  const message = requiredRecord(requiredRecord(choice, "Model choice").message, "Model message");
  if (typeof message.content !== "string" || message.tool_calls !== undefined) {
    throw new Error("Model response must contain text without tool calls.");
  }
  return { text: message.content };
}

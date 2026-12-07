export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Binary input for a request. `data` is base64 (no `data:` prefix). Sent as OpenAI-style content parts:
 * images as `image_url` with a data URL, documents as `file` with `file_data` (data URL).
 */
export interface Attachment {
  kind: "image" | "document";
  mimeType: string;
  /** Base64-encoded bytes. */
  data: string;
  /** Documents only: filename hint some APIs require. Defaults to "document". */
  name?: string | undefined;
}

export interface ProviderRequest {
  model: string;
  system: string;
  user: string;
  /** When absent or empty the request body is identical to a text-only request. */
  attachments?: Attachment[] | undefined;
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  timeoutMs: number;
  maxOutputTokens?: number | undefined;
  /** Overrides the provider's own fetch when set (gateway injection). */
  fetch?: FetchLike | undefined;
}

/** `exhausted` is a quota or billing failure (A-009): the provider is out of quota or money, so retrying now cannot help. */
export type ProviderErrorKind = "timeout" | "network" | "http_429" | "http_5xx" | "http_4xx" | "bad_response" | "exhausted";

export type ProviderResult =
  | { ok: true; content: string; tokensIn: number; tokensOut: number }
  | { ok: false; kind: ProviderErrorKind; status?: number; retryAfterMs?: number };

/**
 * Events of a streaming completion. The generator never throws: a failure is the final `error` event.
 * `delta` events carry raw text fragments of the (JSON) reply; `done` carries usage and ends the stream.
 */
export type ProviderStreamEvent =
  | { type: "delta"; text: string }
  | { type: "done"; tokensIn: number; tokensOut: number }
  | { type: "error"; kind: ProviderErrorKind; status?: number; retryAfterMs?: number };

export interface Provider {
  name: string;
  /** False when no API key is configured; the gateway skips such providers. */
  available: boolean;
  complete(req: ProviderRequest): Promise<ProviderResult>;
  /** SSE streaming (`stream: true`). Absent on providers that cannot stream. `timeoutMs` is an idle timeout here. */
  stream?(req: ProviderRequest): AsyncGenerator<ProviderStreamEvent, void, void>;
}

export interface OpenAICompatibleOptions {
  name: string;
  baseUrl: string;
  apiKey: string | undefined;
  extraHeaders?: Record<string, string>;
  /** Extra top-level body fields (e.g. OpenRouter privacy routing). */
  extraBody?: Record<string, unknown>;
  /**
   * How the JSON shape is requested. "json_schema" sends the schema as a strict response_format; "json_object"
   * is for APIs that only guarantee valid JSON, so the schema is put in the system prompt instead.
   */
  structured?: "json_schema" | "json_object";
  fetch?: FetchLike | undefined;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/**
 * Milliseconds until a 429 may be retried, from the `Retry-After` response header (seconds or an HTTP date).
 * Undefined when the header is absent or unparsable; the caller decides the fallback backoff.
 */
function retryAfterMs(headers: Headers): number | undefined {
  const raw = headers.get("retry-after");
  if (raw === null) return undefined;
  const s = raw.trim();
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const at = Date.parse(s);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/** A short-window limit clears in seconds, whatever else the body says (Gemini's per-minute 429 also says "check your plan and billing details"). */
const SHORT_WINDOW = /per[ _-]?(minute|second)|too many requests/i;
/** A bare "rate limit" is transient unless the body names a daily or monthly cap (OpenRouter words its daily cap as "Rate limit exceeded: free-models-per-day"). */
const RATE_LIMIT = /rate[ _-]?limit/i;
const LONG_WINDOW = /per[ _-]?(day|month)|daily|monthly/i;
/** Words that mean money or a hard cap. */
const HARD_LIMIT = /insufficient_quota|credit balance|billing|out of credits?|run out of|payment required|credits? (exhausted|depleted)|per[ _-]?day|daily|monthly/i;
/** "quota" alone, without a short window. */
const SOFT_LIMIT = /quota/i;
/** Billing text that is a plain `insufficient_quota`, a disabled billing account or Gemini's FAILED_PRECONDITION about billing. */
const BILLING_ERROR = /insufficient_quota|billing[ _-]?(is[ _-]?)?(disabled|not (enabled|active))|FAILED_PRECONDITION[\s\S]*billing|billing[\s\S]*FAILED_PRECONDITION/i;

/**
 * Tells a provider that is out of quota or money from one that is busy (A-009). 402 always counts. A 429 with a short-window
 * signal (per minute or second, rate limit, too many requests) is transient whatever else it says; otherwise it counts when
 * its body names billing, credits, quota or a daily or monthly cap. A 400, 401 or 403 counts only for an explicit billing
 * error. The body is only read here: it is never stored or logged.
 */
export function classifyHttpFailure(status: number, body: string): ProviderErrorKind {
  if (status === 402) return "exhausted";
  if (status === 429) {
    if (SHORT_WINDOW.test(body) || (RATE_LIMIT.test(body) && !LONG_WINDOW.test(body))) return "http_429";
    return HARD_LIMIT.test(body) || SOFT_LIMIT.test(body) ? "exhausted" : "http_429";
  }
  if ((status === 400 || status === 401 || status === 403) && BILLING_ERROR.test(body)) return "exhausted";
  return status >= 500 ? "http_5xx" : "http_4xx";
}

/** The start of an error body: enough to classify, and a bound on what a hostile server can make us read. */
async function errorBody(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 2000);
  } catch {
    // An unreadable body only loses the quota check; the status alone still classifies the failure.
    return "";
  }
}

function userContent(req: ProviderRequest): string | Record<string, unknown>[] {
  if (!req.attachments || req.attachments.length === 0) return req.user;
  return [
    { type: "text", text: req.user },
    ...req.attachments.map((a) => {
      const url = `data:${a.mimeType};base64,${a.data}`;
      return a.kind === "image"
        ? { type: "image_url", image_url: { url } }
        : { type: "file", file: { filename: a.name ?? "document", file_data: url } };
    }),
  ];
}

export function openAICompatibleProvider(opts: OpenAICompatibleOptions): Provider {
  const jsonObject = opts.structured === "json_object";
  const headers = (): Record<string, string> => ({
    "content-type": "application/json",
    authorization: `Bearer ${opts.apiKey ?? ""}`,
    ...opts.extraHeaders,
  });
  const body = (req: ProviderRequest, streaming: boolean): string =>
    JSON.stringify({
      model: req.model,
      messages: [
        { role: "system", content: jsonObject ? `${req.system}

Respond with one JSON object that matches this JSON Schema exactly:
${JSON.stringify(req.jsonSchema)}` : req.system },
        { role: "user", content: userContent(req) },
      ],
      response_format: jsonObject
        ? { type: "json_object" }
        : { type: "json_schema", json_schema: { name: req.schemaName, schema: req.jsonSchema, strict: true } },
      ...(req.maxOutputTokens !== undefined && { max_tokens: req.maxOutputTokens }),
      ...(streaming && { stream: true, stream_options: { include_usage: true } }),
      ...opts.extraBody,
    });
  const httpError = async (res: Response): Promise<{ kind: ProviderErrorKind; status: number; retryAfterMs?: number }> => {
    // 4xx bodies only: a 5xx is transient whatever it says.
    const kind = classifyHttpFailure(res.status, res.status >= 500 ? "" : await errorBody(res));
    const wait = retryAfterMs(res.headers);
    return { kind, status: res.status, ...(wait === undefined ? {} : { retryAfterMs: wait }) };
  };
  return {
    name: opts.name,
    available: Boolean(opts.apiKey),
    async complete(req) {
      const doFetch: FetchLike = req.fetch ?? opts.fetch ?? ((i, init) => fetch(i, init));
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, req.timeoutMs);
      try {
        const res = await doFetch(opts.baseUrl, {
          method: "POST",
          signal: controller.signal,
          headers: headers(),
          body: body(req, false),
        });
        if (!res.ok) return { ok: false, ...(await httpError(res)) };
        const data: unknown = await res.json();
        const d = data as {
          choices?: { message?: { content?: unknown } }[];
          usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
        };
        const content = d.choices?.[0]?.message?.content;
        if (typeof content !== "string") return { ok: false, kind: "bad_response" };
        return {
          ok: true,
          content,
          tokensIn: num(d.usage?.prompt_tokens),
          tokensOut: num(d.usage?.completion_tokens),
        };
      } catch {
        return { ok: false, kind: controller.signal.aborted ? "timeout" : "network" };
      } finally {
        clearTimeout(timer);
      }
    },
    async *stream(req) {
      const doFetch: FetchLike = req.fetch ?? opts.fetch ?? ((i, init) => fetch(i, init));
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          controller.abort();
        }, req.timeoutMs);
      };
      arm();
      let reader: { read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>; cancel(): Promise<void> } | undefined;
      try {
        const res = await doFetch(opts.baseUrl, {
          method: "POST",
          signal: controller.signal,
          headers: headers(),
          body: body(req, true),
        });
        if (!res.ok) {
          yield { type: "error", ...(await httpError(res)) };
          return;
        }
        if (!res.body) {
          yield { type: "error", kind: "bad_response" };
          return;
        }
        const rd = res.body.getReader() as NonNullable<typeof reader>;
        reader = rd;
        const decoder = new TextDecoder();
        let buf = "";
        let tokensIn = 0;
        let tokensOut = 0;
        const seen = { content: false };
        let finished = false;
        const handle = (line: string): ProviderStreamEvent | "done" | undefined => {
          if (!line.startsWith("data:")) return undefined;
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") return "done";
          let j: {
            choices?: { delta?: { content?: unknown } }[];
            usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
          };
          try {
            j = JSON.parse(payload) as typeof j;
          } catch {
            return { type: "error", kind: "bad_response" };
          }
          if (j.usage) {
            tokensIn = num(j.usage.prompt_tokens);
            tokensOut = num(j.usage.completion_tokens);
          }
          const text = j.choices?.[0]?.delta?.content;
          if (typeof text === "string" && text !== "") {
            seen.content = true;
            return { type: "delta", text };
          }
          return undefined;
        };
        while (!finished) {
          const { done, value } = await rd.read();
          arm();
          if (value) buf += decoder.decode(value, { stream: !done });
          if (done) buf += "\n";
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl).replace(/\r$/, "");
            buf = buf.slice(nl + 1);
            const ev = handle(line);
            if (ev === "done") {
              finished = true;
              break;
            }
            if (ev) {
              yield ev;
              if (ev.type === "error") return;
            }
          }
          if (done) finished = true;
        }
        if (!seen.content) yield { type: "error", kind: "bad_response" };
        else yield { type: "done", tokensIn, tokensOut };
      } catch {
        yield { type: "error", kind: controller.signal.aborted ? "timeout" : "network" };
      } finally {
        clearTimeout(timer);
        controller.abort();
        reader?.cancel().catch(() => undefined);
      }
    },
  };
}

export const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
export const CLEANAPIS_URL = "https://cleanapis.com/v1/chat/completions";
export const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

export function createDefaultProviders(
  env: Record<string, string | undefined>,
  fetchImpl?: FetchLike,
): Provider[] {
  return [
    openAICompatibleProvider({
      name: "openrouter",
      baseUrl: OPENROUTER_URL,
      apiKey: env.OPENROUTER_API_KEY,
      // Privacy: never route to providers that train on our data.
      extraBody: { provider: { data_collection: "deny" } },
      fetch: fetchImpl,
    }),
    openAICompatibleProvider({
      name: "cleanapis",
      baseUrl: CLEANAPIS_URL,
      apiKey: env.CLEANAPIS_API_KEY,
      structured: "json_object",
      fetch: fetchImpl,
    }),
    openAICompatibleProvider({
      name: "gemini",
      baseUrl: GEMINI_URL,
      apiKey: env.GEMINI_API_KEY,
      fetch: fetchImpl,
    }),
  ];
}

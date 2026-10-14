export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface ProviderRequest {
  model: string;
  system: string;
  user: string;
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  timeoutMs: number;
  maxOutputTokens?: number | undefined;
  /** Overrides the provider's own fetch when set (gateway injection). */
  fetch?: FetchLike | undefined;
}

export type ProviderErrorKind = "timeout" | "network" | "http_429" | "http_5xx" | "http_4xx" | "bad_response";

export type ProviderResult =
  | { ok: true; content: string; tokensIn: number; tokensOut: number }
  | { ok: false; kind: ProviderErrorKind; status?: number; retryAfterMs?: number };

export interface Provider {
  name: string;
  /** False when no API key is configured; the gateway skips such providers. */
  available: boolean;
  complete(req: ProviderRequest): Promise<ProviderResult>;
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

export function openAICompatibleProvider(opts: OpenAICompatibleOptions): Provider {
  const jsonObject = opts.structured === "json_object";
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
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${opts.apiKey ?? ""}`,
            ...opts.extraHeaders,
          },
          body: JSON.stringify({
            model: req.model,
            messages: [
              { role: "system", content: jsonObject ? `${req.system}

Respond with one JSON object that matches this JSON Schema exactly:
${JSON.stringify(req.jsonSchema)}` : req.system },
              { role: "user", content: req.user },
            ],
            response_format: jsonObject
              ? { type: "json_object" }
              : { type: "json_schema", json_schema: { name: req.schemaName, schema: req.jsonSchema, strict: true } },
            ...(req.maxOutputTokens !== undefined && { max_tokens: req.maxOutputTokens }),
            ...opts.extraBody,
          }),
        });
        if (!res.ok) {
          const kind: ProviderErrorKind =
            res.status === 429 ? "http_429" : res.status >= 500 ? "http_5xx" : "http_4xx";
          const wait = retryAfterMs(res.headers);
          return { ok: false, kind, status: res.status, ...(wait === undefined ? {} : { retryAfterMs: wait }) };
        }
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

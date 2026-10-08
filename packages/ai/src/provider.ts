export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface ProviderRequest {
  model: string;
  system: string;
  user: string;
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  timeoutMs: number;
  /** Overrides the provider's own fetch when set (gateway injection). */
  fetch?: FetchLike | undefined;
}

export type ProviderErrorKind = "timeout" | "network" | "http_429" | "http_5xx" | "http_4xx" | "bad_response";

export type ProviderResult =
  | { ok: true; content: string; tokensIn: number; tokensOut: number }
  | { ok: false; kind: ProviderErrorKind; status?: number };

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
  fetch?: FetchLike | undefined;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export function openAICompatibleProvider(opts: OpenAICompatibleOptions): Provider {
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
              { role: "system", content: req.system },
              { role: "user", content: req.user },
            ],
            response_format: {
              type: "json_schema",
              json_schema: { name: req.schemaName, schema: req.jsonSchema, strict: true },
            },
            ...opts.extraBody,
          }),
        });
        if (!res.ok) {
          const kind: ProviderErrorKind =
            res.status === 429 ? "http_429" : res.status >= 500 ? "http_5xx" : "http_4xx";
          return { ok: false, kind, status: res.status };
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
      name: "gemini",
      baseUrl: GEMINI_URL,
      apiKey: env.GEMINI_API_KEY,
      fetch: fetchImpl,
    }),
  ];
}

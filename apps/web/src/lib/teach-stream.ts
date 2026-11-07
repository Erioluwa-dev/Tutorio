import type { LearningService } from "@tutorio/learning";
import { z } from "zod";
import type { TeachEvent } from "./teach-events";
import { friendlyMessage, shouldRefresh, signedOutMessage, type SessionLike } from "./learning-actions";

const sessionIdSchema = z.string().trim().min(1).max(200);

const NDJSON = { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store, no-transform", "x-content-type-options": "nosniff" };

function problem(status: number, message: string): Response {
  return Response.json({ error: message }, { status, headers: { "cache-control": "no-store" } });
}

/**
 * Same-origin check for the POST route (defence in depth beyond the SameSite session cookie): a browser always sends
 * Origin on a cross-site POST, so a present Origin must match the request's own host. A missing Origin (same-origin
 * fetch in some browsers, server-to-server) is allowed; authentication still applies.
 */
export function isSameOrigin(request: Pick<Request, "url" | "headers">): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  try {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host;
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export interface TeachDeps {
  learning: LearningService;
  getSession: () => Promise<SessionLike | null>;
}

/**
 * Authenticates like the server actions (the user id comes only from the server-side session), checks that the
 * session belongs to that user before anything is generated, then streams the pending explanation.
 */
export async function teachStreamFlow(deps: TeachDeps, sessionId: unknown, signal: AbortSignal): Promise<Response> {
  const session = await deps.getSession();
  if (session === null) return problem(401, signedOutMessage);
  const sid = sessionIdSchema.safeParse(sessionId);
  if (!sid.success) return problem(400, friendlyMessage("not_found"));
  const userId = session.user.id;

  const owned = await deps.learning.getView(userId, sid.data);
  if (!owned.ok) return problem(owned.error.code === "not_found" ? 404 : 400, friendlyMessage(owned.error.code));

  const encoder = new TextEncoder();
  const stop = new AbortController();
  const onAbort = () => {
    stop.abort();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const state = { open: true };
      const send = (event: TeachEvent) => {
        if (!state.open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // The client went away; stop generating and saving.
          state.open = false;
          stop.abort();
        }
      };
      try {
        const result = await deps.learning.streamExplanation(userId, sid.data, {
          onText: (text) => {
            send({ t: "text", text });
          },
          onDiscard: () => {
            send({ t: "discard" });
          },
          signal: stop.signal,
        });
        if (result.ok) send({ t: "done" });
        else send({ t: "error", message: friendlyMessage(result.error.code), refresh: shouldRefresh(result.error.code) });
      } catch {
        // Never forward internals; the saved step is untouched, so Retry is safe.
        send({ t: "error", message: "Something went wrong. Please try again.", refresh: false });
      } finally {
        signal.removeEventListener("abort", onAbort);
        if (state.open) controller.close();
      }
    },
    cancel() {
      stop.abort();
    },
  });
  return new Response(body, { headers: NDJSON });
}

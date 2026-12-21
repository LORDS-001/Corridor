// The REST API. Holds no secrets of payers or payees: it quotes, reports
// progress, and starts payouts that the chain itself limits.
import { createServer, type IncomingMessage, type Server, STATUS_CODES } from "node:http";

const MAX_BODY = 10_000;

/** An error whose message is safe and useful to show the caller. */
export class BadRequest extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface Call {
  params: string[];
  query: URLSearchParams;
  body: Record<string, unknown>;
}
export type Route = [method: string, path: RegExp, handle: (call: Call) => Promise<unknown>];

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  let text = "";
  for await (const chunk of request) {
    text += chunk;
    if (text.length > MAX_BODY) throw new BadRequest("The body is too large", 413);
  }
  try {
    const body = JSON.parse(text || "{}");
    if (typeof body === "object" && body !== null && !Array.isArray(body)) return body;
  } catch {
    // reported below
  }
  throw new BadRequest("The body must be a JSON object");
}

export function serve(
  routes: Route[],
  log: (event: string, fields: Record<string, unknown>) => void,
): Server {
  return createServer(async (request, response) => {
    const started = Date.now();
    const url = new URL(request.url ?? "/", "http://localhost");
    const answer = (status: number, body?: unknown) => {
      response.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
        // Public data and no cookies, so any site may call it.
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "content-type",
      });
      response.end(body === undefined ? undefined : JSON.stringify(body));
      log("http", { method: request.method, path: url.pathname, status, ms: Date.now() - started });
    };
    if (request.method === "OPTIONS") return answer(204);
    try {
      const matching = routes.filter(([, path]) => path.test(url.pathname));
      const route = matching.find(([method]) => method === request.method);
      if (!route) {
        const status = matching.length ? 405 : 404;
        throw new BadRequest(STATUS_CODES[status]!, status);
      }
      const body = request.method === "POST" ? await readBody(request) : {};
      const params = route[1].exec(url.pathname)!.slice(1);
      answer(200, await route[2]({ params, query: url.searchParams, body }));
    } catch (e) {
      const known = e instanceof BadRequest;
      if (!known) log("error", { path: url.pathname, error: String(e) });
      answer(known ? e.status : 502, {
        error: known ? e.message : "The anchor or the network did not answer. Try again shortly.",
      });
    }
  });
}

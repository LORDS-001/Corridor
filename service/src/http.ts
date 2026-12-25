// The REST API. Holds no secrets of payers or payees: it quotes, reports
// progress, and starts payouts that the chain itself limits.
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
  STATUS_CODES,
} from "node:http";

const MAX_BODY = 10_000;

/** An error whose message is safe and useful to show the caller. */
export class BadRequest extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** An answer other than 200 with JSON, such as x402's 402 with its headers. */
export class Reply {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Record<string, string>;
  constructor(status: number, body: unknown, headers: Record<string, string> = {}) {
    this.status = status;
    this.body = body;
    this.headers = headers;
  }
}

export interface Call {
  params: string[];
  query: URLSearchParams;
  body: Record<string, unknown>;
  headers: IncomingHttpHeaders;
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

export interface ServeOptions {
  /** Answers every path outside /v1. */
  app?(request: IncomingMessage, response: ServerResponse, path: string): void;
  /** Whether a client may make another call. Calls that reach the anchor or the ledger cost more. */
  allow?(client: string, cost: number): boolean;
  /** The header in which the proxy in front of us puts the visitor's address. */
  clientHeader?: string;
}

const costOf = (method: string | undefined, path: string) =>
  method === "POST" || path.endsWith("/x402") ? 10 : path === "/v1/quotes" ? 5 : 1;

export function serve(
  routes: Route[],
  log: (event: string, fields: Record<string, unknown>) => void,
  { app, allow, clientHeader }: ServeOptions = {},
): Server {
  return createServer(async (request, response) => {
    const started = Date.now();
    const url = new URL(request.url ?? "/", "http://localhost");
    const answer = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
        // Public data and no cookies, so any site may call it.
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "content-type, payment-signature",
        "access-control-expose-headers": "payment-required, payment-response",
        ...headers,
      });
      response.end(body === undefined ? undefined : JSON.stringify(body));
      log("http", { method: request.method, path: url.pathname, status, ms: Date.now() - started });
    };
    const { pathname } = url;
    if (app && !pathname.startsWith("/v1/") && /^(GET|HEAD)$/.test(request.method ?? "")) {
      return app(request, response, pathname);
    }
    if (request.method === "OPTIONS") return answer(204);
    try {
      const named = clientHeader && request.headers[clientHeader];
      const client = String(named || request.socket.remoteAddress);
      if (allow && !allow(client, costOf(request.method, pathname))) {
        throw new BadRequest("Too many requests. Wait a minute and try again.", 429);
      }
      const matching = routes.filter(([, path]) => path.test(pathname));
      const route = matching.find(([method]) => method === request.method);
      if (!route) {
        const status = matching.length ? 405 : 404;
        throw new BadRequest(STATUS_CODES[status]!, status);
      }
      const body = request.method === "POST" ? await readBody(request) : {};
      const params = route[1].exec(pathname)!.slice(1);
      const result = await route[2]({
        params,
        query: url.searchParams,
        body,
        headers: request.headers,
      });
      if (result instanceof Reply) answer(result.status, result.body, result.headers);
      else answer(200, result);
    } catch (e) {
      const known = e instanceof BadRequest;
      if (!known) log("error", { path: url.pathname, error: String(e) });
      answer(known ? e.status : 502, {
        error: known ? e.message : "The anchor or the network did not answer. Try again shortly.",
      });
    }
  });
}

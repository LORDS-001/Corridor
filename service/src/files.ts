// Serves the built web app next to the API, so that one address runs it all.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { gzipSync } from "node:zlib";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};
const COMPRESSED = new Set([".html", ".js", ".css", ".svg"]);
/** For every page. Nothing may frame the app: a hidden frame could steal a click on "Pay". */
const SECURITY = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
};

type Handler = (request: IncomingMessage, response: ServerResponse, path: string) => void;

/**
 * Reads the folder once, so a request can only ever name a file that is in it.
 * Unknown paths get index.html, because the app does its own routing.
 */
export function files(folder: string): Handler | undefined {
  if (!existsSync(join(folder, "index.html"))) return undefined;
  const found = new Map(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && Object.hasOwn(TYPES, extname(entry.name)))
      .map((entry) => {
        const file = join(entry.parentPath, entry.name);
        const path = file.slice(folder.length).replaceAll("\\", "/").replace(/^\/*/, "/");
        const kind = extname(entry.name);
        const body = readFileSync(file);
        const gzipped = COMPRESSED.has(kind) ? gzipSync(body) : undefined;
        return [path, { type: TYPES[kind], body, gzipped }] as const;
      }),
  );
  const index = found.get("/index.html")!;

  return (request, response, path) => {
    const file = found.get(path);
    // A script from an older version must be a 404, so that the app reloads.
    if (!file && path.startsWith("/assets/")) {
      response.writeHead(404, SECURITY).end();
      return;
    }
    const { type, body, gzipped } = file ?? index;
    const zip = gzipped && /\bgzip\b/.test(String(request.headers["accept-encoding"]));
    response.writeHead(200, {
      ...SECURITY,
      "content-type": type,
      // Names under /assets change with their content.
      "cache-control": path.startsWith("/assets/")
        ? "public, max-age=31536000, immutable"
        : "no-cache",
      vary: "accept-encoding",
      ...(zip && { "content-encoding": "gzip" }),
    });
    response.end(request.method === "HEAD" ? undefined : zip ? gzipped : body);
  };
}

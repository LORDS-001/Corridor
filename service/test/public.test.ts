import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { files } from "../src/files.ts";
import { serve } from "../src/http.ts";
import { limiter } from "../src/limit.ts";

const folder = mkdtempSync(join(tmpdir(), "corridor-"));
mkdirSync(join(folder, "web/assets"), { recursive: true });
writeFileSync(join(folder, "keys.json"), "secret");
writeFileSync(join(folder, "web/index.html"), "<title>Corridor</title>");
writeFileSync(join(folder, "web/keys.json"), "secret");
writeFileSync(join(folder, "web/assets/app-1.js"), "let x;");

const server = serve([["GET", /^\/v1\/ping$/, async () => "pong"]], () => {}, {
  app: files(join(folder, "web")),
  allow: limiter(5),
  clientHeader: "x-real-ip",
}).listen(0);
const base = `http://localhost:${(server.address() as AddressInfo).port}`;
after(() => {
  server.close();
  rmSync(folder, { recursive: true });
});

test("pages get the app, and scripts are cached for good", async () => {
  for (const path of ["/", "/pay/abc", "/index.html"]) {
    const page = await fetch(base + path);
    assert.match(await page.text(), /Corridor/);
    assert.equal(page.headers.get("cache-control"), "no-cache");
    assert.equal(page.headers.get("x-frame-options"), "DENY");
  }
  const script = await fetch(`${base}/assets/app-1.js`);
  assert.equal(script.headers.get("content-encoding"), "gzip");
  assert.match(script.headers.get("cache-control")!, /immutable/);
  assert.equal(await script.text(), "let x;");
});

test("nothing but the app's own files is served", async () => {
  assert.equal((await fetch(`${base}/assets/app-0.js`)).status, 404);
  for (const path of [
    "/keys.json",
    "/../keys.json",
    "/..%2fkeys.json",
    "/assets/..%5c..%5ckeys.json",
  ]) {
    assert.doesNotMatch(await (await fetch(base + path)).text(), /secret/, path);
  }
});

test("API paths are never answered with the app", async () => {
  assert.equal(await (await fetch(`${base}/v1/ping`)).json(), "pong");
  assert.equal((await fetch(`${base}/v1/nothing`)).status, 404);
});

test("a busy client is slowed down without slowing others", async () => {
  const ping = (ip: string) => fetch(`${base}/v1/ping`, { headers: { "x-real-ip": ip } });
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await ping("1.1.1.1")).status);
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
  assert.equal((await ping("2.2.2.2")).status, 200);
});

test("the budget comes back after a minute", () => {
  let time = 0;
  const allow = limiter(10, () => time);
  assert.deepEqual([allow("a", 10), allow("a", 1)], [true, false]);
  time = 60_000;
  assert.equal(allow("a", 10), true);
});

test("without a built app, there is only the API", () => {
  assert.equal(files(join(folder, "none")), undefined);
});

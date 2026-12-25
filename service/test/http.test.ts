import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { BadRequest, Reply, serve } from "../src/http.ts";

const server = serve(
  [
    [
      "GET",
      /^\/items\/(\w+)$/,
      async ({ params, query }) => ({ id: params[0], q: query.get("q") }),
    ],
    ["POST", /^\/items\/(\w+)$/, async ({ body }) => body],
    ["GET", /^\/refuse$/, async () => Promise.reject(new BadRequest("Too small", 409))],
    ["GET", /^\/crash$/, async () => Promise.reject(new Error("secret detail"))],
    [
      "GET",
      /^\/pay$/,
      async ({ headers }) =>
        new Reply(
          402,
          { got: headers["payment-signature"] ?? null },
          { "payment-required": "abc" },
        ),
    ],
  ],
  () => {},
).listen(0);
const base = `http://localhost:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const get = async (path: string, init?: RequestInit) => {
  const response = await fetch(base + path, init);
  return { status: response.status, body: await response.json().catch(() => undefined), response };
};
const post = (body: string) => ({ method: "POST", body });

test("routes get their path and query parameters", async () => {
  const { status, body, response } = await get("/items/abc?q=1");
  assert.deepEqual([status, body], [200, { id: "abc", q: "1" }]);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
});

test("unknown paths and methods are told apart", async () => {
  assert.equal((await get("/nothing")).status, 404);
  assert.equal((await get("/items/abc", { method: "DELETE" })).status, 405);
  assert.equal((await get("/items/abc", { method: "OPTIONS" })).status, 204);
});

test("bodies must be small JSON objects", async () => {
  assert.deepEqual((await get("/items/a", post('{"a":1}'))).body, { a: 1 });
  for (const bad of ["{", "[]", "null", '"text"']) {
    assert.equal((await get("/items/a", post(bad))).status, 400, bad);
  }
  assert.equal((await get("/items/a", post(`{"a":"${"x".repeat(11_000)}"}`))).status, 413);
});

test("expected errors explain themselves, and crashes do not leak", async () => {
  assert.deepEqual(await get("/refuse").then((r) => [r.status, r.body]), [
    409,
    { error: "Too small" },
  ]);
  const crash = await get("/crash");
  assert.equal(crash.status, 502);
  assert.doesNotMatch(JSON.stringify(crash.body), /secret/);
});

test("a route can answer with its own status and headers, and read the caller's", async () => {
  const { status, body, response } = await get("/pay", { headers: { "payment-signature": "sig" } });
  assert.deepEqual([status, body], [402, { got: "sig" }]);
  assert.equal(response.headers.get("payment-required"), "abc");
  assert.match(response.headers.get("access-control-expose-headers") ?? "", /payment-required/);
});

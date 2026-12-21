import assert from "node:assert/strict";
import { test } from "node:test";
import { nextLook } from "../src/relay.ts";

test("a new burn is looked up often, an old one rarely, and a false one not forever", () => {
  const [second, hour] = [1_000, 3_600_000];
  assert.equal(nextLook(0), 5 * second);
  assert.equal(nextLook(60 * second), 6 * second);
  assert.equal(nextLook(10 * hour), 600 * second);
  assert.equal(nextLook(49 * hour), undefined);
});

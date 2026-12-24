import assert from "node:assert/strict";
import { test } from "node:test";
import { nextLook, ranges } from "../src/relay.ts";

test("a new burn is looked up often, an old one rarely, and a false one not forever", () => {
  const [second, hour] = [1_000, 3_600_000];
  assert.equal(nextLook(0), 5 * second);
  assert.equal(nextLook(60 * second), 6 * second);
  assert.equal(nextLook(10 * hour), 600 * second);
  assert.equal(nextLook(49 * hour), undefined);
});

test("a backlog of blocks is read a few ranges at a time", () => {
  assert.deepEqual(ranges(0n, 450n), [
    [0n, 199n],
    [200n, 399n],
    [400n, 450n],
  ]);
  assert.deepEqual(ranges(10n, 10n), [[10n, 10n]]);
  assert.deepEqual(ranges(11n, 10n), []);
  const backlog = ranges(0n, 1_000_000n);
  assert.equal(backlog.length, 20);
  assert.deepEqual(backlog.at(-1), [3_800n, 3_999n]);
});

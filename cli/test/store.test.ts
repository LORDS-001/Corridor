import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "corridor-store-"));
process.env.CORRIDOR_STORE = dir;
const { store } = await import("../src/cashout.ts");
const { isReadOnly, writeJson } = await import("../src/json-file.ts");

test("a record is saved whole, with no file left over", () => {
  const records = store<{ n: number }>("records.json");
  records.put("a", { n: 1 });
  records.put("b", { n: 2 });
  assert.deepEqual(records.all(), { a: { n: 1 }, b: { n: 2 } });
  assert.deepEqual(readdirSync(dir).sort(), ["records.json"]);
});

test("a damaged file stops the process, unless its records can be rebuilt", () => {
  // What a failing disk left behind on the hosted service.
  writeFileSync(join(dir, "kept.json"), "\0".repeat(64));
  writeFileSync(join(dir, "cursor.json"), "\0".repeat(64));
  assert.throws(() => store("kept.json").all(), /kept\.json is damaged/);
  assert.throws(() => store("kept.json").put("a", 1), /damaged/);

  const cursor = store<string>("cursor.json", { disposable: true });
  assert.deepEqual(cursor.all(), {});
  cursor.put("router", "next");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "cursor.json"), "utf8")), { router: "next" });
});

test("a write that fails leaves the old file as it was", () => {
  const file = join(dir, "whole.json");
  writeJson(file, { old: true });
  assert.throws(() => writeJson(file, { bad: 1n }));
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { old: true });
  assert.equal(existsSync(`${file}.tmp`), true);
  writeJson(file, { new: true });
  assert.equal(existsSync(`${file}.tmp`), false);
});

test("a read-only disk is recognised", () => {
  assert.equal(isReadOnly(Object.assign(new Error("EROFS"), { code: "EROFS" })), true);
  assert.equal(isReadOnly(new Error("other")), false);
  assert.equal(isReadOnly(undefined), false);
});

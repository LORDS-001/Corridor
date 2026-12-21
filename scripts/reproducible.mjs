// Checks that this build is what runs on testnet, contract by contract.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const folder = new URL("target/wasm32v1-none/release/", root);
const built = new Map(
  readdirSync(folder)
    .filter((name) => name.endsWith(".wasm"))
    .map((name) => [
      createHash("sha256")
        .update(readFileSync(new URL(name, folder)))
        .digest("hex"),
      name,
    ]),
);
const { contracts } = JSON.parse(readFileSync(new URL("deployments.json", root), "utf8"));
for (const [name, { wasmHash }] of Object.entries(contracts)) {
  const file = built.get(wasmHash);
  console.log(`${file ? "same" : "DIFFERENT"}  ${name}  ${wasmHash}  ${file ?? ""}`);
  if (!file) process.exitCode = 1;
}

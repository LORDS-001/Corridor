// The whole product on testnet, end to end: pay on Stellar in two coins, pay
// from another chain, cash out to the anchor, and hold a payment below its
// floor. The parts run side by side and record their transactions in
// deployments.json.
//
//   node src/demo.ts [arc|base|ethereum ...]     default: arc
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { isSource } from "@corridor/sdk/cctp";
import { ensureFunds } from "./fund.ts";
import { ALL, wallets } from "./wallets.ts";

const chains = process.argv.length > 2 ? process.argv.slice(2) : ["arc"];
for (const chain of chains) {
  if (!isSource(chain)) throw new Error(`unknown chain ${chain}`);
}

// Fund every account first: the parts must not top up from the same one at once.
await wallets(...ALL);
for (const chain of chains) if (isSource(chain)) await ensureFunds(chain);

function run(name: string, script: string, ...args: string[]) {
  const file = fileURLToPath(new URL(script, import.meta.url));
  const child = spawn(process.execPath, [file, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on("line", (l) => console.log(`${name.padEnd(9)}| ${l}`));
  }
  return new Promise<string | undefined>((done) =>
    child.on("close", (code) => done(code === 0 ? undefined : name)),
  );
}

const failed = await Promise.all([
  run("stellar", "./pay.ts"),
  run("cash-out", "./payout.ts"),
  ...chains.map((chain) => run(chain, "./crosschain.ts", chain)),
]);
const names = failed.filter((name) => name !== undefined);
if (names.length) {
  console.error(`\nFailed: ${names.join(", ")}`);
  process.exitCode = 1;
} else console.log("\nAll parts passed. Recorded in deployments.json");

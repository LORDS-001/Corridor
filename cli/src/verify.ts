// Checks Corridor's evidence against public ledgers. Needs no keys.
//   npm run verify                  everything in deployments.json
//   npm run verify -- --id <id>     one payment request and its receipt
import { parseArgs } from "node:util";
import { Corridor } from "@corridor/sdk";
import { recordChecks, requestChecks, runChecks } from "./evidence.ts";
import { loadDeployment, rpcUrl } from "./stellar.ts";

const { values } = parseArgs({ options: { id: { type: "string" } } });
if (values.id !== undefined && !/^[0-9a-f]{64}$/.test(values.id)) {
  console.error("--id takes a request ID: 64 hex characters");
  process.exit(2);
}

const deployment = loadDeployment();
const corridor = new Corridor({ deployment, rpcUrl });
const checks = values.id
  ? requestChecks(deployment, corridor, values.id)
  : recordChecks(deployment, corridor);

let group = "";
const outcomes = await runChecks(checks, {
  report({ ok, name, detail, ...o }) {
    if (o.group !== group) console.log(`\n${o.group}`);
    group = o.group;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}: ${detail}`);
  },
});
const failed = outcomes.filter((o) => !o.ok).length;
console.log(`\n${outcomes.length - failed} passed, ${failed} failed, read from ${rpcUrl}`);
process.exitCode = failed ? 1 : 0;

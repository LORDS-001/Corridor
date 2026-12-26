// Rewrites the tables in README.md from deployments.json, so that they never
// disagree. Run it after deploy, demo or attack.
import { readFileSync, writeFileSync } from "node:fs";
import { isSource, sources } from "@corridor/sdk/cctp";
import { explorer, loadDeployment, root } from "./stellar.ts";

const d = loadDeployment();

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`deployments.json has no ${what} yet`);
  return value;
}
const step = (name: string) =>
  required(d.transactions.find((t) => t.step === name)?.hash, `"${name}"`);
const cashout = (outcome: string) =>
  required(
    d.cashouts?.find((c) => c.outcome === outcome),
    `${outcome} payout`,
  );

const tx = (hash: string) => `[\`${hash.slice(0, 8)}…\`](${explorer(hash)})`;
function burnTx(source: string, hash: string) {
  if (!isSource(source)) throw new Error(`unknown chain ${source}`);
  const { url } = sources[source].chain.blockExplorers.default;
  return `[\`${hash.slice(0, 10)}…\`](${url}/tx/${hash})`;
}
const contract = (id: string) =>
  `[\`${id.slice(0, 6)}…${id.slice(-4)}\`](https://stellar.expert/explorer/testnet/contract/${id})`;

const settled = (d.cctp ?? []).filter((p) => p.outcome === "settled");
const refunded = required(
  d.cctp?.find((p) => p.outcome === "refunded"),
  "refunded payment",
);
const crossChain = required(settled[0], "payment from another chain");
const landed = cashout("landed");
const chainName = (source: string) => source[0].toUpperCase() + source.slice(1);

const gate = (code?: number) =>
  code === undefined
    ? "Rate floor"
    : code > 200
      ? "Cash-out policy"
      : code > 100
        ? "Price guard"
        : "Router";

type Row = (string | undefined)[];
const table = (head: Row, rows: Row[]) =>
  [head, head.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");

const tables: Record<string, string> = {
  key: table(
    ["What", "Where"],
    [
      ["Router", contract(d.contracts.router.id)],
      [`A payment from ${chainName(crossChain.source)}, settled on Stellar`, tx(crossChain.relay)],
      ["An anchor payout under the on-chain policy", tx(landed.payout)],
      ["A depegged coin, refused", tx(required(d.attacks[0], "attack").hash)],
    ],
  ),
  steps: table(
    ["Step", "Transaction"],
    [
      ["Request paid in USDC on Stellar", tx(step("pay request in USDC"))],
      [
        "Paid in another coin: price checked, swapped, change returned",
        tx(step("pay request in tPYUSD")),
      ],
      ...settled.flatMap(({ source, burn, relay }) => [
        [`USDC burned on ${chainName(source)}`, burnTx(source, burn)],
        ["The same payment settled on Stellar", tx(relay)],
      ]),
      ["Request closed while money was on its way: payer refunded", tx(refunded.relay)],
      ["USDC sent to the anchor by the payee's smart account", tx(landed.payout)],
      ["Payout recorded on the request", tx(landed.recorded)],
      ["Rate fell below the floor: held, the payee keeps the USDC", tx(cashout("held").held)],
      ["Request made with a passkey: no wallet, no XLM", tx(cashout("passkey").created)],
      ["Its payout to the anchor", tx(cashout("passkey").payout)],
      [
        "Payout through the anchor's own form, signed in with SEP-10 and a memo",
        tx(cashout("payee_form").payout),
      ],
      ...(d.x402
        ? [
            ["An AI agent's USDC, sent with x402", tx(d.x402.transfer)],
            ["The same payment settled through the router", tx(d.x402.payment)],
          ]
        : []),
    ],
  ),
  attacks: table(
    ["#", "Attempt", "Stopped by", "Result", "Transaction"],
    d.attacks.map(({ id, attack, code, error, hash }) => [
      id,
      attack,
      gate(code),
      code === undefined ? "Held, no payout" : `${error} #${code}`,
      tx(hash),
    ]),
  ),
};

const file = `${root}README.md`;
let text = readFileSync(file, "utf8");
for (const [name, content] of Object.entries(tables)) {
  const block = new RegExp(`(<!-- ${name}: [^>]*-->\n)[^]*?(\n<!-- /${name} -->)`);
  if (!block.test(text)) throw new Error(`README.md has no ${name} table`);
  text = text.replace(block, (_, start, end) => start + content + end);
}
writeFileSync(file, text);
console.log("Updated README.md");

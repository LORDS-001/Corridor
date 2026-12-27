import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { deployment } from "../src/lib/deployment.ts";

const root = new URL("../../", import.meta.url);
const out = new URL("docs/images/", root);
mkdirSync(out, { recursive: true });
const file = (name: string) => new URL(name, out).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const today = new Date().toISOString().slice(0, 16).replace("T", " ");

/** Runs a command at the repository root and returns what it printed, without colours. */
function run(command: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd: root, shell: true });
    let text = "";
    child.stdout.on("data", (d) => {
      text += d;
    });
    child.stderr.on("data", (d) => {
      text += d;
    });
    child.on("close", () =>
      resolve(text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "")),
    );
  });
}

/** The blocks of verify's output whose heading is named, plus its last line. */
function blocks(text: string, headings: string[]): string[] {
  const lines: string[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const [head, ...rest] = block.trim().split("\n");
    if (headings.includes(head)) lines.push(head, ...rest, "");
  }
  return [...lines, text.trim().split("\n").at(-1) ?? ""];
}

const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Draws a command and its real output as a terminal window, and saves it. */
async function terminal(page: Page, name: string, command: string, lines: string[], note: string) {
  const body = lines
    .map((l) => {
      const line = html(l);
      if (/^\s*PASS\b/.test(l)) return line.replace("PASS", '<b class="pass">PASS</b>');
      if (/^\s*FAIL\b/.test(l)) return line.replace("FAIL", '<b class="fail">FAIL</b>');
      if (/^\S/.test(l) && !l.includes(":") && l.trim()) return `<b>${line}</b>`;
      return line;
    })
    .join("\n");
  await page.setContent(`<!doctype html><html><head><style>
    body { margin: 0; padding: 32px; background: #e9e6f5; font-family: Inter, system-ui, sans-serif; }
    #term { width: 1120px; border-radius: 12px; overflow: hidden; background: #0b0b0e;
      box-shadow: 0 12px 40px rgba(20, 10, 60, .25); }
    .bar { display: flex; gap: 8px; padding: 14px 16px; background: #1b1a22; }
    .bar i { width: 12px; height: 12px; border-radius: 50%; background: #3a3846; }
    .bar span { margin-left: 12px; color: #9a97ab; font-size: 13px; }
    pre { margin: 0; padding: 20px 24px; color: #e4e1f2; white-space: pre-wrap; word-break: break-word;
      font: 15px/1.55 "Cascadia Mono", Consolas, "SF Mono", Menlo, monospace; }
    .cmd { color: #c8b8ff; } .pass { color: #7ee2a8; } .fail { color: #ff8f8f; }
    .note { padding: 12px 24px 16px; color: #9a97ab; font-size: 13px; border-top: 1px solid #24232d; }
  </style></head><body><div id="term">
    <div class="bar"><i></i><i></i><i></i><span>Corridor</span></div>
    <pre><span class="cmd">$ ${html(command)}</span>\n${body}</pre>
    <div class="note">${html(note)} · ${today} UTC</div>
  </div></body></html>`);
  await page.locator("#term").screenshot({ path: file(name) });
}

/** Scrolls to the top, so the sticky header sits there in a full-page shot. */
async function top(page: Page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(500);
}

const shot = (page: Page, name: string) => page.screenshot({ path: file(name) });

test("README screenshots", async ({ page, context, baseURL }) => {
  const checked = run("npm run verify");
  const tested = run("npm test");
  const anchors = run(
    "npm run -s mainnet-anchors -w cli -- stablecorp.ca mykobo.co clpx.finance api.anclap.com",
  );

  // The landing page.
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await shot(page, "landing.png");

  // The payee makes a request.
  await page.goto("/app/new");
  await page.getByRole("button", { name: "Try it with a test wallet" }).click();
  await page.getByRole("button", { name: "Create the account" }).click();
  const amount = page.getByLabel("You want to land");
  await expect(amount).toBeVisible();
  await amount.fill("5.00");
  await expect(page.getByText("The payer sends", { exact: true })).toBeVisible();
  const compared = page.locator("details.compare");
  if (await compared.count()) {
    await compared.locator("summary").click();
    await compared.scrollIntoViewIfNeeded();
  }
  await page.waitForTimeout(1500);
  await top(page);
  await page.screenshot({ path: file("new-request.png"), fullPage: true });
  if (await compared.count()) await compared.screenshot({ path: file("anchors.png") });

  await page.getByRole("button", { name: "Create request" }).click();
  await page.waitForURL(/\/app\/r\/[0-9a-f]{64}$/);
  const id = page.url().split("/").at(-1)!;
  await expect(page.getByRole("img", { name: "QR code of the payment link" })).toBeVisible();
  await page.waitForTimeout(1000);
  await shot(page, "request.png");

  // What an AI agent sees when it asks to pay this request.
  const x402 = await page.request.get(`/v1/requests/${id}/x402`);
  const headers = x402.headers();
  const body = JSON.stringify(await x402.json(), null, 2).split("\n");
  await terminal(
    page,
    "x402.png",
    `curl -i ${baseURL}/v1/requests/${id.slice(0, 12)}…/x402`,
    [
      `HTTP/1.1 ${x402.status()} ${x402.statusText()}`,
      ...Object.entries(headers)
        .filter(([k]) => k.startsWith("payment-") || k === "content-type")
        .map(([k, v]) => `${k}: ${v.length > 90 ? `${v.slice(0, 90)}…` : v}`),
      "",
      ...body.slice(0, 40),
      ...(body.length > 40 ? ["  …"] : []),
    ],
    "The real answer from the public service, for the request made above",
  );

  // The payer, in a fresh browser.
  await context.clearCookies();
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.goto(`/pay/${id}`);
  await page.getByRole("button", { name: "Try it with a test wallet" }).click();
  const pay = page.getByRole("button", { name: /^Pay .* USDC$/ });
  await expect(pay).toBeEnabled();
  await page.waitForTimeout(1500);
  await top(page);
  await page.screenshot({ path: file("pay.png"), fullPage: true });
  await pay.click();
  const topUp = page.getByRole("button", { name: "Add test USDC to this wallet" });
  const receipt = page.getByRole("link", { name: "View the receipt" });
  await expect(topUp.or(receipt)).toBeVisible();
  if (await topUp.isVisible()) {
    await topUp.click();
    await expect(topUp).toBeHidden();
    await pay.click();
  }
  await receipt.click();
  await expect(page.getByText("Received by the payee")).toBeVisible();
  await expect(page.getByText("Cashed out", { exact: true }).first())
    .toBeVisible({ timeout: 150_000 })
    .catch(() => undefined);
  await page.waitForTimeout(1000);
  await page.screenshot({ path: file("receipt.png"), fullPage: true });

  // A payment from Base.
  const base = deployment.cctp?.find((c) => c.source === "base" && c.outcome === "settled");
  if (base) {
    await page.goto(`/r/${base.request}`);
    await expect(page.getByRole("heading", { name: "Receipt" })).toBeVisible({ timeout: 90_000 });
    await page.waitForTimeout(1500);
    // From who paid to the arrival on Stellar: the part this image is about.
    const top = await page.getByText("Paid to", { exact: true }).boundingBox();
    // The step after the arrival on Stellar: a payout, or none when the request had no quote.
    const end = await page
      .getByRole("list", { name: "Settlement steps" })
      .getByRole("listitem")
      .last()
      .boundingBox({ timeout: 30_000 });
    const card = await page.locator("main").getByText("Receipt").first().boundingBox();
    if (top && end && card) {
      await page.screenshot({
        path: file("receipt-base.png"),
        fullPage: true,
        clip: { x: card.x - 25, y: top.y - 20, width: 560, height: end.y - top.y + 4 },
      });
    }
  }

  // The attack lab.
  await page.goto("/lab");
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: file("lab.png"), fullPage: true });

  // The same transactions on a public explorer that Corridor does not run.
  const settled = base?.relay;
  const refused = deployment.attacks.find((a) => a.id === "A1")?.hash;
  for (const [name, tx] of [
    ["explorer-settled.png", settled],
    ["explorer-refused.png", refused],
  ] as const) {
    if (!tx) continue;
    await page.goto(`https://stellar.expert/explorer/testnet/tx/${tx}`);
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await page.waitForTimeout(4000);
    await shot(page, name);
  }

  // The checks, as they ran just now.
  const verified = await checked;
  await terminal(
    page,
    "verify.png",
    "npm run verify",
    blocks(verified, [
      "Contracts",
      "From base, settled",
      "From ethereum, settled",
      "Payout, landed",
      "Payout, held",
    ]),
    "Read from public ledgers with no keys. The full run checks every payment; a few sections are shown",
  );
  await terminal(
    page,
    "verify-attacks.png",
    "npm run verify",
    blocks(verified, ["Attack lab"]),
    "The attack section of the same run",
  );

  const tests = (await tested)
    .split("\n")
    .filter((l) => /^> @corridor\/\S+@|^[#ℹ] (tests|pass|fail) \d+/.test(l.trim()))
    .map((l) => l.trim().replace(/^> (@corridor\/\S+)@\S+ test.*/, "\n$1"));
  await terminal(page, "tests.png", "npm test", tests, "Every JavaScript package's unit tests");

  await terminal(
    page,
    "mainnet-anchors.png",
    "npm run mainnet-anchors -w cli -- stablecorp.ca mykobo.co clpx.finance api.anclap.com",
    (await anchors).trim().split("\n"),
    "What four mainnet anchors publish, read just now",
  );

  const health = await page.request.get(`${baseURL}/v1/health`);
  await terminal(
    page,
    "health.png",
    `curl ${baseURL}/v1/health`,
    JSON.stringify(await health.json(), null, 2).split("\n"),
    "The public service, on Railway",
  );
});

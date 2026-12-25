import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { deployment } from "../src/lib/deployment.ts";

/** Reading time for a caption: about four words a second, never under two and a half seconds. */
const hold = (text: string) => Math.max(2500, text.split(/\s+/).length * 260);

async function caption(page: Page, text: string, ms = hold(text)) {
  await page.evaluate((text) => {
    let bar = document.getElementById("demo-caption");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "demo-caption";
      Object.assign(bar.style, {
        position: "fixed",
        left: "50%",
        bottom: "28px",
        transform: "translateX(-50%)",
        maxWidth: "980px",
        padding: "14px 22px",
        borderRadius: "12px",
        background: "rgba(11, 11, 14, 0.88)",
        color: "#fff",
        font: "500 22px/1.4 Inter, system-ui, sans-serif",
        textAlign: "center",
        zIndex: "2147483647",
        pointerEvents: "none",
      });
      document.body.append(bar);
    }
    bar.textContent = text;
  }, text);
  await page.waitForTimeout(ms);
}

const logo = readFileSync(new URL("../public/favicon.svg", import.meta.url), "utf8");

/** A full-screen title card. */
async function card(page: Page, title: string, lines: string[], ms = 0) {
  await page.setContent(`<!doctype html><html><body style="margin:0;height:100vh;display:flex;
    align-items:center;justify-content:center;background:#0b0b0e;color:#fff;
    font-family:Inter,system-ui,sans-serif">
    <div style="max-width:960px;padding:0 48px">
      <div style="width:64px;height:64px;margin-bottom:28px">${logo}</div>
      <h1 style="font-size:46px;line-height:1.15;margin:0 0 28px">${title}</h1>
      ${lines.map((l) => `<p style="font-size:26px;line-height:1.45;margin:0 0 14px;color:#d6d3e8">${l}</p>`).join("")}
    </div></body></html>`);
  await page.waitForTimeout(ms || hold(`${title} ${lines.join(" ")}`));
}

/** Runs `npm run verify` from the repository root and returns its last line. */
function verify(): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn("npm", ["run", "verify"], {
      cwd: new URL("../../", import.meta.url),
      shell: true,
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.on("close", () => resolve(out.match(/\d+ passed, \d+ failed/)?.[0] ?? "did not finish"));
  });
}

test("Corridor demo", async ({ page, context, baseURL }) => {
  const checked = verify();

  await card(
    page,
    "Get paid from anywhere. Land the exact amount.",
    [
      "Sending $200 to Sub-Saharan Africa costs 8.46% on average. (World Bank, Q3 2025)",
      "A freelancer paid from abroad finds out what arrived only after it arrives.",
      "Corridor turns it around: the payee names the amount, the app works out what the payer sends.",
    ],
    9_000,
  );

  await page.goto("/");
  await caption(
    page,
    "Corridor runs on Stellar testnet. Everything you see here is a real transaction.",
  );

  // The payee.
  await page.goto("/app/new");
  await caption(page, "The payee needs no wallet app. A test wallet is made in the browser.", 3500);
  await page.getByRole("button", { name: "Try it with a test wallet" }).click();
  await page.getByRole("button", { name: "Create the account" }).click();
  const amount = page.getByLabel("You want to land");
  await expect(amount).toBeVisible();
  await caption(
    page,
    "This creates the payee's smart account on Stellar. Corridor pays the network fees.",
  );
  await amount.fill("");
  await amount.pressSequentially("5.00", { delay: 120 });
  await expect(page.getByText("The payer sends", { exact: true })).toBeVisible();
  await caption(
    page,
    "The payee asks for exactly 5 USD, and never less than 4.95 after the exchange rate.",
  );
  const compared = page.locator("details.compare");
  if (await compared.count()) {
    await compared.locator("summary").click();
    await caption(
      page,
      "Corridor reads what each anchor publishes, ranks their quotes, and says why it can't use the rest.",
    );
  }
  await page.getByRole("button", { name: "Create request" }).click();
  await page.waitForURL(/\/app\/r\/[0-9a-f]{64}$/);
  const id = page.url().split("/").at(-1)!;
  await expect(page.getByRole("img", { name: "QR code of the payment link" })).toBeVisible();
  await caption(
    page,
    "The request is on the ledger: amount, floor and anchor are fixed there. Share the link.",
  );
  const agents = page.getByText("For AI agents: pay with x402");
  if (await agents.count()) {
    await agents.click();
    await caption(
      page,
      "AI agents can pay the same request with x402, or use Corridor's MCP server.",
    );
  }

  // The payer, in a fresh browser.
  await context.clearCookies();
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.goto(`/pay/${id}`);
  await caption(page, "Now the payer opens the link, in a fresh browser with a new test wallet.");
  await page.getByRole("button", { name: "Try it with a test wallet" }).click();
  const pay = page.getByRole("button", { name: /^Pay .* USDC$/ });
  await expect(pay).toBeEnabled();
  await caption(
    page,
    "They can pay in USDC on Stellar, Base, Ethereum or Arc, or in another dollar coin. Each shows what it costs.",
  );
  await pay.click();
  const topUp = page.getByRole("button", { name: "Add test USDC to this wallet" });
  const receipt = page.getByRole("link", { name: "View the receipt" });
  await expect(topUp.or(receipt)).toBeVisible();
  if (await topUp.isVisible()) {
    await caption(page, "A new test wallet is empty, so we add test USDC first.", 3000);
    await topUp.click();
    await expect(topUp).toBeHidden();
    await pay.click();
  }
  await caption(
    page,
    "One transaction checks the payment, delivers exactly the amount, and returns any change.",
  );
  await receipt.click();
  await expect(page.getByText("Received by the payee")).toBeVisible();
  await caption(page, "The receipt links every step to the public ledger.");

  // From another chain.
  const base = deployment.cctp?.find((c) => c.source === "base" && c.outcome === "settled");
  if (base) {
    await page.goto(`/r/${base.request}`);
    await expect(page.getByRole("heading", { name: "Receipt" })).toBeVisible({ timeout: 90_000 });
    await caption(
      page,
      "This one was paid from Base. USDC is burned there with Circle's CCTP, and only the router can claim it on Stellar.",
    );
  }

  // The attack lab.
  await page.goto("/lab");
  await caption(
    page,
    `${deployment.attacks.length} ways to cheat, each submitted for real. ${deployment.attacks.filter((a) => a.code !== undefined).length} failed on the ledger; the rest were held at the floor.`,
  );

  // Back to the first payment, which the anchor has cashed out meanwhile.
  await page.goto(`/r/${id}`);
  await expect(page.getByText("Received by the payee")).toBeVisible();
  await expect(page.getByText("Cashed out", { exact: true }).first())
    .toBeVisible({ timeout: 150_000 })
    .catch(() => undefined);
  await caption(
    page,
    "The payout key can only send this request's USDC to the anchor it names, once.",
  );

  // The same in a chat.
  await card(
    page,
    "Also in Telegram",
    [
      "/request 5 → a link and a QR code. /pay → paid in one tap from the chat.",
      "The payee hears: Paid, then Cashed out, 5.00 USD landed. /prices every morning.",
      "npm run try -w telegram runs it all against testnet, with no bot token.",
    ],
    8_000,
  );

  // Anyone can check.
  await card(
    page,
    "Don't trust this video. Check it.",
    [
      "git clone https://github.com/LORDS-001/Corridor",
      "npm ci && npm run verify",
      `Just now: ${await checked}, read from public ledgers with no keys.`,
    ],
    7_000,
  );
  await card(
    page,
    "Corridor",
    [
      "Pay from Stellar, Base, Ethereum or Arc. Land the exact amount, through a Stellar anchor.",
      String(baseURL).replace(/^https:\/\//, ""),
      "github.com/LORDS-001/Corridor",
    ],
    5_000,
  );
});

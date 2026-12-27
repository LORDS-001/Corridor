import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { deployment } from "../src/lib/deployment.ts";

/**
 * The demo video, in the seven scenes of the demo playbook: the problem, Corridor, a request, the
 * payment, the floor, the proof, and the close. Every screen after the title cards is the public
 * app or a public explorer, and every transaction is real (testnet).
 *
 * Besides the .webm, it writes the captions and the waits for the ledger next to it, as cues.json
 * and gaps.json. `npm run video:finish -w web` then fast-forwards the waits and makes the MP4.
 */

/** Time to say a line aloud: about two and a half words a second, never under three seconds. */
const hold = (text: string) => Math.max(3000, text.split(/\s+/).length * 400);

/** The app is laid out at 1280 by 720 and drawn 1.5 times larger, to fill 1920 by 1080. */
const ZOOM = 1.5;

const cues: { start: number; end: number; text: string }[] = [];
const gaps: { start: number; end: number }[] = [];
let t0 = 0;
const now = () => Date.now() - t0;

/** Waits for the ledger or the network. The finished video fast-forwards these, and says so. */
async function fast<T>(wait: () => Promise<T>): Promise<T> {
  const start = now();
  try {
    return await wait();
  } finally {
    const end = now();
    if (end - start > 2500) gaps.push({ start: start + 500, end: end - 500 });
  }
}

/** Shows a line at the bottom of the screen, as the voiceover would say it. */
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
        maxWidth: "1000px",
        padding: "14px 24px",
        borderRadius: "12px",
        background: "rgba(11, 11, 14, 0.9)",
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
  const start = now();
  await page.waitForTimeout(ms);
  cues.push({ start, end: now(), text });
}

/** Moves one element to the middle of the screen and enlarges it, to draw the eye to it. */
async function zoom(target: Locator, scale = 1.4) {
  await target.evaluate(
    (el, [scale, z]) => {
      const root = document.getElementById("root");
      if (!root) return;
      // Rectangles are in screen pixels; the root's transform is in its own, before the zoom.
      const r = el.getBoundingClientRect();
      const o = root.getBoundingClientRect();
      const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2];
      const s = Math.min(scale, (0.9 * innerWidth) / r.width, (0.6 * innerHeight) / r.height);
      const [dx, dy] = [(innerWidth / 2 - cx) / z, (innerHeight * 0.42 - cy) / z];
      root.style.transition = "transform 700ms ease";
      root.style.transformOrigin = `${(cx - o.left) / z}px ${(cy - o.top) / z}px`;
      root.style.transform = `translate(${dx}px, ${dy}px) scale(${Math.max(1, s)})`;
    },
    [scale, ZOOM],
  );
  await target.page().waitForTimeout(700);
}

async function unzoom(page: Page) {
  await page.evaluate(() => {
    const root = document.getElementById("root");
    if (root) root.style.transform = "";
  });
  await page.waitForTimeout(700);
}

const mark = readFileSync(
  new URL("../../brand/logo/svg/mark-on-dark.svg", import.meta.url),
  "utf8",
);

const STYLE = `
  * { box-sizing: border-box }
  body { margin: 0; height: 720px; display: flex; align-items: center; justify-content: center;
    background: #0b0b0e; color: #fff; font-family: Inter, system-ui, sans-serif; overflow: hidden }
  @keyframes rise { from { opacity: 0; transform: translateY(16px) } to { opacity: 1; transform: none } }
  @keyframes grow { from { opacity: 0; transform: scale(.6) } to { opacity: 1; transform: none } }
  @keyframes pulse { 50% { opacity: .35 } }
  .in { opacity: 0; animation: rise 700ms ease forwards }
  .gold { color: #fdda24 }
  .lilac { color: #a594f9 }
  .muted { color: #a9a6bd }
  .tag { position: fixed; top: 28px; right: 36px; font-size: 16px; color: #a9a6bd;
    border: 1px solid #34323f; border-radius: 99px; padding: 6px 14px }
`;

/** A full-screen card, made of HTML, on the brand's dark background. */
async function card(page: Page, body: string, ms: number) {
  await page.setContent(`<!doctype html><html style="zoom:${ZOOM}"><head><style>${STYLE}</style></head>
    <body>${body}</body></html>`);
  await page.waitForTimeout(ms);
}

/** Runs `npm run verify` from the repository root and returns its last lines. */
function verify(): Promise<string[]> {
  return new Promise((resolve) => {
    const child = spawn("npm", ["run", "verify"], {
      cwd: new URL("../../", import.meta.url),
      shell: true,
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.on("close", () =>
      resolve(
        out
          // biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal colours
          .replace(/\u001b\[[0-9;]*m/g, "")
          .split("\n")
          .map((l) => l.trimEnd())
          .filter(Boolean)
          .slice(-7),
      ),
    );
  });
}

const html = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

test("Corridor demo", async ({ page, context, baseURL }, info) => {
  t0 = Date.now();
  const checked = verify();
  await page.addInitScript((z) => {
    const set = () => {
      const html = document.documentElement;
      if (html && !html.style.zoom) html.style.zoom = String(z);
      return !!html;
    };
    if (!set()) document.addEventListener("DOMContentLoaded", set);
  }, ZOOM);

  // 1. The hook. An illustrative scenario, and labelled as one.
  await card(
    page,
    `<div class="tag">Illustrative scenario</div>
    <div style="display:flex;gap:56px;align-items:center">
      <div class="in" style="width:420px;background:#16161c;border:1px solid #2a2833;border-radius:18px;padding:32px">
        <div class="muted" style="font-size:18px">Invoice #014 · client in the US</div>
        <div style="font-size:26px;margin:10px 0 24px">Website redesign</div>
        <div style="font-size:64px;font-weight:700">$500.00</div>
        <div class="in" style="animation-delay:1.6s;margin-top:22px;font-size:22px;color:#7ee2a8">✓ Paid by the client</div>
      </div>
      <div class="in muted" style="animation-delay:3.2s;font-size:56px">→</div>
      <div class="in" style="animation-delay:3.8s;width:420px;background:#16161c;border:1px solid #2a2833;border-radius:18px;padding:32px">
        <div class="muted" style="font-size:18px">Your bank account in Lagos</div>
        <div style="font-size:26px;margin:10px 0 24px">Lands after fees and exchange</div>
        <div class="gold" style="font-size:64px;font-weight:700;animation:pulse 1.6s infinite">₦ ?</div>
        <div style="margin-top:22px;font-size:22px" class="muted">You find out when it arrives</div>
      </div>
    </div>`,
    0,
  );
  await caption(
    page,
    "Imagine you're a Nigerian freelancer. A client abroad sends you $500. How much actually lands in your account? You find out only after it arrives.",
  );
  await caption(page, "What if you decided what lands before your client even pays?");

  // 2. Corridor.
  await card(
    page,
    `<div style="text-align:center">
      <div style="width:150px;height:150px;margin:0 auto 26px;opacity:0;animation:grow 900ms ease forwards">${mark}</div>
      <div class="in" style="animation-delay:.6s;font-size:64px;font-weight:700;letter-spacing:-1px">corridor</div>
      <div class="in" style="animation-delay:1.4s;font-size:40px;margin-top:22px">
        Get paid from anywhere. <span class="gold">Land the exact amount.</span></div>
    </div>`,
    1500,
  );
  await caption(
    page,
    "Meet Corridor: payment links that let freelancers and small businesses decide what they receive from abroad.",
  );

  // 3. The payee makes a request.
  await page.goto("/app/new");
  await caption(
    page,
    "The payee needs no wallet app. Here we use a test wallet, made in the browser.",
    3500,
  );
  await page.getByRole("button", { name: "Try it with a test wallet" }).click();
  await page.getByRole("button", { name: "Create the account" }).click();
  const amount = page.getByLabel("You want to land");
  await fast(() => expect(amount).toBeVisible());
  await caption(page, "This makes the payee's account on Stellar. Corridor pays the network fees.");
  await zoom(amount);
  await amount.fill("");
  await amount.pressSequentially("5.00", { delay: 160 });
  await expect(page.getByText("The payer sends", { exact: true })).toBeVisible();
  const floor = page.getByLabel("Never pay out less than");
  await floor.fill("");
  await floor.pressSequentially("4.95", { delay: 160 });
  await caption(
    page,
    "The payee sets the amount to land, 5 dollars, and a floor: never less than 4.95.",
  );
  await caption(
    page,
    "On testnet the payout is in US dollars, through a test anchor. Naira is the next step.",
  );
  await unzoom(page);
  await page.getByRole("button", { name: "Create request" }).click();
  await fast(async () => {
    await page.waitForURL(/\/app\/r\/[0-9a-f]{64}$/);
    await expect(page.getByRole("img", { name: "QR code of the payment link" })).toBeVisible();
  });
  const id = page.url().split("/").at(-1) as string;
  await caption(
    page,
    "The amount and the floor are written to the ledger. The payee shares the link with the client.",
  );

  // 4. The client pays, in a fresh browser.
  await context.clearCookies();
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.goto(`/pay/${id}`);
  await caption(page, "The client opens the link, in a fresh browser with its own test wallet.");
  await page.getByRole("button", { name: "Try it with a test wallet" }).click();
  const pay = page.getByRole("button", { name: /^Pay .* USDC$/ });
  await fast(() => expect(pay).toBeEnabled());
  await caption(
    page,
    "They pay in USDC on Stellar, Base, Ethereum or Arc, and see exactly what to send.",
  );
  await pay.click();
  const topUp = page.getByRole("button", { name: "Add test USDC to this wallet" });
  const receipt = page.getByRole("link", { name: "View the receipt" });
  await fast(() => expect(topUp.or(receipt)).toBeVisible());
  if (await topUp.isVisible()) {
    await caption(page, "A new test wallet is empty, so we add test USDC first.");
    await topUp.click();
    await fast(() => expect(topUp).toBeHidden());
    await pay.click();
  }
  await fast(() => expect(receipt).toBeVisible());
  await caption(
    page,
    "One transaction on Stellar checked the payment and delivered exactly the amount.",
  );
  await receipt.click();
  await fast(() => expect(page.getByText("Received by the payee")).toBeVisible());
  const paid = await page.locator('a[href*="/tx/"]').first().getAttribute("href");
  await caption(page, "The client gets a receipt, linked step by step to the public ledger.");

  // 5. The floor.
  const held = deployment.cashouts?.find((c) => c.outcome === "held");
  if (held) {
    await page.goto(`/app/r/${held.request}`);
    const kept = page.getByRole("heading", { name: "You keep the dollars" });
    await fast(() => expect(kept).toBeVisible({ timeout: 90_000 }));
    await caption(
      page,
      `Here's what makes Corridor different. This payee asked for at least ${(Number(held.floor_cents) / 100).toFixed(2)} dollars.`,
    );
    await zoom(kept.locator(".."), 1.3);
    await caption(
      page,
      `When it was time to pay out, the anchor's rate would have landed ${held.requoted}. Below the floor.`,
    );
    await caption(
      page,
      "So the payout stopped, on the ledger. The payee kept their dollars instead of getting less.",
    );
    await unzoom(page);
  }

  // 6. The proof.
  if (paid) {
    await fast(async () => {
      await page.goto(paid);
      await page.waitForLoadState("networkidle").catch(() => undefined);
      await page.waitForTimeout(1500);
    });
    await caption(
      page,
      "This is the payment we just made, on Stellar Expert, a public testnet explorer.",
    );
  }
  await page.goto("/lab");
  await caption(
    page,
    `We also tried ${deployment.attacks.length} ways to cheat it, each for real. Every one was stopped.`,
  );
  const lines = await fast(() => checked);
  await card(
    page,
    `<div style="width:1080px">
      <div class="in" style="font-size:40px;font-weight:700;margin-bottom:24px">Don't trust this video. Check it.</div>
      <div class="in" style="animation-delay:.4s;background:#050507;border:1px solid #2a2833;border-radius:14px;padding:26px 30px;font:20px/1.6 ui-monospace,Consolas,monospace">
        <div class="lilac">$ git clone https://github.com/LORDS-001/Corridor</div>
        <div class="lilac">$ npm ci &amp;&amp; npm run verify</div>
        ${lines.map((l) => `<div style="color:#d6d3e8;white-space:pre">${html(l)}</div>`).join("")}
      </div>
      <div class="in muted" style="animation-delay:.8s;font-size:20px;margin-top:18px">Run during this recording. It reads public ledgers, with no keys.</div>
    </div>`,
    1000,
  );
  await caption(
    page,
    "Anyone can check every payment, payout and attack against the public ledgers, with no keys.",
  );

  // What works today, and what doesn't yet.
  await card(
    page,
    `<div style="display:flex;gap:60px;width:1120px">
      <div class="in" style="flex:1">
        <div style="font-size:30px;font-weight:700;margin-bottom:18px;color:#7ee2a8">✓ Working today, on testnet</div>
        ${[
          "Payment links with an amount and a floor on the ledger",
          "Pay in USDC from Stellar, Base, Ethereum or Arc",
          "Payout through a Stellar test anchor, in US dollars",
          "Passkeys, a Telegram bot, and payments by AI agents",
        ]
          .map((l) => `<div style="font-size:22px;margin:0 0 12px">${l}</div>`)
          .join("")}
      </div>
      <div class="in" style="flex:1;animation-delay:.6s">
        <div class="gold" style="font-size:30px;font-weight:700;margin-bottom:18px">○ Planned</div>
        ${[
          "Naira payouts, through a Nigerian anchor",
          "An audit, legal advice, then mainnet",
          "A pilot with 20 Nigerian freelancers",
        ]
          .map((l) => `<div style="font-size:22px;margin:0 0 12px">${l}</div>`)
          .join("")}
      </div>
    </div>`,
    0,
  );
  await caption(page, "Today it runs on testnet and pays out US dollars. Naira payouts come next.");

  // 7. The close.
  await card(
    page,
    `<div style="text-align:center">
      <div style="width:110px;height:110px;margin:0 auto 22px">${mark}</div>
      <div style="font-size:56px;font-weight:700;letter-spacing:-1px">corridor</div>
      <div style="font-size:36px;margin-top:18px">Get paid from anywhere. <span class="gold">Land the exact amount.</span></div>
      <div class="muted" style="font-size:22px;margin-top:34px">Built on Stellar · ${String(baseURL).replace(/^https:\/\//, "")}</div>
      <div class="muted" style="font-size:22px;margin-top:8px">github.com/LORDS-001/Corridor · t.me/CorridorStellarBot</div>
    </div>`,
    0,
  );
  await caption(
    page,
    "International payments shouldn't leave you guessing. You set what you need. Your client pays. You stay in control.",
  );
  await page.evaluate(() => document.getElementById("demo-caption")?.remove());
  await page.waitForTimeout(2500);

  writeFileSync(info.outputPath("cues.json"), JSON.stringify(cues, null, 1));
  writeFileSync(info.outputPath("gaps.json"), JSON.stringify(gaps, null, 1));
});

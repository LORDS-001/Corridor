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
  @keyframes draw { to { stroke-dashoffset: 0 } }
  .e { font-family: "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif }
  .box { background: #16161c; border: 1px solid #2a2833; border-radius: 18px; padding: 30px }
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

  // 1. The problem, as a story. Every frame is marked as an illustrative scenario. The bank's
  // markup, 3%, sits inside the range Canada's Financial Consumer Agency reports: 1% to 4%.
  const tag = '<div class="tag">Illustrative scenario</div>';
  await card(
    page,
    `${tag}
    <div style="width:1100px;height:430px;position:relative">
      <svg viewBox="0 0 1100 430" width="1100" height="430" style="position:absolute;inset:0">
        <path d="M 230 215 Q 550 -60 870 215" fill="none" stroke="#6e56cf" stroke-width="4" stroke-dasharray="10 12"/>
        <g><circle r="20" fill="#fdda24"/><text y="8" text-anchor="middle" font-size="22" font-weight="700" fill="#161616">$</text>
          <animateMotion dur="2.6s" repeatCount="indefinite" path="M 230 215 Q 550 -60 870 215"/></g>
      </svg>
      <div class="in" style="position:absolute;left:80px;top:230px;width:300px;text-align:center">
        <div class="e" style="font-size:88px">🏢</div>
        <div style="font-size:28px;font-weight:700">Her client</div>
        <div class="muted" style="font-size:20px">A startup in Austin, Texas</div></div>
      <div class="in" style="animation-delay:.7s;position:absolute;left:720px;top:230px;width:300px;text-align:center">
        <div class="e" style="font-size:88px">👩‍💻</div>
        <div style="font-size:28px;font-weight:700">Maya</div>
        <div class="muted" style="font-size:20px">Freelance designer in Toronto</div></div>
    </div>`,
    0,
  );
  await caption(
    page,
    "Meet Maya, a freelance designer in Toronto. Her client is a startup in Austin, Texas, and pays in US dollars.",
  );
  await card(
    page,
    `${tag}
    <div style="display:flex;gap:56px;align-items:center">
      <div class="in box" style="width:470px">
        <div class="muted" style="font-size:17px;letter-spacing:1px">INVOICE #014 · MAYA, TORONTO</div>
        <div style="font-size:23px;margin:12px 0 2px">To: a startup in Austin, Texas</div>
        <div style="font-size:23px;margin:0 0 22px">Brand identity, three weeks</div>
        <div style="font-size:62px;font-weight:700">US$2,000</div>
        <div class="muted" style="font-size:20px;margin-top:6px">Due in 30 days</div>
        <div class="in" style="animation-delay:1.2s;margin-top:16px;font-size:22px;color:#7ee2a8">✓ Sent</div>
      </div>
      <div class="in" style="animation-delay:2s;width:430px">
        <div class="muted" style="font-size:21px">At today's rate, 1.3720</div>
        <div class="gold" style="font-size:66px;font-weight:700">≈ C$2,744</div>
        <div style="font-size:23px;margin-top:14px"><span class="e">🏠</span> Rent and bills, planned around it</div>
      </div>
    </div>`,
    0,
  );
  await caption(
    page,
    "She invoices 2,000 US dollars. At today's rate that's about 2,744 Canadian dollars, and she plans her rent around it.",
  );
  await card(
    page,
    `${tag}
    <div style="width:1000px">
      <div class="in" style="font-size:32px;font-weight:700">Thirty days, waiting to be paid</div>
      <div class="in muted" style="font-size:20px;margin:4px 0 14px">Canadian dollars for one US dollar</div>
      <svg viewBox="0 0 1000 330" width="1000" height="330">
        <line x1="0" y1="310" x2="1000" y2="310" stroke="#2a2833" stroke-width="2"/>
        <path d="M 20 70 L 120 88 L 220 76 L 320 130 L 420 118 L 520 170 L 620 158 L 720 214 L 820 204 L 970 252"
          fill="none" stroke="#a594f9" stroke-width="5" stroke-linejoin="round"
          stroke-dasharray="1400" stroke-dashoffset="1400" style="animation:draw 3.6s ease forwards .4s"/>
        <circle cx="20" cy="70" r="10" fill="#fdda24"/>
        <text x="40" y="52" fill="#fff" font-size="24">Invoice sent: 1.3720</text>
        <g style="opacity:0;animation:rise .6s ease forwards 3.9s">
          <circle cx="970" cy="252" r="10" fill="#ff8a80"/>
          <text x="960" y="292" fill="#fff" font-size="24" text-anchor="end">Paid on day 30: 1.3450</text></g>
      </svg>
    </div>`,
    0,
  );
  await caption(page, "Thirty days later, the client pays. By then the US dollar has slipped.");
  await card(
    page,
    `${tag}
    <div style="display:flex;gap:60px;align-items:center">
      <div class="in" style="width:400px;background:#f4f4f7;color:#111;border-radius:30px;padding:28px;box-shadow:0 0 0 10px #24232c">
        <div style="font-size:16px;color:#666"><span class="e">🏦</span> Your bank · Chequing</div>
        <div style="font-size:22px;font-weight:700;margin:18px 0 6px">Deposit: wire from the US</div>
        <div style="font-size:18px;color:#444">USD 2,000.00 converted at 1.3047</div>
        <div style="font-size:46px;font-weight:700;margin-top:14px">+ C$2,609.40</div>
        <div style="font-size:17px;color:#666;margin-top:12px">Fees: C$0.00</div>
      </div>
      <div class="in" style="animation-delay:1.6s;width:540px">
        <div class="muted" style="font-size:21px">The market rate that day: 1.3450</div>
        <div style="font-size:26px;margin:6px 0 20px">That would have been C$2,690.00</div>
        <div style="font-size:58px;font-weight:700;color:#ff8a80">C$80.60</div>
        <div style="font-size:25px">kept in the rate. No fee on the statement.</div>
        <div class="muted" style="font-size:16px;margin-top:22px">Canadian banks' conversion markups: about 1% to 4% above the market rate. Financial Consumer Agency of Canada</div>
      </div>
    </div>`,
    0,
  );
  await caption(
    page,
    "Her bank converts at its own rate, about 3% below the market. Nothing shows as a fee. It's hidden in the rate.",
  );
  await card(
    page,
    `${tag}
    <div style="text-align:center">
      <div class="in" style="display:flex;gap:90px;justify-content:center">
        <div><div class="muted" style="font-size:22px">She planned on</div><div style="font-size:62px;font-weight:700">C$2,744</div></div>
        <div><div class="muted" style="font-size:22px">What landed</div><div style="font-size:62px;font-weight:700">C$2,609</div></div>
      </div>
      <div class="in" style="animation-delay:1.2s;font-size:88px;font-weight:800;color:#ff8a80;margin-top:26px">−C$135</div>
      <div class="in" style="animation-delay:2s;font-size:28px;margin-top:6px">and she found out only after it arrived</div>
    </div>`,
    0,
  );
  await caption(
    page,
    "She planned on 2,744 Canadian dollars. 2,609 landed, and she found out only after it arrived.",
  );
  await card(
    page,
    `<div class="in" style="max-width:1000px;text-align:center;font-size:54px;font-weight:700;line-height:1.25">
      What if Maya decided what lands, <span class="gold">before</span> her client pays?</div>`,
    0,
  );
  await caption(page, "What if Maya decided what lands, before her client even pays?");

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
    "Here's Maya's side, live on testnet, with a small amount. She needs no wallet app: a test wallet is made in the browser.",
    3500,
  );
  await page.getByRole("button", { name: "Try it with a test wallet" }).click();
  await page.getByRole("button", { name: "Create the account" }).click();
  const amount = page.getByLabel("You want to land");
  await fast(() => expect(amount).toBeVisible());
  await caption(page, "This makes her account on Stellar. Corridor pays the network fees.");
  await zoom(amount);
  await amount.fill("");
  await amount.pressSequentially("5.00", { delay: 160 });
  await expect(page.getByText("The payer sends", { exact: true })).toBeVisible();
  const floor = page.getByLabel("Never pay out less than");
  await floor.fill("");
  await floor.pressSequentially("4.95", { delay: 160 });
  await caption(
    page,
    "She sets the amount that must land, 5 dollars, and a floor: never less than 4.95.",
  );
  await caption(
    page,
    "On testnet the payout is in US dollars, through a test anchor. Canadian dollars are the next step.",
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
    "The amount and the floor are written to the ledger. She sends the link to her client.",
  );

  // 4. The client pays, in a fresh browser.
  await context.clearCookies();
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.goto(`/pay/${id}`);
  await caption(page, "Her client opens the link, in a fresh browser with its own test wallet.");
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
          "Canadian-dollar payouts, through a Canadian anchor",
          "An audit, legal advice, then mainnet",
          "A pilot with 20 Canadian freelancers",
        ]
          .map((l) => `<div style="font-size:22px;margin:0 0 12px">${l}</div>`)
          .join("")}
      </div>
    </div>`,
    0,
  );
  await caption(
    page,
    "Today it runs on testnet and pays out US dollars. Canadian-dollar payouts come next.",
  );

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

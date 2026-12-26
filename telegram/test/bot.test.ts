import assert from "node:assert/strict";
import { test } from "node:test";
import type { PaymentRequest, Progress, Quote, Status } from "@corridor/sdk";
import type { Transaction } from "@stellar/stellar-sdk";
import { Bot, type BotDeps } from "../src/bot.ts";
import { Store } from "../src/store.ts";
import { html, type Outgoing, Telegram } from "../src/telegram.ts";

const ID = "ab".repeat(32);
const CHAT = 42;
const USDC = "CUSDC";
const TPYUSD = "CPYUSD";

const quote: Quote = {
  id: "q1",
  hash: "11".repeat(32),
  anchor: { name: "testanchor.stellar.org", account: "GANCHOR", simulated: true },
  fiat: "USD",
  fiatAmount: 500,
  usdc: "62500000",
  fee: "1.00",
  rate: 0.8,
  expiresAt: "2026-12-26T12:00:00Z",
  compared: [
    { anchor: "testanchor.stellar.org", usdc: "62500000", fee: "1.00" },
    { anchor: "dev.example", unavailable: "it takes another USDC, not Circle's" },
  ],
};

const request = (status: Status, extra: Partial<PaymentRequest> = {}): PaymentRequest => ({
  id: ID,
  payee: "CPAYOUT",
  fiatCode: "USD",
  fiatAmount: 500n,
  fiatFloor: 495n,
  usdcRequired: 62_500_000n,
  anchor: "GANCHOR",
  quoteHash: quote.hash,
  quoteExpires: new Date("2026-12-26T12:00:00Z"),
  requestExpires: new Date("2026-12-27T12:00:00Z"),
  maxSlippageBps: 100,
  status,
  ...extra,
});

/** A bot over a fake ledger. `state` is what the ledger says now; tests change it. */
function setup() {
  const sent: Outgoing[] = [];
  const calls: string[] = [];
  const state = {
    request: request("Open") as PaymentRequest | undefined,
    progress: undefined as Progress | undefined,
    prices: { [USDC]: 99_973_024n, [TPYUSD]: 97_000_000n } as Record<string, bigint | Error>,
    now: new Date("2026-12-26T08:00:30Z"),
    /** What the next submitted transaction fails with. */
    fail: undefined as Error | undefined,
    hasAccount: true,
  };
  const tx = (name: string) => {
    calls.push(name);
    return Promise.resolve({ name } as unknown as Transaction);
  };
  const key = { publicKey: () => "GWALLET" };
  const deps: BotDeps = {
    corridor: {
      request: async () => state.request,
      requests: async () => (state.request ? [state.request] : []),
      receipt: async () => undefined,
      progress: async () => state.progress ?? {},
      quote: async () => quote,
      createRequest: () => tx("createRequest"),
      requestsOf: async () => (state.request ? [state.request] : []),
      payoutAccount: () => "CPAYOUT",
      hasPayoutAccount: async () => state.hasAccount,
      createPayoutAccount: () => tx("createPayoutAccount"),
      paymentOptions: async () => [
        { chain: "stellar", coin: "USDC", contract: USDC, amount: "62500000", decimals: 7 },
        { chain: "stellar", coin: "tPYUSD", contract: TPYUSD, amount: "63107621", decimals: 7 },
        { chain: "base", coin: "USDC", contract: "0xusdc", amount: "6250813", decimals: 6 },
      ],
      coinAmount: async (coin: string) => (coin === USDC ? 62_500_000n : 63_107_621n),
      pay: (_payer: string, _r: PaymentRequest, coin: string) => tx(`pay ${coin}`),
      balance: async () => 0n,
      withdraw: () => tx("withdraw"),
      cashOut: async () => ({ cashout: { state: "pending", attempts: 1 } }),
      price: async (coin: string) => {
        const p = state.prices[coin];
        if (p instanceof Error) throw p;
        return p;
      },
    } as unknown as BotDeps["corridor"],
    usdc: USDC,
    coins: { tPYUSD: TPYUSD },
    attacks: [
      {
        id: "A1",
        attack: "Pay with a coin trading at $0.95",
        error: "PegBroken #101",
        code: 101,
        hash: "h1",
      },
      { id: "A16", attack: "Cash out below the floor", error: "Held, no payout", hash: "h16" },
    ],
    store: new Store(),
    site: "https://corridor.test",
    wallet: async () => key,
    submit: async (t) => {
      const name = (t as unknown as { name: string }).name;
      calls.push(`submit ${name}`);
      if (state.fail) throw state.fail;
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (name === "createPayoutAccount") state.hasAccount = true;
      return {
        hash: "f".repeat(64),
        value: name === "createRequest" ? Buffer.from(ID, "hex") : undefined,
      };
    },
    topUp: async (_k, coin, amount) => {
      calls.push(`topUp ${coin} ${amount}`);
    },
    rates: async () => ({ source: "exchangerate-api.com", rates: { NGN: 1532.5, KES: 129.1 } }),
    qr: async () => new Uint8Array([1, 2, 3]),
    payeeForm: async (chat) => (chat === CHAT ? "https://anchor.test/form?token=t" : undefined),
    verify: async () => [
      { name: "on the ledger", ok: true, detail: "CashedOut, 5.00 USD" },
      { name: "receipt adds up", ok: false, detail: "the amounts do not add up" },
    ],
    send: async (_chat, out) => {
      sent.push(out);
    },
    now: () => state.now,
  };
  return { bot: new Bot(deps), sent, calls, state, store: deps.store };
}

const last = (sent: Outgoing[]) => sent.at(-1)!;
const data = (out: Outgoing) => out.buttons?.flat().flatMap((b) => (b.data ? [b.data] : [])) ?? [];

test("a request is made on the ledger, sent with its QR code, and watched", async () => {
  const { bot, sent, calls, store } = setup();
  await bot.message(CHAT, "/request 5 4.90 48");
  assert.deepEqual(calls, ["createRequest", "submit createRequest"]);
  const out = last(sent);
  assert.ok(out.photo, "the link comes with a QR code");
  assert.match(out.text, new RegExp(`https://corridor.test/pay/${ID}`));
  assert.match(out.text, /5\.00 USD to land, never less than 4\.90 USD/);
  assert.match(out.text, /6\.25 USDC/);
  assert.deepEqual(Object.keys(store.get(CHAT).watching), [ID]);
});

test("two quick taps on /start set up one payout account", async () => {
  const { bot, calls, state } = setup();
  state.hasAccount = false;
  await Promise.all([bot.message(CHAT, "/start"), bot.message(CHAT, "/start")]);
  assert.deepEqual(calls, ["createPayoutAccount", "submit createPayoutAccount"]);
});

test("amounts that make no sense are refused with how to ask", async () => {
  const { bot, sent, calls } = setup();
  for (const text of ["/request", "/request five", "/request 5 6", "/request 5 4 9999"]) {
    await bot.message(CHAT, text);
    assert.doesNotMatch(last(sent).text, /did not work/, text);
  }
  assert.deepEqual(calls, []);
});

test("the payee hears when a request is paid and when the money lands, once each", async () => {
  const { bot, sent, state, store } = setup();
  await bot.message(CHAT, `/watch ${ID}`);
  const before = sent.length;
  await bot.check();
  assert.equal(sent.length, before, "nothing changed, so nothing is said");

  state.request = request("Paid", { paidAt: new Date() });
  state.progress = { cashout: { state: "withdrawing", attempts: 1 } };
  await bot.check();
  assert.match(last(sent).text, /✅ Paid/);
  assert.match(last(sent).text, /6\.25 USDC is in the payout account/);
  state.progress = { cashout: { state: "paid_anchor", attempts: 1 } };
  await bot.check();
  assert.equal(sent.length, before + 1, "each step of the payout is not news");

  state.request = request("CashedOut", { paidAt: new Date() });
  state.progress = { cashout: { state: "completed", attempts: 1, landed: "5.63" } };
  await bot.check();
  assert.match(last(sent).text, /✅ Cashed out/);
  assert.match(last(sent).text, /5\.00 USD landed/);
  assert.match(last(sent).text, /reports paying 5\.63 USD/);
  assert.deepEqual(store.get(CHAT).watching, {}, "a finished request is no longer watched");
});

test("a held payout offers to try again, and a closed request is reported once", async () => {
  const { bot, sent, state } = setup();
  await bot.message(CHAT, `/watch ${ID}`);
  state.request = request("Held", { paidAt: new Date() });
  await bot.check();
  assert.match(last(sent).text, /⏸️ Held/);
  assert.match(last(sent).text, /keeps the USDC/);
  assert.ok(data(last(sent)).some((d) => d.startsWith("cashout:")));

  const s = setup();
  await s.bot.message(CHAT, `/watch ${ID}`);
  s.state.now = new Date("2026-12-28T00:00:00Z"); // past the deadline, still Open on the ledger
  await s.bot.check();
  await s.bot.check();
  assert.equal(s.sent.filter((o) => /⌛ Expired/.test(o.text)).length, 1);
});

test("a payer picks a coin, gets test money, and pays from the chat", async () => {
  const { bot, sent, calls } = setup();
  await bot.message(CHAT, `/pay https://corridor.test/pay/${ID}`);
  const menu = last(sent);
  assert.match(menu.text, /6\.25 USDC/);
  assert.match(menu.text, /From Base: open the link/);
  const tpyusd = data(menu).find((d) => d.endsWith(":tPYUSD"));
  assert.ok(tpyusd);
  await bot.press(CHAT, tpyusd);
  assert.deepEqual(calls, ["topUp tPYUSD 63107621", `pay ${TPYUSD}`, `submit pay ${TPYUSD}`]);
  assert.match(last(sent).text, /✅ Paid: request abab/);
});

test("a request that is not open is not paid", async () => {
  const { bot, sent, calls, state } = setup();
  state.request = request("CashedOut");
  await bot.message(CHAT, `/pay ${ID}`);
  assert.match(last(sent).text, /cannot be paid/);
  assert.deepEqual(calls, []);
});

test("a refusal by the contract says that no funds moved, and other failures say what broke", async () => {
  const { bot, sent, state } = setup();
  state.fail = Object.assign(new Error("Refused"), { code: "NotOpen" });
  await bot.message(CHAT, `/pay ${ID}`);
  await bot.press(CHAT, data(last(sent)).find((d) => d.endsWith(":USDC"))!);
  assert.equal(last(sent).text, "The contract refused: NotOpen. No funds moved.");
  state.fail = new Error("timeout <30s>\nstack");
  await bot.message(CHAT, "/request 5");
  assert.equal(last(sent).text, "That did not work: timeout &lt;30s&gt;");
  await bot.message(CHAT, "/nothing-known");
  assert.match(last(sent).text, /What I can do/);
});

test("a price the oracles do not agree on is shown as refused", async () => {
  const { bot, sent, state } = setup();
  state.prices[USDC] = Object.assign(new Error("Refused"), { code: "QuorumFailed" });
  await bot.message(CHAT, "/prices");
  assert.match(last(sent).text, /⚠️ USDC: no agreed price \(QuorumFailed\), so it is refused/);
});

test("prices show what the contracts accept, the anchor, and labelled reference rates", async () => {
  const { bot, sent } = setup();
  await bot.message(CHAT, "/prices");
  const text = last(sent).text;
  assert.match(text, /✅ Accepted: USDC \$0\.9997/);
  assert.match(text, /⚠️ Off its peg: tPYUSD \$0\.9700 \(test coin\)/);
  assert.match(text, /To land 5\.00 USD the payer sends 6\.25 USDC/);
  assert.match(text, /reference rates from exchangerate-api\.com, not a quote/);
  assert.match(text, /NGN 1,532\.5/);
});

test("daily prices go out once, at the chosen hour", async () => {
  const { bot, sent, state } = setup();
  await bot.message(CHAT, "/daily 9");
  const before = sent.length;
  await bot.daily();
  assert.equal(sent.length, before, "not yet 9:00");
  state.now = new Date("2026-12-26T09:00:30Z");
  await bot.daily();
  await bot.daily();
  assert.equal(sent.length, before + 1);
  assert.match(last(sent).text, /<b>Prices, 2026-12-26 09:00 UTC<\/b>/);
  await bot.message(CHAT, "/daily off");
  state.now = new Date("2026-12-27T09:00:30Z");
  await bot.daily();
  assert.match(last(sent).text, /Daily prices are off/);
});

test("the lab and verify report with an icon and a word", async () => {
  const { bot, sent } = setup();
  await bot.message(CHAT, "/lab");
  assert.match(last(sent).text, /2 ways to cheat/);
  assert.match(last(sent).text, /🛡️ Blocked: A1/);
  assert.match(last(sent).text, /⏸️ Held: A16/);
  await bot.message(CHAT, `/verify ${ID}`);
  assert.match(last(sent).text, /1 passed, 1 failed/);
  assert.match(last(sent).text, /❌ Fail: receipt adds up/);
});

test("a pasted link shows the request, and an old button says to ask again", async () => {
  const { bot, sent } = setup();
  await bot.message(CHAT, `https://corridor.test/pay/${ID}`);
  assert.match(last(sent).text, /🟣 Open/);
  assert.ok(data(last(sent)).some((d) => d.startsWith("pay:")));
  await bot.press(CHAT, "pay:99");
  assert.match(last(sent).text, /That button has expired/);
});

test("the Telegram client sends buttons and keeps the token out of errors", async () => {
  const seen: { url: string; body: unknown }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    seen.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ ok: false, description: "Bad Request: chat not found" }));
  }) as unknown as typeof fetch;
  const telegram = new Telegram("123:SECRET", fake);
  await assert.rejects(
    telegram.send(1, {
      text: "hi",
      buttons: [
        [
          { text: "Go", data: "pay:0" },
          { text: "Open", url: "https://x" },
        ],
      ],
    }),
    (e: Error) => e.message === "Telegram sendMessage: Bad Request: chat not found",
  );
  assert.deepEqual((seen[0].body as { reply_markup: unknown }).reply_markup, {
    inline_keyboard: [
      [
        { text: "Go", callback_data: "pay:0" },
        { text: "Open", url: "https://x" },
      ],
    ],
  });
  assert.equal(html("<b>&"), "&lt;b&gt;&amp;");
});

test("when the anchor needs the payee, only the payee's chat gets the form", async () => {
  const urls = (out: Outgoing) => (out.buttons ?? []).flat().flatMap((b) => (b.url ? [b.url] : []));
  for (const [chat, gets] of [
    [CHAT, true],
    [CHAT + 1, false],
  ] as const) {
    const { bot, sent, state } = setup();
    await bot.message(chat, `/watch ${ID}`);
    state.request = request("Paid", { paidAt: new Date() });
    state.progress = { cashout: { state: "needs_payee", attempts: 1 } };
    await bot.check();
    assert.match(last(sent).text, /📝 Waiting for the payee/);
    assert.equal(
      urls(last(sent)).includes("https://anchor.test/form?token=t"),
      gets,
      `chat ${chat}`,
    );
    // Once the form is done, the payout going on is news again.
    state.progress = { cashout: { state: "withdrawing", attempts: 2 } };
    const before = sent.length;
    await bot.check();
    assert.equal(sent.length, before + 1);
  }
});

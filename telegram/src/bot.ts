// Corridor in Telegram: what the web app does on Stellar, plus notifications and daily
// prices. Each chat gets its own throwaway testnet wallet. Nothing here touches mainnet.
import type { Corridor, PaymentRequest, Progress, Quote, Status } from "@corridor/sdk";
import type { Transaction } from "@stellar/stellar-sdk";
import type { Store } from "./store.ts";
import { type Button, html, type Outgoing } from "./telegram.ts";

export interface Signer {
  publicKey(): string;
}

export interface Attack {
  id: string;
  attack: string;
  error: string;
  code?: number;
  hash: string;
}

/** What the bot needs from the world. Tests replace all of it. */
export interface BotDeps {
  corridor: Pick<
    Corridor,
    | "request"
    | "requests"
    | "receipt"
    | "progress"
    | "quote"
    | "createRequest"
    | "requestsOf"
    | "payoutAccount"
    | "hasPayoutAccount"
    | "createPayoutAccount"
    | "paymentOptions"
    | "coinAmount"
    | "pay"
    | "balance"
    | "withdraw"
    | "cashOut"
    | "price"
  >;
  usdc: string;
  /** Test coins on Stellar, by name. */
  coins: Record<string, string>;
  attacks: Attack[];
  store: Store;
  /** Where people open the app. */
  site: string;
  /** The chat's testnet wallet, created and funded with test XLM the first time. */
  wallet(chat: number): Promise<Signer>;
  /** Signs with `key` and submits. Returns the hash and the call's return value. */
  submit(tx: Transaction, key: Signer): Promise<{ hash: string; value?: unknown }>;
  /** Makes sure `key` holds at least `amount` of `coin` (7 decimals), with test money. */
  topUp(key: Signer, coin: string, amount: bigint): Promise<void>;
  /** Reference exchange rates: units of each currency per US dollar. */
  rates(): Promise<{ source: string; rates: Record<string, number> }>;
  qr(text: string): Promise<Uint8Array>;
  /**
   * The anchor's form for a payout waiting on the payee, if this chat's wallet
   * is the payee's. The service checks the wallet's signature.
   */
  payeeForm(chat: number, id: string): Promise<string | undefined>;
  /** The checks of `npm run verify -- --id`, read from the ledger. */
  verify(id: string): Promise<{ name: string; ok: boolean; detail: string }[]>;
  send(chat: number, out: Outgoing): Promise<unknown>;
  now?(): Date;
}

export const COMMANDS = [
  ["start", "Set up your test wallet"],
  ["request", "Ask to be paid: /request 5 [floor] [hours]"],
  ["quote", "What a payer sends: /quote 5"],
  ["pay", "Pay a request: /pay <link or ID>"],
  ["requests", "Your latest requests"],
  ["status", "Where a request is: /status <link or ID>"],
  ["receipt", "A paid request's receipt"],
  ["verify", "Check a request from the public ledger"],
  ["watch", "Get told when a request changes"],
  ["prices", "Prices now: oracles, anchor and local money"],
  ["daily", "Prices every day: /daily 8 (UTC hour) or /daily off"],
  ["wallet", "Your test wallet and payout account"],
  ["fund", "Add test USDC to your wallet"],
  ["withdraw", "Move USDC from your payout account to your wallet"],
  ["cashout", "Try a held payout again"],
  ["lab", "The attack lab: 16 ways to cheat"],
  ["help", "What this bot can do"],
] as const;

/** Shown wherever a request's state is: an icon and a word, never colour alone. */
const STATE: Record<Status, string> = {
  Open: "🟣 Open",
  Paid: "✅ Paid",
  CashedOut: "✅ Cashed out",
  Held: "⏸️ Held",
  Expired: "⌛ Expired",
  Cancelled: "↩️ Cancelled",
};

const ONE = 10_000_000n;
const usd = (cents: bigint | number, code = "USD") => `${(Number(cents) / 100).toFixed(2)} ${code}`;
const units = (amount: bigint) => (Number(amount) / 1e7).toFixed(7).replace(/\.?0+$/, "");
const short = (id: string) => `${id.slice(0, 6)}…${id.slice(-4)}`;
const when = (d: Date) => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
const ID = /[0-9a-f]{64}/i;
/** Dollars as typed, such as 5 or 12.50, in cents. */
const cents = (typed?: string) => {
  if (!typed || !/^\d{1,7}(\.\d{1,2})?$/.test(typed)) return undefined;
  return Math.round(Number(typed) * 100) || undefined;
};

class Reply extends Error {}

export class Bot {
  readonly #deps: BotDeps;
  /** Buttons carry at most 64 bytes, so they name requests by a number. */
  readonly #refs: string[] = [];
  /** Payout accounts being set up right now, so that two quick taps set up one. */
  readonly #settingUp = new Map<number, Promise<Signer>>();
  #checking = false;

  constructor(deps: BotDeps) {
    this.#deps = deps;
  }

  #ref(id: string) {
    const at = this.#refs.indexOf(id);
    return at >= 0 ? at : this.#refs.push(id) - 1;
  }

  #say = (chat: number, text: string, buttons?: Button[][]) =>
    this.#deps.send(chat, { text, buttons });

  #link = {
    pay: (id: string) => `${this.#deps.site}/pay/${id}`,
    receipt: (id: string) => `${this.#deps.site}/r/${id}`,
    tx: (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`,
  };

  // ---------- incoming ----------

  /** Answers one message. Never throws: a failure becomes the reply. */
  async message(chat: number, text: string) {
    const [command = "", ...args] = text.trim().split(/\s+/);
    const name = command.startsWith("/") ? command.slice(1).split("@")[0].toLowerCase() : "";
    await this.#guard(chat, () => this.#command(chat, name, args, text));
  }

  /** Answers a button press. */
  async press(chat: number, data: string) {
    const [action, ref, extra] = data.split(":");
    const id = ref === undefined ? undefined : this.#refs[Number(ref)];
    await this.#guard(chat, async () => {
      if (ref !== undefined && !id)
        throw new Reply("That button has expired. Send the command again.");
      switch (action) {
        case "status":
          return this.#status(chat, id!);
        case "pay":
          return this.#pay(chat, id!, extra);
        case "watch":
          return this.#watch(chat, id!);
        case "verify":
          return this.#verify(chat, id!);
        case "cashout":
          return this.#cashOut(chat, id!);
        default:
          return this.#command(chat, action, [], "");
      }
    });
  }

  async #guard(chat: number, work: () => Promise<unknown>) {
    try {
      await work();
    } catch (e) {
      const text =
        e instanceof Reply
          ? e.message
          : (e as { code?: string }).code
            ? `The contract refused: ${html((e as { code: string }).code)}. No funds moved.`
            : `That did not work: ${html(e instanceof Error ? e.message.split("\n")[0] : String(e))}`;
      await this.#say(chat, text).catch(() => undefined);
    }
  }

  #command(chat: number, name: string, args: string[], text: string) {
    const id = () => {
      const found = text.match(ID)?.[0] ?? args[0]?.match(ID)?.[0];
      if (!found)
        throw new Reply(
          `Send the request's link or ID with it: <code>/${name} &lt;link&gt;</code>`,
        );
      return found.toLowerCase();
    };
    switch (name) {
      case "start":
        return this.#start(chat);
      case "help":
        return this.#help(chat);
      case "quote":
        return this.#quote(chat, args);
      case "request":
        return this.#create(chat, args);
      case "requests":
        return this.#mine(chat);
      case "status":
        return this.#status(chat, id());
      case "receipt":
        return this.#receipt(chat, id());
      case "pay":
        return this.#pay(chat, id());
      case "watch":
        return this.#watch(chat, id());
      case "unwatch":
        return this.#unwatch(chat, id());
      case "verify":
        return this.#verify(chat, id());
      case "cashout":
        return this.#cashOut(chat, id());
      case "prices":
        return this.#prices(chat);
      case "daily":
        return this.#daily(chat, args[0]);
      case "wallet":
        return this.#wallet(chat);
      case "fund":
        return this.#fund(chat);
      case "withdraw":
        return this.#withdraw(chat, args[0]);
      case "lab":
        return this.#lab(chat);
      default:
        // A pasted link means "what is this?".
        if (ID.test(text)) return this.#status(chat, text.match(ID)![0].toLowerCase());
        return this.#help(chat);
    }
  }

  // ---------- the payee ----------

  /** The chat's wallet, with its payout account on the ledger. */
  #payee(chat: number): Promise<Signer> {
    let setUp = this.#settingUp.get(chat);
    if (!setUp) {
      setUp = this.#setUp(chat).finally(() => this.#settingUp.delete(chat));
      this.#settingUp.set(chat, setUp);
    }
    return setUp;
  }

  async #setUp(chat: number) {
    const { corridor } = this.#deps;
    const key = await this.#deps.wallet(chat);
    if (!(await corridor.hasPayoutAccount(key.publicKey()))) {
      await this.#deps.submit(await corridor.createPayoutAccount(key.publicKey()), key);
    }
    return key;
  }

  async #start(chat: number) {
    const key = await this.#payee(chat);
    const account = this.#deps.corridor.payoutAccount(key.publicKey());
    await this.#say(
      chat,
      [
        "<b>Corridor: get paid from anywhere, land the exact amount.</b>",
        "",
        "You name what must land and a floor. The payer pays in USDC on Stellar, Base, Ethereum or Arc, or in another dollar coin. Corridor cashes it out through an anchor, or you keep the dollars.",
        "",
        `Your test wallet: <code>${key.publicKey()}</code>`,
        `Your payout account: <code>${account}</code>`,
        "",
        "This runs on Stellar <b>testnet</b> with a test anchor: no real money moves. Try <code>/request 5</code>.",
      ].join("\n"),
      [
        [
          { text: "Prices now", data: "prices" },
          { text: "My requests", data: "requests" },
        ],
        [
          { text: "My wallet", data: "wallet" },
          { text: "Attack lab", data: "lab" },
        ],
      ],
    );
  }

  #help(chat: number) {
    return this.#say(
      chat,
      [
        "<b>What I can do</b> (Stellar testnet)",
        "",
        ...COMMANDS.map(([c, d]) => `/${c}: ${html(d)}`),
        "",
        "Paste a payment link to see where it is.",
      ].join("\n"),
    );
  }

  #describeQuote(q: Quote) {
    const lines = [
      `To land <b>${usd(q.fiatAmount, q.fiat)}</b>, the payer sends <b>${units(BigInt(q.usdc))} USDC</b>.`,
      `Paid out by ${html(q.anchor.name)}${q.anchor.simulated ? " (test anchor)" : ""}, fee ${html(q.fee)} USDC.`,
      `Rate locked until ${when(new Date(q.expiresAt))}.`,
    ];
    if (q.compared?.length) {
      lines.push("", `<b>Compared ${q.compared.length} anchors</b>`);
      for (const offer of q.compared) {
        lines.push(
          offer.unavailable
            ? `🚫 Not usable: ${html(offer.anchor)}, ${html(offer.unavailable)}`
            : `✅ Quoted: ${html(offer.anchor)}, ${units(BigInt(offer.usdc ?? 0))} USDC`,
        );
      }
    }
    return lines.join("\n");
  }

  async #quote(chat: number, args: string[]) {
    const amount = cents(args[0]);
    if (!amount) throw new Reply("Say how many US dollars should land: <code>/quote 5</code>");
    const key = await this.#payee(chat);
    const quote = await this.#deps.corridor.quote({ wallet: key.publicKey(), fiat: "USD", amount });
    await this.#say(chat, this.#describeQuote(quote));
  }

  async #create(chat: number, args: string[]) {
    const amount = cents(args[0]);
    if (!amount) {
      throw new Reply(
        "Say what should land, in US dollars: <code>/request 5</code>. Add a floor and the hours it stays open: <code>/request 5 4.90 48</code>",
      );
    }
    const floor = args[1] ? cents(args[1]) : Math.floor(amount * 0.99);
    if (!floor || floor > amount)
      throw new Reply("The floor must be a dollar amount no higher than the amount.");
    const hours = args[2] ? Number(args[2]) : 24;
    if (!(hours >= 1 && hours <= 720)) throw new Reply("A request stays open from 1 to 720 hours.");

    const { corridor } = this.#deps;
    const key = await this.#payee(chat);
    const quote = await corridor.quote({ wallet: key.publicKey(), fiat: "USD", amount });
    const tx = await corridor.createRequest(key.publicKey(), {
      quote,
      floor: BigInt(floor),
      expires: new Date((this.#deps.now?.() ?? new Date()).getTime() + hours * 3_600_000),
    });
    const { hash, value } = await this.#deps.submit(tx, key);
    if (!(value instanceof Uint8Array)) throw new Error("the ledger returned no request ID");
    const id = Buffer.from(value).toString("hex");
    this.#remember(chat, id, "Open:");
    await this.#deps.send(chat, {
      photo: await this.#deps.qr(this.#link.pay(id)),
      text: [
        `<b>Request ${short(id)}</b>: ${STATE.Open}`,
        `${usd(amount)} to land, never less than ${usd(floor)}.`,
        `The payer sends ${units(BigInt(quote.usdc))} USDC, from Stellar, Base, Ethereum or Arc.`,
        "",
        `Share this link: ${this.#link.pay(id)}`,
        `On the ledger: <a href="${this.#link.tx(hash)}">${hash.slice(0, 8)}…</a>`,
        "I will tell you when it is paid and when the money lands.",
      ].join("\n"),
      buttons: [
        [
          { text: "Open as the payer", url: this.#link.pay(id) },
          { text: "Pay it from here", data: `pay:${this.#ref(id)}` },
        ],
      ],
    });
  }

  async #mine(chat: number) {
    const key = await this.#deps.wallet(chat);
    const { corridor } = this.#deps;
    const requests = await corridor.requestsOf(corridor.payoutAccount(key.publicKey()), 10);
    if (!requests.length) throw new Reply("You have no requests yet. Try <code>/request 5</code>.");
    await this.#say(
      chat,
      [
        "<b>Your latest requests</b>",
        ...requests.map(
          (r) =>
            `${STATE[this.#effective(r)]}: ${usd(r.fiatAmount, r.fiatCode)}, <a href="${this.#link.receipt(r.id)}">${short(r.id)}</a>`,
        ),
      ].join("\n"),
      requests
        .slice(0, 5)
        .map((r) => [{ text: `${short(r.id)}: details`, data: `status:${this.#ref(r.id)}` }]),
    );
  }

  /** A request still Open after its deadline has expired, whatever the ledger says. */
  #effective(r: PaymentRequest): Status {
    return r.status === "Open" && r.requestExpires < (this.#deps.now?.() ?? new Date())
      ? "Expired"
      : r.status;
  }

  async #known(id: string) {
    const request = await this.#deps.corridor.request(id);
    if (!request) throw new Reply(`There is no request ${short(id)} on the ledger.`);
    return request;
  }

  async #status(chat: number, id: string) {
    const request = await this.#known(id);
    const status = this.#effective(request);
    const paid = ["Paid", "Held", "CashedOut"].includes(status);
    const progress = paid
      ? await this.#deps.corridor.progress(id).catch(() => undefined)
      : undefined;
    const lines = [
      `<b>Request ${short(id)}</b>: ${STATE[status]}`,
      `${usd(request.fiatAmount, request.fiatCode)} to land, never less than ${usd(request.fiatFloor, request.fiatCode)}.`,
      `The payer sends ${units(request.usdcRequired)} USDC.`,
      status === "Open" ? `The link closes ${when(request.requestExpires)}.` : "",
      request.paidAt ? `Paid ${when(request.paidAt)}.` : "",
      progress?.burn
        ? `Sent from ${html(progress.burn.source)}: <code>${html(progress.burn.hash.slice(0, 12))}…</code>`
        : "",
      this.#payoutLine(request, status, progress),
    ];
    const buttons: Button[][] = [
      [
        { text: "Receipt", url: this.#link.receipt(id) },
        { text: "Check on the ledger", data: `verify:${this.#ref(id)}` },
      ],
      [{ text: "Tell me when it changes", data: `watch:${this.#ref(id)}` }],
    ];
    if (status === "Open") buttons.unshift([{ text: "Pay it", data: `pay:${this.#ref(id)}` }]);
    if (status === "Held")
      buttons.unshift([{ text: "Try the payout again", data: `cashout:${this.#ref(id)}` }]);
    await this.#say(chat, lines.filter(Boolean).join("\n"), buttons);
  }

  #payoutLine(request: PaymentRequest, status: Status, progress?: Progress) {
    const payout = progress?.cashout;
    if (status === "CashedOut") {
      return payout?.landed
        ? `🏦 Landed. The test anchor reports paying ${html(payout.landed)} USD.`
        : "🏦 Landed.";
    }
    if (status === "Held") return "⏸️ The rate fell below the floor, so the payee keeps the USDC.";
    if (status !== "Paid") return "";
    switch (payout?.state) {
      case "delayed":
        return "⚠️ Payout delayed: the anchor is not answering. The USDC is safe in the payout account.";
      case "needs_payee":
        return "📝 Waiting for the payee to fill in the anchor's form: identity and bank details, once.";
      case "withdrawing":
      case "paid_anchor":
        return "🏦 Paying out through the anchor.";
      case undefined:
        return /^0{64}$/.test(request.quoteHash)
          ? "No automatic payout: it was made without a Corridor quote, so the USDC stays in the payout account."
          : "🏦 Cashing out through the anchor.";
      default:
        return "🏦 Cashing out through the anchor.";
    }
  }

  async #receipt(chat: number, id: string) {
    const request = await this.#known(id);
    const receipt = await this.#deps.corridor.receipt(id);
    if (!receipt)
      throw new Reply(
        `Request ${short(id)} is ${STATE[this.#effective(request)]}: no receipt yet.`,
      );
    const coin = Object.entries({ USDC: this.#deps.usdc, ...this.#deps.coins }).find(
      ([, contract]) => contract === receipt.assetIn,
    )?.[0];
    await this.#say(
      chat,
      [
        `<b>Receipt ${short(id)}</b>: ${STATE[this.#effective(request)]}`,
        `Paid by <code>${receipt.payer}</code>`,
        `Sent ${units(receipt.amountIn)} ${coin ?? "of another coin"}${receipt.sourceDomain === 27 ? "" : " from another chain"}`,
        `Received by the payee: ${units(receipt.usdcOut - receipt.refund)} USDC`,
        receipt.refund ? `Returned to the payer: ${units(receipt.refund)} USDC` : "",
        `Ledger ${receipt.ledger}. Read from the ledger, not from Corridor's records.`,
      ]
        .filter(Boolean)
        .join("\n"),
      [[{ text: "Open the receipt", url: this.#link.receipt(id) }]],
    );
  }

  // ---------- the payer ----------

  async #pay(chat: number, id: string, coin?: string) {
    const { corridor } = this.#deps;
    const request = await this.#known(id);
    const status = this.#effective(request);
    if (status !== "Open")
      throw new Reply(`Request ${short(id)} is ${STATE[status]}, so it cannot be paid.`);
    const options = await corridor.paymentOptions(request);
    const here = options.filter((o) => o.chain === "stellar");
    if (!coin) {
      const elsewhere = options
        .filter((o) => o.chain !== "stellar")
        .map((o) => o.chain[0].toUpperCase() + o.chain.slice(1));
      return this.#say(
        chat,
        [
          `<b>Pay ${usd(request.fiatAmount, request.fiatCode)}</b> to request ${short(id)}`,
          "From your test wallet here, in:",
          ...here.map((o) => `• ${units(BigInt(o.amount))} ${html(o.coin)}`),
          elsewhere.length ? `From ${elsewhere.join(", ")}: open the link in a browser.` : "",
          "If your wallet is short, I add test money first.",
        ]
          .filter(Boolean)
          .join("\n"),
        [
          ...here.map((o) => [
            {
              text: `Pay ${units(BigInt(o.amount))} ${o.coin}`,
              data: `pay:${this.#ref(id)}:${o.coin}`,
            },
          ]),
          [{ text: "Pay from another chain", url: this.#link.pay(id) }],
        ],
      );
    }
    const option = here.find((o) => o.coin === coin);
    if (!option) throw new Reply(`${html(coin)} is not offered for this request right now.`);
    const key = await this.#deps.wallet(chat);
    await this.#say(chat, `Paying ${units(BigInt(option.amount))} ${html(coin)}…`);
    const amount = await corridor.coinAmount(option.contract, request.usdcRequired);
    await this.#deps.topUp(key, coin, amount);
    const { hash } = await this.#deps.submit(
      await corridor.pay(key.publicKey(), request, option.contract, amount),
      key,
    );
    this.#remember(chat, id, "Paid:");
    await this.#say(
      chat,
      [
        `${STATE.Paid}: request ${short(id)}.`,
        `One transaction checked the price, delivered ${units(request.usdcRequired)} USDC and returned any change.`,
        `<a href="${this.#link.tx(hash)}">${hash.slice(0, 8)}…</a> on stellar.expert`,
      ].join("\n"),
      [[{ text: "Receipt", url: this.#link.receipt(id) }]],
    );
  }

  async #wallet(chat: number) {
    const { corridor, usdc } = this.#deps;
    const key = await this.#deps.wallet(chat);
    const account = corridor.payoutAccount(key.publicKey());
    const [held, earned] = await Promise.all([
      corridor.balance(usdc, key.publicKey()),
      corridor.balance(usdc, account).catch(() => undefined),
    ]);
    await this.#say(
      chat,
      [
        "<b>Your test wallet</b> (pays requests)",
        `<code>${key.publicKey()}</code>`,
        `${units(held ?? 0n)} USDC`,
        "",
        "<b>Your payout account</b> (gets paid; only you can move its money)",
        `<code>${account}</code>`,
        `${units(earned ?? 0n)} USDC`,
      ].join("\n"),
      [
        [
          { text: "Add test USDC", data: "fund" },
          { text: "Withdraw all", data: "withdraw" },
        ],
      ],
    );
  }

  async #fund(chat: number) {
    const key = await this.#deps.wallet(chat);
    const held = (await this.#deps.corridor.balance(this.#deps.usdc, key.publicKey())) ?? 0n;
    await this.#deps.topUp(key, "USDC", held + 10n * ONE);
    await this.#say(
      chat,
      "Added test USDC to your wallet, bought with test XLM. /wallet shows it.",
    );
  }

  async #withdraw(chat: number, typed?: string) {
    const { corridor, usdc } = this.#deps;
    const key = await this.#payee(chat);
    const held = (await corridor.balance(usdc, corridor.payoutAccount(key.publicKey()))) ?? 0n;
    const asked = typed && typed !== "all" ? BigInt(cents(typed) ?? 0) * 100_000n : held;
    if (!asked) throw new Reply("Your payout account holds no USDC.");
    if (asked > held) throw new Reply(`Your payout account holds ${units(held)} USDC.`);
    await this.#deps.topUp(key, "USDC", 0n); // the wallet must accept USDC
    const { hash } = await this.#deps.submit(
      await corridor.withdraw(key.publicKey(), key.publicKey(), asked),
      key,
    );
    await this.#say(
      chat,
      `Moved ${units(asked)} USDC to your wallet. <a href="${this.#link.tx(hash)}">${hash.slice(0, 8)}…</a>`,
    );
  }

  async #cashOut(chat: number, id: string) {
    const progress = await this.#deps.corridor.cashOut(id);
    this.#remember(chat, id, "");
    await this.#say(
      chat,
      `Asking the anchor for a new rate for ${short(id)} (${html(progress.cashout?.state ?? "pending")}). I will tell you what happens.`,
    );
  }

  // ---------- following requests ----------

  #remember(chat: number, id: string, state: string) {
    this.#deps.store.update(chat, (r) => {
      r.watching[id] = state;
    });
  }

  async #watch(chat: number, id: string) {
    const request = await this.#known(id);
    this.#remember(chat, id, this.#key(request, undefined, this.#effective(request)));
    await this.#say(
      chat,
      `Watching ${short(id)}: ${STATE[this.#effective(request)]}. I will tell you when it changes.`,
    );
  }

  async #unwatch(chat: number, id: string) {
    this.#deps.store.update(chat, (r) => {
      delete r.watching[id];
    });
    await this.#say(chat, `Stopped watching ${short(id)}.`);
  }

  /** What is worth telling: the status, and whether a payout is stuck. Not every step of it. */
  #key = (r: PaymentRequest, progress: Progress | undefined, status = r.status) =>
    `${status}:${({ delayed: "delayed", needs_payee: "form" } as Record<string, string>)[progress?.cashout?.state ?? ""] ?? ""}`;

  /** Reports every watched request whose state changed. Call it every few seconds. */
  async check() {
    if (this.#checking) return;
    this.#checking = true;
    try {
      const { store, corridor } = this.#deps;
      const chats = store.chats().filter(([, r]) => Object.keys(r.watching).length);
      const ids = [...new Set(chats.flatMap(([, r]) => Object.keys(r.watching)))];
      if (!ids.length) return;
      const requests = new Map((await corridor.requests(ids)).map((r) => [r.id, r]));
      const progress = new Map<string, Progress | undefined>();
      for (const r of requests.values()) {
        if (r.status !== "Open" && r.status !== "Expired" && r.status !== "Cancelled") {
          progress.set(r.id, await corridor.progress(r.id).catch(() => undefined));
        }
      }
      for (const [chat, record] of chats) {
        for (const [id, said] of Object.entries(record.watching)) {
          const request = requests.get(id);
          if (!request) continue;
          const status = this.#effective(request);
          const now = this.#key(request, progress.get(id), status);
          if (now === said) continue;
          const done = ["CashedOut", "Expired", "Cancelled"].includes(status);
          store.update(chat, (r) => {
            if (done) delete r.watching[id];
            else r.watching[id] = now;
          });
          await this.#notify(chat, request, status, progress.get(id)).catch(() => undefined);
        }
      }
    } finally {
      this.#checking = false;
    }
  }

  async #notify(chat: number, request: PaymentRequest, status: Status, progress?: Progress) {
    const r = request;
    const head = `<b>Request ${short(r.id)}</b>: ${STATE[status]}`;
    const receipt: Button[][] = [[{ text: "Receipt", url: this.#link.receipt(r.id) }]];
    switch (status) {
      case "Paid": {
        // The form signs the payee in at the anchor, so only the payee's chat gets it.
        const form =
          progress?.cashout?.state === "needs_payee"
            ? await this.#deps.payeeForm(chat, r.id).catch(() => undefined)
            : undefined;
        return this.#say(
          chat,
          `${head}\n${units(r.usdcRequired)} USDC is in the payout account.\n${this.#payoutLine(request, status, progress)}${form ? "\nOpen the form below. The payout goes on by itself once you are done." : ""}`,
          form ? [[{ text: "Fill in the anchor's form", url: form }], ...receipt] : receipt,
        );
      }
      case "CashedOut":
        return this.#say(
          chat,
          `${head}\n${usd(r.fiatAmount, r.fiatCode)} landed.\n${this.#payoutLine(request, status, progress)}`,
          receipt,
        );
      case "Held":
        return this.#say(chat, `${head}\n${this.#payoutLine(request, status, progress)}`, [
          [{ text: "Try the payout again", data: `cashout:${this.#ref(r.id)}` }],
          ...receipt,
        ]);
      case "Expired":
        return this.#say(chat, `${head}\nNobody paid before the deadline. Nothing was taken.`);
      case "Cancelled":
        return this.#say(
          chat,
          `${head}\nAny money that arrived late went back to the payer.`,
          receipt,
        );
      default:
        return this.#say(chat, head);
    }
  }

  // ---------- prices ----------

  async pricesText(chat: number) {
    const { corridor, usdc, coins } = this.#deps;
    const all = Object.entries({ USDC: usdc, ...coins });
    const [prices, quote, reference] = await Promise.all([
      Promise.all(
        all.map(([, id]) =>
          corridor.price(id).catch((e: { code?: string }) => e.code ?? "unavailable"),
        ),
      ),
      this.#payee(chat)
        .then((key) => corridor.quote({ wallet: key.publicKey(), fiat: "USD", amount: 500 }))
        .catch(() => undefined),
      this.#deps.rates().catch(() => undefined),
    ]);
    const lines = [
      `<b>Prices, ${when(this.#deps.now?.() ?? new Date())}</b>`,
      "",
      "<b>What Corridor's contracts accept</b> (two oracles must agree, within 1% of a dollar)",
    ];
    for (const [i, [name]] of all.entries()) {
      const p = prices[i];
      if (typeof p !== "bigint") {
        lines.push(`⚠️ ${name}: no agreed price (${html(p)}), so it is refused`);
        continue;
      }
      const dollars = Number(p) / 1e8;
      const ok = Math.abs(dollars - 1) <= 0.01;
      lines.push(
        `${ok ? "✅ Accepted" : "⚠️ Off its peg"}: ${name} $${dollars.toFixed(4)}${name === "USDC" ? "" : " (test coin)"}`,
      );
    }
    if (quote) {
      lines.push(
        "",
        "<b>Anchor</b>",
        `To land 5.00 USD the payer sends ${units(BigInt(quote.usdc))} USDC through ${html(quote.anchor.name)}, fee ${html(quote.fee)} USDC.`,
      );
    }
    if (reference) {
      lines.push(
        "",
        `<b>Local money per US dollar</b> (reference rates from ${html(reference.source)}, not a quote)`,
      );
      for (const [code, rate] of Object.entries(reference.rates)) {
        lines.push(`${code} ${rate.toLocaleString("en-US", { maximumFractionDigits: 2 })}`);
      }
    }
    return lines.join("\n");
  }

  async #prices(chat: number) {
    await this.#say(chat, await this.pricesText(chat), [
      [{ text: "Send these every day", data: "daily" }],
    ]);
  }

  async #daily(chat: number, typed?: string) {
    if (typed === "off") {
      this.#deps.store.update(chat, (r) => {
        delete r.daily;
      });
      return this.#say(chat, "Daily prices are off.");
    }
    const hour = typed === undefined ? 8 : Number(typed);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23)
      throw new Reply("Give an hour from 0 to 23 (UTC): <code>/daily 8</code>");
    this.#deps.store.update(chat, (r) => {
      r.daily = hour;
    });
    await this.#say(
      chat,
      `I will send prices every day at ${String(hour).padStart(2, "0")}:00 UTC. <code>/daily off</code> stops them.`,
    );
  }

  /** Sends the daily prices to every chat whose hour it is. Call it every few minutes. */
  async daily() {
    const now = this.#deps.now?.() ?? new Date();
    const today = now.toISOString().slice(0, 10);
    for (const [chat, record] of this.#deps.store.chats()) {
      if (record.daily !== now.getUTCHours() || record.sent === today) continue;
      this.#deps.store.update(chat, (r) => {
        r.sent = today;
      });
      await this.#say(chat, await this.pricesText(chat)).catch(() => undefined);
    }
  }

  // ---------- proof ----------

  async #lab(chat: number) {
    const { attacks } = this.#deps;
    const failed = attacks.filter((a) => a.code !== undefined).length;
    await this.#say(
      chat,
      [
        `<b>Attack lab</b>: ${attacks.length} ways to cheat, tried against the live contracts.`,
        `${failed} failed on the ledger; the rest were held at the floor.`,
        "",
        ...attacks.map(
          (a) =>
            `${a.code !== undefined ? "🛡️ Blocked" : "⏸️ Held"}: ${a.id} ${html(a.attack)} (<a href="${this.#link.tx(a.hash)}">${html(a.error)}</a>)`,
        ),
      ].join("\n"),
      [[{ text: "Open the lab", url: `${this.#deps.site}/lab` }]],
    );
  }

  async #verify(chat: number, id: string) {
    await this.#say(chat, `Checking ${short(id)} against the public ledger…`);
    const outcomes = await this.#deps.verify(id);
    const passed = outcomes.filter((o) => o.ok).length;
    await this.#say(
      chat,
      [
        `<b>Request ${short(id)}</b>: ${passed} passed, ${outcomes.length - passed} failed`,
        ...outcomes.map(
          (o) => `${o.ok ? "✅ Pass" : "❌ Fail"}: ${html(o.name)}, ${html(o.detail)}`,
        ),
        "",
        `Read from public ledgers, not from Corridor. Same as <code>npm run verify -- --id ${id}</code>`,
      ].join("\n"),
    );
  }
}

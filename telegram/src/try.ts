// The bot without Telegram: runs a payee's and a payer's commands against the public
// service on testnet and prints each reply. Needs no bot token.
//
//   npm run try -w telegram
//
// With --payee-form, against a service run with CASHOUT_FORM=payee (and, to
// test sign-in without SEP-45, CASHOUT_SIGN_IN=sep10): the payout waits for
// the anchor's form, the payee's chat gets it, and this script fills in the
// test anchor's form as the payee would in a browser.
import { fillTestForm, TEST_ANCHOR } from "@corridor/cli/anchor.ts";
import { root } from "@corridor/cli/stellar.ts";
import type { Bot } from "./bot.ts";
import { liveBot } from "./live.ts";
import type { Outgoing } from "./telegram.ts";

const PAYEE = 1;
const PAYER = 2;
const replies: Outgoing[] = [];
// Wallets are kept per service: a payout account lets in one service's cash-out key only.
const service = process.env.CORRIDOR_SERVICE_URL;
const saved = service
  ? `telegram-try-${new URL(service).host.replace(/[^a-z0-9]+/gi, "-")}`
  : "telegram-try";
const { bot } = liveBot(`${root}.corridor/${saved}.json`, async (chat, out) => {
  replies.push(out);
  const text = out.text
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
  const buttons =
    out.buttons
      ?.flat()
      .map((b) => `[${b.text}]`)
      .join(" ") ?? "";
  console.log(
    `\n── to ${chat === PAYEE ? "payee" : "payer"}${out.photo ? " (with a QR code)" : ""}\n${text}${buttons ? `\n${buttons}` : ""}`,
  );
});

async function say(chat: number, text: string) {
  console.log(`\n>> ${chat === PAYEE ? "payee" : "payer"}: ${text}`);
  await bot.message(chat, text);
}

/** Presses the button of the last reply whose callback data ends as given. */
async function press(chat: number, ending: string) {
  const button = replies
    .at(-1)
    ?.buttons?.flat()
    .find((b) => b.data?.endsWith(ending));
  if (!button?.data) throw new Error(`no button ending in ${ending}`);
  console.log(`\n>> ${chat === PAYEE ? "payee" : "payer"} presses [${button.text}]`);
  await bot.press(chat, button.data);
}

async function until(done: () => boolean, bot: Bot, seconds: number) {
  for (let waited = 0; waited < seconds && !done(); waited += 5) {
    await bot.check();
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
}

await say(PAYEE, "/start");
await say(PAYEE, "/prices");
await say(PAYEE, "/request 5");
const id = replies.at(-1)?.text.match(/\/pay\/([0-9a-f]{64})/)?.[1];
if (!id) throw new Error("no request was made");
await say(PAYER, "/start");
await say(PAYER, `/pay ${id}`);
await press(PAYER, ":USDC");
const told = (word: string) => () =>
  replies.some((r) => r.text.includes(word) && r.text.includes(id.slice(0, 6)));
if (process.argv.includes("--payee-form")) {
  const form = () =>
    replies.flatMap((r) => r.buttons?.flat() ?? []).find((b) => b.text.includes("form"))?.url;
  await until(() => !!form(), bot, 180);
  const url = form();
  if (!url) throw new Error("the payee was not sent the anchor's form");
  const amount = replies
    .map((r) => r.text.match(/([\d.]+) USDC is in the payout account/)?.[1])
    .find(Boolean);
  console.log("\n>> payee opens the anchor's form and fills it in");
  await fillTestForm(TEST_ANCHOR, url, amount ?? "0");
}
await until(told("Cashed out"), bot, 180);
await say(PAYEE, `/receipt ${id}`);
await say(PAYEE, `/verify ${id}`);
await say(PAYEE, "/wallet");
process.exit(told("Cashed out")() ? 0 : 1);

// The bot without Telegram: runs a payee's and a payer's commands against the public
// service on testnet and prints each reply. Needs no bot token.
//
//   npm run try -w telegram
import { root } from "@corridor/cli/stellar.ts";
import type { Bot } from "./bot.ts";
import { liveBot } from "./live.ts";
import type { Outgoing } from "./telegram.ts";

const PAYEE = 1;
const PAYER = 2;
const replies: Outgoing[] = [];
const { bot } = liveBot(`${root}.corridor/telegram-try.json`, async (chat, out) => {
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
await until(told("Cashed out"), bot, 180);
await say(PAYEE, `/receipt ${id}`);
await say(PAYEE, `/verify ${id}`);
await say(PAYEE, "/wallet");
process.exit(told("Cashed out")() ? 0 : 1);

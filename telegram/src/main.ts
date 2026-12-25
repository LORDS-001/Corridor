#!/usr/bin/env node
// Corridor's Telegram bot. Testnet only.
//
//   TELEGRAM_BOT_TOKEN=<from @BotFather> node telegram/src/main.ts
//
// CORRIDOR_SERVICE_URL picks the service (by default the public one) and SITE_URL the
// address in links. Each chat's throwaway testnet key is kept in .corridor/telegram.json.
import { root } from "@corridor/cli/stellar.ts";
import { COMMANDS } from "./bot.ts";
import { liveBot } from "./live.ts";
import { Telegram } from "./telegram.ts";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error("Set TELEGRAM_BOT_TOKEN to the token @BotFather gave you.");
  process.exit(1);
}

const telegram = new Telegram(token);
const { bot, service, site, log } = liveBot(`${root}.corridor/telegram.json`, (chat, out) =>
  telegram.send(chat, out),
);

await telegram.setCommands(COMMANDS.map(([command, description]) => ({ command, description })));
log("listening", { service, site });

const stop = new AbortController();
process.on("SIGTERM", () => stop.abort());
process.on("SIGINT", () => stop.abort());

const every = (ms: number, work: () => Promise<unknown>) => {
  const timer = setInterval(
    () => void work().catch((e) => log("tick_failed", { error: String(e) })),
    ms,
  );
  stop.signal.addEventListener("abort", () => clearInterval(timer));
};
every(15_000, () => bot.check());
every(60_000, () => bot.daily());

for await (const update of telegram.updates(stop.signal)) {
  // Each update runs on its own, so a slow payment does not hold up other chats.
  const message = update.message;
  if (message?.text) {
    log("message", { chat: message.chat.id, command: message.text.split(/\s/)[0].slice(0, 20) });
    void bot.message(message.chat.id, message.text);
  }
  const press = update.callback_query;
  if (press?.message && press.data) {
    void telegram.answer(press.id).catch(() => undefined);
    void bot.press(press.message.chat.id, press.data);
  }
}

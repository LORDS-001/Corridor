// What the container runs: the service, and the Telegram bot when TELEGRAM_BOT_TOKEN is set.
// The bot talks to the service inside the container and puts the public address in links.
// If the service stops, the container stops. If the bot stops, it starts again.
import { spawn } from "node:child_process";

const port = process.env.PORT ?? "8787";
const site =
  process.env.SITE_URL ||
  (process.env.RAILWAY_PUBLIC_DOMAIN && `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`) ||
  `http://localhost:${port}`;
const start = (file, env = {}) =>
  spawn(process.execPath, [file], { stdio: "inherit", env: { ...process.env, ...env } });

let stopping = false;
const service = start("service/src/main.ts");
service.on("exit", (code) => {
  stopping = true;
  bot?.kill();
  process.exit(code ?? 1);
});

let bot;
function runBot() {
  bot = start("telegram/src/main.ts", {
    CORRIDOR_SERVICE_URL: `http://localhost:${port}`,
    SITE_URL: site,
  });
  bot.on("exit", () => {
    if (!stopping) setTimeout(runBot, 10_000);
  });
}
if (process.env.TELEGRAM_BOT_TOKEN) runBot();

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    stopping = true;
    bot?.kill(signal);
    service.kill(signal);
  });
}

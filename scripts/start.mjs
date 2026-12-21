// Runs the quote service and the web app together. Ctrl+C stops both.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const run = (folder, ...args) =>
  spawn(process.execPath, args, { cwd: at(folder), stdio: "inherit" });

const running = [run("service", "src/main.ts"), run("web", at("node_modules/vite/bin/vite.js"))];
for (const child of running) {
  child.on("exit", (code) => {
    for (const other of running) other.kill();
    process.exitCode = code ?? 0;
  });
}

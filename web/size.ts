// Fails when the checkout page downloads too much JavaScript before it is
// usable. Code that loads later, such as wallets, does not count.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const LIMIT_KB = 300;

interface Chunk {
  file: string;
  imports?: string[];
}
const manifest: Record<string, Chunk> = JSON.parse(
  readFileSync(new URL("dist/.vite/manifest.json", import.meta.url), "utf8"),
);

const files = new Set<string>();
function add(name: string) {
  const { file, imports = [] } = manifest[name];
  if (files.has(file)) return;
  files.add(file);
  imports.forEach(add);
}
add("index.html");
add("src/pages/checkout.tsx");

const bytes = [...files]
  .map((file) => gzipSync(readFileSync(new URL(`dist/${file}`, import.meta.url))).length)
  .reduce((a, b) => a + b);
const kb = Math.round(bytes / 1_000);
console.log(`Checkout loads ${kb} KB of gzipped JavaScript. The limit is ${LIMIT_KB} KB.`);
process.exitCode = kb > LIMIT_KB ? 1 : 0;

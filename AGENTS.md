# Working in this repository

Corridor is a payment app on Stellar testnet. Rust contracts, TypeScript everywhere else.
[README.md](README.md) says what it does, [ARCHITECTURE.md](ARCHITECTURE.md) how.

## Set up

- Node 22.18 or later. It runs the TypeScript files directly, so there is no build step outside
  `web/`.
- For contracts: rustup (reads `rust-toolchain.toml`) and Stellar CLI 30.1.0.
- `npm ci` in the root installs every package.

## Commands

| Command                           | What it does                                       | Needs                    |
| --------------------------------- | -------------------------------------------------- | ------------------------ |
| `npm start`                       | Service on 8787, app on http://localhost:5173      | Network                  |
| `npm run verify`                  | Checks `deployments.json` against public ledgers   | Network                  |
| `npm run verify -- --id <id>`     | Checks one request                                 | Network                  |
| `npm run lint` / `npm run format` | Biome: check / fix                                 |                          |
| `npm run check`                   | Type-checks all packages                           |                          |
| `npm test`                        | JavaScript unit tests                              |                          |
| `bash scripts/check.sh`           | Contract format, tests, lints, Wasm build          | Rust                     |
| `npm run e2e -w web`              | Browser tests, with real testnet payments          | Network, Chromium        |
| `npm run deploy`                  | Deploys your own copy, rewrites `deployments.json` | Network, built contracts |
| `npm run agent`                   | Pays a request with x402, records it               | Network, `npm start`   |
| `npm run payee-form -w cli`       | A payout through the anchor's form, SEP-10 sign-in | Your own deployment      |
| `node mcp/src/main.ts`            | The MCP server, over stdio                         | Network                  |
| `npm run telegram`                | The Telegram bot                                   | Network, a bot token     |
| `npm run try -w telegram`         | The bot's commands in the terminal, paid for real  | Network                  |
| `npm run demo` / `npm run attack` | Live scenarios, rewrite `deployments.json`         | Your own deployment      |

## Rules

- Never edit `deployments.json` by hand. The scripts write it, and `verify` checks it.
- Keys live in `.corridor/`, which is git-ignored. They are throwaway testnet keys. Never commit
  them, and never put a mainnet key there.
- Money is an integer: cents for fiat, 7 decimals for USDC on Stellar, 6 on other chains.
- In `web/`, use the `--cor-*` variables from `tokens.css` for colour. Show a status with an icon
  and a word, not colour alone.
- A new contract error needs a test that triggers it.
- Before you commit: `npm run lint && npm run check && npm test`, plus `scripts/check.sh` if a
  contract changed.

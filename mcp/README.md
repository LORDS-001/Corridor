# Corridor MCP server

Lets an AI agent use Corridor on Stellar testnet: get paid, follow a payment, and pay.

| Tool | Does | Changes anything |
| --- | --- | --- |
| `get_quote` | A firm anchor quote: the USDC a payer sends to land an amount in US dollars, with every anchor compared | No |
| `create_request` | A payment request to the agent's own payout account, and the link to send the payer | Yes |
| `get_status` | Open, Paid, CashedOut, Held, Expired or Cancelled, with the payment and the payout | No |
| `get_receipt` | The receipt on the ledger: who paid, in which coin, what settled and what was refunded | No |
| `pay_request` | Pays a request in USDC through Corridor's x402 endpoint, up to the agent's cap | Yes |

## Use it

From a clone of this repository, after `npm ci`:

```bash
claude mcp add corridor -- node /path/to/Corridor/mcp/src/main.ts
```

Any MCP client works the same way: it runs `node mcp/src/main.ts` and talks over stdio.

| Variable | Default |
| --- | --- |
| `CORRIDOR_SECRET_KEY` | A throwaway testnet key, made on first use and kept in `.corridor/keys.json` |
| `CORRIDOR_SERVICE_URL` | The public service |
| `CORRIDOR_SITE_URL` | The service's address, which also serves the app |

The key gets test XLM from friendbot. Before it pays, it buys the test USDC it lacks with test XLM
on the testnet exchange. Only ever give it a testnet key.

# Architecture

How Corridor turns "I want 500 USD in my bank" into a payment link, and what each part is trusted
with. For setup, see the [README](README.md).

## The parts

| Part                                               | Runs      | Does                                                | Holds                         |
| -------------------------------------------------- | --------- | --------------------------------------------------- | ----------------------------- |
| [Router](contracts/corridor_router)                | On-chain  | Requests, payments, refunds, receipts               | No money between transactions |
| [Price guard](contracts/price_guard)               | On-chain  | Is this coin worth a dollar? Was the swap fair?     | Oracle settings               |
| [Exchange adapter](contracts/dex_adapter_soroswap) | On-chain  | Swaps through Soroswap                              | Nothing                       |
| [Payee account](contracts/payee_account)           | On-chain  | Smart account that the payee's wallet or passkey owns | The payee's USDC              |
| [Cash-out policy](contracts/cashout_policy)        | On-chain  | Limits what Corridor's key can do with that account | Used requests                 |
| [Verifiers](contracts/webauthn_verifier)            | On-chain  | Check passkey and ed25519 signatures                | Nothing                       |
| [Service](service)                                 | Off-chain | Anchor quotes, payouts, relays Circle's messages, pays fees for passkeys, takes x402 payments | The cash-out key, x402 USDC for seconds, XLM for fees |
| [MCP server](mcp)                                  | Agent's machine | Corridor's tools for AI agents                 | The agent's testnet key       |
| [Telegram bot](telegram)                           | Beside the service | The app in a chat: requests, payments, notifications, daily prices | Each chat's testnet key, and the test money it moves |
| [SDK](sdk) and [app](web)                          | Browser   | Build transactions, read the ledger                 | Nothing                       |

## A payment, step by step

1. **Quote.** The service asks the anchor for a firm quote (SEP-38) that lands the exact amount.
   The answer says how much USDC that takes. It also reads what the other anchors it knows
   publish, and reports the ones it cannot use and why.
2. **Request.** The payee signs `create_request`. Target, floor, USDC amount, anchor, quote hash
   and deadline are now on the ledger and cannot change.
3. **Payment on Stellar.** The payer signs one `pay` call. The router pulls the coin. If it is not
   USDC, the router checks its peg, swaps it, and checks the swap against the oracle price. Then
   it pays the payee exactly the USDC asked for and returns the rest.
4. **Or from another chain.** The payer burns USDC through Circle's CCTP. The burn carries the
   request ID and a refund address. Once Circle signs it, anyone can submit the message to
   `settle_cctp`. The service does this within seconds.
5. **Or from an agent.** The agent calls the x402 endpoint and gets `402` with the amount. It
   signs a USDC transfer to the service's intake account. The service checks that the request is
   still open and the transfer pays exactly that, submits it, then pays the request from the
   intake account. If the router refuses because someone paid first, the USDC goes back.
6. **Payout.** The service sees the `paid` event. If the quote has expired it gets a new one and
   compares it with the floor. If the floor still holds, the payee's account sends the USDC to the
   anchor. If not, the request is marked held and the USDC stays with the payee.

### Request states

```mermaid
stateDiagram-v2
  [*] --> Open
  Open --> Paid: pay / settle_cctp
  Open --> Cancelled: payee
  Open --> Expired: anyone, after the deadline
  Paid --> CashedOut: payout sent
  Paid --> Held: rate below the floor
  Held --> CashedOut: payout sent later
```

## Decisions that matter

**The router measures, it does not trust.** It reads its own USDC balance before and after a swap.
What an exchange claims to have paid does not count.

**The router is the only one who can redeem a cross-chain transfer.** Each burn names the router
as both the recipient and the only allowed caller. So USDC cannot be minted without the same
transaction settling the request or refunding the payer. A payment that arrives late, twice or too
small is refunded. Replays fail twice: in Circle's contract and in ours.

**A refund does not need our service.** `refund_cctp` is open to anyone with the signed message,
and pausing the router does not stop it.

**An oracle that fails is silent, not zero.** The guard needs at least two fresh readings from
different contracts that agree. Missing, stale or outlying readings do not count towards that.
Below the quorum, coin payments stop. Payments in USDC do not depend on oracles.

**Each payee has their own counter.** A request ID is
`sha256(router | payee | index)`. The app can list a payee's requests without an indexer, and
requests created at the same moment do not collide.

**The cash-out key can only finish what the payee started.** The payee owns the account
and can withdraw any time. Corridor's key sits behind the policy, which allows three things: send
one paid request's USDC to the anchor that request names, up to its amount, once, before the
deadline; mark that request cashed out or held; and prove control of the account to the anchor.
A stolen key cannot send the money anywhere else.

**x402 goes through an intake account, briefly.** The router's `pay` needs the payer to sign the
router call itself, and x402's exact scheme on Stellar signs a token transfer and nothing else.
Rather than ask agents for a custom signature, the service takes the standard transfer and pays
the request at once. Each step is saved before the next, so a restart finishes or refunds a
payment. A refund that may have been sent is left for a person to check, never sent twice. The
service is its own facilitator, with a fee account that cannot be the intake account.

**Anchors are chosen by what they publish.** An anchor is usable if its `stellar.toml` lists
Circle's USDC on testnet, it quotes USDC to the payee's currency over SEP-38, it offers SEP-24
withdrawals, and Corridor can sign in. Payouts go through one of them, `CASHOUT_ANCHOR`; the
others are listed with the reason they were not used.

**Sign-in: as the payout account, or as a shared account with a memo.** Where an anchor offers
SEP-45 with the web auth contract the payout account accepts, the payout account signs in as
itself. Elsewhere the cash-out key signs in with SEP-10, with a memo derived from the payout
account's address, so the anchor knows each payee as a separate customer. Either way the USDC
leaves the payout account itself, and cashout_policy limits where it goes.

**The anchor's form belongs to the payee.** A SEP-24 withdrawal opens a form at the anchor for KYC
and bank details. At the test anchor, Corridor fills it in with test data. Anywhere else the job
stops in `needs_payee` and is looked at every 30 seconds until the payee is done. The form's URL
signs the payee in at the anchor, so request progress never includes it: `POST
/v1/requests/<id>/form` returns it only to the payee, who signs the request ID and the time: a
wallet key signs it as is (the bot) or the SEP-53 way (wallets in the app), and a passkey signs
its hash as a WebAuthn challenge, checked against the key that owns the payout account. The policy is armed just before
the payment, so a slow payee cannot leave an allowance waiting.

**A payee needs no wallet.** A passkey can be the only owner of a payout account. The device signs
each call, [webauthn_verifier](contracts/webauthn_verifier) checks the signature on the ledger, and
the service pays the network fee. The service submits three calls only (`create_request`, `cancel`,
`transfer`), only for our account code, and never with its own authority. The app does not trust it
to create the account either: it compares the transaction on the ledger with the one it asked for.
The address comes from the passkey's ID, so signing in on another device needs no database.

## Who is trusted with what

| Party              | If it misbehaves                                                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Corridor's service | It can delay payouts, or pay out at a rate below the floor. It cannot redirect or keep money. The payee can withdraw the USDC directly. An x402 payment is the exception: for the seconds between the agent's transfer and the router call, the service holds it |
| The anchor         | It receives USDC and owes the local money, as with any off-ramp. Its licence and reputation cover that step, not our contracts         |
| Oracles            | At least two must be wrong in the same direction for a bad price to pass, and the payer's own minimum still applies                    |
| Circle             | CCTP's guarantees and Circle's signatures apply to cross-chain payments                                                                |
| Contract admin     | Can list coins, choose oracles and pause new payments. Cannot touch requests, balances or refunds                                      |

The first row is worth repeating: the floor comparison is off-chain, because anchor rates are. The
ledger shows both numbers, so a broken promise would be visible, but it is not prevented.

## Limits

- Testnet only, and not audited.
- One admin key. A mainnet deployment needs a multisig and a delay.
- Public RPC servers keep about a week of events. After that, `verify` can still confirm that a
  transaction succeeded or failed, but not read its events.
- A passkey works only on the domain where it was made. Finding its account from a new device needs
  the service's public key for fees, so changing that key would need a migration.
- A passkey account can receive and withdraw, but the checkout does not let it pay.
- An x402 receipt names the intake account as payer. The service's records, and the transfer on
  the ledger, name the agent.
- The service keeps its state in files, so it runs as a single instance. Payouts resume after a
  restart. Each file is replaced in one step, and the service exits if its disk turns read-only,
  so that the host restarts it.
- The heaviest call uses about 3% of the network's compute limit per transaction. `verify`
  measures this from the recorded transactions.

## Tests

| What                                                        | Where                                      |
| ----------------------------------------------------------- | ------------------------------------------ |
| Every contract function and error, in unit tests            | `contracts/*/src/test.rs`                  |
| Money maths and parsing with random inputs                  | proptest, in the same files                |
| The cross-chain message parser with arbitrary bytes         | [fuzz/](fuzz)                              |
| Quotes, payout retries, encoding, receipts                  | `*/test` in each package                   |
| A real payment in a browser, and WCAG checks in both themes | [web/e2e/](web/e2e)                        |
| Attacks against the live contracts                          | [cli/src/attack.ts](cli/src/attack.ts)     |
| Every recorded claim, daily                                 | [verify.yml](.github/workflows/verify.yml) |

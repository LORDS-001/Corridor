# DoraHacks submission

Text to paste into the BUIDL form. Lines in [brackets] are for you to fill in before submitting.

## Name

Corridor

## Tagline

Get paid from anywhere. Land the exact amount.

## Links

- App: https://corridor-production-c111f86c.up.railway.app (choose "Try it with a test wallet")
- Telegram bot: https://t.me/CorridorStellarBot (send /start)
- Code: https://github.com/LORDS-001/Corridor
- Demo video: https://youtu.be/stwjvabJ9Pg
- Contracts and transactions: `deployments.json` in the repository, checked by `npm run verify`

## Description

Freelancers and small exporters who are paid from abroad find out what they received only after
it arrives. Fees and exchange rates come off along the way, and the client often holds dollars on
another blockchain. In Canada, banks build a markup of about 1% to 4% into the exchange rate,
where it does not show as a fee (Financial Consumer Agency of Canada).

Corridor turns this around. The payee names the amount that must land, in their own currency, and
a floor. Corridor quotes it through a Stellar anchor and puts the request on the ledger. The payer
opens a link and pays in USDC on Stellar, Base, Ethereum or Arc, or in another dollar coin. One
Soroban transaction checks the payment, swaps if needed, delivers exactly the amount and returns
the change. Corridor then cashes it out through the anchor, but only above the payee's floor.

[What payees told us: number of interviews, the pattern, one quote.]

## How it uses Stellar

- **Soroban contracts:** a router, a price guard, an exchange adapter, a cash-out policy, and a
  smart account with passkey signers.
- **Anchors:** SEP-10 and SEP-45 for sign-in, SEP-38 for firm quotes, SEP-24 for the withdrawal.
  The service reads each anchor's `stellar.toml`, ranks the quotes it can use, and explains why it
  can't use the rest.
- **Oracles:** a coin other than USDC is accepted only if Reflector and RedStone both put it
  within 1% of a dollar, and the Soroswap swap matches their price.
- **Circle CCTP:** USDC burned on Base, Ethereum or Arc can be claimed only by the router. The
  router either settles the request or refunds the payer.
- **Passkeys:** a payee can own their account with a fingerprint or face, and Corridor pays the
  fees. Corridor's payout key can send one paid request's USDC to the anchor that request names,
  once.
- **AI agents:** an x402 endpoint for every request, and an MCP server with five tools.

## What to check

- `npm ci && npm run verify` reads public ledgers only, with no keys. It checks that the contracts
  run the published code and that every payment and attack happened as described.
- The attack lab (`/lab` in the app) lists 16 ways to cheat, each submitted for real.
- Every cross-chain path ran live: from Base, Arc and Ethereum, both settled and refunded in
  transit.

## What is not real yet

Testnet only, no audit. The bank payout is the Stellar Development Foundation's test anchor, which
moves no money and pays out only USD, so the demo lands USD. The rate floor is checked by Corridor's
service. If the service misbehaved, the on-chain policy still limits the money to the payee's
chosen anchor.

## Next

The first route is the United States to Canada: Canadian freelancers paid by US clients, who
today pay for the conversion in the rate and learn the Canadian amount only when it lands. No
anchor that pays out Canadian dollars passes Corridor's check yet, so the next steps are an anchor
that takes Circle USDC and quotes Canadian dollars, legal advice in both countries, an audit, and
a pilot with 20 payees. The plan, with sources: docs/launch-us-canada.md.

## Video

`npm run video -w web` records a captioned walk-through of the public app at 1920 by 1080, with a
real testnet payment. It lands under `web/test-results/` with `captions.srt`, for YouTube, and
`voiceover.md`, the same lines with their times, to read over it. `npm run video:finish -w web`
fast-forwards the waits for the ledger, labelled on screen, and makes the MP4; `npm run video:voice
-w web` reads the captions aloud with an ElevenLabs voice and plays the whole video 1.25 times
faster. Its scenes:

1. The problem, as an illustrated story marked "Illustrative scenario": Maya, a designer in
   Toronto, invoices a client in Austin US$2,000, expects about C$2,744, and gets C$2,609 after
   the rate slips and her bank keeps about 3% in the rate (inside the 1% to 4% that Canada's
   Financial Consumer Agency reports)
2. Corridor's logo and tagline
3. The payee makes an account with a test wallet and asks for 5 USD, with a floor of 4.95
4. The payer opens the link in a fresh browser and pays; the receipt
5. The floor: a real request whose payout was held, because the anchor's re-quote fell below it
6. The proof: the payment on Stellar Expert, the attack lab, and `npm run verify`, run during the
   recording
7. What works today and what is planned, then the logo again

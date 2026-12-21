# Corridor

**Get paid from anywhere. Land the exact amount.**

Corridor is a payment link for people who are paid from abroad. The payee names the amount they
want in local money and a floor. The payer pays in USDC on Stellar, Base, Ethereum or Arc, or in
another dollar coin. The payee gets that amount through a Stellar anchor, or keeps the dollars.

Built on [Stellar](https://stellar.org). Runs on testnet. The contracts are not audited.

<img src="docs/receipt.png" alt="A Corridor receipt: 5.00 USD landed, paid from Base, with a transaction hash for each step" width="380">

## Check it in 30 seconds

```bash
git clone https://github.com/LORDS-001/Corridor && cd Corridor
npm ci && npm run verify
```

This reads public ledgers only. It needs no keys and never asks a Corridor server. It checks that
every contract runs the recorded code, that every payment did what this page says, and that every
attack failed for the stated reason.

<!-- key: written by npm run readme -->
| What | Where |
| --- | --- |
| Router | [`CCZTPE…WYVF`](https://stellar.expert/explorer/testnet/contract/CCZTPEYRWWTPZNJA76QM6TXXH56XWZPVIY45LH3DHCXWTSMQVGDVWYVF) |
| A payment from Base, settled on Stellar | [`604dd46b…`](https://stellar.expert/explorer/testnet/tx/604dd46bad95d8036681040043f66ceb01ba8fde003567330de9eed5b741cf44) |
| An anchor payout under the on-chain policy | [`87bd6e12…`](https://stellar.expert/explorer/testnet/tx/87bd6e129a41d2232fdf4d7722374a88c516d4f6465483978092f4b1f3f6d879) |
| A depegged coin, refused | [`54eb7258…`](https://stellar.expert/explorer/testnet/tx/54eb7258b2e246a1433b566c8c3b1a25143cd851dc11da66a0eced4f2f4bea5a) |
<!-- /key -->

Every address and hash is in [deployments.json](deployments.json), which the scripts write.

## Who it is for

Freelancers and small exporters who invoice clients abroad. They do not know what will arrive
until it arrives: fees and rates come off along the way, and the client often holds dollars on a
different chain. Corridor turns this around. The payee says what must land, and the app works out
what the payer sends.

## It works

Each row is a real testnet transaction.

<!-- steps: written by npm run readme -->
| Step | Transaction |
| --- | --- |
| Request paid in USDC on Stellar | [`0543c5af…`](https://stellar.expert/explorer/testnet/tx/0543c5af043a66151b7207d47146ef0e220fae9747a029a462e042bb9ed68942) |
| Paid in another coin: price checked, swapped, change returned | [`d40ecbec…`](https://stellar.expert/explorer/testnet/tx/d40ecbecf049810cb959b116fba0e18643aca187a75920aaedac90891377bec8) |
| USDC burned on Base | [`0xa983db02…`](https://sepolia.basescan.org/tx/0xa983db025f8aff71ddc62aa8d19bfc48ff805948d1e1d3575f3fe89e0fd6398b) |
| The same payment settled on Stellar | [`604dd46b…`](https://stellar.expert/explorer/testnet/tx/604dd46bad95d8036681040043f66ceb01ba8fde003567330de9eed5b741cf44) |
| USDC burned on Arc | [`0x38440616…`](https://explorer.testnet.arc.io/tx/0x3844061693adf08eb80f901cc37825079909fa50fa95c40589fdd483c423d57b) |
| The same payment settled on Stellar | [`830803b4…`](https://stellar.expert/explorer/testnet/tx/830803b4f76b82a83d54d3aa2c2a2440c577319f89c8205529919983914c45f4) |
| Request closed while money was on its way: payer refunded | [`bc28c763…`](https://stellar.expert/explorer/testnet/tx/bc28c763373637a8bb705a926c4d65ae7ddddad62b463435e541473052d6ff36) |
| USDC sent to the anchor by the payee's smart account | [`87bd6e12…`](https://stellar.expert/explorer/testnet/tx/87bd6e129a41d2232fdf4d7722374a88c516d4f6465483978092f4b1f3f6d879) |
| Payout recorded on the request | [`f97ea1e9…`](https://stellar.expert/explorer/testnet/tx/f97ea1e901f6d4e5397d4c654dc97bdac28fdd2fe1bd6b6a7cfa7b69ab93bef2) |
| Rate fell below the floor: held, the payee keeps the USDC | [`ac3bb562…`](https://stellar.expert/explorer/testnet/tx/ac3bb562169b4f408caaf719839d30af0b06f5c3e3c6ec7ea0737bc78e24a28b) |
<!-- /steps -->

## Attack lab

`npm run attack` tries each way to cheat below. A wallet would refuse to send these, because they
fail in simulation, so the lab signs and submits them anyway. Each one failed on the ledger.

<!-- attacks: written by npm run readme -->
| # | Attempt | Stopped by | Result | Transaction |
| --- | --- | --- | --- | --- |
| A1 | Pay with a coin trading at $0.95 | Price guard | PegBroken #101 | [`54eb7258…`](https://stellar.expert/explorer/testnet/tx/54eb7258b2e246a1433b566c8c3b1a25143cd851dc11da66a0eced4f2f4bea5a) |
| A2 | Pay while an oracle price is stale | Price guard | StaleOracle #102 | [`a3fec57c…`](https://stellar.expert/explorer/testnet/tx/a3fec57c910054b1ce70b5fe96fd7b22c411aa09c1155de617981ad045068d88) |
| A3 | Pay while the oracles disagree | Price guard | QuorumFailed #103 | [`0c3d863c…`](https://stellar.expert/explorer/testnet/tx/0c3d863c5a4f852196c51b0c7b4b6180863e07a59420defca02bd6218492defc) |
| A4 | Pay through a manipulated pool | Price guard | RateDeviation #104 | [`21d8535f…`](https://stellar.expert/explorer/testnet/tx/21d8535faa411bda74b1c7aba233fdf41e62638f7d4b6edace3d4edd8c481c4b) |
| A5 | Take a swap below the payer's minimum | Router | SlippageExceeded #10 | [`2ea38928…`](https://stellar.expert/explorer/testnet/tx/2ea38928c128a76902a01b77806be8edd323b536839919185d886b0a9fbde258) |
| A6 | Pay after the deadline | Router | RequestExpired #5 | [`7f073972…`](https://stellar.expert/explorer/testnet/tx/7f073972256f8fbaa8ec33018b79f7d6f20385f7cc38fcce7640554bc9291618) |
| A7 | Pay a request that is already paid | Router | NotOpen #7 | [`d36a471d…`](https://stellar.expert/explorer/testnet/tx/d36a471db2cbee59f0cb42b1e5015a640d51e7e5a480682ce3d2f1d5e4435e82) |
| A8 | Underpay by the smallest possible unit | Router | InsufficientPayment #9 | [`ea70c23c…`](https://stellar.expert/explorer/testnet/tx/ea70c23c802d98dd8afcc00d6499148fcd9f45c4f6dff97dd6a17e7aeff6a253) |
| A9 | Pay with a coin that is not allowed | Router | AssetNotAllowed #8 | [`abeee512…`](https://stellar.expert/explorer/testnet/tx/abeee512c8779f7f114d8824b601b55f1e33e47beef580b5793820c9486dd5cc) |
| A10 | Replay a CCTP payment | Router | MessageUsed #11 | [`50614dfd…`](https://stellar.expert/explorer/testnet/tx/50614dfde21898655c8db8667f35163ca48b6f2bdc2e730e04c56de09255d97a) |
| A11 | Settle with CCTP money sent elsewhere | Router | WrongRecipient #12 | [`35f1ef23…`](https://stellar.expert/explorer/testnet/tx/35f1ef23598f674001c0fa7aa587140318b7d132fd61ad247e35bc3e2cbb2eac) |
| A12 | Expire an open request early | Router | NotExpired #6 | [`2b4b88f4…`](https://stellar.expert/explorer/testnet/tx/2b4b88f496774b6000404b3848fc18f558f2c9098ff6d739e706a5696f9acd92) |
| A13 | Pay while the router is paused | Router | Paused #1 | [`af3d51bf…`](https://stellar.expert/explorer/testnet/tx/af3d51bfdb3d078e5992f0b16c6e7267cd020afa630755c9ab2f894ce9d28554) |
| A14 | Cash out to an anchor the payee did not choose | Cash-out policy | AnchorNotAllowed #201 | [`f4ef3659…`](https://stellar.expert/explorer/testnet/tx/f4ef3659e338931309051cecf0dc3c65019d8c423bf9e7daf37c1c2d16028424) |
| A15 | Cash out more than the request paid | Cash-out policy | OverLimit #202 | [`d762dadd…`](https://stellar.expert/explorer/testnet/tx/d762dadd9394957163cf25eed1994e768c63aca72194014607cdc17153fda5b1) |
| A16 | Cash out after the rate fell below the floor | Rate floor | Held, no payout | [`71235c48…`](https://stellar.expert/explorer/testnet/tx/71235c48b123f572bd209f0b8a2b499c13af03823e658f54b6bb08440ebafe89) |
<!-- /attacks -->

## How it works

```mermaid
flowchart LR
  P[Payer] -- "USDC or another dollar on Stellar" --> R[Router]
  P -- "USDC on Base, Ethereum or Arc" --> C[Circle CCTP] --> R
  R -- "is the price fair?" --> G[Price guard]
  R -- "swap" --> D[Soroswap]
  R -- "exact USDC" --> A[Payee's smart account]
  R -. "anything over" .-> P
  A -- "only what the policy allows" --> N[Anchor] --> B[Local money]
```

- **One transaction.** A Stellar payment is checked, swapped, delivered and refunded together, or
  not at all.
- **Two prices must agree.** A coin other than USDC is accepted only if at least two oracle
  contracts put it within 1% of a dollar, and the swap matches their price.
- **Cross-chain money cannot get stuck.** Only the router can redeem the transfer. It either
  settles the request or refunds the payer.
- **The payout key is on a leash.** The payee's wallet owns the account. Corridor's key can send
  one paid request's USDC to the anchor that request names, once, before the deadline.

[ARCHITECTURE.md](ARCHITECTURE.md) has the details and the trust assumptions.

## What is real, and what is not

Real, on public testnets: the contracts, USDC, Circle's CCTP and its attestations, the Soroswap
exchange, the Reflector and RedStone oracles, and the anchor protocols (SEP-10, 24, 38 and 45).

Not real, or not proven:

- **The bank payout is simulated.** The anchor is the Stellar Development Foundation's test
  anchor. It runs the real protocol but moves no fiat. Its forms are filled with test data. It
  offers only USD for this flow today, so the demo lands USD.
- **The anchor's own figure can differ.** It reports paying a little more than it quoted.
  Corridor compares the floor with the quote.
- **tPYUSD and tUSDX are our own test coins.** We provide their liquidity and part or all of
  their prices, and the scripts reset their pools between runs.
- **The floor check runs in our service.** Target, floor and anchor are fixed on the ledger when
  the request is made. Comparing them with a new rate happens off-chain, because rates do. If the
  service misbehaved, the policy still limits the money to the payee's chosen anchor.
- **The held demo is staged.** The test rate is fixed, so that request's floor is set one cent
  above it.
- **Payments from Ethereum Sepolia** use the same code as Base and Arc, but have not been run live.
- **No audit, no mainnet deployment, no users yet.**

## Run it

You need Node 22.18 or later. For the contracts, also [rustup](https://rustup.rs) and
[Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30.1.0. `make` is optional: each
target is one of these commands.

```bash
npm ci
npm start               # the quote service and the app, at http://localhost:5173
npm run verify          # check the record above, no keys needed
npm test                # JavaScript tests
npm run e2e -w web      # a real payment in a browser, and accessibility checks
bash scripts/check.sh   # contract format, tests, lints and build
```

The contracts on testnet are CI's own Linux build of this source. After every build, CI runs
`node scripts/reproducible.mjs` to check that the two still match, byte for byte. A build on
Windows gives different bytes for two of the contracts.

In the app, choose **Try it with a test wallet**. There is nothing to install or fund.

The demo and the attack lab act as the contracts' admin: they set test prices and pause the
router. So they run against your own copy, which takes about three minutes to deploy:

```bash
bash scripts/check.sh   # builds the contracts
npm run deploy          # deploys them and rewrites deployments.json
npm run demo            # one payment of each kind, live. Add "-- base" to pay from Base
npm run attack          # the attack lab, live
npm run verify          # check your own record
```

Every key these create is a throwaway testnet key, kept in `.corridor/`. The demo pays from Arc,
where USDC is also the gas, and sends itself what it needs. Paying from Base needs a little
testnet ETH in the demo wallet.

## Layout

| Folder | What is in it |
| --- | --- |
| [contracts/](contracts) | Router, price guard, exchange adapter, cash-out policy, smart account, signature verifiers |
| [sdk/](sdk) | TypeScript client for browsers and Node |
| [service/](service) | Quotes, payouts and the cross-chain relayer |
| [web/](web) | The app |
| [cli/](cli) | Deploy, demo, attack lab and verify |
| [fuzz/](fuzz) | Fuzz target for cross-chain messages |

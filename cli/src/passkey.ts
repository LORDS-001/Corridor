// A payee with a passkey and nothing else: no wallet, no XLM. The sponsor pays
// the network fees, and the passkey approves the request.
import { Corridor, type PasskeyOwner, submit, toHex } from "@corridor/sdk";
import { scValToNative } from "@stellar/stellar-sdk";
import { firmQuote, HOME, signIn } from "./anchor.ts";
import { softwarePasskey } from "./authenticator.ts";
import { cents, connectCashout, quoteHash, quotes, toUnits, usdcString } from "./cashout.ts";
import { accounts, external, hex, loadDeployment, rpcUrl, send } from "./stellar.ts";

/** Creates an account owned by a new passkey, and a request for what `usdc` lands. */
export async function passkeyRequest(usdc: bigint) {
  const deployment = loadDeployment();
  const corridor = new Corridor({ deployment, rpcUrl });
  const { sponsor } = await accounts("sponsor");
  const passkey = softwarePasskey();
  const { hash: created } = await send(
    sponsor,
    corridor.passkeyAccountOperation({
      sponsor: sponsor.publicKey(),
      cashoutKey: deployment.cashoutKey,
      credentialId: passkey.id,
      publicKey: passkey.publicKey,
    }),
  );
  const found = await corridor.findPasskeyAccount(passkey.id, sponsor.publicKey());
  if (!found) throw new Error("the passkey's account is not where it should be");
  const owner: PasskeyOwner = { ...found, sign: passkey.sign };

  const cashout = await connectCashout(owner.account);
  const quote = await firmQuote(await signIn(cashout.signer), { sell_amount: usdcString(usdc) });
  quotes.put(hex(quoteHash(quote)), { quote, created_at: new Date().toISOString() });
  const target = cents(quote.buy_amount);
  const tx = await corridor.createRequest(owner, {
    quote: {
      id: quote.id,
      hash: hex(quoteHash(quote)),
      anchor: { name: HOME, account: external.testAnchorAccount, simulated: true },
      fiat: "USD",
      fiatAmount: Number(target),
      usdc: toUnits(quote.sell_amount, 7).toString(),
      fee: quote.fee.total,
      rate: Number(quote.buy_amount) / Number(quote.sell_amount),
      expiresAt: quote.expires_at,
    },
    floor: (target * 99n) / 100n,
    expires: new Date(Date.now() + 86_400_000),
  });
  tx.sign(sponsor);
  const requested = await submit(corridor.network, tx);
  const id = scValToNative(requested.value!) as Uint8Array;
  return {
    id,
    request: toHex(id),
    account: owner.account,
    setup: created,
    created: requested.hash,
    cashout,
  };
}

import { Link } from "wouter";
import { useTitle } from "../components/layout.tsx";
import { SettlementRoute } from "../components/settlement.tsx";
import { Landed, Skeleton } from "../components/ui.tsx";
import { deployment } from "../lib/corridor.ts";
import { fiat } from "../lib/format.ts";
import { useRequest } from "../lib/hooks.ts";

const example = deployment.cashouts?.find((c) => c.outcome === "landed")?.request;

/** A real payment from testnet, read from the ledger as the page loads. */
function Example({ id }: { id: string }) {
  const { data, error } = useRequest(id);
  if (!data) {
    if (error) return null;
    return (
      <div className="card lg">
        <Skeleton lines={6} />
      </div>
    );
  }
  const { fiatAmount, fiatFloor, fiatCode } = data.request;
  return (
    <div className="card lg stack loose">
      <div className="stack tight">
        <h2 style={{ fontSize: "1.125rem", lineHeight: "1.625rem" }}>A real testnet payment</h2>
        <Landed cents={fiatAmount} code={fiatCode} />
        <p className="small muted">
          Guaranteed at least {fiat(fiatFloor)} {fiatCode}
        </p>
      </div>
      <SettlementRoute known={data} />
    </div>
  );
}

const SNIPPET = `const quote = await corridor.quote({ wallet, fiat: "USD", amount: 500 });
const tx = await corridor.createRequest(wallet, { quote, floor: 495n, expires });
// The payee's wallet signs and submits tx. Then share /pay/<id>.
const request = await corridor.request(id); // read from the ledger`;

export default function Landing() {
  useTitle("Get paid from anywhere");
  return (
    <>
      <section className="hero">
        <div>
          <div className="stack loose">
            <h1>Get paid from anywhere. Land the exact amount.</h1>
            <p className="lede">
              Name the amount you want in your bank. Your client pays with the dollars they already
              hold, on the chain they already use. You get that amount, or you keep the dollars.
            </p>
            <div className="row">
              <Link href="/app/new" className="btn primary lg">
                Create a payment request
              </Link>
              {example && (
                <Link href={`/r/${example}`} className="btn secondary lg">
                  See a live receipt
                </Link>
              )}
            </div>
          </div>
          {example && <Example id={example} />}
        </div>
      </section>
      <section className="section">
        <h2>One link takes any of these</h2>
        <div className="thirds">
          <div>
            <h3>USDC on Stellar</h3>
            <p className="muted">
              Settles in one transaction, in about five seconds. Whatever is overpaid goes straight
              back.
            </p>
          </div>
          <div>
            <h3>USDC on Base, Ethereum or Arc</h3>
            <p className="muted">
              Moves through Circle's own transfer protocol. If the request closes on the way, the
              payer is refunded.
            </p>
          </div>
          <div>
            <h3>Another dollar coin</h3>
            <p className="muted">
              Two price sources must agree it trades near $1 before it is swapped. If they do not,
              nothing is taken.
            </p>
          </div>
        </div>
      </section>
      <section className="section">
        <h2>A floor under every payout</h2>
        <p className="lede">
          You set a target and a floor, and both are written to the ledger. Rates can move between
          payment and payout. If the anchor's rate still lands your floor, you are paid out. If not,
          Corridor stops, and the dollars stay in an account that only you own.
        </p>
      </section>
      <section className="section">
        <h2>{deployment.attacks.length} ways to break it, all stopped</h2>
        <p className="lede">
          Depegged coins, stale prices, replayed transfers, redirected payouts. We sent each one to
          the live contracts, and you can open every failed transaction.
        </p>
        <p style={{ marginTop: 20 }}>
          <Link href="/lab" className="btn secondary">
            Open the attack lab
          </Link>
        </p>
      </section>
      <section className="section stack">
        <h2>For developers</h2>
        <p className="lede">
          The SDK builds the transactions and reads requests straight from the ledger. Payers and
          payees sign with their own wallets.
        </p>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls */}
        <pre className="code" tabIndex={0}>
          {SNIPPET}
        </pre>
      </section>
    </>
  );
}

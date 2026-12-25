import { type AnchorOffer, type Quote, toHex } from "@corridor/sdk";
import { scValToNative } from "@stellar/stellar-sdk";
import { Ban, CheckCircle } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useLocation } from "wouter";
import { ConnectWallet, useTitle } from "../components/layout.tsx";
import { AddressTag, Button, ErrorNote, Skeleton } from "../components/ui.tsx";
import { corridor } from "../lib/corridor.ts";
import { fiat, parseCents, timeLeft, units } from "../lib/format.ts";
import { useLoad, useNow } from "../lib/hooks.ts";
import { useWallet } from "../lib/wallet.tsx";

const DEADLINES = [
  [1, "1 hour"],
  [24, "24 hours"],
  [72, "3 days"],
] as const;

function Setup({ address, onDone }: { address: string; onDone(): void }) {
  const wallet = useWallet();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const create = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await wallet.send(await corridor.createPayoutAccount(address));
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card stack">
      <h2>Set up your payout account</h2>
      <p className="muted">
        Payments arrive in an account that only your wallet controls. Corridor may do one thing with
        it: send a paid request's dollars to the anchor you chose, once, before the deadline. The
        contract enforces that.
      </p>
      <div className="well">
        <AddressTag address={corridor.payoutAccount(address)} label="payout account address" />
      </div>
      <Button kind="primary" large busy={busy && "Creating the account"} onClick={create}>
        Create the account
      </Button>
      <p className="hint">You sign one transaction, and only need to do this once.</p>
      <ErrorNote error={error} />
    </div>
  );
}

/** Every anchor the service asked, best first, and why the others cannot be used. */
function Compared({ offers }: { offers: AnchorOffer[] }) {
  // "Best" means something only when there was more than one quote.
  const quoted = offers.filter((offer) => !offer.unavailable).length;
  return (
    <details className="compare">
      <summary>Compared {offers.length} anchors</summary>
      <ul className="offers">
        {offers.map((offer, i) => (
          <li key={offer.anchor} className="stack tight">
            <div className="row between">
              <span className="mono small">{offer.anchor}</span>
              {offer.unavailable ? (
                <span className="badge">
                  <Ban size={13} aria-hidden /> Not usable
                </span>
              ) : (
                <span className="badge green">
                  <CheckCircle size={13} aria-hidden />{" "}
                  {i === 0 && quoted > 1 ? "Best rate" : "Quoted"}
                </span>
              )}
            </div>
            <p className="hint">
              {offer.unavailable
                ? `Corridor can't use it: ${offer.unavailable}.`
                : `The payer sends ${units(offer.usdc ?? "0")} USDC. Fee ${Number(offer.fee).toFixed(2)} USDC.`}
            </p>
          </li>
        ))}
      </ul>
    </details>
  );
}

function QuoteCard({ quote }: { quote: Quote }) {
  const now = useNow();
  return (
    <div className="well">
      <dl className="facts">
        <div>
          <dt>The payer sends</dt>
          <dd className="num">
            <strong>{units(quote.usdc)} USDC</strong>
          </dd>
        </div>
        <div>
          <dt>Rate, fee included</dt>
          <dd className="num">
            1 USDC = {quote.rate.toFixed(4)} {quote.fiat}
          </dd>
        </div>
        <div>
          <dt>Anchor fee</dt>
          <dd className="num">{Number(quote.fee).toFixed(2)} USDC</dd>
        </div>
        <div>
          <dt>Paid out by</dt>
          <dd>{quote.anchor.name} (test anchor)</dd>
        </div>
        <div>
          <dt>Rate locked for</dt>
          <dd className="num">{timeLeft(new Date(quote.expiresAt), now)}</dd>
        </div>
      </dl>
      {quote.compared && quote.compared.length > 1 && <Compared offers={quote.compared} />}
    </div>
  );
}

function RequestForm({ address }: { address: string }) {
  const wallet = useWallet();
  const [, navigate] = useLocation();
  const [amount, setAmount] = useState("5.00");
  const [floorText, setFloorText] = useState<string>();
  const [hours, setHours] = useState<number>(24);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();

  const target = parseCents(amount);
  // Ask the anchor once the payee stops typing.
  const [asked, setAsked] = useState(target);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(target), 500);
    return () => clearTimeout(timer);
  }, [target]);
  const quote = useLoad(
    async () =>
      asked === undefined
        ? undefined
        : corridor.quote({ wallet: address, fiat: "USD", amount: asked }),
    [address, asked],
  );
  const current = quote.data?.fiatAmount === target && !quote.error ? quote.data : undefined;

  const defaultFloor =
    target === undefined ? "" : fiat(Math.floor((target * 99) / 100)).replaceAll(",", "");
  const floor = parseCents(floorText ?? defaultFloor);
  const floorProblem =
    target === undefined
      ? undefined
      : floor === undefined
        ? "Enter an amount, such as 4.95."
        : floor > target
          ? "The floor cannot be above the amount you want to land."
          : undefined;

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!current || !wallet.payee || floor === undefined || floorProblem) return;
    setBusy(true);
    setError(undefined);
    try {
      const tx = await corridor.createRequest(wallet.payee, {
        quote: current,
        floor: BigInt(floor),
        expires: new Date(Date.now() + hours * 3_600_000),
      });
      const { value } = await wallet.send(tx);
      navigate(`/app/r/${toHex(scValToNative(value!) as Uint8Array)}`);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };

  return (
    <form className="card stack loose" onSubmit={create}>
      <div className="field">
        <label htmlFor="amount">You want to land</label>
        <div className={`input amount ${target === undefined ? "bad" : ""}`}>
          <input
            id="amount"
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            aria-describedby="amount-hint"
            aria-invalid={target === undefined}
            onChange={(e) => setAmount(e.target.value)}
          />
          <span className="suffix">USD</span>
        </div>
        <p id="amount-hint" className={`hint ${target === undefined ? "bad" : ""}`}>
          {target === undefined
            ? "Enter an amount, such as 5.00."
            : "The test anchor pays out up to about 8.50 USD at a time."}
        </p>
      </div>
      <div className="field">
        <label htmlFor="floor">Never pay out less than</label>
        <div className={`input amount ${floorProblem ? "bad" : ""}`}>
          <input
            id="floor"
            inputMode="decimal"
            autoComplete="off"
            value={floorText ?? defaultFloor}
            aria-describedby="floor-hint"
            aria-invalid={!!floorProblem}
            onChange={(e) => setFloorText(e.target.value)}
          />
          <span className="suffix">USD</span>
        </div>
        <p id="floor-hint" className={`hint ${floorProblem ? "bad" : ""}`}>
          {floorProblem ?? "If the rate falls below this, you keep the dollars instead."}
        </p>
      </div>
      <div className="field">
        <label htmlFor="deadline">The payer has</label>
        <div className="input">
          <select id="deadline" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
            {DEADLINES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {current ? (
        <QuoteCard quote={current} />
      ) : quote.error && !quote.loading ? (
        <ErrorNote error={quote.error} />
      ) : (
        target !== undefined && <Skeleton lines={3} />
      )}
      <Button
        kind="primary"
        type="submit"
        large
        disabled={!current || !!floorProblem}
        busy={busy && "Creating the request"}
      >
        Create request
      </Button>
      <ErrorNote error={error} />
    </form>
  );
}

export default function NewRequest() {
  useTitle("New request");
  const { address } = useWallet();
  const account = useLoad(
    async () => (address ? corridor.hasPayoutAccount(address) : undefined),
    [address],
  );
  return (
    <div className="page narrow stack loose">
      <div className="stack tight">
        <h1>New payment request</h1>
        <p className="muted">Say what you want to land. Corridor works out what the payer sends.</p>
      </div>
      {!address ? (
        <div className="card">
          <ConnectWallet payee />
        </div>
      ) : account.data === undefined ? (
        <Skeleton lines={4} />
      ) : account.data ? (
        <RequestForm address={address} />
      ) : (
        <Setup address={address} onDone={account.reload} />
      )}
    </div>
  );
}

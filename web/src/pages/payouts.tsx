import { StrKey } from "@stellar/stellar-sdk";
import { type FormEvent, useState } from "react";
import { Link } from "wouter";
import { ConnectWallet, useTitle } from "../components/layout.tsx";
import {
  AddressTag,
  Button,
  ErrorNote,
  Note,
  Skeleton,
  StatusBadge,
  TxLink,
} from "../components/ui.tsx";
import { corridor, deployment } from "../lib/corridor.ts";
import { fiat, short, units } from "../lib/format.ts";
import { useLoad } from "../lib/hooks.ts";
import { useWallet } from "../lib/wallet.tsx";

const { usdc } = deployment.external;

function Withdraw({
  address,
  balance,
  onDone,
}: {
  address: string;
  balance: bigint;
  onDone(): void;
}) {
  const wallet = useWallet();
  // A passkey's address is the payout account itself, so there is nothing to suggest.
  const [to, setTo] = useState(StrKey.isValidContract(address) ? "" : address);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [sent, setSent] = useState<string>();
  const valid = StrKey.isValidEd25519PublicKey(to) || StrKey.isValidContract(to);
  const withdraw = async (event: FormEvent) => {
    event.preventDefault();
    if (!wallet.payee) return;
    setBusy(true);
    setError(undefined);
    try {
      if ((await corridor.balance(usdc, to)) === undefined) {
        throw new Error("That account cannot hold USDC yet. Add a USDC trustline to it first.");
      }
      const { hash } = await wallet.send(await corridor.withdraw(wallet.payee, to, balance));
      setSent(hash);
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card stack" onSubmit={withdraw}>
      <h2>Move USDC out</h2>
      <p className="muted">You own this account, so you can take the dollars any time.</p>
      <div className="field">
        <label htmlFor="to">Send to</label>
        <div className={`input ${to && !valid ? "bad" : ""}`}>
          <input
            id="to"
            className="mono"
            autoComplete="off"
            spellCheck={false}
            value={to}
            aria-invalid={!!to && !valid}
            onChange={(e) => setTo(e.target.value.trim())}
          />
        </div>
        {to && !valid && <p className="hint bad">This is not a valid Stellar address.</p>}
      </div>
      <Button type="submit" disabled={!valid || balance === 0n} busy={busy && "Sending"}>
        Send all {units(balance)} USDC
      </Button>
      <ErrorNote error={error} />
      {sent && (
        <Note title="Sent">
          <TxLink hash={sent} />
        </Note>
      )}
    </form>
  );
}

function Account({ address }: { address: string }) {
  const account = corridor.payoutAccount(address);
  const { data, error, reload } = useLoad(
    async () => {
      const [exists, balance, requests] = await Promise.all([
        corridor.hasPayoutAccount(address),
        corridor.balance(usdc, account),
        corridor.requestsOf(account),
      ]);
      return { exists, balance: balance ?? 0n, requests };
    },
    [address],
    10_000,
  );
  if (!data) return error ? <ErrorNote error={error} /> : <Skeleton lines={4} />;
  if (!data.exists) {
    return (
      <div className="card stack">
        <h2>No payout account yet</h2>
        <p className="muted">You create it with your first payment request.</p>
        <div>
          <Link href="/app/new" className="btn primary">
            Create a request
          </Link>
        </div>
      </div>
    );
  }
  const waiting = data.requests.filter((r) => r.status === "Held" || r.status === "Paid");
  return (
    <div className="split">
      <div className="stack loose">
        <div className="card kpi">
          <span className="small muted">In your payout account</span>
          <strong>{units(data.balance)} USDC</strong>
          <AddressTag address={account} label="payout account address" />
        </div>
        <div className="card stack">
          <h2>Waiting to be paid out</h2>
          {waiting.length ? (
            <ul className="stack tight">
              {waiting.map((r) => (
                <li key={r.id} className="row between">
                  <Link href={`/app/r/${r.id}`} className="mono small">
                    {short(r.id)}
                  </Link>
                  <span className="num small">
                    {fiat(r.fiatAmount)} {r.fiatCode}
                  </span>
                  <StatusBadge status={r.status} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Nothing. Every paid request has been paid out.</p>
          )}
        </div>
      </div>
      <Withdraw address={address} balance={data.balance} onDone={reload} />
    </div>
  );
}

export default function Payouts() {
  useTitle("Payouts");
  const { address } = useWallet();
  return (
    <div className={`page stack loose ${address ? "" : "narrow"}`}>
      <h1>Payouts</h1>
      {address ? (
        <Account address={address} />
      ) : (
        <div className="card">
          <ConnectWallet payee />
        </div>
      )}
    </div>
  );
}

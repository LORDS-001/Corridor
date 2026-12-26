import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useTitle } from "../components/layout.tsx";
import { SettlementRoute } from "../components/settlement.tsx";
import {
  Button,
  CopyButton,
  ErrorNote,
  Landed,
  Note,
  Skeleton,
  StatusBadge,
  When,
} from "../components/ui.tsx";
import { corridor, serviceUrl } from "../lib/corridor.ts";
import { fiat, short, units } from "../lib/format.ts";
import { useRequest } from "../lib/hooks.ts";
import { useWallet } from "../lib/wallet.tsx";

function Share({ id }: { id: string }) {
  const link = `${window.location.origin}/pay/${id}`;
  const agentLink = `${serviceUrl}/v1/requests/${id}/x402`;
  const [qr, setQr] = useState<string>();
  useEffect(() => {
    void QRCode.toDataURL(link, { width: 360, margin: 2 }).then(setQr);
  }, [link]);
  return (
    <div className="card stack">
      <h2>Share this link</h2>
      <div className="row">
        {qr && <img className="qr" src={qr} alt="QR code of the payment link" />}
        <div className="stack" style={{ flex: "1 1 200px", minWidth: 0 }}>
          <div className="well row between" style={{ flexWrap: "nowrap" }}>
            <span className="mono small" style={{ overflowWrap: "anywhere" }}>
              {link}
            </span>
            <CopyButton value={link} label="payment link" />
          </div>
          <Link href={`/pay/${id}`} className="btn secondary">
            Open it as the payer
          </Link>
        </div>
      </div>
      <details className="compare">
        <summary>For AI agents: pay with x402</summary>
        <div className="stack tight">
          <div className="well row between" style={{ flexWrap: "nowrap" }}>
            <span className="mono small" style={{ overflowWrap: "anywhere" }}>
              {agentLink}
            </span>
            <CopyButton value={agentLink} label="x402 address" />
          </div>
          <p className="hint">
            An agent with testnet USDC on Stellar gets HTTP 402 here, signs the transfer and calls
            again. Corridor's MCP server does this for agents as the pay_request tool.
          </p>
        </div>
      </details>
    </div>
  );
}

export default function RequestPage({ id }: { id: string }) {
  useTitle(`Request ${short(id)}`);
  const { data, error, loading, reload } = useRequest(id);
  const wallet = useWallet();
  const [busy, setBusy] = useState<string>();
  const [failure, setFailure] = useState<unknown>();
  /** The anchor's form, once the payee has signed for it. Never stored. */
  const [form, setForm] = useState<string>();
  if (!data) {
    return (
      <div className="page stack">
        {loading ? (
          <Skeleton lines={5} />
        ) : error ? (
          <ErrorNote error={error} />
        ) : (
          <Note title="This request does not exist">Check the link.</Note>
        )}
      </div>
    );
  }
  const { request, progress } = data;
  const mine = !!wallet.address && corridor.payoutAccount(wallet.address) === request.payee;
  const act = async (label: string, work: () => Promise<unknown>) => {
    setBusy(label);
    setFailure(undefined);
    try {
      await work();
      reload();
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(undefined);
    }
  };
  const payout = progress?.cashout?.state;
  const stuck = request.status === "Held" || payout === "delayed";
  const waiting = request.status === "Paid" && payout === "needs_payee";
  return (
    <div className="page stack loose">
      <div className="stack tight">
        <div className="row">
          <h1>Request {short(id)}</h1>
          <StatusBadge status={request.status} inTransit={!!progress?.burn} />
        </div>
        <Landed cents={request.fiatAmount} code={request.fiatCode} />
        <p className="muted">
          Guaranteed at least {fiat(request.fiatFloor)} {request.fiatCode}, or you keep the dollars.
        </p>
      </div>
      <div className="split">
        <div className="card">
          <SettlementRoute known={data} />
        </div>
        <div className="stack loose">
          {request.status === "Open" && <Share id={id} />}
          {waiting && (
            <div className="card stack">
              <h2>The anchor needs your details</h2>
              <p className="muted">
                Once, before it pays you: who you are and where to send the money. You fill in the
                anchor's own form, so Corridor never sees them. The payout goes on by itself when
                you are done.
              </p>
              {!mine ? (
                <p className="muted">Connect the payee's wallet or passkey to open the form.</p>
              ) : form ? (
                <a href={form} target="_blank" rel="noreferrer" className="btn primary">
                  Open the anchor's form
                </a>
              ) : (
                <Button
                  kind="primary"
                  busy={busy === "form" && "Waiting for your signature"}
                  onClick={() =>
                    act("form", async () =>
                      setForm((await corridor.payeeForm(id, await wallet.prove(id))).form),
                    )
                  }
                >
                  Sign to get the form
                </Button>
              )}
            </div>
          )}
          {stuck && (
            <div className="card stack">
              <h2>
                {request.status === "Held" ? "You keep the dollars" : "The payout is delayed"}
              </h2>
              <p className="muted">
                {request.status === "Held"
                  ? `The anchor's new rate would land less than ${fiat(request.fiatFloor)} ${request.fiatCode}, so nothing was paid out. ${units(request.usdcRequired)} USDC is in your payout account.`
                  : "The anchor is not answering. Your USDC is safe in your payout account."}
              </p>
              <Button
                kind="primary"
                busy={(busy === "retry" || payout === "pending") && "Trying again"}
                onClick={() => act("retry", () => corridor.cashOut(id))}
              >
                Try the payout again
              </Button>
              <Link href="/app/payouts" className="btn secondary">
                Move the USDC out
              </Link>
            </div>
          )}
          <div className="card stack">
            <h2>Details</h2>
            <dl className="facts">
              <div>
                <dt>The payer sends</dt>
                <dd className="num">{units(request.usdcRequired)} USDC</dd>
              </div>
              <div>
                <dt>Deadline</dt>
                <dd>
                  <When date={request.requestExpires} />
                </dd>
              </div>
              <div>
                <dt>Request ID</dt>
                <dd className="address">
                  <span className="mono">{short(id)}</span>
                  <CopyButton value={id} label="request ID" />
                </dd>
              </div>
            </dl>
            {request.status !== "Open" && (
              <Link href={`/r/${id}`} className="btn secondary">
                View the receipt
              </Link>
            )}
            {request.status === "Open" && mine && (
              <Button
                kind="danger"
                busy={busy === "cancel" && "Cancelling"}
                onClick={() =>
                  act("cancel", async () => wallet.send(await corridor.cancel(wallet.payee!, id)))
                }
              >
                Cancel this request
              </Button>
            )}
            <ErrorNote error={failure} />
          </div>
        </div>
      </div>
    </div>
  );
}

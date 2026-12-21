import type { PaymentRequest } from "@corridor/sdk";
import { Download, Plus } from "lucide-react";
import { Link } from "wouter";
import { ConnectWallet, useTitle } from "../components/layout.tsx";
import { Button, CopyButton, ErrorNote, Skeleton, StatusBadge, When } from "../components/ui.tsx";
import { corridor } from "../lib/corridor.ts";
import { fiat, short, units } from "../lib/format.ts";
import { useLoad } from "../lib/hooks.ts";
import { useWallet } from "../lib/wallet.tsx";

const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);

function exportCsv(requests: PaymentRequest[]) {
  const rows = [
    ["request", "status", "currency", "target", "floor", "usdc", "paid_at"],
    ...requests.map((r) => [
      r.id,
      r.status,
      r.fiatCode,
      fiat(r.fiatAmount).replaceAll(",", ""),
      fiat(r.fiatFloor).replaceAll(",", ""),
      units(r.usdcRequired).replaceAll(",", ""),
      r.paidAt?.toISOString() ?? "",
    ]),
  ];
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([rows.map((r) => r.join(",")).join("\n")]));
  link.download = "corridor-requests.csv";
  link.click();
  URL.revokeObjectURL(link.href);
}

function Requests({ address }: { address: string }) {
  const { data, error } = useLoad(
    () => corridor.requestsOf(corridor.payoutAccount(address)),
    [address],
    10_000,
  );
  if (!data) return error ? <ErrorNote error={error} /> : <Skeleton lines={4} />;
  if (!data.length) {
    return (
      <div className="card stack">
        <h2>No requests yet</h2>
        <p className="muted">Ask for the exact amount you want to land, and share the link.</p>
        <div>
          <Link href="/app/new" className="btn primary">
            Create your first request
          </Link>
        </div>
      </div>
    );
  }
  const month = new Date().toISOString().slice(0, 7);
  const landed = data.filter(
    (r) => r.status === "CashedOut" && r.paidAt?.toISOString().startsWith(month),
  );
  const held = data.filter((r) => r.status === "Held");
  return (
    <div className="stack loose">
      <div className="kpis">
        <div className="card kpi">
          <span className="small muted">Landed this month</span>
          <strong>{fiat(sum(landed.map((r) => r.fiatAmount)))} USD</strong>
        </div>
        <div className="card kpi">
          <span className="small muted">Open requests</span>
          <strong>{data.filter((r) => r.status === "Open").length}</strong>
        </div>
        <div className="card kpi">
          <span className="small muted">Held in dollars</span>
          <strong>{units(sum(held.map((r) => r.usdcRequired)))} USDC</strong>
        </div>
      </div>
      <div className="card table-wrap" tabIndex={0} role="region" aria-label="Requests">
        <table>
          <thead>
            <tr>
              <th>Request</th>
              <th>Status</th>
              <th className="right">You land</th>
              <th className="right">Payer sends</th>
              <th>Deadline</th>
            </tr>
          </thead>
          <tbody>
            {data.map((r) => (
              <tr key={r.id}>
                <td>
                  <span className="address">
                    <Link href={`/app/r/${r.id}`} className="mono" title={r.id}>
                      <span className="sr">Request </span>
                      {short(r.id)}
                    </Link>
                    <CopyButton value={r.id} label="request ID" />
                  </span>
                </td>
                <td>
                  <StatusBadge status={r.status} />
                </td>
                <td className="right num">
                  {fiat(r.fiatAmount)} <span className="muted">{r.fiatCode}</span>
                </td>
                <td className="right num">
                  {units(r.usdcRequired)} <span className="muted">USDC</span>
                </td>
                <td className="muted">
                  <When date={r.requestExpires} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div>
        <Button onClick={() => exportCsv(data)}>
          <Download size={16} aria-hidden /> Export as CSV
        </Button>
      </div>
    </div>
  );
}

export default function Dashboard() {
  useTitle("Requests");
  const { address } = useWallet();
  if (!address) {
    return (
      <div className="page narrow stack loose">
        <div className="stack tight">
          <h1>Your payment requests</h1>
          <p className="muted">Connect the wallet you want to get paid to.</p>
        </div>
        <div className="card">
          <ConnectWallet />
        </div>
      </div>
    );
  }
  return (
    <div className="page stack loose">
      <div className="row between">
        <h1>Your payment requests</h1>
        <Link href="/app/new" className="btn primary">
          <Plus size={16} aria-hidden /> New request
        </Link>
      </div>
      <Requests address={address} />
    </div>
  );
}

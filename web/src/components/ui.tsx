import type { Status } from "@corridor/sdk";
import {
  AlertTriangle,
  ArrowRightLeft,
  Ban,
  Check,
  CheckCheck,
  CheckCircle,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  PauseCircle,
  TimerOff,
} from "lucide-react";
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useState } from "react";
import { EXPLORER } from "../lib/corridor.ts";
import { explain } from "../lib/explain.ts";
import { fiat, short, when } from "../lib/format.ts";
import { CHAINS } from "../lib/legs.ts";

// ---------- buttons ----------

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  kind?: "primary" | "accent" | "secondary" | "ghost" | "danger";
  /** What the button is doing right now. Disables it while set. */
  busy?: string | false;
  large?: boolean;
  full?: boolean;
};
export function Button({
  kind = "secondary",
  busy,
  large,
  full,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  const classes = ["btn", kind, large && "lg", full && "full"].filter(Boolean).join(" ");
  return (
    <button type="button" className={classes} disabled={disabled || !!busy} {...rest}>
      {busy ? (
        <>
          <Loader2 size={16} className="spin" aria-hidden /> {busy}
        </>
      ) : (
        children
      )}
    </button>
  );
}

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_500);
    return () => clearTimeout(timer);
  }, [copied]);
  const text = copied ? "Copied" : `Copy ${label}`;
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={text}
      title={text}
      onClick={() => navigator.clipboard.writeText(value).then(() => setCopied(true))}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

// ---------- on-chain identifiers ----------

/** A small mirrored pattern, the same for the same address everywhere. */
function Identicon({ address }: { address: string }) {
  let seed = 0;
  for (const c of address) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  const cells = [];
  for (let x = 0; x < 3; x++) {
    for (let y = 0; y < 5; y++) {
      if (!((seed >> (x * 5 + y)) & 1)) continue;
      cells.push(<rect key={`${x}${y}`} x={x + 1} y={y + 1} width={1} height={1} />);
      if (x < 2) cells.push(<rect key={`${x}${y}m`} x={5 - x} y={y + 1} width={1} height={1} />);
    }
  }
  return (
    <svg
      className="identicon"
      width={20}
      height={20}
      viewBox="0 0 7 7"
      fill={`hsl(${seed % 360} 60% 60%)`}
      aria-hidden
    >
      {cells}
    </svg>
  );
}

export function AddressTag({ address, label = "address" }: { address: string; label?: string }) {
  const kind = address.startsWith("C") ? "contract" : "account";
  return (
    <span className="address">
      <Identicon address={address} />
      <span className="mono" title={address}>
        <span aria-hidden>{short(address)}</span>
        <span className="sr">{address}</span>
      </span>
      <CopyButton value={address} label={label} />
      <a
        className="icon-btn"
        href={`${EXPLORER}/${kind}/${address}`}
        target="_blank"
        rel="noreferrer"
        aria-label={`Open ${label} in the explorer`}
      >
        <ExternalLink size={14} />
      </a>
    </span>
  );
}

export function TxLink({ hash, chain = "stellar" }: { hash: string; chain?: string }) {
  return (
    <span className="address">
      <a
        className="mono"
        href={`${CHAINS[chain].explorer}${hash}`}
        target="_blank"
        rel="noreferrer"
        title={hash}
      >
        {short(hash.replace(/^0x/, ""))}
        <span className="sr">, transaction on {CHAINS[chain].name}</span>
      </a>
      <CopyButton value={hash} label="transaction hash" />
    </span>
  );
}

// ---------- amounts and dates ----------

export function Landed({ cents, code }: { cents: bigint; code: string }) {
  return (
    <span className="landed">
      {fiat(cents)} <small>{code}</small>
    </span>
  );
}

export const When = ({ date }: { date: Date }) => (
  <time dateTime={date.toISOString()} title={date.toUTCString()}>
    {when(date)}
  </time>
);

// ---------- status ----------

const STATUSES: Record<Status, [color: string, word: string, Icon: typeof Clock]> = {
  Open: ["lilac", "Open", Clock],
  Paid: ["green", "Paid", CheckCircle],
  CashedOut: ["green", "Cashed out", CheckCheck],
  Held: ["gold", "Held", PauseCircle],
  Expired: ["", "Expired", TimerOff],
  Cancelled: ["", "Cancelled", Ban],
};
export function StatusBadge({ status, inTransit }: { status: Status; inTransit?: boolean }) {
  const [color, word, Icon] =
    inTransit && status === "Open"
      ? (["teal", "In transit", ArrowRightLeft] as const)
      : STATUSES[status];
  return (
    <span className={`badge ${color}`}>
      <Icon size={13} aria-hidden /> {word}
    </span>
  );
}

// ---------- messages ----------

export function Note({
  kind = "",
  title,
  children,
}: {
  kind?: "" | "bad" | "warn";
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className={`note ${kind}`} role={kind === "bad" ? "alert" : undefined}>
      <AlertTriangle size={18} aria-hidden />
      <div>
        <strong>{title}</strong>
        {children}
      </div>
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const { title, detail, hash } = explain(error);
  return (
    <Note kind="bad" title={title}>
      {detail} {hash && <TxLink hash={hash} />}
    </Note>
  );
}

export const Skeleton = ({ lines = 3 }: { lines?: number }) => (
  <div className="stack" role="status" aria-label="Loading">
    {[95, 77, 59, 41, 23].slice(0, lines).map((width) => (
      <div key={width} className="skeleton" style={{ width: `${width}%` }} />
    ))}
  </div>
);

// Keyboard users can only scroll what they can focus.
export const ScrollTable = ({ label, children }: { label: string; children: ReactNode }) => (
  // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls
  <section className="card table-wrap" tabIndex={0} aria-label={label}>
    <table>{children}</table>
  </section>
);

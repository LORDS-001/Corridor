const CENTS = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Cents as "1,234.50". Exact for any size. */
export function fiat(cents: bigint | number): string {
  const value = BigInt(cents);
  const fraction = (value % 100n).toString().padStart(2, "0");
  return `${(value / 100n).toLocaleString("en-US")}.${fraction}`;
}

/** A decimal string from an anchor, such as "8.5714", as "8.57". */
export const fiatString = (amount: string) => CENTS.format(Number(amount));

/** Token units as a decimal, without trailing zeros. */
export function units(amount: bigint | string, decimals = 7): string {
  const value = BigInt(amount);
  const scale = 10n ** BigInt(decimals);
  const fraction = (value % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return (value / scale).toLocaleString("en-US") + (fraction && `.${fraction}`);
}

/** "4.95" as 495. Undefined unless it is a positive amount with whole cents. */
export function parseCents(text: string): number | undefined {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return undefined;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return cents > 0 ? cents : undefined;
}

/** First and last four characters. */
export const short = (id: string) => (id.length <= 12 ? id : `${id.slice(0, 4)}…${id.slice(-4)}`);

const WHEN = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZoneName: "short",
});
export const when = (date: Date) => WHEN.format(date);

/** Time left, as "23h 59m", "4m 10s" or "9s". */
export function timeLeft(until: Date, now = Date.now()): string {
  const s = Math.max(0, Math.floor((until.getTime() - now) / 1_000));
  if (s >= 3_600) return `${Math.floor(s / 3_600)}h ${Math.floor((s % 3_600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

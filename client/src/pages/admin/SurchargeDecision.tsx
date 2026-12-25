/**
 * The holiday-rate step of moving a booking: what the new date does to the
 * price, old against new, and the checkbox that keeps the rate off it. Used by
 * every admin dialog that changes a date, so none of them can move a price
 * without showing it. The server refuses a total that was not confirmed.
 */
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Checkbox } from "@/components/ui/checkbox";
import { fmtMoney } from "./adminShared";

type PriceChange = {
  from: number;
  to: number;
  toTotalCents: number;
  fromLabel: string | null;
  toLabel: string | null;
  fromSurcharge: number;
  toSurcharge: number;
};

/** Old and new totals side by side, with the line that explains the difference. */
export function PriceChangeSummary({ change }: { change: PriceChange }) {
  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" data-testid="price-change">
      <p className="font-semibold">This changes the price</p>
      <dl className="mt-1.5 space-y-1 text-xs">
        <div className="flex justify-between gap-3">
          <dt>Current total{change.fromLabel ? ` · includes ${change.fromLabel} — ${fmtMoney(change.fromSurcharge)}` : ""}</dt>
          <dd className="font-medium">{fmtMoney(change.from)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt>New total{change.toLabel ? ` · includes ${change.toLabel} — ${fmtMoney(change.toSurcharge)}` : ""}</dt>
          <dd className="text-sm font-bold">{fmtMoney(change.to)}</dd>
        </div>
      </dl>
    </div>
  );
}

export function useSurchargeDecision(bookingId: number, date: string, enabled: boolean) {
  /** Undefined until the admin touches the checkbox: the server's default stands. */
  const [choice, setChoice] = useState<boolean | undefined>(undefined);
  useEffect(() => setChoice(undefined), [bookingId, date, enabled]);

  const active = enabled && /^\d{4}-\d{2}-\d{2}$/.test(date);
  const preview = trpc.admin.surchargePreview.useQuery(
    { bookingId, date, applySurcharge: choice },
    { enabled: active, staleTime: 0, gcTime: 0 }
  );
  const change = active ? (preview.data?.change ?? null) : null;
  const rate = active ? (preview.data?.rate ?? null) : null;
  const applied = choice ?? preview.data?.applied ?? true;

  return {
    change,
    /** False until the price is known, so a move can't be confirmed against a stale one. */
    ready: active && !preview.isFetching && preview.isSuccess,
    /** Appended to a confirm button's label when the price moves. */
    buttonSuffix: change ? ` — new total ${fmtMoney(change.to)}` : "",
    /** What the mutation needs to go through. */
    decision: { applySurcharge: rate ? applied : undefined, confirmedTotalCents: change?.toTotalCents },
    refetch: () => preview.refetch(),
    panel: active ? (
      <div className="space-y-2">
        {rate && (
          <label className="flex items-start gap-3 rounded-xl border border-border bg-muted/30 p-3">
            <Checkbox checked={applied} onCheckedChange={checked => setChoice(checked === true)} className="mt-0.5" />
            <span>
              <span className="block text-sm font-semibold">Apply {rate}</span>
              <span className="block text-xs text-muted-foreground">
                That date has a holiday rate. Uncheck to keep it off this booking.
              </span>
            </span>
          </label>
        )}
        {preview.isLoading && (
          <p className="flex items-center text-xs text-muted-foreground">
            <Loader2 className="mr-2 h-3 w-3 animate-spin" /> Checking the price for that date…
          </p>
        )}
        {preview.isError && <p className="text-xs text-destructive">{preview.error.message}</p>}
        {change && <PriceChangeSummary change={change} />}
      </div>
    ) : null,
  };
}

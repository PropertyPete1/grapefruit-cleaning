/** Admin → Services & Pricing → Surge pricing: the date ranges that raise the base price. */
import { useEffect, useState } from "react";
import { Loader2, Plus, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { todayInBookingZone } from "@shared/leadTime";
import {
  MAX_SURCHARGE_PERCENT,
  surchargeLabel,
  surchargeRuleState,
  validateSurchargeRules,
  type SurchargeRule,
  type SurchargeRuleState,
} from "@shared/surcharge";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const STATE_LABELS: Record<SurchargeRuleState, { text: string; className: string }> = {
  active: { text: "Active today", className: "bg-emerald-100 text-emerald-900" },
  upcoming: { text: "Upcoming", className: "bg-amber-100 text-amber-900" },
  ended: { text: "Ended — inactive", className: "bg-muted text-muted-foreground" },
  off: { text: "Off", className: "bg-muted text-muted-foreground" },
};

const newId = () => `range-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export function SurgePricingSection() {
  const utils = trpc.useUtils();
  const query = trpc.admin.surgePricing.useQuery(undefined, { staleTime: 0 });
  const [draft, setDraft] = useState<SurchargeRule[] | null>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (query.data && !draft) setDraft(structuredClone(query.data));
  }, [query.data, draft]);

  const save = trpc.admin.saveSurgePricing.useMutation({
    onSuccess: () => {
      utils.admin.surgePricing.invalidate();
      utils.booking.surchargeRules.invalidate();
      setDirty(false);
      toast.success("Surge pricing saved — new quotes use it now");
    },
    onError: error => toast.error(error.message || "Could not save surge pricing"),
  });

  if (!draft) {
    return (
      <div className="mt-8 flex items-center gap-2 rounded-2xl bg-card p-6 text-sm text-muted-foreground shadow-sm ring-1 ring-border">
        {query.isError ? (
          query.error.message
        ) : (
          <>
            <Loader2 className="h-4 w-4 animate-spin" /> Loading surge pricing…
          </>
        )}
      </div>
    );
  }

  const change = (next: SurchargeRule[]) => {
    setDraft(next);
    setDirty(true);
  };
  const patch = (index: number, fields: Partial<SurchargeRule>) =>
    change(draft.map((rule, i) => (i === index ? { ...rule, ...fields } : rule)));

  const today = todayInBookingZone();
  const validation = validateSurchargeRules(draft);

  return (
    <div className="mt-8" data-testid="surge-pricing">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="mr-auto max-w-2xl">
          <h2 className="font-display text-lg font-bold text-foreground">Surge pricing</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Raises the base price for cleanings on these dates — by the day of the cleaning, not the day it was booked.
            Extras aren't affected. Where ranges overlap, the highest percent applies. Ranges stop on their own after
            the last date, and bookings already made keep their price.
          </p>
        </div>
        <Button
          variant="outline"
          className="rounded-xl"
          onClick={() =>
            change([
              ...draft,
              {
                id: newId(),
                name: "Holiday rate",
                percent: 20,
                labelEn: "Holiday rate",
                labelEs: "Tarifa de temporada",
                enabled: true,
                spans: [{ start: today, end: today }],
              },
            ])
          }
        >
          <Plus className="mr-1.5 h-4 w-4" /> Add range
        </Button>
        <Button
          className="rounded-xl"
          disabled={!dirty || !validation.ok || save.isPending}
          onClick={() => save.mutate({ rules: JSON.stringify(draft) })}
        >
          {save.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Save className="mr-1.5 h-4 w-4" />}
          Save surge pricing
        </Button>
      </div>

      {!validation.ok && (
        <ul className="mb-4 space-y-1 rounded-xl bg-destructive/5 px-4 py-3 text-xs text-destructive">
          {validation.errors.map((error, i) => (
            <li key={`${i}-${error}`}>{error}</li>
          ))}
        </ul>
      )}

      {draft.length === 0 && (
        <p className="rounded-2xl bg-card p-6 text-sm text-muted-foreground shadow-sm ring-1 ring-border">
          No ranges. Every date uses the listed prices.
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {draft.map((rule, index) => {
          const state = STATE_LABELS[surchargeRuleState(rule, today)];
          const field = (id: string) => `surge-${rule.id}-${id}`;
          return (
            <div key={rule.id} className="min-w-0 space-y-4 rounded-2xl bg-card p-5 shadow-sm ring-1 ring-border">
              <div className="flex flex-wrap items-center gap-3">
                <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${state.className}`}>{state.text}</span>
                <label className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <Checkbox checked={rule.enabled} onCheckedChange={v => patch(index, { enabled: v === true })} /> On
                </label>
                <Button
                  variant="ghost"
                  size="sm"
                  className="ml-auto h-8 text-destructive"
                  aria-label={`Delete ${rule.name || "range"}`}
                  onClick={() => change(draft.filter((_, i) => i !== index))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-3">
                <div>
                  <Label htmlFor={field("name")} className="text-xs">Name (only you see this)</Label>
                  <Input
                    id={field("name")}
                    className="mt-1.5"
                    maxLength={120}
                    value={rule.name}
                    onChange={e => patch(index, { name: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor={field("percent")} className="text-xs">Percent</Label>
                  <div className="relative mt-1.5">
                    <Input
                      id={field("percent")}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={MAX_SURCHARGE_PERCENT}
                      step={1}
                      className="pr-7 text-right"
                      value={rule.percent || ""}
                      onChange={e => patch(index, { percent: Number(e.target.value) })}
                    />
                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                      %
                    </span>
                  </div>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor={field("en")} className="text-xs">Customers see (English)</Label>
                  <Input
                    id={field("en")}
                    className="mt-1.5"
                    maxLength={120}
                    value={rule.labelEn}
                    onChange={e => patch(index, { labelEn: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor={field("es")} className="text-xs">Customers see (Spanish)</Label>
                  <Input
                    id={field("es")}
                    className="mt-1.5"
                    maxLength={120}
                    value={rule.labelEs}
                    onChange={e => patch(index, { labelEs: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <Label className="text-xs">Dates (first and last day included)</Label>
                <div className="mt-1.5 space-y-2">
                  {rule.spans.map((span, spanIndex) => {
                    const setSpan = (fields: Partial<typeof span>) =>
                      patch(index, {
                        spans: rule.spans.map((s, i) => (i === spanIndex ? { ...s, ...fields } : s)),
                      });
                    return (
                      <div key={spanIndex} className="flex flex-wrap items-center gap-1.5">
                        <Input
                          type="date"
                          aria-label={`${rule.name} dates ${spanIndex + 1} start`}
                          className="w-auto min-w-[8.5rem] flex-1 px-2 text-sm"
                          value={span.start}
                          onChange={e =>
                            setSpan({ start: e.target.value, ...(span.end < e.target.value ? { end: e.target.value } : {}) })
                          }
                        />
                        <span className="text-xs text-muted-foreground">to</span>
                        <Input
                          type="date"
                          aria-label={`${rule.name} dates ${spanIndex + 1} end`}
                          className="w-auto min-w-[8.5rem] flex-1 px-2 text-sm"
                          min={span.start}
                          value={span.end}
                          onChange={e => setSpan({ end: e.target.value })}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2"
                          disabled={rule.spans.length === 1}
                          aria-label={`Remove dates ${spanIndex + 1} from ${rule.name}`}
                          onClick={() => patch(index, { spans: rule.spans.filter((_, i) => i !== spanIndex) })}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
                <Button
                  variant="link"
                  size="sm"
                  className="mt-1 h-7 px-0 text-xs"
                  onClick={() => patch(index, { spans: [...rule.spans, { start: today, end: today }] })}
                >
                  <Plus className="mr-1 h-3 w-3" /> Add more dates at this rate
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                On quotes and invoices: “{surchargeLabel(rule, "en")}” · “{surchargeLabel(rule, "es")}”
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

import { CalendarDays } from "lucide-react";
import { todayInBookingZone } from "@shared/leadTime";
import { formatSpan, publicSurchargeWindows, surchargeLabel } from "@shared/surcharge";
import { useLocale } from "@/i18n/LocaleContext";
import { useSurchargeRules } from "@/hooks/useSurcharge";
import { cn } from "@/lib/utils";

/**
 * "Holiday rates apply Dec 24 – Jan 5", with each rate and its days under it.
 * Renders nothing outside a range. `note` adds the line about listed prices,
 * which only makes sense beside the price tables.
 */
export function SurchargeBanner({ className, note = false }: { className?: string; note?: boolean }) {
  const { t, locale } = useLocale();
  const { windows, rules } = publicSurchargeWindows(useSurchargeRules(), todayInBookingZone());
  if (windows.length === 0) return null;
  const dates = windows.map(span => formatSpan(span, locale)).join(", ");
  return (
    <div
      data-testid="surcharge-banner"
      className={cn(
        "flex items-start gap-3 rounded-2xl border border-primary/25 bg-primary/5 px-4 py-3 text-left text-sm text-foreground",
        className
      )}
    >
      <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
      <div>
        <p className="font-semibold">{t.surcharge.bannerTitle.replace("{dates}", dates)}</p>
        <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
          {rules.map(rule => (
            <li key={rule.id}>
              {surchargeLabel(rule, locale)}: {rule.spans.map(span => formatSpan(span, locale)).join(", ")}
            </li>
          ))}
        </ul>
        {note && <p className="mt-1 text-xs text-muted-foreground">{t.surcharge.bannerNote}</p>}
      </div>
    </div>
  );
}

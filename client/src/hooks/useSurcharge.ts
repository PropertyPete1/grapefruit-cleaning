import { useMemo } from "react";
import { todayInBookingZone } from "@shared/leadTime";
import { surchargeForDate, type AppliedSurcharge, type SurchargeRule } from "@shared/surcharge";
import { trpc } from "@/lib/trpc";

const NONE: SurchargeRule[] = [];

/** The holiday / surge ranges still to come, from Admin → Services & Pricing. */
export function useSurchargeRules(): SurchargeRule[] {
  const { data } = trpc.booking.surchargeRules.useQuery(undefined, { staleTime: 5 * 60 * 1000 });
  return data ?? NONE;
}

/**
 * The surcharge for a cleaning on this date, resolved exactly as the server
 * resolves it. A preview: every price is computed again on the server.
 */
export function useSurcharge(date: string | null | undefined): AppliedSurcharge | null {
  const rules = useSurchargeRules();
  return useMemo(() => surchargeForDate(rules, date, todayInBookingZone()), [rules, date]);
}

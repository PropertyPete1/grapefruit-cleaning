/**
 * Holiday / surge pricing: date ranges that add a percentage to the BASE
 * service price, decided by the date of the cleaning and never by the date it
 * was booked.
 *
 * The ranges live in one site setting the owner edits under Admin → Services &
 * Pricing. What a booking was actually charged is snapshotted on the booking,
 * so editing or deleting a range never moves a price already quoted.
 *
 * Shared because the server, the quote page, the booking form, the pay page
 * and the admin dialogs all have to resolve the same range for the same day.
 */
import { z } from "zod";

/** Setting key under which the ranges are stored (seeded by migration 0037). */
export const SURCHARGE_SETTING_KEY = "surge_pricing";

export const MAX_SURCHARGE_RULES = 30;
export const MAX_SPANS_PER_RULE = 20;
export const MAX_SURCHARGE_PERCENT = 200;

/** Inclusive on both ends, "YYYY-MM-DD". */
export interface SurchargeSpan {
  start: string;
  end: string;
}

export interface SurchargeRule {
  id: string;
  /** The owner's own name for it; admin pages only. */
  name: string;
  /** Whole percent added to the base price. */
  percent: number;
  labelEn: string;
  labelEs: string;
  enabled: boolean;
  /** One rule may cover separate runs of days: Dec 24–25 and Dec 31–Jan 1. */
  spans: SurchargeSpan[];
}

/** What a rule contributes to one booking — the part that gets snapshotted. */
export interface AppliedSurcharge {
  name: string;
  percent: number;
  labelEn: string;
  labelEs: string;
}

/** A real calendar day, not merely the right shape: 2026-02-31 is refused. */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const dateSchema = z.string().refine(isCalendarDate, "must be a real date");

const ruleSchema = z.object({
  id: z.string().min(1).max(60),
  name: z.string().trim().min(1, "needs a name").max(120),
  percent: z
    .number()
    .int("percent must be a whole number")
    .min(1, "percent must be at least 1")
    .max(MAX_SURCHARGE_PERCENT, `percent can be at most ${MAX_SURCHARGE_PERCENT}`),
  labelEn: z.string().trim().min(1, "needs an English label").max(120),
  labelEs: z.string().trim().min(1, "needs a Spanish label").max(120),
  enabled: z.boolean(),
  spans: z
    .array(
      z.object({ start: dateSchema, end: dateSchema }).refine(span => span.start <= span.end, {
        message: "the end date is before the start date",
      })
    )
    .min(1, "needs at least one date range")
    .max(MAX_SPANS_PER_RULE),
});

const rulesSchema = z
  .array(ruleSchema)
  .max(MAX_SURCHARGE_RULES)
  .refine(rules => new Set(rules.map(rule => rule.id)).size === rules.length, "two ranges share an id");

export type SurchargeValidation = { ok: true; rules: SurchargeRule[] } | { ok: false; errors: string[] };

/** Write path: readable errors, so the owner never saves something the site ignores. */
export function validateSurchargeRules(raw: unknown): SurchargeValidation {
  let candidate = raw;
  if (typeof raw === "string") {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return { ok: false, errors: ["surge pricing is not valid JSON"] };
    }
  }
  const parsed = rulesSchema.safeParse(candidate);
  if (parsed.success) return { ok: true, rules: parsed.data };
  const named = Array.isArray(candidate) ? (candidate as { name?: unknown }[]) : [];
  return {
    ok: false,
    errors: parsed.error.issues.map(issue => {
      const index = typeof issue.path[0] === "number" ? issue.path[0] : null;
      if (index === null) return issue.message;
      const name = named[index]?.name;
      return `${typeof name === "string" && name.trim() ? name.trim() : `Range ${index + 1}`}: ${issue.message}`;
    }),
  };
}

/** Read path: anything missing or malformed means no surcharge, never a broken quote. */
export function parseSurchargeRules(raw: string | null | undefined): SurchargeRule[] {
  if (!raw) return [];
  const result = validateSurchargeRules(raw);
  return result.ok ? result.rules : [];
}

/** The last day a rule covers. */
export function ruleEndsOn(rule: Pick<SurchargeRule, "spans">): string {
  return rule.spans.reduce((latest, span) => (span.end > latest ? span.end : latest), "");
}

export type SurchargeRuleState = "off" | "ended" | "active" | "upcoming";

/** Where a rule stands today. Ended ranges switch themselves off by the calendar alone. */
export function surchargeRuleState(rule: SurchargeRule, today: string): SurchargeRuleState {
  if (!rule.enabled) return "off";
  if (ruleEndsOn(rule) < today) return "ended";
  return rule.spans.some(span => span.start <= today && today <= span.end) ? "active" : "upcoming";
}

/**
 * The surcharge for a cleaning on `date`, or null. Overlapping ranges never
 * add up: the highest percent wins, the first listed on a tie. Spans that
 * ended before `today` are inactive.
 */
export function surchargeForDate(
  rules: readonly SurchargeRule[],
  date: string | null | undefined,
  today: string
): AppliedSurcharge | null {
  if (!date) return null;
  let best: SurchargeRule | null = null;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (!rule.spans.some(span => span.end >= today && span.start <= date && date <= span.end)) continue;
    if (!best || rule.percent > best.percent) best = rule;
  }
  return best ? { name: best.name, percent: best.percent, labelEn: best.labelEn, labelEs: best.labelEs } : null;
}

/** The surcharge on a base price. Rounded once, in cents; add-ons are never passed in. */
export function surchargeCentsOn(baseCents: number, percent: number | null | undefined): number {
  return percent ? Math.round((baseCents * percent) / 100) : 0;
}

/** "Holiday rate (+20%)" — the one wording every quote, email and invoice uses. */
export function surchargeLabel(
  surcharge: Pick<AppliedSurcharge, "percent" | "labelEn" | "labelEs">,
  locale: "en" | "es"
): string {
  return `${locale === "es" ? surcharge.labelEs : surcharge.labelEn} (+${surcharge.percent}%)`;
}

/** The snapshot columns on a booking row. */
export interface SurchargeSnapshotRow {
  surchargePercent?: number | null;
  surchargeAmountCents?: number | null;
  surchargeName?: string | null;
  surchargeLabelEn?: string | null;
  surchargeLabelEs?: string | null;
  /**
   * "auto" follows the ranges, "waived" means an admin took the surcharge off
   * this booking, NULL is a booking made before surge pricing existed.
   */
  surchargeMode?: "auto" | "waived" | null;
}

/** The surcharge a booking was priced with, read from its own snapshot. */
export function surchargeOfBooking(
  booking: SurchargeSnapshotRow | null | undefined
): (AppliedSurcharge & { amountCents: number }) | null {
  if (!booking?.surchargePercent) return null;
  const labelEn = booking.surchargeLabelEn ?? booking.surchargeName ?? "Holiday rate";
  return {
    name: booking.surchargeName ?? labelEn,
    percent: booking.surchargePercent,
    labelEn,
    labelEs: booking.surchargeLabelEs ?? labelEn,
    amountCents: booking.surchargeAmountCents ?? 0,
  };
}

/** How far ahead the public pricing page starts mentioning a range. */
export const SURCHARGE_BANNER_LEAD_DAYS = 45;

function addDays(date: string, days: number): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

/**
 * The ranges worth telling the public about, with touching and overlapping
 * days merged: +50% on Dec 24–25 inside +20% on Dec 24–Jan 5 reads "Dec 24 –
 * Jan 5" once in the headline and per range underneath.
 */
export function publicSurchargeWindows(
  rules: readonly SurchargeRule[],
  today: string
): { windows: SurchargeSpan[]; rules: SurchargeRule[] } {
  const horizon = addDays(today, SURCHARGE_BANNER_LEAD_DAYS);
  const showing = rules
    .filter(rule => rule.enabled)
    .map(rule => ({ ...rule, spans: rule.spans.filter(span => span.end >= today && span.start <= horizon) }))
    .filter(rule => rule.spans.length > 0);
  const windows: SurchargeSpan[] = [];
  for (const span of showing.flatMap(rule => rule.spans).sort((a, b) => a.start.localeCompare(b.start))) {
    const last = windows[windows.length - 1];
    if (last && span.start <= addDays(last.end, 1)) {
      if (span.end > last.end) last.end = span.end;
    } else {
      windows.push({ ...span });
    }
  }
  return { windows, rules: showing };
}

/** "Dec 24 – Jan 5" / "24 dic – 5 ene"; a single day stands alone. */
export function formatSpan(span: SurchargeSpan, locale: "en" | "es"): string {
  const day = (value: string) =>
    new Date(`${value}T00:00:00Z`).toLocaleDateString(locale === "es" ? "es-MX" : "en-US", {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
    });
  return span.start === span.end ? day(span.start) : `${day(span.start)} – ${day(span.end)}`;
}

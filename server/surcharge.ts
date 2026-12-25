/**
 * Holiday / surge pricing, server side: resolving the live ranges for a date,
 * writing the snapshot a booking keeps, and working out what a new date or an
 * admin's toggle does to a booking that already has a price.
 *
 * The rules themselves live in shared/surcharge.ts. This file adds the
 * database and one principle: a booking that exists is only ever repriced by
 * an admin who has seen the old and the new total.
 */
import { TRPCError } from "@trpc/server";
import { todayInBookingZone } from "@shared/leadTime";
import { centsToDollars, depositCents, dollarsToCents, moneyCents } from "@shared/money";
import { depositRateFor, parsePricingConfig, PRICING_SETTING_KEY, type ExtraId, type Frequency } from "@shared/pricing";
import {
  parseSurchargeRules,
  surchargeCentsOn,
  surchargeForDate,
  surchargeLabel,
  surchargeOfBooking,
  SURCHARGE_SETTING_KEY,
  type AppliedSurcharge,
  type SurchargeRule,
} from "@shared/surcharge";
import type { Booking } from "../drizzle/schema";
import * as db from "./db";

export async function loadSurchargeRules(): Promise<SurchargeRule[]> {
  return parseSurchargeRules(await db.getSetting(SURCHARGE_SETTING_KEY));
}

/** The surcharge the live ranges put on a cleaning on this date. */
export async function resolveSurcharge(date: string | null | undefined): Promise<AppliedSurcharge | null> {
  if (!date) return null;
  return surchargeForDate(await loadSurchargeRules(), date, todayInBookingZone());
}

export type SurchargeMode = "auto" | "waived" | null;

/** The snapshot columns for a surcharge that added this much, or for none. */
export function surchargeColumns(surcharge: AppliedSurcharge | null, baseCents: number | null) {
  return {
    surchargePercent: surcharge?.percent ?? null,
    surchargeAmountCents: surcharge && baseCents != null ? surchargeCentsOn(baseCents, surcharge.percent) : null,
    surchargeName: surcharge?.name ?? null,
    surchargeLabelEn: surcharge?.labelEn ?? null,
    surchargeLabelEs: surcharge?.labelEs ?? null,
  };
}

/** The customer-facing line for a priced surcharge: its label and what it added. */
export function surchargeEmailLine(
  booking: Parameters<typeof surchargeOfBooking>[0],
  locale: "en" | "es"
): { label: string; amount: number } | null {
  const applied = surchargeOfBooking(booking);
  if (!applied || applied.amountCents <= 0) return null;
  return { label: surchargeLabel(applied, locale), amount: centsToDollars(applied.amountCents) };
}

/** The same line for a booking just created, before its row is read back. */
export function createdSurchargeLine(
  surcharge: (AppliedSurcharge & { amount: number }) | null,
  locale: "en" | "es"
): { label: string; amount: number } | null {
  return surcharge && surcharge.amount > 0 ? { label: surchargeLabel(surcharge, locale), amount: surcharge.amount } : null;
}

/** What a change of date (or an admin's toggle) does to a booking's price. */
export interface SurchargeChange {
  fromTotalCents: number;
  toTotalCents: number;
  /** English labels — these reach the admin dialogs and the owner's alerts. */
  fromLabel: string | null;
  toLabel: string | null;
  fromSurchargeCents: number;
  toSurchargeCents: number;
  /** The columns that make it so. */
  patch: Partial<Booking>;
}

const formatUsd = (cents: number) => `$${centsToDollars(cents).toFixed(2)}`;

/** One sentence an owner can act on: "from $129.99 to $155.99 (Holiday rate (+20%))". */
export function describeSurchargeChange(change: SurchargeChange): string {
  const why = change.toLabel ? `${change.toLabel} applies` : `${change.fromLabel ?? "the surcharge"} comes off`;
  return `from ${formatUsd(change.fromTotalCents)} to ${formatUsd(change.toTotalCents)} — ${why}`;
}

/** The add-ons a booking was priced with, from the exact column, its snapshots, or the legacy ids. */
async function addonsCentsOf(booking: Booking, extrasConfig: Record<ExtraId, number>): Promise<number> {
  if (booking.addonsAmountCents != null) return booking.addonsAmountCents;
  const ids: string[] = JSON.parse(booking.extras ?? "[]");
  if (ids.length === 0) return 0;
  const snapshots = await db.listBookingAddonsByBooking(booking.id);
  if (snapshots.length > 0) return snapshots.reduce((sum, row) => sum + row.bookedPriceCents * row.quantity, 0);
  return ids.reduce((sum, id) => sum + dollarsToCents(extrasConfig[id as ExtraId] ?? 0), 0);
}

/**
 * Prices a booking with a different surcharge (or none), leaving everything
 * else about its price exactly as it was agreed.
 *
 * It moves the stored total by the difference the surcharge makes instead of
 * running a fresh quote: the catalog may have changed since the customer
 * booked, and putting a cleaning on Christmas must not also apply last week's
 * price increase. The same arithmetic run the other way takes the surcharge
 * off again to the cent.
 */
export async function changeSurcharge(
  booking: Booking,
  next: AppliedSurcharge | null,
  mode: SurchargeMode
): Promise<SurchargeChange | null> {
  const current = surchargeOfBooking(booking);
  const sameSurcharge =
    (current?.percent ?? null) === (next?.percent ?? null) &&
    (current?.labelEn ?? null) === (next?.labelEn ?? null) &&
    (current?.labelEs ?? null) === (next?.labelEs ?? null);
  if (sameSurcharge && (booking.surchargeMode ?? null) === mode) return null;

  const fromTotalCents = moneyCents(booking.totalAmountCents, booking.totalAmount);
  const labels = {
    fromLabel: current ? surchargeLabel(current, "en") : null,
    toLabel: next ? surchargeLabel(next, "en") : null,
  };
  // Nothing about the price moves: only the snapshot's wording or its mode.
  // The same goes for a link the customer has not finished, which has no price
  // yet — it is priced from this snapshot once the missing facts arrive.
  if ((current?.percent ?? 0) === (next?.percent ?? 0) || fromTotalCents === 0) {
    const amountCents = (current?.percent ?? 0) === (next?.percent ?? 0) ? (current?.amountCents ?? 0) : 0;
    return {
      fromTotalCents,
      toTotalCents: fromTotalCents,
      ...labels,
      fromSurchargeCents: amountCents,
      toSurchargeCents: amountCents,
      patch: { ...surchargeColumns(next, null), surchargeAmountCents: next ? amountCents : null, surchargeMode: mode },
    };
  }

  const pricing = parsePricingConfig(await db.getSetting(PRICING_SETTING_KEY));
  const addonsCents = await addonsCentsOf(booking, pricing.extras);
  const locked = booking.customPriceCents != null || booking.grandfatheredBaseCents != null;
  const recurring = locked ? 0 : (pricing.frequencyDiscounts[booking.frequency as Frequency] ?? 0);
  const discountCents = moneyCents(booking.discountAppliedCents, booking.discountApplied);
  const coupon = booking.couponCode && discountCents > 0 ? await db.getCouponByCode(booking.couponCode) : undefined;
  /** The discounts a subtotal earns, in the order the quote engine takes them. */
  const discounted = (subtotalCents: number) => {
    const afterPlan = subtotalCents - Math.round(subtotalCents * recurring);
    // A fixed-amount coupon (or one since deleted) took a fixed sum, which a
    // bigger subtotal does not change.
    const couponCents = coupon?.percentOff ? Math.round((afterPlan * coupon.percentOff) / 100) : discountCents;
    return { couponCents, totalCents: afterPlan - couponCents };
  };

  const fromSurchargeCents = current?.amountCents ?? 0;
  let baseCents = booking.customPriceCents ?? booking.grandfatheredBaseCents ?? null;
  if (baseCents == null && booking.baseAmountCents != null) {
    // Trust the recorded base only while it still explains the total: an older
    // re-price could change the total and leave this column behind. A row that
    // carries a surcharge was written by this code, which keeps them in step.
    const explained = discounted(booking.baseAmountCents + fromSurchargeCents + addonsCents).totalCents;
    if (current || Math.abs(explained - fromTotalCents) <= 100) baseCents = booking.baseAmountCents;
  }
  if (baseCents == null) {
    baseCents = Math.round((fromTotalCents + discountCents) / (1 - recurring)) - addonsCents - fromSurchargeCents;
  }
  if (baseCents <= 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This booking's base price can't be worked out, so the holiday rate can't be changed on it.",
    });
  }

  const toSurchargeCents = surchargeCentsOn(baseCents, next?.percent);
  const before = discounted(baseCents + fromSurchargeCents + addonsCents);
  const after = discounted(baseCents + toSurchargeCents + addonsCents);
  const toTotalCents = Math.max(100, fromTotalCents + after.totalCents - before.totalCents);
  const nextDiscountCents = discountCents + after.couponCents - before.couponCents;

  // Money already taken stays taken and the balance absorbs the difference. An
  // open checkout keeps the deposit it was opened for: that is what the
  // customer would be charged, and the link reprices when they next press pay.
  const paidOrOpen =
    booking.status !== "pending_deposit" || booking.stripePaymentIntentId != null || booking.stripeSessionId != null;
  const nextDepositCents = paidOrOpen
    ? moneyCents(booking.depositAmountCents, booking.depositAmount)
    : booking.paymentPreference === "cash"
      ? 0
      : depositCents(toTotalCents, depositRateFor(booking.serviceType, pricing));

  return {
    fromTotalCents,
    toTotalCents,
    ...labels,
    fromSurchargeCents,
    toSurchargeCents,
    patch: {
      ...surchargeColumns(next, baseCents),
      surchargeMode: mode,
      baseAmountCents: baseCents,
      addonsAmountCents: addonsCents,
      totalAmountCents: toTotalCents,
      depositAmountCents: nextDepositCents,
      discountAppliedCents: nextDiscountCents,
    },
  };
}

/**
 * What moving a booking to another date does to its price. Null when nothing
 * changes — always so for the same day at another time.
 *
 * `apply` is the admin's checkbox. Left alone, a booking whose surcharge was
 * waived stays waived on its new date.
 */
export async function surchargeChangeForDate(
  booking: Booking,
  toDate: string,
  apply?: boolean
): Promise<{ change: SurchargeChange | null; available: AppliedSurcharge | null; applied: boolean }> {
  const applied = apply ?? booking.surchargeMode !== "waived";
  if (toDate === booking.scheduledDate) return { change: null, available: null, applied };
  const available = await resolveSurcharge(toDate);
  const mode: SurchargeMode = available ? (applied ? "auto" : "waived") : (booking.surchargeMode ?? null);
  const change = await changeSurcharge(booking, applied ? available : null, mode);
  return { change, available, applied };
}

/** True when the change moves money, which is what needs an admin's yes. */
export function changesPrice(change: SurchargeChange | null | undefined): change is SurchargeChange {
  return Boolean(change && change.fromTotalCents !== change.toTotalCents);
}

/** Refuses a price change nobody confirmed, naming both figures. */
export function assertPriceConfirmed(change: SurchargeChange | null, confirmedTotalCents: number | null | undefined): void {
  if (!changesPrice(change) || confirmedTotalCents === change.toTotalCents) return;
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message: `This changes the price ${describeSurchargeChange(change)}. Confirm the new total to continue.`,
  });
}

/** An issued invoice is never moved underneath the customer who received it. */
export async function assertNotInvoiced(booking: Pick<Booking, "id">): Promise<void> {
  if (await db.getBalanceInvoiceForBooking(booking.id)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This booking already has an invoice, so its price stays as billed. Adjust the invoice instead.",
    });
  }
}

/** The price an admin confirmed with a counter-offer, kept on the request until the customer answers. */
export interface CounterPricing {
  fromDate: string | null;
  change: SurchargeChange;
}

export function parseCounterPricing(raw: string | null | undefined): CounterPricing | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CounterPricing;
    return Number.isInteger(parsed?.change?.toTotalCents) && parsed.change.patch ? parsed : null;
  } catch {
    return null;
  }
}

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import {
  DURATION_SETTING_KEY,
  serializeDurationConfig,
  validateDurationConfig,
  type DurationConfig,
} from "@shared/duration";
import {
  ADMIN_HOLD_SETTING_KEY,
  MAX_ADMIN_HOLD_HOURS,
  MIN_ADMIN_HOLD_HOURS,
  readAdminHoldHours,
} from "@shared/holdWindow";
import { LEAD_TIME_SETTING_KEY, MAX_LEAD_TIME_HOURS, readLeadTimeHours } from "@shared/leadTime";
import {
  PRICING_SETTING_KEY,
  serializePricingConfig,
  validatePricingConfig,
  type PricingConfig,
} from "@shared/pricing";
import { CLEANING_TYPES, FREQUENCIES } from "@shared/pricing";
import { REVIEW_URL_SETTING_KEY, reviewUrlProblem } from "@shared/reviewRequest";
import * as db from "../db";
import { createAdminBooking, generateDepositToken, repriceBookingMoney } from "../adminBooking";
import { grandfatheredColumns } from "../priceLock";
import {
  addressMatchesCustomer,
  contactMatchesCustomer,
  lockAppliesTo,
  lockFromCustomer,
  type PriceLock,
} from "@shared/priceLock";
import { depositLinkExpiresAt, depositLinkStatus, depositPayUrl } from "../depositLinkRules";
import { holdMinutesFor } from "../bookingRules";
import { syncConnectedProperty, validateIcalFeed } from "../icalSync";
import { isSlotBookable } from "@shared/availability";
import { durationHoursFor } from "@shared/duration";
import { todayInBookingZone } from "@shared/leadTime";
import { CUSTOM_ITEM_MAX, CUSTOM_ITEM_MIN } from "@shared/invoiceItems";
import { holdsCalendarSlot } from "@shared/bookingStatus";
import { deriveInvoicePaymentStatus, derivePaymentStatus } from "@shared/paymentStatus";
import { serviceReference } from "@shared/invoiceReference";
import { composeAddress, MAX_HOME_SQFT, MIN_HOME_SQFT, PROPERTY_TYPES } from "@shared/property";
import { applyCancellationSideEffectsSafely } from "../cancellation";
import {
  approveBalanceInvoice,
  balanceDueForBooking,
  issueBalanceSafely,
  issueManualInvoice,
  originFromRequest,
  resendBalanceLink,
} from "../balance";
import { settlementKind } from "../balanceRules";
import { finishOfflineSettlement, payBookingInCash } from "../cashPayment";
import { healthProblemCount, sendWeeklyDigest } from "../ownerDigest";
import { balanceLinkStatus } from "../balanceRules";
import {
  buildStaffInviteEmail,
  deliverEmail,
  sendDepositLinkEmail,
  sendPropertyConnectedEmail,
  sendRescheduleCounterEmail,
  sendRescheduleDeclinedEmail,
  sendSmtpDiagnostic,
  smtpDiagnostics,
  verifySmtpTransport,
} from "../emails";
import {
  finalizeBooking,
  loadDurationConfig,
  loadSchedulingRules,
  occupiedIntervals,
  SERVICE_NAMES,
  withDurationHours,
} from "./booking";
import { sendJobStartedEmailSafely } from "../statusEmails";
import { storagePut } from "../storage";
import { getStripe } from "../stripe";
import { protectedProcedure, router } from "../_core/trpc";
import { addonCatalogAdminRouter } from "./addonCatalogAdmin";
import { loadAddonCatalog } from "../addonCatalog";
import { centsToDollars, dollarsToCents, exactDollars, moneyCents } from "@shared/money";
import { OFFLINE_PAYMENT_METHODS } from "@shared/payments";
import { mintBookingRescheduleUrl } from "../rescheduleAccess";
import { surchargeLabel, validateSurchargeRules, SURCHARGE_SETTING_KEY } from "@shared/surcharge";
import {
  assertNotInvoiced,
  assertPriceConfirmed,
  changesPrice,
  changeSurcharge,
  createdSurchargeLine,
  loadSurchargeRules,
  resolveSurcharge,
  surchargeChangeForDate,
  surchargeEmailLine,
  type SurchargeChange,
} from "../surcharge";
import {
  approveRescheduleRequest as approveRescheduleRequestService,
  counterRescheduleRequest as counterRescheduleRequestService,
  declineRescheduleRequest as declineRescheduleRequestService,
  moveConfirmedBooking,
  notifyEffectiveScheduleMove,
} from "../rescheduling";

/** Admin-only procedure guard. */
const adminProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "Admin access required" });
  return next({ ctx });
});

/** Validates a pricing config payload, throwing a readable BAD_REQUEST if it breaks the tier rules. */
function assertValidPricingConfig(raw: string): PricingConfig {
  const result = validatePricingConfig(raw);
  if (!result.ok) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `Invalid pricing configuration — ${result.errors.join("; ")}` });
  }
  return result.config;
}

/**
 * Rejects a lead time the booking rules would not honour — asked of the same
 * reader the booking flow uses, so "saved" and "in force" can never differ. The
 * read path falls back to the default on anything invalid, so without this an
 * admin could save 100 hours and silently get 3.
 */
function assertValidLeadTimeHours(raw: string): void {
  if (readLeadTimeHours(raw) === null) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Minimum booking notice must be a whole number of hours between 0 and ${MAX_LEAD_TIME_HOURS}.`,
    });
  }
}

/**
 * Rejects a deposit hold the booking rules would not honour — asked of the same
 * reader the create path uses, so "saved" and "in force" can never differ.
 */
function assertValidAdminHoldHours(raw: string): void {
  if (readAdminHoldHours(raw) === null) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Deposit hold must be a whole number of hours between ${MIN_ADMIN_HOLD_HOURS} and ${MAX_ADMIN_HOLD_HOURS}.`,
    });
  }
}

/** Validates a duration config, throwing a readable BAD_REQUEST if a ladder breaks the rules. */
function assertValidDurationConfig(raw: string): DurationConfig {
  const result = validateDurationConfig(raw);
  if (!result.ok) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `Invalid job durations — ${result.errors.join("; ")}` });
  }
  return result.config;
}

function fullName(customer: { firstName: string; lastName: string } | null | undefined): string {
  return customer ? `${customer.firstName} ${customer.lastName}`.trim() : "";
}

/** The statuses whose price can still change: nothing has been invoiced or finished. */
const REPRICEABLE_STATUSES = new Set(["pending_deposit", "confirmed", "in_progress"]);

/**
 * The manual fallback's hint: a grandfathered customer whose rate this
 * booking should probably carry but does not. Their own record under the
 * booking (rate set after it was made), the same person under different
 * contact details, or — the secondary signal — the same service address.
 * Never applied here, only suggested; the owner decides on the booking.
 */
function grandfatheredSuggestionFor(
  row: {
    status: string;
    serviceType: string | null;
    customerId: number;
    grandfatheredBaseCents: number | null;
    customPriceCents: number | null;
    addressLine: string | null;
    zip: string | null;
  },
  customer: { email: string | null; phone: string | null } | undefined,
  grandfathered: Awaited<ReturnType<typeof db.listGrandfatheredCustomers>>
): { customerId: number; customerName: string; basePrice: number; reason: "same_customer" | "contact" | "address" } | null {
  // A booking the owner priced by hand is not at the catalog price either —
  // suggesting a standing rate over it would second-guess the decision.
  if (
    row.grandfatheredBaseCents != null ||
    row.customPriceCents != null ||
    !REPRICEABLE_STATUSES.has(row.status) ||
    !row.serviceType
  ) {
    return null;
  }
  for (const candidate of grandfathered) {
    const lock = lockFromCustomer(candidate);
    if (!lockAppliesTo(lock, row.serviceType)) continue;
    const reason =
      candidate.id === row.customerId
        ? ("same_customer" as const)
        : customer && contactMatchesCustomer(candidate, customer)
          ? ("contact" as const)
          : addressMatchesCustomer(candidate, row)
            ? ("address" as const)
            : null;
    if (!reason) continue;
    return { customerId: candidate.id, customerName: lock.customerName, basePrice: centsToDollars(lock.basePriceCents), reason };
  }
  return null;
}

const bookingStatusEnum = z.enum(["pending_deposit", "confirmed", "in_progress", "completed", "cancelled", "expired"]);

/**
 * An invoice's customer-facing name for the admin pages — the same "Service
 * Type — Date" the customer's emails say, so owner and customer never have to
 * translate between an invoice number and a cleaning. A balance invoice is
 * named by its snapshot, older rows by their booking, a manual invoice by
 * whatever the owner entered, and a bare one "Cleaning services".
 */
function adminServiceReference(
  invoice: { serviceType?: string | null; serviceDate?: string | null },
  booking: { serviceType?: string | null; scheduledDate?: string | null } | null | undefined
): string {
  const type = invoice.serviceType ?? booking?.serviceType ?? null;
  const name = (type && SERVICE_NAMES[type]?.en) || "Cleaning services";
  return serviceReference(name, invoice.serviceDate ?? booking?.scheduledDate ?? null, "en");
}

/**
 * A booking's custom price as the Details panel shows it: the figure, the
 * reason the owner noted, and who set it (the staff account's name, or its
 * email when the name is blank).
 */
function customPriceSummary(
  row: {
    customPriceCents: number | null;
    customPriceReason: string | null;
    customPriceByUserId: number | null;
    customPriceAt: Date | null;
  },
  userById: Map<number, { name: string | null; email: string | null }>
): { amount: number; reason: string; setBy: string | null; setAt: Date | null } | null {
  if (row.customPriceCents == null) return null;
  const user = row.customPriceByUserId != null ? userById.get(row.customPriceByUserId) : undefined;
  return {
    amount: centsToDollars(row.customPriceCents),
    reason: row.customPriceReason ?? "",
    setBy: user?.name?.trim() || user?.email || null,
    setAt: row.customPriceAt,
  };
}

/** The holiday-rate fields every admin action that moves a booking accepts. */
const surchargeDecisionInput = {
  /** The checkbox: whether the new date's holiday rate applies. */
  applySurcharge: z.boolean().optional(),
  /** The new total the dialog showed, in cents. Required whenever the price moves. */
  confirmedTotalCents: z.number().int().positive().optional(),
};

/** Old against new, for the dialogs. Null when the price stays put. */
function priceChangeView(change: SurchargeChange | null) {
  if (!changesPrice(change)) return null;
  return {
    from: centsToDollars(change.fromTotalCents),
    to: centsToDollars(change.toTotalCents),
    toTotalCents: change.toTotalCents,
    fromLabel: change.fromLabel,
    toLabel: change.toLabel,
    fromSurcharge: centsToDollars(change.fromSurchargeCents),
    toSurcharge: centsToDollars(change.toSurchargeCents),
  };
}

function assertValidSurgePricing(raw: string) {
  const result = validateSurchargeRules(raw);
  if (!result.ok) throw new TRPCError({ code: "BAD_REQUEST", message: result.errors.join(" · ") });
  return result.rules;
}

export const adminRouter = router({
  addonCatalog: addonCatalogAdminRouter,
  // ---------- Dashboard & statistics ----------
  stats: adminProcedure.query(() => db.getDashboardStats()),
  monthlyRevenue: adminProcedure.query(() => db.getMonthlyRevenue()),
  bookingsByService: adminProcedure.query(() => db.getBookingsByService()),

  // ---------- Appointments ----------
  bookings: adminProcedure
    .input(
      z
        .object({
          status: bookingStatusEnum.optional(),
          from: z.string().optional(),
          to: z.string().optional(),
          /**
           * Calendar views pass true: cancelled and expired bookings have
           * released their slot and must not be drawn as if the crew were
           * still going. The appointments table leaves it off — that is where
           * history stays visible.
           */
          onCalendar: z.boolean().optional(),
        })
        .optional()
    )
    .query(async ({ input }) => {
      const { onCalendar, ...filter } = input ?? {};
      const listed = await withDurationHours(await db.listBookings(filter));
      const rows = onCalendar ? listed.filter(row => holdsCalendarSlot(row.status)) : listed;
      const now = new Date();
      // The owner's Details panel needs who to call — name, phone, email,
      // language — so the customer rides along, fetched in one batch. Flat
      // fields rather than a nested object, so every existing consumer of
      // these rows keeps its shape.
      const customerIds = Array.from(
        new Set(rows.flatMap(row => [row.customerId, ...(row.grandfatheredCustomerId != null ? [row.grandfatheredCustomerId] : [])]))
      );
      const customerById = new Map(
        (await db.getCustomersByIds(customerIds)).map(customer => [customer.id, customer])
      );
      // The original clients with a locked rate — a handful of rows — so each
      // booking can be labelled with whose rate priced it, and a booking that
      // SHOULD have been (same person under another email, or the rate set
      // after the booking) can carry the suggestion to apply it.
      const grandfathered = await db.listGrandfatheredCustomers();
      // Who set each custom price — the owner's own name on the Details panel.
      const setByIds = Array.from(
        new Set(rows.flatMap(row => (row.customPriceByUserId != null ? [row.customPriceByUserId] : [])))
      );
      const userById = new Map((await db.getUsersByIds(setByIds)).map(user => [user.id, user]));
      // The payment position of each job, derived from its balance invoice in
      // one query for the whole page — what the calendar's day panel shows.
      const invoiceByBooking = new Map(
        (await db.listBalanceInvoicesForBookings(rows.map(row => row.id))).map(invoice => [invoice.bookingId, invoice])
      );
      // Derived, never the token itself: db.listBookings strips payToken, and
      // the owner fetches the actual URL through depositLink below when they
      // ask for it. A list that carried the credential would put it in every
      // browser tab, every log, every screenshot of the appointments table.
      return rows.map(row => {
        const customer = customerById.get(row.customerId);
        const invoice = invoiceByBooking.get(row.id) ?? null;
        return {
          ...row,
          depositLink: depositLinkStatus(row, now),
          paymentStatus: derivePaymentStatus({
            status: row.status,
            depositAmount: row.depositAmount,
            depositAmountCents: row.depositAmountCents,
            stripePaymentIntentId: row.stripePaymentIntentId,
            serviceType: row.serviceType,
            kind: row.kind,
            paymentPreference: row.paymentPreference,
            invoice,
          }),
          // What Paid in Cash would collect: the open invoice's exact amount,
          // or — for a finished job that was never invoiced — the balance the
          // completion would compute. Null while nothing is collectable yet.
          balanceDue: invoice
            ? invoice.status === "paid" || invoice.status === "void"
              ? 0
              : centsToDollars(invoice.amountCents ?? dollarsToCents(invoice.amount))
            : row.status === "completed"
              ? balanceDueForBooking(row)
              : null,
          customerName: customer ? `${customer.firstName} ${customer.lastName}`.trim() : "",
          customerPhone: customer?.phone ?? null,
          customerEmail: customer?.email ?? null,
          customerLocale: (customer?.preferredLocale as "en" | "es") ?? "en",
          /** Whose grandfathered rate priced this booking, when one did. */
          grandfatheredCustomerName:
            row.grandfatheredBaseCents != null
              ? fullName(customerById.get(row.grandfatheredCustomerId ?? row.customerId)) || "grandfathered customer"
              : null,
          grandfatheredSuggestion: grandfatheredSuggestionFor(row, customer, grandfathered),
          /** The price the owner agreed by hand for this booking, when one was. */
          customPrice: customPriceSummary(row, userById),
        };
      });
    }),

  /**
   * Fix a booking's contact info — the owner typo'd an email on a phone lead,
   * the link bounced, the customer is waiting. Editable at ANY status: none of
   * these fields bear on price or scheduling.
   *
   * The edit lands on the CUSTOMER record, not a per-booking copy: one person,
   * one identity. Their other bookings see the correction too, which is what
   * "fixing a typo" means — the alternative leaves the same wrong email
   * waiting to bounce the next balance link. The booking itself carries only
   * the language, which drives its emails and its pay page.
   */
  updateBookingContact: adminProcedure
    .input(
      z
        .object({
          bookingId: z.number().int(),
          firstName: z.string().min(1, "A first name is required").max(100),
          lastName: z.string().max(100).optional(),
          email: z.string().email("That email doesn't look right").max(320).optional().or(z.literal("")),
          phone: z
            .string()
            .regex(/^[\d\s()+.-]{7,40}$/, "That phone number doesn't look right")
            .optional()
            .or(z.literal("")),
          locale: z.enum(["en", "es"]),
        })
        .refine(input => (input.email ?? "").trim() !== "" || (input.phone ?? "").trim() !== "", {
          message: "Keep at least one way to reach them — an email or a phone number.",
        })
    )
    .mutation(async ({ input }) => {
      const booking = await db.getBookingById(input.bookingId);
      if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found" });
      const customer = await db.getCustomerById(booking.customerId);
      if (!customer) throw new TRPCError({ code: "NOT_FOUND", message: "Customer not found" });
      await db.updateCustomer(customer.id, {
        firstName: input.firstName.trim(),
        lastName: input.lastName?.trim() || customer.lastName,
        email: input.email?.trim() ? input.email.trim() : null,
        phone: input.phone?.trim() ? input.phone.trim() : null,
        preferredLocale: input.locale,
      });
      if (booking.locale !== input.locale) {
        await db.updateBooking(booking.id, { locale: input.locale });
      }
      return { success: true as const };
    }),

  /**
   * The deposit link for one admin-created booking, for the owner to copy into
   * a text message.
   *
   * A separate call rather than a field on the list: the token is a bearer
   * credential, and it should leave the server when the owner asks for that one
   * booking's link, not every time the appointments table renders.
   */
  depositLink: adminProcedure
    .input(z.object({ id: z.number().int() }))
    .query(async ({ ctx, input }) => {
      const booking = await db.getBookingById(input.id);
      if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found" });
      if (!booking.payToken) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This booking has no deposit link." });
      }
      return {
        url: depositPayUrl(originFromRequest(ctx.req), booking.payToken),
        status: depositLinkStatus(booking),
        expiresAt: booking.payTokenExpiresAt,
      };
    }),

  /**
   * Creates a booking the owner took by phone or text and issues its deposit
   * link.
   *
   * No extras in the input, and no prices: the customer picks their own extras
   * on the pay page, and every figure is computed server-side from the live
   * config. See server/adminBooking.ts.
   */
  createBooking: adminProcedure
    .input(
      z
        .object({
          // The hard floor: someone to greet and a way to reach them. A lead
          // typed with a thumb between calls is a first name and a number.
          firstName: z.string().min(1).max(100),
          /**
           * An existing customer picked from the list: the booking lands on
           * that record, and the contact fields below — prefilled from it and
           * still editable — refresh it. Absent for a customer typed in fresh.
           */
          customerId: z.number().int().positive().optional(),
          lastName: z.string().max(100).optional(),
          email: z.string().email().max(320).optional(),
          phone: z.string().min(7).max(40).optional(),
          // Everything below is optional — whatever the owner locks here is
          // settled; whatever he leaves blank, the customer chooses on the
          // link. Note the continued absence of any price field.
          serviceType: z.enum(CLEANING_TYPES).optional(),
          frequency: z.enum(FREQUENCIES).default("onetime"),
          bedrooms: z.number().int().min(0).max(10).optional(),
          bathrooms: z.number().int().min(1).max(10).optional(),
          sqft: z.number().min(MIN_HOME_SQFT).max(MAX_HOME_SQFT).optional(),
          date: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          time: z
            .string()
            .regex(/^\d{2}:\d{2}$/)
            .optional(),
          address: z.string().min(1).max(255).optional(),
          /** House verifies against county records; apartment/condo never does. */
          propertyType: z.enum(PROPERTY_TYPES).default("house"),
          unitNumber: z.string().max(20).optional(),
          city: z.string().min(1).max(100).optional(),
          zip: z.string().min(3).max(20).optional(),
          notes: z.string().max(2000).optional(),
          locale: z.enum(["en", "es"]).default("en"),
          couponCode: z.string().max(40).optional(),
          overrideNotice: z.boolean().optional(),
          /** Unchecked, this booking never carries a holiday rate. On by default. */
          applySurcharge: z.boolean().default(true),
          /**
           * The price the owner agreed with the customer for the booked
           * service, replacing the catalog figure — the deposit, the balance
           * invoice and every email derive from it, extras still itemize on
           * top. Admin only: the public form has no such field. Same bounds
           * as every other amount (positive, cents, capped), plus the reason
           * the Details panel shows next to the figure.
           */
          customPrice: z
            .object({
              amount: z.number().positive().max(100000).multipleOf(0.01),
              reason: z.string().trim().min(3, "Say why in a few words — it shows on the booking.").max(500),
            })
            .optional(),
          /** Owner's choice: email the link, or copy it for a text message. */
          sendEmail: z.boolean().default(true),
        })
        .refine(input => input.email || input.phone || input.customerId != null, {
          message: "Enter an email or a phone number — the link needs a way to reach them.",
        })
        .refine(input => Boolean(input.date) === Boolean(input.time), {
          message: "A held time needs both a date and a time — or leave both blank and let them pick.",
        })
        .refine(input => !input.customPrice || input.serviceType != null, {
          message: "Pick the service the custom price is for — it is that service's price, and extras still add on top.",
        })
    )
    .mutation(async ({ ctx, input }) => {
      const origin = originFromRequest(ctx.req);
      const result = await createAdminBooking(
        {
          ...input,
          // Who agreed the price is part of the record the Details panel shows.
          customPrice: input.customPrice ? { ...input.customPrice, byUserId: ctx.user.id } : undefined,
        },
        origin
      );

      let emailSent = false;
      if (input.sendEmail && input.email) {
        const bizPhone = (await db.getSetting("business_phone"))?.trim() || undefined;
        // Best-effort, like every other transactional send: the booking exists
        // and holds its slot whether or not the mail server cooperates, and the
        // owner still has the link to paste into a text.
        try {
          emailSent = await sendDepositLinkEmail({
            reference: result.reference,
            serviceName: input.serviceType ? SERVICE_NAMES[input.serviceType][input.locale] : undefined,
            date: input.date,
            time: input.time,
            customerName: input.firstName,
            customerEmail: input.email,
            address:
              composeAddress({
                addressLine: input.address,
                unitNumber: input.unitNumber,
                city: input.city,
                zip: input.zip,
              }) || undefined,
            basePrice: result.basePrice,
            surcharge: createdSurchargeLine(result.surcharge, input.locale),
            deposit: result.depositEstimate,
            payUrl: result.payUrl,
            expiresOn: result.expiresAt.toISOString().slice(0, 10),
            locale: input.locale,
            bizPhone,
          }, { bookingId: result.bookingId });
        } catch (error) {
          console.error("[AdminBooking] Deposit link email failed:", error);
        }
      }

      return {
        bookingId: result.bookingId,
        reference: result.reference,
        payUrl: result.payUrl,
        basePrice: result.basePrice,
        deposit: result.depositEstimate,
        expiresAt: result.expiresAt,
        sqft: result.sqft,
        sqftCorrected: result.sqftCorrected,
        customerWillChoose: result.customerWillChoose,
        grandfathered: result.grandfathered,
        customPrice: result.customPrice,
        surcharge: createdSurchargeLine(result.surcharge, "en"),
        emailSent,
      };
    }),

  /**
   * Re-sends the deposit link, renewing its window.
   *
   * Renewing rather than reusing the old expiry: the reason to resend is almost
   * always that the customer let it lapse, and a link that arrives already dead
   * is worse than no link. The hold window the booking pinned at creation is
   * what it renews for, and the slot has to still be free — the row still holds
   * it unless something else took it after release.
   */
  resendDepositLink: adminProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const booking = await db.getBookingById(input.id);
      if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found" });
      if (booking.kind !== "admin") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Only phone bookings have a deposit link." });
      }
      if (booking.status !== "pending_deposit") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This booking is no longer awaiting a deposit.",
        });
      }
      const customer = await db.getCustomerById(booking.customerId);
      if (!customer) throw new TRPCError({ code: "NOT_FOUND", message: "Customer not found" });

      // A fresh token as well as a fresh window, so a link the customer
      // forwarded to someone else stops working when it is replaced.
      const payToken = generateDepositToken();
      const now = new Date();
      const window = holdMinutesFor(booking);
      const expiresAt = depositLinkExpiresAt(now, window);

      // The slot hold has to move with the link, not just the token's own
      // expiry. blocksSlot measures from createdAt, which a resend cannot
      // change, so the window is restated as the minutes from creation to the
      // new expiry. Without this the email promises to hold a time the
      // scheduler has already put back on the calendar.
      const createdAt = booking.createdAt ? new Date(booking.createdAt).getTime() : now.getTime();
      const holdMinutes = Math.max(
        window,
        Math.ceil((expiresAt.getTime() - createdAt) / 60_000)
      );
      await db.updateBooking(booking.id, { payToken, payTokenExpiresAt: expiresAt, holdMinutes });

      const origin = originFromRequest(ctx.req);
      const payUrl = depositPayUrl(origin, payToken);
      const locale = (booking.locale as "en" | "es") ?? "en";
      const bizPhone = (await db.getSetting("business_phone"))?.trim() || undefined;
      // Zero is the unpriceable sentinel, never a price to promise.
      const priced = moneyCents(booking.totalAmountCents, booking.totalAmount) > 0;
      let emailSent = false;
      try {
        emailSent = await sendDepositLinkEmail({
          reference: booking.reference,
          serviceName: booking.serviceType ? SERVICE_NAMES[booking.serviceType][locale] : undefined,
          date: booking.scheduledDate ?? undefined,
          time: booking.scheduledTime ?? undefined,
          customerName: customer.firstName,
          customerEmail: customer.email ?? "",
          address: composeAddress(booking) || undefined,
          basePrice: priced ? exactDollars(booking.totalAmountCents, booking.totalAmount) : null,
          surcharge: surchargeEmailLine(booking, locale),
          deposit: priced ? exactDollars(booking.depositAmountCents, booking.depositAmount) : null,
          payUrl,
          expiresOn: expiresAt.toISOString().slice(0, 10),
          locale,
          bizPhone,
        }, { bookingId: booking.id });
      } catch (error) {
        console.error("[AdminBooking] Deposit link resend failed:", error);
      }
      return { payUrl, expiresAt, emailSent };
    }),
  updateBookingStatus: adminProcedure
    .input(
      z.object({
        id: z.number().int(),
        status: bookingStatusEnum,
        /** Cancelling only: email the customer (or host) that the booking is off. */
        notifyCustomer: z.boolean().optional(),
        /** Cancelling only: a short line from the owner, quoted in that email. */
        note: z.string().trim().max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Read first: only an actual confirmed → in progress move is a job
      // starting, and that is what the customer gets told about.
      const before = await db.getBookingById(input.id);
      // A booking whose customer hasn't picked a time yet isn't schedulable:
      // confirming it would put a job with no hours on the calendar, and the
      // crew nowhere. Cancelling is fine — that's how a dead lead is retired.
      if (
        before &&
        (before.scheduledDate == null || before.scheduledTime == null) &&
        (input.status === "confirmed" || input.status === "in_progress" || input.status === "completed")
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This booking has no time yet — the customer picks one on their link before it can be confirmed.",
        });
      }

      // A pending public Checkout remains payable unless Stripe is closed too.
      // Close it before freeing the DB slot; if payment won the race, finalize
      // the booking and refuse to mislabel the paid job as cancelled.
      if (
        before?.status === "pending_deposit" &&
        (input.status === "cancelled" || input.status === "expired") &&
        before.stripeSessionId
      ) {
        try {
          const stripe = getStripe();
          const session = await stripe.checkout.sessions.retrieve(before.stripeSessionId);
          if (session.payment_status === "paid") {
            await finalizeBooking(before.id, (session.payment_intent as string | null) ?? null);
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Payment already completed. The booking was confirmed instead of cancelled.",
            });
          }
          if (session.status === "open") await stripe.checkout.sessions.expire(before.stripeSessionId);
        } catch (error) {
          const code = (error as { code?: unknown })?.code;
          // A missing provider session cannot be paid and is safe to retire.
          // Any other provider failure keeps the DB hold intact.
          if (code !== "resource_missing") throw error;
        }
      }
      try {
        await db.updateBooking(input.id, { status: input.status });
      } catch (error) {
        // Reviving a cancelled or expired booking makes it hold its slot again,
        // which the unique index refuses if someone else has since taken it.
        // Say so plainly rather than surfacing a database error.
        if (db.isSlotTakenError(error)) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "Another booking already holds that date and time. Reschedule one of them first.",
          });
        }
        throw error;
      }
      // Cancelling releases the slot on the write above (the generated slotKey
      // goes NULL with the status). What else was riding on the job is cleared
      // best-effort: unpaid balance invoices are voided so nobody is chased for
      // a cleaning that is not happening, and the customer is told when asked.
      let cancellation: { voidedInvoices: number; customerNotified: boolean } | undefined;
      if (input.status === "cancelled" && before?.status !== "cancelled") {
        cancellation = await applyCancellationSideEffectsSafely(input.id, {
          notifyCustomer: input.notifyCustomer ?? false,
          note: input.note,
        });
      }
      // Completing a job files its remaining balance for admin approval —
      // nothing reaches the customer until it is reviewed. Best-effort: never
      // fails the status update.
      if (input.status === "completed") {
        await issueBalanceSafely(input.id, originFromRequest(ctx.req));
      }
      // Same best-effort contract: an email failure never fails the status
      // change, and the send is claimed so it happens at most once per booking.
      if (input.status === "in_progress" && before?.status === "confirmed") {
        await sendJobStartedEmailSafely(input.id);
      }
      return { success: true, cancellation } as const;
    }),
  /**
   * Paid in Cash — the owner's one tap on a completed booking that was paid in
   * person. Not a second payment system: it finds (or first issues) the job's
   * balance invoice and settles it through the same atomic offline path Record
   * offline payment uses, with method "cash" and the invoice's exact amount.
   * See cashPayment.ts.
   */
  markPaidInCash: adminProcedure
    .input(
      z.object({
        bookingId: z.number().int(),
        tipAmount: z.number().min(0).multipleOf(0.01).default(0),
        /** Business-local date the cash changed hands; today when omitted. */
        receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        note: z.string().trim().max(1000).optional(),
        emailReceipt: z.boolean().default(true),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await payBookingInCash({
        bookingId: input.bookingId,
        tipAmount: input.tipAmount,
        receivedOn: input.receivedOn,
        note: input.note,
        emailReceipt: input.emailReceipt,
        recordedByUserId: ctx.user.id,
        origin: originFromRequest(ctx.req),
      });
      switch (result.outcome) {
        case "booking_not_found":
          throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
        case "not_completed":
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Mark the cleaning completed first — Paid in Cash settles a finished job, and this one is ${result.status.replace(/_/g, " ")}.`,
          });
        case "already_settled":
          throw new TRPCError({
            code: "CONFLICT",
            message:
              result.status === "void"
                ? "This booking's invoice was voided — nothing is owed on it."
                : `This booking is already paid${result.paidMethod === "cash" ? " in cash" : ""}.`,
          });
        case "tip_already_recorded":
          throw new TRPCError({
            code: "CONFLICT",
            message: "A tip is already recorded for this booking. Record the cash payment with a $0 tip.",
          });
        case "nothing_due":
          return { success: true as const, nothingDue: true as const, amount: 0, tipAmount: 0, receiptSent: false };
        case "paid":
          return {
            success: true as const,
            nothingDue: false as const,
            amount: result.amount,
            tipAmount: result.tipAmount,
            invoiceNumber: result.invoiceNumber,
            receiptSent: result.receiptSent,
          };
      }
    }),
  assignEmployee: adminProcedure
    .input(z.object({ bookingId: z.number().int(), employeeId: z.number().int().nullable() }))
    .mutation(async ({ input }) => {
      await db.updateBooking(input.bookingId, { employeeId: input.employeeId });
      return { success: true } as const;
    }),

  rescheduleBooking: adminProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        time: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
        note: z.string().trim().max(2000).optional(),
        ...surchargeDecisionInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const moved = await moveConfirmedBooking({
        bookingId: input.id,
        applySurcharge: input.applySurcharge,
        confirmedTotalCents: input.confirmedTotalCents,
        target: { date: input.date, time: input.time },
        actor: { type: "admin", userId: ctx.user.id, label: ctx.user.name || ctx.user.email || "Admin" },
        note: input.note,
      });
      const delivery = await notifyEffectiveScheduleMove({
        before: moved.before,
        after: moved.after,
        note: input.note,
      });
      return { success: true as const, delivery };
    }),

  sendRescheduleLink: adminProcedure
    .input(z.object({ bookingId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const booking = await db.getBookingById(input.bookingId);
      if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found" });
      if (booking.status !== "confirmed") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Only a confirmed booking can receive a reschedule link." });
      }
      const customer = await db.getCustomerById(booking.customerId);
      if (!customer?.email) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This customer has no email address." });
      }
      const locale = (booking.locale as "en" | "es") ?? "en";
      const access = await mintBookingRescheduleUrl({
        bookingId: booking.id,
        locale,
        origin: originFromRequest(ctx.req),
      });
      const subject = locale === "es"
        ? `Solicite un cambio para ${booking.reference}`
        : `Request a change for ${booking.reference}`;
      const body = locale === "es"
        ? `Hola ${customer.firstName},\n\nPuede proponer una nueva fecha y hora aquí. Su cita no cambiará hasta que Karyme la apruebe:\n${access.url}`
        : `Hi ${customer.firstName},\n\nYou can propose a new date and time here. Your appointment will not change until Karyme approves it:\n${access.url}`;
      const emailSent = await deliverEmail(customer.email, subject, body, undefined, {
        emailType: "reschedule_link",
        bookingId: booking.id,
      });
      return { success: true as const, emailSent };
    }),

  rescheduleRequests: adminProcedure
    .input(
      z.object({
        status: z.enum(["pending", "countered", "approved", "declined", "withdrawn"]).optional(),
      }).optional()
    )
    .query(({ input }) => db.listBookingRescheduleRequests(input?.status)),

  bookingScheduleEvents: adminProcedure
    .input(z.object({ bookingId: z.number().int().positive() }))
    .query(({ input }) => db.listBookingScheduleEvents(input.bookingId)),

  approveRescheduleRequest: adminProcedure
    .input(
      z.object({
        requestId: z.number().int().positive(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        time: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
        note: z.string().trim().max(2000).optional(),
        ...surchargeDecisionInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const request = await db.getBookingRescheduleRequest(input.requestId);
      if (!request) throw new TRPCError({ code: "NOT_FOUND", message: "Reschedule request not found" });
      const target = input.date !== undefined
        ? { date: input.date, time: input.time ?? null }
        : undefined;
      const moved = await approveRescheduleRequestService({
        requestId: input.requestId,
        actor: { type: "admin", userId: ctx.user.id, label: ctx.user.name || ctx.user.email || "Admin" },
        note: input.note,
        applySurcharge: input.applySurcharge,
        confirmedTotalCents: input.confirmedTotalCents,
        target,
      });
      const delivery = await notifyEffectiveScheduleMove({ before: moved.before, after: moved.after, note: input.note });
      return { success: true as const, delivery };
    }),

  counterRescheduleRequest: adminProcedure
    .input(
      z.object({
        requestId: z.number().int().positive(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        time: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
        note: z.string().trim().max(2000).optional(),
        ...surchargeDecisionInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await counterRescheduleRequestService({
        requestId: input.requestId,
        actor: { type: "admin", userId: ctx.user.id, label: ctx.user.name || ctx.user.email || "Admin" },
        target: { date: input.date, time: input.time },
        note: input.note,
        applySurcharge: input.applySurcharge,
        confirmedTotalCents: input.confirmedTotalCents,
      });
      const customer = await db.getCustomerById(result.booking.customerId);
      if (!customer) throw new TRPCError({ code: "NOT_FOUND", message: "Customer not found" });
      const locale = (result.booking.locale as "en" | "es") ?? "en";
      const access = await mintBookingRescheduleUrl({
        bookingId: result.booking.id,
        locale,
        origin: originFromRequest(ctx.req),
      });
      const emailSent = await sendRescheduleCounterEmail({
        bookingId: result.booking.id,
        reference: result.booking.reference,
        customerName: customer.firstName,
        customerEmail: customer.email,
        locale,
        fromDate: result.booking.scheduledDate,
        fromTime: result.booking.scheduledTime,
        toDate: input.date,
        toTime: input.time,
        note: input.note,
        priceChange: changesPrice(result.change)
          ? {
              from: centsToDollars(result.change.fromTotalCents),
              to: centsToDollars(result.change.toTotalCents),
              surcharge: surchargeEmailLine(result.change.patch, locale),
            }
          : null,
        rescheduleUrl: access.url,
      });
      return { success: true as const, emailSent };
    }),

  declineRescheduleRequest: adminProcedure
    .input(z.object({ requestId: z.number().int().positive(), note: z.string().trim().max(2000).optional() }))
    .mutation(async ({ ctx, input }) => {
      const result = await declineRescheduleRequestService({
        requestId: input.requestId,
        actor: { type: "admin", userId: ctx.user.id, label: ctx.user.name || ctx.user.email || "Admin" },
        note: input.note,
      });
      const customer = await db.getCustomerById(result.booking.customerId);
      if (!customer) throw new TRPCError({ code: "NOT_FOUND", message: "Customer not found" });
      const emailSent = await sendRescheduleDeclinedEmail({
        bookingId: result.booking.id,
        reference: result.booking.reference,
        customerName: customer.firstName,
        customerEmail: customer.email,
        locale: (result.booking.locale as "en" | "es") ?? "en",
        fromDate: result.booking.scheduledDate,
        fromTime: result.booking.scheduledTime,
        toDate: result.request.proposedDate,
        toTime: result.request.proposedTime,
        note: input.note,
      });
      return { success: true as const, emailSent };
    }),

  // ---------- Connected properties (Airbnb auto-booking) ----------
  properties: adminProcedure.query(async () => {
    const rows = await db.listConnectedProperties();
    const today = todayInBookingZone();
    // The card shows what the owner actually checks: is it syncing, and what
    // is coming up. Fetched per property — the fleet is a handful of rows.
    return Promise.all(
      rows.map(async ({ property, customer }) => ({
        ...property,
        customerName: customer ? `${customer.firstName} ${customer.lastName}`.trim() : "",
        upcoming: await db.listUpcomingAutoBookings(property.id, today),
      }))
    );
  }),

  createProperty: adminProcedure
    .input(
      z.object({
        customerId: z.number().int(),
        label: z.string().min(1).max(120),
        addressLine: z.string().min(3).max(255),
        unitNumber: z.string().max(20).optional(),
        propertyType: z.enum(PROPERTY_TYPES).default("apartment"),
        city: z.string().max(100).optional(),
        zip: z.string().max(20).optional(),
        sqft: z.number().int().min(200).max(20000),
        serviceType: z.enum(CLEANING_TYPES).default("airbnb"),
        icalUrl: z.string().url().max(500),
        defaultTime: z.string().regex(/^\d{2}:\d{2}$/).default("11:00"),
        autoBook: z.boolean().default(true),
        perCleanEmails: z.boolean().default(false),
        active: z.boolean().default(true),
      })
    )
    .mutation(async ({ input }) => {
      const customer = await db.getCustomerById(input.customerId);
      if (!customer) throw new TRPCError({ code: "NOT_FOUND", message: "Customer not found" });
      // One listing, one row. A second property polling the same feed would
      // book every checkout twice — the duplicate the owner would then have to
      // cancel by hand each time.
      const icalUrl = input.icalUrl.trim();
      const duplicate = await db.findConnectedPropertyByIcalUrl(icalUrl);
      if (duplicate) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `This calendar feed is already connected as "${duplicate.label}". Each Airbnb listing connects once — edit that property instead of adding it again.`,
        });
      }
      // Validate the feed at save time: a typo'd or revoked URL should bounce
      // here with a readable message, not fail silently every hour.
      let feed: { reservationCount: number; eventCount: number };
      try {
        feed = await validateIcalFeed(icalUrl);
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error instanceof Error ? error.message : "Could not read the calendar feed.",
        });
      }
      const id = await db.createConnectedProperty({
        ...input,
        icalUrl,
        lastSyncAt: new Date(),
        lastSyncStatus: "ok",
        reservationCount: feed.reservationCount,
      });
      // The one setup email — after this, the host hears from us per clean
      // only through the balance link (or per-clean notices if they opted in).
      let emailSent = false;
      if (customer.email) {
        const locale = (customer.preferredLocale as "en" | "es") ?? "en";
        emailSent = await sendPropertyConnectedEmail({
          label: input.label,
          address: composeAddress(input),
          customerName: customer.firstName,
          customerEmail: customer.email,
          serviceName: SERVICE_NAMES[input.serviceType][locale],
          defaultTime: input.defaultTime,
          reservationCount: feed.reservationCount,
          locale,
          bizPhone: (await db.getSetting("business_phone"))?.trim() || undefined,
        });
      }
      return { id, reservationsFound: feed.reservationCount, eventsFound: feed.eventCount, emailSent };
    }),

  updateProperty: adminProcedure
    .input(
      z.object({
        id: z.number().int(),
        label: z.string().min(1).max(120).optional(),
        addressLine: z.string().min(3).max(255).optional(),
        unitNumber: z.string().max(20).nullable().optional(),
        propertyType: z.enum(PROPERTY_TYPES).optional(),
        city: z.string().max(100).optional(),
        zip: z.string().max(20).optional(),
        sqft: z.number().int().min(200).max(20000).optional(),
        serviceType: z.enum(CLEANING_TYPES).optional(),
        icalUrl: z.string().url().max(500).optional(),
        defaultTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
        autoBook: z.boolean().optional(),
        perCleanEmails: z.boolean().optional(),
        active: z.boolean().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { id, ...patch } = input;
      const property = await db.getConnectedPropertyById(id);
      if (!property) throw new TRPCError({ code: "NOT_FOUND", message: "Property not found" });
      let reservationsFound: number | undefined;
      if (patch.icalUrl && patch.icalUrl !== property.icalUrl) {
        patch.icalUrl = patch.icalUrl.trim();
        const duplicate = await db.findConnectedPropertyByIcalUrl(patch.icalUrl);
        if (duplicate && duplicate.id !== id) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `This calendar feed is already connected as "${duplicate.label}". Each Airbnb listing connects once.`,
          });
        }
        try {
          const feed = await validateIcalFeed(patch.icalUrl);
          reservationsFound = feed.reservationCount;
        } catch (error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: error instanceof Error ? error.message : "Could not read the calendar feed.",
          });
        }
      }
      await db.updateConnectedProperty(id, {
        ...patch,
        ...(reservationsFound !== undefined
          ? {
              reservationCount: reservationsFound,
              consecutiveFailures: 0,
              lastSyncStatus: "ok",
              lastSyncAt: new Date(),
            }
          : {}),
      });
      return { success: true as const, reservationsFound };
    }),

  /** Manual "Sync now" — the same reconcile the hourly cron runs. */
  syncProperty: adminProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ input }) => {
    const property = await db.getConnectedPropertyById(input.id);
    if (!property) throw new TRPCError({ code: "NOT_FOUND", message: "Property not found" });
    return syncConnectedProperty(property);
  }),

  /**
   * Place (or move) an auto-booked turnover by hand — the [ACTION NEEDED]
   * path when no slot fit automatically. Restricted to ical_auto bookings:
   * link bookings are the customer's to schedule, through their own page.
   *
   * Lead time is exempt (operational placement, same as the sync itself);
   * every physical rule applies, and the unique index backstops the race.
   */
  scheduleBooking: adminProcedure
    .input(
      z.object({
        id: z.number().int(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        time: z.string().regex(/^\d{2}:\d{2}$/),
        ...surchargeDecisionInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const booking = await db.getBookingById(input.id);
      if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found" });
      if (booking.kind !== "ical_auto") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only auto-booked turnovers are scheduled here — link bookings are the customer's to place.",
        });
      }
      if (booking.status !== "confirmed") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Only a confirmed booking can be scheduled." });
      }
      const moved = await moveConfirmedBooking({
        bookingId: booking.id,
        applySurcharge: input.applySurcharge,
        confirmedTotalCents: input.confirmedTotalCents,
        target: { date: input.date, time: input.time },
        actor: { type: "admin", userId: ctx.user.id, label: ctx.user.name || ctx.user.email || "Admin" },
        note: "Manual placement of an Airbnb turnover.",
        overrideLeadTime: true,
        action: "ical_manual_move",
      });
      const delivery = await notifyEffectiveScheduleMove({
        before: moved.before,
        after: moved.after,
        note: "Manual placement of an Airbnb turnover.",
      });
      return { success: true as const, delivery };
    }),

  // ---------- Customers ----------
  customers: adminProcedure.input(z.object({ search: z.string().optional() }).optional()).query(({ input }) => db.listCustomers(input?.search)),
  customerDetail: adminProcedure.input(z.object({ id: z.number().int() })).query(async ({ input }) => {
    const customer = await db.getCustomerById(input.id);
    if (!customer) throw new TRPCError({ code: "NOT_FOUND" });
    const customerBookings = await db.listBookingsForCustomer(input.id);
    return { customer, bookings: customerBookings };
  }),
  updateCustomer: adminProcedure
    .input(
      z.object({
        id: z.number().int(),
        firstName: z.string().min(1).max(100).optional(),
        lastName: z.string().min(1).max(100).optional(),
        phone: z.string().max(40).optional(),
        notes: z.string().max(5000).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { id, ...data } = input;
      await db.updateCustomer(id, data);
      return { success: true } as const;
    }),

  // ---------- Grandfathered pricing ----------
  /** The original clients with a locked rate — the picker for the manual fallback. */
  grandfatheredCustomers: adminProcedure.query(async () =>
    (await db.listGrandfatheredCustomers()).flatMap(customer => {
      const lock = lockFromCustomer(customer);
      if (!lock) return [];
      return [
        {
          id: customer.id,
          name: lock.customerName,
          email: customer.email,
          phone: customer.phone,
          address: customer.address,
          serviceType: lock.serviceType,
          price: centsToDollars(lock.basePriceCents),
          note: customer.grandfatheredNote,
          since: customer.grandfatheredAt,
        },
      ];
    })
  ),

  /**
   * Sets (or, with a null price, removes) one customer's grandfathered price:
   * their whole per-visit figure for one service, before extras. Nothing else
   * changes — not the catalog, not any other customer, not the bookings this
   * customer already has (those are re-priced one at a time, deliberately).
   */
  setGrandfatheredPrice: adminProcedure
    .input(
      z
        .object({
          customerId: z.number().int(),
          /** Dollars per cleaning; null clears the rate. */
          price: z.number().positive().max(100000).multipleOf(0.01).nullable(),
          serviceType: z.enum(CLEANING_TYPES).optional(),
          note: z.string().trim().max(500).optional(),
        })
        .refine(input => input.price === null || input.serviceType !== undefined, {
          message: "Choose the service the grandfathered price is for.",
        })
    )
    .mutation(async ({ ctx, input }) => {
      const customer = await db.getCustomerById(input.customerId);
      if (!customer) throw new TRPCError({ code: "NOT_FOUND", message: "Customer not found" });
      if (input.price === null) {
        await db.setCustomerGrandfathered(customer.id, null);
        return { success: true as const, lock: null };
      }
      await db.setCustomerGrandfathered(customer.id, {
        priceCents: dollarsToCents(input.price),
        serviceType: input.serviceType!,
        note: input.note?.trim() || null,
        byUserId: ctx.user.id,
      });
      return { success: true as const, lock: { price: input.price, serviceType: input.serviceType! } };
    }),

  /**
   * The manual fallback: re-price one booking at a chosen customer's
   * grandfathered rate (she booked under a different email or phone, or the
   * rate was set after she booked), or back at the catalog with null. Only
   * while the price can still change — a finished job is billed through its
   * invoice, which has its own adjustment. A deposit already paid stays paid;
   * the balance invoice at completion absorbs the difference.
   */
  repriceBooking: adminProcedure
    .input(z.object({ bookingId: z.number().int(), grandfatheredCustomerId: z.number().int().nullable() }))
    .mutation(async ({ input }) => {
      const booking = await db.getBookingById(input.bookingId);
      if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found" });
      if (!REPRICEABLE_STATUSES.has(booking.status)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `This booking is ${booking.status.replace(/_/g, " ")} — a finished job is billed through its invoice, so adjust the invoice instead.`,
        });
      }
      if (!booking.serviceType || booking.sqft == null) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This booking has no service or size yet — the customer chooses them on their link, and the rate applies as they do.",
        });
      }
      let lock: PriceLock | null = null;
      if (input.grandfatheredCustomerId != null) {
        const holder = await db.getCustomerById(input.grandfatheredCustomerId);
        const candidate = lockFromCustomer(holder);
        if (!candidate) throw new TRPCError({ code: "BAD_REQUEST", message: "That customer has no grandfathered price." });
        if (candidate.serviceType !== booking.serviceType) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `${candidate.customerName}'s grandfathered price is for ${SERVICE_NAMES[candidate.serviceType]?.en ?? candidate.serviceType}; this booking is ${SERVICE_NAMES[booking.serviceType]?.en ?? booking.serviceType}.`,
          });
        }
        lock = candidate;
      }
      const money = await repriceBookingMoney(booking, lock);
      if (!money) throw new TRPCError({ code: "BAD_REQUEST", message: "This booking cannot be priced yet." });
      await db.updateBooking(booking.id, {
        totalAmountCents: money.totalCents,
        totalAmount: centsToDollars(money.totalCents),
        depositAmountCents: money.depositCents,
        depositAmount: centsToDollars(money.depositCents),
        discountAppliedCents: money.discountAppliedCents,
        discountApplied: centsToDollars(money.discountAppliedCents),
        ...grandfatheredColumns(lock),
        // The holiday rate this booking already carries stays on it, worked
        // out on the new base.
        baseAmountCents: money.baseCents,
        ...(booking.surchargePercent ? { surchargeAmountCents: money.surchargeCents } : {}),
        // Changing the rate is the later decision: a price the owner typed by
        // hand on the booking gives way to it, whichever way it went.
        customPriceCents: null,
        customPriceReason: null,
        customPriceByUserId: null,
        customPriceAt: null,
      });
      return {
        success: true as const,
        total: centsToDollars(money.totalCents),
        deposit: centsToDollars(money.depositCents),
        depositKept: money.depositKept,
        grandfathered: lock ? { customerName: lock.customerName, basePrice: centsToDollars(lock.basePriceCents) } : null,
      };
    }),

  // ---------- Holiday / surge pricing ----------
  /** The ranges as saved, ended and switched-off ones included. */
  surgePricing: adminProcedure.query(() => loadSurchargeRules()),

  saveSurgePricing: adminProcedure
    .input(z.object({ rules: z.string().min(2).max(10000) }))
    .mutation(async ({ input }) => {
      const rules = assertValidSurgePricing(input.rules);
      await db.setSetting(SURCHARGE_SETTING_KEY, JSON.stringify(rules));
      return { success: true as const };
    }),

  /**
   * What the holiday rate does to a booking before anyone commits to it: its
   * total now against its total on `date` (a move), or on its own date with
   * the rate switched on or off (no `date`).
   */
  surchargePreview: adminProcedure
    .input(
      z.object({
        bookingId: z.number().int().positive(),
        date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        applySurcharge: z.boolean().optional(),
      })
    )
    .query(async ({ input }) => {
      const booking = await db.getBookingById(input.bookingId);
      if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found" });
      if (input.date) {
        const { change, available, applied } = await surchargeChangeForDate(booking, input.date, input.applySurcharge);
        return { change: priceChangeView(change), rate: available ? surchargeLabel(available, "en") : null, applied };
      }
      const available = await resolveSurcharge(booking.scheduledDate);
      const applied = input.applySurcharge ?? booking.surchargeMode !== "waived";
      const change = await changeSurcharge(booking, applied ? available : null, applied ? "auto" : "waived");
      return { change: priceChangeView(change), rate: available ? surchargeLabel(available, "en") : null, applied };
    }),

  /**
   * Takes the holiday rate off one booking, or puts it (back) on, with the new
   * total confirmed. Waived, the booking never picks one up again by itself.
   */
  setBookingSurcharge: adminProcedure
    .input(
      z.object({
        bookingId: z.number().int().positive(),
        apply: z.boolean(),
        confirmedTotalCents: z.number().int().positive().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const booking = await db.getBookingById(input.bookingId);
      if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found" });
      if (!REPRICEABLE_STATUSES.has(booking.status)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `This booking is ${booking.status.replace(/_/g, " ")} — its price can't change any more. Adjust the invoice instead.`,
        });
      }
      const next = input.apply ? await resolveSurcharge(booking.scheduledDate) : null;
      const change = await changeSurcharge(booking, next, input.apply ? "auto" : "waived");
      if (!change) return { success: true as const, change: null };
      if (changesPrice(change)) await assertNotInvoiced(booking);
      assertPriceConfirmed(change, input.confirmedTotalCents);
      await db.updateBooking(booking.id, change.patch);
      return { success: true as const, change: priceChangeView(change) };
    }),

  // ---------- Contact messages ----------
  messages: adminProcedure.query(() => db.listContactMessages()),
  updateMessageStatus: adminProcedure
    .input(z.object({ id: z.number().int(), status: z.enum(["new", "replied", "archived"]) }))
    .mutation(async ({ input }) => {
      await db.updateContactMessage(input.id, input.status);
      return { success: true } as const;
    }),

  // ---------- Employees ----------
  employees: adminProcedure.query(() => db.listEmployees()),
  createEmployee: adminProcedure
    .input(
      z.object({
        firstName: z.string().min(1).max(100),
        lastName: z.string().min(1).max(100),
        email: z.string().email().max(320).optional(),
        phone: z.string().max(40).optional(),
        role: z.string().max(100).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const id = await db.createEmployee(input);
      return { id };
    }),
  updateEmployee: adminProcedure
    .input(
      z.object({
        id: z.number().int(),
        firstName: z.string().min(1).max(100).optional(),
        lastName: z.string().min(1).max(100).optional(),
        email: z.string().email().max(320).optional(),
        phone: z.string().max(40).optional(),
        role: z.string().max(100).optional(),
        active: z.boolean().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { id, ...data } = input;
      await db.updateEmployee(id, data);
      return { success: true } as const;
    }),
  deleteEmployee: adminProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ input }) => {
    await db.deleteEmployee(input.id);
    return { success: true } as const;
  }),
  /** Auth users list for the staff-access linking UI. */
  listUsers: adminProcedure.query(() => db.listAllUsers()),
  /**
   * Generates (or regenerates) a secure staff-dashboard invite for an employee
   * and emails it to them when they have an email on file. Returns the invite URL.
   */
  sendStaffInvite: adminProcedure
    .input(z.object({ employeeId: z.number().int(), origin: z.string().url().max(500) }))
    .mutation(async ({ input }) => {
      const employee = (await db.listEmployees()).find((e) => e.id === input.employeeId);
      if (!employee) throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found" });
      if (employee.userId) throw new TRPCError({ code: "BAD_REQUEST", message: "This team member is already connected" });
      const token = randomBytes(24).toString("hex");
      await db.updateEmployee(input.employeeId, { inviteToken: token, inviteSentAt: new Date(), inviteAcceptedAt: null });
      const inviteUrl = `${new URL(input.origin).origin}/staff/join/${token}`;
      let emailed = false;
      if (employee.email) {
        const invite = buildStaffInviteEmail(employee.firstName, inviteUrl);
        emailed = await deliverEmail(employee.email, invite.subject, invite.body);
      }
      return { inviteUrl, emailed } as const;
    }),
  /** Revokes a pending staff invite so the link stops working. */
  revokeStaffInvite: adminProcedure
    .input(z.object({ employeeId: z.number().int() }))
    .mutation(async ({ input }) => {
      await db.updateEmployee(input.employeeId, { inviteToken: null, inviteSentAt: null });
      return { success: true } as const;
    }),
  /**
   * Grant dashboard access: links an employee record to a signed-in user account
   * and sets that user's access level ("staff" or "admin"), or revokes access
   * when unlinking. Safety guards prevent removing the last remaining admin
   * and prevent an admin from demoting their own account.
   */
  linkEmployeeUser: adminProcedure
    .input(
      z.object({
        employeeId: z.number().int(),
        userId: z.number().int().nullable(),
        accessLevel: z.enum(["staff", "admin"]).default("staff"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const existing = (await db.listEmployees()).find((e) => e.id === input.employeeId);
      if (!existing) throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found" });
      const allUsers = await db.listAllUsers();
      const adminCount = allUsers.filter((u) => u.role === "admin").length;

      /** Throws if demoting this user would leave the site without any admin, or demotes yourself. */
      const guardDemotion = (userId: number) => {
        const u = allUsers.find((x) => x.id === userId);
        if (!u || u.role !== "admin") return;
        if (u.id === ctx.user.id)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "You can't remove your own admin access. Ask another admin to change your role.",
          });
        if (adminCount <= 1)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This is the only admin account. Promote someone else to admin first.",
          });
      };

      // If unlinking or relinking, the previously linked user loses their elevated role.
      if (existing.userId && existing.userId !== input.userId) {
        const prev = allUsers.find((u) => u.id === existing.userId);
        if (prev && prev.role !== "user") {
          guardDemotion(prev.id);
          await db.setUserRole(prev.id, "user");
        }
      }
      // If keeping the same linked user but lowering admin → staff, apply the same guards.
      if (input.userId && existing.userId === input.userId && input.accessLevel === "staff") {
        guardDemotion(input.userId);
      }
      await db.updateEmployee(input.employeeId, { userId: input.userId });
      if (input.userId) {
        const target = allUsers.find((u) => u.id === input.userId);
        if (target && target.role !== input.accessLevel) await db.setUserRole(target.id, input.accessLevel);
      }
      return { success: true } as const;
    }),

  // ---------- Invoices ----------
  /**
   * Invoice list with the payment-link state resolved server-side (the secret
   * token is never exposed), plus the booking and customer each row's details
   * panel shows. A manual invoice has no booking behind it, so its `booking` is
   * null and the page says so instead of expanding to blanks.
   */
  invoices: adminProcedure.query(async () => {
    const rows = await db.listInvoices();
    const now = new Date();
    return rows.map(({ invoice: { payToken, ...invoice }, booking, customer }) => ({
      ...invoice,
      linkStatus: balanceLinkStatus({ status: invoice.status, payToken, linkExpiresAt: invoice.linkExpiresAt }, now),
      // The customer's name for this bill — what every email to them says —
      // so the owner and the customer are talking about the same thing.
      serviceReference: adminServiceReference(invoice, booking),
      paymentStatus: deriveInvoicePaymentStatus(invoice),
      // Server-side, so an invoice for an older customer isn't left as "#id" by
      // a client lookup against the customers list and its 200-row cap.
      customerName: customer ? `${customer.firstName} ${customer.lastName}`.trim() : null,
      booking,
      customer,
    }));
  }),

  // ---------- Email log ----------
  /**
   * Recent outbound email attempts, newest first.
   *
   * Production console logs are kept for about an hour; this reads the durable
   * table instead, so "did the customer get it?" stays answerable days later.
   */
  emailLog: adminProcedure
    .input(z.object({ limit: z.number().int().min(1).max(200).default(50) }).optional())
    .query(async ({ input }) => {
      return db.listEmailLog(input?.limit ?? 50);
    }),
  /**
   * Sends the weekly report immediately, rather than waiting for Monday.
   * Useful for seeing the current state on demand, and for confirming after a
   * deploy that the reporting path still works end to end.
   */
  sendWeeklyDigestNow: adminProcedure.mutation(async () => {
    const data = await sendWeeklyDigest();
    return {
      sent: true,
      emailsThisWeek: data.totalSent,
      failures: data.failures.length,
      upcomingNudges: data.nudges.length,
      problems: healthProblemCount(data.health),
    };
  }),
  /** Admin-only incident diagnostics. Never exposes a password or secret. */
  smtpDiagnostics: adminProcedure.query(async () => {
    const verify = await verifySmtpTransport();
    return { config: smtpDiagnostics(), verify };
  }),
  sendSmtpDiagnostic: adminProcedure
    .input(z.object({ to: z.string().email() }))
    .mutation(async ({ input }) => sendSmtpDiagnostic(input.to)),
  createInvoice: adminProcedure
    .input(
      z.object({
        customerId: z.number().int(),
        amount: z.number().min(1).multipleOf(0.01),
        dueDate: z.string().optional(),
        /**
         * What the customer will see the bill called — "Deep Cleaning —
         * September 28, 2026". Both optional; a bare invoice reads
         * "Cleaning services" with no date rather than a made-up one.
         */
        serviceType: z.enum(CLEANING_TYPES).optional(),
        serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        /**
         * Where the work was done, for a bill with no booking behind it.
         * Optional; the dialog prefills it from the customer's address on
         * file. Stored on the invoice and shown on its row, in the customer's
         * email and on the pay page. City and ZIP only ride with a street.
         */
        serviceAddress: z.string().trim().min(1).max(255).optional(),
        serviceCity: z.string().trim().min(1).max(100).optional(),
        serviceZip: z.string().trim().min(3).max(20).optional(),
        /**
         * Same itemization the approval flow takes, deliberately the same
         * shape: ids only for catalog add-ons (the server prices them from the
         * live catalog, so a stale client cannot dictate dollars), and named
         * one-off lines. Omitted means an un-itemized invoice, which is the
         * pre-existing behaviour and stays valid.
         */
        addonIds: z
          .array(z.string().trim().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$|^[A-Za-z][A-Za-z0-9]*$/))
          .max(20)
          .optional(),
        customItems: z
          .array(
            z.object({
              name: z
                .string()
                .trim()
                .min(1, "Every custom line item needs a name — that's the point.")
                .max(120),
              amount: z
                .number()
                .int("Whole dollars only")
                .min(CUSTOM_ITEM_MIN, "A line item must charge at least $1.")
                .max(CUSTOM_ITEM_MAX, `A single line item tops out at $${CUSTOM_ITEM_MAX.toLocaleString()}.`),
            })
          )
          .max(10)
          .optional(),
      })
        .refine(input => input.serviceAddress || (!input.serviceCity && !input.serviceZip), {
          message: "Enter the street for the service address, or leave the whole address blank.",
        })
    )
    .mutation(async ({ ctx, input }) => {
      // The whole lifecycle lives in balance.ts, shared with the approval
      // flow: itemization is resolved and snapshotted there, a pay token is
      // minted, the Stripe session is built by the same builder, and the same
      // branded email goes out on the same transport.
      const result = await issueManualInvoice({
        customerId: input.customerId,
        amount: input.amount,
        dueDate: input.dueDate,
        addonIds: input.addonIds,
        customItems: input.customItems,
        serviceType: input.serviceType,
        serviceDate: input.serviceDate,
        serviceAddress: input.serviceAddress,
        serviceCity: input.serviceCity,
        serviceZip: input.serviceZip,
        origin: originFromRequest(ctx.req),
      });
      switch (result.outcome) {
        case "customer_not_found":
          throw new TRPCError({ code: "NOT_FOUND", message: "That customer no longer exists." });
        case "customer_has_no_email":
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "This customer has no email address on file, so there is nowhere to send the payment link. Add one on their profile first.",
          });
        default:
          return {
            id: result.invoiceId,
            number: result.number,
            amount: result.amount,
            emailed: result.emailed,
            expiresOn: result.expiresOn,
            emailError: result.emailError,
          };
      }
    }),
  updateInvoiceStatus: adminProcedure
    .input(z.object({ id: z.number().int(), status: z.enum(["draft", "sent", "paid", "overdue", "void"]) }))
    .mutation(async ({ ctx, input }) => {
      if (input.status === "paid") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Use Record offline payment so the money, method, date, and recorder are included in revenue and reconciliation.",
        });
      }
      const invoice = await db.getInvoiceById(input.id);
      await db.updateInvoice(input.id, {
        status: input.status,
      });
      return { success: true } as const;
    }),
  /**
   * Sets what the customer sees this bill called — "Deep Cleaning — September
   * 28, 2026" — after the fact, from the customer popout on Admin → Invoices.
   * Either part may be cleared, which reads "Cleaning services" or no date
   * rather than a made-up value. A label, never money: the amount is
   * untouched, so a paid invoice can be relabelled too.
   */
  updateInvoiceReference: adminProcedure
    .input(
      z.object({
        id: z.number().int(),
        serviceType: z.enum(CLEANING_TYPES).nullable(),
        serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
      })
    )
    .mutation(async ({ input }) => {
      const invoice = await db.getInvoiceById(input.id);
      if (!invoice) throw new TRPCError({ code: "NOT_FOUND", message: "That invoice no longer exists." });
      await db.updateInvoice(input.id, { serviceType: input.serviceType, serviceDate: input.serviceDate });
      return { success: true } as const;
    }),
  recordOfflinePayment: adminProcedure
    .input(
      z.object({
        invoiceId: z.number().int(),
        amount: z.number().positive().multipleOf(0.01),
        method: z.enum(OFFLINE_PAYMENT_METHODS),
        tipAmount: z.number().min(0).multipleOf(0.01).default(0),
        note: z.string().trim().max(1000).optional(),
        receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        emailReceipt: z.boolean().default(true),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // How this money is booked: the balance of a captured deposit, or one
      // full payment when there never was one (Airbnb, cash, manual invoice).
      const invoiceRow = await db.getInvoiceById(input.invoiceId);
      const paidBooking = invoiceRow?.bookingId ? await db.getBookingById(invoiceRow.bookingId) : undefined;
      const result = await db.recordOfflineInvoicePayment({
        invoiceId: input.invoiceId,
        amountCents: dollarsToCents(input.amount),
        method: input.method,
        tipAmountCents: dollarsToCents(input.tipAmount),
        note: input.note,
        receivedOn: input.receivedOn,
        recordedByUserId: ctx.user.id,
        paymentKind: invoiceRow?.bookingId ? settlementKind(paidBooking) : "full",
      });

      switch (result.outcome) {
        case "not_found":
          throw new TRPCError({ code: "NOT_FOUND", message: "Invoice not found." });
        case "already_settled":
          throw new TRPCError({ code: "CONFLICT", message: `This invoice is already ${result.status}.` });
        case "amount_mismatch":
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Amount must equal the invoice balance of $${centsToDollars(result.expectedAmountCents).toFixed(2)}. Correct the invoice before recording a different amount.`,
          });
        case "tip_already_recorded":
          throw new TRPCError({
            code: "CONFLICT",
            message: "A tip is already recorded for this booking. Record the invoice payment with a $0 tip.",
          });
      }

      // Everything after the money — closing the open Checkout, the receipt,
      // the tip ask — is shared with the booking's Paid in Cash, so the two
      // ways of recording cash behave identically (cashPayment.ts).
      await finishOfflineSettlement({
        invoice: result.invoice,
        paidAt: result.paidAt,
        method: input.method,
        tipAmount: input.tipAmount,
        emailReceipt: input.emailReceipt,
        origin: originFromRequest(ctx.req),
      });

      return {
        success: true as const,
        paymentId: result.paymentId,
        tipPaymentId: result.tipPaymentId,
        bookingCompleted: result.bookingCompleted,
        receiptRequested: input.emailReceipt,
      };
    }),
  /**
   * Balance invoices waiting on review, with the booking/customer context the
   * approval dialog and the nav badge need.
   */
  awaitingApprovalInvoices: adminProcedure.query(async () => {
    const pending = await db.listInvoicesAwaitingApproval();
    const catalogEnabled = (await loadAddonCatalog(false)).enabled;
    return Promise.all(
      pending.map(async ({ payToken: _payToken, ...invoice }) => {
        const booking = invoice.bookingId ? await db.getBookingById(invoice.bookingId) : undefined;
        const customer = await db.getCustomerById(invoice.customerId);
        const bookedAddons = catalogEnabled && booking ? await db.listBookingAddonsByBooking(booking.id) : [];
        return {
          ...invoice,
          bookingReference: booking?.reference ?? null,
          serviceType: booking?.serviceType ?? null,
          serviceDate: booking?.scheduledDate ?? null,
          // What the customer asked for, in front of whoever approves the bill.
          bookingNotes: booking?.notes ?? null,
          bookingTotal: booking ? exactDollars(booking.totalAmountCents, booking.totalAmount) : null,
          // Only a captured deposit is credited against the balance.
          depositCredited: booking?.stripePaymentIntentId ? exactDollars(booking.depositAmountCents, booking.depositAmount) : 0,
          customerName: customer ? `${customer.firstName} ${customer.lastName}` : null,
          customerEmail: customer?.email ?? null,
          bookedAddons: bookedAddons.map(item => ({
            key: item.addonKey,
            nameEn: item.nameEn,
            nameEs: item.nameEs,
            amountCents: item.bookedPriceCents,
            priceMode: item.priceMode,
          })),
        };
      })
    );
  }),
  /**
   * Approves a pending balance and bills the customer. Admin-only (staff may
   * complete jobs but never approve), and the amount is re-derived server-side
   * from this input rather than trusted from the invoice the client rendered.
   */
  approveBalanceInvoice: adminProcedure
    .input(
      z.object({
        invoiceId: z.number().int(),
        /** Optional corrected total; omitted means bill the computed balance. */
        adjustedAmount: z.number().min(0).max(100000).multipleOf(0.01).optional(),
        /** Catalog add-ons picked on-site — ids only; the server prices them. */
        addonIds: z
          .array(z.string().trim().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$|^[A-Za-z][A-Za-z0-9]*$/))
          .max(20)
          .optional(),
        /**
         * One-off charges. The name is REQUIRED non-empty: an unlabeled
         * amount is the mystery total this feature exists to kill.
         */
        customItems: z
          .array(
            z.object({
              name: z
                .string()
                .trim()
                .min(1, "Every custom line item needs a name — that's the point.")
                .max(120),
              amount: z
                .number()
                .int("Whole dollars only")
                .min(CUSTOM_ITEM_MIN, "A line item must charge at least $1.")
                .max(CUSTOM_ITEM_MAX, `A single line item tops out at $${CUSTOM_ITEM_MAX.toLocaleString()}.`),
            })
          )
          .max(10)
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await approveBalanceInvoice({
        invoiceId: input.invoiceId,
        adjustedAmount: input.adjustedAmount,
        addonIds: input.addonIds,
        customItems: input.customItems,
        approvedByUserId: ctx.user.id,
        origin: originFromRequest(ctx.req),
      });
      switch (result.outcome) {
        case "approved":
          return { sent: true as const, amount: result.amount, emailed: result.emailed, expiresOn: result.expiresOn };
        case "settled_without_link":
          return { sent: false as const, amount: 0, emailed: false, expiresOn: null };
        case "not_awaiting_approval":
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `This invoice is no longer awaiting approval (it is ${result.status.replace(/_/g, " ")}).`,
          });
        case "not_a_balance_invoice":
          throw new TRPCError({ code: "BAD_REQUEST", message: "This invoice has no balance to approve." });
        case "booking_not_found":
        case "customer_not_found":
          throw new TRPCError({ code: "NOT_FOUND", message: "The booking for this invoice is no longer available." });
        default:
          throw new TRPCError({ code: "NOT_FOUND", message: "Invoice not found" });
      }
    }),
  /**
   * Re-sends a balance payment link (expired, or just never acted on),
   * reopening the 7-day window from now.
   */
  resendBalanceLink: adminProcedure
    .input(z.object({ invoiceId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const result = await resendBalanceLink(input.invoiceId, originFromRequest(ctx.req));
      switch (result.outcome) {
        case "resent":
          return { emailed: result.emailed, expiresOn: result.expiresOn, emailError: result.emailError } as const;
        case "already_paid":
          throw new TRPCError({ code: "BAD_REQUEST", message: "This invoice is already paid." });
        case "voided":
          throw new TRPCError({ code: "BAD_REQUEST", message: "This invoice was voided." });
        case "awaiting_approval":
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Approve this balance first — nothing has been sent to the customer yet.",
          });
        case "not_a_balance_invoice":
          throw new TRPCError({ code: "BAD_REQUEST", message: "This invoice has no payment link to resend." });
        case "customer_not_found":
        case "booking_not_found":
          throw new TRPCError({ code: "NOT_FOUND", message: "The booking for this invoice is no longer available." });
        default:
          throw new TRPCError({ code: "NOT_FOUND", message: "Invoice not found" });
      }
    }),

  // ---------- Payments ----------
  payments: adminProcedure.query(() => db.listPayments()),

  // ---------- Reviews ----------
  reviews: adminProcedure.query(() => db.listReviews()),
  updateReview: adminProcedure
    .input(z.object({ id: z.number().int(), approved: z.boolean() }))
    .mutation(async ({ input }) => {
      await db.updateReview(input.id, { approved: input.approved });
      return { success: true } as const;
    }),
  deleteReview: adminProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ input }) => {
    await db.deleteReview(input.id);
    return { success: true } as const;
  }),

  // ---------- Gallery ----------
  gallery: adminProcedure.query(() => db.listGalleryItems()),
  createGalleryItem: adminProcedure
    .input(
      z.object({
        // Accepts absolute URLs and relative storage paths (e.g. /manus-storage/...)
        url: z
          .string()
          .min(1)
          .max(500)
          .refine((v) => /^https?:\/\//i.test(v) || v.startsWith("/"), "Must be a URL or a storage path"),
        altEn: z.string().max(255).optional(),
        altEs: z.string().max(255).optional(),
        category: z.enum(["residential", "commercial", "airbnb", "deep"]),
        sortOrder: z.number().int().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const id = await db.createGalleryItem(input);
      return { id };
    }),
  updateGalleryItem: adminProcedure
    .input(
      z.object({
        id: z.number().int(),
        altEn: z.string().max(255).optional(),
        altEs: z.string().max(255).optional(),
        category: z.enum(["residential", "commercial", "airbnb", "deep"]).optional(),
        sortOrder: z.number().int().optional(),
        visible: z.boolean().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { id, ...data } = input;
      await db.updateGalleryItem(id, data);
      return { success: true } as const;
    }),
  deleteGalleryItem: adminProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ input }) => {
    await db.deleteGalleryItem(input.id);
    return { success: true } as const;
  }),

  // ---------- Coupons ----------
  coupons: adminProcedure.query(() => db.listCoupons()),
  createCoupon: adminProcedure
    .input(
      z.object({
        code: z.string().min(2).max(40),
        description: z.string().max(255).optional(),
        percentOff: z.number().int().min(1).max(100).optional(),
        amountOff: z.number().int().min(1).optional(),
        maxRedemptions: z.number().int().min(1).optional(),
        expiresAt: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const id = await db.createCoupon({ ...input, code: input.code.trim().toUpperCase() });
      return { id };
    }),
  updateCoupon: adminProcedure
    .input(z.object({ id: z.number().int(), active: z.boolean() }))
    .mutation(async ({ input }) => {
      await db.updateCoupon(input.id, { active: input.active });
      return { success: true } as const;
    }),
  deleteCoupon: adminProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ input }) => {
    await db.deleteCoupon(input.id);
    return { success: true } as const;
  }),

  // ---------- Settings ----------
  settings: adminProcedure.query(() => db.listSettings()),
  saveSetting: adminProcedure
    .input(z.object({ key: z.string().min(1).max(100), value: z.string().max(10000) }))
    .mutation(async ({ input }) => {
      // Pricing has structural rules the quote engine depends on. Validate here
      // too so the generic settings endpoint can't be used to store a config
      // that would silently fall back to defaults on read.
      if (input.key === PRICING_SETTING_KEY) {
        assertValidPricingConfig(input.value);
      }
      if (input.key === LEAD_TIME_SETTING_KEY) {
        assertValidLeadTimeHours(input.value);
      }
      if (input.key === DURATION_SETTING_KEY) {
        assertValidDurationConfig(input.value);
      }
      if (input.key === ADMIN_HOLD_SETTING_KEY) {
        assertValidAdminHoldHours(input.value);
      }
      // The review link goes into every review request as the one button that
      // matters; a typo here would send every customer somewhere broken.
      if (input.key === REVIEW_URL_SETTING_KEY) {
        const problem = reviewUrlProblem(input.value);
        if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
      }
      if (input.key === SURCHARGE_SETTING_KEY) {
        assertValidSurgePricing(input.value);
      }
      await db.setSetting(input.key, input.value);
      return { success: true } as const;
    }),
  /**
   * Saves the pricing configuration (tier ladders, extras, discounts, deposit).
   * Server-authoritative: the tier rules are re-checked here, never trusted
   * from the client, and an invalid ladder is rejected with the exact problems.
   */
  savePricingConfig: adminProcedure
    .input(z.object({ config: z.string().min(2).max(10000) }))
    .mutation(async ({ input }) => {
      const config = assertValidPricingConfig(input.config);
      // Re-serialize from the validated result so only clean, normalized JSON
      // ever reaches the database.
      await db.setSetting(PRICING_SETTING_KEY, serializePricingConfig(config));
      return { success: true } as const;
    }),
  /**
   * Saves the job-duration ladders that decide how much of the calendar each
   * booking blocks. Server-authoritative in the same way as pricing: the ladder
   * rules are re-checked here and an invalid one is rejected with the exact
   * problems, never silently ignored.
   *
   * Its own setting key rather than a section of pricing_config, so a pricing
   * save from a stale editor cannot revert a duration change (and vice versa).
   */
  saveDurationConfig: adminProcedure
    .input(z.object({ config: z.string().min(2).max(10000) }))
    .mutation(async ({ input }) => {
      const config = assertValidDurationConfig(input.config);
      await db.setSetting(DURATION_SETTING_KEY, serializeDurationConfig(config));
      return { success: true } as const;
    }),
  /** Live job-duration ladders for the admin editor. */
  durationConfig: adminProcedure.query(() => loadDurationConfig()),

  // ---------- Blog ----------
  blogPosts: adminProcedure.query(() => db.listBlogPosts()),
  /** Uploads a blog cover image (base64) to S3 storage and returns its public URL. */
  uploadBlogCover: adminProcedure
    .input(
      z.object({
        fileName: z.string().min(1).max(200),
        mimeType: z
          .string()
          .regex(/^image\/(png|jpe?g|webp|gif|avif)$/i, "Only PNG, JPEG, WebP, GIF, or AVIF images are allowed"),
        // ~5MB binary ≈ 6.8M base64 chars
        dataBase64: z.string().min(1).max(7_000_000),
      })
    )
    .mutation(async ({ input }) => {
      const buf = Buffer.from(input.dataBase64, "base64");
      if (buf.length === 0) throw new TRPCError({ code: "BAD_REQUEST", message: "Empty file" });
      if (buf.length > 5 * 1024 * 1024)
        throw new TRPCError({ code: "BAD_REQUEST", message: "Image must be 5MB or smaller" });
      // Sanitize the file name; storagePut appends a unique hash suffix itself.
      const safeName =
        input.fileName
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, "-")
          .replace(/^[-.]+|[-.]+$/g, "")
          .slice(-80) || "cover.jpg";
      const { url } = await storagePut(`blog-covers/${safeName}`, buf, input.mimeType);
      return { url } as const;
    }),
  /** Uploads a gallery image (base64) to S3 storage and returns its public URL. */
  uploadGalleryImage: adminProcedure
    .input(
      z.object({
        fileName: z.string().min(1).max(200),
        mimeType: z
          .string()
          .regex(/^image\/(png|jpe?g|webp|gif|avif)$/i, "Only PNG, JPEG, WebP, GIF, or AVIF images are allowed"),
        // ~5MB binary ≈ 6.8M base64 chars
        dataBase64: z.string().min(1).max(7_000_000),
      })
    )
    .mutation(async ({ input }) => {
      const buf = Buffer.from(input.dataBase64, "base64");
      if (buf.length === 0) throw new TRPCError({ code: "BAD_REQUEST", message: "Empty file" });
      if (buf.length > 5 * 1024 * 1024)
        throw new TRPCError({ code: "BAD_REQUEST", message: "Image must be 5MB or smaller" });
      // Sanitize the file name; storagePut appends a unique hash suffix itself.
      const safeName =
        input.fileName
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, "-")
          .replace(/^[-.]+|[-.]+$/g, "")
          .slice(-80) || "photo.jpg";
      const { url } = await storagePut(`gallery/${safeName}`, buf, input.mimeType);
      return { url } as const;
    }),
  createBlogPost: adminProcedure
    .input(
      z.object({
        slug: z
          .string()
          .min(3)
          .max(160)
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must be lowercase letters, numbers, and hyphens"),
        titleEn: z.string().min(1).max(255),
        titleEs: z.string().min(1).max(255),
        excerptEn: z.string().max(2000).optional(),
        excerptEs: z.string().max(2000).optional(),
        bodyEn: z.string().min(1).max(60000),
        bodyEs: z.string().min(1).max(60000),
        coverImage: z.string().max(500).optional(),
        readTime: z.number().int().min(1).max(60).default(5),
        published: z.boolean().default(false),
        publishedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const existing = await db.getBlogPostBySlug(input.slug);
      if (existing) throw new TRPCError({ code: "BAD_REQUEST", message: "A post with this slug already exists" });
      const id = await db.createBlogPost({
        ...input,
        publishedAt: input.publishedAt ?? new Date().toISOString().slice(0, 10),
      });
      return { id };
    }),
  updateBlogPost: adminProcedure
    .input(
      z.object({
        id: z.number().int(),
        slug: z
          .string()
          .min(3)
          .max(160)
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
          .optional(),
        titleEn: z.string().min(1).max(255).optional(),
        titleEs: z.string().min(1).max(255).optional(),
        excerptEn: z.string().max(2000).optional(),
        excerptEs: z.string().max(2000).optional(),
        bodyEn: z.string().min(1).max(60000).optional(),
        bodyEs: z.string().min(1).max(60000).optional(),
        coverImage: z.string().max(500).optional(),
        readTime: z.number().int().min(1).max(60).optional(),
        published: z.boolean().optional(),
        publishedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { id, ...data } = input;
      if (data.slug) {
        const existing = await db.getBlogPostBySlug(data.slug);
        if (existing && existing.id !== id) throw new TRPCError({ code: "BAD_REQUEST", message: "A post with this slug already exists" });
      }
      await db.updateBlogPost(id, data);
      return { success: true } as const;
    }),
  deleteBlogPost: adminProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ input }) => {
    await db.deleteBlogPost(input.id);
    return { success: true } as const;
  }),
});

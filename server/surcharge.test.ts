/**
 * Holiday / surge pricing.
 *
 * What this file pins: the surcharge follows the day of the CLEANING, the
 * highest overlapping percent wins, it lands on the base and never on add-ons,
 * the deposit follows the surcharged total — and no booking that already
 * exists is repriced unless an admin confirmed the exact new total.
 *
 * The routers are the real ones. Only the database is a stand-in: one settings
 * map and one booking row, so a step sees what the step before it wrote.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Booking } from "../drizzle/schema";

const store = vi.hoisted(() => ({
  settings: new Map<string, string>(),
  row: null as Record<string, unknown> | null,
  coupons: [] as Record<string, unknown>[],
  grandfathered: [] as Record<string, unknown>[],
  request: null as Record<string, unknown> | null,
  invoice: undefined as unknown,
}));
const mockUpdateBooking = vi.hoisted(() => vi.fn());
const mockMove = vi.hoisted(() => vi.fn());
const mockStripe = vi.hoisted(() => vi.fn());

vi.mock("./db", async () => {
  const actual = await vi.importActual<typeof import("./db")>("./db");
  const customer = { id: 7, firstName: "Ana", lastName: "Lopez", email: "ana@example.com", phone: "2105550000" };
  const save = (patch: Record<string, unknown>) => {
    store.row = { ...store.row, ...actual.normalizeBookingMoney(patch) };
  };
  const create = async (data: Record<string, unknown>) => {
    store.row = {
      ...blankRow(),
      ...actual.normalizeBookingMoney(data),
      id: 41,
    };
    return 41;
  };
  const blankRow = () => ({
    status: "pending_deposit",
    scheduledDate: null,
    scheduledTime: null,
    couponCode: null,
    discountApplied: 0,
    discountAppliedCents: 0,
    stripePaymentIntentId: null,
    stripeSessionId: null,
    paymentPreference: null,
    customPriceCents: null,
    grandfatheredBaseCents: null,
    baseAmountCents: null,
    addonsAmountCents: null,
    surchargePercent: null,
    surchargeAmountCents: null,
    surchargeMode: null,
    employeeId: null,
    createdAt: new Date(),
  });
  return {
    normalizeBookingMoney: actual.normalizeBookingMoney,
    stripPayToken: actual.stripPayToken,
    getSetting: async (key: string) => store.settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void store.settings.set(key, value),
    getOccupiedBookings: async () => [],
    createBooking: create,
    createBookingWithAddons: create,
    updateBooking: async (id: number, patch: Record<string, unknown>) => {
      mockUpdateBooking(id, patch);
      save(patch);
    },
    getBookingById: async () => (store.row ? { ...store.row } : undefined),
    getBookingByPayToken: async () => (store.row ? { ...store.row } : undefined),
    getBookingByReference: async () => (store.row ? { ...store.row } : undefined),
    listBookingAddonsByBooking: async () => [],
    getBalanceInvoiceForBooking: async () => store.invoice,
    getCouponByCode: async (code: string) => store.coupons.find(coupon => coupon.code === code),
    listGrandfatheredCustomers: async () => store.grandfathered,
    findOrCreateCustomer: async () => 7,
    getCustomerById: async () => customer,
    getEmployeeById: async () => undefined,
    expireStaleBookingsForSlot: async () => 0,
    listElapsedDepositBookings: async () => [],
    expireElapsedDepositBooking: async () => false,
    isSlotTakenError: () => false,
    getBookingRescheduleRequest: async () => store.request,
    updateBookingRescheduleRequest: async (_id: number, patch: Record<string, unknown>) => {
      store.request = { ...store.request, ...patch };
    },
    createBookingScheduleEvent: async () => 1,
    setBookingRescheduleToken: async () => undefined,
    moveBookingSchedule: async (input: {
      toDate: string;
      toTime: string | null;
      pricing?: { patch: Record<string, unknown> } | null;
    }) => {
      mockMove(input);
      const before = { ...store.row };
      save({ scheduledDate: input.toDate, scheduledTime: input.toTime, ...(input.pricing?.patch ?? {}) });
      return { outcome: "moved", before, after: { ...store.row } };
    },
  };
});
vi.mock("./property", () => ({
  lookupPropertySqft: async () => ({ verified: false, addressVerified: false }),
}));
vi.mock("./stripe", () => ({
  getStripe: () => ({ checkout: { sessions: { create: (...a: unknown[]) => mockStripe(...a) } } }),
}));
vi.mock("./rescheduleAccess", () => ({
  mintBookingRescheduleUrl: async () => ({ token: "t", url: "https://grapeclean.example/r/t" }),
  getBookingRescheduleAccess: async () => ({ booking: { ...store.row }, customer: { firstName: "Ana", lastName: "Lopez" } }),
}));
const mockSendMail = vi.hoisted(() => vi.fn());
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: mockSendMail }) } }));

import { calculateCatalogQuote, calculateQuote, DEFAULT_PRICING } from "@shared/pricing";
import { depositCents } from "@shared/money";
import {
  parseSurchargeRules,
  publicSurchargeWindows,
  surchargeForDate,
  surchargeLabel,
  surchargeRuleState,
  SURCHARGE_SETTING_KEY,
  validateSurchargeRules,
  type SurchargeRule,
} from "@shared/surcharge";
import { _resetRateLimits } from "./antiSpam";
import { buildBalanceDueEmail, buildCustomerConfirmation, buildPaymentReceiptEmail } from "./emails";
import { toBalanceEmailData } from "./balance";
import { adminRouter } from "./routers/admin";
import { bookingRouter } from "./routers/booking";
import { depositLinkRouter } from "./routers/depositLink";
import { rescheduleRouter } from "./routers/reschedule";
import { moveConfirmedBooking } from "./rescheduling";
import { changeSurcharge } from "./surcharge";

/** The rules exactly as migration 0037 seeds them, read out of its SQL. */
const SEEDED = (() => {
  const sql = readFileSync(new URL("../drizzle/0037_holiday_surcharge.sql", import.meta.url), "utf8");
  return /VALUES \('surge_pricing', '(.*)'\);/.exec(sql)![1]!.replace(/''/g, "'");
})();
const RULES = parseSurchargeRules(SEEDED);
const BOOKED_ON = "2026-12-20";
const PLAIN_DAY = "2026-12-22";
const CHRISTMAS = "2026-12-25";
const HOLIDAY = "2026-12-28";

const req = { protocol: "https", headers: { origin: "https://grapeclean.example" } };
const admin = () => adminRouter.createCaller({ user: { id: 1, role: "admin", name: "Owner" }, req } as never);
const visitor = { user: null, req, res: {} } as never;

const quote = { type: "residential" as const, bedrooms: 2, bathrooms: 1, sqft: 1200, frequency: "onetime" as const };
const plain = (extras: string[] = []) => calculateQuote({ ...quote, extras: extras as never }, DEFAULT_PRICING);
const cents = (dollars: number) => Math.round(dollars * 100);

const book = (date: string, extras: string[] = []) =>
  bookingRouter.createCaller(visitor).create({
    quote: { ...quote, extras },
    date,
    time: "10:00",
    firstName: "Ana",
    lastName: "Lopez",
    email: "ana@example.com",
    phone: "2105550000",
    address: "1 Main St",
    city: "San Antonio",
    zip: "78201",
    locale: "en",
  } as never);

/** A confirmed booking as it stood before this feature shipped: no snapshot at all. */
const existing = (over: Record<string, unknown> = {}) => {
  const base = cents(plain().total);
  store.row = {
    id: 41,
    reference: "GFC-OLD1",
    customerId: 7,
    employeeId: null,
    kind: "self_serve",
    status: "confirmed",
    serviceType: "residential",
    frequency: "onetime",
    bedrooms: 2,
    bathrooms: 1,
    sqft: 1200,
    extras: "[]",
    scheduledDate: PLAIN_DAY,
    scheduledTime: "10:00",
    totalAmount: Math.round(base / 100),
    totalAmountCents: base,
    depositAmount: 25,
    depositAmountCents: 2500,
    baseAmountCents: base,
    addonsAmountCents: 0,
    discountApplied: 0,
    discountAppliedCents: 0,
    couponCode: null,
    stripePaymentIntentId: "pi_1",
    stripeSessionId: "cs_1",
    paymentPreference: null,
    customPriceCents: null,
    grandfatheredBaseCents: null,
    surchargePercent: null,
    surchargeAmountCents: null,
    surchargeName: null,
    surchargeLabelEn: null,
    surchargeLabelEs: null,
    surchargeMode: null,
    locale: "en",
    createdAt: new Date(),
    ...over,
  };
  return base;
};
const row = () => store.row as unknown as Booking;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${BOOKED_ON}T18:00:00Z`) });
  vi.clearAllMocks();
  _resetRateLimits();
  vi.stubEnv("PUBLIC_BASE_URL", "");
  store.settings = new Map([[SURCHARGE_SETTING_KEY, SEEDED]]);
  store.row = null;
  store.coupons = [];
  store.grandfathered = [];
  store.request = null;
  store.invoice = undefined;
  mockStripe.mockResolvedValue({ id: "cs_1", url: "https://stripe.test/pay" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the seeded ranges", () => {
  it("put +20% on the season and +50% on the four days inside it", () => {
    const percentOn = (date: string) => surchargeForDate(RULES, date, BOOKED_ON)?.percent ?? 0;
    expect(percentOn("2026-12-23")).toBe(0);
    for (const day of ["2026-12-24", "2026-12-25", "2026-12-31", "2027-01-01"]) expect(percentOn(day)).toBe(50);
    for (const day of ["2026-12-26", "2026-12-30", "2027-01-02", "2027-01-05"]) expect(percentOn(day)).toBe(20);
    expect(percentOn("2027-01-06")).toBe(0);
  });

  it("read in both languages", () => {
    const holiday = surchargeForDate(RULES, HOLIDAY, BOOKED_ON)!;
    expect(surchargeLabel(holiday, "en")).toBe("Holiday rate (+20%)");
    expect(surchargeLabel(holiday, "es")).toBe("Tarifa de temporada navideña (+20%)");
  });
});

describe("overlaps and expiry", () => {
  const rule = (id: string, percent: number, start: string, end: string, enabled = true): SurchargeRule => ({
    id, name: id, percent, labelEn: id, labelEs: id, enabled, spans: [{ start, end }],
  });

  it("uses the highest percent, whichever order they are listed in, and never adds them up", () => {
    const low = rule("low", 20, "2026-12-01", "2026-12-31");
    const high = rule("high", 50, "2026-12-24", "2026-12-25");
    expect(surchargeForDate([low, high], CHRISTMAS, BOOKED_ON)?.percent).toBe(50);
    expect(surchargeForDate([high, low], CHRISTMAS, BOOKED_ON)?.percent).toBe(50);
  });

  it("goes inactive by itself the day after the end date", () => {
    const [holiday] = RULES;
    expect(surchargeRuleState(holiday!, "2026-12-20")).toBe("upcoming");
    expect(surchargeRuleState(holiday!, "2027-01-05")).toBe("active");
    expect(surchargeRuleState(holiday!, "2027-01-06")).toBe("ended");
    expect(surchargeForDate(RULES, "2027-01-05", "2027-01-06")).toBeNull();
    expect(publicSurchargeWindows(RULES, "2027-01-06").windows).toEqual([]);
  });

  it("leaves the public pages once ended", async () => {
    const api = bookingRouter.createCaller(visitor);
    expect(await api.surchargeRules()).toHaveLength(2);
    vi.setSystemTime(new Date("2027-01-06T18:00:00Z"));
    expect(await api.surchargeRules()).toEqual([]);
  });

  it("ignores a range switched off", () => {
    expect(surchargeForDate([rule("off", 90, "2026-12-01", "2026-12-31", false)], CHRISTMAS, BOOKED_ON)).toBeNull();
  });

  it("announces one merged window on the pricing page", () => {
    expect(publicSurchargeWindows(RULES, BOOKED_ON).windows).toEqual([{ start: "2026-12-24", end: "2027-01-05" }]);
  });

  it("treats a broken setting as no surcharge", () => {
    expect(parseSurchargeRules("{nope")).toEqual([]);
    expect(parseSurchargeRules(null)).toEqual([]);
  });
});

describe("the price engine", () => {
  it("adds the percentage to the base and leaves add-ons alone", () => {
    const before = plain(["oven", "windows"]);
    const after = calculateQuote({ ...quote, extras: ["oven", "windows"] }, DEFAULT_PRICING, null, { percent: 50 });
    expect(after.base).toBe(before.base);
    expect(after.extrasTotal).toBe(before.extrasTotal);
    expect(cents(after.surcharge)).toBe(Math.round(cents(before.base) * 0.5));
    expect(cents(after.total)).toBe(cents(before.total) + cents(after.surcharge));
  });

  it("does the same on the catalog path", () => {
    const priced = calculateCatalogQuote(quote, 4500, DEFAULT_PRICING, null, { percent: 20 });
    expect(priced.extrasTotalCents).toBe(4500);
    expect(priced.surchargeCents).toBe(Math.round(priced.baseCents * 0.2));
    expect(priced.totalCents).toBe(priced.baseCents + priced.surchargeCents + 4500);
  });

  it("takes the recurring discount after the surcharge", () => {
    const rate = DEFAULT_PRICING.frequencyDiscounts.weekly;
    const priced = calculateCatalogQuote({ ...quote, frequency: "weekly" }, 0, DEFAULT_PRICING, null, { percent: 50 });
    const surcharged = priced.baseCents + priced.surchargeCents;
    expect(rate).toBeGreaterThan(0);
    expect(priced.totalCents).toBe(surcharged - Math.round(surcharged * rate));
  });

  it("applies on top of a locked base", () => {
    const priced = calculateQuote({ ...quote, extras: [] }, DEFAULT_PRICING, { basePriceCents: 10000 }, { percent: 50 });
    expect(priced).toMatchObject({ base: 100, surcharge: 50, total: 150, grandfathered: true });
  });

  it("changes nothing without a surcharge", () => {
    expect(plain().surcharge).toBe(0);
    expect(calculateQuote({ ...quote, extras: [] }, DEFAULT_PRICING, null, null)).toEqual(plain());
  });
});

describe("booking online", () => {
  it("goes by the date of the cleaning, not the date of booking", async () => {
    // Booked before the season for Christmas Day: surcharged.
    await book(CHRISTMAS);
    expect(row().surchargePercent).toBe(50);
    // Booked on Christmas Day for after the season: not.
    vi.setSystemTime(new Date("2026-12-25T18:00:00Z"));
    await book("2027-01-06");
    expect(row().surchargePercent).toBeNull();
    expect(row().totalAmountCents).toBe(cents(plain().total));
  });

  it("quotes what it will charge", async () => {
    const api = bookingRouter.createCaller(visitor);
    const quoted = await api.calculate({ ...quote, extras: [], date: CHRISTMAS });
    await book(CHRISTMAS);
    expect(row().totalAmountCents).toBe(cents(quoted.total));
    expect((await api.calculate({ ...quote, extras: [] })).surcharge).toBe(0);
  });

  it("snapshots the surcharge and takes the deposit from the surcharged total", async () => {
    await book(CHRISTMAS, ["oven"]);
    const base = cents(plain().base);
    const total = cents(plain(["oven"]).total) + Math.round(base * 0.5);
    expect(row()).toMatchObject({
      surchargePercent: 50,
      surchargeAmountCents: Math.round(base * 0.5),
      surchargeLabelEn: "Christmas & New Year's rate",
      surchargeMode: "auto",
      baseAmountCents: base,
      totalAmountCents: total,
      depositAmountCents: depositCents(total, DEFAULT_PRICING.depositRate),
    });
    const charged = mockStripe.mock.calls[0]![0] as { line_items: { price_data: { unit_amount: number } }[] };
    expect(charged.line_items[0]!.price_data.unit_amount).toBe(row().depositAmountCents);
  });

  it("surcharges a grandfathered customer's locked base", async () => {
    store.grandfathered = [
      {
        id: 7, firstName: "Ana", lastName: "Lopez", email: "ana@example.com", phone: "2105550000",
        grandfatheredBaseCents: 10000, grandfatheredPriceCents: 10000, grandfatheredServiceType: "residential",
      },
    ];
    await book(HOLIDAY);
    expect(row().grandfatheredBaseCents).toBe(10000);
    expect(row()).toMatchObject({ surchargeAmountCents: 2000, totalAmountCents: 12000 });
  });
});

describe("admin New booking and the deposit link", () => {
  const lead = {
    serviceType: "residential" as const, bedrooms: 2, bathrooms: 1, sqft: 1200, firstName: "Ana",
    phone: "2105550000", address: "1 Main St", city: "San Antonio", zip: "78201", sendEmail: false,
  };
  const link = () => depositLinkRouter.createCaller(visitor);
  const TOKEN = "a".repeat(48);

  it("applies it by default, on a custom price too, and leaves it off when unchecked", async () => {
    const customPrice = { amount: 200, reason: "Agreed on the phone" };
    const on = await admin().createBooking({ ...lead, date: CHRISTMAS, time: "10:00", customPrice });
    expect(on).toMatchObject({ basePrice: 300, surcharge: { label: "Christmas & New Year's rate (+50%)", amount: 100 } });
    expect(row().surchargeMode).toBe("auto");
    const off = await admin().createBooking({ ...lead, date: CHRISTMAS, time: "10:00", customPrice, applySurcharge: false });
    expect(off).toMatchObject({ basePrice: 200, surcharge: null });
    expect(row()).toMatchObject({ surchargeMode: "waived", surchargePercent: null, totalAmountCents: 20000 });
  });

  it("adds it when the customer picks the date, drops it when they pick another", async () => {
    await admin().createBooking(lead);
    const base = cents(plain().total);
    expect(row().totalAmountCents).toBe(base);
    await link().claimSlot({ token: TOKEN, date: CHRISTMAS, time: "10:00" });
    expect(row()).toMatchObject({ surchargePercent: 50, totalAmountCents: base + Math.round(base * 0.5) });
    const page = await link().get({ token: TOKEN });
    expect(page.booking).toMatchObject({ surcharge: { percent: 50 }, total: row().totalAmountCents! / 100 });
    await link().claimSlot({ token: TOKEN, date: PLAIN_DAY, time: "10:00" });
    expect(row()).toMatchObject({ surchargePercent: null, totalAmountCents: base });
  });

  it("never adds one to a booking it was waived on", async () => {
    await admin().createBooking({ ...lead, applySurcharge: false });
    await link().claimSlot({ token: TOKEN, date: CHRISTMAS, time: "10:00" });
    expect(row()).toMatchObject({ surchargePercent: null, totalAmountCents: cents(plain().total) });
  });

  it("keeps the price of a link sent before this shipped, whatever date they pick", async () => {
    const base = existing({ status: "pending_deposit", kind: "admin", payToken: TOKEN, stripePaymentIntentId: null,
      stripeSessionId: null, scheduledDate: null, scheduledTime: null, holdMinutes: 1440,
      payTokenExpiresAt: new Date(Date.now() + 20 * 3_600_000) });
    await link().claimSlot({ token: TOKEN, date: CHRISTMAS, time: "10:00" });
    await link().createSession({ token: TOKEN, extras: [] });
    expect(row()).toMatchObject({ surchargePercent: null, totalAmountCents: base });
  });
});

describe("bookings that already exist", () => {
  it("keep their snapshot when the range is edited or deleted", async () => {
    await book(CHRISTMAS);
    const before = { ...row() };
    await admin().saveSurgePricing({ rules: JSON.stringify([{ ...RULES[0]!, percent: 90 }]) });
    expect(row()).toEqual(before);
    await admin().saveSurgePricing({ rules: "[]" });
    expect(row()).toEqual(before);
  });

  it("keep their price on a surge date when only the time changes", async () => {
    const base = existing({ scheduledDate: CHRISTMAS });
    await admin().rescheduleBooking({ id: 41, date: CHRISTMAS, time: "13:00" });
    expect(row()).toMatchObject({ totalAmountCents: base, depositAmountCents: 2500, surchargePercent: null });
    expect(mockMove.mock.calls[0]![0].pricing).toBeUndefined();
  });

  it("move between ordinary dates without a word about price", async () => {
    const base = existing();
    await admin().rescheduleBooking({ id: 41, date: "2026-12-23", time: "10:00" });
    expect(row().totalAmountCents).toBe(base);
  });
});

describe("rescheduling into and out of a range", () => {
  it("shows old against new, refuses without the confirmation, then applies it", async () => {
    const base = existing();
    const { change, rate } = await admin().surchargePreview({ bookingId: 41, date: CHRISTMAS });
    expect(rate).toBe("Christmas & New Year's rate (+50%)");
    expect(change).toMatchObject({ from: base / 100, toTotalCents: base + Math.round(base * 0.5) });

    const move = { id: 41, date: CHRISTMAS, time: "10:00" };
    await expect(admin().rescheduleBooking(move)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(admin().rescheduleBooking({ ...move, confirmedTotalCents: base })).rejects.toThrow(/new total/);
    expect(mockMove).not.toHaveBeenCalled();
    expect(row().totalAmountCents).toBe(base);

    await admin().rescheduleBooking({ ...move, confirmedTotalCents: change!.toTotalCents });
    expect(row()).toMatchObject({
      scheduledDate: CHRISTMAS,
      surchargePercent: 50,
      totalAmountCents: change!.toTotalCents,
      // Money already taken stays taken; the balance absorbs the difference.
      depositAmountCents: 2500,
    });
  });

  it("takes it off again on the way out, back to the original cent", async () => {
    const base = existing();
    const go = async (date: string) => {
      const { change } = await admin().surchargePreview({ bookingId: 41, date });
      await admin().rescheduleBooking({ id: 41, date, time: "10:00", confirmedTotalCents: change?.toTotalCents });
    };
    await go(CHRISTMAS);
    await expect(admin().rescheduleBooking({ id: 41, date: PLAIN_DAY, time: "10:00" })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    await go(HOLIDAY);
    expect(row().totalAmountCents).toBe(base + Math.round(base * 0.2));
    await go(PLAIN_DAY);
    expect(row()).toMatchObject({ totalAmountCents: base, surchargePercent: null, surchargeAmountCents: null });
  });

  it("reverses exactly through add-ons, a recurring plan and a percent coupon", async () => {
    store.coupons = [{ code: "SAVE15", percentOff: 15, active: true }];
    const base = 12999;
    const afterPlan = base + 4500 - Math.round((base + 4500) * DEFAULT_PRICING.frequencyDiscounts.biweekly);
    const discount = Math.round(afterPlan * 0.15);
    existing({
      frequency: "biweekly", couponCode: "SAVE15", baseAmountCents: base, addonsAmountCents: 4500,
      discountAppliedCents: discount, totalAmountCents: afterPlan - discount,
    });
    const start = row().totalAmountCents!;
    const into = (await changeSurcharge(row(), surchargeForDate(RULES, CHRISTMAS, BOOKED_ON), "auto"))!;
    const surcharged = base + Math.round(base * 0.5) + 4500;
    const plan = surcharged - Math.round(surcharged * DEFAULT_PRICING.frequencyDiscounts.biweekly);
    expect(into.toTotalCents).toBe(plan - Math.round(plan * 0.15));
    const out = (await changeSurcharge({ ...row(), ...into.patch } as Booking, null, "auto"))!;
    expect(out.toTotalCents).toBe(start);
    expect(out.patch.discountAppliedCents).toBe(discount);
  });

  it("keeps an old booking's agreed price even after the catalog went up", async () => {
    // Nothing recorded but the total, and the catalog says otherwise today.
    existing({ baseAmountCents: null, addonsAmountCents: null, totalAmountCents: 9000, totalAmount: 90 });
    const { change } = await admin().surchargePreview({ bookingId: 41, date: CHRISTMAS });
    expect(change).toMatchObject({ from: 90, to: 135 });
  });

  it("moves without the surcharge when the admin unchecks it, and remembers", async () => {
    const base = existing();
    await admin().rescheduleBooking({ id: 41, date: CHRISTMAS, time: "10:00", applySurcharge: false });
    expect(row()).toMatchObject({ totalAmountCents: base, surchargeMode: "waived" });
    await admin().rescheduleBooking({ id: 41, date: HOLIDAY, time: "10:00" });
    expect(row().totalAmountCents).toBe(base);
  });

  it("refuses to change the price under an issued invoice", async () => {
    const base = existing();
    store.invoice = { id: 5 };
    await expect(
      admin().rescheduleBooking({ id: 41, date: CHRISTMAS, time: "10:00", confirmedTotalCents: base + Math.round(base / 2) })
    ).rejects.toThrow(/already has an invoice/);
  });

  it("never lets a non-admin path move the price silently", async () => {
    existing();
    await expect(
      moveConfirmedBooking({ bookingId: 41, target: { date: CHRISTMAS, time: "10:00" }, actor: { type: "brain", label: "x" } })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });

  it("prices a counter-offer when it is made, and charges that on acceptance", async () => {
    const base = existing();
    store.request = { id: 12, bookingId: 41, status: "pending", proposedDate: "2026-12-23", proposedTime: "10:00" };
    const counter = { requestId: 12, date: HOLIDAY, time: "10:00" };
    await expect(admin().counterRescheduleRequest(counter)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const confirmedTotalCents = base + Math.round(base * 0.2);
    await admin().counterRescheduleRequest({ ...counter, confirmedTotalCents });
    expect(row().totalAmountCents).toBe(base);
    // The range changes before the customer answers: they still get the offer they were shown.
    await admin().saveSurgePricing({ rules: "[]" });
    await rescheduleRouter.createCaller(visitor).acceptCounter({ token: "b".repeat(64), requestId: 12 });
    expect(row()).toMatchObject({ scheduledDate: HOLIDAY, totalAmountCents: confirmedTotalCents, surchargePercent: 20 });
  });
});

describe("the switch on a booking", () => {
  it("takes the rate off and puts it back, each with the new total confirmed", async () => {
    await book(CHRISTMAS);
    store.row = { ...store.row, status: "confirmed", stripePaymentIntentId: "pi_1" };
    const surcharged = row().totalAmountCents!;
    const base = cents(plain().total);
    await expect(admin().setBookingSurcharge({ bookingId: 41, apply: false })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    await admin().setBookingSurcharge({ bookingId: 41, apply: false, confirmedTotalCents: base });
    expect(row()).toMatchObject({ totalAmountCents: base, surchargeMode: "waived", surchargePercent: null });
    await admin().setBookingSurcharge({ bookingId: 41, apply: true, confirmedTotalCents: surcharged });
    expect(row()).toMatchObject({ totalAmountCents: surcharged, surchargeMode: "auto", surchargePercent: 50 });
  });

  it("is refused once the job is done", async () => {
    existing({ status: "completed", scheduledDate: CHRISTMAS });
    await expect(admin().setBookingSurcharge({ bookingId: 41, apply: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("saving ranges", () => {
  const good = RULES[0]!;
  it("refuses what the site could not price with, through either endpoint", async () => {
    for (const bad of [
      { ...good, percent: 0 },
      { ...good, percent: 12.5 },
      { ...good, labelEs: " " },
      { ...good, spans: [{ start: "2027-01-05", end: "2026-12-24" }] },
      { ...good, spans: [{ start: "2026-02-31", end: "2026-03-02" }] },
      { ...good, spans: [] },
    ]) {
      const rules = JSON.stringify([bad]);
      expect(validateSurchargeRules(rules).ok).toBe(false);
      await expect(admin().saveSurgePricing({ rules })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(admin().saveSetting({ key: SURCHARGE_SETTING_KEY, value: rules })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(store.settings.get(SURCHARGE_SETTING_KEY)).toBe(SEEDED);
  });
});

describe("the line customers see", () => {
  const EN = "Christmas & New Year's rate (+50%) — $";
  const ES = "Tarifa de Navidad y Año Nuevo (+50%) — $";

  it("is on the confirmation email, in their language", () => {
    const data = {
      reference: "GFC-1", serviceName: "Residential", date: CHRISTMAS, time: "10:00", customerName: "Ana",
      customerEmail: "a@example.com", customerPhone: "1", address: "1 Main", total: 195, deposit: 49,
      extras: [], frequency: "One-time",
    };
    const line = (label: string) => ({ label, amount: 64.99 });
    const en = buildCustomerConfirmation({ ...data, locale: "en", surcharge: line("Holiday rate (+20%)") } as never);
    expect(en.body).toContain("Holiday rate (+20%) — $64.99 USD");
    const es = buildCustomerConfirmation({ ...data, locale: "es", surcharge: line("Tarifa (+20%)") } as never);
    expect(es.body).toContain("Tarifa (+20%) — $64.99 USD");
    expect(buildCustomerConfirmation({ ...data, locale: "en" } as never).body).not.toContain("+20%");
  });

  it("is on the invoice and the receipt, from the booking's own snapshot", async () => {
    await book(CHRISTMAS);
    const invoice = { invoiceNumber: "INV-1", amount: 150, amountCents: 15000, items: null, kind: "balance" };
    for (const [locale, label] of [["en", EN], ["es", ES]] as const) {
      const data = toBalanceEmailData({ ...row(), locale } as never, { firstName: "Ana", email: "a@example.com" } as never,
        invoice as never, "https://pay", new Date("2027-01-01T18:00:00Z"), undefined);
      const amount = (row().surchargeAmountCents! / 100).toFixed(2);
      expect(buildBalanceDueEmail(data).body).toContain(`${label}${amount}`);
      expect(buildPaymentReceiptEmail({ ...data, paidOn: "2026-12-26", paidVia: "card" } as never).body).toContain(`${label}${amount}`);
    }
  });
});

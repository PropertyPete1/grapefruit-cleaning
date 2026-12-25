import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { motion, AnimatePresence } from "framer-motion";
import { toast } from "sonner";
import { es } from "date-fns/locale";
import {
  Briefcase,
  Building2,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Home as HomeIcon,
  KeyRound,
  Loader2,
  Mail,
  MapPin,
  MessageCircle,
  PackageOpen,
  PartyPopper,
  Phone,
  Repeat,
  ShieldCheck,
  Sparkles,
  User,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { useLocale } from "@/i18n/LocaleContext";
import { useSeo } from "@/hooks/useSeo";
import { AnimatedPrice } from "@/components/AnimatedPrice";
import { trpc } from "@/lib/trpc";
import { todayInBookingZone } from "@shared/leadTime";
import { acceptableSqft, looksLikeUnitAddress, MAX_HOME_SQFT, MIN_HOME_SQFT, plausibleVerifiedSqft } from "@shared/property";
import {
  calculateCatalogQuote,
  calculateQuote,
  EXTRA_IDS,
  type CleaningType,
  type ExtraId,
  type Frequency,
  isDepositFree,
} from "@shared/pricing";
import { AddonCatalogPicker, CatalogAddonsSummary, selectedCatalogAddons } from "@/components/AddonCatalogPicker";
import { usePricing } from "@/hooks/usePricing";
import { useSiteInfo } from "@/hooks/useSiteInfo";
import { RECURRING_UNLOCK_NOTE } from "@shared/returningCustomer";
import { addonIncludedIn, includedInServiceLabel, withoutIncludedAddons } from "@shared/addonRules";
import { smsHref } from "@shared/reviewRequest";
import { formatPrice } from "@/lib/formatPrice";
import { isCalendarDate, surchargeLabel } from "@shared/surcharge";
import { useSurcharge } from "@/hooks/useSurcharge";
import { ENTRY_BATHROOMS, ENTRY_BEDROOMS, entrySqft } from "@/lib/quoteDefaults";

const SERVICE_ICONS: Record<CleaningType, typeof HomeIcon> = {
  residential: HomeIcon,
  commercial: Building2,
  airbnb: KeyRound,
  moveinout: PackageOpen,
  deep: Sparkles,
  office: Briefcase,
};

const ALL_EXTRAS: readonly ExtraId[] = EXTRA_IDS;

const VALID_TYPES: CleaningType[] = ["residential", "commercial", "airbnb", "moveinout", "deep", "office"];
const VALID_FREQ: Frequency[] = ["onetime", "weekly", "biweekly", "monthly"];

const stepVariants = {
  enter: (dir: number) => ({ opacity: 0, x: dir > 0 ? 32 : -32 }),
  center: { opacity: 1, x: 0 },
  exit: (dir: number) => ({ opacity: 0, x: dir > 0 ? -32 : 32 }),
};

function toDateString(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export default function Booking() {
  const { t, locale, path } = useLocale();
  const [, navigate] = useLocation();
  useSeo({ title: t.meta.booking.title, description: t.meta.booking.description });

  // ---- read querystring (quote prefill or Stripe return) ----
  const search = typeof window !== "undefined" ? window.location.search : "";
  const params = useMemo(() => new URLSearchParams(search), [search]);

  const sessionId = params.get("session_id");
  const refParam = params.get("ref");
  const cancelled = params.get("cancelled");
  const fromQuote = params.get("source") === "quote";
  const firstStep = fromQuote ? 1 : 0;

  const [step, setStep] = useState(firstStep);
  const [direction, setDirection] = useState(1);

  const [type, setType] = useState<CleaningType>(() => {
    const q = params.get("type");
    return VALID_TYPES.includes(q as CleaningType) ? (q as CleaningType) : "residential";
  });
  const [bedrooms] = useState(() =>
    Math.min(10, Math.max(0, Number(params.get("bedrooms") ?? ENTRY_BEDROOMS) || ENTRY_BEDROOMS))
  );
  const [bathrooms] = useState(() =>
    Math.min(10, Math.max(1, Number(params.get("bathrooms") ?? ENTRY_BATHROOMS) || ENTRY_BATHROOMS))
  );
  /**
   * Size carried over from the quote flow, or null when someone lands on
   * /book directly. Null falls through to the entry size for the selected
   * service, so a cold visit opens on the cheapest price rather than a
   * mid-ladder default — same rule as the quote page.
   */
  const [sqftParam] = useState<number | null>(() => {
    const raw = params.get("sqft");
    if (raw === null) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(10000, Math.max(200, parsed)) : null;
  });
  const [extras, setExtras] = useState<string[]>(() => {
    const raw = params.get("extras");
    if (!raw) return [];
    // A handoff (or an old link) never carries the service's own work as an
    // add-on: a deep clean arriving with "deepClean" drops it here.
    return withoutIncludedAddons(type, raw.split(",").map(value => value.trim()).filter(Boolean));
  });
  const toggleExtra = (id: string) => {
    if (addonIncludedIn(type, id)) return;
    setExtras(prev => (prev.includes(id) ? prev.filter(key => key !== id) : [...prev, id]));
  };
  /** Switching service drops any add-on the new service includes. */
  const chooseType = (next: CleaningType) => {
    setType(next);
    setExtras(prev => withoutIncludedAddons(next, prev));
  };
  const [frequency, setFrequency] = useState<Frequency>(() => {
    const q = params.get("frequency");
    return VALID_FREQ.includes(q as Frequency) ? (q as Frequency) : "onetime";
  });

  /** Carried over from the quote page when a date was chosen there; a past or malformed one is dropped. */
  const [date, setDate] = useState<Date | undefined>(() => {
    const raw = params.get("date");
    return raw && isCalendarDate(raw) && raw >= todayInBookingZone() ? new Date(`${raw}T00:00:00`) : undefined;
  });
  const dateString = date ? toDateString(date) : null;
  const surcharge = useSurcharge(dateString);
  const [time, setTime] = useState<string | null>(null);
  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    address: params.get("address") ?? "",
    unitNumber: "",
    city: params.get("city") ?? "",
    zip: params.get("zip") ?? "",
    notes: "",
  });
  /**
   * House or apartment/condo. Apartments skip county verification outright —
   * parcels are building-level, and the complex's square footage must never
   * reprice a unit upward.
   */
  const [propertyType, setPropertyType] = useState<"house" | "apartment">(() =>
    params.get("propertyType") === "apartment" ? "apartment" : "house"
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  // An address that names a unit ("Apt 204", "#12") is an apartment whatever
  // the toggle says: the county would return the whole building for it.
  const unitAddress = looksLikeUnitAddress(form.address);
  useEffect(() => {
    if (unitAddress) setPropertyType("apartment");
  }, [unitAddress]);
  const isUnit = propertyType === "apartment";
  /**
   * The unit's own square footage, typed by the customer. County records size
   * the building, and the quote flow's figure (if any) is only a starting
   * point — an apartment cannot be booked until this is a real size.
   */
  const [unitSqftText, setUnitSqftText] = useState(() => (sqftParam != null ? String(sqftParam) : ""));
  const unitSqft = isUnit ? acceptableSqft(unitSqftText) : null;
  // Debounced copy of the address line used for public-records sqft verification.
  const [debouncedAddress, setDebouncedAddress] = useState("");
  const [debouncedCity, setDebouncedCity] = useState("");
  const [debouncedZip, setDebouncedZip] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedAddress(form.address);
      setDebouncedCity(form.city);
      setDebouncedZip(form.zip);
    }, 800);
    return () => clearTimeout(timer);
  }, [form.address, form.city, form.zip]);

  // Confirmation state (after Stripe return)
  const [confirmed, setConfirmed] = useState<null | {
    reference: string;
    serviceType: string;
    date: string;
    time: string;
    total: number;
    deposit: number;
    surcharge?: { percent: number; labelEn: string; labelEs: string; amount: number } | null;
    paymentPreference?: "online" | "cash" | null;
    customerFirstName: string;
  }>(null);
  /**
   * PAY ONLINE (the card deposit, or a card payment after the cleaning when no
   * deposit applies) or PAY WITH CASH (no deposit; the whole amount at the
   * cleaning). The server takes the choice, not the money: it decides for
   * itself whether a deposit is owed and confirms a cash booking on submit.
   */
  const [paymentMethod, setPaymentMethod] = useState<"online" | "cash">("online");
  const [confirming, setConfirming] = useState(Boolean(sessionId && refParam));

  // Verify sqft against county property records once an address is typed.
  const propertyLookup = trpc.booking.verifyProperty.useQuery(
    {
      address: debouncedAddress,
      city: debouncedCity.trim() || undefined,
      zip: debouncedZip.trim() || undefined,
    },
    {
      // Apartments never verify: the parcel is the building, not the unit.
      enabled:
        propertyType === "house" && !looksLikeUnitAddress(debouncedAddress) && debouncedAddress.trim().length >= 6,
      staleTime: 1000 * 60 * 10,
    }
  );
  const verifiedSqft =
    propertyType === "house" &&
    propertyLookup.data?.verified &&
    propertyLookup.data.sqft &&
    // A record wildly larger than the entered size is a complex parcel or a
    // mismatch — treated as a failed lookup, exactly as the server treats it.
    plausibleVerifiedSqft(sqftParam ?? null, propertyLookup.data.sqft)
      ? propertyLookup.data.sqft
      : null;
  const addressVerifiedCounty =
    !verifiedSqft && propertyLookup.data?.addressVerified ? (propertyLookup.data.county ?? null) : null;

  const pricing = usePricing();
  // Recurring plans are for returning customers. The URL may carry a plan (a
  // returning customer's link, an old email); it applies only once the contact
  // details typed on step 3 match a completed, paid cleaning. Until then — and
  // for everyone booking their first cleaning — the quote is one-time and the
  // page says why. The check runs from the review step, when the details are
  // complete, and the server answers nothing more than yes or no.
  const returningQuery = trpc.booking.returningCustomer.useQuery(
    { email: form.email.trim() || undefined, phone: form.phone.trim() || undefined },
    {
      enabled: step >= 4 && (form.email.trim().length > 0 || form.phone.trim().length >= 7),
      staleTime: 5 * 60 * 1000,
    }
  );
  const returning = returningQuery.data?.returning === true;
  const effectiveFrequency: Frequency = returning ? frequency : "onetime";
  // Tap-to-text: the line from Admin → Settings, when one is set.
  const { info: siteInfo } = useSiteInfo();
  const textHref = smsHref(siteInfo.text_number);
  const textName = siteInfo.text_name.trim();
  const catalogQuery = trpc.booking.addonCatalog.useQuery();
  const catalog = catalogQuery.data;
  const sqft = unitSqft ?? sqftParam ?? entrySqft(type, pricing);
  // Match server behavior: price from the verified record when it lands in a higher tier.
  const { breakdown, sqftAdjusted } = useMemo(() => {
    const calculateFor = (candidateSqft: number) => {
      if (catalog?.enabled) {
        const subtotalCents = selectedCatalogAddons(catalog, extras).reduce(
          (sum, addon) => sum + addon.startingPriceCents,
          0
        );
        return calculateCatalogQuote(
          { type, bedrooms, bathrooms, sqft: candidateSqft, frequency: effectiveFrequency },
          subtotalCents,
          pricing,
          null,
          surcharge
        );
      }
      return calculateQuote(
        { type, bedrooms, bathrooms, sqft: candidateSqft, extras: extras as ExtraId[], frequency: effectiveFrequency },
        pricing,
        null,
        surcharge
      );
    };
    const entered = calculateFor(sqft);
    if (verifiedSqft) {
      const verified = calculateFor(verifiedSqft);
      if (verified.total > entered.total) return { breakdown: verified, sqftAdjusted: true };
    }
    return { breakdown: entered, sqftAdjusted: false };
  }, [type, bedrooms, bathrooms, sqft, extras, effectiveFrequency, verifiedSqft, pricing, catalog, surcharge]);
  // 0 when the admin has turned deposits off, and always 0 for Airbnb (one
  // payment for the full amount after the cleaning — never a deposit); the
  // booking then confirms on submit with no Stripe step at all. Choosing cash
  // is the same day-of-booking story: nothing is charged today.
  const deposit = breakdown.deposit;
  const zeroDeposit = deposit === 0;
  const depositFree = isDepositFree(type);
  const payingCash = paymentMethod === "cash";
  const noPaymentToday = zeroDeposit || payingCash;

  // Service type and size go with the date: they decide how long the job runs,
  // which is what lets the server withhold a slot too late in the day to finish
  // before closing. booking.create re-derives both and re-checks.
  const availability = trpc.booking.availability.useQuery(
    { date: dateString ?? "", serviceType: type, sqft },
    {
      enabled: Boolean(dateString),
      staleTime: 0,
      refetchInterval: 15_000,
      refetchOnWindowFocus: true,
    }
  );
  const scheduleQuery = trpc.booking.schedule.useQuery(undefined, { staleTime: 5 * 60 * 1000 });

  const createBooking = trpc.booking.create.useMutation();
  const confirmBooking = trpc.booking.confirm.useMutation();

  // Handle Stripe return
  useEffect(() => {
    if (sessionId && refParam) {
      confirmBooking
        .mutateAsync({ sessionId, reference: refParam })
        .then(result => {
          if (result.confirmed) {
            setConfirmed({
              reference: result.booking.reference,
              serviceType: result.booking.serviceType,
              date: result.booking.date,
              time: result.booking.time,
              total: result.booking.total,
              deposit: result.booking.deposit,
              surcharge: result.booking.surcharge,
              paymentPreference: result.booking.paymentPreference,
              customerFirstName: result.booking.customerFirstName,
            });
          } else {
            toast.error(t.common.error);
          }
        })
        .catch(() => toast.error(t.common.error))
        .finally(() => setConfirming(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, refParam]);

  useEffect(() => {
    if (cancelled) {
      toast.info(
        locale === "es"
          ? "Pago cancelado. El horario queda reservado por 15 minutos; vuelva al pago o espere a que se libere."
          : "Payment cancelled. The time stays reserved for 15 minutes; return to checkout or wait for it to be released."
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cancelled]);

  const stepTitles = [
    t.booking.steps.service,
    t.booking.steps.datetime,
    t.booking.steps.extras,
    t.booking.steps.contact,
    t.booking.steps.review,
  ];
  const totalSteps = stepTitles.length;
  const visibleSteps = fromQuote ? [1, 2, 3, 4] : [0, 1, 2, 3, 4];

  const go = (next: number) => {
    setDirection(next > step ? 1 : -1);
    setStep(Math.max(firstStep, Math.min(totalSteps - 1, next)));
  };

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [step]);

  const validateStep = (): boolean => {
    if (step === 1) {
      if (!date) {
        toast.error(t.booking.validation.selectDate);
        return false;
      }
      if (!time) {
        toast.error(t.booking.validation.selectTime);
        return false;
      }
    }
    if (step === 3) {
      const errs: Record<string, string> = {};
      if (!form.firstName.trim()) errs.firstName = t.booking.validation.required;
      if (!form.lastName.trim()) errs.lastName = t.booking.validation.required;
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email)) errs.email = t.booking.validation.email;
      if (form.phone.trim().length < 7) errs.phone = t.booking.validation.phone;
      if (!form.address.trim()) errs.address = t.booking.validation.required;
      // An apartment is priced by its unit's size, and only the customer knows it.
      if (isUnit && unitSqft === null) errs.unitSqft = t.booking.unitSqftInvalid;
      if (!form.city.trim()) errs.city = t.booking.validation.required;
      if (!form.zip.trim()) errs.zip = t.booking.validation.required;
      setErrors(errs);
      if (Object.keys(errs).length > 0) return false;
    }
    return true;
  };

  const handleNext = () => {
    if (!validateStep()) return;
    go(step + 1);
  };

  const handlePay = async () => {
    if (!date || !time) return;
    try {
      const result = await createBooking.mutateAsync({
        quote: { type, bedrooms, bathrooms, sqft, extras, frequency: effectiveFrequency },
        date: toDateString(date),
        time,
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        address: form.address.trim(),
        propertyType,
        unitNumber: propertyType === "apartment" ? form.unitNumber.trim() || undefined : undefined,
        city: form.city.trim(),
        zip: form.zip.trim(),
        notes: form.notes.trim() || undefined,
        locale,
        paymentPreference: paymentMethod,
      });
      if (result.checkoutUrl) {
        toast.success(locale === "es" ? "Redirigiendo al pago seguro…" : "Redirecting to secure checkout…");
        window.location.href = result.checkoutUrl;
      } else if (result.confirmed) {
        // Zero-deposit mode: no Stripe step — the server confirmed on submit.
        setConfirmed(result.booking);
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    } catch {
      toast.error(t.common.error);
    }
  };

  const serviceEntries: { id: CleaningType; name: string }[] = [
    { id: "residential", name: t.services.residential.name },
    { id: "commercial", name: t.services.commercial.name },
    { id: "airbnb", name: t.services.airbnb.name },
    { id: "moveinout", name: t.services.moveinout.name },
    { id: "deep", name: t.services.deep.name },
    { id: "office", name: t.services.office.name },
  ];

  const frequencyLabels: Record<Frequency, string> = {
    onetime: t.pricing.onetime,
    weekly: t.pricing.weekly,
    biweekly: t.pricing.biweekly,
    monthly: t.pricing.monthly,
  };

  const serviceName = serviceEntries.find(s => s.id === type)?.name ?? type;
  const dateLocale = locale === "es" ? "es-MX" : "en-US";

  // ---------- Confirming spinner ----------
  if (confirming) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center pt-24">
        <div className="text-center">
          <Loader2 className="mx-auto h-10 w-10 animate-spin text-primary" />
          <p className="mt-4 text-muted-foreground">
            {locale === "es" ? "Confirmando su pago…" : "Confirming your payment…"}
          </p>
        </div>
      </div>
    );
  }

  // ---------- Confirmation screen ----------
  if (confirmed) {
    const confServiceName =
      serviceEntries.find(s => s.id === confirmed.serviceType)?.name ?? confirmed.serviceType;
    return (
      <div className="pt-28 pb-24 md:pt-36 md:pb-32">
        <div className="container max-w-2xl">
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.35, ease: [0.23, 1, 0.32, 1] }}
            className="glass-card rounded-3xl p-8 text-center md:p-12"
          >
            <span className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-secondary/10">
              <PartyPopper className="h-10 w-10 text-secondary" />
            </span>
            <h1 className="mt-6 font-display text-3xl font-extrabold tracking-tight text-foreground md:text-4xl">
              {t.booking.confirmedTitle}
            </h1>
            <p className="mt-3 text-muted-foreground">{t.booking.confirmedSubtitle}</p>

            <div className="mt-8 rounded-2xl bg-muted/60 p-6">
              <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                {t.booking.reference}
              </p>
              <p className="mt-1 font-mono text-2xl font-bold tracking-wider text-primary">{confirmed.reference}</p>
            </div>

            <div className="mt-6 grid gap-4 text-left sm:grid-cols-2">
              <div className="rounded-2xl border border-border p-4">
                <p className="text-xs text-muted-foreground">{t.booking.service}</p>
                <p className="mt-1 font-semibold text-foreground">{confServiceName}</p>
              </div>
              <div className="rounded-2xl border border-border p-4">
                <p className="text-xs text-muted-foreground">{t.booking.dateTime}</p>
                <p className="mt-1 font-semibold text-foreground">
                  {new Date(`${confirmed.date}T${confirmed.time}:00`).toLocaleString(dateLocale, {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </p>
              </div>
              <div className="rounded-2xl border border-border p-4">
                <p className="text-xs text-muted-foreground">{t.booking.estimatedTotal}</p>
                <p className="mt-1 font-semibold text-foreground">${formatPrice(confirmed.total)}</p>
                {confirmed.surcharge && confirmed.surcharge.amount > 0 && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {surchargeLabel(confirmed.surcharge, locale)} — ${formatPrice(confirmed.surcharge.amount)}
                  </p>
                )}
              </div>
              <div className="rounded-2xl border border-border p-4">
                {confirmed.deposit > 0 ? (
                  <>
                    <p className="text-xs text-muted-foreground">{t.booking.depositDue}</p>
                    <p className="mt-1 font-semibold text-secondary">${confirmed.deposit} ✓</p>
                  </>
                ) : (
                  <>
                    <p className="text-xs text-muted-foreground">{t.booking.paymentLabel}</p>
                    <p className="mt-1 font-semibold text-secondary">
                      {confirmed.paymentPreference === "cash" ? t.booking.paymentCash : t.booking.dueAtCompletion}
                    </p>
                  </>
                )}
              </div>
            </div>

            <div className="mt-8 rounded-2xl bg-primary/5 p-6 text-left">
              <p className="font-semibold text-foreground">{t.booking.whatNext}</p>
              <ul className="mt-3 space-y-2.5">
                {[t.booking.next1, t.booking.next2, t.booking.next3].map((line, i) => (
                  <li key={i} className="flex items-start gap-2.5 text-sm text-muted-foreground">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-secondary" />
                    {line}
                  </li>
                ))}
              </ul>
            </div>

            <Button
              size="lg"
              onClick={() => navigate(path("home"))}
              className="btn-press mt-8 rounded-full px-8 font-semibold shadow-lg shadow-primary/25"
            >
              {t.booking.backHome}
            </Button>
          </motion.div>
        </div>
      </div>
    );
  }

  // ---------- Booking wizard ----------
  const morning = (availability.data ?? []).filter(s => Number(s.time.slice(0, 2)) < 12);
  const afternoon = (availability.data ?? []).filter(s => Number(s.time.slice(0, 2)) >= 12);
  // Reachable now that today is selectable: the day is open, but everything
  // left on it is inside the notice period or too late for the job to finish.
  // A grid of uniformly disabled buttons explains none of that.
  const noneLeftToday = (availability.data ?? []).length > 0 && !availability.data!.some(s => s.available);

  return (
    <div className="pt-28 pb-24 md:pt-36 md:pb-32">
      <div className="container max-w-5xl">
        <div className="text-center">
          <h1 className="font-display text-4xl font-extrabold tracking-tight text-foreground md:text-5xl">
            {t.booking.title}
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-muted-foreground md:text-lg">{t.booking.subtitle}</p>
        </div>

        {/* Progress */}
        <div className="mx-auto mt-10 flex max-w-3xl items-center gap-2">
          {visibleSteps.map(i => (
            <button
              key={stepTitles[i]}
              type="button"
              onClick={() => i < step && go(i)}
              className="group flex flex-1 flex-col items-center gap-2"
            >
              <span
                className={`h-1.5 w-full rounded-full transition-colors duration-300 ${
                  i <= step ? "bg-primary" : "bg-border"
                }`}
              />
              <span
                className={`hidden text-xs font-medium transition-colors md:block ${
                  i <= step ? "text-primary" : "text-muted-foreground"
                }`}
              >
                {stepTitles[i]}
              </span>
            </button>
          ))}
        </div>

        <div className="mt-10 grid gap-8 lg:grid-cols-[1fr_320px]">
          <div className="glass-card rounded-3xl p-6 md:p-10">
            <AnimatePresence mode="wait" custom={direction}>
              {/* Step 0: Service */}
              {step === 0 && (
                <motion.div
                  key="service"
                  custom={direction}
                  variants={stepVariants}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                >
                  <h2 className="font-display text-2xl font-bold text-foreground">{t.booking.serviceTitle}</h2>
                  <div className="mt-6 grid gap-3 sm:grid-cols-2">
                    {serviceEntries.map(svc => {
                      const Icon = SERVICE_ICONS[svc.id];
                      const active = type === svc.id;
                      return (
                        <button
                          key={svc.id}
                          type="button"
                          onClick={() => chooseType(svc.id)}
                          className={`flex items-center gap-4 rounded-2xl border-2 p-4 text-left transition-all duration-200 active:scale-[0.98] ${
                            active
                              ? "border-primary bg-primary/5 shadow-md shadow-primary/10"
                              : "border-border bg-card hover:border-primary/40"
                          }`}
                        >
                          <span
                            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors ${
                              active ? "bg-primary text-primary-foreground" : "bg-secondary/10 text-secondary"
                            }`}
                          >
                            <Icon className="h-5 w-5" />
                          </span>
                          <span className="font-semibold text-foreground">{svc.name}</span>
                          {active && <Check className="ml-auto h-5 w-5 text-primary" />}
                        </button>
                      );
                    })}
                  </div>
                  {/* Recurring plans unlock for returning customers on the review step. */}
                  <p
                    className="mt-6 flex items-start gap-2 text-sm text-muted-foreground"
                    data-testid="recurring-unlock-note"
                  >
                    <Repeat className="mt-0.5 h-4 w-4 shrink-0 text-secondary" />
                    <span>{RECURRING_UNLOCK_NOTE[locale]}</span>
                  </p>
                </motion.div>
              )}

              {/* Step 1: Date & time */}
              {step === 1 && (
                <motion.div
                  key="datetime"
                  custom={direction}
                  variants={stepVariants}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                >
                  <h2 className="font-display text-2xl font-bold text-foreground">{t.booking.datetimeTitle}</h2>
                  <p className="mt-2 text-sm text-muted-foreground">{t.booking.datetimeSubtitle}</p>
                  <div className="mt-6 grid gap-8 md:grid-cols-2">
                    <div className="flex justify-center rounded-2xl border border-border p-2">
                      <Calendar
                        mode="single"
                        locale={locale === "es" ? es : undefined}
                        selected={date}
                        defaultMonth={date}
                        onSelect={d => {
                          setDate(d);
                          setTime(null);
                        }}
                        disabled={[
                          // Only the past is closed outright. How soon a
                          // customer may book is the lead-time rule's job now
                          // (Admin → Settings, 3 hours by default), and it is
                          // applied per slot by booking.availability and
                          // re-checked by booking.create. A day whose remaining
                          // slots are all too soon renders them unavailable
                          // rather than disappearing, which is why today is
                          // selectable here.
                          //
                          // Compared in the business's timezone, not the
                          // browser's: a customer abroad must not have the
                          // current San Antonio day hidden from them.
                          (d: Date) => toDateString(d) < todayInBookingZone(),
                          (d: Date) => {
                            const day = scheduleQuery.data?.days?.[d.getDay()];
                            return day ? !day.open : false;
                          },
                        ]}
                      />
                    </div>
                    <div>
                      {!date && (
                        <div className="flex h-full min-h-40 items-center justify-center rounded-2xl bg-muted/40 text-sm text-muted-foreground">
                          <CalendarDays className="mr-2 h-4 w-4" /> {t.booking.validation.selectDate}
                        </div>
                      )}
                      {date && availability.isLoading && (
                        <div className="flex h-full min-h-40 items-center justify-center">
                          <Loader2 className="h-6 w-6 animate-spin text-primary" />
                        </div>
                      )}
                      {date && availability.data && availability.data.length === 0 && (
                        <div className="flex h-full min-h-40 items-center justify-center rounded-2xl bg-muted/40 px-6 text-center text-sm text-muted-foreground">
                          {t.booking.closedDay}
                        </div>
                      )}
                      {date && availability.data && noneLeftToday && (
                        <div className="flex h-full min-h-40 items-center justify-center rounded-2xl bg-muted/40 px-6 text-center text-sm text-muted-foreground">
                          {t.booking.noTimesLeft}
                        </div>
                      )}
                      {date && availability.data && availability.data.length > 0 && !noneLeftToday && (
                        <div className="space-y-5">
                          <div>
                            <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
                              <Clock className="h-4 w-4 text-primary" /> {t.booking.morningSlots}
                            </p>
                            <div className="mt-2 grid grid-cols-2 gap-2">
                              {morning.map(slot => (
                                <button
                                  key={slot.time}
                                  type="button"
                                  disabled={!slot.available}
                                  onClick={() => setTime(slot.time)}
                                  className={`h-11 rounded-xl border-2 text-sm font-semibold transition-all duration-150 active:scale-95 disabled:cursor-not-allowed disabled:opacity-35 ${
                                    time === slot.time
                                      ? "border-primary bg-primary text-primary-foreground shadow-md shadow-primary/20"
                                      : "border-border bg-card text-foreground hover:border-primary/40"
                                  }`}
                                >
                                  {slot.time}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div>
                            <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
                              <Clock className="h-4 w-4 text-primary" /> {t.booking.afternoonSlots}
                            </p>
                            {scheduleQuery.data?.lunchBreak && (
                              <p className="mt-1 text-xs text-muted-foreground">{t.booking.lunchBreakNote}</p>
                            )}
                            <div className="mt-2 grid grid-cols-2 gap-2">
                              {afternoon.map(slot => (
                                <button
                                  key={slot.time}
                                  type="button"
                                  disabled={!slot.available}
                                  onClick={() => setTime(slot.time)}
                                  className={`h-11 rounded-xl border-2 text-sm font-semibold transition-all duration-150 active:scale-95 disabled:cursor-not-allowed disabled:opacity-35 ${
                                    time === slot.time
                                      ? "border-primary bg-primary text-primary-foreground shadow-md shadow-primary/20"
                                      : "border-border bg-card text-foreground hover:border-primary/40"
                                  }`}
                                >
                                  {slot.time}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </motion.div>
              )}

              {/* Step 2: Extras */}
              {step === 2 && (
                <motion.div
                  key="extras"
                  custom={direction}
                  variants={stepVariants}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                >
                  <h2 className="font-display text-2xl font-bold text-foreground">{t.booking.extrasTitle}</h2>
                  {catalog?.enabled ? (
                    <AddonCatalogPicker
                      catalog={catalog}
                      locale={locale}
                      selectedKeys={extras}
                      onToggle={toggleExtra}
                      serviceType={type}
                      className="mt-6"
                    />
                  ) : (
                    <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {ALL_EXTRAS.map(id => {
                      // Included in the chosen service: shown, never selectable, never priced.
                      const bundled = addonIncludedIn(type, id);
                      const active = !bundled && extras.includes(id);
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => toggleExtra(id)}
                          aria-pressed={active}
                          aria-disabled={bundled || undefined}
                          disabled={bundled}
                          data-included={bundled ? "true" : undefined}
                          className={`relative flex items-center gap-3 rounded-2xl border-2 p-4 text-left transition-all duration-200 active:scale-[0.97] ${
                            bundled
                              ? "cursor-default border-dashed border-border bg-muted/40"
                              : active
                                ? "border-primary bg-primary/5 shadow-md shadow-primary/10"
                                : "border-border bg-card hover:border-primary/40"
                          }`}
                        >
                          <span
                            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
                              active
                                ? "border-primary bg-primary text-primary-foreground"
                                : bundled
                                  ? "border-secondary/40 bg-secondary/15 text-secondary"
                                  : "border-border"
                            }`}
                          >
                            {(active || bundled) && <Check className="h-3.5 w-3.5" />}
                          </span>
                          <span className="min-w-0">
                            <span className="block text-sm font-semibold text-foreground">{t.extras[id]}</span>
                            {bundled && (
                              <span className="block text-xs font-semibold text-secondary">
                                {includedInServiceLabel(serviceName, locale)}
                              </span>
                            )}
                          </span>
                        </button>
                      );
                      })}
                    </div>
                  )}
                </motion.div>
              )}

              {/* Step 3: Contact */}
              {step === 3 && (
                <motion.div
                  key="contact"
                  custom={direction}
                  variants={stepVariants}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                >
                  <h2 className="font-display text-2xl font-bold text-foreground">{t.booking.contactTitle}</h2>
                  <div className="mt-6 grid gap-5 sm:grid-cols-2">
                    <div>
                      <Label htmlFor="firstName" className="flex items-center gap-1.5">
                        <User className="h-3.5 w-3.5 text-primary" /> {t.booking.firstName}
                      </Label>
                      <Input
                        id="firstName"
                        className="mt-2 h-12 rounded-xl"
                        value={form.firstName}
                        onChange={e => setForm(f => ({ ...f, firstName: e.target.value }))}
                      />
                      {errors.firstName && <p className="mt-1 text-xs text-destructive">{errors.firstName}</p>}
                    </div>
                    <div>
                      <Label htmlFor="lastName">{t.booking.lastName}</Label>
                      <Input
                        id="lastName"
                        className="mt-2 h-12 rounded-xl"
                        value={form.lastName}
                        onChange={e => setForm(f => ({ ...f, lastName: e.target.value }))}
                      />
                      {errors.lastName && <p className="mt-1 text-xs text-destructive">{errors.lastName}</p>}
                    </div>
                    <div>
                      <Label htmlFor="email" className="flex items-center gap-1.5">
                        <Mail className="h-3.5 w-3.5 text-primary" /> {t.booking.email}
                      </Label>
                      <Input
                        id="email"
                        type="email"
                        className="mt-2 h-12 rounded-xl"
                        value={form.email}
                        onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                      />
                      {errors.email && <p className="mt-1 text-xs text-destructive">{errors.email}</p>}
                    </div>
                    <div>
                      <Label htmlFor="phone" className="flex items-center gap-1.5">
                        <Phone className="h-3.5 w-3.5 text-primary" /> {t.booking.phone}
                      </Label>
                      <Input
                        id="phone"
                        type="tel"
                        className="mt-2 h-12 rounded-xl"
                        value={form.phone}
                        onChange={e => setForm(f => ({ ...f, phone: e.target.value }))}
                      />
                      {errors.phone && <p className="mt-1 text-xs text-destructive">{errors.phone}</p>}
                    </div>
                    <div className="sm:col-span-2">
                      <Label className="flex items-center gap-1.5">
                        <HomeIcon className="h-3.5 w-3.5 text-primary" /> {t.booking.propertyTypeLabel}
                      </Label>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        {(["house", "apartment"] as const).map(kind => (
                          <button
                            key={kind}
                            type="button"
                            aria-pressed={propertyType === kind}
                            onClick={() => setPropertyType(kind)}
                            className={`h-11 rounded-xl border-2 text-sm font-semibold transition-colors ${
                              propertyType === kind
                                ? "border-primary bg-primary/5 text-foreground"
                                : "border-border bg-card text-muted-foreground hover:border-primary/40"
                            }`}
                          >
                            {kind === "house" ? t.booking.propertyHouse : t.booking.propertyApartment}
                          </button>
                        ))}
                      </div>
                      {isUnit && (
                        <div className="mt-2 rounded-xl bg-primary/10 p-3" data-testid="unit-sqft-block">
                          {unitAddress && (
                            <p className="mb-1.5 text-[11px] leading-relaxed text-foreground">{t.booking.unitDetected}</p>
                          )}
                          <Label htmlFor="unit-sqft" className="text-xs font-semibold">
                            {t.booking.unitSqftLabel}
                          </Label>
                          <div className="mt-1.5 flex items-center gap-2">
                            <Input
                              id="unit-sqft"
                              type="number"
                              inputMode="numeric"
                              min={MIN_HOME_SQFT}
                              max={MAX_HOME_SQFT}
                              step={1}
                              className="h-11 w-32 rounded-xl text-right font-semibold"
                              value={unitSqftText}
                              onChange={e => setUnitSqftText(e.target.value)}
                            />
                            <span className="text-sm text-muted-foreground">ft²</span>
                          </div>
                          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{t.booking.unitSqftHint}</p>
                          {errors.unitSqft && <p className="mt-1 text-xs text-destructive">{errors.unitSqft}</p>}
                        </div>
                      )}
                    </div>
                    <div className="sm:col-span-2">
                      <Label htmlFor="address" className="flex items-center gap-1.5">
                        <MapPin className="h-3.5 w-3.5 text-primary" /> {t.booking.address}
                      </Label>
                      <div className="mt-2 flex gap-2">
                        <Input
                          id="address"
                          className="h-12 flex-1 rounded-xl"
                          value={form.address}
                          onChange={e => setForm(f => ({ ...f, address: e.target.value }))}
                        />
                        {propertyType === "apartment" && (
                          <Input
                            id="unit"
                            className="h-12 w-28 rounded-xl"
                            placeholder={t.booking.unitPlaceholder}
                            value={form.unitNumber}
                            onChange={e => setForm(f => ({ ...f, unitNumber: e.target.value }))}
                          />
                        )}
                      </div>
                      {errors.address && <p className="mt-1 text-xs text-destructive">{errors.address}</p>}
                      {debouncedAddress.trim().length >= 6 && propertyLookup.isFetching && (
                        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          {locale === "es"
                            ? "Verificando la propiedad en registros públicos…"
                            : "Verifying property against public records…"}
                        </p>
                      )}
                      {verifiedSqft && !propertyLookup.isFetching && (
                        <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-secondary">
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                          {locale === "es"
                            ? `Propiedad verificada: ${verifiedSqft.toLocaleString()} pies² según registros del condado.`
                            : `Property verified: ${verifiedSqft.toLocaleString()} sq ft per county records.`}
                        </p>
                      )}
                      {addressVerifiedCounty && !propertyLookup.isFetching && (
                        <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-secondary">
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                          {locale === "es"
                            ? `Dirección verificada en los registros del condado de ${addressVerifiedCounty}. Los pies cuadrados se confirmarán en su cita.`
                            : `Address verified in ${addressVerifiedCounty} County records. Square footage will be confirmed at your appointment.`}
                        </p>
                      )}
                      {propertyType === "house" && (
                        <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                          {locale === "es"
                            ? "Los precios se verifican con registros públicos de la propiedad; el total se ajusta si los pies cuadrados no coinciden."
                            : "Quotes are verified against public property records; the total adjusts if the square footage doesn't match."}
                        </p>
                      )}
                    </div>
                    <div>
                      <Label htmlFor="city">{t.booking.city}</Label>
                      <Input
                        id="city"
                        className="mt-2 h-12 rounded-xl"
                        value={form.city}
                        onChange={e => setForm(f => ({ ...f, city: e.target.value }))}
                      />
                      {errors.city && <p className="mt-1 text-xs text-destructive">{errors.city}</p>}
                    </div>
                    <div>
                      <Label htmlFor="zip">{t.booking.zip}</Label>
                      <Input
                        id="zip"
                        className="mt-2 h-12 rounded-xl"
                        value={form.zip}
                        onChange={e => setForm(f => ({ ...f, zip: e.target.value }))}
                      />
                      {errors.zip && <p className="mt-1 text-xs text-destructive">{errors.zip}</p>}
                    </div>
                    <div className="sm:col-span-2">
                      <Label htmlFor="notes">
                        {t.booking.notes} <span className="text-muted-foreground">({t.common.optional})</span>
                      </Label>
                      <Textarea
                        id="notes"
                        rows={3}
                        className="mt-2 rounded-xl"
                        placeholder={t.booking.notesPlaceholder}
                        value={form.notes}
                        onChange={e => setForm(f => ({ ...f, notes: e.target.value }))}
                      />
                    </div>
                  </div>
                </motion.div>
              )}

              {/* Step 4: Review & deposit */}
              {step === 4 && (
                <motion.div
                  key="review"
                  custom={direction}
                  variants={stepVariants}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                >
                  <h2 className="font-display text-2xl font-bold text-foreground">{t.booking.reviewTitle}</h2>
                  <div className="mt-6 space-y-4">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="rounded-2xl border border-border p-4">
                        <p className="text-xs text-muted-foreground">{t.booking.service}</p>
                        <p className="mt-1 font-semibold text-foreground">{serviceName}</p>
                        <p className="text-sm text-muted-foreground">{frequencyLabels[effectiveFrequency]}</p>
                      </div>
                      <div className="rounded-2xl border border-border p-4">
                        <p className="text-xs text-muted-foreground">{t.booking.dateTime}</p>
                        <p className="mt-1 font-semibold text-foreground">
                          {date?.toLocaleDateString(dateLocale, { weekday: "long", month: "long", day: "numeric" })}
                        </p>
                        <p className="text-sm text-muted-foreground">{time}</p>
                      </div>
                      <div className="rounded-2xl border border-border p-4">
                        {catalog?.enabled ? (
                          <CatalogAddonsSummary catalog={catalog} locale={locale} selectedKeys={extras} />
                        ) : (
                          <>
                            <p className="text-xs text-muted-foreground">{t.booking.extras}</p>
                            <p className="mt-1 text-sm font-medium text-foreground">
                              {extras.length > 0 ? extras.map(e => t.extras[e as ExtraId]).join(", ") : t.booking.none}
                            </p>
                          </>
                        )}
                      </div>
                      <div className="rounded-2xl border border-border p-4">
                        <p className="text-xs text-muted-foreground">{t.booking.contactInfo}</p>
                        <p className="mt-1 text-sm font-medium text-foreground">
                          {form.firstName} {form.lastName}
                        </p>
                        <p className="text-sm text-muted-foreground">{form.email}</p>
                        <p className="text-sm text-muted-foreground">
                          {form.address}, {form.city} {form.zip}
                        </p>
                      </div>
                    </div>

                    {/* Recurring plans: offered only to a returning customer —
                        someone whose details match a completed, paid cleaning.
                        Everyone else sees why not. */}
                    {returning ? (
                      <div className="rounded-2xl border border-secondary/40 bg-secondary/5 p-4" data-testid="recurring-plans">
                        <p className="flex items-start gap-2 text-sm font-semibold text-foreground">
                          <Repeat className="mt-0.5 h-4 w-4 shrink-0 text-secondary" />
                          <span>{t.booking.recurringWelcome}</span>
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {VALID_FREQ.map(f => {
                            const discount = Math.round((pricing.frequencyDiscounts[f] ?? 0) * 100);
                            return (
                              <button
                                key={f}
                                type="button"
                                aria-pressed={frequency === f}
                                onClick={() => setFrequency(f)}
                                className={`rounded-full border-2 px-4 py-2 text-sm font-semibold transition-all duration-150 active:scale-95 ${
                                  frequency === f
                                    ? "border-primary bg-primary text-primary-foreground shadow-md shadow-primary/20"
                                    : "border-border bg-card text-foreground hover:border-primary/40"
                                }`}
                              >
                                {frequencyLabels[f]}
                                {discount > 0 && <span className="ml-1.5 text-xs font-bold opacity-90">−{discount}%</span>}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      !returningQuery.isLoading && (
                        <p className="flex items-start gap-2 text-xs text-muted-foreground" data-testid="recurring-unlock-note">
                          <Repeat className="mt-0.5 h-3.5 w-3.5 shrink-0 text-secondary" />
                          <span>{RECURRING_UNLOCK_NOTE[locale]}</span>
                        </p>
                      )
                    )}

                    {/* PAY ONLINE or PAY WITH CASH — the customer's choice, sent
                        to the server as a preference and never as an amount. */}
                    <div className="rounded-2xl border border-border p-4" data-testid="payment-method">
                      <p className="text-xs text-muted-foreground">{t.booking.paymentMethod}</p>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        {(["online", "cash"] as const).map(option => {
                          const active = paymentMethod === option;
                          return (
                            <button
                              key={option}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setPaymentMethod(option)}
                              className={`rounded-xl border-2 p-3 text-left transition-colors ${
                                active ? "border-primary bg-primary/5" : "border-border bg-background hover:border-primary/40"
                              }`}
                            >
                              <span className="block text-sm font-semibold text-foreground">
                                {option === "online" ? t.booking.payOnline : t.booking.payWithCash}
                              </span>
                              <span className="mt-0.5 block text-xs text-muted-foreground">
                                {option === "online"
                                  ? zeroDeposit
                                    ? t.booking.payOnlineNoDepositHint
                                    : t.booking.payOnlineHint
                                  : t.booking.payWithCashHint}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      {depositFree && (
                        <p className="mt-2 text-xs text-muted-foreground">{t.booking.airbnbNoDeposit}</p>
                      )}
                    </div>

                    <div className="rounded-2xl bg-muted/60 p-6">
                      {sqftAdjusted && verifiedSqft && (
                        <div className="mb-4 flex items-start gap-2 rounded-xl bg-primary/10 p-3 text-xs leading-relaxed text-foreground">
                          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                          <span>
                            {locale === "es"
                              ? `El precio se actualizó según los ${verifiedSqft.toLocaleString()} pies² verificados en los registros públicos del condado.`
                              : `Price updated based on the verified ${verifiedSqft.toLocaleString()} sq ft from public county records.`}
                          </span>
                        </div>
                      )}
                      {surcharge && breakdown.surcharge > 0 && (
                        <div className="mb-2 flex items-center justify-between gap-3 text-sm" data-testid="surcharge-line">
                          <span className="text-muted-foreground">{surchargeLabel(surcharge, locale)}</span>
                          <span className="font-semibold text-foreground">${formatPrice(breakdown.surcharge)}</span>
                        </div>
                      )}
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground">{t.booking.estimatedTotal}</span>
                        <span className="font-display text-xl font-bold text-foreground">${formatPrice(breakdown.total)}</span>
                      </div>
                      {/* Deposit line hides entirely when nothing is charged today. */}
                      {!noPaymentToday && (
                        <div className="mt-2 flex items-center justify-between">
                          {/* Rate comes from the live pricing config — the admin can change it. */}
                          <span className="font-semibold text-foreground">
                            {t.booking.depositDue} ({Math.round(pricing.depositRate * 100)}%)
                          </span>
                          <span className="font-display text-2xl font-extrabold text-primary">${formatPrice(deposit)}</span>
                        </div>
                      )}
                      <p className="mt-4 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
                        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-secondary" />
                        {payingCash ? t.booking.cashChosenNote : zeroDeposit ? t.booking.noDepositNote : t.booking.depositNote}
                      </p>
                    </div>

                    <Button
                      size="lg"
                      onClick={handlePay}
                      disabled={createBooking.isPending}
                      className="btn-press h-14 w-full rounded-full text-base font-semibold shadow-lg shadow-primary/25"
                    >
                      {createBooking.isPending ? (
                        <>
                          <Loader2 className="mr-2 h-5 w-5 animate-spin" /> {t.booking.processing}
                        </>
                      ) : noPaymentToday ? (
                        <>{t.booking.confirmBooking}</>
                      ) : (
                        <>
                          {t.booking.payDeposit} — ${formatPrice(deposit)}
                        </>
                      )}
                    </Button>
                    <p className="text-center text-xs text-muted-foreground">
                      {payingCash
                        ? t.booking.cashNoPaymentToday
                        : zeroDeposit
                          ? locale === "es"
                            ? "Sin pago hoy. El total se paga al completar su limpieza."
                            : "No payment today. Your total is due when your cleaning is complete."
                          : locale === "es"
                            ? "Pago seguro procesado por Stripe. No almacenamos los datos de su tarjeta."
                            : "Secure payment processed by Stripe. We never store your card details."}
                    </p>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {step < 4 && (
              <div className="mt-10 flex items-center justify-between border-t border-border pt-6">
                <Button
                  variant="ghost"
                  onClick={() => go(step - 1)}
                  disabled={step === firstStep}
                  className="btn-press rounded-full px-5"
                >
                  <ChevronLeft className="mr-1 h-4 w-4" /> {t.common.back}
                </Button>
                <Button
                  onClick={handleNext}
                  className="btn-press rounded-full px-8 font-semibold shadow-md shadow-primary/20"
                >
                  {t.common.next} <ChevronRight className="ml-1 h-4 w-4" />
                </Button>
              </div>
            )}

            {/* Tap to text — the line from Admin → Settings, shown on every step. */}
            {textHref && (
              <a
                href={textHref}
                data-testid="text-us"
                className="mt-6 flex items-center justify-center gap-2 rounded-2xl border border-dashed border-border px-4 py-3 text-sm font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary"
              >
                <MessageCircle className="h-4 w-4 shrink-0 text-primary" />
                <span>{textName ? t.booking.textUs.replace("{name}", textName) : t.booking.textUsGeneric}</span>
              </a>
            )}
          </div>

          {/* Sticky summary */}
          <aside className="lg:sticky lg:top-28 lg:self-start">
            <div className="rounded-3xl bg-foreground p-7 text-background shadow-2xl">
              <p className="text-xs font-semibold uppercase tracking-widest text-background/60">
                {t.booking.estimatedTotal}
              </p>
              <div className="mt-3 font-display text-5xl font-extrabold tracking-tight">
                <AnimatedPrice value={breakdown.total} />
              </div>
              <p className="mt-1 text-sm text-background/60">{t.quote.perCleaning}</p>
              <div className="mt-6 space-y-2.5 border-t border-background/15 pt-5 text-sm">
                <div className="flex justify-between">
                  <span className="text-background/60">{t.booking.service}</span>
                  <span className="font-medium">{serviceName}</span>
                </div>
                {date && time && (
                  <div className="flex justify-between">
                    <span className="text-background/60">{t.booking.dateTime}</span>
                    <span className="font-medium">
                      {date.toLocaleDateString(dateLocale, { month: "short", day: "numeric" })} · {time}
                    </span>
                  </div>
                )}
                {surcharge && breakdown.surcharge > 0 && (
                  <div className="flex justify-between gap-3">
                    <span className="text-background/60">{surchargeLabel(surcharge, locale)}</span>
                    <span className="font-medium">${formatPrice(breakdown.surcharge)}</span>
                  </div>
                )}
                {extras.length > 0 && (
                  <div className="flex justify-between">
                    <span className="text-background/60">{t.booking.extras}</span>
                    <span className="font-medium">{extras.length}</span>
                  </div>
                )}
                {!noPaymentToday && (
                  <div className="flex justify-between border-t border-background/15 pt-2.5">
                    <span className="text-background/60">{t.booking.depositDue}</span>
                    <span className="font-bold text-primary-foreground">${formatPrice(deposit)}</span>
                  </div>
                )}
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}

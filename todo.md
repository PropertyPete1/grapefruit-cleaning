# Grapefruit Cleaning Co. - Project TODO

## Brand & Design System
- [x] Process official logo (header, footer, favicon, OG images)
- [x] Design tokens in index.css (coral primary, green secondary, off-white bg, Inter/Plus Jakarta Sans)
- [x] Generate premium hero/gallery imagery
- [x] Glassmorphism header, soft shadows, rounded corners, scroll animations

## i18n / Bilingual (EN default, ES neutral Latin American)
- [x] i18n context with /en and /es URL subpath routing
- [x] Browser language detection on first visit + localStorage persistence
- [x] Language switcher in header/footer
- [x] Professional translations for ALL pages, forms, emails, metadata

## Pages (each in EN + ES)
- [x] Home (hero, trust signals, services cards, why choose us, quote teaser, testimonials carousel, CTA)
- [x] About
- [x] Services hub
- [x] Residential Cleaning
- [x] Commercial Cleaning
- [x] Airbnb Cleaning
- [x] Move In/Out
- [x] Deep Cleaning
- [x] Office Cleaning
- [x] Pricing
- [x] Gallery
- [x] Testimonials
- [x] FAQ
- [x] Contact (form w/ validation + emails)
- [x] Get a Quote (instant quote calculator wizard)
- [x] Blog (index + posts)
- [x] Privacy Policy
- [x] Terms of Service
- [x] Custom 404

## Instant Quote Calculator
- [x] Step wizard: cleaning type, bedrooms, bathrooms, sqft, pets, deep cleaning, move-out, oven, fridge, windows, laundry, garage, organization, frequency
- [x] Real-time animated price estimate with smooth transitions
- [x] Hand-off to booking flow

## Booking Flow (Airbnb-style)
- [x] Service selection step
- [x] Date/time calendar picker with available slots
- [x] Extras selection
- [x] Contact info step with validation
- [x] Review booking summary
- [x] Stripe deposit payment
- [x] Confirmation screen with booking reference
- [x] Bilingual confirmation emails (customer in chosen language + owner notification)

## Database Schema
- [x] bookings, customers, services, invoices, payments, employees, reviews, gallery items, coupons, blog posts, settings, contact messages

## Admin Dashboard
- [x] Dashboard overview (revenue, appointments, customers KPIs)
- [x] Appointments management
- [x] Customers CRM
- [x] Invoices
- [x] Payments
- [x] Employees
- [x] Calendar view
- [x] Statistics/Analytics
- [x] Reviews management
- [x] Gallery management
- [x] Services management
- [x] Pricing management
- [x] Coupons
- [x] Settings
- [x] Role-based access (admin only)

## SEO
- [x] Per-page titles + meta descriptions (EN/ES)
- [x] LocalBusiness / Service / FAQPage schema markup (JSON-LD)
- [x] Open Graph tags + OG image with logo
- [x] hreflang alternates, canonical URLs
- [x] sitemap.xml + robots.txt
- [x] Image alt text, lazy loading, Core Web Vitals

## Integrations
- [x] Stripe deposit payments (webdev_add_feature stripe)
- [x] Email sending (confirmation to customer + owner)

## QA
- [x] Vitest tests for pricing engine, booking, emails (13 tests passing)
- [x] Mobile responsiveness check
- [x] Both language checks on all pages

## Update Round 2 (fixed pricing, staff dashboard, real emails)
- [x] Replace pricing engine with fixed sq-ft tier pricing (Residential/Deep/Move-In-Out) in shared/pricing.ts
- [x] Update quote calculator to use tier pricing + custom quote path for 3500+ sqft residential
- [x] Update booking flow pricing + deposit to match tiers
- [x] Update Pricing page to display the exact tier tables (EN + ES)
- [x] Update service detail pages / homepage price mentions to match tiers (BASE_PRICES = tier-1 prices)
- [x] Update admin services/pricing module to show fixed tiers
- [x] Update vitest tests for new pricing engine
- [x] Staff role: extend user roles (admin/staff/user), staff dashboard with bookings list, calendar, schedule view
- [x] Staff management in admin (assign staff role / link employee to user account)
- [x] Gmail SMTP delivery via app password (replace Resend approach) — production mailbox is now grapefruitcleaningc@gmail.com over Gmail SMTP (a Microsoft mailbox was tried and abandoned; Microsoft has SMTP basic auth disabled on it)
- [x] Deposit-paid confirmation email sent via Gmail (bilingual, already triggered by Stripe webhook)
- [x] Reminder email 7 days before cleaning (only when booked ≥1 week out), bilingual
- [x] Reminder email 1 day before cleaning, bilingual
- [x] Scheduled reminder handler /api/scheduled/sendReminders with sent-tracking to avoid duplicates
- [x] Tests for reminder scheduling logic and Gmail transport fallback (38 tests + live SMTP verify)
- [x] Create daily Heartbeat cron for reminders (task_uid: jnGJSVTd5zwvu9vksDDRLm, daily 14:00 UTC / 9am CDT)
- [x] Real customer email delivery on deposit payment (via Gmail SMTP instead of Resend, bilingual)
- [x] Email owner + customer after Stripe webhook confirms deposit (Gmail SMTP + owner notification)
- [x] Test everything, checkpoint, deliver (38 tests pass, live SMTP verified, test email delivered, prod endpoint reachable, cron registered)

## Round 3 — bug reports
- [x] BUG: /staff on production shows the public site instead of the staff dashboard — root cause: OAuth callback lands at "/" and the locale redirect sent users to /en, losing the /staff destination. Fixed: intended path saved before login and restored after callback. (User is admin role, verified in DB.)

## Round 4 — address-based square footage verification
- [x] Research property data source for sqft lookup by US address (assessor/property APIs, feasibility, cost)
- [x] Test truly FREE sqft sources (county assessor open data, Regrid, other free APIs) per user request — user rejects paid/signup options
- [x] Find and test Bexar County (San Antonio) public GIS/appraisal endpoint returning living-area sqft by address — VERIFIED working, free, no key (maps.bexar.org ArcGIS, GBA field)
- [x] Server lookup resolves address automatically (Bexar GIS first); graceful unverified fallback outside coverage
- [x] Address field wired into quote calculator (optional, auto-fills + locks verified sqft) and booking flow (debounced live verification)
- [x] Server-side property lookup endpoint (booking.verifyProperty) returning verified sqft for an address
- [x] Compare customer-entered sqft vs verified sqft; auto-correct price tier server-side + bilingual notices in UI
- [x] Store verifiedSqft/sqftSource/sqftMismatch on booking record; badges in admin appointments view
- [x] Tests for verification logic (address parsing + live GIS lookup; 46 tests passing)
- [x] Send full address (street + city + ZIP) to verifyProperty; server ZIP-based Bexar coverage check (detectBexarCoverage: 100+ Bexar ZIPs + municipality list, ZIP wins over city)
- [x] Guaranteed unverified fallback for non-Bexar addresses — outside_coverage short-circuits before any GIS query, preventing false street-name matches
- [x] Tests for outside-coverage and ambiguous-address cases (Austin/Houston/Dallas ZIPs, ZIP-vs-city conflict, ambiguous "Main St"; 55 tests passing)
- [x] Quote wizard collects street + city + ZIP and passes all three to verifyProperty; handoff to Booking prefills city/zip

## Round 5 — Multi-county sqft verification (Comal, Guadalupe, Medina, Kendall)

- [x] Research/probe public GIS or appraisal-district endpoints for Comal County — CAD AGOL service verifies address; living-area sqft NOT published publicly
- [x] Research/probe public GIS or appraisal-district endpoints for Guadalupe County — same (address-verify)
- [x] Research/probe public GIS or appraisal-district endpoints for Medina County — same (address-verify; trailing-space situs_num handled)
- [x] Research/probe public GIS or appraisal-district endpoints for Kendall County — same (address-verify)
- [x] Refactor property.ts into a multi-county provider architecture with automatic county detection (ZIP/city → county)
- [x] Extend coverage maps: ZIP and municipality lists for all five counties
- [x] Update coverage tests + live lookup tests for each new county (68 tests passing, live CAD hits verified)
- [x] Update customer-facing copy: county-specific "address verified" notice in Quote + Booking (EN/ES)
- [x] Run full test suite, checkpoint, deliver

## Round 6 — Production-ready & plug-and-play

- [x] Audit site for all placeholder/demo/fake data (stats, testimonials, contact info, hardcoded copy)
- [x] Employee onboarding: admin form to add employee (name, email, phone, role) generating a secure invite link
- [x] Invite link flow: /staff/join/:token — employee signs in, token links their account to the employee record and grants staff role automatically
- [x] Invite management: pending/accepted status, copy link, resend/revoke invite
- [x] Invite email via Gmail SMTP sent to the new employee
- [x] Business settings module in admin: phone, email, service area/address, business hours, social links, homepage stats (clients/cleanings/years/rating)
- [x] Public site reads business settings via public endpoint (header, footer, contact page, JSON-LD, emails)
- [x] Remove fake homepage stats (500+ clients, 12,000+ cleanings, 5.0 rating) — settings-driven, section hidden when unset
- [x] Remove illustrative testimonials from public pages — show only real approved DB reviews; hide sections when none; public review-submission form added
- [x] Replace placeholder contact info everywhere ((555) 472-3384, hello@grapefruitcleaning.com) with settings values; emails say "reply to this email" when phone unset
- [x] Verify no seeded/test data in database tables — purged the one Stripe-test booking + its customer; all other tables empty
- [x] Tests for invite flow + settings endpoints; run full suite (77 tests passing); checkpoint & deliver

## Round 7 — About Us copy + configurable booking hours

- [x] Replace About Us page text with the new provided copy (EN) — content-only, no layout/design changes
- [x] Matching Spanish translation of the new About Us copy (site is bilingual)
- [x] Booking hours become settings-driven: default Mon–Fri 8:00–18:00, Sat 8:00–16:00, Sun closed
- [x] Sunday bookings blocked unless administrator manually enables them in settings
- [x] Admin Settings panel: per-day open/close times + closed toggle for booking schedule
- [x] Booking calendar + slot picker read schedule from settings (no other UI changes)
- [x] Server-side validation rejects bookings outside configured hours
- [x] Tests for schedule logic; run full suite; checkpoint & deliver (91 tests passing)

## Round 8 — GitHub export

- [x] Push the full project to a new GitHub repo named "grapefruit-cleaning" (private) under the user's account — https://github.com/PropertyPete1/grapefruit-cleaning (201 files, full checkpoint history)
- [x] Verify the push and deliver the repo link with hosting guidance (recommend built-in hosting + custom domain over Vercel)

## Round 9 — Admin-editable pricing, blog CMS, spam protection (user's "ROUND 8")

### Settings-driven pricing
- [x] pricing_config setting (JSON): tiers (residential/deep/moveinout), extras, frequency discounts, deposit rate
- [x] shared/pricing.ts: DEFAULT_PRICING fallback + zod parsePricingConfig() + calculateQuote(config param)
- [x] Server loads stored config for ALL price calculations (single source of truth, no client spoofing)
- [x] Public query booking.pricingConfig; Quote/Booking/Pricing/ServiceDetail read live prices (5-min staleTime)
- [x] Admin → Services becomes editable pricing panel (tier prices, extras, discounts, deposit rate, reset to defaults)
- [x] Tests: parse/fallback/override/deposit math

### DB-driven blog
- [x] blog_posts table (slug, bilingual title/excerpt/body markdown, coverImage, published, publishedAt)
- [x] Migrate hardcoded posts from en.ts/es.ts into DB seed rows; remove from translations (keep Dictionary type compatible)
- [x] Public queries content.blogPosts + content.blogPost(slug); Blog.tsx/BlogPost.tsx read from DB
- [x] sitemap.xml includes published post URLs in both locales
- [x] Admin → Blog module: list, bilingual create/edit dialog with markdown, publish toggle, delete

### Spam protection
- [x] Honeypot + min-fill-time on contact form and review form (silent server-side reject)
- [x] In-memory per-IP rate limiting on contact.submit, content.submitReview, booking.create (5/min)

### Housekeeping
- [x] README.md (stack, scripts, env vars, plug-and-play guide)
- [x] Delete client/public/__manus__/debug-collector.js and unused testimonials.items from en.ts/es.ts
- [x] Screenshots of /pricing, /en/quote, /admin/services, /admin/blog, /blog; full suite; single checkpoint

## Round 10 — Stale-chunk error fix
- [x] Fix "Uncaught SyntaxError: Unexpected token '<'" on /en: reload once on vite:preloadError (stale hashed chunks after deploy)
- [x] Serve 404 for missing /assets files instead of HTML SPA fallback
- [x] Harden clientIp() for contexts without req (test env)

## Round 11 — Blog cover image upload
- [x] Server: admin blog image upload endpoint (S3 via storagePut)
- [x] AdminBlog editor: upload button + preview alongside URL field
- [x] Test + checkpoint

## Round 12 — Stale-chunk error hardening
- [x] Diagnose why the reload hook didn't cover the 21:50 error (entry script vs dynamic import)
- [x] Strengthen recovery to cover the entry-script failure path
- [x] Verify, checkpoint, sync GitHub

## Round 13 — Verify third stale-chunk report against live watchdog build
- [x] Verify live production serves watchdog build and entry JS loads clean
- [x] Browser-verify /en?from_webdev=1 boots without console errors
- [x] Root cause: restore client/public/__manus__/debug-collector.js (deleted in Round 9; vite injects it in dev → HTML-as-JS SyntaxError in preview panel)
- [x] Fix admin dashboard monthly revenue query (ONLY_FULL_GROUP_BY error — alias month expression in GROUP BY/ORDER BY)

## Final Round — Sync merged audit code, migrate, verify, gallery upload, watermark
- [x] Pull merged main from GitHub (audit PR #1) without losing local state
- [x] Run migrations 0007 (expired status) + 0008 (slotConflict) via pnpm db:push before serving
- [x] Verify: pnpm check clean, vitest ~128 pass/1 skip, prod build clean, debug-collector.js present, preview clean
- [x] Smoke: pricing edit propagates + whole-dollar base prices; slot expiry ~60min; contact form; blog cover upload
- [x] Gallery image upload (same pattern as blog cover, URL fallback, bilingual, tests)
- [x] Watermark: no repo/config toggle exists — hosting-layer badge; removal via Management UI Settings → General (plan-dependent) — reported to user
- [x] Single checkpoint, publish, GitHub sync confirmed

## Round 15 — Mobile admin/staff nav drawer
- [x] Replace /admin mobile pill strip with hamburger + slide-out drawer (15 items, icons, active highlight, bilingual)
- [x] Review /staff mobile nav; apply drawer pattern if it has the same issue
- [x] Desktop sidebars unchanged; verify on mobile viewport; tests green

## Round 16 — Footer staff login link
- [x] Add a discreet "Staff login" link to the site footer (bilingual), linking to /staff

## Round 17 — Self-serve role management (Admin / Staff / No access)
- [x] Backend: admin.linkEmployeeUser extended with accessLevel (admin/staff) or unlink; safety guards: cannot demote yourself, cannot demote the last remaining admin
- [x] UI: Staff access dialog on Admin → Employees gains an access-level selector (Admin / Staff / No access)
- [x] Employee card shows access level (Admin vs Staff) when connected
- [x] Dialog copy updated to explain both roles
- [x] Promote Karyme to Admin — role now 'admin' in users table, card shows "Admin — grapefruit"
- [x] Tests: vitest coverage for promote/demote/last-admin guard/self-demotion guard (9 new tests, 144 total passing)
- [x] TS check + full suite green; single checkpoint; GitHub push

## Round 18 — Email failure visibility
- [x] Rebuild the cached SMTP transport on an EAUTH/535 failure so a credential change takes effect without waiting for a redeploy
- [x] Log which mailbox and host the transport actually connected as, each time it is built
- [x] Admin → Invoices resend toast shows the real SMTP error text instead of "email not configured"
- [x] Prove the Gmail transport from PRODUCTION: container booted 16:51:12Z, real resend of INV-MSS5FMO8-B473 logged the transport build and `[Email] Delivered to steven@lifestyledesignrealty.com`
- [x] PROJECT_NOTES.md corrected: current mailbox is grapefruitcleaningc@gmail.com via Gmail SMTP (Aug 19 2026), the old grapefruitclean.com Gmail is NOT dead, Microsoft SMTP abandoned
- [x] Standing rule recorded in PROJECT_NOTES.md: any "email is fixed" claim needs the production boot timestamp AND a real send through the production path — sandbox verification alone does not count
- [x] Hotmail-era values audited out of every environment and out of source, docs, and test fixtures
- [x] Deploy round: sync PR #13 (itemized balance invoices — named add-ons and custom lines), apply migration 0020 (invoices.lineItems, additive nullable text), force a genuine production restart, and prove the running commit is dea199a from production rather than the sandbox
- [x] Add GET /api/version returning the running build's commit SHA, boot timestamp, uptime, and branch, with the SHA stamped in at build time (scripts/write-build-info.mjs → shared/buildInfo.ts, since the deploy build context excludes .git)
- [x] Make /api/version uncacheable and cover it with tests (shape, SHA/short-SHA agreement, no-store, boot-time stability, uptime floor)
- [x] Add the email_log table (migration 0021): recipient, subject, email type, outcome (delivered/log_only/error/skipped), real SMTP error text, sending mailbox, invoice/booking ids, timestamp
- [x] Record every send attempt from deliverEmail, including failures and log-only fallbacks, via a dedicated emailLog module that degrades safely and never breaks a send
- [x] Tag each email flow with its type (balance_due, booking_confirmation, reminders, tips, deposit links, owner alerts, contact, iCal turnovers) and attach invoice/booking ids on balance sends
- [x] Add Admin → Email log page showing the last 50 attempts with outcome badges, the mail server's own error text, and a failure summary banner
- [x] Restrict the email log to admins (staff and ordinary users rejected) and cap the page size
- [x] Fix /api/version reporting commit "unknown" in production: the deploy image re-runs `pnpm build` without .git, so the stamper now falls back to the committed SHA instead of overwriting it, with a regression test that simulates a git-less build
- [x] Rename the /api/version SHA field to parentCommit (a commit cannot embed its own hash, so the stamped SHA is the parent of the deployed checkpoint), with a test guarding the name
- [x] Alert the owner when a transactional email logs a transport error or falls back to log-only, reusing the existing owner-alert path
- [x] Guard against recursion: an alert about email failure must never itself trigger an alert
- [x] Rate-limit failure alerts to at most 1 per hour; record suppressed repeats in email_log rather than sending them
- [x] Cover the guard, the rate limit, and suppression accounting with tests
- [x] Give the manual Create-invoice dialog the same itemization as the approval flow (add-on checklist at live catalog prices + named custom line items)
- [x] Store manual invoice line items as the same lineItems snapshot, itemized identically in the email and Stripe session
- [x] Reuse the approval flow's components and validation rather than forking the logic
- [x] Confirm from email_log whether the earlier resend to Steven was recorded as delivered (answer: table went live ~4h after that resend, so it holds no row for it)
- [x] Make manual invoices billable: mint a pay token and send the branded itemized payment-link email on create
- [x] Reuse the balance Stripe checkout path so a manual invoice's session carries its itemized lines
- [x] Resend works for manual invoices from the admin table, same as balance invoices
- [x] Manual invoices get the same automatic 3-day and 7-day reminders, stopping on paid
- [x] Guard booking-dependent assumptions: no deposit-credit line and no tip ask for manual invoices
- [x] Tests: manual invoice with items paid end to end, reminder fires on unpaid, reminder stops on paid, no tip ask after manual payment, resend uses the stored snapshot
- [x] Manual invoices become fully billable, reusing the balance machinery (Option B)
- [x] Itemization in the create dialog: shared InvoiceItemsEditor with the approval flow (add-ons at live prices + named custom lines)
- [x] On create: mint pay token, Stripe session, branded itemized email with payment link
- [x] Resend works for manual invoices, re-billing the stored snapshot
- [x] Manual invoices get the same 3/7-day reminder schedule, halting on paid/void
- [x] Guard: no deposit credit line and no booking fields in the manual email
- [x] Guard: no tip ask after a manual payment (no completed job behind it)
- [x] Full lifecycle tests in server/manualInvoice.test.ts (13 cases)
- [x] Homepage hero "From $89" was hardcoded; now derives from the live pricing_config
- [x] Added lowestBookablePrice() helper (tiered services only, custom-quote tiers excluded)
- [x] Swept EN/ES translations, SEO/JSON-LD, manifests, meta tags: no other hardcoded starting price found
- [x] Tests: server/lowestBookablePrice.test.ts (7 cases) pin the helper to the live config

## Round 20 — tip bug, payment receipts, re-booking nudges
- [x] TIP BUG: trace Daniel Murray's INV-MT0LDYJ6-7D0D settlement and show which gate blocked the tip email
- [x] Fix the tip trigger for future payments (do NOT send Daniel a late tip email)
- [x] Regression test using that payment's exact shape
- [x] PAYMENT RECEIPT: branded bilingual "Payment received" email with itemized breakdown for every paid invoice (balance + manual)
- [x] Decide receipt/tip composition so the customer gets one coherent message, not two overlapping ones
- [x] RE-BOOKING NUDGES: first nudge ~3-4 weeks after last completed cleaning, monthly at most thereafter
- [x] Nudge guard: never more than one marketing email per customer in any 21-day window
- [x] Nudge guard: never send to customers with open unpaid invoices
- [x] Nudge guard: skip customers with an upcoming booking
- [x] One-click unsubscribe, honoured permanently, required for marketing email
- [x] All nudge sends logged to email_log with type "marketing"
- [x] Wire nudges into the existing daily cron
- [x] Deploy with genuine restart, /api/version proof, customer journey summary
- [x] Tip bug: trace why Daniel Murray's settled balance sent no tip email (gate: booking still `confirmed`)
- [x] Fix: settling a balance completes a still-open booking, then the tip ask proceeds
- [x] Regression test using that payment's exact shape (admin-kind booking, confirmed, paid balance)
- [x] Payment receipt email: branded, bilingual, itemized, for balance AND manual invoices
- [x] Receipt on every settle path: webhook, return page, admin mark-paid
- [x] Re-booking nudges: cadence rules (24d first, 30d repeat, 21d hard floor, max 6)
- [x] Nudge exclusions: unsubscribed, upcoming booking, open invoice, no email, never completed
- [x] One-click unsubscribe route + branded bilingual confirmation page, honoured forever
- [x] Nudges logged to email_log as type "marketing"; sweep runs last on the daily cron
- [x] Migration 0023: marketing consent + nudge tracking columns on customers
- [x] Daniel GFC-WH33YS: already completed with correct service date (2026-08-19); no tip email fired, row left untouched
- [x] Daniel's projected first re-booking nudge: 2026-09-12
- [x] Data-inconsistency checks: paid invoices on non-completed bookings, invoices with dead pay links, customers with no email
- [x] Weekly owner digest (Mondays): email counts by type with delivered/failed, sub-threshold failures, upcoming nudges next 7 days with names, inconsistencies, totals
- [x] Daily inconsistency check folded into the existing owner-alert path (silent when clean)
- [x] Digest can be sent on demand: Admin -> Email log -> "Send report now" (platform cron refuses to register NEW jobs, so an automated one-shot was not possible; button is the reliable path)
- [x] Turnover scheduling email sends ALWAYS on auto-book, regardless of perCleanEmails
- [x] Dedupe: one scheduling email per reservation, not per placement retry
- [x] Dedupe must still notify on a genuine date CHANGE, with the new date
- [x] Cancellation notice to host when a dropped reservation cancels its cleaning
- [x] Cancellation alert to owner through the existing owner-alert path
- [x] Both cancellation emails logged to email_log
- [x] Keep cancellation safety rules untouched: confirmed-only, future-only, never override a human

## Round: brain read API deploy (PR #14)
- [x] Fast-forward stale checkout (66f0d82) to origin/main f17c742 -- 18 commits behind, NOT 2 as handoff said
- [x] Verify tree byte-identical to github/main before any checkpoint
- [x] tsc clean, 1169 passed / 1 skipped, brain route tests 20/20, build clean
- [x] Deploy PR #14 to production
- [x] Verify live /api/brain/ping returns 503 before the token is set
- [x] BRAIN_READ_TOKEN saved by owner in Settings -> Secrets (value never seen by me)
- [x] Explicit redeploy after the env change (env-only checkpoint reports "no changes" and keeps the old process)
- [x] BRAIN_READ_TOKEN saved to this project's env via the secrets card; validated by a live credential test (real token -> 200 with the business line; near-miss and embedded-space corruptions -> 401)
- [x] Confirm rest of CRM unaffected: site 200, booking flow, admin
- [x] Write methods on /api/brain/* return 405 with Allow: GET, HEAD (was falling through to the SPA catch-all as 200)
- [x] 405 test coverage: namespace regex scope, every write verb, GET/HEAD pass-through, refusal without consulting the token
- [x] Add GET /api/version/env-visibility: value-safe probe (defined / coarse length bucket / whitespace flag) to tell "secret not injected" from "injected but mismatched"
- [x] Verified from production: env-visibility defined:true; no/wrong bearer -> 401; correct bearer -> 200 {"ok":true,"business":"Grapefruit Cleaning Co."}; /api/brain/customers returns 4 real rows with no email/phone/address in the bulk shape (confirmed by DB cross-check that those columns ARE populated)

## Production money audit, outage recovery, and homepage entry price
- [x] Trace every dollar figure shown on the public homepage and Admin Dashboard to its frontend field, backend query, and database/config source
- [x] Reconcile every production payment and invoice against bookings and live Stripe records; identify the missing $170 Daniel settlement and the unrecorded/expired $80 Steven balance
- [x] Audit scheduled-run history, email-log continuity, and inconsistent booking/invoice/payment states; run the current read-only daily health check and capture its output
- [x] Report all audit findings to the owner before changing code or production data
- [x] Confirm the homepage $89 is hardcoded in the restored production snapshot and the current GitHub implementation derives it from the cheapest reachable live pricing tier
- [x] Confirm EN/ES share the config-driven value and SEO/JSON-LD contains no stale numeric $89 amount
- [x] Apply restored schema migrations 0014-0024 and verify the application database is structurally current
- [x] Run type check, complete tests, production build, genuine restart, one checkpoint, /api/version proof, and live EN/ES verification
- [x] Preserve Daniel/Steven financial mismatches for a separate controlled data-recovery action; do not fabricate restored rows

## Stripe-backed reconciliation, schedule recovery, and email correction
- [x] Re-query live Stripe for Daniel/INV-MT0LDYJ6-7D0D and Steven/INV-MSS5FMO8-B473, including successful charges, amount, timestamp, refunds, disputes, Checkout Sessions, PaymentIntents, and metadata
- [x] Stop and report before any database write if Stripe shows a missing charge, refund, dispute, amount mismatch, or other unexpected evidence
- [x] Capture database before-state for every booking, invoice, payment, and customer row considered for repair
- [x] Restore only rows conclusively proven by Stripe; add an auditable repair-origin note to every restored/updated record and show before/after
- [x] Recreate the daily reminder and hourly iCal schedules from PROJECT_NOTES.md; verify enabled state and real future next_execution_at values
- [x] Restore Daniel booking GFC-WH33YS, invoice INV-MT0LDYJ6-7D0D, and the verified $170 Stripe balance payment; preserve Stripe timestamps/ids and label every touched row with repair origin
- [x] Leave Steven invoice INV-MSS5FMO8-B473 unpaid and create no $80 payment row because Stripe proves no successful balance charge
- [x] Audit every Steven booking, including manual and iCal auto-booked turnover rows, dates, statuses, completion state, and tied invoices before creating any invoice or sending any customer email
- [x] Report Steven audit findings to the owner before any new billing/customer-send action
- [x] Audit every `users.email` reader and classify it as login identity, admin/staff display, owner notification recipient, or customer-facing output
- [x] Preserve an existing manually managed `users.email` across later OAuth sign-ins while still assigning provider email to new users
- [x] Add regression tests proving login remains keyed by `openId` and a later provider email cannot overwrite an existing stored email
- [x] Update Karyme’s admin row to `Grapefruitcleaningc@gmail.com` without changing `openId`, role, or login method
- [x] Document in PROJECT_NOTES.md that Manus `openId` is the login key and `users.email` is display/notification data protected from provider overwrite after initial creation
- [x] Verify footer, contact page, and LocalBusiness JSON-LD use the live business_email setting; fix any hardcoding/cache issue and prove EN/ES production rendering
- [x] Run the read-only daily health check after repairs and capture exact output
- [x] Run type check, full tests, production build, genuine restart, one checkpoint, /api/version proof, and live-page verification
- [x] Push checkpoint 94c10a0 and the new repair checkpoint to GitHub after authentication is restored

## Dynamic bilingual add-on catalog — audit and build plan only
- [x] Audit hardcoded `EXTRA_IDS`, pricing config, booking validation/persistence, instant totals, and deposit computation for all existing 9 add-ons
- [x] Audit invoice line-item snapshots, approval adjustments, manual invoice checklist, Stripe checkout lines, receipts, reminders, marketing, and bilingual email consumers
- [x] Inspect production pricing_config, bookings, invoices, and historical line-item snapshots to quantify the exact existing-data migration surface
- [x] Design a dynamic catalog schema supporting categories, EN/ES name/description/note, fixed/starting-at/custom-quote pricing, sort order, enable/disable, add/remove, and immutable stable identifiers
- [x] Provide the exact migration plan for the existing 9 add-ons with current prices and no customer-visible change
- [x] Provide the historical-invoice compatibility plan so existing snapshots render unchanged even if catalog records are later renamed, disabled, repriced, or removed
- [x] Translate every new category, option, description, and pricing note from the approved spec into natural Spanish
- [x] Provide phased implementation, test, rollout, rollback, and data-verification plans before writing application code or applying schema changes

## Dynamic bilingual add-on catalog — approved implementation
- [x] Add additive cents columns/helpers with legacy-dollar dual reads/writes and exact deposit rounding
- [x] Add dynamic category, add-on, and booking snapshot tables with exact existing-nine seed and the approved new bilingual catalog rows
- [x] Add catalog-v2 feature flag and legacy fallback so rollback remains a settings change rather than a schema rollback
- [x] Build admin category/add-on CRUD with bilingual validation, sorting, enable/disable, soft archive, pricing modes, and safe hard-delete only for unused drafts
- [x] Convert Pricing, Quote, Booking, and Pay Deposit to the enabled catalog with Base Service, Selected Add-Ons, Add-On Subtotal, Final Total, and may-vary notes in EN/ES
- [x] Persist immutable booking add-on snapshots and dual-write legacy IDs without changing any existing booking or invoice presentation
- [x] Upgrade booking confirmations/reminders and the admin invoice checklist to snapshot-driven bilingual add-ons with no double charge
- [x] Add version-2 invoice snapshots with cents, bilingual names, source, and price mode while preserving every version-1 historical line exactly
- [x] Keep starting-at/custom-quote listed starting prices deposit-eligible; require admin confirmation for every additional amount and never auto-charge it
- [x] Add focused migration, cents, catalog CRUD, EN/ES UI, snapshot, approval, Stripe, email, receipt, marketing non-regression, and rollback tests at each stage
- [x] Apply migrations only after parity pre-check; prove existing-nine price parity, no existing money-row changes, idempotent db:push, and flag-based rollback
- [x] Run full tests, tsc, production build, responsive EN/ES smoke tests, genuine restart, checkpoint, and /api/version proof
- [x] Reauthorize GitHub CLI after the denied device attempt, push checkpoint 211d9b16 to `PropertyPete1/grapefruit-cleaning`, and prove local/deploy/GitHub refs match
- [x] Record the seven approved interpretation choices in the final report

## Critical production email-delivery incident
- [x] Capture masked production `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, and `GMAIL_USER`; prove the running transporter’s resolved mailbox and connection identity
- [x] Run SMTP verify inside production and send one real production-path test email to peter@lifestyledesignrealty.com; capture accepted/rejected and raw transport result
- [x] List every `email_log` row since 2026-08-25 with timestamp, type, recipient, outcome, mailbox, and exact transport error
- [x] Reconcile booking/invoice events against email_log to detect missing trigger execution, swallowed delivery failures, and owner-alert attempts that shared the failed transport
- [x] Fetch fresh production EN/ES contact/footer/JSON-LD through public and custom-domain paths; record each exact rendered address and trace any mismatch to setting, cache, CDN, or bundle source
- [x] Report all findings from items 1–5 to the owner before any repair
- [x] Fix every confirmed SMTP, trigger, logging, owner-alert, public-email, and cache defect with regression tests
- [x] If recovery reverted SMTP identity, add a daily health-check assertion that the resolved SMTP mailbox matches the intended mailbox and alerts on mismatch
- [x] Run full tests, TypeScript, production build, genuine restart, checkpoint, `/api/version` proof, and GitHub sync
- [x] Rerun production SMTP verify/send, email-log query, EN/ES public-page proof, and daily health check; show one delivered production test row

## Offline payment recording — cash, Venmo, Zelle, check, other
- [x] Audit and report what current booking/invoice “completed” or “paid” actions write, whether any non-Stripe payment path exists, and the exact live completed-but-unpaid invoice before building
- [x] Design additive payment audit fields and an atomic admin-only offline settlement path with amount, method, tip, note, date, recorder identity, and recorded timestamp
- [x] Add Admin → Invoices “Record offline payment” UI with optional customer receipt defaulting on
- [x] Write real offline payment and tip rows, settle invoice and open booking consistently, stop reminders/payment-link chasing, and preserve optional receipt behavior
- [x] Separate Stripe and offline revenue in reporting while including both in totals, and exclude offline rows from Stripe reconciliation
- [x] Add regression tests for admin authorization, idempotent/atomic settlement, tip recording, receipt choice, reminder stopping, audit fields, and Stripe/offline revenue separation
- [x] Apply migration after schema review; run focused and full tests, TypeScript, production build, genuine restart, checkpoint, `/api/version` proof, automated UI contract verification (authenticated visual check waived by owner), and GitHub sync
- [x] Identify the current $300 cash + $20 cash-tip case: owner confirmed those customers were never entered in this system, so no matching invoice exists and no live financial row should be created
- [x] Preserve the out-of-system cash transaction as out of scope; do not fabricate a customer, booking, invoice, payment, or tip record

## Brain write API — PR #16 deployment
- [x] Synchronize the shared project with latest GitHub `main` containing merged PR #16 without overwriting concurrent changes
- [x] Audit the five write routes, authorization contract, unknown-route handling, and migration 0030 before deployment
- [x] Apply migration 0030 with production before/after checks and confirm `pnpm db:push` becomes a no-op
- [x] Generate a strong random `BRAIN_WRITE_TOKEN`, store it only in managed Secrets, and retain only a masked first/last-four fingerprint for delivery
- [x] Confirm `PUBLIC_BASE_URL` is defined correctly without exposing unrelated secret values
- [x] Run focused and full tests, TypeScript, production build, genuine restart, checkpoint, and `/api/version` proof
- [x] Prove all five production write routes return 401 with no token and the read token, then return a real non-mutating/validation-safe response with the write token
- [x] Prove an unknown production `POST /api/brain/*` route returns 404 `{\"error\":\"unknown brain route\"}`
- [x] Confirm production data integrity and synchronize the final deployed revision to private GitHub main

## Brain write API — current production evidence recheck
- [x] Capture current live `/api/version` and prove its deployed parent includes merged PR #16
- [x] Query production schema and prove `invoices.issuedVia` from migration 0030 is present
- [x] Prove `BRAIN_WRITE_TOKEN` is defined, differs from `BRAIN_READ_TOKEN`, and report only its first/last four characters
- [x] Re-run all five production write routes with no token, read token, and write token using non-mutating validation payloads
- [x] Report the four requested facts from fresh production evidence, not prior-session memory

## Grapefruit brain — secure write-token handoff
- [x] Inspect the Grapefruit brain container’s current environment, launch configuration, permissions, and source support for `GRAPEFRUIT_WRITE_TOKEN` without exposing values
- [x] Fast-forward the Grapefruit brain from `329625d` to approved `0f17b3e` (merged PR #99), run its focused/full tests and build, and preserve rollback evidence
- [x] Transfer the existing CRM `BRAIN_WRITE_TOKEN` directly into `/srv/grapefruit-brain/app.env` as `GRAPEFRUIT_WRITE_TOKEN`, preserving mode `0600`
- [x] Record the new allowed environment name and change evidence in the cloud-computer `AGENTS.md` without recording the secret
- [x] Recreate or restart only `grapefruit-brain` with the updated env while preserving image, mounts, loopback binding, restart policy, and business isolation
- [x] Prove masked token alignment, CRM write authorization, Grapefruit brain HTTPS health, container health, SQLite integrity, and environment isolation

## Properties and iCal turnovers — production scheduling incident
- [x] Prove from the live production admin bundle and route tree whether the Properties nav item/page exists in the deployed build
- [x] Query every production property with masked iCal URL, address, auto-book settings, last sync status/time/error, and determine whether Steven’s 2208 Schriber St record survived recovery
- [x] Inspect `hourly-ical-sync` and `daily-booking-reminders` registration, enabled state, next execution, last execution, and recent successful/failed run history
- [x] Query every auto-booked turnover and compare database records with the exact admin Calendar data source to classify sync failure versus display failure
- [x] Report all four production findings to the owner before any repair or manual feed sync
- [x] Restore only confirmed Properties, schedule, sync, or calendar defects; do not fabricate the lost Steven property because the owner will add its feed in Admin after deployment
- [x] Add daily health findings for properties whose iCal feed has not synced successfully in 24 hours and for missing, disabled, or stale critical cron jobs
- [x] Add regression tests, run TypeScript/full suite/build, publish with genuine restart, and prove `/api/version`
- [x] Verify the live Properties route and healthy schedule/health behavior without creating records; provide the owner the exact post-deploy steps to add Steven’s feed, sync it, and confirm turnovers in Calendar
- [x] Synchronize the final deployed revision to private GitHub main and document the production schedule safeguards

## Booking flow — slot holds, duplicate step, scroll, hours, and end-to-end audit
- [x] Audit production slot occupancy and count every unpaid/incomplete booking older than the intended 10–15 minute checkout hold window
- [x] Trace checkout creation/payment-confirmation semantics and prove why an abandoned checkout blocks a slot indefinitely today
- [x] Trace admin delete/cancel behavior, slot-conflict persistence, and prove why deleted/cancelled bookings may fail to release availability
- [x] Trace the repeated cleaning-type question to its exact EN/ES booking steps and state handoff
- [x] Trace step-transition scroll behavior on mobile and desktop and identify why new steps retain bottom-page position
- [x] Report the current booking-hours cutoff, setting source, duration/lead-time rules, and last valid start-time calculation before changing it
- [x] Walk the full live EN/ES booking flow on mobile and desktop without completing payment; classify all additional findings by severity
- [x] Report causes and production findings for all five items before any code, setting, schedule, or booking-data repair
- [x] Implement a bounded 10–15 minute checkout hold that expires automatically; create confirmed bookings only after successful payment
- [x] Make admin cancellation/deletion release slot occupancy immediately and preserve audit/history safety
- [x] Add a safe one-time sweep for existing stale unpaid/incomplete holds and report the exact number released
- [x] Remove the redundant cleaning-type question while preserving the first answer through checkout
- [x] Reset scroll to the top on every booking-step transition on mobile and desktop
- [x] Open availability through 7:00 PM using estimated duration, lead-time, and admin-editable booking hours in Services & Pricing
- [x] Add daily health findings for unpaid/incomplete bookings older than the hold window
- [x] Add regression tests for abandoned-hold release, admin cancel/delete release, expired-slot rebooking, 7:00 PM duration cutoff, scroll reset, and EN/ES flow state
- [x] Run TypeScript, full suite, production build, genuine restart, checkpoint, `/api/version` proof, and GitHub synchronization
- [x] Re-walk the live EN/ES flow on mobile and desktop after deployment and verify slot release, prices, add-ons, deposit math, validation, and confirmation handoff
- [x] Fix the deployed five-minute Heartbeat callback so the job uses `/api/scheduled/checkoutHolds` and returns the cron-only JSON handler instead of a 200 SPA HTML shell; successful JSON run proven

## Booking rescheduling and Grapefruit link-preview branding
- [x] Audit existing booking state transitions, admin cancellation/completion, iCal-driven moves, slot release/claim, reminders, assignments, invoices/deposits/add-ons, and email logging before building
- [x] Audit the current real Karyme booking state without changing it and identify how an unknown-time move to tomorrow can be represented safely
- [x] Audit live production favicon, apple-touch-icon, PWA manifest icons, `og:image`, `twitter:card`, and every referenced asset across public, admin, and staff routes
- [x] Report the existing reusable machinery, exact favicon cause, additive schema/migration plan, rollout/rollback plan, and test matrix before implementation
- [x] Add atomic admin rescheduling for exact date/time and date-only pending-time moves with optional reason/note, immediate old-slot release, new-slot claim, and full audit attribution
- [x] Add customer reschedule-request links and bilingual propose/approve/counter workflow without allowing direct self-booking
- [x] Update admin Calendar and cleaner/staff views for moved and pending-time jobs; notify assigned crew when a job moves
- [x] Send bilingual customer confirmation and owner/customer-request alerts for every move, log every attempt in `email_log`, and keep reminders anchored to the new schedule
- [x] Preserve booking identity, deposit, invoice, payment, pricing, add-ons, and snapshots unchanged through every reschedule
- [x] Enforce lead time, duration, 7 PM close, conflict, checkout-hold, iCal ownership, cancellation, and completed-job guards
- [x] Add daily health findings for upcoming pending-time bookings and stale unanswered customer reschedule requests
- [x] Replace missing/platform branding with Grapefruit favicon, Apple touch icon, PWA icons, Open Graph image, and Twitter metadata on all public/admin/staff routes
- [x] Add focused migration, authorization, atomicity, conflict, pending-time, reminder, email, staff, customer workflow, audit, icon, manifest, and metadata regression tests
- [x] Run complete tests, TypeScript, production build, genuine restart, checkpoint, `/api/version` proof, and GitHub synchronization
- [x] Verify live admin/customer/cleaner rescheduling behavior without altering commercial records, and fetch every deployed icon/manifest/social-preview asset from all production domains

## PR #17 deployment — admin dialog scrolling and invoice property details
- [x] Pull latest GitHub `main` first and prove merged commit `1f20373` is present without overwriting concurrent project changes
- [x] Confirm PR #17 contains the admin dialog scrolling fix, invoice-row property details, and the expected new regression coverage
- [x] Run TypeScript, the complete Vitest suite, and a production build with no migration or environment changes
- [x] Save one deployment checkpoint to trigger a genuine production restart
- [x] Fetch production `/api/version`, prove a fresh boot timestamp, and confirm the running build contains commit `1f20373`
- [x] Confirm private GitHub `main`, the managed project revision, and the deployed feature revision are synchronized

## Urgent Karyme fresh-login access incident
- [x] Read-only audit every production user matching Karyme by known openId and all historical/current email variants, with masked identity, role, and timestamps
- [x] Determine whether yesterday’s fresh OAuth login created a duplicate customer-role row and confirm whether that row owns any dependent activity
- [x] Trace the exact OAuth callback and user-upsert path, including lookup key, differing-provider-email behavior, role preservation, and the row selected for yesterday’s login
- [x] Report the complete user-row and OAuth findings to the owner before any code or production-data write
- [x] Fix only the confirmed identity-resolution root cause so Karyme resolves to her original admin row by openId without broadening authorization
- [x] Safely merge/remove any confirmed duplicate row only after proving it has no dependent activity; preserve the original admin identity row, role, activity links, and manually managed email while rekeying it to the current provider openId
- [x] Add a regression test proving a differing provider email on fresh login reuses the same row and preserves its role
- [x] Extend the daily health check to flag case-insensitive duplicate user emails and any explicitly expected administrator who lacks the admin role
- [x] Run focused tests, TypeScript, the complete suite, and production build; no schema migration was required
- [x] Deploy with a genuine production restart, prove `/api/version`, synchronize private GitHub main, and provide Karyme the logout/login `/admin` confirmation steps
- [x] Karyme logs out, signs back in through `/admin`, and confirms the Admin dashboard loads instead of `/admin/no-access`

## PR #18 deployment — calendar and Airbnb fixes
- [x] Pull latest GitHub `main` first and prove merged PR #18 commit `ffae63f` is present
- [x] Confirm the release covers cancelled-booking calendar removal, day-click panel, unified Airbnb color, iCal feed-date synchronization, and duplicate-feed protection
- [x] Confirm the pulled range contains no database migration or environment-variable changes
- [x] Run TypeScript, the complete Vitest suite, production build, and non-mutating preview smoke checks
- [x] Save a deployment checkpoint and publish it with a genuine production restart
- [x] Fetch production `/api/version`, prove a fresh boot timestamp, and confirm the running build contains PR #18
- [x] Verify the production calendar/Airbnb release non-destructively and confirm managed source remains aligned with private GitHub `main`

## PRs #18–#20 deployment — calendar, pricing, and payments
- [x] Pull latest GitHub `main` first and prove merged PRs #18, #19, and #20 are present
- [x] Inspect migration 0033 and verify its seven additive nullable columns before applying it
- [x] Apply migration 0033 only, then prove the applied journal record exists in `__drizzle_migrations`
- [x] Run TypeScript, focused release regressions, the complete Vitest suite, and a production build
- [x] Save a release checkpoint and publish with a genuine production restart; do not change any environment values
- [x] Fetch production `/api/version` and prove the fresh running build contains the merged release
- [x] Fetch live EN and ES pricing pages and prove Residential opens at $79.99 below 600 sq ft, not $67.99
- [x] Confirm private GitHub, managed source, and the production-tracked release are synchronized

## PR #21 deployment — grandfathered pricing, apartment sqft, and tier editor
- [x] Pull latest GitHub `main` first and prove merged PR #21 is present
- [x] Inspect migration 0034 and verify all additions are nullable with no backfill before applying it
- [x] Apply migration 0034 only, then prove the applied journal record exists in `__drizzle_migrations`
- [x] Run focused PR #21 regressions, TypeScript, the complete Vitest suite, and a production build
- [x] Save a release checkpoint and publish with a genuine production restart; do not change environment values
- [x] Fetch production `/api/version` and prove the fresh running build contains merged PR #21
- [x] Confirm private GitHub, managed source, and the production-tracked release are synchronized

## PR #22 deployment — returning-customer plans, reviews, booking picker, and messaging
- [x] Pull latest GitHub `main` first and prove merged PR #22 is present
- [x] Inspect migration 0035 and verify its nullable column and zero-backfill production precondition
- [x] Apply migration 0035 only, then prove the applied journal record exists in `__drizzle_migrations`
- [x] Run focused PR #22 regressions, TypeScript, the complete Vitest suite, and a production build
- [x] Save a release checkpoint and publish with a genuine production restart; do not change environment values
- [x] Fetch production `/api/version` and prove the fresh running build contains merged PR #22
- [x] Fetch live EN and ES pricing pages and prove one-time pricing, no frequency toggle, and the returning-customer savings note
- [x] Confirm private GitHub, managed source, and the production-tracked release are synchronized

## PR #23 deployment — included add-on guards and exact cents totals
- [x] Pull latest GitHub `main` first and prove merged PR #23 is present
- [x] Confirm the merged range has no migration or environment-file changes
- [x] Run focused duplicate-add-on and cents-total regressions, TypeScript, the complete Vitest suite, and a production build
- [x] Save a release checkpoint and publish with a genuine production restart; do not change environment values
- [x] Fetch production `/api/version` and prove the fresh running build contains merged PR #23
- [x] Open the live quote flow, choose Deep Cleaning, and prove its Deep cleaning add-on reads Included and cannot be selected
- [x] Confirm private GitHub, managed source, and the production-tracked release are synchronized

## PR #26 deployment — manual invoice address and custom booking price
- [x] Pull latest GitHub main first and prove merged PR #26 (`7b572e99`) is present
- [x] Review migration 0036: seven nullable additive columns, no backfill; verify no target columns or journal record exist in production
- [x] Apply committed migration 0036 through the normal Drizzle migration workflow and verify all seven columns plus the exact journal record
- [x] Run focused manual-invoice-address and custom-price regressions, TypeScript, full Vitest suite, and production build
- [x] Save the validated release checkpoint and deploy with a genuine production restart, without environment or customer-data changes
- [x] Prove the fresh production build through `/api/version` and reconfirm the migration in `__drizzle_migrations`
- [x] Synchronize the final deployment checkpoint with private GitHub main and the managed remote

Production proof: release checkpoint `e06e3f04` serves PR #26 parent `7b572e99fd867c01faffdfcd1a5da6b6a9ea4326`; all three domains report production environment, builtAt `2026-11-09T02:04:13.053Z`, and fresh startedAt `2026-11-09T02:06:13.467Z`. EN/ES home, booking, admin, and invoice route shells return 200. Migration 0036 journal id `9031372`, created_at `1794185608374`, hash `aaae787aee327bd829434ea76f24cdc142d4649e0bc4138081e3eb016bc507a0` matches the committed SQL. All seven columns are nullable; the 42 existing bookings and 46 invoices retained NULL values in the new fields after migration. Focused 46 tests and full 1,796 tests passed (4 skipped); TypeScript and production build passed. No upstream application code, environment values, or customer records were modified in this deployment round.

## PR #27 deployment — holiday / surge pricing
- [x] Restore the preserved project under the new preview manager, confirm a clean working tree, then pull latest GitHub main first (`573b1bdc6eb76393bf79d833f932731978e738a1`)
- [x] Inspect committed migration 0037 and read-only production preconditions: seven target columns absent; surge_pricing absent; journal current through 0036
- [x] Validate exact committed 0037 SQL in an isolated schema copy, then apply only 0037 through `pnpm db:push`
- [x] Prove all seven nullable columns and the exact migration journal record: id `9061372`, created_at `1798149422103`, SHA-256 `070f483e364e0ab796f94644ede84a1bfb92a0a079d9ad24f6f7b9c05518b55f`
- [x] Confirm both surge ranges seeded and all 62 existing bookings unchanged; all six new booking surcharge fields remain NULL (no backfill)
- [x] Validate 37 focused surcharge tests, clean TypeScript, full suite 1,835 passed / 4 skipped, and production build
- [x] Save the deployment checkpoint, publish and prove a genuine fresh production restart with `/api/version`
- [x] Open live EN and ES residential quotes for 2026-12-25 and verify the separate +50% holiday-rate line, without submitting a quote or booking
- [x] Reconfirm production journal, unchanged bookings, and GitHub/managed-source alignment

Pre-release production version: PR #26 parent `7b572e99fd867c01faffdfcd1a5da6b6a9ea4326`, startedAt `2026-12-18T13:40:08.690Z`. No existing booking, invoice, payment, or customer record was manually changed. Migration 0037 only adds nullable fields and inserts the surge_pricing setting with INSERT IGNORE.

Production proof: functional checkpoint `d3aed79c9bc8215de8770f8a1f1acfd831f069b6` deployed successfully; all three production domains report parentCommit `573b1bdc6eb76393bf79d833f932731978e738a1`, builtAt `2026-12-25T19:03:38.516Z`, fresh startedAt `2026-12-25T19:05:12.171Z`, env production. Direct uncached curl returned HTTP 200; deployment logs confirm the new server startup. Live EN `/en/quote` and ES `/es/cotizacion` both selected residential cleaning and `2026-12-25`, showing separate `Christmas & New Year's rate (+50%)` / `Tarifa de Navidad y Año Nuevo (+50%)` lines for $45, above the current live $89.99 base, total $134.99 (1 bed / 1 bath / 500 sqft, no add-ons). No customer details entered or submission performed. Post-deploy journal matches the SQL hash, all seven fields nullable; all 62 bookings are unchanged and retain NULL surcharge snapshots. Local source, managed origin/main and GitHub main matched functional checkpoint d3aed79 before this final tracking-only commit.

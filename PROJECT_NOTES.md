# Grapefruit Cleaning Co. — Build Notes (internal)

## STATE OF PLAY — end of Aug 19, 2026
Five things shipped today. Together they close a loop that had been open for weeks: email works, and more
importantly it is now *observable*, so the next failure announces itself instead of surfacing as a customer
saying they never got a link.

| Area | Where it lives | What to know |
|---|---|---|
| Email transport | `server/emails.ts` | Gmail (grapefruitcleaningc@gmail.com) over SMTP 465, proven by a real production send — see the section below. |
| Deploy proof | `GET /api/version` | Returns `parentCommit`, boot time, build time, branch, env. REPLACES bundle fingerprinting; every deploy report quotes it. |
| Email log | `email_log` table, Admin → Email log | Every send attempt: recipient, subject, type, outcome, mail-server error text, related invoice/booking. Records from Aug 19 ~22:00Z forward — nothing earlier exists, and nothing was backfilled. |
| Failure alerts | `server/emailLog.ts` | A transport error or log-only fallback emails the owner. Capped at 1/hour, read from the DB so multiple instances share the cap, with a re-entrancy latch so an alert can never alert about itself. Suppressed failures are counted into the next alert. |
| Itemized invoices | `shared/invoiceItems.ts`, `client/src/pages/admin/InvoiceItemsEditor.tsx` | Add-ons at live catalog prices plus named one-off lines, snapshotted at issue time. ONE shared editor serves both the balance-approval and manual-create dialogs. |
| Billable manual invoices | `issueManualInvoice()` in `server/balance.ts` | Manual invoices mint a pay token, build a Stripe session, email a branded itemized link, accept resends, and get the same 3/7-day reminders. |

Current recovery verification: 1190 tests passing, 5 skipped. Migrations applied through 0025.

## BRAIN READ API DEPLOYMENT REFRESH — Aug 25, 2026
The live brain-read API remains attached to existing project `SKvABkKrcvYbC3rX7A7YaM` at
`https://grapeclean-skvabkkr.manus.space`. `BRAIN_READ_TOKEN` is a deployment secret and must
never be committed to source. This non-secret operational note intentionally accompanies the
secret refresh so the deployment receives a genuine source checkpoint and process rebuild rather
than relying on an environment-only update.

The authorization contract remains pinned by `server/brainRoutes.test.ts`: an unset deployment
secret returns `503`, a wrong or malformed bearer returns `401`, and the configured bearer reaches
the six read-only routes. `server/brainToken.live.test.ts` separately validates an injected live
credential without logging its value.

### Two design decisions worth not re-litigating
- **`/api/version` reports `parentCommit`, not `commit`.** A commit cannot contain its own hash, and the SHA
  must be stamped into a source file before the checkpoint commit exists. The value is the parent of the
  deployed commit; verify by checking that the deployed checkpoint's parent in `git log` matches. Renaming it
  to `commit` would be a lie that reads like a bug ("production is one commit behind").
- **The reminder sweep gates on holding a live payment link, not on invoice kind.** That is what lets manual
  invoices be chased identically while automatically excluding pre-feature manual rows, which never had a
  token. Do not "tidy" this back into a `kind = 'balance'` filter.

### Manual invoices have no booking — the guards that depend on it
A manual invoice is billable but has no job behind it, so the balance machinery's booking assumptions are
handled explicitly rather than left to produce nonsense:
- The email omits the reference and service date, and suppresses the deposit block entirely. Printing
  "Deposit already paid: $0" would read as a credit the customer never made.
- No tip is requested on settlement: no completed job, no crew to tip. The test asserting this is paired with
  a positive control proving tips still fire for real balance invoices — without that control the test would
  pass even if tipping were broken outright.
- Stripe metadata omits the `booking_*` keys rather than stubbing them, while keeping `payment_type: balance`
  so the webhook routes settlement through the same path.
- Creating a manual invoice for a customer with no email address is refused BEFORE a row is written. An
  undeliverable payment link is not an invoice.

### Still outstanding — owner actions, not code
- Revoke the four Hotmail-era app passwords in the Microsoft account.
- Confirm the live `business_email` setting remains the intended public address after any future mailbox change.

## AUTH IDENTITY — Manus openId is the login key; users.email is not a credential
- Authentication and session lookup are keyed by the immutable Manus `openId`. Changing `users.email` does
  **not** change the address or credential a person uses at the Manus sign-in portal, and it must never be used
  to locate or authenticate an account.
- `users.email` is authenticated display/notification metadata. The admin/staff sidebars, no-access screen and
  admin employee-account selector may display it. Public customer pages do not read it, and mail delivery does
  not use it: owner alerts use `OWNER_EMAIL` or the SMTP mailbox; customer mail uses `customers.email`; employee
  invites use `employees.email`; public contact identity uses the `business_email` site setting.
- On first OAuth synchronization, a new user row is seeded with the provider email. On duplicate `openId`, the
  upsert deliberately omits email from the update set, so an operator-managed address survives later sign-ins.
  Do not “fix” this by restoring provider-email overwrite behavior.
- Karyme’s canonical admin row is intentionally managed as `Grapefruitcleaningc@gmail.com`, with the original
  `users.id`, employee link, audit history, admin role and `email` login method preserved. On 2026-09-15, a fresh
  Manus login returned a different provider `openId` and created a second default-`user` row. After confirming
  that duplicate had no employee, invoice, payment, reschedule or schedule-event activity, the canonical admin
  row was rekeyed to the current provider `openId` and the duplicate was removed atomically. Do not add an email-
  based authentication fallback or broadly grant admin: callback/session resolution remains strictly by `openId`.
- The daily health check now alerts on case-insensitive duplicate `users.email` values, on the configured
  `business_email` having no admin user, and on the project-owner `openId` being missing or non-admin. This turns
  a future identity split or role loss into an owner-visible incident instead of a silent `/admin/no-access` loop.

## STANDING RULE — never touch a live scheduled job without asking
Do NOT modify, repoint, pause, delete or otherwise alter a production cron job, heartbeat/scheduled task or
webhook without proposing the change and receiving explicit approval first. This holds even when the change is
temporary, and even when its only purpose is diagnosis. Propose, wait, then act.

There is no "just for a minute" exemption. A repointed cron is a cron that does not do its job, and the
failure is silent: nobody notices a reminder that was never sent. The window also outlives the diagnosis if
anything interrupts the session — a crash, a timeout, a lost context — and the job is then left aimed at the
wrong endpoint indefinitely.

Diagnosis that genuinely requires touching a live job is still propose-then-approve; it is not an exception,
it is precisely the case the rule exists for.

Origin, Aug 19 2026: while diagnosing why newly created heartbeat jobs would not register, the live
`daily-booking-reminders` job was temporarily repointed from `/api/scheduled/sendReminders` to the new digest
endpoint to test whether pre-existing jobs still fired. It confirmed the diagnosis and was restored and
verified the same minute — but it was the customer-reminder cron, changed in production, without asking. The
right move was to propose the test and wait.

Current jobs, for reference when verifying a restore:
- `daily-booking-reminders` (task UID `Bj9o7gPgENvqrgyDAmggT4`) → POST `/api/scheduled/sendReminders`, cron `0 0 14 * * *` (14:00 UTC). Also
  carries the balance reminders, marketing nudges, daily health check and the Monday digest.
- `hourly-ical-sync` (task UID `brb4FLfHSvhhRc7o8VnzjD`) → POST `/api/scheduled/icalSync`, cron `0 5 * * * *` (hourly at :05).

## RECOVERY RECONCILIATION — Aug 25, 2026
- A backup restore removed post-snapshot app rows while Stripe retained later charges. Daniel’s $170 balance was
  restored only after live Stripe proved a succeeded, unrefunded, undisputed charge and Gmail preserved the
  associated booking/invoice facts. Customer, booking, invoice and payment rows carry `repairNote` provenance;
  migration 0025 adds that nullable audit field to all four tables.
- Steven has paid only the $20 deposit in Stripe. His surviving $80 invoice remains unpaid/expired, and no $80
  payment row was created. External mail proves separate $750 remediation work on Aug 23, but no new invoice was
  created or sent pending owner direction. Six iCal auto-bookings were also lost with the connected-property row.
- The restored stale schedules were deleted and recreated under the current task UIDs recorded above. Do not
  use the historical UIDs lower in this file when checking the current scheduler.

### Aug 31, 2026 Properties / iCal turnover incident
- Fresh production bundle inspection proved `/admin/properties`, the `Properties` sidebar item, and the full
  `AdminProperties` page chunk were still deployed. The Aug 25 rollback did not remove the UI or route.
- Production contained zero `connected_properties` rows and zero bookings with `kind='ical_auto'`, `propertyId`,
  or `icalUid`. Steven Van Orden's surviving Aug 13 self-serve booking at 2208 Schriber has no iCal linkage.
  The lost property row—not the Calendar UI—is why no turnovers appeared: Admin Calendar does not filter out
  iCal-auto bookings and would render any non-cancelled row with a date/time.
- Both critical schedules were live and enabled under the current task UIDs above. `hourly-ical-sync` completed
  its 21:05Z occurrence at 21:11:27Z (normal scheduler jitter) with HTTP 200 and an empty summary because there
  were no active properties. `daily-booking-reminders` completed at 14:02:36Z with HTTP 200 and delivered its
  due reminder. Do not recreate either schedule while these task UIDs remain enabled and current.
- Migration 0031 adds nullable `connected_properties.lastSuccessfulSyncAt`. Only a complete successful feed
  reconciliation advances it; feed validation during create/edit and failed polls do not. The daily health
  check alerts on any active property without a completed successful sync in 24 hours.
- The same daily health check now reads the live Heartbeat registry and alerts when `hourly-ical-sync` or
  `daily-booking-reminders` is missing, disabled, has the wrong cron/callback, has no current last execution,
  or has a next execution stuck in the past. Hourly is stale after two hours; daily is stale after 26 hours;
  a 15-minute next-execution grace absorbs normal scheduler jitter.
- The owner elected to reconnect Steven's Airbnb feed through Admin → Properties after this deployment. Do not
  fabricate the lost feed URL or property row from the surviving booking. After saving it, press **Sync now**
  and verify the new `ical_auto` turnovers on Admin → Calendar.

## BOOKING CHECKOUT-HOLD AND FLOW REPAIR — Sep 1, 2026
- The live pre-fix audit found zero currently stale public holds, but the prior public flow reserved inventory for
  60 minutes while cleanup normally ran only inside the daily reminder job. Public self-serve Checkout now pins a
  15-minute database hold. Stripe Checkout must keep its provider-minimum 30-minute expiry, so every release path
  retrieves and closes the still-open Stripe session before atomically marking the booking `expired`. A paid-session
  race is finalized instead of released, and provider lookup/close failure keeps the hold rather than risking a paid
  slot being resold.
- Register `checkout-hold-release` at POST `/api/scheduled/checkoutHolds` with cron `0 */5 * * * *`. The endpoint is
  Heartbeat-only. The daily reminder job remains a fallback and runs the same Stripe-aware sweep before reminders.
  Booking creation, availability, and progressive-link slot claims also invoke the safe sweep so an elapsed hold can
  be rebooked without waiting for cron.
- Admin has no destructive booking delete. Moving a booking to `cancelled` or `expired` is the audit-safe release:
  it closes any open Checkout first, refuses a paid-session race, then nulls the generated slot key through status.
  The Appointments page invalidates public availability and explicitly confirms that the slot is available again.
- Quote-to-Booking handoff now carries `source=quote`; Booking preserves the quoted service/size/extras/frequency and
  starts at Date & Time, while a direct `/book` visit still asks for service. Quote and Booking both reset scroll on
  step changes. Booking availability is always stale and refetches every 15 seconds plus on window focus. The Spanish
  booking calendar now uses the Spanish date locale, and an empty add-on review shows text instead of a `$0.00` line.
- `booking_schedule` remains the live source of truth and is editable in Admin → Settings and Admin → Services &
  Pricing through the same component. On Sep 1, the owner-approved live setting was changed from mixed 2/4/6 PM closes
  to 7 PM on every open day. Duration and lead-time rules still subtract from that close; e.g. a three-hour job may
  start at 4 PM and finish at 7 PM, but may not start at 5 PM.
- Daily health now reports every `pending_deposit` booking whose own `holdMinutes` has elapsed, and treats the
  five-minute checkout-release job as critical alongside iCal sync and daily reminders. A stuck unpaid hold therefore
  appears in owner health even if the release job is missing, disabled, misconfigured, or stale.

## STANDING RULE — what counts as proof that email works
A claim that email is fixed is only credible when BOTH of these appear in the same report:
1. The PRODUCTION process boot timestamp, showing the running container started AFTER the credential or code
   change. Editing a secret does not restart anything on its own — see the Aug 19 incident below.
2. A real send through the production path, with the production log line naming the mailbox and host the
   transport actually connected as, plus the delivered/rejected result for that recipient.
A sandbox `smtp.verify()` pass proves only that some credentials are valid somewhere. It says nothing about
what the deployed container is holding, and it has been misleading here before. It does not count alone.

## EMAIL PROVIDER — CURRENT (Aug 19, 2026): Gmail, proven in production
- Production mailbox: **grapefruitcleaningc@gmail.com** over Gmail SMTP with a 16-character app password.
- Deployment env values (no passwords in the repo, ever):
  SMTP_HOST=smtp.gmail.com  SMTP_PORT=465  SMTP_USER=grapefruitcleaningc@gmail.com  SMTP_PASSWORD=<app password>
- PROVEN IN PRODUCTION Aug 19 2026 on checkpoint 96c2237: container booted 16:51:12Z, and a real balance-link
  resend for invoice INV-MSS5FMO8-B473 logged `[Email] SMTP transport built: … via …:465 (secure=true)`
  followed by `[Email] Delivered to steven@lifestyledesignrealty.com`. Two sends, both delivered.
- server/emails.ts is provider-agnostic: it reads SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASSWORD, with legacy
  GMAIL_USER/GMAIL_APP_PASSWORD honoured as fallbacks and the host defaulting to smtp.gmail.com. Port 465 is
  implicit TLS; any other port is STARTTLS.
- The transport is cached module-scope, and an EAUTH/535 failure now drops that cache so the next attempt
  rebuilds from current env. Every build logs the mailbox and host, so a stale deployment shows up in the logs
  instead of having to be inferred.
- Admin → Invoices resend surfaces the mail server's real error text when a send fails, replacing the old
  generic "email not configured".
- ALSO DATA, NOT CODE: Admin → Settings business email (footer/contact/JSON-LD read the business_email
  setting) and Karyme's admin row in the users table carry whatever address they were saved with. The admin
  row’s email is display/notification metadata and is overwrite-protected after initial OAuth creation.

### Aug 28, 2026 sender-identity rollback incident
- Live production diagnostics proved the Aug 25 recovery had left `SMTP_HOST`, `SMTP_PORT` and `SMTP_USER`
  unset, so the legacy `GMAIL_USER=grapefruit@grapefruitclean.com` fallback won. Gmail still authenticated
  that old mailbox and accepted customer mail; this was an identity/configuration regression, not a dead
  network transport. Public footer/contact/JSON-LD remained correct from `business_email`.
- The intended production configuration was restored through managed secrets as explicit
  `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER=grapefruitcleaningc@gmail.com`, `SMTP_PASSWORD`
  (never stored in source), and `OWNER_EMAIL=grapefruitcleaningc@gmail.com`. Generic `SMTP_*` precedence is
  deliberate: the stale legacy variables may remain for compatibility but can no longer win.
- The daily health check now compares the resolved SMTP sender with the live `business_email` setting,
  case-insensitively. A missing or different sender sets `hasProblems`, appears in the daily owner alert and
  weekly digest, and names both non-secret addresses so another recovery rollback announces itself.
- `sendOwnerAlert()` now reports whether the platform channel or owner-email channel actually accepted the
  alert. `email_log.alertSentAt` is marked only when at least one channel succeeds; a failed platform notice
  plus failed SMTP fallback can no longer be recorded as though the owner was reached. Recursion and the
  one-hour alert cap remain unchanged.
- New and resent admin deposit-link emails now record their known `bookingId` in `email_log`, closing the
  incident-correlation gap found in the Aug 28 audit.

### Provider history — why the setup looks like this
- The old grapefruit@grapefruitclean.com Gmail is NOT dead: it still authenticates, and earlier notes calling
  it "DEAD" were wrong. It survives only as the legacy GMAIL_* fallback.
- A Microsoft mailbox (karymeplata23@hotmail.com) was tried Aug 18–19 and ABANDONED: Microsoft has disabled
  basic authentication for SMTP on that account, so every app password returned `535 5.7.139`. Do not
  reintroduce Outlook/Hotmail SMTP here unless Microsoft re-enables SMTP AUTH on it.
- Aug 19 incident: replacing the SMTP_* secrets did NOT restart production (the checkpoint reported "no
  changes to commit" because only env vars moved), so the cached Microsoft transport kept serving and a resend
  failed with 535 long after the values had been swapped. Hence the standing rule above and the EAUTH
  cache-bust.

## ROUND 13 — TRUE ROOT CAUSE of "Unexpected token '<'" FOUND & FIXED (Jul 16 ~22:00)
- User clarified: error appears ONLY in the Manus preview panel (dev server), not production browser tabs.
- Repro in real browser on dev URL /en?from_webdev=1: fetch-probed all script tags → /__manus__/debug-collector.js returned
  200 text/html (SPA fallback) because I DELETED client/public/__manus__/debug-collector.js in Round 9 housekeeping.
  vite.config.ts (line ~79 "manus-debug-collector" plugin) injects that script tag in dev → HTML-as-JS → SyntaxError on EVERY preview load since Round 9.
- FIX: restored the file via `git checkout c65ac5f -- client/public/__manus__/debug-collector.js`. Verified dev now serves 200 text/javascript.
- Earlier deploy-window/stale-chunk fixes (Rounds 10/12: /assets 404, vite:preloadError reload, index.html entry watchdog) remain valid defense-in-depth for production.
- LESSON: never delete files under client/public/__manus__/ — the dev tooling references them.

## ROUND 12 — Stale-chunk hardening (second "Unexpected token '<'" report, Jul 16)
- Both user reports (20:11, 21:50 CDT) timestamp-match deploy rollout windows; deploys frequent today so stale tabs hit it.
- Round 10 fix covers: dynamic-import chunks (vite:preloadError → one reload in main.tsx) + /assets 404 instead of HTML fallback (server/_core/vite.ts). VERIFIED live.
- Uncovered path: the ENTRY script tag itself (script type=module src=/assets/index-*.js). If index.html is stale/cached, the entry 404s → page never boots → vite:preloadError never fires (only covers dynamic imports).
- Round 12 fix: inline watchdog in client/index.html — 4s after window load, if #root empty → one cache-busted location.replace reload (sessionStorage "entry-reload" loop guard, cleared on successful boot).

## ROUND 9 (in progress, Jul 16 2026) — user's "ROUND 8": admin pricing, blog CMS, spam protection, housekeeping
GitHub: repo PropertyPete1/grapefruit-cleaning is PUBLIC, remote name "github" in project git. Push new checkpoints there when asked.
PHASE 1 PRICING: DONE ✅ (9 new tests pass; admin panel verified via screenshot at /admin/services — editable tier/extras/discount/deposit inputs + Save + Reset). NOTE: public pages must be screenshotted at LOCALE routes (/en/pricing etc.) — bare /pricing renders homepage.
Files changed: shared/pricing.ts (config engine), server/routers/booking.ts (loadPricingConfig + pricingConfig query), client hooks/usePricing.ts (NEW), pages Pricing/Quote/Booking/ServiceDetail use usePricing(), admin/AdminServices.tsx REWRITTEN editable, server/pricingConfig.test.ts NEW (9 tests).
PHASE 2 BLOG (in progress): blog_posts table CREATED + MIGRATED (0006), 6 legacy posts SEEDED from i18n (published=1, real cover images from ASSETS). db.ts has listBlogPosts/getBlogPostBySlug/create/update/deleteBlogPost. publicContent router: blogPosts + blogPost(slug) queries. admin router: blogPosts/createBlogPost/updateBlogPost/deleteBlogPost DONE.
PHASE 2 BLOG: DONE ✅ — Blog.tsx + BlogPost.tsx rewritten to trpc.content.blogPosts/blogPost (bilingual EN/ES fields, cover image fallback to ASSETS, skeleton loading, paragraph split on \n\n). posts arrays REMOVED from en.ts (was 570-656) + es.ts (was 579-667); blog i18n keeps heroTitle/heroSubtitle/readTime/backToBlog only (Dictionary = typeof en, auto-narrowed). seoRoutes.ts sitemap now async, includes /en/blog/:slug + /es/blog/:slug for published posts with hreflang. AdminBlog.tsx CREATED (list + EN/ES tabs dialog + publish switch + delete confirm), registered in AdminRoutes (Newspaper icon, /admin/blog).
REMAINING: Phase 3 spam protection (honeypot+minfill on Contact.tsx form & Testimonials review form; in-memory rate limit contact.submit/content.submitReview/booking.create); Phase 4 README.md + delete client/public/__manus__/debug-collector.js + remove testimonials.items from i18n if still present; Phase 5 tests+screenshots (/en/pricing /en/quote /admin/services /admin/blog /en/blog) + single checkpoint.
Blog page rendering details: Blog.tsx grid uses post.title/excerpt/date/readTime + POST_IMAGES[i%6]; BlogPost.tsx renders content paragraphs (DB bodyEn/bodyEs = paragraphs joined with \n\n; split on \n\n to render — markdown-light). ES slugs identical to EN slugs (verified same 6 slugs both locales).
DONE so far:
- shared/pricing.ts REFACTORED: PricingConfig interface {tiers{residential,deep,moveinout: PricingTier[]}, basePrices(6 types), extras(9), frequencyDiscounts(4), depositRate}; DEFAULT_PRICING = old hardcoded values; PRICING_SETTING_KEY="pricing_config"; zod parsePricingConfig(raw) → fallback to defaults, maxSqft null↔Infinity via transform (JSON can't hold Infinity), sorts tiers; serializePricingConfig() (Infinity→null); old constants (PRICING_TIERS/BASE_PRICES/EXTRA_PRICES/FREQUENCY_DISCOUNTS/DEPOSIT_RATE) now derived from DEFAULT_PRICING (deprecated but kept); getTier(type,sqft,config=DEFAULT) & calculateQuote(input, config=DEFAULT).
- server/routers/booking.ts: exported loadPricingConfig() (getSetting→parse); calculate + create + deposit math use it; NEW public query booking.pricingConfig. finalizeBooking unchanged (amounts already stored on booking row).
- client/src/hooks/usePricing.ts NEW: trpc.booking.pricingConfig.useQuery 5-min staleTime, returns DEFAULT_PRICING while loading. superjson transformer handles Infinity fine over the wire.
REMAINING (user's exact spec in todo.md Round 9):
1. Swap client pages to usePricing(): Pricing.tsx (PRICING_TIERS→cfg.tiers, BASE_PRICES.airbnb, EXTRA_PRICES, FREQUENCY_DISCOUNTS at line ~52), Quote.tsx (calculateQuote(...,cfg) line ~130, FREQUENCY_DISCOUNTS line ~666), Booking.tsx (calculateQuote lines ~167-169, DEPOSIT_RATE line ~174 → cfg.depositRate), ServiceDetail.tsx (BASE_PRICES lines 43,63, EXTRA_PRICES line 127).
2. AdminServices.tsx REWRITE → editable pricing panel (per-tier price inputs incl startingAt/customQuote display, extras, freq discounts as %, deposit rate as %, Reset to defaults) saving admin.saveSetting({key:"pricing_config", value: serializePricingConfig(cfg)}), invalidate utils.booking.pricingConfig. Current file renders readonly tables (lines ~41-99 use PRICING_TIERS/BASE_PRICES/EXTRA_PRICES/FREQUENCY_DISCOUNTS).
3. pricing config tests (server/pricingConfig.test.ts): parse fallback (null/garbage/bad shape), valid override changes totals, Infinity round-trip via serialize/parse, deposit math with custom rate.
4. Blog CMS: blog_posts table (slug unique, titleEn/Es, excerptEn/Es, bodyEn/Es markdown, coverImage, published bool, publishedAt timestamp) + drizzle migration; seed current hardcoded posts from en.ts/es.ts (t.blog.posts entries — 3 posts: keys look like post slugs w/ title/excerpt/body) into DB; remove from translations keeping Dictionary type compatible (make blog.posts optional or empty); content.blogPosts + content.blogPost(slug) public queries; Blog.tsx/BlogPost.tsx read DB (loading skeletons); sitemap.xml (server/_core? check where sitemap generated — grep "sitemap") add post URLs both locales; AdminBlog.tsx module + route/nav in admin (list, create/edit dialog bilingual + markdown textarea, publish toggle, delete confirm); marked or react-markdown already? check BlogPost.tsx renderer.
5. Spam: honeypot hidden field + min-fill-time (e.g. >3s) on Contact form + review form; server silently accepts but discards (return success, don't write); in-memory per-IP rate limit map (5/min) on contact.submit, content.submitReview, booking.create — ctx.req.ip; cleanup interval.
6. Housekeeping: README.md at project root (stack, scripts, env vars, plug-and-play: settings/pricing/staff invites/blog/review approval); rm client/public/__manus__/debug-collector.js; remove unused testimonials.items from en/es.ts (verify no refs left).
7. Screenshots /pricing /en/quote /admin/services /admin/blog /blog; pnpm test (was 91); todo.md Round 9 [x]; ONE checkpoint (auto-publish); ALSO push to github remote (git push github main) per user expectation.
CONSTRAINTS: no design/layout changes, bilingual everywhere, TS clean.

## ROUND 7 (in progress, Jul 16 2026) — About copy + configurable booking hours
STATUS: COMPLETE (91 tests pass, TS clean, screenshots verified EN/ES about + /en/book + /admin/settings booking hours UI). Remaining: todo.md [x] + checkpoint.
DONE:
- About Us copy replaced content-only (EN: heroTitle/heroSubtitle/storyTitle/storyText1/storyText2 + teamText welcome line; ES mirrored) in client/src/i18n/translations/{en,es}.ts.
- shared/schedule.ts NEW: DaySchedule{open,start,end}, WeeklySchedule keyed 0=Sun..6=Sat, DEFAULT_SCHEDULE (Mon–Fri 8–18, Sat 8–16, Sun closed), SCHEDULE_SETTING_KEY="booking_schedule", parseSchedule (JSON w/ per-day validation, falls back to defaults), slotsForDay (hourly, skips 12:00 lunch), dayOfWeek (tz-safe), slotsForDate.
- server/routers/booking.ts: availability now schedule-driven (returns [] on closed day); NEW public booking.schedule query; create mutation validates input.time against slotsForDate → bilingual BAD_REQUEST when outside hours.
REMAINING:
1. Booking.tsx: trpc.booking.schedule.useQuery → Calendar disabled prop add closed-day matcher [(d)=>!sched[d.getDay()].open, {before:...}]; empty-slot state when availability []; check t.booking keys for a "closed" string (may add booking.closedDay to en/es).
2. AdminSettings.tsx: NEW "Booking hours" section — per-day open switch + start/end selects (hours 5..22), save JSON via admin.saveSetting(booking_schedule); note Sunday closed unless enabled; invalidate nothing extra (booking.schedule is public query — invalidate utils.booking.schedule).
3. server/schedule.test.ts: tests for defaults/Sunday/parse fallback/override/lunch skip. Run pnpm test (was 82 pass).
4. todo.md Round 7 [x]; checkpoint (auto-publish); deliver.
CONSTRAINT: content-only elsewhere; do NOT touch other components. Footer hours i18n string left alone (admin business_hours setting already drives Contact/footer).

## ROUND 6 — Production-ready & plug-and-play (in progress, Jul 16 2026)
DB VERIFIED EMPTY (explicit counts): bookings=0 customers=0 reviews=0 coupons=0 gallery=0 payments=0 invoices=0 employees=0 contact=0 settings=0 users=1 (owner/admin only). Test booking GFC-8LGLJ9 + its customer were purged earlier.

DONE (phase 2 — employee invite onboarding):
- employees table: added inviteToken varchar(64), inviteSentAt, inviteAcceptedAt (migration 0005 applied; all 3 columns verified via SHOW COLUMNS)
- db.ts: getEmployeeByInviteToken(token)
- emails.ts: buildStaffInviteEmail(firstName, inviteUrl)
- admin router: createEmployee returns {id} (verified line 86); sendStaffInvite({employeeId, origin}) → crypto token, emails when employee.email set, returns {inviteUrl, emailed}; revokeStaffInvite({employeeId})
- staff router: acceptInvite({token}) protectedProcedure — links employee.userId, clears token, sets inviteAcceptedAt, grants staff role (admins not demoted); idempotent same-account; CONFLICT other-account
- client: StaffJoin.tsx at /staff/join/:token rendered inside StaffRoutes BEFORE role gate (useRoute); auto-accepts after sign-in (post-login redirect preserves /staff/*), navigates to /staff
- AdminEmployees.tsx: "Send invite right away" toggle on add, invite-ready dialog w/ copy link, Resend/Revoke buttons, status (Connected/Invite pending/Not connected)
- Tests: server/staffInvite.test.ts — 6 pass. TS clean. /admin/employees screenshot OK.

REMAINING (phases 3-5):
PHASE 3 DONE: shared/const.ts PUBLIC_SETTING_KEYS (10 keys incl stats_clients/cleanings/years/rating) + SiteInfo type; content.siteInfo public query (whitelist, trimmed); client/src/hooks/useSiteInfo.ts (EMPTY defaults, 5min staleTime); AdminSettings.tsx rewritten w/ 3 sections (Contact/Social/Homepage stats) + invalidates content.siteInfo, note says blank=hidden.

PHASE 4 progress:
- DONE SiteFooter.tsx: live info, rows hidden when empty, tel:/mailto: links, Instagram/Facebook icon links when set.
- DONE Contact.tsx: info cards from site settings, filtered when empty; localBusinessJsonLd(site).
- DONE useSeo.ts localBusinessJsonLd(site?): no more hardcoded telephone/email/aggregateRating; emits only when configured; areaServed; rating only when stats_rating+stats_clients set.
PHASE 4 DONE:
1. Home.tsx: stats band from useSiteInfo (hidden when none, responsive grid by count); hero rating line from stats_rating+stats_clients (hidden otherwise); localBusinessJsonLd(site); TestimonialsCarousel → trpc.content.reviews (approved only), hides when none, per-review star count.
2. Testimonials.tsx rewritten: live reviews grid, empty state ("be the first"), bilingual ReviewForm → content.submitReview (pending approval), CTA kept.
3. useSeo.ts localBusinessJsonLd(site?) — no hardcoded phone/email/rating; emits only when configured.
4. emails.ts: BookingEmailData.bizPhone optional; contact lines adapt ("just reply to this email" when unset); booking.ts finalizeBooking + reminders.ts sendDueReminders fetch business_phone setting.
5. en.ts/es.ts privacy/terms placeholders → "details on our Contact page" wording; heroRating key → "Five-star service, guaranteed" (unused in Home now but kept for dict type); About story + FAQ "hundreds of homes" softened.
6. SiteFooter: live info rows w/ tel:/mailto:, social icons when set. Contact.tsx: cards from settings, filtered.
7. grep verified: zero 472-3384 / grapefruitcleaning.com refs outside tests.
NOTE: emails.test.ts may reference old email copy — check/update. testimonials.items in en/es dicts now unused by pages (kept for Dictionary type compat) — could strip later.
PHASE 5 TODO: pnpm test full suite (fix email test expectations if broken), screenshots (/, /contact, /testimonials, /admin/settings, /admin/employees), verify no TS errors, single checkpoint (auto-publish), deliver with plug-and-play guide (add employee → invite; settings; approve reviews; Stripe claim; Gmail app password).

## ROUND 5 FINAL: Multi-county verification WORKING (Jul 16, 2026)
All 68 vitest tests pass. server/property.ts now a multi-county provider chain:
- Bexar (FULL sqft): maps.bexar.org ArcGIS Parcels — unchanged.
- Comal/Guadalupe/Medina/Kendall (ADDRESS-VERIFY only, CADs don't publish living area): AGOL CAD services, fields situs_num/situs_street_prefx/situs_street/situs_street_sufix/situs_city/situs_zip.
  - Comal: services7.arcgis.com/Yz6eib2o8WvEgWq8/.../ComalCADWebService/FeatureServer/0
  - Guadalupe: services9.arcgis.com/1l4hbpt78hjlsIcl/.../GuadalupeCADWebService/FeatureServer/0
  - Medina: services6.arcgis.com/j94FvPaik4etwHFk/.../MedinaCADWebService/FeatureServer/0 (situs_num may have trailing spaces)
  - Kendall: services9.arcgis.com/AugxDVA2CqlsdRYC/.../KendallCADWebService/FeatureServer/0
- parseStreetAddress extracts leading directional into prefix ("424 S Castell Ave" → CASTELL + prefix S); streetVariants expands AVENUE↔AVE; pickBestCadMatch scores whole-word street + prefix + ZIP agreement; situs_num matched with trailing-space variants.
- detectCounties(city, zip) → candidate counties (ZIP wins over city); lookupPropertySqft falls through candidates; result contract adds addressVerified/county/matchedAddress, reason "address_verified".
- UI (Quote + Booking): green "address verified in X County records; sqft confirmed at appointment" notice for addressVerified; full sqft verify remains Bexar-only. booking.create persists sqftSource for both cases.
- Live-verified addresses: 424 S Castell Ave New Braunfels 78130 (Comal), 211 W Court St Seguin 78155 (Guadalupe), 603 Avenue M Hondo 78861 (Medina), 201 E San Antonio Ave Boerne 78006 (Kendall), 5500 Grand Lake Dr SA 78244 (Bexar sqft).

## Uploaded asset URLs (use exactly as-is in code, also in client/src/lib/assets.ts)
- Logo transparent: /manus-storage/grapefruit-logo-transparent_3f6f58eb.png
- Logo original jpg (OG image): /manus-storage/grapefruit-logo_9a11bb63.jpg
- Favicon square: /manus-storage/favicon-256_0edfb26b.png
- hero-living-room: /manus-storage/hero-living-room_a74140cc.jpg
- kitchen-white: /manus-storage/kitchen-white_7c693816.jpg
- kitchen-minimal: /manus-storage/kitchen-minimal_800eccdf.jpg
- living-room-view: /manus-storage/living-room-view_dbe0b6ab.jpg
- living-room-white: /manus-storage/living-room-white_a86954f1.jpg
- bathroom-spa: /manus-storage/bathroom-spa_f6f662fd.jpg
- bathroom-marble: /manus-storage/bathroom-marble_d468950f.jpg
- bedroom-minimal: /manus-storage/bedroom-minimal_7c706bff.jpg
- bedroom-cozy: /manus-storage/bedroom-cozy_48b470e3.jpg
- office-modern: /manus-storage/office-modern_27a29195.jpg
- office-open: /manus-storage/office-open_3d3ffaf7.jpg
- airbnb-living: /manus-storage/airbnb-living_7ebafc3e.jpg
- airbnb-kitchen: /manus-storage/airbnb-kitchen_2383e473.jpg
- cleaner-action: /manus-storage/cleaner-action_9f881ad7.jpg
- organized-pantry: /manus-storage/organized-pantry_8f4d8980.jpg
- kitchen-fridge: /manus-storage/kitchen-fridge_9cb3edee.jpg
- favicon.ico placed at client/public/favicon.ico
- Original logo local: /home/ubuntu/upload/PHOTO-2026-07-09-15-06-37.jpeg (coral script "Grapefruit" + green "CLEANING CO." + grapefruit slice icon + coral ribbon)

## Architecture decisions
- i18n: client/src/i18n/{types.ts,LocaleContext.tsx,translations/{en,es}.ts}. Localized slugs in ROUTE_SLUGS. URL pattern /en/... and /es/... . detectPreferredLocale() = localStorage 'gfc-locale' then navigator.language. translatePath() maps between locales for switcher + hreflang.
- Routing (App.tsx): "/" -> RootRedirect to /{locale}; /admin/*? -> AdminRoutes (to build at client/src/pages/admin/AdminRoutes.tsx); /en/*? and /es/*? -> LocalizedRoutes with SiteLayout wrapper. /home redirects to /en.
- Pages needed under client/src/pages/: Home, About, Services, ServiceDetail (takes serviceId prop: residential|commercial|airbnb|moveinout|deep|office), Pricing, Gallery, Testimonials, Faq, Contact, Quote, Booking, Blog, BlogPost (slug prop), Privacy, Terms, NotFound, admin/AdminRoutes.
- Design tokens in index.css: --grapefruit coral primary oklch(0.672 0.19 27.5), --leaf green, --cream bg, radius 1rem, fonts Plus Jakarta Sans (display) + Inter (body). Utilities: .glass, .shadow-soft, .shadow-soft-lg, .press, .hover-lift, .img-zoom, .reveal/.reveal-scale + .reveal-visible (via useReveal hook).
- Shared pricing engine: shared/pricing.ts (calculateQuote, BASE_PRICES, EXTRA_PRICES, FREQUENCY_DISCOUNTS 20/15/10%, DEPOSIT_RATE 0.2, TIME_SLOTS, generateBookingReference GFC-XXXXXX).
- SEO: client/src/hooks/useSeo.ts (title/desc/OG/canonical/hreflang/JSON-LD, localBusinessJsonLd()). Meta copy lives in translations meta.* per page.
- Components: SiteHeader (glass sticky, services dropdown, lang switcher, mobile menu), SiteFooter, SiteLayout, AnimatedPrice (count animation).
- Company placeholder contact: (555) 472-3384, hello@grapefruitcleaning.com, Mon-Sat 8-6.
- Stripe: integrated via webdev_add_feature. Webhook must be at /api/stripe/webhook with express.raw before express.json; test events (evt_test_) must return res.json({verified:true}). Create checkout session server-side w/ metadata (client_reference_id, user_id, customer_email), allow_promotion_codes, origin-based URLs. Claim sandbox link given to user.
- Emails: use built-in owner notification for owner; for customer confirmation emails "sent" in chosen language — store in DB and send via notification API to owner; customer email content rendered bilingually server-side.
- Booking flow steps: service -> datetime -> extras -> contact -> review -> deposit (Stripe) -> confirmation w/ booking reference.
- Admin at /admin using DashboardLayout, modules: Dashboard, Appointments, Customers, Invoices, Payments, Employees, Calendar, Statistics, Reviews, Gallery, Services, Pricing, Coupons, Settings. adminProcedure gating by role.
- NO fabricated reviews visible as real UGC — testimonials in translations are demo content; keep admin reviews module for real data. (Policy: never seed fake reviews into DB.)

## Remaining build order
1. Public pages (Home first) + useReveal on each.
2. DB schema: bookings, customers(guest bookings allowed), contact_messages, services config, coupons, employees, invoices, payments, reviews, gallery_items, settings.
3. tRPC routers: quote (public calc validate), booking (create, pay deposit via stripe checkout, confirm webhook), contact, admin CRUD.
4. Quote wizard + Booking flow + Stripe.
5. Admin dashboard.
6. SEO: robots.txt, sitemap.xml (server route), vitest tests, screenshots, checkpoint.

## Progress state (Phase 5→6)
- DONE: DB schema migrated; server/db.ts all helpers + stats; server/emails.ts; server/stripe.ts; server/stripeWebhook.ts (registered before express.json in _core/index.ts); routers registered in appRouter: booking (calculate, availability, validateCoupon, create→Stripe checkout, confirm, byReference, finalizeBooking), contact.submit, content (reviews/gallery/submitReview), admin (all modules).
- DONE pages: Home, About, Services, ServiceDetail, Pricing, Gallery, Testimonials, Faq, Contact, Blog, BlogPost, Privacy, Terms, NotFound, Quote (5-step wizard, live AnimatedPrice sidebar, passes params via querystring to booking).
- REMAINING: Booking.tsx (6-step flow; prefill from querystring type/bedrooms/bathrooms/sqft/extras/frequency; steps service→datetime→extras→contact→review→pay deposit via trpc.booking.create → window.open(checkoutUrl); return URL has ?session_id={CHECKOUT_SESSION_ID}&ref=REF → call trpc.booking.confirm → confirmation screen). Then admin/AdminRoutes.tsx (DashboardLayout), SEO files, vitest, screenshots, single checkpoint.
- trpc: booking.availability({date}) → [{time,available}]; TIME_SLOTS 8 slots 08:00–16:00; deposit 20%.
- Booking i18n keys exist at t.booking.* (steps.*, contact fields, review labels, payDeposit, confirmedTitle, reference, whatNext next1..3, validation.*). Check en.ts before use.

## QA Status (Phase 8 final sweep)
- 16 vitest tests passing (pricing 7, emails 5, booking router 3, auth 1).
- robots.txt + sitemap.xml served via server/seoRoutes.ts (registered in _core/index.ts); hreflang alternates, slugs match ROUTE_SLUGS.
- useSeo on all routed pages; NotFound rewritten as premium bilingual 404 (noindex); ComponentShowcase not routed.
- JSON-LD verified: LocalBusiness/CleaningService (Home, Contact), Service+Offer (ServiceDetail), FAQPage (FAQ), BlogPosting (BlogPost).
- Alt text (bilingual) + loading="lazy" verified across pages.
- Visual QA: EN home/about/pricing/gallery/testimonials/faq/contact/blog/service/quote/book + ES home/cotizacion/precios + mobile 375px home/book — all render correctly.
- Testimonials on public pages are illustrative copy; must tell user to replace with real reviews (never seed as DB review rows).
- Customer emails logged server-side (no email provider key); owner gets built-in notification. Mention Resend/SMTP swap for production.

## ROUND 2 UPDATES (user request, in progress)
User asked: (1) fixed tier pricing, (2) staff dashboard to see bookings, (3) real customer email confirmation after deposit — user HAS a real email, wants me to say when ready for it (will use webdev_request_secrets for RESEND_API_KEY + owner/business email; ask user then).
Site is PUBLISHED at grapeclean-skvabkkr.manus.space.

### Fixed pricing (EXACT, never change) — implemented in shared/pricing.ts PRICING_TIERS + getTier():
- residential: <1000=$99.99, 1000-1500=$129.99, 1500-2000=$159.99, 2000-2500=$199.99, 2500-3500=$249.99 startingAt, 3500+=customQuote
- deep: <1000=$179.99, 1000-1500=$229.99, 1500-2500=$299.99, 2500+=$399.99 startingAt
- moveinout: <1000=$169.99, 1000-1500=$199.99, 1500-2000=$249.99, 2000-2500=$299.99, 2500+=$349.99 startingAt
- airbnb uses residential table; commercial/office = custom baseline BASE_PRICES 179.99 startingAt.
- calculateQuote now returns {startingAt, customQuote} flags; rooms/sqftCharge=0 (bedrooms/bathrooms no longer priced); extras & freq discounts (20/15/10) unchanged; DEPOSIT_RATE 0.2; prices use cents (round2).

### Files still to update for pricing switch:
- client/src/pages/Pricing.tsx: remove PER_BEDROOM/PER_BATHROOM imports (lines 13-14, 133-137); replace plan cards w/ tier tables per service (residential/deep/moveinout tiers + airbnb/office cards).
- client/src/pages/admin/AdminServices.tsx line 1 + rows 39-47: remove PER_* imports, show tier tables.
- server/pricing.test.ts: rewrite for tier engine.
- client/src/pages/Quote.tsx: keep bedroom/bathroom steps for info but price by sqft tier; show "Custom Quote" state when quote.customQuote (residential 3500+) → CTA to contact page instead of booking; show "starting at" label when quote.startingAt.
- client/src/pages/Booking.tsx: same handling; block online booking for customQuote sizes (redirect to contact).
- i18n: add keys pricing.tiers* / quote.customQuote message / startingAt labels in en.ts + es.ts (t.pricing.startingAt exists).

### Staff dashboard plan:
- users.role enum currently ["user","admin"]; ALTER to ["user","staff","admin"] via webdev_execute_sql + schema.ts update.
- staffProcedure in server/_core/trpc.ts or routers.ts (role staff OR admin).
- server/routers/staff.ts: myAppointments (upcoming bookings), allBookings ro, calendar data.
- client/src/pages/staff/StaffRoutes.tsx at /staff route (App.tsx): Today's jobs, Upcoming, Calendar, booking detail (customer contact, address, extras, notes). Read-only + status update (completed).
- Admin Employees module: add "link user as staff" (set role by email) via admin.setUserRole.

### Email delivery plan:
- Use Resend HTTP API (no SDK needed, fetch POST https://api.resend.com/emails, Authorization: Bearer RESEND_API_KEY).
- server/emails.ts sendBookingEmails: after webhook payment confirm → send customer email (bilingual, existing builders) + owner email; fallback to console.log if no key.
- Secrets to request when ready: RESEND_API_KEY, EMAIL_FROM (e.g. bookings@domain or onboarding@resend.dev for testing), OWNER_EMAIL.
- Stripe webhook (server/stripeWebhook.ts) already calls sendBookingEmails on checkout.session.completed — verify.

### ROUND 2 progress (as of phase 12 start):
- DONE pricing: shared/pricing.ts tiers, Pricing.tsx, Quote.tsx (customQuote/startingAt), AdminServices, tests updated (all pass).
- DONE staff dashboard: users.role enum now user/staff/admin (migrated); employees.userId column added; server/routers/staff.ts (staffProcedure: overview/bookings/updateJobStatus/schedule); db helpers getEmployeeByUserId, listBookingsForStaff, listBookingsForMonth, listAllUsers, setUserRole; admin.listUsers + admin.linkEmployeeUser endpoints; client/src/pages/staff/StaffRoutes.tsx (My Day/Jobs/Calendar, role-gated) registered at /staff in App.tsx; AdminEmployees has "Staff dashboard access" link dialog. Screenshots verified.
- REMAINING: (a) real email delivery — request secrets RESEND_API_KEY, EMAIL_FROM, OWNER_EMAIL via webdev_request_secrets (user said "let me know when ready for email"); update server/emails.ts to send via Resend fetch API w/ console fallback; write vitest for email sending logic; (b) verify stripeWebhook calls sendBookingEmails; (c) run all tests, checkpoint (auto-publishes), deliver.
- User note: user was told sandbox claim link earlier; auto-publish ENABLED (checkpoint = live).
- Stale vite error about AdminSettings/AdminCoupons imports in logs is old (files exist, tsc 0 errors, /admin 200).

## ROUND 2 FINAL STATE (Jul 16, 2026)
- Emails now via SMTP (nodemailer) in server/emails.ts. Originally GMAIL_USER (the grapefruitclean.com Gmail, still a working mailbox and still honoured as a fallback) + GMAIL_APP_PASSWORD; production has since moved to the SMTP_* variables on grapefruitcleaningc@gmail.com — see the email-provider section at the top of this file for the current, production-proven setup. server/gmail.verify.test.ts (now smtp.verify.test.ts) passed against smtp.gmail.com.
- Deposit confirmation email: triggered by Stripe webhook checkout.session.completed → finalizeBooking → sendBookingEmails (customer bilingual + owner copy to GMAIL_USER/OWNER_EMAIL).
- Reminders: server/reminders.ts (dueReminderKind: week reminder 2-7 days out only if booked ≥7 days ahead; day reminder ≤1 day out; idempotent via bookings.weekReminderSentAt/dayReminderSentAt — migration applied). Handler POST /api/scheduled/sendReminders in server/scheduledRoutes.ts registered in _core/index.ts.
- Heartbeat cron created: daily-booking-reminders, task_uid=jnGJSVTd5zwvu9vksDDRLm, cron "0 0 14 * * *" (14:00 UTC = 9am CDT daily).
- Checkpoint a3f9c16b saved (auto-publish = live). Production URL: grapeclean-skvabkkr.manus.space (per earlier note). grapefruit-cleaning.manus.space 404s — use grapeclean-skvabkkr.
- Tests: 38 passing + 1 live gmail verify. TS clean.
- Remaining: verify production URL serves latest + reminder endpoint reachable, final delivery.

## ROUND 3 — /staff bug (user report: "/staff looks the same as where people book")
Debug diagnosis (medium confidence): StaffRoutes uses useAuth({redirectOnUnauthenticated:true}) → startLogin() → OAuth returns to '/' → RootRedirect sends to /en → user sees public site; original /staff path never restored. ALSO user may be authenticated but role='user' → access-denied card (but they described public site, so returnTo loss is likely).
Fix plan:
1. In useAuth or StaffRoutes/AdminRoutes: before startLogin(), save window.location.pathname+search to localStorage key 'gfc-post-login-redirect'.
2. In App.tsx RootRedirect (runs at '/'): if 'gfc-post-login-redirect' exists and user just authenticated, navigate there once and clear it.
3. Make owner account definitely admin (upsert sets admin for OWNER_OPEN_ID). Verify user's row role in prod DB.
4. Consider a /staff access-gate improvement: show sign-in button rather than instant redirect.
Production URL: grapeclean-skvabkkr.manus.space. Prod /staff serves SPA 200 + bundle contains staff code (verified). Dev /staff renders fine (verified screenshots).

## ROUND 4 — address-based sqft verification (research done)
Chosen source: **RentCast API** (https://developers.rentcast.io)
- Endpoint: GET https://api.rentcast.io/v1/properties?address=Street,%20City,%20State,%20Zip
- Auth: header `X-Api-Key: <key>` (user must sign up free at app.rentcast.io/app/api)
- Free tier: 50 calls/mo; paid $74/mo=1000 calls ($0.20/extra on free plan). 150M+ US property records (tax assessor data).
- Response: array of property records; key field `squareFootage` (number, living area), also bedrooms, bathrooms, propertyType, yearBuilt, lotSize.
- Data availability varies by county; must handle no-result gracefully (fall back to customer-entered sqft, flag as unverified).
- No built-in Manus API Hub property source (checked: no Zillow/property/real estate APIs).
- Manus Maps component exists: client/src/components/Map.tsx (Google Maps proxy) — can use Places Autocomplete for address input WITHOUT extra key (check webdev-maps-integration skill).
Plan: address autocomplete (Google Places via built-in maps proxy) in Quote + Booking → server tRPC endpoint property.lookup (RentCast, cached in db table property_lookups to save quota) → compare entered vs verified sqft → auto-select tier from verified sqft; bilingual UI copy; store verifiedSqft + sqftMismatch on booking; show flag in admin appointments. Secret needed: RENTCAST_API_KEY via webdev_request_secrets.

## ROUND 4b — user wants a truly FREE source ("sqft is public info")
Findings:
- AssessorSearch: NOT free — $50/mo min, only address-matching is 0 credits.
- Zillow: no public API; Bridge Public Records API requires approval/enterprise. Scraping = ToS violation.
- County appraisal district (Texas CADs: HCAD/TCAD/DCAD): free web search portals but no clean public JSON APIs; some counties expose ArcGIS REST parcel services with living-area fields — county-specific, need to know user's service area county.
- Best pragmatic approach: county ArcGIS/open-data if service area known + deterrence mode fallback; RentCast free 50/mo as optional upgrade.
- User asked which city/county they serve — awaiting answer (msg sent as info, not blocking).
- IMPORTANT: user's business appears TX-based (owner email lifestyledesignrealty.com, CDT timezone). If county unknown, build provider-agnostic server lookup: tries (1) county ArcGIS endpoint if configured, (2) RentCast if key present, else returns unverified → deterrence mode.

## ROUND 4c — VERIFIED FREE SOURCE: Bexar County GIS (user confirmed "typically bexar county")
Endpoint: GET https://maps.bexar.org/arcgis/rest/services/Parcels/MapServer/0/query
- Params: where=Situs LIKE '<NUM>%<STREET UPPER>%', outFields=PropID,Situs,GBA,TOT_GBA,YrBlt,Stories,PropUse, returnGeometry=false, f=json
- VERIFIED WORKING: "5500 GRAND LAKE DR" → GBA=1878 (matches RentCast's squareFootage=1878 for same address!). GBA/TOT_GBA are STRINGS, may be "NULL".
- Situs format: "5500  GRAND LAKE DR " (double space after number, trailing space, uppercase, no city/zip). Query strategy: extract house number + street name (drop suffix ambiguity), where=Situs LIKE '5500 %GRAND LAKE%'.
- No API key, no auth, free public county service. Data updated annually (Sept/Oct) — fine for sqft (rarely changes).
- PropUse=1 seems residential single family.
- Fallback chain in server/property.ts: (1) Bexar GIS by Situs match, (2) RentCast if RENTCAST_API_KEY set, (3) unverified → deterrence mode. Cache lookups in property_lookups table.

## ROUND 5 — multi-county sqft (Comal, Guadalupe, Medina, Kendall) — research in progress
### Statewide TxGIO StratMap parcels (PROBED)
- https://feature.geographic.texas.gov/arcgis/rest/services/Parcels/stratmap_land_parcels_48_most_recent/MapServer/0/query
- All-TX coverage; fields: situs_num/situs_stre/situs_city/situs_zip/county/fips/year_built/imp_value BUT **NO living-area sqft** (only parcel land area). Useful as county-detection fallback only.
### Comal County
- cceo.co.comal.tx.us/arcgispor → "Connection denied by Geolocation" from sandbox (geo-blocked). opendata api search returned empty; try https://data-comalcounty.opendata.arcgis.com dataset pages via browser or hub API v3.
### Candidates to probe next
- CAD esearch portals (Harris Govern software): esearch.guadalupead.org, Comal esearch.comalad.org?, Medina esearch/medinacad.org (True Automation?), Kendall kendallad.org. These UIs call JSON endpoints (e.g. /Search/SearchResults or /api/...) that include living area sqft in results.
- Also TNRIS county-specific parcel downloads (static, too heavy).
### esearch CAD portals (PROBED — NOT viable)
- esearch.comalad.org / guadalupead / medinacad / kendallad all resolve 200, but search flow is reCAPTCHA-enterprise gated + session/expiry redirects (Search/Result → Search/Expired). No open JSON API. DO NOT scrape.
### Next: county ArcGIS servers with CAD improvement data
- Probe: gis.comaltx.gov? mapserv?; Guadalupe open data (ArcGIS Hub) at data-guadalupecounty or gcgis; New Braunfels city GIS (nbgis) covers much of Comal; also check SARA (San Antonio River Authority) regional parcels and AGOL-hosted FeatureServers via arcgis.com search API (services with LIVING_AREA/GBA fields).
### FOUND — BIS Consulting CAD web services on AGOL (all four counties!)
- Comal:     https://services7.arcgis.com/Yz6eib2o8WvEgWq8/arcgis/rest/services/ComalCADWebService/FeatureServer/0 (Parcels)
- Medina:    https://services6.arcgis.com/j94FvPaik4etwHFk/arcgis/rest/services/MedinaCADWebService/FeatureServer/0
- Kendall:   https://services9.arcgis.com/AugxDVA2CqlsdRYC/arcgis/rest/services/KendallCADWebService/FeatureServer/0
- Guadalupe: https://services9.arcgis.com/1l4hbpt78hjlsIcl/arcgis/rest/services/GuadalupeCADWebService/FeatureServer/0
- Parcels layer fields (same schema, PACS-style): situs_num, situs_street_prefx, situs_street, situs_street_sufix, situs_city, situs_zip, imprv_val, owner_tax_yr ... NO obvious living-area field in flagged list — need FULL field list + sample query to check for living_area/la_sqft/etc. If absent, sqft may not be published → deterrence-mode fallback for those counties OR estimate not possible.
- NEXT: dump full field lists + query a known address (e.g. New Braunfels "265 Landa St") to inspect all attributes.
- CONFIRMED: full Comal field list has **NO living-area/sqft field** (only legal_acreage, land_val, imprv_val, market). Same PACS schema for Medina/Kendall/Guadalupe → none carry building sqft. Address matching works great though (situs_num + situs_street + situs_zip clean fields).
- Options: (a) TCEQ/TxGIO footprints? building footprint area ≠ living area; (b) Microsoft building footprints — same issue; (c) use CAD service to VERIFY ADDRESS EXISTS + county, but sqft unverifiable → deterrence mode with "verified address, sqft confirmed at appointment"; (d) RentCast fallback (50 free/mo) for these 4 counties only, conserving quota (Bexar stays free/unlimited).
- DECISION (pending impl): hybrid — Bexar GIS (free sqft) + 4-county CAD address verification + optional RentCast key for out-of-Bexar sqft when configured. Honest UI: for non-Bexar counties without RentCast, show "address verified — square footage subject to confirmation".

### ROUND 5 FINAL RESEARCH CONCLUSIONS (all probed Jul 16 2026)
- Guadalupe parcels layer 0 confirmed same PACS schema (imprv_val, situs_num, situs_street, situs_city, situs_zip) — NO living-area field on any of the 4 CAD FeatureServers.
- esearch portals: reCAPTCHA-gated, no JSON API. New Braunfels open data: no parcel+living-area dataset found. Statewide StratMap: no living-area either.
- FINAL DESIGN for server/property.ts refactor:
  1. detectCounty(city, zip) → "bexar" | "comal" | "guadalupe" | "medina" | "kendall" | "outside" | "unknown" (ZIP strongest, then city; need ZIP+city sets per county).
  2. Providers: bexar → maps.bexar.org GBA lookup (verified sqft, source "bexar_gis").
     comal/guadalupe/medina/kendall → CAD FeatureServer address match: where=situs_num='<NUM>' AND UPPER(situs_street) LIKE '%<STREET>%'; outFields prop_id,situs_*,imprv_val,legal_acreage,file_as_name. Result = addressVerified:true but sqft NOT available → new result kind "address_verified" (source e.g. "comal_cad"); UI copy: address confirmed in county records, sqft confirmed at appointment; booking stores sqftSource + no auto-correction (no verified sqft) unless RentCast key present (future).
  3. Endpoint URLs (query with f=json, returnGeometry=false, resultRecordCount=5):
     - Comal:     https://services7.arcgis.com/Yz6eib2o8WvEgWq8/arcgis/rest/services/ComalCADWebService/FeatureServer/0/query
     - Guadalupe: https://services9.arcgis.com/1l4hbpt78hjlsIcl/arcgis/rest/services/GuadalupeCADWebService/FeatureServer/0/query
     - Medina:    https://services6.arcgis.com/j94FvPaik4etwHFk/arcgis/rest/services/MedinaCADWebService/FeatureServer/0/query
     - Kendall:   https://services9.arcgis.com/AugxDVA2CqlsdRYC/arcgis/rest/services/KendallCADWebService/FeatureServer/0/query
     - Sample verified query (Comal): situs_num = '265' AND situs_street LIKE '%LANDA%' → returns prop_id 71385, situs "265 LANDA ST NEW BRAUNFELS 78163". situs_street has NO suffix (suffix in situs_street_sufix). situs_num is a STRING.
  4. County ZIPs (to compile): Comal (New Braunfels 78130/78131/78132/78133/78135, Canyon Lake 78133, Spring Branch 78070, Bulverde 78163, Fischer 78623, Sattler, Startzville, Garden Ridge 78266*); Guadalupe (Seguin 78155/78156, Schertz 78154, Cibolo 78108, Marion 78124, Santa Clara, New Berlin, McQueeney 78123, Geronimo, Kingsbury 78638, Staples); Medina (Hondo 78861, Castroville 78009, Devine 78016, Natalia 78059*, LaCoste 78039*, D'Hanis 78850, Yancey 78886, Mico 78056*, Rio Medina 78066); Kendall (Boerne 78006/78015*, Comfort 78013, Kendalia 78027, Waring 78074, Sisterdale, Bergheim 78004).
     *CAUTION: some ZIPs straddle counties (78163 Bulverde is in BOTH Bexar+Comal lists; 78015/78056/78039/78059 currently in BEXAR_ZIPS!). Resolution: ZIP→candidate counties list; try providers in order (bexar first if candidate), fall through to next county's provider when not found.
  5. Keep 24h cache; result reason values extend with "address_verified".
  6. UI: Booking/Quote copy — green check "verified in county records: X sqft" (Bexar) vs blue check "address verified in <County> County records; square footage confirmed at appointment" (others). Admin badge same distinction.
### Current property.ts structure (single-county):
- detectBexarCoverage(city,zip) → in/outside/unknown; BEXAR_ZIPS + BEXAR_CITIES sets; parseStreetAddress(); lookupBexarProperty(); lookupPropertySqft(address,city,zip) w/ 24h in-memory cache. source: "bexar_gis". Refactor to providers[] keyed by county w/ detectCounty(city,zip) → county name.

## ROUND 9 (pricing/blog/spam/housekeeping) STATE — Jul 16
- Phase 1 DONE: shared/pricing.ts (DEFAULT_PRICING, parsePricingConfig zod, calculateQuote(input, config), PRICING_SETTING_KEY="pricing_config"); booking router loadPricingConfig(); public booking.pricingConfig query; client usePricing() hook; Pricing/Quote/Booking/ServiceDetail wired; AdminServices = editable pricing panel w/ reset; server/pricingConfig.test.ts passing.
- Phase 2 DONE: blog_posts table (slug,titleEn/Es,excerptEn/Es,bodyEn/Es,coverImage,published,publishedAt); 6 posts seeded from i18n then arrays removed from en.ts/es.ts; content.blogPosts + content.blogPost(slug) public queries; admin blog CRUD in admin.ts; Blog.tsx/BlogPost.tsx DB-driven; AdminBlog.tsx registered in AdminRoutes; sitemap includes 36 blog URLs (both locales).
- Phase 3 DONE: server/antiSpam.ts (assertRateLimit 5/min per IP per scope, clientIp x-forwarded-for, looksLikeSpam honeypot+3s minfill, _resetRateLimits); wired contact.submit + content.submitReview (silent success on spam) + booking.create (rate limit); Contact.tsx & Testimonials.tsx have hidden honeypot inputs + renderedAt. TS clean.
- Phase 4 REMAINING: README.md, delete client/public/__manus__/debug-collector.js, verify testimonials.items gone from i18n.
- Phase 5 REMAINING: antiSpam vitest, full suite, screenshots /en/pricing /en/quote /admin/services /admin/blog /en/blog, single checkpoint (auto-publish).

## ROUND 11 — Blog cover image upload (in progress)
- storagePut(relKey, data:Buffer|Uint8Array|string, contentType) → {key,url} in server/storage.ts; auto hash suffix.
- Gallery admin does NOT have uploads (uses URLs) — blog will be first uploader.
- Plan: admin.blogUploadCover mutation input {fileName, dataBase64, mimeType} (max ~5MB base64) → Buffer → storagePut(`blog-covers/${fileName}`, buf, mimeType) → return {url}. Client: hidden <input type=file accept="image/*">, FileReader→base64, uploading spinner, preview <img>, keeps URL Input too.
- AdminBlog.tsx cover field at ~line 305-315 (Input bound to form.coverImage).

## Final Round state (2026-07-16 ~22:30)
- PR #1 (audit/round-8-verification) merged via gh pr merge → main @ 8c99655; workspace fast-forwarded, todo.md stash-popped.
- Migrations applied via webdev_execute_sql: 0007 (status enum + 'expired'), 0008 (slotConflict bool) — verified via SHOW COLUMNS.
- Verify done: pnpm install ok; tsc clean; vitest 14 files / 129 passed; pnpm build clean; debug-collector.js present (25KB); no browser console errors since 22:20.
- Audit code adds: server/bookingRules.ts, server/staleBookings.test.ts, client/src/hooks/useSpamGuard.tsx, expiry cron in reminders.ts, slot release in getBookedSlots, double-booking guard in booking.create.
- Pricing smoke: getSetting/setSetting are the db helpers (NOT upsertSetting); serializePricingConfig uses Infinity→null; parsePricingConfig sorts tiers. QuoteInput field may be `type` not `serviceType` — my smoke script passed serviceType and tier fell back weirdly (base 99.99 for 1200sqft w/ startingAt=true — suspicious). NEED: re-run smoke with correct field name; getSetting returns row object w/ .value probably.
- Whole-dollar pricing config stored in DB via smoke script BUT may be invalid per zod (extras/basePrices rounding untouched is fine; Infinity serialized as "Infinity" string in my script vs schema expecting null — parse may fall back to defaults!). MUST re-store using serializePricingConfig (Infinity→null) and verify parse round-trips; also verify zod schema accepts null maxSqft → Infinity.
- Remaining: smoke tests (pricing propagation UI, slot expiry 60min, contact form, blog cover upload), gallery upload feature (mirror admin.uploadBlogCover; MIME whitelist no SVG, 5MB, hashed keys, URL fallback, bilingual, tests), watermark removal attempt (hosting-layer badge; check Management UI settings; do NOT CSS-hack), single checkpoint + publish + git push github main.
- Watermark knowledge: "Made with Manus" badge is injected at hosting layer; removal is via project Settings → General (Branding) in Management UI if available to user's plan; agent cannot toggle it via tools — report requirement if gated.

## Final Round progress 2 (~22:40)
- Phases 1-3 DONE: merge+migrations, verify (129 tests, tsc, build clean, debug-collector ok, no console errors), smoke tests all passed:
  * Pricing: whole-dollar config STORED in DB (residential 100/130/160/200/250, deep+moveinout also rounded, basePrices rounded); booking.pricingConfig serves it; /en/quote shows $130 for 1200sqft; /en/pricing shows frequency-discounted values (by design).
  * Slot expiry: stale booking auto-expired by expireStaleDepositBookings(), blocksSlot false, slot released. (bookings cols: reference, scheduledDate, scheduledTime, totalAmount; customers cols: firstName/lastName.)
  * Contact form: HTTP POST succeeded, row stored + owner email delivered, test row deleted.
  * Upload: storagePut works → /manus-storage/... 307 → S3 200 image/png.
- Phase 4 (gallery upload) IN PROGRESS:
  * admin.uploadBlogCover at server/routers/admin.ts:280-305 (adminProcedure, mime regex ^image\/(png|jpe?g|webp|gif|avif)$/i, max 7M base64, 5MB buffer check, sanitized safeName, storagePut(`blog-covers/${safeName}`)). PLAN: add generic admin.uploadImage or uploadGalleryImage mutation with folder "gallery"; reuse exact same validation.
  * AdminGallery.tsx (174 lines): single "Add image" dialog w/ fields url, altEn, altEs, category (residential|commercial|airbnb|deep); create/update/delete mutations; no edit dialog (only visible toggle + delete on cards). Add upload button + hidden file input + preview in the dialog, same pattern as AdminBlog (readFile → base64 → mutation → set form.url).
- Phase 5 watermark: badge is hosting-layer; check Settings→General in Management UI; if plan-gated, report exactly what's required, no CSS hacks.
- Phase 6: single checkpoint (auto-publish) + git push github main. Cleanup: smoke-*.ts deleted. Tests to add: gallery upload contract test (mirror blogCoverUpload.test.ts).

## Final Round progress 3 (~22:50)
- Phase 4 DONE: admin.uploadGalleryImage endpoint added (mirrors uploadBlogCover; gallery/ folder, no SVG, 5MB, sanitized names); AdminGallery dialog now has upload button + preview + remove X, URL paste fallback kept; createGalleryItem url validation widened to accept /manus-storage/ relative paths (was z.string().url() which would reject uploads); server/galleryUpload.test.ts added. tsc clean; 135 tests pass (15 files). /admin/gallery screenshot renders fine.
- Phase 5 watermark finding: no watermark/branding toggle exists in repo code, .project-config.json, template.json, or vite configs — the "Made with Manus" badge is injected at the hosting layer. Removal is done from the Management UI: Settings → General (website branding section) — availability depends on the user's Manus subscription plan; custom domains also typically remove it. Agent has no tool to toggle it. Per user instruction: report exactly this, no CSS hacks, don't block.
- Phase 6 remaining: single checkpoint (auto-publish) + git push github main + final report. todo.md final-round items need [x] marks.

## Round 15 — Mobile nav drawer (~23:05)
- User request: replace mobile pill strip on /admin (and review /staff) with hamburger + slide-out drawer, all 15 items with icons, active highlight, desktop sidebar unchanged, bilingual (admin/staff UI is English-only by design like the rest of the admin; nav labels match desktop).
- DONE: AdminRoutes.tsx + StaffRoutes.tsx mobile top bars now: hamburger (Sheet side=left w-72) + current-section icon+label in bar; drawer mirrors desktop sidebar (logo header, nav with active bg-primary/10, user footer w/ logout); drawer closes on item click. Both files use useState drawerOpen.
- Remaining: tsc + tests, mobile screenshots (375x812) of /admin and /staff, checkpoint, GitHub push.
- Note: admin/staff area labels are intentionally English (internal tool); public site is the bilingual surface. Round 6-14 details above still accurate. Live domain: grapeclean-skvabkkr.manus.space. GitHub: PropertyPete1/grapefruit-cleaning (public), remote name "github".

### Brain Read API (PR #14, deployed Aug 20 2026)

Six read-only, token-authenticated REST routes under `/api/brain` for PRIMARY's
grapefruit adapter: `ping`, `customers`, `customers/:id`, `bookings`,
`inquiries`, `payments`. GET handlers only; every response is built from an
explicit field allowlist, so street addresses, notes, message bodies, Stripe ids
and pay/tip tokens are never copied out of a row.

Credential is `Authorization: Bearer $BRAIN_READ_TOKEN`, compared with
`timingSafeEqual` over sha256 digests of both sides. The token is read at
request time rather than module load, so provisioning it needs no code change —
but it DOES need a container restart, which is not the same thing (see below).
Token unset => 503 "not configured" on every route, which is why a dormant
deploy is safe.

**Deploy note, and a second instance of the Aug 19 env trap.** Saving a secret
does not restart the running container, and a checkpoint with no file changes
reports "No changes to commit" and does not deploy — so the old process keeps
serving with the old environment. Observed here exactly: after BRAIN_READ_TOKEN
was saved, `/api/brain/ping` still answered 503, and an env-only checkpoint left
`startedAt` unchanged at 18:33:53Z. A genuine redeploy requires a committable
file change. If a future round changes only environment values, touch a file (a
notes entry like this one counts) or the deploy is a no-op.

### Brain Write API (Aug 30 2026 — built, NOT deployed)

Phase 2 of the brain bridge, built to lifestyle-brain/docs/grapefruit-write-api.md
(PRIMARY's adapter is fixture-pinned against exactly these shapes). Five POST
routes under `/api/brain` in `server/brainWriteRoutes.ts`: `customers`,
`bookings`, `bookings/:id/reschedule`, `bookings/:id/cancel`, `invoices`. Each
calls the same internal function the admin panel trusts — `createAdminBooking`
(with a new `customerId` passthrough that skips find-or-create), the reschedule
building blocks (`adminSlotBookable` with `excludeBookingId`), one
status-cancelled `updateBooking`, `issueManualInvoice` verbatim, and a new
`db.matchOrCreateCustomer` that fills blanks on a match but never overwrites
(pure logic in `server/brainWriteRules.ts`). Every write body carries an
`actor` attribution tag, stored in booking/customer notes (admin side of the
"From customer:" boundary) and the invoices' new nullable `issuedVia` column
(migration 0030, additive).

Credential is `Authorization: Bearer $BRAIN_WRITE_TOKEN` — a NEW secret,
independent of the read token; the read token is refused on every write route
by construction, and the write routes 503 while the secret is unset, so the
code deploys cold and activates when the pair (`GRAPEFRUIT_WRITE_TOKEN` on the
brain) is set. The read module's 405 guard now admits POST through to the
write module; PUT/PATCH/DELETE still 405, and an unknown POST path answers the
PINNED `404 {"error":"unknown brain route"}` the brain maps to "paths skewed".

**To activate on deploy:** (1) migration 0030 must run, (2) set
`BRAIN_WRITE_TOKEN` (32+ random bytes hex), (3) `PUBLIC_BASE_URL` must be set
or deposit/payment links built server-to-server come out relative-broken, and
(4) remember the Aug 19/25 env trap: saving a secret does not restart the
container — a committable file change is required for a genuine redeploy.
Contract pinned by `server/brainWriteRoutes.test.ts`, `brainWriteRules.test.ts`
and the real-Express stack test `server/brainStack.test.ts`.

## Dynamic bilingual add-on catalog — Aug 27, 2026

The public add-on system is now a database catalog, not a compile-time nine-ID
list. Migrations 0026 and 0027 are additive: nullable integer-cent columns on
bookings/invoices/payments, plus `addon_categories`, `addons` and immutable
`booking_addons` snapshots. The exact legacy nine were seeded under a hidden
heading with unchanged names/order/prices; steam, pet-odor and balcony options
were seeded with complete EN/ES descriptions and notes. The setting
`addon_catalog_v2` is the rollback switch. When false, runtime code deliberately
does not query catalog tables and customer/admin money follows the old whole-
dollar rules. New bookings dual-write legacy IDs and snapshot rows while the
compatibility window remains open.

All new money is computed in integer cents; legacy INT dollar columns remain
dual-written as rounded compatibility fields. Version-1 invoice line-item JSON
is parsed unchanged forever. Version-2 rows carry immutable bilingual names,
exact `amountCents`, stable catalog key, pricing mode and source. Resends,
reminders, Stripe Checkout and receipts always reuse that snapshot. Add-ons
already selected at booking appear read-only in approval and are excluded from
approval-time selection, preventing double charge. `starting_at` and
`custom_quote` starting prices are deposit-eligible; any later amount requires
the existing admin approval/send action and is never auto-charged.

The Admin Services catalog manager owns category/option EN/ES copy, ordering,
enable/archive, fixed/starting/custom modes, may-vary notes and the rollout
switch. Referenced options are soft-archived; hard delete is permitted only for
an unused draft. Public Pricing, Quote, Booking and Pay Deposit share one
catalog read model. Rollback was proved by toggling the setting false (legacy
payload, no catalog reads) and true (4 categories / 20 options). Migration
parity proved 3 existing bookings, 2 invoices and 3 payments unchanged; all
existing rows had no selected add-ons or itemized invoice snapshots.

Final pre-deploy verification: 1,214 tests passed, 1 SMTP test skipped; TypeScript
and production build clean; desktop 1280 and mobile 390 screenshots verified EN,
ES, admin catalog and invoices with no horizontal page overflow.

## Offline invoice payments — Aug 30, 2026

Migrations 0028 and 0029 add payment provenance/audit fields and exact booking tip
cents without changing existing financial rows. `payments.source` is `stripe` or
`offline` and defaults to `stripe`, so all pre-feature rows retain their correct
classification. Offline rows store the selected method (`cash`, `venmo`, `zelle`,
`check`, or `other`), business receipt date, optional note, recording admin user,
and recording timestamp. A balance payment and optional tip are separate
`succeeded` rows; both share the same source, method, invoice, booking, customer,
date, note, and recorder audit trail. Stripe rows continue to carry a Payment
Intent and are the only rows eligible for Stripe cross-checks.

Admin → Invoices now uses **Record offline payment** rather than allowing a bare
status flip to Paid. The database transaction conditionally claims the unpaid
invoice, requires the exact invoice balance, writes the principal payment and
optional tip, stores the canonical booking tip, and moves a confirmed or
in-progress booking to completed. Any failure rolls the entire transaction back.
The paid invoice immediately falls out of the `status='sent'` reminder query, so
payment-link reminders and chasing stop. The existing checkout is expired on a
best-effort basis after commit; any genuinely late Stripe settlement still uses
the refund-needed guard.

Customer receipt email is optional for offline payments and defaults on. It uses
the existing bilingual receipt template with the actual offline method and, when
present, separate invoice, tip, and total-received lines. Revenue totals include
all succeeded payments, while Admin → Statistics and Admin → Payments show Stripe
and offline sources separately. Never create customer, booking, invoice, payment,
or tip rows merely to represent an out-of-system cash job.

## Cash payments, Airbnb one-payment rule, customer-facing invoice reference — Sep 27, 2026

Migration 0033 adds nullable columns only: `bookings.paymentPreference` / `cashChosenAt`,
`invoices.paymentPreference` / `cashChosenAt` / `serviceType` / `serviceDate` / `paidMethod`. Nothing
existing changes meaning; every pre-feature row reads as before.

- **PAY ONLINE / PAY WITH CASH.** The customer chooses on the public review step, on the deposit link
  (`depositLink.chooseCash`), and on every balance email (`/api/pay/balance/:token/cash`, GET asks, POST
  records). Cash at booking waives the deposit — `depositAmount` is written as 0, the booking confirms on
  submit, and it reads "Cash pending" until the owner records the money. A cash choice on an invoice pauses
  the automatic card reminders (`sendDueBalanceReminders` skips it) and alerts the owner once
  (`claimInvoiceCashPreference` is the once-only claim). A preference is never a lock: the card link keeps
  working, and a card payment landing anyway settles through the usual path.
- **Paid in Cash is one door onto the existing offline settlement, not a second system.**
  `admin.markPaidInCash` → `cashPayment.payBookingInCash`: finds the completed job's balance invoice, issues it
  quietly first if the completion never filed one (`issueBalanceForCompletedBooking(..., { notifyOwner: false })`),
  then settles it through `db.recordOfflineInvoicePayment` at the invoice's exact amount with method cash.
  `finishOfflineSettlement` (close the open Checkout, receipt, tip ask) is shared with Record offline
  payment on the invoice page. Only a `completed` booking qualifies; the UI offers the button only there.
- **Airbnb never takes a deposit.** `depositRateFor(type, config)` in `shared/pricing.ts` is the one rule
  every quote path reads (calculateQuote, calculateCatalogQuote, booking.create, deposit link, admin
  booking, and the deposit-link page's preview). An Airbnb booking confirms on submit with no Stripe step
  and bills its full amount once after the cleaning through the ordinary balance invoice (approved
  default). Its position reads Unpaid → Paid / Paid in Cash. Settlements are booked as kind `full` when no
  deposit was captured (`settlementKind`), `balance` otherwise — for card and cash alike.
- **Customers see "Service Type — Month D, YYYY", never INV-…** (`shared/invoiceReference.ts`). Balance
  invoices snapshot `serviceType`/`serviceDate` from the booking at creation; manual invoices take what the
  owner entered on the create form and otherwise read "Cleaning services" with no date (never an invented
  one). The number stays on the admin pages, in Stripe metadata, and in the owner's alerts. Do not put it
  back into a customer email, a reminder, a receipt, the pay pages, or a Stripe line.
- Never touch the live scheduled jobs for any of this — the reminder sweep's skip is inside the job.

## Booking rescheduling and route branding — September 1, 2026

Migration 0032 adds only rescheduling metadata: hash-only customer access fields
on `bookings`, iCal source-date provenance, a `booking_reschedule_requests`
workflow table, and immutable `booking_schedule_events`. An admin exact move or
date-known/time-pending move uses one database transaction that changes only the
schedule fields, clears previously claimed reminder timestamps, resolves the
related request when applicable, and writes the audit event. Booking identity,
customer, assignment, service, price, deposit, add-on snapshots, invoices, and
payments are deliberately untouched. Exact moves run the same lead-time,
duration, 7 PM close, lunch, occupancy, expired-hold cleanup, and unique-slot
checks as booking creation. Pending-time moves require a date on which at least
one legal slot exists and store `scheduledTime=NULL`, releasing the old unique
slot immediately.

Customer reschedule URLs are random bearer credentials whose plaintext appears
only in the emailed URL; the database stores a SHA-256 hash plus expiry. A
customer proposal never changes the booking. Admin may approve the proposal,
counter it, or decline it; a customer may accept only the currently stored admin
counter. Each effective move rotates the customer access link, sends a bilingual
customer confirmation, and emails the assigned cleaner when that employee has an
address. Customer requests alert the owner. All attempts use dedicated durable
`email_log` types. The admin Calendar, Appointments page, and staff schedule show
date-known/time-pending work explicitly rather than rendering a fake time.

Daily health reports include upcoming pending-time jobs and customer reschedule
requests unanswered for more than 24 hours. iCal reconciliation and Brain/API
moves use the same atomic schedule and audit foundation, while preserving their
existing eligibility and public response contracts.

The browser-tab favicon is controlled by the managed `VITE_APP_LOGO` value, not
only by the checked-in `client/public/favicon.ico`. The September 1 incident was
caused by that managed value pointing at a translation-glyph asset, which the
platform served byte-for-byte at `/favicon.ico` on every host. The managed value
now points at the existing square Grapefruit logo in production storage. Public
routes also ship `manifest.webmanifest`, a Grapefruit Apple touch icon, and
server-rendered localized Open Graph/Twitter metadata with an absolute Grapefruit
social image. Admin and staff retain their route-scoped manifests and app
identities. Future favicon incidents must check both repository files and the
managed app-logo setting before changing assets.

## Grandfathered pricing, apartment square footage, tier editor — September 28, 2026

Migration 0034 adds `customers.grandfatheredPriceCents/ServiceType/Note/At/ByUserId`
and `bookings.grandfatheredBaseCents/CustomerId`. A grandfathered price is one
customer's whole per-cleaning figure for one service, before extras; it is set
from the customer record (Admin → Customers → Set grandfathered price, prefilled
from the customer's latest completed cleaning) and applied only when a new
booking's contact matches that record by normalized email or phone
(`shared/priceLock.ts`: lowercase email, digits-only phone with a leading US
country code dropped). The service address is a secondary signal only: it never
applies a price by itself, it drives the "Apply their rate" suggestion on the
booking's Details. When the lock applies, `calculateQuote`/`calculateCatalogQuote`
take it as a third/fourth argument: the locked figure replaces the tier price
(no "starting at", no custom quote), extras and coupons still add, and the
recurring discount does not stack. The public flow, the admin form and the
deposit link all price through it and record it on the booking; the balance
invoice inherits the booking total. `admin.repriceBooking` is the manual
fallback (one booking, a chosen customer's rate or back to the catalog; a paid
deposit stays paid; finished jobs are adjusted on their invoice instead). The
public booking preview shows catalog pricing until submit; the deposit link's
preview receives `priceLock` and shows the real figure. Nobody without a lock is
affected in any way.

Home size has a ceiling (`MAX_HOME_SQFT`, 10,000) shared by every square-footage
input and by `plausibleVerifiedSqft`: a county record above it is a building or
a mismatch and is never applied — even with no entered size to compare against —
on the public flow, the admin form's records-only path, and the deposit link's
address step. An address naming a unit (`looksLikeUnitAddress`) is an apartment
whatever the toggle says: no lookup, and the quote and booking pages ask for the
unit's exact square footage instead of auto-filling. The admin form's size cap
moved from 20,000 to the same 10,000.

The Services & Pricing tier editor (`shared/tierDraft.ts`) edits rows with their
own min and max, inserts a tier between any two rows, and on save sorts by max
sq ft, snaps each min to the previous max, and lists every boundary it
straightened as a warning. The stored ladder shape and the server's strict
validation are unchanged.

## Returning customers, review requests, customer picker, tap-to-text — September 28, 2026

Recurring plans are for returning customers (`shared/returningCustomer.ts`). A
customer is returning when their normalized email or phone matches a customer
row with at least one booking that is completed AND paid: a paid invoice (card
through the balance link, cash or another method the owner recorded), or — with
no invoice at all — a captured deposit that covered the whole job. An open
invoice, a cancelled job, or a completed job nobody billed does not count. The
public pricing page shows one-time prices only (no frequency toggle), the quote
wizard has no frequency step, and the booking form shows the note "Recurring
plans with savings unlock after your first cleaning." until the review step,
where `booking.returningCustomer` (a rate-limited yes/no on the typed contact)
unlocks the plan chips and their discounts. `booking.create` applies the same
rule to what actually arrives and refuses a recurring frequency from a
first-time customer with one localized message; Admin → New booking is never
gated. The recurring discounts themselves (`pricing_config.frequencyDiscounts`)
are unchanged.

The review request (`server/reviewRequests.ts`) runs on the daily
`/api/scheduled/sendReminders` beat after the balance reminders, in its own
try/catch. Candidates are completed jobs not yet asked (`bookings.reviewEmailSentAt`
null, migration 0035), never auto-booked turnovers; the sweep sends when the job
is paid by the definition above and its settlement (the paid invoice's `paidAt`,
else the completion thank-you's timestamp) is between 20 hours and 14 days old —
so nothing in history is emailed on deploy. The claim is a conditional UPDATE
before the send (once per job), the email is logged as `review_request` against
the booking, it is skipped for `marketingUnsubscribedAt`, and it carries the same
one-click unsubscribe link as the nudges (`customers.marketingToken`, minted if
missing). The button goes to `google_review_url` from Admin → Settings (validated
as an http(s) URL on save), or to the site's testimonials page when blank. On a
customer's first completed one-time job the email adds that recurring plans are
now available, with the booking link. Nothing is sent without a public origin.

Admin → New booking has an existing-customer search (name, email or phone,
digits matched with punctuation stripped) that prefills name, phone, email,
language and address and sends `customerId`; `createAdminBooking` books on that
row and refreshes it from the (editable) fields — a caller naming the row with no
contact (the brain write API) still skips the refresh. Admin → Invoices opens a
customer popout from the customer's name (contact, language, recent bookings)
where the invoice's service type and date — the bill's name on every email and
the pay page — are edited through `admin.updateInvoiceReference`; money is never
touched there.

Tap-to-text: `text_number` and `text_name` are public settings (siteInfo) edited
in Admin → Settings → Reviews & texting; the booking flow renders an `sms:` link
("Questions? Text Karyme directly") under the step card on every step, and hides
it while the number is blank. `google_review_url` stays admin-only.

## Add-ons never duplicate the service; totals keep their cents — September 28, 2026

Production case GFC-9RZ3VG: a Deep Cleaning at 3,000 sq ft ($413.99) was
confirmed at $473.99 with "Extras: Deep cleaning". The add-on was not
auto-selected — every add-on list offered "Deep cleaning ($60)" for every
service and the server accepted it. `shared/addonRules.ts` now names what each
service includes (`deep` → `deepClean`, `moveinout` → `moveOut`); the quote
wizard, booking form, deposit link and invoice checklist show such an add-on
as "Included" and unselectable (the catalog picker takes a `serviceType`), a
service change drops it from the selection (and from a deposit link's stored
extras), the booking form strips it from a handoff URL, and the server refuses
it everywhere an add-on arrives: `booking.calculate`, `booking.create`, the
deposit link's `createSession`/`confirm`/`chooseCash` (`get` never prices a
stale one), and `resolveLineItems` for balance approval and manual invoices
(`server/addonRules.ts` → `assertNoDuplicateAddons`, bilingual message). The
same add-on stays a normal upsell on any other service. Admin → New booking
has no add-on list, so nothing changed there. The customer-facing name maps
moved to `server/names.ts` (a leaf module); the booking router re-exports them.

The "$474": `bookings.totalAmount`/`depositAmount` are the legacy whole-dollar
INT columns (`normalizeBookingMoney` rounds the exact cents into them for
rollback). `exactDollars(cents, legacy)` in `shared/money.ts` is now the one
way to read money for display, and `stripPayToken` — every list payload —
returns exact `totalAmount`/`depositAmount`; `booking.confirm` and
`booking.byReference` (the confirmation page), the tip page and email, the
balance-approval context, the brain ticker and the resent deposit-link email
all read through it. Emails already did. The client never reads the legacy
figure any more; the confirmation page formats the total with `formatPrice`.

## Manual invoice service address; admin custom price — November 9, 2026

A manual invoice can now carry where the work was done. `invoices.serviceAddress`
/`serviceCity`/`serviceZip` (nullable varchars, migration 0036) are written by
`issueManualInvoice` from `admin.createInvoice`, which takes the three optional
trimmed strings and refuses a city or ZIP without a street. The Create invoice
dialog prefills them from the picked customer's record (editable) and holds the
send button while a city or ZIP has no street. `InvoiceEmailFacts` carries the raw
columns and `manualServiceAddress()` composes the one line: the manual email's
`Address:` line (the same `BalanceEmailData.address` a balance email fills from
its booking), the Stripe line description (`<reference> · <address>` for manual
invoices only; balance invoices keep `· Booking <ref>`), and the cash-choice page
(a line under the bill's name — it reads `data.address`, so a balance invoice
shows its booking's address there too). The opened row (`describeInvoiceContext`)
shows a plain "Manual invoice" note with a Property → "Service address" row when
one is stored; without one it still reads "No property linked to this invoice".
The no-booking view gained `tone` (amber warning vs plain note) and an optional
`property`. A balance invoice never reads these columns: with its booking gone
the row shows no property whatever the columns hold.

Custom price on Admin → New booking (Appointments and the calendar day-click
share the dialog). `PriceLock` gained `source: "grandfathered" | "custom"` and
`reason`; `lockFromBookingOverride(row)` builds a custom lock from the booking's
own columns `customPriceCents` / `customPriceReason` / `customPriceByUserId` /
`customPriceAt` (migration 0036). `lockForBooking` returns the custom lock first
and the customer's standing rate otherwise, so the deposit link reprices from
the agreed figure on every edit; `grandfatheredColumns` records only
grandfathered locks. `admin.createBooking` takes `customPrice: { amount, reason }`
(positive, cents, at most $100,000, reason 3–500 characters, requires
`serviceType`), stamps `byUserId: ctx.user.id`, and `createAdminBooking` prices
through the same `computeBasePrice(..., lock)` path as a grandfathered rate —
flat base, no recurring discount, extras on top, deposit from the total; the
result carries `customPrice`, and `grandfathered` only for a real grandfathered
lock. The public `booking.create` schema has no such field (an unknown key is
dropped). Admin rows carry `customPrice: { amount, reason, setBy, setAt }` via
`db.getUsersByIds`; the Details "Rate" row shows the grandfathered badge
relabelled "Custom price" with "$X (reason) — set by Name"; no grandfathered
suggestion is made for a custom-priced booking; `repriceBooking` (Change rate)
clears the custom columns. The owner notification adds `Price: CUSTOM PRICE —
$X per cleaning (reason)`; the pay page says "Your agreed price" (the lock's
`source` rides `priceLock`) instead of "Your original price". The dialog's
toggle prefills the catalog figure from `booking.calculate` once the service and
size are known. `fmtMoney` now shows two decimals whenever an amount has cents.

Known and unchanged: email bodies still format money with the whole-dollar
`fmtUsd` ("$390 USD" for $389.50) — pre-existing across every email template;
stored and charged amounts keep their cents.

## Holiday / surge pricing — December 24, 2026
Date ranges that raise the BASE price by a percent, by the day of the cleaning (never the day of booking). The owner
edits them in Admin → Services & Pricing → Surge pricing. Rules and arithmetic: `shared/surcharge.ts`; repricing an
existing booking: `server/surcharge.ts`.

- **Storage.** One JSON setting, `surge_pricing`, seeded by migration 0037 with `INSERT IGNORE` (it never overwrites).
  One rule can hold several date spans, which is how the +50% covers Dec 24–25 and Dec 31–Jan 1. Overlaps never add
  up: the highest percent wins. A span that has ended is inactive by the calendar alone; there is no job to run. A
  value that does not parse means no surcharge, never a broken quote.
- **Order of the money.** base + surcharge on the base + add-ons, then the recurring discount, then the coupon, then
  the deposit. `base` in a breakdown is always the pre-surcharge figure. Locked and custom prices are surcharged too.
- **Snapshot.** Percent, amount and both labels are pinned on the booking (`surcharge*` columns). `surchargeMode` is
  `auto`, `waived` (an admin took it off; a new date never brings it back) or NULL (made before this shipped).
- **Existing bookings are never repriced on their own.** Migration 0037 backfills nothing. A deposit link sent before
  the deploy keeps its price whatever date the customer picks, because its mode is NULL.
- **Moving a booking** to a date with another rate changes the price only with `confirmedTotalCents` equal to the new
  total; without it the server refuses and names both figures. The stored total moves by the difference the surcharge
  makes, not by a fresh quote, so today's catalog never leaks into an agreed price. Deposits already paid stay; the
  balance takes the difference. A booking with a balance invoice is refused.
- **Counter-offers** store the confirmed price on the request (`counterPricing`); the customer sees it before accepting.
- **Brain API** reschedule answers 409 with old and new totals until the call is repeated with `confirmNewTotal`.
- **Airbnb calendar moves** have nobody to confirm a price: the cleaning moves, the price stays, the owner is alerted.
- The surcharge on invoices, receipts and the Stripe description is a line that explains the total, not a stored line
  item: the balance is net of the deposit, so the parts would not add up to it.

# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

### Backend (FastAPI)
```bash
# Install dependencies (Python 3.12, managed by uv)
uv sync

# Run backend (hot-reload)
uv run uvicorn app.main:app --reload
# → http://127.0.0.1:8000  (serves built frontend SPA)
# → Admin UI: http://127.0.0.1:8000/admin  (token: admin123)
```

### Frontend (React + Vite)
```bash
cd frontend
npm install
npm run dev      # Dev server at http://127.0.0.1:5173 (proxies /api → :8000)
npm run build    # Production build → frontend/dist/ (served by FastAPI)
```

### Testing
```bash
# Integration smoke test (requires running backend on :8000)
uv run python scripts/smoke_test.py
```

## Architecture

**SmartBookingSystem v2** is a web-first appointment and reservation management SaaS for small service businesses (restaurants, hair salons, nail salons, …), with a **FastAPI backend** and **React + Vite frontend**. It evolved from a restaurant-only booking system (v1); the v1 restaurant/slot endpoints and models are kept for backward compatibility during migration.

Before making broad product, data-model, or UI decisions, read `docs/product-direction.md`. It captures the intended positioning: keep the existing repository, reuse the v1 backend strengths, rebuild the v2 frontend around a practical web-first B2B SaaS, provide mobile responsive customer booking pages, and defer PWA/native app work until later.

```
app/
  main.py            # FastAPI app, v1 route handlers, startup seed data
  routes_v2.py       # v2 routes: business/service/resource/staff/appointment + time-conflict logic + v2 seed
  routes_owner.py    # business-owner accounts: passwordless email-code register/login, /api/owner/* scoped to own business
  engine.py          # v1 logic: waitlist dispatch, claim/payment TTL expiry
  table_assignment.py  # v1 table-combination matching algorithm
  models.py          # SQLAlchemy ORM models (v1 + v2 sections)
  schemas.py         # Pydantic request/response schemas (v1 + v2 sections)
  db.py              # SQLAlchemy engine + session factory (SQLite)
  config.py          # Environment variables with defaults
  emailer.py         # SMTP sender (falls back to console in dev)
  static/            # Fallback SPA files (overridden by frontend/dist at runtime)
frontend/src/
  App.jsx            # single-file React app: v2 booking flow (business→service→time grid), claim/pay pages, admin v1·v2 tabs
  main.jsx           # Vite entry point
scripts/
  smoke_test.py      # End-to-end integration test via HTTP (v1 flow)
restaurant_booking.db  # SQLite database (auto-seeded on first run)
```

### v2 domain model (`app/models.py`, v2 section)
- **Business** (`business_type`: restaurant, hair_salon, nail_salon, massage_shop, tutoring, clinic, studio, other)
- **Service** — what the customer books; `duration_minutes` + `buffer_minutes` + optional price
- **Resource** (`resource_type`: table, chair, room, station, …); `capacity` only matters for restaurant-style resources
- **Staff**, **Customer** (scoped to a business), **Appointment** (time-range-based), **AppointmentResource** (M:N), **BusinessWaitlistRequest**
- Appointment statuses: pending / confirmed / cancelled / completed / no_show; deposit statuses: not_required / pending / paid / expired / refunded / failed

### v2 booking rules (`app/routes_v2.py`)
- Conflict: `new_start < existing_end AND new_end > existing_start` against pending/confirmed appointments on the same resource (`has_time_conflict`)
- `end_time = start + duration_minutes + buffer_minutes`
- Auto resource assignment: smallest free resource fitting `party_size`, else first free; none free → response `{"status": "waitlist_recommended"}`
- If `staff_id` given, staff double-booking is also rejected
- `party_size` required only for `business_type == "restaurant"`; restaurants get a mock deposit (`DEPOSIT_PER_PERSON × party_size`, status `pending`)
- Public appointment/waitlist creation requires a recent email verification (same gate as v1)
- `GET /api/public/businesses/{id}/availability?service_id=&day=&staff_id=` computes candidate start times (30-min steps within the business's `BusinessHour` rows — weekday-based, split shifts allowed, no rows for a weekday = closed; businesses without any rows fall back to per-type defaults). Past times filtered by the business's own `timezone`. With `staff_id`, that staff member must also be free.
- **Restaurant deposits**: restaurant appointments are created `pending` with an `AppointmentPayment` (TTL `PAYMENT_TTL_SECONDS`); `POST /api/public/v2/payments/{token}/complete` confirms. Expiry (`expire_v2_payments` in engine_tick) cancels the appointment and dispatches the waitlist. Other business types confirm instantly.
- Owner endpoints `GET/PUT /api/owner/business-hours` manage the weekly schedule (UI: 영업시간 editor on /owner)
- Demo seed (`seed_v2_demo_data`): Mosu Seoul (restaurant), Atelier Hair (hair_salon). MVP focuses on these two; `RETIRED_DEMO_BUSINESSES` removes retired demos (e.g. Muse Nail Studio) from existing DBs at startup

### v2 waitlist offer flow (`app/routes_v2.py`, mirrors the v1 claim state machine)
- Admin sets an active appointment to `cancelled`/`no_show` → `dispatch_v2_waitlist` offers the freed window to the oldest overlapping active `BusinessWaitlistRequest`
- Offer = `AppointmentClaim` (TTL `CLAIM_TTL_SECONDS`) + `[매장명] 예약 가능 알림` email with `/claim/{token}` link; logged to `NotificationLog` with `[v2]` prefix
- `POST /api/public/v2/claims/{token}/accept` → appointment confirmed immediately (no payment step)
- `expire_v2_claims` runs in `engine_tick` / admin engine-run; expired offers mark the waitlist row `expired` (no re-offer loop) and dispatch the next waitlister
- Frontend `/claim/{token}` page tries the v1 claim endpoint first, falls back to v2

### Frontend serving
In production, `frontend/dist/` is built and FastAPI serves it as a StaticFiles mount. The SPA handles four client-side routes (`/`, `/admin`, `/claim/:token`, `/pay/:token`); all unknown paths fall back to `index.html`.

In dev, Vite proxies `/api/*` to port 8000 and serves the React app on port 5173.

### v1 reservation lifecycle (legacy, restaurant-only)
1. Guest requests email verification code → confirms code → creates reservation
2. Backend runs `table_assignment.py` to find best table combo (prefer single table; allow up to 3 combinable tables; minimize waste)
3. Duplicate guard: same email+slot blocked; same email/phone within overlapping time window blocked

### Waitlist + TTL state machine
- **Slot opens** (cancellation or payment expiry) → `engine.py` dispatches oldest matching `WaitlistRequest`
- **Offer dispatched** → email sent with claim link; `Claim` created with TTL (`CLAIM_TTL_SECONDS`, default 180 s)
- **Guest accepts claim** → `Payment` created with TTL (`PAYMENT_TTL_SECONDS`, default 600 s)
- **Payment completed** → reservation confirmed
- **Claim or payment expires** → slot reopened, next waitlister notified

**APScheduler** calls `engine_tick()` every 20 seconds to process expiries.

### Key environment variables (`app/config.py`)
| Variable | Default | Purpose |
|---|---|---|
| `ADMIN_TOKEN` | `admin123` | Admin API auth header `X-Admin-Token` |
| `CLAIM_TTL_SECONDS` | `180` | Seconds to accept a waitlist offer |
| `PAYMENT_TTL_SECONDS` | `600` | Seconds to complete payment |
| `DEPOSIT_PER_PERSON` | `5000` | Mock deposit amount (KRW) |
| `SMTP_*` | — | SMTP config; omit for console email output |

### Security model
- **Admin token**: `ADMIN_TOKENS` (config.py). Production (Vercel) refuses to boot unless `ADMIN_TOKEN` env is set; the `admin123` default and `DEV_FALLBACK_ADMIN_TOKEN` exist only in local dev.
- **Email verification tokens**: confirming a 6-digit code returns a `verification_token` (stored on the EmailVerification row). All public create endpoints (v1 reservations/waitlist, v2 appointments/waitlist, owner register/login) and lookup endpoints (`my-appointments`, `my-reservations`, `booked-slots`) require email + this token — knowing an email alone grants nothing. Re-confirming only returns the token when the code matches.
- **Owner sessions**: only SHA-256 hashes stored in DB; raw token returned once to the client.
- **Public staff API** returns id/display_name/role only (`serialize_staff_public`); contact details are owner/admin-only.
- **Booking races**: `create_appointment` / claim accept take a `FOR UPDATE` row lock on the chosen resource and re-check the window before insert (no-op on SQLite, effective on Postgres).
- **HTTP**: CORS restricted (`ALLOWED_ORIGINS` env adds extras in prod), OpenAPI docs disabled on Vercel, security headers incl. CSP set by middleware in main.py.
- **Emailer**: without SMTP config, prod fails closed (no codes/links in logs); dev prints to console.

### Owner accounts (`app/routes_owner.py`)
Three auth tiers: guests (email verification per booking), **business owners** (`X-Owner-Token`), platform admin (`X-Admin-Token`).
- Register/login are passwordless: both require a recent email verification (same 6-digit code flow guests use), then issue an opaque `OwnerSession` token (TTL `OWNER_SESSION_TTL_SECONDS`, default 7 days)
- `POST /api/public/owner/register` creates Business + BusinessOwner + session in one step; one business per owner email (unique)
- All `/api/owner/*` endpoints resolve the session to `owner.business_id` and only touch that business (dashboard, services/resources/staff creation, appointment status changes with waitlist dispatch, waitlist dispatch/delete, logout)
- Owner dashboard UI at `/owner`; demo owners seeded: `mosu.owner@example.com`, `atelier.owner@example.com` (login with console-printed codes)

### Admin API
All admin endpoints require the header `X-Admin-Token: <ADMIN_TOKEN>`. Key endpoints:

v2:
- `GET /api/admin/v2/dashboard` — full v2 snapshot (businesses with services/resources/staff/appointments/waitlists)
- `POST /api/admin/businesses` — create business; nested `/services`, `/resources`, `/staff` create children
- `POST /api/admin/appointments/{id}/status` — set confirmed/cancelled/completed/no_show; cancel/no-show auto-dispatches a waitlist offer
- `POST /api/admin/v2/waitlist/{id}/dispatch` — force-send an offer to one waitlister; `DELETE /api/admin/v2/waitlist/{id}` removes it

v1 (legacy):
- `GET /api/admin/dashboard` — v1 snapshot (restaurants, tables, slots, waitlist, logs)
- `POST /api/admin/open-slots/{id}/dispatch` — manually trigger next waitlister
- `POST /api/admin/engine/run` — manually run expiry checks

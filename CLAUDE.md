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

```
app/
  main.py            # FastAPI app, v1 route handlers, startup seed data
  routes_v2.py       # v2 routes: business/service/resource/staff/appointment + time-conflict logic + v2 seed
  engine.py          # v1 logic: waitlist dispatch, claim/payment TTL expiry
  table_assignment.py  # v1 table-combination matching algorithm
  models.py          # SQLAlchemy ORM models (v1 + v2 sections)
  schemas.py         # Pydantic request/response schemas (v1 + v2 sections)
  db.py              # SQLAlchemy engine + session factory (SQLite)
  config.py          # Environment variables with defaults
  emailer.py         # SMTP sender (falls back to console in dev)
  static/            # Fallback SPA files (overridden by frontend/dist at runtime)
frontend/src/
  App.jsx            # ~1400-line single-file React app (currently v1 restaurant UI)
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
- Demo seed (`seed_v2_demo_data`): Mosu Seoul (restaurant), Atelier Hair (hair_salon), Muse Nail Studio (nail_salon)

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

### Admin API
All admin endpoints require the header `X-Admin-Token: <ADMIN_TOKEN>`. Key endpoints:

v2:
- `GET /api/admin/v2/dashboard` — full v2 snapshot (businesses with services/resources/staff/appointments/waitlists)
- `POST /api/admin/businesses` — create business; nested `/services`, `/resources`, `/staff` create children
- `POST /api/admin/appointments/{id}/status` — set confirmed/cancelled/completed/no_show

v1 (legacy):
- `GET /api/admin/dashboard` — v1 snapshot (restaurants, tables, slots, waitlist, logs)
- `POST /api/admin/open-slots/{id}/dispatch` — manually trigger next waitlister
- `POST /api/admin/engine/run` — manually run expiry checks

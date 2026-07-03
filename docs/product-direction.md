# SmartBookingSystem Product Direction

This document captures the product decisions that should guide future work on
SmartBookingSystem. Treat it as the north star when changing the data model,
API, frontend UI, README, demos, and deployment story.

## Core Decision

SmartBookingSystem should stay in the existing repository and evolve from v1
into v2. Do not rebuild from scratch.

The backend work already done in v1 is valuable and should be reused where it
makes sense:

- Email verification
- Appointment/reservation creation
- Conflict checks
- Waitlist registration
- Waitlist claim links
- Simulated deposit/payment TTL
- Admin dashboard
- Vercel deployment
- SQLite local development and PostgreSQL-compatible production path

The frontend, however, should be redesigned for v2. The v1 UI feels like a
single premium restaurant booking page. v2 should feel like a practical booking
operations SaaS.

## Product Positioning

SmartBookingSystem v2 is a web-first appointment and reservation management
SaaS for small service businesses.

It is not a CatchTable clone.

CatchTable is primarily a restaurant discovery, booking, review, and waiting
platform. SmartBookingSystem is an operations tool for businesses that already
receive bookings and need a better way to manage appointments, staff,
resources, customers, no-shows, reminders, and waitlists.

Korean positioning:

> SmartBookingSystem v2는 식당, 미용실, 네일샵처럼 예약제로 운영되는
> 소규모 비즈니스가 서비스, 직원, 리소스, 고객 예약, 노쇼, 대기 관리를
> 하나의 웹 대시보드에서 처리할 수 있게 해주는 예약 운영 SaaS다.

## Web First

The project should be web-first.

Initial shape:

- Customer: mobile responsive web booking page
- Business owner/staff: desktop and tablet web dashboard
- Platform admin: web admin panel

Later expansion:

- PWA if repeat usage and notification needs become important
- Native app only much later, if there is a strong customer-side reason

Do not start with a native mobile app. It adds app store review, push setup,
device testing, and extra release complexity before the product proves that
customers will use it repeatedly.

## Target Users

Primary users are business owners and staff, not general consumers browsing for
places.

- Business owner: reservation status, no-show management, customer history,
  operating stats
- Staff: today's appointments, customer notes, schedule conflicts, status
  changes
- Customer: book or join waitlist from a mobile web link without installing an
  app
- Platform admin: manage business accounts and system-level settings

## MVP Business Types

Keep the first v2 scope intentionally small:

1. Restaurant
2. Hair salon

Polish these two end-to-end before adding more types.

Later possible types:

- Nail salon
- Massage shop
- Beauty clinic
- Tutoring studio
- Personal training
- Small clinic
- Photo/rental studio

## Domain Shift

The core v2 model should generalise the v1 restaurant concepts:

| v1 | v2 |
| --- | --- |
| Restaurant | Business |
| Course / meal period | Service |
| DiningTable | Resource |
| Reservation | Appointment |
| ReservationTable | AppointmentResource |
| Guest fields | Customer |
| Restaurant waitlist | BusinessWaitlistRequest |
| Fixed slot | Service-duration-based time range / availability |

Important rules:

- `party_size` is required mainly for restaurants.
- `capacity` matters mainly for restaurant-like resources.
- Salons care more about service duration, staff, and resource availability.
- v1 restaurant routes can remain during migration, but v2 UI should not be
  shaped around them.

## Core Booking Logic

v2 appointment conflict logic should be time-range based:

```text
new_start < existing_end AND new_end > existing_start
```

Only active appointment statuses should block availability:

- `pending`
- `confirmed`

Appointment end time should come from:

```text
start_time + service.duration_minutes + service.buffer_minutes
```

If a staff member is selected, staff conflicts must also be checked.

## Waitlist Direction

The v1 restaurant waitlist email flow should be preserved:

- A slot opens after cancellation or payment expiry.
- The oldest matching waitlist request is offered the slot.
- A claim token is created.
- The customer receives an email with a claim link.
- The offer expires after a TTL.
- If it expires, the next matching waitlister can be notified.

For v2, this is generalised from restaurant-only `WaitlistRequest` to
`BusinessWaitlistRequest` + `AppointmentClaim`: cancelling or no-showing an
appointment automatically offers the freed window to the oldest overlapping
waitlister by email, offers expire after `CLAIM_TTL_SECONDS` and escalate to
the next waitlister, and accepting a v2 offer confirms the appointment
immediately (no payment step yet).

## UI Direction

The v1 UI should not be stretched into v2.

v1 UI:

- Premium restaurant booking feel
- Restaurant hero page
- Course and party-size flow
- Deposit-first restaurant reservation

v2 UI:

- Quiet, practical SaaS dashboard
- Business/service/resource/staff model visible in the interface
- Dense but readable operational screens
- Customer-facing mobile booking flow
- Admin dashboard with appointments, waitlists, resources, staff, no-shows, and
  customer notes

Recommended screen split:

- Customer booking page: business -> service -> staff/time -> customer info ->
  booking or waitlist
- Staff dashboard: today's appointments, status changes, customer notes
- Owner dashboard: waitlists, no-shows, utilisation, business setup
- Claim/pay pages: preserve the existing waitlist claim and payment flows while
  gradually adapting them to v2

## MVP Includes

- Business creation
- Service creation
- Resource creation
- Staff creation
- Customer creation or lookup
- Appointment creation
- Appointment conflict checks
- Resource assignment
- Waitlist creation
- Email verification
- Waitlist email offer flow
- Mock deposit for restaurant-style bookings
- Appointment status changes: pending, confirmed, cancelled, completed, no_show
- Basic admin dashboard
- Demo data for restaurant and hair salon (nail salon deferred until these two are polished)

## MVP Excludes

- Native mobile app
- Real payment settlement
- POS integration
- Marketplace discovery
- Reviews
- Map search
- AI recommendation
- Complex payroll/roster management
- Inventory management
- SMS as a default channel
- Multi-branch franchise management

## Technical Direction

Current stack is acceptable and should not be replaced just for fashion:

- Backend: FastAPI, Python, SQLAlchemy
- Frontend: React + Vite
- Database: SQLite locally, PostgreSQL-compatible production setup
- Deployment: Vercel
- Email: SMTP or console fallback in development

If the project is later replatformed, Next.js + Supabase + Vercel is a good
candidate, but the current repository should first be completed as a working
v2 web SaaS.

## Privacy And Operations Principles

Collect only the customer data needed for booking operations:

- Name
- Email or phone
- Party size when relevant
- Appointment notes when useful
- Optional allergy/preference/customer notes

Avoid:

- Face photos
- Excessive behavioral tracking
- Cross-business customer data sharing
- Sensitive personal data that is not needed for the booking workflow

Notifications must be treated as unreliable and logged:

- Sent
- Failed
- Recipient
- Channel
- Error detail

## One-Line Decision

SmartBookingSystem should become a web-first B2B booking operations SaaS, with a
mobile responsive customer booking page, a practical owner/staff dashboard,
later PWA support, and native apps only if repeated customer usage makes them
worth the cost.

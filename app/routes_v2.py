"""SmartBookingSystem v2 routes — generalised multi-business booking domain.

v1 (restaurant/slot) endpoints live in main.py and keep working unchanged.
Everything here is built on Business/Service/Resource/Staff/Customer/Appointment
and uses time-range conflict detection instead of fixed slots.
"""
from __future__ import annotations

import secrets
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from .config import (
    APP_BASE_URL,
    CLAIM_TTL_SECONDS,
    DEPOSIT_PER_PERSON,
    PAYMENT_TTL_SECONDS,
)
from .deps import get_db, require_admin
from .emailer import send_email
from .engine import normalize_email, normalize_phone, utcnow, verify_email_session
from .models import (
    Appointment,
    AppointmentClaim,
    AppointmentPayment,
    AppointmentResource,
    Business,
    BusinessHour,
    BusinessOwner,
    BusinessWaitlistRequest,
    Customer,
    NotificationLog,
    OwnerSession,
    Resource,
    Service,
    Staff,
)
from .schemas import (
    AppointmentCreate,
    BusinessCreate,
    BusinessWaitlistCreate,
    ResourceCreate,
    ServiceCreate,
    StaffCreate,
)

router = APIRouter()

ACTIVE_APPOINTMENT_STATUSES = ["pending", "confirmed"]

AVAILABILITY_STEP_MINUTES = 30
# Fallback opening hours for businesses without BusinessHour rows
BUSINESS_HOURS = {"restaurant": [(time(12, 0), time(15, 0)), (time(18, 0), time(22, 0))]}
DEFAULT_HOURS = [(time(10, 0), time(20, 0))]


def default_hours_for(business: Business) -> list[tuple[time, time]]:
    return BUSINESS_HOURS.get(business.business_type, DEFAULT_HOURS)


def business_windows(db: Session, business: Business, day: date) -> list[tuple[time, time]]:
    """Opening windows for a given day: configured BusinessHour rows, else per-type defaults."""
    rows = (
        db.query(BusinessHour)
        .filter(BusinessHour.business_id == business.id, BusinessHour.weekday == day.weekday())
        .order_by(BusinessHour.open_time.asc())
        .all()
    )
    if db.query(BusinessHour).filter(BusinessHour.business_id == business.id).first():
        # Business has configured hours: a weekday without rows is a closed day
        return [(row.open_time, row.close_time) for row in rows]
    return default_hours_for(business)


def _business_now(business: Business) -> datetime:
    """Naive wall-clock 'now' in the business's own timezone (appointment times are stored naive-local)."""
    try:
        tz = ZoneInfo(business.timezone)
    except (KeyError, ZoneInfoNotFoundError, ValueError):
        tz = timezone.utc
    return datetime.now(tz).replace(tzinfo=None)


# ---------------------------------------------------------------------------
# Core scheduling logic
# ---------------------------------------------------------------------------

def has_time_conflict(
    db: Session,
    business_id: int,
    resource_id: int,
    start_time: datetime,
    end_time: datetime,
) -> bool:
    """A new appointment conflicts when new_start < existing_end AND new_end > existing_start."""
    return (
        db.query(Appointment)
        .join(AppointmentResource, AppointmentResource.appointment_id == Appointment.id)
        .filter(
            Appointment.business_id == business_id,
            AppointmentResource.resource_id == resource_id,
            Appointment.status.in_(ACTIVE_APPOINTMENT_STATUSES),
            Appointment.start_time < end_time,
            Appointment.end_time > start_time,
        )
        .first()
        is not None
    )


def staff_has_conflict(
    db: Session,
    staff_id: int,
    start_time: datetime,
    end_time: datetime,
) -> bool:
    return (
        db.query(Appointment)
        .filter(
            Appointment.staff_id == staff_id,
            Appointment.status.in_(ACTIVE_APPOINTMENT_STATUSES),
            Appointment.start_time < end_time,
            Appointment.end_time > start_time,
        )
        .first()
        is not None
    )


def find_free_resource(
    db: Session,
    business_id: int,
    start_time: datetime,
    end_time: datetime,
    party_size: int | None,
) -> Resource | None:
    """Pick the best free resource: smallest capacity that fits the party, else first free."""
    query = db.query(Resource).filter(
        Resource.business_id == business_id,
        Resource.is_active.is_(True),
    )
    if party_size is not None:
        query = query.filter(Resource.capacity >= party_size).order_by(Resource.capacity.asc())
    else:
        query = query.order_by(Resource.id.asc())
    for resource in query.all():
        if not has_time_conflict(db, business_id, resource.id, start_time, end_time):
            return resource
    return None


def get_or_create_customer(
    db: Session,
    business_id: int,
    name: str,
    email: str,
    phone_number: str | None,
) -> Customer:
    norm_email = normalize_email(email)
    customer = (
        db.query(Customer)
        .filter(Customer.business_id == business_id, Customer.email == norm_email)
        .first()
    )
    if customer:
        customer.name = name
        if phone_number:
            customer.phone_number = normalize_phone(phone_number)
        return customer
    customer = Customer(
        business_id=business_id,
        name=name,
        email=norm_email,
        phone_number=normalize_phone(phone_number) if phone_number else None,
    )
    db.add(customer)
    db.flush()
    return customer


def within_service_window(service: Service, start_time: datetime) -> bool:
    """v1's lunch/dinner rule, generalised: a service may restrict bookable
    start times (e.g. Dinner Course 18:00–22:00). Null bounds = unrestricted."""
    start = start_time.time()
    if service.available_from and start < service.available_from:
        return False
    if service.available_until and start >= service.available_until:
        return False
    return True


def _default_service(db: Session, business_id: int, service_id: int | None) -> Service | None:
    if service_id:
        service = db.get(Service, service_id)
        if service and service.business_id == business_id and service.is_active:
            return service
    return (
        db.query(Service)
        .filter(Service.business_id == business_id, Service.is_active.is_(True))
        .order_by(Service.id.asc())
        .first()
    )


def _confirm_appointment(
    db: Session,
    business: Business,
    service: Service,
    customer: Customer,
    resource: Resource,
    start_time: datetime,
    end_time: datetime,
    party_size: int | None,
    staff_id: int | None = None,
    notes: str | None = None,
) -> Appointment:
    """Create an appointment. Restaurants start as `pending` with a deposit
    payment still to be completed; other business types confirm instantly."""
    deposit_required = business.business_type == "restaurant"
    appointment = Appointment(
        business_id=business.id,
        customer_id=customer.id,
        service_id=service.id,
        staff_id=staff_id,
        start_time=start_time,
        end_time=end_time,
        party_size=party_size,
        status="pending" if deposit_required else "confirmed",
        deposit_required=deposit_required,
        deposit_amount_cents=(DEPOSIT_PER_PERSON * party_size) if deposit_required and party_size else None,
        deposit_status="pending" if deposit_required else "not_required",
        notes=notes,
    )
    db.add(appointment)
    db.flush()
    db.add(AppointmentResource(appointment_id=appointment.id, resource_id=resource.id))
    db.commit()
    db.refresh(appointment)
    return appointment


def _create_deposit_payment(db: Session, appointment: Appointment) -> AppointmentPayment:
    payment = AppointmentPayment(
        token=secrets.token_urlsafe(24),
        appointment_id=appointment.id,
        amount=appointment.deposit_amount_cents or 0,
        status="pending",
        expires_at=utcnow() + timedelta(seconds=PAYMENT_TTL_SECONDS),
    )
    db.add(payment)
    db.commit()
    db.refresh(payment)
    return payment


def _appointment_booking_response(db: Session, appointment: Appointment) -> dict:
    """ok-response for a new appointment; restaurants get a payment step."""
    if appointment.deposit_required:
        payment = _create_deposit_payment(db, appointment)
        return {
            "ok": True,
            "status": "payment_required",
            "payment_token": payment.token,
            "amount": payment.amount,
            "appointment": serialize_appointment(db, appointment),
        }
    return {"ok": True, "status": "confirmed", "appointment": serialize_appointment(db, appointment)}


# ---------------------------------------------------------------------------
# v2 waitlist offer flow — mirrors the v1 claim-email state machine
# ---------------------------------------------------------------------------

def _send_offer_email(
    db: Session,
    business: Business,
    waitlist: BusinessWaitlistRequest,
    claim: AppointmentClaim,
) -> tuple[bool, str]:
    url = f"{APP_BASE_URL}/claim/{claim.token}"
    subject = f"[{business.name}] 예약 가능 알림"
    body = (
        f"{waitlist.customer_name}님 안녕하세요.\n\n"
        f"대기하신 시간에 자리가 생겼습니다.\n"
        f"- 매장: {business.name}\n"
        f"- 날짜: {claim.start_time.strftime('%Y-%m-%d')}\n"
        f"- 시간: {claim.start_time.strftime('%H:%M')}\n"
        + (f"- 인원: {waitlist.party_size}명\n" if waitlist.party_size else "")
        + f"- 수락 링크: {url}\n\n"
        f"오퍼는 {CLAIM_TTL_SECONDS // 60}분 동안 유효합니다."
    )
    ok, detail = send_email(waitlist.customer_email, subject, body)
    db.add(
        NotificationLog(
            waitlist_id=waitlist.id,
            claim_id=claim.id,
            channel="email",
            result="sent" if ok else "failed",
            detail=f"[v2] {detail}",
        )
    )
    db.commit()
    return ok, detail


def _create_v2_claim(
    db: Session,
    waitlist: BusinessWaitlistRequest,
    service: Service,
    start_time: datetime,
    end_time: datetime,
) -> AppointmentClaim:
    claim = AppointmentClaim(
        token=secrets.token_urlsafe(24),
        business_id=waitlist.business_id,
        waitlist_id=waitlist.id,
        service_id=service.id,
        start_time=start_time,
        end_time=end_time,
        expires_at=utcnow() + timedelta(seconds=CLAIM_TTL_SECONDS),
        status="active",
    )
    db.add(claim)
    waitlist.status = "offered"
    db.commit()
    db.refresh(claim)
    return claim


def dispatch_v2_waitlist(
    db: Session,
    business_id: int,
    window_start: datetime,
    window_end: datetime,
) -> dict:
    """Offer a freed time window to the oldest matching active waitlister."""
    business = db.get(Business, business_id)
    if not business:
        return {"ok": False, "reason": "business_not_found"}

    candidates = (
        db.query(BusinessWaitlistRequest)
        .filter(
            BusinessWaitlistRequest.business_id == business_id,
            BusinessWaitlistRequest.status == "active",
            BusinessWaitlistRequest.desired_start < window_end,
            BusinessWaitlistRequest.desired_end > window_start,
        )
        .order_by(BusinessWaitlistRequest.created_at.asc())
        .all()
    )
    for waitlist in candidates:
        service = _default_service(db, business_id, waitlist.service_id)
        if not service:
            continue
        proposed_start = max(window_start, waitlist.desired_start)
        if proposed_start >= waitlist.desired_end:
            continue
        if not within_service_window(service, proposed_start):
            continue
        proposed_end = proposed_start + timedelta(minutes=service.duration_minutes + service.buffer_minutes)
        if not find_free_resource(db, business_id, proposed_start, proposed_end, waitlist.party_size):
            continue
        claim = _create_v2_claim(db, waitlist, service, proposed_start, proposed_end)
        ok, detail = _send_offer_email(db, business, waitlist, claim)
        return {"ok": ok, "claim_token": claim.token, "waitlist_id": waitlist.id, "detail": detail}
    return {"ok": True, "reason": "no_matching_waitlisters"}


def set_appointment_status(db: Session, appointment: Appointment, status: str) -> dict:
    """Shared admin/owner status change; freeing an active window dispatches the waitlist."""
    frees_window = appointment.status in ACTIVE_APPOINTMENT_STATUSES and status in {"cancelled", "no_show"}
    appointment.status = status
    db.commit()
    dispatch = None
    if frees_window:
        dispatch = dispatch_v2_waitlist(db, appointment.business_id, appointment.start_time, appointment.end_time)
    return {"ok": True, "appointment": serialize_appointment(db, appointment), "dispatch": dispatch}


def force_dispatch_waitlist(db: Session, waitlist: BusinessWaitlistRequest) -> dict:
    """Shared admin/owner manual dispatch: (re)send an offer to one waitlister."""
    if waitlist.status not in {"active", "offered"}:
        raise HTTPException(status_code=400, detail=f"waitlist_not_active:{waitlist.status}")
    business = db.get(Business, waitlist.business_id)
    service = _default_service(db, waitlist.business_id, waitlist.service_id)
    if not business or not service:
        raise HTTPException(status_code=400, detail="business_or_service_missing")

    stale = (
        db.query(AppointmentClaim)
        .filter(AppointmentClaim.waitlist_id == waitlist.id, AppointmentClaim.status == "active")
        .first()
    )
    if stale:
        stale.status = "expired"
        db.commit()

    start = waitlist.desired_start
    if not within_service_window(service, start):
        return {"ok": False, "reason": "outside_service_hours"}
    end = start + timedelta(minutes=service.duration_minutes + service.buffer_minutes)
    if not find_free_resource(db, waitlist.business_id, start, end, waitlist.party_size):
        return {"ok": False, "reason": "no_free_resource"}
    claim = _create_v2_claim(db, waitlist, service, start, end)
    ok, detail = _send_offer_email(db, business, waitlist, claim)
    return {"ok": ok, "claim_token": claim.token, "detail": detail}


def delete_waitlist_request(db: Session, waitlist: BusinessWaitlistRequest) -> None:
    db.query(AppointmentClaim).filter(AppointmentClaim.waitlist_id == waitlist.id).delete(synchronize_session=False)
    db.delete(waitlist)
    db.commit()


def expire_v2_claims(db: Session) -> int:
    """Expire overdue v2 offers and pass the window to the next waitlister."""
    claims = (
        db.query(AppointmentClaim)
        .filter(AppointmentClaim.status == "active", AppointmentClaim.expires_at < utcnow())
        .all()
    )
    processed = 0
    for claim in claims:
        claim.status = "expired"
        waitlist = db.get(BusinessWaitlistRequest, claim.waitlist_id)
        if waitlist and waitlist.status == "offered":
            # Leave the queue instead of returning to "active" so the same
            # ignored offer isn't re-sent in a loop; next waitlister gets it.
            waitlist.status = "expired"
        db.commit()
        dispatch_v2_waitlist(db, claim.business_id, claim.start_time, claim.end_time)
        processed += 1
    return processed


# ---------------------------------------------------------------------------
# Serializers
# ---------------------------------------------------------------------------

def serialize_business(business: Business) -> dict:
    return {
        "id": business.id,
        "name": business.name,
        "business_type": business.business_type,
        "description": business.description,
        "contact_email": business.contact_email,
        "timezone": business.timezone,
    }


def serialize_service(service: Service) -> dict:
    return {
        "id": service.id,
        "business_id": service.business_id,
        "name": service.name,
        "description": service.description,
        "duration_minutes": service.duration_minutes,
        "buffer_minutes": service.buffer_minutes,
        "price_cents": service.price_cents,
        "available_from": service.available_from.strftime("%H:%M") if service.available_from else None,
        "available_until": service.available_until.strftime("%H:%M") if service.available_until else None,
        "is_active": service.is_active,
    }


def serialize_resource(resource: Resource) -> dict:
    return {
        "id": resource.id,
        "business_id": resource.business_id,
        "name": resource.name,
        "resource_type": resource.resource_type,
        "capacity": resource.capacity,
        "is_active": resource.is_active,
    }


def serialize_staff(staff: Staff) -> dict:
    return {
        "id": staff.id,
        "business_id": staff.business_id,
        "display_name": staff.display_name,
        "role": staff.role,
        "email": staff.email,
        "phone_number": staff.phone_number,
        "is_active": staff.is_active,
    }


def serialize_staff_public(staff: Staff) -> dict:
    """Customer-facing view — no contact details."""
    return {
        "id": staff.id,
        "display_name": staff.display_name,
        "role": staff.role,
    }


def _appointment_dict(appointment: Appointment, customer: Customer | None, service: Service | None, resource_names: list[str]) -> dict:
    return {
        "id": appointment.id,
        "business_id": appointment.business_id,
        "service_id": appointment.service_id,
        "service_name": service.name if service else "—",
        "staff_id": appointment.staff_id,
        "customer_name": customer.name if customer else "—",
        "customer_email": customer.email if customer else "—",
        "start_time": appointment.start_time.isoformat(),
        "end_time": appointment.end_time.isoformat(),
        "party_size": appointment.party_size,
        "status": appointment.status,
        "deposit_required": appointment.deposit_required,
        "deposit_amount_cents": appointment.deposit_amount_cents,
        "deposit_status": appointment.deposit_status,
        "notes": appointment.notes,
        "resources": resource_names,
    }


def serialize_appointment(db: Session, appointment: Appointment) -> dict:
    return serialize_appointments(db, [appointment])[0]


def serialize_appointments(db: Session, appointments: list[Appointment]) -> list[dict]:
    """Batch version: constant number of queries instead of 3 per appointment."""
    if not appointments:
        return []
    customer_ids = {a.customer_id for a in appointments}
    service_ids = {a.service_id for a in appointments}
    customers = {c.id: c for c in db.query(Customer).filter(Customer.id.in_(customer_ids)).all()}
    services = {s.id: s for s in db.query(Service).filter(Service.id.in_(service_ids)).all()}
    assignments = (
        db.query(AppointmentResource)
        .filter(AppointmentResource.appointment_id.in_([a.id for a in appointments]))
        .all()
    )
    resource_ids = {assignment.resource_id for assignment in assignments}
    resources = {r.id: r for r in db.query(Resource).filter(Resource.id.in_(resource_ids)).all()} if resource_ids else {}
    names_by_appointment: dict[int, list[str]] = {}
    for assignment in assignments:
        resource = resources.get(assignment.resource_id)
        if resource:
            names_by_appointment.setdefault(assignment.appointment_id, []).append(resource.name)
    return [
        _appointment_dict(a, customers.get(a.customer_id), services.get(a.service_id), names_by_appointment.get(a.id, []))
        for a in appointments
    ]


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

@router.get("/api/public/businesses")
def list_businesses(db: Session = Depends(get_db)) -> list[dict]:
    businesses = db.query(Business).order_by(Business.name.asc()).all()
    return [serialize_business(business) for business in businesses]


@router.get("/api/public/businesses/{business_id}/services")
def list_business_services(business_id: int, db: Session = Depends(get_db)) -> list[dict]:
    services = (
        db.query(Service)
        .filter(Service.business_id == business_id, Service.is_active.is_(True))
        .order_by(Service.id.asc())
        .all()
    )
    return [serialize_service(service) for service in services]


@router.get("/api/public/businesses/{business_id}/resources")
def list_business_resources(business_id: int, db: Session = Depends(get_db)) -> list[dict]:
    resources = (
        db.query(Resource)
        .filter(Resource.business_id == business_id, Resource.is_active.is_(True))
        .order_by(Resource.id.asc())
        .all()
    )
    return [serialize_resource(resource) for resource in resources]


@router.get("/api/public/businesses/{business_id}/staff")
def list_business_staff(business_id: int, db: Session = Depends(get_db)) -> list[dict]:
    staff_members = (
        db.query(Staff)
        .filter(Staff.business_id == business_id, Staff.is_active.is_(True))
        .order_by(Staff.id.asc())
        .all()
    )
    return [serialize_staff_public(staff) for staff in staff_members]


@router.get("/api/public/businesses/{business_id}/availability")
def business_availability(
    business_id: int,
    service_id: int,
    day: date,
    party_size: int | None = None,
    staff_id: int | None = None,
    db: Session = Depends(get_db),
) -> dict:
    """Candidate start times for a service on a day, with per-slot availability.
    When staff_id is given, that staff member must also be free."""
    business = db.get(Business, business_id)
    if not business:
        raise HTTPException(status_code=404, detail="Business not found")
    service = db.get(Service, service_id)
    if not service or service.business_id != business_id or not service.is_active:
        raise HTTPException(status_code=400, detail="Invalid service")
    if staff_id is not None:
        staff = db.get(Staff, staff_id)
        if not staff or staff.business_id != business_id or not staff.is_active:
            raise HTTPException(status_code=400, detail="Invalid staff")

    total_minutes = service.duration_minutes + service.buffer_minutes
    now = _business_now(business)
    slots = []
    for open_time, close_time in business_windows(db, business, day):
        cursor = datetime.combine(day, open_time)
        closing = datetime.combine(day, close_time)
        while cursor + timedelta(minutes=total_minutes) <= closing:
            if cursor > now and within_service_window(service, cursor):
                end = cursor + timedelta(minutes=total_minutes)
                free = find_free_resource(db, business_id, cursor, end, party_size) is not None
                if free and staff_id is not None:
                    free = not staff_has_conflict(db, staff_id, cursor, end)
                slots.append({"start_time": cursor.strftime("%H:%M"), "available": free})
            cursor += timedelta(minutes=AVAILABILITY_STEP_MINUTES)
    return {"day": day.isoformat(), "service_id": service_id, "staff_id": staff_id, "slots": slots}


@router.post("/api/public/businesses/{business_id}/appointments")
def create_appointment(
    business_id: int,
    payload: AppointmentCreate,
    db: Session = Depends(get_db),
) -> dict:
    business = db.get(Business, business_id)
    if not business:
        raise HTTPException(status_code=404, detail="Business not found")
    service = db.get(Service, payload.service_id)
    if not service or service.business_id != business_id or not service.is_active:
        raise HTTPException(status_code=400, detail="Invalid service")
    if business.business_type == "restaurant" and payload.party_size is None:
        raise HTTPException(status_code=400, detail="party_size is required for restaurants")
    if not verify_email_session(db, str(payload.customer_email), payload.verification_token):
        raise HTTPException(status_code=403, detail="예약 전 이메일 인증이 필요합니다.")

    start_time = payload.start_time.replace(tzinfo=None)
    if not within_service_window(service, start_time):
        raise HTTPException(status_code=400, detail="해당 서비스는 선택하신 시간대에 예약할 수 없습니다.")
    # end_time includes the service buffer so back-to-back bookings respect turnaround time
    end_time = start_time + timedelta(minutes=service.duration_minutes + service.buffer_minutes)

    if payload.staff_id is not None:
        staff = db.get(Staff, payload.staff_id)
        if not staff or staff.business_id != business_id or not staff.is_active:
            raise HTTPException(status_code=400, detail="Invalid staff")
        if staff_has_conflict(db, staff.id, start_time, end_time):
            return {"ok": False, "status": "waitlist_recommended", "reason": "staff_unavailable"}

    if payload.resource_id is not None:
        resource = db.get(Resource, payload.resource_id)
        if not resource or resource.business_id != business_id or not resource.is_active:
            raise HTTPException(status_code=400, detail="Invalid resource")
        if payload.party_size is not None and resource.capacity is not None and resource.capacity < payload.party_size:
            raise HTTPException(status_code=400, detail="Resource capacity too small")
        if has_time_conflict(db, business_id, resource.id, start_time, end_time):
            return {"ok": False, "status": "waitlist_recommended", "reason": "resource_unavailable"}
    else:
        resource = find_free_resource(db, business_id, start_time, end_time, payload.party_size)
        if not resource:
            return {"ok": False, "status": "waitlist_recommended", "reason": "no_free_resource"}

    # Serialize concurrent bookings on the same resource: row lock (Postgres
    # FOR UPDATE; no-op on single-writer SQLite) then re-check the window.
    db.query(Resource).filter(Resource.id == resource.id).with_for_update().first()
    if has_time_conflict(db, business_id, resource.id, start_time, end_time):
        return {"ok": False, "status": "waitlist_recommended", "reason": "resource_unavailable"}

    customer = get_or_create_customer(
        db, business_id, payload.customer_name, str(payload.customer_email), payload.phone_number
    )

    duplicate = (
        db.query(Appointment)
        .filter(
            Appointment.business_id == business_id,
            Appointment.customer_id == customer.id,
            Appointment.status.in_(ACTIVE_APPOINTMENT_STATUSES),
            Appointment.start_time < end_time,
            Appointment.end_time > start_time,
        )
        .first()
    )
    if duplicate:
        raise HTTPException(status_code=409, detail="이미 같은 시간에 등록된 예약이 있습니다.")

    appointment = _confirm_appointment(
        db, business, service, customer, resource,
        start_time, end_time, payload.party_size,
        staff_id=payload.staff_id, notes=payload.notes,
    )
    return _appointment_booking_response(db, appointment)


@router.post("/api/public/businesses/{business_id}/waitlist")
def create_business_waitlist(
    business_id: int,
    payload: BusinessWaitlistCreate,
    db: Session = Depends(get_db),
) -> dict:
    business = db.get(Business, business_id)
    if not business:
        raise HTTPException(status_code=404, detail="Business not found")
    if not verify_email_session(db, str(payload.customer_email), payload.verification_token):
        raise HTTPException(status_code=403, detail="대기 신청 전 이메일 인증이 필요합니다.")

    norm_email = normalize_email(str(payload.customer_email))
    desired_start = payload.desired_start.replace(tzinfo=None)
    desired_end = payload.desired_end.replace(tzinfo=None)
    duplicate = (
        db.query(BusinessWaitlistRequest)
        .filter(
            BusinessWaitlistRequest.business_id == business_id,
            BusinessWaitlistRequest.customer_email == norm_email,
            BusinessWaitlistRequest.status == "active",
            BusinessWaitlistRequest.desired_start < desired_end,
            BusinessWaitlistRequest.desired_end > desired_start,
        )
        .first()
    )
    if duplicate:
        raise HTTPException(status_code=409, detail="이미 같은 시간대의 대기 신청이 있습니다.")

    waitlist = BusinessWaitlistRequest(
        business_id=business_id,
        service_id=payload.service_id,
        desired_start=desired_start,
        desired_end=desired_end,
        party_size=payload.party_size,
        customer_name=payload.customer_name,
        customer_email=norm_email,
        phone_number=normalize_phone(payload.phone_number) if payload.phone_number else None,
        notes=payload.notes,
        status="active",
    )
    db.add(waitlist)
    db.commit()
    db.refresh(waitlist)
    return {"ok": True, "waitlist_id": waitlist.id}


@router.get("/api/public/v2/claims/{token}")
def get_v2_claim(token: str, db: Session = Depends(get_db)) -> dict:
    claim = db.query(AppointmentClaim).filter(AppointmentClaim.token == token).first()
    if not claim:
        raise HTTPException(status_code=404, detail="Claim not found")
    business = db.get(Business, claim.business_id)
    waitlist = db.get(BusinessWaitlistRequest, claim.waitlist_id)
    service = db.get(Service, claim.service_id)
    if not business or not waitlist:
        raise HTTPException(status_code=404, detail="Claim context not found")
    return {
        "token": claim.token,
        "status": claim.status,
        "expires_at": claim.expires_at.isoformat(),
        "business_name": business.name,
        "business_type": business.business_type,
        "service_name": service.name if service else "—",
        "start_time": claim.start_time.isoformat(),
        "end_time": claim.end_time.isoformat(),
        "party_size": waitlist.party_size,
        "customer_name": waitlist.customer_name,
    }


@router.post("/api/public/v2/claims/{token}/accept")
def accept_v2_claim(token: str, db: Session = Depends(get_db)) -> dict:
    claim = db.query(AppointmentClaim).filter(AppointmentClaim.token == token).first()
    if not claim:
        raise HTTPException(status_code=404, detail="Claim not found")
    if claim.status != "active":
        raise HTTPException(status_code=400, detail=f"claim_not_active:{claim.status}")
    if claim.expires_at < utcnow():
        claim.status = "expired"
        db.commit()
        raise HTTPException(status_code=400, detail="claim_expired")

    business = db.get(Business, claim.business_id)
    waitlist = db.get(BusinessWaitlistRequest, claim.waitlist_id)
    service = db.get(Service, claim.service_id)
    if not business or not waitlist or not service:
        raise HTTPException(status_code=400, detail="offer_unavailable")

    resource = find_free_resource(db, business.id, claim.start_time, claim.end_time, waitlist.party_size)
    if resource:
        db.query(Resource).filter(Resource.id == resource.id).with_for_update().first()
        if has_time_conflict(db, business.id, resource.id, claim.start_time, claim.end_time):
            resource = None
    if not resource:
        claim.status = "expired"
        waitlist.status = "expired"
        db.commit()
        dispatch_v2_waitlist(db, business.id, claim.start_time, claim.end_time)
        raise HTTPException(status_code=400, detail="offer_unavailable")

    customer = get_or_create_customer(
        db, business.id, waitlist.customer_name, waitlist.customer_email, waitlist.phone_number
    )
    appointment = _confirm_appointment(
        db, business, service, customer, resource,
        claim.start_time, claim.end_time, waitlist.party_size,
        notes=waitlist.notes,
    )
    claim.status = "accepted"
    waitlist.status = "fulfilled"
    db.commit()
    return _appointment_booking_response(db, appointment)


@router.get("/api/public/v2/payments/{token}")
def get_v2_payment(token: str, db: Session = Depends(get_db)) -> dict:
    payment = db.query(AppointmentPayment).filter(AppointmentPayment.token == token).first()
    if not payment:
        raise HTTPException(status_code=404, detail="Payment not found")
    appointment = db.get(Appointment, payment.appointment_id)
    business = db.get(Business, appointment.business_id) if appointment else None
    customer = db.get(Customer, appointment.customer_id) if appointment else None
    return {
        "token": payment.token,
        "appointment_id": payment.appointment_id,
        "amount": payment.amount,
        "status": payment.status,
        "expires_at": payment.expires_at.isoformat(),
        "business_name": business.name if business else "—",
        "start_time": appointment.start_time.isoformat() if appointment else None,
        "party_size": appointment.party_size if appointment else None,
        "customer_name": customer.name if customer else None,
    }


@router.post("/api/public/v2/payments/{token}/complete")
def complete_v2_payment(token: str, db: Session = Depends(get_db)) -> dict:
    payment = db.query(AppointmentPayment).filter(AppointmentPayment.token == token).first()
    if not payment:
        raise HTTPException(status_code=404, detail="Payment not found")
    if payment.status != "pending":
        raise HTTPException(status_code=400, detail=f"payment_not_pending:{payment.status}")
    if payment.expires_at < utcnow():
        payment.status = "expired"
        db.commit()
        raise HTTPException(status_code=400, detail="payment_expired")
    appointment = db.get(Appointment, payment.appointment_id)
    if not appointment or appointment.status != "pending":
        payment.status = "failed"
        db.commit()
        raise HTTPException(status_code=400, detail="appointment_invalid")

    payment.status = "paid"
    appointment.status = "confirmed"
    appointment.deposit_status = "paid"
    db.commit()
    return {"ok": True, "appointment": serialize_appointment(db, appointment)}


def expire_v2_payments(db: Session) -> int:
    """Expire overdue deposit payments: cancel the pending appointment and
    hand the freed window to the waitlist."""
    payments = (
        db.query(AppointmentPayment)
        .filter(AppointmentPayment.status == "pending", AppointmentPayment.expires_at < utcnow())
        .all()
    )
    processed = 0
    for payment in payments:
        payment.status = "expired"
        appointment = db.get(Appointment, payment.appointment_id)
        if appointment and appointment.status == "pending":
            appointment.status = "cancelled"
            appointment.deposit_status = "expired"
            db.commit()
            dispatch_v2_waitlist(db, appointment.business_id, appointment.start_time, appointment.end_time)
        else:
            db.commit()
        processed += 1
    return processed


@router.post("/api/public/appointments/{appointment_id}/cancel")
def cancel_my_appointment(appointment_id: int, payload: dict, db: Session = Depends(get_db)) -> dict:
    """Customer self-cancel: requires the email + verification token that made the booking."""
    email = str(payload.get("email") or "")
    token = payload.get("verification_token")
    if not verify_email_session(db, email, token):
        raise HTTPException(status_code=403, detail="취소 전 이메일 인증이 필요합니다.")
    appointment = db.get(Appointment, appointment_id)
    if not appointment:
        raise HTTPException(status_code=404, detail="Appointment not found")
    customer = db.get(Customer, appointment.customer_id)
    if not customer or customer.email != normalize_email(email):
        raise HTTPException(status_code=404, detail="Appointment not found")
    if appointment.status not in ACTIVE_APPOINTMENT_STATUSES:
        raise HTTPException(status_code=400, detail=f"appointment_not_active:{appointment.status}")

    appointment.status = "cancelled"
    payment = (
        db.query(AppointmentPayment)
        .filter(AppointmentPayment.appointment_id == appointment.id)
        .order_by(AppointmentPayment.created_at.desc())
        .first()
    )
    if payment:
        if payment.status == "paid":
            payment.status = "refunded"
            appointment.deposit_status = "refunded"
        elif payment.status == "pending":
            payment.status = "failed"
            appointment.deposit_status = "expired"
    db.commit()
    dispatch = dispatch_v2_waitlist(db, appointment.business_id, appointment.start_time, appointment.end_time)
    return {"ok": True, "appointment": serialize_appointment(db, appointment), "dispatch": dispatch}


@router.get("/api/public/my-appointments")
def my_appointments(email: str, verification_token: str, db: Session = Depends(get_db)) -> dict:
    if not verify_email_session(db, email, verification_token):
        raise HTTPException(status_code=403, detail="조회 전 이메일 인증이 필요합니다.")
    norm = normalize_email(email)
    customers = db.query(Customer).filter(Customer.email == norm).all()
    customer_ids = [customer.id for customer in customers]
    appointments = (
        db.query(Appointment)
        .filter(Appointment.customer_id.in_(customer_ids), Appointment.status.in_(["pending", "confirmed"]))
        .order_by(Appointment.start_time.asc())
        .all()
        if customer_ids
        else []
    )
    waitlists = (
        db.query(BusinessWaitlistRequest)
        .filter(BusinessWaitlistRequest.customer_email == norm, BusinessWaitlistRequest.status == "active")
        .order_by(BusinessWaitlistRequest.created_at.desc())
        .all()
    )
    business_names = {business.id: business.name for business in db.query(Business).all()}
    return {
        "appointments": [
            {**serialized, "business_name": business_names.get(serialized["business_id"], "—")}
            for serialized in serialize_appointments(db, appointments)
        ],
        "waitlists": [
            {
                "id": waitlist.id,
                "business_name": business_names.get(waitlist.business_id, "—"),
                "desired_start": waitlist.desired_start.isoformat(),
                "desired_end": waitlist.desired_end.isoformat(),
                "party_size": waitlist.party_size,
                "status": waitlist.status,
            }
            for waitlist in waitlists
        ],
    }


# ---------------------------------------------------------------------------
# Admin API
# ---------------------------------------------------------------------------

@router.post("/api/admin/businesses")
def admin_create_business(
    payload: BusinessCreate,
    _admin: str = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    business = Business(
        name=payload.name,
        business_type=payload.business_type,
        description=payload.description,
        contact_email=str(payload.contact_email) if payload.contact_email else None,
        timezone=payload.timezone,
    )
    db.add(business)
    db.commit()
    db.refresh(business)
    return {"ok": True, "business": serialize_business(business)}


@router.post("/api/admin/businesses/{business_id}/services")
def admin_create_service(
    business_id: int,
    payload: ServiceCreate,
    _admin: str = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    if not db.get(Business, business_id):
        raise HTTPException(status_code=404, detail="Business not found")
    service = Service(
        business_id=business_id,
        name=payload.name,
        description=payload.description,
        duration_minutes=payload.duration_minutes,
        buffer_minutes=payload.buffer_minutes,
        price_cents=payload.price_cents,
        available_from=payload.available_from,
        available_until=payload.available_until,
        is_active=True,
    )
    db.add(service)
    db.commit()
    db.refresh(service)
    return {"ok": True, "service": serialize_service(service)}


@router.post("/api/admin/businesses/{business_id}/resources")
def admin_create_resource(
    business_id: int,
    payload: ResourceCreate,
    _admin: str = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    if not db.get(Business, business_id):
        raise HTTPException(status_code=404, detail="Business not found")
    resource = Resource(
        business_id=business_id,
        name=payload.name,
        resource_type=payload.resource_type,
        capacity=payload.capacity,
        is_active=True,
    )
    db.add(resource)
    db.commit()
    db.refresh(resource)
    return {"ok": True, "resource": serialize_resource(resource)}


@router.post("/api/admin/businesses/{business_id}/staff")
def admin_create_staff(
    business_id: int,
    payload: StaffCreate,
    _admin: str = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    if not db.get(Business, business_id):
        raise HTTPException(status_code=404, detail="Business not found")
    staff = Staff(
        business_id=business_id,
        display_name=payload.display_name,
        role=payload.role,
        email=str(payload.email) if payload.email else None,
        phone_number=payload.phone_number,
        is_active=True,
    )
    db.add(staff)
    db.commit()
    db.refresh(staff)
    return {"ok": True, "staff": serialize_staff(staff)}


@router.post("/api/admin/appointments/{appointment_id}/status")
def admin_update_appointment_status(
    appointment_id: int,
    payload: dict,
    _admin: str = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    status = payload.get("status")
    if status not in {"pending", "confirmed", "cancelled", "completed", "no_show"}:
        raise HTTPException(status_code=400, detail="Invalid status")
    appointment = db.get(Appointment, appointment_id)
    if not appointment:
        raise HTTPException(status_code=404, detail="Appointment not found")
    return set_appointment_status(db, appointment, status)


@router.post("/api/admin/v2/waitlist/{waitlist_id}/dispatch")
def admin_dispatch_v2_waitlist(
    waitlist_id: int,
    _admin: str = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    waitlist = db.get(BusinessWaitlistRequest, waitlist_id)
    if not waitlist:
        raise HTTPException(status_code=404, detail="Waitlist request not found")
    return force_dispatch_waitlist(db, waitlist)


@router.delete("/api/admin/v2/waitlist/{waitlist_id}")
def admin_delete_v2_waitlist(
    waitlist_id: int,
    _admin: str = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    waitlist = db.get(BusinessWaitlistRequest, waitlist_id)
    if not waitlist:
        raise HTTPException(status_code=404, detail="Waitlist request not found")
    delete_waitlist_request(db, waitlist)
    return {"ok": True}


def business_dashboard_card(db: Session, business: Business) -> dict:
    appointments = (
        db.query(Appointment)
        .filter(Appointment.business_id == business.id)
        .order_by(Appointment.start_time.asc())
        .limit(200)
        .all()
    )
    waitlists = (
        db.query(BusinessWaitlistRequest)
        .filter(BusinessWaitlistRequest.business_id == business.id)
        .order_by(BusinessWaitlistRequest.created_at.desc())
        .limit(100)
        .all()
    )
    return {
        **serialize_business(business),
        "services": [
            serialize_service(service)
            for service in db.query(Service).filter(Service.business_id == business.id).all()
        ],
        "resources": [
            serialize_resource(resource)
            for resource in db.query(Resource).filter(Resource.business_id == business.id).all()
        ],
        "staff": [
            serialize_staff(staff)
            for staff in db.query(Staff).filter(Staff.business_id == business.id).all()
        ],
        "appointments": serialize_appointments(db, appointments),
        "waitlists": [
            {
                "id": waitlist.id,
                "customer_name": waitlist.customer_name,
                "customer_email": waitlist.customer_email,
                "desired_start": waitlist.desired_start.isoformat(),
                "desired_end": waitlist.desired_end.isoformat(),
                "party_size": waitlist.party_size,
                "status": waitlist.status,
            }
            for waitlist in waitlists
        ],
    }


@router.get("/api/admin/v2/dashboard")
def admin_v2_dashboard(
    _admin: str = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    businesses = db.query(Business).order_by(Business.name.asc()).all()
    return {"businesses": [business_dashboard_card(db, business) for business in businesses]}


# ---------------------------------------------------------------------------
# Demo seed data — one business per MVP business type
# ---------------------------------------------------------------------------

DEMO_SERVICE_WINDOWS = {
    "Lunch Course": (time(12, 0), time(15, 0)),
    "Dinner Course": (time(18, 0), time(22, 0)),
}

# MVP focuses on restaurant + hair salon; retired demo businesses are removed
# from existing databases at startup.
RETIRED_DEMO_BUSINESSES = ["Muse Nail Studio"]


def _remove_demo_business(db: Session, name: str) -> None:
    business = db.query(Business).filter(Business.name == name).first()
    if not business:
        return
    appointment_ids = [a.id for a in db.query(Appointment.id).filter(Appointment.business_id == business.id).all()]
    if appointment_ids:
        db.query(AppointmentPayment).filter(AppointmentPayment.appointment_id.in_(appointment_ids)).delete(synchronize_session=False)
        db.query(AppointmentResource).filter(AppointmentResource.appointment_id.in_(appointment_ids)).delete(synchronize_session=False)
        db.query(Appointment).filter(Appointment.id.in_(appointment_ids)).delete(synchronize_session=False)
    db.query(AppointmentClaim).filter(AppointmentClaim.business_id == business.id).delete(synchronize_session=False)
    db.query(BusinessWaitlistRequest).filter(BusinessWaitlistRequest.business_id == business.id).delete(synchronize_session=False)
    db.query(Customer).filter(Customer.business_id == business.id).delete(synchronize_session=False)
    db.query(Service).filter(Service.business_id == business.id).delete(synchronize_session=False)
    db.query(Resource).filter(Resource.business_id == business.id).delete(synchronize_session=False)
    db.query(Staff).filter(Staff.business_id == business.id).delete(synchronize_session=False)
    db.query(BusinessHour).filter(BusinessHour.business_id == business.id).delete(synchronize_session=False)
    owner_ids = [o.id for o in db.query(BusinessOwner.id).filter(BusinessOwner.business_id == business.id).all()]
    if owner_ids:
        db.query(OwnerSession).filter(OwnerSession.owner_id.in_(owner_ids)).delete(synchronize_session=False)
        db.query(BusinessOwner).filter(BusinessOwner.id.in_(owner_ids)).delete(synchronize_session=False)
    db.delete(business)
    db.commit()


def _backfill_demo_service_windows(db: Session) -> None:
    """Attach lunch/dinner windows to demo courses seeded before the column existed."""
    changed = False
    for name, (available_from, available_until) in DEMO_SERVICE_WINDOWS.items():
        for service in db.query(Service).filter(Service.name == name, Service.available_from.is_(None)).all():
            service.available_from = available_from
            service.available_until = available_until
            changed = True
    if changed:
        db.commit()


def seed_v2_demo_data(db: Session) -> None:
    for name in RETIRED_DEMO_BUSINESSES:
        _remove_demo_business(db, name)
    if db.query(Business).first():
        _backfill_demo_service_windows(db)
        return

    restaurant = Business(
        name="Mosu Seoul",
        business_type="restaurant",
        description="Fine dining demo restaurant.",
        contact_email="ops@mosuseoul.local",
        timezone="Australia/Melbourne",
    )
    salon = Business(
        name="Atelier Hair",
        business_type="hair_salon",
        description="Demo hair salon with two designers.",
        contact_email="hello@atelierhair.local",
        timezone="Australia/Melbourne",
    )
    db.add_all([restaurant, salon])
    db.flush()

    db.add_all(
        [
            # Restaurant: services + tables (courses restricted to their meal windows)
            Service(business_id=restaurant.id, name="Lunch Course", duration_minutes=90, buffer_minutes=15, price_cents=120000,
                    available_from=time(12, 0), available_until=time(15, 0)),
            Service(business_id=restaurant.id, name="Dinner Course", duration_minutes=120, buffer_minutes=15, price_cents=250000,
                    available_from=time(18, 0), available_until=time(22, 0)),
            Resource(business_id=restaurant.id, resource_type="table", name="T1", capacity=2),
            Resource(business_id=restaurant.id, resource_type="table", name="T2", capacity=2),
            Resource(business_id=restaurant.id, resource_type="table", name="T3", capacity=4),
            Resource(business_id=restaurant.id, resource_type="table", name="T4", capacity=4),
            Resource(business_id=restaurant.id, resource_type="table", name="T5", capacity=6),
            Staff(business_id=restaurant.id, display_name="Kim Manager", role="manager"),
            # Hair salon: services + chairs + designers
            Service(business_id=salon.id, name="Men's Cut", duration_minutes=30, buffer_minutes=10, price_cents=35000),
            Service(business_id=salon.id, name="Women's Cut", duration_minutes=45, buffer_minutes=10, price_cents=50000),
            Service(business_id=salon.id, name="Perm", duration_minutes=150, buffer_minutes=15, price_cents=180000),
            Resource(business_id=salon.id, resource_type="chair", name="Chair 1"),
            Resource(business_id=salon.id, resource_type="chair", name="Chair 2"),
            Resource(business_id=salon.id, resource_type="chair", name="Chair 3"),
            Staff(business_id=salon.id, display_name="Designer Lee", role="designer"),
            Staff(business_id=salon.id, display_name="Designer Park", role="designer"),
        ]
    )
    db.commit()

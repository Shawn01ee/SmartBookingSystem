"""Business-owner accounts: passwordless registration/login via email codes,
plus /api/owner/* endpoints scoped to the owner's single business.

Auth model:
- Registration/login both require a recent email verification (same 6-digit
  code flow guests use), so there are no passwords to store.
- A successful register/login issues an opaque OwnerSession token
  (X-Owner-Token header, TTL OWNER_SESSION_TTL_SECONDS).
- /api/admin/* stays platform-admin only (X-Admin-Token).
"""
from __future__ import annotations

import hashlib
import secrets
from datetime import timedelta

from fastapi import APIRouter, Depends, Header, HTTPException
from sqlalchemy.orm import Session

from .config import OWNER_SESSION_TTL_SECONDS
from .engine import normalize_email, utcnow, verify_email_session
from .models import (
    Appointment,
    Business,
    BusinessHour,
    BusinessOwner,
    BusinessWaitlistRequest,
    OwnerSession,
    Resource,
    Service,
    Staff,
)
from .routes_v2 import (
    AppointmentClaim,
    _default_service,
    _create_v2_claim,
    _send_offer_email,
    business_dashboard_card,
    default_hours_for,
    dispatch_v2_waitlist,
    find_free_resource,
    get_db,
    serialize_appointment,
    serialize_business,
    serialize_resource,
    serialize_service,
    serialize_staff,
    within_service_window,
)
from .schemas import (
    BusinessHoursUpdate,
    OwnerLoginIn,
    OwnerRegisterIn,
    ResourceCreate,
    ServiceCreate,
    StaffCreate,
)

router = APIRouter()


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _issue_session(db: Session, owner: BusinessOwner) -> tuple[OwnerSession, str]:
    """Create a session storing only the SHA-256 hash; the raw token goes to the client once."""
    raw_token = secrets.token_urlsafe(32)
    session = OwnerSession(
        token=_hash_token(raw_token),
        owner_id=owner.id,
        expires_at=utcnow() + timedelta(seconds=OWNER_SESSION_TTL_SECONDS),
    )
    db.add(session)
    db.commit()
    db.refresh(session)
    return session, raw_token


def require_owner(
    x_owner_token: str = Header(..., alias="X-Owner-Token"),
    db: Session = Depends(get_db),
) -> BusinessOwner:
    session = db.query(OwnerSession).filter(OwnerSession.token == _hash_token(x_owner_token)).first()
    if not session or session.expires_at < utcnow():
        raise HTTPException(status_code=401, detail="로그인이 만료되었습니다. 다시 로그인해 주세요.")
    owner = db.get(BusinessOwner, session.owner_id)
    if not owner:
        raise HTTPException(status_code=401, detail="Invalid owner session")
    return owner


def _session_payload(db: Session, owner: BusinessOwner, session: OwnerSession, raw_token: str) -> dict:
    business = db.get(Business, owner.business_id)
    return {
        "ok": True,
        "token": raw_token,
        "expires_at": session.expires_at.isoformat(),
        "owner_name": owner.display_name,
        "business": serialize_business(business) if business else None,
    }


# ---------------------------------------------------------------------------
# Public: register / login
# ---------------------------------------------------------------------------

@router.post("/api/public/owner/register")
def owner_register(payload: OwnerRegisterIn, db: Session = Depends(get_db)) -> dict:
    email = normalize_email(str(payload.email))
    if not verify_email_session(db, email, payload.verification_token):
        raise HTTPException(status_code=403, detail="업장 등록 전 이메일 인증이 필요합니다.")
    if db.query(BusinessOwner).filter(BusinessOwner.email == email).first():
        raise HTTPException(status_code=409, detail="이미 등록된 이메일입니다. 로그인해 주세요.")

    business = Business(
        name=payload.business_name,
        business_type=payload.business_type,
        description=payload.description,
        contact_email=email,
        timezone=payload.timezone,
    )
    db.add(business)
    db.flush()
    owner = BusinessOwner(business_id=business.id, email=email, display_name=payload.owner_name)
    db.add(owner)
    db.commit()
    db.refresh(owner)
    session, raw_token = _issue_session(db, owner)
    return _session_payload(db, owner, session, raw_token)


@router.post("/api/public/owner/login")
def owner_login(payload: OwnerLoginIn, db: Session = Depends(get_db)) -> dict:
    email = normalize_email(str(payload.email))
    if not verify_email_session(db, email, payload.verification_token):
        raise HTTPException(status_code=403, detail="로그인 전 이메일 인증이 필요합니다.")
    owner = db.query(BusinessOwner).filter(BusinessOwner.email == email).first()
    if not owner:
        raise HTTPException(status_code=404, detail="등록된 업장이 없는 이메일입니다. 먼저 업장을 등록해 주세요.")
    session, raw_token = _issue_session(db, owner)
    return _session_payload(db, owner, session, raw_token)


# ---------------------------------------------------------------------------
# Owner: session + dashboard
# ---------------------------------------------------------------------------

@router.get("/api/owner/me")
def owner_me(owner: BusinessOwner = Depends(require_owner), db: Session = Depends(get_db)) -> dict:
    business = db.get(Business, owner.business_id)
    return {
        "owner_name": owner.display_name,
        "email": owner.email,
        "business": serialize_business(business) if business else None,
    }


@router.post("/api/owner/logout")
def owner_logout(
    x_owner_token: str = Header(..., alias="X-Owner-Token"),
    db: Session = Depends(get_db),
) -> dict:
    db.query(OwnerSession).filter(OwnerSession.token == _hash_token(x_owner_token)).delete(synchronize_session=False)
    db.commit()
    return {"ok": True}


@router.get("/api/owner/dashboard")
def owner_dashboard(owner: BusinessOwner = Depends(require_owner), db: Session = Depends(get_db)) -> dict:
    business = db.get(Business, owner.business_id)
    if not business:
        raise HTTPException(status_code=404, detail="Business not found")
    return {"owner_name": owner.display_name, "business": business_dashboard_card(db, business)}


# ---------------------------------------------------------------------------
# Owner: scoped setup + operations (mirror of the admin endpoints)
# ---------------------------------------------------------------------------

@router.post("/api/owner/services")
def owner_create_service(
    payload: ServiceCreate,
    owner: BusinessOwner = Depends(require_owner),
    db: Session = Depends(get_db),
) -> dict:
    service = Service(
        business_id=owner.business_id,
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


@router.post("/api/owner/resources")
def owner_create_resource(
    payload: ResourceCreate,
    owner: BusinessOwner = Depends(require_owner),
    db: Session = Depends(get_db),
) -> dict:
    resource = Resource(
        business_id=owner.business_id,
        name=payload.name,
        resource_type=payload.resource_type,
        capacity=payload.capacity,
        is_active=True,
    )
    db.add(resource)
    db.commit()
    db.refresh(resource)
    return {"ok": True, "resource": serialize_resource(resource)}


@router.post("/api/owner/staff")
def owner_create_staff(
    payload: StaffCreate,
    owner: BusinessOwner = Depends(require_owner),
    db: Session = Depends(get_db),
) -> dict:
    staff = Staff(
        business_id=owner.business_id,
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


@router.get("/api/owner/business-hours")
def owner_get_business_hours(
    owner: BusinessOwner = Depends(require_owner),
    db: Session = Depends(get_db),
) -> dict:
    business = db.get(Business, owner.business_id)
    rows = (
        db.query(BusinessHour)
        .filter(BusinessHour.business_id == owner.business_id)
        .order_by(BusinessHour.weekday.asc(), BusinessHour.open_time.asc())
        .all()
    )
    return {
        "hours": [
            {"weekday": row.weekday, "open_time": row.open_time.strftime("%H:%M"), "close_time": row.close_time.strftime("%H:%M")}
            for row in rows
        ],
        "defaults_active": not rows,
        "default_hours": [
            {"open_time": open_t.strftime("%H:%M"), "close_time": close_t.strftime("%H:%M")}
            for open_t, close_t in default_hours_for(business)
        ] if business else [],
    }


@router.put("/api/owner/business-hours")
def owner_set_business_hours(
    payload: BusinessHoursUpdate,
    owner: BusinessOwner = Depends(require_owner),
    db: Session = Depends(get_db),
) -> dict:
    for entry in payload.hours:
        if entry.open_time >= entry.close_time:
            raise HTTPException(status_code=400, detail="open_time must be before close_time")
    db.query(BusinessHour).filter(BusinessHour.business_id == owner.business_id).delete(synchronize_session=False)
    for entry in payload.hours:
        db.add(
            BusinessHour(
                business_id=owner.business_id,
                weekday=entry.weekday,
                open_time=entry.open_time,
                close_time=entry.close_time,
            )
        )
    db.commit()
    return {"ok": True, "count": len(payload.hours)}


@router.post("/api/owner/appointments/{appointment_id}/status")
def owner_update_appointment_status(
    appointment_id: int,
    payload: dict,
    owner: BusinessOwner = Depends(require_owner),
    db: Session = Depends(get_db),
) -> dict:
    status = payload.get("status")
    if status not in {"pending", "confirmed", "cancelled", "completed", "no_show"}:
        raise HTTPException(status_code=400, detail="Invalid status")
    appointment = db.get(Appointment, appointment_id)
    if not appointment or appointment.business_id != owner.business_id:
        raise HTTPException(status_code=404, detail="Appointment not found")
    frees_window = appointment.status in {"pending", "confirmed"} and status in {"cancelled", "no_show"}
    appointment.status = status
    db.commit()
    dispatch = None
    if frees_window:
        dispatch = dispatch_v2_waitlist(db, appointment.business_id, appointment.start_time, appointment.end_time)
    return {"ok": True, "appointment": serialize_appointment(db, appointment), "dispatch": dispatch}


@router.post("/api/owner/waitlist/{waitlist_id}/dispatch")
def owner_dispatch_waitlist(
    waitlist_id: int,
    owner: BusinessOwner = Depends(require_owner),
    db: Session = Depends(get_db),
) -> dict:
    waitlist = db.get(BusinessWaitlistRequest, waitlist_id)
    if not waitlist or waitlist.business_id != owner.business_id:
        raise HTTPException(status_code=404, detail="Waitlist request not found")
    if waitlist.status not in {"active", "offered"}:
        raise HTTPException(status_code=400, detail=f"waitlist_not_active:{waitlist.status}")
    business = db.get(Business, owner.business_id)
    service = _default_service(db, owner.business_id, waitlist.service_id)
    if not business or not service:
        raise HTTPException(status_code=400, detail="business_or_service_missing")

    stale = (
        db.query(AppointmentClaim)
        .filter(AppointmentClaim.waitlist_id == waitlist_id, AppointmentClaim.status == "active")
        .first()
    )
    if stale:
        stale.status = "expired"
        db.commit()

    start = waitlist.desired_start
    if not within_service_window(service, start):
        return {"ok": False, "reason": "outside_service_hours"}
    end = start + timedelta(minutes=service.duration_minutes + service.buffer_minutes)
    if not find_free_resource(db, owner.business_id, start, end, waitlist.party_size):
        return {"ok": False, "reason": "no_free_resource"}
    claim = _create_v2_claim(db, waitlist, service, start, end)
    ok, detail = _send_offer_email(db, business, waitlist, claim)
    return {"ok": ok, "claim_token": claim.token, "detail": detail}


@router.delete("/api/owner/waitlist/{waitlist_id}")
def owner_delete_waitlist(
    waitlist_id: int,
    owner: BusinessOwner = Depends(require_owner),
    db: Session = Depends(get_db),
) -> dict:
    waitlist = db.get(BusinessWaitlistRequest, waitlist_id)
    if not waitlist or waitlist.business_id != owner.business_id:
        raise HTTPException(status_code=404, detail="Waitlist request not found")
    db.query(AppointmentClaim).filter(AppointmentClaim.waitlist_id == waitlist_id).delete(synchronize_session=False)
    db.delete(waitlist)
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Demo seed — one owner account per demo business
# ---------------------------------------------------------------------------

# .local addresses fail Pydantic EmailStr validation, so demo owners use example.com
DEMO_OWNERS = {
    "Mosu Seoul": ("mosu.owner@example.com", "Mosu Owner"),
    "Atelier Hair": ("atelier.owner@example.com", "Atelier Owner"),
    "Muse Nail Studio": ("muse.owner@example.com", "Muse Owner"),
}


def seed_demo_owners(db: Session) -> None:
    for business_name, (email, display_name) in DEMO_OWNERS.items():
        business = db.query(Business).filter(Business.name == business_name).first()
        if not business:
            continue
        if db.query(BusinessOwner).filter(BusinessOwner.email == email).first():
            continue
        db.add(BusinessOwner(business_id=business.id, email=email, display_name=display_name))
    db.commit()

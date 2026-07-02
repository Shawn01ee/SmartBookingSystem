"""SmartBookingSystem v2 routes — generalised multi-business booking domain.

v1 (restaurant/slot) endpoints live in main.py and keep working unchanged.
Everything here is built on Business/Service/Resource/Staff/Customer/Appointment
and uses time-range conflict detection instead of fixed slots.
"""
from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, Header, HTTPException
from sqlalchemy.orm import Session

from .config import ADMIN_TOKEN, DEPOSIT_PER_PERSON, DEV_FALLBACK_ADMIN_TOKEN
from .db import SessionLocal
from .engine import has_recent_email_verification, normalize_email, normalize_phone
from .models import (
    Appointment,
    AppointmentResource,
    Business,
    BusinessWaitlistRequest,
    Customer,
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


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def require_admin(x_admin_token: str = Header(..., alias="X-Admin-Token")) -> str:
    if x_admin_token not in {ADMIN_TOKEN, DEV_FALLBACK_ADMIN_TOKEN}:
        raise HTTPException(status_code=401, detail="Invalid admin token")
    return x_admin_token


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


def serialize_appointment(db: Session, appointment: Appointment) -> dict:
    customer = db.get(Customer, appointment.customer_id)
    service = db.get(Service, appointment.service_id)
    assignments = (
        db.query(AppointmentResource)
        .filter(AppointmentResource.appointment_id == appointment.id)
        .all()
    )
    resource_ids = [assignment.resource_id for assignment in assignments]
    resources = db.query(Resource).filter(Resource.id.in_(resource_ids)).all() if resource_ids else []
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
        "resources": [resource.name for resource in resources],
    }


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
    return [serialize_staff(staff) for staff in staff_members]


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
    if not has_recent_email_verification(db, str(payload.customer_email)):
        raise HTTPException(status_code=403, detail="예약 전 이메일 인증이 필요합니다.")

    start_time = payload.start_time.replace(tzinfo=None)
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

    deposit_required = business.business_type == "restaurant"
    appointment = Appointment(
        business_id=business_id,
        customer_id=customer.id,
        service_id=service.id,
        staff_id=payload.staff_id,
        start_time=start_time,
        end_time=end_time,
        party_size=payload.party_size,
        status="confirmed",
        deposit_required=deposit_required,
        deposit_amount_cents=(DEPOSIT_PER_PERSON * payload.party_size) if deposit_required else None,
        deposit_status="pending" if deposit_required else "not_required",
        notes=payload.notes,
    )
    db.add(appointment)
    db.flush()
    db.add(AppointmentResource(appointment_id=appointment.id, resource_id=resource.id))
    db.commit()
    db.refresh(appointment)
    return {"ok": True, "status": "confirmed", "appointment": serialize_appointment(db, appointment)}


@router.post("/api/public/businesses/{business_id}/waitlist")
def create_business_waitlist(
    business_id: int,
    payload: BusinessWaitlistCreate,
    db: Session = Depends(get_db),
) -> dict:
    business = db.get(Business, business_id)
    if not business:
        raise HTTPException(status_code=404, detail="Business not found")
    if not has_recent_email_verification(db, str(payload.customer_email)):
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


@router.get("/api/public/my-appointments")
def my_appointments(email: str, db: Session = Depends(get_db)) -> dict:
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
            {**serialize_appointment(db, appointment), "business_name": business_names.get(appointment.business_id, "—")}
            for appointment in appointments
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
    appointment.status = status
    db.commit()
    return {"ok": True, "appointment": serialize_appointment(db, appointment)}


@router.get("/api/admin/v2/dashboard")
def admin_v2_dashboard(
    _admin: str = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    businesses = db.query(Business).order_by(Business.name.asc()).all()
    cards = []
    for business in businesses:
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
        cards.append(
            {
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
                "appointments": [serialize_appointment(db, appointment) for appointment in appointments],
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
        )
    return {"businesses": cards}


# ---------------------------------------------------------------------------
# Demo seed data — one business per MVP business type
# ---------------------------------------------------------------------------

def seed_v2_demo_data(db: Session) -> None:
    if db.query(Business).first():
        return

    restaurant = Business(
        name="Mosu Seoul",
        business_type="restaurant",
        description="Fine dining demo restaurant.",
        contact_email="ops@mosuseoul.local",
        timezone="Asia/Seoul",
    )
    salon = Business(
        name="Atelier Hair",
        business_type="hair_salon",
        description="Demo hair salon with two designers.",
        contact_email="hello@atelierhair.local",
        timezone="Asia/Seoul",
    )
    nail = Business(
        name="Muse Nail Studio",
        business_type="nail_salon",
        description="Demo nail salon with two stations.",
        contact_email="hello@musenail.local",
        timezone="Asia/Seoul",
    )
    db.add_all([restaurant, salon, nail])
    db.flush()

    db.add_all(
        [
            # Restaurant: services + tables
            Service(business_id=restaurant.id, name="Lunch Course", duration_minutes=90, buffer_minutes=15, price_cents=120000),
            Service(business_id=restaurant.id, name="Dinner Course", duration_minutes=120, buffer_minutes=15, price_cents=250000),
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
            # Nail salon: services + stations + artists
            Service(business_id=nail.id, name="Gel Nail", duration_minutes=60, buffer_minutes=10, price_cents=60000),
            Service(business_id=nail.id, name="Gel Removal + New Set", duration_minutes=90, buffer_minutes=10, price_cents=85000),
            Resource(business_id=nail.id, resource_type="station", name="Station 1"),
            Resource(business_id=nail.id, resource_type="station", name="Station 2"),
            Staff(business_id=nail.id, display_name="Artist Choi", role="nail_artist"),
            Staff(business_id=nail.id, display_name="Artist Han", role="nail_artist"),
        ]
    )
    db.commit()

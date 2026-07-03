from __future__ import annotations

from datetime import date, datetime, time

from pydantic import BaseModel, EmailStr, Field


class AdminSessionIn(BaseModel):
    token: str


class RestaurantCreate(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    description: str | None = None
    contact_email: EmailStr | None = None


class RestaurantOut(BaseModel):
    id: int
    name: str
    description: str | None
    contact_email: str | None


class TableCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    capacity: int = Field(ge=1, le=20)
    combinable_group: str | None = Field(default=None, max_length=80)


class SlotCreate(BaseModel):
    day: date
    time: time
    is_open: bool = True


class SlotOut(BaseModel):
    id: int
    day: date
    time: time
    is_open: bool


class ReservationCreate(BaseModel):
    slot_id: int
    party_size: int = Field(ge=1, le=20)
    guest_name: str = Field(min_length=1, max_length=120)
    guest_email: EmailStr
    phone_number: str = Field(min_length=8, max_length=32)
    verification_token: str = Field(min_length=10, max_length=64)


class WaitlistCreate(BaseModel):
    day: date
    time_start: time
    time_end: time
    party_size: int = Field(ge=1, le=20)
    guest_name: str = Field(min_length=1, max_length=120)
    guest_email: EmailStr
    phone_number: str = Field(min_length=8, max_length=32)
    notes: str | None = Field(default=None, max_length=1000)
    verification_token: str = Field(min_length=10, max_length=64)


class EmailVerificationRequestIn(BaseModel):
    email: EmailStr


class EmailVerificationConfirmIn(BaseModel):
    email: EmailStr
    code: str = Field(min_length=4, max_length=16)


class OpenSlotCreate(BaseModel):
    slot_id: int
    party_size_cap: int = Field(ge=1, le=20)


class ClaimOut(BaseModel):
    token: str
    status: str
    expires_at: datetime
    restaurant_name: str
    day: date
    time: time
    party_size: int


class PaymentOut(BaseModel):
    token: str
    reservation_id: int
    amount: int
    status: str
    expires_at: datetime
    tables: list[str]


# ---------------------------------------------------------------------------
# v2 schemas — generalised multi-business domain
# ---------------------------------------------------------------------------

BUSINESS_TYPE_PATTERN = r"^(restaurant|hair_salon|nail_salon|massage_shop|tutoring|clinic|studio|other)$"
RESOURCE_TYPE_PATTERN = r"^(table|chair|room|station|staff_member|equipment|other)$"


class BusinessCreate(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    business_type: str = Field(pattern=BUSINESS_TYPE_PATTERN)
    description: str | None = None
    contact_email: EmailStr | None = None
    timezone: str = Field(default="Australia/Melbourne", max_length=80)


class BusinessOut(BaseModel):
    id: int
    name: str
    business_type: str
    description: str | None
    contact_email: str | None
    timezone: str


class ServiceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = None
    duration_minutes: int = Field(ge=5, le=600)
    buffer_minutes: int = Field(default=0, ge=0, le=120)
    price_cents: int | None = Field(default=None, ge=0)
    available_from: time | None = None
    available_until: time | None = None


class ServiceOut(BaseModel):
    id: int
    business_id: int
    name: str
    description: str | None
    duration_minutes: int
    buffer_minutes: int
    price_cents: int | None
    is_active: bool


class ResourceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    resource_type: str = Field(pattern=RESOURCE_TYPE_PATTERN)
    capacity: int | None = Field(default=None, ge=1, le=50)


class ResourceOut(BaseModel):
    id: int
    business_id: int
    name: str
    resource_type: str
    capacity: int | None
    is_active: bool


class StaffCreate(BaseModel):
    display_name: str = Field(min_length=1, max_length=120)
    role: str | None = Field(default=None, max_length=80)
    email: EmailStr | None = None
    phone_number: str | None = Field(default=None, max_length=32)


class StaffOut(BaseModel):
    id: int
    business_id: int
    display_name: str
    role: str | None
    email: str | None
    phone_number: str | None
    is_active: bool


class AppointmentCreate(BaseModel):
    service_id: int
    start_time: datetime
    staff_id: int | None = None
    resource_id: int | None = None  # optional explicit resource; auto-assigned when omitted
    party_size: int | None = Field(default=None, ge=1, le=20)
    customer_name: str = Field(min_length=1, max_length=120)
    customer_email: EmailStr
    phone_number: str | None = Field(default=None, min_length=8, max_length=32)
    notes: str | None = Field(default=None, max_length=1000)
    verification_token: str = Field(min_length=10, max_length=64)


class AppointmentOut(BaseModel):
    id: int
    business_id: int
    service_id: int
    service_name: str
    staff_id: int | None
    customer_name: str
    customer_email: str
    start_time: datetime
    end_time: datetime
    party_size: int | None
    status: str
    deposit_required: bool
    deposit_amount_cents: int | None
    deposit_status: str | None
    resources: list[str]


class BusinessHourIn(BaseModel):
    weekday: int = Field(ge=0, le=6)
    open_time: time
    close_time: time


class BusinessHoursUpdate(BaseModel):
    hours: list[BusinessHourIn] = Field(min_length=1, max_length=32)


class OwnerRegisterIn(BaseModel):
    business_name: str = Field(min_length=2, max_length=120)
    business_type: str = Field(pattern=BUSINESS_TYPE_PATTERN)
    description: str | None = Field(default=None, max_length=2000)
    owner_name: str = Field(min_length=1, max_length=120)
    email: EmailStr
    timezone: str = Field(default="Australia/Melbourne", max_length=80)
    verification_token: str = Field(min_length=10, max_length=64)


class OwnerLoginIn(BaseModel):
    email: EmailStr
    verification_token: str = Field(min_length=10, max_length=64)


class BusinessWaitlistCreate(BaseModel):
    verification_token: str = Field(min_length=10, max_length=64)
    service_id: int | None = None
    desired_start: datetime
    desired_end: datetime
    party_size: int | None = Field(default=None, ge=1, le=20)
    customer_name: str = Field(min_length=1, max_length=120)
    customer_email: EmailStr
    phone_number: str | None = Field(default=None, min_length=8, max_length=32)
    notes: str | None = Field(default=None, max_length=1000)

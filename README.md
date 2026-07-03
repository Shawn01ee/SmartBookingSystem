# SmartBookingSystem v2

SmartBookingSystem v2 is a web-first appointment and reservation management SaaS for small service businesses. It generalises the original restaurant booking system (v1) into a broader platform based on **businesses, services, resources, staff, customers, and appointments**.

**Live (v1) →** [smart-booking-system-lime.vercel.app](https://smart-booking-system-lime.vercel.app)

---

## Problem

Many small service businesses such as restaurants, hair salons, nail salons, massage shops, tutoring studios, and clinics still manage bookings through phone calls, Instagram DMs, Google messages, spreadsheets, handwritten notes, or staff memory. This creates duplicated bookings, missed appointments, no-shows, staff schedule conflicts, empty resources, and lost customer context.

SmartBookingSystem v2 solves this by giving each business a simple dashboard to manage services, resources, staff, appointments, waitlists, customers, reminders, and no-show status in one place.

> 예약제로 운영되는 소규모 비즈니스(식당, 미용실, 네일샵 등)가 서비스 · 직원 · 리소스 · 고객 예약 · 노쇼 · 대기 관리를 하나의 웹 대시보드에서 처리할 수 있게 해주는 예약 운영 SaaS입니다.

---

## Domain model (v2)

| v1 (restaurant-only) | v2 (generalised) |
|---|---|
| Restaurant | **Business** (`business_type`: restaurant, hair_salon, nail_salon, …) |
| Course / meal period | **Service** (duration + buffer + price) |
| DiningTable | **Resource** (table, chair, room, station, …) |
| — | **Staff** (designer, nail artist, therapist, …) |
| Guest fields on reservation | **Customer** (profile scoped to a business) |
| Reservation (slot-based) | **Appointment** (time-range-based) |
| ReservationTable | **AppointmentResource** |
| Restaurant waitlist | **BusinessWaitlistRequest** (per business, time-range) |

핵심 알고리즘 — 시간 범위 충돌 검사:

```
conflict ⇔ new_start < existing_end AND new_end > existing_start
(status가 pending / confirmed인 예약만 대상)
```

- 예약 생성 시 서비스의 `duration_minutes + buffer_minutes`로 종료 시각을 계산
- 리소스 자동 배정: 인원수를 수용하는 가장 작은 리소스 우선, 없으면 대기 등록 권장
- 지정 직원(staff)이 있으면 직원 스케줄 충돌도 함께 검사
- 레스토랑 업종만 `party_size` 필수 + 보증금(모의) 적용
- 비즈니스별 `timezone` 기준으로 지난 시간대 자동 비활성화

**대기자 오퍼 플로우 (노쇼/취소 → 자동 재판매)**: 예약이 취소되거나 노쇼 처리되면 해당 시간대와 겹치는 가장 오래된 대기자에게 `[매장명] 예약 가능 알림` 이메일과 수락 링크를 자동 발송합니다. 오퍼는 `CLAIM_TTL_SECONDS` 동안 유효하며, 만료되면 다음 대기자에게 넘어갑니다. 수락 시 예약이 즉시 확정됩니다.

---

## MVP scope

**지원 업종 (시드 데모 포함)**: Restaurant (Mosu Seoul) · Hair Salon (Atelier Hair) — 두 업종 완성 후 다른 업종 확장 예정 (`business_type` enum에는 nail_salon 등 유지)

**포함**: Business/Service/Resource/Staff 생성(어드민), 고객 자동 생성·조회, 예약 생성 + 시간 충돌 검사, 리소스 자동 배정, 업종별 대기 등록, 이메일 인증, 보증금 모의 결제(레스토랑), 어드민 대시보드, 노쇼 상태 관리

**제외**: 네이티브 앱, 실결제 정산, POS 연동, 리뷰/지도 검색, AI 추천, 급여/재고 관리, 기본 SMS

---

## API

### Public (`/api/public`)
| Method | Path | 설명 |
|---|---|---|
| GET | `/businesses` | 비즈니스 목록 |
| GET | `/businesses/{id}/services` | 서비스 목록 |
| GET | `/businesses/{id}/resources` | 리소스 목록 |
| GET | `/businesses/{id}/staff` | 직원 목록 |
| GET | `/businesses/{id}/availability?service_id=&day=` | 서비스 duration 기반 예약 가능 시간 그리드 |
| POST | `/businesses/{id}/appointments` | 예약 생성 (충돌 시 `waitlist_recommended`) |
| POST | `/businesses/{id}/waitlist` | 대기 등록 |
| GET · POST | `/v2/claims/{token}` · `/v2/claims/{token}/accept` | 대기 오퍼 조회 · 수락 (즉시 확정) |
| GET | `/my-appointments?email=` | 내 예약/대기 조회 |
| POST | `/email-verifications/request` · `/confirm` | 이메일 인증 |

### Owner — 사장님 계정 (`X-Owner-Token` 헤더)

업장 등록과 로그인 모두 **비밀번호 없이 이메일 인증 코드**로 처리됩니다 (cashcow 방식). 등록/로그인 성공 시 세션 토큰이 발급되고(기본 7일), 모든 `/api/owner/*` 엔드포인트는 **본인 업장 데이터만** 접근합니다.

| Method | Path | 설명 |
|---|---|---|
| POST | `/api/public/owner/register` | 업장 등록 (이메일 인증 필요) → Business + 계정 + 세션 발급 |
| POST | `/api/public/owner/login` | 이메일 인증 후 로그인 → 세션 발급 |
| GET | `/api/owner/me` · `/api/owner/dashboard` | 내 계정 · 내 업장 스냅샷 |
| POST | `/api/owner/services` · `/resources` · `/staff` | 내 업장 설정 |
| POST | `/api/owner/appointments/{id}/status` | 예약 상태 변경 (취소/노쇼 시 대기자 오퍼 자동 발송) |
| POST · DELETE | `/api/owner/waitlist/{id}/dispatch` · `/api/owner/waitlist/{id}` | 대기 오퍼 발송 · 삭제 |
| POST | `/api/owner/logout` | 세션 종료 |

사장님 대시보드 UI: `/owner` (데모 계정: `mosu.owner@example.com`, `atelier.owner@example.com` — 콘솔에 출력되는 인증 코드로 로그인)

### Admin — 플랫폼 관리자 (`X-Admin-Token` 헤더 필요)
| Method | Path | 설명 |
|---|---|---|
| POST | `/api/admin/businesses` | 비즈니스 생성 |
| POST | `/api/admin/businesses/{id}/services` · `/resources` · `/staff` | 서비스/리소스/직원 생성 |
| POST | `/api/admin/appointments/{id}/status` | 상태 변경 (취소/노쇼 시 대기자에게 오퍼 자동 발송) |
| POST | `/api/admin/v2/waitlist/{id}/dispatch` | 특정 대기자에게 오퍼 강제 발송 |
| GET | `/api/admin/v2/dashboard` | v2 전체 스냅샷 |

v1 레스토랑 전용 엔드포인트(`/api/public/restaurants/*`, `/api/admin/restaurants/*` 등)는 마이그레이션 기간 동안 그대로 유지됩니다.

---

## 기술 스택

| 레이어 | 기술 |
|--------|------|
| Backend | FastAPI 0.115 · Python 3.12 |
| ORM | SQLAlchemy 2.0 |
| DB | Neon PostgreSQL (Vercel) · SQLite (로컬) |
| Frontend | React 18 · Vite 5 (SPA) |
| 배포 | Vercel (서버리스 Python) |
| 스케줄러 | APScheduler 3.10 (로컬) · lazy daily tick (Vercel) |
| 이메일 | SMTP / 콘솔 fallback |

---

## 로컬 실행

```bash
# Backend
uv sync
uv run uvicorn app.main:app --reload
# → http://127.0.0.1:8000  (시드: 레스토랑 + 미용실 데모)

# Frontend (개발 서버)
cd frontend
npm install
npm run dev
# → http://127.0.0.1:5173
```

**환경 변수 (`.env` 또는 Vercel 대시보드)**

| 변수 | 기본값 | 설명 |
|------|--------|------|
| `DATABASE_URL` | SQLite | Neon PostgreSQL 연결 문자열 |
| `ADMIN_TOKEN` | `admin123` (로컬 전용) | 관리자 인증 토큰 — **프로덕션(Vercel)에서는 미설정 시 앱이 기동하지 않음** |
| `ALLOWED_ORIGINS` | — | 프로덕션 CORS 추가 허용 origin (콤마 구분) |
| `APP_BASE_URL` | `http://127.0.0.1:8000` | 클레임 이메일 링크 base URL |
| `DEPOSIT_PER_PERSON` | `100000` | 인당 보증금 (원) |
| `CLAIM_TTL_SECONDS` | `180` | 대기 오퍼 유효 시간 (초) |
| `PAYMENT_TTL_SECONDS` | `600` | 결제 유효 시간 (초) |
| `OWNER_SESSION_TTL_SECONDS` | `604800` | 사장님 로그인 세션 유효 시간 (초, 기본 7일) |
| `SMTP_HOST` / `SMTP_*` | — | SMTP 설정 (생략 시 콘솔 출력) |

---

## 프로젝트 구조

```
app/
  main.py              # FastAPI 앱 · v1 라우터 · 시드 · 슬롯 롤링
  routes_v2.py         # v2 라우터 · 시간 충돌 검사 · 리소스 배정 · v2 시드
  routes_owner.py      # 사장님 계정: 이메일 코드 등록/로그인 · 업장 스코프 API
  engine.py            # v1 대기열 디스패치 · TTL 만료
  table_assignment.py  # v1 테이블 조합 알고리즘
  models.py            # SQLAlchemy 모델 (v1 + v2)
  schemas.py           # Pydantic 스키마 (v1 + v2)
  db.py                # DB 엔진
  config.py            # 환경 변수
  emailer.py           # SMTP 발송
frontend/src/
  App.jsx              # React SPA — v2 예약 플로우 (매장→서비스→시간), 클레임/결제, 어드민 v1·v2 탭
  styles.css           # 디자인 시스템
```

import { useEffect, useRef, useState } from "react";

const ADMIN_KEY = "smart-booking-admin-token";
const DEPOSIT_PER_PERSON = 100000;
const DAY_KO = ["일", "월", "화", "수", "목", "금", "토"];
const TYPE_LABEL = {
  restaurant: "레스토랑",
  hair_salon: "헤어살롱",
  nail_salon: "네일샵",
  massage_shop: "마사지",
  tutoring: "교습소",
  clinic: "클리닉",
  studio: "스튜디오",
  other: "기타",
};

function getRoute(pathname = window.location.pathname) {
  if (pathname.startsWith("/admin")) return { name: "admin" };
  if (pathname.startsWith("/owner")) return { name: "owner" };
  if (pathname.startsWith("/claim/")) return { name: "claim", token: pathname.split("/").pop() };
  if (pathname.startsWith("/pay/")) return { name: "pay", token: pathname.split("/").pop() };
  return { name: "guest" };
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function formatTime(value) {
  return String(value || "").slice(0, 5);
}

function fmtDate(dateStr) {
  if (!dateStr) return "—";
  const d = new Date(dateStr + "T00:00:00");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}.${dd}(${DAY_KO[d.getDay()]})`;
}

function fmtDT(iso) {
  if (!iso) return "—";
  const [d, t] = iso.split("T");
  return `${fmtDate(d)} ${formatTime(t)}`;
}

function next7Days() {
  const out = [];
  const now = new Date();
  for (let i = 0; i < 7; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
  }
  return out;
}

function addMinutesISO(day, hm, mins) {
  const d = new Date(`${day}T${hm}:00`);
  d.setMinutes(d.getMinutes() + mins);
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`;
}

async function apiFetch(path, options = {}, adminToken = null) {
  const headers = new Headers(options.headers || {});
  if (!headers.has("Content-Type") && options.body && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  if (adminToken) headers.set("X-Admin-Token", adminToken);
  const response = await fetch(path, { ...options, headers });
  if (!response.ok) {
    let detail = `Request failed: ${response.status}`;
    try {
      const payload = await response.json();
      if (payload.detail) detail = payload.detail;
    } catch (_) {}
    throw new Error(detail);
  }
  const ct = response.headers.get("content-type") || "";
  if (ct.includes("application/json")) return response.json();
  return null;
}

function StatusBadge({ status }) {
  const s = status || "unknown";
  return <span className={`status-badge ${s}`}>{s}</span>;
}

// ── GUEST PAGE ──────────────────────────────────────────────
function GuestPage() {
  const [businesses, setBusinesses] = useState([]);
  const [selBizId, setSelBizId] = useState("");
  const [services, setServices] = useState([]);
  const [selServiceId, setSelServiceId] = useState("");
  const [staffList, setStaffList] = useState([]);
  const [selStaffId, setSelStaffId] = useState(""); // "" = 담당자 무관
  const [loading, setLoading] = useState(true);

  // modal state
  const [modal, setModal] = useState(null); // null | 'booking' | 'guest' | 'confirm' | 'waitlist' | 'waitlist_auto' | 'my_reservations'
  const days = next7Days();
  const [selDay, setSelDay] = useState(days[0]);
  const [avail, setAvail] = useState([]);
  const [availLoading, setAvailLoading] = useState(false);
  const [selTime, setSelTime] = useState(null);
  const [selParty, setSelParty] = useState(2);

  // guest info
  const [guestName, setGuestName] = useState("");
  const [guestPhone, setGuestPhone] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [verCode, setVerCode] = useState("");
  const [verifiedEmail, setVerifiedEmail] = useState("");
  const [verToken, setVerToken] = useState("");
  const [verMsg, setVerMsg] = useState(null);

  // success
  const [view, setView] = useState("hero"); // hero | success
  const [booking, setBooking] = useState(null);
  const [modalMsg, setModalMsg] = useState(null);

  // my appointments (lookup requires email verification too)
  const [myEmail, setMyEmail] = useState("");
  const [myCode, setMyCode] = useState("");
  const [myVerifiedEmail, setMyVerifiedEmail] = useState("");
  const [myVerToken, setMyVerToken] = useState("");
  const [myData, setMyData] = useState(null);
  const [myLoading, setMyLoading] = useState(false);
  const [myMsg, setMyMsg] = useState(null);

  // manual waitlist
  const [waitDay, setWaitDay] = useState(days[0]);
  const [waitTimeStart, setWaitTimeStart] = useState("18:00");
  const [waitTimeEnd, setWaitTimeEnd] = useState("20:00");
  const [waitParty, setWaitParty] = useState(2);
  const [waitName, setWaitName] = useState("");
  const [waitPhone, setWaitPhone] = useState("");
  const [waitEmail, setWaitEmail] = useState("");
  const [waitNotes, setWaitNotes] = useState("");
  const [waitVerCode, setWaitVerCode] = useState("");
  const [waitVerifiedEmail, setWaitVerifiedEmail] = useState("");
  const [waitVerToken, setWaitVerToken] = useState("");
  const [waitVerMsg, setWaitVerMsg] = useState(null);
  const [waitMsg, setWaitMsg] = useState(null);
  const [waitServiceId, setWaitServiceId] = useState("");

  const heroBgRef = useRef(null);

  useEffect(() => {
    const t = setTimeout(() => { if (heroBgRef.current) heroBgRef.current.classList.add("loaded"); }, 100);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      try {
        const data = await apiFetch("/api/public/businesses");
        if (!active) return;
        setBusinesses(data);
        setSelBizId(String(data[0]?.id || ""));
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => { active = false; };
  }, []);

  const selBiz = businesses.find(b => String(b.id) === String(selBizId));
  const isRestaurant = selBiz?.business_type === "restaurant";
  const selService = services.find(s => String(s.id) === String(selServiceId));
  const deposit = selParty * DEPOSIT_PER_PERSON;

  // load services + staff when the business changes
  useEffect(() => {
    if (!selBizId) { setServices([]); setStaffList([]); return; }
    let active = true;
    apiFetch(`/api/public/businesses/${selBizId}/services`).then(data => {
      if (!active) return;
      setServices(data);
      setSelServiceId(String(data[0]?.id || ""));
      setWaitServiceId(String(data[0]?.id || ""));
      setSelTime(null);
    }).catch(() => {});
    apiFetch(`/api/public/businesses/${selBizId}/staff`).then(data => {
      if (!active) return;
      setStaffList(data);
      setSelStaffId("");
    }).catch(() => { if (active) setStaffList([]); });
    return () => { active = false; };
  }, [selBizId]);

  // load availability when business/service/day/party changes
  useEffect(() => {
    if (!selBizId || !selServiceId || !selDay) { setAvail([]); return; }
    // skip stale service ids while the new business's services are still loading
    const svc = services.find(s => String(s.id) === String(selServiceId));
    if (!svc || String(svc.business_id) !== String(selBizId)) { setAvail([]); return; }
    let active = true;
    setAvailLoading(true);
    const params = new URLSearchParams({ service_id: selServiceId, day: selDay });
    if (isRestaurant) params.set("party_size", String(selParty));
    if (selStaffId) params.set("staff_id", selStaffId);
    apiFetch(`/api/public/businesses/${selBizId}/availability?${params}`)
      .then(data => {
        if (!active) return;
        setAvail(data.slots);
        const firstFree = data.slots.find(s => s.available);
        setSelTime(cur => (cur && data.slots.some(s => s.start_time === cur && s.available)) ? cur : (firstFree?.start_time || null));
      })
      .catch(() => { if (active) setAvail([]); })
      .finally(() => { if (active) setAvailLoading(false); });
    return () => { active = false; };
  }, [selBizId, selServiceId, selDay, selParty, isRestaurant, services, selStaffId]);

  function openBooking(bizId) {
    if (bizId) setSelBizId(String(bizId));
    setModal("booking");
    setModalMsg(null); setVerMsg(null);
    setSelDay(days[0]);
  }
  function openWaitlist() { setModal("waitlist"); setWaitMsg(null); setWaitVerMsg(null); }
  function closeModal() {
    setModal(null); setModalMsg(null);
    setMyData(null); setMyMsg(null); setMyEmail(""); setMyCode(""); setMyVerifiedEmail(""); setMyVerToken("");
  }

  async function requestCode(email, setMsg) {
    const n = normalizeEmail(email);
    if (!n) { setMsg({ kind: "error", text: "이메일을 입력해 주세요." }); return; }
    setMsg(null);
    try {
      await apiFetch("/api/public/email-verifications/request", {
        method: "POST", body: JSON.stringify({ email: n }),
      });
      setMsg({ kind: "info", text: "인증번호를 이메일로 보냈습니다." });
    } catch (e) { setMsg({ kind: "error", text: e.message }); }
  }

  async function confirmCode(email, code, setVerified, setMsg, setToken) {
    const n = normalizeEmail(email);
    if (!n) { setMsg({ kind: "error", text: "이메일을 입력해 주세요." }); return false; }
    if (!code.trim()) { setMsg({ kind: "error", text: "인증번호를 입력해 주세요." }); return false; }
    setMsg(null);
    try {
      const result = await apiFetch("/api/public/email-verifications/confirm", {
        method: "POST", body: JSON.stringify({ email: n, code: code.trim() }),
      });
      setVerified(n);
      setToken(result.verification_token || "");
      setMsg({ kind: "info", text: "인증이 완료되었습니다." });
      return true;
    } catch (e) { setMsg({ kind: "error", text: e.message }); return false; }
  }

  async function submitAppointment() {
    setModalMsg(null);
    if (verifiedEmail !== normalizeEmail(guestEmail)) {
      setModalMsg({ kind: "error", text: "이메일 인증을 완료해 주세요." }); return;
    }
    try {
      const result = await apiFetch(
        `/api/public/businesses/${selBizId}/appointments`,
        { method: "POST", body: JSON.stringify({
          service_id: Number(selServiceId),
          start_time: `${selDay}T${selTime}:00`,
          staff_id: selStaffId ? Number(selStaffId) : null,
          party_size: isRestaurant ? selParty : null,
          customer_name: guestName,
          customer_email: guestEmail,
          phone_number: guestPhone,
          verification_token: verToken,
        })},
      );
      if (!result.ok && result.status === "waitlist_recommended") {
        setModalMsg(null);
        setModal("waitlist_auto");
        return;
      }
      // Restaurant deposits: complete the mock payment in the same flow (v1-style)
      if (result.status === "payment_required" && result.payment_token) {
        await apiFetch(`/api/public/v2/payments/${result.payment_token}/complete`, { method: "POST" });
      }
      setBooking({
        business: selBiz?.name,
        type: selBiz?.business_type,
        service: selService?.name,
        day: selDay,
        time: selTime,
        party: isRestaurant ? selParty : null,
        deposit: result.appointment?.deposit_amount_cents || null,
        waitlist: false,
      });
      closeModal();
      setView("success");
    } catch (e) { setModalMsg({ kind: "error", text: e.message }); }
  }

  async function submitAutoWaitlist() {
    setModalMsg(null);
    try {
      const dur = (selService?.duration_minutes || 60) + (selService?.buffer_minutes || 0);
      const result = await apiFetch(
        `/api/public/businesses/${selBizId}/waitlist`,
        { method: "POST", body: JSON.stringify({
          service_id: Number(selServiceId),
          desired_start: `${selDay}T${selTime}:00`,
          desired_end: addMinutesISO(selDay, selTime, dur),
          party_size: isRestaurant ? selParty : null,
          customer_name: guestName,
          customer_email: guestEmail,
          phone_number: guestPhone,
          verification_token: verToken,
        })},
      );
      setBooking({
        business: selBiz?.name,
        type: selBiz?.business_type,
        service: selService?.name,
        day: selDay,
        time: selTime,
        party: isRestaurant ? selParty : null,
        waitlist: true,
        waitlistId: result.waitlist_id,
      });
      closeModal();
      setView("success");
    } catch (e) { setModalMsg({ kind: "error", text: e.message }); }
  }

  async function submitWaitlist() {
    setWaitMsg(null);
    if (waitVerifiedEmail !== normalizeEmail(waitEmail)) {
      setWaitMsg({ kind: "error", text: "이메일 인증을 완료해 주세요." }); return;
    }
    try {
      const result = await apiFetch(
        `/api/public/businesses/${selBizId}/waitlist`,
        { method: "POST", body: JSON.stringify({
          service_id: waitServiceId ? Number(waitServiceId) : null,
          desired_start: `${waitDay}T${waitTimeStart}:00`,
          desired_end: `${waitDay}T${waitTimeEnd}:00`,
          party_size: isRestaurant ? waitParty : null,
          customer_name: waitName,
          customer_email: waitEmail,
          phone_number: waitPhone,
          notes: waitNotes || null,
          verification_token: waitVerToken,
        })},
      );
      setWaitMsg({ kind: "info", text: `대기 등록 완료. 요청 번호 #${result.waitlist_id}` });
    } catch (e) { setWaitMsg({ kind: "error", text: e.message }); }
  }

  async function cancelMyAppointment(id) {
    if (!confirm("이 예약을 취소하시겠습니까? 결제된 보증금은 환불 처리됩니다.")) return;
    try {
      await apiFetch(`/api/public/appointments/${id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ email: normalizeEmail(myEmail), verification_token: myVerToken }),
      });
      await fetchMyAppointments();
      setMyMsg({ kind: "info", text: "예약이 취소되었습니다." });
    } catch (e) { setMyMsg({ kind: "error", text: e.message }); }
  }

  async function fetchMyAppointments() {
    const n = normalizeEmail(myEmail);
    if (!n) { setMyMsg({ kind: "error", text: "이메일을 입력해 주세요." }); return; }
    if (myVerifiedEmail !== n || !myVerToken) {
      setMyMsg({ kind: "error", text: "조회 전 이메일 인증을 완료해 주세요." }); return;
    }
    setMyLoading(true); setMyMsg(null); setMyData(null);
    try {
      const data = await apiFetch(`/api/public/my-appointments?email=${encodeURIComponent(n)}&verification_token=${encodeURIComponent(myVerToken)}`);
      setMyData(data);
      if (!data.appointments.length && !data.waitlists.length) {
        setMyMsg({ kind: "info", text: "해당 이메일로 등록된 예약 내역이 없습니다." });
      }
    } catch (e) { setMyMsg({ kind: "error", text: e.message }); }
    finally { setMyLoading(false); }
  }

  const STEP_LABELS = { booking: "01 — 서비스 및 시간", guest: "02 — 예약자 정보", confirm: isRestaurant ? "03 — 예약금 안내" : "03 — 예약 확인" };
  const STEP_TITLES = { booking: "서비스 · 날짜 · 시간", guest: "예약자 정보 입력", confirm: isRestaurant ? "예약금 안내" : "예약 내용 확인" };
  const STEP_NUM = { booking: 1, guest: 2, confirm: 3 };

  const canStep1 = selServiceId && selDay && selTime && (!isRestaurant || selParty);
  const canStep2 = guestName && guestPhone && verifiedEmail && verifiedEmail === normalizeEmail(guestEmail);

  if (loading) {
    return (
      <div className="screen active" style={{ background: "var(--ink)", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <span style={{ fontFamily: "'Cormorant SC', serif", letterSpacing: "0.3em", fontSize: 12, color: "rgba(255,255,255,0.4)" }}>LOADING</span>
      </div>
    );
  }

  return (
    <>
      {/* HERO */}
      <div className={`screen ${view === "hero" ? "active" : "hidden"}`}>
        <div className="hero-bg" ref={heroBgRef} />
        <div className="hero-grain" />
        <div className="hero-vignette" />

        <nav className="hero-nav">
          <div className="hero-nav-col">
            {businesses.map(b => (
              <button key={b.id} className="nav-link" onClick={() => openBooking(b.id)}>
                {b.name} <span style={{ opacity: 0.55, fontSize: "0.8em" }}>· {TYPE_LABEL[b.business_type] || b.business_type}</span>
              </button>
            ))}
          </div>
          <div className="hero-nav-col right">
            <button className="nav-link" onClick={() => { setMyData(null); setMyMsg(null); setMyEmail(""); setModal("my_reservations"); }}>내 예약</button>
            <button className="nav-link" onClick={() => openBooking()}>예약</button>
            <button className="nav-link" onClick={openWaitlist}>대기 등록</button>
            <a className="nav-link" href="/owner">사장님</a>
            <a className="nav-link" href="/admin">관리자</a>
          </div>
        </nav>

        <div className="hero-content">
          <div className="hero-eyebrow">APPOINTMENT &amp; RESERVATION SAAS</div>
          <div className="hero-title">
            Smart <em>Booking</em> System
          </div>
          <div className="hero-bottom">
            <div className="hero-desc">
              레스토랑 · 헤어살롱.<br />예약제 비즈니스를 위한 하나의 예약 운영 플랫폼.
            </div>
            <div className="hero-cta">
              <button className="btn-ghost-light" onClick={() => openBooking()}>예약하기</button>
            </div>
          </div>
        </div>
      </div>

      {/* SUCCESS */}
      <div className={`screen success-screen ${view === "success" ? "active" : "hidden"}`}>
        <div className="success-ornament">
          <div className="success-ring"><span className="success-ring-inner">✦</span></div>
          <div className="success-badge">{booking?.waitlist ? "WAITLIST REGISTERED" : "APPOINTMENT CONFIRMED"}</div>
        </div>
        <div className="success-title">{booking?.waitlist ? "대기 등록 완료" : "예약 완료"}</div>
        <div className="success-sub">
          {booking?.waitlist
            ? "자리가 생기면 순서에 따라 이메일로 안내드립니다"
            : "방문을 기다리겠습니다"}
        </div>
        {booking && (
          <div className="success-card">
            {[
              ["매장", `${booking.business} (${TYPE_LABEL[booking.type] || booking.type})`],
              ["서비스", booking.service],
              ["날짜", fmtDate(booking.day)],
              ["시간", booking.time],
              booking.party ? ["인원", `${booking.party}명`] : null,
              booking.waitlist
                ? ["대기 번호", `#${booking.waitlistId}`]
                : (booking.deposit ? ["납부 보증금", `${booking.deposit.toLocaleString()}원`] : null),
            ].filter(Boolean).filter(([, v]) => v).map(([l, v]) => (
              <div key={l} className="success-row">
                <span className="success-row-lbl">{l}</span>
                <span className="success-row-val">{v}</span>
              </div>
            ))}
          </div>
        )}
        <button className="success-back-btn" onClick={() => setView("hero")}>홈으로 돌아가기</button>
      </div>

      {/* BOOKING / WAITLIST MODAL */}
      <div className={`modal-backdrop ${modal ? "" : "hidden"}`} onClick={e => { if (e.target === e.currentTarget) closeModal(); }}>
        <div className="modal">

          {/* BOOKING STEPS */}
          {(modal === "booking" || modal === "guest" || modal === "confirm") && (
            <>
              <div className="modal-head">
                <button className="modal-close" onClick={closeModal}>×</button>
                <div className="modal-step-label">{STEP_LABELS[modal]}</div>
                <div className="modal-title">{STEP_TITLES[modal]}</div>
                <div className="modal-progress">
                  {[1, 2, 3].map(n => (
                    <div key={n} className={`modal-prog-seg ${STEP_NUM[modal] >= n ? "done" : ""}`} />
                  ))}
                </div>
              </div>

              <div className="modal-body">
                {/* STEP 1: business + service + day + time (+party for restaurants) */}
                {modal === "booking" && (
                  <>
                    <div style={{ marginBottom: 24 }}>
                      <span className="sel-label">매장</span>
                      <select className="luxury-select" value={selBizId}
                        onChange={e => setSelBizId(e.target.value)}>
                        {businesses.map(b => (
                          <option key={b.id} value={b.id}>
                            {b.name} — {TYPE_LABEL[b.business_type] || b.business_type}
                          </option>
                        ))}
                      </select>
                    </div>

                    <span className="sel-label">서비스 선택</span>
                    <div className="course-chips">
                      {services.map(s => (
                        <div key={s.id}
                          className={`course-chip ${String(selServiceId) === String(s.id) ? "sel" : ""}`}
                          onClick={() => setSelServiceId(String(s.id))}>
                          <div className="course-chip-header">
                            <div className="course-chip-name">{s.name}</div>
                            <div className="course-chip-price">{s.price_cents ? `${s.price_cents.toLocaleString()}원` : ""}</div>
                          </div>
                          <div className="course-chip-desc">
                            {s.duration_minutes}분
                            {s.available_from ? ` · ${s.available_from}–${s.available_until || "마감"}` : ""}
                            {s.description ? ` · ${s.description}` : ""}
                          </div>
                        </div>
                      ))}
                    </div>

                    {staffList.length > 0 && (
                      <>
                        <span className="sel-label">담당자 (선택)</span>
                        <div className="party-chips">
                          <div className={`party-chip ${selStaffId === "" ? "sel" : ""}`}
                            onClick={() => setSelStaffId("")}>무관</div>
                          {staffList.map(s => (
                            <div key={s.id} className={`party-chip ${String(selStaffId) === String(s.id) ? "sel" : ""}`}
                              onClick={() => setSelStaffId(String(s.id))}>
                              {s.display_name}
                            </div>
                          ))}
                        </div>
                      </>
                    )}

                    <span className="sel-label">날짜 선택</span>
                    <div className="slot-date-grid">
                      {days.map(day => (
                        <div key={day}
                          className={`date-chip ${selDay === day ? "sel" : ""}`}
                          onClick={() => setSelDay(day)}>
                          <span className="dc-day">{fmtDate(day).slice(0, 5)}</span>
                          {day.slice(8)}
                        </div>
                      ))}
                    </div>

                    <span className="sel-label">시간 선택</span>
                    {availLoading ? (
                      <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 15, padding: "8px 0 16px" }}>불러오는 중…</div>
                    ) : avail.length ? (
                      <div className="time-chips">
                        {avail.map(s => (
                          <div key={s.start_time}
                            className={`time-chip ${selTime === s.start_time && s.available ? "sel" : ""} ${!s.available ? "booked" : ""}`}
                            onClick={() => { if (s.available) setSelTime(s.start_time); }}>
                            {s.start_time}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 15, padding: "8px 0 16px" }}>
                        선택 가능한 시간이 없습니다. 다른 날짜를 선택해 주세요.
                      </div>
                    )}

                    {isRestaurant && (
                      <>
                        <span className="sel-label">인원</span>
                        <div className="party-chips">
                          {[1, 2, 3, 4, 5, 6].map(n => (
                            <div key={n} className={`party-chip ${selParty === n ? "sel" : ""}`}
                              onClick={() => setSelParty(n)}>{n}명</div>
                          ))}
                        </div>
                      </>
                    )}
                  </>
                )}

                {/* STEP 2: guest info + email verification */}
                {modal === "guest" && (
                  <>
                    <div className="info-fields">
                      <div className="info-field">
                        <label>이름</label>
                        <input value={guestName} onChange={e => setGuestName(e.target.value)} placeholder="홍길동" />
                      </div>
                      <div className="info-field">
                        <label>휴대폰 번호</label>
                        <input value={guestPhone} onChange={e => setGuestPhone(e.target.value)} placeholder="01012345678" />
                      </div>
                      <div className="info-field full">
                        <label>이메일</label>
                        <input type="email" value={guestEmail}
                          onChange={e => {
                            setGuestEmail(e.target.value);
                            if (verifiedEmail && verifiedEmail !== normalizeEmail(e.target.value)) {
                              setVerifiedEmail(""); setVerMsg(null);
                            }
                          }}
                          placeholder="name@example.com" />
                      </div>
                      <div className="info-field full">
                        <label>인증번호</label>
                        <div className="verify-row">
                          <div className="info-field" style={{ margin: 0 }}>
                            <input
                              id="reservation-verification-code"
                              value={verCode} onChange={e => setVerCode(e.target.value)}
                              placeholder="6자리 코드" />
                          </div>
                          <button className="verify-btn" type="button"
                            id="reservation-send-code"
                            onClick={() => requestCode(guestEmail, setVerMsg)}>코드 보내기</button>
                          <button className="verify-btn" type="button"
                            id="reservation-verify-code"
                            onClick={() => confirmCode(guestEmail, verCode, setVerifiedEmail, setVerMsg, setVerToken)}>코드 확인</button>
                        </div>
                        {verMsg && <div className={`verify-msg ${verMsg.kind}`}>{verMsg.text}</div>}
                        <div className={`verify-badge ${verifiedEmail && verifiedEmail === normalizeEmail(guestEmail) ? "done" : "pending"}`}
                          style={{ marginTop: 8, width: "fit-content" }}>
                          {verifiedEmail && verifiedEmail === normalizeEmail(guestEmail) ? "인증 완료" : "인증 필요"}
                        </div>
                      </div>
                    </div>
                    {modalMsg && <div className={`verify-msg ${modalMsg.kind}`} style={{ marginTop: 16 }}>{modalMsg.text}</div>}
                  </>
                )}

                {/* STEP 3: confirm (+deposit for restaurants) */}
                {modal === "confirm" && (
                  <>
                    <div className="confirm-card">
                      <div className="confirm-rest-name">{selBiz?.name}</div>
                      <div className="confirm-rest-sub">{selService?.name}</div>
                      <div className="confirm-details">
                        <div className="confirm-detail">
                          <div className="confirm-detail-icon">📅</div>
                          <div className="confirm-detail-val">{fmtDate(selDay)}</div>
                        </div>
                        <div className="confirm-detail">
                          <div className="confirm-detail-icon">🕐</div>
                          <div className="confirm-detail-val">{selTime || "—"}</div>
                        </div>
                        <div className="confirm-detail">
                          <div className="confirm-detail-icon">{isRestaurant ? "👤" : "✂️"}</div>
                          <div className="confirm-detail-val">{isRestaurant ? `${selParty}명` : `${selService?.duration_minutes || "—"}분`}</div>
                        </div>
                      </div>
                    </div>

                    {isRestaurant ? (
                      <>
                        <div className="deposit-notice">
                          <span>ℹ</span>
                          <span>예약 확정을 위한 보증금이 결제됩니다. 이용 요금은 현장에서 결제합니다.</span>
                        </div>
                        <table className="deposit-table">
                          <tbody>
                            <tr><td>선택 서비스</td><td>{selService?.name}</td></tr>
                            {selService?.price_cents && (
                              <tr><td>서비스 금액 (현장결제)</td><td>{selService.price_cents.toLocaleString()}원 / 인</td></tr>
                            )}
                            <tr className="deposit-divider"><td colSpan="2"></td></tr>
                            <tr><td>1인당 예약 보증금</td><td>{DEPOSIT_PER_PERSON.toLocaleString()}원</td></tr>
                            <tr><td>× 총 예약 인원</td><td>{selParty}명</td></tr>
                            <tr className="deposit-total"><td>지금 결제 금액</td><td>{deposit.toLocaleString()}원</td></tr>
                          </tbody>
                        </table>
                        <div className="refund-box">
                          <strong>환불정책</strong>
                          · 노쇼 시: 환불 불가<br />
                          · 당일 취소: 환불 불가<br />
                          · 1일 전 취소: 50% 환불<br />
                          · 2일 전 이상: 100% 환불
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="deposit-notice">
                          <span>ℹ</span>
                          <span>보증금 없이 예약이 바로 확정됩니다. 요금은 방문 후 현장에서 결제합니다.</span>
                        </div>
                        <table className="deposit-table">
                          <tbody>
                            <tr><td>선택 서비스</td><td>{selService?.name}</td></tr>
                            <tr><td>소요 시간</td><td>{selService?.duration_minutes}분</td></tr>
                            {selService?.price_cents && (
                              <tr><td>서비스 금액 (현장결제)</td><td>{selService.price_cents.toLocaleString()}원</td></tr>
                            )}
                          </tbody>
                        </table>
                      </>
                    )}
                    {modalMsg && <div className={`verify-msg ${modalMsg.kind}`} style={{ marginTop: 16 }}>{modalMsg.text}</div>}
                  </>
                )}
              </div>

              <div className="modal-foot">
                {modal === "booking" && (
                  <>
                    <button className="modal-back-btn" onClick={closeModal}>닫기</button>
                    <button className="modal-next-btn" disabled={!canStep1} onClick={() => setModal("guest")}>다음</button>
                  </>
                )}
                {modal === "guest" && (
                  <>
                    <button className="modal-back-btn" onClick={() => setModal("booking")}>이전</button>
                    <button className="modal-next-btn" disabled={!canStep2} onClick={() => { setModalMsg(null); setModal("confirm"); }}>다음</button>
                  </>
                )}
                {modal === "confirm" && (
                  <>
                    <button className="modal-back-btn" onClick={() => setModal("guest")}>이전</button>
                    <button className="modal-next-btn gold" onClick={submitAppointment}>{isRestaurant ? "결제하기" : "예약 확정"}</button>
                  </>
                )}
              </div>
            </>
          )}

          {/* MY APPOINTMENTS MODAL */}
          {modal === "my_reservations" && (
            <>
              <div className="modal-head">
                <button className="modal-close" onClick={closeModal}>×</button>
                <div className="modal-step-label">— 예약 조회</div>
                <div className="modal-title">내 예약 확인</div>
              </div>
              <div className="modal-body">
                <div className="info-fields">
                  <div className="info-field full">
                    <label>이메일</label>
                    <div className="info-field" style={{ margin: 0 }}>
                      <input type="email" value={myEmail}
                        onChange={e => {
                          setMyEmail(e.target.value);
                          if (myVerifiedEmail && myVerifiedEmail !== normalizeEmail(e.target.value)) {
                            setMyVerifiedEmail(""); setMyVerToken("");
                          }
                        }}
                        placeholder="name@example.com" />
                    </div>
                  </div>
                  <div className="info-field full">
                    <label>인증번호</label>
                    <div className="verify-row">
                      <div className="info-field" style={{ margin: 0 }}>
                        <input value={myCode} onChange={e => setMyCode(e.target.value)} placeholder="6자리 코드" />
                      </div>
                      <button className="verify-btn" type="button" onClick={() => requestCode(myEmail, setMyMsg)}>코드 보내기</button>
                      <button className="verify-btn" type="button" onClick={() => confirmCode(myEmail, myCode, setMyVerifiedEmail, setMyMsg, setMyVerToken)}>코드 확인</button>
                    </div>
                    <div className={`verify-badge ${myVerifiedEmail && myVerifiedEmail === normalizeEmail(myEmail) ? "done" : "pending"}`}
                      style={{ marginTop: 8, width: "fit-content" }}>
                      {myVerifiedEmail && myVerifiedEmail === normalizeEmail(myEmail) ? "인증 완료" : "인증 필요"}
                    </div>
                  </div>
                </div>

                {myMsg && <div className={`verify-msg ${myMsg.kind}`} style={{ marginTop: 8 }}>{myMsg.text}</div>}

                {myData && (myData.appointments.length > 0 || myData.waitlists.length > 0) && (
                  <div style={{ marginTop: 24 }}>
                    {myData.appointments.length > 0 && (
                      <>
                        <div className="sel-label" style={{ marginBottom: 10 }}>예약 내역</div>
                        {myData.appointments.map(a => (
                          <div key={a.id} className="my-res-card">
                            <div className="my-res-top">
                              <span className="my-res-restaurant">{a.business_name}</span>
                              <span className={`status-badge ${a.status}`}>
                                {a.status === "confirmed" ? "예약 확정" : a.status}
                              </span>
                            </div>
                            <div className="my-res-row">
                              <span>📅 {fmtDT(a.start_time)}</span>
                              {a.party_size ? <span>👤 {a.party_size}명</span> : null}
                            </div>
                            <div className="my-res-sub">{a.service_name}{a.resources.length ? ` · ${a.resources.join(", ")}` : ""}</div>
                            {["pending", "confirmed"].includes(a.status) && (
                              <button className="verify-btn" type="button" style={{ marginTop: 10 }}
                                onClick={() => cancelMyAppointment(a.id)}>예약 취소</button>
                            )}
                          </div>
                        ))}
                      </>
                    )}

                    {myData.waitlists.length > 0 && (
                      <>
                        <div className="sel-label" style={{ marginTop: 20, marginBottom: 10 }}>대기 내역</div>
                        {myData.waitlists.map(w => (
                          <div key={w.id} className="my-res-card waitlist">
                            <div className="my-res-top">
                              <span className="my-res-restaurant">{w.business_name}</span>
                              <span className={`status-badge ${w.status === "offered" ? "open" : "pending"}`}>
                                {w.status === "offered" ? "오퍼 수신" : "대기 중"}
                              </span>
                            </div>
                            <div className="my-res-row">
                              <span>📅 {fmtDT(w.desired_start)}</span>
                              {w.party_size ? <span>👤 {w.party_size}명</span> : null}
                            </div>
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                )}
              </div>
              <div className="modal-foot">
                <button className="modal-next-btn" style={{ width: "100%" }}
                  onClick={fetchMyAppointments} disabled={myLoading}>
                  {myLoading ? "조회 중…" : "조회"}
                </button>
              </div>
            </>
          )}

          {/* AUTO WAITLIST STEP (만석 → 즉시 대기 등록) */}
          {modal === "waitlist_auto" && (
            <>
              <div className="modal-head">
                <button className="modal-close" onClick={closeModal}>×</button>
                <div className="modal-step-label">— 예약 대기</div>
                <div className="modal-title">만석 안내</div>
              </div>
              <div className="modal-body">
                <div className="confirm-card">
                  <div className="confirm-rest-name">{selBiz?.name}</div>
                  <div className="confirm-rest-sub">{selService?.name}</div>
                  <div className="confirm-details">
                    <div className="confirm-detail">
                      <div className="confirm-detail-icon">📅</div>
                      <div className="confirm-detail-val">{fmtDate(selDay)}</div>
                    </div>
                    <div className="confirm-detail">
                      <div className="confirm-detail-icon">🕐</div>
                      <div className="confirm-detail-val">{selTime || "—"}</div>
                    </div>
                    {isRestaurant && (
                      <div className="confirm-detail">
                        <div className="confirm-detail-icon">👤</div>
                        <div className="confirm-detail-val">{selParty}명</div>
                      </div>
                    )}
                  </div>
                </div>
                <div className="deposit-notice" style={{ marginTop: 20 }}>
                  <span>ℹ</span>
                  <span>선택하신 시간대가 현재 만석입니다. 대기열에 등록하시면 취소 발생 시 순서에 따라 이메일로 수락 링크를 보내드립니다.</span>
                </div>
                {modalMsg && <div className={`verify-msg ${modalMsg.kind}`} style={{ marginTop: 16 }}>{modalMsg.text}</div>}
              </div>
              <div className="modal-foot">
                <button className="modal-back-btn" onClick={() => { setModalMsg(null); setModal("booking"); }}>다른 시간 선택</button>
                <button className="modal-next-btn gold" onClick={submitAutoWaitlist}>대기열 등록</button>
              </div>
            </>
          )}

          {/* WAITLIST MODAL */}
          {modal === "waitlist" && (
            <>
              <div className="modal-head">
                <button className="modal-close" onClick={closeModal}>×</button>
                <div className="modal-step-label">대기 등록</div>
                <div className="modal-title">대기열에 등록하기</div>
              </div>
              <div className="modal-body">
                <div className="info-fields">
                  <div className="info-field full">
                    <label>매장</label>
                    <select className="luxury-select" value={selBizId}
                      onChange={e => setSelBizId(e.target.value)}>
                      {businesses.map(b => (
                        <option key={b.id} value={b.id}>
                          {b.name} — {TYPE_LABEL[b.business_type] || b.business_type}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="info-field full">
                    <label>서비스</label>
                    <select className="luxury-select" value={waitServiceId}
                      onChange={e => setWaitServiceId(e.target.value)}>
                      {services.map(s => <option key={s.id} value={s.id}>{s.name} ({s.duration_minutes}분)</option>)}
                    </select>
                  </div>
                  <div className="info-field">
                    <label>날짜</label>
                    <input type="date" value={waitDay} onChange={e => setWaitDay(e.target.value)} />
                  </div>
                  {isRestaurant && (
                    <div className="info-field">
                      <label>인원</label>
                      <input type="number" min="1" max="20" value={waitParty} onChange={e => setWaitParty(Number(e.target.value))} />
                    </div>
                  )}
                  <div className="info-field">
                    <label>희망 시작 시간</label>
                    <input type="time" value={waitTimeStart} onChange={e => setWaitTimeStart(e.target.value)} />
                  </div>
                  <div className="info-field">
                    <label>희망 마감 시간</label>
                    <input type="time" value={waitTimeEnd} onChange={e => setWaitTimeEnd(e.target.value)} />
                  </div>
                  <div className="info-field">
                    <label>이름</label>
                    <input value={waitName} onChange={e => setWaitName(e.target.value)} placeholder="홍길동" />
                  </div>
                  <div className="info-field">
                    <label>휴대폰 번호</label>
                    <input value={waitPhone} onChange={e => setWaitPhone(e.target.value)} placeholder="01012345678" />
                  </div>
                  <div className="info-field full">
                    <label>이메일</label>
                    <input type="email" value={waitEmail}
                      onChange={e => {
                        setWaitEmail(e.target.value);
                        if (waitVerifiedEmail && waitVerifiedEmail !== normalizeEmail(e.target.value)) {
                          setWaitVerifiedEmail(""); setWaitVerMsg(null);
                        }
                      }}
                      placeholder="name@example.com" />
                  </div>
                  <div className="info-field full">
                    <label>인증번호</label>
                    <div className="verify-row">
                      <div className="info-field" style={{ margin: 0 }}>
                        <input value={waitVerCode} onChange={e => setWaitVerCode(e.target.value)} placeholder="6자리 코드" />
                      </div>
                      <button className="verify-btn" type="button" onClick={() => requestCode(waitEmail, setWaitVerMsg)}>코드 보내기</button>
                      <button className="verify-btn" type="button" onClick={() => confirmCode(waitEmail, waitVerCode, setWaitVerifiedEmail, setWaitVerMsg, setWaitVerToken)}>코드 확인</button>
                    </div>
                    {waitVerMsg && <div className={`verify-msg ${waitVerMsg.kind}`}>{waitVerMsg.text}</div>}
                    <div className={`verify-badge ${waitVerifiedEmail && waitVerifiedEmail === normalizeEmail(waitEmail) ? "done" : "pending"}`}
                      style={{ marginTop: 8, width: "fit-content" }}>
                      {waitVerifiedEmail && waitVerifiedEmail === normalizeEmail(waitEmail) ? "인증 완료" : "인증 필요"}
                    </div>
                  </div>
                  <div className="info-field full">
                    <label>메모 (선택)</label>
                    <textarea value={waitNotes} onChange={e => setWaitNotes(e.target.value)}
                      placeholder="예: 창가 선호, 10분 전후 가능" rows={3} />
                  </div>
                </div>
                {waitMsg && <div className={`verify-msg ${waitMsg.kind}`} style={{ marginTop: 16 }}>{waitMsg.text}</div>}
              </div>
              <div className="modal-foot">
                <button className="modal-back-btn" onClick={closeModal}>닫기</button>
                <button className="modal-next-btn" onClick={submitWaitlist}>대기열 등록</button>
              </div>
            </>
          )}

        </div>
      </div>
    </>
  );
}

// ── CLAIM PAGE (v1 restaurant claims + v2 business claims) ──
function ClaimPage({ token }) {
  const [claim, setClaim] = useState(null);
  const [message, setMessage] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const data = await apiFetch(`/api/public/claims/${token}`);
        if (active) setClaim({ kind: "v1", ...data });
      } catch (_) {
        try {
          const data = await apiFetch(`/api/public/v2/claims/${token}`);
          if (active) setClaim({ kind: "v2", ...data });
        } catch (e) {
          if (active) setMessage({ kind: "error", text: e.message });
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [token]);

  async function acceptClaim() {
    setMessage(null);
    try {
      if (claim?.kind === "v2") {
        const result = await apiFetch(`/api/public/v2/claims/${token}/accept`, { method: "POST" });
        if (result.status === "payment_required" && result.payment_token) {
          window.location.href = `/pay/${result.payment_token}`;
          return;
        }
        setClaim(c => ({ ...c, status: "accepted" }));
        setMessage({ kind: "info", text: `예약이 확정되었습니다. (예약 번호 #${result.appointment.id})` });
        return;
      }
      const result = await apiFetch(`/api/public/claims/${token}/accept`, { method: "POST" });
      window.location.href = `/pay/${result.payment_token}`;
    } catch (e) { setMessage({ kind: "error", text: e.message }); }
  }

  const rows = claim ? (claim.kind === "v2" ? [
    ["매장", `${claim.business_name} (${TYPE_LABEL[claim.business_type] || claim.business_type})`],
    ["서비스", claim.service_name],
    ["날짜", claim.start_time.slice(0, 10)],
    ["시간", formatTime(claim.start_time.slice(11))],
    claim.party_size ? ["인원", `${claim.party_size}명`] : null,
    ["상태", claim.status],
    ["만료", claim.expires_at.replace("T", " ").slice(0, 16) + " UTC"],
  ].filter(Boolean) : [
    ["레스토랑", claim.restaurant_name],
    ["날짜", claim.day],
    ["시간", formatTime(claim.time)],
    ["인원", `${claim.party_size}명`],
    ["상태", claim.status],
    ["만료", claim.expires_at.replace("T", " ").slice(0, 16) + " UTC"],
  ]) : [];

  return (
    <div className="luxury-page">
      <nav className="luxury-page-nav">
        <span className="luxury-brand">Smart Booking</span>
        <a href="/" style={{ fontFamily: "'Cormorant SC', serif", fontSize: 11, letterSpacing: "0.2em", color: "var(--sepia-mid)" }}>← 홈</a>
      </nav>
      <div className="luxury-page-body">
        <div className="luxury-page-title">대기 오퍼 수락</div>
        <div className="luxury-page-sub">Waitlist Offer</div>
        {message && <div className={`luxury-msg ${message.kind}`}>{message.text}</div>}
        {loading ? (
          <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 18 }}>불러오는 중...</div>
        ) : claim ? (
          <>
            <div className="luxury-info-card">
              {rows.map(([l, v]) => (
                <div key={l} className="luxury-info-row">
                  <span className="luxury-info-lbl">{l}</span>
                  <span className="luxury-info-val">{v}</span>
                </div>
              ))}
            </div>
            <p style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 15, color: "var(--sepia-mid)", lineHeight: 1.7, marginBottom: 24 }}>
              {claim.kind === "v2" && claim.business_type !== "restaurant"
                ? "오퍼를 수락하면 예약이 즉시 확정됩니다."
                : "오퍼를 수락하면 보증금 결제 단계로 이동합니다. 결제가 완료되면 예약이 확정됩니다."}
            </p>
            {claim.status === "active" ? (
              <button className="luxury-action-btn gold" onClick={acceptClaim}>
                {claim.kind === "v2" && claim.business_type !== "restaurant" ? "오퍼 수락 (예약 확정)" : "오퍼 수락 후 결제"}
              </button>
            ) : (
              <a className="luxury-secondary-btn" href="/">홈으로 돌아가기</a>
            )}
          </>
        ) : (
          <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 18 }}>오퍼 정보를 찾지 못했습니다.</div>
        )}
      </div>
    </div>
  );
}

// ── PAYMENT PAGE (v1 reservations + v2 appointment deposits) ──
function PaymentPage({ token }) {
  const [payment, setPayment] = useState(null);
  const [message, setMessage] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const data = await apiFetch(`/api/public/payments/${token}`);
        if (active) setPayment({ kind: "v1", ...data });
      } catch (_) {
        try {
          const data = await apiFetch(`/api/public/v2/payments/${token}`);
          if (active) setPayment({ kind: "v2", ...data });
        } catch (e) {
          if (active) setMessage({ kind: "error", text: e.message });
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [token]);

  async function completePayment() {
    setMessage(null);
    try {
      if (payment?.kind === "v2") {
        await apiFetch(`/api/public/v2/payments/${token}/complete`, { method: "POST" });
        const data = await apiFetch(`/api/public/v2/payments/${token}`);
        setPayment({ kind: "v2", ...data });
      } else {
        await apiFetch(`/api/public/payments/${token}/complete`, { method: "POST" });
        const data = await apiFetch(`/api/public/payments/${token}`);
        setPayment({ kind: "v1", ...data });
      }
      setMessage({ kind: "info", text: "결제가 완료되어 예약이 확정됐습니다." });
    } catch (e) { setMessage({ kind: "error", text: e.message }); }
  }

  const rows = payment ? (payment.kind === "v2" ? [
    ["매장", payment.business_name],
    ["예약 번호", `#${payment.appointment_id}`],
    ["일시", fmtDT(payment.start_time)],
    payment.party_size ? ["인원", `${payment.party_size}명`] : null,
    ["결제 금액", `${Number(payment.amount).toLocaleString()} KRW`],
    ["상태", payment.status],
    ["결제 만료", payment.expires_at.replace("T", " ").slice(0, 16) + " UTC"],
  ].filter(Boolean) : [
    ["예약 번호", `#${payment.reservation_id}`],
    ["결제 금액", `${Number(payment.amount).toLocaleString()} KRW`],
    ["테이블", (payment.tables || []).join(", ") || "-"],
    ["상태", payment.status],
    ["결제 만료", payment.expires_at.replace("T", " ").slice(0, 16) + " UTC"],
  ]) : [];

  return (
    <div className="luxury-page">
      <nav className="luxury-page-nav">
        <span className="luxury-brand">Smart Booking</span>
        <a href="/" style={{ fontFamily: "'Cormorant SC', serif", fontSize: 11, letterSpacing: "0.2em", color: "var(--sepia-mid)" }}>← 홈</a>
      </nav>
      <div className="luxury-page-body">
        <div className="luxury-page-title">보증금 결제</div>
        <div className="luxury-page-sub">Deposit Payment</div>
        {message && <div className={`luxury-msg ${message.kind}`}>{message.text}</div>}
        {loading ? (
          <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 18 }}>불러오는 중...</div>
        ) : payment ? (
          <>
            <div className="luxury-info-card">
              {rows.map(([l, v]) => (
                <div key={l} className="luxury-info-row">
                  <span className="luxury-info-lbl">{l}</span>
                  <span className="luxury-info-val">{v}</span>
                </div>
              ))}
            </div>
            {payment.status === "pending" ? (
              <button className="luxury-action-btn gold" onClick={completePayment}>지금 결제하기</button>
            ) : (
              <a className="luxury-secondary-btn" href="/">홈으로 돌아가기</a>
            )}
          </>
        ) : (
          <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 18 }}>결제 정보를 찾지 못했습니다.</div>
        )}
      </div>
    </div>
  );
}

// ── SHARED: per-business operations section (admin v2 + owner) ──
function BusinessOpsSection({ b, onApptStatus, onWlDispatch, onWlDelete }) {
  return (
    <div className="admin-section">
      <div className="admin-section-title">
        {b.name} <span style={{ opacity: 0.6 }}>— {TYPE_LABEL[b.business_type] || b.business_type}</span>
      </div>
      <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-mid)", fontSize: 15, marginBottom: 14 }}>
        서비스 {b.services.map(s => `${s.name}(${s.duration_minutes}분)`).join(", ") || "없음"} ·
        리소스 {b.resources.map(r => r.name).join(", ") || "없음"} ·
        직원 {b.staff.map(s => s.display_name).join(", ") || "없음"}
      </div>

      <div className="admin-slot-card">
        <div className="admin-slot-head">
          <div><div className="eyebrow">APPOINTMENTS</div><h4>예약 현황</h4></div>
        </div>
        {b.appointments.length ? (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>ID</th><th>고객</th><th>서비스</th><th>시간</th><th>인원</th><th>리소스</th><th>보증금</th><th>상태</th><th></th></tr></thead>
              <tbody>
                {b.appointments.map(a => (
                  <tr key={a.id}>
                    <td>#{a.id}</td>
                    <td><strong>{a.customer_name}</strong><div className="muted">{a.customer_email}</div></td>
                    <td>{a.service_name}</td>
                    <td>{fmtDT(a.start_time)}<div className="muted">~ {formatTime(a.end_time.slice(11))}</div></td>
                    <td>{a.party_size ? `${a.party_size}명` : "-"}</td>
                    <td>{a.resources.join(", ") || "-"}</td>
                    <td>{a.deposit_required ? <StatusBadge status={a.deposit_status || "pending"} /> : "-"}</td>
                    <td><StatusBadge status={a.status} /></td>
                    <td style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {["pending", "confirmed"].includes(a.status) && (
                        <>
                          <button className="admin-btn small" onClick={() => onApptStatus(a.id, "completed", "완료")}>완료</button>
                          <button className="admin-btn small danger" onClick={() => onApptStatus(a.id, "no_show", "노쇼")}>노쇼</button>
                          <button className="admin-btn small danger" onClick={() => onApptStatus(a.id, "cancelled", "취소")}>취소</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <div style={{ padding: "16px 20px", fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 15 }}>예약 없음</div>}
      </div>

      {b.waitlists.length > 0 && (
        <div className="admin-slot-card">
          <div className="admin-slot-head">
            <div><div className="eyebrow">WAITLIST</div><h4>대기 요청</h4></div>
          </div>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>ID</th><th>고객</th><th>희망 시간</th><th>인원</th><th>상태</th><th></th></tr></thead>
              <tbody>
                {b.waitlists.map(w => (
                  <tr key={w.id}>
                    <td>#{w.id}</td>
                    <td><strong>{w.customer_name}</strong><div className="muted">{w.customer_email}</div></td>
                    <td>{fmtDT(w.desired_start)} – {formatTime(w.desired_end.slice(11))}</td>
                    <td>{w.party_size ? `${w.party_size}명` : "-"}</td>
                    <td><StatusBadge status={w.status} /></td>
                    <td style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {["active", "offered"].includes(w.status) && (
                        <button className="admin-btn small" onClick={() => onWlDispatch(w.id)}>알림 발송</button>
                      )}
                      <button className="admin-btn small danger" onClick={() => onWlDelete(w.id)}>삭제</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ── ADMIN: v2 BUSINESS OPERATIONS PANEL ─────────────────────
function AdminV2Panel({ token }) {
  const [data, setData] = useState(null);
  const [message, setMessage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [bizForm, setBizForm] = useState({ name: "", business_type: "restaurant", description: "" });
  const [targetBizId, setTargetBizId] = useState("");
  const [serviceForm, setServiceForm] = useState({ name: "", duration_minutes: "60", buffer_minutes: "10", price_cents: "" });
  const [resourceForm, setResourceForm] = useState({ name: "", resource_type: "chair", capacity: "" });
  const [staffForm, setStaffForm] = useState({ display_name: "", role: "" });

  async function refresh(msg) {
    setLoading(true);
    try {
      const d = await apiFetch("/api/admin/v2/dashboard", {}, token);
      setData(d);
      setTargetBizId(cur => cur || String(d.businesses[0]?.id || ""));
      setMessage(msg || null);
    } catch (e) { setMessage({ kind: "error", text: e.message }); }
    finally { setLoading(false); }
  }

  useEffect(() => { refresh(); }, [token]);

  async function submitBusiness(e) {
    e.preventDefault();
    try {
      await apiFetch("/api/admin/businesses", { method: "POST", body: JSON.stringify({
        ...bizForm, description: bizForm.description || null,
      }) }, token);
      setBizForm({ name: "", business_type: "restaurant", description: "" });
      await refresh({ kind: "info", text: "비즈니스 추가 완료." });
    } catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function submitService(e) {
    e.preventDefault();
    try {
      await apiFetch(`/api/admin/businesses/${targetBizId}/services`, { method: "POST", body: JSON.stringify({
        name: serviceForm.name,
        duration_minutes: Number(serviceForm.duration_minutes),
        buffer_minutes: Number(serviceForm.buffer_minutes || 0),
        price_cents: serviceForm.price_cents ? Number(serviceForm.price_cents) : null,
      }) }, token);
      setServiceForm(c => ({ ...c, name: "", price_cents: "" }));
      await refresh({ kind: "info", text: "서비스 추가 완료." });
    } catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function submitResource(e) {
    e.preventDefault();
    try {
      await apiFetch(`/api/admin/businesses/${targetBizId}/resources`, { method: "POST", body: JSON.stringify({
        name: resourceForm.name,
        resource_type: resourceForm.resource_type,
        capacity: resourceForm.capacity ? Number(resourceForm.capacity) : null,
      }) }, token);
      setResourceForm(c => ({ ...c, name: "", capacity: "" }));
      await refresh({ kind: "info", text: "리소스 추가 완료." });
    } catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function submitStaff(e) {
    e.preventDefault();
    try {
      await apiFetch(`/api/admin/businesses/${targetBizId}/staff`, { method: "POST", body: JSON.stringify({
        display_name: staffForm.display_name,
        role: staffForm.role || null,
      }) }, token);
      setStaffForm({ display_name: "", role: "" });
      await refresh({ kind: "info", text: "직원 추가 완료." });
    } catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function setApptStatus(id, status, label) {
    if ((status === "cancelled" || status === "no_show") && !confirm(`예약 #${id}을(를) ${label} 처리하시겠습니까?`)) return;
    try {
      const r = await apiFetch(`/api/admin/appointments/${id}/status`, { method: "POST", body: JSON.stringify({ status }) }, token);
      const dispatched = r.dispatch && r.dispatch.claim_token;
      await refresh({ kind: "info", text: `예약 #${id} ${label} 처리 완료.${dispatched ? " 대기자에게 예약 가능 알림을 발송했습니다." : ""}` });
    } catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function dispatchWaitlist(id) {
    try {
      const r = await apiFetch(`/api/admin/v2/waitlist/${id}/dispatch`, { method: "POST" }, token);
      await refresh(r.ok
        ? { kind: "info", text: `대기 #${id}에게 예약 가능 알림 발송 완료.` }
        : { kind: "error", text: `발송 실패: ${r.reason || "unknown"}` });
    } catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function deleteWaitlist(id) {
    if (!confirm(`대기 요청 #${id}을(를) 삭제하시겠습니까?`)) return;
    try {
      await apiFetch(`/api/admin/v2/waitlist/${id}`, { method: "DELETE" }, token);
      await refresh({ kind: "info", text: "대기 요청 삭제 완료." });
    } catch (err) { setMessage({ kind: "error", text: err.message }); }
  }

  if (loading && !data) return (
    <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 18 }}>불러오는 중...</div>
  );
  if (!data) return message ? <div className={`luxury-msg ${message.kind}`}>{message.text}</div> : null;

  const totalAppointments = data.businesses.reduce((n, b) => n + b.appointments.length, 0);
  const activeWaitlists = data.businesses.reduce((n, b) => n + b.waitlists.filter(w => ["active", "offered"].includes(w.status)).length, 0);
  const noShows = data.businesses.reduce((n, b) => n + b.appointments.filter(a => a.status === "no_show").length, 0);

  return (
    <>
      {message && <div className={`luxury-msg ${message.kind}`} style={{ marginBottom: 24 }}>{message.text}</div>}

      <div className="admin-stats">
        {[["Businesses", data.businesses.length], ["Appointments", totalAppointments], ["Active Waitlists", activeWaitlists], ["No-shows", noShows]].map(([l, v]) => (
          <div key={l} className="admin-stat"><div className="admin-stat-val">{v}</div><div className="admin-stat-lbl">{l}</div></div>
        ))}
      </div>

      <div className="admin-section">
        <div className="admin-section-title">생성</div>
        <div className="admin-grid-3">
          <form className="admin-card" onSubmit={submitBusiness}>
            <h4>비즈니스 추가</h4>
            <div className="admin-field"><label>이름</label><input value={bizForm.name} onChange={e => setBizForm(c => ({ ...c, name: e.target.value }))} /></div>
            <div className="admin-field"><label>업종</label>
              <select value={bizForm.business_type} onChange={e => setBizForm(c => ({ ...c, business_type: e.target.value }))}>
                {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div className="admin-field"><label>설명</label><input value={bizForm.description} onChange={e => setBizForm(c => ({ ...c, description: e.target.value }))} /></div>
            <button className="admin-btn" type="submit">생성</button>
          </form>
          <form className="admin-card" onSubmit={submitService}>
            <h4>서비스 추가</h4>
            <div className="admin-field"><label>비즈니스</label>
              <select value={targetBizId} onChange={e => setTargetBizId(e.target.value)}>
                {data.businesses.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
            <div className="admin-field"><label>이름</label><input value={serviceForm.name} onChange={e => setServiceForm(c => ({ ...c, name: e.target.value }))} placeholder="예: Men's Cut" /></div>
            <div className="admin-field"><label>소요 시간 (분)</label><input type="number" min="5" value={serviceForm.duration_minutes} onChange={e => setServiceForm(c => ({ ...c, duration_minutes: e.target.value }))} /></div>
            <div className="admin-field"><label>버퍼 (분)</label><input type="number" min="0" value={serviceForm.buffer_minutes} onChange={e => setServiceForm(c => ({ ...c, buffer_minutes: e.target.value }))} /></div>
            <div className="admin-field"><label>가격 (원, 선택)</label><input type="number" min="0" value={serviceForm.price_cents} onChange={e => setServiceForm(c => ({ ...c, price_cents: e.target.value }))} /></div>
            <button className="admin-btn" type="submit">추가</button>
          </form>
          <div>
            <form className="admin-card" onSubmit={submitResource} style={{ marginBottom: 16 }}>
              <h4>리소스 추가</h4>
              <div className="admin-field"><label>이름</label><input value={resourceForm.name} onChange={e => setResourceForm(c => ({ ...c, name: e.target.value }))} placeholder="예: Chair 4" /></div>
              <div className="admin-field"><label>종류</label>
                <select value={resourceForm.resource_type} onChange={e => setResourceForm(c => ({ ...c, resource_type: e.target.value }))}>
                  {["table", "chair", "room", "station", "staff_member", "equipment", "other"].map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div className="admin-field"><label>수용 인원 (레스토랑용)</label><input type="number" min="1" value={resourceForm.capacity} onChange={e => setResourceForm(c => ({ ...c, capacity: e.target.value }))} /></div>
              <button className="admin-btn" type="submit">추가</button>
            </form>
            <form className="admin-card" onSubmit={submitStaff}>
              <h4>직원 추가</h4>
              <div className="admin-field"><label>이름</label><input value={staffForm.display_name} onChange={e => setStaffForm(c => ({ ...c, display_name: e.target.value }))} /></div>
              <div className="admin-field"><label>역할</label><input value={staffForm.role} onChange={e => setStaffForm(c => ({ ...c, role: e.target.value }))} placeholder="예: designer" /></div>
              <button className="admin-btn" type="submit">추가</button>
            </form>
          </div>
        </div>
      </div>

      {data.businesses.map(b => (
        <BusinessOpsSection key={b.id} b={b}
          onApptStatus={setApptStatus} onWlDispatch={dispatchWaitlist} onWlDelete={deleteWaitlist} />
      ))}
    </>
  );
}

// ── OWNER PAGE (business owner register/login + scoped dashboard) ──
const OWNER_KEY = "smart-booking-owner-token";

function OwnerPage() {
  const [token, setToken] = useState(() => window.localStorage.getItem(OWNER_KEY) || "");
  const [mode, setMode] = useState("login"); // login | register
  const [msg, setMsg] = useState(null);

  // auth form
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [verifiedEmail, setVerifiedEmail] = useState("");
  const [verToken, setVerToken] = useState("");
  const [bizName, setBizName] = useState("");
  const [bizType, setBizType] = useState("hair_salon");
  const [ownerName, setOwnerName] = useState("");

  // dashboard
  const [dash, setDash] = useState(null);
  const [loading, setLoading] = useState(false);
  const [serviceForm, setServiceForm] = useState({ name: "", duration_minutes: "60", buffer_minutes: "10", price_cents: "", available_from: "", available_until: "" });
  const [resourceForm, setResourceForm] = useState({ name: "", resource_type: "chair", capacity: "" });
  const [staffForm, setStaffForm] = useState({ display_name: "", role: "" });

  // business hours editor
  const [hoursRows, setHoursRows] = useState([]);
  const [defaultsActive, setDefaultsActive] = useState(true);
  const [defaultHours, setDefaultHours] = useState([]);
  const [customers, setCustomers] = useState([]);

  const authed = { headers: { "X-Owner-Token": token } };

  function dropSession() {
    window.localStorage.removeItem(OWNER_KEY);
    setToken(""); setDash(null);
  }

  async function refresh(nextMsg) {
    if (!token) return;
    setLoading(true);
    try {
      const d = await apiFetch("/api/owner/dashboard", authed);
      setDash(d);
      const h = await apiFetch("/api/owner/business-hours", authed);
      setHoursRows(h.hours);
      setDefaultsActive(h.defaults_active);
      setDefaultHours(h.default_hours || []);
      const c = await apiFetch("/api/owner/customers", authed);
      setCustomers(c.customers);
      setMsg(nextMsg || null);
    } catch (e) {
      setMsg({ kind: "error", text: e.message });
      if (e.message.includes("로그인") || e.message.includes("session")) dropSession();
    } finally { setLoading(false); }
  }

  async function saveHours() {
    if (!hoursRows.length) { setMsg({ kind: "error", text: "최소 1개의 영업시간이 필요합니다." }); return; }
    try {
      await apiFetch("/api/owner/business-hours", { method: "PUT", body: JSON.stringify({
        hours: hoursRows.map(r => ({ weekday: Number(r.weekday), open_time: r.open_time, close_time: r.close_time })),
      }), ...authed });
      await refresh({ kind: "info", text: "영업시간 저장 완료." });
    } catch (e) { setMsg({ kind: "error", text: e.message }); }
  }

  useEffect(() => { refresh(); }, [token]);

  async function requestCode() {
    const n = normalizeEmail(email);
    if (!n) { setMsg({ kind: "error", text: "이메일을 입력해 주세요." }); return; }
    setMsg(null);
    try {
      await apiFetch("/api/public/email-verifications/request", { method: "POST", body: JSON.stringify({ email: n }) });
      setMsg({ kind: "info", text: "인증번호를 이메일로 보냈습니다." });
    } catch (e) { setMsg({ kind: "error", text: e.message }); }
  }

  async function confirmCode() {
    const n = normalizeEmail(email);
    if (!n || !code.trim()) { setMsg({ kind: "error", text: "이메일과 인증번호를 입력해 주세요." }); return; }
    setMsg(null);
    try {
      const result = await apiFetch("/api/public/email-verifications/confirm", { method: "POST", body: JSON.stringify({ email: n, code: code.trim() }) });
      setVerifiedEmail(n);
      setVerToken(result.verification_token || "");
      setMsg({ kind: "info", text: "인증이 완료되었습니다." });
    } catch (e) { setMsg({ kind: "error", text: e.message }); }
  }

  async function submitAuth(e) {
    e.preventDefault();
    const n = normalizeEmail(email);
    if (verifiedEmail !== n) { setMsg({ kind: "error", text: "이메일 인증을 완료해 주세요." }); return; }
    setMsg(null);
    try {
      const result = mode === "login"
        ? await apiFetch("/api/public/owner/login", { method: "POST", body: JSON.stringify({ email: n, verification_token: verToken }) })
        : await apiFetch("/api/public/owner/register", { method: "POST", body: JSON.stringify({
            business_name: bizName, business_type: bizType, owner_name: ownerName, email: n,
            verification_token: verToken,
          }) });
      window.localStorage.setItem(OWNER_KEY, result.token);
      setToken(result.token);
    } catch (err) { setMsg({ kind: "error", text: err.message }); }
  }

  async function logout() {
    try { await apiFetch("/api/owner/logout", { method: "POST", ...authed }); } catch (_) {}
    dropSession(); setMsg(null);
  }

  async function apptStatus(id, status, label) {
    if ((status === "cancelled" || status === "no_show") && !confirm(`예약 #${id}을(를) ${label} 처리하시겠습니까?`)) return;
    try {
      const r = await apiFetch(`/api/owner/appointments/${id}/status`, { method: "POST", body: JSON.stringify({ status }), ...authed });
      const dispatched = r.dispatch && r.dispatch.claim_token;
      await refresh({ kind: "info", text: `예약 #${id} ${label} 처리 완료.${dispatched ? " 대기자에게 예약 가능 알림을 발송했습니다." : ""}` });
    } catch (err) { setMsg({ kind: "error", text: err.message }); }
  }
  async function wlDispatch(id) {
    try {
      const r = await apiFetch(`/api/owner/waitlist/${id}/dispatch`, { method: "POST", ...authed });
      await refresh(r.ok
        ? { kind: "info", text: `대기 #${id}에게 예약 가능 알림 발송 완료.` }
        : { kind: "error", text: `발송 실패: ${r.reason || "unknown"}` });
    } catch (err) { setMsg({ kind: "error", text: err.message }); }
  }
  async function wlDelete(id) {
    if (!confirm(`대기 요청 #${id}을(를) 삭제하시겠습니까?`)) return;
    try {
      await apiFetch(`/api/owner/waitlist/${id}`, { method: "DELETE", ...authed });
      await refresh({ kind: "info", text: "대기 요청 삭제 완료." });
    } catch (err) { setMsg({ kind: "error", text: err.message }); }
  }
  async function submitService(e) {
    e.preventDefault();
    try {
      await apiFetch("/api/owner/services", { method: "POST", body: JSON.stringify({
        name: serviceForm.name,
        duration_minutes: Number(serviceForm.duration_minutes),
        buffer_minutes: Number(serviceForm.buffer_minutes || 0),
        price_cents: serviceForm.price_cents ? Number(serviceForm.price_cents) : null,
        available_from: serviceForm.available_from || null,
        available_until: serviceForm.available_until || null,
      }), ...authed });
      setServiceForm(c => ({ ...c, name: "", price_cents: "", available_from: "", available_until: "" }));
      await refresh({ kind: "info", text: "서비스 추가 완료." });
    } catch (err) { setMsg({ kind: "error", text: err.message }); }
  }
  async function submitResource(e) {
    e.preventDefault();
    try {
      await apiFetch("/api/owner/resources", { method: "POST", body: JSON.stringify({
        name: resourceForm.name,
        resource_type: resourceForm.resource_type,
        capacity: resourceForm.capacity ? Number(resourceForm.capacity) : null,
      }), ...authed });
      setResourceForm(c => ({ ...c, name: "", capacity: "" }));
      await refresh({ kind: "info", text: "리소스 추가 완료." });
    } catch (err) { setMsg({ kind: "error", text: err.message }); }
  }
  async function submitStaff(e) {
    e.preventDefault();
    try {
      await apiFetch("/api/owner/staff", { method: "POST", body: JSON.stringify({
        display_name: staffForm.display_name, role: staffForm.role || null,
      }), ...authed });
      setStaffForm({ display_name: "", role: "" });
      await refresh({ kind: "info", text: "직원 추가 완료." });
    } catch (err) { setMsg({ kind: "error", text: err.message }); }
  }

  if (!token) {
    const verified = verifiedEmail && verifiedEmail === normalizeEmail(email);
    const canSubmit = verified && (mode === "login" || (bizName.length >= 2 && ownerName));
    return (
      <div className="admin-login-wrap">
        <div className="admin-login-card">
          <div className="title">{mode === "login" ? "사장님 로그인" : "업장 등록"}</div>
          <div className="sub">BUSINESS OWNER</div>
          <div style={{ display: "flex", gap: 8, margin: "14px 0" }}>
            <button type="button" className={`admin-btn ${mode === "login" ? "" : "ghost"}`} onClick={() => { setMode("login"); setMsg(null); }}>로그인</button>
            <button type="button" className={`admin-btn ${mode === "register" ? "" : "ghost"}`} onClick={() => { setMode("register"); setMsg(null); }}>업장 등록</button>
          </div>
          {msg && <div className={`luxury-msg ${msg.kind}`}>{msg.text}</div>}
          <form onSubmit={submitAuth}>
            {mode === "register" && (
              <>
                <div className="admin-field">
                  <label>업장 이름</label>
                  <input value={bizName} onChange={e => setBizName(e.target.value)} placeholder="예: 아뜰리에 헤어" />
                </div>
                <div className="admin-field">
                  <label>업종</label>
                  <select value={bizType} onChange={e => setBizType(e.target.value)}>
                    {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </div>
                <div className="admin-field">
                  <label>사장님 이름</label>
                  <input value={ownerName} onChange={e => setOwnerName(e.target.value)} placeholder="홍길동" />
                </div>
              </>
            )}
            <div className="admin-field">
              <label>이메일</label>
              <input id="owner-email" type="email" value={email}
                onChange={e => {
                  setEmail(e.target.value);
                  if (verifiedEmail && verifiedEmail !== normalizeEmail(e.target.value)) { setVerifiedEmail(""); setVerToken(""); }
                }}
                placeholder="owner@example.com" />
            </div>
            <div className="admin-field">
              <label>인증번호</label>
              <div style={{ display: "flex", gap: 6 }}>
                <input id="owner-code" value={code} onChange={e => setCode(e.target.value)} placeholder="6자리 코드" style={{ flex: 1 }} />
                <button type="button" className="admin-btn small" id="owner-send-code" onClick={requestCode}>코드 보내기</button>
                <button type="button" className="admin-btn small" id="owner-verify-code" onClick={confirmCode}>확인</button>
              </div>
              <div className={`verify-badge ${verified ? "done" : "pending"}`} style={{ marginTop: 8, width: "fit-content" }}>
                {verified ? "인증 완료" : "인증 필요"}
              </div>
            </div>
            <button className="admin-btn" type="submit" disabled={!canSubmit} style={{ width: "100%", marginTop: 16 }}>
              {mode === "login" ? "로그인" : "업장 등록하기"}
            </button>
          </form>
          <a href="/" style={{ display: "block", marginTop: 16, fontFamily: "'Cormorant SC', serif", fontSize: 11, letterSpacing: "0.2em", color: "var(--sepia-mid)" }}>← 홈으로</a>
        </div>
      </div>
    );
  }

  const b = dash?.business;
  return (
    <div className="admin-shell">
      <nav className="admin-nav">
        <span className="admin-brand">
          {b ? `${b.name} — ${TYPE_LABEL[b.business_type] || b.business_type}` : "Smart Booking — Owner"}
        </span>
        <div className="admin-nav-right">
          <button className="admin-btn ghost" onClick={() => window.location.href = "/"}>홈으로</button>
          <button className="admin-btn ghost" onClick={logout}>로그아웃</button>
        </div>
      </nav>
      <div className="admin-main">
        {msg && <div className={`luxury-msg ${msg.kind}`} style={{ marginBottom: 24 }}>{msg.text}</div>}
        {loading && !dash && (
          <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 18 }}>불러오는 중...</div>
        )}
        {b && (
          <>
            <div className="admin-stats">
              {[
                ["Appointments", b.appointments.length],
                ["Active Waitlists", b.waitlists.filter(w => ["active", "offered"].includes(w.status)).length],
                ["No-shows", b.appointments.filter(a => a.status === "no_show").length],
                ["Services", b.services.length],
              ].map(([l, v]) => (
                <div key={l} className="admin-stat"><div className="admin-stat-val">{v}</div><div className="admin-stat-lbl">{l}</div></div>
              ))}
            </div>

            <div className="admin-section">
              <div className="admin-section-title">업장 설정</div>
              <div className="admin-grid-3">
                <form className="admin-card" onSubmit={submitService}>
                  <h4>서비스 추가</h4>
                  <div className="admin-field"><label>이름</label><input value={serviceForm.name} onChange={e => setServiceForm(c => ({ ...c, name: e.target.value }))} placeholder="예: Men's Cut" /></div>
                  <div className="admin-field"><label>소요 시간 (분)</label><input type="number" min="5" value={serviceForm.duration_minutes} onChange={e => setServiceForm(c => ({ ...c, duration_minutes: e.target.value }))} /></div>
                  <div className="admin-field"><label>버퍼 (분)</label><input type="number" min="0" value={serviceForm.buffer_minutes} onChange={e => setServiceForm(c => ({ ...c, buffer_minutes: e.target.value }))} /></div>
                  <div className="admin-field"><label>가격 (원, 선택)</label><input type="number" min="0" value={serviceForm.price_cents} onChange={e => setServiceForm(c => ({ ...c, price_cents: e.target.value }))} /></div>
                  <div className="admin-field"><label>예약 가능 시간대 (선택, 예: 런치 코스)</label>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <input type="time" value={serviceForm.available_from} onChange={e => setServiceForm(c => ({ ...c, available_from: e.target.value }))} />
                      <span>–</span>
                      <input type="time" value={serviceForm.available_until} onChange={e => setServiceForm(c => ({ ...c, available_until: e.target.value }))} />
                    </div>
                  </div>
                  <button className="admin-btn" type="submit">추가</button>
                </form>
                <form className="admin-card" onSubmit={submitResource}>
                  <h4>리소스 추가</h4>
                  <div className="admin-field"><label>이름</label><input value={resourceForm.name} onChange={e => setResourceForm(c => ({ ...c, name: e.target.value }))} placeholder="예: Chair 1" /></div>
                  <div className="admin-field"><label>종류</label>
                    <select value={resourceForm.resource_type} onChange={e => setResourceForm(c => ({ ...c, resource_type: e.target.value }))}>
                      {["table", "chair", "room", "station", "staff_member", "equipment", "other"].map(t => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>
                  <div className="admin-field"><label>수용 인원 (레스토랑용)</label><input type="number" min="1" value={resourceForm.capacity} onChange={e => setResourceForm(c => ({ ...c, capacity: e.target.value }))} /></div>
                  <button className="admin-btn" type="submit">추가</button>
                </form>
                <form className="admin-card" onSubmit={submitStaff}>
                  <h4>직원 추가</h4>
                  <div className="admin-field"><label>이름</label><input value={staffForm.display_name} onChange={e => setStaffForm(c => ({ ...c, display_name: e.target.value }))} /></div>
                  <div className="admin-field"><label>역할</label><input value={staffForm.role} onChange={e => setStaffForm(c => ({ ...c, role: e.target.value }))} placeholder="예: designer" /></div>
                  <button className="admin-btn" type="submit">추가</button>
                </form>
              </div>
            </div>

            <div className="admin-section">
              <div className="admin-section-title">영업시간</div>
              <div className="admin-card">
                {defaultsActive && (
                  <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-mid)", fontSize: 15, marginBottom: 12 }}>
                    현재 업종 기본 영업시간 사용 중{defaultHours.length ? ` (${defaultHours.map(h => `${h.open_time}–${h.close_time}`).join(", ")})` : ""}.
                    아래에서 요일별 영업시간을 직접 설정할 수 있습니다. 설정하지 않은 요일은 휴무일이 됩니다.
                  </div>
                )}
                {hoursRows.map((row, i) => (
                  <div key={i} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
                    <select value={row.weekday}
                      onChange={e => setHoursRows(rows => rows.map((r, j) => j === i ? { ...r, weekday: Number(e.target.value) } : r))}>
                      {["월", "화", "수", "목", "금", "토", "일"].map((d, wd) => <option key={wd} value={wd}>{d}</option>)}
                    </select>
                    <input type="time" value={row.open_time}
                      onChange={e => setHoursRows(rows => rows.map((r, j) => j === i ? { ...r, open_time: e.target.value } : r))} />
                    <span style={{ color: "var(--sepia-mid)" }}>–</span>
                    <input type="time" value={row.close_time}
                      onChange={e => setHoursRows(rows => rows.map((r, j) => j === i ? { ...r, close_time: e.target.value } : r))} />
                    <button className="admin-btn small danger" type="button"
                      onClick={() => setHoursRows(rows => rows.filter((_, j) => j !== i))}>삭제</button>
                  </div>
                ))}
                <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                  <button className="admin-btn ghost" type="button"
                    onClick={() => setHoursRows(rows => [...rows, { weekday: 0, open_time: "10:00", close_time: "20:00" }])}>+ 시간 추가</button>
                  <button className="admin-btn" type="button" onClick={saveHours} disabled={!hoursRows.length}>저장</button>
                </div>
              </div>
            </div>

            <BusinessOpsSection b={b}
              onApptStatus={apptStatus} onWlDispatch={wlDispatch} onWlDelete={wlDelete} />

            <div className="admin-section">
              <div className="admin-section-title">고객 이력</div>
              {customers.length ? (
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead><tr><th>고객</th><th>연락처</th><th>총 예약</th><th>방문 완료</th><th>노쇼</th><th>취소</th><th>최근 방문</th></tr></thead>
                    <tbody>
                      {customers.map(c => (
                        <tr key={c.id}>
                          <td><strong>{c.name}</strong></td>
                          <td className="muted">{c.email || "-"}<div>{c.phone_number || ""}</div></td>
                          <td>{c.total_appointments}</td>
                          <td>{c.completed}</td>
                          <td style={c.no_shows > 0 ? { color: "#a33", fontWeight: 600 } : undefined}>{c.no_shows}</td>
                          <td>{c.cancelled}</td>
                          <td>{c.last_visit ? fmtDT(c.last_visit) : "-"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 16, padding: "12px 0" }}>아직 고객이 없습니다.</div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ── ADMIN PAGE ──────────────────────────────────────────────
function AdminPage() {
  const [token, setToken] = useState(() => window.localStorage.getItem(ADMIN_KEY) || "");
  const [inputToken, setInputToken] = useState("");
  const [tab, setTab] = useState("v2"); // v2 | v1
  const [dashboard, setDashboard] = useState(null);
  const [message, setMessage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [restaurantForm, setRestaurantForm] = useState({ name: "", description: "", contact_email: "" });
  const [tableForm, setTableForm] = useState({ restaurant_id: "", name: "", capacity: "2", combinable_group: "" });
  const [slotForm, setSlotForm] = useState({ restaurant_id: "", day: "", time: "18:00" });
  const [openSlotForm, setOpenSlotForm] = useState({ slot_id: "", party_size_cap: "2" });

  useEffect(() => {
    if (!token || tab !== "v1") return;
    let active = true;
    setLoading(true);
    apiFetch("/api/admin/dashboard", {}, token)
      .then(data => {
        if (!active) return;
        setDashboard(data);
        setMessage(null);
        setTableForm(c => ({ ...c, restaurant_id: c.restaurant_id || String(data.restaurants[0]?.id || "") }));
        setSlotForm(c => ({ ...c, restaurant_id: c.restaurant_id || String(data.restaurants[0]?.id || "") }));
        setOpenSlotForm(c => ({ ...c, slot_id: c.slot_id || String(data.slots[0]?.slot_id || "") }));
      })
      .catch(e => {
        if (!active) return;
        setMessage({ kind: "error", text: e.message });
        if (e.message === "Invalid admin token") { window.localStorage.removeItem(ADMIN_KEY); setToken(""); setDashboard(null); }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token, tab]);

  async function refresh(msg) {
    if (!token) return;
    setLoading(true);
    try {
      const data = await apiFetch("/api/admin/dashboard", {}, token);
      setDashboard(data);
      if (msg) setMessage(msg);
    } catch (e) { setMessage({ kind: "error", text: e.message }); }
    finally { setLoading(false); }
  }

  async function login(e) {
    e.preventDefault(); setMessage(null);
    try {
      await apiFetch("/api/admin/session", { method: "POST", body: JSON.stringify({ token: inputToken }) });
      window.localStorage.setItem(ADMIN_KEY, inputToken);
      setToken(inputToken);
    } catch (err) { setMessage({ kind: "error", text: err.message }); }
  }

  function logout() { window.localStorage.removeItem(ADMIN_KEY); setToken(""); setInputToken(""); setDashboard(null); setMessage(null); }

  async function submitRestaurant(e) {
    e.preventDefault();
    try { await apiFetch("/api/admin/restaurants", { method: "POST", body: JSON.stringify(restaurantForm) }, token); setRestaurantForm({ name: "", description: "", contact_email: "" }); await refresh({ kind: "info", text: "식당 추가 완료." }); }
    catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function submitTable(e) {
    e.preventDefault();
    try { await apiFetch(`/api/admin/restaurants/${tableForm.restaurant_id}/tables`, { method: "POST", body: JSON.stringify({ name: tableForm.name, capacity: Number(tableForm.capacity), combinable_group: tableForm.combinable_group || null }) }, token); setTableForm(c => ({ ...c, name: "", capacity: "2", combinable_group: "" })); await refresh({ kind: "info", text: "테이블 추가 완료." }); }
    catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function submitSlot(e) {
    e.preventDefault();
    try { await apiFetch(`/api/admin/restaurants/${slotForm.restaurant_id}/slots`, { method: "POST", body: JSON.stringify({ day: slotForm.day, time: `${slotForm.time}:00`, is_open: true }) }, token); await refresh({ kind: "info", text: "슬롯 생성 완료." }); }
    catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function submitOpenSlot(e) {
    e.preventDefault();
    try { await apiFetch("/api/admin/open-slots", { method: "POST", body: JSON.stringify({ slot_id: Number(openSlotForm.slot_id), party_size_cap: Number(openSlotForm.party_size_cap) }) }, token); await refresh({ kind: "info", text: "오픈 슬롯 생성 완료." }); }
    catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function dispatchOpenSlot(id) {
    try { await apiFetch(`/api/admin/open-slots/${id}/dispatch`, { method: "POST" }, token); await refresh({ kind: "info", text: "오퍼 발송 완료." }); }
    catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function cancelReservation(id) {
    try { await apiFetch(`/api/admin/reservations/${id}/cancel`, { method: "POST" }, token); await refresh({ kind: "info", text: "예약 취소 및 대기열 재평가 완료." }); }
    catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function deleteReservation(id) {
    if (!confirm(`예약 #${id}을(를) 완전히 삭제하시겠습니까?`)) return;
    try { await apiFetch(`/api/admin/reservations/${id}`, { method: "DELETE" }, token); await refresh({ kind: "info", text: "예약 삭제 완료." }); }
    catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function deleteAllReservations() {
    if (!confirm("모든 v1 예약 및 대기 요청을 완전히 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.")) return;
    try { const r = await apiFetch("/api/admin/reservations", { method: "DELETE" }, token); await refresh({ kind: "info", text: `예약 ${r.deleted}건 및 대기 요청 전체 삭제 완료.` }); }
    catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function deleteWaitlist(id) {
    if (!confirm(`대기 요청 #${id}을(를) 삭제하시겠습니까?`)) return;
    try { await apiFetch(`/api/admin/waitlist/${id}`, { method: "DELETE" }, token); await refresh({ kind: "info", text: "대기 요청 삭제 완료." }); }
    catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function deleteRestaurant(id, name) {
    if (!confirm(`"${name}" 식당과 모든 관련 데이터를 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.`)) return;
    try { await apiFetch(`/api/admin/restaurants/${id}`, { method: "DELETE" }, token); await refresh({ kind: "info", text: `${name} 삭제 완료.` }); }
    catch (err) { setMessage({ kind: "error", text: err.message }); }
  }
  async function runEngine() {
    try { const r = await apiFetch("/api/admin/engine/run", { method: "POST" }, token); setMessage({ kind: "info", text: `만료 검사 완료: claim ${r.expired_claims}건, payment ${r.expired_payments}건, v2 claim ${r.expired_v2_claims}건` }); if (tab === "v1") await refresh(); }
    catch (err) { setMessage({ kind: "error", text: err.message }); }
  }

  if (!token) return (
    <div className="admin-login-wrap">
      <div className="admin-login-card">
        <div className="title">관리자 로그인</div>
        <div className="sub">ADMIN ACCESS</div>
        {message && <div className={`luxury-msg ${message.kind}`}>{message.text}</div>}
        <form onSubmit={login}>
          <div className="admin-field">
            <label>Admin Token</label>
            <input type="password" value={inputToken} onChange={e => setInputToken(e.target.value)} placeholder="관리자 토큰 입력" />
          </div>
          <button className="admin-btn" type="submit" style={{ width: "100%", marginTop: 16 }}>로그인</button>
        </form>
      </div>
    </div>
  );

  return (
    <div className="admin-shell">
      <nav className="admin-nav">
        <span className="admin-brand">Smart Booking — Admin</span>
        <div className="admin-nav-right">
          <button className={`admin-btn ${tab === "v2" ? "" : "ghost"}`} onClick={() => { setTab("v2"); setMessage(null); }}>비즈니스 (v2)</button>
          <button className={`admin-btn ${tab === "v1" ? "" : "ghost"}`} onClick={() => { setTab("v1"); setMessage(null); }}>레스토랑 (v1)</button>
          <button className="admin-btn ghost" onClick={() => window.location.href = "/"}>홈으로</button>
          <button className="admin-btn" onClick={runEngine}>만료 검사 실행</button>
          {tab === "v1" && <button className="admin-btn danger" onClick={deleteAllReservations}>전체 삭제</button>}
          <button className="admin-btn ghost" onClick={logout}>로그아웃</button>
        </div>
      </nav>
      <div className="admin-main">
        {tab === "v2" && (
          <>
            {message && <div className={`luxury-msg ${message.kind}`} style={{ marginBottom: 24 }}>{message.text}</div>}
            <AdminV2Panel token={token} />
          </>
        )}

        {tab === "v1" && (
          <>
            {message && <div className={`luxury-msg ${message.kind}`} style={{ marginBottom: 24 }}>{message.text}</div>}
            {loading && !dashboard && (
              <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 18 }}>불러오는 중...</div>
            )}

            {dashboard && (
              <>
                <div className="admin-stats">
                  {[["Restaurants", dashboard.restaurants.length], ["Slots", dashboard.slots.length], ["Waitlists", dashboard.waitlists.length], ["Logs", dashboard.logs.length]].map(([l, v]) => (
                    <div key={l} className="admin-stat"><div className="admin-stat-val">{v}</div><div className="admin-stat-lbl">{l}</div></div>
                  ))}
                </div>

                <div className="admin-section">
                  <div className="admin-section-title">식당 관리</div>
                  <div className="admin-table-wrap" style={{ marginBottom: 24 }}>
                    <table className="admin-table">
                      <thead><tr><th>ID</th><th>이름</th><th>설명</th><th>이메일</th><th></th></tr></thead>
                      <tbody>
                        {dashboard.restaurants.map(r => (
                          <tr key={r.id}>
                            <td>#{r.id}</td>
                            <td><strong>{r.name}</strong></td>
                            <td className="muted">{r.description || "-"}</td>
                            <td className="muted">{r.contact_email || "-"}</td>
                            <td><button className="admin-btn small danger" onClick={() => deleteRestaurant(r.id, r.name)}>삭제</button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="admin-section">
                  <div className="admin-section-title">생성</div>
                  <div className="admin-grid-3">
                    <form className="admin-card" onSubmit={submitRestaurant}>
                      <h4>식당 추가</h4>
                      {[["이름","name","text",restaurantForm.name,v=>setRestaurantForm(c=>({...c,name:v}))],["설명","description","text",restaurantForm.description,v=>setRestaurantForm(c=>({...c,description:v}))],["연락 이메일","contact_email","email",restaurantForm.contact_email,v=>setRestaurantForm(c=>({...c,contact_email:v}))]].map(([label,,type,val,set])=>(
                        <div key={label} className="admin-field"><label>{label}</label><input type={type} value={val} onChange={e=>set(e.target.value)} /></div>
                      ))}
                      <button className="admin-btn" type="submit">생성</button>
                    </form>
                    <form className="admin-card" onSubmit={submitTable}>
                      <h4>테이블 추가</h4>
                      <div className="admin-field"><label>식당</label>
                        <select value={tableForm.restaurant_id} onChange={e=>setTableForm(c=>({...c,restaurant_id:e.target.value}))}>
                          {dashboard.restaurants.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}
                        </select>
                      </div>
                      {[["이름","name","text",tableForm.name,v=>setTableForm(c=>({...c,name:v}))],["좌석 수","capacity","number",tableForm.capacity,v=>setTableForm(c=>({...c,capacity:v}))],["조합 그룹","combinable_group","text",tableForm.combinable_group,v=>setTableForm(c=>({...c,combinable_group:v}))]].map(([label,,type,val,set])=>(
                        <div key={label} className="admin-field"><label>{label}</label><input type={type} value={val} onChange={e=>set(e.target.value)} placeholder={label==="조합 그룹"?"예: hall":""} /></div>
                      ))}
                      <button className="admin-btn" type="submit">추가</button>
                    </form>
                    <form className="admin-card" onSubmit={submitSlot}>
                      <h4>슬롯 추가</h4>
                      <div className="admin-field"><label>식당</label>
                        <select value={slotForm.restaurant_id} onChange={e=>setSlotForm(c=>({...c,restaurant_id:e.target.value}))}>
                          {dashboard.restaurants.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}
                        </select>
                      </div>
                      <div className="admin-field"><label>날짜</label><input type="date" value={slotForm.day} onChange={e=>setSlotForm(c=>({...c,day:e.target.value}))} /></div>
                      <div className="admin-field"><label>시간</label><input type="time" value={slotForm.time} onChange={e=>setSlotForm(c=>({...c,time:e.target.value}))} /></div>
                      <button className="admin-btn" type="submit">슬롯 생성</button>
                    </form>
                  </div>
                </div>

                <div className="admin-section">
                  <div className="admin-grid-2">
                    <div>
                      <div className="admin-section-title">오픈 슬롯</div>
                      <form className="admin-card" onSubmit={submitOpenSlot}>
                        <div className="admin-field"><label>슬롯</label>
                          <select value={openSlotForm.slot_id} onChange={e=>setOpenSlotForm(c=>({...c,slot_id:e.target.value}))}>
                            {dashboard.slots.map(s=><option key={s.slot_id} value={s.slot_id}>{s.restaurant_name} / {s.day} {s.time}</option>)}
                          </select>
                        </div>
                        <div className="admin-field"><label>허용 인원</label><input type="number" min="1" max="20" value={openSlotForm.party_size_cap} onChange={e=>setOpenSlotForm(c=>({...c,party_size_cap:e.target.value}))} /></div>
                        <button className="admin-btn" type="submit">오픈 슬롯 생성</button>
                      </form>
                    </div>
                    <div>
                      <div className="admin-section-title">대기 요청</div>
                      {dashboard.waitlists.length ? (
                        <div className="admin-table-wrap">
                          <table className="admin-table">
                            <thead><tr><th>ID</th><th>손님</th><th>요청</th><th>상태</th><th></th></tr></thead>
                            <tbody>
                              {dashboard.waitlists.map(w=>(
                                <tr key={w.id}>
                                  <td>#{w.id}</td>
                                  <td><strong>{w.guest_name}</strong><div className="muted">{w.guest_email}</div></td>
                                  <td>{w.restaurant_name}<br />{w.day} {w.time_start}–{w.time_end} / {w.party_size}명</td>
                                  <td><StatusBadge status={w.status} /></td>
                                  <td><button className="admin-btn small danger" onClick={() => deleteWaitlist(w.id)}>삭제</button></td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 16, padding: "20px 0" }}>대기 요청이 없습니다.</div>}
                    </div>
                  </div>
                </div>

                <div className="admin-section">
                  <div className="admin-section-title">슬롯별 예약 현황</div>
                  {dashboard.slots.map(slot => (
                    <div key={slot.slot_id} className="admin-slot-card">
                      <div className="admin-slot-head">
                        <div>
                          <div className="eyebrow">{slot.restaurant_name}</div>
                          <h4>{slot.day} {slot.time}</h4>
                        </div>
                        <div className="admin-slot-head-right">
                          <StatusBadge status={slot.is_open ? "open" : "closed"} />
                          {slot.open_slot && (
                            <>
                              <span style={{ fontFamily: "'Cormorant SC', serif", fontSize: 9, letterSpacing: "0.15em", color: "var(--sepia-mid)", padding: "3px 8px", border: "1px solid rgba(0,0,0,0.15)" }}>{slot.open_slot.party_size_cap}명 오픈</span>
                              <button className="admin-btn small" onClick={() => dispatchOpenSlot(slot.open_slot.id)}>대기열 발송</button>
                            </>
                          )}
                        </div>
                      </div>
                      {slot.reservations.length ? (
                        <div className="admin-table-wrap">
                          <table className="admin-table">
                            <thead><tr><th>ID</th><th>손님</th><th>인원</th><th>테이블</th><th>결제</th><th>상태</th><th></th></tr></thead>
                            <tbody>
                              {slot.reservations.map(r => (
                                <tr key={r.id}>
                                  <td>#{r.id}</td>
                                  <td><strong>{r.guest_name}</strong><div className="muted">{r.guest_email}</div><div className="muted">{r.phone_number || "-"}</div></td>
                                  <td>{r.party_size}명</td>
                                  <td>{r.tables.join(", ") || "-"}</td>
                                  <td><StatusBadge status={r.payment_status || "none"} /></td>
                                  <td><StatusBadge status={r.status} /></td>
                                  <td style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                    <button className="admin-btn small danger" onClick={() => cancelReservation(r.id)}>취소</button>
                                    <button className="admin-btn small danger" onClick={() => deleteReservation(r.id)}>삭제</button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : <div style={{ padding: "16px 20px", fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 15 }}>예약 없음</div>}
                    </div>
                  ))}
                </div>

                <div className="admin-section">
                  <div className="admin-section-title">알림 발송 로그</div>
                  {dashboard.logs.length ? (
                    <div className="admin-table-wrap">
                      <table className="admin-table">
                        <thead><tr><th>ID</th><th>Waitlist</th><th>Claim</th><th>채널</th><th>결과</th><th>시간</th></tr></thead>
                        <tbody>
                          {dashboard.logs.map(log => (
                            <tr key={log.id}>
                              <td>#{log.id}</td>
                              <td>{log.waitlist_id}</td>
                              <td>{log.claim_id || "-"}</td>
                              <td>{log.channel}</td>
                              <td><StatusBadge status={log.result} /><div className="muted">{log.detail}</div></td>
                              <td>{log.sent_at.replace("T", " ").slice(0, 16)} UTC</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : <div style={{ fontFamily: "'Cormorant Garamond', serif", color: "var(--sepia-light)", fontSize: 16, padding: "12px 0" }}>로그 없음</div>}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ── ROUTER ──────────────────────────────────────────────────
export default function App() {
  const route = getRoute();
  if (route.name === "admin") return <AdminPage />;
  if (route.name === "owner") return <OwnerPage />;
  if (route.name === "claim") return <ClaimPage token={route.token} />;
  if (route.name === "pay") return <PaymentPage token={route.token} />;
  return <GuestPage />;
}

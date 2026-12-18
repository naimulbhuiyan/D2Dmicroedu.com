'use strict';
/* microedu.com — frontend logic. Same API contract as before; new design,
   photo / group / anonymous registration, hourly / bidding / free pricing. */
const $ = id => document.getElementById(id);
/* Multi-page guards: each page carries only its own sections, so every
   binding/write goes through these helpers and quietly skips missing elements. */
const on = (id, ev, fn) => { const el = $(id); if (el) el[ev] = fn; };
const setText = (id, v) => { const el = $(id); if (el) el.textContent = v; };
const setHtml = (id, v) => { const el = $(id); if (el) el.innerHTML = v; };
const hideEl = (id, hide = true) => { const el = $(id); if (el) el.classList.toggle('hidden', hide); };
let token = localStorage.getItem('microedu_token') || localStorage.getItem('d2d_token') || '';
let me = null, myRanking = 0, photoDataUrl = '';
const teacherPricing = {};
const PLANS = ['Basic', 'Plus', 'Teacher Plus'];
let myTimeBalance = 0;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = n => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';

async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, ...opts });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { const err = new Error(d.error || 'Request failed'); err.data = d; err.status = r.status; throw err; }
  return d;
}
function msg(el, text, ok = true) { el.textContent = text; el.className = 'msg ' + (ok ? 'ok' : 'err'); }
function saveToken(t) { token = t; localStorage.setItem('microedu_token', t); localStorage.setItem('microedu_login_at', String(Date.now())); localStorage.removeItem('d2d_token'); }
/* Auto sign-out: a login lasts at most 12 hours (the server enforces the
   same limit; this clears the screen the moment the time is up). */
const SESSION_MS = 12 * 3600 * 1000;
function checkSessionExpiry() {
  if (!token) return;
  const at = Number(localStorage.getItem('microedu_login_at') || 0);
  if (!at) { localStorage.setItem('microedu_login_at', String(Date.now())); return; }
  if (Date.now() - at > SESSION_MS) {
    token = '';
    localStorage.removeItem('microedu_token'); localStorage.removeItem('d2d_token'); localStorage.removeItem('microedu_login_at');
    sessionStorage.setItem('microedu_expired', '1');
    location.reload();
  }
}
setInterval(checkSessionExpiry, 60000);
checkSessionExpiry();
if (sessionStorage.getItem('microedu_expired')) { sessionStorage.removeItem('microedu_expired'); setTimeout(() => alert('For safety, you were signed out after 12 hours. Please sign in again.'), 300); }
function fillPlans() { const s = $('subPlan'); if (s) s.innerHTML = PLANS.map(p => `<option>${p}</option>`).join(''); }
fillPlans();
const fmtMins = m => { m = Math.round(Number(m) || 0); const h = Math.floor(m / 60), r = m % 60; return h ? `${h}h ${r}m` : `${r}m`; };

/* Bilingual text for strings rendered by JavaScript (1.1–2.2): pick the
   visitor's language. Bangla is the default when no choice is stored
   (Decision B) — stored 'en' is the only thing that switches to English. */
function curLang() { return localStorage.getItem('microedu_lang') === 'en' ? 'en' : 'bn'; }
const L = o => (o && (o[curLang()] || o.en)) || '';
/* Return to the page the visitor came from after signing in or
   registering (Section 7): stored as a full path, e.g. /help?level=... */
function setReturnTo(path) { try { sessionStorage.setItem('microedu_return_to', path); } catch (e) { /* ignore */ } }
function takeReturnTo() {
  try { const to = sessionStorage.getItem('microedu_return_to'); if (to) { sessionStorage.removeItem('microedu_return_to'); return to; } } catch (e) { /* ignore */ }
  return null;
}
/* Copy a value (bKash number / exact amount) to the clipboard, with a
   short "Copied ✓" on the button itself (1.4). */
async function copyText(txt, btn) {
  let ok = false;
  try { await navigator.clipboard.writeText(txt); ok = true; }
  catch (e) {
    try { const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select(); ok = document.execCommand('copy'); ta.remove(); } catch (e2) { /* ignore */ }
  }
  if (btn) {
    const old = btn.textContent;
    btn.textContent = ok ? '✓ ' + L({ en: 'Copied', bn: 'কপি হয়েছে' }) : L({ en: 'Copy failed — long-press to copy', bn: 'কপি হয়নি — চেপে ধরে কপি করুন' });
    setTimeout(() => { btn.textContent = old; }, 1600);
  }
  return ok;
}
window.copyText = copyText;
/* Subject chips on I Need Help (1.3): one tap fills the subject with
   its English name, because matching runs against English CVs. */
window.setSubject = v => { const s = $('qSubject'); if (s) { s.value = v; saveHelpDraft(); } };
function qSubjectVal() {
  const s = $('qSubject'); if (!s) return '';
  if (s.value === 'Other') return ($('qSubjectOther') && $('qSubjectOther').value.trim()) || 'Other';
  return s.value;
}
window.setLevel = v => { const el = $('qLevel'); if (el) el.value = v; };
/* Fill the bKash sender number from the signed-in member's profile
   (1.4) — only into boxes the member has not typed in yet. */
function prefillSenderInputs() {
  if (!me) return;
  const v = me.mobile || me.phone || '';
  if (!v) return;
  document.querySelectorAll('[data-sender-input]').forEach(el => { if (!el.value) el.value = v; });
}

/* ---------- how a member appears: name / group name / anonymous ----------
   Photos are not used on microedu (removed by decision, 22 Nov 2026) —
   everyone is shown by name with an initials avatar, or anonymously. */
function photoMode() { const r = document.querySelector('input[name="photoMode"]:checked'); return r ? r.value : 'personal'; }
document.querySelectorAll('input[name="photoMode"]').forEach(r => r.onchange = () => {
  const gw = $('groupNameWrap'); if (gw) gw.classList.toggle('hidden', photoMode() !== 'group');
});

/* ---------- pricing choice (teacher profile form) ---------- */
on('tPricing', 'onchange', () => {
  const v = $('tPricing').value;
  $('tRateLabel').textContent = v === 'bidding' ? 'Starting bid (BDT)' : 'Rate (BDT / hour)';
  $('tRate').disabled = v === 'free';
  if (v === 'free') $('tRate').value = 0; else if (!$('tRate').value || Number($('tRate').value) === 0) $('tRate').value = 500;
});
function priceText(cv) {
  if (!cv) return 'BDT 500/hr';
  const t = cv.pricing_type || 'hourly';
  if (t === 'free') return 'Free service';
  if (t === 'bidding') return 'Bidding · from BDT ' + (cv.rate_bdt_per_hour || 500);
  return 'BDT ' + (cv.rate_bdt_per_hour || 500) + '/hr';
}
function priceChip(cv) {
  const t = (cv && cv.pricing_type) || 'hourly';
  return `<span class="chip price-${t}">${esc(priceText(cv))}</span>`;
}
function displayName(p) {
  if (p.anonymous || p.photo_mode === 'anonymous') return 'Anonymous member';
  if (p.photo_mode === 'group' && p.group_name) return p.group_name;
  return p.name;
}
function avatarHtml(p, big = false) {
  if (!p.anonymous && p.photo_mode !== 'anonymous' && p.photo_data)
    return `<span class="avatar${big ? ' big' : ''}"><img src="${p.photo_data}" alt=""></span>`;
  if (p.anonymous || p.photo_mode === 'anonymous')
    return `<span class="avatar${big ? ' big' : ''}">🕶️</span>`;
  return `<span class="avatar${big ? ' big' : ''}">${esc(initials(p.name))}</span>`;
}

/* ---------- registration (step 1: basic — learn right away) ---------- */
on('regForm', 'onsubmit', async e => {
  e.preventDefault();
  if ($('rPass').value !== $('rPass2').value) return msg($('regMsg'), 'Passwords do not match', false);
  const mode = photoMode();
  try {
    const d = await api('/api/register', { method: 'POST', body: JSON.stringify({
      name: $('rName').value, email: $('rEmail').value, password: $('rPass').value,
      phone: $('rPhone').value, mobile: $('rMobile').value,
      picture: '',
      photo_mode: mode, group_name: $('rGroupName').value,
      photo_data: '',
    }) });
    saveToken(d.token); me = d.person; showProfile(d.person, d.cv);
    showRegSuccess(d.person);
    /* Came from another page to register? Go back there after a moment. */
    const to = takeReturnTo();
    if (to) setTimeout(() => { location.href = to; }, 2500);
    loadAll();
  } catch (err) { msg($('regMsg'), err.message, false); }
});
/* Smart welcome after registration: clear next steps, one tap each way. */
function showRegSuccess(p) {
  const el = $('regMsg');
  el.className = 'msg ok success-box';
  el.innerHTML = `🎉 <b>Welcome to microedu, ${esc(p.name)}!</b> Your account is ready and you are signed in.<br>` +
    `You can learn from any teacher right now — or teach and earn. What would you like to do?<br>` +
    `<span class="success-btns"><button type="button" class="btn btn-orange" onclick="goHelp()">🔍 I need help — find me a teacher</button>` +
    `<button type="button" class="btn btn-primary" onclick="goTeach()">👩‍🏫 Become a teacher — complete my profile</button></span>`;
  setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
}
window.goHelp = () => { location.href = 'help'; };
window.goTeach = () => {
  const c = $('teacherCard');
  if (!c) { location.href = 'dashboard#teacher'; return; }
  try { sessionStorage.setItem('microedu_become_teacher', '1'); } catch (e) { /* ignore */ }
  showTab('teacher');
  showTeacherForm(true);
  c.scrollIntoView({ behavior: 'smooth', block: 'start' });
  c.classList.add('flash');
  setTimeout(() => c.classList.remove('flash'), 2600);
};
/* Teacher profile card: a ready teacher sees a short summary with an
   Edit button — the long form opens only when needed. A member who is
   not a teacher yet sees the form directly ("Become a teacher"). */
function showTeacherForm(show) {
  const wrap = $('teacherFormWrap'), sum = $('teacherSummary');
  if (wrap) wrap.classList.toggle('hidden', !show);
  if (sum) sum.classList.toggle('hidden', show || !sum.innerHTML);
}
window.editTeacherProfile = () => {
  setDashView('teacher');
  showTeacherForm(true);
  const c = $('teacherCard');
  if (c) { c.scrollIntoView({ behavior: 'smooth', block: 'start' }); c.classList.add('flash'); setTimeout(() => c.classList.remove('flash'), 2600); }
};

/* ---------- teacher profile (step 2: complete profile to teach) ---------- */
on('teacherForm', 'onsubmit', async e => {
  e.preventDefault();
  const cv = {
    education: $('tEducation').value, university: $('tUniversity').value, profession: $('tProfession').value,
    position: $('tPosition').value, experience: $('tExperience').value, speciality: $('tSpeciality').value,
    subjects: $('tSubjects').value, level: $('tLevel').value, address: $('tAddress').value,
    available_time: $('tAvail').value,
    avail_days: [...document.querySelectorAll('#tAvailDays input:checked')].map(c => c.value),
    avail_start: ($('tAvailStart') || {}).value || '', avail_end: ($('tAvailEnd') || {}).value || '',
    rate_bdt_per_hour: $('tRate').value,
    pricing_type: $('tPricing').value, expertise_time: $('tExpTime').value,
    accepts_time_exchange: $('tTimeEx').checked,
    cv_file_name: $('tFile').files[0] ? $('tFile').files[0].name : '',
  };
  try {
    const d = await api('/api/teacher-profile', { method: 'POST', body: JSON.stringify({ cv }) });
    showProfile(d.person, d.cv);
    clearTeacherDraft();
    msg($('teacherMsg'), 'Teacher profile saved — you are now in the teacher list.');
    loadAll();
  } catch (err) { msg($('teacherMsg'), err.message, false); }
});
function prefillTeacherForm(cv) {
  if (!cv) return;
  const set = (id, v) => { const el = $(id); if (el && v) el.value = v; };
  set('tEducation', cv.education); set('tUniversity', cv.university); set('tProfession', cv.profession);
  set('tPosition', cv.position); set('tExperience', cv.experience); set('tSpeciality', cv.speciality);
  set('tSubjects', cv.subjects); set('tLevel', cv.level); set('tAddress', cv.address);
  set('tAvail', cv.available_time); set('tExpTime', cv.expertise_time);
  const days = String(cv.avail_days || '').split(',').map(s => s.trim()).filter(Boolean);
  document.querySelectorAll('#tAvailDays input').forEach(c => { c.checked = days.includes(c.value); });
  if (cv.avail_start && $('tAvailStart')) $('tAvailStart').value = cv.avail_start;
  if (cv.avail_end && $('tAvailEnd')) $('tAvailEnd').value = cv.avail_end;
  if (cv.pricing_type && $('tPricing')) { $('tPricing').value = cv.pricing_type; document.querySelectorAll('input[name=tPricingRadio]').forEach(r => { r.checked = r.value === cv.pricing_type; }); }
  document.querySelectorAll('input[name=tTimeExRadio]').forEach(r => { r.checked = (r.value === 'yes') === !!Number(cv.accepts_time_exchange || 0); });
  if (cv.rate_bdt_per_hour && $('tRate')) $('tRate').value = cv.rate_bdt_per_hour;
  if ($('tTimeEx')) $('tTimeEx').checked = !!Number(cv.accepts_time_exchange || 0);
}

/* ---------- sign in / profile ---------- */
on('signForm', 'onsubmit', async e => {
  e.preventDefault();
  try {
    const d = await api('/api/signin', { method: 'POST', body: JSON.stringify({ email: $('sEmail').value, password: $('sPass').value }) });
    saveToken(d.token); me = d.person; showProfile(d.person, d.cv);
    msg($('signMsg'), 'Welcome, ' + d.person.name);
    /* Came from another page without signing in? Go back there. */
    const to = takeReturnTo();
    if (to) { setTimeout(() => { location.href = to; }, 500); return; }
    /* Came from "I Need Help" without signing in? Continue to the form. */
    if (sessionStorage.getItem('microedu_after_login') === 'help') {
      sessionStorage.removeItem('microedu_after_login');
      setTimeout(() => { location.href = 'help'; }, 500);
      return;
    }
    loadAll();
  } catch (err) { msg($('signMsg'), err.message, false); }
});
/* ---------- forgot password (request goes to microedu admin) ---------- */
on('forgotToggle', 'onclick', () => { const f = $('forgotForm'); if (f) f.classList.toggle('hidden'); });
on('forgotForm', 'onsubmit', async e => {
  e.preventDefault();
  try {
    await api('/api/password/forgot', { method: 'POST', body: JSON.stringify({ email: $('fpEmail').value }) });
    msg($('forgotMsg'), 'Request sent. If this email is registered, microedu will reset your password and inform you on Gmail.');
  } catch (err) { msg($('forgotMsg'), err.message, false); }
});

/* ---------- microedu admin: password reset requests ---------- */
async function loadPwResets() {
  try {
    const d = await api('/api/password-resets');
    adminCounts.pw = d.resets.length; updateAdminSummary();
    setHtml('pwResetList', d.resets.length ? d.resets.map(r => `<div class="req-card"><p><b>#${r.person_id} ${esc(r.name)}</b> · ${esc(r.email)}<br><span class="muted">Asked: ${esc(String(r.created_at || ''))}</span></p><p style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-primary btn-sm" onclick="resetPw(${r.id})">Reset password to micro1234</button><button class="btn btn-ghost btn-sm" onclick="dismissPw(${r.id})">Dismiss</button></p></div>`).join('') : '<p class="muted">No password reset requests waiting.</p>');
  } catch (e) { /* not the admin */ }
}
window.resetPw = async id => { try { const d = await api('/api/password-resets/reset', { method: 'POST', body: JSON.stringify({ id }) }); alert('Password reset to micro1234 for ' + d.email + ' — please inform the member on Gmail.'); loadPwResets(); } catch (e) { alert(e.message); } };
window.dismissPw = async id => { try { await api('/api/password-resets/dismiss', { method: 'POST', body: JSON.stringify({ id }) }); loadPwResets(); } catch (e) { alert(e.message); } };

on('signOut', 'onclick', () => {
  me = null; myTimeBalance = 0;
  clearSession();
  hideEl('profileBox'); hideEl('teacherCard'); hideEl('adminCard'); hideEl('dashMain'); hideEl('flowCard');
  /* Nothing private stays on screen after sign-out: profile, requests,
     wallet, time bank and admin lists are all emptied, not just hidden. */
  ['profileContent', 'myRequests', 'teacherReqs', 'wEntries', 'tbEntries', 'extList', 'pwResetList', 'flowSteps', 'flowFor'].forEach(id => { const el = $(id); if (el) el.innerHTML = ''; });
  const bn = $('doNowBanner'); if (bn) { bn.classList.add('hidden'); bn.innerHTML = ''; }
  const ml = $('myRatingLine'); if (ml) ml.textContent = '';
  const wb = $('wBalance'); if (wb) wb.textContent = 'BDT 0';
  const tb = $('tbBalance'); if (tb) tb.textContent = '0 min';
  const sf = $('signForm'); if (sf) sf.classList.remove('hidden');
  msg($('signMsg'), 'Signed out');
});

/* ---------- edit my details & change password (dashboard) ---------- */
on('detailsForm', 'onsubmit', async e => {
  e.preventDefault();
  const payload = { name: $('dName').value, phone: $('dPhone').value, mobile: $('dMobile').value, photo_mode: $('dPhotoMode').value, group_name: $('dGroupName').value };
  try {
    const d = await api('/api/me/update', { method: 'POST', body: JSON.stringify(payload) });
    me = d.person;
    showProfile(d.person, d.cv);
    msg($('detailsMsg'), 'Your details are saved.');
    loadAll();
  } catch (err) { msg($('detailsMsg'), err.message, false); }
});
on('passForm', 'onsubmit', async e => {
  e.preventDefault();
  if ($('pNew').value !== $('pNew2').value) return msg($('passMsg'), 'The two new passwords do not match', false);
  try {
    await api('/api/me/password', { method: 'POST', body: JSON.stringify({ current_password: $('pCurrent').value, new_password: $('pNew').value }) });
    $('pCurrent').value = ''; $('pNew').value = ''; $('pNew2').value = '';
    msg($('passMsg'), 'Password changed. Use the new password next time you sign in.');
  } catch (err) { msg($('passMsg'), err.message, false); }
});
function prefillDetailsForm(p) {
  if (!p || !$('dName')) return;
  $('dName').value = p.name || '';
  $('dPhone').value = p.phone || '';
  $('dMobile').value = p.mobile || '';
  $('dPhotoMode').value = p.photo_mode || 'personal';
  $('dGroupName').value = p.group_name || '';
  const at = $('anonToggle'); if (at) at.checked = p.photo_mode === 'anonymous';
}
/* Anonymous mode toggle: one switch for the whole member — as a teacher
   AND as a student, their name, photo and phone stay hidden from other
   members; qualifications still show. microedu still sees the details. */
on('anonToggle', 'change', async e => {
  const on_ = e.target.checked;
  try {
    const d = await api('/api/me/update', { method: 'POST', body: JSON.stringify({ photo_mode: on_ ? 'anonymous' : 'personal' }) });
    me = d.person;
    prefillDetailsForm(d.person);
    msg($('anonMsg'), on_ ? 'Anonymous mode is ON — members now see you only as “Anonymous”.' : 'Anonymous mode is OFF — your name and photo are visible again.');
    loadAll();
  } catch (err) { e.target.checked = !on_; msg($('anonMsg'), err.message, false); }
});

/* ---------- microedu admin: extension approvals (site owner, member #1) ---------- */
async function loadExtensions() {
  try {
    const d = await api('/api/extensions');
    adminCounts.ext = d.extensions.length; updateAdminSummary();
    $('extList').innerHTML = d.extensions.length ? d.extensions.map(r => `<div class="req-card"><p><b>GID: ${esc(r.gid)}</b> · ${esc(r.subject)} — ${esc(r.topic)}<br>+${r.extension_minutes} min requested${r.class_start ? ' · Class: ' + esc(new Date(r.class_start).toLocaleString()) : ''}</p><button class="btn btn-primary btn-sm" onclick="approveExt('${r.gid}')">Approve +${r.extension_minutes} min</button></div>`).join('') : '<p class="muted">No extension requests waiting.</p>';
  } catch (e) { /* not the admin */ }
}
window.approveExt = async gid => { try { await api('/api/requests/extend/approve', { method: 'POST', body: JSON.stringify({ gid }) }); loadExtensions(); loadMine(); } catch (e) { alert(e.message); } };
/* ---------- profile picture: add / change / remove ----------
   The picture is shrunk in the browser to at most 256px before saving,
   so uploads stay small. Anonymous mode hides it everywhere. */
function wirePhoto(p) {
  const prev = $('photoPreview'); if (!prev) return;
  prev.innerHTML = avatarHtml(p, true);
  const rm = $('photoRemoveBtn'); if (rm) rm.classList.toggle('hidden', !p.photo_data);
  const file = $('photoFile'), pick = $('photoPickBtn');
  if (pick && !pick.dataset.wired) {
    pick.dataset.wired = '1';
    pick.onclick = () => file && file.click();
    file.onchange = async () => {
      const f = file.files && file.files[0]; if (!f) return;
      try {
        const dataUrl = await shrinkPhoto(f);
        const d = await api('/api/me/update', { method: 'POST', body: JSON.stringify({ photo_data: dataUrl }) });
        msg($('photoMsg'), L({ en: 'Picture saved ✓', bn: 'ছবি সংরক্ষিত হয়েছে ✓' }), true);
        showProfile(d.person, d.cv);
        const chipAv = document.querySelector('.user-chip .avatar'); if (chipAv) chipAv.outerHTML = avatarHtml(d.person);
      } catch (e) { msg($('photoMsg'), e.message, false); }
      file.value = '';
    };
    rm.onclick = async () => {
      try {
        const d = await api('/api/me/update', { method: 'POST', body: JSON.stringify({ photo_data: '' }) });
        msg($('photoMsg'), L({ en: 'Picture removed', bn: 'ছবি সরানো হয়েছে' }), true);
        showProfile(d.person, d.cv);
        const chipAv = document.querySelector('.user-chip .avatar'); if (chipAv) chipAv.outerHTML = avatarHtml(d.person);
      } catch (e) { msg($('photoMsg'), e.message, false); }
    };
  }
}
function shrinkPhoto(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = reject;
    r.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const scale = Math.min(1, 256 / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * scale));
        c.height = Math.max(1, Math.round(img.height * scale));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.src = r.result;
    };
    r.readAsDataURL(file);
  });
}

function showProfile(p, cv) {
  if (!p || !$('profileBox')) return;
  window.myCv = cv || null;
  hideEl('signCard');
  $('profileBox').classList.remove('hidden');
  /* Signed in: the sign-in form goes away and the full dashboard page
     (teacher profile, wallet, time bank, requests) opens. Logged out,
     none of it is shown at all. */
  hideEl('dashMain', false);
  const sf = $('signForm'); if (sf) sf.classList.add('hidden');
  prefillDetailsForm(p);
  wirePhoto(p);
  fillPlans();
  if (p.id === 1) { hideEl('adminCard', false); loadExtensions(); loadPwResets(); loadVerify(); loadSubscribers(); loadVideoAdmin(); }
  const isTeacher = !!(cv && Number(cv.teacher_ready || 0));
  const appear = p.photo_mode === 'anonymous' ? '🕶️ Anonymous (public lists hide your name & photo)'
    : p.photo_mode === 'group' ? '👥 Group' + (p.group_name ? ': ' + esc(p.group_name) : '')
    : '📷 Personal photo';
  const contact = [`<span>✉️ ${esc(p.email)}</span>`, p.phone ? `<span>📞 ${esc(p.phone)}</span>` : ''].filter(Boolean).join('');
  const detail = (label, value) => value ? `<div class="profile-detail"><span>${label}</span><strong>${value}</strong></div>` : '';
  const teacherDetails = isTeacher ? '<div class="profile-details">' +
    detail('Education', `${esc(cv.education)}${cv.university ? ' · ' + esc(cv.university) : ''}`) +
    detail('Profession', `${esc(cv.profession)}${cv.position ? ' · ' + esc(cv.position) : ''}`) +
    detail('Experience', esc(cv.experience)) +
    detail('Speciality', esc(cv.speciality)) +
    detail('Subjects', esc(cv.subjects)) +
    detail('Level', esc(cv.level)) +
    detail('Price', esc(priceText(cv)) + (Number(cv.accepts_time_exchange || 0) ? ' · Accepts time exchange' : '')) +
    detail('Address', esc(cv.address)) +
    detail('Available', esc(cv.available_time || '-')) +
    detail('Expertise-wise time', esc(cv.expertise_time || '')) +
    detail('CV file', esc(cv.cv_file_name || '')) +
    '</div>' : '';
  $('profileContent').innerHTML =
    `<div class="profile-summary">${avatarHtml(p, true)}<div class="profile-main">` +
      `<div class="profile-name-row"><h3>${esc(p.name)}</h3><span class="profile-badge">${isTeacher ? '👩‍🏫 Teacher' : 'Member'}</span></div>` +
      `<div class="profile-contact">${contact}</div>` +
      `<div class="profile-appear"><span>Profile display</span><b>${appear}</b></div>` +
    `</div></div>` +
    (isTeacher ? teacherDetails
      : `<div class="profile-next"><img src="/images/teacher.webp" alt=""><div class="profile-next-text"><b>Learn anything — or become a teacher</b><p>You can learn from any teacher with this account. To teach, complete your full profile; it takes only a few minutes.</p></div><button class="btn btn-primary" type="button" onclick="goTeach()">👩‍🏫 Become a teacher</button></div>`);
  prefillTeacherForm(cv);
  /* Ready teachers get a one-line summary + Edit; the long form opens
     only on Edit (or straight away for members becoming teachers). */
  const tSum = $('teacherSummary');
  if (tSum) {
    if (isTeacher) {
      tSum.innerHTML = `<p>👩‍🏫 <b>${L({ en: 'You are in the teacher list.', bn: 'আপনি শিক্ষক তালিকায় আছেন।' })}</b> ${esc(cv.subjects || '')} · ${esc(cv.level || '')} · ${esc(priceText(cv))}${Number(cv.accepts_time_exchange || 0) ? ' · ⏳ ' + L({ en: 'Accepts time exchange', bn: 'টাইম এক্সচেঞ্জে রাজি' }) : ''}</p><p><button class="btn btn-ghost btn-sm" type="button" onclick="editTeacherProfile()">✏️ ${L({ en: 'Edit my teacher profile', bn: 'আমার শিক্ষক প্রোফাইল সম্পাদনা করুন' })}</button></p>`;
      showTeacherForm(false);
    } else { tSum.innerHTML = ''; showTeacherForm(true); }
  }
  applyDashView();
  renderTeachCta();
  /* A typed-but-unsaved teacher profile survives a session timeout:
     the draft (saved on every keystroke) wins over the saved CV. */
  restoreTeacherDraft();
  /* The bKash sender number comes from this member's own profile. */
  prefillSenderInputs();
  loadTimebank();
}

/* ---------- subscription: email list only for now (paid plans paused) ---------- */
on('subJoinBtn', 'onclick', async () => {
  const email = (($('subEmail') || {}).value || '').trim();
  if (!email) return msg($('subMsg'), 'Please enter your email address.', false);
  try {
    const d = await api('/api/subscribe', { method: 'POST', body: JSON.stringify({ email }) });
    msg($('subMsg'), d.already ? 'This email is already on the subscription list. Thank you!' : 'Thank you! Your email is now on the microedu subscription list.');
    $('subEmail').value = '';
  } catch (e) { msg($('subMsg'), e.message, false); }
});
/* microedu admin: who is on the email subscription list. */
async function loadSubscribers() {
  try {
    const d = await api('/api/subscribers');
    adminCounts.subs = d.subscribers.length; updateAdminSummary();
    setHtml('subsList', d.subscribers.length ? d.subscribers.map(s => `<p>📧 <b>${esc(s.email)}</b>${s.member_id ? ` — member #${s.member_id} ${esc(s.member_name || '')}` : ' — not a registered member yet'}<br><span class="muted">Joined: ${esc(fmtWhen(s.created_at))}</span></p>`).join('') : '<p class="muted">Nobody has subscribed yet.</p>');
  } catch (e) { /* not the admin */ }
}

/* ---------- teachers & requests ---------- */
function calcTotal() { const h = Number($('qHours').value) || 0.5; $('qTotal').textContent = 'BDT ' + (h * 500); }
on('qHours', 'oninput', calcTotal);

/* ---------- Tier 1+2 helpers (6 Dec 2026) ---------- */
/* Availability display: structured days + window when the teacher set
   them; falls back to the free-text available_time. */
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function fmtClock(t) { if (!t) return ''; const [h, m] = String(t).split(':').map(Number); if (isNaN(h)) return ''; const ap = h >= 12 ? 'pm' : 'am'; return ((h % 12) || 12) + (m ? ':' + String(m).padStart(2, '0') : '') + ap; }
function availInfo(cv) {
  if (!cv) return null;
  const days = String(cv.avail_days || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!days.length) return null;
  const today = DAY_NAMES[new Date().getDay()];
  const win = cv.avail_start && cv.avail_end ? fmtClock(cv.avail_start) + '–' + fmtClock(cv.avail_end) : '';
  if (days.includes(today)) return { today: true, text: L({ en: 'Available today', bn: 'আজ পাওয়া যাবে' }) + (win ? ' · ' + win : '') };
  for (let i = 1; i <= 7; i++) { const d = DAY_NAMES[(new Date().getDay() + i) % 7]; if (days.includes(d)) return { today: false, text: L({ en: 'Next: ' + d, bn: 'পরবর্তী: ' + d }) + (win ? ' · ' + win : '') }; }
  return { today: false, text: days.join(', ') + (win ? ' · ' + win : '') };
}
function trustLine(t) {
  const bits = [];
  if (t.response_avg_min !== null && t.response_avg_min !== undefined) {
    const m = Number(t.response_avg_min);
    bits.push('⚡ ' + L({ en: 'Usually replies in ~' + (m < 60 ? Math.max(1, m) + ' min' : (Math.round(m / 6) / 10) + ' hr'), bn: 'সাধারণত ~' + (m < 60 ? Math.max(1, m) + ' মিনিটে' : (Math.round(m / 6) / 10) + ' ঘণ্টায়') + ' উত্তর দেন' }));
  }
  if (Number(t.repeat_students) > 0) bits.push('🔁 ' + L({ en: t.repeat_students + ' student' + (t.repeat_students > 1 ? 's' : '') + ' came back', bn: t.repeat_students + ' জন ছাত্র আবার এসেছেন' }));
  if (t.completeness !== undefined && t.completeness !== null) bits.push('📋 ' + L({ en: 'Profile ' + t.completeness + '% complete', bn: 'প্রোফাইল ' + t.completeness + '% সম্পূর্ণ' }));
  return bits.length ? `<p class="t-meta trust-line">${bits.map(esc).join(' · ')}</p>` : '';
}
function favBtnHtml(t) {
  return `<button type="button" class="fav-btn${t.fav ? ' on' : ''}" data-fav="${t.id}" onclick="toggleFav(${t.id}, this)" title="${esc(L({ en: 'Save as favourite teacher', bn: 'পছন্দের শিক্ষক হিসেবে রাখুন' }))}" aria-label="favourite">${t.fav ? '★' : '☆'}</button>`;
}
window.toggleFav = async (id, btn) => {
  try {
    const d = await api('/api/favourites/toggle', { method: 'POST', body: JSON.stringify({ teacher_id: id }) });
    document.querySelectorAll(`[data-fav="${id}"]`).forEach(b => { b.textContent = d.fav ? '★' : '☆'; b.classList.toggle('on', !!d.fav); });
    (window.allTeachers || []).forEach(t => { if (t.id === id) t.fav = d.fav; });
    (window.lastSuggestions || []).forEach(t => { if (t.id === id) t.fav = d.fav; });
  } catch (e) { alert(e.message); }
};
/* Live countdown chips on request cards, refreshed every 30 seconds. */
function cdText(startMs, endMs) {
  const now = Date.now();
  const fmt = ms => { const m = Math.max(0, Math.round(ms / 60000)); if (m < 60) return m + ' min'; const h = Math.floor(m / 60); if (h < 24) return h + 'h ' + (m % 60) + 'm'; return Math.floor(h / 24) + 'd ' + (h % 24) + 'h'; };
  if (now < startMs - 10 * 60000) return '⏳ ' + L({ en: 'Starts in ' + fmt(startMs - now), bn: 'শুরু হতে বাকি ' + fmt(startMs - now) });
  if (now < startMs) return '🟢 ' + L({ en: 'Join open — class starts in ' + fmt(startMs - now), bn: 'যোগ দেওয়া যাচ্ছে — ক্লাস শুরু হতে বাকি ' + fmt(startMs - now) });
  if (now <= endMs) return '🎥 ' + L({ en: 'Class time — ends in ' + fmt(endMs - now), bn: 'ক্লাস চলছে — শেষ হতে বাকি ' + fmt(endMs - now) });
  return '⏰ ' + L({ en: 'Class time over', bn: 'ক্লাসের সময় শেষ' });
}
function refreshCountdowns() {
  document.querySelectorAll('[data-cd-start]').forEach(el => {
    el.textContent = cdText(Number(el.dataset.cdStart), Number(el.dataset.cdEnd));
  });
}
setInterval(refreshCountdowns, 30000);
/* Add-to-calendar: Google Calendar link + downloadable .ics file. */
function calHtml(r) {
  if (!r.class_start) return '';
  const start = new Date(r.class_start); if (isNaN(start)) return '';
  const end = new Date(start.getTime() + (Number(r.hours) || 0.5) * 3600000);
  const z = d => d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const title = encodeURIComponent('microedu class: ' + r.subject + ' — ' + r.topic);
  const details = encodeURIComponent('Your microedu class (GID ' + r.gid + '). Join from your microedu dashboard when the class opens.');
  const g = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${z(start)}/${z(end)}&details=${details}`;
  return `<span class="cal-links">📅 <a href="${g}" target="_blank" rel="noopener">${esc(L({ en: 'Google Calendar', bn: 'Google Calendar' }))}</a> · <a href="#" onclick="downloadIcs('${esc(r.gid)}');return false;">${esc(L({ en: 'Download .ics', bn: '.ics ডাউনলোড' }))}</a></span>`;
}
window.downloadIcs = gid => {
  const r = ((lastMineData && (lastMineData.asStudent || []).concat(lastMineData.asTeacher || [])) || []).find(x => x.gid === gid);
  if (!r || !r.class_start) return;
  const start = new Date(r.class_start), end = new Date(start.getTime() + (Number(r.hours) || 0.5) * 3600000);
  const z = d => d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//microedu//class//EN', 'BEGIN:VEVENT', 'UID:' + r.gid + '@microedu', 'DTSTAMP:' + z(new Date()), 'DTSTART:' + z(start), 'DTEND:' + z(end), 'SUMMARY:microedu class: ' + r.subject + ' — ' + r.topic, 'DESCRIPTION:Join from your microedu dashboard (GID ' + r.gid + ').', 'BEGIN:VALARM', 'TRIGGER:-PT15M', 'ACTION:DISPLAY', 'DESCRIPTION:Your microedu class starts in 15 minutes', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  a.download = 'microedu-class-' + r.gid + '.ics';
  document.body.appendChild(a); a.click(); a.remove();
};
/* Book again: one-tap rebook of a finished class with the same teacher. */
function rebookBox(r) {
  const def = new Date(Date.now() + 24 * 3600000);
  const local = new Date(def.getTime() - def.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  return `<div class="rebook-box hidden" id="rebook-${esc(r.gid)}"><p><b>${esc(L({ en: 'Book this class again', bn: 'এই ক্লাসটি আবার বুক করুন' }))}</b> <span class="muted">${esc(L({ en: 'Same teacher, same topic — just pick a new time.', bn: 'একই শিক্ষক, একই টপিক — শুধু নতুন সময় বেছে নিন।' }))}</span></p><p style="display:flex;gap:8px;flex-wrap:wrap"><input type="datetime-local" id="rebook-time-${esc(r.gid)}" value="${local}" style="flex:1;min-width:190px"><select id="rebook-hours-${esc(r.gid)}"><option value="0.5">30 min</option><option value="1">1 hr</option><option value="1.5">1.5 hr</option><option value="2">2 hr</option></select><button class="btn btn-primary btn-sm" type="button" onclick="submitRebook('${esc(r.gid)}')">${esc(L({ en: 'Send request', bn: 'রিকোয়েস্ট পাঠান' }))}</button></p></div>`;
}
window.toggleRebook = gid => { const b = $('rebook-' + gid); if (b) b.classList.toggle('hidden'); };
window.submitRebook = async gid => {
  const r = ((lastMineData && lastMineData.asStudent) || []).find(x => x.gid === gid);
  if (!r) return;
  const t = ($('rebook-time-' + gid) || {}).value;
  const hours = Number(($('rebook-hours-' + gid) || {}).value) || 0.5;
  if (!t) return alert(L({ en: 'Please pick a class time.', bn: 'ক্লাসের সময় বেছে নিন।' }));
  cardBusy(gid);
  try {
    await api('/api/requests', { method: 'POST', body: JSON.stringify({ teacher_id: r.teacher_id, level: r.level, subject: r.subject, chapter: r.chapter, topic: r.topic, hours, available_time: r.available_time || '', class_start: new Date(t).toISOString() }) });
    alert(L({ en: 'Request sent — your teacher will accept it in their dashboard.', bn: 'রিকোয়েস্ট পাঠানো হয়েছে — শিক্ষক ড্যাশবোর্ডে রাজি হবেন।' }));
    loadMine();
  } catch (e) { cardBusy(gid, false); alert(e.message); }
};
function skeletonHtml(n = 3) {
  return Array.from({ length: n }, () => '<div class="skel-card"><div class="skel skel-line w60"></div><div class="skel skel-line"></div><div class="skel skel-line w40"></div></div>').join('');
}

function renderTeacherCard(t, suggested = false, requestable = true) {
  teacherPricing[t.id] = { pricing: (t.cv && t.cv.pricing_type) || 'hourly', rate: (t.cv && t.cv.rate_bdt_per_hour) || 500, acceptsTime: !!(t.cv && Number(t.cv.accepts_time_exchange || 0)) };
  const subjects = (t.cv && t.cv.subjects ? t.cv.subjects : '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 4);
  const matchNote = suggested && t.matched && t.matched.length ? `<p class="match-note">✨ Matches: ${esc(t.matched.join(', '))}</p>` : '';
  /* Completed classes + average stars (1.5), from feedback already
     collected. Shown for anonymous teachers too — name and phone stay
     hidden, qualifications and track record still show. */
  const done = Number(t.completed || 0);
  const statsLine = !done
    ? `<p class="t-meta">🌱 ${esc(L({ en: 'New teacher — no completed class yet', bn: 'নতুন শিক্ষক — এখনো কোনো ক্লাস শেষ হয়নি' }))}</p>`
    : `<p class="t-meta">${t.rating_avg ? `⭐ ${t.rating_avg} (${t.rating_count} rating${t.rating_count > 1 ? 's' : ''}) · ` : ''}${esc(L({ en: done + ' class' + (done > 1 ? 'es' : '') + ' done', bn: done + 'টি ক্লাস শেষ' }))}</p>`;
  const av = availInfo(t.cv);
  return `<div class="t-card${suggested ? ' suggested' : ''}">
    <div class="t-head">${avatarHtml(t)}<div><h3>${esc(displayName(t))}</h3><small>${esc(t.cv?.profession || '')}${t.cv?.university ? ' · ' + esc(t.cv.university) : ''}</small></div>${requestable ? favBtnHtml(t) : ''}</div>
    <p class="t-meta">${esc(t.cv?.education || '')} · ${esc(t.cv?.experience || '')}${t.cv?.speciality ? '<br>Speciality: ' + esc(t.cv.speciality) : ''}</p>
    ${matchNote}
    ${statsLine}
    ${trustLine(t)}
    <div class="chips">${subjects.map(s => `<span class="chip">${esc(s)}</span>`).join('')}${teacherPricing[t.id].acceptsTime ? '<span class="chip time-ex">⏳ Accepts time exchange</span>' : ''}${av && av.today ? `<span class="chip avail-today">🟢 ${esc(L({ en: 'Available today', bn: 'আজ পাওয়া যাবে' }))}</span>` : ''}</div>
    ${av ? `<p class="t-meta">🕒 ${esc(av.text)}${t.cv?.expertise_time ? ' · ' + esc(t.cv.expertise_time) : ''}</p>` : (t.cv?.available_time || t.cv?.expertise_time ? `<p class="t-meta">🕒 ${esc(t.cv.expertise_time || t.cv.available_time)}</p>` : '')}
    <div class="t-foot">${priceChip(t.cv)}${requestable ? (() => { const run = runningTaskForTeacher(t.id); return run
      ? `<button class="btn btn-running btn-sm" onclick="goToTask('student', '${esc(run.gid)}')">▶ ${esc(L({ en: 'Running — open task', bn: 'চলমান — কাজ খুলুন' }))}</button>`
      : `<button class="btn btn-primary btn-sm" onclick="requestTeacher(${t.id})">${esc(L({ en: 'Request', bn: 'রিকোয়েস্ট করুন' }))}</button>`; })() : ''}</div>
  </div>`;
}
let suggestedIds = [];
function runningTaskForTeacher(teacherId) {
  if (!lastMineData) return null;
  return (lastMineData.asStudent || []).find(r => r.teacher_id === teacherId && ['Pending', 'Confirm', 'Ongoing'].includes(r.status)) || null;
}
/* Re-render visible teacher lists so Request becomes Running at once. */
function refreshTeacherLists() {
  const sl = $('searchList');
  if (sl && sl.innerHTML && $('tSearch') && $('tSearch').value.trim().length >= 2) $('tSearch').dispatchEvent(new Event('input'));
  const sg = $('suggestList');
  if (sg && window.lastSuggestTeachers && window.lastSuggestTeachers.length) sg.innerHTML = window.lastSuggestTeachers.map(t => renderTeacherCard(t, true)).join('');
}
async function loadTeachers() {
  /* No public teacher list anymore — teacher data is loaded only to power
     the name search on the I Need Help page. Teachers become visible to a
     learner as suggestions after the help form is filled. */
  try {
    const d = await api('/api/teachers');
    window.allTeachers = d.teachers;
  } catch (e) { /* search stays empty */ }
}
/* ---------- Branches: School / College / University ----------
   Placement is automatic, from each teacher's own CV (agreed rules):
   - Masters completed -> School + College + University, subject-wise
   - Honours completed -> School (Class 6-10), subject-wise
   - Honours students -> University, as peer teachers in their subject
   - Professionals & others -> University, by subject + expertise
   Only subjects that really have teachers appear, and only the teachers
   themselves are shown by name — no counts, no empty subjects. */
const BRANCH_DEFS = [
  { key: 'School', icon: '🏫', label: 'School', sub: 'Class 6–10 · SSC', level: 'School (Class 6-10)' },
  { key: 'College', icon: '🎓', label: 'College', sub: 'Class 11–12 · HSC', level: 'College (Class 11-12)' },
  { key: 'University', icon: '🏛️', label: 'University', sub: 'Honours · Masters · Professionals', level: 'University' },
];
function teacherBranches(cv) {
  if (!cv) return [];
  const edu = (cv.education || '').toLowerCase();
  const prof = (cv.profession || '').toLowerCase();
  const out = new Set();
  const masters = /master|msc|m\.sc|mph|mba|m\.phil|ph\.?d|doctor/.test(edu);
  const honours = /honou?rs|bachelor|bsc|b\.sc|bba|mbbs/.test(edu);
  const running = /running|studying|student|pursuing|ongoing|semester/.test(edu + ' ' + prof);
  if (masters) { out.add('School'); out.add('College'); out.add('University'); }
  else if (honours && !running) out.add('School');
  else if (honours && running) out.add('University');
  if (cv.speciality && prof && !/student/.test(prof)) out.add('University');
  if (!out.size && (cv.subjects || cv.speciality)) out.add('University');
  return [...out];
}
function subjectTokens(cv) {
  const raw = (cv && (cv.subjects || cv.speciality)) || '';
  const seen = new Map();
  for (const t of raw.split(/[,+/&·|]/)) {
    const s = t.trim().replace(/\s+/g, ' ');
    if (s.length >= 2 && s.length <= 40) { const k = s.toLowerCase(); if (!seen.has(k)) seen.set(k, s); }
  }
  return [...seen.values()];
}
const isPublicHealth = cv => /public health|epidemiolog|biostatistic|\bmph\b|community health/.test((((cv || {}).subjects || '') + ' ' + ((cv || {}).speciality || '') + ' ' + ((cv || {}).education || '')).toLowerCase());
function teacherChip(t, levelLabel) {
  const name = displayName(t);
  const anon = t.anonymous || t.photo_mode === 'anonymous';
  const firstSubject = (subjectTokens(t.cv || {})[0] || '');
  const href = anon ? `help?level=${encodeURIComponent(levelLabel)}&subject=${encodeURIComponent(firstSubject)}` : `help?teacher=${encodeURIComponent(name)}`;
  return `<a class="tchip" href="${href}">${avatarHtml(t)}<span>${esc(name)}</span></a>`;
}
async function loadBranches() {
  const root = $('branchRoot'); if (!root) return;
  try {
    const d = await api('/api/teachers');
    const teachers = d.teachers || [];
    const ph = teachers.filter(t => isPublicHealth(t.cv));
    if (ph.length) { $('phCard').classList.remove('hidden'); $('phList').innerHTML = `<div class="tchips">${ph.map(t => teacherChip(t, 'University')).join('')}</div>`; }
    let html = '';
    for (const b of BRANCH_DEFS) {
      const groups = new Map();
      for (const t of teachers) {
        if (!teacherBranches(t.cv).includes(b.key)) continue;
        for (const s of subjectTokens(t.cv)) {
          const k = s.toLowerCase();
          if (!groups.has(k)) groups.set(k, { label: s, teachers: [] });
          groups.get(k).teachers.push(t);
        }
      }
      if (!groups.size) continue;
      const gs = [...groups.values()].sort((a, b2) => a.label.localeCompare(b2.label));
      html += `<div class="card branch-sec"><h3>${b.icon} ${b.label} <small class="muted">${b.sub}</small></h3>` +
        gs.map(g => `<div class="subj-group"><a class="subj-head" href="help?level=${encodeURIComponent(b.level)}&subject=${encodeURIComponent(g.label)}">${esc(g.label)} →</a><div class="tchips">${g.teachers.map(t => teacherChip(t, b.level)).join('')}</div></div>`).join('') + '</div>';
    }
    root.innerHTML = html || '<p class="muted center">No teachers yet — branches appear as teachers join.</p>';
  } catch (e) { root.innerHTML = '<p class="muted center">Could not load branches.</p>'; }
}
/* Arriving from a branch: the help form comes pre-filled (level + subject,
   or the teacher's name in the search box) and suggestions run at once. */
let helpParamsDone = false;
function initHelpParams() {
  if (helpParamsDone || !$('qLevel')) return;
  helpParamsDone = true;
  const q = new URLSearchParams(location.search);
  const level = q.get('level'), subject = q.get('subject'), teacher = q.get('teacher');
  if (level) $('qLevel').value = level;
  if (subject) {
    $('qSubject').value = subject; $('qChapter').value = ''; $('qTopic').value = '';
    setTimeout(() => { const b = $('suggestBtn'); if (b) b.click(); }, 400);
  }
  if (teacher) {
    const ts = $('tSearch');
    if (ts) {
      ts.value = teacher;
      const iv = setInterval(() => { if (window.allTeachers) { clearInterval(iv); ts.dispatchEvent(new Event('input')); ts.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }, 250);
      setTimeout(() => clearInterval(iv), 6000);
    }
  }
}
function renderSuggestions() {
  let list = (window.lastSuggestions || []).slice();
  const rateOf = t => (t.cv && t.cv.pricing_type === 'free') ? 0 : (Number(t.cv && t.cv.rate_bdt_per_hour) || 500);
  if (($('fltFree') || {}).checked) list = list.filter(t => t.cv && t.cv.pricing_type === 'free');
  if (($('fltTime') || {}).checked) list = list.filter(t => t.cv && Number(t.cv.accepts_time_exchange || 0));
  if (($('fltToday') || {}).checked) list = list.filter(t => { const a = availInfo(t.cv); return a && a.today; });
  if (($('fltFav') || {}).checked) list = list.filter(t => t.fav);
  const sort = ($('suggestSort') || {}).value || 'match';
  if (sort === 'rate') list.sort((a, b) => rateOf(a) - rateOf(b));
  else if (sort === 'rating') list.sort((a, b) => (Number(b.rating_avg) || 0) - (Number(a.rating_avg) || 0));
  else if (sort === 'classes') list.sort((a, b) => (Number(b.completed) || 0) - (Number(a.completed) || 0));
  suggestedIds = list.map(t => t.id);
  window.lastSuggestTeachers = list;
  $('suggestList').innerHTML = list.length ? list.map(t => renderTeacherCard(t, true)).join('') : `<p class="muted">${esc(L({ en: 'No teacher matches these filters — try removing one.', bn: 'এই ফিল্টারে কোনো শিক্ষক মিলছে না — একটি ফিল্টার সরিয়ে দেখুন।' }))}</p>`;
  $('suggestActions').classList.toggle('hidden', !list.length);
}
['suggestSort', 'fltFree', 'fltTime', 'fltToday', 'fltFav'].forEach(id => on(id, 'onchange', renderSuggestions));
on('suggestBtn', 'onclick', async () => {
  const btn = $('suggestBtn'); const old = btn.textContent;
  btn.disabled = true; btn.textContent = '⏳ Finding your teachers…';
  try {
    const qs = new URLSearchParams({ level: $('qLevel').value, subject: qSubjectVal(), chapter: $('qChapter').value, topic: $('qTopic').value });
    const d = await api('/api/suggest?' + qs.toString());
    window.lastSuggestions = d.teachers;
    $('suggestTitle').classList.remove('hidden');
    const tools = $('suggestTools'); if (tools) tools.classList.toggle('hidden', !d.teachers.length);
    if (!d.teachers.length) { $('suggestList').innerHTML = '<p class="muted">No teachers yet.</p>'; $('suggestActions').classList.add('hidden'); }
    else renderSuggestions();
    $('suggestList').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) { msg($('reqMsg'), e.message, false); }
  finally { btn.disabled = false; btn.textContent = old; }
});
/* ---------- form drafts (2.3): typed fields survive a sign-in
   interruption or a session timeout — they live in localStorage and are
   restored on load, and cleared only when the form is sent/saved. */
const HELP_DRAFT_KEY = 'microedu_help_draft';
const TEACHER_DRAFT_KEY = 'microedu_teacher_draft';
const HELP_FIELDS = ['qLevel', 'qSubject', 'qSubjectOther', 'qChapter', 'qTopic', 'qHours', 'qTime', 'qStart'];
const TEACHER_FIELDS = ['tEducation', 'tUniversity', 'tProfession', 'tPosition', 'tExperience', 'tSpeciality', 'tSubjects', 'tLevel', 'tAddress', 'tAvail', 'tRate', 'tExpTime'];
function saveHelpDraft() {
  if (!$('qSubject')) return;
  try {
    const v = {};
    HELP_FIELDS.forEach(id => { const el = $(id); if (el) v[id] = el.value; });
    localStorage.setItem(HELP_DRAFT_KEY, JSON.stringify(v));
  } catch (e) { /* storage full/blocked: the form still works */ }
}
function restoreHelpDraft() {
  if (!$('qSubject')) return;
  try {
    const d = JSON.parse(localStorage.getItem(HELP_DRAFT_KEY) || 'null');
    if (!d) return;
    HELP_FIELDS.forEach(id => { const el = $(id); if (el && d[id] !== undefined && d[id] !== null && d[id] !== '') el.value = d[id]; });
  } catch (e) { /* bad draft: ignore */ }
}
function clearHelpDraft() { try { localStorage.removeItem(HELP_DRAFT_KEY); } catch (e) { /* ignore */ } }
function saveTeacherDraft() {
  if (!$('tEducation')) return;
  try {
    const v = {};
    TEACHER_FIELDS.forEach(id => { const el = $(id); if (el) v[id] = el.value; });
    v.tPricing = $('tPricing') ? $('tPricing').value : '';
    v.tTimeEx = $('tTimeEx') ? $('tTimeEx').checked : false;
    localStorage.setItem(TEACHER_DRAFT_KEY, JSON.stringify(v));
  } catch (e) { /* storage full/blocked: the form still works */ }
}
function restoreTeacherDraft() {
  if (!$('tEducation')) return;
  try {
    const d = JSON.parse(localStorage.getItem(TEACHER_DRAFT_KEY) || 'null');
    if (!d) return;
    TEACHER_FIELDS.forEach(id => { const el = $(id); if (el && d[id]) el.value = d[id]; });
    if (d.tPricing && $('tPricing')) $('tPricing').value = d.tPricing;
    if ($('tTimeEx')) $('tTimeEx').checked = !!d.tTimeEx;
  } catch (e) { /* bad draft: ignore */ }
}
function clearTeacherDraft() { try { localStorage.removeItem(TEACHER_DRAFT_KEY); } catch (e) { /* ignore */ } }
HELP_FIELDS.forEach(id => { const el = $(id); if (el) { el.addEventListener('input', saveHelpDraft); el.addEventListener('change', saveHelpDraft); } });
[...TEACHER_FIELDS, 'tPricing', 'tTimeEx'].forEach(id => { const el = $(id); if (el) { el.addEventListener('input', saveTeacherDraft); el.addEventListener('change', saveTeacherDraft); } });

/* ---------- the three ways to send a request (no open direct requests) ---------- */
function helpPayload(teacher_id) {
  return { teacher_id, level: $('qLevel').value, subject: qSubjectVal(), chapter: $('qChapter').value, topic: $('qTopic').value, hours: $('qHours').value, available_time: $('qTime').value, class_start: $('qStart').value ? new Date($('qStart').value).toISOString() : null };
}
async function sendRequests(ids) {
  if (!ids.length) return msg($('bulkMsg'), 'Tap "Suggest teachers for me" first.', false);
  if (!token) { msg($('bulkMsg'), 'Please register or sign in first — it takes one minute.', false); setTimeout(() => { location.href = 'register'; }, 900); return; }
  let sent = 0; let firstErr = ''; let firstGid = '';
  for (const id of ids) { try { const d = await api('/api/requests', { method: 'POST', body: JSON.stringify(helpPayload(id)) }); sent++; if (!firstGid && d.request) firstGid = d.request.gid; } catch (e) { if (!firstErr) firstErr = e.message; } }
  msg($('bulkMsg'), sent ? `✅ Request sent to ${sent} teacher(s). See it in the teacher tab under My classes below — when a teacher accepts, you can confirm payment there.` + (firstErr ? ` (${ids.length - sent} could not be sent: ${firstErr})` : '') : 'Could not send: ' + (firstErr || 'please sign in and try again.'), !!sent);
  if (sent) { clearHelpDraft(); landInTeacherTab(ids[0], firstGid); }
}
window.sendToAll = () => sendRequests(suggestedIds);
window.sendToTop = n => sendRequests(suggestedIds.slice(0, n));
window.microeduChoose = () => { if (suggestedIds.length) { sendRequests([suggestedIds[0]]); msg($('bulkMsg'), 'microedu picked the best-matching teacher for you — we will finalize and arrange your class.'); } else msg($('bulkMsg'), 'Tap "Suggest teachers for me" first — microedu will pick the best match.', false); };
/* Search a teacher you already know, by part of their name. */
on('tSearch', 'oninput', () => {
  const q = $('tSearch').value.trim().toLowerCase();
  if (q.length < 2) { $('searchList').innerHTML = ''; return; }
  const hits = (window.allTeachers || []).filter(t => (displayName(t) || '').toLowerCase().includes(q)).slice(0, 6);
  $('searchList').innerHTML = hits.length ? hits.map(t => renderTeacherCard(t)).join('') : '<p class="muted">No teacher found with that name.</p>';
});
window.requestTeacher = async id => {
  const info = teacherPricing[id] || { pricing: 'hourly', rate: 500, acceptsTime: false };
  const payload = { teacher_id: id, level: $('qLevel').value, subject: qSubjectVal(), chapter: $('qChapter').value, topic: $('qTopic').value, hours: $('qHours').value, available_time: $('qTime').value, class_start: $('qStart').value ? new Date($('qStart').value).toISOString() : null };
  if (info.pricing === 'bidding') {
    const offer = prompt('This teacher works by bidding. Your offer for the whole class (BDT):', info.rate);
    if (offer === null) return;
    payload.offer_amount = Number(offer) || 0;
  } else if (info.acceptsTime && info.pricing !== 'free') {
    const need = Math.round((Number(payload.hours) || 1) * 60);
    if (myTimeBalance >= need && confirm(`Pay with your time-bank credit? This class needs ${fmtMins(need)} and you have ${fmtMins(myTimeBalance)}.\n\nOK = pay with time credit · Cancel = pay with money`)) {
      payload.pay_with = 'time';
    }
  }
  try {
    const d = await api('/api/requests', { method: 'POST', body: JSON.stringify(payload) });
    const paidNote = d.request.pay_with === 'time' ? `Paid with time credit (${fmtMins(Math.round((Number(d.request.hours) || 1) * 60))})` : `Amount: BDT ${d.request.amount_bdt}`;
    msg($('reqMsg'), `✅ Request sent to the teacher. GID: ${d.request.gid} · ${paidNote} · Status: Pending — see it in the teacher tab under My classes below.`);
    clearHelpDraft();
    landInTeacherTab(id, d.request.gid);
  } catch (e) { msg($('reqMsg'), e.message, false); }
};
/* When a request was sent (created_at is UTC in the database) and how
   long is left until the class — both sides asked to see these. */
function fmtWhen(s) {
  if (!s) return '';
  const d = new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + 'Z');
  return isNaN(d) ? String(s) : d.toLocaleString();
}
function timeUntil(s) {
  if (!s) return '';
  const d = new Date(s); if (isNaN(d)) return '';
  let m = Math.round((d - Date.now()) / 60000);
  const past = m < 0; m = Math.abs(m);
  const parts = [];
  const days = Math.floor(m / 1440); if (days) parts.push(days + 'd');
  const hrs = Math.floor((m % 1440) / 60); if (hrs) parts.push(hrs + 'h');
  parts.push((m % 60) + 'm');
  return past ? parts.join(' ') + ' ago' : 'in ' + parts.join(' ');
}
/* Full per-request workflow, shown under every request card — the
   student's card and the teacher's received-request card both carry
   the whole journey with the current step marked. */
/* Interactive flow chart (12 Dec 2026): every step belongs to the
   student, the teacher, microedu, or both. You can only open YOUR
   parts — the other side's parts and microedu's parts stay locked
   (view only). Deleting the whole task stays outside the chart and
   is always available to both sides. */
function workflowHtml(r, mine, act) {
  act = act || {};
  const T = mine === 'teacher';
  const isMoney = r.pay_with !== 'time' && Number(r.amount_bdt) > 0;
  const isTime = r.pay_with === 'time';
  const start = r.class_start ? Date.parse(r.class_start) : NaN;
  const extMin = r.extension_status === 'Approved' ? (Number(r.extension_minutes) || 0) : 0;
  const end = isNaN(start) ? NaN : start + ((Number(r.hours) || 1) * 60 + extMin) * 60000;
  const open = isNaN(start) ? NaN : start - 10 * 60000;
  const now = Date.now();
  const cancelled = r.status === 'Cancelled';
  const refunded = cancelled && r.escrow_status === 'Refunded';
  const done = r.status === 'Done';
  const accepted = r.teacher_response === 'Accepted' || ['Confirm', 'Ongoing', 'Done'].includes(r.status);
  const declined = r.teacher_response === 'Declined';
  const verified = isMoney ? !!Number(r.verified) : ['Confirm', 'Ongoing', 'Done'].includes(r.status);
  const inWindow = !isNaN(start) && now >= open && now <= end && ['Confirm', 'Ongoing'].includes(r.status);
  const ended = sessionEnded(r);
  const fmtT = ts => isNaN(ts) ? '' : new Date(ts).toLocaleString(curLang() === 'bn' ? 'bn-BD' : 'en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const btnRow = list => (list && list.length) ? `<p style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0 2px">${list.join('')}</p>` : '';
  const steps = [];
  steps.push({ owner: 'student', label: T ? L({ en: 'Request received', bn: 'রিকোয়েস্ট পেয়েছেন' }) : L({ en: 'Request sent', bn: 'রিকোয়েস্ট পাঠানো' }), sub: fmtWhen(r.created_at), st: 'done' });
  steps.push({ owner: 'teacher', label: T ? L({ en: 'You accept', bn: 'আপনি রাজি হন' }) : L({ en: 'Teacher accepts', bn: 'শিক্ষক রাজি হন' }), sub: declined ? L({ en: 'Declined', bn: 'প্রত্যাখ্যান' }) : '', st: accepted ? 'done' : declined ? 'bad' : cancelled ? 'todo' : 'now', body: btnRow(act.accept) });
  if (isMoney) steps.push({ owner: 'student', label: T ? L({ en: 'Student pays (bKash)', bn: 'ছাত্র পেমেন্ট করেন (bKash)' }) : L({ en: 'Pay by bKash', bn: 'bKash-এ পেমেন্ট' }), sub: r.trxid ? 'TrxID ' + r.trxid : '', st: r.trxid ? 'done' : accepted && !cancelled ? 'now' : 'todo', body: btnRow(act.pay) + (act.payBox || '') });
  else if (isTime) steps.push({ owner: 'student', label: L({ en: 'Pay with time bank', bn: 'টাইম ব্যাংক দিয়ে পেমেন্ট' }), sub: '', st: verified ? 'done' : accepted && !cancelled ? 'now' : 'todo', body: btnRow(act.pay) });
  else steps.push({ owner: 'student', label: L({ en: 'Free class', bn: 'ফ্রি ক্লাস' }), sub: '', st: verified ? 'done' : accepted && !cancelled ? 'now' : 'todo', body: btnRow(act.pay) });
  steps.push({ owner: 'microedu', label: L({ en: 'microedu confirms', bn: 'microedu নিশ্চিত করে' }), sub: isMoney ? (verified ? L({ en: 'Payment verified', bn: 'পেমেন্ট যাচাই হয়েছে' }) : r.trxid ? L({ en: 'Verifying…', bn: 'যাচাই চলছে…' }) : '') : '', st: verified ? 'done' : isMoney && r.trxid ? 'now' : 'todo' });
  steps.push({ owner: 'both', alwaysOpen: true, label: L({ en: '🎥 Video link — Join Class', bn: '🎥 ভিডিও লিংক — ক্লাসে যোগ দিন' }), sub: fmtT(open), st: done || ended ? 'done' : inWindow || (verified && !cancelled) ? 'now' : 'todo', body: btnRow(act.join) });
  steps.push({ owner: 'both', alwaysOpen: true, label: L({ en: 'Class session', bn: 'ক্লাস সেশন' }), sub: isNaN(start) ? '' : fmtT(start) + ' → ' + fmtT(end), st: done || ended ? 'done' : inWindow ? 'now' : 'todo', body: btnRow(act.session) });
  steps.push({ owner: 'student', label: T ? L({ en: 'Student marks Done / refund', bn: 'ছাত্র Done / ফেরত চিহ্নিত করেন' }) : L({ en: 'Mark Done / refund', bn: 'Done / ফেরত চিহ্নিত করুন' }), sub: refunded ? L({ en: 'Refunded', bn: 'ফেরত হয়েছে' }) : '', st: done ? 'done' : refunded ? 'bad' : ended ? 'now' : 'todo', body: (act.resolveLine || '') + btnRow(act.done) + (act.refundBox || '') });
  steps.push({ owner: 'microedu', label: T ? L({ en: 'You are paid', bn: 'আপনি পেমেন্ট পান' }) : L({ en: 'Teacher is paid', bn: 'শিক্ষক পেমেন্ট পান' }), sub: done ? (isMoney ? 'BDT ' + r.amount_bdt : isTime ? L({ en: 'Time credited', bn: 'সময় জমা হয়েছে' }) : L({ en: 'Time credit earned', bn: 'টাইম ক্রেডিট পেয়েছেন' })) : '', st: done ? 'done' : refunded ? 'bad' : 'todo' });
  const ownerTag = o => o === 'student' ? '🎓 ' + L({ en: "Student's part", bn: 'ছাত্রের অংশ' })
    : o === 'teacher' ? '👩‍🏫 ' + L({ en: "Teacher's part", bn: 'শিক্ষকের অংশ' })
    : o === 'both' ? '👥 ' + L({ en: 'Both', bn: 'দুজনেই' })
    : '🏢 ' + L({ en: "microedu's part", bn: 'microedu-র অংশ' });
  const final = cancelled ? `<div class="wf-final">${refunded ? L({ en: 'Refunded in full', bn: 'সম্পূর্ণ ফেরত' }) : L({ en: 'Cancelled', bn: 'বাতিল হয়েছে' })}${r.refund_reason ? ' — ' + esc(r.refund_reason) : ''}</div>` : '';
  const html = steps.map(s => {
    const mineStep = s.owner === 'both' || s.owner === mine;
    const hasBody = !!(s.body && s.body.trim());
    const openable = mineStep && hasBody;
    const isOpen = openable && (s.st === 'now' || s.alwaysOpen);
    return `<div class="wf-step ${s.st}${openable ? ' openable' : ''}${isOpen ? ' open' : ''}${!mineStep ? ' locked' : ''}">
      <div class="wf-head"${openable ? ' onclick="wfToggle(this)" role="button" tabindex="0"' : ''}>
        <span class="wf-dot">${s.st === 'done' ? '✓' : s.st === 'bad' ? '✕' : s.st === 'now' ? '●' : '○'}</span>
        <span class="wf-lab">${s.label}</span>
        <span class="wf-owner">${ownerTag(s.owner)}${!mineStep ? ' 🔒' : ''}</span>
        ${s.sub ? `<span class="wf-sub">${esc(s.sub)}</span>` : ''}
        ${openable ? '<span class="wf-chev">▾</span>' : ''}
      </div>
      ${hasBody ? `<div class="wf-body">${s.body}</div>` : ''}
    </div>`;
  }).join('');
  return `<div class="wf"><p class="wf-title">🧭 ${L({ en: 'Flow chart — open only your parts', bn: 'ফ্লো চার্ট — শুধু আপনার অংশ খুলুন' })}</p>${html}${final}</div>`;
}
window.wfToggle = head => { const step = head.closest('.wf-step'); if (step) step.classList.toggle('open'); };
/* ---------- dashboard activity flow: the member's live service as a
   6-step flow, shown only while an active service exists for this view.
   Every step is a link to where that stage lives, so the member can
   check each stage. The full 13-step flow lives on /activity. */
const FLOW_STEPS = [
  { en: 'Request sent', bn: 'রিকোয়েস্ট পাঠানো' },
  { en: 'Teacher accepts', bn: 'শিক্ষক রাজি' },
  { en: 'Payment confirmed', bn: 'পেমেন্ট নিশ্চিত' },
  { en: 'Class link ready', bn: 'ক্লাস লিংক তৈরি' },
  { en: 'Session', bn: 'সেশন' },
  { en: 'Done & paid', bn: 'শেষ ও পেমেন্ট' },
];
/* ---------- dashboard "do this now" banner (1.1) ----------
   One banner for the most urgent active service, following the As
   Student / As Teacher toggle. bannerState is pure except for the clock,
   so it is unit-testable with sample requests. mode 'card' links to the
   request card it names; mode 'join' opens the class directly. */
function bannerState(r, teacher, nowMs) {
  const now = nowMs || Date.now();
  const isMoney = r.pay_with !== 'time' && Number(r.amount_bdt) > 0;
  const start = r.class_start ? Date.parse(r.class_start) : NaN;
  const open = isNaN(start) ? NaN : start - 15 * 60000;
  const close = isNaN(start) ? NaN : start + ((Number(r.hours) || 1) * 60 + 30 + (r.extension_status === 'Approved' ? (Number(r.extension_minutes) || 0) : 0)) * 60000;
  const inWindow = !isNaN(start) && now >= open && now <= close;
  const gid = r.gid;
  const card = { en: 'See the request →', bn: 'রিকোয়েস্টটি দেখুন →' };
  if (!teacher) {
    if (r.status === 'Pending' && r.teacher_response !== 'Accepted')
      return { kind: 'waiting', gid, mode: 'card', action: card, text: { en: `Waiting — ${r.teacher_name || 'your teacher'} has not answered your ${r.subject} request yet.`, bn: `অপেক্ষা — ${r.teacher_name || 'আপনার শিক্ষক'} এখনো আপনার ${r.subject} রিকোয়েস্টের উত্তর দেননি।` } };
    if (r.status === 'Pending' && isMoney && !r.trxid)
      return { kind: 'pay', gid, mode: 'card', action: { en: 'Pay now →', bn: 'এখনই পেমেন্ট করুন →' }, text: { en: `Pay now — send BDT ${r.amount_bdt} by bKash for your ${r.subject} class, then submit the TrxID.`, bn: `এখনই পেমেন্ট করুন — ${r.subject} ক্লাসের জন্য bKash-এ ${r.amount_bdt} টাকা পাঠান, তারপর TrxID জমা দিন।` } };
    if (['Pending', 'Confirm'].includes(r.status) && isMoney && r.trxid && !Number(r.verified))
      return { kind: 'verifying', gid, mode: 'card', action: card, text: { en: 'Verifying — microedu checks the TrxID before the class. You will see Payment Confirmed here.', bn: 'যাচাই চলছে — ক্লাসের আগে microedu TrxID যাচাই করছে। এখানেই Payment Confirmed দেখতে পাবেন।' } };
    if (r.status === 'Pending' && r.teacher_response === 'Accepted' && !isMoney)
      return { kind: 'confirm', gid, mode: 'card', action: { en: 'Confirm it →', bn: 'নিশ্চিত করুন →' }, text: { en: `Your ${r.subject} class is free — tap Confirm Payment to confirm it.`, bn: `আপনার ${r.subject} ক্লাসটি ফ্রি — নিশ্চিত করতে Confirm Payment চাপুন।` } };
    if (r.status === 'Confirm' && !isNaN(start)) {
      if (inWindow) return { kind: 'join', gid, mode: 'join', action: { en: 'Join Class', bn: 'ক্লাসে যোগ দিন' }, text: { en: `Your ${r.subject} class is on now — join it.`, bn: `আপনার ${r.subject} ক্লাস এখন চলছে — যোগ দিন।` } };
      if (now < open) return { kind: 'starts', gid, mode: 'card', action: { en: 'See the class →', bn: 'ক্লাসটি দেখুন →' }, text: { en: `Your ${r.subject} class starts ${timeUntil(r.class_start)}.`, bn: `আপনার ${r.subject} ক্লাস শুরু হবে ${timeUntil(r.class_start)}।` } };
      return { kind: 'resolve', gid, mode: 'card', action: { en: 'Finish it →', bn: 'শেষ করুন →' }, text: { en: `Your ${r.subject} session is finished — mark it Done, or refund it with a reason. New requests and other classes stay paused until you do. The payment auto-releases to the teacher 7 days after the session.`, bn: `আপনার ${r.subject} সেশন শেষ — Done চিহ্নিত করুন, অথবা কারণসহ ফেরত চান। না করা পর্যন্ত নতুন রিকোয়েস্ট ও অন্য ক্লাস বন্ধ থাকবে। সেশনের ৭ দিন পর পেমেন্টটি নিজে থেকেই শিক্ষককে দেওয়া হবে।` } };
    }
    if (r.status === 'Confirm')
      return { kind: 'confirmed', gid, mode: 'card', action: card, text: { en: `Payment confirmed — your ${r.subject} class link will be ready at class time.`, bn: `পেমেন্ট নিশ্চিত — ${r.subject} ক্লাসের লিংক ক্লাসের সময় তৈরি হবে।` } };
    if (r.status === 'Ongoing') {
      if (inWindow) return { kind: 'join', gid, mode: 'join', action: { en: 'Join Class', bn: 'ক্লাসে যোগ দিন' }, text: { en: `Your ${r.subject} class is in progress — join it now.`, bn: `আপনার ${r.subject} ক্লাস চলছে — এখনই যোগ দিন।` } };
      return { kind: 'resolve', gid, mode: 'card', action: { en: 'Finish it →', bn: 'শেষ করুন →' }, text: { en: `Your ${r.subject} session is finished — mark it Done, or refund it with a reason. New requests and other classes stay paused until you do. The payment auto-releases to the teacher 7 days after the session.`, bn: `আপনার ${r.subject} সেশন শেষ — Done চিহ্নিত করুন, অথবা কারণসহ ফেরত চান। না করা পর্যন্ত নতুন রিকোয়েস্ট ও অন্য ক্লাস বন্ধ থাকবে। সেশনের ৭ দিন পর পেমেন্টটি নিজে থেকেই শিক্ষককে দেওয়া হবে।` } };
    }
    return null;
  }
  if (r.status === 'Pending' && r.teacher_response !== 'Accepted')
    return { kind: 'answer', gid, mode: 'card', action: { en: 'Answer it →', bn: 'উত্তর দিন →' }, text: { en: `New request — ${r.student_name || 'a student'} wants help with ${r.subject}. Accept or decline it.`, bn: `নতুন রিকোয়েস্ট — ${r.student_name || 'একজন শিক্ষার্থী'} ${r.subject}-এ সাহায্য চান। রাজি হোন বা না করুন।` } };
  if (r.status === 'Pending' && r.teacher_response === 'Accepted' && isMoney && !Number(r.verified))
    return { kind: 'waitpay', gid, mode: 'card', action: card, text: { en: `Waiting for ${r.student_name || 'the student'} to pay for the ${r.subject} class.`, bn: `${r.student_name || 'শিক্ষার্থী'}-র ${r.subject} ক্লাসের পেমেন্টের অপেক্ষায় আছি।` } };
  if (r.status === 'Pending' && r.teacher_response === 'Accepted')
    return { kind: 'waitconfirm', gid, mode: 'card', action: card, text: { en: `Waiting for ${r.student_name || 'the student'} to confirm the ${r.subject} class.`, bn: `${r.student_name || 'শিক্ষার্থী'}-র ${r.subject} ক্লাস নিশ্চিত করার অপেক্ষায় আছি।` } };
  if (r.status === 'Confirm' && !isNaN(start)) {
    if (inWindow) return { kind: 'join', gid, mode: 'join', action: { en: 'Join Class', bn: 'ক্লাসে যোগ দিন' }, text: { en: `Your ${r.subject} class with ${r.student_name || 'your student'} is on now — join it.`, bn: `আপনার ${r.student_name || 'শিক্ষার্থী'}-র সঙ্গে ${r.subject} ক্লাস এখন চলছে — যোগ দিন।` } };
    if (now < open) return { kind: 'starts', gid, mode: 'card', action: { en: 'See the class →', bn: 'ক্লাসটি দেখুন →' }, text: { en: `Your ${r.subject} class starts ${timeUntil(r.class_start)}.`, bn: `আপনার ${r.subject} ক্লাস শুরু হবে ${timeUntil(r.class_start)}।` } };
    return { kind: 'over', gid, mode: 'card', action: card, text: { en: `Your ${r.subject} class time is over — the student will mark Done.`, bn: `আপনার ${r.subject} ক্লাসের সময় শেষ — শিক্ষার্থী Done চিহ্নিত করবেন।` } };
  }
  if (r.status === 'Confirm')
    return { kind: 'confirmed', gid, mode: 'card', action: card, text: { en: `Payment received — your ${r.subject} class with ${r.student_name || 'your student'} is confirmed.`, bn: `পেমেন্ট পাওয়া গেছে — ${r.student_name || 'আপনার শিক্ষার্থী'}-র সঙ্গে ${r.subject} ক্লাস নিশ্চিত।` } };
  if (r.status === 'Ongoing') {
    if (inWindow) return { kind: 'join', gid, mode: 'join', action: { en: 'Join Class', bn: 'ক্লাসে যোগ দিন' }, text: { en: `Your ${r.subject} class is in progress — join it now.`, bn: `আপনার ${r.subject} ক্লাস চলছে — এখনই যোগ দিন।` } };
    return { kind: 'ongoing', gid, mode: 'card', action: card, text: { en: `Your ${r.subject} class is in progress — the student marks Done when it finishes.`, bn: `আপনার ${r.subject} ক্লাস চলছে — শেষ হলে শিক্ষার্থী Done চিহ্নিত করবেন।` } };
  }
  return null;
}
/* The banner looks at BOTH hats — anyone here can be a student and a
   teacher with the same account, so the most urgent thing wins whichever
   view is open, and its button switches to the right view first. */
const BANNER_PRIORITY = { resolve: 0, join: 1, answer: 2, pay: 3, confirm: 3, ongoing: 4, over: 5, starts: 6, verifying: 7, confirmed: 8, waitpay: 9, waitconfirm: 9, waiting: 9 };
function renderBanner(d) {
  const bar = $('doNowBanner'); if (!bar) return;
  const curTeacher = (localStorage.getItem('microedu_dash_view') || 'student') === 'teacher';
  if (!d) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
  const held = r => r.on_hold_until && new Date(r.on_hold_until) > new Date();
  const cands = [];
  for (const [list, teacher] of [[d.asStudent || [], false], [d.asTeacher || [], true]])
    for (const r of list) {
      if (!['Pending', 'Confirm', 'Ongoing'].includes(r.status) || held(r)) continue;
      const st = bannerState(r, teacher);
      if (st) cands.push({ ...st, view: teacher ? 'teacher' : 'student', prio: BANNER_PRIORITY[st.kind] ?? 9, start: r.class_start ? Date.parse(r.class_start) : Infinity });
    }
  cands.sort((a, b) => a.prio - b.prio || ((a.view === 'teacher') === curTeacher ? -1 : 1) || a.start - b.start);
  const st = cands[0];
  if (!st) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
  const sameView = (st.view === 'teacher') === curTeacher;
  const act = st.mode === 'join'
    ? `<button class="btn btn-orange btn-sm" type="button" onclick="joinClass('${esc(st.gid)}')">${esc(L(st.action))}</button>`
    : sameView
      ? `<a class="btn btn-primary btn-sm" href="#req-${esc(st.gid)}" onclick="flashReq(event,'${esc(st.gid)}')">${esc(L(st.action))}</a>`
      : `<button class="btn btn-primary btn-sm" type="button" onclick="goToReqView('${st.view}','${esc(st.gid)}')">${esc(L(st.action))}</button>`;
  bar.innerHTML = `<b>${st.view === 'teacher' ? '👩‍🏫' : '🎓'} ${esc(L(st.text))}</b> ${act}`;
  bar.classList.remove('hidden');
}
window.goToReqView = (view, gid) => { setDashView(view); setTimeout(() => goToReq(null, gid), 90); };
/* Badges on the As Student / As Teacher switch: how much is waiting
   under each hat, so a member who does both never misses the other side. */
function updateToggleBadges(d) {
  const set = (id, n) => { const el = $(id); if (!el) return; el.textContent = n; el.classList.toggle('hidden', !n); };
  if (!d) { set('togStudentBadge', 0); set('togTeacherBadge', 0); return; }
  const held = r => r.on_hold_until && new Date(r.on_hold_until) > new Date();
  set('togStudentBadge', (d.asStudent || []).filter(r => !held(r) && studentGroup(r) === 0).length);
  set('togTeacherBadge', (d.asTeacher || []).filter(r => r.status === 'Pending' && !held(r) && r.teacher_response !== 'Accepted' && r.teacher_response !== 'Declined').length);
}
let lastMineData = null;
function flowStage(r) {
  if (r.status === 'Done') return 6;
  if (r.status === 'Ongoing') return 4;
  if (r.status === 'Confirm') return 3;
  if (r.teacher_response === 'Accepted') return 2;
  return 1;
}
function renderFlow(d) {
  const card = $('flowCard'); if (!card) return;
  const teacher = (localStorage.getItem('microedu_dash_view') || 'student') === 'teacher';
  const list = d ? (teacher ? d.asTeacher : d.asStudent) || [] : [];
  const active = list.filter(r => ['Pending', 'Confirm', 'Ongoing'].includes(r.status) && !(r.on_hold_until && new Date(r.on_hold_until) > new Date()));
  const r = active[0];
  if (!r) { card.classList.add('hidden'); $('flowSteps').innerHTML = ''; setText('flowFor', ''); return; }
  const cur = flowStage(r);
  const lang = curLang();
  const who = teacher ? r.student_name : r.teacher_name;
  setText('flowFor', `GID: ${r.gid} · ${r.subject} — ${r.topic}` + (who ? ` · ${teacher ? 'Student' : 'Teacher'}: ${who}` : ''));
  const reqLink = `#req-${r.gid}`;
  const lastHref = teacher ? '#walletCard' : (r.pay_with === 'time' || Number(r.amount_bdt) === 0 ? '#tbBalance' : reqLink);
  const hrefs = [reqLink, reqLink, reqLink, reqLink, reqLink, lastHref];
  $('flowSteps').innerHTML = FLOW_STEPS.map((s, i) => {
    const cls = i < cur ? 'done' : i === cur ? 'now' : '';
    const mark = i < cur ? '✓ ' : (i === cur ? '● ' : '');
    const click = hrefs[i].startsWith('#req-') ? ` onclick="flashReq(event,'${esc(r.gid)}')"` : '';
    return `<a class="flow-step ${cls}" href="${hrefs[i]}"${click} title="${esc(s.en)}"><span class="flow-n">${i + 1}</span><span>${mark}${esc(s[lang])}</span></a>`;
  }).join('<span class="flow-arrow">→</span>');
  const all = $('flowAllLink');
  if (all) { all.href = teacher ? '#reqToMeCard' : '#myReqCard'; all.textContent = lang === 'bn' ? BN[teacher ? 'flowAllToMe' : 'flowAllReq'] : (teacher ? 'All requests to me →' : 'All my requests →'); }
  card.classList.remove('hidden');
}
/* Jump to a request card from a flow step and flash it, so the member
   lands exactly on the activity that step is about. */
window.flashReq = (ev, gid) => {
  const el = document.getElementById('req-' + gid);
  if (!el) return;
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 2800);
};
function escrowLine(r) {
  if (r.pay_with === 'time') {
    const t = { 'Held': ['held', L({ en: 'Time credit reserved with microedu', bn: 'টাইম ক্রেডিট microedu-র কাছে সংরক্ষিত' })], 'Released': ['released', L({ en: 'Time credit given to the teacher', bn: 'টাইম ক্রেডিট শিক্ষককে দেওয়া হয়েছে' })], 'Refunded': ['refunded', L({ en: 'Time credit returned', bn: 'টাইম ক্রেডিট ফেরত দেওয়া হয়েছে' })] }[r.escrow_status] || ['unpaid', L({ en: 'Time credit not reserved yet', bn: 'টাইম ক্রেডিট এখনো সংরক্ষিত নয়' })];
    return `<span class="escrow ${t[0]}">⏳ ${fmtMins(Math.round((Number(r.hours) || 1) * 60))} · ${t[1]}</span>`;
  }
  if (Number(r.amount_bdt) === 0) {
    return r.escrow_status === 'Released'
      ? `<span class="escrow released">🎁 ${L({ en: 'Free class — teacher earned', bn: 'ফ্রি ক্লাস — শিক্ষক পেয়েছেন' })} ${fmtMins(Math.round((Number(r.hours) || 1) * 60))} ${L({ en: 'time credit', bn: 'টাইম ক্রেডিট' })}</span>`
      : `<span class="escrow held">🎁 ${L({ en: 'Free class — no payment needed', bn: 'ফ্রি ক্লাস — পেমেন্ট লাগবে না' })}</span>`;
  }
  /* TrxID submitted but not yet verified: say so, instead of the
     confusing "Not paid yet" next to the verifying message. */
  if (r.trxid && !Number(r.verified) && !Number(r.rejected) && r.status !== 'Done')
    return `<span class="escrow held">🧾 BDT ${r.amount_bdt} · ${L({ en: 'Payment submitted — microedu is verifying it', bn: 'পেমেন্ট জমা হয়েছে — microedu যাচাই করছে' })}</span>`;
  const m = { 'Held': ['held', L({ en: 'Paid — held safely with microedu', bn: 'পেমেন্ট হয়েছে — microedu-র কাছে নিরাপদে আছে' })], 'Released': ['released', Number(r.auto_released) ? L({ en: 'Released to the teacher (auto-released after 7 days)', bn: 'শিক্ষককে দেওয়া হয়েছে (৭ দিন পর নিজে থেকে)' }) : L({ en: 'Released to the teacher', bn: 'শিক্ষককে দেওয়া হয়েছে' })], 'Refunded': ['refunded', L({ en: 'Refunded to the student', bn: 'ছাত্রকে ফেরত দেওয়া হয়েছে' })] }[r.escrow_status] || ['unpaid', L({ en: 'Not paid yet', bn: 'এখনো পেমেন্ট হয়নি' })];
  return `<span class="escrow ${m[0]}">💰 BDT ${r.amount_bdt} · ${m[1]}</span>`;
}
/* Dashboard order: what needs the member NOW comes first, then what is
   coming up, then what is finished — grouped under plain headings so a
   long list still reads in seconds. */
function joinOpenNow(r) {
  if (!['Confirm', 'Ongoing'].includes(r.status)) return false;
  if (!r.class_start) return true;
  const start = new Date(r.class_start).getTime();
  if (isNaN(start)) return true;
  const ext = r.extension_status === 'Approved' ? Number(r.extension_minutes || 0) : 0;
  const closes = start + ((Number(r.hours) || 1) * 60 + 30 + ext) * 60000;
  const now = Date.now();
  return now >= start - 15 * 60000 && now <= closes;
}
function sessionEnded(r) {
  if (!['Confirm', 'Ongoing'].includes(r.status) || !r.class_start) return false;
  const start = new Date(r.class_start).getTime();
  if (isNaN(start)) return false;
  const ext = r.extension_status === 'Approved' ? Number(r.extension_minutes || 0) : 0;
  return Date.now() > start + ((Number(r.hours) || 1) * 60 + 30 + ext) * 60000;
}
/* When an unclosed finished session auto-releases to the teacher:
   session end + 7 days. */
function autoReleaseDate(r) {
  const start = Date.parse(r.class_start || '');
  if (isNaN(start)) return '';
  const mins = (Number(r.hours) || 1) * 60 + 30 + (r.extension_status === 'Approved' ? (Number(r.extension_minutes) || 0) : 0);
  return new Date(start + mins * 60000 + 7 * 86400000).toLocaleDateString(curLang() === 'bn' ? 'bn-BD' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
function studentGroup(r) {
  const isMoney = r.pay_with !== 'time' && Number(r.amount_bdt) > 0;
  if (sessionEnded(r)) return 0;                                           /* finished session: Done or refund-with-reason first */
  if (r.status === 'Ongoing') return 0;                                    /* in class / mark Done */
  if (joinOpenNow(r)) return 0;                                            /* join now */
  if (r.status === 'Pending' && r.teacher_response === 'Accepted' && (!isMoney || (!Number(r.verified) && !r.trxid))) return 0; /* pay / confirm now */
  /* Done classes go straight to the archive — rating stays available on
     the card there, but never holds the class in "Needs you now". */
  if (['Pending', 'Confirm'].includes(r.status)) return 1;                 /* upcoming & waiting */
  return 2;                                                                /* finished */
}
function teacherGroup(r) {
  const held = !!(r.on_hold_until && new Date(r.on_hold_until) > new Date());
  if (r.status === 'Pending' && (r.teacher_response || 'Waiting') === 'Waiting' && !held) return 0; /* answer now */
  if (r.status === 'Ongoing' || joinOpenNow(r)) return 1;                  /* teach now */
  if (['Pending', 'Confirm'].includes(r.status)) return 2;                 /* upcoming */
  return 3;                                                                /* finished */
}
function sortReqs(list) {
  return [...list].sort((a, b) => {
    const ta = a.class_start ? new Date(a.class_start).getTime() : Infinity;
    const tb = b.class_start ? new Date(b.class_start).getTime() : Infinity;
    if (ta !== tb) return ta - tb;
    return (b.id || 0) - (a.id || 0);
  });
}
function groupedHtml(list, groupOf, titles, renderFn, emptyHtml) {
  if (!list.length) return emptyHtml;
  const groups = titles.map(() => []);
  for (const r of list) groups[groupOf(r)].push(r);
  return groups.map((g, i) => g.length
    ? `<h4 class="req-group-title">${esc(L(titles[i]))} <span class="muted">(${g.length})</span></h4>` + sortReqs(g).map(renderFn).join('')
    : '').join('');
}
async function loadMine() {
  if (!token) return;
  if (!lastMineData) { setHtml('myRequests', skeletonHtml(2)); setHtml('teacherReqs', skeletonHtml(2)); }
  try { const d = await api('/api/my-requests'); renderMine(d); } catch (e) { /* not signed in */ }
}
/* New-member checklist: three small steps to a complete start. Hides
   itself when everything is done, and can be dismissed. */
function renderChecklist(d) {
  const el = $('checklistCard'); if (!el || !me) return;
  let dismissed = false;
  try { dismissed = !!localStorage.getItem('microedu_checklist_dismissed'); } catch (e) { /* ignore */ }
  const hasPhoto = !!(me.photo_data);
  const hasClass = ((d && d.asStudent) || []).length > 0;
  const isTeacher = !!(window.myCv && Number(window.myCv.teacher_ready || 0));
  const hasAvail = !!(window.myCv && window.myCv.avail_days);
  const steps = [
    { done: hasPhoto, text: L({ en: 'Add your profile picture', bn: 'প্রোফাইল ছবি যোগ করুন' }), act: `<button class="btn btn-ghost btn-sm" type="button" onclick="scrollToProfile()">${esc(L({ en: 'Add photo', bn: 'ছবি যোগ করুন' }))}</button>` },
    { done: hasClass, text: L({ en: 'Book your first class', bn: 'প্রথম ক্লাস বুক করুন' }), act: `<button type="button" class="btn btn-ghost btn-sm" onclick="scrollToFind()">${esc(L({ en: 'Find a teacher', bn: 'শিক্ষক খুঁজুন' }))}</button>` },
    { done: isTeacher && hasAvail, text: isTeacher ? L({ en: 'Set the days you can teach', bn: 'কোন কোন দিন পড়াতে পারবেন ঠিক করুন' }) : L({ en: 'Want to teach? Complete your teacher profile', bn: 'পড়াতে চান? শিক্ষক প্রোফাইল সম্পূর্ণ করুন' }), act: `<button class="btn btn-ghost btn-sm" type="button" onclick="editTeacherProfile()">${esc(L({ en: 'Teacher profile', bn: 'শিক্ষক প্রোফাইল' }))}</button>` },
  ];
  const allDone = steps.every(s => s.done);
  if (dismissed || allDone) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  el.innerHTML = `<h3>🚀 ${esc(L({ en: 'Get started on microedu', bn: 'microedu-তে শুরু করুন' }))}</h3><ul class="checklist">${steps.map(s => `<li class="${s.done ? 'done' : ''}"><span>${s.done ? '✅' : '⬜'} ${esc(s.text)}</span>${s.done ? '' : s.act}</li>`).join('')}</ul><p><button class="btn btn-ghost btn-sm" type="button" onclick="dismissChecklist()">${esc(L({ en: 'Hide this', bn: 'এটি লুকান' }))}</button></p>`;
}
window.dismissChecklist = () => { try { localStorage.setItem('microedu_checklist_dismissed', '1'); } catch (e) { /* ignore */ } const el = $('checklistCard'); if (el) el.classList.add('hidden'); };
/* My learning: a small record of progress, computed from the member's
   own finished classes. */
function renderLearning(d) {
  const el = $('learningCard'); if (!el) return;
  const done = ((d && d.asStudent) || []).filter(r => r.status === 'Done');
  if (!done.length) { el.classList.add('hidden'); return; }
  const hours = done.reduce((s, r) => s + (Number(r.hours) || 0), 0);
  const topics = [...new Set(done.map(r => r.subject + ' — ' + r.topic))];
  const teachers = new Set(done.map(r => r.teacher_id)).size;
  const weeks = new Set(done.map(r => { const t = Date.parse(r.class_start || r.created_at || ''); if (isNaN(t)) return null; const dt = new Date(t); dt.setHours(0, 0, 0, 0); dt.setDate(dt.getDate() - ((dt.getDay() + 1) % 7)); return dt.getTime(); }).filter(x => x !== null));
  let streak = 0; const cur = new Date(); cur.setHours(0, 0, 0, 0); cur.setDate(cur.getDate() - ((cur.getDay() + 1) % 7));
  while (weeks.has(cur.getTime())) { streak++; cur.setDate(cur.getDate() - 7); }
  el.classList.remove('hidden');
  el.innerHTML = `<h3>📚 ${esc(L({ en: 'My learning', bn: 'আমার শেখা' }))}</h3><div class="learn-grid"><div class="learn-stat"><b>${done.length}</b><span>${esc(L({ en: 'classes done', bn: 'ক্লাস শেষ' }))}</span></div><div class="learn-stat"><b>${Math.round(hours * 10) / 10}h</b><span>${esc(L({ en: 'learning time', bn: 'শেখার সময়' }))}</span></div><div class="learn-stat"><b>${teachers}</b><span>${esc(L({ en: 'teachers', bn: 'শিক্ষক' }))}</span></div><div class="learn-stat"><b>${streak} 🔥</b><span>${esc(L({ en: 'week streak', bn: 'সপ্তাহের ধারা' }))}</span></div></div><p class="muted">${esc(L({ en: 'Topics learned: ', bn: 'শেখা টপিক: ' }))}${topics.slice(0, 6).map(esc).join(' · ')}${topics.length > 6 ? ' …' : ''}</p>`;
}
/* Renders the request lists from data already in hand — split out so a
   language switch can redraw instantly without waiting for a refetch. */

function statusLabelFor(r, side) {
  if (r.status === 'Done') return '✅ ' + L({ en: 'Done', bn: 'শেষ' });
  if (r.status === 'Cancelled') return '✖ ' + L({ en: 'Cancelled', bn: 'বাতিল' });
  if (typeof sessionEnded === 'function' && sessionEnded(r)) return '⏳ ' + L({ en: 'Mark Done', bn: 'Done চিহ্নিত করুন' });
  if ((typeof joinOpenNow === 'function' && joinOpenNow(r)) || r.status === 'Ongoing') return '🎥 ' + L({ en: 'Join class', bn: 'ক্লাসে যোগ দিন' });
  if (side === 'teacher' && r.status === 'Pending' && (r.teacher_response || 'Waiting') === 'Waiting') return '🆕 ' + L({ en: 'Answer now', bn: 'এখনই উত্তর দিন' });
  if (side === 'student' && r.status === 'Pending' && r.teacher_response === 'Accepted') return '💳 ' + L({ en: 'Pay now', bn: 'এখনই পেমেন্ট' });
  if (r.status === 'Pending') return '⏳ ' + L({ en: 'Waiting', bn: 'অপেক্ষায়' });
  if (r.status === 'Confirm') return '📅 ' + L({ en: 'Class booked', bn: 'ক্লাস বুক হয়েছে' });
  return r.status;
}
/* Profile top: all running support, both hats. Tap -> flow chart. */
function renderRunning(d) {
  const el = $('runningCard'); if (!el) return;
  const active = r => ['Pending', 'Confirm', 'Ongoing'].includes(r.status) && !(r.status === 'Pending' && r.on_hold_until && new Date(r.on_hold_until) > new Date());
  const rows = [
    ...(d.asStudent || []).filter(active).map(r => ({ r, side: 'student' })),
    ...(d.asTeacher || []).filter(active).map(r => ({ r, side: 'teacher' })),
  ].sort((a, b) => new Date(b.r.created_at) - new Date(a.r.created_at));
  if (!rows.length) {
    el.innerHTML = `<div class="card narrow running-card"><h3>▶ ${esc(L({ en: 'Running support', bn: 'চলমান সাপোর্ট' }))}</h3><p class="muted">${esc(L({ en: 'Nothing running now. As student: go to Student tab, select a teacher, click request — it will show here. As teacher: student requests will show here.', bn: 'এখন কিছু চলছে না। ছাত্র হিসেবে: Student ট্যাবে গিয়ে শিক্ষক বেছে রিকোয়েস্ট করুন — এখানে দেখা যাবে। শিক্ষক হিসেবে: ছাত্রদের রিকোয়েস্ট এখানে আসবে।' }))}</p></div>`;
    return;
  }
  el.innerHTML = `<div class="card narrow running-card"><h3>▶ ${esc(L({ en: 'Running support', bn: 'চলমান সাপোর্ট' }))} (${rows.length})</h3>
    <p class="muted">${esc(L({ en: 'Tap any running task to open its flow chart.', bn: 'যেকোনো চলমান কাজে চাপ দিলে তার ফ্লো চার্ট খুলবে।' }))}</p>
    <div class="running-list">${rows.map(({ r, side }) => {
      const who = side === 'student' ? r.teacher_name : r.student_name;
      const role = side === 'student' ? '🎓 ' + L({ en: 'I am student', bn: 'আমি ছাত্র' }) : '👩‍🏫 ' + L({ en: 'I am teacher', bn: 'আমি শিক্ষক' });
      return `<button type="button" class="running-row" onclick="goToTask('${side}', '${esc(r.gid)}')">
        <span class="eng-ava">${esc((who || '?').trim().charAt(0).toUpperCase())}</span>
        <span class="eng-main"><span class="eng-name">${esc(who || '')} · ${esc(r.subject)}</span>
        <span class="eng-sub">${esc(role)} · ${esc(r.topic || '')} · ${esc(r.gid)}</span></span>
        <span class="eng-status">${esc(statusLabelFor(r, side))}</span></button>`;
    }).join('')}</div></div>`;
}
window.goToTask = (side, gid) => {
  try { sessionStorage.setItem('microedu_task_' + side, String(gid)); } catch (e) { /* ignore */ }
  showTab(side);
  if (lastMineData) renderMine(lastMineData);
  setTimeout(() => { const el = $(side === 'student' ? 'studentTaskDetail' : 'teacherTaskDetail'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 120);
};
function guideHtml(side) {
  let dismissed = false;
  try { dismissed = !!localStorage.getItem('microedu_guide_' + side); } catch (e) { /* ignore */ }
  if (dismissed) return '';
  const steps = side === 'student' ? [
    ['1️⃣', L({ en: 'Write what you need help with, tap “Show teachers”', bn: 'কী সাহায্য দরকার লিখুন, “শিক্ষক দেখুন” চাপুন' })],
    ['2️⃣', L({ en: 'Select a teacher — your request goes to that teacher', bn: 'একজন শিক্ষক বেছে নিন — অনুরোধ শিক্ষকের কাছে যাবে' })],
    ['3️⃣', L({ en: 'Teacher accepts → pay by bKash (money held safely by microedu)', bn: 'শিক্ষক রাজি হলে bKash-এ পেমেন্ট করুন (টাকা microedu-র কাছে নিরাপদে থাকবে)' })],
    ['4️⃣', L({ en: 'Tap “Join Class” at class time. After class, tap “Done”', bn: 'ক্লাসের সময় “ক্লাসে যোগ দিন” চাপুন। ক্লাস শেষে “Done” চাপুন' })],
  ] : [
    ['1️⃣', L({ en: 'A student request appears here as a task', bn: 'ছাত্রের অনুরোধ এখানে কাজ হিসেবে আসবে' })],
    ['2️⃣', L({ en: 'Open the task, tap “Accept” if you can teach', bn: 'কাজটি খুলুন, পড়াতে পারলে “Accept” চাপুন' })],
    ['3️⃣', L({ en: 'Student pays microedu — money held safely', bn: 'ছাত্র microedu-কে পেমেন্ট করবে — টাকা নিরাপদে থাকবে' })],
    ['4️⃣', L({ en: 'Tap “Join Class”, teach, get paid after student taps “Done”', bn: '“ক্লাসে যোগ দিন” চাপুন, পড়ান, ছাত্র “Done” চাপলেই টাকা পাবেন' })],
  ];
  return `<div class="card guide-card"><h3>👋 ${esc(side === 'student'
    ? L({ en: 'How to learn — 4 easy steps', bn: 'কীভাবে শিখবেন — ৪টি সহজ ধাপ' })
    : L({ en: 'How to teach — 4 easy steps', bn: 'কীভাবে পড়াবেন — ৪টি সহজ ধাপ' }))}</h3>
    <ol class="guide-steps">${steps.map(([n, t]) => `<li><span>${n}</span> ${esc(t)}</li>`).join('')}</ol>
    <p><button class="btn btn-ghost btn-sm" type="button" onclick="dismissGuide('${side}')">${esc(L({ en: 'Got it, hide this', bn: 'বুঝেছি, এটি লুকান' }))}</button></p></div>`;
}
async function loadVideoAdmin() {
  const el = $('videoAdmin'); if (!el) return;
  try {
    const d = await api('/api/admin/video');
    el.innerHTML = d.daily_set
      ? `<p>✅ <b>Daily video is ON</b> (key ${esc(d.hint)}) — students & teachers enter directly, no login. Screen share inside class.</p>
         <p><button class="btn btn-ghost btn-sm" type="button" onclick="saveVideoKey('')">Turn off (back to Jitsi)</button></p><div class="msg" id="videoMsg"></div>`
      : `<p class="muted">Video now uses Jitsi (teacher must log in with Google each class). To switch to <b>direct entry, no login</b>:</p>
         <ol class="guide-steps">
           <li><span>1️⃣</span> Go to <a href="https://dashboard.daily.co/signup" target="_blank" rel="noopener"><b>dashboard.daily.co/signup</b></a> — free signup, <b>no card</b>. Do NOT add any card later.</li>
           <li><span>2️⃣</span> In Daily dashboard, open <b>Developers → API keys</b>, copy the key.</li>
           <li><span>3️⃣</span> Paste it here and tap Save. Done — every class gets its own private room.</li>
         </ol>
         <p style="display:flex;gap:8px;flex-wrap:wrap"><input id="dailyKey" type="password" placeholder="Paste Daily API key" style="flex:1;min-width:200px">
         <button class="btn btn-primary btn-sm" type="button" onclick="saveVideoKey(document.getElementById('dailyKey').value)">Save & turn ON</button></p>
         <div class="msg" id="videoMsg"></div>`;
  } catch (e) { el.innerHTML = '<p class="muted">' + esc(e.message) + '</p>'; }
}
window.saveVideoKey = async key => {
  try { await api('/api/admin/video', { method: 'POST', body: JSON.stringify({ key }) }); loadVideoAdmin(); }
  catch (e) { const m = $('videoMsg'); if (m) m.textContent = '❌ ' + e.message; }
};
window.dismissGuide = side => { try { localStorage.setItem('microedu_guide_' + side, '1'); } catch (e) { /* ignore */ } if (lastMineData) renderMine(lastMineData); };
function renderMine(d) {
  renderRunning(d);
  refreshTeacherLists();
  setHtml('studentGuide', guideHtml('student'));
  setHtml('teacherGuide', guideHtml('teacher'));
    const render = (r, mine) => {
      const btns = [];
      const stepBtns = { accept: [], pay: [], join: [], session: [], done: [] };
      const resp = r.teacher_response || 'Waiting';
      /* On hold: the student chose another teacher for this same help;
         these stay inactive for a day, then open again. */
      const held = !!(r.on_hold_until && new Date(r.on_hold_until) > new Date());
      const holdLine = held && r.status === 'Pending'
        ? `<p><span class="escrow held">⏸ ${L({ en: 'On hold for a day — the student is trying another teacher for this help first. It opens again if that does not work out.', bn: 'এক দিনের জন্য হোল্ডে আছে — ছাত্র প্রথমে অন্য শিক্ষককে চেষ্টা করছেন। সেটা না হলে এটি আবার খুলবে।' })}</span></p>` : '';
      /* The teacher's answer to this request, shown to both sides. */
      const respLine = r.status === 'Cancelled' && resp === 'Declined'
        ? `<p><span class="escrow refunded">❌ ${L({ en: 'The teacher declined this request', bn: 'শিক্ষক এই রিকোয়েস্টটি গ্রহণ করেননি' })}</span></p>`
        : resp === 'Accepted'
          ? `<p><span class="escrow released">✅ ${L({ en: 'Teacher accepted — willing to give this service', bn: 'শিক্ষক রাজি হয়েছেন — এই সেবা দিতে প্রস্তুত' })}</span></p>`
          : r.status === 'Pending'
            ? `<p><span class="escrow held">⏳ ${L({ en: 'Waiting for the teacher to accept', bn: 'শিক্ষকের রাজি হওয়ার অপেক্ষায়' })}</span></p>`
            : '';
      if (mine === 'teacher' && r.status === 'Pending' && resp === 'Waiting' && !held) {
        stepBtns.accept.push(`<button class="btn btn-primary btn-sm" onclick="respondReq('${r.gid}','Accepted')">✅ ${L({ en: 'Accept — I will teach this', bn: 'রাজি — আমি পড়াব' })}</button>`);
        stepBtns.accept.push(`<button class="btn btn-ghost btn-sm" onclick="respondReq('${r.gid}','Declined')">${L({ en: 'Decline', bn: 'রাজি নই' })}</button>`);
      }
      /* Payment can only be confirmed after the teacher has accepted.
         Money classes go through the bKash box below (TrxID + microedu
         verification); free and time-bank classes confirm directly. */
      const isMoney = r.pay_with !== 'time' && Number(r.amount_bdt) > 0;
      if (mine === 'student' && r.status === 'Pending' && resp === 'Accepted' && !isMoney) stepBtns.pay.push(`<button class="btn btn-primary btn-sm" onclick="advance('${r.gid}','Confirm')">${L({ en: 'Confirm Payment', bn: 'পেমেন্ট নিশ্চিত করুন' })}</button>`);
      let payBox = '';
      /* The bKash box shows until the payment is verified — including on
         bookings that reached Confirm under the old one-click flow, so a
         student can never be stuck without a way to pay. */
      if (mine === 'student' && resp === 'Accepted' && isMoney && !Number(r.verified) && ['Pending', 'Confirm'].includes(r.status)) {
        if (r.trxid && !r.rejected) {
          payBox = `<div class="pay-box"><p>🧾 <b>${esc(L({ en: 'bKash payment submitted', bn: 'bKash পেমেন্ট জমা দেওয়া হয়েছে' }))}</b> — TrxID: <b>${esc(r.trxid)}</b>${r.sender ? ' · From: ' + esc(r.sender) : ''}<br><span class="muted">${esc(L({ en: 'Verifying — microedu checks the TrxID before the class. You will see Payment Confirmed here.', bn: 'যাচাই চলছে — ক্লাসের আগে microedu TrxID যাচাই করছে। এখানেই Payment Confirmed দেখতে পাবেন।' }))}</span></p></div>`;
        } else {
          /* Copy buttons beside the bKash number and the exact amount;
             the sender number comes pre-filled from the member's own
             profile and can still be edited (1.4). */
          const senderVal = (me && (me.mobile || me.phone)) || '';
          const guide = `<ol class="bkash-steps"><li>${esc(L({ en: 'Open bKash → Send Money', bn: 'bKash খুলুন → Send Money' }))}</li><li>${esc(L({ en: 'Send the exact amount to the microedu number above', bn: 'উপরের microedu নম্বরে ঠিক এই অংক পাঠান' }))}</li><li>${esc(L({ en: 'Copy the TrxID from the success screen and paste it below', bn: 'সফল স্ক্রিন থেকে TrxID কপি করে নিচে বসান' }))}</li></ol><p class="muted">⏱️ ${esc(L({ en: 'microedu usually verifies within 2 hours (9am–10pm). Your class opens only after verification.', bn: 'microedu সাধারণত ২ ঘণ্টার মধ্যে যাচাই করে (সকাল ৯টা–রাত ১০টা)। যাচাইয়ের পরই ক্লাস খুলবে।' }))}</p>`;
          payBox = `<div class="pay-box"><p>💳 <b>${esc(L({ en: 'Pay BDT ' + r.amount_bdt + ' by bKash', bn: 'bKash-এ ' + r.amount_bdt + ' টাকা পাঠান' }))}</b> <button type="button" class="btn btn-ghost btn-sm" onclick="copyText('${r.amount_bdt}', this)">📋 ${esc(L({ en: 'Copy amount', bn: 'টাকার অংক কপি করুন' }))}</button><br>${esc(L({ en: 'To microedu: ', bn: 'microedu-র নম্বরে: ' }))}<b>01729-071571</b> <button type="button" class="btn btn-ghost btn-sm" onclick="copyText('01729-071571', this)">📋 ${esc(L({ en: 'Copy number', bn: 'নম্বর কপি করুন' }))}</button></p>${guide}${r.rejected ? '<p><span class="escrow refunded">❌ microedu could not verify the last TrxID — please check it and submit again.</span></p>' : ''}<p style="display:flex;gap:8px;flex-wrap:wrap"><input id="trx-${r.gid}" placeholder="bKash TrxID" style="flex:1;min-width:150px" oninput="trxCheck('${r.gid}')"><input id="snd-${r.gid}" data-sender-input placeholder="${esc(L({ en: 'Your bKash number', bn: 'আপনার bKash নম্বর' }))}" value="${esc(senderVal)}" style="flex:1;min-width:140px"><button class="btn btn-primary btn-sm" onclick="submitTrx('${r.gid}')">Submit TrxID</button></p><p class="trx-hint" id="trx-hint-${r.gid}"></p></div>`;
        }
      }
      /* Only the student moves the class forward (Start, then Mark Done —
         Done is what releases the held payment to the teacher). */
      if (mine === 'student' && r.status === 'Confirm' && (!isMoney || Number(r.verified))) stepBtns.session.push(`<button class="btn btn-primary btn-sm" onclick="advance('${r.gid}','Ongoing')">▶️ ${L({ en: 'Start class', bn: 'ক্লাস শুরু করুন' })}</button>`);
      if (mine === 'student' && (r.status === 'Ongoing' || (r.status === 'Confirm' && sessionEnded(r)))) stepBtns.done.push(`<button class="btn btn-primary btn-sm" onclick="advance('${r.gid}','Done')">✔️ ${L({ en: 'Mark Done', bn: 'শেষ হয়েছে' })}</button>`);
      if (['Confirm', 'Ongoing'].includes(r.status) && (!isMoney || Number(r.verified) || r.status === 'Ongoing')) stepBtns.join.push(`<button class="btn btn-orange btn-sm" onclick="joinClass('${r.gid}')">🎥 ${L({ en: 'Join Class', bn: 'ক্লাসে যোগ দিন' })}</button><a class="btn btn-ghost btn-sm" href="devicetest">📷 ${L({ en: 'Test camera & mic', bn: 'ক্যামেরা ও মাইক পরীক্ষা' })}</a>`);
      if (['Confirm', 'Ongoing'].includes(r.status) && r.extension_status !== 'Requested') stepBtns.join.push(`<button class="btn btn-ghost btn-sm" onclick="extendReq('${r.gid}')">⏱️ ${L({ en: 'Request +30 min', bn: '+৩০ মিনিট চান' })}</button>`);
      if (mine === 'student' && r.escrow_status === 'Held' && r.status !== 'Done') stepBtns.done.push(`<button class="btn btn-ghost btn-sm" onclick="toggleRefund('${r.gid}')">${isMoney ? L({ en: 'Problem? Refund with reason', bn: 'সমস্যা? কারণসহ ফেরত চান' }) : L({ en: 'Class problem? Cancel with reason', bn: 'ক্লাসে সমস্যা? কারণসহ বাতিল করুন' })}</button>`);
      const refundBox = (mine === 'student' && r.escrow_status === 'Held' && r.status !== 'Done')
        ? `<div class="refund-box hidden" id="refund-box-${esc(r.gid)}"><p><b>${esc(L({ en: 'Why do you want a refund?', bn: 'কেন ফেরত চান?' }))}</b> <span class="muted">${esc(L({ en: 'microedu and your teacher will see this reason.', bn: 'microedu ও আপনার শিক্ষক এই কারণটি দেখবেন।' }))}</span></p><p style="display:flex;gap:8px;flex-wrap:wrap"><input id="refund-reason-${esc(r.gid)}" placeholder="${esc(L({ en: 'e.g. Teacher did not join the class', bn: 'যেমন: শিক্ষক ক্লাসে যোগ দেননি' }))}" style="flex:1;min-width:180px"><button class="btn btn-primary btn-sm" type="button" onclick="submitRefund('${esc(r.gid)}')">${esc(L({ en: 'Send refund request', bn: 'ফেরতের অনুরোধ পাঠান' }))}</button></p></div>` : '';
      const resolveLine = (mine === 'student' && sessionEnded(r))
        ? `<p class="resolve-line">⏳ <b>${esc(L({ en: 'Session finished — mark Done, or refund with a reason.', bn: 'সেশন শেষ — Done চিহ্নিত করুন, অথবা কারণসহ ফেরত চান।' }))}</b> ${esc(L({ en: 'New requests and other classes stay paused until you do.', bn: 'না করা পর্যন্ত নতুন রিকোয়েস্ট ও অন্য ক্লাস বন্ধ থাকবে।' }))} ${esc(L({ en: 'If you do nothing, the payment releases to the teacher automatically on', bn: 'কিছু না করলে পেমেন্টটি নিজে থেকেই শিক্ষককে দেওয়া হবে' }))} <b>${esc(autoReleaseDate(r))}</b>.</p>` : '';
      /* Manual remove: a student can withdraw a still-pending request;
         finished cards can be removed from this member's own dashboard
         (the record stays with microedu for wallet/rating history). */
      /* Delete task at any moment (12 Dec 2026) — replaces the old
         cancel/remove pair: live bookings cancel with refund, finished
         classes leave your view. Either side, any status. */
      btns.push(`<button class="btn btn-ghost btn-sm btn-danger" onclick="deleteTaskUi('${r.gid}')">🗑 ${L({ en: 'Delete task', bn: 'কাজটি মুছুন' })}</button>`);
      if (mine === 'student' && ['Done', 'Cancelled'].includes(r.status)) btns.push(`<button class="btn btn-primary btn-sm" onclick="toggleRebook('${r.gid}')">🔁 ${L({ en: 'Book again', bn: 'আবার বুক করুন' })}</button>`);
      /* One-tap rating after Done (2.2): stars right on the request card
         — tap a rating, one optional line, submit once. A rating already
         given shows instead, and can be changed by tapping again below. */
      let rateBox = '';
      if (mine === 'student' && r.status === 'Done') {
        if (r.my_rating) {
          rateBox = `<div class="rate-box"><p class="muted">${esc(L({ en: 'You rated this class', bn: 'আপনি এই ক্লাসটি রেট করেছেন' }))} ${'★'.repeat(Number(r.my_rating))}${'☆'.repeat(5 - Number(r.my_rating))}${r.my_rating_comment ? ' — “' + esc(r.my_rating_comment) + '”' : ''}</p></div>`;
        } else {
          rateBox = `<div class="rate-box"><p><b>${esc(L({ en: 'How was this class? Tap a star:', bn: 'ক্লাসটি কেমন ছিল? একটি স্টার চাপুন:' }))}</b></p><div class="stars" id="rate-${esc(r.gid)}">${[1, 2, 3, 4, 5].map(v => `<span data-v="${v}" onclick="rateStars('${esc(r.gid)}', ${v})">★</span>`).join('')}</div><p style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><input id="rate-comment-${esc(r.gid)}" placeholder="${esc(L({ en: 'One line (optional)', bn: 'এক লাইন (ঐচ্ছিক)' }))}" style="flex:1;min-width:150px"><button class="btn btn-primary btn-sm" onclick="submitRating('${esc(r.gid)}')">${esc(L({ en: 'Submit rating', bn: 'রেটিং জমা দিন' }))}</button></p></div>`;
        }
      }
      const who = mine === 'teacher' ? `<br>👤 From: <b>${esc(r.student_name || 'A student')}</b>` : `<br>👤 Teacher: <b>${esc(r.teacher_name || '')}</b>`;
      const details = [r.level, r.chapter].filter(Boolean).map(x => esc(x)).join(' · ');
      const sent = r.created_at ? `<br>🕐 Sent: ${esc(fmtWhen(r.created_at))}` : '';
      const when = (r.class_start ? `<br>🗓️ Class: ${esc(new Date(r.class_start).toLocaleString())} · <b>${esc(timeUntil(r.class_start))}</b>` : '') + (r.available_time ? `<br>🕒 Available: ${esc(r.available_time)}` : '');
      const cdChip = r.class_start && ['Pending', 'Confirm', 'Ongoing'].includes(r.status) ? `<br><span class="cd-chip" data-cd-start="${Date.parse(r.class_start)}" data-cd-end="${Date.parse(r.class_start) + (Number(r.hours) || 0.5) * 3600000 + (Number(r.extension_minutes) || 0) * 60000}">${esc(cdText(Date.parse(r.class_start), Date.parse(r.class_start) + (Number(r.hours) || 0.5) * 3600000 + (Number(r.extension_minutes) || 0) * 60000))}</span>` : '';
      const calLine = ['Confirm', 'Ongoing'].includes(r.status) ? calHtml(r) : '';
      const ext = r.extension_status === 'Requested' ? '<p class="muted">⏳ Extension requested — waiting for microedu</p>' : r.extension_status === 'Approved' ? `<p class="muted">✅ Extra ${r.extension_minutes} min approved by microedu</p>` : '';
      const grp = mine === 'teacher' ? teacherGroup(r) : studentGroup(r);
      const liveNow = (r.status === 'Ongoing' || r.status === 'Confirm') && r.class_start && !sessionEnded(r) && Date.now() >= Date.parse(r.class_start) - 10 * 60000;
      const cardCls = r.status === 'Cancelled' ? 'st-cancel' : r.status === 'Done' ? 'st-done' : grp === 0 ? 'st-action' : liveNow ? 'st-live' : 'st-wait';
      return `<div class="req-card ${cardCls}" id="req-${esc(r.gid)}"><p><b>${esc(r.subject)} — ${esc(r.topic)}</b>${details ? `<br>${details}` : ''}<br>${r.hours} hr × BDT ${r.rate_bdt_per_hour} = <b>BDT ${r.amount_bdt}</b>${who}${sent}${when}${cdChip}${calLine ? '<br>' + calLine : ''}</p>${stepBtns.join.length ? `<div class="join-direct">🎥 <b>${L({ en: 'Video link is ready', bn: 'ভিডিও লিংক তৈরি' })}</b><p style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0 2px">${stepBtns.join.join('')}</p></div>` : ''}${workflowHtml(r, mine, { accept: stepBtns.accept, pay: stepBtns.pay, join: stepBtns.join, session: stepBtns.session, done: stepBtns.done, payBox, refundBox, resolveLine })}${respLine}${holdLine}<p>${escrowLine(r)}</p>${ext}${rateBox}${btns.length ? `<p style="display:flex;gap:8px;flex-wrap:wrap">${btns.join('')}</p>` : ''}${mine === 'student' && ['Done', 'Cancelled'].includes(r.status) ? rebookBox(r) : ''}</div>`;
    };
    const studentEmpty = `<div class="empty-cta"><p>🎓 <b>${L({ en: 'No classes yet.', bn: 'এখনো কোনো ক্লাস নেই।' })}</b> ${L({ en: 'Tell us what you need help with — microedu will suggest the right teacher for you.', bn: 'কীসে সাহায্য দরকার বলুন — microedu আপনার জন্য সঠিক শিক্ষক সাজেস্ট করবে।' })}</p><p><button type="button" class="btn btn-primary" onclick="scrollToFind()">${L({ en: 'Find a teacher →', bn: 'শিক্ষক খুঁজুন →' })}</button></p></div>`;
    const teacherEmpty = `<div class="empty-cta"><p>📩 <b>${L({ en: 'No requests yet.', bn: 'এখনো কোনো রিকোয়েস্ট নেই।' })}</b> ${L({ en: 'Students find you from their Student tab — complete subjects and level help you appear in their suggestions.', bn: 'ছাত্ররা তাদের Student ট্যাব থেকে আপনাকে খুঁজে পান — বিষয় ও লেভেল সম্পূর্ণ থাকলে সাজেশনে আসবেন।' })}</p><p><button class="btn btn-primary" type="button" onclick="editTeacherProfile()">${L({ en: 'Check my teacher profile', bn: 'আমার শিক্ষক প্রোফাইল দেখুন' })}</button></p></div>`;
    /* Task sub-tabs (12 Dec 2026): every task has its own ID and its
       own sub-tab — under Student for the student, under Teacher for
       the teacher. The panel holds the task card with its flow chart;
       deleting the tab deletes that task. */
    const engagementsHtml = (list, side, emptyHtml) => {
      const blankDetail = `<div class="card task-blank"><p>📋 <b>${esc(L({ en: 'Select a task', bn: 'একটি কাজ বেছে নিন' }))}</b></p><p class="muted">${esc(L({ en: 'Task details and the flow chart will show here.', bn: 'কাজের বিবরণ ও ফ্লো চার্ট এখানে দেখা যাবে।' }))}</p></div>`;
      if (!list.length) return { list: emptyHtml, detail: blankDetail };
      const nameOf = r => side === 'student' ? (r.teacher_name || 'Teacher') : (r.student_name || 'A student');
      const groupOf = side === 'student' ? studentGroup : teacherGroup;
      const tasks = [...list].sort((a, b) =>
        (groupOf(a) - groupOf(b)) ||
        ((['Pending', 'Confirm', 'Ongoing'].includes(b.status) ? 1 : 0) - (['Pending', 'Confirm', 'Ongoing'].includes(a.status) ? 1 : 0)) ||
        ((b.id || 0) - (a.id || 0)));
      let selGid = null;
      try { selGid = sessionStorage.getItem('microedu_task_' + side); } catch (e) { /* ignore */ }
      const sel = tasks.find(r => r.gid === selGid) || null;
      const activeTeachers = new Set(list.filter(r => ['Pending', 'Confirm', 'Ongoing'].includes(r.status)).map(r => r.teacher_id)).size;
      const head = side === 'student'
        ? `<div class="eng-head"><b>${esc(L({ en: 'My tasks', bn: 'আমার কাজ' }))} (${tasks.length})</b><span class="muted">${esc(L({ en: 'My teachers', bn: 'আমার শিক্ষক' }))} (${activeTeachers}/3) · ${esc(L({ en: 'One sub-tab per task — delete a task anytime.', bn: 'প্রতি কাজের জন্য একটি সাব-ট্যাব — যেকোনো সময় কাজ মুছুন।' }))}</span><button type="button" class="btn btn-primary btn-sm" onclick="scrollToFind()">${esc(L({ en: '＋ Find a teacher', bn: '＋ শিক্ষক খুঁজুন' }))}</button></div>`
        : `<div class="eng-head"><b>${esc(L({ en: 'My tasks', bn: 'আমার কাজ' }))} (${tasks.length})</b><span class="muted">${esc(L({ en: 'One sub-tab per task — no limit. Delete a task anytime.', bn: 'প্রতি কাজের জন্য একটি সাব-ট্যাব — কোনো সীমা নেই। যেকোনো সময় কাজ মুছুন।' }))}</span></div>`;
      const statusLabel = r => statusLabelFor(r, side);
      const bar = `<div class="eng-bar vertical" role="tablist">` + tasks.map(r => {
        const needsMe = groupOf(r) === 0 && ['Pending', 'Confirm', 'Ongoing'].includes(r.status);
        return `<button type="button" role="tab" class="eng-tab${sel && r.gid === sel.gid ? ' sel' : ''}" onclick="selectTask('${side}', '${esc(r.gid)}')" title="${esc(nameOf(r))} · ${esc(r.subject)} — ${esc(r.topic)}"><span class="eng-ava">${esc((nameOf(r) || '?').trim().charAt(0).toUpperCase())}</span><span class="eng-main"><span class="eng-name">${esc(nameOf(r))}</span><span class="eng-sub">${esc(r.subject)} · ${esc(r.gid)}</span></span><span class="eng-status">${esc(statusLabel(r))}</span>${needsMe ? '<span class="eng-dot" title="Needs you"></span>' : ''}</button>`;
      }).join('') + `</div>`;
      if (!sel) return { list: head + bar, detail: blankDetail };
      const panel = `<div class="eng-panel">
        <div class="eng-panel-head"><h4>${side === 'student' ? '👩‍🏫' : '🎓'} ${esc(nameOf(sel))} <span class="muted">· ${esc(L({ en: 'Task ID', bn: 'কাজের আইডি' }))} ${esc(sel.gid)}</span></h4>
        <button type="button" class="btn btn-ghost btn-sm btn-danger" onclick="deleteTaskUi('${esc(sel.gid)}')">🗑 ${esc(L({ en: 'Delete this task', bn: 'এই কাজটি মুছুন' }))}</button></div>
        ${render(sel, side)}
      </div>`;
      return { list: head + bar, detail: panel };
    };
    const stuEng = engagementsHtml(
      d.asStudent.filter(r => !(r.status === 'Pending' && r.on_hold_until && new Date(r.on_hold_until) > new Date())),
      'student', studentEmpty);
    setHtml('myRequests', stuEng.list);
    setHtml('studentTaskDetail', stuEng.detail);
    const teaEng = engagementsHtml(d.asTeacher, 'teacher', teacherEmpty);
    setHtml('teacherReqs', teaEng.list);
    setHtml('teacherTaskDetail', teaEng.detail);
    const clearBtn = `<p style="text-align:right"><button class="btn btn-ghost btn-sm" type="button" onclick="hideFinished()">🗑 ${L({ en: 'Remove all finished from my view', bn: 'শেষ হওয়া সব আমার ভিউ থেকে সরান' })}</button></p>`;
    if (d.asStudent.some(r => ['Done', 'Cancelled'].includes(r.status))) $('myRequests').innerHTML += clearBtn;
    if (d.asTeacher.some(r => ['Done', 'Cancelled'].includes(r.status))) $('teacherReqs').innerHTML += clearBtn;
    lastMineData = d;
    const activeTeacherCount = new Set(d.asStudent.filter(r => ['Pending', 'Confirm', 'Ongoing'].includes(r.status)).map(r => r.teacher_id)).size;
    const fullNote = $('findTeacherFull');
    if (fullNote) fullNote.classList.toggle('hidden', activeTeacherCount < 3);
    applyDashView();
    renderFlow(d);
    renderBanner(d);
    renderChecklist(d);
    renderLearning(d);
    updateToggleBadges(d);
    prefillSenderInputs();
    loadMyRating();
    const goGid = sessionStorage.getItem('microedu_goto');
    if (goGid) { sessionStorage.removeItem('microedu_goto'); setTimeout(() => goToReq(null, goGid), 350); }
    loadWallet();
}
/* ---------- dashboard view toggle: As Student / As Teacher ---------- */
/* ---------- dashboard: 3 tabs — Profile / Student / Teacher ----------
   User rule (12 Dec 2026): three tabs. Profile holds the member's
   profile, banner, admin card, checklist, time bank and feedback.
   Student holds up to 3 teacher cards, each a sub-tab with its step
   flow and all activity. Teacher holds one sub-tab per student who
   was accepted, with no limit. The Teacher tab appears only after a
   teacher profile is completed; nobody is marked teacher/student. */
function isTeacherReady() { return !!(window.myCv && Number(window.myCv.teacher_ready || 0)); }
function teacherTabVisible() {
  if (isTeacherReady()) return true;
  try { return sessionStorage.getItem('microedu_become_teacher') === '1'; } catch (e) { return false; }
}
function currentTab() {
  let t = 'student';
  try { t = localStorage.getItem('microedu_dash_tab') || 'student'; } catch (e) { /* ignore */ }
  if (t === 'teacher' && !teacherTabVisible()) t = 'student';
  if (!['profile', 'student', 'teacher'].includes(t)) t = 'student';
  return t;
}
function applyTabs() {
  if (!$('dashMain')) return;
  const tab = currentTab();
  const show = (id, yes) => { const el = $(id); if (el) el.classList.toggle('hidden', !yes); };
  show('tabProfile', tab === 'profile');
  show('tabStudent', tab === 'student');
  show('tabTeacher', tab === 'teacher');
  show('tabBtnTeacher', teacherTabVisible());
  const sel = (id, yes) => { const el = $(id); if (el) el.classList.toggle('sel', yes); };
  sel('tabBtnProfile', tab === 'profile');
  sel('tabBtnStudent', tab === 'student');
  sel('tabBtnTeacher', tab === 'teacher');
  show('teacherCard', true);
  renderBanner(lastMineData);
}
window.showTab = name => {
  if (name === 'teacher' && !teacherTabVisible()) name = 'student';
  try { localStorage.setItem('microedu_dash_tab', name); } catch (e) { /* ignore */ }
  if (name === 'student' || name === 'teacher') { try { localStorage.setItem('microedu_dash_view', name); } catch (e) { /* ignore */ } }
  applyTabs();
};
window.scrollToProfile = () => showTab('profile');
function applyDashView() { applyTabs(); }
window.setDashView = v => showTab(v === 'teacher' ? 'teacher' : 'student');
on('tabBtnProfile', 'onclick', () => showTab('profile'));
on('tabBtnStudent', 'onclick', () => showTab('student'));
on('tabBtnTeacher', 'onclick', () => showTab('teacher'));
/* Profile tab card: the doorway to teaching. Teachers get a shortcut
   to their Teacher tab; everyone else can start the teacher profile,
   which reveals the Teacher tab. */
function renderTeachCta() {
  const el = $('teachCta'); if (!el) return;
  if (isTeacherReady()) {
    el.innerHTML = `<h3>👩‍🏫 ${esc(L({ en: 'You teach on microedu', bn: 'আপনি microedu-তে পড়ান' }))}</h3><p class="muted">${esc(L({ en: 'Your requests, wallet and teacher profile live in your Teacher tab.', bn: 'আপনার রিকোয়েস্ট, ওয়ালেট ও শিক্ষক প্রোফাইল Teacher ট্যাবে আছে।' }))}</p><p><button class="btn btn-primary btn-sm" type="button" onclick="showTab('teacher')">${esc(L({ en: 'Open my Teacher tab', bn: 'আমার Teacher ট্যাব খুলুন' }))}</button></p>`;
  } else {
    el.innerHTML = `<h3>👩‍🏫 ${esc(L({ en: 'Teach on microedu', bn: 'microedu-তে পড়ান' }))}</h3><p class="muted">${esc(L({ en: 'Anyone can teach here — complete your teacher profile (a few minutes) and your Teacher tab will open with requests and your wallet.', bn: 'এখানে যে কেউ পড়াতে পারেন — শিক্ষক প্রোফাইল সম্পূর্ণ করুন (কয়েক মিনিট), তাহলেই রিকোয়েস্ট ও ওয়ালেটসহ আপনার Teacher ট্যাব খুলবে।' }))}</p><p><button class="btn btn-primary btn-sm" type="button" onclick="goTeach()">${esc(L({ en: 'Become a teacher — complete my profile', bn: 'শিক্ষক হোন — প্রোফাইল সম্পূর্ণ করুন' }))}</button></p>`;
  }
}
/* Tab wiring lives with applyTabs above; setDashView is kept as an
   alias so older call sites open the matching tab. */

/* ---------- notifications: stored on the server, shown in the bell panel ----------
   They stay until the member deletes them (✕ one by one, or Clear all).
   Nothing is recomputed from requests, so a deleted one never comes back. */
async function refreshBellBadge() {
  try {
    const d = await api('/api/notifications');
    const b = $('bellBadge');
    if (b) { if (d.unread > 0) { b.textContent = d.unread; b.classList.remove('hidden'); } else b.classList.add('hidden'); }
  } catch (e) { /* bell stays without a badge */ }
}
async function renderNotifPanel() {
  const p = $('notifPanel'); if (!p) return;
  let d = { notifications: [] };
  try { d = await api('/api/notifications'); } catch (e) { /* offline */ }
  const items = d.notifications.map(n => `<div class="np-item" onclick="gotoNotif('${n.gid || ''}')"><p>${esc(n.text)}</p><small>${esc(fmtWhen(n.created_at))}</small><button type="button" class="np-del" title="Delete this notification" onclick="delNotif(event, ${n.id})">✕</button></div>`).join('');
  p.innerHTML = `<div class="np-head"><b>🔔 Notifications</b>${d.notifications.length ? '<button type="button" class="np-clear" onclick="clearNotifs(event)">Clear all</button>' : ''}</div>` + (items || '<p class="np-empty">No notifications yet.</p>');
}
async function toggleNotifPanel() {
  const p = $('notifPanel'); if (!p) return;
  if (!p.classList.contains('hidden')) { p.classList.add('hidden'); return; }
  await renderNotifPanel();
  p.classList.remove('hidden');
  try { await api('/api/notifications/read', { method: 'POST' }); } catch (e) { /* ignore */ }
  refreshBellBadge();
}
window.delNotif = async (ev, id) => {
  ev.stopPropagation();
  try { await api('/api/notifications/delete', { method: 'POST', body: JSON.stringify({ id }) }); renderNotifPanel(); } catch (e) { /* ignore */ }
};
window.clearNotifs = async ev => {
  ev.stopPropagation();
  if (!confirm('Delete all your notifications?')) return;
  try { await api('/api/notifications/clear', { method: 'POST' }); renderNotifPanel(); refreshBellBadge(); } catch (e) { /* ignore */ }
};
window.gotoNotif = gid => {
  if (!gid) return;
  if (document.getElementById('req-' + gid)) { const p = $('notifPanel'); if (p) p.classList.add('hidden'); goToReq(null, gid); }
  else { sessionStorage.setItem('microedu_goto', gid); location.href = 'dashboard'; }
};
document.addEventListener('click', e => {
  const p = $('notifPanel');
  if (p && !p.classList.contains('hidden') && !e.target.closest('.bell-wrap')) p.classList.add('hidden');
});
/* Clicking a notification jumps straight to that request's card and
   flashes it, so the member lands exactly where the notification came
   from. Clicks on buttons inside the notification do their own job. */
window.goToReq = (ev, gid) => {
  if (ev && ev.target && ev.target.closest('button, a, input')) return;
  /* Open the main tab and the teacher/student sub-tab that hold this
     request first, then scroll to the card. */
  if (lastMineData) {
    const tRow = (lastMineData.asTeacher || []).find(r => r.gid === gid);
    const sRow = (lastMineData.asStudent || []).find(r => r.gid === gid);
    if (tRow) { try { sessionStorage.setItem('microedu_task_teacher', String(gid)); } catch (e) { /* ignore */ } showTab('teacher'); renderMine(lastMineData); }
    else if (sRow) { try { sessionStorage.setItem('microedu_task_student', String(gid)); } catch (e) { /* ignore */ } showTab('student'); renderMine(lastMineData); }
  }
  setTimeout(() => {
    const el = document.getElementById('req-' + gid);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 2800);
  }, 60);
};
/* While an action runs, its card's buttons lock and show ⏳ — a click
   never looks ignored, and double-clicks cannot double-send. */
function cardBusy(gid, on = true) {
  const card = document.getElementById('req-' + gid);
  if (!card) return;
  card.querySelectorAll('button').forEach(b => { b.disabled = on; });
  card.classList.toggle('busy', on);
  let note = card.querySelector('.busy-note');
  if (on && !note) { note = document.createElement('span'); note.className = 'busy-note'; note.textContent = ' ⏳ ' + L({ en: 'Working…', bn: 'কাজ চলছে…' }); const p = card.querySelector('p'); if (p) p.appendChild(note); }
  if (!on && note) note.remove();
}
/* bKash advance payment: student submits the TrxID; microedu verifies. */
window.trxCheck = gid => {
  const v = (($('trx-' + gid) || {}).value || '').trim();
  const hint = $('trx-hint-' + gid); if (!hint) return;
  if (!v) { hint.textContent = ''; return; }
  const ok = /^[A-Za-z0-9]{8,12}$/.test(v);
  hint.textContent = ok ? '✅ ' + L({ en: 'TrxID format looks right.', bn: 'TrxID-এর ধরন ঠিক মনে হচ্ছে।' }) : '⚠️ ' + L({ en: 'A bKash TrxID is usually 10 letters/numbers, like 9HX3K7P2QW — please check.', bn: 'bKash TrxID সাধারণত ১০টি অক্ষর/সংখ্যা হয়, যেমন 9HX3K7P2QW — মিলিয়ে দেখুন।' });
  hint.className = 'trx-hint ' + (ok ? 'ok' : 'warn');
};
window.submitTrx = async gid => {
  const trx = (($('trx-' + gid) || {}).value || '').trim();
  const snd = (($('snd-' + gid) || {}).value || '').trim();
  if (!trx) return alert('Please enter the bKash transaction ID (TrxID) first.');
  if (!/^[A-Za-z0-9]{8,12}$/.test(trx) && !confirm(L({ en: 'This TrxID does not look like a usual bKash TrxID (10 letters/numbers). Submit anyway?', bn: 'এই TrxIDটি সাধারণ bKash TrxID-এর মতো লাগছে না (১০টি অক্ষর/সংখ্যা)। তবু জমা দেবেন?' }))) return;
  cardBusy(gid);
  try { await api('/api/payments/submit', { method: 'POST', body: JSON.stringify({ gid, trxid: trx, sender: snd }) }); alert('TrxID submitted — microedu will verify your payment.'); loadMine(); } catch (e) { cardBusy(gid, false); alert(e.message); }
};
/* Admin at a glance: counts beside each heading + one summary line, so
   the admin sees the whole queue without scrolling. */
const adminCounts = { verify: 0, ext: 0, pw: 0, subs: 0 };
function updateAdminSummary() {
  const set = (id, n) => { const el = $(id); if (el) el.textContent = n > 0 ? '(' + n + ')' : ''; };
  set('verifyCount', adminCounts.verify); set('extCount', adminCounts.ext); set('pwCount', adminCounts.pw); set('subsCount', adminCounts.subs);
  const s = $('adminSummary'); if (!s) return;
  const parts = [];
  if (adminCounts.verify) parts.push('💳 ' + adminCounts.verify + ' ' + L({ en: 'payment(s) to verify', bn: 'পেমেন্ট যাচাই বাকি' }));
  if (adminCounts.ext) parts.push('⏱️ ' + adminCounts.ext + ' ' + L({ en: 'extension request(s)', bn: 'সময় বাড়ানোর অনুরোধ' }));
  if (adminCounts.pw) parts.push('🔑 ' + adminCounts.pw + ' ' + L({ en: 'password reset(s)', bn: 'পাসওয়ার্ড রিসেট' }));
  s.innerHTML = parts.length ? '<b>👉 ' + L({ en: 'Waiting for you:', bn: 'আপনার জন্য অপেক্ষায়:' }) + '</b> ' + parts.join(' · ') : '✅ ' + L({ en: 'All clear — nothing waiting.', bn: 'সব ঠিক আছে — কিছুই বাকি নেই।' });
}
async function loadVerify() {
  if (!token) return;
  try {
    const d = await api('/api/payments/to-verify');
    const el = $('verifyList'); if (!el) return;
    adminCounts.verify = d.payments.length; updateAdminSummary();
    const waitTxt = p => {
      if (!p.payment_at) return '';
      const m = Math.max(0, Math.round((Date.now() - Date.parse(String(p.payment_at).replace(' ', 'T') + 'Z')) / 60000));
      const t = m < 60 ? m + ' min' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
      return ` · ⏱️ waiting <b>${t}</b>`;
    };
    const trxOk = p => /^[A-Za-z0-9]{8,12}$/.test(String(p.trxid || ''));
    const senderMatch = p => {
      const snd = String(p.sender || '').replace(/\D/g, '');
      const ph = String(p.student_mobile || p.student_phone || '').replace(/\D/g, '');
      if (!snd || !ph) return '';
      const match = snd.slice(-6) === ph.slice(-6);
      return match ? ' <span class="match-yes">✓ sender matches student’s number</span>' : ' <span class="match-no">⚠ sender differs from student’s number</span>';
    };
    el.innerHTML = d.payments.length ? d.payments.map(p => `<div class="req-card" id="req-${esc(p.gid)}"><p><b>GID: ${esc(p.gid)}</b> · ${esc(p.subject)} — ${esc(p.topic)}<br>Student: <b>${esc(p.student_name || '')}</b> → Teacher: <b>${esc(p.teacher_name || '')}</b><br>💳 <b>BDT ${p.amount_bdt}</b> · TrxID: <b class="${trxOk(p) ? 'trx-good' : 'trx-bad'}">${esc(p.trxid)}</b>${trxOk(p) ? '' : ' ⚠ unusual format'}${p.sender ? ' · From: ' + esc(p.sender) : ''}${senderMatch(p)}${waitTxt(p)}</p><p style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-primary btn-sm" onclick="verifyPay('${p.gid}',true)">✅ Verify — hold the money</button><button class="btn btn-ghost btn-sm" onclick="verifyPay('${p.gid}',false)">Reject</button></p></div>`).join('') : '<p class="muted">No bKash payments waiting for verification.</p>';
  } catch (e) { /* not admin */ }
}
window.verifyPay = async (gid, ok) => {
  if (!ok && !confirm('Reject this TrxID? The student will be asked to submit it again.')) return;
  cardBusy(gid);
  try { await api('/api/payments/verify', { method: 'POST', body: JSON.stringify({ gid, ok }) }); loadVerify(); loadMine(); } catch (e) { cardBusy(gid, false); alert(e.message); }
};
window.joinClass = gid => { location.href = 'classroom?gid=' + encodeURIComponent(gid); };
window.extendReq = async gid => { cardBusy(gid); try { await api('/api/requests/extend', { method: 'POST', body: JSON.stringify({ gid, minutes: 30 }) }); alert('Extension requested — microedu will approve it.'); loadMine(); } catch (e) { cardBusy(gid, false); alert(e.message); } };
window.toggleRefund = gid => { const b = $('refund-box-' + gid); if (b) { b.classList.toggle('hidden'); const i = $('refund-reason-' + gid); if (i && !b.classList.contains('hidden')) i.focus(); } };
window.submitRefund = async gid => {
  const reason = (($('refund-reason-' + gid) || {}).value || '').trim();
  if (reason.length < 5) return alert(L({ en: 'Please write the reason for the refund (a short line is enough).', bn: 'ফেরতের কারণটি লিখুন (এক লাইনই যথেষ্ট)।' }));
  cardBusy(gid);
  try { await api('/api/payments/refund', { method: 'POST', body: JSON.stringify({ gid, reason }) }); loadMine(); } catch (e) { cardBusy(gid, false); alert(e.message); }
};
window.cancelReq = async gid => { if (!confirm(L({ en: 'Cancel this request? The teacher will be told.', bn: 'এই রিকোয়েস্টটি বাতিল করবেন? শিক্ষককে জানানো হবে।' }))) return; cardBusy(gid); try { await api('/api/requests/cancel', { method: 'POST', body: JSON.stringify({ gid }) }); loadMine(); } catch (e) { cardBusy(gid, false); alert(e.message); } };
window.hideReq = async gid => { cardBusy(gid); try { await api('/api/requests/hide', { method: 'POST', body: JSON.stringify({ gid }) }); loadMine(); } catch (e) { cardBusy(gid, false); alert(e.message); } };
window.hideFinished = async () => { if (!confirm(L({ en: 'Remove all finished classes from your view? microedu keeps the records.', bn: 'শেষ হওয়া সব ক্লাস আপনার ভিউ থেকে সরাবেন? রেকর্ড microedu-র কাছে থাকবে।' }))) return; try { await api('/api/requests/hide-finished', { method: 'POST' }); loadMine(); } catch (e) { alert(e.message); } };
/* Delete a task at any moment (12 Dec 2026): live bookings cancel and
   held money is refunded to the student; finished classes just leave
   your view. The other side is always told. */
window.deleteTaskUi = async gid => {
  if (!confirm(L({ en: 'Delete this task? If money is held with microedu it will be refunded to the student in full. The other person will be told.', bn: 'এই কাজটি মুছে ফেলবেন? microedu-র কাছে টাকা ধরা থাকলে ছাত্রকে পুরো ফেরত দেওয়া হবে। অপরজনকে জানানো হবে।' }))) return;
  cardBusy(gid);
  try { await api('/api/requests/delete', { method: 'POST', body: JSON.stringify({ gid }) }); loadMine(); }
  catch (e) { cardBusy(gid, false); alert(e.message); }
};
/* Delete a whole teacher/student tab with all its tasks. */
window.deleteTabUi = async (side, counterpartId, name) => {
  if (!confirm(L({ en: 'Delete the whole tab for ' + name + '? All its tasks will be removed; live bookings cancel and held money is refunded to the student.', bn: name + '-এর পুরো ট্যাবটি মুছে ফেলবেন? সব কাজ সরিয়ে দেওয়া হবে; চলমান বুকিং বাতিল হবে ও ধরা টাকা ছাত্রকে ফেরত যাবে।' }))) return;
  try { await api('/api/engagements/delete', { method: 'POST', body: JSON.stringify({ counterpart_id: counterpartId, as: side }) }); loadMine(); }
  catch (e) { alert(e.message); }
};
window.scrollToFind = () => {
  showTab('student');
  const el = $('findTeacherCard');
  if (el) setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
};
/* After selecting a teacher, land in that teacher's new sub-tab where
   the sent request shows (12 Dec 2026). */
function landInTeacherTab(teacherId, gid) {
  try { sessionStorage.setItem('microedu_eng_student', String(teacherId)); if (gid) sessionStorage.setItem('microedu_task_student', String(gid)); } catch (e) { /* ignore */ }
  showTab('student');
  loadMine();
  setTimeout(() => { const el = $('studentTaskDetail') || $('myReqCard'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 500);
}
window.selectEng = (side, id) => {
  try { sessionStorage.setItem('microedu_eng_' + side, String(id)); } catch (e) { /* ignore */ }
  if (lastMineData) renderMine(lastMineData);
};
window.selectTask = (side, gid) => {
  try { sessionStorage.setItem('microedu_task_' + side, String(gid)); } catch (e) { /* ignore */ }
  if (lastMineData) renderMine(lastMineData);
  if (window.innerWidth < 1024) {
    const el = $(side === 'student' ? 'studentTaskDetail' : 'teacherTaskDetail');
    if (el) setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  }
};
window.advance = async (gid, status) => { cardBusy(gid); try { await api('/api/payments/confirm', { method: 'POST', body: JSON.stringify({ gid, status }) }); loadMine(); } catch (e) { cardBusy(gid, false); alert(e.message); } };
/* Teacher answers a request from "Requests to me" in their dashboard. */
window.respondReq = async (gid, response) => {
  if (response === 'Declined' && !confirm('Decline this request? The booking will be cancelled and the student will see that you declined.')) return;
  cardBusy(gid);
  try { await api('/api/requests/respond', { method: 'POST', body: JSON.stringify({ gid, response }) }); if (response === 'Accepted') { try { sessionStorage.setItem('microedu_task_teacher', String(gid)); } catch (e) { /* ignore */ } } await loadMine(); if (response === 'Accepted') setTimeout(() => { const el = $('teacherTaskDetail'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 150); } catch (e) { cardBusy(gid, false); alert(e.message); }
};

/* ---------- time bank ---------- */
async function loadTimebank() {
  if (!token) return;
  try {
    const d = await api('/api/timebank');
    myTimeBalance = Number(d.balance_minutes) || 0;
    setText('tbBalance', fmtMins(myTimeBalance));
    setHtml('tbEntries', d.entries.map(en => `<p>${en.kind === 'earn' ? '➕ Earned' : '➖ Spent'} ${fmtMins(Math.abs(en.minutes))} — ${esc(en.topic || 'Class')} ${en.gid ? '(' + esc(en.gid) + ')' : ''}</p>`).join('') || '<p class="muted">No entries yet — teach a free class to earn time credit.</p>');
  } catch (e) { /* not signed in */ }
}

/* ---------- wallet & feedback ---------- */
async function loadWallet() {
  if (!token) return;
  try {
    const d = await api('/api/wallet');
    setText('wBalance', 'BDT ' + d.balance);
    setHtml('wEntries', d.entries.map(en => `<p>${esc(en.topic || '')} ${en.gid ? '(' + esc(en.gid) + ')' : ''} — BDT ${en.amount_bdt} (${esc(en.kind)})</p>`).join('') || '<p class="muted">No entries</p>');
  } catch (e) { /* not signed in */ }
}
on('wBtn', 'onclick', async () => { try { const d = await api('/api/wallet/withdraw', { method: 'POST', body: JSON.stringify({ amount: $('wAmt').value }) }); msg($('wMsg'), 'Withdrawn. New balance: BDT ' + d.balance); loadWallet(); } catch (e) { msg($('wMsg'), e.message, false); } });
document.querySelectorAll('#fStars span').forEach(s => s.onclick = () => { myRanking = Number(s.dataset.v); document.querySelectorAll('#fStars span').forEach(x => x.classList.toggle('on', Number(x.dataset.v) <= myRanking)); });
on('fBtn', 'onclick', async () => { try { await api('/api/feedback', { method: 'POST', body: JSON.stringify({ gid: $('fGid').value, comment: $('fComment').value, ranking: myRanking, complain: $('fComplain').value }) }); msg($('fMsg'), 'Feedback saved'); } catch (e) { msg($('fMsg'), e.message, false); } });

/* ---------- one-tap rating on the request card (2.2) ---------- */
const pendingRatings = {};
window.rateStars = (gid, v) => {
  pendingRatings[gid] = v;
  document.querySelectorAll('#rate-' + gid + ' span').forEach(x => x.classList.toggle('on', Number(x.dataset.v) <= v));
};
window.submitRating = async gid => {
  const v = pendingRatings[gid];
  if (!v) return alert(L({ en: 'Tap a star first (1 to 5).', bn: 'আগে একটি স্টার চাপুন (১ থেকে ৫)।' }));
  const comment = (($('rate-comment-' + gid) || {}).value || '').trim();
  try {
    await api('/api/feedback', { method: 'POST', body: JSON.stringify({ gid, ranking: v, comment: comment || null }) });
    delete pendingRatings[gid];
    alert(L({ en: 'Thank you! Your rating was saved.', bn: 'ধন্যবাদ! আপনার রেটিং সেভ হয়েছে।' }));
    loadMine();
  } catch (e) { alert(e.message); }
};
/* A teacher's own completed classes + average stars (2.2), shown under
   the As Teacher view. */
async function loadMyRating() {
  if (!token) return;
  try {
    const d = await api('/api/my-rating');
    const el = $('myRatingLine'); if (!el) return;
    if (!d.completed && !d.rating_count) {
      el.textContent = L({ en: 'No completed class yet — your first rating will show here.', bn: 'এখনো কোনো ক্লাস শেষ হয়নি — আপনার প্রথম রেটিং এখানে দেখা যাবে।' });
      return;
    }
    el.textContent = L({
      en: `Your teaching so far: ${d.completed} class${d.completed === 1 ? '' : 'es'} done` + (d.rating_avg ? ` · ⭐ ${d.rating_avg} average (${d.rating_count} rating${d.rating_count > 1 ? 's' : ''})` : ' · no ratings yet'),
      bn: `আপনার পড়ানো: ${d.completed}টি ক্লাস শেষ` + (d.rating_avg ? ` · ⭐ গড় ${d.rating_avg} (${d.rating_count}টি রেটিং)` : ' · এখনো কোনো রেটিং নেই'),
    });
  } catch (e) { /* not signed in */ }
}

/* ---------- people & stats ---------- */
async function loadStats() {
  /* Home page counters (1.2): public counts only, so they fill reliably
     for signed-out visitors too. If the fetch fails, the stats band is
     hidden rather than showing dashes that never fill. */
  try {
    const d = await api('/api/stats');
    setText('statTeachers', d.counts.teachers);
    setText('statStudents', d.counts.members);
    setText('statTotal', d.counts.time_teachers);
  } catch (e) {
    const band = document.querySelector('.stats');
    if (band) band.style.display = 'none';
  }
}
async function loadPeople() {
  try {
    const d = await api('/api/people');
    setText('peopleCounts', `Total members: ${d.total} · Teachers: ${d.counts.teachers} · Teach for time exchange: ${d.counts.time_teachers}`);
    setHtml('peopleBody', d.people.map(p => `<tr><td data-label="${L({ en: 'ID', bn: 'আইডি' })}">${p.id}</td><td data-label="${L({ en: 'Name', bn: 'নাম' })}">${!p.anonymous && p.photo_data ? `<img class="thumb" src="${p.photo_data}" alt=""> ` : ''}${esc(displayName(p))}</td><td data-label="${L({ en: 'Email', bn: 'ইমেইল' })}">${esc(p.email || '—')}</td><td data-label="${L({ en: 'Education', bn: 'শিক্ষা' })}">${esc(p.cv?.education || '')}</td><td data-label="${L({ en: 'University', bn: 'বিশ্ববিদ্যালয়' })}">${esc(p.cv?.university || '')}</td><td data-label="${L({ en: 'Profession', bn: 'পেশা' })}">${esc(p.cv?.profession || '')}</td><td data-label="${L({ en: 'Experience', bn: 'অভিজ্ঞতা' })}">${esc(p.cv?.experience || '')}</td><td data-label="${L({ en: 'Subscription', bn: 'সাবস্ক্রিপশন' })}">${p.subscription ? esc(p.subscription.plan) + ' (' + esc(p.subscription.status) + ')' : ''}</td></tr>`).join(''));
    hideEl('peopleSignin'); hideEl('peopleCard', false);
  } catch (e) {
    /* Signed out: the list stays hidden behind a sign-in prompt
       (Decision A) instead of an empty table. */
    if ($('peopleBody')) { hideEl('peopleCard'); hideEl('peopleSignin', false); }
  }
}
on('refreshPeople', 'onclick', loadPeople);

/* On the dashboard, restore the signed-in profile from the saved token. */
async function restoreSession() {
  if (!token || !$('profileBox')) return;
  try { const d = await api('/api/me'); me = d.person; showProfile(d.person, d.cv); } catch (e) { /* stale token */ }
}
/* Signing out must remove every trace of the signed-in header: the chip
   (photo, name, ID, bell) goes away and Sign In / Join Free come back. */
function clearSession() {
  token = '';
  localStorage.removeItem('microedu_token'); localStorage.removeItem('d2d_token'); localStorage.removeItem('microedu_login_at');
  const chip = document.querySelector('.user-chip');
  if (chip) chip.remove();
  hideEl('signCard', false);
  hideEl('dashMain');
  document.querySelectorAll('.top-actions a[href="dashboard"], .top-actions a[href="register"]').forEach(a => { a.style.display = ''; });
}
/* Signed-in state in the top menu bar, on every page: the member's own
   photo, name and ID replace Sign In / Join Free, with a notification
   bell (click it — the panel lists the stored notifications) and a
   Sign Out button. Signed-out visitors keep the default bar. */
async function updateHeaderUser() {
  if (!token) return;
  const actions = document.querySelector('.top-actions');
  if (!actions || actions.querySelector('.user-chip')) return;
  try {
    const d = await api('/api/me'); me = d.person;
    actions.querySelectorAll('a[href="dashboard"], a[href="register"]').forEach(a => { a.style.display = 'none'; });
    const chip = document.createElement('span');
    chip.className = 'user-chip';
    chip.innerHTML = `${avatarHtml(d.person)}<a class="user-name" href="dashboard">${esc(displayName(d.person))}<small>Member ID ${d.person.id}</small></a><span class="bell-wrap"><button type="button" class="bell" id="bellBtn" title="Notifications">🔔<span class="bell-badge hidden" id="bellBadge"></span></button><div class="notif-panel hidden" id="notifPanel"></div></span><button type="button" class="btn btn-ghost btn-sm" id="hdrSignOut">Sign Out</button>`;
    actions.appendChild(chip);
    $('hdrSignOut').onclick = () => { clearSession(); location.href = '/'; };
    $('bellBtn').onclick = e => { e.stopPropagation(); toggleNotifPanel(); };
    refreshBellBadge();
  } catch (e) { /* stale token: leave the default bar */ }
}
/* Device test page: camera preview, live mic level, speaker beep.
   Runs entirely in the browser — nothing is recorded or uploaded. */
function initDeviceTest() {
  const main = $('deviceTestMain'); if (!main) return;
  const camBtn = $('dtCamBtn'), spkBtn = $('dtSpkBtn');
  if (spkBtn) spkBtn.onclick = () => {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 660; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.15, ctx.currentTime);
      o.start(); o.stop(ctx.currentTime + 0.4);
    } catch (e) { /* audio unavailable */ }
  };
  if (!camBtn) return;
  camBtn.onclick = async () => {
    camBtn.disabled = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      const v = $('dtVideo');
      v.srcObject = stream; v.classList.remove('hidden');
      $('dtCamState').textContent = L({ en: '✅ Camera works — you should see yourself above.', bn: '✅ ক্যামেরা চলছে — উপরে নিজেকে দেখতে পাবেন।' });
      $('dtMicState').textContent = L({ en: 'Now speak — the bar should move with your voice.', bn: 'এবার কথা বলুন — আপনার গলার সাথে বারটি নড়বে।' });
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser(); an.fftSize = 256; src.connect(an);
      const data = new Uint8Array(an.frequencyBinCount);
      const fill = $('dtMicFill');
      const tick = () => {
        an.getByteFrequencyData(data);
        const avg = data.reduce((s, x) => s + x, 0) / data.length;
        if (fill) fill.style.width = Math.min(100, Math.round(avg * 1.6)) + '%';
        requestAnimationFrame(tick);
      };
      tick();
      window.addEventListener('pagehide', () => stream.getTracks().forEach(t => t.stop()), { once: true });
    } catch (e) {
      $('dtCamState').textContent = L({ en: '❌ Camera/mic could not start: ', bn: '❌ ক্যামেরা/মাইক চালু হয়নি: ' }) + (e && e.name ? e.name : 'error');
      const h = $('dtHelp'); if (h) h.classList.remove('hidden');
      camBtn.disabled = false;
    }
  };
}
/* Home "Today" strip: signed-in members see their next class and
   anything waiting on them, without opening the dashboard. */
async function loadToday() {
  const el = $('todayStrip'); if (!el || !token) return;
  try {
    const d = await api('/api/my-requests');
    const all = (d.asStudent || []).concat(d.asTeacher || []);
    const now = Date.now();
    const upcoming = all.filter(r => ['Confirm', 'Ongoing'].includes(r.status) && r.class_start && Date.parse(r.class_start) + (Number(r.hours) || 0.5) * 3600000 > now)
      .sort((a, b) => Date.parse(a.class_start) - Date.parse(b.class_start));
    const next = upcoming[0];
    const waitingTeacher = (d.asTeacher || []).filter(r => r.status === 'Pending' && (r.teacher_response || 'Waiting') === 'Waiting' && !(r.on_hold_until && new Date(r.on_hold_until) > new Date())).length;
    const waitingPay = (d.asStudent || []).filter(r => r.status === 'Pending' && r.teacher_response === 'Accepted' && Number(r.amount_bdt) > 0 && !Number(r.verified)).length;
    const unresolved = d.unresolved_gid ? 1 : 0;
    const actions = waitingTeacher + waitingPay + unresolved;
    if (!next && !actions) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    const joinable = next && now >= Date.parse(next.class_start) - 10 * 60000;
    el.innerHTML = `<div class="today-in"><span class="today-label">📅 ${esc(L({ en: 'Today on microedu', bn: 'আজ microedu-তে' }))}</span>${next ? `<span class="today-next"><b>${esc(next.subject)} — ${esc(next.topic)}</b> · ${esc(new Date(next.class_start).toLocaleString(curLang() === 'bn' ? 'bn-BD' : 'en-GB', { weekday: 'short', hour: 'numeric', minute: '2-digit' }))} <span class="cd-chip" data-cd-start="${Date.parse(next.class_start)}" data-cd-end="${Date.parse(next.class_start) + (Number(next.hours) || 0.5) * 3600000}">${esc(cdText(Date.parse(next.class_start), Date.parse(next.class_start) + (Number(next.hours) || 0.5) * 3600000))}</span></span>${joinable ? `<a class="btn btn-orange btn-sm" href="classroom?gid=${encodeURIComponent(next.gid)}">🎥 ${esc(L({ en: 'Join class', bn: 'ক্লাসে যোগ দিন' }))}</a>` : ''}` : ''}${actions ? `<a class="today-actions" href="dashboard">⏰ ${esc(L({ en: actions + ' thing' + (actions > 1 ? 's' : '') + ' need' + (actions > 1 ? '' : 's') + ' you', bn: actions + 'টি কাজ আপনার অপেক্ষায়' }))} →</a>` : ''}</div>`;
  } catch (e) { /* stay hidden */ }
}
function loadAll() { loadTeachers(); loadPeople(); loadStats(); loadMine(); loadToday(); document.body.classList.remove('big-text'); try { localStorage.removeItem('microedu_textsize'); } catch (e) { /* ignore */ } initDeviceTest(); restoreSession(); updateHeaderUser(); loadBranches(); restoreHelpDraft(); initHelpParams(); addPasswordToggles(); initClassroom(); }

/* ---------- password show/hide eye on every password field ---------- */
function addPasswordToggles() {
  document.querySelectorAll('input[type="password"]').forEach(inp => {
    if (inp.dataset.pwDone) return;
    inp.dataset.pwDone = '1';
    const wrap = document.createElement('span');
    wrap.className = 'pw-wrap';
    inp.parentNode.insertBefore(wrap, inp);
    wrap.appendChild(inp);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pw-eye';
    btn.textContent = '👁️';
    btn.setAttribute('aria-label', 'Show password');
    btn.title = 'Show / hide password';
    btn.onclick = () => {
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      btn.textContent = show ? '🙈' : '👁️';
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      inp.focus();
    };
    wrap.appendChild(btn);
  });
}

/* ---------- in-browser classroom: the Jitsi room opens inside
   microedu itself (no app install, no external tab needed). The link
   opens 10 minutes before class; when the booked time ends the room
   closes here and the student is asked to mark Done or refund. --- */
async function initClassroom() {
  const box = $('classroomMain'); if (!box) return;
  const gid = new URLSearchParams(location.search).get('gid') || '';
  const set = (id, html) => { const el = $(id); if (el) el.innerHTML = html; };
  if (!token) { set('crBody', `<p>${L({ en: 'Please sign in first, then open your class from the dashboard.', bn: 'আগে সাইন ইন করুন, তারপর ড্যাশবোর্ড থেকে ক্লাস খুলুন।' })}</p><p><a class="btn btn-primary" href="dashboard">${L({ en: 'Go to dashboard', bn: 'ড্যাশবোর্ডে যান' })}</a></p>`); return; }
  let mine = null, req = null;
  try {
    const d = await api('/api/my-requests');
    req = (d.asStudent || []).find(r => r.gid === gid);
    if (req) mine = 'student';
    else { req = (d.asTeacher || []).find(r => r.gid === gid); if (req) mine = 'teacher'; }
  } catch (e) { /* fall through to join error handling */ }
  if (req) set('crTitle', `${esc(req.subject)} — ${esc(req.topic)} <small class="muted">GID: ${esc(req.gid)}</small>`);
  const endedPanel = () => {
    set('crTimer', '');
    if (mine === 'student' && req && req.status !== 'Done' && req.status !== 'Cancelled') {
      set('crBody', `<div class="cr-end"><h3>⏰ ${L({ en: 'Session finished', bn: 'সেশন শেষ হয়েছে' })}</h3><p>${L({ en: 'Your class time is over. Please mark it Done if the class went well — or ask for a refund with a reason.', bn: 'আপনার ক্লাসের সময় শেষ। ক্লাস ভালো হলে Done চিহ্নিত করুন — অথবা কারণসহ ফেরত চান।' })}</p><p style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-primary" onclick="crDone('${esc(gid)}')">✔️ ${L({ en: 'Mark Done', bn: 'শেষ হয়েছে' })}</button><button class="btn btn-ghost" onclick="document.getElementById('crRefund').classList.toggle('hidden')">↩️ ${L({ en: 'Refund', bn: 'ফেরত' })}</button></p><div id="crRefund" class="hidden"><textarea id="crReason" rows="3" placeholder="${L({ en: 'Why do you want a refund? (required)', bn: 'কেন ফেরত চান? (আবশ্যক)' })}"></textarea><p><button class="btn btn-primary btn-sm" onclick="crRefundGo('${esc(gid)}')">${L({ en: 'Send refund request', bn: 'ফেরতের অনুরোধ পাঠান' })}</button></p></div><div class="msg" id="crMsg"></div></div>`);
    } else {
      set('crBody', `<div class="cr-end"><h3>⏰ ${L({ en: 'Session finished', bn: 'সেশন শেষ হয়েছে' })}</h3><p>${mine === 'teacher' ? L({ en: 'The class time is over. The student will now mark it Done or ask for a refund — you will be notified.', bn: 'ক্লাসের সময় শেষ। ছাত্র এখন Done চিহ্নিত করবেন বা ফেরত চাইবেন — আপনাকে জানানো হবে।' }) : L({ en: 'This session is closed.', bn: 'এই সেশন বন্ধ হয়ে গেছে।' })}</p><p><a class="btn btn-primary" href="dashboard">${L({ en: 'Back to dashboard', bn: 'ড্যাশবোর্ডে ফিরুন' })}</a></p></div>`);
    }
  };
  let timer = null;
  const startTimer = closesAt => {
    const tick = () => {
      const left = Date.parse(closesAt) - Date.now();
      if (left <= 0) { clearInterval(timer); const f = $('crFrame'); if (f) f.remove(); endedPanel(); return; }
      const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
      set('crTimer', `⏳ ${L({ en: 'Class ends in', bn: 'ক্লাস শেষ হতে বাকি' })} <b>${m}:${String(s).padStart(2, '0')}</b>`);
    };
    tick(); timer = setInterval(tick, 1000);
  };
  const tryJoin = async () => {
    try {
      const d = await api('/api/requests/join', { method: 'POST', body: JSON.stringify({ gid }) });
      const isDaily = d.provider === 'daily';
      const room = String(d.class_link || '').replace(/^https?:\/\/meet\.jit\.si\//, '');
      const src = isDaily ? d.class_link : `https://meet.jit.si/${room}#config.disableDeepLinking=true&config.prejoinPageEnabled=false`;
      const modNote = isDaily
        ? `<div class="card guide-card" style="margin-bottom:12px"><b>🎥 ${L({ en: 'Direct entry — no login needed. Screen share button is inside the video box.', bn: 'সরাসরি ঢুকুন — লগইন লাগবে না। স্ক্রিন শেয়ার বোতাম ভিডিও বাক্সের ভিতরে আছে।' })}</b></div>`
        : mine === 'teacher'
        ? `<div class="card guide-card" style="margin-bottom:12px"><b>👩‍🏫 ${L({ en: 'Teacher: to start the class, tap “Log-in” in the video box and sign in with Google once. Then the class opens for both.', bn: 'শিক্ষক: ক্লাস শুরু করতে ভিডিও বাক্সে “Log-in” চাপুন এবং Google দিয়ে একবার সাইন ইন করুন। তারপর দুজনের জন্যই ক্লাস খুলবে।' })}</b></div>`
        : `<div class="card guide-card" style="margin-bottom:12px"><b>🎓 ${L({ en: 'Student: please wait here — your teacher is starting the class. It will open automatically.', bn: 'ছাত্র: এখানে অপেক্ষা করুন — শিক্ষক ক্লাস শুরু করছেন। নিজে থেকেই খুলবে।' })}</b></div>`;
      set('crBody', modNote + `<iframe id="crFrame" src="${esc(src)}" allow="camera; microphone; fullscreen; display-capture; autoplay; clipboard-write" allowfullscreen></iframe><p class="muted">${L({ en: 'The class runs right here in your browser — no app to install. If camera or microphone does not start, allow permission when the browser asks.', bn: 'ক্লাস এখানেই ব্রাউজারে চলছে — কোনো অ্যাপ ইনস্টল করতে হবে না। ক্যামেরা বা মাইক্রোফোন না চললে ব্রাউজারের অনুমতি দিন।' })} <a href="${esc(src)}" target="_blank" rel="noopener">${L({ en: 'Open in a new tab instead', bn: 'নতুন ট্যাবে খুলুন' })}</a> · <a href="devicetest" target="_blank" rel="noopener">${L({ en: 'Test camera & mic', bn: 'ক্যামেরা ও মাইক পরীক্ষা করুন' })}</a></p><p style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn btn-ghost btn-sm" href="dashboard">${L({ en: 'Leave class (you can rejoin while time remains)', bn: 'ক্লাস ছাড়ুন (সময় থাকলে আবার যোগ দিতে পারবেন)' })}</a><button class="btn btn-ghost btn-sm" type="button" onclick="crExtend15('${esc(gid)}')">⏱️ ${L({ en: 'Need +15 min', bn: '+১৫ মিনিট দরকার' })}</button><button class="btn btn-ghost btn-sm" type="button" onclick="document.getElementById('crProblem').classList.toggle('hidden')">🆘 ${L({ en: 'Problem?', bn: 'সমস্যা?' })}</button></p><div id="crProblem" class="hidden"><textarea id="crProblemNote" rows="3" placeholder="${L({ en: 'What is the problem? (e.g. teacher has not joined, sound is broken)', bn: 'সমস্যাটি কী? (যেমন: শিক্ষক যোগ দেননি, শব্দ আসছে না)' })}"></textarea><p><button class="btn btn-primary btn-sm" type="button" onclick="crProblemGo('${esc(gid)}')">${L({ en: 'Report to microedu now', bn: 'এখনই microedu-কে জানান' })}</button></p></div><div class="msg" id="crMsg"></div>`);
      if (d.closes_at) startTimer(d.closes_at);
    } catch (e) {
      if (e.data && e.data.reason === 'too_early' && req && req.class_start) {
        const openAt = Date.parse(req.class_start) - 10 * 60000;
        set('crBody', `<p>🕙 ${L({ en: 'Your class link opens 10 minutes before class time, at', bn: 'আপনার ক্লাস লিংক ক্লাসের ১০ মিনিট আগে খুলবে,' })} <b>${esc(new Date(openAt).toLocaleString(curLang() === 'bn' ? 'bn-BD' : 'en-GB'))}</b>. ${L({ en: 'This page will join automatically.', bn: 'এই পেজ নিজে থেকে যোগ দেবে।' })}</p><p><a class="btn btn-ghost btn-sm" href="dashboard">${L({ en: 'Back to dashboard', bn: 'ড্যাশবোর্ডে ফিরুন' })}</a></p>`);
        const wait = Math.max(1000, openAt - Date.now());
        setTimeout(tryJoin, Math.min(wait, 2147483647));
      } else if (e.data && e.data.reason === 'ended') {
        endedPanel();
      } else {
        set('crBody', `<p>${esc(e.message)}</p><p><a class="btn btn-primary" href="dashboard">${L({ en: 'Back to dashboard', bn: 'ড্যাশবোর্ডে ফিরুন' })}</a></p>`);
      }
    }
  };
  tryJoin();
}
window.crProblemGo = async gid => {
  const note = (($('crProblemNote') || {}).value || '').trim();
  try {
    await api('/api/requests/problem', { method: 'POST', body: JSON.stringify({ gid, note }) });
    msg($('crMsg'), L({ en: 'Reported — microedu admin has been alerted right away. Your refund right is protected.', bn: 'জানানো হয়েছে — microedu অ্যাডমিনকে এখনই সতর্ক করা হয়েছে। আপনার ফেরতের অধিকার সুরক্ষিত।' }));
    const b = $('crProblem'); if (b) b.classList.add('hidden');
  } catch (e) { msg($('crMsg'), e.message, false); }
};
window.crExtend15 = async gid => {
  try {
    await api('/api/requests/extend', { method: 'POST', body: JSON.stringify({ gid, minutes: 15 }) });
    msg($('crMsg'), L({ en: '+15 minutes requested — microedu will approve it. The class continues meanwhile.', bn: '+১৫ মিনিট চাওয়া হয়েছে — microedu অনুমোদন করবে। এর মধ্যে ক্লাস চলতে থাকবে।' }));
  } catch (e) { msg($('crMsg'), e.message, false); }
};
window.crDone = async gid => {
  try { await api('/api/payments/confirm', { method: 'POST', body: JSON.stringify({ gid, status: 'Done' }) }); location.href = 'dashboard'; }
  catch (e) { msg($('crMsg'), e.message, false); }
};
window.crRefundGo = async gid => {
  const reason = ($('crReason') || {}).value || '';
  if (reason.trim().length < 5) { msg($('crMsg'), L({ en: 'Please write the reason (at least a few words).', bn: 'কারণটি লিখুন (অন্তত কয়েকটি শব্দ)।' }), false); return; }
  try { await api('/api/payments/refund', { method: 'POST', body: JSON.stringify({ gid, reason: reason.trim() }) }); location.href = 'dashboard'; }
  catch (e) { msg($('crMsg'), e.message, false); }
};
/* "I Need Help" needs an identified member: without sign-in there is no
   way to know who is asking, so the help page sends the visitor to the
   sign-in page first and brings them back here after signing in. The
   typed form is saved as a draft first, so nothing is lost. */
if ($('suggestBtn') && !token && !location.pathname.includes('dashboard')) {
  saveHelpDraft();
  setReturnTo(location.pathname + location.search);
  sessionStorage.setItem('microedu_after_login', 'help');
  location.replace('dashboard');
}
loadAll();
if (location.hash === '#teacher') setTimeout(() => window.goTeach(), 450);

/* ---------- language switcher (EN / বাংলা) ----------
   English originals are captured from the DOM at load, so only the
   Bengali strings live here. Static page text only; dynamic messages
   and teacher cards stay in English in this version. */
const BN = {
  announce: 'আগাম পেমেন্ট করুন <b>bKash</b>-এ &nbsp;·&nbsp; কোনো সমস্যা হলে সম্পূর্ণ টাকা ফেরত &nbsp;·&nbsp; যেকোনো বিষয়ের যেকোনো অংশে সাহায্য, যেকোনো সময়',
  navHow: 'কীভাবে কাজ করে', navFind: 'আমাদের শিক্ষকগণ', navSub: 'সাবস্ক্রিপশন', navPeople: 'নিবন্ধিত সদস্য', navHelp: 'আমার সাহায্য লাগবে',
  helpEyebrow: '— আমার সাহায্য লাগবে', helpTitle: 'কোথায় <span class="u-line">আটকে</span> আছেন বলুন।',
  helpSub: 'আপনার লেভেল, বিষয় আর নির্দিষ্ট টপিক লিখুন। microedu মিলিয়ে শিক্ষক সাজেস্ট করবে — তারপর রিকোয়েস্ট পাঠান microedu-র কাছে, আমরা দুই পক্ষ থেকে ফাইনাল করে আপনার মিটিং আয়োজন করে দেব। তার আগে কোনো সরাসরি যোগাযোগ নেই।',
  suggestBtn: '✨ আমার জন্য শিক্ষক সাজেস্ট করুন', suggestTitle: 'আপনার জন্য সাজেস্ট করা',
  regNote: 'আপাতত এটুকুই — এই অ্যাকাউন্ট দিয়েই যেকোনো শিক্ষকের কাছে শিখতে পারবেন। পড়াতে চাইলে সাইন ইন করে ড্যাশবোর্ড থেকে শিক্ষক প্রোফাইল সম্পূর্ণ করুন।',
  teacherCardTitle: '👩‍🏫 শিক্ষক প্রোফাইল',
  teacherCardNote: 'প্রতিটি ঘর পূরণ করা বাধ্যতামূলক — ছাত্রদের প্রতি শিক্ষকের দায়বদ্ধতা থাকে। সেভ করলেই আপনার নিজের রেটসহ আপনি শিক্ষক তালিকায় আসবেন। দামের কোনো সিলিং নেই: ঘণ্টা হিসেবে, বিডিংয়ে, অথবা সম্পূর্ণ ফ্রি — যেভাবে খুশি পড়ান।',
  timeExLabel: 'আমি টাইম এক্সচেঞ্জে রাজি — ছাত্ররা তাদের টাইম-ব্যাংক ক্রেডিট দিয়ে আমার কাছে শিখতে পারবে, আর ফ্রি পড়ালে আমার টাইম ক্রেডিট জমবে',
  saveTeacherBtn: 'আমার শিক্ষক প্রোফাইল সেভ করুন',
  timeBankTitle: 'আমার টাইম ব্যাংক', lblTimeBalance: 'টাইম ক্রেডিট:',
  timeBankNote: 'ফ্রি ক্লাস পড়ালেই সেই সময় এখানে জমবে। যেসব শিক্ষক টাইম এক্সচেঞ্জে রাজি, তাদের কাছে এই ক্রেডিট দিয়ে শিখতে পারবেন।',
  basicPlanText: 'শেখা শুরু করা শিক্ষার্থীদের জন্য', plusPlanText: 'নিয়মিত শিক্ষার্থী ও নতুন শিক্ষকদের জন্য', teacherPlusText: 'যেসব শিক্ষক নিয়মিত পড়ান তাদের জন্য',
  bf1: 'রেজিস্টার করে প্রোফাইল তৈরি করুন', bf2: 'সাহায্যের রিকোয়েস্ট পাঠান ও লাইভ ক্লাসে যোগ দিন', bf3: 'ফ্রি পড়ান ও টাইম ক্রেডিট আয় করুন', bf4: 'পেইড ক্লাসে সম্পূর্ণ টাকা ফেরতের সুরক্ষা',
  pf1: 'বেসিকের সবকিছু', pf2: 'অগ্রাধিকার ভিত্তিতে শিক্ষক সাজেশন', pf3: 'অগ্রাধিকার ভিত্তিতে ক্লাসের ব্যবস্থা', pf4: 'শিক্ষক তালিকায় ফিচার্ড প্রোফাইল',
  tf1: 'প্লাসের সবকিছু', tf2: 'সাজেশনে সবার উপরে স্থান', tf3: 'প্রোফাইলে টিচার প্লাস ব্যাজ', tf4: 'অগ্রাধিকার ভিত্তিতে ওয়ালেট উত্তোলন',
  signInBtn: 'সাইন ইন', joinFree: 'ফ্রি যোগ দিন',
  heroPill: '🎓 মাইক্রো এডু. সাপোর্ট — লাইভ ১-টু-১ অনলাইন টিউশন',
  heroTitle: 'একটা টপিকে আটকে গেছেন?<br>আসল শিক্ষকের কাছে <span class="u-line">লাইভ</span> শিখুন।',
  heroLead: 'একবার রেজিস্টার করুন, যাচাই করা শিক্ষক বেছে নিন, ঠিক কোন অধ্যায় বা টপিকে আটকে আছেন তা লিখুন — আর আপনার সময়ে লাইভ ক্লাসে যোগ দিন। যেকোনো বিষয়, যেকোনো লেভেল, বাংলাদেশের যেকোনো জায়গা থেকে।',
  heroFind: 'শিক্ষক খুঁজুন →', heroJoinTeacher: 'রেজিস্টার করুন — ফ্রি',
  heroP1: '✔ যাচাই করা শিক্ষকের সিভি', heroP2: '✔ ক্লাস ৬ থেকে মাস্টার্স, PhD ও পেশাজীবী', heroP3: '✔ সম্পূর্ণ টাকা ফেরতের গ্যারান্টি',
  fc1t: 'বিশ্বস্ত শিক্ষক', fc1s: 'প্রতিটি প্রোফাইলে বিস্তারিত সিভি',
  fc2t: 'লাইভ ক্লাসের লিংক', fc2s: 'প্রাইভেট ভিডিও রুম, আপনার সময়ে',
  feat1t: 'যেকোনো বিষয়ের যেকোনো অংশ', feat1p: 'একটা গ্রাফ, একটা অধ্যায়, একটা কঠিন টপিক — ঠিক যে অংশে আটকে আছেন সেটুকুই চান। পুরো কোর্স লাগবে না।',
  feat2t: 'আগে পেমেন্ট, ঝুঁকি নেই', feat2p: 'bKash-এ আগাম পেমেন্ট করুন। ক্লাসে কোনো সমস্যা হলে সম্পূর্ণ টাকা ফেরত পাবেন। সহজ ও নিরাপদ।',
  feat3t: 'আপনার সময়ে', feat3p: 'শিক্ষককে জানান কখন আপনি ফ্রি আছেন। সকাল, সন্ধ্যা বা গভীর রাত — ক্লাস হবে আপনার সুবিধামতো সময়ে।',
  howEyebrow: '— কীভাবে কাজ করে', howTitle: 'তিন ধাপেই আপনার <span class="u-line">ক্লাস</span>।',
  step1t: 'একবার রেজিস্টার করুন — ফ্রি', step1p: 'একটি সহজ ফর্ম — নাম, ইমেইল, ফোন। ছাত্র/শিক্ষক আলাদা নয়: যে কেউ শিখতে পারে, আর শিক্ষক প্রোফাইল সম্পূর্ণ করলেই যে কেউ পড়াতে পারে।',
  step2t: 'শিক্ষক ও টপিক বেছে নিন', step2p: 'একজন শিক্ষক বেছে নিন, আপনার লেভেল, বিষয়, অধ্যায় ও নির্দিষ্ট টপিক লিখুন, আর ঘণ্টা ও সময় ঠিক করুন।',
  step3t: 'পেমেন্ট করে ক্লাসে যোগ দিন', step3p: 'পেমেন্ট নিশ্চিত করুন, ক্লাসের স্ট্যাটাস দেখুন — Pending → Confirm → Ongoing → Done — আর ক্লাস লিংক দিয়ে যোগ দিন।',
  startNow: 'এখনই শুরু করুন →',
  studentEyebrow: '— ছাত্রদের জন্য', findTitle: 'আমাদের <span class="u-line">শিক্ষকগণ</span>।',
  findSub: '<b>আমার সাহায্য লাগবে</b> অংশে আপনার টপিক জানান — microedu আপনার জন্য সঠিক শিক্ষক সাজেস্ট করে ক্লাসের ব্যবস্থা করবে। নিচে আমাদের শিক্ষকদের দেখুন; রিকোয়েস্ট করতে ড্যাশবোর্ডের Student ট্যাব ব্যবহার করুন, সেখানে নাম দিয়েও শিক্ষক খোঁজা যায়। রিকোয়েস্ট পাঠালেই রেট জানানো হবে।',
  reqCardTitle: 'আপনার কীসে সাহায্য দরকার?',
  lblLevel: 'লেভেল', lblSubject: 'বিষয়', lblChapter: 'অধ্যায়', lblTopic: 'টপিক', lblHours: 'ঘণ্টা', hoursHint: '৩০ মিনিট ভালো সেশন দৈর্ঘ্য — দরকার হলে বেশি নিন।', lblYourTime: 'আপনার ফ্রি সময়',
  phTime: 'আজ সন্ধ্যা ৭টা', estTotal: 'আনুমানিক মোট:', estNote: '(চূড়ান্ত মূল্য নির্ভর করবে আপনার শিক্ষকের নিজের রেটের ওপর)',
  teachersTitle: 'আমাদের শিক্ষকগণ', myReqTitle: '🎓 আমার ক্লাসসমূহ',
  statsTitle: 'বাংলাদেশে বাড়তে থাকা একটি শিক্ষা কমিউনিটি',
  statTeachers: 'নিবন্ধিত শিক্ষক', statStudents: 'নিবন্ধিত সদস্য', statTotal: 'সময়ের বদলে শেখান', statRate: 'শিক্ষকরা নিজের রেট নিজে ঠিক করেন — কেউ কেউ ফ্রি পড়ান',
  whyEyebrow: '— কেন microedu.com', whyTitle: 'আসল শিক্ষক, আসল <span class="u-line">সিভি</span>, আসল ক্লাস।',
  whySub: 'প্রতিটি সদস্য বিস্তারিত সিভি দিয়ে রেজিস্টার করেন — শিক্ষা, বিশ্ববিদ্যালয়, অভিজ্ঞতা, বিশেষ দক্ষতা ও বিষয়। শিক্ষকের কার্ডে যা দেখবেন, ঠিক সেটাই তিনি রেজিস্টার করেছেন।',
  tick1: 'প্রতিটি শিক্ষকের প্রোফাইলের পেছনে বিস্তারিত সিভি',
  tick2: 'প্রতিটি ক্লাসে পরিষ্কার স্ট্যাটাস: Pending → Confirm → Ongoing → Done',
  tick3: 'শিক্ষকের আয় জমে ওয়ালেটে, যেকোনো সময় উত্তোলন',
  tick4: 'ক্লাসের পর ছাত্ররা রেটিং, রিভিউ ও অভিযোগ জানাতে পারে',
  meetTeachers: 'শিক্ষক সাজেশন নিন →',
  subEyebrow: '— সাবস্ক্রিপশন', subTitle: 'সবার জন্য সহজ <span class="u-line">প্ল্যান</span>।',
  subSubText: 'প্রতিটি সদস্যের জন্য একটি প্ল্যান তালিকা — একই অ্যাকাউন্টে শিখুন ও পড়ান। মেয়াদ বেছে নিন ১, ৩, ৬ বা ১২ মাস। স্ট্যাটাস শুরু হয় Pending দিয়ে — কনফার্ম করলেই সক্রিয়।',
  perMonth: '/মাস', popular: 'জনপ্রিয়',
  lblPlan: 'প্ল্যান', lblDuration: 'মেয়াদ (মাস)', subscribeBtn: 'সাবস্ক্রাইব করুন',
  joinEyebrow: '— সবার জন্য একটি অ্যাকাউন্ট', joinTitle: 'যা জানেন তাই পড়ান।<br>আর <span class="u-line">আয়</span> করুন।',
  joinSub: 'শুধু একটি রেজিস্ট্রেশন — আলাদা শিক্ষক সাইনআপ নেই। এক মিনিটে ফ্রি রেজিস্টার করুন এবং এখনই শেখা শুরু করুন। পড়াতেও চান? পরে ড্যাশবোর্ড থেকে শিক্ষক প্রোফাইল সম্পূর্ণ করে নিজের রেট নিজে ঠিক করুন — ঘণ্টা হিসেবে, বিডিংয়ে, অথবা সম্পূর্ণ ফ্রি। ফ্রি পড়ালে সময়টা জমবে আপনার টাইম ব্যাংকে, অন্য শিক্ষকের কাছে শেখার জন্য।',
  regTeacherBtn: 'রেজিস্টার করুন →',
  regEyebrow: '— রেজিস্ট্রেশন', regTitle: 'এখনই <span class="u-line">রেজিস্টার</span> করুন।',
  regSub: 'শুধু নাম, ইমেইল আর ফোন — এক মিনিটে রেজিস্টার করে এখনই শেখা শুরু করুন। ছাত্র/শিক্ষক আলাদা নয়। পড়াতে চাইলে পরে ড্যাশবোর্ড থেকে শিক্ষক প্রোফাইল সম্পূর্ণ করুন।',
  photoQ: 'আপনি কীভাবে দেখাতে চান?',
  photoPersonal: 'আমার নাম', photoPersonalSub: 'আপনার নাম দেখানো হবে',
  photoGroup: 'গ্রুপ নাম', photoGroupSub: 'কোনো গ্রুপ / টিমের জন্য',
  photoAnon: 'অজ্ঞাত (Anonymous)', photoAnonSub: 'নাম লুকানো থাকবে',
  lblPhoto: 'ছবি', lblGroupName: 'গ্রুপের নাম (গ্রুপ ছবি হলে)', phGroupName: 'যেমন: Dhaka Study Circle',
  cvTitle: 'আপনার বিস্তারিত সিভি', mandatory: '(বাধ্যতামূলক)',
  lblFullName: 'পুরো নাম *', phName: 'আপনার পুরো নাম', lblEmail: 'ইমেইল *', phEmail: 'you@example.com',
  lblPassword: 'পাসওয়ার্ড *', phPass: 'একটি পাসওয়ার্ড দিন', lblPassword2: 'আবার পাসওয়ার্ড *', phPass2: 'একই পাসওয়ার্ড আবার',
  lblPhone: 'ফোন', lblMobile: 'মোবাইল', phPhone: '01XXXXXXXXX',
  lblEducation: 'শিক্ষাগত যোগ্যতা *', phEducation: 'মাস্টার্স সম্পন্ন / অনার্স সম্পন্ন',
  lblUniversity: 'বিশ্ববিদ্যালয় / প্রতিষ্ঠান *', phUniversity: 'ঢাকা বিশ্ববিদ্যালয়',
  lblProfession: 'পেশা *', phProfession: 'শিক্ষক / ছাত্র / প্রকৌশলী',
  lblPosition: 'পদবি', phPosition: 'প্রভাষক, SSC পরীক্ষার্থী…',
  lblExperience: 'অভিজ্ঞতা *', phExperience: '৫ বছর পড়ানোর অভিজ্ঞতা',
  lblSpeciality: 'বিশেষ দক্ষতা / স্কিল *', phSpeciality: 'পরিসংখ্যান, Excel, ইংরেজি',
  lblSubjects: 'বিষয়সমূহ *', phSubjects: 'পরিসংখ্যান, Excel',
  lblLevelCv: 'লেভেল *', phLevelCv: 'অনার্স / HSC / SSC',
  lblAddress: 'ঠিকানা *', phAddress: 'জেলা, বিভাগ',
  tabProfile: '👤 প্রোফাইল', tabStudent: '🎓 ছাত্র', tabTeacher: '👩‍🏫 শিক্ষক',
  ts1: 'যাচাইকৃত শিক্ষক CV', ts2: 'নিরাপদ বিকাশ পেমেন্ট — ক্লাস শেষ না হওয়া পর্যন্ত ধরে রাখা হয়', ts3: 'কোনো সমস্যা হলে পুরো টাকা ফেরত', ts4: 'ফ্রি পড়ান, ফ্রি শেখার সময় অর্জন করুন',
  findTeacherTitle: '🔍 শিক্ষক খুঁজুন',
  findTeacherSub: 'কীসে সাহায্য দরকার বলুন, শিক্ষক বেছে নিন — আপনার রিকোয়েস্ট শিক্ষকের কাছে পাঠানো হবে এবং নিচে My classes-এ নতুন ট্যাবে দেখা যাবে। একসঙ্গে সর্বোচ্চ ৩ জন শিক্ষক, প্রতি শিক্ষকের কাছে একটি করে কাজ।',
  findTeacherFull: 'আপনার ইতিমধ্যে ৩ জন শিক্ষক আছেন — প্রথমে নিচের একটি শিক্ষক ট্যাব মুছুন, তারপর নতুন শিক্ষক বেছে নিন।',
  helpThreeRule: 'একসঙ্গে সর্বোচ্চ ৩ জন শিক্ষকের কাছে শিখতে পারবেন — প্রতি শিক্ষকের জন্য ড্যাশবোর্ডে একটি ট্যাব থাকবে। নতুন শিক্ষক বেছে নিতে যেকোনো সময় ট্যাব মুছে ফেলুন।',
  lblAvail: 'কোন কোন দিন পড়াতে পারবেন', phAvail: 'সন্ধ্যা ৬টা – রাত ১০টা',
  availFrom: 'থেকে', availTo: 'পর্যন্ত',
  sortLbl: 'সাজান:', sortMatch: 'সেরা মিল', sortRate: 'সবচেয়ে কম রেট', sortRating: 'সর্বোচ্চ রেটিং', sortClasses: 'সবচেয়ে বেশি ক্লাস শেষ',
  fltFree: 'শুধু ফ্রি', fltTime: 'সময় নেন', fltToday: 'আজ পাওয়া যাবে', fltFav: '★ পছন্দের',
  dtTitle: 'ক্যামেরা ও মাইক্রোফোন পরীক্ষা করুন',
  dtIntro: 'ক্লাসের ৫ মিনিট আগে এটি করুন। কিছুই রেকর্ড বা কোথাও পাঠানো হয় না — পরীক্ষাটি শুধু আপনার ব্রাউজারেই চলে।',
  dtCam: '১. ক্যামেরা', dtCamWait: 'ক্যামেরা এখনো চালু হয়নি।', dtCamBtn: 'ক্যামেরা ও মাইক পরীক্ষা শুরু করুন',
  dtMic: '২. মাইক্রোফোন', dtMicWait: 'পরীক্ষা শুরুর পর কথা বলুন — বারটি নড়বে।',
  dtSpk: '৩. স্পিকার', dtSpkBtn: '🔊 পরীক্ষার শব্দ বাজান', dtSpkNote: 'একটি ছোট বিপ শুনতে পাবেন। না শুনলে ভলিউম দেখুন।',
  dtHelpTitle: 'ক্যামেরা বা মাইক আটকে আছে?',
  dtHelp1: 'ব্রাউজারের অ্যাড্রেস বারে লক / ক্যামেরা আইকনে চাপ দিয়ে এই সাইটের জন্য ক্যামেরা + মাইক্রোফোন অনুমতি দিন।',
  dtHelp2: 'ক্যামেরা ব্যবহার করা অন্য অ্যাপ (Zoom, Meet, ক্যামেরা অ্যাপ) বন্ধ করুন।',
  dtHelp3: 'পেজটি আবার লোড করে পরীক্ষা শুরু করুন।',
  dtBack: 'ড্যাশবোর্ডে ফিরুন',
  lblPricing: 'আপনি কীভাবে চার্জ করবেন?', priceHourly: 'ঘণ্টার রেট', priceBidding: 'বিডিং (ছাত্ররা দাম প্রস্তাব করবে)', priceFree: 'ফ্রি সার্ভিস',
  lblClassTime: 'ক্লাসের তারিখ ও সময়', joinNote: 'ক্লাসের লিংক লুকানো থাকে — আপনি ও আপনার শিক্ষক শুধু এই সময়ে Join Class বোতাম দিয়ে ঢুকতে পারবেন।',
  adminTitle: '🛡️ microedu অ্যাডমিন', adminExtTitle: '⏱️ সময় বাড়ানোর অনুরোধ',
  settingsTitle: '⚙️ সেটিংস — আমার তথ্য, পাসওয়ার্ড ও গোপনীয়তা',
  photoTitle: '🖼️ আমার প্রোফাইল ছবি', photoPickBtn: 'ছবি যোগ / বদল করুন', photoRemoveBtn: 'ছবি সরান',
  photoHint: 'আপনার ছবি শিক্ষক কার্ড ও প্রোফাইলে দেখা যাবে, যাতে ছাত্ররা আপনাকে চিনতে পারেন। বেনামি সদস্যদের ছবি কখনো দেখা যায় না।',
  crTitle: 'আপনার ক্লাস', crLoading: 'আপনার ক্লাসরুম খুলছে…', navDashboard: 'ড্যাশবোর্ড',
  dualRoleNote: 'একটি অ্যাকাউন্ট — শিখুন ও পড়ান। এখানে যে কেউ শিক্ষার্থী বা শিক্ষক হতে পারেন; যেকোনো সময় বদলে নিন।',
  feedbackCardTitle: '💬 microedu-কে বলুন', feedbackCardNote: 'শেষ হওয়া ক্লাসের রেটিং উপরের কার্ড থেকেই দিন — অথবা যেকোনো বিষয়ে এখানে microedu-কে লিখুন। ক্লাসে সমস্যা? জানালে সম্পূর্ণ টাকা ফেরত পাবেন।', lblGidOpt: 'ক্লাস GID (ঐচ্ছিক)',
  lblEmailOrId: 'ইমেইল অথবা মেম্বার আইডি', phEmailOrId: 'you@example.com অথবা 5',
  forgotLink: 'পাসওয়ার্ড ভুলে গেছেন?', forgotTitle: '🔑 পাসওয়ার্ড ভুলে গেছেন?',
  forgotNote: 'আপনার রেজিস্টার করা ইমেইল লিখুন। microedu আপনার পাসওয়ার্ড সাধারণ স্টার্টার পাসওয়ার্ডে রিসেট করে Gmail-এ জানিয়ে দেবে। তারপর সেটা দিয়ে সাইন ইন করে প্রোফাইল থেকে পাসওয়ার্ড বদলে নিন।',
  forgotBtn: 'microedu-কে আমার পাসওয়ার্ড রিসেট করতে বলুন',
  adminPwTitle: '🔑 পাসওয়ার্ড রিসেটের অনুরোধ', adminPayTitle: '💳 যাচাইয়ের অপেক্ষায় bKash পেমেন্ট',
  lblRate: 'রেট (টাকা / ঘণ্টা)',
  lblExpTime: 'বিষয়ভিত্তিক সময়', phExpTime: 'পরিসংখ্যান: শনি–বৃহস্পতি সন্ধ্যা ৬–৮টা · Excel: শুক্রবার সকাল ১০টা–১২টা',
  lblCvFile: 'সিভি ফাইল (ফাইলের নাম সংরক্ষিত হয়)', regSubmit: 'রেজিস্টার করুন — সম্পূর্ণ ফ্রি',
  dashEyebrow: '— আমার ড্যাশবোর্ড', dashTitle: 'আবার <span class="u-line">স্বাগতম</span>।',
  editDetailsTitle: '✏️ আমার তথ্য বদলান', changePassTitle: '🔑 পাসওয়ার্ড বদলান',
  lblFullNamePlain: 'পুরো নাম', lblAppear: 'আপনি কীভাবে দেখাবেন',
  lblCurPass: 'বর্তমান পাসওয়ার্ড', lblNewPass: 'নতুন পাসওয়ার্ড', lblNewPass2: 'নতুন পাসওয়ার্ড আবার',
  saveDetailsBtn: 'আমার তথ্য সেভ করুন', changePassBtn: 'পাসওয়ার্ড বদলান',
  phYourPass: 'আপনার পাসওয়ার্ড', signOutBtn: 'সাইন আউট', myProfile: 'আমার প্রোফাইল', notifTitle: '🔔 নোটিফিকেশন',
  viewStudentBtn: '🎓 ছাত্র হিসেবে', viewTeacherBtn: '👩‍🏫 শিক্ষক হিসেবে',
  subStayTitle: 'microedu তালিকায় থাকুন।', subStayText: 'পেইড প্ল্যান আপাতত বন্ধ আছে। শুধু আপনার ইমেইল ঠিকানাটি দিন — খবর, নতুন শিক্ষক আর অফারের জন্য আপনি microedu সাবস্ক্রিপশন তালিকায় থাকবেন।', lblSubEmail: 'ইমেইল ঠিকানা', subJoinBtn: 'আমার ইমেইল যোগ করুন', adminSubsTitle: '📧 সাবস্ক্রিপশন তালিকা (ইমেইল)',
  navBranches: 'ব্রাঞ্চসমূহ', brEyebrow: '— বিষয় ম্যাপিং', brTitle: 'বিষয়ভিত্তিক <span class="u-line">ম্যাপিং</span>।',
  brSub: 'স্কুল, কলেজ বা বিশ্ববিদ্যালয় — বিষয় বেছে নিন আর দেখুন কোন শিক্ষকরা ওই বিষয়ে সাহায্য করতে পারবেন। বিষয়ে চাপ দিলে সাহায্যের ফর্ম তৈরি হয়ে যাবে, শিক্ষকের নামে চাপ দিলে সরাসরি ওই শিক্ষককেই চাওয়া যাবে।',
  brPH: '⭐ পাবলিক হেলথ — আমাদের বিশেষ ব্রাঞ্চ', brPHSub: 'পাবলিক হেলথ বিশেষজ্ঞ ও শিক্ষক, বিশেষভাবে চিহ্নিত।',
  anonTitle: '🕶️ অজ্ঞাত মোড', anonLabel: 'সবার কাছ থেকে আমার নাম ও ফোন নম্বর লুকিয়ে রাখুন',
  anonHint: 'এটা চালু থাকলে অন্য সদস্যরা আপনাকে শুধু “Anonymous” হিসেবেই দেখবে — কিন্তু আপনার শিক্ষাগত যোগ্যতা দেখা যাবে, তাই পরিচয় না দিয়েই আপনি যে কাউকে পড়াতে বা যে কারো কাছ থেকে সাহায্য নিতে পারবেন। microedu আপনার তথ্য দেখতে পারবে।',
  walletTitle: 'আমার ওয়ালেট', forTeachers: '(শিক্ষকদের জন্য)', lblBalance: 'ব্যালেন্স:',
  lblWithdrawAmt: 'উত্তোলনের পরিমাণ (টাকা)', withdrawBtn: 'উত্তোলন করুন',
  reqToMeTitle: 'আমার কাছে আসা রিকোয়েস্ট', feedbackTitle: '⭐ মূল্যায়ন / ফিডব্যাক',
  flowTitle: 'আমার কার্যক্রমের ধারা', flowFull: 'পুরো কার্যক্রমের ধারা দেখুন →', flowAllReq: 'আমার সব রিকোয়েস্ট →', flowAllToMe: 'আমার কাছে আসা সব রিকোয়েস্ট →',
  flowS1: 'রিকোয়েস্ট পাঠানো', flowS2: 'শিক্ষক রাজি', flowS3: 'পেমেন্ট নিশ্চিত', flowS4: 'ক্লাস লিংক তৈরি', flowS5: 'সেশন', flowS6: 'শেষ ও পেমেন্ট',
  actTitle: 'পুরো কার্যক্রমের ধারা', actSub: 'প্রথম ভিজিট থেকে ক্লাস শেষ ও শিক্ষকের পেমেন্ট পর্যন্ত — টাকা ও সময়, দুইভাবেই। নিচের প্রতিটি ধাপে সেই কাজটি কোথায় হয় তার লিংক দেওয়া আছে।', actBack: '← আমার ড্যাশবোর্ডে ফিরুন', actCheck: 'দেখুন:',
  actT1: 'ভিজিটর এলেন', actD1: 'হোম পেজ · EN / বাংলা ভাষা বদল',
  actT2: 'রেজিস্টার বা সাইন ইন', actD2: 'নাম, ফোন, ইমেইল, পাসওয়ার্ড → মেম্বার আইডি · অথবা ইমেইল / মেম্বার আইডি দিয়ে সাইন ইন',
  actT3: 'পড়াতে চান?', actD3: 'পুরো শিক্ষক প্রোফাইল পূরণ করুন (সব CV তথ্য) → শিক্ষক প্রস্তুত',
  actT4: 'শিক্ষার্থী: Student ট্যাবে শিক্ষক বেছে নিন', actD4: 'সাইন ইন লাগবে · লেভেল, বিষয়, টপিক',
  actT5: 'পরামর্শ', actD5: 'মিলে যাওয়া শিক্ষক, ঘণ্টাপ্রতি রেটসহ · সবাইকে পাঠান / সেরা ৩ / microedu বেছে দেবে / নাম দিয়ে খুঁজুন',
  actT6: 'শিক্ষককে জানানো হলো', actD6: 'বেল → ড্যাশবোর্ড “Requests to me” · রিকোয়েস্টে দেখা যায় কখন পাঠানো, ক্লাসের সময়, কতক্ষণ বাকি',
  actT7: 'শিক্ষক রাজি হলেন?', actD7: 'রাজি — অথবা না করলে শিক্ষার্থী অন্য শিক্ষক বেছে নেবেন',
  actT8: 'শিক্ষার্থী আগাম পেমেন্ট করলেন', actD8: 'bKash → TrxID জমা → microedu (অ্যাডমিন) যাচাই → টাকা জমা (Escrow HELD)',
  actT9: 'নিরাপদ ক্লাস লিংক', actD9: 'ক্লাস এখানেই ব্রাউজারে হয় — অ্যাপ ইনস্টল করতে হয় না · লিংক ক্লাসের ১০ মিনিট আগে খোলে · নির্ধারিত সময় শেষ হলে নিজে থেকে বন্ধ হয়',
  actT10: 'সেশন হলো', actD10: 'অডিও / ভিডিও লিংকে সরাসরি ১-টু-১ ক্লাস',
  actT11: 'শিক্ষার্থী Done চিহ্নিত করলেন', actD11: 'শিক্ষার্থী নিশ্চিত করলেন ক্লাস শেষ হয়েছে',
  actT12: 'জমা টাকা ছাড়া হলো', actD12: 'শিক্ষকের ওয়ালেটে টাকা গেল · ফ্রি ক্লাস হলে শিক্ষক টাইম ক্রেডিট পেলেন',
  actT13: 'সম্পূর্ণ ✓', actD13: 'পরের রিকোয়েস্টের জন্য প্রস্তুত',
  actBranchTitle: 'অন্যভাবে গেলে', actBD1: 'শিক্ষক না করলেন', actBDD1: 'বুকিং বাতিল · শিক্ষার্থীকে জানানো হয় · শিক্ষার্থী অন্য শিক্ষক বেছে নেন',
  actBD2: 'ছাড়ার আগে সমস্যা?', actD2x: 'শিক্ষার্থীকে পুরো টাকা ফেরত · একবারে একজন শিক্ষক — বাকিরা ১ দিন বন্ধ, Done হলে বাকিদের তথ্য চলে যায়',
  actAlso: 'সাইটে আরও যা আছে', actAlso1: 'অজ্ঞাত মোড — নাম / ছবি / ফোন লুকান, যোগ্যতা দেখা যাবে · Teacher / Student ড্যাশবোর্ড টগল',
  actAlso2: 'সেশন টাইমআউট · নোটিফিকেশনের ইতিহাস + ডিলিট · শুধু ইমেইলে সাবস্ক্রিপশন (পেইড প্ল্যান বন্ধ আছে)',
  actAlso3: 'Subject Mapping (স্কুল / কলেজ / বিশ্ববিদ্যালয় / প্রফেশনাল) — আপাতত লুকানো, শিক্ষক বাড়লে আসবে',
  lblGid: 'ক্লাস GID', lblComment: 'মন্তব্য', phComment: 'ক্লাস কেমন ছিল?',
  lblRanking: 'র্যাংকিং', lblComplain: 'অভিযোগ', phComplain: 'কোনো সমস্যা? জানান — সমস্যা থাকলে সম্পূর্ণ টাকা ফেরত',
  feedbackBtn: 'ফিডব্যাক জমা দিন',
  peopleEyebrow: '— কমিউনিটি', peopleTitle: 'নিবন্ধিত <span class="u-line">সদস্য</span>।',
  thId: 'আইডি', thRole: 'ধরন', thName: 'নাম', thEmail: 'ইমেইল', thEducation: 'শিক্ষা', thUniversity: 'বিশ্ববিদ্যালয়', thProfession: 'পেশা', thExperience: 'অভিজ্ঞতা', thSubscription: 'সাবস্ক্রিপশন',
  refreshBtn: 'রিফ্রেশ',
  ctaTitle: 'আপনার পরের ক্লাস মাত্র এক টপিক দূরে।', ctaSub: 'ঠিক কোন অংশে আটকে আছেন তা জানান — বাকিটা শিক্ষক সামলে নেবেন।', ctaBtn: 'microedu.com-এ যোগ দিন — ফ্রি',
  footAbout: 'মাইক্রো এডু. সাপোর্ট — বাংলাদেশজুড়ে যাচাই করা শিক্ষকদের কাছ থেকে যেকোনো বিষয়ের যেকোনো অংশে, যেকোনো সময় সরাসরি অনলাইন টিউশন সাপোর্ট।',
  footExplore: 'ঘুরে দেখুন', regLink: 'রেজিস্ট্রেশন', footKnow: 'জেনে রাখুন',
  know1: '💳 bKash-এ আগাম পেমেন্ট', know2: '🛡️ সমস্যা হলে সম্পূর্ণ টাকা ফেরত', know3: '📍 ঢাকা, বাংলাদেশ', know4: '🕒 আপনার ফ্রি সময়ে সাপোর্ট',
  footCopy: '© ২০২৬ microedu.com — মাইক্রো এডু. সাপোর্ট', footTag: 'একই অ্যাকাউন্টে শিখুন ও পড়ান',
  /* User-friendliness plan (25 Nov 2026): FAQ, footer contact, chips,
     wallet / time-bank labels, sign-in note, people sign-in prompt. */
  navFaq: 'সাধারণ প্রশ্নোত্তর',
  footContact: '📞 +8801729071571 (ফোন ও WhatsApp) · ✉️ data2decision20@gmail.com',
  levelChipsLabel: 'আপনার লেভেল চাপুন — বা নিজে লিখুন:',
  helpChipsLabel: 'একটি বিষয় চাপুন — অথবা নিজে লিখুন:',
  helpExample: 'উদাহরণ: নবম শ্রেণি গণিত, অধ্যায় ৫, বীজগণিত — সামনে পরীক্ষা',
  helpWaiting: 'শিক্ষকরা সাধারণত কয়েক ঘণ্টার মধ্যে উত্তর দেন। microedu দুই পক্ষ থেকে ক্লাস ফাইনাল করে দেয়।',
  signInNote: 'একটি অ্যাকাউন্টেই শেখা ও পড়ানো — একবার সাইন ইন করুন, তারপর ড্যাশবোর্ড থেকে শিখুন বা পড়ান।',
  walletNote: 'Held = ক্লাস Done না হওয়া পর্যন্ত microedu টাকা নিরাপদে রাখছে। Released = শিক্ষককে দেওয়া হয়েছে। Refunded = শিক্ষার্থীকে ফেরত দেওয়া হয়েছে।',
  timeBankNote2: 'টাইম ক্রেডিট: ১ ঘণ্টা ফ্রি ক্লাস = ৬০ মিনিট আয়। শুধু যেসব শিক্ষক টাইম এক্সচেঞ্জে রাজি, তাদের কাছে এই ক্রেডিট খরচ করা যায়।',
  peopleSigninTitle: 'নিবন্ধিত সদস্য দেখতে সাইন ইন করুন',
  peopleSigninNote: 'সদস্য তালিকা শুধু সাইন ইন করা সদস্যদের জন্য। সাইন ইন করুন — অথবা এক মিনিটে ফ্রি রেজিস্টার করুন — তারপর এখানেই ফিরে আসবেন।',
  faqTitle: 'সাধারণ প্রশ্নোত্তর',
  faqSub: 'সদস্যরা সবচেয়ে বেশি যা জিজ্ঞেস করেন, তার সহজ উত্তর। তবুও আটকে গেলে microedu-র সঙ্গে যোগাযোগ করুন — নম্বর ও ইমেইল নিচে ফুটারে আছে।',
  faqQ1: 'টাকা ফেরত পাব কীভাবে?',
  faqA1: 'ক্লাসে কোনো সমস্যা হলে, ক্লাস Done চিহ্নিত হওয়ার আগেই microedu-কে জানান — পুরো টাকা ফেরত পাবেন। আপনার পেমেন্ট ক্লাস Done না হওয়া পর্যন্ত microedu-র কাছে নিরাপদে জমা (Held) থাকে, তাই ফেরত দেওয়ার টাকা সেখানেই আছে। Done হয়ে গেলে টাকা শিক্ষককে দেওয়া হয়, তখন আর ফেরত হয় না। <a href="activity">পুরো কার্যক্রমের ধারা দেখুন →</a>',
  faqQ2: 'শিক্ষক রিকোয়েস্ট না করলে কী হবে?',
  faqA2: 'বুকিং বাতিল হবে, আর আপনাকে সঙ্গে সঙ্গে জানানো হবে। সাজেশন থেকে অন্য শিক্ষক বেছে নিন, অথবা নতুন রিকোয়েস্ট পাঠান — microedu দুই পক্ষ থেকে ক্লাস ফাইনাল করে দেবে। <a href="activity">পুরো কার্যক্রমের ধারা দেখুন →</a>',
  faqQ3: 'ক্লাস চলাকালীন সমস্যা হলে কী করব?',
  faqA3: 'ক্লাস Done চিহ্নিত হওয়ার আগেই microedu-কে জানান: পেমেন্ট তখনো জমা আছে, তাই পুরো টাকা ফেরত পাবেন, আর ওই সাহায্যের অন্য শিক্ষকরা সঙ্গে সঙ্গে আবার পাওয়া যাবে। ক্লাস শেষ হয়ে Done হয়ে গেলেও জানান — আমরা দেখব।',
  faqQ4: 'টাইম ব্যাংক কীভাবে কাজ করে?',
  faqA4: 'ফ্রি ক্লাস পড়ালেই টাইম ক্রেডিট আয় হয়: ১ ঘণ্টা = ৬০ মিনিট। এই ক্রেডিট দিয়ে যেসব শিক্ষক টাইম এক্সচেঞ্জে রাজি, তাদের কাছে শিখতে পারবেন। টাকার ক্লাস সবসময় bKash-এ দিতে হয়, টাইম ক্রেডিট দিয়ে নয়।',
  faqQ5: 'microedu-তে কীভাবে পড়াব?',
  faqA5: 'একবার রেজিস্টার করুন — শেখা ও পড়ানোর জন্য একটাই অ্যাকাউন্ট — তারপর ড্যাশবোর্ড থেকে আপনার পুরো শিক্ষক প্রোফাইল সম্পূর্ণ করুন; প্রতিটি CV ঘর পূরণ করা বাধ্যতামূলক। সেভ হলেই ছাত্ররা তাদের Student ট্যাবের সাজেশনে আপনাকে খুঁজে পাবে। নিজের রেট নিজে ঠিক করুন: ঘণ্টা হিসেবে, বিডিংয়ে, অথবা সম্পূর্ণ ফ্রি — দামের কোনো সিলিং নেই।',
  faqQ6: 'microedu-র সঙ্গে যোগাযোগ করব কীভাবে?',
  faqA6: 'ফোন বা WhatsApp করুন +8801729071571 নম্বরে, অথবা ইমেইল করুন data2decision20@gmail.com-এ। প্রতিটি রিকোয়েস্ট microedu দুই পক্ষ থেকে ফাইনাল করে মিটিংয়ের ব্যবস্থা করে — সাইটে সরাসরি মেসেজ করার কোনো ব্যবস্থা নেই।',
  faqQ7: 'রিকোয়েস্ট পেন্ডিং থেকে গেলে কী হয়?',
  faqA7: 'কিছুই চিরদিন আটকে থাকে না। রিকোয়েস্ট পাঠানোর ৫ দিন পরও পেন্ডিং থাকলে microedu যার কাজ বাকি তাকে মনে করিয়ে দেয়। ৭ দিন পর এটি নিজে থেকেই বন্ধ হয়ে যায় এবং দুই পক্ষকে জানানো হয় — কোনো টাকা কাটা হয় না, শিক্ষার্থী যেকোনো সময় নতুন রিকোয়েস্ট পাঠাতে পারেন। নিজের পেন্ডিং রিকোয়েস্ট বাতিল করা, কিংবা শেষ হওয়া ক্লাস ড্যাশবোর্ড থেকে সরানো — যেকোনো সময় নিজেই করতে পারেন।',
  faqQ8: 'কেন আমি নতুন রিকোয়েস্ট পাঠাতে বা ক্লাসে যোগ দিতে পারছি না?',
  installTitle: 'microedu অ্যাপটি নিন',
  installText: 'আপনার ফোনে microedu ইনস্টল করুন — হোম স্ক্রিন থেকে এক ট্যাপে খুলবে, পুরো স্ক্রিনে ক্লাস হবে, আর ধীর ইন্টারনেটেও দ্রুত খুলবে। সম্পূর্ণ ফ্রি, Play Store লাগবে না।',
  installP1: '📱 হোম স্ক্রিনে আইকন',
  installP2: '⚡ সঙ্গে সঙ্গে খোলে',
  installP3: '🔔 ড্যাশবোর্ডে ক্লাসের রিমাইন্ডার',
  installIos: 'iPhone-এ: Safari-র Share বাটনে ট্যাপ করে “Add to Home Screen” চাপুন।',
  installDone: '✔ এই ডিভাইসে অ্যাপটি ইনস্টল করা আছে।',
  installBtn: '📲 অ্যাপ ইনস্টল করুন',
  faqA8: 'আপনার শেষ সেশন শেষ হয়েছে, কিন্তু এখনো বন্ধ করা হয়নি। ড্যাশবোর্ডে সেই ক্লাসটি খুলে Done চিহ্নিত করুন (শিক্ষক টাকা পাবেন), অথবা কারণসহ ফেরত চান (টাকা সম্পূর্ণ ফেরত পাবেন)। যেকোনো একটি করলেই নতুন রিকোয়েস্ট ও ক্লাস আবার খুলে যাবে। microedu ১ম দিন ও ৫ম দিনে মনে করিয়ে দেয়; ৭ দিন কোনো সাড়া না পেলে পেমেন্টটি নিজে থেকেই শিক্ষককে দেওয়া হয়, যাতে যে ক্লাস হয়েছে তার জন্য শিক্ষক কখনো টাকা ছাড়া না থাকেন — আর সমস্যা হলে ফেরত চাইতে আপনার হাতে পুরো ৭ দিন থাকে।',
};
const i18nOriginals = [];
function captureOriginals() {
  document.querySelectorAll('[data-i18n]').forEach(el => i18nOriginals.push([el, 'text', el.textContent]));
  document.querySelectorAll('[data-i18n-html]').forEach(el => i18nOriginals.push([el, 'html', el.innerHTML]));
  document.querySelectorAll('[data-i18n-ph]').forEach(el => i18nOriginals.push([el, 'ph', el.getAttribute('placeholder') || '']));
}
function applyLang(lang) {
  for (const [el, kind, orig] of i18nOriginals) {
    const key = el.getAttribute(kind === 'text' ? 'data-i18n' : kind === 'html' ? 'data-i18n-html' : 'data-i18n-ph');
    const val = lang === 'bn' && BN[key] !== undefined ? BN[key] : orig;
    if (kind === 'text') el.textContent = val;
    else if (kind === 'html') el.innerHTML = val;
    else el.setAttribute('placeholder', val);
  }
  document.documentElement.lang = lang === 'bn' ? 'bn' : 'en';
  const lt = $('langToggle');
  if (lt) lt.textContent = lang === 'bn' ? 'EN' : 'BN';
  localStorage.setItem('microedu_lang', lang);
  rerenderDynamic();
}
/* Dynamic regions (request cards, banner, wallet, suggestions) render
   their text at draw time — switching language must redraw them, or the
   dashboard stays in the previous language. */
function rerenderDynamic() {
  try {
    renderBottomNav();
    renderInstallUI();
    if (token && $('dashMain')) {
      if (lastMineData) renderMine(lastMineData);
      loadMine(); loadWallet(); loadTimebank();
      api('/api/me').then(d => { me = d.person; showProfile(d.person, d.cv); }).catch(() => {});
    }
    const st = $('suggestTitle');
    if (st && !st.classList.contains('hidden') && $('suggestBtn')) $('suggestBtn').click();
    if ($('todayStrip')) loadToday();
    const ts = $('tSearch');
    if (ts && ts.value) ts.dispatchEvent(new Event('input'));
    if ($('peopleBody')) loadPeople();
  } catch (e) { /* page without these regions */ }
}
captureOriginals();
function bindLangToggle() {
  const lt = $('langToggle');
  if (lt && !lt.dataset.bound) { lt.dataset.bound = '1'; lt.addEventListener('click', () => applyLang(curLang() === 'bn' ? 'en' : 'bn')); }
}
document.addEventListener('change', e => {
  if (e.target.name === 'qHoursRadio' && $('qHours')) { $('qHours').value = e.target.value; saveHelpDraft(); if (typeof calcTotal === 'function') calcTotal(); }
  if (e.target.name === 'tPricingRadio' && $('tPricing')) $('tPricing').value = e.target.value;
  if (e.target.name === 'tTimeExRadio' && $('tTimeEx')) $('tTimeEx').checked = e.target.value === 'yes';
});
bindLangToggle();
document.addEventListener('DOMContentLoaded', bindLangToggle);
/* Frozen tab bar sits exactly under the sticky header, any screen. */
function setHeaderHeight() {
  const bar = document.querySelector('.topbar');
  if (bar) document.documentElement.style.setProperty('--header-h', bar.offsetHeight + 'px');
}
setHeaderHeight();
window.addEventListener('resize', setHeaderHeight);
document.addEventListener('DOMContentLoaded', setHeaderHeight);
setTimeout(setHeaderHeight, 600);
setTimeout(setHeaderHeight, 1800);
/* Default language (Decision B): remember the visitor's last choice;
   with no choice stored, open in Bangla first. */
applyLang(localStorage.getItem('microedu_lang') === 'en' ? 'en' : 'bn');

/* ---------- PWA: installable app + mobile bottom navigation ---------- */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; renderInstallUI(); });
window.addEventListener('appinstalled', () => { deferredInstall = null; try { localStorage.setItem('microedu_installed', '1'); } catch (e) {} renderInstallUI(); });

async function promptInstall() {
  if (deferredInstall) {
    deferredInstall.prompt();
    const choice = await deferredInstall.userChoice.catch(() => null);
    if (choice && choice.outcome === 'accepted') deferredInstall = null;
    renderInstallUI();
    return;
  }
  if (isIOS()) { const h = $('installIos'); if (h) { h.classList.remove('hidden'); h.scrollIntoView({ behavior: 'smooth', block: 'center' }); } return; }
  alert(L({ en: 'To install: open this site in Chrome on your Android phone, then tap Install — or use the browser menu “Install app / Add to Home screen”.', bn: 'ইনস্টল করতে: Android ফোনে Chrome-এ এই সাইটটি খুলুন, তারপর Install চাপুন — অথবা ব্রাউজার মেনু থেকে “Install app / Add to Home screen” বেছে নিন।' }));
}

function renderInstallUI() {
  const installed = isStandalone() || localStorage.getItem('microedu_installed') === '1';
  /* Header install button (all pages, only when install is possible). */
  let hb = $('installHdrBtn');
  if (!installed && deferredInstall && !hb) {
    const actions = document.querySelector('.top-actions');
    if (actions) {
      hb = document.createElement('button');
      hb.id = 'installHdrBtn'; hb.type = 'button'; hb.className = 'btn btn-primary install-hdr';
      hb.onclick = promptInstall;
      actions.appendChild(hb);
    }
  }
  if (hb) { hb.textContent = '📲 ' + L({ en: 'Install app', bn: 'অ্যাপ ইনস্টল' }); hb.classList.toggle('hidden', installed || !deferredInstall); }
  /* Home-page install section. */
  const btn = $('installBtn'), done = $('installDone'), ios = $('installIos');
  if (btn) { btn.onclick = promptInstall; btn.classList.toggle('hidden', installed); }
  if (done) done.classList.toggle('hidden', !installed);
  if (ios && isIOS() && !installed) ios.classList.remove('hidden');
  /* Slim install banner under the header (dismissible for 14 days). */
  let bar = $('installBar');
  const dismissedAt = Number(localStorage.getItem('microedu_install_dismissed') || 0);
  const showBar = !installed && (deferredInstall || isIOS()) && (Date.now() - dismissedAt > 14 * 86400000);
  if (showBar && !bar) {
    const header = document.querySelector('header.topbar');
    if (header) {
      bar = document.createElement('div');
      bar.id = 'installBar'; bar.className = 'install-bar';
      header.after(bar);
    }
  }
  if (bar) {
    bar.classList.toggle('hidden', !showBar);
    if (showBar) bar.innerHTML = `<img src="/icon-192.png" alt="" class="install-bar-icon"><span>${esc(L({ en: 'Install the microedu app — faster, full-screen, one tap away.', bn: 'microedu অ্যাপ ইনস্টল করুন — দ্রুত, পুরো স্ক্রিনে, এক ট্যাপেই।' }))}</span><button type="button" class="btn btn-primary btn-sm" id="installBarBtn">${esc(L({ en: 'Install', bn: 'ইনস্টল' }))}</button><button type="button" class="install-bar-x" id="installBarX" aria-label="Dismiss">✕</button>`;
    const bb = $('installBarBtn'); if (bb) bb.onclick = promptInstall;
    const bx = $('installBarX'); if (bx) bx.onclick = () => { try { localStorage.setItem('microedu_install_dismissed', String(Date.now())); } catch (e) {} renderInstallUI(); };
  }
}

/* Mobile bottom tab bar — app-style navigation on phones. */
function renderBottomNav() {
  let nav = $('bottomNav');
  if (!nav) {
    nav = document.createElement('nav');
    nav.id = 'bottomNav'; nav.className = 'bottom-nav';
    nav.setAttribute('aria-label', 'App');
    document.body.appendChild(nav);
  }
  const path = location.pathname.replace(/\/$/, '') || '/';
  const tabs = [
    { href: '/', icon: '🏠', label: { en: 'Home', bn: 'হোম' }, match: ['/'] },
    { href: '/dashboard', icon: '🎓', label: { en: 'Find Teacher', bn: 'শিক্ষক খুঁজুন' }, match: ['/help'] },
    { href: '/dashboard', icon: '👤', label: { en: 'My Classes', bn: 'আমার ক্লাস' }, match: ['/dashboard', '/activity'] },
    { href: '/faq', icon: '❓', label: { en: 'FAQ', bn: 'জিজ্ঞাসা' }, match: ['/faq'] }
  ];
  nav.innerHTML = tabs.map(t => `<a href="${t.href}" class="bn-tab${t.match.includes(path) ? ' active' : ''}"><span class="bn-ic">${t.icon}</span><span class="bn-lb">${esc(L(t.label))}</span></a>`).join('');
}
renderBottomNav();
renderInstallUI();

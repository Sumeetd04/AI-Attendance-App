/* SnapClass — web edition (Vercel + Supabase)
   Mirrors the Streamlit app in ../app.py: teacher & student portals,
   subjects, QR join codes, attendance logs. Data lives in the same
   Supabase tables the Python app uses; if Supabase is unreachable the
   app transparently falls back to a local demo store so it always runs. */

const cfg = window.SNAPCLASS_CONFIG || {};
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const state = {
  mode: "connecting", // 'supabase' | 'demo'
  supabase: null,
  teacher: null,
  student: null,
  teacherSubjects: [],
  roster: [], // [{student, present, source}]
  capturedEmbedding: null,
  stream: null,
  faceModelsReady: false,
  faceModelsLoading: null,
};

/* ---------------- utilities ---------------- */
function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = msg;
  $("#toast-wrap").appendChild(t);
  setTimeout(() => t.remove(), 3800);
}
function showError(el, msg) {
  const e = typeof el === "string" ? $(el) : el;
  if (!e) return;
  e.textContent = msg;
  e.hidden = !msg;
}
function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function fmtTime(ts) {
  try {
    return new Date(ts).toLocaleString(undefined, {
      year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    });
  } catch { return ts || "N/A"; }
}
// bcryptjs 2.4.3 exposes window.dcodeIO.bcrypt; vendor-globals.js aliases it
// to window.bcrypt. Resolve both so a CDN-loaded copy works too.
function getBcrypt() {
  return window.bcrypt || (window.dcodeIO && window.dcodeIO.bcrypt) || null;
}
function hasBcrypt() { return !!getBcrypt(); }
function hashPassword(pwd) {
  const b = getBcrypt();
  return b.hashSync(pwd, b.genSaltSync(10));
}
function verifyPassword(pwd, stored) {
  if (!stored) return false;
  if (stored.startsWith("$2")) {
    const b = getBcrypt();
    if (!b) return false;
    try { return b.compareSync(pwd, stored); } catch { return false; }
  }
  return stored === pwd; // demo-mode seeded accounts only
}
const libsReady = window.__libsReady || Promise.resolve();

/* ---------------- demo store (localStorage fallback) ---------------- */
const DEMO_KEY = "snapclass_demo_v1";
function demoSeed() {
  const demoHash = hasBcrypt() ? hashPassword("demo1234") : "demo1234";
  return {
    teachers: [
      { teacher_id: 1, username: "demo", password: demoHash, name: "Demo Teacher" },
    ],
    students: [
      { student_id: 1, name: "Aarav Sharma", face_embedding: null, voice_embedding: null },
      { student_id: 2, name: "Diya Patel", face_embedding: null, voice_embedding: null },
      { student_id: 3, name: "Kabir Singh", face_embedding: null, voice_embedding: null },
    ],
    subjects: [
      { subject_id: 1, subject_code: "CS101", name: "Introduction to Computer Science", section: "A", teacher_id: 1 },
    ],
    subject_students: [
      { student_id: 1, subject_id: 1 },
      { student_id: 2, subject_id: 1 },
      { student_id: 3, subject_id: 1 },
    ],
    attendance_logs: [
      { student_id: 1, subject_id: 1, timestamp: nowStamp(), is_present: true },
      { student_id: 2, subject_id: 1, timestamp: nowStamp(), is_present: true },
      { student_id: 3, subject_id: 1, timestamp: nowStamp(), is_present: false },
    ],
    seq: { teacher: 2, student: 4, subject: 2 },
  };
}
function demoLoad() {
  try {
    const raw = localStorage.getItem(DEMO_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  const seed = demoSeed();
  demoSave(seed);
  return seed;
}
function demoSave(db) {
  try { localStorage.setItem(DEMO_KEY, JSON.stringify(db)); } catch { /* ignore */ }
}

/* ---------------- data layer ---------------- */
async function dbTeacherByUsername(username) {
  if (state.mode === "demo") {
    return demoLoad().teachers.find((t) => t.username === username) || null;
  }
  const { data, error } = await state.supabase
    .from("teachers").select("*").eq("username", username).limit(1);
  if (error) throw error;
  return data?.[0] || null;
}
async function dbCreateTeacher({ username, password, name }) {
  if (state.mode === "demo") {
    const db = demoLoad();
    const row = { teacher_id: db.seq.teacher++, username, password, name };
    db.teachers.push(row);
    demoSave(db);
    return row;
  }
  const { data, error } = await state.supabase
    .from("teachers").insert({ username, password, name }).select("*").single();
  if (error) throw error;
  return data;
}
async function dbListStudents() {
  if (state.mode === "demo") return demoLoad().students;
  const { data, error } = await state.supabase.from("students").select("*");
  if (error) throw error;
  return data || [];
}
async function dbCreateStudent(name, faceEmbedding) {
  if (state.mode === "demo") {
    const db = demoLoad();
    const row = { student_id: db.seq.student++, name, face_embedding: faceEmbedding || null, voice_embedding: null };
    db.students.push(row);
    demoSave(db);
    return row;
  }
  const { data, error } = await state.supabase
    .from("students")
    .insert({ name, face_embedding: faceEmbedding || null, voice_embedding: null })
    .select("*").single();
  if (error) throw error;
  return data;
}
async function dbTeacherSubjects(teacherId) {
  let subjects;
  if (state.mode === "demo") {
    const db = demoLoad();
    subjects = db.subjects.filter((s) => s.teacher_id === teacherId);
    return subjects.map((s) => ({
      ...s,
      total_students: db.subject_students.filter((x) => x.subject_id === s.subject_id).length,
      total_classes: new Set(db.attendance_logs.filter((l) => l.subject_id === s.subject_id).map((l) => l.timestamp)).size,
    }));
  }
  const { data, error } = await state.supabase.from("subjects").select("*").eq("teacher_id", teacherId);
  if (error) throw error;
  subjects = data || [];
  const enriched = [];
  for (const s of subjects) {
    const [enr, logs] = await Promise.all([
      state.supabase.from("subject_students").select("student_id").eq("subject_id", s.subject_id),
      state.supabase.from("attendance_logs").select("timestamp").eq("subject_id", s.subject_id),
    ]);
    enriched.push({
      ...s,
      total_students: enr.data?.length || 0,
      total_classes: new Set((logs.data || []).map((l) => l.timestamp)).size,
    });
  }
  return enriched;
}
async function dbCreateSubject({ subject_code, name, section, teacher_id }) {
  if (state.mode === "demo") {
    const db = demoLoad();
    const row = { subject_id: db.seq.subject++, subject_code, name, section, teacher_id };
    db.subjects.push(row);
    demoSave(db);
    return row;
  }
  const { data, error } = await state.supabase
    .from("subjects").insert({ subject_code, name, section, teacher_id }).select("*").single();
  if (error) throw error;
  return data;
}
async function dbSubjectByCode(code) {
  if (state.mode === "demo") {
    return demoLoad().subjects.find((s) => s.subject_code === code) || null;
  }
  const { data, error } = await state.supabase
    .from("subjects").select("*").eq("subject_code", code).limit(1);
  if (error) throw error;
  return data?.[0] || null;
}
async function dbIsEnrolled(studentId, subjectId) {
  if (state.mode === "demo") {
    return demoLoad().subject_students.some((x) => x.student_id === studentId && x.subject_id === subjectId);
  }
  const { data, error } = await state.supabase
    .from("subject_students").select("student_id").eq("student_id", studentId).eq("subject_id", subjectId).limit(1);
  if (error) throw error;
  return (data || []).length > 0;
}
async function dbEnroll(studentId, subjectId) {
  if (state.mode === "demo") {
    const db = demoLoad();
    if (!db.subject_students.some((x) => x.student_id === studentId && x.subject_id === subjectId)) {
      db.subject_students.push({ student_id: studentId, subject_id: subjectId });
      demoSave(db);
    }
    return;
  }
  const { error } = await state.supabase.from("subject_students").insert({ student_id: studentId, subject_id: subjectId });
  if (error) throw error;
}
async function dbUnenroll(studentId, subjectId) {
  if (state.mode === "demo") {
    const db = demoLoad();
    db.subject_students = db.subject_students.filter((x) => !(x.student_id === studentId && x.subject_id === subjectId));
    demoSave(db);
    return;
  }
  const { error } = await state.supabase
    .from("subject_students").delete().eq("student_id", studentId).eq("subject_id", subjectId);
  if (error) throw error;
}
async function dbEnrolledStudents(subjectId) {
  if (state.mode === "demo") {
    const db = demoLoad();
    const ids = db.subject_students.filter((x) => x.subject_id === subjectId).map((x) => x.student_id);
    return db.students.filter((s) => ids.includes(s.student_id));
  }
  const { data, error } = await state.supabase
    .from("subject_students").select("students(*)").eq("subject_id", subjectId);
  if (error) throw error;
  return (data || []).map((n) => n.students).filter(Boolean);
}
async function dbStudentSubjects(studentId) {
  if (state.mode === "demo") {
    const db = demoLoad();
    return db.subject_students
      .filter((x) => x.student_id === studentId)
      .map((x) => ({ subjects: db.subjects.find((s) => s.subject_id === x.subject_id) }))
      .filter((n) => n.subjects);
  }
  const { data, error } = await state.supabase
    .from("subject_students").select("subjects(*)").eq("student_id", studentId);
  if (error) throw error;
  return data || [];
}
async function dbStudentAttendance(studentId) {
  if (state.mode === "demo") {
    return demoLoad().attendance_logs.filter((l) => l.student_id === studentId);
  }
  const { data, error } = await state.supabase.from("attendance_logs").select("*").eq("student_id", studentId);
  if (error) throw error;
  return data || [];
}
async function dbCreateAttendance(logs) {
  if (state.mode === "demo") {
    const db = demoLoad();
    db.attendance_logs.push(...logs);
    demoSave(db);
    return;
  }
  const { error } = await state.supabase.from("attendance_logs").insert(logs);
  if (error) throw error;
}
async function dbTeacherAttendance(teacherId) {
  if (state.mode === "demo") {
    const db = demoLoad();
    const mySubjects = db.subjects.filter((s) => s.teacher_id === teacherId);
    return db.attendance_logs
      .filter((l) => mySubjects.some((s) => s.subject_id === l.subject_id))
      .map((l) => ({ ...l, subjects: mySubjects.find((s) => s.subject_id === l.subject_id) }));
  }
  const { data, error } = await state.supabase
    .from("attendance_logs").select("*, subjects!inner(*)").eq("subjects.teacher_id", teacherId);
  if (error) throw error;
  return data || [];
}

/* ---------------- connection ---------------- */
async function connect() {
  const badge = $("#db-badge");
  try {
    await libsReady;
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_PUBLISHABLE_KEY) throw new Error("no config");
    let createClient = window.supabase && window.supabase.createClient;
    if (!createClient) {
      const mod = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
      createClient = mod.createClient;
    }
    const client = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_PUBLISHABLE_KEY);
    const { error } = await client.from("teachers").select("teacher_id").limit(1);
    if (error) throw error;
    state.supabase = client;
    state.mode = "supabase";
    badge.textContent = "● Supabase connected";
    badge.classList.add("ok");
  } catch (e) {
    console.warn("Supabase unavailable, using local demo mode:", e);
    state.mode = "demo";
    demoLoad();
    badge.textContent = "● Demo mode (local data)";
    badge.classList.add("demo");
    badge.title = "Supabase unreachable or tables missing — data is stored locally in your browser. Restore the Supabase project / create tables (see supabase/schema.sql) to go live.";
  }
  restoreSession();
}

/* ---------------- session ---------------- */
const SESSION_KEY = "snapclass_session_v1";
function saveSession() {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      teacher: state.teacher, student: state.student,
    }));
  } catch { /* ignore */ }
}
function clearSession() {
  state.teacher = null;
  state.student = null;
  try { localStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
}
function restoreSession() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch { /* ignore */ }
  if (!s) { showView("home"); return; }
  if (s.teacher) { state.teacher = s.teacher; enterTeacherDashboard(); return; }
  if (s.student) { state.student = s.student; enterStudentDashboard(); return; }
  showView("home");
}
function syncUserChip() {
  const chip = $("#user-chip");
  const btn = $("#logout-btn");
  const who = state.teacher || state.student;
  if (who) {
    chip.hidden = false;
    btn.hidden = false;
    chip.textContent = `${state.teacher ? "👩‍🏫" : "🎒"} ${who.name}`;
  } else {
    chip.hidden = true;
    btn.hidden = true;
  }
}

/* ---------------- routing ---------------- */
const VIEWS = ["home", "teacher-login", "teacher-register", "teacher-dashboard", "student-login", "student-dashboard"];
function showView(name) {
  for (const v of VIEWS) {
    const el = $(`#view-${v}`);
    if (el) el.hidden = v !== name;
  }
  syncUserChip();
  window.scrollTo({ top: 0 });
}
function go(destination) {
  if (destination === "home") {
    if (state.teacher) return enterTeacherDashboard();
    if (state.student) return enterStudentDashboard();
    return showView("home");
  }
  if (destination === "teacher") {
    if (state.teacher) return enterTeacherDashboard();
    return showView("teacher-login");
  }
  if (destination === "student") {
    if (state.student) return enterStudentDashboard();
    showView("student-login");
    loadStudentPicker();
    return;
  }
  showView(destination);
}

/* ---------------- modals ---------------- */
function openModal(sel) {
  const m = $(sel);
  if (m && !m.open) m.showModal();
}
function closeModal(sel) {
  const m = $(sel);
  if (m && m.open) m.close();
}
$$("[data-close]").forEach((b) => b.addEventListener("click", () => b.closest("dialog")?.close()));

/* ---------------- face recognition (browser, best-effort) ---------------- */
// Weights are vendored under models/ (served by Vercel); jsDelivr is the fallback.
const FACE_MODEL_BASES = [
  new URL("models", document.baseURI).href.replace(/\/$/, ""),
  "https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js@master/weights",
];
async function ensureFaceModels() {
  if (state.faceModelsReady) return true;
  await libsReady;
  if (!window.faceapi) return false;
  if (!state.faceModelsLoading) {
    state.faceModelsLoading = (async () => {
      const fa = window.faceapi;
      let lastErr = null;
      for (const base of FACE_MODEL_BASES) {
        try {
          await Promise.all([
            fa.nets.tinyFaceDetector.loadFromUri(base),
            fa.nets.faceLandmark68Net.loadFromUri(base),
            fa.nets.faceRecognitionNet.loadFromUri(base),
          ]);
          state.faceModelsReady = true;
          return true;
        } catch (e) {
          lastErr = e;
        }
      }
      throw lastErr || new Error("face models unavailable");
    })().catch((e) => {
      console.warn("Face models failed to load:", e);
      state.faceModelsLoading = null;
      return false;
    });
  }
  return state.faceModelsLoading;
}
async function faceDescriptorsFrom(source) {
  const ok = await ensureFaceModels();
  if (!ok || !window.faceapi) return null;
  try {
    const detections = await window.faceapi
      .detectAllFaces(source, new window.faceapi.TinyFaceDetectorOptions())
      .withFaceLandmarks()
      .withFaceDescriptors();
    return detections || [];
  } catch (e) {
    console.warn("Face detection failed:", e);
    return null;
  }
}
function nearestStudent(descriptor, students) {
  let best = null;
  let bestDist = Infinity;
  const d = Array.from(descriptor);
  for (const s of students) {
    const emb = s.face_embedding;
    if (!emb || emb.length !== d.length) continue;
    let sum = 0;
    for (let i = 0; i < d.length; i++) sum += (emb[i] - d[i]) ** 2;
    const dist = Math.sqrt(sum);
    if (dist < bestDist) { bestDist = dist; best = s; }
  }
  return bestDist <= 0.6 ? { student: best, distance: bestDist } : null;
}
function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

/* ---------------- camera helpers ---------------- */
async function startCamera(videoEl) {
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
    videoEl.srcObject = state.stream;
    videoEl.hidden = false;
    return true;
  } catch (e) {
    console.warn("Camera unavailable:", e);
    return false;
  }
}
function stopCamera() {
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
}
function captureVideoFrame(videoEl, canvasEl) {
  canvasEl.width = videoEl.videoWidth || 640;
  canvasEl.height = videoEl.videoHeight || 480;
  canvasEl.getContext("2d").drawImage(videoEl, 0, 0, canvasEl.width, canvasEl.height);
  return canvasEl;
}

/* ---------------- teacher auth ---------------- */
$("#teacher-login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("#tl-error", "");
  const username = $("#tl-username").value.trim();
  const password = $("#tl-password").value;
  const btn = $("#tl-submit");
  btn.disabled = true;
  try {
    const teacher = await dbTeacherByUsername(username);
    if (teacher && String(teacher.password || "").startsWith("$2") && !hasBcrypt()) {
      showError("#tl-error", "Security library failed to load — refresh the page and try again.");
    } else if (teacher && verifyPassword(password, teacher.password)) {
      state.teacher = teacher;
      saveSession();
      toast(`Welcome back, ${teacher.name}!`);
      enterTeacherDashboard();
    } else {
      showError("#tl-error", "Invalid username and password combo");
    }
  } catch (err) {
    console.error(err);
    showError("#tl-error", "Could not reach the database. Try again in a moment.");
  } finally {
    btn.disabled = false;
  }
});
$("#tl-to-register").addEventListener("click", () => showView("teacher-register"));
$("#tr-to-login").addEventListener("click", () => showView("teacher-login"));

$("#teacher-register-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("#tr-error", "");
  showError("#tr-success", "");
  const username = $("#tr-username").value.trim();
  const name = $("#tr-name").value.trim();
  const password = $("#tr-password").value;
  const confirm = $("#tr-confirm").value;
  const btn = $("#tr-submit");
  if (password !== confirm) return showError("#tr-error", "Password doesn't match");
  if (state.mode === "supabase" && !hasBcrypt()) {
    return showError("#tr-error", "Security library failed to load — check your connection and retry.");
  }
  btn.disabled = true;
  try {
    const existing = await dbTeacherByUsername(username);
    if (existing) return showError("#tr-error", "Username already taken");
    const hash = hasBcrypt() ? hashPassword(password) : password;
    await dbCreateTeacher({ username, password: hash, name });
    showError("#tr-success", "Successfully created! Log in now");
    setTimeout(() => showView("teacher-login"), 900);
  } catch (err) {
    console.error(err);
    showError("#tr-error", "Unexpected Error! " + (err.message || ""));
  } finally {
    btn.disabled = false;
  }
});

/* ---------------- teacher dashboard ---------------- */
async function enterTeacherDashboard() {
  if (!state.teacher) return showView("teacher-login");
  $("#teacher-welcome").textContent = `Welcome back, ${state.teacher.name} 👋`;
  showView("teacher-dashboard");
  await refreshTeacherSubjects();
  await renderRecords();
  await loadRoster();
}
async function refreshTeacherSubjects() {
  try {
    state.teacherSubjects = await dbTeacherSubjects(state.teacher.teacher_id);
  } catch (e) {
    console.error(e);
    state.teacherSubjects = [];
  }
  renderSubjectsGrid();
  const sel = $("#att-subject-select");
  sel.innerHTML = "";
  for (const s of state.teacherSubjects) {
    const opt = document.createElement("option");
    opt.value = s.subject_id;
    opt.textContent = `${s.name} - ${s.subject_code}`;
    sel.appendChild(opt);
  }
  if (!state.teacherSubjects.length) {
    const opt = document.createElement("option");
    opt.textContent = "No subjects yet — create one in Manage Subjects";
    opt.disabled = true;
    sel.appendChild(opt);
  }
}
function renderSubjectsGrid() {
  const wrap = $("#subjects-grid");
  wrap.innerHTML = "";
  if (!state.teacherSubjects.length) {
    wrap.innerHTML = `<div class="empty-note">No subjects found yet — create your first subject above.</div>`;
    return;
  }
  for (const s of state.teacherSubjects) {
    const card = document.createElement("div");
    card.className = "subject-card";
    card.innerHTML = `
      <h4>${escapeHtml(s.name)}</h4>
      <div><span class="subject-code">${escapeHtml(s.subject_code)}</span> · Section ${escapeHtml(s.section || "—")}</div>
      <div class="subject-stats"><span>🫂 ${s.total_students} Students</span><span>🕰️ ${s.total_classes} Classes</span></div>
      <button class="btn btn-outline btn-sm">Share Code: ${escapeHtml(s.name)}</button>`;
    card.querySelector("button").addEventListener("click", () => openShareModal(s));
    wrap.appendChild(card);
  }
}
function escapeHtml(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function openShareModal(subject) {
  const origin = window.location.origin + window.location.pathname.replace(/[^/]*$/, "");
  const joinUrl = `${origin}?join-code=${encodeURIComponent(subject.subject_code)}`;
  $("#share-link").textContent = joinUrl;
  $("#share-code").textContent = subject.subject_code;
  $("#share-qr").src = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=4&data=${encodeURIComponent(joinUrl)}`;
  $("#share-copy-btn").onclick = async () => {
    try { await navigator.clipboard.writeText(joinUrl); toast("Join link copied!"); }
    catch { toast("Copy failed — long-press the link to copy it."); }
  };
  openModal("#modal-share");
}
$("#open-create-subject").addEventListener("click", () => {
  showError("#cs-error", "");
  openModal("#modal-create-subject");
});
$("#create-subject-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("#cs-error", "");
  const payload = {
    subject_code: $("#cs-code").value.trim(),
    name: $("#cs-name").value.trim(),
    section: $("#cs-section").value.trim(),
    teacher_id: state.teacher.teacher_id,
  };
  if (!payload.subject_code || !payload.name || !payload.section) {
    return showError("#cs-error", "Please fill all the fields");
  }
  try {
    await dbCreateSubject(payload);
    closeModal("#modal-create-subject");
    e.target.reset();
    toast("Subject Created Successfully!");
    await refreshTeacherSubjects();
    await loadRoster();
  } catch (err) {
    console.error(err);
    showError("#cs-error", "Error: " + (err.message || "could not create subject"));
  }
});

/* tabs */
$$(".tab").forEach((tab) => tab.addEventListener("click", () => {
  $$(".tab").forEach((t) => t.classList.toggle("active", t === tab));
  const name = tab.dataset.tab;
  $("#panel-take").hidden = name !== "take";
  $("#panel-manage").hidden = name !== "manage";
  $("#panel-records").hidden = name !== "records";
  if (name === "records") renderRecords();
  if (name === "manage") refreshTeacherSubjects();
}));

/* ---------------- take attendance ---------------- */
async function loadRoster() {
  const sel = $("#att-subject-select");
  const subjectId = sel.value ? Number(sel.value) : null;
  const wrap = $("#att-roster");
  wrap.innerHTML = "";
  state.roster = [];
  if (!subjectId) {
    wrap.innerHTML = `<div class="empty-note">You haven't created any subjects yet! Please create one to begin (Manage Subjects tab).</div>`;
    $("#att-save-btn").disabled = true;
    return;
  }
  $("#att-save-btn").disabled = false;
  let students = [];
  try { students = await dbEnrolledStudents(subjectId); } catch (e) { console.error(e); }
  if (!students.length) {
    wrap.innerHTML = `<div class="empty-note">No students enrolled in this course yet. Share the subject code / QR so students can join.</div>`;
    return;
  }
  state.roster = students.map((s) => ({ student: s, present: false, source: "" }));
  renderRoster();
}
function renderRoster() {
  const wrap = $("#att-roster");
  wrap.innerHTML = "";
  for (const row of state.roster) {
    const div = document.createElement("div");
    div.className = "roster-row";
    div.innerHTML = `
      <div><span class="name">${escapeHtml(row.student.name)}</span>
      <span class="src">${row.source ? escapeHtml(row.source) : "Not marked yet"}</span></div>
      <div class="toggle">
        <button data-v="present" class="${row.present ? "on-present" : ""}">✅ Present</button>
        <button data-v="absent" class="${!row.present ? "on-absent" : ""}">❌ Absent</button>
      </div>`;
    div.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      row.present = b.dataset.v === "present";
      if (!row.present) row.source = "";
      renderRoster();
    }));
    wrap.appendChild(div);
  }
}
$("#att-subject-select").addEventListener("change", loadRoster);
$("#att-all-present").addEventListener("click", () => {
  state.roster.forEach((r) => { r.present = true; if (!r.source) r.source = "Marked by teacher"; });
  renderRoster();
});
$("#att-scan-btn").addEventListener("click", () => $("#att-photo-input").click());
$("#att-photo-input").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const status = $("#att-scan-status");
  status.textContent = "Deep scanning classroom photo… (loading face models on first use)";
  const img = await loadImageFromFile(file);
  const detections = await faceDescriptorsFrom(img);
  if (!detections) {
    status.textContent = "⚠️ Face AI could not load in this browser/network. You can mark students manually below — attendance saving works the same.";
    return;
  }
  if (!detections.length) {
    status.textContent = "No faces found in that photo. Try a clearer classroom snapshot.";
    return;
  }
  const enrolled = state.roster.map((r) => r.student);
  let matched = 0;
  for (const det of detections) {
    const hit = nearestStudent(det.descriptor, enrolled);
    if (hit) {
      const row = state.roster.find((r) => r.student.student_id === hit.student.student_id);
      if (row && !row.present) {
        row.present = true;
        row.source = `📸 Photo scan (distance ${hit.distance.toFixed(2)})`;
        matched++;
      }
    }
  }
  renderRoster();
  status.textContent = matched
    ? `✅ AI matched ${matched} enrolled student(s) from ${detections.length} face(s). Review, then Confirm & Save.`
    : `Scanned ${detections.length} face(s) — no enrolled student matched (threshold 0.60). Mark manually below.`;
  e.target.value = "";
});
$("#att-save-btn").addEventListener("click", async () => {
  showError("#att-error", "");
  showError("#att-success", "");
  const subjectId = Number($("#att-subject-select").value);
  if (!subjectId || !state.roster.length) return showError("#att-error", "No students to save attendance for.");
  const ts = nowStamp();
  const logs = state.roster.map((r) => ({
    student_id: r.student.student_id,
    subject_id: subjectId,
    timestamp: ts,
    is_present: !!r.present,
  }));
  const btn = $("#att-save-btn");
  btn.disabled = true;
  try {
    await dbCreateAttendance(logs);
    const present = logs.filter((l) => l.is_present).length;
    showError("#att-success", `✅ Attendance taken — ${present}/${logs.length} present. Saved to records.`);
    toast("Attendance taken");
    await refreshTeacherSubjects();
    await renderRecords();
  } catch (err) {
    console.error(err);
    showError("#att-error", "Sync failed! " + (err.message || ""));
  } finally {
    btn.disabled = false;
  }
});
async function renderRecords() {
  const wrap = $("#records-wrap");
  if (!state.teacher) return;
  let records = [];
  try { records = await dbTeacherAttendance(state.teacher.teacher_id); }
  catch (e) { console.error(e); }
  if (!records.length) {
    wrap.innerHTML = `<div class="empty-note">No attendance recorded yet. Take your first attendance to see records here.</div>`;
    return;
  }
  const groups = new Map();
  for (const r of records) {
    const key = `${r.timestamp}|${r.subject_id}`;
    if (!groups.has(key)) {
      groups.set(key, {
        time: r.timestamp,
        subject: r.subjects?.name || "Subject",
        code: r.subjects?.subject_code || "",
        present: 0, total: 0,
      });
    }
    const g = groups.get(key);
    g.total++;
    if (r.is_present) g.present++;
  }
  const rows = [...groups.values()].sort((a, b) => String(b.time).localeCompare(String(a.time)));
  wrap.innerHTML = `
    <table class="records"><thead><tr><th>Time</th><th>Subject</th><th>Subject Code</th><th>Attendance Stats</th></tr></thead>
    <tbody>${rows.map((g) => `<tr><td>${fmtTime(g.time)}</td><td>${escapeHtml(g.subject)}</td><td>${escapeHtml(g.code)}</td><td>✅ ${g.present} / ${g.total} Students</td></tr>`).join("")}</tbody></table>`;
}

/* ---------------- student login / register ---------------- */
async function loadStudentPicker() {
  const wrap = $("#student-picker");
  wrap.innerHTML = `<span class="hint">Loading students…</span>`;
  try {
    const students = await dbListStudents();
    wrap.innerHTML = "";
    if (!students.length) {
      wrap.innerHTML = `<span class="hint">No registered students yet — create the first profile above.</span>`;
      return;
    }
    for (const s of students) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = s.name;
      b.addEventListener("click", () => loginStudent(s));
      wrap.appendChild(b);
    }
  } catch (e) {
    console.error(e);
    wrap.innerHTML = `<span class="hint">Could not load students.</span>`;
  }
}
function loginStudent(student) {
  state.student = student;
  saveSession();
  stopCamera();
  toast(`Welcome Back ${student.name}`);
  enterStudentDashboard();
}
$("#student-cam-btn").addEventListener("click", async () => {
  const video = $("#student-video");
  const ok = await startCamera(video);
  if (ok) {
    $("#student-camera-placeholder").hidden = true;
    $("#student-photo-preview").hidden = true;
    $("#student-snap-btn").disabled = false;
    $("#student-face-status").textContent = "Camera on — center your face, then capture.";
  } else {
    $("#student-face-status").textContent = "⚠️ Camera blocked/unavailable. Upload a photo instead, or pick your profile below.";
  }
});
$("#student-upload-btn").addEventListener("click", () => $("#student-file-input").click());

async function handleStudentPhoto(sourceEl, isVideo) {
  const status = $("#student-face-status");
  showError("#student-login-error", "");
  const preview = $("#student-photo-preview");
  if (isVideo) {
    const canvas = captureVideoFrame($("#student-video"), $("#student-canvas"));
    preview.src = canvas.toDataURL("image/jpeg", 0.85);
  } else {
    preview.src = sourceEl.src;
  }
  preview.hidden = false;
  $("#student-camera-placeholder").hidden = true;
  status.textContent = "AI is scanning…";
  const detections = await faceDescriptorsFrom(sourceEl);
  if (!detections) {
    state.capturedEmbedding = null;
    status.textContent = "⚠️ Face AI models could not load here (network). You can still create a profile with your name — face login will work once models load, or use the profile picker.";
    return;
  }
  if (!detections.length) {
    state.capturedEmbedding = null;
    status.textContent = "Face not found! Position your face in the center and try again.";
    return;
  }
  if (detections.length > 1) {
    state.capturedEmbedding = Array.from(detections[0].descriptor);
    status.textContent = "Multiple faces found — using the first face for your profile.";
    return;
  }
  state.capturedEmbedding = Array.from(detections[0].descriptor);
  status.textContent = "✅ Face captured. If this face is registered you'll be logged in below; otherwise create your profile.";
}
$("#student-snap-btn").addEventListener("click", async () => {
  const video = $("#student-video");
  if (!video.srcObject) return;
  await handleStudentPhoto(video, true);
  await tryFaceLogin();
});
$("#student-file-input").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const img = await loadImageFromFile(file);
  await handleStudentPhoto(img, false);
  await tryFaceLogin();
  e.target.value = "";
});
async function tryFaceLogin() {
  if (!state.capturedEmbedding) return false;
  try {
    const students = await dbListStudents();
    const hit = nearestStudent(state.capturedEmbedding, students);
    if (hit) {
      loginStudent(hit.student);
      return true;
    }
    showError("#student-login-error", "Face not recognized! You might be a new student — create your profile below.");
    return false;
  } catch (e) {
    console.error(e);
    return false;
  }
}
$("#student-register-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("#sr-name").value.trim();
  if (!name) return;
  const btn = $("#sr-submit");
  btn.disabled = true;
  try {
    const row = await dbCreateStudent(name, state.capturedEmbedding);
    toast(`Profile Created! Hi ${name}!`);
    loginStudent(row);
  } catch (err) {
    console.error(err);
    showError("#student-login-error", "Could not create profile: " + (err.message || "try again"));
  } finally {
    btn.disabled = false;
  }
});

/* ---------------- student dashboard ---------------- */
async function enterStudentDashboard() {
  if (!state.student) return showView("student-login");
  $("#student-welcome").textContent = `Welcome, ${state.student.name} 🎒`;
  showView("student-dashboard");
  await renderStudentDashboard();
  maybeAutoEnroll();
}
async function renderStudentDashboard() {
  const grid = $("#student-subjects-grid");
  const history = $("#student-history");
  grid.innerHTML = "";
  history.innerHTML = "";
  let subjects = [];
  let logs = [];
  try {
    [subjects, logs] = await Promise.all([
      dbStudentSubjects(state.student.student_id),
      dbStudentAttendance(state.student.student_id),
    ]);
  } catch (e) {
    console.error(e);
    grid.innerHTML = `<div class="empty-note">Could not load your subjects.</div>`;
    return;
  }
  const stats = {};
  for (const log of logs) {
    stats[log.subject_id] = stats[log.subject_id] || { total: 0, attended: 0 };
    stats[log.subject_id].total++;
    if (log.is_present) stats[log.subject_id].attended++;
  }
  if (!subjects.length) {
    grid.innerHTML = `<div class="empty-note">You are not enrolled in any subject yet. Tap “Enroll in Subject” and enter your teacher's subject code.</div>`;
  }
  for (const node of subjects) {
    const sub = node.subjects;
    if (!sub) continue;
    const st = stats[sub.subject_id] || { total: 0, attended: 0 };
    const pct = st.total ? Math.round((st.attended / st.total) * 100) : 0;
    const card = document.createElement("div");
    card.className = "subject-card";
    card.innerHTML = `
      <h4>${escapeHtml(sub.name)}</h4>
      <div><span class="subject-code">${escapeHtml(sub.subject_code)}</span> · Section ${escapeHtml(sub.section || "—")}</div>
      <div class="subject-stats"><span>📅 Total ${st.total}</span><span>✅ Attended ${st.attended}</span></div>
      <div class="progress"><div style="width:${pct}%"></div></div>
      <button class="btn btn-ghost btn-sm">🗑 Unenroll from this course</button>`;
    card.querySelector("button").addEventListener("click", async () => {
      try {
        await dbUnenroll(state.student.student_id, sub.subject_id);
        toast(`Unenrolled from ${sub.name} successfully!`);
        renderStudentDashboard();
      } catch (e) {
        console.error(e);
        toast("Unenroll failed — try again.");
      }
    });
    grid.appendChild(card);
  }
  if (!logs.length) {
    history.innerHTML = `<div class="empty-note">No attendance yet.</div>`;
    return;
  }
  const sorted = [...logs].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  history.innerHTML = `
    <table class="records"><thead><tr><th>Time</th><th>Status</th></tr></thead>
    <tbody>${sorted.slice(0, 20).map((l) => `<tr><td>${fmtTime(l.timestamp)}</td><td>${l.is_present ? "✅ Present" : "❌ Absent"}</td></tr>`).join("")}</tbody></table>`;
}
$("#open-enroll").addEventListener("click", () => {
  showError("#enroll-error", "");
  showError("#enroll-success", "");
  openModal("#modal-enroll");
});
$("#enroll-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("#enroll-error", "");
  showError("#enroll-success", "");
  const code = $("#enroll-code").value.trim();
  if (!code) return showError("#enroll-error", "Please enter a subject code");
  try {
    const subject = await dbSubjectByCode(code);
    if (!subject) return showError("#enroll-error", "Subject Code not found!");
    if (await dbIsEnrolled(state.student.student_id, subject.subject_id)) {
      return showError("#enroll-error", "You are already enrolled in this program");
    }
    await dbEnroll(state.student.student_id, subject.subject_id);
    showError("#enroll-success", "Successfully enrolled!");
    toast(`Enrolled in ${subject.name}!`);
    setTimeout(() => {
      closeModal("#modal-enroll");
      e.target.reset();
      renderStudentDashboard();
    }, 700);
  } catch (err) {
    console.error(err);
    showError("#enroll-error", "Enrollment failed: " + (err.message || "try again"));
  }
});

/* join-code deep link (?join-code=CS101) — mirrors app.py auto-enroll */
async function maybeAutoEnroll() {
  const code = new URLSearchParams(window.location.search).get("join-code");
  if (!code || !state.student) return;
  try {
    const subject = await dbSubjectByCode(code);
    if (!subject) {
      $("#auto-enroll-text").textContent = "Subject Code not found!";
      $("#auto-enroll-yes").hidden = true;
      openModal("#modal-auto-enroll");
      return;
    }
    if (await dbIsEnrolled(state.student.student_id, subject.subject_id)) {
      $("#auto-enroll-text").textContent = `You're already enrolled in ${subject.name}!`;
      $("#auto-enroll-yes").hidden = true;
      openModal("#modal-auto-enroll");
      return;
    }
    $("#auto-enroll-yes").hidden = false;
    $("#auto-enroll-text").innerHTML = `Would you like to enroll in <b>${escapeHtml(subject.name)}</b>?`;
    openModal("#modal-auto-enroll");
    $("#auto-enroll-yes").onclick = async () => {
      try {
        await dbEnroll(state.student.student_id, subject.subject_id);
        toast("Joined successfully!");
        clearJoinCode();
        closeModal("#modal-auto-enroll");
        renderStudentDashboard();
      } catch (e) {
        showError("#auto-enroll-error", "Enrollment failed — try again.");
      }
    };
  } catch (e) {
    console.error(e);
  }
}
function clearJoinCode() {
  const url = new URL(window.location.href);
  url.searchParams.delete("join-code");
  history.replaceState({}, "", url);
}
$("#auto-enroll-no").addEventListener("click", () => {
  clearJoinCode();
  closeModal("#modal-auto-enroll");
});

/* ---------------- global wiring ---------------- */
$$("[data-nav]").forEach((el) => el.addEventListener("click", (e) => {
  e.preventDefault();
  go(el.dataset.nav);
}));
$("#logout-btn").addEventListener("click", () => {
  clearSession();
  stopCamera();
  toast("Logged out");
  showView("home");
});
document.addEventListener("click", (e) => {
  const m = e.target.closest?.("dialog");
  if (m && e.target === m) m.close();
});
window.addEventListener("scroll", () => {
  const h = document.documentElement;
  const max = h.scrollHeight - h.clientHeight;
  $("#scroll-progress").style.width = (max > 0 ? (h.scrollTop / max) * 100 : 0) + "%";
});

/* ---------------- boot ---------------- */
connect();

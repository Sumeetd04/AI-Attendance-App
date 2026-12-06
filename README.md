# SnapClass — AI Attendance System

SnapClass is a smart classroom attendance app that uses facial recognition and voice recognition to automatically mark student attendance, removing the need for manual roll calls.

## Features
- Teacher and student login/registration
- Face enrollment and recognition-based attendance
- Voice enrollment and recognition-based attendance
- Subject/class management for teachers
- QR-based enrollment sharing
- Attendance logs and history per subject

## Tech Stack
- **Frontend/App**: Streamlit
- **Backend/Database**: Supabase (PostgreSQL)
- **Face Recognition**: `face_recognition`, `dlib`
- **Voice Recognition**: `resemblyzer`, `librosa`

## Setup

1. Clone the repo and install dependencies:
   ```
   pip install -r requirements.txt
   ```

2. Create a Supabase project and set up the required tables (see `src/database/db.py` for schema).

3. Add your credentials to `.streamlit/secrets.toml`:
   ```toml
   SUPABASE_URL = "your-project-url"
   SUPABASE_PUBLISHABLE_KEY = "your-publishable-key"
   ```

4. Run the app:
   ```
   streamlit run app.py
   ```

## Deploy on Vercel (web edition)

Vercel is serverless and cannot run Streamlit's long-lived Python server
(plus heavy native deps like `dlib`/`librosa`), so the repo also contains
`web/` — a Vercel-native edition of the same app:

- Same Supabase tables (`teachers`, `students`, `subjects`,
  `subject_students`, `attendance_logs`) — see `supabase/schema.sql`
- Teacher register/login (bcrypt, compatible with the Streamlit hashes),
  subjects, QR join codes (`?join-code=CS101`), attendance taking + records
- Student face-ID login/enrollment using browser face-api.js models
  (128-D embeddings, best-effort in-browser matching) with a profile-picker
  fallback, enroll/unenroll, and attendance history
- If Supabase is unreachable, the web app automatically falls back to a
  local demo store in the browser so it always loads (demo teacher:
  `demo` / `demo1234`)

Deploy:

1. Import this repo in Vercel with **Root Directory = `web`** (framework:
   Other, no build command, no output directory). If you import with the
   default repo root instead, the root `vercel.json` publishes `web/` as
   static output, so that works too.
2. Make sure the Supabase tables exist (run `supabase/schema.sql` in the
   Supabase SQL Editor) and that the project is not paused.
3. The public Supabase URL + publishable (anon) key live in
   `web/config.js` — that key is designed to be public and is protected by
   Row Level Security. Never commit the secret/service-role key there.
   The same values are also set as Vercel project environment variables
   (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`) for reference.

The original Streamlit app (`app.py` + `src/`) is unchanged and remains
the way to run the full dlib/resemblyzer face + voice pipelines locally
or on Streamlit Community Cloud.

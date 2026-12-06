-- SnapClass database schema (matches src/database/db.py usage)
-- Run this in Supabase SQL Editor if the tables do not exist yet.
-- The Streamlit app and the Vercel web edition share these tables.

create table if not exists public.teachers (
  teacher_id bigint generated always as identity primary key,
  username text not null unique,
  password text not null,
  name text not null
);

create table if not exists public.students (
  student_id bigint generated always as identity primary key,
  name text not null,
  face_embedding jsonb,
  voice_embedding jsonb
);

create table if not exists public.subjects (
  subject_id bigint generated always as identity primary key,
  subject_code text not null,
  name text not null,
  section text,
  teacher_id bigint not null references public.teachers(teacher_id) on delete cascade
);

create table if not exists public.subject_students (
  student_id bigint not null references public.students(student_id) on delete cascade,
  subject_id bigint not null references public.subjects(subject_id) on delete cascade,
  primary key (student_id, subject_id)
);

create table if not exists public.attendance_logs (
  log_id bigint generated always as identity primary key,
  student_id bigint not null references public.students(student_id) on delete cascade,
  subject_id bigint not null references public.subjects(subject_id) on delete cascade,
  timestamp timestamptz not null default now(),
  is_present boolean not null default false
);

-- The original Streamlit app talks to Supabase with the publishable (anon)
-- key, so anon needs access. These permissive policies match that design;
-- tighten them before using this in a multi-tenant production setting.
alter table public.teachers enable row level security;
alter table public.students enable row level security;
alter table public.subjects enable row level security;
alter table public.subject_students enable row level security;
alter table public.attendance_logs enable row level security;

drop policy if exists snapclass_all_teachers on public.teachers;
create policy snapclass_all_teachers on public.teachers
  for all to anon, authenticated using (true) with check (true);

drop policy if exists snapclass_all_students on public.students;
create policy snapclass_all_students on public.students
  for all to anon, authenticated using (true) with check (true);

drop policy if exists snapclass_all_subjects on public.subjects;
create policy snapclass_all_subjects on public.subjects
  for all to anon, authenticated using (true) with check (true);

drop policy if exists snapclass_all_subject_students on public.subject_students;
create policy snapclass_all_subject_students on public.subject_students
  for all to anon, authenticated using (true) with check (true);

drop policy if exists snapclass_all_attendance_logs on public.attendance_logs;
create policy snapclass_all_attendance_logs on public.attendance_logs
  for all to anon, authenticated using (true) with check (true);

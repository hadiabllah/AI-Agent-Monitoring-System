-- Schema for moving the event store to Supabase (slice 1 of the build plan).
-- Run this once in the Supabase SQL editor (Dashboard → SQL Editor → New query → Run).
-- The server writes to these tables through server/store/supabase.js.

create table if not exists sessions (
  id           text primary key,              -- agent's session / thread id
  agent        text not null check (agent in ('claude-code', 'codex')),
  project_path text,
  started_at   timestamptz not null default now(),
  ended_at     timestamptz
);

create table if not exists events (
  id          uuid primary key,
  session_id  text not null references sessions (id) on delete cascade,
  agent       text not null,
  type        text not null check (type in (
                'session_start', 'prompt', 'plan', 'file_read', 'file_edit', 'command',
                'test', 'search', 'message', 'waiting', 'task_done', 'session_end',
                'error', 'other')),
  status      text check (status in ('started', 'completed', 'failed')),
  summary     text not null,
  raw         jsonb,
  created_at  timestamptz not null default now()
);

-- Upgrading a database made before 'waiting' and 'session_end' existed: the
-- "create table if not exists" above leaves the old check in place, so replace it.
alter table events drop constraint if exists events_type_check;
alter table events add constraint events_type_check check (type in (
  'session_start', 'prompt', 'plan', 'file_read', 'file_edit', 'command',
  'test', 'search', 'message', 'waiting', 'task_done', 'session_end',
  'error', 'other'));

create index if not exists events_session_time on events (session_id, created_at);
create index if not exists events_errors on events (created_at) where type = 'error';

-- Dashboard accounts (sign up / log in). Managed by server/auth.js, which stores an
-- scrypt hash of the password, never the password itself.
create table if not exists app_users (
  id            uuid primary key,
  email         text not null unique,
  name          text not null,
  password_hash text not null,
  created_at    timestamptz not null default now()
);

-- Each account's agent token: hooks send it so their sessions are saved under that account.
alter table app_users add column if not exists hook_token text unique;

-- Every session and event belongs to the account whose agent token sent it.
-- Rows recorded before accounts existed keep user_id = null and show on no dashboard.
-- To give them to your account, run:
--   update sessions set user_id = (select id from app_users where email = 'you@example.com') where user_id is null;
--   update events   set user_id = (select id from app_users where email = 'you@example.com') where user_id is null;
alter table sessions add column if not exists user_id uuid references app_users (id) on delete cascade;
alter table events   add column if not exists user_id uuid references app_users (id) on delete cascade;
create index if not exists sessions_user on sessions (user_id);
create index if not exists events_user_time on events (user_id, created_at);

-- Later slices
create table if not exists tasks (
  id          uuid primary key default gen_random_uuid(),
  session_id  text not null references sessions (id) on delete cascade,
  title       text not null,
  status      text not null default 'pending'
              check (status in ('pending', 'in_progress', 'completed', 'failed')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists screenshots (
  id          uuid primary key default gen_random_uuid(),
  session_id  text not null references sessions (id) on delete cascade,
  task_id     uuid references tasks (id) on delete set null,
  image_path  text not null,                  -- path in Supabase Storage
  page_url    text,
  captured_at timestamptz not null default now()
);

-- Lock the tables down. The server uses the service_role key, which bypasses RLS,
-- so it keeps working. Read policies for logged-in users come with the auth slice.
alter table sessions    enable row level security;
alter table events      enable row level security;
alter table tasks       enable row level security;
alter table screenshots enable row level security;
alter table app_users   enable row level security;

-- Enable realtime so the React dashboard can subscribe to new events later.
-- Only added when it isn't already, so the whole file can be run again safely.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'events'
  ) then
    alter publication supabase_realtime add table events;
  end if;
end $$;

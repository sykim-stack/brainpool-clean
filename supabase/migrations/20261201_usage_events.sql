-- supabase/migrations/20261201_usage_events.sql
-- CoreRing A+B T0: usage_events append-only store
-- Design: SPEC-T0-USAGE-EVENT-STORE / DESIGN-BASELINE-CORERING-AB
-- No slot_id, no scores, no FK to tb_trans_logs

create table if not exists usage_events (
  id uuid primary key default gen_random_uuid(),
  event_type text not null,
  occurred_at timestamptz not null default now(),
  actor_ref text not null,
  experience_id uuid null,
  surface text null,
  language text null,
  payload jsonb not null default '{}'::jsonb,
  source_ref text null,
  created_at timestamptz not null default now(),
  constraint usage_events_type_check check (
    event_type in (
      'translation_revised',
      'vocabulary_saved',
      'vocabulary_meaning_updated'
    )
  )
);

create index if not exists idx_usage_events_type_occurred
  on usage_events (event_type, occurred_at desc);

create index if not exists idx_usage_events_actor_occurred
  on usage_events (actor_ref, occurred_at desc);

alter table usage_events enable row level security;

-- Read for authenticated tooling; writes via service_role only (RLS bypass)
create policy "usage_events_select_authenticated"
  on usage_events for select
  to authenticated
  using (true);

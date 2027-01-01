-- KIIP listening practice answers.
-- Listening items are generated from the single DB original
-- (kiip_lesson_grammar examples + kiip_lesson_words); no listening
-- content copy is stored. item_key points back to the original:
--   g:<grammar_id>:<example_index>  (hear the sentence, pick the same)
--   w:<word_id>                     (hear the word, pick the meaning)
-- Sessions reuse kiip_sessions. Server (service role) only; no anon policies.

create table if not exists public.kiip_listening_answers (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.kiip_sessions(id) on delete cascade,
  lesson_id text not null references public.kiip_lessons(id),
  item_key text not null,
  kind text not null check (kind in ('sentence', 'word')),
  selected_index smallint not null check (selected_index between 0 and 3),
  selected_text text,
  is_correct boolean not null,
  replay_count smallint not null default 0 check (replay_count >= 0),
  answered_at timestamptz not null default now(),
  unique (session_id, item_key)
);

create index if not exists kiip_listening_answers_session_idx
  on public.kiip_listening_answers(session_id);

create index if not exists kiip_listening_answers_lesson_idx
  on public.kiip_listening_answers(lesson_id, answered_at desc);

alter table public.kiip_listening_answers enable row level security;

-- Application uses service-role client only (same pattern as kiip_answers).

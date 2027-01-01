-- KIIP lesson layer: the lesson (과) original lives in the single DB.
-- Space (KIIP 학습공간) is the design/test surface; CoreRing KIIP is where
-- students actually study. Both read this one original — no second copy.
-- Apply in Supabase SQL Editor (existing path, see CORERING_STATUS.md).

create table if not exists public.kiip_lessons (
  id text primary key,
  stage smallint not null check (stage between 1 and 6),
  lesson_no smallint not null check (lesson_no > 0),
  title text not null,
  goal text,
  status text not null default 'draft' check (status in ('draft', 'approved', 'rejected', 'archived')),
  source text not null default 'manual' check (source in ('manual', 'generated', 'imported')),
  version integer not null default 1 check (version > 0),
  reviewed_at timestamptz,
  reviewed_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (stage, lesson_no)
);

create table if not exists public.kiip_lesson_words (
  id text primary key,
  lesson_id text not null references public.kiip_lessons(id) on delete cascade,
  sort_order integer not null default 0,
  word text not null,
  meaning text,
  example text,
  status text not null default 'draft' check (status in ('draft', 'approved', 'rejected', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.kiip_lesson_grammar (
  id text primary key,
  lesson_id text not null references public.kiip_lessons(id) on delete cascade,
  sort_order integer not null default 0,
  pattern text not null,
  explanation text,
  examples jsonb not null default '[]'::jsonb check (jsonb_typeof(examples) = 'array'),
  status text not null default 'draft' check (status in ('draft', 'approved', 'rejected', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Questions can belong to a lesson. Nullable: existing stage question bank
-- rows keep working without a lesson link.
alter table public.kiip_questions
  add column if not exists lesson_id text references public.kiip_lessons(id) on delete set null;

create index if not exists kiip_lessons_stage_status_idx
  on public.kiip_lessons(stage, status, lesson_no);
create index if not exists kiip_lesson_words_lesson_idx
  on public.kiip_lesson_words(lesson_id, sort_order);
create index if not exists kiip_lesson_grammar_lesson_idx
  on public.kiip_lesson_grammar(lesson_id, sort_order);
create index if not exists kiip_questions_lesson_idx
  on public.kiip_questions(lesson_id);

alter table public.kiip_lessons enable row level security;
alter table public.kiip_lesson_words enable row level security;
alter table public.kiip_lesson_grammar enable row level security;

-- The application reads and writes these tables only through the server-side
-- service-role client. No anon/authenticated policy is intentionally exposed.

-- Draft seed: confirmed stage-3 lesson metadata + grammar patterns only.
-- Lesson body (words / grammar explanations / 12 questions each) is inserted
-- from the space export after this migration is applied; nothing is invented
-- here. 1과 title is unconfirmed, so it is not seeded.
insert into public.kiip_lessons
  (id, stage, lesson_no, title, status, source)
values
  ('kiip3-lesson-02', 3, 2, '성격', 'draft', 'manual'),
  ('kiip3-lesson-03', 3, 3, '지역 복지 서비스', 'draft', 'manual'),
  ('kiip3-lesson-04', 3, 4, '교환과 환불', 'draft', 'manual')
on conflict (id) do update set
  stage = excluded.stage,
  lesson_no = excluded.lesson_no,
  title = excluded.title,
  updated_at = now();

insert into public.kiip_lesson_grammar
  (id, lesson_id, sort_order, pattern, status)
values
  ('kiip3-lesson-03-grammar-01', 'kiip3-lesson-03', 1, '-는지 알다/모르다', 'draft'),
  ('kiip3-lesson-03-grammar-02', 'kiip3-lesson-03', 2, '-다가', 'draft'),
  ('kiip3-lesson-04-grammar-01', 'kiip3-lesson-04', 1, '-(으)ㄹ 만하다', 'draft'),
  ('kiip3-lesson-04-grammar-02', 'kiip3-lesson-04', 2, '-아/어 가지고', 'draft')
on conflict (id) do update set
  lesson_id = excluded.lesson_id,
  sort_order = excluded.sort_order,
  pattern = excluded.pattern,
  updated_at = now();

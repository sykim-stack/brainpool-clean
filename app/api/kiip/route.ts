import { NextRequest, NextResponse } from 'next/server';
import { getPrincipal } from '@/lib/security/principal';
import { getSupabase } from '@/lib/supabase';
import { normalizeUiLocale, type UiLocale } from '@/lib/locale';
import {
  KIIP_MAX_QUESTION_COUNT,
  KIIP_MIN_QUESTION_COUNT,
  KIIP_SESSION_QUESTION_COUNT,
} from '@/lib/kiip/constants';

type QuestionType = 'meaning' | 'context' | 'response';
type Option = { id: string; text: string };
type LocaleRow = {
  prompt: string;
  context: string | null;
  options: Option[] | unknown;
  explanation: string;
  vocabulary: string;
};
type QuestionRow = {
  id: string;
  stage: number;
  type: QuestionType;
  topic_key: string;
  answer_option_id: string;
  status: string;
  kiip_question_locales: LocaleRow[];
};
type PublicQuestion = {
  id: string;
  stage: number;
  type: QuestionType;
  topic: string;
  prompt: string;
  context?: string;
  choices: string[];
  vocabulary: string;
};
type UiExplanationRow = {
  explanation: string | null;
  vocabulary: string | null;
};
type LessonRow = {
  id: string;
  stage: number;
  lesson_no: number;
  title: string;
  goal: string | null;
};
type LessonWordRow = {
  id: string;
  sort_order: number;
  word: string;
  meaning: string | null;
  example: string | null;
};
type LessonGrammarRow = {
  id: string;
  sort_order: number;
  pattern: string;
  explanation: string | null;
  examples: unknown;
};

/** Phase 2 tables are not in generated Supabase types yet. */
type KiipSessionRow = {
  id: string;
  device_id: string;
  stage: number;
  question_count: number;
  score: number;
  status: string;
};

/** 문제 본문·선택지는 학습 콘텐츠 언어(한국어) 고정. 해설만 UI 언어. */
const CONTENT_LOCALE: UiLocale = 'ko';

function shuffle<T>(items: T[]): T[] {
  return [...items].sort(() => Math.random() - 0.5);
}

function normalizeMultiline(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n');
}

function parseOptions(value: unknown): Option[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Option => {
      if (!item || typeof item !== 'object') return false;
      const candidate = item as Record<string, unknown>;
      return typeof candidate.id === 'string' && typeof candidate.text === 'string';
    })
    .map((option) => ({
      id: option.id,
      text: normalizeMultiline(option.text),
    }));
}

function toQuestion(row: QuestionRow): { question: PublicQuestion; locale: LocaleRow & { options: Option[] } } | null {
  const rawLocale = row.kiip_question_locales?.[0];
  if (!rawLocale) return null;
  const options = parseOptions(rawLocale.options);
  if (options.length !== 4) return null;
  const locale = {
    prompt: normalizeMultiline(rawLocale.prompt),
    context: rawLocale.context ? normalizeMultiline(rawLocale.context) : null,
    options,
    explanation: normalizeMultiline(rawLocale.explanation),
    vocabulary: rawLocale.vocabulary,
  };
  return {
    locale,
    question: {
      id: row.id,
      stage: row.stage,
      type: row.type,
      topic: row.topic_key,
      prompt: locale.prompt,
      ...(locale.context ? { context: locale.context } : {}),
      choices: options.map((option) => option.text),
      vocabulary: locale.vocabulary,
    },
  };
}

function errorResponse(code: string, message: string, traceId: string, status: number) {
  return NextResponse.json({ success: false, error: { code, message }, traceId }, { status });
}

type SupabaseClient = NonNullable<ReturnType<typeof getSupabase>>;

async function fetchContentSessionRows(supabase: SupabaseClient, stage: number) {
  return supabase
    .from('kiip_questions')
    .select(
      'id, stage, type, topic_key, answer_option_id, status, kiip_question_locales!inner(prompt, context, options, explanation, vocabulary)'
    )
    .eq('stage', stage)
    .eq('status', 'approved')
    .eq('kiip_question_locales.locale', CONTENT_LOCALE)
    .limit(100);
}

async function fetchContentAnswerRow(supabase: SupabaseClient, questionId: string) {
  return supabase
    .from('kiip_questions')
    .select(
      'id, stage, type, topic_key, answer_option_id, status, kiip_question_locales!inner(prompt, context, options, explanation, vocabulary)'
    )
    .eq('id', questionId)
    .eq('status', 'approved')
    .eq('kiip_question_locales.locale', CONTENT_LOCALE)
    .limit(1)
    .maybeSingle();
}

/** UI 언어 해설만 조회. 없으면 null → 콘텐츠 locale 해설 사용 */
async function fetchUiExplanation(
  supabase: SupabaseClient,
  questionId: string,
  uiLocale: UiLocale
): Promise<{ explanation: string; vocabulary: string } | null> {
  if (uiLocale === CONTENT_LOCALE) return null;
  const { data, error } = await supabase
    .from('kiip_question_locales')
    .select('explanation, vocabulary')
    .eq('question_id', questionId)
    .eq('locale', uiLocale)
    .limit(1)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as UiExplanationRow;
  return {
    explanation: normalizeMultiline(row.explanation),
    vocabulary: String(row.vocabulary || ''),
  };
}

function toPublicLesson(row: LessonRow) {
  return {
    id: row.id,
    stage: row.stage,
    lessonNo: row.lesson_no,
    title: row.title,
    ...(row.goal ? { goal: row.goal } : {}),
  };
}

function parseGrammarExamples(value: unknown): { ko: string; vi?: string }[] {
  if (!Array.isArray(value)) return [];
  const examples: { ko: string; vi?: string }[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) {
      examples.push({ ko: normalizeMultiline(item) });
    } else if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>;
      const ko = typeof record.ko === 'string' ? record.ko : '';
      const vi = typeof record.vi === 'string' ? record.vi : '';
      if (ko.trim()) {
        examples.push({
          ko: normalizeMultiline(ko),
          ...(vi.trim() ? { vi: normalizeMultiline(vi) } : {}),
        });
      }
    }
  }
  return examples;
}

async function fetchApprovedLesson(supabase: SupabaseClient, lessonId: string) {
  return supabase
    .from('kiip_lessons')
    .select('id, stage, lesson_no, title, goal, status')
    .eq('id', lessonId)
    .eq('status', 'approved')
    .limit(1)
    .maybeSingle();
}

async function fetchLessonQuestionRows(supabase: SupabaseClient, lessonId: string) {
  return supabase
    .from('kiip_questions')
    .select(
      'id, stage, type, topic_key, answer_option_id, status, lesson_id, kiip_question_locales!inner(prompt, context, options, explanation, vocabulary)'
    )
    .eq('lesson_id', lessonId)
    .eq('status', 'approved')
    .eq('kiip_question_locales.locale', CONTENT_LOCALE)
    .order('id', { ascending: true })
    .limit(100);
}

async function fetchLessonWords(supabase: SupabaseClient, lessonId: string) {
  return supabase
    .from('kiip_lesson_words')
    .select('id, sort_order, word, meaning, example')
    .eq('lesson_id', lessonId)
    .eq('status', 'approved')
    .order('sort_order', { ascending: true })
    .limit(200);
}

async function fetchLessonGrammar(supabase: SupabaseClient, lessonId: string) {
  return supabase
    .from('kiip_lesson_grammar')
    .select('id, sort_order, pattern, explanation, examples')
    .eq('lesson_id', lessonId)
    .eq('status', 'approved')
    .order('sort_order', { ascending: true })
    .limit(50);
}

/**
 * Listening items are generated from the single DB original only:
 * grammar example sentences (hear the sentence, pick the same sentence)
 * and core words (hear the word, pick its Vietnamese meaning).
 * No listening content copy is stored; itemKey points back to the
 * original grammar example / word row for server-side verification.
 */
type ListeningItem = {
  key: string;
  kind: 'sentence' | 'word';
  audioText: string;
  displayText: string;
  meaningVi?: string;
  choices: string[];
};

function buildListeningItems(
  words: LessonWordRow[],
  grammar: LessonGrammarRow[]
): ListeningItem[] {
  const sentences: { key: string; ko: string; vi?: string }[] = [];
  for (const item of grammar) {
    parseGrammarExamples(item.examples).forEach((example, exampleIndex) => {
      sentences.push({
        key: `g:${item.id}:${exampleIndex}`,
        ko: example.ko,
        ...(example.vi ? { vi: example.vi } : {}),
      });
    });
  }
  const sentenceItems: ListeningItem[] =
    sentences.length >= 4
      ? shuffle(sentences).map((sentence) => {
          const distractors = shuffle(
            sentences.filter((other) => other.ko !== sentence.ko)
          )
            .slice(0, 3)
            .map((other) => other.ko);
          return {
            key: sentence.key,
            kind: 'sentence' as const,
            audioText: sentence.ko,
            displayText: sentence.ko,
            ...(sentence.vi ? { meaningVi: sentence.vi } : {}),
            choices: shuffle([sentence.ko, ...distractors]),
          };
        })
      : [];

  const wordsWithMeaning = words.filter(
    (word) => word.word?.trim() && word.meaning?.trim()
  );
  const wordItems: ListeningItem[] =
    wordsWithMeaning.length >= 4
      ? shuffle(wordsWithMeaning)
          .slice(0, 4)
          .map((word) => {
            const distractors = shuffle(
              wordsWithMeaning.filter(
                (other) => other.id !== word.id && other.meaning !== word.meaning
              )
            )
              .slice(0, 3)
              .map((other) => String(other.meaning));
            return {
              key: `w:${word.id}`,
              kind: 'word' as const,
              audioText: word.word,
              displayText: word.word,
              meaningVi: String(word.meaning),
              choices: shuffle([String(word.meaning), ...distractors]),
            };
          })
      : [];

  return shuffle([...sentenceItems, ...wordItems]).slice(0, 10);
}

/** Correct choice text for a listening item, read back from the DB original. */
function listeningCorrectText(
  itemKey: string,
  words: LessonWordRow[],
  grammar: LessonGrammarRow[]
): { kind: 'sentence' | 'word'; correctText: string } | null {
  if (itemKey.startsWith('w:')) {
    const word = words.find((row) => row.id === itemKey.slice(2));
    if (!word?.meaning) return null;
    return { kind: 'word', correctText: String(word.meaning) };
  }
  if (itemKey.startsWith('g:')) {
    const rest = itemKey.slice(2);
    const splitAt = rest.lastIndexOf(':');
    if (splitAt < 0) return null;
    const grammarId = rest.slice(0, splitAt);
    const exampleIndex = Number(rest.slice(splitAt + 1));
    const item = grammar.find((row) => row.id === grammarId);
    if (!item || !Number.isInteger(exampleIndex)) return null;
    const example = parseGrammarExamples(item.examples)[exampleIndex];
    if (!example) return null;
    return { kind: 'sentence', correctText: example.ko };
  }
  return null;
}

async function createKiipSession(
  supabase: SupabaseClient,
  deviceId: string,
  stage: number,
  questionCount: number
) {
  return supabase
    .from('kiip_sessions')
    .insert({
      device_id: deviceId,
      stage,
      question_count: questionCount,
      score: 0,
      status: 'in_progress',
    } as never)
    .select('id')
    .single();
}

async function loadOwnedSession(
  supabase: SupabaseClient,
  sessionId: string,
  deviceId: string
): Promise<{ data: KiipSessionRow | null; error: unknown }> {
  const result = await supabase
    .from('kiip_sessions')
    .select('id, device_id, stage, question_count, score, status')
    .eq('id', sessionId)
    .eq('device_id', deviceId)
    .maybeSingle();
  return {
    data: (result.data as KiipSessionRow | null) ?? null,
    error: result.error,
  };
}

export async function POST(request: NextRequest) {
  const traceId = crypto.randomUUID();
  const principalResult = getPrincipal(request);
  if (!principalResult.principal) {
    return errorResponse('UNAUTHORIZED', principalResult.error?.message || '인증이 필요합니다.', traceId, 401);
  }

  const deviceId = principalResult.principal.deviceId || principalResult.principal.id;

  const supabase = getSupabase();
  if (!supabase) {
    return errorResponse('DATABASE_UNAVAILABLE', 'KIIP 문제 저장소를 사용할 수 없습니다.', traceId, 503);
  }

  try {
    const body = await request.json();
    const action = String(body?.action || '');
    const stageValue = Number(body?.stage || 1);
    const stage = Number.isInteger(stageValue) && stageValue >= 1 && stageValue <= 6 ? stageValue : 1;
    const uiLocale = normalizeUiLocale(body?.locale);

    if (action === 'get-lessons') {
      // Lesson (과) original in the single DB. Fail-soft: before the
      // 20270101_kiip_lessons migration is applied, return an empty list so
      // the stage-select screen simply shows no lesson row.
      const { data, error } = await supabase
        .from('kiip_lessons')
        .select('id, stage, lesson_no, title, goal, status')
        .eq('stage', stage)
        .eq('status', 'approved')
        .order('lesson_no', { ascending: true })
        .limit(50);

      if (error) {
        console.error('[kiip] get-lessons (migration pending?)', error);
        return NextResponse.json({
          success: true,
          payload: { stage, lessons: [] },
          traceId,
        });
      }

      const lessons = ((data || []) as LessonRow[]).map(toPublicLesson);

      return NextResponse.json({
        success: true,
        payload: { stage, lessons },
        traceId,
      });
    }

    if (action === 'get-lesson' || action === 'start-lesson-session') {
      // Lesson detail / lesson quiz, read from the single DB original only.
      // Questions reuse kiip_questions + locales; answers never leave the
      // server — submit-answer / complete-session record the attempt.
      const lessonId = String(body?.lessonId || '').trim();
      if (!lessonId || lessonId.length > 100) {
        return errorResponse('INVALID_REQUEST', '과를 확인할 수 없습니다.', traceId, 400);
      }

      const { data: lessonData, error: lessonError } = await fetchApprovedLesson(
        supabase,
        lessonId
      );
      if (lessonError) throw lessonError;
      const lessonRow = lessonData as LessonRow | null;
      if (!lessonRow) {
        return errorResponse('INVALID_REQUEST', '과를 찾을 수 없습니다.', traceId, 404);
      }
      const lesson = toPublicLesson(lessonRow);

      const { data: questionData, error: questionError } = await fetchLessonQuestionRows(
        supabase,
        lessonId
      );
      if (questionError) throw questionError;
      const questions = ((questionData || []) as unknown as QuestionRow[])
        .map(toQuestion)
        .filter((item): item is NonNullable<typeof item> => item !== null)
        .map((item) => item.question);

      if (action === 'start-lesson-session') {
        const insertResult = await createKiipSession(
          supabase,
          deviceId,
          lessonRow.stage,
          questions.length
        );
        const sessionError = insertResult.error;
        const sessionRow = insertResult.data as { id: string } | null;
        if (sessionError || !sessionRow?.id) {
          console.error('[kiip] lesson session insert', sessionError);
          return errorResponse(
            'DATABASE_UNAVAILABLE',
            '연습 세션을 저장할 수 없습니다. 마이그레이션 적용 여부를 확인해 주세요.',
            traceId,
            503
          );
        }
        return NextResponse.json({
          success: true,
          payload: {
            sessionId: sessionRow.id,
            stage: lessonRow.stage,
            lesson,
            contentLocale: CONTENT_LOCALE,
            uiLocale,
            questionCount: questions.length,
            questions,
          },
          traceId,
        });
      }

      const { data: wordData, error: wordError } = await fetchLessonWords(
        supabase,
        lessonId
      );
      if (wordError) throw wordError;

      const { data: grammarData, error: grammarError } =
        await fetchLessonGrammar(supabase, lessonId);
      if (grammarError) throw grammarError;

      return NextResponse.json({
        success: true,
        payload: {
          lesson,
          words: ((wordData || []) as LessonWordRow[]).map((row) => ({
            id: row.id,
            word: row.word,
            ...(row.meaning ? { meaning: row.meaning } : {}),
            ...(row.example ? { example: normalizeMultiline(row.example) } : {}),
          })),
          grammar: ((grammarData || []) as LessonGrammarRow[]).map((row) => ({
            id: row.id,
            pattern: row.pattern,
            ...(row.explanation
              ? { explanation: normalizeMultiline(row.explanation) }
              : {}),
            examples: parseGrammarExamples(row.examples),
          })),
          questionCount: questions.length,
          questions,
        },
        traceId,
      });
    }

    if (
      action === 'start-listening-session' ||
      action === 'submit-listening-answer' ||
      action === 'complete-listening-session'
    ) {
      // Listening practice from the DB original (grammar examples + core
      // words), spoken by browser speech synthesis on the client — no paid
      // voice API. Records reuse kiip_sessions; per-item answers go to
      // kiip_listening_answers (20270101_kiip_listening migration). Until
      // that migration is applied, answers are fail-soft: the practice
      // still works and the session score is still saved.
      if (action === 'complete-listening-session') {
        const sessionId = String(body?.sessionId || '');
        if (!sessionId) {
          return errorResponse('INVALID_SESSION', '세션 ID가 필요합니다.', traceId, 400);
        }
        const { data: session, error: sessionError } = await loadOwnedSession(
          supabase,
          sessionId,
          deviceId
        );
        if (sessionError) throw sessionError;
        if (!session) {
          return errorResponse('INVALID_SESSION', '유효하지 않은 연습 세션입니다.', traceId, 400);
        }
        let score: number | null = null;
        const { data: answers, error: answersError } = await supabase
          .from('kiip_listening_answers')
          .select('is_correct')
          .eq('session_id', sessionId);
        if (!answersError && answers && answers.length > 0) {
          score = (answers as { is_correct: boolean }[]).filter(
            (a) => a.is_correct
          ).length;
        } else {
          // Migration pending or no recorded answers: accept the client
          // score, clamped to the session size.
          const clientScore = Number(body?.score);
          score = Number.isFinite(clientScore)
            ? Math.min(Math.max(Math.trunc(clientScore), 0), session.question_count)
            : session.score;
        }
        const { error: updateError } = await supabase
          .from('kiip_sessions')
          .update({
            score,
            status: 'completed',
            completed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          } as never)
          .eq('id', sessionId)
          .eq('device_id', deviceId);
        if (updateError) {
          console.error('[kiip] complete listening session', updateError);
          return errorResponse('DATABASE_UNAVAILABLE', '세션 완료를 저장하지 못했습니다.', traceId, 503);
        }
        return NextResponse.json({
          success: true,
          payload: {
            sessionId,
            stage: session.stage,
            score,
            questionCount: session.question_count,
            status: 'completed',
          },
          traceId,
        });
      }

      const lessonId = String(body?.lessonId || '').trim();
      if (!lessonId || lessonId.length > 100) {
        return errorResponse('INVALID_REQUEST', '과를 확인할 수 없습니다.', traceId, 400);
      }
      const { data: lessonData, error: lessonError } = await fetchApprovedLesson(
        supabase,
        lessonId
      );
      if (lessonError) throw lessonError;
      const lessonRow = lessonData as LessonRow | null;
      if (!lessonRow) {
        return errorResponse('INVALID_REQUEST', '과를 찾을 수 없습니다.', traceId, 404);
      }
      const lesson = toPublicLesson(lessonRow);

      const { data: wordData, error: wordError } = await fetchLessonWords(
        supabase,
        lessonId
      );
      if (wordError) throw wordError;
      const { data: grammarData, error: grammarError } =
        await fetchLessonGrammar(supabase, lessonId);
      if (grammarError) throw grammarError;
      const words = (wordData || []) as LessonWordRow[];
      const grammar = (grammarData || []) as LessonGrammarRow[];

      if (action === 'start-listening-session') {
        const items = buildListeningItems(words, grammar);
        if (items.length === 0) {
          return errorResponse(
            'INVALID_REQUEST',
            '듣기 재료를 준비하지 못했습니다.',
            traceId,
            400
          );
        }
        const insertResult = await createKiipSession(
          supabase,
          deviceId,
          lessonRow.stage,
          items.length
        );
        const sessionError = insertResult.error;
        const sessionRow = insertResult.data as { id: string } | null;
        if (sessionError || !sessionRow?.id) {
          console.error('[kiip] listening session insert', sessionError);
          return errorResponse(
            'DATABASE_UNAVAILABLE',
            '연습 세션을 저장할 수 없습니다. 마이그레이션 적용 여부를 확인해 주세요.',
            traceId,
            503
          );
        }
        return NextResponse.json({
          success: true,
          payload: {
            sessionId: sessionRow.id,
            stage: lessonRow.stage,
            lesson,
            contentLocale: CONTENT_LOCALE,
            uiLocale,
            itemCount: items.length,
            items,
          },
          traceId,
        });
      }

      // submit-listening-answer
      const sessionId = body?.sessionId ? String(body.sessionId) : '';
      const itemKey = String(body?.itemKey || '');
      const selectedText = String(body?.selectedText || '');
      const selectedIndex = Number(body?.selectedIndex);
      const replayCount = Number(body?.replayCount);
      const verified = listeningCorrectText(itemKey, words, grammar);
      if (!verified || !selectedText) {
        return errorResponse('INVALID_ANSWER', '문제 또는 답안이 올바르지 않습니다.', traceId, 400);
      }
      const correct = selectedText === verified.correctText;
      let recorded = false;
      if (sessionId) {
        const { data: session, error: sessionError } = await loadOwnedSession(
          supabase,
          sessionId,
          deviceId
        );
        if (sessionError) throw sessionError;
        if (!session || session.status !== 'in_progress') {
          return errorResponse('INVALID_SESSION', '유효하지 않은 연습 세션입니다.', traceId, 400);
        }
        const { error: answerError } = await supabase
          .from('kiip_listening_answers')
          .upsert(
            {
              session_id: sessionId,
              lesson_id: lessonId,
              item_key: itemKey,
              kind: verified.kind,
              selected_index:
                Number.isInteger(selectedIndex) &&
                selectedIndex >= 0 &&
                selectedIndex <= 3
                  ? selectedIndex
                  : 0,
              selected_text: selectedText,
              is_correct: correct,
              replay_count: Number.isFinite(replayCount)
                ? Math.min(Math.max(Math.trunc(replayCount), 0), 99)
                : 0,
              answered_at: new Date().toISOString(),
            } as never,
            { onConflict: 'session_id,item_key' }
          );
        if (answerError) {
          // Fail-soft until 20270101_kiip_listening is applied: keep the
          // practice usable, report that this answer was not recorded.
          console.error('[kiip] listening answer upsert (migration pending?)', answerError);
        } else {
          recorded = true;
        }
      }
      return NextResponse.json({
        success: true,
        payload: {
          correct,
          correctText: verified.correctText,
          recorded,
          contentLocale: CONTENT_LOCALE,
          uiLocale,
        },
        traceId,
      });
    }

    if (action === 'get-session') {
      const requestedCount = Number(body?.questionCount || KIIP_SESSION_QUESTION_COUNT);
      const questionCount = Math.min(
        Math.max(
          Number.isFinite(requestedCount) ? requestedCount : KIIP_SESSION_QUESTION_COUNT,
          KIIP_MIN_QUESTION_COUNT
        ),
        KIIP_MAX_QUESTION_COUNT
      );

      const { data, error } = await fetchContentSessionRows(supabase, stage);
      if (error) throw error;

      const questions = shuffle(((data || []) as unknown as QuestionRow[])
        .map(toQuestion)
        .filter((item): item is NonNullable<typeof item> => item !== null))
        .slice(0, questionCount)
        .map((item) => item.question);

      const insertResult = await createKiipSession(
        supabase,
        deviceId,
        stage,
        questions.length
      );

      const sessionError = insertResult.error;
      const sessionRow = insertResult.data as { id: string } | null;

      if (sessionError || !sessionRow?.id) {
        console.error('[kiip] session insert', sessionError);
        return errorResponse(
          'DATABASE_UNAVAILABLE',
          '연습 세션을 저장할 수 없습니다. 마이그레이션 적용 여부를 확인해 주세요.',
          traceId,
          503
        );
      }

      return NextResponse.json({
        success: true,
        payload: {
          sessionId: sessionRow.id,
          stage,
          contentLocale: CONTENT_LOCALE,
          uiLocale,
          questionCount: questions.length,
          questions,
        },
        traceId,
      });
    }

    if (action === 'submit-answer') {
      const questionId = String(body?.questionId || '');
      const selectedIndex = Number(body?.selectedIndex);
      const sessionId = body?.sessionId ? String(body.sessionId) : '';

      if (!questionId || !Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex > 3) {
        return errorResponse('INVALID_ANSWER', '문제 또는 답안이 올바르지 않습니다.', traceId, 400);
      }

      const { data, error } = await fetchContentAnswerRow(supabase, questionId);
      if (error) throw error;

      const row = data as unknown as QuestionRow | null;
      const parsed = row ? toQuestion(row) : null;
      if (!row || !parsed || !parsed.locale.options[selectedIndex]) {
        return errorResponse('INVALID_ANSWER', '문제 또는 답안이 올바르지 않습니다.', traceId, 400);
      }

      const selectedOptionId = parsed.locale.options[selectedIndex].id;
      const correct = selectedOptionId === row.answer_option_id;
      const uiText = await fetchUiExplanation(supabase, questionId, uiLocale);

      if (sessionId) {
        const { data: session, error: sessionError } = await loadOwnedSession(supabase, sessionId, deviceId);
        if (sessionError) throw sessionError;
        if (!session || session.status !== 'in_progress') {
          return errorResponse('INVALID_SESSION', '유효하지 않은 연습 세션입니다.', traceId, 400);
        }

        const { error: answerError } = await supabase.from('kiip_answers').upsert(
          {
            session_id: sessionId,
            question_id: questionId,
            selected_index: selectedIndex,
            is_correct: correct,
            topic_key: row.topic_key,
            answered_at: new Date().toISOString(),
          } as never,
          { onConflict: 'session_id,question_id' }
        );
        if (answerError) {
          console.error('[kiip] answer upsert', answerError);
          return errorResponse('DATABASE_UNAVAILABLE', '답안을 저장하지 못했습니다.', traceId, 503);
        }

        if (correct) {
          await supabase
            .from('kiip_sessions')
            .update({
              score: Number(session.score || 0) + 1,
              updated_at: new Date().toISOString(),
            } as never)
            .eq('id', sessionId)
            .eq('device_id', deviceId)
            .eq('status', 'in_progress');
        }
      }

      return NextResponse.json({
        success: true,
        payload: {
          correct,
          correctIndex: parsed.locale.options.findIndex((option) => option.id === row.answer_option_id),
          explanation: uiText?.explanation || parsed.locale.explanation,
          vocabulary: uiText?.vocabulary || parsed.locale.vocabulary,
          topic: row.topic_key,
          contentLocale: CONTENT_LOCALE,
          uiLocale,
        },
        traceId,
      });
    }

    if (action === 'complete-session') {
      const sessionId = String(body?.sessionId || '');
      if (!sessionId) {
        return errorResponse('INVALID_SESSION', '세션 ID가 필요합니다.', traceId, 400);
      }

      const { data: session, error: sessionError } = await loadOwnedSession(supabase, sessionId, deviceId);
      if (sessionError) throw sessionError;
      if (!session) {
        return errorResponse('INVALID_SESSION', '유효하지 않은 연습 세션입니다.', traceId, 400);
      }

      if (session.status === 'completed') {
        return NextResponse.json({
          success: true,
          payload: {
            sessionId,
            stage: session.stage,
            score: session.score,
            questionCount: session.question_count,
            status: 'completed',
          },
          traceId,
        });
      }

      const { data: answers, error: answersError } = await supabase
        .from('kiip_answers')
        .select('is_correct, topic_key')
        .eq('session_id', sessionId);
      if (answersError) throw answersError;

      const answerRows = (answers || []) as { is_correct: boolean; topic_key: string }[];
      const score = answerRows.filter((a) => a.is_correct).length;
      const wrongTopics = [
        ...new Set(answerRows.filter((a) => !a.is_correct).map((a) => a.topic_key).filter(Boolean)),
      ];

      const { error: updateError } = await supabase
        .from('kiip_sessions')
        .update({
          score,
          status: 'completed',
          completed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        } as never)
        .eq('id', sessionId)
        .eq('device_id', deviceId);

      if (updateError) {
        console.error('[kiip] complete session', updateError);
        return errorResponse('DATABASE_UNAVAILABLE', '세션 완료를 저장하지 못했습니다.', traceId, 503);
      }

      return NextResponse.json({
        success: true,
        payload: {
          sessionId,
          stage: session.stage,
          score,
          questionCount: session.question_count,
          wrongTopics,
          status: 'completed',
        },
        traceId,
      });
    }

    if (action === 'get-progress') {
      const { data, error } = await supabase
        .from('kiip_sessions')
        .select('id, stage, question_count, score, status, started_at, completed_at')
        .eq('device_id', deviceId)
        .eq('status', 'completed')
        .order('completed_at', { ascending: false })
        .limit(10);

      if (error) throw error;

      return NextResponse.json({
        success: true,
        payload: {
          recentSessions: data || [],
        },
        traceId,
      });
    }

    return errorResponse('UNKNOWN_ACTION', '지원하지 않는 KIIP action입니다.', traceId, 400);
  } catch (error) {
    console.error('[kiip] unhandled', error);
    return errorResponse('INVALID_REQUEST', '요청을 처리할 수 없습니다.', traceId, 400);
  }
}

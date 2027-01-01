'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getUiLocale, normalizeUiLocale, type UiLocale } from '@/lib/locale';
import { t, type MessageKey } from '@/lib/i18n/messages';
import { KIIP_SESSION_QUESTION_COUNT } from '@/lib/kiip/constants';
import { speakNow } from '@/lib/tts';
import styles from './KiipPractice.module.css';

type QuestionType = 'meaning' | 'context' | 'response';
type Question = {
  id: string;
  stage: number;
  type: QuestionType;
  topic: string;
  prompt: string;
  context?: string;
  choices: string[];
  vocabulary: string;
};
type Lesson = {
  id: string;
  stage: number;
  lessonNo: number;
  title: string;
  goal?: string;
};
type LessonWord = {
  id: string;
  word: string;
  meaning?: string;
  example?: string;
};
type LessonGrammar = {
  id: string;
  pattern: string;
  explanation?: string;
  examples: { ko: string; vi?: string }[];
};
type LessonDetail = {
  lesson: Lesson;
  words: LessonWord[];
  grammar: LessonGrammar[];
  questionCount: number;
};
type ListeningItem = {
  key: string;
  kind: 'sentence' | 'word';
  audioText: string;
  displayText: string;
  meaningVi?: string;
  choices: string[];
};
type ListeningState = {
  sessionId: string | null;
  items: ListeningItem[];
  index: number;
  selectedIndex: number | null;
  result: { correct: boolean; correctText: string } | null;
  score: number;
  plays: number;
  speed: 'slow' | 'normal';
  revealed: boolean;
  showMeaning: boolean;
  complete: boolean;
};
type AnswerResult = {
  correct: boolean;
  correctIndex: number;
  explanation: string;
  vocabulary: string;
  topic: string;
};

interface KiipPracticeProps {
  deviceId: string;
  locale?: UiLocale | string;
}

class KiipRequestError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'KiipRequestError';
  }
}

const API_ERROR_MESSAGES: Partial<Record<string, MessageKey>> = {
  UNAUTHORIZED: 'kiip.error.unauthorized',
  DATABASE_UNAVAILABLE: 'kiip.error.databaseUnavailable',
  INVALID_ANSWER: 'kiip.error.invalidAnswer',
  INVALID_SESSION: 'kiip.error.invalidRequest',
  UNKNOWN_ACTION: 'kiip.error.unknownAction',
  INVALID_REQUEST: 'kiip.error.invalidRequest',
  REQUEST_FAILED: 'kiip.error.sessionLoad',
};

const TYPE_LABEL: Record<QuestionType, MessageKey> = {
  meaning: 'kiip.questionType.meaning',
  context: 'kiip.questionType.context',
  response: 'kiip.questionType.response',
};

const LISTENING_MAX_PLAYS = 3;
const LISTENING_RATES = { slow: 0.65, normal: 0.9 } as const;

const STAGES = [
  { id: 1, labelKey: 'kiip.stage.1.label', subKey: 'kiip.stage.1.sub', descriptionKey: 'kiip.stage.1.description' },
  { id: 2, labelKey: 'kiip.stage.2.label', subKey: 'kiip.stage.2.sub', descriptionKey: 'kiip.stage.2.description' },
  { id: 3, labelKey: 'kiip.stage.3.label', subKey: 'kiip.stage.3.sub', descriptionKey: 'kiip.stage.3.description' },
  { id: 4, labelKey: 'kiip.stage.4.label', subKey: 'kiip.stage.4.sub', descriptionKey: 'kiip.stage.4.description' },
] as const;

/** KIIP 본문은 생활 한국어 — TTS는 한국어 우선 */
function detectSpeechLang(text: string): string {
  if (/[가-힣]/.test(text)) return 'ko-KR';
  if (/[ĂÂÊÔƠƯăâêôơưĐđÀ-ỹ]/.test(text)) return 'vi-VN';
  return 'ko-KR';
}

function speakKoFirst(text: string) {
  if (!text.trim()) return;
  speakNow(text, detectSpeechLang(text));
}

/** Listening playback: browser speech synthesis only (zero-cost), speed adjustable. */
function speakListening(text: string, speed: 'slow' | 'normal') {
  if (!text.trim()) return;
  speakNow(text, 'ko-KR', LISTENING_RATES[speed]);
}

function normalizeMultiline(value: string | undefined | null): string {
  if (!value) return '';
  return value
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n');
}

export default function KiipPractice({ deviceId, locale: localeProp }: KiipPracticeProps) {
  const [uiLocale, setUiLocaleState] = useState<UiLocale>(() =>
    localeProp ? normalizeUiLocale(localeProp) : 'ko'
  );
  const [selectedStage, setSelectedStage] = useState<number | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [index, setIndex] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [result, setResult] = useState<AnswerResult | null>(null);
  const [score, setScore] = useState(0);
  const [wrongTopics, setWrongTopics] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isComplete, setIsComplete] = useState(false);
  const [error, setError] = useState('');
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [lessonDetail, setLessonDetail] = useState<LessonDetail | null>(null);
  const [activeLesson, setActiveLesson] = useState<Lesson | null>(null);
  const [isLessonLoading, setIsLessonLoading] = useState(false);
  const [listening, setListening] = useState<ListeningState | null>(null);
  const [isListeningLoading, setIsListeningLoading] = useState(false);
  const activeLessonRef = useRef<Lesson | null>(null);

  const current = questions[index];
  const copy = useCallback(
    (key: MessageKey, values?: Record<string, string | number>) => t(key, uiLocale, values),
    [uiLocale],
  );
  const completionPercent = questions.length
    ? isComplete
      ? 100
      : (index / questions.length) * 100
    : 0;

  const stageMeta = useMemo(
    () => STAGES.find((s) => s.id === selectedStage) || STAGES[0],
    [selectedStage]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (localeProp) setUiLocaleState(normalizeUiLocale(localeProp));
      else setUiLocaleState(getUiLocale());
    }, 0);
    return () => window.clearTimeout(timer);
  }, [localeProp]);

  const request = useCallback(
    async (body: Record<string, unknown>) => {
      const response = await fetch('/api/kiip', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'x-device-id': deviceId,
        },
        body: JSON.stringify({ ...body, locale: uiLocale }),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok || !json?.success) {
        const code = typeof json?.error?.code === 'string' ? json.error.code : 'REQUEST_FAILED';
        throw new KiipRequestError(code);
      }
      return json.payload;
    },
    [deviceId, uiLocale]
  );

  // Lesson (과) list from the single DB original, grouped by stage so
  // stages stay distinct as lessons are added stage by stage.
  useEffect(() => {
    if (!deviceId || selectedStage !== null || lessonDetail) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      Promise.all(
        STAGES.map((stage) =>
          request({ action: 'get-lessons', stage: stage.id }).catch(() => ({
            lessons: [],
          }))
        )
      ).then((payloads) => {
        if (cancelled) return;
        const rows = payloads.flatMap((payload) =>
          Array.isArray(payload.lessons) ? payload.lessons : []
        );
        setLessons(
          rows.filter(
            (row: unknown): row is Lesson =>
              !!row &&
              typeof row === 'object' &&
              typeof (row as Lesson).id === 'string' &&
              typeof (row as Lesson).title === 'string' &&
              typeof (row as Lesson).lessonNo === 'number' &&
              typeof (row as Lesson).stage === 'number'
          )
        );
      });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [deviceId, request, selectedStage, lessonDetail]);

  const lessonsByStage = useMemo(() => {
    const grouped = new Map<number, Lesson[]>();
    for (const lesson of lessons) {
      const list = grouped.get(lesson.stage) || [];
      list.push(lesson);
      grouped.set(lesson.stage, list);
    }
    return [...grouped.entries()]
      .sort(([a], [b]) => a - b)
      .map(([stage, list]) => ({
        stage,
        lessons: list.sort((a, b) => a.lessonNo - b.lessonNo),
      }));
  }, [lessons]);

  const openLesson = useCallback(
    async (lesson: Lesson) => {
      if (!deviceId || isLessonLoading) return;
      setIsLessonLoading(true);
      setError('');
      try {
        const payload = await request({ action: 'get-lesson', lessonId: lesson.id });
        setLessonDetail({
          lesson: payload.lesson || lesson,
          words: Array.isArray(payload.words) ? payload.words : [],
          grammar: Array.isArray(payload.grammar) ? payload.grammar : [],
          questionCount:
            typeof payload.questionCount === 'number' ? payload.questionCount : 0,
        });
      } catch {
        setError(copy('kiip.lessons.loadError'));
      } finally {
        setIsLessonLoading(false);
      }
    },
    [copy, deviceId, isLessonLoading, request]
  );

  const startLessonQuiz = useCallback(
    async (lesson: Lesson) => {
      if (!deviceId) return;
      setIsLoading(true);
      setError('');
      try {
        const payload = await request({
          action: 'start-lesson-session',
          lessonId: lesson.id,
        });
        const startedLesson: Lesson = payload.lesson || lesson;
        activeLessonRef.current = startedLesson;
        setActiveLesson(startedLesson);
        setSelectedStage(startedLesson.stage);
        setSessionId(typeof payload.sessionId === 'string' ? payload.sessionId : null);
        setQuestions(payload.questions || []);
        setIndex(0);
        setSelectedIndex(null);
        setResult(null);
        setScore(0);
        setWrongTopics([]);
        setIsComplete(false);
      } catch (err) {
        const messageKey =
          err instanceof KiipRequestError
            ? API_ERROR_MESSAGES[err.code] || 'kiip.error.sessionStart'
            : 'kiip.error.sessionStart';
        setError(copy(messageKey));
      } finally {
        setIsLoading(false);
      }
    },
    [copy, deviceId, request]
  );

  const startListening = useCallback(
    async (lesson: Lesson) => {
      if (!deviceId || isListeningLoading) return;
      setIsListeningLoading(true);
      setError('');
      try {
        const payload = await request({
          action: 'start-listening-session',
          lessonId: lesson.id,
        });
        const items: ListeningItem[] = Array.isArray(payload.items)
          ? payload.items.filter(
              (item: unknown): item is ListeningItem =>
                !!item &&
                typeof item === 'object' &&
                typeof (item as ListeningItem).key === 'string' &&
                typeof (item as ListeningItem).audioText === 'string' &&
                Array.isArray((item as ListeningItem).choices)
            )
          : [];
        if (items.length === 0) {
          setError(copy('kiip.listening.loadError'));
          return;
        }
        setListening({
          sessionId: typeof payload.sessionId === 'string' ? payload.sessionId : null,
          items,
          index: 0,
          selectedIndex: null,
          result: null,
          score: 0,
          plays: 0,
          speed: 'normal',
          revealed: false,
          showMeaning: false,
          complete: false,
        });
      } catch {
        setError(copy('kiip.listening.loadError'));
      } finally {
        setIsListeningLoading(false);
      }
    },
    [copy, deviceId, isListeningLoading, request]
  );

  const playListening = () => {
    if (!listening) return;
    const item = listening.items[listening.index];
    if (!item) return;
    if (!listening.result && listening.plays >= LISTENING_MAX_PLAYS) return;
    // speakNow must run synchronously in the click handler (iOS gesture rule).
    speakListening(item.audioText, listening.speed);
    setListening((state) =>
      state ? { ...state, plays: state.plays + 1 } : state
    );
  };

  const submitListening = async (choiceIndex: number) => {
    if (!listening || !lessonDetail || listening.selectedIndex !== null) return;
    const item = listening.items[listening.index];
    if (!item) return;
    const selectedText = item.choices[choiceIndex];
    setListening((state) =>
      state ? { ...state, selectedIndex: choiceIndex } : state
    );
    try {
      const answer = await request({
        action: 'submit-listening-answer',
        sessionId: listening.sessionId || undefined,
        lessonId: lessonDetail.lesson.id,
        itemKey: item.key,
        selectedText,
        selectedIndex: choiceIndex,
        replayCount: listening.plays,
      });
      setListening((state) =>
        state
          ? {
              ...state,
              result: {
                correct: !!answer.correct,
                correctText: String(answer.correctText || ''),
              },
              score: state.score + (answer.correct ? 1 : 0),
              revealed: true,
              showMeaning: true,
            }
          : state
      );
    } catch {
      setError(copy('kiip.error.answer'));
      setListening((state) =>
        state ? { ...state, selectedIndex: null } : state
      );
    }
  };

  const nextListening = async () => {
    if (!listening) return;
    if (listening.index < listening.items.length - 1) {
      setListening((state) =>
        state
          ? {
              ...state,
              index: state.index + 1,
              selectedIndex: null,
              result: null,
              plays: 0,
              revealed: false,
              showMeaning: false,
            }
          : state
      );
      return;
    }
    if (listening.sessionId) {
      try {
        const payload = await request({
          action: 'complete-listening-session',
          sessionId: listening.sessionId,
          score: listening.score,
        });
        setListening((state) =>
          state
            ? {
                ...state,
                complete: true,
                score:
                  typeof payload.score === 'number' ? payload.score : state.score,
              }
            : state
        );
        return;
      } catch {
        // keep local score
      }
    }
    setListening((state) => (state ? { ...state, complete: true } : state));
  };

  const startSession = useCallback(
    async (stage: number) => {
      if (!deviceId) return;
      setIsLoading(true);
      setError('');
      try {
        const payload = await request({
          action: 'get-session',
          stage,
          questionCount: KIIP_SESSION_QUESTION_COUNT,
        });
        setSessionId(typeof payload.sessionId === 'string' ? payload.sessionId : null);
        setQuestions(payload.questions || []);
        setIndex(0);
        setSelectedIndex(null);
        setResult(null);
        setScore(0);
        setWrongTopics([]);
        setIsComplete(false);
      } catch (err) {
        const messageKey = err instanceof KiipRequestError
          ? API_ERROR_MESSAGES[err.code] || 'kiip.error.sessionStart'
          : 'kiip.error.sessionStart';
        setError(copy(messageKey));
        setSessionId(null);
        setQuestions([]);
      } finally {
        setIsLoading(false);
      }
    },
    [copy, deviceId, request]
  );

  const handleSelectStage = (stage: number) => {
    activeLessonRef.current = null;
    setActiveLesson(null);
    setLessonDetail(null);
    setListening(null);
    setSelectedStage(stage);
    setError('');
    startSession(stage);
  };

  const handleChangeStage = () => {
    if (activeLessonRef.current && lessonDetail) {
      // Lesson quiz → back to the lesson screen, not the stage list.
      activeLessonRef.current = null;
      setActiveLesson(null);
      setSelectedStage(null);
      setSessionId(null);
      setQuestions([]);
      setIndex(0);
      setSelectedIndex(null);
      setResult(null);
      setScore(0);
      setWrongTopics([]);
      setIsComplete(false);
      setError('');
      return;
    }
    activeLessonRef.current = null;
    setActiveLesson(null);
    setLessonDetail(null);
    setSelectedStage(null);
    setSessionId(null);
    setQuestions([]);
    setIndex(0);
    setSelectedIndex(null);
    setResult(null);
    setScore(0);
    setWrongTopics([]);
    setIsComplete(false);
    setError('');
  };

  useEffect(() => {
    if (!deviceId || selectedStage === null) return;
    const timer = window.setTimeout(() => {
      if (activeLessonRef.current) void startLessonQuiz(activeLessonRef.current);
      else void startSession(selectedStage);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [uiLocale]); // eslint-disable-line react-hooks/exhaustive-deps

  const submitAnswer = async (choiceIndex: number) => {
    if (!current || selectedIndex !== null || isSubmitting) return;
    setSelectedIndex(choiceIndex);
    setIsSubmitting(true);
    try {
      const answer = await request({
        action: 'submit-answer',
        sessionId: sessionId || undefined,
        questionId: current.id,
        selectedIndex: choiceIndex,
      });
      setResult(answer);
      if (answer.correct) setScore((value) => value + 1);
      else
        setWrongTopics((topics) =>
          topics.includes(answer.topic) ? topics : [...topics, answer.topic]
        );
    } catch (err) {
      const messageKey = err instanceof KiipRequestError
        ? API_ERROR_MESSAGES[err.code] || 'kiip.error.answer'
        : 'kiip.error.answer';
      setError(copy(messageKey));
      setSelectedIndex(null);
    } finally {
      setIsSubmitting(false);
    }
  };

  const completeSession = useCallback(async () => {
    if (!sessionId) {
      setIsComplete(true);
      return;
    }
    try {
      const payload = await request({
        action: 'complete-session',
        sessionId,
      });
      if (typeof payload.score === 'number') setScore(payload.score);
      if (Array.isArray(payload.wrongTopics)) {
        setWrongTopics(payload.wrongTopics.filter((t: unknown): t is string => typeof t === 'string'));
      }
    } catch {
      // keep local score
    } finally {
      setIsComplete(true);
    }
  }, [request, sessionId]);

  const nextQuestion = () => {
    if (index >= questions.length - 1) {
      void completeSession();
    } else {
      setIndex((value) => value + 1);
      setSelectedIndex(null);
      setResult(null);
    }
  };

  const scoreMessageKey = useMemo<MessageKey>(() => {
    if (questions.length === 0) return 'kiip.result.scoreLow';
    if (score === questions.length) return 'kiip.result.scorePerfect';
    if (score >= Math.ceil(questions.length * 0.6)) return 'kiip.result.scoreHigh';
    return 'kiip.result.scoreLow';
  }, [questions.length, score]);

  if (!deviceId) {
    return <div className={styles.empty}>{copy('kiip.device.preparing')}</div>;
  }

  if (selectedStage === null && lessonDetail && listening) {
    const { lesson } = lessonDetail;
    const item = listening.items[listening.index];
    if (listening.complete || !item) {
      return (
        <section className={styles.resultWrap} aria-label={copy('kiip.listening.result')}>
          <div className={styles.resultBadge}>{copy('kiip.listening.result')}</div>
          <p className={styles.resultScore}>
            {listening.score}
            <span> / {listening.items.length}</span>
          </p>
          <h2>
            {copy('kiip.lessons.lessonNo', { no: lesson.lessonNo })} · {lesson.title}
          </h2>
          <div className={styles.resultActions}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => void startListening(lesson)}
              disabled={isListeningLoading}
            >
              {copy('kiip.listening.again')}
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => setListening(null)}
            >
              {copy('kiip.lessons.backToLesson')}
            </button>
          </div>
        </section>
      );
    }
    const playsLeft = LISTENING_MAX_PLAYS - listening.plays;
    const playDisabled = !listening.result && playsLeft <= 0;
    return (
      <section className={styles.stageSelect} aria-label={copy('kiip.listening.title')}>
        <header className={styles.header}>
          <div>
            <p className={styles.eyebrow}>
              {copy('kiip.lessons.title', { stage: lesson.stage })} ·{' '}
              {copy('kiip.lessons.lessonNo', { no: lesson.lessonNo })} ·{' '}
              {copy('kiip.listening.title')}
            </p>
            <h1>{lesson.title}</h1>
          </div>
          <div className={styles.headerRight}>
            <span className={styles.counter}>
              {listening.index + 1} / {listening.items.length}
            </span>
            <button
              type="button"
              className={styles.changeStageLink}
              onClick={() => setListening(null)}
            >
              {copy('kiip.lessons.backToLesson')}
            </button>
          </div>
        </header>
        <div className={styles.progressTrack}>
          <div
            className={styles.progressFill}
            style={{
              width: `${(listening.index / listening.items.length) * 100}%`,
            }}
          />
        </div>
        <article className={styles.questionCard}>
          <div className={styles.topicRow}>
            <span>
              {item.kind === 'sentence'
                ? copy('kiip.listening.sentenceItem')
                : copy('kiip.listening.wordItem')}
            </span>
            <span>
              {item.kind === 'sentence'
                ? copy('kiip.listening.chooseSentence')
                : copy('kiip.listening.chooseMeaning')}
            </span>
          </div>
          <div className={styles.listenControls}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={playListening}
              disabled={playDisabled}
            >
              🔊{' '}
              {listening.plays === 0
                ? copy('kiip.listening.play')
                : copy('kiip.listening.replay')}
            </button>
            <div className={styles.speedToggle} role="group" aria-label={copy('kiip.listening.title')}>
              <button
                type="button"
                className={
                  listening.speed === 'slow'
                    ? styles.speedActive
                    : styles.speedButton
                }
                onClick={() =>
                  setListening((state) =>
                    state ? { ...state, speed: 'slow' } : state
                  )
                }
              >
                {copy('kiip.listening.speedSlow')}
              </button>
              <button
                type="button"
                className={
                  listening.speed === 'normal'
                    ? styles.speedActive
                    : styles.speedButton
                }
                onClick={() =>
                  setListening((state) =>
                    state ? { ...state, speed: 'normal' } : state
                  )
                }
              >
                {copy('kiip.listening.speedNormal')}
              </button>
            </div>
          </div>
          <p className={styles.stageDesc}>
            {copy('kiip.listening.replayCount', {
              count: Math.min(listening.plays, LISTENING_MAX_PLAYS),
              max: LISTENING_MAX_PLAYS,
            })}
            {playDisabled
              ? ` · ${copy('kiip.listening.replayLimit', { max: LISTENING_MAX_PLAYS })}`
              : ''}
          </p>
          {listening.revealed ? (
            <p className={styles.prompt}>{item.displayText}</p>
          ) : (
            <p className={styles.listenHidden}>{copy('kiip.listening.hidden')}</p>
          )}
          {listening.showMeaning && item.meaningVi && (
            <p className={styles.stageDesc}>{item.meaningVi}</p>
          )}
          <div className={styles.listenToggles}>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() =>
                setListening((state) =>
                  state ? { ...state, revealed: !state.revealed } : state
                )
              }
            >
              {listening.revealed
                ? copy('kiip.listening.hideSentence')
                : copy('kiip.listening.showSentence')}
            </button>
            {item.meaningVi && (
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() =>
                  setListening((state) =>
                    state ? { ...state, showMeaning: !state.showMeaning } : state
                  )
                }
              >
                {listening.showMeaning
                  ? copy('kiip.listening.hideMeaning')
                  : copy('kiip.listening.showMeaning')}
              </button>
            )}
          </div>
          <div className={styles.choices} role="radiogroup" aria-label={copy('kiip.answer.select')}>
            {item.choices.map((choice, choiceIndex) => {
              const isSelected = listening.selectedIndex === choiceIndex;
              const isCorrect =
                listening.result && listening.result.correctText === choice;
              const className = `${styles.choice} ${isSelected ? styles.selected : ''} ${listening.result && isCorrect ? styles.correct : ''} ${listening.result && isSelected && !listening.result.correct ? styles.incorrect : ''}`;
              return (
                <button
                  key={`${item.key}-${choiceIndex}`}
                  type="button"
                  className={className}
                  onClick={() => void submitListening(choiceIndex)}
                  disabled={listening.selectedIndex !== null}
                  role="radio"
                  aria-checked={isSelected}
                >
                  <span>{String.fromCharCode(65 + choiceIndex)}</span>
                  {choice}
                </button>
              );
            })}
          </div>
          {listening.result && (
            <div
              className={`${styles.feedback} ${listening.result.correct ? styles.feedbackCorrect : styles.feedbackIncorrect}`}
            >
              <strong>
                {listening.result.correct
                  ? copy('kiip.feedback.correct')
                  : copy('kiip.feedback.incorrect')}
              </strong>
              <p>{item.displayText}</p>
              {item.meaningVi && <small>{item.meaningVi}</small>}
            </div>
          )}
        </article>
        {error && <p className={styles.inlineError}>{error}</p>}
        <footer className={styles.footer}>
          {listening.result ? (
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => void nextListening()}
            >
              {listening.index === listening.items.length - 1
                ? copy('kiip.result.view')
                : copy('kiip.result.nextQuestion')}
            </button>
          ) : (
            <p>{copy('kiip.practice.footerListen')}</p>
          )}
        </footer>
      </section>
    );
  }

  if (selectedStage === null && lessonDetail) {
    const { lesson, words, grammar, questionCount } = lessonDetail;
    return (
      <section className={styles.stageSelect} aria-label={lesson.title}>
        <header className={styles.header}>
          <div>
            <p className={styles.eyebrow}>
              {copy('kiip.lessons.title', { stage: lesson.stage })} ·{' '}
              {copy('kiip.lessons.lessonNo', { no: lesson.lessonNo })}
            </p>
            <h1>{lesson.title}</h1>
          </div>
          <button
            type="button"
            className={styles.changeStageLink}
            onClick={() => {
              setLessonDetail(null);
              setError('');
            }}
          >
            {copy('kiip.lessons.back')}
          </button>
        </header>
        {lesson.goal && (
          <div className={styles.lessonSection}>
            <h2 className={styles.lessonListTitle}>{copy('kiip.lessons.goal')}</h2>
            <p className={styles.stageHint}>{lesson.goal}</p>
          </div>
        )}
        {words.length > 0 && (
          <div className={styles.lessonSection}>
            <h2 className={styles.lessonListTitle}>{copy('kiip.lessons.words')}</h2>
            <div className={styles.wordGrid}>
              {words.map((word) => (
                <div key={word.id} className={styles.wordCard}>
                  <div className={styles.wordHead}>
                    <a
                      className={styles.wordLink}
                      href={`/?q=${encodeURIComponent(word.word)}`}
                      target="_blank"
                      rel="noreferrer"
                      title={copy('kiip.lessons.translateWord')}
                    >
                      {word.word}
                    </a>
                    <button
                      type="button"
                      className={styles.speakBtnInline}
                      onClick={() => speakKoFirst(word.word)}
                      aria-label={copy('audio.listen')}
                    >
                      🔊
                    </button>
                  </div>
                  {word.meaning && <span className={styles.stageDesc}>{word.meaning}</span>}
                  {word.example && (
                    <span className={styles.stageDesc}>{normalizeMultiline(word.example)}</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
        {grammar.length > 0 && (
          <div className={styles.lessonSection}>
            <h2 className={styles.lessonListTitle}>{copy('kiip.lessons.grammar')}</h2>
            {grammar.map((item) => (
              <article key={item.id} className={styles.grammarCard}>
                <strong className={styles.stageTitle}>{item.pattern}</strong>
                {item.explanation && (
                  <p className={styles.grammarExplanation}>
                    {normalizeMultiline(item.explanation)}
                  </p>
                )}
                {item.examples.map((example, exampleIndex) => (
                  <div key={`${item.id}-${exampleIndex}`} className={styles.exampleRow}>
                    <div>
                      <p className={styles.exampleKo}>{example.ko}</p>
                      {example.vi && <p className={styles.stageDesc}>{example.vi}</p>}
                    </div>
                    <button
                      type="button"
                      className={styles.speakBtnInline}
                      onClick={() => speakKoFirst(example.ko)}
                      aria-label={copy('audio.listen')}
                    >
                      🔊
                    </button>
                  </div>
                ))}
              </article>
            ))}
          </div>
        )}
        <div className={styles.lessonSection}>
          <h2 className={styles.lessonListTitle}>{copy('kiip.listening.title')}</h2>
          <p className={styles.stageHint}>{copy('kiip.listening.hint')}</p>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => void startListening(lesson)}
            disabled={isListeningLoading || (words.length === 0 && grammar.length === 0)}
          >
            {copy('kiip.listening.start')}
          </button>
        </div>
        <div className={styles.lessonSection}>
          <h2 className={styles.lessonListTitle}>{copy('kiip.lessons.questions')}</h2>
          <p className={styles.stageHint}>
            {copy('kiip.lessons.questionCount', { count: questionCount })}
          </p>
          {error && <p className={styles.inlineError}>{error}</p>}
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => void startLessonQuiz(lesson)}
            disabled={isLoading || questionCount === 0}
          >
            {copy('kiip.lessons.startQuestions')}
          </button>
        </div>
      </section>
    );
  }

  if (selectedStage === null) {
    return (
      <section className={styles.stageSelect} aria-label={copy('kiip.stageSelect.aria')}>
        <header className={styles.header}>
          <div>
            <p className={styles.eyebrow}>KIIP PRACTICE</p>
            <h1>{copy('kiip.stageSelect.title')}</h1>
          </div>
        </header>
        <p className={styles.stageHint}>{copy('kiip.stageSelect.intro')}</p>
        <div className={styles.stageGrid}>
          {STAGES.map((stage) => (
            <button
              key={stage.id}
              className={styles.stageCard}
              onClick={() => handleSelectStage(stage.id)}
              type="button"
            >
              <span className={styles.stageNumber}>{copy(stage.labelKey)}</span>
              <strong className={styles.stageTitle}>{copy(stage.subKey)}</strong>
              <span className={styles.stageDesc}>{copy(stage.descriptionKey)}</span>
            </button>
          ))}
        </div>
        {error && <p className={styles.inlineError}>{error}</p>}
        {lessonsByStage.map((group) => (
          <div key={group.stage} className={styles.lessonList}>
            <h2 className={styles.lessonListTitle}>
              {copy('kiip.lessons.title', { stage: group.stage })}
            </h2>
            <div className={styles.lessonGrid}>
              {group.lessons.map((lesson) => (
                <button
                  key={lesson.id}
                  type="button"
                  className={styles.lessonCard}
                  onClick={() => void openLesson(lesson)}
                  disabled={isLessonLoading}
                >
                  <span className={styles.stageNumber}>
                    {copy('kiip.lessons.lessonNo', { no: lesson.lessonNo })}
                  </span>
                  <strong className={styles.stageTitle}>{lesson.title}</strong>
                  {lesson.goal && <span className={styles.stageDesc}>{lesson.goal}</span>}
                </button>
              ))}
            </div>
          </div>
        ))}
      </section>
    );
  }

  if (isLoading && !questions.length) {
    return (
      <div className={styles.empty}>
        {copy('kiip.stage.preparing', { stage: copy(stageMeta.labelKey) })}
      </div>
    );
  }

  if (error && !questions.length) {
    return (
      <div className={styles.empty}>
        <p>{error}</p>
        <div className={styles.resultActions}>
          <button className={styles.primaryButton} onClick={() => activeLesson ? void startLessonQuiz(activeLesson) : startSession(selectedStage)}>
            {copy('kiip.button.retry')}
          </button>
          <button className={styles.secondaryButton} onClick={handleChangeStage}>
            {activeLesson ? copy('kiip.lessons.backToLesson') : copy('kiip.button.changeStage')}
          </button>
        </div>
      </div>
    );
  }

  if (isComplete) {
    return (
      <section className={styles.resultWrap} aria-label={copy('kiip.result.aria')}>
        <div className={styles.resultBadge}>
          {copy('kiip.result.completed', { stage: copy(stageMeta.labelKey) })}
        </div>
        <p className={styles.resultScore}>
          {score}
          <span> / {questions.length}</span>
        </p>
        <h2>{copy(scoreMessageKey)}</h2>
        <p className={styles.resultSub}>
          {copy('kiip.result.stagePractice', { stage: copy(stageMeta.subKey) })}
        </p>
        {wrongTopics.length > 0 && (
          <div className={styles.reviewBox}>
            <strong>{copy('kiip.result.wrongTopics')}</strong>
            <span>{wrongTopics.join(' · ')}</span>
          </div>
        )}
        <div className={styles.resultActions}>
          <button className={styles.primaryButton} onClick={() => activeLesson ? void startLessonQuiz(activeLesson) : startSession(selectedStage)}>
            {copy('kiip.result.practiceAgain')}
          </button>
          <button className={styles.secondaryButton} onClick={handleChangeStage}>
            {activeLesson ? copy('kiip.lessons.backToLesson') : copy('kiip.button.changeStage')}
          </button>
          <p>{copy('kiip.result.corePhraseHint')}</p>
        </div>
      </section>
    );
  }

  if (!current) {
    return (
      <div className={styles.empty}>
        <p>{copy('kiip.question.unavailable')}</p>
        <button className={styles.secondaryButton} onClick={handleChangeStage}>
          {copy('kiip.button.changeStage')}
        </button>
      </div>
    );
  }

  const promptText = normalizeMultiline(current.prompt);
  const contextText = normalizeMultiline(current.context);
  const explanationText = result ? normalizeMultiline(result.explanation) : '';
  const listenAllText = [promptText, contextText].filter(Boolean).join('\n');

  return (
    <section
      className={styles.wrap}
      aria-label={copy('kiip.practice.aria', { stage: copy(stageMeta.labelKey) })}
    >
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>
            {copy('kiip.practice.eyebrow', { stage: selectedStage })}
          </p>
          <h1>{copy(stageMeta.subKey)}</h1>
        </div>
        <div className={styles.headerRight}>
          <span className={styles.counter}>
            {index + 1} / {questions.length}
          </span>
          <button type="button" className={styles.changeStageLink} onClick={handleChangeStage}>
            {activeLesson ? copy('kiip.lessons.backToLesson') : copy('kiip.practice.changeStage')}
          </button>
        </div>
      </header>
      <div className={styles.progressTrack}>
        <div className={styles.progressFill} style={{ width: `${completionPercent}%` }} />
      </div>
      <div className={styles.topicRow}>
        <span>{copy(TYPE_LABEL[current.type])}</span>
        <span>{current.topic}</span>
        <button
          type="button"
          className={styles.listenAllBtn}
          onClick={() => speakKoFirst(listenAllText)}
          aria-label={copy('audio.listen')}
        >
          🔊 {copy('kiip.listen.question')}
        </button>
      </div>
      <article className={styles.questionCard}>
        <div className={styles.promptRow}>
          <p className={styles.prompt}>{promptText}</p>
          <button
            type="button"
            className={styles.speakBtn}
            onClick={() => speakKoFirst(promptText)}
            aria-label={copy('audio.listen')}
          >
            🔊
          </button>
        </div>
        {contextText ? (
          <div className={styles.contextRow}>
            <pre className={styles.context}>{contextText}</pre>
            <button
              type="button"
              className={styles.speakBtn}
              onClick={() => speakKoFirst(contextText)}
              aria-label={copy('audio.listen')}
            >
              🔊
            </button>
          </div>
        ) : null}
        <div className={styles.choices} role="radiogroup" aria-label={copy('kiip.answer.select')}>
          {current.choices.map((choice, choiceIndex) => {
            const isSelected = selectedIndex === choiceIndex;
            const isCorrect = result && result.correctIndex === choiceIndex;
            const className = `${styles.choice} ${isSelected ? styles.selected : ''} ${result && isCorrect ? styles.correct : ''} ${result && isSelected && !result.correct ? styles.incorrect : ''}`;
            const choiceText = normalizeMultiline(choice);
            return (
              <div key={`${current.id}-${choiceIndex}`} className={styles.choiceRow}>
                <button
                  className={className}
                  onClick={() => submitAnswer(choiceIndex)}
                  disabled={selectedIndex !== null || isSubmitting}
                  role="radio"
                  aria-checked={isSelected}
                >
                  <span>{String.fromCharCode(65 + choiceIndex)}</span>
                  {choiceText}
                </button>
                <button
                  type="button"
                  className={styles.speakBtnInline}
                  onClick={() => speakKoFirst(choiceText)}
                  aria-label={copy('audio.listen')}
                >
                  🔊
                </button>
              </div>
            );
          })}
        </div>
        {result && (
          <div
            className={`${styles.feedback} ${result.correct ? styles.feedbackCorrect : styles.feedbackIncorrect}`}
          >
            <strong>
              {result.correct ? copy('kiip.feedback.correct') : copy('kiip.feedback.incorrect')}
            </strong>
            <div className={styles.feedbackBody}>
              <p>{explanationText}</p>
              <button
                type="button"
                className={styles.speakBtnInline}
                onClick={() =>
                  speakKoFirst([explanationText, result.vocabulary].filter(Boolean).join('. '))
                }
                aria-label={copy('audio.listen')}
              >
                🔊
              </button>
            </div>
            <small>{copy('kiip.feedback.vocabulary', { vocabulary: result.vocabulary })}</small>
          </div>
        )}
      </article>
      {error && <p className={styles.inlineError}>{error}</p>}
      <footer className={styles.footer}>
        {result ? (
          <button className={styles.primaryButton} onClick={nextQuestion}>
            {index === questions.length - 1
              ? copy('kiip.result.view')
              : copy('kiip.result.nextQuestion')}
          </button>
        ) : (
          <p>{copy('kiip.practice.footerListen')}</p>
        )}
      </footer>
    </section>
  );
}

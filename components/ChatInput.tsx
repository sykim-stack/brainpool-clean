'use client';
import { useState, useRef, useEffect } from 'react';
import styles from './ChatInput.module.css';
import { getUiLocale } from '../lib/locale';
import {
  applyVoiceResults,
  createVoiceTranscriptState,
  getVoiceTranscript,
  type VoiceTranscriptState,
} from '../lib/voiceTranscript';

interface ChatInputProps {
  onSend: (text: string) => void;
  onTypingChange?: (isTyping: boolean) => void;
  // 딥링크(?q=)로 넘어온 단어: 입력칸에 채우고 한 번 자동 번역한다.
  initialText?: string;
  userId?: string;
  onVoiceSend?: (audioUrl: string) => void;
}

interface Suggestion {
  word: string;
  meaning: string;
  frequency?: number;
}

interface TokenContext {
  start: number;
  end: number;
  query: string;
  lang: 'ko' | 'vi';
}

const SILENCE_TIMEOUT_MS = 5000;
const VOICE_LANG_KEY = 'cr_voice_lang';
const SUGGEST_DEBOUNCE_MS = 200;
const CORENULL_BASE_URL = process.env.NEXT_PUBLIC_CORENULL_URL || 'https://corenull.vercel.app';

// 입력 폼 위 왼쪽 바로가기. 기억조각은 CoreNull 안의 마인드월드 방이다(HajunAI 아님).
const SHORTCUTS = [
  { label: '🏡 코어널', path: '/yard', ariaLabel: '코어널 마당으로 이동' },
  { label: '🌌 기억조각', path: '/me/mindworld?from=corering', ariaLabel: '기억조각 마인드월드로 이동' },
] as const;

// 로그인리스 오너 키: 없으면 만들어 저장한다(app/page.tsx 첫 사용 발급과 같은 키).
function ensureOwnerKey(): string {
  try {
    const existing = localStorage.getItem('corenull_owner_key')?.trim() || '';
    if (existing) return existing;
    const fresh = crypto.randomUUID();
    localStorage.setItem('corenull_owner_key', fresh);
    return fresh;
  } catch {
    return '';
  }
}

type VoiceLang = 'ko-KR' | 'vi-VN';

function loadVoiceLang(): VoiceLang {
  try {
    const saved = localStorage.getItem(VOICE_LANG_KEY);
    if (saved === 'ko-KR' || saved === 'vi-VN') return saved;
  } catch {
    // private mode 등
  }
  // 저장값이 없으면 UI 언어를 기본값으로 (베트남어 UI면 베트남어 음성 인식)
  return getUiLocale() === 'vi' ? 'vi-VN' : 'ko-KR';
}

// 커서 앞 마지막 토큰을 자동완성 조회어로 뽑는다.
// 성조 있는 입력 기준이라 베트남어는 최소 2자, 한국어는 1자부터 조회한다.
function getTokenContext(value: string, cursor: number): TokenContext | null {
  const beforeCursor = value.slice(0, cursor);
  const match = beforeCursor.match(/([^\s]+)$/);
  if (!match) return null;

  const rawToken = match[1];
  // 문장부호로 끝난 토큰은 이미 완성된 것으로 보고 추천하지 않는다.
  if (/[^\p{L}\p{N}]$/u.test(rawToken)) return null;

  const leadingPunctuation = rawToken.match(/^[^\p{L}\p{N}]+/u)?.[0].length ?? 0;
  const query = rawToken.slice(leadingPunctuation);
  if (!query || query.length > 40) return null;

  const lang: TokenContext['lang'] | null = /[가-힣]/.test(query)
    ? 'ko'
    : /\p{L}/u.test(query)
      ? 'vi'
      : null;
  if (!lang) return null;
  if (lang === 'vi' && query.length < 2) return null;

  return {
    start: cursor - rawToken.length + leadingPunctuation,
    end: cursor,
    query,
    lang,
  };
}

export default function ChatInput({ onSend, onTypingChange, initialText }: ChatInputProps) {
  const [text, setText] = useState('');
  const [cursor, setCursor] = useState(0);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [suggestToken, setSuggestToken] = useState<TokenContext | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [voiceLang, setVoiceLang] = useState<VoiceLang>('ko-KR');
  const [shortcutBusy, setShortcutBusy] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recognitionRef = useRef<any>(null);
  const voiceStateRef = useRef<VoiceTranscriptState>(createVoiceTranscriptState());
  const voiceBaseTextRef = useRef('');
  const voiceSessionRef = useRef(0);
  const voiceActiveRef = useRef(false);
  const voiceFinalizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 음성 인식 결과를 넣은 직후에는 자동완성을 띄우지 않는다.
  // 다음 수동 입력부터 다시 조회한다.
  const suppressSuggestRef = useRef(false);
  const initialTextHandledRef = useRef(false);
  // press-and-hold → tap-to-toggle 전환에 따른 가드.
  // 탭이 아주 짧은 간격으로 두 번 들어오는 것(더블탭 등)을 대비해
  // start/stop이 각각 정확히 1회만 실행되도록 막는다.
  const recordingGuardRef = useRef(false);

  useEffect(() => {
    setVoiceLang(loadVoiceLang());
  }, []);

  // 딥링크 단어: 입력칸에 그대로 남겨 보여주면서 번역만 한 번 실행한다.
  // 완성된 단어라 자동완성은 띄우지 않는다(다음 수동 입력부터 다시 조회).
  useEffect(() => {
    const q = (initialText || '').trim();
    if (!q || initialTextHandledRef.current) return;
    initialTextHandledRef.current = true;
    suppressSuggestRef.current = true;
    setText(q);
    setCursor(q.length);
    setSuggestions([]);
    setSuggestToken(null);
    onSend(q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialText]);

  // 로그인 여부와 상관없이 항상 ticket 연결을 시도한다(세션이 있으면 인증
  // handoff, 없으면 로그인리스 link ticket). 발급이 실패하면 일반 링크로 폴백.
  const handleShortcutClick = async (
    event: React.MouseEvent<HTMLAnchorElement>,
    path: string,
  ) => {
    // 새 탭 열기 등 수정 클릭은 링크 기본 동작을 존중한다.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    if (shortcutBusy) return;
    setShortcutBusy(path);
    const plainUrl = new URL(path, CORENULL_BASE_URL).toString();
    try {
      const response = await fetch('/api/auth/handoffs/corenull', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'include',
        headers: { 'x-owner-key': ensureOwnerKey() },
      });
      const result = await response.json().catch(() => null);
      const ticket = result?.data?.ticket;
      if (!response.ok || typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) {
        throw new Error('handoff_issue_failed');
      }
      const destination = new URL('/auth/handoff', CORENULL_BASE_URL);
      if (destination.protocol !== 'https:' && destination.hostname !== 'localhost') {
        throw new Error('handoff_https_required');
      }
      destination.searchParams.set('next', path);
      destination.hash = new URLSearchParams({ ticket }).toString();
      window.location.assign(destination.toString());
    } catch {
      window.location.assign(plainUrl);
    }
  };

  // 자동완성: 입력 중 마지막 토큰으로 200ms 디바운스 조회한다.
  // 추천 줄은 입력 중에만 언어 칩 줄 위에 임시로 생겨,
  // 왼쪽 CoreNull/MindWorld 자리와 언어 칩 자리를 밀지 않는다.
  useEffect(() => {
    if (isRecording || suppressSuggestRef.current) {
      setSuggestions([]);
      setSuggestToken(null);
      return;
    }

    const context = getTokenContext(text, cursor);
    if (!context) {
      setSuggestions([]);
      setSuggestToken(null);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: context.query, lang: context.lang });
        const response = await fetch(`/api/suggest?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`suggest ${response.status}`);
        const data = await response.json();
        const nextSuggestions = Array.isArray(data?.suggestions)
          ? data.suggestions.filter(
              (item: any) =>
                typeof item?.word === 'string' && typeof item?.meaning === 'string'
            )
          : [];
        setSuggestToken(nextSuggestions.length > 0 ? context : null);
        setSuggestions(nextSuggestions.slice(0, 6));
      } catch (error: any) {
        if (error?.name !== 'AbortError') {
          setSuggestions([]);
          setSuggestToken(null);
        }
      }
    }, SUGGEST_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text, cursor, isRecording]);

  const toggleVoiceLang = () => {
    if (recordingGuardRef.current) return;
    setVoiceLang((prev) => {
      const next: VoiceLang = prev === 'ko-KR' ? 'vi-VN' : 'ko-KR';
      try {
        localStorage.setItem(VOICE_LANG_KEY, next);
      } catch {
        // 저장소 사용 불가 환경에서는 현재 화면 상태만 유지한다.
      }
      return next;
    });
  };

  const clearSuggestions = () => {
    setSuggestions([]);
    setSuggestToken(null);
  };

  const handleSend = () => {
    if (!text.trim()) return;
    if (voiceActiveRef.current) {
      // 미리보기 상태로 전송하면 늦게 온 음성 결과가 입력창에 다시 붙지 않게
      // 현재 세션을 무효화하고 인식을 멈춘다.
      voiceSessionRef.current += 1;
      voiceActiveRef.current = false;
      recordingGuardRef.current = false;
      setIsRecording(false);
      clearSilenceTimer();
      if (voiceFinalizeTimerRef.current) {
        clearTimeout(voiceFinalizeTimerRef.current);
        voiceFinalizeTimerRef.current = null;
      }
      try { recognitionRef.current?.stop(); } catch (e) {}
      voiceStateRef.current = createVoiceTranscriptState();
      voiceBaseTextRef.current = '';
    }
    onSend(text.trim());
    setText('');
    setCursor(0);
    clearSuggestions();
    if (onTypingChange) onTypingChange(false);
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    suppressSuggestRef.current = false;
    setText(e.target.value);
    setCursor(e.target.selectionStart ?? e.target.value.length);
    if (onTypingChange) {
      onTypingChange(true);
      if (typingTimer.current) clearTimeout(typingTimer.current);
      typingTimer.current = setTimeout(() => onTypingChange(false), 1500);
    }
  };

  const updateCursor = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
    setCursor(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
  };

  const selectSuggestion = (suggestion: Suggestion) => {
    if (!suggestToken) return;
    const inserted = `${suggestion.word} `;
    let suffix = text.slice(suggestToken.end);
    // 뒤에 이미 공백이 있으면 하나만 남긴다.
    if (suffix.startsWith(' ')) suffix = suffix.slice(1);
    const nextText = `${text.slice(0, suggestToken.start)}${inserted}${suffix}`;
    const nextCursor = suggestToken.start + inserted.length;

    setText(nextText);
    setCursor(nextCursor);
    clearSuggestions();
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const clearSilenceTimer = () => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  };

  const joinVoiceText = (transcript: string) => {
    const base = voiceBaseTextRef.current.trim();
    const voice = transcript.trim();
    return base && voice ? `${base} ${voice}` : base || voice;
  };

  // interim/final 모두 누적하지 않고 최신 인식본으로 입력창 미리보기를 교체한다.
  // 원래 써둔 텍스트는 voiceBaseTextRef에 따로 보존한다.
  const updateVoicePreview = (sessionId: number) => {
    if (!voiceActiveRef.current || voiceSessionRef.current !== sessionId) return;
    const nextText = joinVoiceText(getVoiceTranscript(voiceStateRef.current, true));
    suppressSuggestRef.current = true;
    clearSuggestions();
    setText(nextText);
    setCursor(nextText.length);
  };

  // 인식 결과를 바로 전송하지 않고 입력창에 넣어 확인 후 보내게 한다.
  // (오인식된 문장이 그대로 방에 올라가는 것을 막기 위함)
  const putTranscriptInInput = (sessionId: number) => {
    if (!voiceActiveRef.current || voiceSessionRef.current !== sessionId) return;
    voiceActiveRef.current = false;
    if (voiceFinalizeTimerRef.current) {
      clearTimeout(voiceFinalizeTimerRef.current);
      voiceFinalizeTimerRef.current = null;
    }
    const transcript = getVoiceTranscript(voiceStateRef.current, true);
    const nextText = joinVoiceText(transcript);
    voiceStateRef.current = createVoiceTranscriptState();
    voiceBaseTextRef.current = '';
    suppressSuggestRef.current = true;
    clearSuggestions();
    setText(nextText);
    setCursor(nextText.length);
    inputRef.current?.focus();
  };

  // 마지막 onresult로부터 SILENCE_TIMEOUT_MS 동안 새 결과가 없으면 자동 종료
  const resetSilenceTimer = () => {
    clearSilenceTimer();
    silenceTimerRef.current = setTimeout(() => {
      stopRecording();
    }, SILENCE_TIMEOUT_MS);
  };

  const startRecording = async () => {
    if (recordingGuardRef.current) return;
    recordingGuardRef.current = true;

    const sessionId = voiceSessionRef.current + 1;
    voiceSessionRef.current = sessionId;
    voiceActiveRef.current = true;
    voiceStateRef.current = createVoiceTranscriptState();
    voiceBaseTextRef.current = text;
    if (voiceFinalizeTimerRef.current) {
      clearTimeout(voiceFinalizeTimerRef.current);
      voiceFinalizeTimerRef.current = null;
    }

    try {
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (!SpeechRecognition) {
        alert('이 브라우저는 음성 인식을 지원하지 않습니다.');
        recordingGuardRef.current = false;
        voiceActiveRef.current = false;
        voiceStateRef.current = createVoiceTranscriptState();
        voiceBaseTextRef.current = '';
        return;
      }
      const rec = new SpeechRecognition();
      rec.lang = voiceLang;
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (e: any) => {
        if (!voiceActiveRef.current || voiceSessionRef.current !== sessionId) return;
        // 이미 처리한 결과를 매 이벤트마다 처음부터 다시 합치지 않는다.
        // Android Chrome의 누적 final 교체는 applyVoiceResults가 맡는다.
        const startIndex = typeof e.resultIndex === 'number' ? e.resultIndex : 0;
        const results = [];
        for (let i = startIndex; i < e.results.length; i++) {
          results.push({
            transcript: e.results[i][0]?.transcript || '',
            isFinal: Boolean(e.results[i].isFinal),
          });
        }
        voiceStateRef.current = applyVoiceResults(voiceStateRef.current, results);
        updateVoicePreview(sessionId);
        // 말이 계속 들어오는 동안은 무음 타이머를 계속 뒤로 미룸
        if (recordingGuardRef.current) resetSilenceTimer();
      };
      rec.onerror = (e: any) => {
        if (voiceSessionRef.current !== sessionId) return;
        console.warn('[STT] 오류:', e.error);
        // iOS 등에서 stop 이벤트 없이 인식이 끊기는 경우
        // 가드/상태가 영구히 "녹음 중"으로 남지 않도록 강제 해제
        clearSilenceTimer();
        recordingGuardRef.current = false;
        setIsRecording(false);
        putTranscriptInInput(sessionId);
      };
      rec.onend = () => {
        if (voiceSessionRef.current !== sessionId || !voiceActiveRef.current) return;
        // 수동 종료는 늦게 도착하는 final을 받도록 stopRecording의
        // 500ms 확정 타이머가 마무리한다.
        if (!recordingGuardRef.current) return;
        clearSilenceTimer();
        recordingGuardRef.current = false;
        setIsRecording(false);
        putTranscriptInInput(sessionId);
      };
      recognitionRef.current = rec;
      rec.start();
      setIsRecording(true);
      // 녹음 시작 직후에도 무음 타이머를 걸어둠 (탭만 하고 아예 말을 안 하는 경우 대비)
      resetSilenceTimer();
    } catch (e) {
      console.warn('음성 인식 실패:', e);
      recordingGuardRef.current = false;
      voiceActiveRef.current = false;
      voiceStateRef.current = createVoiceTranscriptState();
      voiceBaseTextRef.current = '';
      setIsRecording(false);
    }
  };

  const stopRecording = () => {
    if (!recordingGuardRef.current) return;
    recordingGuardRef.current = false;
    const sessionId = voiceSessionRef.current;

    clearSilenceTimer();
    setIsRecording(false);
    try { recognitionRef.current?.stop(); } catch (e) {}
    if (voiceFinalizeTimerRef.current) clearTimeout(voiceFinalizeTimerRef.current);
    voiceFinalizeTimerRef.current = setTimeout(() => {
      putTranscriptInInput(sessionId);
    }, 500);
  };

  // tap-to-toggle: 녹음 중이 아니면 시작, 녹음 중이면 종료
  const handleMicTap = () => {
    if (recordingGuardRef.current) {
      stopRecording();
    } else {
      startRecording();
    }
  };

  return (
    <div className={styles.wrapper}>
      {suggestions.length > 0 && (
        <div className={styles.suggestRow} role="listbox" aria-label="자동완성 추천">
          {suggestions.map((suggestion) => (
            <button
              key={`${suggestion.word}-${suggestion.meaning}`}
              type="button"
              role="option"
              aria-selected="false"
              className={styles.suggestChip}
              onPointerDown={(e) => {
                e.preventDefault();
                selectSuggestion(suggestion);
              }}
              onClick={() => selectSuggestion(suggestion)}
              aria-label={`${suggestion.word}, ${suggestion.meaning}`}
            >
              <span className={styles.suggestWord}>{suggestion.word}</span>
              <span className={styles.suggestMeaning}>{suggestion.meaning}</span>
            </button>
          ))}
        </div>
      )}
      <div className={styles.langRow}>
        <nav className={styles.shortcutGroup} aria-label="코어널 바로가기">
          {SHORTCUTS.map((shortcut) => (
            <a
              key={shortcut.path}
              href={new URL(shortcut.path, CORENULL_BASE_URL).toString()}
              className={styles.shortcutBtn}
              aria-label={shortcut.ariaLabel}
              aria-busy={shortcutBusy === shortcut.path}
              onClick={(event) => void handleShortcutClick(event, shortcut.path)}
            >
              {shortcutBusy === shortcut.path ? '연결 중…' : shortcut.label}
            </a>
          ))}
        </nav>
        <button
          onClick={toggleVoiceLang}
          className={styles.voiceLangBtn}
          type="button"
          disabled={isRecording}
          aria-label={voiceLang === 'ko-KR' ? '음성 언어: 한국어. 누르면 베트남어로 전환' : '음성 언어: 베트남어. 누르면 한국어로 전환'}
          title={voiceLang === 'ko-KR' ? '한국어 음성 입력' : '베트남어 음성 입력'}
        >
          🎙 {voiceLang === 'ko-KR' ? '한' : 'VI'}
        </button>
      </div>
      <div className={styles.inputRow}>
      <textarea
        ref={inputRef}
        value={text}
        onChange={handleChange}
        onSelect={updateCursor}
        onClick={updateCursor}
        onKeyUp={updateCursor}
        onKeyDown={handleKeyDown}
        placeholder="메시지를 입력하세요..."
        className={styles.textarea}
        rows={1}
        readOnly={isRecording}
      />
      <button
        onClick={handleMicTap}
        className={`${styles.voiceBtn} ${isRecording ? styles.recording : ''}`}
        type="button"
        aria-label={isRecording ? '녹음 종료' : '음성 입력 시작'}
      >
        {isRecording ? '🔴' : '🎙️'}
      </button>
      <button
        onClick={handleSend}
        className={styles.button}
        disabled={!text.trim()}
        aria-label="전송"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="12" y1="19" x2="12" y2="5" />
          <polyline points="5 12 12 5 19 12" />
        </svg>
      </button>
      </div>
    </div>
  );
}

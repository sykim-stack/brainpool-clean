'use client';

import { useState, useRef, useEffect } from 'react';
import styles from './WordModal.module.css';
import { playAudioUrl, pickRecorderMimeType, recorderFileExt, speakNow } from '@/lib/tts';

interface WordModalProps {
  data: {
    sentence: string;
    translated?: string;
    sourceLang?: string;
    emotion?: string;
    riskScore?: number;
    riskReason?: string[] | string | null;
    analysisDone?: boolean | null;
    intent?: string;
    culturalNote?: string;
    sessionId?: string;
    wordDetail?: any;
  } | null;
  onClose: () => void;
  userId?: string;
}

const saveWord = async (payload: { user_id?: string; word: string; meaning_kr?: string; source_session_id?: string }) => {
  const res = await fetch('/api/phrase', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ action: 'save-word', ...payload }),
  }).catch(() => null);
  if (!res || !res.ok) return false;
  const json = await res.json().catch(() => null);
  return json?.success === true;
};

const uploadVoice = async (blob: Blob, mimeType: string, userId: string) => {
  const ext = recorderFileExt(mimeType);
  const fileName = `voice/${userId}/${Date.now()}.${ext}`;
  const formData = new FormData();
  formData.append('file', blob, fileName);
  formData.append('fileName', fileName);
  formData.append('mimeType', mimeType);
  const res = await fetch('/api/voice/upload', { method: 'POST', body: formData }).catch(() => null);
  const json = res ? await res.json().catch(() => null) : null;
  return json?.url || null;
};

const contextTypeLabel: Record<string, string> = {
  greeting: '인사',
  question: '질문',
  emotion: '감정 표현',
  request: '요청/부탁',
  gratitude: '감사',
  complaint: '불만/불평',
  neutral: '일상',
};

export default function WordModal({ data, onClose, userId }: WordModalProps) {
  const [isSaved, setIsSaved] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [contributionCount, setContributionCount] = useState(0);
  const [wordDetail, setWordDetail] = useState<any>(null);
  const [userMeaning, setUserMeaning] = useState('');
  const [isMeaningSaved, setIsMeaningSaved] = useState(false);
  const [isMeaningSaving, setIsMeaningSaving] = useState(false);
  const [ttsUnavailable, setTtsUnavailable] = useState(false);
  const [analysisPending, setAnalysisPending] = useState(false);
  const mediaRecorder = useRef<MediaRecorder | null>(null);
  const audioChunks = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);

  // 모달 열릴 때 기존 발음 조회 (return null 이전 — Hook 규칙)
  const word_for_effect = data?.wordDetail?.word || data?.sentence || '';
  const sourceLang_for_effect = data?.sourceLang || '';

  // 마운트 시 getWordData 자동 호출 — 사전 데이터 + 분석값 병합
  useEffect(() => {
    if (!word_for_effect) return;
    setWordDetail(null);
    setUserMeaning('');
    setIsSaved(false);
    setIsMeaningSaved(false);
    setIsMeaningSaving(false);

    // 분석값이 아직 없으면 Gemini 백그라운드 완료까지 폴링 재조회
    // (기존 2.5초 1회만으로는 분석이 늦을 때 위험지수바가 사라졌다)
    let cancelled = false;
    const delays = [0, 2500, 4000, 6000, 8000];
    const hasAnalysis = (payload: any) =>
      !!payload &&
      (payload.analysisDone === true ||
        (typeof payload.riskScore === 'number' && payload.riskScore > 0) ||
        !!payload.intent ||
        payload.meaningScore != null);

    const fetchWordData = async () => {
      if (!(typeof data?.riskScore === 'number' && data.riskScore > 0) && !data?.analysisDone) {
        setAnalysisPending(true);
      }
      for (const delay of delays) {
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        if (cancelled) return;
        const res = await fetch('/api/phrase', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ action: 'getWordData', word: word_for_effect }),
        }).catch(() => null);
        const json = res ? await res.json().catch(() => null) : null;
        if (cancelled) return;
        if (json?.success && json.payload) {
          setWordDetail((prev: any) => {
            // 재조회 결과가 0이면 이전/메시지 쪽 분석값을 가리지 않는다
            if (
              prev &&
              !(json.payload.riskScore > 0) &&
              (prev.riskScore > 0 || prev.analysisDone)
            ) {
              return prev;
            }
            return json.payload;
          });
          if (hasAnalysis(json.payload)) break;
        }
      }
      if (!cancelled) setAnalysisPending(false);
    };

    fetchWordData();
    return () => {
      cancelled = true;
    };
  }, [word_for_effect]);

  useEffect(() => {
    if (!word_for_effect) return;
    setAudioUrl(null);
    setContributionCount(0);
    const dialect = sourceLang_for_effect === 'ko' ? 'vietnamese' : 'korean';
    fetch('/api/phrase', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ action: 'get-audio', word: word_for_effect, dialect }),
    })
      .then((r) => r.json())
      .catch(() => null)
      .then((json) => {
        const payload = json?.payload;
        if (!payload) return;
        if (payload.audio_url) setAudioUrl(payload.audio_url);
        if (typeof payload.contribution_count === 'number') {
          setContributionCount(payload.contribution_count);
        }
      });
  }, [word_for_effect, sourceLang_for_effect]);

  if (!data) return null;

  // 문장 클릭은 번역문을 제목, 원문을 뜻으로 표시한다.
  // 단어 클릭은 선택된 번역 단어를 제목으로 유지하고 반대 언어를 뜻으로 표시한다.
  const isWordSelection = !!data.wordDetail?.word;
  const detail = wordDetail || data.wordDetail;
  const isUnknownWord = isWordSelection && data.wordDetail?.source === 'not_found';
  const word = isWordSelection
    ? detailWord(data, wordDetail)
    : (data.translated || data.sentence);
  const meaning = isWordSelection
    ? (data.sourceLang === 'vi'
      ? (detail?.standard || detail?.meaning || (isUnknownWord ? userMeaning.trim() : ''))
      : (detail?.meaning || (isUnknownWord ? userMeaning.trim() : '')))
    : data.sentence;
  const emotion = detail?.emotion || data.emotion;
  // detail의 0이 메시지 쪽 분석값을 가리지 않도록 큰 값을 쓴다
  const riskScore = Math.max(
    typeof detail?.riskScore === 'number' ? detail.riskScore : 0,
    typeof data.riskScore === 'number' ? data.riskScore : 0,
  );
  const riskReasonRaw = detail?.riskReason || data.riskReason;
  const riskReasons: string[] = Array.isArray(riskReasonRaw)
    ? riskReasonRaw
    : riskReasonRaw
      ? [String(riskReasonRaw)]
      : [];
  const analysisDone =
    detail?.analysisDone === true ||
    data.analysisDone === true ||
    riskScore > 0 ||
    !!detail?.intent ||
    detail?.meaningScore != null;
  const intent = detail?.intent || data.intent;
  const culturalNote = detail?.culturalNote || data.culturalNote;
  const sourceLang = data.sourceLang;
  const phrase = detail?.phrase || null;

  const pronunciationTarget = sourceLang === 'ko'
    ? '🇻🇳 베트남어 발음을 알려주세요'
    : '🇰🇷 한국어 발음을 알려주세요';

  const intentLabel: Record<string, string> = {
    NEUTRAL: '일반적인 표현',
    COMPLAINT: '불만/불평이 담긴 표현',
    THREAT: '경고성 표현 (주의 필요)',
    AFFECTION: '애정이 담긴 표현',
    REQUEST: '요청/부탁의 표현',
  };
  const usage = intent ? (intentLabel[intent] || null) : null;

  const handlePlayAudio = () => {
    const ttsLang = sourceLang === 'ko' ? 'vi-VN' : 'ko-KR';

    if (audioUrl) {
      void playAudioUrl(audioUrl).then((ok) => {
        if (!ok && word) {
          const played = speakNow(word, ttsLang);
          if (!played) {
            setTtsUnavailable(true);
            setTimeout(() => setTtsUnavailable(false), 2500);
          }
        }
      });
      return;
    }

    if (!word) return;
    const played = speakNow(word, ttsLang);
    if (!played) {
      setTtsUnavailable(true);
      setTimeout(() => setTtsUnavailable(false), 2500);
    }
  };

  const handleSave = async () => {
    if (isUnknownWord || isSaved || isSaving) return;
    setIsSaving(true);
    const ok = await saveWord({
      user_id: userId,
      word,
      meaning_kr: meaning || undefined,
      source_session_id: data.sessionId,
    });
    setIsSaving(false);
    if (ok) setIsSaved(true);
  };

  const handleSaveMeaning = async () => {
    const trimmed = userMeaning.trim();
    if (!isUnknownWord || !trimmed || isMeaningSaving || isMeaningSaved) return;
    setIsMeaningSaving(true);
    const ok = await saveWord({
      user_id: userId,
      word,
      meaning_kr: trimmed,
      source_session_id: data.sessionId,
    });
    setIsMeaningSaving(false);
    if (ok) {
      setIsMeaningSaved(true);
      setWordDetail((prev: any) => ({
        ...(prev || {}),
        word,
        meaning: trimmed,
        source: 'personal',
      }));
    }
  };

  const startRecording = async () => {
    try {
      audioChunks.current = [];
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      // iOS: webm 미지원 → mp4/aac 우선
      const mimeType = pickRecorderMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      mediaRecorder.current = recorder;
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunks.current.push(e.data);
      };
      recorder.onstop = async () => {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        setIsUploading(true);
        try {
          const mType = recorder.mimeType || mimeType || 'audio/webm';
          const blob = new Blob(audioChunks.current, { type: mType });
          if (blob.size <= 1000) {
            alert('녹음이 제대로 저장되지 않았어요. 이 기기에서는 녹음 기능이 원활하지 않을 수 있습니다.');
          }
          if (blob.size > 1000) {
            const url = await uploadVoice(blob, mType, userId || 'anon');
            if (url) {
              setAudioUrl(url);
              const dialect = sourceLang === 'ko' ? 'korean' : 'vietnamese';
              const saveRes = await fetch('/api/phrase', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json; charset=utf-8' },
                body: JSON.stringify({
                  action: 'save-audio',
                  user_id: userId,
                  word: word,
                  dialect,
                  audio_url: url,
                  session_id: data.sessionId || null,
                }),
              }).catch(() => null);
              const saveJson = saveRes ? await saveRes.json().catch(() => null) : null;
              if (typeof saveJson?.payload?.contribution_count === 'number') {
                setContributionCount(saveJson.payload.contribution_count);
              } else {
                setContributionCount((c) => c + 1);
              }
            }
          }
        } finally {
          setIsUploading(false);
          mediaRecorder.current = null;
          audioChunks.current = [];
        }
      };
      recorder.start(100);
      setIsRecording(true);
    } catch (e) {
      console.warn('마이크 실패:', e);
      alert('이 기기에서는 음성 녹음이 지원되지 않아요. 텍스트로 저장해주세요.');
    }
  };

  const stopRecording = () => {
    if (!isRecording) return;
    setIsRecording(false);
    if (mediaRecorder.current?.state === 'recording') {
      mediaRecorder.current.requestData();
      setTimeout(() => mediaRecorder.current?.stop(), 100);
    }
  };

  const riskClass = (score?: number) => {
    if (!score) return styles.riskNone;
    if (score >= 0.7) return styles.riskHigh;
    if (score >= 0.4) return styles.riskMid;
    return styles.riskLow;
  };

  return (
    <div className={`modal-overlay open ${styles.overlay}`} onClick={onClose}>
      <div className={styles.content} onClick={(e) => e.stopPropagation()}>

        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <h2 className={styles.title}>📖 {word}</h2>
          <button
            type="button"
            onClick={handlePlayAudio}
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              fontSize: '20px',
              opacity: audioUrl ? 1 : 0.5,
              minWidth: '36px',
              minHeight: '36px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              marginTop: '5px',
            }}
            title={audioUrl ? '원어민 발음' : '기계음 발음 (TTS)'}
          >
            🔊
          </button>
        </div>
        <p className={styles.subtitle}>단어 학습 카드</p>
        {ttsUnavailable && (
          <p className={styles.subtitle} style={{ color: 'var(--color-warn)', marginTop: '-8px' }}>
            🔇 이 기기에 발음 음성팩이 없어요
          </p>
        )}

        <Section title="💡 뜻과 쓰임새">
          <Row label="뜻" value={meaning || (isUnknownWord ? '아직 사전에 등록된 단어가 없습니다' : '아직 데이터가 없습니다')} />
          {isUnknownWord && (
            <div style={{ marginTop: '8px' }}>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'stretch' }}>
                <input
                  type="text"
                  value={userMeaning}
                  onChange={(e) => setUserMeaning(e.target.value)}
                  placeholder="이 단어의 뜻을 입력하세요"
                  aria-label="단어 뜻"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    boxSizing: 'border-box',
                    padding: '10px 12px',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--color-surface)',
                    color: 'var(--color-text-primary)',
                    fontSize: 'var(--font-sm)',
                  }}
                />
                <button
                  type="button"
                  onClick={handleSaveMeaning}
                  disabled={!userMeaning.trim() || isMeaningSaving || isMeaningSaved}
                  className={styles.saveBtn}
                  style={{ flex: '0 0 auto', width: 'auto', minWidth: '72px', padding: '10px 14px' }}
                >
                  {isMeaningSaving ? '저장 중...' : isMeaningSaved ? '✅ 저장됨' : '뜻 저장'}
                </button>
              </div>
              <p className={styles.wordLoadingText} style={{ margin: '6px 0 0' }}>
                입력한 뜻은 내 단어장에 저장됩니다.
              </p>
            </div>
          )}
          {usage && <Row label="쓰임새" value={usage} />}
          {phrase?.contextType && (
            <Row
              label="맥락"
              value={
                (contextTypeLabel[phrase.contextType] || phrase.contextType) +
                (phrase.frequency > 1 ? ` · ${phrase.frequency}회` : '')
              }
            />
          )}
          {detail?.meaningScore != null && (
            <div style={{ marginTop: '8px', fontSize: '12px', color: 'var(--text-sub)' }}>
              {detail.meaningScore >= 0.8
                ? '🟢 의미 전달 우수'
                : detail.meaningScore >= 0.6
                  ? '🟡 약간의 뉘앙스 손실'
                  : '🔴 문화적 표현으로 완전한 번역 어려움'}
              {detail.meaningScore < 0.8 && detail.meaningReason && (
                <p style={{ marginTop: '4px', opacity: 0.8 }}>{detail.meaningReason}</p>
              )}
            </div>
          )}
        </Section>

        <Section title="⚠ 위험 분석">
          <div className={styles.riskRow}>
            <div className={styles.riskTrack}>
              <div
                className={`${styles.riskBar} ${riskClass(riskScore)}`}
                style={{ width: `${Math.round(riskScore * 100)}%` }}
              />
            </div>
            <span className={`${styles.riskValue} ${riskClass(riskScore)}`}>
              {analysisPending && !analysisDone
                ? '분석 중'
                : `${Math.round(riskScore * 100)}%`}
            </span>
          </div>
          {analysisPending && !analysisDone && (
            <p style={{ marginTop: '8px', fontSize: '12px', color: 'var(--text-sub)' }}>
              위험도를 분석 중이에요…
            </p>
          )}
          {!analysisPending && !analysisDone && (
            <p style={{ marginTop: '8px', fontSize: '12px', color: 'var(--text-sub)' }}>
              분석 없음 — 아직 위험 신호가 확인되지 않았어요
            </p>
          )}
          {riskReasons.length > 0 && (
            <ul style={{ marginTop: '8px', fontSize: '12px', color: 'var(--text-sub)', paddingLeft: '16px' }}>
              {riskReasons.map((r: string, i: number) => (
                <li key={i}>✓ {r}</li>
              ))}
            </ul>
          )}
        </Section>

        {culturalNote && (
          <Section title="🔍 문화 메모">
            <p className={styles.culturalNote}>{culturalNote}</p>
          </Section>
        )}

        {emotion && (
          <Section title="🎭 감정">
            <span className={styles.emotionTag}>{emotion}</span>
          </Section>
        )}

        <Section title="🎤 친구에게 발음을 알려주세요">
          <p className={styles.culturalNote} style={{ marginBottom: '8px' }}>
            {pronunciationTarget}
          </p>
          {contributionCount > 0 && (
            <p className={styles.wordLoadingText} style={{ margin: '0 0 8px', textAlign: 'left' }}>
              이 표현 발음 기여 {contributionCount}건
              {audioUrl ? ' · 원어민 녹음 있음' : ''}
            </p>
          )}
          {audioUrl ? (
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <button
                type="button"
                onClick={handlePlayAudio}
                className={styles.saveBtn}
                style={{ flex: 1 }}
              >
                🔊 발음 듣기
              </button>
              <button
                type="button"
                onClick={() => {
                  setAudioUrl(null);
                }}
                className={styles.closeBtn}
                style={{ flex: 1, marginTop: 0 }}
              >
                다시 녹음
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (isRecording) stopRecording();
                else void startRecording();
              }}
              style={{ width: '100%', userSelect: 'none', WebkitUserSelect: 'none' }}
              disabled={isUploading}
              className={`${styles.saveBtn} ${isRecording ? styles.recordingBtn : ''}`}
            >
              {isUploading
                ? '⏳ 저장 중...'
                : isRecording
                  ? '🔴 녹음 중... (다시 눌러 종료)'
                  : '🎤 눌러서 녹음 시작'}
            </button>
          )}
        </Section>

        <div className={styles.btnRow}>
          {!isUnknownWord && (
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaved || isSaving}
              className={`${styles.saveBtn} ${isSaved ? styles.savedBtn : ''}`}
            >
              {isSaving ? '저장 중...' : isSaved ? '✅ 저장됨' : '🔖 단어장에 저장'}
            </button>
          )}
          <button type="button" onClick={onClose} className={styles.closeBtn}>
            확인
          </button>
        </div>

      </div>
    </div>
  );
}

function detailWord(data: NonNullable<WordModalProps['data']>, localDetail: any) {
  return localDetail?.word || data.wordDetail?.word || data.sentence;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className={styles.section}>
      <h4 className={styles.sectionTitle}>{title}</h4>
      {children}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.row}>
      <span className={styles.rowLabel}>{label}</span>
      <span className={styles.rowValue}>{value}</span>
    </div>
  );
}

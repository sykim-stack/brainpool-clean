'use client';

import { useEffect, useState, useRef } from 'react';
import styles from './ChatBubble.module.css';
import { tokenizeForLearning, type LearningToken } from '@/lib/language/tokenize';
import { playAudioUrl, speakNow } from '@/lib/tts';

interface ChatBubbleProps {
  original: string;
  translated: string;
  sourceLang?: string;
  targetLang?: string;
  emotion?: string;
  riskScore?: number;
  timestamp: string;
  deviceId: string;
  messageId: string;
  nickname?: string;
  isMine?: boolean;
  isFirstLang: boolean;
  onClick?: () => void;
  audioUrl?: string;
  onWordClick?: (word: string, anchor: { x: number; y: number }) => void;
}

export default function ChatBubble({
  original,
  translated,
  sourceLang,
  targetLang,
  emotion,
  riskScore,
  timestamp,
  deviceId,
  nickname,
  isMine,
  isFirstLang,
  onClick,
  onWordClick,
  audioUrl,
}: ChatBubbleProps) {
  const [copied, setCopied] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [showWordBreakdown, setShowWordBreakdown] = useState(false);
  const [editedText, setEditedText] = useState(translated);
  const [displayTranslated, setDisplayTranslated] = useState(translated);
  const inputRef = useRef<HTMLInputElement>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggered = useRef(false);

  useEffect(() => {
    if (displayTranslated && displayTranslated !== original) {
      navigator.clipboard.writeText(displayTranslated)
        .then(() => {
          setCopied(true);
          const t = setTimeout(() => setCopied(false), 1500);
          return () => clearTimeout(t);
        })
        .catch(() => {});
    }
  }, [translated, original]);

  useEffect(() => {
    setDisplayTranslated(translated);
    setEditedText(translated);
  }, [translated]);

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  const handleSaveEdit = async () => {
    const finalText = editedText.trim();
    const before = (displayTranslated || translated || '').trim();
    if (!finalText || finalText === before) {
      setIsEditing(false);
      return;
    }
    // T3: translation_revised — not re-translate; record surface before/after
    await fetch('/api/brainpool', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        action: 'translation_revised',
        device_id: deviceId,
        original,
        surface_before: before,
        surface_after: finalText,
        sourceLang,
        targetLang,
      }),
    }).catch((e) => console.error('번역 수정 저장 실패:', e));
    setDisplayTranslated(finalText);
    setIsEditing(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { setEditedText(displayTranslated); setIsEditing(false); }
    if (e.key === 'Enter') handleSaveEdit();
  };

  const handleWordClick = (e: React.MouseEvent, word: string) => {
    e.stopPropagation();
    if (longPressTimer.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    onWordClick?.(word, { x: rect.left + rect.width / 2, y: rect.bottom });
  };

  const startLongPress = () => {
    longPressTriggered.current = false;
    longPressTimer.current = setTimeout(() => {
      longPressTriggered.current = true;
      setIsEditing(true);
      setEditedText(displayTranslated);
    }, 500);
  };

  const endLongPress = () => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  const handleBubbleClick = () => {
    if (longPressTriggered.current) {
      longPressTriggered.current = false;
      return;
    }
    onClick?.();
  };

  const ttsLang = targetLang === 'ko' ? 'ko-KR' : 'vi-VN';

  const handleSpeak = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (audioUrl) {
      try {
        const ok = await playAudioUrl(audioUrl);
        if (!ok) speakNow(displayTranslated, ttsLang);
      } catch {
        speakNow(displayTranslated, ttsLang);
      }
      return;
    }
    speakNow(displayTranslated, ttsLang);
  };

  const isTokenizable =
    targetLang === 'ko' || targetLang === 'vi' || !targetLang;

  const tokens: LearningToken[] = isTokenizable
    ? tokenizeForLearning(displayTranslated, targetLang === 'ko' ? 'ko' : 'vi')
    : [];
  const learningTokens = tokens.filter((token) => token.clickable);

  const wrapperClass = isFirstLang ? styles.wrapperMine : styles.wrapperOther;

  return (
    <div
      className={wrapperClass}
      onClick={handleBubbleClick}
      onTouchStart={startLongPress}
      onTouchEnd={endLongPress}
      onMouseDown={startLongPress}
      onMouseUp={endLongPress}
      onMouseLeave={endLongPress}
    >
      <div className={styles.bubble}>
        <div className={styles.meta}>
          {nickname && (
            <span className={styles.nickname}>
              {isMine ? '👤' : '💬'} {nickname}
            </span>
          )}
          <span className={styles.langLabel}>
            {(sourceLang || '?').toUpperCase()} → {(targetLang || '?').toUpperCase()}
          </span>
          {copied && <span className={styles.copied}>copied</span>}
        </div>

        {isEditing ? (
          <input
            ref={inputRef}
            type="text"
            value={editedText}
            onChange={(e) => setEditedText(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={handleSaveEdit}
            className={`bubble-translated ${styles.editInput}`}
          />
        ) : (
          <div className={`bubble-translated ${styles.translated}`}>
            {isTokenizable && tokens.length > 0 ? (
              tokens.map((token, i) =>
                token.clickable ? (
                  <span
                    key={i}
                    className={styles.word}
                    onClick={(e) => handleWordClick(e, token.text)}
                  >
                    {token.text}
                  </span>
                ) : (
                  <span key={i} className={styles.nonLearningToken}>{token.text}</span>
                )
              )
            ) : (
              displayTranslated
            )}
          </div>
        )}

        {isTokenizable && learningTokens.length > 0 && !isEditing && (
          <div className={styles.wordBreakdown}>
            <button
              type="button"
              className={styles.wordBreakdownToggle}
              onClick={(e) => {
                e.stopPropagation();
                setShowWordBreakdown((v) => !v);
              }}
            >
              {showWordBreakdown ? '학습 단어 접기' : '학습 단어 보기'} ▾
            </button>
            {showWordBreakdown && (
              <div className={styles.wordBreakdownList}>
                {learningTokens.map((token, i) => (
                  <button
                    key={i}
                    type="button"
                    className={styles.wordBreakdownWord}
                    onClick={(e) => handleWordClick(e, token.text)}
                  >
                    {token.text}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className={`bubble-original ${styles.original}`}>{original}</div>

        <div className={styles.metaRow}>
          <span>{emotion || 'neutral'}</span>
          <button type="button" onClick={handleSpeak} aria-label="speak" style={{ background: 'none', border: 'none', cursor: 'pointer' }}>
            🔊
          </button>
          <span>{timestamp ? new Date(timestamp).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) : ''}</span>
          {typeof riskScore === 'number' && riskScore > 0 && (
            <span title="risk">⚠ {riskScore}</span>
          )}
        </div>
      </div>
    </div>
  );
}

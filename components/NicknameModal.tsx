'use client';

import { useEffect, useRef, useState } from 'react';
import styles from './NicknameModal.module.css';

interface NicknameModalProps {
  // required: 방 생성/입장 전 닉네임이 없을 때 (취소 없음, 옛 바닐라 동작)
  // change: RoomBar ✎ 버튼으로 닉네임 변경 (취소 가능)
  mode: 'required' | 'change';
  initialValue?: string;
  onConfirm: (name: string) => void;
  onCancel?: () => void;
}

export default function NicknameModal({
  mode,
  initialValue = '',
  onConfirm,
  onCancel,
}: NicknameModalProps) {
  const [value, setValue] = useState(initialValue);
  const [invalid, setInvalid] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    if (mode === 'change') inputRef.current?.select();
  }, [mode]);

  const confirm = () => {
    const name = value.trim().slice(0, 20);
    if (!name) {
      setInvalid(true);
      inputRef.current?.focus();
      return;
    }
    onConfirm(name);
  };

  return (
    <div className={styles.overlay}>
      <div className={styles.modal} role="dialog" aria-modal="true" aria-label="닉네임">
        <div className={styles.label}>NICKNAME</div>
        <div className={styles.title}>
          {mode === 'change' ? '닉네임 변경' : '채팅에서 사용할 이름'}
        </div>
        {mode === 'change' && (
          <div className={styles.current}>현재: {initialValue || '없음'}</div>
        )}
        <input
          ref={inputRef}
          type="text"
          maxLength={20}
          placeholder={mode === 'change' ? '새 닉네임' : '닉네임 입력'}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setInvalid(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') confirm();
            if (e.key === 'Escape') onCancel?.();
          }}
          className={`${styles.input} ${invalid ? styles.inputInvalid : ''}`}
        />
        <button type="button" className={styles.confirmBtn} onClick={confirm}>
          {mode === 'change' ? '변경' : '입장'}
        </button>
        {onCancel && (
          <button type="button" className={styles.cancelBtn} onClick={onCancel}>
            취소
          </button>
        )}
      </div>
    </div>
  );
}

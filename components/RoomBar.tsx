'use client';

import styles from './RoomBar.module.css';

interface RoomBarProps {
  roomId?: string;
  roomCode: string;
  nickname?: string;
  onNicknameClick?: () => void;
  onExit: () => void;
  onShare?: () => void;
}

export default function RoomBar({
  roomCode,
  nickname,
  onNicknameClick,
  onExit,
  onShare,
}: RoomBarProps) {
  const handleCodeClick = () => {
    if (onShare) {
      onShare();
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(roomCode).catch(() => {});
    }
  };

  return (
    <div className="room-bar">
      <div className={styles.left}>
        <button className="room-code" onClick={handleCodeClick} title="공유 / 복사">
          ● {roomCode}
        </button>
        {onNicknameClick && (
          <button
            type="button"
            className={styles.nicknameBtn}
            onClick={onNicknameClick}
            title="닉네임 변경"
          >
            ✎ {nickname || '익명'}
          </button>
        )}
      </div>
      <button className="icon-btn" onClick={onExit} title="나가기">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
          <polyline points="16 17 21 12 16 7" />
          <line x1="21" y1="12" x2="9" y2="12" />
        </svg>
      </button>
    </div>
  );
}

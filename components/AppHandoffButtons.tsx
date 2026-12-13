'use client';

// CoreRing → CoreNull/HajunAI handoff 발급 버튼 (brainpool-corenull PR #40 패턴 복제).
// CoreRing에는 로그인 UI가 없어, handoff 수신 시 생기는 corehub_session 쿠키가
// 있을 때만 발급할 수 있다. 쿠키가 httpOnly라 서버 확인 경로(GET)로 존재 여부를
// 확인하고, 없을 때는 버튼을 표시하지 않아 번역 UI를 방해하지 않는다.
// 자기 서버 프록시(/api/auth/handoffs/<target>)가 쿠키로 CoreHub에서 ticket을
// 발급받고, ticket을 URL hash에 실어 상대 앱 /auth/handoff로 이동한다.
// audience는 서버에서 대상별로 고정된다.

import { useEffect, useState } from 'react';

type Target = 'corenull' | 'hajunai';

const TARGETS: { target: Target; label: string; icon: string; baseUrl: string }[] = [
  {
    target: 'corenull',
    label: 'CoreNull 열기',
    icon: '🌐',
    baseUrl: process.env.NEXT_PUBLIC_CORENULL_URL || 'https://corenull.vercel.app',
  },
  {
    target: 'hajunai',
    label: 'HajunAI 열기',
    icon: '🤖',
    baseUrl: process.env.NEXT_PUBLIC_HAJUNAI_URL || 'https://hajuncore-app.vercel.app',
  },
];

export default function AppHandoffButtons() {
  const [hasSession, setHasSession] = useState(false);
  // HajunAI는 일반 공개 전이라 서버 허용 목록에 있는 소유자에게만 보인다.
  const [hajunaiVisible, setHajunaiVisible] = useState(false);
  const [busy, setBusy] = useState<Target | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/handoffs/corenull', {
      cache: 'no-store',
      credentials: 'include',
      headers: { 'x-owner-key': localStorage.getItem('corenull_owner_key') || '' },
    })
      .then((res) => res.json().catch(() => null))
      .then((result) => {
        if (!cancelled) {
          setHasSession(result?.data?.authenticated === true);
          setHajunaiVisible(result?.data?.hajunaiVisible === true);
        }
      })
      .catch(() => {
        if (!cancelled) setHasSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!hasSession) return null;

  const openApp = async (target: Target, baseUrl: string, label: string) => {
    if (busy) return;
    setBusy(target);
    setError('');
    try {
      const response = await fetch(`/api/auth/handoffs/${target}`, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'include',
        headers: { 'x-owner-key': localStorage.getItem('corenull_owner_key') || '' },
      });
      const result = await response.json().catch(() => null);
      const ticket = result?.data?.ticket;

      if (!response.ok || typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) {
        throw new Error(
          (result?._error === 'auth_required' || result?._error === 'invalid_bearer')
            ? '공유 인증 세션이 만료됐어요. 다른 앱에서 로그인한 뒤 CoreRing으로 한 번 연결해 주세요.'
            : '인증 전달에 실패했어요. 잠시 후 다시 시도해 주세요.',
        );
      }

      const destination = new URL('/auth/handoff', baseUrl);
      if (destination.protocol !== 'https:' && destination.hostname !== 'localhost') {
        throw new Error(`${label} 주소는 HTTPS여야 합니다.`);
      }
      destination.hash = new URLSearchParams({ ticket }).toString();
      window.location.assign(destination.toString());
    } catch (e) {
      setError(e instanceof Error ? e.message : '연결에 실패했어요.');
      setBusy(null);
    }
  };

  return (
    <div style={{ padding: '8px 16px 0' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <span style={{ fontSize: 12, color: 'var(--color-text-muted, #888)', whiteSpace: 'nowrap' }}>
          🔗 다른 앱으로 연결
        </span>
        {TARGETS.filter((t) => t.target !== 'hajunai' || hajunaiVisible).map(({ target, label, icon, baseUrl }) => (
          <button
            key={target}
            type="button"
            disabled={busy !== null}
            onClick={() => openApp(target, baseUrl, label)}
            style={{
              flex: 1,
              padding: '8px 10px',
              borderRadius: 10,
              background: 'var(--color-surface, #F5F0E8)',
              border: '1px solid rgba(92,61,46,0.12)',
              fontSize: 13,
              color: 'inherit',
              cursor: busy ? 'wait' : 'pointer',
            }}
          >
            {icon} {busy === target ? '연결 중…' : label}
          </button>
        ))}
      </div>
      {error && (
        <div style={{ fontSize: 12, color: '#8A4B2A', textAlign: 'center', padding: '8px 0 0' }}>
          {error}
        </div>
      )}
    </div>
  );
}

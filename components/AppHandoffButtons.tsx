'use client';

// CoreRing → CoreNull/HajunAI handoff 발급 버튼 (brainpool-corenull PR #40 패턴 복제).
// CoreNull 버튼은 로그인 여부와 상관없이 항상 표시하고 ticket 연결을 시도한다
// (세션이 있으면 인증 handoff, 없으면 로그인리스 link ticket; 실패하면 일반 링크).
// HajunAI는 기존대로 세션+허용 목록일 때만 보인다. 쿠키가 httpOnly라 서버 확인
// 경로(GET)로 세션·허용 여부를 확인한다.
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
          setHasSession(result?.data?.hasSession === true);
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

  const openApp = async (target: Target, baseUrl: string, label: string) => {
    if (busy) return;
    setBusy(target);
    setError('');
    try {
      const response = await fetch(`/api/auth/handoffs/${target}`, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'include',
        headers: {
          'x-owner-key':
            target === 'corenull'
              ? ensureOwnerKey()
              : localStorage.getItem('corenull_owner_key') || '',
        },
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
      if (target === 'corenull') {
        // ticket 연결이 안 되면 일반 링크로라도 이동한다.
        window.location.assign(baseUrl);
        return;
      }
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
        {TARGETS.filter((t) => t.target !== 'hajunai' || (hasSession && hajunaiVisible)).map(({ target, label, icon, baseUrl }) => (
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

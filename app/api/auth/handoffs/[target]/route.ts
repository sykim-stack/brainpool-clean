// app/api/auth/handoffs/[target]/route.ts
// CoreRing → CoreNull/HajunAI handoff 발급 프록시 (brainpool-corenull PR #40 패턴 복제).
// audience는 클라이언트 입력이 아니라 대상(target)별로 서버에서 고정한다.
// 자격증명: Authorization Bearer 또는 corehub_session 쿠키(handoff 수신 시 발급, httpOnly).
// CoreRing에는 로그인 UI가 없으므로, 공유 세션 쿠키가 있을 때만 발급할 수 있다.

export const dynamic = 'force-dynamic';

// 대상별 audience 서버 고정 — 클라이언트가 audience를 지정할 수 없다.
const TARGET_AUDIENCE: Record<string, string> = {
  corenull: 'corenull',
  hajunai: 'hajunai',
};

function coreHubBaseUrl(): string {
  const raw = process.env.COREHUB_API_URL || 'https://brainpool-corehub.vercel.app';
  // COREHUB_API_URL에 API 경로까지 들어 있어도 베이스 URL로 정규화한다.
  return raw
    .replace(/\/+$/, '')
    .replace(/\/api\/corehub\/facts$/, '')
    .replace(/\/api\/auth\/handoffs$/, '');
}

function tokenFromRequest(request: Request): string {
  const authorization = request.headers.get('authorization') || '';
  const match = authorization.match(/^Bearer\s+(\S+)$/i);
  if (match) return match[1];

  const cookie = (request.headers.get('cookie') || '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('corehub_session='));
  if (!cookie) return '';
  try {
    return decodeURIComponent(cookie.slice('corehub_session='.length));
  } catch {
    return '';
  }
}

// HajunAI는 아직 일반 공개 대상이 아니다. env HAJUNAI_OWNER_KEYS(쉼표 구분
// owner_key 허용 목록)에 있는 소유자에게만 발급을 허용한다. 미설정이면
// 누구에게도 발급하지 않는다(fail-closed).
function hajunaiVisible(request: Request): boolean {
  const ownerKey = (request.headers.get('x-owner-key') || '').trim();
  if (!ownerKey) return false;
  return (process.env.HAJUNAI_OWNER_KEYS || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
    .includes(ownerKey);
}

// 공유 세션 쿠키 존재 여부만 알려준다(httpOnly라 클라이언트가 직접 확인할 수 없음).
// 유효성까지 보장하지 않으며, 만료된 쿠키는 발급(POST) 시 401로 안내된다.
export async function GET(request: Request) {
  return Response.json(
    {
      data: {
        authenticated: tokenFromRequest(request) !== '',
        hajunaiVisible: hajunaiVisible(request),
      },
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ target: string }> },
) {
  const traceId = crypto.randomUUID();
  const { target } = await params;
  const audience = TARGET_AUDIENCE[target];
  if (!audience) {
    return Response.json({ _error: 'unknown_target', traceId }, { status: 400 });
  }

  if (target === 'hajunai' && !hajunaiVisible(request)) {
    return Response.json({ _error: 'target_not_available', traceId }, { status: 403 });
  }

  const token = tokenFromRequest(request);
  if (!token) {
    return Response.json({ _error: 'auth_required', traceId }, { status: 401 });
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${coreHubBaseUrl()}/api/auth/handoffs`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ audience }),
    });
  } catch {
    return Response.json({ _error: 'corehub_unavailable', traceId }, { status: 503 });
  }

  const result = await upstream.json().catch(() => null);
  if (!upstream.ok) {
    const status = upstream.status === 401 || upstream.status === 400 ? upstream.status : 503;
    return Response.json(
      { _error: result?._error || result?.error || 'handoff_issue_failed', traceId },
      { status },
    );
  }

  return Response.json(
    { data: result?.data, traceId },
    { status: 201, headers: { 'Cache-Control': 'no-store' } },
  );
}

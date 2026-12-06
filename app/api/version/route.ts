import { NextResponse } from 'next/server';

// 빌드 버전 식별자 — 클라이언트가 구번들(오래 열린 탭)로 새 API를 조용히
// 실패하는 사고를 막기 위해, 불일치 시에만 새로고침을 안내한다.
// Vercel은 VERCEL_GIT_COMMIT_SHA를 주입한다(로컬은 'dev').

export const dynamic = 'force-dynamic';

export async function GET() {
  const buildId =
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.NEXT_PUBLIC_BUILD_ID ||
    'dev';

  return NextResponse.json(
    { buildId },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
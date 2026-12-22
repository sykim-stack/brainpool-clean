import { NextResponse } from 'next/server';
import { getSupabase } from '@/lib/supabase';
import { claimDeviceRooms, claimOrCreateOwner } from '@/lib/identity/resolveOwnerFromAuthUserId';

export const dynamic = 'force-dynamic';

function coreHubBaseUrl(): string {
  const raw = process.env.COREHUB_API_URL || '';
  return raw
    .replace(/\/+$/, '')
    .replace(/\/api\/corehub\/facts$/, '')
    .replace(/\/api\/auth\/handoffs$/, '');
}
const COREHUB_API_URL = coreHubBaseUrl();

export async function POST(request: Request) {
  const traceId = crypto.randomUUID();

  let body: { ticket?: unknown; owner_key?: unknown; device_id?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ _error: 'invalid_json', traceId }, { status: 400 });
  }

  const ticket = typeof body?.ticket === 'string' ? body.ticket : '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) {
    return NextResponse.json({ _error: 'invalid_ticket', traceId }, { status: 400 });
  }

  if (!COREHUB_API_URL) {
    return NextResponse.json({ _error: 'corehub_url_not_configured', traceId }, { status: 503 });
  }

  let exchangeResponse: Response;
  try {
    exchangeResponse = await fetch(`${COREHUB_API_URL}/api/auth/handoffs/exchange`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ticket, audience: 'corering' }),
    });
  } catch {
    return NextResponse.json({ _error: 'corehub_unavailable', traceId }, { status: 503 });
  }

  const exchange = await exchangeResponse.json().catch(() => null);
  const handoff = exchange?.data;

  if (
    !exchangeResponse.ok ||
    handoff?.audience !== 'corering' ||
    typeof handoff?.auth_user_id !== 'string' ||
    typeof handoff?.session_token !== 'string' ||
    typeof handoff?.expires_at !== 'string'
  ) {
    const status =
      exchangeResponse.status === 401 ? 401 : exchangeResponse.status === 400 ? 400 : 503;
    return NextResponse.json(
      { _error: exchange?._error || 'handoff_exchange_failed', traceId },
      { status },
    );
  }

  const expiry = Date.parse(handoff.expires_at);
  if (!Number.isFinite(expiry) || expiry <= Date.now()) {
    return NextResponse.json({ _error: 'invalid_corehub_session', traceId }, { status: 503 });
  }

  const supabase = getSupabase();
  if (!supabase) {
    return NextResponse.json({ _error: 'owner_mapping_unavailable', traceId }, { status: 503 });
  }

  const resolved = await claimOrCreateOwner(supabase, handoff.auth_user_id, body?.owner_key);
  if (!resolved.ok) {
    const status = 503;
    return NextResponse.json({ _error: resolved.error, traceId }, { status });
  }

  // Device-possession claim: rooms this device created follow the owner.
  const claimedRooms = await claimDeviceRooms(supabase, body?.device_id, resolved.ownerKey);

  const response = NextResponse.json(
    { data: { owner_key: resolved.ownerKey, claimed_rooms: claimedRooms }, traceId },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      },
    },
  );

  const maxAge = Math.floor((expiry - Date.now()) / 1000);
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  response.headers.append(
    'Set-Cookie',
    `corehub_session=${encodeURIComponent(handoff.session_token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`,
  );

  return response;
}

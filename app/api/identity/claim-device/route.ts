// app/api/identity/claim-device/route.ts
// 로그인리스 오너 연결: 이 기기가 만든 방(owner_device_id)을 오너 키 소유로
// 연결한다. device_id 보유 자체가 기기 소유 증명인 기존 claim 정책과 같고,
// 이미 연결된 방은 건너뛰므로 반복 호출해도 안전하다(멱등).

import { getSupabase } from '@/lib/supabase';
import { claimDeviceRooms } from '@/lib/identity/resolveOwnerFromAuthUserId';

export const dynamic = 'force-dynamic';

const OWNER_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const traceId = crypto.randomUUID();

  const ownerKey = (request.headers.get('x-owner-key') || '').trim();
  if (!OWNER_KEY_PATTERN.test(ownerKey)) {
    return Response.json({ _error: 'owner_key_required', traceId }, { status: 401 });
  }

  let body: { device_id?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ _error: 'invalid_json', traceId }, { status: 400 });
  }
  if (typeof body?.device_id !== 'string' || !body.device_id.trim()) {
    return Response.json({ _error: 'invalid_device_id', traceId }, { status: 400 });
  }

  const supabase = getSupabase();
  if (!supabase) {
    return Response.json({ _error: 'owner_mapping_unavailable', traceId }, { status: 503 });
  }

  const claimedRooms = await claimDeviceRooms(supabase, body.device_id, ownerKey);
  return Response.json(
    { data: { claimed_rooms: claimedRooms }, traceId },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

// Resolve existing Platform Owner from Supabase Auth user id.
// Shared table: corenull_owner_identities (ADR-SHARED-OWNER-001).
// Policy: resolve reads existing link only; claimOrCreateOwner applies
// the approved first-login claim policy (2026-12-22).

import type { SupabaseClient } from '@supabase/supabase-js';

export type ResolveOwnerResult =
  | { ok: true; ownerKey: string }
  | { ok: false; error: 'invalid_subject' | 'owner_mapping_unavailable' | 'owner_link_required' };

/**
 * Look up owner_key for an Auth UID. No insert / merge.
 */
export async function resolveOwnerByAuthUserId(
  supabase: SupabaseClient,
  authUserId: string,
): Promise<ResolveOwnerResult> {
  if (typeof authUserId !== 'string' || !authUserId.trim()) {
    return { ok: false, error: 'invalid_subject' };
  }

  try {
    const { data, error } = await supabase
      .from('corenull_owner_identities')
      .select('owner_key')
      .eq('provider', 'supabase')
      .eq('provider_sub', authUserId)
      .maybeSingle();

    if (error) {
      return { ok: false, error: 'owner_mapping_unavailable' };
    }

    if (data?.owner_key && typeof data.owner_key === 'string' && data.owner_key.trim()) {
      return { ok: true, ownerKey: data.owner_key.trim() };
    }

    const { data: alt, error: altError } = await supabase
      .from('corenull_owner_identities')
      .select('owner_key')
      .eq('provider', 'auth')
      .eq('provider_sub', authUserId)
      .maybeSingle();

    if (altError) {
      return { ok: false, error: 'owner_mapping_unavailable' };
    }

    if (alt?.owner_key && typeof alt.owner_key === 'string' && alt.owner_key.trim()) {
      return { ok: true, ownerKey: alt.owner_key.trim() };
    }

    return { ok: false, error: 'owner_link_required' };
  } catch {
    return { ok: false, error: 'owner_mapping_unavailable' };
  }
}

const OWNER_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Approved policy (2026-12-22): verified login + existing owner_key on this
 * device -> auto-link (claim); no existing owner_key -> issue a new owner.
 * Existing mapping always wins; a conflicting device owner_key is ignored,
 * never merged. Unique(provider, provider_sub) guards concurrent claims.
 */
export async function claimOrCreateOwner(
  supabase: SupabaseClient,
  authUserId: string,
  candidateOwnerKey?: unknown,
): Promise<ResolveOwnerResult & { created?: boolean }> {
  const existing = await resolveOwnerByAuthUserId(supabase, authUserId);
  if (existing.ok) return existing;
  if (existing.error !== 'owner_link_required') return existing;

  const candidate =
    typeof candidateOwnerKey === 'string' && OWNER_KEY_PATTERN.test(candidateOwnerKey.trim())
      ? candidateOwnerKey.trim()
      : '';
  const ownerKey = candidate || crypto.randomUUID();

  const { error } = await supabase
    .from('corenull_owner_identities')
    .insert({ provider: 'supabase', provider_sub: authUserId, owner_key: ownerKey });
  if (!error) return { ok: true, ownerKey, created: !candidate };

  // Concurrent claim won the unique constraint: return the stored mapping.
  const retry = await resolveOwnerByAuthUserId(supabase, authUserId);
  if (retry.ok) return retry;
  return { ok: false, error: 'owner_mapping_unavailable' };
}

/**
 * Claim rooms this device created (owner_device_id) for the verified owner:
 * add an owner participant row keyed by owner_key so the rooms follow the
 * person to a new device after login link. Original device ownership rows
 * are left untouched. Best-effort: failures do not block the handoff.
 */
export async function claimDeviceRooms(
  supabase: SupabaseClient,
  deviceId: unknown,
  ownerKey: string,
): Promise<number> {
  if (typeof deviceId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(deviceId.trim())) return 0;
  if (!ownerKey) return 0;
  try {
    const { data: rooms, error } = await supabase
      .from('chat_rooms')
      .select('id')
      .eq('owner_device_id', deviceId.trim())
      .limit(200);
    if (error || !rooms?.length) return 0;
    let claimed = 0;
    for (const room of rooms as Array<{ id: string }>) {
      const { data: existing } = await supabase
        .from('chat_participants')
        .select('id')
        .eq('room_id', room.id)
        .eq('user_id', ownerKey)
        .limit(1)
        .maybeSingle();
      if (existing) continue;
      const { error: insertError } = await supabase.from('chat_participants').insert({
        room_id: room.id,
        user_id: ownerKey,
        nickname: 'owner',
        role: 'owner',
        device_id: null,
      });
      if (!insertError) claimed += 1;
    }
    return claimed;
  } catch {
    return 0;
  }
}

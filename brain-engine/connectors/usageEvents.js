// brain-engine/connectors/usageEvents.js
// T0: append-only usage event recorder (fail-soft, no throw)
// Spec: SPEC-T0-USAGE-EVENT-STORE-2026-12

import { getStorage } from './storage.js';

const ALLOWED_TYPES = new Set([
  'translation_revised',
  'vocabulary_saved',
  'vocabulary_meaning_updated',
]);

/**
 * @typedef {'translation_revised'|'vocabulary_saved'|'vocabulary_meaning_updated'} UsageEventType
 *
 * @typedef {Object} RecordUsageEventInput
 * @property {UsageEventType} event_type
 * @property {string} actor_ref  user:{id} | device:{id}
 * @property {string|null} [surface]
 * @property {string|null} [language]
 * @property {string|null} [experience_id]
 * @property {string|null} [source_ref]
 * @property {Record<string, unknown>} [payload]
 * @property {string} [occurred_at] ISO string
 *
 * @typedef {{ ok: true, id: string } | { ok: false, reason: string }} RecordUsageEventResult
 */

/**
 * Record one usage event. Never throws. Does not block callers on failure.
 * @param {RecordUsageEventInput} input
 * @returns {Promise<RecordUsageEventResult>}
 */
export async function recordUsageEvent(input) {
  try {
    if (!input || typeof input !== 'object') {
      return { ok: false, reason: 'INVALID_INPUT' };
    }

    const event_type = input.event_type;
    if (!ALLOWED_TYPES.has(event_type)) {
      return { ok: false, reason: 'INVALID_TYPE' };
    }

    const actor_ref = typeof input.actor_ref === 'string' ? input.actor_ref.trim() : '';
    if (!actor_ref) {
      return { ok: false, reason: 'MISSING_ACTOR' };
    }

    const client = await getStorage();
    if (!client) {
      console.warn('[usageEvents] no storage client — skip');
      return { ok: false, reason: 'NO_STORAGE' };
    }

    const row = {
      event_type,
      actor_ref,
      surface: input.surface != null && String(input.surface).trim() !== ''
        ? String(input.surface)
        : null,
      language: input.language != null && String(input.language).trim() !== ''
        ? String(input.language)
        : null,
      experience_id: input.experience_id || null,
      source_ref: input.source_ref != null && String(input.source_ref).trim() !== ''
        ? String(input.source_ref)
        : null,
      payload: input.payload && typeof input.payload === 'object' ? input.payload : {},
    };

    if (input.occurred_at) {
      row.occurred_at = input.occurred_at;
    }

    const { data, error } = await client
      .from('usage_events')
      .insert([row])
      .select('id')
      .single();

    if (error) {
      console.warn('[usageEvents] insert failed:', error.message);
      return { ok: false, reason: error.message || 'INSERT_FAILED' };
    }

    return { ok: true, id: data?.id };
  } catch (err) {
    console.warn('[usageEvents] exception:', err?.message || err);
    return { ok: false, reason: 'EXCEPTION' };
  }
}

export { ALLOWED_TYPES };

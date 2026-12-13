import type { NextRequest } from 'next/server';
import { route } from '@/brain-engine/hajun/router.js';
import { createCtx } from '@/brain-engine/contracts/ctx.js';
import { postFactToCoreHub } from '@/lib/corehub';
import { getPrincipal } from '@/lib/security/principal';

export async function POST(request: NextRequest) {
  const traceId = crypto.randomUUID();
  let body: {
    action?: string;
    text?: string;
    sourceText?: string;
    author?: string;
    device_id?: string;
    targetLang?: string;
    context_category?: string;
    payload?: { text?: string };
    original?: string;
    surface_before?: string;
    surface_after?: string;
    sourceLang?: string;
    experience_id?: string;
    log_id?: string;
    message_id?: string;
  };

  try {
    const raw = await request.text();
    body = JSON.parse(raw);
  } catch {
    return new Response(
      JSON.stringify({ payload: null, _error: 'PARSE_FAIL', traceId }),
      { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  }

  const action = body.action || 'translate';

  // ── action: translation_revised (T3) ───────────────────────
  // Contract: keep source_text; record surface_before/after; do NOT re-translate
  if (action === 'translation_revised') {
    const device_id =
      body.device_id ||
      request.headers.get('x-device-id') ||
      `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    const source_text = String(
      body.original || (body as any).source_text || body.sourceText || ''
    ).trim();
    const surface_before = String(
      body.surface_before || (body as any).translated_before || ''
    ).trim();
    const surface_after = String(
      body.surface_after || (body as any).translated || (body as any).translated_after || ''
    ).trim();

    if (!source_text || !surface_before || !surface_after) {
      return new Response(
        JSON.stringify({
          payload: null,
          _error: 'source_text, surface_before, surface_after required',
          traceId,
        }),
        { status: 400, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
      );
    }

    if (surface_before === surface_after) {
      return new Response(
        JSON.stringify({ payload: { recorded: false, reason: 'unchanged' }, _error: null, traceId }),
        { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
      );
    }

    try {
      const { recordUsageEvent } = await import('@/brain-engine/connectors/usageEvents.js');
      const result = await recordUsageEvent({
        event_type: 'translation_revised',
        actor_ref: `device:${device_id}`,
        surface: surface_after,
        language: body.targetLang || null,
        experience_id: body.experience_id || body.log_id || null,
        source_ref: body.message_id ? `message:${body.message_id}` : null,
        payload: {
          source_text,
          surface_before,
          surface_after,
          sourceLang: body.sourceLang || null,
          targetLang: body.targetLang || null,
        },
      });
      return new Response(
        JSON.stringify({
          payload: { recorded: !!result?.ok, event_id: result?.ok ? (result as any).id : null },
          _error: null,
          traceId,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
      );
    } catch (e: any) {
      console.warn('[brainpool] translation_revised event failed:', e?.message || e);
      return new Response(
        JSON.stringify({ payload: { recorded: false }, _error: null, traceId }),
        { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
      );
    }
  }

  // ── action: learn ──────────────────────────────────────────
  if (action === 'learn') {
    const device_id =
      body.device_id ||
      request.headers.get('x-device-id') ||
      `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    const text = body.text || body.sourceText || '';
    if (!text) {
      return new Response(
        JSON.stringify({ payload: null, _error: 'text required', traceId }),
        { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
      );
    }

    const ctx = {
      device_id,
      payload: {
        sourceText: text,
        targetLang: body.targetLang || 'vi',
        context_category: (body as any).context_category || 'daily',
      },
      traceId,
      _error: null,
    };

    const resultCtx = await route('translate', ctx);

    if (resultCtx._error) {
      return new Response(
        JSON.stringify({ payload: null, _error: resultCtx._error, traceId }),
        { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
      );
    }

    return new Response(
      JSON.stringify({
        payload: {
          translated: resultCtx.payload.translated || resultCtx.payload.translatedText,
          asset_id: resultCtx.payload.asset_id || null,
          fromCache: resultCtx.payload.fromCache || false,
          device_id,
        },
        _error: null,
        traceId,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  }

  // ── action: translate (기본) ───────────────────────────────
  const text = body.text || body.payload?.text || '';
  if (!text) {
    return new Response(
      JSON.stringify({ payload: null, _error: 'text required', traceId }),
      { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  }

  try {
    let ctx = createCtx({ text, author: body.author || 'anonymous' }, traceId);
    ctx = await route('translate', ctx);

    if (ctx._error) {
      return new Response(
        JSON.stringify({ payload: null, _error: ctx._error, traceId }),
        { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
      );
    }

    const p = ctx.payload;
    const sourceLang = p.sourceLang || null;
    const targetLang = sourceLang === 'ko' ? 'vi' : 'ko';

    const deviceId =
      body.device_id ||
      request.headers.get('x-device-id') ||
      `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    // owner: 사람 단위 Platform Identity (SHARED-OWNER-001).
    // 채팅 경로와 같은 방식으로 x-owner-key 헤더에서 해석한다.
    // ownerKey가 없으면 deviceId로 폴백하지 않는다 — 같은 사람 Fact가
    // owner/device로 갈리는 것을 막기 위함. 빈 owner_key는
    // lib/corehub.ts 규칙대로 Fact 전송이 스킵되고 번역은 그대로 동작한다.
    const principalResult = getPrincipal(request);
    const ownerKey = principalResult.principal?.ownerKey || '';
    Promise.resolve().then(async () => {
      await postFactToCoreHub({
        source: 'CoreRing',
        fact_type: 'language.translated',
        owner_key: ownerKey,
        payload: {
          source_text: p.text,
          standard_vi: p.translatedText || p.text,
          direction: sourceLang === 'ko' ? 'KO_VI' : 'VI_KO',
          trace_id: traceId,
          device_id: deviceId,
        },
      });
    });

    const responsePayload = {
      id: crypto.randomUUID(),
      type: 'post',
      author: p.author || 'anonymous',
      createdAt: Date.now(),
      original: p.text,
      translated: p.translatedText || p.text,
      sourceLang,
      targetLang,
      translationSource: p.translationSource || 'unknown',
      emotionScore: null,
      emotion: null,
      riskScore: 0,
      intent: null,
      meaningScore: null,
      detectedDialect: 'unknown',
      isSouthern: false,
      culturalNote: null,
    };

    Promise.resolve().then(async () => {
      try {
        let analysisCtx = { ...ctx };
        analysisCtx = await route('emotion', analysisCtx);
        if (!analysisCtx._error) {
          analysisCtx = await route('dialect', analysisCtx);
        }

        const ap = analysisCtx.payload;
        const logId = ctx.payload?.logId;

        console.log(
          `[brainpool] 분석 완료 traceId=${traceId}`,
          `emotion=${ap?.emotion} risk=${ap?.riskScore}`,
          `dialect=${ap?.detectedDialect} logId=${logId}`
        );

        try {
          const { saveVocabulary, savePhrase } = await import('@/brain-engine/connectors/storage.js');
          await saveVocabulary({ payload: { keywords: ap?.keywords, sourceLang, source: 'translator' } });
          if (ap?.contextType || p.translatedText) {
            await savePhrase({
              payload: {
                text: p.text,
                translatedText: p.translatedText || p.text,
                sourceLang,
                contextType: ap?.contextType,
                source: 'translator',
                logId,
              },
            });
          }
        } catch (e: any) {
          console.warn('[brainpool] Language Knowledge 저장 실패 (무시):', e.message);
        }

        if (logId) {
          const { getStorage } = await import('@/brain-engine/connectors/storage.js');
          const db = await getStorage();
          if (db) {
            const { error } = await db.from('tb_trans_logs').update({
              emotion:          ap?.emotion || 'neutral',
              emotion_score:    ap?.emotionScore ?? 0.5,
              risk_score:       ap?.riskScore ?? 0,
              conflict_count:   ap?.conflictCount ?? 0,
              intent:           ap?.intent || null,
              intent_conf:      ap?.intentConf || null,
              meaning_score:    ap?.meaningScore ?? null,
              meaning_reason:   ap?.meaningReason ?? null,
              risk_reason:      ap?.riskReason ?? null,
              detected_dialect: ap?.detectedDialect || 'unknown',
              final_dialect:    ap?.finalDialect || null,
              is_southern:      ap?.isSouthern ?? false,
              cultural_notes:   ap?.culturalNote ? { warning: ap.culturalNote } : null,
              is_cultural_adjusted: !!ap?.culturalNote,
            }).eq('id', logId);
            if (error) console.warn('[brainpool] 분석값 UPDATE 실패:', error.message);
            else console.log(`[brainpool] 분석값 저장 완료 logId=${logId}`);
          }
        }
      } catch (e: any) {
        console.warn('[brainpool] 백그라운드 분석 실패 (번역엔 영향 없음):', e.message);
      }
    });

    return new Response(
      JSON.stringify({ payload: responsePayload, _error: null, traceId }),
      { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  } catch (e: any) {
    return new Response(
      JSON.stringify({ payload: null, _error: e.message, traceId }),
      { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  }
}

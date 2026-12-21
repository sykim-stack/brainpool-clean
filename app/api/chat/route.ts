import { NextRequest, NextResponse } from 'next/server';
import { postFactToCoreHub } from '@/lib/corehub';
import {
  getPrincipal,
  principalOwnsIdentifier,
  resolveOwnerKey,
} from '@/lib/security/principal';
import { assertRoomMember } from '@/lib/security/room-access';

function normalizeNickname(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.trim().slice(0, 20) || null;
}

export async function POST(request: NextRequest) {
  const traceId = crypto.randomUUID();
  try {
    const body = JSON.parse(await request.text());
    const { action } = body;

    console.log(`[chat] action=${action} traceId=${traceId}`);

    if (!action) {
      return NextResponse.json({ payload: null, _error: 'action required', traceId }, { status: 400 });
    }

    // ── send ──
    if (action === 'send') {
      const { roomId, userId, original, analyze = true } = body;
      const nickname = normalizeNickname(body.nickname);
      if (!roomId || !userId || !original) {
        return NextResponse.json({ payload: null, _error: 'roomId, userId, original required', traceId }, { status: 400 });
      }

      const principalResult = getPrincipal(request);
      if (!principalResult.principal) {
        return NextResponse.json({ payload: null, _error: principalResult.error, traceId }, { status: 401 });
      }
      if (!principalOwnsIdentifier(principalResult.principal, userId)) {
        return NextResponse.json({ payload: null, _error: 'PRINCIPAL_MISMATCH', traceId }, { status: 403 });
      }
      const roomAccess = await assertRoomMember(roomId, principalResult.principal, 'write');
      if (!roomAccess.allowed) {
        const status = roomAccess.code === 'ROOM_NOT_FOUND' ? 404 : 403;
        return NextResponse.json({ payload: null, _error: roomAccess.code, traceId }, { status });
      }

      // device: DB·멤버십·기존 로직용 (기존과 동일)
      const effectiveDeviceId =
        principalResult.principal.deviceId ||
        principalResult.principal.userId ||
        userId;

      // owner: 사람 단위 Platform Identity (CoreHub Fact 등)
      const effectiveOwnerKey = resolveOwnerKey(principalResult.principal);

      // ── Step 1: 번역만 먼저 (동기) ──────────────────────────
      let translationMeta: any = {
        translations: {}, detectedLanguage: null, emotion: null, cultureHints: [],
        translatedText: null, targetLang: null,
        riskScore: 0, intent: null, meaningScore: null,
        detectedDialect: 'unknown', isSouthern: false, culturalNote: null,
      };

      if (analyze) {
        try {
          const { route: engineRoute } = await import('@/brain-engine/hajun/router.js');
          const { createCtx } = await import('@/brain-engine/contracts/ctx.js');
          let ctx = createCtx({ text: original, author: effectiveDeviceId }, traceId);
          ctx = await engineRoute('translate', ctx);  // DeepL만 기다림

          const p = ctx.payload;
          const sourceLang = p.sourceLang || null;
          const targetLang = sourceLang === 'ko' ? 'vi' : 'ko';
          const translated = p.translatedText || null;

          translationMeta = {
            translations: translated ? { [targetLang]: translated } : {},
            detectedLanguage: sourceLang,
            emotion: null,
            cultureHints: [],
            translatedText: translated,
            targetLang,
            riskScore: 0,
            intent: null,
            meaningScore: null,
            detectedDialect: 'unknown',
            isSouthern: false,
            culturalNote: null,
            tbTransLogId: null, // ADR-002: tb_trans_logs 참조 ID
          };

          // ── Step 1.5: tb_trans_logs에 번역 결과 선제 저장 ────
          try {
            const { getStorage } = await import('@/brain-engine/connectors/storage.js');
            const db = await getStorage();
            if (db && translated) {
              const direction = sourceLang === 'ko' ? 'KO_VI' : 'VI_KO';
              const { data: logData } = await db
                .from('tb_trans_logs')
                .insert({
                  source_text: original,
                  standard_vi: translated,
                  direction,
                  trace_id: traceId,
                })
                .select('id')
                .single();
              if (logData?.id) {
                translationMeta.tbTransLogId = logData.id;
              }
            }
          } catch (e: any) {
            console.warn('[chat/send] tb_trans_logs 선제 저장 실패:', e.message);
          }

          // ── Step 2: Gemini 분석 + 푸시 알림 (백그라운드) ────
          Promise.resolve().then(async () => {
            try {
              let analysisCtx = { ...ctx };
              analysisCtx = await engineRoute('emotion', analysisCtx);
              if (!analysisCtx._error) analysisCtx = await engineRoute('dialect', analysisCtx);

              const ap = analysisCtx.payload;
              console.log(`[chat/send] 분석 완료 traceId=${traceId} emotion=${ap?.emotion} risk=${ap?.riskScore}`);

              try {
                const { saveVocabulary, savePhrase } = await import('@/brain-engine/connectors/storage.js');
                await saveVocabulary({ payload: { keywords: ap?.keywords, sourceLang, source: 'chat' } });
                if (ap?.contextType || translated) {
                  await savePhrase({
                    payload: {
                      text: original,
                      translatedText: translated,
                      sourceLang,
                      contextType: ap?.contextType,
                      source: 'chat',
                      logId: translationMeta.tbTransLogId,
                    },
                  });
                }
              } catch (e: any) {
                console.warn('[chat/send] Language Knowledge 저장 실패 (무시):', e.message);
              }

              const { getStorage } = await import('@/brain-engine/connectors/storage.js');
              const db = await getStorage();
              if (db) {
                const sourceLangForLog = ctx.payload?.sourceLang || null;
                const direction = sourceLangForLog === 'ko' ? 'KO_VI' : 'VI_KO';
                const updatePayload = {
                  emotion:          ap?.emotion || 'neutral',
                  emotion_score:    ap?.emotionScore ?? 0.5,
                  risk_score:       ap?.riskScore ?? 0,
                  conflict_count:   ap?.conflictCount ?? 0,
                  intent:           ap?.intent || null,
                  meaning_score:    ap?.meaningScore ?? null,
                  meaning_reason:   ap?.meaningReason ?? null,
                  risk_reason:      ap?.riskReason ?? null,
                  detected_dialect: ap?.detectedDialect || 'unknown',
                  is_southern:      ap?.isSouthern ?? false,
                  cultural_notes:   ap?.culturalNote ? { warning: ap.culturalNote } : null,
                };
                const logId = translationMeta.tbTransLogId;
                if (logId) {
                  await db.from('tb_trans_logs').update(updatePayload).eq('id', logId);
                } else {
                  const { data: existing } = await db
                    .from('tb_trans_logs').select('id')
                    .eq('source_text', original).eq('direction', direction)
                    .order('created_at', { ascending: false }).limit(1);
                  const existingId = existing?.[0]?.id;
                  if (existingId) {
                    await db.from('tb_trans_logs').update(updatePayload).eq('id', existingId);
                  } else {
                    await db.from('tb_trans_logs').insert({
                      source_text: original,
                      standard_vi: ctx.payload?.translatedText || original,
                      direction,
                      ...updatePayload,
                    });
                  }
                }
              }

              // ── 분석 결과를 messages.meta에 병합 (위험지수바 표시용) ──
              // + repetition_count 계산 (CoreHub 합의 스키마)
              try {
                if (db) {
                  // 메시지 행은 Step 3에서 저장된다. 분석이 먼저 끝나면 잠시 재시도한다.
                  let targetRow: any = null;
                  for (let attempt = 0; attempt < 5 && !targetRow; attempt++) {
                    const { data, error: findError } = await db
                      .from('messages')
                      .select('id, meta')
                      .eq('room_id', roomId)
                      .eq('device_id', effectiveDeviceId)
                      .eq('content', original)
                      .order('created_at', { ascending: false })
                      .limit(1)
                      .maybeSingle();
                    if (!findError && data?.id) targetRow = data;
                    else await new Promise((r) => setTimeout(r, 1000));
                  }

                  let repetitionCount: number | null = null;
                  const REPETITION_WINDOW_SEC = 300;
                  if (ap?.intent) {
                    const windowStart = new Date(Date.now() - REPETITION_WINDOW_SEC * 1000).toISOString();
                    const { count, error: countError } = await db
                      .from('messages')
                      .select('id', { count: 'exact', head: true })
                      .eq('room_id', roomId)
                      .eq('device_id', effectiveDeviceId)
                      .eq('meta->>intent', ap.intent)
                      .gte('created_at', windowStart);
                    if (countError) {
                      console.warn('[chat/send] repetition_count 조회 실패:', countError.message);
                    } else {
                      repetitionCount = (count ?? 0) + 1;
                    }
                  }

                  if (targetRow?.id) {
                    const mergedMeta = {
                      ...(targetRow.meta || {}),
                      riskScore: ap?.riskScore ?? 0,
                      riskReason: ap?.riskReason ?? null,
                      emotion: ap?.emotion || null,
                      intent: ap?.intent || null,
                      meaningScore: ap?.meaningScore ?? null,
                      culturalNote: ap?.culturalNote || null,
                      detectedDialect: ap?.detectedDialect || 'unknown',
                      isSouthern: ap?.isSouthern ?? false,
                      analysisDone: true,
                      analysisSource: ap?.analysisSource || null,
                      ...(repetitionCount != null
                        ? {
                            repetitionCount,
                            repetitionWindowSec: REPETITION_WINDOW_SEC,
                            repetitionBasis: 'intent',
                          }
                        : {}),
                    };
                    const { error: updateError } = await db
                      .from('messages')
                      .update({ meta: mergedMeta })
                      .eq('id', targetRow.id);
                    if (updateError) {
                      console.warn('[chat/send] 분석값 meta 병합 실패:', updateError.message);
                    } else {
                      console.log(
                        `[chat/send] 분석값 meta 병합 완료 risk=${mergedMeta.riskScore} ` +
                        `source=${mergedMeta.analysisSource} messageId=${targetRow.id}`
                      );
                    }
                  } else {
                    console.warn('[chat/send] 분석값 병합 대상 메시지를 찾지 못함');
                  }
                }
              } catch (e: any) {
                console.warn('[chat/send] 분석값 meta 병합 예외:', e.message);
              }
            } catch (e: any) {
              console.warn('[chat/send] 백그라운드 분석 실패:', e.message);
            }

            // 푸시 알림도 백그라운드
            try {
              const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://corering.vercel.app';
              const pushText = original.length > 50 ? original.slice(0, 50) + '...' : original;
              await fetch(appUrl + '/api/push/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  room_id: roomId,
                  sender_id: effectiveDeviceId,
                  title: 'CoreRing',
                  body: nickname ? `${nickname}: ${pushText}` : pushText,
                  url: `/?room=${roomId}`,
                }),
              }).catch(() => null);
            } catch (e) {}
          });

        } catch (e: any) {
          console.warn('[chat/send] translate failed:', e.message);
        }
      }

      // ── Step 3: DB 저장 + 즉시 응답 ─────────────────────────
      const flatMeta = {
        ...translationMeta,
        emotion: translationMeta.emotion?.primary || null,
        nickname,
      };
      const { ChatMessageEngine } = await import('@/brain-engine/engines/chat/message.js');
      const result: any = await ChatMessageEngine({
        type: 'SEND_MESSAGE',
        payload: { roomId, userId: effectiveDeviceId, original, nickname, meta: flatMeta },
        traceId,
        _error: null,
      });
      if (result._error) return NextResponse.json({ payload: null, _error: result._error, traceId }, { status: 500 });

      // ── CoreHub: relation.chat.sent Fact (fire-and-forget) ──
      // owner_key = Platform 사람 id; device_id는 payload에 유지
      Promise.resolve().then(async () => {
        await postFactToCoreHub({
          source: 'CoreRing',
          fact_type: 'relation.chat.sent',
          owner_key: effectiveOwnerKey,
          payload: {
            room_id: roomId,
            content: original,
            device_id: effectiveDeviceId,
            tb_trans_log_id: translationMeta.tbTransLogId || null,
            trace_id: traceId,
          },
        });
      });

      return NextResponse.json({ payload: { message: result.message }, _error: null, traceId });
    }

    // ── poll ──
    if (action === 'poll') {
      const { roomId, limit = 50 } = body;
      if (!roomId) return NextResponse.json({ payload: null, _error: 'roomId required', traceId }, { status: 400 });
      const principalResult = getPrincipal(request);
      if (!principalResult.principal) {
        return NextResponse.json({ payload: null, _error: principalResult.error, traceId }, { status: 401 });
      }
      const roomAccess = await assertRoomMember(roomId, principalResult.principal, 'read');
      if (!roomAccess.allowed) {
        const status = roomAccess.code === 'ROOM_NOT_FOUND' ? 404 : 403;
        return NextResponse.json({ payload: null, _error: roomAccess.code, traceId }, { status });
      }
      console.log(`[chat/poll] roomId=${roomId}`);
      const { ChatMessageEngine } = await import('@/brain-engine/engines/chat/message.js');
      const result: any = await ChatMessageEngine({ type: 'GET_HISTORY', payload: { roomId, limit }, traceId, _error: null });
      console.log(`[chat/poll] done error=${result._error}`);
      if (result._error) return NextResponse.json({ payload: null, _error: result._error, traceId }, { status: 500 });
      return NextResponse.json({ payload: { messages: result.messages ?? [] }, _error: null, traceId });
    }

    // ── join ──
    if (action === 'join') {
      const { inviteCode } = body;
      const nickname = normalizeNickname(body.nickname);
      if (!inviteCode) return NextResponse.json({ payload: null, _error: 'inviteCode required', traceId }, { status: 400 });
      const { ChatRoomEngine } = await import('@/brain-engine/engines/chat/room.js');
      const result: any = await ChatRoomEngine({ type: 'FIND_BY_CODE', payload: { inviteCode, nickname }, traceId, _error: null });
      if (result._error) return NextResponse.json({ payload: null, _error: result._error, traceId }, { status: 404 });
      return NextResponse.json({ payload: { room: result.payload.room }, _error: null, traceId });
    }

    // ── create ──
    if (action === 'create') {
      const { title, createdBy, tags, maxParticipants } = body;
      // 공개는 명시적으로 true일 때만 (fail closed)
      const isPublic = body.isPublic === true;
      const nickname = normalizeNickname(body.nickname);
      if (!title) return NextResponse.json({ payload: null, _error: 'title required', traceId }, { status: 400 });
      const { ChatRoomEngine } = await import('@/brain-engine/engines/chat/room.js');
      const result: any = await ChatRoomEngine({ type: 'CREATE_ROOM', payload: { title, createdBy: createdBy || 'anonymous', nickname, tags: tags || [], maxParticipants: maxParticipants || 100, isPublic }, traceId, _error: null });
      if (result._error) return NextResponse.json({ payload: null, _error: result._error, traceId }, { status: 500 });
      return NextResponse.json({ payload: { room: result.room }, _error: null, traceId }, { status: 201 });
    }

    return NextResponse.json({ payload: null, _error: 'unknown action: ' + action, traceId }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ payload: null, _error: err.message, traceId }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  const traceId = crypto.randomUUID();
  const { searchParams } = new URL(request.url);
  const roomId = searchParams.get('roomId');
  const limit = parseInt(searchParams.get('limit') || '50');

  if (!roomId) return NextResponse.json({ payload: null, _error: 'roomId required', traceId }, { status: 400 });

  try {
    const { ChatMessageEngine } = await import('@/brain-engine/engines/chat/message.js');
    const result: any = await ChatMessageEngine({ type: 'GET_HISTORY', payload: { roomId, limit }, traceId, _error: null });
    if (result._error) return NextResponse.json({ payload: null, _error: result._error, traceId }, { status: 500 });
    return NextResponse.json({ payload: { messages: result.messages ?? [] }, _error: null, traceId });
  } catch (err: any) {
    return NextResponse.json({ payload: null, _error: err.message, traceId }, { status: 500 });
  }
}

// brain-engine/layers/RingLexiconLayer.js
// DB 스키마: id, standard_word, southern_word, hue_word, mekong_word, meaning_ko, meaning_en,
// part_of_speech, category_main, category_sub, pronunciation_diff, conversion_rule,
// frequency, formality_level, generation, region, example_northern, example_southern,
// notes, created_at, entry_type, dialect, status, source, emotion_score, conflict_weight
//
// tp_lexicon: 채팅에서 자동 추출된 어휘 (Language Knowledge Phase 1.5)
//   - tp_translations(정성 사전)에 없을 때 보완 조회용
//   - translation_group_id로 언어쌍이 묶여 있음
//
// tp_phrases: 자동 추출 구문 (WordModal 문장 경험 소비)
//   - 연결 키 = tb_trans_log_id (공식)
//   - getWordData가 tb_trans_logs.id → tp_phrases 조회

import { recordUsageEvent } from '../connectors/usageEvents.js';

export class RingLexiconLayer {
  async handle(ctx) {
    const action = ctx.payload?.action || ctx.action;
    switch (action) {
      case 'getWordData':        return await this.getWordData(ctx);
      case 'saveWord':           return await this.saveWord(ctx);
      case 'getUserVocabulary':  return await this.getUserVocabulary(ctx);
      case 'updateVocabulary':   return await this.updateVocabulary(ctx);
      case 'deleteVocabulary':   return await this.deleteVocabulary(ctx);
      case 'reportConflict':     return await this.reportConflict(ctx);
      case 'resolveConflict':    return await this.resolveConflict(ctx);
      case 'getRandomWord':      return await this.getRandomWord(ctx);
      case 'saveAudio':          return await this.saveAudio(ctx);
      case 'getAudio':           return await this.getAudio(ctx);
      default:
        return { ...ctx, _error: { code: 'UNKNOWN_ACTION', message: `Unknown action: ${action}` } };
    }
  }

  // ── tp_lexicon 보완 조회 (tp_translations에 없을 때만 호출됨) ──────
  async lookupLexicon(ctx, word, isKorean) {
    const searchLang = isKorean ? 'ko' : 'vi';
    const normalized = word.trim().toLowerCase();

    const { data: entry, error } = await ctx.supabase
      .from('tp_lexicon')
      .select('id, translation_group_id, language, lemma, frequency, status')
      .eq('language', searchLang)
      .eq('normalized_lemma', normalized)
      .neq('status', 'deprecated')
      .order('frequency', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error || !entry) return null;

    // 같은 translation_group_id를 가진 다른 언어 행 = 번역 짝
    const { data: pairs } = await ctx.supabase
      .from('tp_lexicon')
      .select('language, lemma')
      .eq('translation_group_id', entry.translation_group_id)
      .neq('language', searchLang);

    const translations = {};
    for (const p of pairs || []) {
      translations[p.language] = p.lemma;
    }

    return {
      matchedWord: entry.lemma,
      language: entry.language,
      translations,
      frequency: entry.frequency,
      status: entry.status,
    };
  }


  // ── 문장 매칭 정규화: 기존 log 구조는 유지하고 조회 문자열만 보정 ─────
  normalizePhraseCandidates(text) {
    const raw = String(text || '').trim();
    const collapsed = raw.replace(/\s+/g, ' ').trim();
    const withoutTerminalPunctuation = collapsed.replace(/[?？!！.。]+$/u, '').trim();
    return [...new Set([raw, collapsed, withoutTerminalPunctuation].filter(Boolean))];
  }

  async lookupTranslationLogByText(ctx, field, text, LOG_SELECT) {
    const candidates = this.normalizePhraseCandidates(text);
    for (const candidate of candidates) {
      const { data, error } = await ctx.supabase
        .from('tb_trans_logs')
        .select(LOG_SELECT)
        .eq(field, candidate)
        .order('created_at', { ascending: false })
        .limit(1);
      if (!error && data?.[0]) return { data, error: null };
    }

    // 대소문자 차이까지 허용하되, 기존 exact match를 우선한다.
    for (const candidate of candidates) {
      const { data, error } = await ctx.supabase
        .from('tb_trans_logs')
        .select(LOG_SELECT)
        .ilike(field, candidate)
        .order('created_at', { ascending: false })
        .limit(1);
      if (!error && data?.[0]) return { data, error: null };
    }

    return { data: [], error: null };
  }

  // ── tp_phrases 조회 (tb_trans_log_id 공식 키) ─────────────────────
  async lookupPhraseByLogId(ctx, logId) {
    if (!logId) return null;
    try {
      const { data, error } = await ctx.supabase
        .from('tp_phrases')
        .select('id, context_type, frequency, source_text, target_text, source_language, target_language, source')
        .eq('tb_trans_log_id', logId)
        .order('frequency', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error || !data) return null;
      return data;
    } catch (e) {
      return null;
    }
  }

  async getWordData(ctx) {
    const { word, dialect = 'standard' } = ctx.payload;
    if (!word) return { ...ctx, _error: { code: 'MISSING_WORD', message: 'word is required' } };

    const SELECT_COLS =
      'standard_word, southern_word, hue_word, mekong_word, meaning_ko, ' +
      'example_northern, example_southern, notes, part_of_speech, ' +
      'pronunciation_diff, conversion_rule, frequency, formality_level, ' +
      'emotion_score, conflict_weight';

    // 분석값 + log id (tp_phrases 연결용)
    const LOG_SELECT =
      'id, emotion, emotion_score, risk_score, risk_reason, intent, detected_dialect, meaning_score, meaning_reason';

    const isKorean = /[가-힣]/.test(word);
    // 공백이 있다는 이유만으로 문장 처리하지 않는다.
    // 짧은 복합어(≤3 토큰, ≤30자)는 단어 조회 경로 유지, 그 이상은 표현 조회.
    const trimmedWord = String(word || '').trim();
    const tokenCount = trimmedWord ? trimmedWord.split(/\s+/).filter(Boolean).length : 0;
    const isSentence = tokenCount > 3 || trimmedWord.length > 30;
    let data = null;

    // 표현(긴 문장)은 사전 조회 건너뜀 → tb_trans_logs에서만 분석값 조회
    // tin nhắn 같은 짧은 복합어는 기존 단어 조회 경로를 탄다.
    if (!isSentence) {
      if (isKorean) {
        const r1 = await ctx.supabase.from('tp_translations')
          .select(SELECT_COLS).eq('meaning_ko', word).limit(1);
        if (r1.error) return { ...ctx, _error: { code: 'DB_ERROR', message: r1.error.message } };
        data = r1.data?.[0] ?? null;

      } else {
        const r1 = await ctx.supabase.from('tp_translations')
          .select(SELECT_COLS).ilike('standard_word', word).limit(1);
        if (r1.error) return { ...ctx, _error: { code: 'DB_ERROR', message: r1.error.message } };
        data = r1.data?.[0] ?? null;

        if (!data) {
          const r1b = await ctx.supabase.from('tp_translations')
            .select(SELECT_COLS).ilike('southern_word', word).limit(1);
          if (!r1b.error) data = r1b.data?.[0] ?? null;
        }

        if (!data) {
          const r2 = await ctx.supabase.from('tp_translations')
            .select(SELECT_COLS)
            .or(`hue_word.ilike.${word},mekong_word.ilike.${word}`)
            .limit(1);
          if (!r2.error) data = r2.data?.[0] ?? null;
        }
      }
    }

    // ── tp_translations(정성 사전)에 없으면 tp_lexicon(자동 추출)으로 보완 ──
    let lexiconMatch = null;
    if (!data && !isSentence) {
      lexiconMatch = await this.lookupLexicon(ctx, word, isKorean);
    }

    // tb_trans_logs에서 분석값 + id 조회 (단어 & 문장 모두)
    let analysisData = null;
    let transLogId = null;
    try {
      const logQuery = ctx.supabase
        .from('tb_trans_logs')
        .select(LOG_SELECT)
        .order('created_at', { ascending: false })
        .limit(1);

      let logResult;
      if (isSentence) {
        // 원문 → 정규화 문장부호/공백 → 대소문자 순서로 기존 log를 찾는다.
        // log id가 확보되면 이후 tp_phrases 연결은 기존 tb_trans_log_id 그대로 사용한다.
        const r1 = await this.lookupTranslationLogByText(ctx, 'source_text', word, LOG_SELECT);
        logResult = r1;
        if (!r1.data?.[0]) {
          const r2 = await this.lookupTranslationLogByText(ctx, 'standard_vi', word, LOG_SELECT);
          logResult = r2;
        }
      } else {
        logResult = await logQuery.or(`source_text.eq."${word}",standard_vi.eq."${word}"`);
      }

      analysisData = logResult?.data?.[0] ?? null;
      transLogId = analysisData?.id ?? null;
      console.log(`[getWordData] word="${word}" isSentence=${isSentence} riskScore=${analysisData?.risk_score} emotion=${analysisData?.emotion} lexiconMatch=${!!lexiconMatch} logId=${transLogId}`);
    } catch (e) { /* 분석값 없어도 카드는 표시 */ }

    // ── tp_phrases: tb_trans_log_id 공식 키로 표현 메타 조회 ──────────
    let phraseData = null;
    if (transLogId) {
      phraseData = await this.lookupPhraseByLogId(ctx, transLogId);
    }

    // 사전에도 없고, 자동추출 데이터도 없고, 분석값도 없으면 NOT_FOUND
    if (!data && !lexiconMatch && !analysisData) {
      return { ...ctx, _error: { code: 'NOT_FOUND', message: `Word "${word}" not found` } };
    }

    const example = data
      ? ((dialect === 'southern') ? data.example_southern : data.example_northern)
      : null;

    // meaning = 클릭 언어의 반대쪽 (학습용)
    // - 한국어 조회 → 베트남어(standard_word)
    // - 베트남어 조회 → 한국어(meaning_ko)
    // tp_translations 우선 → tp_lexicon 번역 짝 → null
    let meaning = null;
    if (data) {
      meaning = isKorean
        ? (data.standard_word || null)
        : (data.meaning_ko || null);
    }
    if (!meaning && lexiconMatch) {
      meaning = isKorean ? lexiconMatch.translations.vi : lexiconMatch.translations.ko;
    }

    // 분석 완료 여부: 선제 저장된 로그(intent/meaning_score 모두 null)는 분석 중
    const analysisDone = !!(
      analysisData &&
      (analysisData.intent ||
        analysisData.meaning_score != null ||
        analysisData.risk_reason ||
        (analysisData.risk_score ?? 0) > 0)
    );

    return { ...ctx, result: {
      word,
      standard:        data?.standard_word || lexiconMatch?.matchedWord || null,
      southern:        data?.southern_word || null,
      hue:             data?.hue_word || null,
      mekong:          data?.mekong_word || null,
      meaning,
      examples:        example ? [example] : [],
      culturalNote:    data?.notes || null,
      riskScore:       analysisData?.risk_score ?? data?.conflict_weight ?? 0,
      riskReason:      analysisData?.risk_reason ?? null,
      analysisDone,
      analysisPending: !!analysisData && !analysisDone,
      emotion:         analysisData?.emotion || ((data?.emotion_score || 0) > 0.5 ? '긍정' : '중립'),
      emotionScore:    analysisData?.emotion_score ?? data?.emotion_score ?? null,
      meaningScore:    analysisData?.meaning_score ?? null,
      meaningReason:   analysisData?.meaning_reason ?? null,
      intent:          analysisData?.intent || null,
      detectedDialect: analysisData?.detected_dialect || 'unknown',
      partOfSpeech:    data?.part_of_speech || null,
      source:          data ? 'curated' : (lexiconMatch ? 'auto_extracted' : 'analysis_only'),
      // tp_phrases 문장 경험 (tb_trans_log_id 연결)
      phrase: phraseData ? {
        contextType: phraseData.context_type || null,
        frequency:   phraseData.frequency ?? 1,
        targetText:  phraseData.target_text || null,
        source:      phraseData.source || null,
      } : null,
    }};
  }

  async getRandomWord(ctx) {
    const { data, error } = await ctx.supabase
      .from('tp_translations')
      .select('standard_word, meaning_ko, example_northern, notes')
      .not('meaning_ko', 'is', null)
      .limit(50);
    if (error || !data?.length)
      return { ...ctx, _error: { code: 'NOT_FOUND', message: 'No words found' } };
    const random = data[Math.floor(Math.random() * data.length)];
    return { ...ctx, result: {
      word:         random.standard_word,
      meaning:      random.meaning_ko,
      usage:        random.example_northern || null,
      culturalNote: random.notes || null,
    }};
  }

  async saveWord(ctx) {
    const { user_id, trans_id, word, meaning_kr, source_session_id } = ctx.payload;
    if (!word) return { ...ctx, _error: { code: 'MISSING_WORD', message: 'word is required' } };
    if (!user_id) return { ...ctx, _error: { code: 'MISSING_USER', message: 'user_id is required' } };
    const insertData = { user_id, word, meaning_kr, source_session_id };
    if (trans_id) insertData.trans_id = trans_id;
    const { data, error } = await ctx.supabase
      .from('user_vocabulary')
      .insert([insertData])
      .select()
      .single();
    if (error) return { ...ctx, _error: { code: 'DB_INSERT_ERROR', message: error.message } };

    // T1: vocabulary_saved — fail-soft, never blocks saveWord success
    try {
      await recordUsageEvent({
        event_type: 'vocabulary_saved',
        actor_ref: `user:${user_id}`,
        surface: word,
        experience_id: trans_id || null,
        source_ref: data?.id ? `user_vocabulary:${data.id}` : null,
        payload: {
          meaning_surface: meaning_kr ?? null,
          session_ref: source_session_id ?? null,
        },
      });
    } catch (e) {
      console.warn('[saveWord] usage event skipped:', e?.message || e);
    }

    return { ...ctx, result: data };
  }

  async getUserVocabulary(ctx) {
    const { user_id } = ctx.payload;
    if (!user_id) return { ...ctx, _error: { code: 'MISSING_USER', message: 'user_id is required' } };
    const { data, error } = await ctx.supabase
      .from('user_vocabulary')
      .select('*')
      .eq('user_id', user_id)
      .order('created_at', { ascending: false });
    if (error) return { ...ctx, _error: { code: 'DB_ERROR', message: error.message } };
    return { ...ctx, result: data };
  }

  async updateVocabulary(ctx) {
    const { id, user_id, ...fields } = ctx.payload;
    if (!id || !user_id) return { ...ctx, _error: { code: 'MISSING_PARAMS', message: 'id and user_id are required' } };
    const allowed = ['is_bookmarked', 'learn_status', 'memo', 'review_at', 'meaning_kr'];
    const update = Object.fromEntries(
      Object.entries(fields).filter(([k]) => allowed.includes(k))
    );
    if (!Object.keys(update).length) return { ...ctx, _error: { code: 'NO_FIELDS', message: 'No valid fields to update' } };

    // T2: capture before-state only when meaning may change
    let meaningBefore = null;
    let surfaceWord = null;
    let transId = null;
    if (Object.prototype.hasOwnProperty.call(update, 'meaning_kr')) {
      try {
        const { data: prev } = await ctx.supabase
          .from('user_vocabulary')
          .select('word, meaning_kr, trans_id')
          .eq('id', id)
          .eq('user_id', user_id)
          .maybeSingle();
        if (prev) {
          meaningBefore = prev.meaning_kr ?? null;
          surfaceWord = prev.word ?? null;
          transId = prev.trans_id ?? null;
        }
      } catch (e) {
        /* fail-soft: still update */
      }
    }

    const { data, error } = await ctx.supabase
      .from('user_vocabulary')
      .update(update)
      .eq('id', id)
      .eq('user_id', user_id)
      .select()
      .single();
    if (error) return { ...ctx, _error: { code: 'DB_UPDATE_ERROR', message: error.message } };

    // T2: vocabulary_meaning_updated — only when meaning_kr is in the update
    if (Object.prototype.hasOwnProperty.call(update, 'meaning_kr')) {
      try {
        const after = update.meaning_kr ?? null;
        const before = meaningBefore;
        if (String(before ?? '') !== String(after ?? '')) {
          await recordUsageEvent({
            event_type: 'vocabulary_meaning_updated',
            actor_ref: `user:${user_id}`,
            surface: surfaceWord || data?.word || null,
            experience_id: transId || data?.trans_id || null,
            source_ref: `user_vocabulary:${id}`,
            payload: {
              meaning_before: before,
              meaning_after: after,
              ...(Object.prototype.hasOwnProperty.call(update, 'memo')
                ? { memo: update.memo }
                : {}),
            },
          });
        }
      } catch (e) {
        console.warn('[updateVocabulary] usage event skipped:', e?.message || e);
      }
    }

    return { ...ctx, result: data };
  }

  async deleteVocabulary(ctx) {
    const { id, user_id } = ctx.payload;
    if (!id || !user_id) return { ...ctx, _error: { code: 'MISSING_PARAMS', message: 'id and user_id are required' } };
    const { error } = await ctx.supabase
      .from('user_vocabulary')
      .delete()
      .eq('id', id)
      .eq('user_id', user_id);
    if (error) return { ...ctx, _error: { code: 'DB_DELETE_ERROR', message: error.message } };
    return { ...ctx, result: { success: true, id } };
  }

  async countAudioContributions(ctx, word, dialect) {
    if (!word) return 0;
    let q = ctx.supabase
      .from('audio_contributions')
      .select('id', { count: 'exact', head: true })
      .eq('word', word);
    if (dialect) q = q.eq('dialect', dialect);
    const { count, error } = await q;
    if (error) return 0;
    return count ?? 0;
  }

  async saveAudio(ctx) {
    const { user_id, word, dialect, audio_url, session_id, trans_id } = ctx.payload;
    if (!user_id || !audio_url) return { ...ctx, _error: { code: 'MISSING_PARAMS', message: 'user_id and audio_url required' } };
    const { data, error } = await ctx.supabase
      .from('audio_contributions')
      .insert([{ user_id, word: word || '', dialect: dialect || 'standard', audio_url, session_id: session_id || null, trans_id: trans_id || null }])
      .select()
      .single();
    if (error) return { ...ctx, _error: { code: 'DB_INSERT_ERROR', message: error.message } };
    const contribution_count = await this.countAudioContributions(ctx, word || '', dialect || 'standard');
    return { ...ctx, result: { ...data, contribution_count } };
  }

  async getAudio(ctx) {
    const { word, dialect } = ctx.payload;
    if (!word) return { ...ctx, _error: { code: 'MISSING_WORD', message: 'word is required' } };

    const contribution_count = await this.countAudioContributions(ctx, word, dialect || null);

    let query = ctx.supabase
      .from('audio_contributions')
      .select('audio_url, user_id, created_at')
      .eq('word', word)
      .order('created_at', { ascending: false })
      .limit(1);
    if (dialect) query = query.eq('dialect', dialect);
    const { data, error } = await query.maybeSingle();
    if (error) return { ...ctx, _error: { code: 'DB_ERROR', message: error.message } };

    if (!data) {
      return { ...ctx, result: { audio_url: null, contribution_count } };
    }
    return {
      ...ctx,
      result: {
        audio_url: data.audio_url,
        contribution_count,
      },
    };
  }

  async reportConflict(ctx) {
    const { source_word, target_word, dialect, description, reporter_id } = ctx.payload;
    const { data, error } = await ctx.supabase
      .from('tp_conflicts')
      .insert([{ source_word, target_word, dialect, description, reporter_id, status: 'pending' }])
      .select()
      .single();
    if (error) return { ...ctx, _error: { code: 'DB_CONFLICT_ERROR', message: error.message } };
    return { ...ctx, result: data };
  }

  async resolveConflict(ctx) {
    const { conflict_id, resolution_note, new_translation, original_word } = ctx.payload;
    const { error: updateError } = await ctx.supabase
      .from('tp_conflicts')
      .update({ status: 'resolved', resolution_note, resolved_at: new Date() })
      .eq('id', conflict_id);
    if (updateError) return { ...ctx, _error: { code: 'DB_UPDATE_ERROR', message: updateError.message } };
    if (new_translation && original_word) {
      const { error: transError } = await ctx.supabase
        .from('tp_translations')
        .update({ standard_word: new_translation })
        .eq('meaning_ko', original_word);
      if (transError) return { ...ctx, _error: { code: 'DB_TRANS_UPDATE_ERROR', message: transError.message } };
    }
    return { ...ctx, result: { success: true, conflict_id } };
  }
}

export default RingLexiconLayer;

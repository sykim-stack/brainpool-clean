import { createClient } from '@supabase/supabase-js';

// 자동완성 추천 API
// - 사전 테이블(tp_translations, tp_lexicon)만 조회한다.
// - 채팅 원문(chat_messages)과 번역 로그(tb_trans_logs)는 사용하지 않는다.
// - 성조 있는 입력 기준의 prefix 검색이다. 성조 없는 입력 매칭은 1차 범위 밖이다.

type SuggestLang = 'ko' | 'vi';

type Suggestion = {
  word: string;
  meaning: string;
  frequency: number;
  source: 'dictionary' | 'lexicon';
};

const MAX_SUGGESTIONS = 6;
const FETCH_LIMIT = 12;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function detectLang(query: string): SuggestLang {
  return /[가-힣]/.test(query) ? 'ko' : 'vi';
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const rawQuery = (url.searchParams.get('q') || '').trim();
  // 클라이언트는 마지막 토큰만 보내지만, 공백이 섞여 와도 마지막 토큰으로 좁힌다.
  const query = (rawQuery.split(/\s+/).filter(Boolean).pop() || '').slice(0, 40);
  const langParam = url.searchParams.get('lang');
  const lang: SuggestLang =
    langParam === 'ko' || langParam === 'vi' ? langParam : detectLang(query);

  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, max-age=30',
  };

  if (!query) {
    return Response.json({ suggestions: [] }, { headers });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    return Response.json({ suggestions: [] }, { status: 503, headers });
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey);
  const pattern = `${escapeLike(query)}%`;

  // 정성 사전: 한국어 입력이면 meaning_ko, 베트남어 입력이면 standard_word 기준
  const dictionaryColumn = lang === 'ko' ? 'meaning_ko' : 'standard_word';
  const dictionaryPromise = supabase
    .from('tp_translations')
    .select('standard_word, meaning_ko, frequency')
    .ilike(dictionaryColumn, pattern)
    .order('frequency', { ascending: false, nullsFirst: false })
    .limit(FETCH_LIMIT);

  // 자동 추출 어휘: normalized_lemma는 소문자화된 형태라 조회어도 소문자로 맞춘다.
  const lexiconLanguages = lang === 'ko' ? ['ko'] : ['vi', 'vi-south', 'vi-north'];
  const lexiconPromise = supabase
    .from('tp_lexicon')
    .select('translation_group_id, language, lemma, frequency')
    .in('language', lexiconLanguages)
    .ilike('normalized_lemma', `${escapeLike(query.toLowerCase())}%`)
    .neq('status', 'deprecated')
    .order('frequency', { ascending: false, nullsFirst: false })
    .limit(FETCH_LIMIT);

  const [dictionaryResult, lexiconResult] = await Promise.all([
    dictionaryPromise,
    lexiconPromise,
  ]);

  if (dictionaryResult.error) {
    console.error('[suggest] tp_translations 조회 실패:', dictionaryResult.error.message);
  }
  if (lexiconResult.error) {
    console.error('[suggest] tp_lexicon 조회 실패:', lexiconResult.error.message);
  }
  if (dictionaryResult.error && lexiconResult.error) {
    return Response.json({ suggestions: [] }, { status: 500, headers });
  }

  const suggestions: Suggestion[] = [];

  for (const row of dictionaryResult.data || []) {
    const word = (lang === 'ko' ? row.meaning_ko : row.standard_word)?.trim();
    const meaning = (lang === 'ko' ? row.standard_word : row.meaning_ko)?.trim();
    if (!word || !meaning) continue;
    suggestions.push({
      word,
      meaning,
      frequency: row.frequency ?? 0,
      source: 'dictionary',
    });
  }

  const lexiconRows = lexiconResult.data || [];
  if (lexiconRows.length > 0) {
    // 같은 translation_group_id의 반대 언어 행이 뜻이 된다.
    const groupIds = [...new Set(lexiconRows.map((row: any) => row.translation_group_id))];
    const pairLanguages = lang === 'ko' ? ['vi', 'vi-south', 'vi-north'] : ['ko'];
    const { data: pairs, error: pairError } = await supabase
      .from('tp_lexicon')
      .select('translation_group_id, language, lemma, frequency')
      .in('translation_group_id', groupIds)
      .in('language', pairLanguages)
      .neq('status', 'deprecated')
      .order('frequency', { ascending: false, nullsFirst: false });

    if (pairError) {
      console.error('[suggest] tp_lexicon 번역 짝 조회 실패:', pairError.message);
    }

    const meaningByGroup = new Map<string, string>();
    // 표준 베트남어(vi)를 방언형보다 먼저 채택한다.
    const languagePriority = ['vi', 'ko', 'vi-south', 'vi-north'];
    const sortedPairs = [...(pairs || [])].sort(
      (a: any, b: any) =>
        languagePriority.indexOf(a.language) - languagePriority.indexOf(b.language)
    );
    for (const pair of sortedPairs) {
      if (!meaningByGroup.has(pair.translation_group_id) && pair.lemma?.trim()) {
        meaningByGroup.set(pair.translation_group_id, pair.lemma.trim());
      }
    }

    for (const row of lexiconRows) {
      const word = row.lemma?.trim();
      const meaning = meaningByGroup.get(row.translation_group_id);
      if (!word || !meaning) continue;
      suggestions.push({
        word,
        meaning,
        frequency: row.frequency ?? 0,
        source: 'lexicon',
      });
    }
  }

  // 이미 다 친 단어와 같은 추천은 빼고, 같은 단어는 하나로 합친다.
  const byWord = new Map<string, Suggestion>();
  for (const suggestion of suggestions) {
    if (suggestion.word.toLowerCase() === query.toLowerCase()) continue;
    const key = suggestion.word.toLowerCase();
    const existing = byWord.get(key);
    if (!existing) {
      byWord.set(key, { ...suggestion });
      continue;
    }
    existing.frequency = Math.max(existing.frequency, suggestion.frequency);
    // 정성 사전의 뜻을 자동 추출 어휘보다 우선한다.
    if (existing.source === 'lexicon' && suggestion.source === 'dictionary') {
      existing.meaning = suggestion.meaning;
      existing.source = 'dictionary';
    }
  }

  const result = [...byWord.values()]
    .sort((a, b) => {
      if (b.frequency !== a.frequency) return b.frequency - a.frequency;
      if (a.source !== b.source) return a.source === 'dictionary' ? -1 : 1;
      return a.word.length - b.word.length;
    })
    .slice(0, MAX_SUGGESTIONS)
    .map(({ word, meaning, frequency }) => ({
      word: word.slice(0, 60),
      meaning: meaning.slice(0, 80),
      frequency,
    }));

  return Response.json({ suggestions: result }, { headers });
}

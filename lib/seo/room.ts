// lib/seo/room.ts
import type { Metadata } from 'next';
import { getSupabase } from '@/lib/supabase';
import { BASE_URL, noindexMetadata } from './shared';

export interface PublicRoomPair {
  original: string;
  translated: string | null;
  createdAt: string | null;
}

export interface PublicRoomSeo {
  roomName: string;
  createdAt: string | null;
  pairs: PublicRoomPair[];
}

const MAX_PAIRS = 20;
const MAX_TEXT = 200;

function bound(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}

/**
 * SEO SOURCE RULE: is_public === true인 방만 검색 콘텐츠를 만든다.
 * 비공개·미확인·조회 실패는 전부 null (fail closed).
 * 닉네임·기기 식별자는 읽지도, 내보내지도 않는다.
 */
export async function getPublicRoomSeo(roomId: string): Promise<PublicRoomSeo | null> {
  try {
    const supabase = getSupabase();
    if (!supabase) return null;

    const { data } = await supabase
      .from('chat_rooms')
      .select('room_name, is_public, created_at')
      .eq('id', roomId)
      .maybeSingle();

    const room = data as { room_name: string | null; is_public: boolean; created_at: string | null } | null;
    if (!room || room.is_public !== true) return null;

    const { data: rows } = await supabase
      .from('messages')
      .select('content, language, translations, translated_ko, created_at')
      .eq('room_id', roomId)
      .eq('type', 'chat')
      .order('created_at', { ascending: false })
      .limit(MAX_PAIRS);

    const pairs: PublicRoomPair[] = (rows || [])
      .map((row: any) => {
        const original = bound(row.content);
        const translations = (row.translations || {}) as Record<string, unknown>;
        const translated =
          bound(translations.vi) !== original && bound(translations.vi)
            ? bound(translations.vi)
            : bound(translations.ko) !== original && bound(translations.ko)
              ? bound(translations.ko)
              : bound(row.translated_ko) !== original && bound(row.translated_ko)
                ? bound(row.translated_ko)
                : null;
        return { original, translated, createdAt: row.created_at || null };
      })
      .filter((pair) => pair.original)
      .reverse();

    return {
      roomName: bound(room.room_name) || 'CoreRing 채팅방',
      createdAt: room.created_at || null,
      pairs,
    };
  } catch {
    return null;
  }
}

export async function getRoomMetadata(roomId: string): Promise<Metadata> {
  const seo = await getPublicRoomSeo(roomId);
  if (!seo) return noindexMetadata;

  const title = `${seo.roomName} - 한국어 베트남어 번역 채팅방`;
  const firstPair = seo.pairs.find((pair) => pair.translated);
  const description = firstPair
    ? `${seo.roomName} 공개 채팅방의 한국어·베트남어 번역 대화. "${firstPair.original}" → "${firstPair.translated}" 사투리까지 번역되는 무료 채팅 번역기 CoreRing.`.slice(0, 300)
    : `${seo.roomName}에서 한국어와 베트남어로 대화하세요. 사투리까지 번역되는 무료 채팅 번역기 CoreRing.`;
  const canonicalUrl = `${BASE_URL}/rooms/${roomId}`;

  return {
    title,
    description,
    alternates: { canonical: canonicalUrl },
    robots: { index: true, follow: true },
    openGraph: {
      title,
      description,
      url: canonicalUrl,
      type: 'website',
      images: [
        {
          url: `/api/og?room=${roomId}`,
          width: 1200,
          height: 630,
          alt: `${title} | CoreRing`,
        },
      ],
    },
  };
}

/** DiscussionForumPosting JSON-LD — public 방일 때만 호출할 것 */
export function getRoomJsonLd(roomId: string, seo: PublicRoomSeo) {
  const articleBody = seo.pairs
    .map((pair) => (pair.translated ? `${pair.original} → ${pair.translated}` : pair.original))
    .join('\n');
  return {
    '@context': 'https://schema.org',
    '@type': 'DiscussionForumPosting',
    headline: seo.roomName,
    url: `${BASE_URL}/rooms/${roomId}`,
    inLanguage: ['ko', 'vi'],
    ...(seo.createdAt ? { datePublished: seo.createdAt } : {}),
    ...(articleBody ? { articleBody } : {}),
    commentCount: seo.pairs.length,
  };
}

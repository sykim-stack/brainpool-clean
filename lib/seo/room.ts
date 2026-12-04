// lib/seo/room.ts
import type { Metadata } from 'next';
import { getSupabase } from '@/lib/supabase';
import { BASE_URL, noindexMetadata } from './shared';

interface RoomRow {
  room_name: string | null;
  is_public: boolean;
}

export async function getRoomMetadata(roomId: string): Promise<Metadata> {
  try {
    const supabase = getSupabase();
    if (!supabase) return noindexMetadata;

    const { data } = await supabase
      .from('chat_rooms')
      .select('room_name, is_public')
      .eq('id', roomId)
      .single();

    const room = data as RoomRow | null;

    // ★ SEO SOURCE RULE: public이 아니면 즉시 noindex
    if (!room || !room.is_public) return noindexMetadata;

    const title = room.room_name
          ? `${room.room_name} - 한국어 베트남어 번역 채팅방`
          : 'CoreRing — 한국어 베트남어 번역 채팅방';
        const description = room.room_name
          ? `${room.room_name}에서 한국어와 베트남어로 대화하세요. 사투리까지 번역되는 무료 채팅 번역기 CoreRing.`
          : '한국어와 베트남어로 대화하는 무료 채팅 번역기. 사투리·방언 번역을 지원하는 CoreRing 채팅방입니다.';
    const canonicalUrl = `${BASE_URL}/rooms/${roomId}`;

    return {
      title,
      description,
      alternates: { canonical: canonicalUrl },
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
            alt: `${title} | CoreLife Village`,
          },
        ],
      },   // ← 여기 반드시 쉼표(,)와 함께 닫아야 함
    };
  } catch {
    return noindexMetadata; // fail-safe
  }
}

/** DiscussionForumPosting JSON-LD — public 방일 때만 호출할 것 */
export function getRoomJsonLd(roomId: string, roomName: string) {
  return {
    '@context': 'https://schema.org',
    '@type': 'DiscussionForumPosting',
    headline: roomName,
    url: `${BASE_URL}/rooms/${roomId}`,
    inLanguage: ['ko', 'vi'],
  };
}
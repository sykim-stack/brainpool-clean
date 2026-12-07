import { getRoomMetadata } from '@/lib/seo/room';
import { getSupabase } from '@/lib/supabase';
import { BASE_URL } from '@/lib/seo/shared';
import Home from '@/app/page'; // default export 재사용

export const revalidate = 0;
export const dynamic = 'force-dynamic';

interface ServerMessage {
  messageId: string;
  original: string;
  translated: string;
  sourceLang?: string | undefined;
  targetLang?: string | undefined;
  emotion?: string | null;
  riskScore?: number;
  intent?: string | null;
  culturalNote?: string | null;
  timestamp: string;
  userId?: string;
}

export async function generateMetadata({ params }: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await params;
  return getRoomMetadata(roomId);
}

async function fetchRoomInfo(roomId: string) {
  const supabase = getSupabase();
  if (!supabase) return null;
  const { data } = await supabase
    .from('chat_rooms')
    .select('room_name, is_public')
    .eq('id', roomId)
    .single();
  return data as { room_name: string | null; is_public: boolean } | null;
}

async function fetchRoomMessages(roomId: string): Promise<ServerMessage[]> {
  const supabase = getSupabase();
  if (!supabase) return [];

  const room = await fetchRoomInfo(roomId);
  // SEO SOURCE RULE: public이 아니면 메시지를 서버 렌더링하지 않음
  if (!room?.is_public) return [];

  const { data, error } = await supabase
    .from('messages')
    .select('*')
    .eq('room_id', roomId)
    .order('created_at', { ascending: false })
    .limit(50) as unknown as { data: Array<Record<string, unknown>>; error: unknown };

  if (error || !data) return [];

  return data.map((m) => {
    const meta = m.meta as Record<string, unknown> | null;
    const detectedLang = (m.language as string | null) || (meta?.detectedLanguage as string | null) || null;
    const targetLang = (meta?.targetLang as string | null) || (detectedLang === 'ko' ? 'vi' : 'ko');
    const translationsCol = (m.translations as Record<string, unknown> | null) || {};
    const translatedText = (translationsCol[targetLang as string] as string | null) || (m.translated_ko as string | null) || null;

    return {
      messageId: (m.id as string) || '',
      original: (m.content as string | null) || '',
      translated: translatedText || '',
      sourceLang: detectedLang || undefined,
      targetLang,
      emotion: (meta?.emotion as string | null) || undefined,
      riskScore: meta?.riskScore as number ?? 0,
      intent: (meta?.intent as string | null) || undefined,
      culturalNote: (meta?.culturalNote as string | null) || undefined,
      timestamp: (m.created_at as string) || '',
      userId: (m.device_id as string | null) || 'unknown',
    };
  });
}

export default async function RoomPage({ params }: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await params;
  const [roomInfo, initialMessages] = await Promise.all([
    fetchRoomInfo(roomId),
    fetchRoomMessages(roomId),
  ]);

  const jsonLd = roomInfo?.is_public
    ? {
        '@context': 'https://schema.org',
        '@type': 'DiscussionForumPosting',
        headline: roomInfo.room_name || 'CoreRing 채팅방',
        url: `${BASE_URL}/rooms/${roomId}`,
        inLanguage: ['ko', 'vi'],
      }
    : null;

  return (
    <>
      {jsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      )}
      <Home initialRoomId={roomId} initialMessages={initialMessages} />
    </>
  );
}

import { getPublicRoomSeo, getRoomJsonLd, getRoomMetadata } from '@/lib/seo/room';
import Home from '@/app/page';

export const revalidate = 0;
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await params;
  return getRoomMetadata(roomId);
}

export default async function RoomPage({ params }: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await params;
  // SEO SOURCE RULE: 공개방일 때만 검색 콘텐츠(본문·JSON-LD)를 만든다.
  const seo = await getPublicRoomSeo(roomId);

  return (
    <>
      {seo && (
        <>
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: JSON.stringify(getRoomJsonLd(roomId, seo)) }}
          />
          {/* 공개방 대화를 게시물처럼 검색엔진이 읽는 본문.
              앱 화면은 100dvh 셸이라 화면에는 중복 표시하지 않는다(sr-only).
              실제 대화는 아래 채팅 화면에서 그대로 보인다. */}
          <article
            style={{
              position: 'absolute',
              width: 1,
              height: 1,
              padding: 0,
              margin: -1,
              overflow: 'hidden',
              clip: 'rect(0, 0, 0, 0)',
              whiteSpace: 'nowrap',
              border: 0,
            }}
          >
            <h1>{seo.roomName} - 한국어 베트남어 번역 채팅방</h1>
            <p>
              {seo.roomName} 공개 채팅방에서 한국어와 베트남어로 나눈 번역 대화입니다.
              로그인 없이 이 방에서 바로 번역을 시작할 수 있습니다.
            </p>
            {seo.pairs.map((pair, index) => (
              <p key={index}>
                {pair.original}
                {pair.translated ? ` → ${pair.translated}` : ''}
              </p>
            ))}
          </article>
        </>
      )}
      <Home initialRoomId={roomId} />
    </>
  );
}

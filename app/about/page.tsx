import type { Metadata } from 'next';
import { FAQ_ITEMS } from '@/lib/seo/shared';

export const metadata: Metadata = {
  title: '코어링 소개 — 사투리까지 아는 한국어·베트남어 번역기 CoreRing',
  description:
    'CoreRing(코어링)은 베트남 사투리·방언과 한국어 사투리까지 반영하는 무료 한국어·베트남어 번역기입니다. 위험지수바로 오해를 줄이고, 학습 모달과 KIIP 연습으로 표현을 익혀요.',
  alternates: { canonical: 'https://corering.meesomall.co.kr/about' },
  openGraph: {
    title: '코어링 소개 — 사투리까지 아는 한국어·베트남어 번역기',
    description:
      '베트남 사투리·방언 번역, 위험지수바, 학습 모달, KIIP 연습을 지원하는 무료 번역기 CoreRing 소개.',
    url: 'https://corering.meesomall.co.kr/about',
    siteName: 'CoreRing',
    locale: 'ko_KR',
    type: 'website',
    images: [{ url: '/icons/icon-512.png', width: 512, height: 512, alt: 'CoreRing 코어링' }],
  },
};

export default function AboutPage() {
  return (
    <main
      style={{
        maxWidth: 720,
        margin: '0 auto',
        padding: '32px 20px 64px',
        lineHeight: 1.8,
        wordBreak: 'keep-all',
      }}
    >
      <h1>코어링(CoreRing) 소개</h1>
      <p>
        코어링은 한국어와 베트남어를 양방향으로 번역하는 무료 번역기입니다. 표준어만 옮기는
        번역과 달리, 베트남 남부·중부·북부 사투리와 한국어 사투리 표현까지 구분해 지역별
        뉘앙스 차이를 함께 알려줍니다. 회원가입 없이 접속하면 바로 사용할 수 있습니다.
      </p>
      <h2>사투리·방언 번역</h2>
      <p>
        같은 인사말도 지역에 따라 자연스러운 표현이 다릅니다. 예를 들어 남부에서는
        &ldquo;chào&rdquo;만으로도 자연스러운 인사가 됩니다. 코어링은 이런 지역 표현을
        번역 결과에 반영해, 가족·친구와의 대화에서 어색함을 줄여줍니다.
      </p>
      <h2>위험지수바로 오해 방지</h2>
      <p>
        번역 문장이 상대에게 세게 들리거나 오해를 살 수 있으면 위험지수바가 그 정도를
        보여주고, 더 부드러운 표현을 제안합니다. 판단은 사람이 하고, 코어링은 신호만
        보여줍니다.
      </p>
      <h2>번역하면서 배우기</h2>
      <p>
        번역 결과에서 단어를 누르면 학습 모달에서 뜻과 쓰임을 확인할 수 있고, 자주 쓰는
        표현은 CorePhrase에 저장해 익힐 수 있습니다. 사회통합프로그램(KIIP) 연습 탭에서는
        한국어 학습 문제도 풀 수 있습니다.
      </p>
      <h2>채팅방 자동 번역</h2>
      <p>
        채팅방을 만들어 링크를 공유하면 한국어와 베트남어로 나눈 대화가 자동으로 상대
        언어로 번역됩니다. 음성 입력 한·베 전환과 성조 입력 자동완성도 지원합니다.
      </p>
      <h2>자주 묻는 질문</h2>
      {FAQ_ITEMS.map((item) => (
        <p key={item.question}>
          <b>Q. {item.question}</b>
          <br />
          {item.answer}
        </p>
      ))}
      <p>
        <a href="/">← 코어링 번역기로 돌아가기</a>
      </p>
    </main>
  );
}

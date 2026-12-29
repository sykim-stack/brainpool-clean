// lib/seo/shared.ts
import type { Metadata } from 'next';

export const BASE_URL = 'https://corering.meesomall.co.kr';

export const noindexMetadata: Metadata = {
  robots: { index: false, follow: false },
};

/** 홈페이지 FAQ — 화면 섹션과 FAQPage 구조화 데이터가 같은 내용을 쓰도록 공유 */
export const FAQ_ITEMS = [
  {
    question: '회원가입이 필요한가요?',
    answer: '필요 없어요. 접속하면 바로 한국어 베트남어 번역기를 사용할 수 있어요.',
  },
  {
    question: '베트남어 사투리도 번역되나요?',
    answer:
      '네. 베트남어 지역 표현과 한국어 사투리를 구분해서 번역하고, 표준어와 다른 뉘앙스를 함께 알려드려요.',
  },
  {
    question: '베트남어 인사말도 번역할 수 있나요?',
    answer:
      '네. 안녕하세요 같은 인사말부터 일상 표현까지, 상황에 맞는 자연스러운 베트남어 표현으로 번역해요.',
  },
  {
    question: '채팅방 자동 번역은 어떻게 쓰나요?',
    answer:
      '채팅방을 만들어 링크를 공유하면, 한국어와 베트남어로 나눈 대화가 자동으로 상대 언어로 번역돼요.',
  },
  {
    question: 'KIIP 연습도 할 수 있나요?',
    answer: '네. 사회통합프로그램(KIIP) 연습 탭에서 한국어 학습을 함께 할 수 있어요.',
  },
  {
    question: '언제 사용하면 좋나요?',
    answer:
      '한국어 베트남어 번역, 베트남어 인사 표현 확인, 베트남 가족·친구와의 채팅 대화 번역이 필요할 때 언제든 무료로 이용하세요.',
  },
];

/** WebApplication JSON-LD — 홈페이지용 */
export function getAppJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: 'CoreRing',
    alternateName: '코어링 베트남어 번역기',
    applicationCategory: 'UtilitiesApplication',
    operatingSystem: 'Any',
    browserRequirements: 'Requires JavaScript',
    inLanguage: ['ko', 'vi'],
    description:
      '한국어와 베트남어를 양방향으로 번역하는 무료 번역기. 베트남 사투리·방언 번역, 채팅방 자동 번역, CorePhrase 표현 저장, KIIP 연습을 지원합니다.',
    url: BASE_URL,
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'KRW',
    },
    featureList: [
      '한국어 베트남어 양방향 번역',
      '베트남 사투리·방언 번역',
      '채팅방 자동 번역',
      'CorePhrase 표현 저장',
      'KIIP 연습',
    ],
  };
}

/** FAQPage JSON-LD — 홈페이지용 */
export function getFaqJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: FAQ_ITEMS.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.answer,
      },
    })),
  };
}

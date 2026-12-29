import type { Metadata, Viewport } from 'next';
import './globals.css';
import { getAppJsonLd, getFaqJsonLd } from '@/lib/seo/shared';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: '#111629',
};

const TITLE = '베트남어 번역기 CoreRing — 한국어 베트남어 무료 번역·사투리 지원';
const DESCRIPTION =
  '한국어를 베트남어로, 베트남어를 한국어로 즉시 번역하는 무료 번역기. 베트남 사투리·방언과 인사말 표현까지 반영하고, 채팅방 자동 번역과 KIIP 연습을 지원해요. 회원가입 없이 바로 사용하세요.';

export const metadata: Metadata = {
  manifest: '/manifest.json',
  metadataBase: new URL('https://corering.meesomall.co.kr'),
  title: TITLE,
  description: DESCRIPTION,
  keywords: [
    '베트남어 번역기',
    '한국어 베트남어 번역',
    '베트남어 번역',
    '무료 번역기',
    '베트남 사투리 번역',
    '베트남어 인사말',
    '채팅 번역',
    'KIIP',
    'CoreRing',
    '코어링',
  ],
  alternates: { canonical: 'https://corering.meesomall.co.kr' },
  verification: {
    other: {
      'naver-site-verification': '57ead1dc05530b32aff5966f73955a0a405896aa',
    },
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true },
  },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: 'https://corering.meesomall.co.kr',
    siteName: 'CoreRing',
    locale: 'ko_KR',
    alternateLocale: ['vi_VN'],
    type: 'website',
    images: [{ url: '/icons/icon-512.png', width: 512, height: 512, alt: 'CoreRing 코어링 베트남어 번역기' }],
  },
  twitter: {
    card: 'summary_large_image',
    images: ['/icons/icon-512.png'],
    title: TITLE,
    description: DESCRIPTION,
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'CORERING',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(getAppJsonLd()) }}
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(getFaqJsonLd()) }}
        />
        <script
          dangerouslySetInnerHTML={{
            __html: `if ('serviceWorker' in navigator) {
              window.addEventListener('load', function() {
                navigator.serviceWorker.register('/sw.js');
              });
            }`,
          }}
        />
        {children}
      </body>
    </html>
  );
}

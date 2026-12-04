import type { Metadata, Viewport } from 'next';
import './globals.css';
import { getAppJsonLd } from '@/lib/seo/shared';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: '#0a0a0a',
};

export const metadata: Metadata = {
  manifest: '/manifest.json',
  metadataBase: new URL('https://corering.vercel.app'),
  title: 'CoreRing 코어링 — 한국어 베트남어 번역기',
  description:
    '한국어 ↔ 베트남어 양방향 번역기. 사투리·방언까지 지원하고, 채팅방에서 대화를 자동 번역해요. 회원가입 없이 무료로 사용하세요.',
  alternates: { canonical: '/' },
  openGraph: {
    title: 'CoreRing — 한국어 베트남어 번역기 (사투리 지원)',
    description:
      '한국어와 베트남어를 자연스럽게 양방향 번역하고, 방언·사투리까지 반영해요. 무료 번역기와 채팅방 자동 번역을 사용해 보세요.',
    url: 'https://corering.vercel.app',
    type: 'website',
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

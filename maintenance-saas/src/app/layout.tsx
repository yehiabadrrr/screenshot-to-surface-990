import '@fontsource/alexandria/600.css';
import '@fontsource/alexandria/800.css';
import '@fontsource/noto-sans-arabic/400.css';
import '@fontsource/noto-sans-arabic/600.css';
import '@fontsource/noto-sans-arabic/700.css';
import './globals.css';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { productName } from '../lib/config';

export const generateMetadata = (): Metadata => ({ title: productName(), robots: { index: false, follow: false } });
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#0A3040' };
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ar" dir="rtl">
      <body>{children}</body>
    </html>
  );
}

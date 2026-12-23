import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Krikbuzz Live — The Thread',
  description: 'Mobile-first live cricket match centre with zero-loss replay, predictions, debates, and SQL-verified Ask the Match.',
  manifest: '/manifest.json',
};

export const viewport: Viewport = {
  themeColor: '#0b1412',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
      </body>
    </html>
  );
}

import type { Metadata } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import './globals.css';
import { Toaster } from '@/components/ui/sonner';

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

export const metadata: Metadata = {
  title: 'The Animated Casting Vault',
  description:
    'A research library of DC & Marvel animated characters — casting archetypes, 436 episodes, TVTropes DNA, story bibles and fan ratings, built as a writers\' room casting tool.',
  openGraph: {
    title: 'The Animated Casting Vault',
    description: '1,893 animated characters, typed constellations, trope DNA and story bibles — the casting desk for animated DC & Marvel.',
    type: 'website',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} min-h-screen bg-zinc-950 text-zinc-100 antialiased`}
      >
        {children}
        <Toaster position="bottom-right" />
      </body>
    </html>
  );
}

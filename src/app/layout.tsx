import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Toaster } from "@/components/ui/sonner";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "The Animated Casting Vault — Character Library for Story Writers",
  description:
    "Cast your next story from the animated multiverse: 1,500+ DC and Marvel animated characters with portraits, wiki-researched backstories, voice actors, and pro casting notes. Data from BehindTheVoiceActors.",
  keywords: ["character library", "story writing", "casting", "DC Animated Universe", "Batman TAS", "Justice League", "Spider-Man 1994", "voice actors", "writing resources"],
  authors: [{ name: "The Animated Casting Vault" }],
  icons: {
    // local vault mark — an external CDN favicon is a hard dependency the
    // tab icon should never carry (and breaks on air-gapped mirrors)
    icon: "/favicon.svg",
  },
  openGraph: {
    title: "The Animated Casting Vault",
    description: "A character casting library for story writers — browse the animated multiverse, read backstories, and build your cast.",
    siteName: "The Animated Casting Vault",
    type: "website",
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
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-background text-foreground`}
      >
        {children}
        {/* sonner drives every toast in the app (ui/toaster's Radix toaster had no callers) */}
        <Toaster theme="dark" position="bottom-right" />
      </body>
    </html>
  );
}

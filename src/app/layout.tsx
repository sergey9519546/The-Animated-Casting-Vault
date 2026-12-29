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
  title: "The Animated Casting Vault",
  description:
    "The animated casting vault: 1,893 researched characters, the trope codex, every story dossier and the voice department — all wired into one knowledge graph (the Brain) you can open from anywhere.",
  keywords: ["casting", "animated series", "characters", "tropes", "story bible", "knowledge graph", "voice actors"],
  authors: [{ name: "The Animated Casting Vault" }],
  icons: {
    // local vault mark — an external CDN favicon is a hard dependency the
    // tab icon should never carry (and breaks on air-gapped mirrors)
    icon: "/favicon.svg",
  },
  openGraph: {
    title: "The Animated Casting Vault",
    description: "Characters, tropes, stories and voices — one wired vault of animated-series knowledge.",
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

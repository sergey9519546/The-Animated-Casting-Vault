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
  title: "The Animated Casting Vault: DC Animated Universe Characters & Episode Guide",
  description:
    "The DC Animated Universe (plus Spider-Man 1994), fully cross-referenced: 1,889 characters with portraits and story bibles, 436 rated episodes with trope annotations, 776 voice actors, and the connections between them.",
  keywords: ["DC Animated Universe", "DCAU", "Batman TAS", "Justice League", "episode guide", "character library", "voice actors", "TV tropes", "Spider-Man 1994"],
  authors: [{ name: "The Animated Casting Vault" }],
  openGraph: {
    title: "The Animated Casting Vault",
    description: "The DC Animated Universe, cross-referenced: characters, rated episodes, tropes, and voice actors — and the connections between them.",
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
    // The vault is a permanently-dark product (every surface is designed
    // dark; sonner is forced to theme="dark"). The shadcn theme variables
    // activate via the .dark class — without it every var-dependent component
    // renders with light values on the dark UI (outline buttons came out
    // white-on-white with invisible labels). Static class: no light mode
    // exists, so no theme provider or hydration dance is needed.
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        {/* Next.js dev-tools badge (floating "N" button, bottom-left): it
            renders inside a <nextjs-portal> shadow root that survives
            devIndicators:false and gets stripped from the compiled Tailwind
            CSS — injected inline so the preview shows the product, not the
            framework */}
        <style dangerouslySetInnerHTML={{ __html: 'nextjs-portal{display:none !important}' }} />
      </head>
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

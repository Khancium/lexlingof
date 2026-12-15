import type { Metadata, Viewport } from "next";
import { Baloo_2, Nunito } from "next/font/google";
import "./globals.css";
import AuthProvider from "@/components/providers";

// Nunito is the closest freely-available match to Duolingo's rounded,
// friendly "Feather Bold" branding font -- self-hosted via next/font so it
// still works offline/without a runtime Google Fonts request.
const nunito = Nunito({
  subsets: ["latin"],
  weight: ["400", "600", "700", "800", "900"],
  variable: "--font-nunito",
});

// Baloo 2 is a chunky, rounded "poppy" display face used for headings/titles
// so the bold branding moments read even bolder than Nunito's body weight.
const baloo = Baloo_2({
  subsets: ["latin"],
  weight: ["600", "700", "800"],
  variable: "--font-baloo",
});

export const metadata: Metadata = {
  title: "Lexlingo",
  description: "Lexlingo web app",
  // iOS Safari doesn't reliably honor the web manifest's display mode, so
  // "Add to Home Screen" needs these dedicated tags to launch full-screen
  // (no Safari chrome) instead of opening a normal browser tab.
  appleWebApp: {
    capable: true,
    title: "Lexlingo",
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  themeColor: "#ff9f1c",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${nunito.variable} ${baloo.variable}`}>
      <head>
        {/* Older iOS only recognizes this Apple-prefixed tag (Next's
           metadata.appleWebApp only emits the newer, non-prefixed
           "mobile-web-app-capable") -- without it, "Add to Home Screen"
           falls back to opening inside Safari instead of full-screen. */}
        <meta name="apple-mobile-web-app-capable" content="yes" />
      </head>
      <body>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}

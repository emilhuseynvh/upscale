import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const display = Inter({ subsets: ["latin", "latin-ext"], variable: "--font-display", display: "swap" });
const stat = JetBrains_Mono({ subsets: ["latin", "latin-ext"], variable: "--font-stat", display: "swap" });

export const metadata: Metadata = {
  title: "Miqyas — TikTok üçün video",
  description: "Videonu TikTok üçün saniyələrə hazırla ki, yükləyəndə keyfiyyətini itirməsin.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#000000",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="az" className={`${display.variable} ${stat.variable}`}>
      <body className="bg-canvas text-fg min-h-dvh antialiased font-sans">{children}</body>
    </html>
  );
}

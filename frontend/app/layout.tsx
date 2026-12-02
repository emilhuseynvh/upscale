import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const grotesk = Inter({
  subsets: ["latin", "latin-ext"],
  variable: "--font-grotesk",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Miqyas — TikTok üçün video",
  description: "Videonu TikTok üçün saniyələrə hazırla ki, yükləyəndə keyfiyyətini itirməsin.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#101010",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="az" className={grotesk.variable}>
      <body className="bg-canvas text-fg min-h-dvh antialiased font-sans">{children}</body>
    </html>
  );
}

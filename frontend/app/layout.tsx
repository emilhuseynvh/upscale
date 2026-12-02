import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Miqyas — TikTok üçün video",
  description: "Videonu TikTok üçün saniyələrə hazırla ki, yükləyəndə keyfiyyətini itirməsin.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="az">
      <body className="bg-canvas text-fg min-h-dvh antialiased font-sans">{children}</body>
    </html>
  );
}

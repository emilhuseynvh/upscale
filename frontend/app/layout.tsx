import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Upscale - AI Video Upscaling",
  description: "Upload any video and upscale it to 4K using AI",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-gray-950 text-white min-h-screen">{children}</body>
    </html>
  );
}

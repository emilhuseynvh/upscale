import type { NextConfig } from "next";

// The AI engine and model are large and change only on deploy; let browsers keep them for a week.
const longCache = [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=86400" }];

const nextConfig: NextConfig = {
  output: "standalone",
  async rewrites() {
    return [{ source: "/api/:path*", destination: "http://127.0.0.1:3401/api/:path*" }];
  },
  async headers() {
    return [
      { source: "/ort/:path*", headers: longCache },
      { source: "/models/:path*", headers: longCache },
    ];
  },
};
export default nextConfig;

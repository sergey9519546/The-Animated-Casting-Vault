import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  /* config options here */
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
  // the floating Next.js dev-tools badge (bottom-left "N" button) read as a
  // logo in the preview — off in every environment
  devIndicators: false,
  // sandbox preview reaches the dev server via the gateway origin — silence
  // the cross-origin request warnings it logged on every load
  allowedDevOrigins: ["127.0.0.1", "localhost"],
};

export default nextConfig;

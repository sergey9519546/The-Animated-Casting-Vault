import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // distDir must stay INSIDE the project path: Turbopack (Next 16.1.3)
  // hard-rejects "../.next-vault" with "Invalid distDirRoot … should not
  // navigate out of the projectPath" and the dev server crash-loops. The old
  // out-of-tree trick (sync-immune cache) is no longer available; a local
  // .next just recompiles cold routes if the sandbox ever zaps it, which is
  // slow but never fatal.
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
  allowedDevOrigins: ["127.0.0.1", "localhost", "*.space-z.ai"],
};

export default nextConfig;

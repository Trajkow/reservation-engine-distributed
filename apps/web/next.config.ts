import path from "node:path";
import type { NextConfig } from "next";

// The gateway (not the old monolith). Rewrites are baked into the build (routes manifest), so in Docker this is a build arg.
const backendUrl = process.env.BACKEND_URL ?? "http://localhost:3000";

const nextConfig: NextConfig = {
  // Self-contained server for the Docker image (`node apps/web/server.js`).
  output: "standalone",
  // pnpm workspace: trace dependencies from the repository root.
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  // The browser tests (e2e/) run their own Next instance next to `npm run dev`; a separate dist dir keeps the two apart.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Same-origin API: the browser only talks to this app, so session cookies just work.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${backendUrl}/api/:path*` }];
  },
};

export default nextConfig;

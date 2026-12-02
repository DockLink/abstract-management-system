import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: true,
  partialPrefetching: true,
  // DEC-10 abstract book PDF: pdfmake runs from node_modules and reads its
  // bundled Roboto fonts from disk at runtime, so keep it unbundled and make
  // sure the font files ship with the export route.
  serverExternalPackages: ["pdfmake"],
  outputFileTracingIncludes: {
    "/api/v1/orgs/*/events/*/decisions/export/abstract-book": [
      "./node_modules/pdfmake/fonts/Roboto/**/*",
    ],
  },
  env: {
    // Expose server Supabase vars to the browser client when NEXT_PUBLIC_* are unset
    NEXT_PUBLIC_SUPABASE_URL:
      process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL,
    // Public key only. SUPABASE_SECRET_KEY must never be listed here.
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.SUPABASE_ANON_KEY,
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "**.supabase.co" },
      { protocol: "http", hostname: "127.0.0.1" },
      { protocol: "http", hostname: "localhost" },
    ],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

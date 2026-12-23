import type { NextConfig } from "next";

const isDevelopment = process.env.NODE_ENV === "development";

/** Reported by browsers, not enforced yet, until the reports show that nothing breaks. */
const plannedContentPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDevelopment ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://firebasestorage.googleapis.com https://storage.googleapis.com",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "frame-src 'self' blob:",
  `connect-src 'self'${isDevelopment ? " ws:" : ""}`,
  "report-uri /api/csp-report",
].join("; ");

const securityHeaders = [
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
  },
  { key: "Content-Security-Policy-Report-Only", value: plannedContentPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Browsers ignore this one on plain http, such as in the desktop app.
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
];

const nextConfig: NextConfig = {
  headers: async () => [{ source: "/:path*", headers: securityHeaders }],
  distDir: process.env.NEXT_DIST_DIR || ".next",
  output: "standalone",
    allowedDevOrigins: ['192.168.0.155','ais-dev-bu3qf3rlrnpndvycqxd7z2-304734861811.europe-west1.run.app'],
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "firebasestorage.googleapis.com",
      },
      {
        protocol: "https",
        hostname: "storage.googleapis.com",
      },
    ],
  },
  serverExternalPackages: [
    "firebase-admin",
    "knex",
    "@libsql/knex-libsql",
    "@libsql/sqlite3",
    "@libsql/client",
    "@libsql/isomorphic-fetch",
    "@libsql/hrana-client",
    "node-fetch",
    "sqlite3",
    "better-sqlite3",
    "mysql2",
    "bcryptjs",
  ],
};

export default nextConfig;

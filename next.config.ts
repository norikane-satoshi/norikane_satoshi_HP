import type { NextConfig } from "next";
import { generate } from "./scripts/i18n/source.cjs";

generate(__dirname);

const cspReportOnly = [
  "default-src 'self';",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.youtube.com https://static.line-scdn.net;",
  "style-src 'self' 'unsafe-inline';",
  "img-src 'self' data: blob: https:;",
  "font-src 'self' data:;",
  "connect-src 'self' https:;",
  "frame-src https://www.youtube.com https://www.youtube-nocookie.com;",
  "frame-ancestors 'none';",
  "base-uri 'self';",
  "form-action 'self';",
  "report-uri /api/csp-report;",
  "object-src 'none'",
].join(" ");

const noStoreHeaders = [
  {
    key: "Cache-Control",
    value: "no-store, no-cache, must-revalidate",
  },
];

const chatbotBuildId =
  process.env.NEXT_PUBLIC_CHATBOT_BUILD_ID ??
  process.env.VERCEL_GIT_COMMIT_SHA ??
  process.env.VERCEL_DEPLOYMENT_ID ??
  "local";

const nextConfig: NextConfig = {
  experimental: {
    globalNotFound: true,
  },
  allowedDevOrigins: ["127.0.0.1"],
  env: {
    NEXT_PUBLIC_CHATBOT_BUILD_ID: chatbotBuildId,
  },
  turbopack: {
    root: __dirname,
    rules: {
      "*.tsx": { loaders: ["./scripts/i18n/loader.cjs"] },
    },
  },
  webpack(config) {
    config.module.rules.push({ test: /\.tsx$/, enforce: "pre", exclude: /node_modules/, use: [{ loader: require.resolve("./scripts/i18n/loader.cjs") }] });
    return config;
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains; preload",
          },
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value:
              "camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), interest-cohort=()",
          },
          {
            key: "Content-Security-Policy-Report-Only",
            value: cspReportOnly,
          },
        ],
      },
      {
        source: "/admin/:path*",
        headers: noStoreHeaders,
      },
      {
        source: "/booking/edit/:path*",
        headers: noStoreHeaders,
      },
    ];
  },
};

export default nextConfig;

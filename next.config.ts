import type { NextConfig } from "next";

// Allow browser Auth only on the development stack's loopback origin.
const localSupabase = !process.env.VERCEL && process.env.NEXT_PUBLIC_SUPABASE_URL === 'http://127.0.0.1:54321'
  ? ' http://127.0.0.1:54321'
  : '';

const nextConfig: NextConfig = {
  // Keep the local instructions private and user-managed. Builds still use
  // Next.js's default security advisory policy.
  agentRules: false,
  ...(process.env.NODE_ENV === "development" && { experimental: { agentUpgrade: false } }),
  turbopack: { root: process.cwd() },
  reactStrictMode: true,
  poweredByHeader: false,
  // Runtime credentials come from the deployment environment.
  outputFileTracingExcludes: {
    '/*': [
      './.env*',
      './.local/**/*',
      './.vercel/.env*',
      './AGENTS*.md',
      './.git/**/*',
      './.agents/**/*',
      './.codex/**/*',
      './.vscode/**/*',
      './.cursor/**/*',
      './.mcp.json',
    ],
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '*.supabase.co',
      },
      {
        protocol: 'https',
        hostname: '*.supabase.in',
      },
      {
        protocol: 'https',
        hostname: 'lh3.googleusercontent.com',
      },
      {
        protocol: 'https',
        hostname: 'avatars.githubusercontent.com',
      },
    ],
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'X-DNS-Prefetch-Control',
            value: 'on'
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains; preload'
          },
          {
            key: 'X-Frame-Options',
            value: 'SAMEORIGIN'
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff'
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin'
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()'
          },
          {
            key: 'Cross-Origin-Opener-Policy',
            value: 'same-origin'
          },
          {
            key: 'Cross-Origin-Resource-Policy',
            value: 'same-site'
          },
          {
            key: 'Origin-Agent-Cluster',
            value: '?1'
          },
          {
            key: 'X-Permitted-Cross-Domain-Policies',
            value: 'none'
          },
          {
            key: 'Content-Security-Policy',
            value: `default-src 'self'; script-src 'self' 'unsafe-inline' https://js.stripe.com https://*.stripe.com; script-src-attr 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https:; font-src 'self'; connect-src 'self'${localSupabase} https://*.supabase.co https://*.supabase.in https://api.stripe.com https://*.stripe.com; frame-src https://js.stripe.com https://hooks.stripe.com https://checkout.stripe.com https://*.stripe.com https://www.youtube.com https://youtube.com https://www.youtube-nocookie.com; form-action 'self' https://checkout.stripe.com; frame-ancestors 'self'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests;`
          }
        ],
      },
    ];
  },
};

export default nextConfig;

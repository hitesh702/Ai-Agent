import type { NextConfig } from "next";

const isProduction = process.env.NODE_ENV === "production";

// App assets stay on our origin. Razorpay Checkout is the only third party:
// its script, payment frame, and API calls.
const razorpayScript = "https://checkout.razorpay.com https://cdn.razorpay.com";
const razorpayFrame = "https://api.razorpay.com https://checkout.razorpay.com";
const razorpayConnect =
  "https://api.razorpay.com https://checkout.razorpay.com https://lumberjack.razorpay.com https://lumberjack-cx.razorpay.com https://lumberjack-metrics.razorpay.com";

const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' ${razorpayScript}${isProduction ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline' https://checkout.razorpay.com",
  "img-src 'self' blob: data: https://cdn.razorpay.com",
  "font-src 'self' data: https://checkout.razorpay.com https://cdn.razorpay.com",
  "media-src 'self'",
  `connect-src 'self' ${razorpayConnect}${isProduction ? "" : " ws: wss:"}`,
  `frame-src ${razorpayFrame}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://api.razorpay.com https://checkout.razorpay.com",
  "frame-ancestors 'none'",
  ...(isProduction ? ["upgrade-insecure-requests"] : []),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value:
      'camera=(), microphone=(), geolocation=(), payment=(self "https://checkout.razorpay.com" "https://api.razorpay.com")',
  },
  ...(isProduction
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
    : []),
];

const nextConfig: NextConfig = {
  turbopack: {
    root: process.cwd(),
  },
  allowedDevOrigins: ["127.0.0.1"],
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/(.*)", headers: securityHeaders },
      {
        source: "/api/(.*)",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
    ];
  },
};

export default nextConfig;

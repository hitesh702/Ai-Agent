import type { NextConfig } from "next";

const isProduction = process.env.NODE_ENV === "production";

// Dashboard voice tests also connect to Vapi and Daily from the browser.
// The private Vapi key never leaves the server.
const razorpayScript = "https://checkout.razorpay.com https://cdn.razorpay.com";
const razorpayFrame = "https://api.razorpay.com https://checkout.razorpay.com";
const razorpayConnect =
  "https://api.razorpay.com https://checkout.razorpay.com https://lumberjack.razorpay.com https://lumberjack-cx.razorpay.com https://lumberjack-metrics.razorpay.com";
// Daily call-object hosts required by @vapi-ai/web. Each base domain is listed
// because a wildcard on one does not cover the fallback domains.
const dailyConnect = [
  "https://api.vapi.ai",
  "https://*.daily.co",
  "https://*.dailywebrtc.com",
  "https://*.dailywebrtc.net",
  "https://*.pluot.blue",
  "wss://*.daily.co",
  "wss://*.dailywebrtc.com",
  "wss://*.dailywebrtc.net",
].join(" ");
const dailyFrames = "https://*.daily.co https://*.dailywebrtc.com https://*.dailywebrtc.net";
const dailyScripts = "https://*.daily.co https://*.dailywebrtc.com https://*.dailywebrtc.net blob:";

const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' ${razorpayScript} ${dailyScripts}${isProduction ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline' https://checkout.razorpay.com",
  "img-src 'self' blob: data: https://cdn.razorpay.com",
  "font-src 'self' data: https://checkout.razorpay.com https://cdn.razorpay.com",
  "media-src 'self' blob:",
  `connect-src 'self' ${razorpayConnect} ${dailyConnect}${isProduction ? "" : " ws://localhost:3000 ws://127.0.0.1:3000"}`,
  `frame-src 'self' ${razorpayFrame} ${dailyFrames}`,
  "worker-src 'self' blob:",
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
      'camera=(), microphone=(self), geolocation=(), payment=(self "https://checkout.razorpay.com" "https://api.razorpay.com")',
  },
  ...(isProduction
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
    : []),
];

const nextConfig: NextConfig = {
  turbopack: {
    root: process.cwd(),
  },
  allowedDevOrigins: ["127.0.0.1", "viselike-unpack-aqueduct.ngrok-free.dev"],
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

import type { NextConfig } from "next";

// Kept deliberately permissive where the app genuinely needs it (inline
// scripts/styles for Next.js hydration and styled-jsx, third-party image
// `<img>` sources in the admin Openverse/Wikimedia pickers which aren't run
// through next/image) -- the goal here is defense-in-depth against
// exfiltration if an XSS ever lands (connect-src/media-src stop it from
// phoning home or streaming data to an attacker-controlled origin), not a
// zero-inline-script lockdown, which would need a nonce-based rework this
// pass didn't attempt.
const apiOrigin = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";
const csp = [
  "default-src 'self'",
  // cdnjs.buymeacoffee.com is the Mission page's donation widget script
  // (next/script); buymeacoffee.com itself is where that widget's button
  // opens its checkout iframe/popup.
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdnjs.buymeacoffee.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "frame-src 'self' https://www.buymeacoffee.com",
  // blob: covers every locally-generated preview before upload -- a fresh
  // mic recording (audio-recorder.tsx), a cropped image (image-cropper.tsx),
  // and a picked-but-not-yet-posted forum image (forum-post-composer.tsx)
  // are all played/shown from a local URL.createObjectURL(...) blob, which
  // img-src/media-src must allow or the browser silently refuses to load it.
  "img-src 'self' data: blob: https:",
  "font-src 'self' https://fonts.gstatic.com data:",
  `connect-src 'self' ${apiOrigin} https://www.buymeacoffee.com`,
  "media-src 'self' blob: https://*.r2.cloudflarestorage.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

const nextConfig: NextConfig = {
  images: {
    // Concept/scene images live in Supabase Storage -- letting next/image
    // optimize them means even already-uploaded full-resolution originals
    // get resized/re-encoded on the fly for the small thumbnails they're
    // actually shown at, instead of shipping the original bytes.
    //
    // Pinned to this project's exact hostname, not "*.supabase.co" -- the
    // wildcard matched every Supabase project on the internet, turning
    // /_next/image into a free, unauthenticated image-resize proxy for
    // anyone: an attacker could upload a large image to their own throwaway
    // Supabase project and request it through this app's own /_next/image
    // endpoint, at this app's expense (compute, and Vercel's own image-
    // optimization billing), with no data exposed either way.
    remotePatterns: [{ protocol: "https", hostname: "sjtyihpbrcrtlafxwedg.supabase.co", pathname: "/storage/v1/object/public/**" }],
  },

  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;

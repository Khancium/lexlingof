import type { MetadataRoute } from "next";

// Lets a user "Add to Home Screen" on Android/iOS and get a real app icon
// that launches straight into Lexlingo full-screen (no browser chrome),
// like any other installed app.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Lexlingo",
    short_name: "Lexlingo",
    description: "Document, translate, and preserve under-documented languages together.",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#ff9f1c",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      // "maskable" lets Android crop/pad the icon into its own shape
      // (circle, squircle, etc.) instead of showing it on a mismatched
      // background -- same source image works since it's a full-bleed fill.
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}

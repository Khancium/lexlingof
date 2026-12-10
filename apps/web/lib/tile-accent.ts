// Rotating accent color for same-shaped tile grids (category/topic pickers)
// so a list of white cards doesn't read as one monochrome block -- matches
// the varied per-tile accent colors in the reference course-app design.
// Literal class strings (not a template built from the token name) because
// Tailwind's JIT scanner only picks up classes it can see verbatim in source.
const TILE_ACCENT_BG = ["bg-brand", "bg-secondary", "bg-accent", "bg-gem", "bg-gold"] as const;

export function tileAccentBg(index: number): string {
  return TILE_ACCENT_BG[index % TILE_ACCENT_BG.length];
}

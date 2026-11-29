/**
 * Picks an emoji for a category that was never given one explicitly --
 * applies to every admin create-category path (single, bulk-by-name, and the
 * implicit category created mid bulk-concept-import when a pasted/uploaded
 * row names a category that doesn't exist yet). Curated exact names first
 * (covers the whole seeded taxonomy), then a keyword fallback for a name
 * this map has never seen, then a generic last resort.
 */
const EXACT_ICON_BY_NAME: Record<string, string> = {
  nature: "🌿",
  clothing: "👗",
  tools: "🔧",
  places: "📍",
  emotions: "😊",
  body: "🫀",
  weather: "🌤️",
  agriculture: "🌾",
  colors: "🎨",
  culture: "🎭",
  education: "📚",
  professions: "👨‍💼",
  jewelry: "💍",
  housekeeping: "🧹",
  vehicles: "🚗",
  "nature & outdoors": "🏞️",
  agricultural: "🚜",
  "religious & spiritual": "🕌",
  mammals: "🐘",
  birds: "🐦",
  reptiles: "🦎",
  amphibians: "🐸",
  insects: "🐜",
  arachnids: "🕷️",
  myriapods: "🐛",
  fish: "🐟",
  "domestic animals": "🐕",
  fruits: "🍎",
  vegetables: "🥕",
  "body parts": "🦴",
  numbers: "🔢",
  nuts: "🌰",
  kitchenware: "🍳",
  weapons: "⚔️",
  furniture: "🛋️",
  animals: "🐾",
  food: "🍽️",
  household: "🏠",
  transport: "🚗",
  actions: "🏃",
  health: "🏥",
  objects: "📦",
  people: "🧑",
};

/** Checked in order against the lowercased name -- first keyword match wins. */
const KEYWORD_ICONS: [string, string][] = [
  ["bird", "🐦"],
  ["fish", "🐟"],
  ["insect", "🐜"],
  ["spider", "🕷️"],
  ["arachnid", "🕷️"],
  ["reptile", "🦎"],
  ["amphibian", "🐸"],
  ["mammal", "🐘"],
  ["animal", "🐾"],
  ["fruit", "🍎"],
  ["vegetable", "🥕"],
  ["nut", "🌰"],
  ["number", "🔢"],
  ["weapon", "⚔️"],
  ["sword", "⚔️"],
  ["gun", "🔫"],
  ["rifle", "🔫"],
  ["pistol", "🔫"],
  ["bow", "🏹"],
  ["vehicle", "🚗"],
  ["transport", "🚗"],
  ["car", "🚗"],
  ["furniture", "🛋️"],
  ["jewelry", "💍"],
  ["jewellery", "💍"],
  ["kitchen", "🍳"],
  ["house", "🏠"],
  ["cloth", "👗"],
  ["tool", "🔧"],
  ["place", "📍"],
  ["emotion", "😊"],
  ["weather", "🌤️"],
  ["agricult", "🌾"],
  ["color", "🎨"],
  ["colour", "🎨"],
  ["culture", "🎭"],
  ["education", "📚"],
  ["profession", "👨‍💼"],
  ["religio", "🕌"],
  ["spirit", "🕌"],
  ["nature", "🌿"],
  ["plant", "🌱"],
  ["tree", "🌳"],
  ["flower", "🌸"],
  ["food", "🍽️"],
  ["body", "🫀"],
  ["health", "🏥"],
  ["action", "🏃"],
  ["people", "🧑"],
];

export function guessCategoryIcon(nameEnglish: string): string {
  const key = nameEnglish.trim().toLowerCase();
  const exact = EXACT_ICON_BY_NAME[key];
  if (exact) return exact;

  for (const [keyword, icon] of KEYWORD_ICONS) {
    if (key.includes(keyword)) return icon;
  }
  return "📦";
}

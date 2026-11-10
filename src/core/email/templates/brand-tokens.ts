// Mirrors the collabute.ai landing design (pearl paper, purple ink, Fraunces
// headlines). Email clients can't read CSS variables, so values are inlined.
export const BRAND_NAME = 'Collabute';

export const BRAND_URL = 'https://collabute.ai';

export const BRAND_ASSETS = {
  logo: `${BRAND_URL}/logo.png`,
  // Lone tree on pearl dunes; ~105 KB, safe for an email header.
  calmHero: `${BRAND_URL}/assets/about-hero.jpg`,
  // Stepping stones to an island; the collabute.ai/switch hero, ~140 KB.
  switchHero: `${BRAND_URL}/assets/switch-hero.jpg`,
} as const;

// Apple Mail and iOS load the web fonts; Gmail and Outlook fall back.
export const BRAND_FONTS = {
  href: 'https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400;1,9..144,360&family=Geist:wght@400;500;600&display=swap',
  display: "Fraunces, Georgia, 'Times New Roman', serif",
  sans: "Geist, -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif",
} as const;

export const BRAND = {
  background: '#efe8f2',
  surface: '#fbf9fc',
  foreground: '#2b2333',
  body: '#3d3446',
  muted: '#7a6f85',
  border: '#e2d9e8',
  primary: '#0d0d0d',
  accent: '#6b3fa0',
  success: '#16a34a',
  warning: '#d97706',
  recording: '#dc2626',
} as const;

import { AnimalKind } from '../game/SkaterAvatar';

/**
 * High-craft 3D rendered Stitch portraits for each selectable Arctic skater.
 */
export const ANIMAL_PORTRAIT_URLS: Record<AnimalKind, string> = {
  penguin: '/skaters/penguin.jpg',
  polar_bear: '/skaters/polar_bear.jpg',
  seal: '/skaters/seal.jpg',
  reindeer: '/skaters/reindeer.jpg',
  arctic_fox: '/skaters/arctic_fox.jpg',
  arctic_wolf: '/skaters/arctic_wolf.jpg',
  arctic_bunny: '/skaters/arctic_bunny.jpg',
  arctic_owl: '/skaters/arctic_owl.jpg',
};

export const MODE_THUMB_URLS = {
  solo: '/modes/solo.jpg',
  party: '/modes/party.jpg',
} as const;

export function createModeThumbElement(
  mode: keyof typeof MODE_THUMB_URLS,
  alt: string
): HTMLElement {
  const img = document.createElement('img');
  img.src = MODE_THUMB_URLS[mode];
  img.alt = alt;
  img.decoding = 'async';
  img.draggable = false;
  img.className = 'skater-portrait-img';
  img.addEventListener(
    'error',
    () => {
      const parent = img.parentElement;
      if (parent) {
        const fallbackKind: AnimalKind = mode === 'solo' ? 'penguin' : 'polar_bear';
        parent.innerHTML = ANIMAL_PORTRAIT_SVGS[fallbackKind];
      }
    },
    { once: true }
  );
  return img;
}

/**
 * Creates a portrait <img> element for the given animal skater with automatic
 * fallback to the inline SVG portrait if the image fails to load.
 */
export function createAnimalPortraitElement(
  kind: AnimalKind,
  alt: string
): HTMLElement {
  const img = document.createElement('img');
  img.src = ANIMAL_PORTRAIT_URLS[kind];
  img.alt = alt;
  img.decoding = 'async';
  img.draggable = false;
  img.className = 'skater-portrait-img';
  img.addEventListener(
    'error',
    () => {
      const parent = img.parentElement;
      if (parent) {
        parent.innerHTML = ANIMAL_PORTRAIT_SVGS[kind];
      }
    },
    { once: true }
  );
  return img;
}

/**
 * Handcrafted Nordic winter SVG profile portraits for each selectable animal skater (fallback).
 */
export const ANIMAL_PORTRAIT_SVGS: Record<AnimalKind, string> = {
  penguin: `
    <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <radialGradient id="bg-pen" cx="50%" cy="38%" r="65%">
          <stop offset="0%" stop-color="#28476b"/>
          <stop offset="100%" stop-color="#0f1e30"/>
        </radialGradient>
      </defs>
      <circle cx="32" cy="32" r="30" fill="url(#bg-pen)"/>
      <!-- Body & flippers -->
      <ellipse cx="32" cy="49" rx="19" ry="16" fill="#172436"/>
      <ellipse cx="32" cy="51" rx="12" ry="13" fill="#f1f7fd"/>
      <!-- Head -->
      <circle cx="32" cy="28" r="15" fill="#172436"/>
      <!-- White face cheeks -->
      <ellipse cx="26.5" cy="30" rx="6.2" ry="7.2" fill="#f1f7fd"/>
      <ellipse cx="37.5" cy="30" rx="6.2" ry="7.2" fill="#f1f7fd"/>
      <!-- Scarf -->
      <rect x="19" y="38.5" width="26" height="5.5" rx="2.75" fill="#7dd3fc"/>
      <rect x="37" y="42" width="5.5" height="9" rx="2.4" fill="#38bdf8"/>
      <!-- Eyes -->
      <circle cx="26" cy="27.5" r="2.2" fill="#0d1726"/>
      <circle cx="38" cy="27.5" r="2.2" fill="#0d1726"/>
      <circle cx="26.7" cy="26.8" r="0.7" fill="#ffffff"/>
      <circle cx="38.7" cy="26.8" r="0.7" fill="#ffffff"/>
      <!-- Golden beak -->
      <path d="M28 31.5 L36 31.5 L32 36.8 Z" fill="#f59e0b"/>
    </svg>
  `,
  polar_bear: `
    <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <radialGradient id="bg-bear" cx="50%" cy="38%" r="65%">
          <stop offset="0%" stop-color="#2b4c6f"/>
          <stop offset="100%" stop-color="#0f1e30"/>
        </radialGradient>
      </defs>
      <circle cx="32" cy="32" r="30" fill="url(#bg-bear)"/>
      <!-- Round ears -->
      <circle cx="19" cy="18.5" r="6.5" fill="#eef5fc"/>
      <circle cx="45" cy="18.5" r="6.5" fill="#eef5fc"/>
      <circle cx="19" cy="19" r="3.4" fill="#cbdceb"/>
      <circle cx="45" cy="19" r="3.4" fill="#cbdceb"/>
      <!-- Broad shoulders -->
      <ellipse cx="32" cy="51" rx="21" ry="15" fill="#eef5fc"/>
      <!-- Head -->
      <circle cx="32" cy="30" r="16.5" fill="#f4f9ff"/>
      <!-- Snout -->
      <ellipse cx="32" cy="34.5" rx="7.8" ry="6" fill="#dce9f5"/>
      <!-- Scarf -->
      <rect x="17" y="42" width="30" height="5.5" rx="2.75" fill="#7dd3fc"/>
      <!-- Eyes & button nose -->
      <circle cx="25.2" cy="27.5" r="2.1" fill="#0f172a"/>
      <circle cx="38.8" cy="27.5" r="2.1" fill="#0f172a"/>
      <circle cx="25.9" cy="26.8" r="0.65" fill="#ffffff"/>
      <circle cx="39.5" cy="26.8" r="0.65" fill="#ffffff"/>
      <ellipse cx="32" cy="32.8" rx="3.4" ry="2.4" fill="#111827"/>
    </svg>
  `,
  seal: `
    <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <radialGradient id="bg-seal" cx="50%" cy="38%" r="65%">
          <stop offset="0%" stop-color="#274b6b"/>
          <stop offset="100%" stop-color="#0f1e30"/>
        </radialGradient>
      </defs>
      <circle cx="32" cy="32" r="30" fill="url(#bg-seal)"/>
      <!-- Plump silvery body -->
      <ellipse cx="32" cy="49" rx="19" ry="14" fill="#d7e4f0"/>
      <!-- Rounded seal head -->
      <ellipse cx="32" cy="30.5" rx="16" ry="14.5" fill="#e6f0f8"/>
      <!-- Cheek puffs -->
      <circle cx="28.3" cy="34.5" r="4.6" fill="#f7fbff"/>
      <circle cx="35.7" cy="34.5" r="4.6" fill="#f7fbff"/>
      <!-- Big glossy eyes -->
      <circle cx="24.8" cy="28" r="2.8" fill="#0f172a"/>
      <circle cx="39.2" cy="28" r="2.8" fill="#0f172a"/>
      <circle cx="25.8" cy="27" r="0.95" fill="#ffffff"/>
      <circle cx="40.2" cy="27" r="0.95" fill="#ffffff"/>
      <!-- Nose & whiskers -->
      <ellipse cx="32" cy="32.2" rx="2.8" ry="2" fill="#111827"/>
      <path d="M16 33 L23 34 M16 36.5 L23 36 M48 33 L41 34 M48 36.5 L41 36" stroke="#7c98b3" stroke-width="1.4" stroke-linecap="round"/>
      <!-- Scarf -->
      <rect x="18" y="42.5" width="28" height="5" rx="2.5" fill="#7dd3fc"/>
    </svg>
  `,
  reindeer: `
    <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <radialGradient id="bg-deer" cx="50%" cy="38%" r="65%">
          <stop offset="0%" stop-color="#35465e"/>
          <stop offset="100%" stop-color="#111d2d"/>
        </radialGradient>
      </defs>
      <circle cx="32" cy="32" r="30" fill="url(#bg-deer)"/>
      <!-- Antlers -->
      <path d="M24 22 L19 10 M21 15 L15 13 M22 17 L25 12" stroke="#dfd4c3" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M40 22 L45 10 M43 15 L49 13 M42 17 L39 12" stroke="#dfd4c3" stroke-width="2.6" stroke-linecap="round"/>
      <!-- Ears -->
      <ellipse cx="17.5" cy="27" rx="5.5" ry="3.1" transform="rotate(-20 17.5 27)" fill="#8b5e3c"/>
      <ellipse cx="46.5" cy="27" rx="5.5" ry="3.1" transform="rotate(20 46.5 27)" fill="#8b5e3c"/>
      <!-- Neck & chest -->
      <ellipse cx="32" cy="52" rx="17" ry="13" fill="#8b5e3c"/>
      <ellipse cx="32" cy="52" rx="10" ry="10" fill="#eadbc8"/>
      <!-- Head & muzzle -->
      <ellipse cx="32" cy="33" rx="13.5" ry="12.5" fill="#8b5e3c"/>
      <ellipse cx="32" cy="38" rx="8.2" ry="6.2" fill="#cfa886"/>
      <!-- Scarf -->
      <rect x="20" y="43.5" width="24" height="5" rx="2.5" fill="#7dd3fc"/>
      <!-- Eyes & glowing red nose -->
      <circle cx="26.5" cy="31" r="2.1" fill="#0f172a"/>
      <circle cx="37.5" cy="31" r="2.1" fill="#0f172a"/>
      <circle cx="27.1" cy="30.3" r="0.65" fill="#ffffff"/>
      <circle cx="38.1" cy="30.3" r="0.65" fill="#ffffff"/>
      <circle cx="32" cy="36.8" r="3.3" fill="#f43f5e"/>
      <circle cx="31" cy="35.8" r="0.95" fill="#fda4af"/>
    </svg>
  `,
  arctic_fox: `
    <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <radialGradient id="bg-fox" cx="50%" cy="38%" r="65%">
          <stop offset="0%" stop-color="#2c4d73"/>
          <stop offset="100%" stop-color="#0f1e30"/>
        </radialGradient>
      </defs>
      <circle cx="32" cy="32" r="30" fill="url(#bg-fox)"/>
      <!-- Pointed ears -->
      <path d="M18 28 L16 11 L29 20 Z" fill="#f6fbff"/>
      <path d="M46 28 L48 11 L35 20 Z" fill="#f6fbff"/>
      <path d="M19.5 24 L18.5 15 L26 20.5 Z" fill="#c7dff4"/>
      <path d="M44.5 24 L45.5 15 L38 20.5 Z" fill="#c7dff4"/>
      <!-- Fluffy chest -->
      <ellipse cx="32" cy="52" rx="17" ry="13" fill="#edf6fd"/>
      <!-- Sleek fox head -->
      <path d="M17 31 C17 22 24 18 32 18 C40 18 47 22 47 31 C47 38 38 42.5 32 43.5 C26 42.5 17 38 17 31 Z" fill="#f8fcff"/>
      <!-- Scarf -->
      <rect x="20" y="43" width="24" height="5" rx="2.5" fill="#7dd3fc"/>
      <!-- Eyes & sleek dark nose -->
      <circle cx="25.5" cy="30" r="2.1" fill="#0f172a"/>
      <circle cx="38.5" cy="30" r="2.1" fill="#0f172a"/>
      <circle cx="26.2" cy="29.3" r="0.65" fill="#ffffff"/>
      <circle cx="39.2" cy="29.3" r="0.65" fill="#ffffff"/>
      <path d="M29.4 36.4 L34.6 36.4 L32 39.4 Z" fill="#0f172a"/>
    </svg>
  `,
  arctic_wolf: `
    <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <radialGradient id="bg-wolf" cx="50%" cy="38%" r="65%">
          <stop offset="0%" stop-color="#334c6b"/>
          <stop offset="100%" stop-color="#0d1929"/>
        </radialGradient>
      </defs>
      <circle cx="32" cy="32" r="30" fill="url(#bg-wolf)"/>
      <!-- Upright silver wolf ears with dark tips -->
      <path d="M17 28 L16 10 L29 20 Z" fill="#7d90a8"/>
      <path d="M47 28 L48 10 L35 20 Z" fill="#7d90a8"/>
      <path d="M16.5 16 L16 10 L21.5 14 Z" fill="#3a4c63"/>
      <path d="M47.5 16 L48 10 L42.5 14 Z" fill="#3a4c63"/>
      <path d="M19 24 L18.5 16 L25.5 21 Z" fill="#cbd8e8"/>
      <path d="M45 24 L45.5 16 L38.5 21 Z" fill="#cbd8e8"/>
      <!-- Broad wolf ruff & shoulders -->
      <ellipse cx="32" cy="52" rx="19" ry="14" fill="#7d90a8"/>
      <ellipse cx="32" cy="52" rx="12" ry="11" fill="#eef4fa"/>
      <!-- Wolf head with silver crown & snowy cheek mask -->
      <path d="M15.5 31 C15.5 21 23 17.5 32 17.5 C41 17.5 48.5 21 48.5 31 C48.5 38.5 40 43.5 32 44.5 C24 43.5 15.5 38.5 15.5 31 Z" fill="#7d90a8"/>
      <!-- Snowy cheek & muzzle mask -->
      <path d="M17.5 32.5 C19 28 24 28.5 28.5 31.5 L32 29.5 L35.5 31.5 C40 28.5 45 28 46.5 32.5 C45.5 39 38.5 43.2 32 44 C25.5 43.2 18.5 39 17.5 32.5 Z" fill="#eff6fc"/>
      <!-- Scarf -->
      <rect x="19" y="43.5" width="26" height="5" rx="2.5" fill="#7dd3fc"/>
      <!-- Piercing icy-gold eyes & dark wolf nose -->
      <circle cx="25" cy="29.5" r="2.3" fill="#0f172a"/>
      <circle cx="39" cy="29.5" r="2.3" fill="#0f172a"/>
      <circle cx="25.7" cy="28.7" r="0.75" fill="#bae6fd"/>
      <circle cx="39.7" cy="28.7" r="0.75" fill="#bae6fd"/>
      <ellipse cx="32" cy="36.2" rx="3.5" ry="2.4" fill="#111827"/>
    </svg>
  `,
  arctic_bunny: `
    <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <radialGradient id="bg-bunny" cx="50%" cy="38%" r="65%">
          <stop offset="0%" stop-color="#355278"/>
          <stop offset="100%" stop-color="#0f1e30"/>
        </radialGradient>
      </defs>
      <circle cx="32" cy="32" r="30" fill="url(#bg-bunny)"/>
      <!-- Tall upright snow-hare ears with frosty tips & blush interiors -->
      <ellipse cx="23.5" cy="17.5" rx="4.6" ry="12.5" transform="rotate(-9 23.5 17.5)" fill="#f8fcff"/>
      <ellipse cx="40.5" cy="17.5" rx="4.6" ry="12.5" transform="rotate(9 40.5 17.5)" fill="#f8fcff"/>
      <ellipse cx="23.7" cy="18.2" rx="2.3" ry="8.2" transform="rotate(-9 23.7 18.2)" fill="#fbcfe8"/>
      <ellipse cx="40.3" cy="18.2" rx="2.3" ry="8.2" transform="rotate(9 40.3 18.2)" fill="#fbcfe8"/>
      <!-- Plump bunny shoulders -->
      <ellipse cx="32" cy="53" rx="18" ry="12" fill="#f1f7fd"/>
      <!-- Chubby round bunny head -->
      <ellipse cx="32" cy="35" rx="15.5" ry="13" fill="#ffffff"/>
      <!-- Rosy blush cheeks -->
      <ellipse cx="22.5" cy="37.5" rx="3.2" ry="2" fill="#fda4af" opacity="0.75"/>
      <ellipse cx="41.5" cy="37.5" rx="3.2" ry="2" fill="#fda4af" opacity="0.75"/>
      <!-- Scarf -->
      <rect x="19" y="45" width="26" height="4.8" rx="2.4" fill="#7dd3fc"/>
      <!-- Big sparkling chibi eyes & tiny pink button nose -->
      <circle cx="26" cy="33.2" r="2.4" fill="#0f172a"/>
      <circle cx="38" cy="33.2" r="2.4" fill="#0f172a"/>
      <circle cx="26.8" cy="32.4" r="0.8" fill="#ffffff"/>
      <circle cx="38.8" cy="32.4" r="0.8" fill="#ffffff"/>
      <ellipse cx="32" cy="37.2" rx="2.3" ry="1.6" fill="#fb7185"/>
    </svg>
  `,
  arctic_owl: `
    <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <radialGradient id="bg-owl" cx="50%" cy="38%" r="65%">
          <stop offset="0%" stop-color="#2e4a6d"/>
          <stop offset="100%" stop-color="#0d1a2c"/>
        </radialGradient>
      </defs>
      <circle cx="32" cy="32" r="30" fill="url(#bg-owl)"/>
      <!-- Plump snowy owl shoulders with charcoal feather speckles -->
      <ellipse cx="32" cy="51" rx="20" ry="14" fill="#f1f7fd"/>
      <rect x="20" y="48" width="4" height="2" rx="1" fill="#475569" opacity="0.65"/>
      <rect x="40" y="48" width="4" height="2" rx="1" fill="#475569" opacity="0.65"/>
      <rect x="29" y="52" width="6" height="2" rx="1" fill="#475569" opacity="0.55"/>
      <!-- Soft feather ear tufts -->
      <path d="M18 22 L15 13 L25 18 Z" fill="#eef5fc"/>
      <path d="M46 22 L49 13 L39 18 Z" fill="#eef5fc"/>
      <!-- Round snowy owl head -->
      <ellipse cx="32" cy="30" rx="16.5" ry="14.5" fill="#f8fcff"/>
      <!-- Subtle crown speckles -->
      <rect x="26" y="18.5" width="3.5" height="1.8" rx="0.9" fill="#64748b" opacity="0.65"/>
      <rect x="34.5" y="18.5" width="3.5" height="1.8" rx="0.9" fill="#64748b" opacity="0.65"/>
      <!-- Heart-shaped facial disc -->
      <circle cx="25.5" cy="30.5" r="7.5" fill="#ffffff" stroke="#cbdceb" stroke-width="1"/>
      <circle cx="38.5" cy="30.5" r="7.5" fill="#ffffff" stroke="#cbdceb" stroke-width="1"/>
      <!-- Scarf -->
      <rect x="19" y="41.5" width="26" height="5" rx="2.5" fill="#7dd3fc"/>
      <!-- Glowing golden-amber owl eyes -->
      <circle cx="25.5" cy="30" r="4.2" fill="#fbbf24"/>
      <circle cx="38.5" cy="30" r="4.2" fill="#fbbf24"/>
      <circle cx="25.5" cy="30" r="2.4" fill="#0f172a"/>
      <circle cx="38.5" cy="30" r="2.4" fill="#0f172a"/>
      <circle cx="26.4" cy="29.1" r="0.85" fill="#ffffff"/>
      <circle cx="39.4" cy="29.1" r="0.85" fill="#ffffff"/>
      <!-- Cute hooked beak -->
      <path d="M29.4 33.2 L34.6 33.2 L32 37.8 Z" fill="#f59e0b"/>
    </svg>
  `,
};

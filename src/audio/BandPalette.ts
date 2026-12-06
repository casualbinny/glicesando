import { BandValues } from './AudioAnalyzer';

export type BandKey = keyof BandValues;

export interface RainbowBandInfo {
  index: number;
  key: BandKey;
  label: string;
  colorName: string;
  minHz: number;
  maxHz: number;
  /** Bold vivid rainbow CSS color for clear visual distinction & fire aura */
  cssColor: string;
  /** Soft pastel-white tint CSS color for frosted inner profile */
  pastelCss: string;
  /** Bright glow CSS color */
  glowCss: string;
  /** Bold Three.js hex color for flame particles, outer halo & orb rim */
  hex: number;
  /** Whiter frosty inner core hex color */
  coreHex: number;
  /** Figure skating move awarded for 7 of this color */
  trickName: string;
}

/**
 * 7 frequency sub-bands mapped to bold ROYGBIV flame colors paired with frosty-white cores.
 */
export const RAINBOW_BANDS: readonly RainbowBandInfo[] = [
  {
    index: 0,
    key: 'subBass',
    label: 'Sub Bass',
    colorName: 'RED',
    minHz: 20,
    maxHz: 60,
    cssColor: '#ff2e4c',
    pastelCss: '#ff9aa8',
    glowCss: 'rgba(255, 46, 76, 0.9)',
    hex: 0xff2e4c,
    coreHex: 0xffeef0,
    trickName: 'Crimson Spiral',
  },
  {
    index: 1,
    key: 'midBass',
    label: 'Mid Bass',
    colorName: 'ORANGE',
    minHz: 60,
    maxHz: 250,
    cssColor: '#ff7a14',
    pastelCss: '#ffc28f',
    glowCss: 'rgba(255, 122, 20, 0.9)',
    hex: 0xff7a14,
    coreHex: 0xfff3e6,
    trickName: 'Ember Camel Spin',
  },
  {
    index: 2,
    key: 'lowMids',
    label: 'Low Mids',
    colorName: 'YELLOW',
    minHz: 250,
    maxHz: 500,
    cssColor: '#ffd91a',
    pastelCss: '#fff3a8',
    glowCss: 'rgba(255, 217, 26, 0.9)',
    hex: 0xffd91a,
    coreHex: 0xfffde6,
    trickName: 'Sunflare Ina Bauer',
  },
  {
    index: 3,
    key: 'centerMids',
    label: 'Center Mids',
    colorName: 'GREEN',
    minHz: 500,
    maxHz: 2000,
    cssColor: '#18e070',
    pastelCss: '#a8f7cb',
    glowCss: 'rgba(24, 224, 112, 0.9)',
    hex: 0x18e070,
    coreHex: 0xeafff2,
    trickName: 'Emerald Lutz Leap',
  },
  {
    index: 4,
    key: 'upperMids',
    label: 'Upper Mids',
    colorName: 'BLUE',
    minHz: 2000,
    maxHz: 4000,
    cssColor: '#18a8ff',
    pastelCss: '#a8dfff',
    glowCss: 'rgba(24, 168, 255, 0.9)',
    hex: 0x18a8ff,
    coreHex: 0xeaf7ff,
    trickName: 'Glacier Triple Axel',
  },
  {
    index: 5,
    key: 'presence',
    label: 'Presence',
    colorName: 'PURPLE',
    minHz: 4000,
    maxHz: 7000,
    cssColor: '#8b4dff',
    pastelCss: '#cfb8ff',
    glowCss: 'rgba(139, 77, 255, 0.9)',
    hex: 0x8b4dff,
    coreHex: 0xf4edff,
    trickName: 'Nebula Biellmann',
  },
  {
    index: 6,
    key: 'brilliance',
    label: 'Brilliance',
    colorName: 'PINK',
    minHz: 7000,
    maxHz: 16000,
    cssColor: '#ff5cb8',
    pastelCss: '#ffc2e4',
    glowCss: 'rgba(255, 92, 184, 0.9)',
    hex: 0xff5cb8,
    coreHex: 0xfff0f8,
    trickName: 'Sakura Hydroblade',
  },
] as const;

export const ULTIMATE_TRICK_NAME = 'Aurora Prism Finale';

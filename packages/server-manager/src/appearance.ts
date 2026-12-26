import { execFileSync } from 'node:child_process';
import { relativeLuminance, isValidCustomTheme, type AppSettings, type CustomTheme } from '@noma/shared';

export interface AppearanceColors {
  background: string;
  surface: string;
  surfaceAlt: string;
  text: string;
  muted: string;
  border: string;
  primary: string;
  onPrimary: string;
  error: string;
  success: string;
  warn: string;
}

export interface RemoteAppearance {
  mode: 'dark' | 'light';
  dark: boolean;
  theme: AppSettings['theme'];
  accent: string;
  activeCustomThemeId: string | null;
  activeCustomTheme: CustomTheme | null;
  colors: AppearanceColors;
  customThemes: CustomTheme[];
}

interface BuiltinTheme {
  dark: boolean;
  background: string;
  surface: string;
  surfaceAlt: string;
  text: string;
  muted: string;
  border: string;
  accent: string;
  success: string;
  warn: string;
  error: string;
}

/** Colors the desktop CSS sets for each built-in theme. */
const BUILTIN: Record<string, BuiltinTheme> = {
  dark: {
    dark: true,
    background: '#0f1211',
    surface: '#161b19',
    surfaceAlt: '#1c2220',
    text: '#e7eae5',
    muted: '#a3aba3',
    border: '#2c3331',
    accent: '#d08a4a',
    success: '#6cae82',
    warn: '#d2a25a',
    error: '#d96d63',
  },
  light: {
    dark: false,
    background: '#f6f4f0',
    surface: '#ffffff',
    surfaceAlt: '#f0ece4',
    text: '#1f1a14',
    muted: '#5a5042',
    border: '#d8d0c2',
    accent: '#b85c2a',
    success: '#2f7d4a',
    warn: '#a06a1a',
    error: '#b33a2b',
  },
  midnight: {
    dark: true,
    background: '#0b0d14',
    surface: '#12151f',
    surfaceAlt: '#181c2a',
    text: '#e6e9f2',
    muted: '#9aa3bd',
    border: '#262c40',
    accent: '#7c8cff',
    success: '#4ade80',
    warn: '#fbbf24',
    error: '#f87171',
  },
  amoled: {
    dark: true,
    background: '#000000',
    surface: '#050505',
    surfaceAlt: '#0a0a0a',
    text: '#f5f5f5',
    muted: '#a0a0a0',
    border: '#1a1a1a',
    accent: '#ff9f43',
    success: '#34d399',
    warn: '#fbbf24',
    error: '#f87171',
  },
  'high-contrast': {
    dark: true,
    background: '#000000',
    surface: '#000000',
    surfaceAlt: '#0a0a0a',
    text: '#ffffff',
    muted: '#e0e0e0',
    border: '#ffffff',
    accent: '#ffff00',
    success: '#00ff00',
    warn: '#ffff00',
    error: '#ff3333',
  },
};

/** Colors the desktop CSS sets for each accent preset. */
const ACCENTS: Record<string, string> = {
  blue: '#3b82f6',
  green: '#22c55e',
  purple: '#a855f7',
  red: '#ef4444',
  teal: '#14b8a6',
};

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const h = hex.replace('#', '').slice(0, 6).padEnd(6, '0');
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
}

function rgbToHex(r: number, g: number, b: number): string {
  const part = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

/** Mixes color b into color a. t=0 gives a, t=1 gives b. */
export function mixHex(a: string, b: string, t: number): string {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  return rgbToHex(x.r + (y.r - x.r) * t, x.g + (y.g - x.g) * t, x.b + (y.b - x.b) * t);
}

/** Picks dark or light text that is readable on the given color. */
export function readableOn(hex: string): string {
  const lum = relativeLuminance(hex.slice(0, 7));
  return lum !== null && lum > 0.35 ? '#0b0e0d' : '#ffffff';
}

let systemDarkCache: { value: boolean; at: number } | null = null;

/** Reads the Windows app (light/dark) setting. Falls back to dark on other systems. */
export function detectSystemDark(): boolean {
  if (process.platform !== 'win32') return true;
  try {
    const out = execFileSync(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'AppsUseLightTheme'],
      { encoding: 'utf8', timeout: 1500, windowsHide: true },
    );
    const match = /AppsUseLightTheme\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(out);
    if (match) return parseInt(match[1]!, 16) === 0;
  } catch {
    // Registry value missing or blocked: keep dark.
  }
  return true;
}

export function getSystemDark(): boolean {
  const now = Date.now();
  if (systemDarkCache && now - systemDarkCache.at < 5000) return systemDarkCache.value;
  const value = detectSystemDark();
  systemDarkCache = { value, at: now };
  return value;
}

function colorsForCustom(theme: CustomTheme): AppearanceColors {
  const c = theme.colors;
  const background = c.background.slice(0, 7);
  const panel = c.panel.slice(0, 7);
  const text = c.text.slice(0, 7);
  const accent = c.accent.slice(0, 7);
  return {
    background,
    surface: panel,
    surfaceAlt: mixHex(panel, text, 0.08),
    text,
    muted: mixHex(text, background, 0.38),
    border: c.border.slice(0, 7),
    primary: accent,
    onPrimary: readableOn(accent),
    error: c.error.slice(0, 7),
    success: c.success.slice(0, 7),
    warn: c.warning.slice(0, 7),
  };
}

/**
 * Builds the appearance the phone must follow: the active desktop theme colors,
 * the active accent, light/dark mode and the custom themes from the theme creator.
 */
export function computeAppearance(settings: AppSettings, systemDark: boolean): RemoteAppearance {
  const customThemes = Array.isArray(settings.customThemes) ? settings.customThemes.filter(isValidCustomTheme) : [];
  const activeCustom = settings.activeCustomThemeId
    ? customThemes.find((t) => t.id === settings.activeCustomThemeId) ?? null
    : null;

  if (activeCustom) {
    const bg = activeCustom.colors.background.slice(0, 7);
    const lum = relativeLuminance(bg) ?? 0;
    const dark = lum < 0.4;
    return {
      mode: dark ? 'dark' : 'light',
      dark,
      theme: settings.theme,
      accent: 'custom',
      activeCustomThemeId: activeCustom.id,
      activeCustomTheme: activeCustom,
      colors: colorsForCustom(activeCustom),
      customThemes,
    };
  }

  let effective: string = settings.theme;
  if (settings.followSystemTheme || effective === 'system') effective = systemDark ? 'dark' : 'light';
  if (effective === 'system' || !BUILTIN[effective]) effective = 'dark';
  const base = BUILTIN[effective]!;
  const accentName = settings.accentColor ?? 'copper';
  const primary = ACCENTS[accentName] ?? base.accent;
  const colors: AppearanceColors = {
    background: base.background,
    surface: base.surface,
    surfaceAlt: base.surfaceAlt,
    text: base.text,
    muted: base.muted,
    border: base.border,
    primary,
    onPrimary: readableOn(primary),
    error: base.error,
    success: base.success,
    warn: base.warn,
  };
  return {
    mode: base.dark ? 'dark' : 'light',
    dark: base.dark,
    theme: settings.theme,
    accent: accentName,
    activeCustomThemeId: null,
    activeCustomTheme: null,
    colors,
    customThemes,
  };
}

export const FONT_OPTIONS: readonly { id: string; label: string; family: string }[] = [
  { id: 'sans', label: 'Clean sans-serif', family: '"IBM Plex Sans", "Segoe UI", system-ui, sans-serif' },
  { id: 'rounded', label: 'Rounded', family: '"Nunito", "Segoe UI Rounded", system-ui, sans-serif' },
  { id: 'mono', label: 'Monospace', family: '"IBM Plex Mono", Consolas, monospace' },
];

export const CONSOLE_FONT_OPTIONS: readonly { id: string; label: string; family: string }[] = [
  { id: 'mono', label: 'Monospace (default)', family: '"IBM Plex Mono", Consolas, monospace' },
  { id: 'sans', label: 'Sans-serif', family: '"IBM Plex Sans", "Segoe UI", system-ui, sans-serif' },
];

export const TEXT_SCALES: readonly number[] = [90, 100, 110, 125, 150];

export function isValidTextScale(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && TEXT_SCALES.includes(value);
}

export function isValidFontId(value: unknown, consoleFont = false): value is string {
  const list = consoleFont ? CONSOLE_FONT_OPTIONS : FONT_OPTIONS;
  return typeof value === 'string' && list.some((f) => f.id === value);
}

export function fontFamilyFor(id: string, consoleFont = false): string {
  const list = consoleFont ? CONSOLE_FONT_OPTIONS : FONT_OPTIONS;
  return list.find((f) => f.id === id)?.family ?? list[0]!.family;
}

/** Parses a #rrggbb color into its RGB channels. Returns null for invalid input. */
export function parseHexColor(value: string): { r: number; g: number; b: number } | null {
  if (typeof value !== 'string') return null;
  const hex = value.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

function channelLuminance(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Relative luminance of a color (0 to 1). */
export function relativeLuminance(hex: string): number | null {
  const rgb = parseHexColor(hex);
  if (!rgb) return null;
  return 0.2126 * channelLuminance(rgb.r) + 0.7152 * channelLuminance(rgb.g) + 0.0722 * channelLuminance(rgb.b);
}

/** Contrast ratio between two colors (1 to 21). Returns null if either color is invalid. */
export function contrastRatio(foreground: string, background: string): number | null {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  if (l1 === null || l2 === null) return null;
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** True when the contrast ratio meets the AA threshold for normal text (4.5:1). */
export function isReadableContrast(foreground: string, background: string): boolean {
  const ratio = contrastRatio(foreground, background);
  return ratio !== null && ratio >= 4.5;
}

import type { CustomThemeColors, CustomTheme } from './types';

const HEX_COLOR = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
export function isValidCustomTheme(theme: unknown): theme is CustomTheme {
  if (!theme || typeof theme !== 'object') return false;
  const t = theme as Record<string, unknown>;
  if (typeof t.id !== 'string' || t.id.length === 0 || t.id.length > 64) return false;
  if (typeof t.name !== 'string' || t.name.trim().length === 0 || t.name.length > 60) return false;
  if (!t.colors || typeof t.colors !== 'object') return false;
  const colors = t.colors as Record<string, unknown>;
  const required: (keyof CustomThemeColors)[] = ['background', 'panel', 'text', 'accent', 'border', 'success', 'warning', 'error'];
  for (const key of required) {
    if (typeof colors[key] !== 'string' || !HEX_COLOR.test(colors[key] as string)) return false;
  }
  return true;
}

export function hasReadableText(colors: CustomThemeColors): boolean {
  return isReadableContrast(colors.text, colors.background);
}

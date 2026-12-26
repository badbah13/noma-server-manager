import { describe, expect, it } from 'vitest';
import type { CustomTheme } from '@noma/shared';
import { contrastRatio, isReadableContrast, parseHexColor, relativeLuminance, FONT_OPTIONS, TEXT_SCALES, isValidTextScale, isValidFontId, fontFamilyFor, isValidCustomTheme, hasReadableText, CONSOLE_FONT_OPTIONS } from '@noma/shared';

describe('customization helpers', () => {
  it('font options are defined and have IDs', () => {
    expect(FONT_OPTIONS.length).toBeGreaterThan(0);
    FONT_OPTIONS.forEach((f) => expect(f.id).toBeTruthy());
    FONT_OPTIONS.forEach((f) => expect(f.label).toBeTruthy());
  });

  it('text scale values are valid', () => {
    TEXT_SCALES.forEach((s) => expect(isValidTextScale(s)).toBe(true));
  });

  it('text scale rejects other values', () => {
    expect(isValidTextScale(80)).toBe(false);
    expect(isValidTextScale(101)).toBe(false);
    expect(isValidTextScale('100')).toBe(false);
    expect(isValidTextScale(null)).toBe(false);
  });

  it('font ID validation', () => {
    expect(isValidFontId('sans')).toBe(true);
    expect(isValidFontId('rounded')).toBe(true);
    expect(isValidFontId('mono')).toBe(true);
    expect(isValidFontId('unknown')).toBe(false);
    expect(isValidFontId(null)).toBe(false);
  });

  it('console font options and IDs', () => {
    expect(CONSOLE_FONT_OPTIONS.length).toBeGreaterThan(0);
    CONSOLE_FONT_OPTIONS.forEach((f) => expect(f.id).toBeTruthy());
  });

  it('contrast ratio between two colors', () => {
    // White on black: ratio ~21
    expect(contrastRatio('#ffffff', '#000000')).toBeGreaterThan(15);
    // Black on white: ratio ~21
    expect(contrastRatio('#000000', '#ffffff')).toBeGreaterThan(15);
    // Same color: ratio 1
    expect(contrastRatio('#ffffff', '#ffffff')).toBe(1);
    // Invalid hex returns null
    expect(contrastRatio('invalid', '#000000')).toBeNull();
  });

  it('isReadableContrast', () => {
    expect(isReadableContrast('#ffffff', '#000000')).toBe(true);
    expect(isReadableContrast('#000000', '#ffffff')).toBe(true);
    // Gray on white: ratio ~1.1, not readable
    expect(isReadableContrast('#808080', '#ffffff')).toBe(false);
  });

  it('relative luminance and hex parsing', () => {
    const lum = relativeLuminance('#ffffff');
    expect(lum).toBeCloseTo(1, 2);
    const lum2 = relativeLuminance('#000000');
    expect(lum2).toBeCloseTo(0, 2);
    const lum3 = relativeLuminance('#808080');
    expect(lum3).not.toBeNull();
    expect(lum3!).not.toBe(0);
    expect(lum3!).not.toBe(1);
    expect(parseHexColor('#ffffff')).toEqual({ r: 255, g: 255, b: 255 });
    expect(parseHexColor('not-hex')).toBeNull();
  });

  it('custom theme validation', () => {
    const good: CustomTheme = {
      id: 'my-theme',
      name: 'My theme',
      colors: {
        background: '#0f1211',
        panel: '#161b19',
        text: '#e7eae5',
        accent: '#d08a4a',
        border: '#d6e2d917',
        success: '#6cae82',
        warning: '#d2a25a',
        error: '#d96d63',
      },
    };
    expect(isValidCustomTheme(good)).toBe(true);

    const badId: CustomTheme = {
      id: '',
      name: 'Bad id',
      colors: {
        background: '#0f1211', panel: '#161b19', text: '#e7eae5', accent: '#d08a4a', border: '#d6e2d917', success: '#6cae82', warning: '#d2a25a', error: '#d96d63',
      },
    };
    expect(isValidCustomTheme(badId)).toBe(false);

    const badColor: CustomTheme = {
      id: 'bad-color',
      name: 'Bad color',
      colors: {
        background: 'not-hex', panel: '#161b19', text: '#e7eae5', accent: '#d08a4a', border: '#d6e2d917', success: '#6cae82', warning: '#d2a25a', error: '#d96d63',
      },
    };
    expect(isValidCustomTheme(badColor)).toBe(false);

    const missingColor: any = {
      id: 'missing',
      name: 'Missing',
      colors: {
        background: '#0f1211',
        // missing other colors
      },
    };
    expect(isValidCustomTheme(missingColor)).toBe(false);
  });

  it('has readable text contrast', () => {
    expect(hasReadableText({
      background: '#0f1211',
      panel: '#161b19',
      text: '#e7eae5',
      accent: '#d08a4a',
      border: '#d6e2d917',
      success: '#6cae82',
      warning: '#d2a25a',
      error: '#d96d63',
    })).toBe(true);

    // Low contrast example
    expect(hasReadableText({
      background: '#ffffff',
      panel: '#ffffff',
      text: '#ffffff',
      accent: '#d08a4a',
      border: '#d6e2d917',
      success: '#6cae82',
      warning: '#d2a25a',
      error: '#d96d63',
    })).toBe(false);
  });
});

import { describe, expect, test } from 'vitest';

import { hasSingleVisualTextLine, runDomToPptx } from '../../src/main/deck-capture.js';

describe('hasSingleVisualTextLine', () => {
  test('accepts several inline fragments that overlap the same visual line', () => {
    expect(
      hasSingleVisualTextLine([
        { top: 20, bottom: 60, width: 280, height: 40 },
        { top: 28, bottom: 58, width: 90, height: 30 },
        { top: 18, bottom: 42, width: 24, height: 24 },
      ]),
    ).toBe(true);
  });

  test('rejects text fragments split across visual lines by CSS wrapping', () => {
    expect(
      hasSingleVisualTextLine([
        { top: 20, bottom: 60, width: 760, height: 40 },
        { top: 66, bottom: 106, width: 690, height: 40 },
        { top: 112, bottom: 152, width: 420, height: 40 },
      ]),
    ).toBe(false);
  });

  test('rejects an empty or non-visible text range', () => {
    expect(hasSingleVisualTextLine([])).toBe(false);
    expect(hasSingleVisualTextLine([{ top: 0, bottom: 0, width: 0, height: 0 }])).toBe(false);
  });
});

describe('runDomToPptx text-layout wiring', () => {
  test('measures rendered line rectangles before forcing a heading to nowrap', () => {
    const source = runDomToPptx.toString();
    expect(source).toMatch(/range\d*\.selectNodeContents\(el\)/);
    expect(source).toMatch(
      /hasSingleVisualTextLine\(Array\.from\(range\d*\.getClientRects\(\)\)\)/,
    );
  });
});

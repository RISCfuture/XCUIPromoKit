import { describe, expect, it } from 'vitest';
import { TestIdentifier } from '../src/config.ts';

describe('TestIdentifier', () => {
  it('accepts a Swift Testing function, raw identifiers and all', () => {
    for (const identifier of [
      'AppUITests/StoreScreenshots/captureStills()',
      'AppUITests/`Store screenshots`/`captures the stills`()',
      'AppUITests/Outer/Inner/`records the preview`()',
    ]) {
      expect(TestIdentifier.safeParse(identifier).success, identifier).toBe(true);
    }
  });

  it('rejects an XCTest method, a suite and a bare function', () => {
    for (const identifier of [
      'AppUITests/StoreScreenshots/testCaptureStills',
      'AppUITests/`Store screenshots`',
      'captureStills()',
    ]) {
      expect(TestIdentifier.safeParse(identifier).success, identifier).toBe(false);
    }
  });
});

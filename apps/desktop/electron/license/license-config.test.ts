import { describe, expect, it } from 'vitest';
import { resolveLicenseConfig } from './license-config.js';

const hostileEnv = {
  FRAMEPILOT_DODO_PRODUCT_ID: 'pdt_from_env',
  FRAMEPILOT_DODO_ENVIRONMENT: 'test',
  FRAMEPILOT_LICENSE_DEV_BYPASS: '1',
};

describe('resolveLicenseConfig', () => {
  it('takes a packaged build’s settings from its package.json, never the environment', () => {
    expect(
      resolveLicenseConfig({
        isPackaged: true,
        env: hostileEnv,
        packaged: { productId: 'pdt_baked', environment: 'live' },
      }),
    ).toEqual({ productId: 'pdt_baked', environment: 'live', devBypass: false });
  });

  it('ignores the dev bypass in a packaged build even with no baked product id', () => {
    const config = resolveLicenseConfig({ isPackaged: true, env: hostileEnv, packaged: undefined });
    expect(config.devBypass).toBe(false);
    expect(config.productId).toBeUndefined();
  });

  it('treats a blank or non-string baked id as unset', () => {
    for (const productId of ['', '  ', 42, null]) {
      expect(
        resolveLicenseConfig({ isPackaged: true, env: {}, packaged: { productId } }).productId,
      ).toBeUndefined();
    }
  });

  it('honours the baked test environment', () => {
    expect(
      resolveLicenseConfig({
        isPackaged: true,
        env: {},
        packaged: { productId: 'p', environment: 'test' },
      }).environment,
    ).toBe('test');
  });

  it('reads the environment in dev builds', () => {
    expect(
      resolveLicenseConfig({ isPackaged: false, env: hostileEnv, packaged: undefined }),
    ).toEqual({ productId: 'pdt_from_env', environment: 'test', devBypass: true });
  });

  it('runs a dev build with nothing configured unlicensed and live', () => {
    expect(resolveLicenseConfig({ isPackaged: false, env: {}, packaged: undefined })).toEqual({
      productId: undefined,
      environment: 'live',
      devBypass: false,
    });
  });
});

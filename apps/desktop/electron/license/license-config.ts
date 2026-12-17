/**
 * Where a build's licensing settings come from.
 *
 * A packaged app is double-clicked: it has no `.env` and inherits only the user's own
 * environment. Reading the Dodo product id from `process.env` there left every installed copy
 * unlicensed (no id means enforcement off), and honouring `FRAMEPILOT_LICENSE_DEV_BYPASS`
 * let any user switch the paywall off with one variable. So a packaged build reads both from
 * its own `package.json`, where the release workflow writes them
 * (`extraMetadata.framepilotLicense`), and never from the environment. Dev builds keep the
 * environment, which is how `.env` reaches them.
 */
import type { DodoEnvironment } from './dodo-client.js';

/** The licensing block the release build writes into the packaged `package.json`. */
export interface PackagedLicenseMetadata {
  productId?: unknown;
  environment?: unknown;
}

/** What {@link LicenseService} is constructed with. */
export interface LicenseConfig {
  productId: string | undefined;
  environment: DodoEnvironment;
  devBypass: boolean;
}

/**
 * Resolve the licensing settings for this launch.
 *
 * @param input.isPackaged - `app.isPackaged`.
 * @param input.env - `process.env`; read only when not packaged.
 * @param input.packaged - the packaged `package.json`'s `framepilotLicense` block, if any.
 * @returns The product id (absent = enforcement off), Dodo environment and dev bypass.
 */
export function resolveLicenseConfig(input: {
  isPackaged: boolean;
  env: Record<string, string | undefined>;
  packaged: PackagedLicenseMetadata | undefined;
}): LicenseConfig {
  if (input.isPackaged) {
    const productId = input.packaged?.productId;
    return {
      productId: typeof productId === 'string' && productId.trim() !== '' ? productId : undefined,
      environment: input.packaged?.environment === 'test' ? 'test' : 'live',
      devBypass: false,
    };
  }
  const productId = input.env.FRAMEPILOT_DODO_PRODUCT_ID;
  return {
    productId: productId !== undefined && productId.trim() !== '' ? productId : undefined,
    environment: input.env.FRAMEPILOT_DODO_ENVIRONMENT === 'test' ? 'test' : 'live',
    devBypass: input.env.FRAMEPILOT_LICENSE_DEV_BYPASS === '1',
  };
}

/** Filesystem ownership for the Electron-managed desktop installation. */

import { join } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { resolveBrandedDshHome, type DesktopBrand } from './brand.ts'

/** Stable desktop installation paths under the shared Harness home. */
export interface DesktopPaths {
  readonly profile: string
  readonly lock: string
}

/**
 * Resolve every Electron-owned path without changing the shared data roots unless branded.
 * @param dshHome - Harness home shared with npm-installed dsh; when omitted, resolves via brand or `resolveDshHome()`.
 * @param brand - Optional Desktop brand isolating the home directory.
 * @param env - Environment mapping used when resolving a branded home.
 * @returns immutable desktop path set.
 */
export function resolveDesktopPaths(
  dshHome?: string,
  brand?: Pick<DesktopBrand, 'homeDirName' | 'homeEnvVar'>,
  env: NodeJS.ProcessEnv = process.env,
): DesktopPaths {
  const home = dshHome ?? (brand === undefined ? resolveDshHome(undefined, env) : resolveBrandedDshHome(brand, env))
  return {
    profile: join(home, 'profiles', 'desktop'),
    lock: join(home, 'profiles', 'desktop', 'lock'),
  }
}

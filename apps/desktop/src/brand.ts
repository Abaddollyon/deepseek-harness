/** Runtime Desktop brand loader for the Electron main process. */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { expandHomePath, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import {
  DEFAULT_DESKTOP_BRAND,
  parseDesktopBrand,
  type DesktopBrand,
} from './brand-config.ts'

export * from './brand-config.ts'

/** Build/dev environment variable naming a Desktop brand JSON overlay file. */
export const DESKTOP_BRAND_CONFIG_ENV = 'DSH_DESKTOP_BRAND_CONFIG'

/** Packaged resource subdirectory holding brand.json and brand assets. */
export const DESKTOP_BRAND_RESOURCES_DIR = 'brand'

/** Filename of the staged runtime brand descriptor. */
export const DESKTOP_BRAND_FILE = 'brand.json'

/** Loaded runtime brand together with its resolved static assets directory, if present. */
export interface LoadedRuntimeDesktopBrand {
  readonly brand: DesktopBrand
  readonly assetsDir: string | undefined
}

/**
 * Load the active runtime brand from packaged `resources/brand/brand.json` or `DSH_DESKTOP_BRAND_CONFIG`.
 * When neither exists, returns stock DeepSeek Harness defaults with no assets override.
 * @param options - Runtime locations and environment overrides.
 * @returns Normalized brand and optional brand assets directory.
 */
export function loadRuntimeDesktopBrand(options: {
  readonly resourcesPath?: string | undefined
  readonly isPackaged?: boolean | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
} = {}): LoadedRuntimeDesktopBrand {
  const env = options.env ?? process.env
  const packagedDir = options.resourcesPath === undefined
    ? undefined
    : join(options.resourcesPath, DESKTOP_BRAND_RESOURCES_DIR)
  const packagedFile = packagedDir === undefined ? undefined : join(packagedDir, DESKTOP_BRAND_FILE)
  if (packagedFile !== undefined && existsSync(packagedFile)) {
    const raw: unknown = JSON.parse(readFileSync(packagedFile, 'utf8'))
    return { brand: parseDesktopBrand(raw), assetsDir: packagedDir }
  }
  const configuredPath = options.isPackaged === true ? undefined : env[DESKTOP_BRAND_CONFIG_ENV]?.trim()
  if (configuredPath !== undefined && configuredPath !== '') {
    const absoluteConfig = resolve(configuredPath)
    const raw: unknown = JSON.parse(readFileSync(absoluteConfig, 'utf8'))
    const parsed = parseDesktopBrand(raw)
    const assetsDir = parsed.resourcesDir === undefined
      ? undefined
      : resolve(dirname(absoluteConfig), parsed.resourcesDir)
    return { brand: parsed, assetsDir }
  }
  return { brand: DEFAULT_DESKTOP_BRAND, assetsDir: undefined }
}

/**
 * Read a custom `welcome-brand.svg` from the active brand assets directory as a safe SVG data URI.
 * @param assetsDir - Resolved brand assets directory, if any.
 * @returns `data:image/svg+xml;base64,...` URI when present, otherwise undefined.
 */
export function readBrandMarkDataUri(assetsDir: string | undefined): string | undefined {
  if (assetsDir === undefined) return undefined
  const markPath = join(assetsDir, 'welcome-brand.svg')
  if (!existsSync(markPath)) return undefined
  const bytes = readFileSync(markPath)
  return `data:image/svg+xml;base64,${bytes.toString('base64')}`
}

/**
 * Resolve the Harness home directory with optional brand isolation (`homeEnvVar` -> `DSH_HOME` -> `~/<homeDirName>`).
 * When no `brand.homeDirName` is configured, delegates identically to `resolveDshHome()`.
 * @param brand - Active Desktop brand.
 * @param env - Environment mapping to read.
 * @returns Normalized absolute home directory.
 */
export function resolveBrandedDshHome(
  brand: Pick<DesktopBrand, 'homeDirName' | 'homeEnvVar'> = DEFAULT_DESKTOP_BRAND,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (brand.homeDirName === undefined) return resolveDshHome(undefined, env)
  const brandEnvValue = brand.homeEnvVar === undefined ? undefined : env[brand.homeEnvVar]?.trim()
  if (brandEnvValue !== undefined && brandEnvValue !== '') {
    return resolve(expandHomePath(brandEnvValue))
  }
  const dshEnvValue = env.DSH_HOME?.trim()
  if (dshEnvValue !== undefined && dshEnvValue !== '') {
    return resolve(expandHomePath(dshEnvValue))
  }
  return resolve(join(homedir(), brand.homeDirName))
}

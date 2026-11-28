/** Types for build-time Desktop brand and edition overlays. */

import type { DesktopBrand, DesktopBrandChrome } from '../src/brand-config.ts'

export type { DesktopBrand, DesktopBrandChrome }

/** Environment variable pointing to an optional Desktop brand JSON overlay. */
export const DESKTOP_BRAND_CONFIG_ENV: 'DSH_DESKTOP_BRAND_CONFIG'

/** Environment variable pointing to an optional Desktop edition JSON overlay. */
export const DESKTOP_EDITION_CONFIG_ENV: 'DSH_DESKTOP_EDITION_CONFIG'

/** Stock DeepSeek Harness brand defaults used whenever no brand overlay is configured. */
export const DEFAULT_DESKTOP_BRAND: DesktopBrand

/** Build-time Desktop edition configuration resolved from JSON. */
export interface DesktopBuildEdition {
  readonly id: string
  readonly extraTarballsDir: string | undefined
  readonly extraRootPackages: readonly string[]
  readonly profileBundles: readonly string[]
  readonly seedPatchFile: string | undefined
  readonly stripLibreOffice: boolean
  readonly managedSkillsDir: string | undefined
}

/**
 * Parse and validate a Desktop brand JSON object.
 * @param value - Parsed brand JSON.
 * @param baseDir - Directory containing the brand JSON, used to resolve relative asset paths.
 * @returns Normalized brand configuration.
 */
export function parseDesktopBrand(value: unknown, baseDir?: string): DesktopBrand

/**
 * Resolve the active Desktop brand from `DSH_DESKTOP_BRAND_CONFIG`, or stock defaults when unset.
 * @param env - Packaging environment.
 * @returns Resolved brand configuration.
 */
export function resolveDesktopBrand(env?: NodeJS.ProcessEnv): DesktopBrand

/**
 * Whether `DSH_DESKTOP_BRAND_CONFIG` is configured in the environment.
 * @param env - Packaging environment.
 * @returns True when an external brand overlay file is active.
 */
export function hasDesktopBrandConfig(env?: NodeJS.ProcessEnv): boolean

/**
 * Resolve one icon or brand resource file from the brand overlay directory with stock fallback.
 * @param brand - Resolved Desktop brand.
 * @param filename - Asset filename to check inside `brand.resourcesDir`.
 * @param fallbackPath - Stock resource path when the brand does not override the file.
 * @returns Absolute asset path.
 */
export function resolveDesktopBrandResource(brand: DesktopBrand, filename: string, fallbackPath: string): string

/**
 * Stage `brand.json` (without host-only build paths) and brand runtime assets into a packaging directory.
 * @param brand - Resolved Desktop brand.
 * @param destinationDir - Output directory mapped into `resources/brand`.
 */
export function stageDesktopBrand(brand: DesktopBrand, destinationDir: string): void

/**
 * Parse and validate a build-time Desktop edition overlay.
 * @param value - Parsed edition JSON.
 * @param baseDir - Directory containing the edition JSON.
 * @returns Validated edition configuration.
 */
export function parseDesktopEdition(value: unknown, baseDir?: string): DesktopBuildEdition

/**
 * Resolve an optional build-time Desktop edition from an explicit file path or `DSH_DESKTOP_EDITION_CONFIG`.
 * @param env - Packaging environment.
 * @param explicitPath - Optional CLI `--edition` override.
 * @returns Validated edition or undefined when unset.
 */
export function resolveDesktopEdition(env?: NodeJS.ProcessEnv, explicitPath?: string): DesktopBuildEdition | undefined

/**
 * Stage `edition.json`, optional `cordis.patch.yml`, and optional managed `skills/` into `resources/edition`.
 * @param edition - Resolved Desktop edition.
 * @param destinationDir - Output directory mapped into `resources/edition`.
 */
export function stageDesktopEdition(edition: DesktopBuildEdition, destinationDir: string): void

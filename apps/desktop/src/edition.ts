/** Runtime Desktop edition overlay resolved from `resources/edition/edition.json`. */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/** Environment variable pointing to an edition JSON overlay during unpackaged runs. */
export const DESKTOP_EDITION_CONFIG_ENV = 'DSH_DESKTOP_EDITION_CONFIG'

/** Packaged resource subdirectory holding edition.json, optional cordis.patch.yml, and skills/. */
export const DESKTOP_EDITION_RESOURCES_DIR = 'edition'

/** Filename of the runtime edition descriptor. */
export const DESKTOP_EDITION_FILE = 'edition.json'

/** Resolved runtime edition overlay; paths are absolute when present. */
export interface DesktopRuntimeEdition {
  readonly id: string
  readonly profileBundles: readonly string[]
  readonly seedPatchPath: string | undefined
  readonly managedSkillsDir: string | undefined
  readonly stripLibreOffice: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validate a runtime edition descriptor loaded from disk.
 * @param value - Parsed JSON value.
 * @param baseDir - Directory containing `edition.json`, used to resolve sibling asset paths.
 * @returns Normalized {@link DesktopRuntimeEdition}.
 */
export function parseRuntimeDesktopEdition(value: unknown, baseDir: string): DesktopRuntimeEdition {
  if (!isRecord(value)) throw new Error('desktop edition: descriptor must be a JSON object')
  if (typeof value.id !== 'string' || value.id.trim() === '') {
    throw new Error('desktop edition: id must be a non-empty string')
  }
  if (!Array.isArray(value.profileBundles) || value.profileBundles.length === 0
    || !value.profileBundles.every((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')) {
    throw new Error('desktop edition: profileBundles must be a non-empty list of bundle names')
  }
  if (value.stripLibreOffice !== undefined && typeof value.stripLibreOffice !== 'boolean') {
    throw new Error('desktop edition: stripLibreOffice must be a boolean')
  }
  const resolveAsset = (field: 'seedPatchFile' | 'managedSkillsDir'): string | undefined => {
    const raw = value[field]
    if (raw === undefined || raw === null) return undefined
    if (typeof raw !== 'string' || raw.trim() === '') {
      throw new Error(`desktop edition: ${field} must be a non-empty string`)
    }
    return resolve(baseDir, raw.trim())
  }
  return {
    id: value.id.trim(),
    profileBundles: value.profileBundles.map(entry => entry.trim()),
    seedPatchPath: resolveAsset('seedPatchFile'),
    managedSkillsDir: resolveAsset('managedSkillsDir'),
    stripLibreOffice: value.stripLibreOffice === true,
  }
}

/**
 * Resolve an optional runtime edition from an explicit directory, packaged sibling `edition/`, or env config.
 * @param runtimeDshDir - Bundled `dsh` runtime directory (e.g. `resources/app.asar/dsh` or `resources/dsh`).
 * @param options - Explicit edition directory override and environment mapping.
 * @returns Parsed {@link DesktopRuntimeEdition}, or undefined for stock DeepSeek Harness.
 */
export function resolveRuntimeDesktopEdition(
  runtimeDshDir: string,
  options: {
    readonly editionDir?: string | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
  } = {},
): DesktopRuntimeEdition | undefined {
  const candidates = [
    options.editionDir,
    join(dirname(runtimeDshDir), DESKTOP_EDITION_RESOURCES_DIR),
    join(dirname(dirname(runtimeDshDir)), DESKTOP_EDITION_RESOURCES_DIR),
  ]
  for (const directory of candidates) {
    if (directory === undefined) continue
    const descriptorPath = join(directory, DESKTOP_EDITION_FILE)
    if (existsSync(descriptorPath)) {
      const parsed: unknown = JSON.parse(readFileSync(descriptorPath, 'utf8'))
      return parseRuntimeDesktopEdition(parsed, directory)
    }
  }
  const env = options.env ?? process.env
  const configured = env[DESKTOP_EDITION_CONFIG_ENV]?.trim()
  if (configured !== undefined && configured !== '') {
    const configPath = resolve(configured)
    const parsed: unknown = JSON.parse(readFileSync(configPath, 'utf8'))
    return parseRuntimeDesktopEdition(parsed, dirname(configPath))
  }
  return undefined
}

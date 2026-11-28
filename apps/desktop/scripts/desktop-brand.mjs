/** Build-time Desktop brand and edition overlay resolvers shared by packaging scripts. */

import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/** Environment variable pointing to an optional Desktop brand JSON overlay. */
export const DESKTOP_BRAND_CONFIG_ENV = 'DSH_DESKTOP_BRAND_CONFIG'

/** Environment variable pointing to an optional Desktop edition JSON overlay. */
export const DESKTOP_EDITION_CONFIG_ENV = 'DSH_DESKTOP_EDITION_CONFIG'

const APP_ID_PATTERN = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/u
const ARTIFACT_PREFIX_PATTERN = /^[a-z0-9][a-z0-9-]*$/u
const CLI_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/u
const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*$/u
const ENV_VAR_PATTERN = /^[A-Z_][A-Z0-9_]*$/u
const CREDENTIAL_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u
const HEX_COLOR_PATTERN = /^#(?:[\da-f]{6}|[\da-f]{8})$/iu
const RUNTIME_BRAND_ASSETS = [
  'favicon.svg',
  'manifest.webmanifest',
  'welcome-brand.svg',
  'icon.png',
  'icon-windows.png',
  'icon-macos.png',
  'tray-windows.ico',
]

/** Stock DeepSeek Harness brand defaults used whenever no brand overlay is configured. */
export const DEFAULT_DESKTOP_BRAND = Object.freeze({
  id: 'deepseek',
  productName: 'DeepSeek Harness',
  appId: 'com.deepseek.harness',
  artifactPrefix: 'deepseek-harness',
  executableName: 'DeepSeek Harness',
  cliName: 'dsh',
  protocolScheme: 'dsh',
  copyright: '',
  userDataName: undefined,
  homeDirName: undefined,
  homeEnvVar: undefined,
  darkOnly: false,
  authMode: 'deepseek',
  primaryCredentialRef: undefined,
  updatesEnabled: true,
  mandatoryUpdateEnabled: true,
  chrome: Object.freeze({
    darkBackground: '#1b1b1c',
    surfaceBackground: '#f9fafb',
    darkSymbolColor: '#f9fafb',
    welcomeBackground: '#FFFFFF',
  }),
  registryOwnerKey: 'Software\\DeepSeekHarness\\Command',
  resourcesDir: undefined,
  installerAssetsDir: undefined,
  messages: Object.freeze({}),
})

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(record, key) {
  const value = record[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`desktop brand: ${key} must be a non-empty string`)
  }
  return value.trim()
}

function stringOrDefault(record, key, fallback, allowEmpty = false) {
  const value = record[key]
  if (value === undefined) return fallback
  if (typeof value !== 'string' || (!allowEmpty && value.trim() === '')) {
    throw new Error(`desktop brand: ${key} must be a ${allowEmpty ? '' : 'non-empty '}string`)
  }
  return allowEmpty ? value : value.trim()
}

function booleanOrDefault(record, key, fallback) {
  const value = record[key]
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw new Error(`desktop brand: ${key} must be a boolean`)
  return value
}

function colorOrDefault(record, key, fallback) {
  const value = stringOrDefault(record, key, fallback)
  if (!HEX_COLOR_PATTERN.test(value)) {
    throw new Error(`desktop brand: chrome.${key} must be a 6- or 8-digit hex color`)
  }
  return value
}

/**
 * Parse and validate a Desktop brand JSON object.
 * @param {unknown} value - Parsed brand JSON.
 * @param {string | undefined} baseDir - Directory containing the brand JSON, used to resolve relative asset paths.
 * @returns {import('./desktop-brand.d.mts').DesktopBrand} Normalized brand configuration.
 */
export function parseDesktopBrand(value, baseDir = undefined) {
  if (!isRecord(value)) throw new Error('desktop brand: configuration must be a JSON object')
  const id = stringOrDefault(value, 'id', DEFAULT_DESKTOP_BRAND.id)
  const productName = stringOrDefault(value, 'productName', DEFAULT_DESKTOP_BRAND.productName)
  const appId = stringOrDefault(value, 'appId', DEFAULT_DESKTOP_BRAND.appId)
  if (!APP_ID_PATTERN.test(appId)) throw new Error('desktop brand: appId must be a reverse-DNS identifier')
  const artifactPrefix = stringOrDefault(value, 'artifactPrefix', DEFAULT_DESKTOP_BRAND.artifactPrefix)
  if (!ARTIFACT_PREFIX_PATTERN.test(artifactPrefix)) throw new Error('desktop brand: artifactPrefix must be lowercase alphanumeric and hyphens')
  const executableName = stringOrDefault(value, 'executableName', productName)
  const cliName = stringOrDefault(value, 'cliName', DEFAULT_DESKTOP_BRAND.cliName)
  if (!CLI_NAME_PATTERN.test(cliName)) throw new Error('desktop brand: cliName must be a valid command name')
  const protocolScheme = stringOrDefault(value, 'protocolScheme', DEFAULT_DESKTOP_BRAND.protocolScheme)
  if (!SCHEME_PATTERN.test(protocolScheme)) throw new Error('desktop brand: protocolScheme must be a valid URI scheme')
  const copyright = stringOrDefault(value, 'copyright', DEFAULT_DESKTOP_BRAND.copyright, true)
  const userDataName = optionalString(value, 'userDataName')
  const homeDirName = optionalString(value, 'homeDirName')
  const homeEnvVar = optionalString(value, 'homeEnvVar')
  if (homeEnvVar !== undefined && !ENV_VAR_PATTERN.test(homeEnvVar)) {
    throw new Error('desktop brand: homeEnvVar must be an uppercase environment variable name')
  }
  const darkOnly = booleanOrDefault(value, 'darkOnly', DEFAULT_DESKTOP_BRAND.darkOnly)
  const authMode = value.authMode ?? DEFAULT_DESKTOP_BRAND.authMode
  if (authMode !== 'deepseek' && authMode !== 'pool-key') {
    throw new Error('desktop brand: authMode must be "deepseek" or "pool-key"')
  }
  const primaryCredentialRef = optionalString(value, 'primaryCredentialRef')
  if (primaryCredentialRef !== undefined && !CREDENTIAL_REF_PATTERN.test(primaryCredentialRef)) {
    throw new Error('desktop brand: primaryCredentialRef must be a valid credential reference')
  }
  if (authMode === 'pool-key' && primaryCredentialRef === undefined) {
    throw new Error('desktop brand: authMode "pool-key" requires primaryCredentialRef')
  }
  const updatesEnabled = booleanOrDefault(value, 'updatesEnabled', DEFAULT_DESKTOP_BRAND.updatesEnabled)
  const mandatoryUpdateEnabled = booleanOrDefault(value, 'mandatoryUpdateEnabled', DEFAULT_DESKTOP_BRAND.mandatoryUpdateEnabled)
  if (value.chrome !== undefined && !isRecord(value.chrome)) throw new Error('desktop brand: chrome must be an object')
  const chromeSource = value.chrome ?? {}
  const chrome = {
    darkBackground: colorOrDefault(chromeSource, 'darkBackground', DEFAULT_DESKTOP_BRAND.chrome.darkBackground),
    surfaceBackground: colorOrDefault(chromeSource, 'surfaceBackground', DEFAULT_DESKTOP_BRAND.chrome.surfaceBackground),
    darkSymbolColor: colorOrDefault(chromeSource, 'darkSymbolColor', DEFAULT_DESKTOP_BRAND.chrome.darkSymbolColor),
    welcomeBackground: colorOrDefault(chromeSource, 'welcomeBackground', DEFAULT_DESKTOP_BRAND.chrome.welcomeBackground),
  }
  const registryOwnerKey = stringOrDefault(value, 'registryOwnerKey', DEFAULT_DESKTOP_BRAND.registryOwnerKey)
  const rawResourcesDir = optionalString(value, 'resourcesDir')
  const rawInstallerAssetsDir = optionalString(value, 'installerAssetsDir')
  const resourcesDir = rawResourcesDir === undefined ? undefined : (baseDir === undefined ? resolve(rawResourcesDir) : resolve(baseDir, rawResourcesDir))
  const installerAssetsDir = rawInstallerAssetsDir === undefined ? undefined : (baseDir === undefined ? resolve(rawInstallerAssetsDir) : resolve(baseDir, rawInstallerAssetsDir))
  if (value.messages !== undefined && !isRecord(value.messages)) throw new Error('desktop brand: messages must be a string dictionary')
  const messages = {}
  for (const [key, text] of Object.entries(value.messages ?? {})) {
    if (typeof text !== 'string') throw new Error(`desktop brand: messages.${key} must be a string`)
    messages[key] = text
  }
  return {
    id,
    productName,
    appId,
    artifactPrefix,
    executableName,
    cliName,
    protocolScheme,
    copyright,
    userDataName,
    homeDirName,
    homeEnvVar,
    darkOnly,
    authMode,
    primaryCredentialRef,
    updatesEnabled,
    mandatoryUpdateEnabled,
    chrome,
    registryOwnerKey,
    resourcesDir,
    installerAssetsDir,
    messages,
  }
}

/**
 * Resolve the active Desktop brand from `DSH_DESKTOP_BRAND_CONFIG`, or stock defaults when unset.
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @returns {import('./desktop-brand.d.mts').DesktopBrand} Resolved brand configuration.
 */
export function resolveDesktopBrand(env = process.env) {
  const configured = env[DESKTOP_BRAND_CONFIG_ENV]?.trim()
  if (configured === undefined || configured === '') return DEFAULT_DESKTOP_BRAND
  const configPath = resolve(configured)
  const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
  return parseDesktopBrand(parsed, dirname(configPath))
}

/**
 * Whether `DSH_DESKTOP_BRAND_CONFIG` is configured in the environment.
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @returns {boolean} True when an external brand overlay file is active.
 */
export function hasDesktopBrandConfig(env = process.env) {
  const configured = env[DESKTOP_BRAND_CONFIG_ENV]?.trim()
  return configured !== undefined && configured !== ''
}

/**
 * Resolve one icon or brand resource file from the brand overlay directory with stock fallback.
 * @param {import('./desktop-brand.d.mts').DesktopBrand} brand - Resolved Desktop brand.
 * @param {string} filename - Asset filename to check inside `brand.resourcesDir`.
 * @param {string} fallbackPath - Stock resource path when the brand does not override the file.
 * @returns {string} Absolute asset path.
 */
export function resolveDesktopBrandResource(brand, filename, fallbackPath) {
  if (brand.resourcesDir !== undefined) {
    const candidate = join(brand.resourcesDir, filename)
    if (existsSync(candidate)) return candidate
  }
  return fallbackPath
}

/**
 * Stage `brand.json` (without host-only build paths) and brand runtime assets into a packaging directory.
 * @param {import('./desktop-brand.d.mts').DesktopBrand} brand - Resolved Desktop brand.
 * @param {string} destinationDir - Output directory mapped into `resources/brand`.
 * @returns {void}
 */
export function stageDesktopBrand(brand, destinationDir) {
  rmSync(destinationDir, { recursive: true, force: true })
  mkdirSync(destinationDir, { recursive: true })
  const { resourcesDir, installerAssetsDir: _installerAssetsDir, ...runtimeBrand } = brand
  writeFileSync(join(destinationDir, 'brand.json'), `${JSON.stringify(runtimeBrand, null, 2)}\n`)
  if (resourcesDir !== undefined && existsSync(resourcesDir)) {
    for (const filename of RUNTIME_BRAND_ASSETS) {
      const source = join(resourcesDir, filename)
      if (existsSync(source)) copyFileSync(source, join(destinationDir, filename))
    }
  }
}

/**
 * Parse and validate a build-time Desktop edition overlay.
 * @param {unknown} value - Parsed edition JSON.
 * @param {string | undefined} baseDir - Directory containing the edition JSON.
 * @returns {import('./desktop-brand.d.mts').DesktopBuildEdition} Validated edition configuration.
 */
export function parseDesktopEdition(value, baseDir = undefined) {
  if (!isRecord(value)) throw new Error('desktop edition: configuration must be a JSON object')
  if (typeof value.id !== 'string' || value.id.trim() === '') {
    throw new Error('desktop edition: id must be a non-empty string')
  }
  if (!Array.isArray(value.profileBundles) || value.profileBundles.length === 0
    || !value.profileBundles.every(entry => typeof entry === 'string' && entry.trim() !== '')) {
    throw new Error('desktop edition: profileBundles must be a non-empty array of package names')
  }
  const extraRootPackages = value.extraRootPackages === undefined ? [] : value.extraRootPackages
  if (!Array.isArray(extraRootPackages)
    || !extraRootPackages.every(entry => typeof entry === 'string' && entry.trim() !== '')) {
    throw new Error('desktop edition: extraRootPackages must be an array of package names')
  }
  const resolveRelative = (field) => {
    const raw = value[field]
    if (raw === undefined || raw === null) return undefined
    if (typeof raw !== 'string' || raw.trim() === '') {
      throw new Error(`desktop edition: ${field} must be a non-empty string`)
    }
    return baseDir === undefined ? resolve(raw.trim()) : resolve(baseDir, raw.trim())
  }
  if (value.stripLibreOffice !== undefined && typeof value.stripLibreOffice !== 'boolean') {
    throw new Error('desktop edition: stripLibreOffice must be a boolean')
  }
  return {
    id: value.id.trim(),
    extraTarballsDir: resolveRelative('extraTarballsDir'),
    extraRootPackages: extraRootPackages.map(entry => entry.trim()),
    profileBundles: value.profileBundles.map(entry => entry.trim()),
    seedPatchFile: resolveRelative('seedPatchFile'),
    stripLibreOffice: value.stripLibreOffice === true,
    managedSkillsDir: resolveRelative('managedSkillsDir'),
  }
}

/**
 * Resolve an optional build-time Desktop edition from an explicit file path or `DSH_DESKTOP_EDITION_CONFIG`.
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @param {string | undefined} explicitPath - Optional CLI `--edition` override.
 * @returns {import('./desktop-brand.d.mts').DesktopBuildEdition | undefined} Validated edition or undefined when unset.
 */
export function resolveDesktopEdition(env = process.env, explicitPath = undefined) {
  const configured = explicitPath?.trim() || env[DESKTOP_EDITION_CONFIG_ENV]?.trim()
  if (configured === undefined || configured === '') return undefined
  const configPath = resolve(configured)
  const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
  return parseDesktopEdition(parsed, dirname(configPath))
}

/**
 * Stage `edition.json`, optional `cordis.patch.yml`, and optional managed `skills/` into `resources/edition`.
 * @param {import('./desktop-brand.d.mts').DesktopBuildEdition} edition - Resolved Desktop edition.
 * @param {string} destinationDir - Output directory mapped into `resources/edition`.
 * @returns {void}
 */
export function stageDesktopEdition(edition, destinationDir) {
  rmSync(destinationDir, { recursive: true, force: true })
  mkdirSync(destinationDir, { recursive: true })
  let stagedPatch
  if (edition.seedPatchFile !== undefined) {
    if (!existsSync(edition.seedPatchFile)) {
      throw new Error(`desktop edition: missing seedPatchFile ${edition.seedPatchFile}`)
    }
    copyFileSync(edition.seedPatchFile, join(destinationDir, 'cordis.patch.yml'))
    stagedPatch = 'cordis.patch.yml'
  }
  let stagedSkills
  if (edition.managedSkillsDir !== undefined) {
    if (!existsSync(edition.managedSkillsDir)) {
      throw new Error(`desktop edition: missing managedSkillsDir ${edition.managedSkillsDir}`)
    }
    cpSync(edition.managedSkillsDir, join(destinationDir, 'skills'), { recursive: true })
    stagedSkills = 'skills'
  }
  const runtimeEdition = {
    id: edition.id,
    profileBundles: [...edition.profileBundles],
    ...(edition.stripLibreOffice ? { stripLibreOffice: true } : {}),
    ...(stagedPatch === undefined ? {} : { seedPatchFile: stagedPatch }),
    ...(stagedSkills === undefined ? {} : { managedSkillsDir: stagedSkills }),
  }
  writeFileSync(join(destinationDir, 'edition.json'), `${JSON.stringify(runtimeEdition, null, 2)}\n`)
}

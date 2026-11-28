/** Pure, Node-free Desktop brand configuration schema, defaults, and text helpers. */

/** Window and surface color tokens owned by the Electron shell chrome. */
export interface DesktopBrandChrome {
  readonly darkBackground: string
  readonly surfaceBackground: string
  readonly darkSymbolColor: string
  readonly welcomeBackground: string
}

/** Complete Desktop brand configuration; defaults match stock DeepSeek Harness. */
export interface DesktopBrand {
  readonly id: string
  readonly productName: string
  readonly appId: string
  readonly artifactPrefix: string
  readonly executableName: string
  readonly cliName: string
  readonly protocolScheme: string
  readonly copyright: string
  readonly userDataName: string | undefined
  readonly homeDirName: string | undefined
  readonly homeEnvVar: string | undefined
  readonly darkOnly: boolean
  readonly authMode: 'deepseek' | 'pool-key'
  readonly primaryCredentialRef: string | undefined
  readonly updatesEnabled: boolean
  readonly mandatoryUpdateEnabled: boolean
  readonly chrome: DesktopBrandChrome
  readonly registryOwnerKey: string
  readonly resourcesDir: string | undefined
  readonly installerAssetsDir: string | undefined
  readonly messages: Readonly<Record<string, string>>
}

/** Narrow brand payload passed to the sandboxed Welcome preload and renderer. */
export interface DesktopWelcomeBrand {
  readonly id: string
  readonly productName: string
  readonly cliName: string
  readonly darkOnly: boolean
  readonly authMode: 'deepseek' | 'pool-key'
  readonly brandMarkSrc?: string
  readonly messages: Readonly<Record<string, string>>
}

/** Stock DeepSeek Harness brand defaults; active whenever no brand overlay is present. */
export const DEFAULT_DESKTOP_BRAND: DesktopBrand = {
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
  chrome: {
    darkBackground: '#1b1b1c',
    surfaceBackground: '#f9fafb',
    darkSymbolColor: '#f9fafb',
    welcomeBackground: '#FFFFFF',
  },
  registryOwnerKey: 'Software\\DeepSeekHarness\\Command',
  resourcesDir: undefined,
  installerAssetsDir: undefined,
  messages: {},
}

const APP_ID_PATTERN = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/u
const ARTIFACT_PREFIX_PATTERN = /^[a-z0-9][a-z0-9-]*$/u
const CLI_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/u
const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*$/u
const ENV_VAR_PATTERN = /^[A-Z_][A-Z0-9_]*$/u
const CREDENTIAL_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u
const HEX_COLOR_PATTERN = /^#(?:[\da-f]{6}|[\da-f]{8})$/iu

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`desktop brand: ${key} must be a non-empty string`)
  }
  return value.trim()
}

function stringOrDefault(record: Record<string, unknown>, key: string, fallback: string, allowEmpty = false): string {
  const value = record[key]
  if (value === undefined) return fallback
  if (typeof value !== 'string' || (!allowEmpty && value.trim() === '')) {
    throw new Error(`desktop brand: ${key} must be a ${allowEmpty ? '' : 'non-empty '}string`)
  }
  return allowEmpty ? value : value.trim()
}

function booleanOrDefault(record: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = record[key]
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw new Error(`desktop brand: ${key} must be a boolean`)
  return value
}

function colorOrDefault(record: Record<string, unknown>, key: string, fallback: string): string {
  const value = stringOrDefault(record, key, fallback)
  if (!HEX_COLOR_PATTERN.test(value)) {
    throw new Error(`desktop brand: chrome.${key} must be a 6- or 8-digit hex color`)
  }
  return value
}

/**
 * Validate and normalize a raw JSON brand overlay against stock defaults.
 * @param value - Parsed JSON object.
 * @returns Normalized {@link DesktopBrand} with stock fallbacks for omitted fields.
 */
export function parseDesktopBrand(value: unknown): DesktopBrand {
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
  const rawAuthMode = value.authMode ?? DEFAULT_DESKTOP_BRAND.authMode
  if (rawAuthMode !== 'deepseek' && rawAuthMode !== 'pool-key') {
    throw new Error('desktop brand: authMode must be "deepseek" or "pool-key"')
  }
  const primaryCredentialRef = optionalString(value, 'primaryCredentialRef')
  if (primaryCredentialRef !== undefined && !CREDENTIAL_REF_PATTERN.test(primaryCredentialRef)) {
    throw new Error('desktop brand: primaryCredentialRef must be a valid credential reference')
  }
  if (rawAuthMode === 'pool-key' && primaryCredentialRef === undefined) {
    throw new Error('desktop brand: authMode "pool-key" requires primaryCredentialRef')
  }
  const updatesEnabled = booleanOrDefault(value, 'updatesEnabled', DEFAULT_DESKTOP_BRAND.updatesEnabled)
  const mandatoryUpdateEnabled = booleanOrDefault(value, 'mandatoryUpdateEnabled', DEFAULT_DESKTOP_BRAND.mandatoryUpdateEnabled)
  const rawChrome = value.chrome
  if (rawChrome !== undefined && !isRecord(rawChrome)) throw new Error('desktop brand: chrome must be an object')
  const chromeSource = rawChrome ?? {}
  const chrome: DesktopBrandChrome = {
    darkBackground: colorOrDefault(chromeSource, 'darkBackground', DEFAULT_DESKTOP_BRAND.chrome.darkBackground),
    surfaceBackground: colorOrDefault(chromeSource, 'surfaceBackground', DEFAULT_DESKTOP_BRAND.chrome.surfaceBackground),
    darkSymbolColor: colorOrDefault(chromeSource, 'darkSymbolColor', DEFAULT_DESKTOP_BRAND.chrome.darkSymbolColor),
    welcomeBackground: colorOrDefault(chromeSource, 'welcomeBackground', DEFAULT_DESKTOP_BRAND.chrome.welcomeBackground),
  }
  const registryOwnerKey = stringOrDefault(value, 'registryOwnerKey', DEFAULT_DESKTOP_BRAND.registryOwnerKey)
  const resourcesDir = optionalString(value, 'resourcesDir')
  const installerAssetsDir = optionalString(value, 'installerAssetsDir')
  const rawMessages = value.messages
  if (rawMessages !== undefined && !isRecord(rawMessages)) throw new Error('desktop brand: messages must be a string dictionary')
  const messages: Record<string, string> = {}
  for (const [key, text] of Object.entries(rawMessages ?? {})) {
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
    authMode: rawAuthMode,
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
 * Whether a brand config differs from stock DeepSeek Harness defaults.
 * @param brand - Normalized Desktop brand configuration.
 * @returns true when any branding or mode override is active.
 */
export function isCustomDesktopBrand(brand: DesktopBrand): boolean {
  return brand.id !== DEFAULT_DESKTOP_BRAND.id
    || brand.productName !== DEFAULT_DESKTOP_BRAND.productName
    || brand.appId !== DEFAULT_DESKTOP_BRAND.appId
    || brand.artifactPrefix !== DEFAULT_DESKTOP_BRAND.artifactPrefix
    || brand.executableName !== DEFAULT_DESKTOP_BRAND.executableName
    || brand.cliName !== DEFAULT_DESKTOP_BRAND.cliName
    || brand.protocolScheme !== DEFAULT_DESKTOP_BRAND.protocolScheme
    || brand.copyright !== DEFAULT_DESKTOP_BRAND.copyright
    || brand.userDataName !== undefined
    || brand.homeDirName !== undefined
    || brand.homeEnvVar !== undefined
    || brand.darkOnly
    || brand.authMode !== DEFAULT_DESKTOP_BRAND.authMode
    || brand.primaryCredentialRef !== undefined
    || !brand.updatesEnabled
    || !brand.mandatoryUpdateEnabled
    || brand.chrome.darkBackground !== DEFAULT_DESKTOP_BRAND.chrome.darkBackground
    || brand.chrome.surfaceBackground !== DEFAULT_DESKTOP_BRAND.chrome.surfaceBackground
    || brand.chrome.darkSymbolColor !== DEFAULT_DESKTOP_BRAND.chrome.darkSymbolColor
    || brand.chrome.welcomeBackground !== DEFAULT_DESKTOP_BRAND.chrome.welcomeBackground
    || brand.registryOwnerKey !== DEFAULT_DESKTOP_BRAND.registryOwnerKey
    || Object.keys(brand.messages).length > 0
}

/**
 * Replace stock product and CLI names inside a localized message string.
 * @param text - Stock message text.
 * @param brand - Brand identity supplying product and CLI names.
 * @returns Text with brand tokens substituted when customized, otherwise unchanged.
 */
export function applyBrandMessageTokens(
  text: string,
  brand: Pick<DesktopBrand, 'productName' | 'cliName'>,
): string {
  let result = text
  if (brand.productName !== DEFAULT_DESKTOP_BRAND.productName) {
    result = result.replaceAll(DEFAULT_DESKTOP_BRAND.productName, brand.productName)
  }
  if (brand.cliName !== DEFAULT_DESKTOP_BRAND.cliName) {
    result = result.replace(/\bdsh\b/gu, brand.cliName)
  }
  return result
}

/**
 * Build the narrow renderer-safe brand payload carried to the Welcome window.
 * @param brand - Full Desktop brand configuration.
 * @param brandMarkSrc - Optional data URI or local path for a custom brand mark image.
 * @returns Minimal payload without filesystem paths or credential references.
 */
export function toWelcomeBrand(brand: DesktopBrand, brandMarkSrc?: string): DesktopWelcomeBrand {
  return {
    id: brand.id,
    productName: brand.productName,
    cliName: brand.cliName,
    darkOnly: brand.darkOnly,
    authMode: brand.authMode,
    ...(brandMarkSrc === undefined ? {} : { brandMarkSrc }),
    messages: brand.messages,
  }
}

/** Encode a Welcome brand payload for Electron `additionalArguments` without Node builtins. */
export function encodeWelcomeBrand(brand: DesktopWelcomeBrand): string {
  return encodeURIComponent(JSON.stringify(brand))
}

/** Decode a Welcome brand payload from Electron `additionalArguments` without Node builtins. */
export function decodeWelcomeBrand(encoded: string): DesktopWelcomeBrand {
  const value: unknown = JSON.parse(decodeURIComponent(encoded))
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.productName !== 'string'
    || typeof value.cliName !== 'string' || typeof value.darkOnly !== 'boolean'
    || (value.authMode !== 'deepseek' && value.authMode !== 'pool-key')) {
    throw new Error('desktop welcome: invalid brand payload')
  }
  const messages: Record<string, string> = {}
  if (isRecord(value.messages)) {
    for (const [key, text] of Object.entries(value.messages)) {
      if (typeof text === 'string') messages[key] = text
    }
  }
  return {
    id: value.id,
    productName: value.productName,
    cliName: value.cliName,
    darkOnly: value.darkOnly,
    authMode: value.authMode,
    ...(typeof value.brandMarkSrc === 'string' ? { brandMarkSrc: value.brandMarkSrc } : {}),
    messages,
  }
}

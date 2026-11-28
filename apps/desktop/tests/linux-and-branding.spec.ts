/** Unit coverage for Linux x64 packaging, parameterized brand/edition overlays, and pool-key Welcome. */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_DESKTOP_BRAND,
  decodeWelcomeBrand,
  encodeWelcomeBrand,
  isCustomDesktopBrand,
  loadRuntimeDesktopBrand,
  parseDesktopBrand,
  readBrandMarkDataUri,
  resolveBrandedDshHome,
  toWelcomeBrand,
} from '../src/brand.ts'
import { DESKTOP_HOST_RUNTIME_FILES, DESKTOP_PACKAGES_DIR, readDesktopCorePackageSet } from '../src/core-package-set.ts'
import { en, getDesktopMessages, resolveDesktopLocale } from '../src/locale.ts'
import { resolveDesktopPaths } from '../src/paths.ts'
import { DesktopProjectManager } from '../src/project-manager.ts'
import { serveWebDocument } from '../src/web-document.ts'
import { connectDesktopWelcome } from '../src/welcome-backend.ts'
import {
  parseDesktopEdition,
  resolveDesktopBrand,
  resolveDesktopEdition,
  stageDesktopBrand,
  stageDesktopEdition,
} from '../scripts/desktop-brand.mjs'
import {
  localLinuxPackageEnvironment,
  localUnsignedPackageEnvironment,
  validateDesktopPackageEnvironment,
} from '../scripts/desktop-package-environment.mjs'
import { probeDesktopToolchain } from '../scripts/desktop-toolchain-preflight.ts'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'
import { readInstallerLocales, renderInstallerStrings } from '../scripts/installer-locales.mjs'
import { matchingArchitecture } from '../scripts/native-package-builds.mjs'
import { prepareDesktopCli } from '../scripts/prepare-cli.ts'
import { prepareDesktopPackageSet } from '../scripts/prepare-package-set.ts'
import { resolvePackagedRuntimePaths } from '../scripts/smoke-packaged-runtime.ts'
import { renderNsisBrandDefines } from '../scripts/windows-directory-installer.mjs'
import { runtimeFixture } from './runtime-fixture.ts'

const roots: string[] = []
function tempRoot(prefix = 'raven-desktop-'): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

const RAVEN_BRAND_RAW = {
  id: 'raven',
  productName: 'Raven',
  appId: 'nl.dataraven.raven',
  artifactPrefix: 'raven',
  executableName: 'raven',
  cliName: 'raven',
  protocolScheme: 'raven',
  copyright: 'Copyright © 2026 DataRaven',
  userDataName: 'Raven',
  homeDirName: '.raven',
  homeEnvVar: 'RAVEN_HOME',
  darkOnly: true,
  authMode: 'pool-key',
  primaryCredentialRef: 'HARNESS_POOL_UNIFY_KEY',
  updatesEnabled: false,
  mandatoryUpdateEnabled: false,
  chrome: {
    darkBackground: '#0c0d0f',
    surfaceBackground: '#111215',
    darkSymbolColor: '#e7e4dc',
    welcomeBackground: '#0c0d0f',
  },
  registryOwnerKey: 'Software\\DataRaven\\Raven\\Command',
  messages: {
    welcomeKeyTitle: 'Connect your DataRaven Pool key',
    welcomeKeyDescription: 'Paste your DataRaven Pool API key to sync models and start coding.',
  },
} as const

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('Linux x64 packaging support', () => {
  it('validates Linux unsigned packaging environment and branded unsigned Windows builds', () => {
    const linuxEnv = localLinuxPackageEnvironment({
      PATH: '/usr/bin',
      DSH_DESKTOP_APP_ID: 'com.stale.release',
      DOWNLOAD_PROD_COS_SECRET_KEY: 'secret',
    })
    expect(linuxEnv).toEqual({
      PATH: '/usr/bin',
      DSH_DESKTOP_APP_ID: 'com.deepseek.harness',
      DSH_DESKTOP_UNSIGNED: '1',
    })
    expect(() => {
      validateDesktopPackageEnvironment(linuxEnv, { platform: 'linux', arch: 'x64' }, { unsigned: true })
    }).not.toThrow()

    const root = tempRoot()
    const brandFile = join(root, 'raven-brand.json')
    writeFileSync(brandFile, JSON.stringify(RAVEN_BRAND_RAW))
    const ravenWinEnv = localUnsignedPackageEnvironment({
      PATH: 'C:\\Windows\\System32',
      DSH_DESKTOP_BRAND_CONFIG: brandFile,
    })
    expect(ravenWinEnv.DSH_DESKTOP_APP_ID).toBe('nl.dataraven.raven')
    expect(() => {
      validateDesktopPackageEnvironment(ravenWinEnv, { platform: 'win32', arch: 'x64' }, { unsigned: true })
    }).not.toThrow()

    // Stock unbranded Windows unsigned builds still enforce mandatory update policy.
    expect(() => {
      validateDesktopPackageEnvironment({ DSH_DESKTOP_APP_ID: 'com.deepseek.harness' }, { platform: 'win32', arch: 'x64' }, { unsigned: true })
    }).toThrow(/DSH_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN/u)
  })

  it('probes only tar on Linux toolchain preflight', async () => {
    const failures = await probeDesktopToolchain('linux', {})
    expect(failures).toEqual([])
  })

  it('verifies ELF 64-bit x64 and arm64 native addon headers', () => {
    const makeElf = (machine: number) => {
      const bytes = Buffer.alloc(64)
      bytes[0] = 0x7f
      bytes[1] = 0x45
      bytes[2] = 0x4c
      bytes[3] = 0x46
      bytes[4] = 2 // ELFCLASS64
      bytes[5] = 1 // ELFDATA2LSB
      bytes.writeUInt16LE(machine, 18)
      return bytes
    }
    expect(matchingArchitecture(makeElf(0x3e), { platform: 'linux', arch: 'x64' })).toBe(true)
    expect(matchingArchitecture(makeElf(0xb7), { platform: 'linux', arch: 'arm64' })).toBe(true)
    expect(matchingArchitecture(makeElf(0xb7), { platform: 'linux', arch: 'x64' })).toBe(false)
    expect(matchingArchitecture(makeElf(0x3e), { platform: 'darwin', arch: 'x64' })).toBe(false)
  })

  it('prepares executable Linux and branded CLI wrappers without mutating stock defaults', () => {
    const root = tempRoot()
    const stockLinux = join(root, 'stock-linux')
    prepareDesktopCli(stockLinux, 'linux')
    const stockBin = join(stockLinux, 'bin', 'dsh')
    expect(existsSync(stockBin)).toBe(true)
    expect(statSync(stockBin).mode & 0o111).not.toBe(0)
    expect(readFileSync(stockBin, 'utf8')).toContain('../DeepSeek Harness')
    expect(readFileSync(stockBin, 'utf8')).toContain('../MacOS/DeepSeek Harness')

    const ravenBrand = parseDesktopBrand(RAVEN_BRAND_RAW)
    const ravenLinux = join(root, 'raven-linux')
    prepareDesktopCli(ravenLinux, 'linux', ravenBrand)
    const ravenBin = join(ravenLinux, 'bin', 'raven')
    expect(existsSync(ravenBin)).toBe(true)
    expect(statSync(ravenBin).mode & 0o111).not.toBe(0)
    const ravenSh = readFileSync(ravenBin, 'utf8')
    expect(ravenSh).toContain('../raven')
    expect(ravenSh).toContain('../MacOS/Raven')

    const ravenWin = join(root, 'raven-win')
    prepareDesktopCli(ravenWin, 'win32', ravenBrand)
    const ravenCmd = readFileSync(join(ravenWin, 'bin', 'raven.cmd'), 'utf8')
    expect(ravenCmd).toContain('Raven.exe')
  })

  it('resolves packaged smoke runtime paths for linux-x64 and branded targets', () => {
    expect(resolvePackagedRuntimePaths('linux-x64', '/artifacts')).toEqual({
      application: join('/artifacts', 'linux-unpacked'),
      resources: join('/artifacts', 'linux-unpacked', 'resources'),
      executable: join('/artifacts', 'linux-unpacked', 'DeepSeek Harness'),
    })
    const raven = parseDesktopBrand(RAVEN_BRAND_RAW)
    expect(resolvePackagedRuntimePaths('linux-x64', '/artifacts', raven)).toEqual({
      application: join('/artifacts', 'linux-unpacked'),
      resources: join('/artifacts', 'linux-unpacked', 'resources'),
      executable: join('/artifacts', 'linux-unpacked', 'raven'),
    })
    expect(resolvePackagedRuntimePaths('win-x64', '/artifacts', raven)).toEqual({
      application: join('/artifacts', 'win-unpacked'),
      resources: join('/artifacts', 'win-unpacked', 'resources'),
      executable: join('/artifacts', 'win-unpacked', 'Raven.exe'),
    })
  })

  it('builds Linux x64 electron-builder config with glibc LibreOffice glob, brand overrides, and optional LibreOffice stripping', () => {
    const stockLinux = createElectronBuilderConfig({
      DSH_DESKTOP_APP_ID: 'com.deepseek.harness',
      DSH_DESKTOP_TARGET_PLATFORM: 'linux',
      DSH_DESKTOP_TARGET_ARCH: 'x64',
      DSH_DESKTOP_UNSIGNED: '1',
    }, 'linux', 'x64')
    expect(stockLinux.productName).toBe('DeepSeek Harness')
    expect(stockLinux.artifactName).toBe('deepseek-harness-${version}-${os}-${arch}-unsigned.${ext}')
    expect(stockLinux.asarUnpack).toContain('**/node_modules/@deepseek-ai/libreoffice-kit-linux-x64-glibc/**/*')
    expect(stockLinux.linux).toMatchObject({
      executableName: 'DeepSeek Harness',
      desktop: { entry: { Name: 'DeepSeek Harness', StartupWMClass: 'DeepSeek Harness', MimeType: 'x-scheme-handler/dsh;' } },
    })

    const root = tempRoot()
    const assets = join(root, 'brand-assets')
    mkdirSync(assets)
    writeFileSync(join(assets, 'icon.png'), 'png-bytes')
    writeFileSync(join(assets, 'icon-windows.png'), 'win-png-bytes')
    const brandPath = join(root, 'raven-brand.json')
    writeFileSync(brandPath, JSON.stringify({ ...RAVEN_BRAND_RAW, resourcesDir: './brand-assets' }))
    const editionPath = join(root, 'raven-edition.json')
    writeFileSync(editionPath, JSON.stringify({
      id: 'raven',
      profileBundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
      stripLibreOffice: true,
    }))
    const ravenLinux = createElectronBuilderConfig({
      DSH_DESKTOP_BRAND_CONFIG: brandPath,
      DSH_DESKTOP_EDITION_CONFIG: editionPath,
      DSH_DESKTOP_TARGET_PLATFORM: 'linux',
      DSH_DESKTOP_TARGET_ARCH: 'x64',
      DSH_DESKTOP_UNSIGNED: '1',
    }, 'linux', 'x64')
    expect(ravenLinux.appId).toBe('nl.dataraven.raven')
    expect(ravenLinux.productName).toBe('Raven')
    expect(ravenLinux.copyright).toBe('Copyright © 2026 DataRaven')
    expect(ravenLinux.artifactName).toBe('raven-${version}-${os}-${arch}-unsigned.${ext}')
    expect(ravenLinux.protocols).toEqual([{ name: 'Raven', schemes: ['raven'] }])
    expect(ravenLinux.linux).toMatchObject({
      icon: join(assets, 'icon.png'),
      executableName: 'raven',
      desktop: { entry: { Name: 'Raven', StartupWMClass: 'raven', MimeType: 'x-scheme-handler/raven;' } },
    })
    expect(ravenLinux.asarUnpack.some(pattern => pattern.includes('libreoffice-kit'))).toBe(false)
    expect(ravenLinux.extraResources.some(entry => entry.to === 'brand')).toBe(true)
    expect(ravenLinux.extraResources.some(entry => entry.to === 'edition')).toBe(true)
  })
})

describe('Parameterized brand overlay', () => {
  it('keeps stock defaults identical when no brand config is active', () => {
    expect(resolveDesktopBrand({})).toEqual(DEFAULT_DESKTOP_BRAND)
    expect(isCustomDesktopBrand(DEFAULT_DESKTOP_BRAND)).toBe(false)
    expect(loadRuntimeDesktopBrand({ resourcesPath: undefined, isPackaged: false, env: {} })).toEqual({
      brand: DEFAULT_DESKTOP_BRAND,
      assetsDir: undefined,
    })
    expect(getDesktopMessages(en, DEFAULT_DESKTOP_BRAND)).toBe(en)
    expect(renderNsisBrandDefines(DEFAULT_DESKTOP_BRAND)).toBe('')
  })

  it('loads, stages, and applies Raven brand config across locale, paths, web document, and NSIS', async () => {
    const root = tempRoot()
    const assetsDir = join(root, 'assets')
    mkdirSync(assetsDir)
    writeFileSync(join(assetsDir, 'welcome-brand.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    const configPath = join(root, 'raven-brand.json')
    writeFileSync(configPath, JSON.stringify({ ...RAVEN_BRAND_RAW, resourcesDir: './assets' }))

    const buildBrand = resolveDesktopBrand({ DSH_DESKTOP_BRAND_CONFIG: configPath })
    expect(isCustomDesktopBrand(buildBrand)).toBe(true)
    expect(buildBrand.resourcesDir).toBe(assetsDir)

    const resourcesDir = join(root, 'resources')
    stageDesktopBrand(buildBrand, join(resourcesDir, 'brand'))
    const runtimeLoaded = loadRuntimeDesktopBrand({ resourcesPath: resourcesDir, isPackaged: true, env: {} })
    expect(runtimeLoaded.brand.productName).toBe('Raven')
    expect(runtimeLoaded.brand.resourcesDir).toBeUndefined()
    expect(readBrandMarkDataUri(runtimeLoaded.assetsDir)).toMatch(/^data:image\/svg\+xml;base64,/u)

    const welcomePayload = toWelcomeBrand(runtimeLoaded.brand, readBrandMarkDataUri(runtimeLoaded.assetsDir))
    expect(decodeWelcomeBrand(encodeWelcomeBrand(welcomePayload))).toEqual(welcomePayload)

    // Home path isolation: RAVEN_HOME > DSH_HOME > ~/.raven
    expect(resolveBrandedDshHome(runtimeLoaded.brand, {})).toBe(join(homedir(), '.raven'))
    expect(resolveBrandedDshHome(runtimeLoaded.brand, { DSH_HOME: join(root, 'dsh-override') })).toBe(join(root, 'dsh-override'))
    expect(resolveBrandedDshHome(runtimeLoaded.brand, {
      DSH_HOME: join(root, 'dsh-override'),
      RAVEN_HOME: join(root, 'raven-override'),
    })).toBe(join(root, 'raven-override'))
    expect(resolveDesktopPaths(undefined, runtimeLoaded.brand, { RAVEN_HOME: join(root, 'raven-override') }).profile)
      .toBe(join(root, 'raven-override', 'profiles', 'desktop'))

    // Locale token substitution and explicit message overrides
    const ravenLocale = resolveDesktopLocale('en-US', runtimeLoaded.brand)
    expect(ravenLocale.messages.aboutMenu).toBe('About Raven')
    expect(ravenLocale.messages.cliCommandMenu).toBe('Manage raven Command…')
    expect(ravenLocale.messages.welcomeKeyTitle).toBe('Connect your DataRaven Pool key')
    expect(en.aboutMenu).toBe('About DeepSeek Harness')

    // Web document title and anti-flash dark background injection
    const webRoot = join(root, 'web-dist')
    mkdirSync(webRoot)
    writeFileSync(join(webRoot, 'index.html'), '<html><head><title>DeepSeek Harness</title></head><body></body></html>')
    const brandedResponse = await serveWebDocument(new Request('dsh-app://app/'), webRoot, runtimeLoaded.brand)
    const brandedHtml = await brandedResponse.text()
    expect(brandedHtml).toContain('<title>Raven</title>')
    expect(brandedHtml).toContain('html,body{background:#0c0d0f;}')

    // NSIS strings interpolation + brand defines without editing disk locale JSONs
    const nsisStrings = renderInstallerStrings(readInstallerLocales(), { productName: 'Raven' })
    expect(nsisStrings).toContain('Raven')
    expect(nsisStrings).not.toContain('DeepSeek Harness')
    const defines = renderNsisBrandDefines(runtimeLoaded.brand)
    expect(defines).toContain('!define DSH_COMMAND_OWNER_KEY "Software\\DataRaven\\Raven\\Command"')
    expect(defines).toContain('!define DSH_PROTOCOL_KEY "Software\\Classes\\raven"')
    expect(defines).toContain('!define DSH_CLI_NAME "raven"')
    expect(defines).toContain('!define DSH_DARK_BG "0C0D0F"')
    expect(defines).toContain('!define DSH_DARK_BG_COLORREF 0x0F0D0C')
    expect(defines).toContain('!define DSH_DARK_FG "E7E4DC"')
    expect(defines).toContain('!define DSH_DARK_FG_COLORREF 0xDCE4E7')
  })

  it('rejects pool-key authMode without primaryCredentialRef', () => {
    expect(() => parseDesktopBrand({ id: 'broken', authMode: 'pool-key' })).toThrow(/primaryCredentialRef/u)
  })
})

describe('Pool-key Welcome backend', () => {
  it('never calls /api/account/getState and saves HARNESS_POOL_UNIFY_KEY with fail-open pool refresh', async () => {
    const keys = new Map<string, string>()
    const calledPaths: string[] = []
    const send = vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname
      calledPaths.push(path)
      if (path === '/api/account/getState') {
        throw new Error('account/getState must never be called in pool-key mode')
      }
      if (path === '/api/pools/refresh') {
        return new Response(null, { status: 404 })
      }
      const { rpcId, method, payload } = JSON.parse(init!.body as string) as {
        rpcId: string
        method: string
        payload: { args: { ref?: string; value?: string; refs?: string[] } }
      }
      let value: unknown
      if (method === 'settings/describe') {
        value = { namespaces: [{ ns: 'locale', value: {} }, { ns: 'ui-theme', value: { preference: 'dark' } }] }
      } else if (method === 'llm/listConfigurableProviders') {
        value = []
      } else if (method === 'credentials/describe') {
        value = Object.fromEntries((payload.args.refs ?? []).map(ref => [ref, { configured: keys.has(ref), writable: true }]))
      } else if (method === 'credentials/set') {
        keys.set(payload.args.ref!, payload.args.value!)
        value = undefined
      }
      return Response.json({ type: 'server-response', rpcId, result: { ok: true, value } })
    })

    const backend = connectDesktopWelcome('http://127.0.0.1:19400/', 'dsh-auth=test', send, {
      authMode: 'pool-key',
      primaryCredentialRef: 'HARNESS_POOL_UNIFY_KEY',
      env: {},
    })

    expect(await backend.read()).toEqual({
      loggedIn: false,
      hasApiKey: false,
      writable: true,
      localePreference: null,
      themePreference: 'dark',
    })
    expect(calledPaths).not.toContain('/api/account/getState')

    expect(await backend.save('rvn-secret-key')).toEqual({ ok: true })
    expect(keys.get('HARNESS_POOL_UNIFY_KEY')).toBe('rvn-secret-key')
    expect(calledPaths).toContain('/api/pools/refresh')
    expect(calledPaths).not.toContain('/api/account/getState')

    expect(await backend.read()).toMatchObject({ loggedIn: false, hasApiKey: true, writable: true })
  })
})

describe('Edition overlay packaging and profile seeding', () => {
  it('packs extraRootPackages from extraTarballsDir into the offline desktop package set', () => {
    const root = tempRoot()
    const coreDir = join(root, 'core-tarballs')
    const extraDir = join(root, 'extra-tarballs')
    mkdirSync(coreDir)
    mkdirSync(extraDir)
    const pack = (dir: string, stem: string, manifest: Record<string, unknown>, extraFiles: readonly string[] = []) => {
      const folder = join(root, 'stage', stem, 'package')
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'package.json'), JSON.stringify(manifest))
      for (const file of extraFiles) {
        mkdirSync(join(folder, file, '..'), { recursive: true })
        writeFileSync(join(folder, file), '')
      }
      execFileSync('tar', ['-czf', join(dir, `${stem}.tgz`), '-C', join(folder, '..'), 'package'])
    }
    pack(coreDir, 'dsh', { name: '@deepseek-ai/dsh', version: '1.0.0' })
    pack(coreDir, 'dsh-desktop-host', { name: '@deepseek-ai/dsh-desktop-host', version: '1.0.0' }, DESKTOP_HOST_RUNTIME_FILES)
    pack(extraDir, 'arro-dsh-raven-brand', { name: '@arro/dsh-raven-brand', version: '0.1.0' })
    pack(extraDir, 'arro-dsh-pool-core', { name: '@arro/dsh-pool-core', version: '0.1.0' })

    const out = join(root, 'package-set')
    prepareDesktopPackageSet(
      [coreDir, extraDir],
      out,
      { platform: 'linux', arch: 'x64' },
      ['@arro/dsh-raven-brand', '@arro/dsh-pool-core'],
    )
    const set = readDesktopCorePackageSet(out, '1.0.0')
    expect(set.packages.map(entry => entry.name)).toEqual([
      '@arro/dsh-pool-core',
      '@arro/dsh-raven-brand',
      '@deepseek-ai/dsh',
      '@deepseek-ai/dsh-desktop-host',
    ])
    expect(existsSync(join(out, DESKTOP_PACKAGES_DIR, 'arro-dsh-raven-brand.tgz'))).toBe(true)
  })

  it('seeds profile bundles, cordis.patch.yml, and managed skills on first boot and upgrades non-destructively', async () => {
    const root = tempRoot()
    const dsh = join(root, 'resources', 'dsh')
    runtimeFixture(dsh)

    const sourceEditionDir = join(root, 'edition-src')
    const skillsSrc = join(sourceEditionDir, 'skills', 'code-review')
    mkdirSync(skillsSrc, { recursive: true })
    writeFileSync(join(skillsSrc, 'SKILL.md'), '# Raven Code Review\n')
    writeFileSync(join(sourceEditionDir, 'seed.yml'), '- id: ui-brand-official\n  disabled: true\n')
    const editionConfigPath = join(sourceEditionDir, 'raven-edition.json')
    writeFileSync(editionConfigPath, JSON.stringify({
      id: 'raven',
      profileBundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@arro/dsh-raven-brand'],
      seedPatchFile: './seed.yml',
      managedSkillsDir: './skills',
    }))

    const buildEdition = resolveDesktopEdition({ DSH_DESKTOP_EDITION_CONFIG: editionConfigPath })
    expect(buildEdition).toBeDefined()
    const stagedEditionDir = join(root, 'resources', 'edition')
    stageDesktopEdition(buildEdition!, stagedEditionDir)

    const ravenHome = join(root, '.raven')
    const manager = new DesktopProjectManager(resolveDesktopPaths(ravenHome), { dsh, editionDir: stagedEditionDir })
    await manager.applyRelease()

    const manifestPath = join(manager.paths.profile, 'package.json')
    const patchPath = join(manager.paths.profile, 'cordis.patch.yml')
    const manifest1 = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dsh: { profile: { bundles: string[] } } }
    expect(manifest1.dsh.profile.bundles).toEqual([
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      '@arro/dsh-raven-brand',
    ])
    expect(readFileSync(patchPath, 'utf8')).toContain('ui-brand-official')
    expect(readFileSync(join(ravenHome, 'skills', 'code-review', 'SKILL.md'), 'utf8')).toBe('# Raven Code Review\n')

    // Simulate user edits to cordis.patch.yml and a user-installed bundle, plus an upgraded edition with a new bundle.
    writeFileSync(patchPath, '- id: user-custom\n  disabled: false\n')
    manifest1.dsh.profile.bundles.push('user-plugin')
    writeFileSync(manifestPath, `${JSON.stringify(manifest1, null, 2)}\n`)
    writeFileSync(join(ravenHome, 'skills', 'code-review', 'SKILL.md'), '# User Customized Skill\n')

    const upgradedEdition = parseDesktopEdition({
      id: 'raven',
      profileBundles: [
        '@deepseek-ai/dsh-base',
        '@deepseek-ai/dsh-web-app',
        '@arro/dsh-raven-brand',
        '@arro/dsh-pool-core',
      ],
      seedPatchFile: join(sourceEditionDir, 'seed.yml'),
      managedSkillsDir: join(sourceEditionDir, 'skills'),
    })
    stageDesktopEdition(upgradedEdition, stagedEditionDir)

    await manager.applyRelease()
    const manifest2 = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dsh: { profile: { bundles: string[] } } }
    expect(manifest2.dsh.profile.bundles).toEqual([
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      '@arro/dsh-raven-brand',
      'user-plugin',
      '@arro/dsh-pool-core',
    ])
    expect(readFileSync(patchPath, 'utf8')).toBe('- id: user-custom\n  disabled: false\n')
    expect(readFileSync(join(ravenHome, 'skills', 'code-review', 'SKILL.md'), 'utf8')).toBe('# User Customized Skill\n')
  })
})

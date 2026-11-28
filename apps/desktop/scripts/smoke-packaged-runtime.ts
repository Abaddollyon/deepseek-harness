/** Validate the assembled application, including native Office conversion outside ASAR. */
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  desktopArtifactOutput,
  resolveDesktopBuildTarget,
  resolveDesktopTargetBuildPaths,
  type DesktopBuildTarget,
} from './desktop-build-paths.mjs'
import { readDesktopRuntime, verifyDesktopRuntime } from '../src/runtime-tree.ts'
import { verifyWindowsCode } from './windows-runtime-signature.mjs'
import { smokePreparedRuntime } from './smoke-prepared-runtime.ts'
import { resolveDesktopPackageTarget } from './package-target.ts'
import { DEFAULT_DESKTOP_BRAND, resolveDesktopBrand, resolveDesktopEdition, type DesktopBrand } from './desktop-brand.mjs'

/** Packaged application directory, resources path, and main executable for one target. */
export interface PackagedRuntimePaths {
  readonly application: string
  readonly resources: string
  readonly executable: string
}

/**
 * Resolve packaged output locations for one build target and brand.
 * @param target - Fixed Desktop build target.
 * @param artifacts - Artifact output directory written by electron-builder.
 * @param brand - Active Desktop brand configuration.
 * @returns Application directory, resources root, and Electron executable path.
 */
export function resolvePackagedRuntimePaths(
  target: DesktopBuildTarget,
  artifacts: string,
  brand: Pick<DesktopBrand, 'productName' | 'executableName'> = DEFAULT_DESKTOP_BRAND,
): PackagedRuntimePaths {
  if (target === 'win-x64') {
    const application = join(artifacts, 'win-unpacked')
    return {
      application,
      resources: join(application, 'resources'),
      executable: join(application, `${brand.productName}.exe`),
    }
  }
  if (target === 'linux-x64') {
    const application = join(artifacts, 'linux-unpacked')
    return {
      application,
      resources: join(application, 'resources'),
      executable: join(application, brand.executableName),
    }
  }
  const application = join(artifacts, target === 'mac-arm64' ? 'mac-arm64' : 'mac', `${brand.productName}.app`, 'Contents')
  return {
    application,
    resources: join(application, 'Resources'),
    executable: join(application, 'MacOS', brand.productName),
  }
}

async function main(): Promise<void> {
  const paths = resolveDesktopTargetBuildPaths()
  const { values } = parseArgs({
    options: { unsigned: { type: 'boolean', default: false }, 'skip-notarization': { type: 'boolean', default: false } },
    allowPositionals: false,
  })
  const target = resolveDesktopBuildTarget()
  const brand = resolveDesktopBrand(process.env)
  const edition = resolveDesktopEdition(process.env)
  const artifacts = desktopArtifactOutput(paths, { unsigned: values.unsigned, skipNotarization: values['skip-notarization'] }).directory
  const { application, resources, executable } = resolvePackagedRuntimePaths(target, artifacts, brand)
  const descriptor = await verifyDesktopRuntime(paths.dsh, readDesktopRuntime(paths.dsh).release.version,
    resolveDesktopPackageTarget(target))
  if (target === 'win-x64' && !values.unsigned) await verifyWindowsCode(application)
  const runtimeDir = join(resources, 'runtime')
  const packagedDsh = target === 'linux-x64' ? join(resources, 'dsh') : join(resources, 'app.asar', 'dsh')
  const packagedNode = target === 'linux-x64'
    ? join(runtimeDir, 'primary-runtime', 'dependencies', 'node', 'bin', 'node')
    : executable
  await smokePreparedRuntime(packagedDsh, packagedNode, runtimeDir, descriptor, {
    skipOfficeSmoke: edition?.stripLibreOffice === true,
  })
}

if (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1])) await main()

/** Package terminal launch scripts that reuse the installed Electron runtime. */

import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_DESKTOP_BRAND, type DesktopBrand } from './desktop-brand.mjs'

/**
 * Copy or brand-render the platform launcher into the application's public command directory.
 * @param destination - Physical runtime/cli directory prepared for the application.
 * @param platform - Target Desktop operating system.
 * @param brand - Optional Desktop brand; defaults to stock `dsh` / `DeepSeek Harness`.
 */
export function prepareDesktopCli(
  destination: string,
  platform: 'darwin' | 'win32' | 'linux',
  brand: Pick<DesktopBrand, 'cliName' | 'productName' | 'executableName'> = DEFAULT_DESKTOP_BRAND,
): void {
  const sourceName = platform === 'win32' ? 'dsh.cmd' : 'dsh'
  const sourcePath = join(import.meta.dirname, '..', 'cli', sourceName)
  const targetName = platform === 'win32' ? `${brand.cliName}.cmd` : brand.cliName
  const command = join(destination, 'bin', targetName)
  mkdirSync(join(destination, 'bin'), { recursive: true })
  const stockLauncher = brand.cliName === DEFAULT_DESKTOP_BRAND.cliName
    && brand.productName === DEFAULT_DESKTOP_BRAND.productName
    && brand.executableName === DEFAULT_DESKTOP_BRAND.executableName
  if (stockLauncher) {
    copyFileSync(sourcePath, command)
  } else if (platform === 'win32') {
    const rendered = readFileSync(sourcePath, 'utf8')
      .replaceAll(`${DEFAULT_DESKTOP_BRAND.productName}.exe`, `${brand.productName}.exe`)
    writeFileSync(command, rendered, 'utf8')
  } else {
    const rendered = readFileSync(sourcePath, 'utf8')
      .replaceAll(`../MacOS/${DEFAULT_DESKTOP_BRAND.productName}`, `../MacOS/${brand.productName}`)
      .replaceAll(`../${DEFAULT_DESKTOP_BRAND.executableName}`, `../${brand.executableName}`)
    writeFileSync(command, rendered, 'utf8')
  }
  if (platform !== 'win32') chmodSync(command, 0o755)
}

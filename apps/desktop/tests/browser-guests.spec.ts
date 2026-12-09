import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'
import { DESKTOP_IPC } from '../src/ipc.ts'

const sessionMocks = vi.hoisted(() => {
  const byPartition = new Map<string, {
    willDownload: Array<(event: { preventDefault: () => void }, item: Record<string, unknown>) => void>
    onBeforeRequest: ReturnType<typeof vi.fn>
  }>()
  const fromPartition = vi.fn((partition: string) => {
    let record = byPartition.get(partition)
    if (!record) {
      record = { willDownload: [], onBeforeRequest: vi.fn() }
      byPartition.set(partition, record)
    }
    return {
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      setDevicePermissionHandler: vi.fn(),
      setDisplayMediaRequestHandler: vi.fn(),
      on: vi.fn((event: string, listener: (ev: { preventDefault: () => void }, item: Record<string, unknown>) => void) => {
        if (event === 'will-download') record!.willDownload.push(listener)
      }),
      webRequest: { onBeforeRequest: record.onBeforeRequest },
    }
  })
  return { byPartition, fromPartition }
})

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: vi.fn(() => '/tmp/downloads') },
  session: { fromPartition: sessionMocks.fromPartition },
}))

const { DesktopBrowserGuests, isOAuthPopupUrl, persistentBrowserPartition } = await import('../src/browser-guests.ts')

afterEach(() => {
  sessionMocks.byPartition.clear()
  vi.clearAllMocks()
})

function makeWindow() {
  const owner = Object.assign(new EventEmitter(), {
    send: vi.fn(),
    isDestroyed: () => false,
  }) as unknown as WebContents & EventEmitter
  const win = Object.assign(new EventEmitter(), { webContents: owner }) as unknown as BrowserWindow
  return { win, owner }
}

describe('DesktopBrowserGuests — Persistent Co-Browser, OAuth Popups, Downloads & Snapshot IPC', () => {
  it('allocates deterministic persist: partitions per workspace so logins survive restarts', () => {
    const guests = new DesktopBrowserGuests(() => 'http://127.0.0.1:4200')
    const { owner } = makeWindow()
    const a1 = guests.acquire(owner, 'workspace-alpha')
    const a2 = guests.acquire(owner, 'workspace-alpha')
    const b = guests.acquire(owner, 'workspace-beta')

    expect(a1.partition).toBe(persistentBrowserPartition('workspace-alpha'))
    expect(a1.partition.startsWith('persist:dsh-sidebar-browser-')).toBe(true)
    expect(a2.partition).toBe(a1.partition)
    expect(b.partition).not.toBe(a1.partition)
    expect(b.partition.startsWith('persist:dsh-sidebar-browser-')).toBe(true)

    // Ephemeral ungrouped sessions stay in-memory (no persist: prefix) to avoid disk partition leaks
    const ephem = guests.acquire(owner, 'session:temp-123')
    expect(ephem.partition.startsWith('dsh-sidebar-browser-')).toBe(true)
    expect(ephem.partition.startsWith('persist:')).toBe(false)
  })

  it('allows sandboxed OAuth/SSO popups in the same partition while routing normal links to tabs and blocking host SSRF', () => {
    expect(isOAuthPopupUrl('https://accounts.google.com/o/oauth2/v2/auth?client_id=123')).toBe(true)
    expect(isOAuthPopupUrl('https://github.com/login/oauth/authorize?client_id=abc')).toBe(true)
    expect(isOAuthPopupUrl('http://accounts.google.com/o/oauth2/v2/auth')).toBe(false) // must be https

    const guests = new DesktopBrowserGuests(() => 'http://127.0.0.1:4200')
    const { win, owner } = makeWindow()
    guests.bind(win, () => () => {})

    const res = guests.acquire(owner, 'workspace-main')
    let windowOpenHandler: ((details: { url: string; postBody?: unknown; disposition?: string }) => unknown) | undefined
    const guest = Object.assign(new EventEmitter(), {
      getURL: () => `about:blank#${res.lease}`,
      isDestroyed: () => false,
      close: vi.fn(),
      setWindowOpenHandler: vi.fn((fn) => { windowOpenHandler = fn }),
      executeJavaScript: vi.fn(),
    })
    owner.emit('did-attach-webview', {}, guest)
    guest.emit('dom-ready')

    // OAuth popup -> allowed with strict sandbox + shared partition
    const oauthResult = windowOpenHandler!({
      url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=xyz',
      disposition: 'new-window',
    }) as { action: string; overrideBrowserWindowOptions?: { webPreferences?: Record<string, unknown> } }
    expect(oauthResult.action).toBe('allow')
    expect(oauthResult.overrideBrowserWindowOptions?.webPreferences?.partition).toBe(res.partition)
    expect(oauthResult.overrideBrowserWindowOptions?.webPreferences?.sandbox).toBe(true)
    expect(oauthResult.overrideBrowserWindowOptions?.webPreferences?.nodeIntegration).toBe(false)
    expect(oauthResult.overrideBrowserWindowOptions?.webPreferences?.disableDialogs).toBe(true)

    // Arbitrary non-OAuth https new-window popup is NOT allowed as native popup; routed to tab instead
    const arbitraryPopup = windowOpenHandler!({
      url: 'https://evil.example/phish',
      disposition: 'new-window',
    }) as { action: string }
    expect(arbitraryPopup.action).toBe('deny')
    expect(owner.send).toHaveBeenCalledWith(DESKTOP_IPC.browserOpenRequested, {
      lease: res.lease,
      url: 'https://evil.example/phish',
    })

    // Normal article link -> opens new Co-Browser tab & denies native window
    const normalResult = windowOpenHandler!({
      url: 'https://tweakers.net/reviews/12345',
      disposition: 'foreground-tab',
    }) as { action: string }
    expect(normalResult.action).toBe('deny')
    expect(owner.send).toHaveBeenCalledWith(DESKTOP_IPC.browserOpenRequested, {
      lease: res.lease,
      url: 'https://tweakers.net/reviews/12345',
    })

    // Application host SSRF -> denied completely
    const hostResult = windowOpenHandler!({
      url: 'http://127.0.0.1:4200/api/secret',
      disposition: 'new-window',
    }) as { action: string }
    expect(hostResult.action).toBe('deny')

    // Created popup windows are hardened via did-create-window and closed on release
    const childContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler: vi.fn(),
    })
    const childWindow = Object.assign(new EventEmitter(), {
      webContents: childContents,
      isDestroyed: () => false,
      close: vi.fn(),
    })
    guest.emit('did-create-window', childWindow)
    expect(childContents.setWindowOpenHandler).toHaveBeenCalledTimes(1)
    const childNavEv = { isMainFrame: true, url: 'data:text/html,evil', preventDefault: vi.fn() }
    childContents.emit('will-frame-navigate', childNavEv)
    expect(childNavEv.preventDefault).toHaveBeenCalledTimes(1)
    guest.emit('destroyed')
    expect(childWindow.close).toHaveBeenCalledTimes(1)
  })

  it('allows normal HTTPS/blob downloads while blocking downloads from the DSH host', () => {
    const guests = new DesktopBrowserGuests(() => 'http://127.0.0.1:4200')
    const { owner } = makeWindow()
    const res = guests.acquire(owner, 'workspace-downloads')
    const hooks = sessionMocks.byPartition.get(res.partition)!
    expect(hooks.willDownload.length).toBe(1)

    const pdfEvent = { preventDefault: vi.fn() }
    const setSaveDialogOptions = vi.fn()
    hooks.willDownload[0]!(pdfEvent, {
      getURL: () => 'https://billing.example.com/invoice.pdf',
      getURLChain: () => ['https://billing.example.com/invoice.pdf'],
      getFilename: () => '../../evil-invoice.pdf',
      getMimeType: () => 'application/pdf',
      setSaveDialogOptions,
    })
    expect(pdfEvent.preventDefault).not.toHaveBeenCalled()
    expect(setSaveDialogOptions).toHaveBeenCalledTimes(1)
    const opts = setSaveDialogOptions.mock.calls[0]![0] as { defaultPath: string }
    expect(opts.defaultPath.startsWith('/tmp/downloads/')).toBe(true)
    expect(opts.defaultPath.slice('/tmp/downloads/'.length)).not.toContain('/')
    expect(opts.defaultPath.slice('/tmp/downloads/'.length)).not.toContain('\\')

    // Redirect chain containing the DSH host is blocked even if final URL is external
    const chainEvent = { preventDefault: vi.fn() }
    hooks.willDownload[0]!(chainEvent, {
      getURL: () => 'https://cdn.example.com/file.pdf',
      getURLChain: () => ['http://127.0.0.1:4200/redirect', 'https://cdn.example.com/file.pdf'],
    })
    expect(chainEvent.preventDefault).toHaveBeenCalledTimes(1)

    const hostEvent = { preventDefault: vi.fn() }
    hooks.willDownload[0]!(hostEvent, { getURL: () => 'http://127.0.0.1:4200/internal.json' })
    expect(hostEvent.preventDefault).toHaveBeenCalledTimes(1)
  })

  it('reads opt-in tab snapshots only for the owning window on allowed HTTP(S) pages', async () => {
    const guests = new DesktopBrowserGuests(() => 'http://127.0.0.1:4200')
    const { win, owner } = makeWindow()
    const { owner: otherOwner } = makeWindow()
    guests.bind(win, () => () => {})

    const res = guests.acquire(owner, 'workspace-snap')
    let currentUrl = `about:blank#${res.lease}`
    const guest = Object.assign(new EventEmitter(), {
      getURL: () => currentUrl,
      isDestroyed: () => false,
      close: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      executeJavaScript: vi.fn(async () => ({
        url: 'https://shop.example/laptop',
        title: 'Slim 5 OLED — EUR 999',
        text: 'Slim 5 OLED 14-inch 16GB RAM EUR 999',
        selection: '',
        truncated: false,
        capturedAt: '2026-12-09T16:00:00.000Z',
      })),
    })
    owner.emit('did-attach-webview', {}, guest)
    guest.emit('dom-ready')
    currentUrl = 'https://shop.example/laptop'

    // Rejects another window's owner
    await expect(guests.readSnapshot(otherOwner, res.lease)).rejects.toThrow(/another window/i)

    // Succeeds for owning window
    const snap = await guests.readSnapshot(owner, res.lease)
    expect(snap.title).toBe('Slim 5 OLED — EUR 999')
    expect(snap.text).toContain('EUR 999')
    expect(guest.executeJavaScript).toHaveBeenCalledTimes(1)
  })
})

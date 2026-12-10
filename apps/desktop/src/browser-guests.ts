/** Main-process ownership and fixed isolation policy for Sidebar webview guests. */
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app, session, type BrowserWindow, type DownloadItem, type Session, type WebContents } from 'electron'
import { resolveDragFileName } from '@deepseek-ai/dsh-util-file-drag'
import type {
  DesktopBrowserLeaseId,
  DesktopBrowserOpenRequest,
  DesktopBrowserReservation,
  DesktopBrowserSnapshot,
} from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'
import { DESKTOP_IPC } from './ipc.ts'

const SNAPSHOT_MAX_CHARS = 12_000
const MAX_OAUTH_POPUPS_PER_LEASE = 2
const MAX_CONCURRENT_DOWNLOADS_PER_PARTITION = 3

const OAUTH_HOST_ALLOWLIST = new Set([
  'accounts.google.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'auth0.com',
  'id.twitch.tv',
  'discord.com',
  'login.yahoo.com',
  'checkout.stripe.com',
])

const OAUTH_PATH_RE = /\/(oauth2?|authorize|login\/oauth|sso|saml|oidc|signin|sign-in|auth\/|ideal|checkout)\b/i

/** Check whether a popup URL looks like a legitimate HTTPS OAuth / SSO / checkout auth popup. */
export function isOAuthPopupUrl(value: string): boolean {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return false
  const host = url.hostname.toLowerCase()
  if (OAUTH_HOST_ALLOWLIST.has(host) || host.endsWith('.auth0.com') || host.endsWith('.okta.com') || host.endsWith('.onelogin.com')) {
    return true
  }
  return OAUTH_PATH_RE.test(url.pathname) || url.searchParams.has('redirect_uri') || url.searchParams.has('client_id')
}

/**
 * Deterministic Chromium partition name per workspace.
 * Workspace-scoped identities use `persist:` so logins/cookies survive restarts;
 * ephemeral ungrouped `session:*` identities stay in-memory to avoid disk leaks.
 */
export function persistentBrowserPartition(workspace: string): string {
  const digest = createHash('sha256').update(workspace).digest('hex').slice(0, 24)
  if (workspace.startsWith('session:')) return `dsh-sidebar-browser-${digest}`
  return `persist:dsh-sidebar-browser-${digest}`
}

const SNAPSHOT_SCRIPT = `(() => {
  const MAX = ${SNAPSHOT_MAX_CHARS};
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'BUTTON']);
  const parts = [];
  let length = 0;
  let truncated = false;
  const walk = (node) => {
    if (!node || truncated) return;
    if (node.nodeType === 1) {
      const el = node;
      if (SKIP_TAGS.has(el.tagName)) return;
      if (el.getAttribute && (el.getAttribute('aria-hidden') === 'true' || el.hidden)) return;
      try {
        const cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) return;
      } catch {}
      const ac = (el.getAttribute && el.getAttribute('autocomplete') || '').toLowerCase();
      if (ac.includes('password') || ac.startsWith('cc-')) return;
      for (let child = el.firstChild; child; child = child.nextSibling) {
        walk(child);
        if (truncated) return;
      }
      return;
    }
    if (node.nodeType === 3) {
      const raw = (node.nodeValue || '').replace(/\\s+/g, ' ').trim();
      if (!raw) return;
      if (length + raw.length + 1 > MAX) {
        parts.push(raw.slice(0, Math.max(0, MAX - length)));
        truncated = true;
        return;
      }
      parts.push(raw);
      length += raw.length + 1;
    }
  };
  if (document.body) walk(document.body);
  const selObj = window.getSelection ? window.getSelection() : null;
  const selection = selObj ? String(selObj.toString() || '').trim().slice(0, 4000) : '';
  return {
    url: String(window.location.href || ''),
    title: String(document.title || ''),
    text: parts.join(' ').trim(),
    selection,
    truncated,
    capturedAt: new Date().toISOString(),
  };
})()`

interface GuestLease {
  readonly owner: WebContents
  readonly partition: string
  attached: boolean
  guest?: WebContents
  releaseInput?: () => void
  readonly popups: Set<BrowserWindow>
}

/** Owns workspace storage partitions independently from individual tab guests. */
export class DesktopBrowserGuests {
  private readonly partitions = new Map<string, string>()
  private readonly leases = new Map<DesktopBrowserLeaseId, GuestLease>()

  /** @param hostUrl - current authenticated DSH Host, which guests cannot request. */
  constructor(private readonly hostUrl: () => string | undefined) {}

  /**
   * Reserve one guest in a workspace's persistent storage partition so logins
   * and cookies survive restarts while remaining isolated per workspace.
   * @param owner - authenticated primary application WebContents.
   * @param workspace - workspace identity received over IPC.
   * @returns opaque lease and the partition approved for it.
   */
  acquire(owner: WebContents, workspace: unknown): DesktopBrowserReservation {
    if (typeof workspace !== 'string' || workspace.length === 0 || workspace.length > 4096) {
      throw new Error('desktop browser: a workspace storage identity is required')
    }
    let partition = this.partitions.get(workspace)
    if (partition === undefined) {
      partition = persistentBrowserPartition(workspace)
      this.configureSession(session.fromPartition(partition))
      this.partitions.set(workspace, partition)
    }
    const lease = randomUUID() as DesktopBrowserLeaseId
    this.leases.set(lease, { owner, partition, attached: false, popups: new Set() })
    return { lease, partition }
  }

  /**
   * Explicitly read a redacted, read-only text snapshot of the caller's active
   * Co-Browser tab (excludes all form inputs, textareas, and password fields).
   * Invoked strictly on explicit user action (e.g. clicking "Ask Raven").
   */
  async readSnapshot(owner: WebContents, id: unknown): Promise<DesktopBrowserSnapshot> {
    if (typeof id !== 'string') throw new Error('desktop browser: invalid guest lease')
    const lease = this.leases.get(id as DesktopBrowserLeaseId)
    if (lease === undefined) throw new Error('desktop browser: unknown guest lease')
    if (lease.owner !== owner) throw new Error('desktop browser: guest belongs to another window')
    const guest = lease.guest
    if (guest === undefined || guest.isDestroyed()) {
      throw new Error('desktop browser: tab is not ready')
    }
    const currentUrl = guest.getURL()
    if (!this.allowedNavigation(currentUrl)) {
      throw new Error('desktop browser: snapshot unavailable for this page')
    }
    const raw = await guest.executeJavaScript(SNAPSHOT_SCRIPT, true) as Partial<DesktopBrowserSnapshot> | null
    return {
      url: typeof raw?.url === 'string' && raw.url ? raw.url : currentUrl,
      title: typeof raw?.title === 'string' ? raw.title : '',
      text: typeof raw?.text === 'string' ? raw.text : '',
      selection: typeof raw?.selection === 'string' ? raw.selection : '',
      truncated: raw?.truncated === true,
      capturedAt: typeof raw?.capturedAt === 'string' ? raw.capturedAt : new Date().toISOString(),
    }
  }

  /**
   * Release only a lease issued to this application window; workspace storage survives.
   * @param owner - authenticated IPC sender.
   * @param id - lease received over IPC.
   */
  async release(owner: WebContents, id: unknown): Promise<void> {
    if (typeof id !== 'string') throw new Error('desktop browser: invalid guest lease')
    const key = id as DesktopBrowserLeaseId
    const lease = this.leases.get(key)
    if (lease === undefined) return
    if (lease.owner !== owner) throw new Error('desktop browser: guest belongs to another window')
    lease.releaseInput?.()
    for (const popup of lease.popups) {
      if (!popup.isDestroyed()) popup.close()
    }
    lease.popups.clear()
    this.leases.delete(key)
    const guest = lease.guest
    if (guest !== undefined && !guest.isDestroyed()) {
      const destroyed = new Promise<void>((resolve) => { guest.once('destroyed', resolve) })
      guest.close({ waitForBeforeUnload: false })
      await destroyed
    }
  }

  /**
   * Install attachment checks before the application document can create a webview.
   * @param window - primary application window.
   * @param attachInput - attaches native input after guest ownership is verified and returns its disposer.
   */
  bind(window: BrowserWindow, attachInput: (guest: WebContents, name: DesktopBrowserLeaseId) => () => void): void {
    const owner = window.webContents
    owner.on('will-attach-webview', (event, preferences, params) => {
      const id = typeof params.src === 'string' && params.src.startsWith('about:blank#')
        ? params.src.slice('about:blank#'.length) : ''
      const lease = this.leases.get(id as DesktopBrowserLeaseId)
      if (lease === undefined || lease.owner !== owner || lease.attached || params.partition !== lease.partition) {
        event.preventDefault()
        return
      }
      lease.attached = true
      // Keep Electron's allowpopups dispatch flag; the guest handler still denies native windows.
      for (const key of Object.keys(preferences)) {
        if (key !== 'disablePopups') Reflect.deleteProperty(preferences, key)
      }
      Object.assign(preferences, {
        partition: lease.partition,
        nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
        contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
        webviewTag: false, plugins: false, navigateOnDragDrop: false, disableDialogs: true,
        devTools: !app.isPackaged,
      })
      params.httpreferrer = ''
    })
    owner.on('did-attach-webview', (_event, guest) => {
      let attachedLease: DesktopBrowserLeaseId | undefined
      // The first document is an inert about:blank carrying the approved lease.
      // Bind on the main-process event before the renderer can navigate the ready guest.
      guest.once('dom-ready', () => {
        const url = guest.getURL()
        const id = (url.startsWith('about:blank#') ? url.slice('about:blank#'.length) : '') as DesktopBrowserLeaseId
        const lease = this.leases.get(id)
        if (lease === undefined || lease.owner !== owner || lease.guest !== undefined) {
          guest.close({ waitForBeforeUnload: false })
          return
        }
        lease.guest = guest
        attachedLease = id
        lease.releaseInput = attachInput(guest, id)
        guest.once('destroyed', () => {
          lease.releaseInput?.()
          for (const popup of lease.popups) {
            if (!popup.isDestroyed()) popup.close()
          }
          lease.popups.clear()
          this.leases.delete(id)
        })
      })
      guest.setWindowOpenHandler(({ url, postBody }) => {
        const lease = attachedLease === undefined ? undefined : this.leases.get(attachedLease)
        if (attachedLease !== undefined && lease?.guest === guest && lease.owner === owner && !owner.isDestroyed()
          && this.allowedNavigation(url)) {
          if (isOAuthPopupUrl(url)) {
            if (lease.popups.size >= MAX_OAUTH_POPUPS_PER_LEASE) {
              return { action: 'deny' }
            }
            return {
              action: 'allow',
              overrideBrowserWindowOptions: {
                width: 520,
                height: 680,
                autoHideMenuBar: true,
                webPreferences: {
                  partition: lease.partition,
                  nodeIntegration: false,
                  nodeIntegrationInWorker: false,
                  nodeIntegrationInSubFrames: false,
                  contextIsolation: true,
                  sandbox: true,
                  webSecurity: true,
                  allowRunningInsecureContent: false,
                  webviewTag: false,
                  plugins: false,
                  navigateOnDragDrop: false,
                  disableDialogs: true,
                  devTools: !app.isPackaged,
                },
              },
            }
          }
          if (postBody === undefined) {
            const request: DesktopBrowserOpenRequest = { lease: attachedLease, url: new URL(url).href }
            owner.send(DESKTOP_IPC.browserOpenRequested, request)
          }
        }
        return { action: 'deny' }
      })
      guest.on('did-create-window', (childWindow) => {
        const lease = attachedLease === undefined ? undefined : this.leases.get(attachedLease)
        if (lease === undefined || lease.guest !== guest || lease.owner !== owner || owner.isDestroyed()) {
          if (!childWindow.isDestroyed()) childWindow.close()
          return
        }
        lease.popups.add(childWindow)
        childWindow.once('closed', () => { lease.popups.delete(childWindow) })
        const childContents = childWindow.webContents
        childContents.setWindowOpenHandler(() => ({ action: 'deny' }))
        childContents.on('will-frame-navigate', (event) => {
          if (event.isMainFrame && !this.allowedNavigation(event.url)) event.preventDefault()
        })
        childContents.on('will-redirect', (event, url, _inPlace, mainFrame) => {
          if (mainFrame && !this.allowedNavigation(url)) event.preventDefault()
        })
        childContents.on('will-attach-webview', (event) => { event.preventDefault() })
        childContents.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })
      })
      guest.on('will-frame-navigate', (event) => {
        if (event.isMainFrame && !this.allowedNavigation(event.url)) event.preventDefault()
      })
      guest.on('will-redirect', (event, url, _inPlace, mainFrame) => {
        if (mainFrame && !this.allowedNavigation(url)) event.preventDefault()
      })
      guest.on('will-attach-webview', (event) => { event.preventDefault() })
      guest.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })
    })
    const releaseAll = (): void => {
      for (const [id, lease] of this.leases) {
        if (lease.owner === owner) void this.release(owner, id).catch((error: unknown) => { console.error(error) })
      }
    }
    owner.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) releaseAll()
    })
    owner.on('render-process-gone', releaseAll)
    owner.once('destroyed', releaseAll)
  }

  private configureSession(browserSession: Session): void {
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) => { callback(false) })
    browserSession.setPermissionCheckHandler(() => false)
    browserSession.setDevicePermissionHandler(() => false)
    browserSession.setDisplayMediaRequestHandler((_request, callback) => { callback({}) })
    let activeDownloads = 0
    browserSession.on('will-download', (event, item: DownloadItem) => {
      const chain = typeof item?.getURLChain === 'function' ? item.getURLChain() : []
      const urls = chain.length > 0 ? chain : [item?.getURL?.() ?? '']
      if (urls.length === 0 || !urls.every(u => this.allowedDownload(u))
        || activeDownloads >= MAX_CONCURRENT_DOWNLOADS_PER_PARTITION) {
        event.preventDefault()
        return
      }
      activeDownloads++
      if (typeof item?.once === 'function') {
        item.once('done', () => { activeDownloads = Math.max(0, activeDownloads - 1) })
      } else {
        activeDownloads = Math.max(0, activeDownloads - 1)
      }
      if (typeof item?.setSaveDialogOptions === 'function' && typeof app?.getPath === 'function') {
        try {
          const safeName = resolveDragFileName({
            name: typeof item.getFilename === 'function' ? item.getFilename() : '',
            mediaType: typeof item.getMimeType === 'function' ? item.getMimeType() : '',
          })
          item.setSaveDialogOptions({
            defaultPath: join(app.getPath('downloads'), safeName),
            properties: ['showOverwriteConfirmation', 'createDirectory'],
          })
        } catch {
          // Leave Chromium's default save dialog if downloads path is unavailable in headless/test runs.
        }
      }
    })
    browserSession.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url)
      const network = ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)
      callback({ cancel: network
        ? url.username !== '' || url.password !== '' || this.isApplicationHost(url)
        : !['about:', 'data:', 'blob:'].includes(url.protocol) })
    })
  }

  private allowedDownload(value: string): boolean {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    if (url.protocol === 'blob:' || url.protocol === 'data:') return true
    return ['http:', 'https:'].includes(url.protocol) && url.username === '' && url.password === ''
      && !this.isApplicationHost(url)
  }

  private allowedNavigation(value: string): boolean {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && url.username === '' && url.password === ''
      && !this.isApplicationHost(url)
  }

  private isApplicationHost(url: URL): boolean {
    const value = this.hostUrl()
    if (value === undefined) return false
    const host = new URL(value)
    return url.port === host.port
      && (url.hostname === host.hostname || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  }
}

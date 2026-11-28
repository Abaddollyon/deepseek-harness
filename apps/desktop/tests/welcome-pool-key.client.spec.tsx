// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Welcome } from '../src/client/WelcomePage.tsx'
import { resolveDesktopLocale } from '../src/locale.ts'
import type { WelcomeApi, WelcomeSaveResult } from '../src/welcome-api.ts'

afterEach(cleanup)

describe('pool-key branded Welcome renderer', () => {
  it('starts directly on the API-key form with zero DeepSeek OAuth buttons and applies dark brand attributes', async () => {
    const onAccountState = vi.fn(() => () => {})
    const saveApiKey = vi.fn<(value: string) => Promise<WelcomeSaveResult>>().mockResolvedValue({ ok: true })
    const skip = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const brand = {
      id: 'raven',
      productName: 'Raven',
      cliName: 'raven',
      darkOnly: true,
      authMode: 'pool-key' as const,
      brandMarkSrc: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      messages: {
        welcomeKeyTitle: 'Connect your DataRaven Pool key',
        welcomeKeyDescription: 'Paste your DataRaven Pool API key to sync models and start coding.',
      },
    }
    const api: WelcomeApi = {
      ...resolveDesktopLocale('en', brand),
      brand,
      analytics: vi.fn(async () => {}),
      analyticsEnabled: async () => false,
      takeNotice: vi.fn(async () => undefined),
      startSignIn: vi.fn(),
      cancelSignIn: vi.fn(),
      copySignInLink: vi.fn(),
      onAccountState,
      saveApiKey,
      skip,
    }

    const { unmount } = render(<Welcome api={api} />)

    expect(document.documentElement.dataset.brand).toBe('raven')
    expect(document.documentElement.dataset.darkOnly).toBe('true')
    expect(document.title).toBe('Raven')
    expect(document.querySelector('img')?.getAttribute('src')).toBe(brand.brandMarkSrc)
    expect(document.querySelector('#sign-in')).toBeNull()
    expect(document.querySelector('#entry-actions')).toBeNull()
    expect(document.querySelector('#auth-page')).toBeNull()
    expect(document.querySelector('#back-to-login')).toBeNull()
    expect(onAccountState).not.toHaveBeenCalled()

    const form = document.querySelector<HTMLFormElement>('#key-form')!
    const input = document.querySelector<HTMLInputElement>('#key-input')!
    expect(form.hidden).toBe(false)
    expect(document.querySelector('#key-title')?.textContent).toBe('Connect your DataRaven Pool key')

    fireEvent.change(input, { target: { value: '  rvn-key-123  ' } })
    fireEvent.submit(form)
    await vi.waitFor(() => {
      expect(saveApiKey).toHaveBeenCalledExactlyOnceWith('rvn-key-123')
      expect(input.value).toBe('')
    })

    fireEvent.click(document.querySelector<HTMLButtonElement>('#skip-key')!)
    await vi.waitFor(() => { expect(skip).toHaveBeenCalledOnce() })

    unmount()
    expect(document.documentElement.dataset.brand).toBeUndefined()
    expect(document.documentElement.dataset.darkOnly).toBeUndefined()
  })
})

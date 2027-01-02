// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AiCloudAccountButton, type AiCloudAccountView } from '../src/account/client/AiCloudAccountButton.js'
import { ComputeSettings } from '../src/account/client/ComputeSettings.js'
import { SyncSettings } from '../src/account/client/CloudSync.js'
import { AccountSurface } from '../src/account/client/account-surface.js'
import { zh } from '../src/account/client/locales.js'

type Props = ComponentProps<typeof AiCloudAccountButton>
const signedOut: AiCloudAccountView = { status: 'signedOut', balanceFreshness: 'current', lowBalance: false, models: [] }
const signedIn = (balance: number, balanceFreshness: 'current' | 'stale' = 'current'): AiCloudAccountView => ({
  ...signedOut, status: 'signedIn', email: 'test@example.com', balance, balanceFreshness, currency: 'CNY',
})
let root: Root
let container: HTMLDivElement
let dialogDescriptor: PropertyDescriptor | undefined

function actions(getAccount: Props['getAccount']): Props {
  const dictionary: Record<string, string> = zh
  return {
    wide: true, t: key => dictionary[key] ?? key, getAccount,
    savedLogin: vi.fn(async () => undefined), forgetLogin: vi.fn(async () => {}),
    relogin: vi.fn(async () => signedIn(20)),
    getPublicConfig: vi.fn(async () => ({ registrationEnabled: true, emailVerifyEnabled: true, invitationCodeEnabled: false, captchaEnabled: false })),
    gateways: vi.fn(async () => []), selectGateway: vi.fn(async () => signedOut),
    login: vi.fn(async () => signedIn(20)), register: vi.fn(async () => signedIn(0)),
    sendCode: vi.fn(async () => ({ countdown: 60, gatewayBaseUrl: 'https://example.com' })), forgotPassword: vi.fn(async () => {}),
    logout: vi.fn(async () => {}), discoverModels: vi.fn(async () => signedIn(20)),
    checkoutInfo: vi.fn(async () => ({ enabled: false, minimumAmount: 10, paymentTypes: [] })),
    listOrders: vi.fn(async () => []), createOrder: vi.fn(), getOrder: vi.fn(), verifyOrder: vi.fn(),
  }
}
it('opens Sync and data without network access and shares explicit balance and model commands', async () => {
  const surface = new AccountSurface()
  const sync = vi.fn(async () => undefined), balance = vi.fn(), open = vi.fn()
  await act(async () => root.render(<SyncSettings surface={surface} t={actions(async () => signedOut).t}
    sync={sync} balance={balance} open={open} sections={[{ id: 'updates', title: 'Updates' }]} />))
  expect(container.textContent).toContain(zh['account.syncLocal'])
  expect(sync).not.toHaveBeenCalled()
  expect(balance).not.toHaveBeenCalled()
  await click(zh['account.login'])
  expect(open).toHaveBeenCalledWith('zerowall-account')
  await act(async () => surface.update('account', signedIn(5, 'stale')))
  expect(container.textContent).toContain(zh['account.balanceFailed'])
  await click(zh['account.refreshAccount'])
  expect(balance).toHaveBeenCalledOnce()
  await click(zh['account.modelsSync'])
  expect(sync).toHaveBeenCalledWith(false)
  await click(zh['account.syncOpen'])
  expect(open).toHaveBeenCalledWith('updates')
  await act(async () => surface.update('account', signedOut))
  expect(container.textContent).not.toContain(zh['account.balanceFailed'])
})

const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('button')]
async function click(text: string) {
  const button = buttons().find(node => node.textContent === text)
  expect(button, text).toBeDefined()
  await act(async () => button!.click())
}
beforeEach(() => {
  const stored = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value) },
    removeItem: (key: string) => { stored.delete(key) },
    clear: () => stored.clear(),
  })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  dialogDescriptor = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true } })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  if (dialogDescriptor) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', dialogDescriptor)
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('AI Cloud startup and sidebar balance', () => {
  it('records the localized login, registration, password reset and signed-in account controls without credentials', async () => {
    const props = actions(async () => signedOut)
    props.getPublicConfig = vi.fn(async () => ({ registrationEnabled: true, emailVerifyEnabled: true, passwordResetEnabled: true, invitationCodeEnabled: false, captchaEnabled: false }))
    await act(async () => root.render(<AiCloudAccountButton {...props} />))
    const controls = () => {
      const form = document.querySelector('form')!
      return {
        fields: [...form.querySelectorAll('label')].map(label => label.textContent),
        actions: [...form.querySelectorAll('button')].map(button => button.getAttribute('aria-label') ?? button.textContent),
      }
    }
    expect(controls()).toMatchSnapshot('login')
    await click('注册')
    expect(controls()).toMatchSnapshot('registration')
    await click('登录')
    await click('忘记密码？')
    expect(controls()).toMatchSnapshot('password reset')
    await click('暂时跳过')
    await act(async () => root.unmount())
    root = createRoot(container)
    await act(async () => root.render(<AiCloudAccountButton {...actions(async () => signedIn(20))} />))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-zerowall-footer-action]')!.click())
    const tabs = [...document.querySelectorAll('nav button')].map(tab => tab.textContent)
    expect(tabs).toHaveLength(4)
    expect(tabs).toMatchSnapshot('account tabs')
  })

  it('keeps a superseded startup check out of the new connection’s sign-in dialog', async () => {
    const surface = new AccountSurface()
    surface.update('startupReady', true)
    let reject!: (reason: Error) => void
    const pending = new Promise<AiCloudAccountView>((_resolve, fail) => { reject = fail })
    const props = actions(() => pending)
    props.surface = surface
    props.managed = true
    props.useSurface = select => select(surface.getSnapshot())
    const render = () => root.render(<AiCloudAccountButton {...props} />)
    await act(async () => render())
    ++surface.identityRevision
    surface.update('account', signedOut)
    await act(async () => {
      render()
      reject(new Error('ACCOUNT_STATE_CHANGED'))
    })
    expect(document.querySelector('input[type=email]')).not.toBeNull()
    expect(document.body.textContent).not.toContain('ACCOUNT_STATE_CHANGED')
    await click('暂时跳过')
    expect(document.querySelector('input[type=email]')).toBeNull()
  })

  it('waits for an existing welcome dialog before presenting sign-in once', async () => {
    const welcome = document.createElement('section')
    welcome.setAttribute('role', 'dialog'); welcome.setAttribute('aria-modal', 'true')
    document.body.append(welcome)
    try {
      await act(async () => root.render(<AiCloudAccountButton {...actions(async () => signedOut)} />))
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
      await act(async () => welcome.remove())
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain('暂时跳过')
      await click('暂时跳过')
      await act(async () => window.dispatchEvent(new Event('focus')))
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    } finally { welcome.remove() }
  })

  it('returns keyboard focus to the account trigger after Escape', async () => {
    await act(async () => root.render(<AiCloudAccountButton {...actions(async () => signedOut)} />))
    await click('暂时跳过')
    const trigger = document.querySelector<HTMLButtonElement>('[data-zerowall-footer-action]')!
    trigger.focus()
    await act(async () => trigger.click())
    expect(document.querySelector('[role="dialog"]')?.contains(document.activeElement)).toBe(true)
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('opens sign-in automatically and lets the user skip without reopening it', async () => {
    const props = actions(vi.fn(async () => signedOut))
    await act(async () => root.render(<AiCloudAccountButton {...props} />))
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true)
    await click('暂时跳过')
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(props.getAccount).toHaveBeenCalledOnce()
  })

  it('waits for saved-session restoration and enters directly when it succeeds', async () => {
    let resolve!: (value: AiCloudAccountView) => void
    const restored = new Promise<AiCloudAccountView>(done => { resolve = done })
    const props = actions(vi.fn(() => restored))
    await act(async () => root.render(<AiCloudAccountButton {...props} />))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await act(async () => resolve(signedIn(20)))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.querySelector('[data-zerowall-footer-action]')?.textContent).toContain('20.00')
    expect(props.login).not.toHaveBeenCalled()
  })

  it('shows a current balance below five, offers recharge, and refreshes after returning', async () => {
    let account = signedIn(4.99)
    const read = vi.fn(async () => account)
    const props = actions(read)
    await act(async () => root.render(<AiCloudAccountButton {...props} />))
    const footer = () => document.querySelector('[data-zerowall-footer-action]')!
    expect(footer().textContent).toContain('4.99')
    expect(footer().textContent).toContain('充值')
    expect(document.querySelector('dialog[open]')?.textContent).toContain('低于 5 元')
    await click('余额充值')
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(props.createOrder).not.toHaveBeenCalled()
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click())
    account = signedIn(5)
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(footer().textContent).toContain('5.00')
    expect(footer().getAttribute('data-low-balance')).toBe('false')
    expect(document.querySelector('dialog')).toBeNull()
    account = signedIn(3)
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(document.querySelector('dialog')).toBeNull()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_001)
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(document.querySelector('dialog[open]')).not.toBeNull()
    await click('稍后再说')
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(document.querySelector('dialog')).toBeNull()
  })

  it.each([0, -1])('opens billing once for a fresh balance of %s without creating an order', async amount => {
    const props = actions(async () => signedIn(amount))
    await act(async () => root.render(<AiCloudAccountButton {...props} />))
    expect(document.querySelector('[aria-current="page"]')?.textContent).toBe(zh['account.tab.billing'])
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click())
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(props.createOrder).not.toHaveBeenCalled()
  })

  it('labels an offline balance as the last balance and avoids an automatic recharge prompt', async () => {
    await act(async () => root.render(<AiCloudAccountButton {...actions(async () => signedIn(2, 'stale'))} />))
    expect(document.querySelector('[data-zerowall-footer-action]')?.textContent).toContain('最近一次余额')
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('refreshes funds without authenticating, syncing models or creating an order', async () => {
    const read = vi.fn(async () => signedIn(20, 'stale'))
    const props = actions(read)
    await act(async () => root.render(<AiCloudAccountButton {...props} />))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-zerowall-footer-action]')!.click())
    read.mockResolvedValueOnce(signedIn(47))
    await click('刷新余额')
    expect(document.body.textContent).toContain('47.00 CNY')
    expect(props.relogin).not.toHaveBeenCalled()
    expect(props.discoverModels).not.toHaveBeenCalled()
    expect(props.createOrder).not.toHaveBeenCalled()
    expect(props.listOrders).not.toHaveBeenCalled()
  })

  it('offers the saved account without filling a password and clears it only on request', async () => {
    const props = actions(async () => signedOut)
    props.savedLogin = vi.fn(async () => ({ email: 'test@example.com', baseUrl: 'https://code.aicodeme.xyz', rememberPassword: true as const }))
    await act(async () => root.render(<AiCloudAccountButton {...props} />))
    expect(document.body.textContent).toContain('t•••@example.com')
    expect(document.querySelector('input[type=password]')).toBeNull()
    expect(props.relogin).not.toHaveBeenCalled()
    await click(zh['account.forgetLogin'])
    expect(props.forgetLogin).toHaveBeenCalledOnce()
    expect(document.querySelector<HTMLInputElement>('input[type=password]')?.value).toBe('')
    expect(document.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(false)
  })

  it('continues via the host saved login without resubmitting a password', async () => {
    const props = actions(async () => signedOut)
    props.savedLogin = vi.fn(async () => ({ email: 'test@example.com', baseUrl: 'https://code.aicodeme.xyz', rememberPassword: true as const }))
    await act(async () => root.render(<AiCloudAccountButton {...props} />))
    await click(zh['account.relogin'])
    expect(props.relogin).toHaveBeenCalledOnce()
    expect(props.login).not.toHaveBeenCalled()
    expect(document.querySelector('[role=dialog]')).toBeNull()
  })

  it('shows per-group failures and retries only the failed groups without probing or opening billing', async () => {
    const checkedAt = '2026-01-02T04:02:00Z'
    const account: AiCloudAccountView = { ...signedIn(2, 'stale'), modelSync: {
      checkedAt, status: 'partial', groups: [
        { groupId: '1', groupName: 'Claude', status: 'succeeded', count: 2, checkedAt },
        { groupId: '2', groupName: 'Codex', status: 'failed', count: 1, checkedAt, error: 'GROUP_TIMEOUT', lastSuccessAt: '2026-01-01T04:02:00Z' },
      ],
    } }
    const props = actions(async () => account)
    props.probeGateways = vi.fn(async () => [])
    await act(async () => root.render(<AiCloudAccountButton {...props} />))
    const footer = document.querySelector<HTMLButtonElement>('[data-zerowall-footer-action]')!
    expect(footer.dataset.connection).toBe('online')
    expect(footer.dataset.lowBalance).toBe('false')
    await act(async () => footer.click())
    await click(zh['account.tab.sync'])
    expect(document.body.textContent).toContain(zh['account.groupTimeout'])
    expect(document.body.textContent).toContain(zh['account.lastSuccess'])
    await click(zh['account.retryGroup'])
    expect(props.discoverModels).toHaveBeenCalledExactlyOnceWith(true)
    expect(props.probeGateways).not.toHaveBeenCalled()
    expect(props.listOrders).not.toHaveBeenCalled()
    expect(props.createOrder).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain(zh['account.groupTimeout'])
  })

  it('does not expose unknown upstream error details in the login dialog', async () => {
    const props = actions(async () => signedOut)
    props.savedLogin = vi.fn(async () => ({ email: 'test@example.com', baseUrl: 'https://code.aicodeme.xyz', rememberPassword: true as const }))
    props.relogin = vi.fn(async () => { throw new Error('secret echo: fixture-key') })
    await act(async () => root.render(<AiCloudAccountButton {...props} />))
    await click(zh['account.relogin'])
    expect(document.body.textContent).toContain(zh['account.requestFailed'])
    expect(document.body.textContent).not.toContain('fixture-key')
  })

  it('retries a transient restore on reconnection but never retries a rejected saved login', async () => {
    const read = vi.fn(async () => ({ ...signedOut, status: 'authExpired' as const }))
    const props = actions(vi.fn().mockResolvedValueOnce({ ...signedOut, autoLoginRetryable: true }).mockImplementation(read))
    await act(async () => root.render(<AiCloudAccountButton {...props} />))
    expect(document.querySelector('[data-zerowall-footer-action]')?.getAttribute('data-connection')).toBe('unavailable')
    expect(document.querySelector('[role=dialog]')).toBeNull()
    await act(async () => window.dispatchEvent(new Event('online')))
    expect(read).toHaveBeenCalledOnce()
    expect(document.querySelector('[data-zerowall-footer-action]')?.getAttribute('data-connection')).toBe('expired')
    await act(async () => window.dispatchEvent(new Event('online')))
    expect(read).toHaveBeenCalledOnce()
  })

  it('removes background balance listeners when the footer unmounts', async () => {
    const read = vi.fn(async () => signedIn(20))
    await act(async () => root.render(<AiCloudAccountButton {...actions(read)} />))
    await act(async () => root.unmount())
    const count = read.mock.calls.length
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('online'))
    expect(read).toHaveBeenCalledTimes(count)
    root = createRoot(container)
  })

  it('keeps the refreshed balance visible and reports a failed shared model refresh', async () => {
    const props = actions(async () => signedIn(20, 'stale'))
    props.refreshModelCatalog = vi.fn(async () => { throw new Error('fetch failed') })
    await act(async () => root.render(<AiCloudAccountButton {...props} />))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-zerowall-footer-action]')!.click())
    await click(zh['account.tab.models'])
    await click(zh['account.modelsSync'])
    await click(zh['account.tab.overview'])
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('20.00 CNY')
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(zh['account.networkError'])
    expect(document.body.textContent).not.toContain(zh['account.reloginSuccess'])
    expect(props.createOrder).not.toHaveBeenCalled()
  })
})

it('opens billing from the wallet, renders the offered payment brands and submits only the selected channel', async () => {
  const props = actions(async () => signedIn(25))
  props.checkoutInfo = async () => ({ enabled: true, minimumAmount: 100, paymentTypes: ['alipay', 'wxpay_direct'] })
  props.createOrder = vi.fn(async () => ({ id: 2, outTradeNo: 'fixture', paymentType: 'wxpay_direct', status: 'EXPIRED', amount: 200, paymentUrl: 'https://example.test/payment' }))
  await act(async () => root.render(<AiCloudAccountButton {...props} />))
  await click(zh['account.recharge'])
  expect(document.querySelector('[aria-current="page"]')?.textContent).toBe(zh['account.tab.billing'])
  expect(buttons().find(button => button.textContent === '¥50')?.disabled).toBe(true)
  const offered = [...document.querySelectorAll('[aria-pressed]')].filter(item => item.querySelector('img'))
  expect(offered.map(item => item.textContent)).toEqual([zh['account.alipay'], zh['account.wechat']])
  expect(offered[0]?.querySelector('img')?.src).not.toBe(offered[1]?.querySelector('img')?.src)
  await click('¥200')
  await click(zh['account.wechat'])
  expect(offered[1]?.getAttribute('aria-pressed')).toBe('true')
  expect(props.createOrder).not.toHaveBeenCalled()
  await click(zh['account.createPayment'])
  expect(props.createOrder).toHaveBeenCalledExactlyOnceWith(200, 'wxpay_direct')
  expect(document.querySelector('a[href^="https://example.test/payment"]')).toBeNull()
})

it('returns to billing after sign-in and prevents orders when no channel is available', async () => {
  const props = actions(async () => signedOut)
  props.savedLogin = async () => ({ email: 'saved@example.com', baseUrl: 'https://code.aicodeme.xyz', rememberPassword: true })
  props.checkoutInfo = async () => ({ enabled: true, minimumAmount: 10, paymentTypes: [] })
  await act(async () => root.render(<AiCloudAccountButton {...props} wide={false} automaticPrompt={false} />))
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="' + zh['account.rechargeTitle'] + '"]')!.click())
  await click(zh['account.relogin'])
  expect(document.querySelector('[aria-current="page"]')?.textContent).toBe(zh['account.tab.billing'])
  expect(document.body.textContent).toContain(zh['account.noChannels'])
  expect(buttons().find(node => node.textContent === zh['account.createPayment'])?.disabled).toBe(true)
  expect(props.createOrder).not.toHaveBeenCalled()
})

it('opens pricing and both usage links through the sidebar action, keeping failures visible', async () => {
  const props = actions(async () => signedIn(25))
  props.openPage = vi.fn(async () => { throw new Error('NO_BROWSER') })
  const external = vi.spyOn(window, 'open').mockReturnValue(null)
  await act(async () => root.render(<AiCloudAccountButton {...props} />))
  await act(async () => document.querySelector<HTMLButtonElement>('[data-zerowall-footer-action]')!.click())
  expect(document.body.textContent).not.toContain(zh['account.compute'])
  await click(zh['account.usageDetails'])
  expect(document.body.textContent).toContain(zh['account.noBrowser'])
  await click(zh['account.modelPricing'])
  await click(zh['account.tab.billing'])
  await click(zh['account.usageDetails'])
  expect(vi.mocked(props.openPage).mock.calls).toEqual([['usage'], ['pricing'], ['usage']])
  expect(external).not.toHaveBeenCalled()
})

it('edits the signed-in account’s CellGemma preferences only inside the settings section', async () => {
  const surface = new AccountSurface()
  const defaults = { enabled: false, warn_limit: true, warn_low: true, show_summary: true, order_alert: 50, daily_alert: 200, outstanding: 3 }
  const settings = vi.fn(async () => defaults)
  const openSettings = vi.fn()
  const render = () => root.render(<ComputeSettings t={actions(async () => signedOut).t} useSurface={select => select(surface.getSnapshot())}
    settings={settings} openSettings={openSettings} />)
  await act(async () => render())
  await click(zh['account.login'])
  expect(openSettings).toHaveBeenCalledOnce()
  expect(settings).not.toHaveBeenCalled()
  surface.update('account', signedIn(12))
  await act(async () => render())
  expect(container.textContent).toContain('3.00 CNY')
  await act(async () => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
  await click(zh['account.computeSave'])
  expect(settings).toHaveBeenLastCalledWith({ ...defaults, enabled: true })
  surface.update('account', signedOut)
  await act(async () => render())
  expect(container.textContent).not.toContain('3.00 CNY')
})

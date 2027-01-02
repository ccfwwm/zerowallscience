/** The application page, HTTP request and private Host channel have separate credentials. */
import { afterEach, expect, it, vi } from 'vitest'
import { AccountBrowser } from '../src/account-browser.ts'

const origin = 'https://code.aicodeme.xyz'
const sample = { url: origin + '/usage', userId: 3, id: 'a'.repeat(43), token: 'private-token' }
function setup() {
  const account = new AccountBrowser()
  const host = { fail: vi.fn(), stopping: () => false }
  const receive = account.channel.attach({ connected: true }, host)
  expect(receive({ type: 'account-browser', grant: sample })).toBe(true)
  return { account, receive, host }
}

afterEach(() => { vi.useRealTimers() })

it('binds a single page to a grant, revokes on logout and rejects old host messages', () => {
  const { account, receive, host } = setup()
  expect(receive({ type: 'other' })).toBe(false)
  const guest = account.consume(sample.id)
  expect(guest.argument).not.toContain(sample.token)
  expect(guest.argument).not.toContain(sample.id)
  expect(() => account.consume(sample.id)).toThrow('unavailable')
  receive({ type: 'account-browser', grant: null })
  expect(guest.signal.aborted).toBe(true)
  account.channel.attach({ connected: true }, host)
  receive({ type: 'account-browser', grant: sample })
  expect(() => account.consume(sample.id)).toThrow('unavailable')
})

it('expires unused grants and rejects an untrusted origin or an unsupported page', () => {
  vi.useFakeTimers()
  const { account, receive, host } = setup()
  vi.advanceTimersByTime(30_001)
  expect(() => account.consume(sample.id)).toThrow('unavailable')
  for (const url of ['http://code.aicodeme.xyz/usage', origin + '.invalid/usage', origin + '/keys', origin + '/usage?dest=example']) {
    receive({ type: 'account-browser', grant: { ...sample, url } })
    expect(() => account.consume(sample.id)).toThrow('unavailable')
  }
  expect(host.fail).toHaveBeenCalledTimes(4)
})

it('authorizes only the approved guest’s same-origin read request and never forwards redirects', () => {
  const { account, receive } = setup()
  const guest = account.consume(sample.id)
  type Request = {
    id: number
    url: string
    method: string
    resourceType: string
    webContentsId: number
    initiatorOrigin: string
    requestHeaders: Record<string, string>
  }
  type Response = { cancel?: boolean; requestHeaders?: Record<string, string> }
  type Handler = (request: Request, finish: (response: Response) => void) => void
  const webRequest = {
    onBeforeRequest: vi.fn(),
    onBeforeSendHeaders: vi.fn(),
    onCompleted: vi.fn(), onErrorOccurred: vi.fn(),
  }
  const contents = { id: 55, getURL: vi.fn(() => sample.url), isDestroyed: () => false }
  guest.bind({ webRequest }, () => contents)
  const check = webRequest.onBeforeRequest.mock.calls[0]![0] as Handler
  const authorize = webRequest.onBeforeSendHeaders.mock.calls[0]![0] as Handler
  const request = { id: 1, url: origin + '/api/v1/usage/stats', method: 'GET', resourceType: 'xhr', webContentsId: 55, initiatorOrigin: origin,
    requestHeaders: { authorization: 'Bearer desktop-account' } }
  const send = (handler: Handler, overrides: Partial<Request>) => {
    let response!: Response
    handler({ ...request, ...overrides }, (result) => { response = result })
    return response
  }
  expect(send(check, {}).cancel).toBe(false)
  const logo = { url: origin + '/api/v1/settings/logo/' + 'a'.repeat(64) + '.png', resourceType: 'image' }
  expect(send(check, logo).cancel).toBe(false)
  expect(send(authorize, logo).requestHeaders).toEqual({})
  expect(send(check, { url: logo.url }).cancel).toBe(true)
  expect(send(check, { ...logo, url: logo.url + '/private' }).cancel).toBe(true)
  for (const overrides of [{ url: origin + '/api/v1/keys' }, { method: 'POST' }, { url: 'https://example.test/api/v1/usage' }]) {
    expect(send(check, overrides).cancel).toBe(true)
    expect(send(authorize, overrides).requestHeaders?.Authorization).toBeUndefined()
  }
  expect(send(authorize, { webContentsId: 56 }).requestHeaders?.Authorization).toBeUndefined()
  expect(send(authorize, { initiatorOrigin: 'https://example.test' }).requestHeaders?.Authorization).toBeUndefined()
  contents.getURL.mockReturnValueOnce('')
  expect(send(authorize, {}).requestHeaders?.Authorization).toBeUndefined()
  contents.getURL.mockReturnValueOnce(origin + '/keys')
  expect(send(authorize, {}).requestHeaders?.Authorization).toBeUndefined()
  expect(send(authorize, { requestHeaders: {} }).requestHeaders?.Authorization).toBeUndefined()
  expect(send(authorize, {}).requestHeaders).toEqual({ Authorization: 'Bearer private-token' })
  expect(send(authorize, { url: origin + '/api/v1/usage' }).cancel).toBe(true)
  receive({ type: 'account-browser', grant: null })
  expect(send(authorize, { id: 3 }).cancel).toBe(true)
  expect(send(check, { id: 3 }).cancel).toBe(true)
})

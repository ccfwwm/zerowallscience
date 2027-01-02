// @vitest-environment jsdom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AssistantSettings, type AssistantSettingsProps } from '../src/client/AssistantSettings.js'
import { zh } from '../src/client/locales.js'
import type { AssistantEngine, AssistantPanel, CodexSettings } from '../src/shared/types.js'

afterEach(cleanup)
const panel: AssistantPanel = {
  desktop: true, outdatedAccount: false, connected: true, collaboration: true, codexInstalled: false, codexTarget: '0.180.0', rollbackAvailable: false,
  choices: [{ id: 'a', routeId: 'study', provider: 'zerowall-ai-cloud-1-messages', group: 'Study', model: 'claude-test', engine: 'claude', multiplier: 2 },
    { id: 'b', routeId: 'lab', provider: 'zerowall-ai-cloud-2-responses', group: 'Lab', model: 'gpt-test', engine: 'codex', multiplier: 0.5 }],
}
function setup(initial: AssistantPanel, engine?: AssistantEngine) {
  const service = {
    load: vi.fn(async () => initial),
    setChatDefault: vi.fn(async (engine: AssistantEngine, choice: string) => ({
      ...initial, chatDefaults: { ...initial.chatDefaults, [engine]: choice },
    })),
    saveCodexSettings: vi.fn(async (codexSettings: CodexSettings) => ({ ...initial, codexSettings })),
    collaborate: vi.fn(async (value: boolean) => ({ ...initial, collaboration: value })),
    prepareCodex: vi.fn(async () => ({ ...initial, codexInstalled: true, codexVersion: initial.codexTarget })),
    account: vi.fn(), runtime: vi.fn(),
  }
  render(<AssistantSettings {...{ ...service, engine, t: (key: keyof typeof zh) => zh[key] } as AssistantSettingsProps} />)
  return service
}
it('explains how delegated tasks follow conversation models without a separate picker', async () => {
  const service = setup(panel)
  expect(await screen.findByRole('heading', { name: zh.assistantFollowsChat })).toBeTruthy()
  expect(screen.getByText(zh.assistantDelegationModel)).toBeTruthy()
  expect(screen.getByText(zh.assistantDelegationFirst)).toBeTruthy()
  expect(screen.getByText(zh.assistantDelegationNext)).toBeTruthy()
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.queryByText(/授权|撤销/u)).toBeNull()
  expect(service.setChatDefault).not.toHaveBeenCalled()
  expect(service.collaborate).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: zh.assistantClaudeSettings }))
  fireEvent.click(screen.getByRole('button', { name: zh.assistantCodexSettings }))
  expect(service.runtime.mock.calls).toEqual([['claude'], ['codex']])
})
it('shows the current model and rate on the assistant page without changing chat defaults', async () => {
  const service = setup({ ...panel, chatDefaults: { codex: 'b' } }, 'codex')
  expect(await screen.findByRole('combobox', { name: zh.assistantChatModel })).toHaveProperty('value', 'b')
  expect(screen.getByRole('option', { name: 'Lab · gpt-test · 0.5×' })).toBeTruthy()
  expect(service.setChatDefault).not.toHaveBeenCalled()
})
it('pauses delegation and disables preference changes when the preferences cannot be read', async () => {
  const service = setup({ ...panel, preferencesUnavailable: true })
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', zh.assistantPreferencesUnavailable)
  expect(screen.getByRole('switch', { checked: false })).toHaveProperty('disabled', true)
  expect(screen.queryByRole('combobox')).toBeNull()
  fireEvent.click(screen.getByText(zh.assistantClaudeSettings))
  expect(service.runtime).toHaveBeenCalledWith('claude')
  expect(service.saveCodexSettings).not.toHaveBeenCalled()
  expect(service.collaborate).not.toHaveBeenCalled()
})
it('turns collaboration off and prepares the runner only after an explicit action', async () => {
  const service = setup(panel)
  const control = await screen.findByRole('switch')
  fireEvent.click(control)
  expect(service.collaborate).toHaveBeenCalledWith(false)
  await screen.findByRole('switch', { checked: false })
  fireEvent.click(screen.getByText(zh.assistantCodexSettings))
  expect(service.runtime).toHaveBeenCalledWith('codex')
  expect(service.prepareCodex).not.toHaveBeenCalled()
})
it('keeps the Codex installer available when delegation preferences cannot be read', async () => {
  const service = setup({ ...panel, preferencesUnavailable: true }, 'codex')
  await screen.findByText(zh.assistantCodexAccessHint)
  expect(screen.queryByRole('combobox', { name: 'Claude Code' })).toBeNull()
  expect(screen.getByRole('combobox', { name: zh.assistantChatModel })).toHaveProperty('disabled', true)
  expect(screen.getByRole('combobox', { name: zh.codexEffort })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByText(zh.assistantInstall + ' 0.180.0'))
  await screen.findByText(zh.assistantInstalled + ' 0.180.0')
  expect(service.prepareCodex).toHaveBeenCalledWith(false)
})
it('offers account recovery on an older host and hides desktop-only installs on the Web', async () => {
  const service = setup({ ...panel, outdatedAccount: true, connected: false, desktop: false, choices: [] })
  await screen.findByText(zh.assistantOld)
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.queryByText(zh.assistantInstall + ' 0.180.0')).toBeNull()
  fireEvent.click(screen.getByText(zh.assistantAccount))
  expect(service.account).toHaveBeenCalledOnce()
})

it.each(['claude', 'codex'] as const)('can choose and clear the initial %s chat model without a separate delegation selector', async engine => {
  const model = panel.choices.find(row => row.engine === engine)!
  const service = setup({ ...panel, choices: [...panel.choices, { ...model, id: 'alternate', model: 'alternate' }] }, engine)
  const chat = await screen.findByRole('combobox', { name: zh.assistantChatModel })
  expect(chat).toHaveProperty('value', '')
  expect(screen.getByRole('option', { name: '跟随对话模型', selected: true })).toBeTruthy()
  expect(service.setChatDefault).not.toHaveBeenCalled()
  fireEvent.change(chat, { target: { value: 'alternate' } })
  await waitFor(() => expect(chat).toHaveProperty('value', 'alternate'))
  expect(service.setChatDefault).toHaveBeenCalledWith(engine, 'alternate')
  expect(screen.getAllByRole('combobox')).toHaveLength(engine === 'codex' ? 2 : 1)
  fireEvent.change(chat, { target: { value: '' } })
  await waitFor(() => expect(chat).toHaveProperty('value', ''))
  expect(service.setChatDefault).toHaveBeenLastCalledWith(engine, '')
  expect(service.saveCodexSettings).not.toHaveBeenCalled()
})
it('keeps all Codex settings together and omits the effort when following the current chat effort', async () => {
  const service = setup({ ...panel, codexSettings: { autoInstall: false, startupSeconds: 86 } }, 'codex')
  const effort = await screen.findByRole('combobox', { name: zh.codexEffort })
  expect(screen.getByRole('option', { name: '跟随对话强度', selected: true })).toBeTruthy()
  expect(service.saveCodexSettings).not.toHaveBeenCalled()
  fireEvent.change(effort, { target: { value: 'xhigh' } })
  await waitFor(() => expect(effort).toHaveProperty('value', 'xhigh'))
  expect(service.saveCodexSettings).toHaveBeenLastCalledWith({ effort: 'xhigh', autoInstall: false, startupSeconds: 86 })
  fireEvent.click(screen.getByRole('switch', { name: zh.codexAutoInstall, checked: false }))
  await screen.findByRole('switch', { name: zh.codexAutoInstall, checked: true })
  expect(service.saveCodexSettings).toHaveBeenLastCalledWith({ effort: 'xhigh', autoInstall: true, startupSeconds: 86 })
  fireEvent.change(effort, { target: { value: '' } })
  await waitFor(() => expect(effort).toHaveProperty('value', ''))
  expect(service.saveCodexSettings).toHaveBeenLastCalledWith({ autoInstall: true, startupSeconds: 86 })
  expect(service.prepareCodex).not.toHaveBeenCalled()
})
it('rejects empty, fractional and out-of-range Codex startup timeouts before saving once on Enter', async () => {
  const service = setup(panel, 'codex')
  const timeout = await screen.findByRole('spinbutton', { name: zh.codexStartup })
  expect(timeout).toHaveProperty('value', '45')
  for (const value of ['', '14', '181', '31.5']) {
    fireEvent.change(timeout, { target: { value } })
    fireEvent.blur(timeout)
    expect(screen.getByRole('alert')).toHaveProperty('textContent', zh.codexStartupInvalid)
  }
  fireEvent.keyDown(timeout, { key: 'Escape' })
  expect(timeout).toHaveProperty('value', '45')
  expect(service.saveCodexSettings).not.toHaveBeenCalled()
  timeout.focus()
  fireEvent.change(timeout, { target: { value: '180' } })
  fireEvent.keyDown(timeout, { key: 'Enter' })
  await waitFor(() => expect(timeout).toHaveProperty('value', '180'))
  expect(service.saveCodexSettings).toHaveBeenCalledExactlyOnceWith({ autoInstall: true, startupSeconds: 180 })
})
it('keeps the last confirmed settings visible after a save failure and offers refresh', async () => {
  const service = setup(panel, 'codex')
  service.saveCodexSettings.mockRejectedValueOnce(new Error('offline'))
  const effort = await screen.findByRole('combobox', { name: zh.codexEffort })
  fireEvent.change(effort, { target: { value: 'high' } })
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', zh.assistantError)
  expect(effort).toHaveProperty('value', '')
  expect(effort).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('button', { name: zh.assistantRefresh }))
  await waitFor(() => expect(effort).toHaveProperty('disabled', false))
  expect(service.load).toHaveBeenCalledTimes(2)
})

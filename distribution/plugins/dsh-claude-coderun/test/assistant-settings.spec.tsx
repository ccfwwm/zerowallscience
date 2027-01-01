// @vitest-environment jsdom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AssistantSettings, type AssistantSettingsProps } from '../src/client/AssistantSettings.js'
import { zh } from '../src/client/locales.js'
import type { AssistantEngine, AssistantPanel } from '../src/shared/types.js'

afterEach(cleanup)
const panel: AssistantPanel = {
  desktop: true, outdatedAccount: false, connected: true, collaboration: true, codexInstalled: false, codexTarget: '0.180.0', rollbackAvailable: false,
  choices: [{ id: 'a', routeId: 'study', provider: 'zerowall-ai-cloud-1-messages', group: 'Study', model: 'claude-test', engine: 'claude', approved: true, multiplier: 2 },
    { id: 'b', routeId: 'lab', provider: 'zerowall-ai-cloud-2-responses', group: 'Lab', model: 'gpt-test', engine: 'codex', approved: false, multiplier: 0.5 }],
}
function setup(initial: AssistantPanel, engine?: AssistantEngine) {
  const service = {
    load: vi.fn(async () => initial),
    authorize: vi.fn(async (engine: AssistantEngine, choice: string) => ({
      ...initial, choices: initial.choices.map(item => item.engine === engine ? { ...item, approved: choice === item.id } : item),
    })),
    collaborate: vi.fn(async (value: boolean) => ({ ...initial, collaboration: value })),
    prepareCodex: vi.fn(async () => ({ ...initial, codexInstalled: true, codexVersion: initial.codexTarget })),
    account: vi.fn(), runtime: vi.fn(),
  }
  render(<AssistantSettings {...{ ...service, engine, t: (key: keyof typeof zh) => zh[key] } as AssistantSettingsProps} />)
  return service
}
it('keeps a recommended group unapproved until confirmation and revokes the selected assistant only', async () => {
  const service = setup(panel)
  const authorize = await screen.findByText(zh.assistantAuth)
  expect(screen.getByRole('combobox', { name: 'Codex' }).textContent).toContain('Lab · gpt-test · 0.5×')
  expect(service.authorize).not.toHaveBeenCalled()
  fireEvent.click(authorize)
  await screen.findByText('Lab · gpt-test · 0.5× ✓')
  expect(service.authorize).toHaveBeenCalledWith('codex', 'b')
  fireEvent.click(screen.getAllByText(zh.assistantRevoke)[1]!)
  await screen.findByText(zh.assistantAuth)
  expect(service.authorize).toHaveBeenLastCalledWith('codex', '')
})
it('shows authorization for the whole group and changes its delegation default only on request', async () => {
  const second = { ...panel.choices[0]!, id: 'c', approved: false, model: 'claude-next' }
  const service = setup({ ...panel, choices: [...panel.choices, second] }, 'claude')
  fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'c' } })
  expect(screen.getByText(zh.assistantOn)).toBeTruthy()
  expect(service.authorize).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(zh.assistantSetDefault))
  await screen.findByText('Study · claude-next · 2× ✓')
  expect(service.authorize).toHaveBeenCalledWith('claude', 'c')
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
it('shows only Codex choices and the managed installer on the Codex page', async () => {
  const service = setup(panel, 'codex')
  await screen.findByText(zh.assistantCodexAccessHint)
  expect(screen.queryByRole('combobox', { name: 'Claude Code' })).toBeNull()
  expect(screen.getByRole('combobox', { name: 'Codex' })).toBeTruthy()
  fireEvent.click(screen.getByText(zh.assistantInstall + ' 0.180.0'))
  await screen.findByText(zh.assistantInstalled + ' 0.180.0')
})
it('offers account recovery on an older host and hides desktop-only installs on the Web', async () => {
  const service = setup({ ...panel, outdatedAccount: true, connected: false, desktop: false, choices: [] })
  await screen.findByText(zh.assistantOld)
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.queryByText(zh.assistantInstall + ' 0.180.0')).toBeNull()
  fireEvent.click(screen.getByText(zh.assistantAccount))
  expect(service.account).toHaveBeenCalledOnce()
})

import { MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from '../../base-client-helpers.js'

export function ProjectMenu({ openProject, onDismiss, t }: PropsLocale<typeof NS> & {
  openProject: (project: string) => Promise<void>; onDismiss: () => void
}) {
  function open(project: string) {
    onDismiss()
    void openProject(project)
  }
  return <>
    <MenuItemButton onSelect={() => open('canvas')}>{t('account.canvasPreview')}</MenuItemButton>
    <MenuItemButton onSelect={() => open('presenton')}>{t('account.pptPreview')}</MenuItemButton>
    <MenuItemButton onSelect={() => open('compainexus')}>CompaiNexus</MenuItemButton>
  </>
}

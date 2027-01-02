/** One-way, isolated delivery to the document that received the drop. */
import { ipcRenderer } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'

// The platform reads its local sign-in state before the router starts. Only Main can authorize a request.
const prefix = '--dsh-account-page='
const page = process.argv.find(value => value.startsWith(prefix))
if (process.isMainFrame && page && location.protocol === 'https:') {
  const input: unknown = JSON.parse(page.slice(prefix.length))
  if (input && typeof input === 'object' && 'url' in input && location.href === input.url && 'userId' in input && typeof input.userId === 'number') {
    localStorage.setItem('auth_user', JSON.stringify({ id: input.userId, role: 'user' }))
    localStorage.setItem('auth_token', 'desktop-account')
  }
}

if (process.isMainFrame) ipcRenderer.on(DESKTOP_IPC.browserDropFile, (_event, value: unknown) => {
  if (!value || typeof value !== 'object' || !('url' in value) || value.url !== location.href
    || !('x' in value) || typeof value.x !== 'number' || !('y' in value) || typeof value.y !== 'number'
    || !('name' in value) || typeof value.name !== 'string' || !('type' in value) || typeof value.type !== 'string'
    || !('bytes' in value) || !(value.bytes instanceof Uint8Array) || document.visibilityState === 'hidden') return
  const clientX = value.x * innerWidth
  const clientY = value.y * innerHeight
  const target = document.elementFromPoint(clientX, clientY)
  if (!target) return
  const dataTransfer = new DataTransfer()
  const editor = location.origin === 'https://ppt.aicodeme.xyz' && location.pathname === '/presentation'
    ? document.querySelector<HTMLTextAreaElement>('textarea#chat-input:enabled') : null
  const formats = editor?.form?.querySelector<HTMLInputElement>('input[type=file]')?.accept.split(',')
  const asText = /\.md$/iu.test(value.name) && formats?.includes('.txt') && !formats.includes('.md')
  dataTransfer.items.add(new File([value.bytes.slice()], asText ? value.name + '.txt' : value.name,
    { type: asText ? 'text/plain' : value.type }))
  const init = { bubbles: true, cancelable: true, composed: true, clientX, clientY, dataTransfer }
  target.dispatchEvent(new DragEvent('dragenter', init))
  target.dispatchEvent(new DragEvent('dragover', init))
  const receiver = document.elementFromPoint(clientX, clientY) ?? target
  if (location.href !== value.url || !receiver.dispatchEvent(new DragEvent('drop', init))) return
  if (editor?.isConnected && !editor.form?.contains(receiver)) {
    editor.dispatchEvent(new DragEvent('dragenter', init))
    editor.dispatchEvent(new DragEvent('dragover', init))
    editor.dispatchEvent(new DragEvent('drop', init))
    return
  }
  if (receiver instanceof HTMLInputElement && receiver.type === 'file' && !receiver.disabled) {
    receiver.files = dataTransfer.files
    receiver.dispatchEvent(new Event('input', { bubbles: true }))
    receiver.dispatchEvent(new Event('change', { bubbles: true }))
  }
})

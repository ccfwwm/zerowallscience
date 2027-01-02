/** Model eligibility shared by the DSH picker and Host authorization. */
import type { AssistantEngine } from './types.js'

/**
 * Match a managed provider and model without changing the gateway's model ID.
 * Providers created before per-protocol routes have no suffix.
 * @param provider - DSH provider ID.
 * @param model - Provider-owned model ID.
 * @returns The compatible assistant, if any.
 */
export function managedAssistant(provider: string, model: string): AssistantEngine | undefined {
  if (!provider.startsWith('zerowall-ai-cloud-') || /-(?:gemini|completions)$/u.test(provider)) return
  const family = model.replace(/^(?:anthropic|openai)\//iu, '')
  if (/^claude/iu.test(family) && !provider.endsWith('-responses')) return 'claude'
  if (/^(?:gpt|o[1-9]|chatgpt|codex)/iu.test(family) && !/^(?:gpt-image|codex-auto-review)/iu.test(family)
    && !provider.endsWith('-messages')) return 'codex'
}

/**
 * Narrow the native catalog for managed assistants. The Host verifies the
 * configured protocol for manual Claude routes before resolving credentials.
 * @param preset - Current DSH conversation mode.
 * @param started - An existing managed conversation accepts both engines.
 * @returns A model predicate for assistant modes, or no restriction for other modes.
 */
export function assistantModelFilter(preset: unknown, started = false) {
  if (preset !== 'claude' && preset !== 'codex') return
  return (provider: string, model: string) => {
    if (provider.startsWith('zerowall-ai-cloud-')) {
      const engine = managedAssistant(provider, model)
      return engine === preset || started && engine !== undefined
    }
    return preset === 'claude' && (/anthropic|claude/iu.test(provider) || /^(?:anthropic\/)?claude/iu.test(model))
  }
}

/**
 * Resolve one managed request inside either assistant preset.
 * @param preset - Immutable starting preset.
 * @param selection - Selected route, absent before the first selection.
 * @returns The engine for this request or no engine outside the assistant presets.
 */
export function conversationEngine(preset: unknown, selection?: { provider: string; model: string } | null): AssistantEngine | undefined {
  if (preset !== 'claude' && preset !== 'codex') return
  if (!selection) return preset
  return managedAssistant(selection.provider, selection.model) ?? preset
}

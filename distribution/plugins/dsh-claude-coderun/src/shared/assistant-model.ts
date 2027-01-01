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
 * @returns A model predicate for assistant modes, or no restriction for other modes.
 */
export function assistantModelFilter(preset: unknown) {
  if (preset !== 'claude' && preset !== 'codex') return
  return (provider: string, model: string) => {
    if (provider.startsWith('zerowall-ai-cloud-')) return managedAssistant(provider, model) === preset
    return preset === 'claude' && (/anthropic|claude/iu.test(provider) || /^(?:anthropic\/)?claude/iu.test(model))
  }
}

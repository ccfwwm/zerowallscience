import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ThemeTokenOverrides } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import mark from './assets/zerowall-mark.png'

const PACKAGE_ID = '@zerowall/dsh-plugin-brand-ui'
const BRAND_TOKENS: ThemeTokenOverrides = {
  '--dsw-alias-brand-primary-new-colorprimary-new-color': { light: '#0c827c', dark: '#63ccc1' },
  '--dsw-alias-brand-primary': { light: '#076967', dark: '#7cdacf' },
  '--dsw-alias-brand-text': { light: '#1b2937', dark: '#e5e9ed' },
  '--dsw-alias-bg-base': { light: '#ffffff', dark: '#1b2128' },
  '--dsw-alias-bg-layer-1': { light: '#ffffff', dark: '#1b2128' },
  '--dsw-alias-bg-layer-2': { light: '#f3f7fa', dark: '#222a32' },
  '--dsw-alias-bg-layer-3': { light: '#ffffff', dark: '#2b353e' },
  '--dsw-alias-bg-module-platform': { light: '#f3f7fa', dark: '#1b2128' },
  '--dsw-alias-bg-overlay': { light: '#eaf0f3', dark: '#2b353e' },
  '--dsw-alias-bg-mask-3': { light: 'rgba(15, 39, 60, 0.38)', dark: 'rgba(0, 8, 18, 0.66)' },
  '--dsw-alias-label-primary': { light: '#1b2937', dark: '#e5e9ed' },
  '--dsw-alias-label-secondary': { light: '#536675', dark: '#b7c5d0' },
  '--dsw-alias-label-tertiary': { light: '#607181', dark: '#a8b5c4' },
  '--dsw-alias-border-l1': { light: '#edf1f4', dark: '#2a343e' },
  '--dsw-alias-border-l2': { light: '#e0e7ec', dark: '#343f49' },
  '--dsw-alias-border-l3': { light: '#ced9df', dark: '#485661' },
  '--dsw-alias-button-primary-hover': { light: '#055956', dark: '#9be4da' },
  '--dsw-alias-button-info-fill': { light: '#0c827c', dark: '#63ccc1' },
  '--dsw-alias-button-info-hover': { light: '#076967', dark: '#7cdacf' },
  '--dsw-alias-appearance-selected-fill': { light: '#e2f2f0', dark: '#173935' },
  '--dsw-alias-appearance-selected-border': { light: '#388a84', dark: '#62b7ac' },
  '--dsw-alias-settings-card-fill': { light: '#ffffff', dark: '#222a32' },
  '--dsw-alias-settings-card-stroke': { light: '#e0e7ec', dark: '#343f49' },
  '--dsw-alias-link': { light: '#076967', dark: '#7cdacf' },
  '--dsw-alias-state-business-primary': { light: '#087570', dark: '#7cdacf' },
  '--dsw-alias-state-business-tertiary': { light: '#e2f2f0', dark: '#173935' },
  '--dsw-specific-input-major': { light: '#ffffff', dark: '#222a32' },
  '--dsw-specific-sidebar-fill': { light: '#f3f7fa', dark: '#151b22' },
  '--dsw-specific-sidebar-nav-item-active': { light: '#e2f2f0', dark: '#173935' },
  '--dsw-specific-sidebar-nav-item-active-accent': { light: '#e2f2f0', dark: '#173935' },
  '--dsw-specific-titlebar-fill': { light: '#f3f7fa', dark: '#151b22' },
}

export const inject = ['slots', 'theme']

function BrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return <img src={mark} width={size} height={size} alt="" aria-hidden="true" />
}

function BrandName() {
  return <span>ZeroWall Science</span>
}

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.theme.overrideTokens(PACKAGE_ID, BRAND_TOKENS), 'ZeroWall brand theme')
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.inject('sidebar.brand.name', function* () {
      yield ctx.slots.register({ name: 'sidebar.brand.mark', priority: -100 }, BrandMark)
      yield ctx.slots.register({ name: 'sidebar.brand.name', priority: -100 }, BrandName)
    }))
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark', priority: -100 }, BrandMark))
  ctx.slots.inject('conversation.hero.brand.title', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.title', priority: -100 }, BrandName))
}

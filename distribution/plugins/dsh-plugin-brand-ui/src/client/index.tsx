import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { useState, useEffect } from 'react'
import type { ReactNode } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ThemeTokenOverrides } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import mark from './assets/zerowall-mark.png'
import heroArt from './assets/science-hero.webp'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import papers from './assets/papers.webp'
import data from './assets/data.webp'
import write from './assets/write.webp'
import updateArt from './assets/update.webp'
import about from './assets/about.webp'

import css from './BrandFrame.module.css'

const zh = {
  lead: '让科研探索，从一个问题开始',
  papers: '文献分析', data: '数据分析', write: '科研创作',
  papersHint: '梳理证据与分歧', dataHint: '检查数据并绘图', writeHint: '生成报告提纲',
  papersDraft: '请对比我提供的文献，按研究问题、方法、主要发现和局限整理成表格。标明每条结论的出处，指出证据之间的分歧。',
  dataDraft: '请检查我提供的表格，概括字段和缺失值，建议合适的图表，并说明分析结果的局限。',
  writeDraft: '请根据我提供的研究材料拟一份报告提纲，为每个章节建议图表，并标记还需要补充的证据。',
  about: '关于 ZeroWall Science', intro: '从阅读文献、分析数据到科研绘图和写作，在同一个工作区管理研究材料、工具与自动化任务。',
  docs: '使用文档', website: '官网', issues: '反馈问题', releases: '更新记录', license: '开源许可',
  built: '基于 DeepSeek Harness 构建', check: '检查更新', copy: '复制版本信息', copied: '已复制', failed: '请手动复制版本信息',
}
const en: Record<keyof typeof zh, string> = {
  lead: 'Start your research with a question',
  papers: 'Literature', data: 'Data analysis', write: 'Writing',
  papersHint: 'Compare evidence', dataHint: 'Explore and plot', writeHint: 'Outline a report',
  papersDraft: 'Compare the papers I provide. Tabulate research questions, methods, findings and limitations. Cite each finding and identify conflicting evidence.',
  dataDraft: 'Check my table for missing values, summarize the fields, propose suitable charts and explain the limits of the analysis.',
  writeDraft: 'Outline a report from my research materials, suggest figures for each section and flag gaps in the evidence.',
  about: 'About ZeroWall Science', intro: 'Read papers, analyze data, create figures and write reports with your research materials and tools in one workspace.',
  docs: 'Documentation', website: 'Website', issues: 'Feedback', releases: 'Release notes', license: 'Open source licenses',
  built: 'Built on DeepSeek Harness', check: 'Check for updates', copy: 'Copy version information', copied: 'Copied', failed: 'Copy the version information manually',
}
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { scienceBrand: keyof typeof zh }
}
const locale = 'scienceBrand'
const tasks = [['papers', papers], ['data', data], ['write', write]] as const
function Starters({ fill, t }: PropsRuntime<'conversation.hero.starters'> & PropsLocale<typeof locale>) {
  return <section className={css.intro}>
    <p>{t('lead')}</p>
    <div className={css.tasks}>{tasks.map(([key, image]) => (
      <button type="button" key={key} onClick={() => { fill(t(`${key}Draft`)) }}>
        <img src={image} width={60} height={60} alt="" />
        <span><strong>{t(key)}</strong><small>{t(`${key}Hint`)}</small></span>
      </button>
    ))}</div>
  </section>
}


interface DesktopInfo {
  productLinks?: Record<'docs' | 'github' | 'website' | 'releases' | 'issues', string>
  updates?: { status(): Promise<{ installedVersion?: string }>; check(): Promise<void> }
}

function About({ t, openUpdates }: PropsLocale<typeof locale> & { openUpdates: () => void }) {
  const desktop = (globalThis as typeof globalThis & { dshDesktop?: DesktopInfo }).dshDesktop
  const links = desktop?.productLinks
  const [version, setVersion] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let active = true
    void desktop?.updates?.status().then(state => {
      if (active && state.installedVersion) setVersion(state.installedVersion)
    }, () => { if (active) setVersion('') })
    return () => { active = false }
  }, [desktop])
  const details = ['ZeroWall Science', version, navigator.platform].filter(Boolean).join(' · ')
  const copy = async () => {
    try { await navigator.clipboard.writeText(details) }
    catch { setNotice(t('failed')); return }
    setNotice(t('copied'))
  }
  return <section className={css.about}>
    <img className={css.banner} src={about} alt="" />
    <h2><img width={36} height={36} alt="" src={mark} />{t('about')}</h2>
    <p>{t('intro')}</p><p>{details}</p>
    <div className={css.actions}>
      <button type="button" onClick={openUpdates}>{t('check')}</button>
      <button type="button" onClick={() => { void copy() }}>{t('copy')}</button>
      <span role="status">{notice}</span>
    </div>
    {links && <nav className={css.links}>
      {(['website', 'docs', 'github', 'releases', 'issues'] as const).map(key =>
        <a key={key} href={links[key]} target="_blank" rel="noreferrer">{key === 'github' ? 'GitHub' : t(key)}</a>)}
      <a href={links.github + '/blob/HEAD/LICENSE'} target="_blank" rel="noreferrer">{t('license')}</a>
    </nav>}
    <small>{t('built')}</small>
  </section>
}

const PACKAGE_ID = '@zerowall/dsh-plugin-brand-ui'
const BRAND_TOKENS: ThemeTokenOverrides = {
  '--dsw-alias-brand-primary-new-colorprimary-new-color': { light: '#087f9c', dark: '#70d2e4' },
  '--dsw-alias-brand-primary': { light: '#12657e', dark: '#91dce9' },
  '--dsw-alias-brand-text': { light: '#123449', dark: '#e0eef5' },
  '--dsw-alias-bg-base': { light: '#fbfdff', dark: '#101b27' },
  '--dsw-alias-bg-layer-1': { light: '#ffffff', dark: '#152332' },
  '--dsw-alias-bg-layer-2': { light: '#f2f7fb', dark: '#1c2e40' },
  '--dsw-alias-bg-layer-3': { light: '#ffffff', dark: '#22364a' },
  '--dsw-alias-bg-module-platform': { light: '#f2f7fb', dark: '#152332' },
  '--dsw-alias-bg-overlay': { light: '#eaf2f8', dark: '#22364a' },
  '--dsw-alias-bg-mask-3': { light: 'rgba(15, 39, 60, 0.38)', dark: 'rgba(0, 8, 18, 0.66)' },
  '--dsw-alias-label-primary': { light: '#163248', dark: '#e3edf5' },
  '--dsw-alias-label-secondary': { light: '#4b6478', dark: '#b4c8d9' },
  '--dsw-alias-label-tertiary': { light: '#60778a', dark: '#99b1c6' },
  '--dsw-alias-border-l1': { light: '#e9f0f6', dark: '#24394c' },
  '--dsw-alias-border-l2': { light: '#dce7f0', dark: '#304a60' },
  '--dsw-alias-border-l3': { light: '#c9dae7', dark: '#47647c' },
  '--dsw-alias-button-primary-hover': { light: '#0d5269', dark: '#b4e8f0' },
  '--dsw-alias-button-info-fill': { light: '#087f9c', dark: '#70d2e4' },
  '--dsw-alias-button-info-hover': { light: '#086b84', dark: '#91dce9' },
  '--dsw-alias-link': { light: '#086c89', dark: '#80d8ea' },
  '--dsw-specific-sidebar-fill': { light: '#f0f5fa', dark: '#142332' },
  '--dsw-specific-sidebar-nav-item-active': { light: '#dfeef5', dark: '#234155' },
  '--dsw-specific-sidebar-nav-item-active-accent': { light: '#dfeef5', dark: '#234155' },
  '--dsw-specific-titlebar-fill': { light: '#f0f5fa', dark: '#142332' },
}

export const inject = ['slots', 'theme', 'locale']

function BrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return <img src={mark} width={size} height={size} alt="" aria-hidden="true" />
}

function BrandName() {
  return <span>ZeroWall Science</span>
}

function HeroFrame({ hero, children }: { hero: boolean; children: ReactNode }) {
  return <div className={css.frame} data-hero={hero ? 'true' : 'false'}>
    {hero && <div className={css.art} style={{ backgroundImage: `url(${heroArt})` }} aria-hidden="true" />}
    <div className={css.content}>{children}</div>
  </div>
}

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(locale, { zh, en }), 'Science home translations')
  const t = ctx.locale.bind(locale)
  if (typeof document !== 'undefined') ctx.effect(() => {
    const style = document.documentElement.style
    style.setProperty('--desktop-update-art', 'url("' + updateArt + '")')
    style.setProperty('--desktop-update-art-height', 'clamp(72px, 15vh, 128px)')
    return () => {
      style.removeProperty('--desktop-update-art')
      style.removeProperty('--desktop-update-art-height')
    }
  })
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', locale, id: 'zerowall-about', order: 1000, label: () => t('about'),
    inject: () => ({ openUpdates: () => {
      ctx.emit('settings/open-section', 'updates')
      const desktop = (globalThis as typeof globalThis & { dshDesktop?: DesktopInfo }).dshDesktop
      void desktop?.updates?.check().catch(() => { /* The update section owns the check failure. */ })
    } }),
  }, About))
  ctx.slots.inject('conversation.hero.starters', () =>
    ctx.slots.register({ name: 'conversation.hero.starters', locale }, Starters))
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
  ctx.slots.inject('conversation.hero.frame', () =>
    ctx.slots.register({ name: 'conversation.hero.frame', id: PACKAGE_ID, order: 0, priority: -100 }, HeroFrame))
}

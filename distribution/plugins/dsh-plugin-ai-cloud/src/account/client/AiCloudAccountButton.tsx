import type { AiCloudGroup, AiCloudModelSync, AiCloudSavedLogin, AiCloudGatewayProbe } from '../shared/types.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import QRCode from 'qrcode/lib/browser.js'
import { BookOpen, Check, CreditCard, FileChartColumn, Tags, Wallet, ExternalLink, Eye, EyeOff, LogOut, RefreshCw, Search, Send, ShieldCheck, X } from 'lucide-react'
import type { SidebarFooterActionOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS } from '../../base-client-helpers.js'
import alipay from './assets/alipay.svg'
import wxpay from './assets/wxpay.svg'
import brandIcon from './assets/zerowall-science-icon.png'
import type { AccountSurface, AccountSurfaceSnapshot, AccountTab } from './account-surface.js'
import type { AiCloudGroupCatalog } from '../shared/types.js'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useAccountData } from './account-surface.js'
import { useModalLayer, Menu, MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { accountConnection, gatewayPlatformUrl } from './platform.js'
import css from './AiCloudAccountButton.module.css'
import { ProbeNodes, SyncNotice, SyncRecords, syncState } from './CloudSync.js'
import { GroupInfo, RateBadge } from './GroupInfo.js'
import { defaultModelText, type ModelText } from './model-locales.js'
import type { GroupCatalogStore } from './group-catalog.js'

export interface AiCloudModelView { providerId: string; groupId: string; groupName: string; modelId: string; baseUrl: string; capability?: string; stale?: boolean }
export interface AiCloudAccountView { status: 'signedOut' | 'signedIn' | 'authExpired'; autoLoginRetryable?: boolean; email?: string; balance?: number; balanceUpdatedAt?: string; currency?: string; balanceFreshness: 'current' | 'stale'; rechargeUrl?: string; lowBalance: boolean; gatewayBaseUrl?: string; groups?: AiCloudGroup[]; models: AiCloudModelView[]; modelSync?: AiCloudModelSync; mediaModels?: Array<{providerId?:string;groupId?:string;modelId:string;profileId:string;groupName:string;mediaType:string;stale?:boolean}>; mediaSync?: AiCloudModelSync }
export interface AiCloudGatewayView { baseUrl: string; label: string; preferred: boolean }
export interface AiCloudPublicView { registrationEnabled: boolean; emailVerifyEnabled: boolean; invitationCodeEnabled: boolean; captchaEnabled: boolean; passwordResetEnabled?: boolean; rechargeUrl?: string; lowBalanceThreshold?: number }
export interface AiCloudCheckoutView { enabled: boolean; minimumAmount: number; paymentTypes: string[]; rechargeUrl?: string }
export interface AiCloudOrderView { id: number; outTradeNo: string; status: string; amount: number; paymentType: string; paymentUrl?: string; qrCode?: string; createdAt?: string }

export interface Actions {
  openPage?: (page: 'usage' | 'pricing') => Promise<void>
  /** Standalone embeddings may prompt themselves; product first-run steps use the settings coordinator. */
  managed?: boolean
  automaticPrompt?: boolean
  catalog?: GroupCatalogStore
  surface?: AccountSurface
  openSettings?: () => void
  openAssistants?: () => void
  probeGateways?: () => Promise<AiCloudGatewayProbe[]>
  useSurface?: SnapshotSelectorHook<AccountSurfaceSnapshot>
  useCatalog?: SnapshotSelectorHook<AiCloudGroupCatalog>
  modelText?: ModelText
  getAccount: () => Promise<AiCloudAccountView>
  forgetLogin: () => Promise<void>
  savedLogin: () => Promise<AiCloudSavedLogin | undefined>
  relogin: () => Promise<AiCloudAccountView>
  getPublicConfig: (gatewayBaseUrl?: string) => Promise<AiCloudPublicView>
  gateways: () => Promise<AiCloudGatewayView[]>
  selectGateway: (baseUrl: string) => Promise<AiCloudAccountView>
  login: (email: string, password: string, rememberPassword: boolean) => Promise<AiCloudAccountView>
  register: (email: string, password: string, verificationCode: string, rememberPassword: boolean, gatewayBaseUrl?: string) => Promise<AiCloudAccountView>
  sendCode: (email: string, gatewayBaseUrl?: string) => Promise<{ countdown: number; gatewayBaseUrl: string }>
  forgotPassword: (email: string, gatewayBaseUrl?: string) => Promise<void>
  logout: () => Promise<void>
  discoverModels: (failedOnly?: boolean) => Promise<AiCloudAccountView>
  /** Refresh the shared model directory after the account has replaced its routes. */
  refreshModelCatalog?: () => Promise<void>
  checkoutInfo: () => Promise<AiCloudCheckoutView>
  listOrders: () => Promise<AiCloudOrderView[]>
  createOrder: (amount: number, paymentType: string) => Promise<AiCloudOrderView>
  getOrder: (orderId: number) => Promise<AiCloudOrderView>
  verifyOrder: (outTradeNo: string) => Promise<AiCloudOrderView>
  openDocs?: () => void
}

type Props = SidebarFooterActionOwnerProps & Actions & PropsLocale<typeof NS>
const TERMINAL = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED', 'REFUNDED'])

export function AiCloudAccountButton(props: Props) {
  const tModels = props.modelText ?? defaultModelText
  const groupCatalog = props.useCatalog?.(value => value)
  const surface = props.useSurface?.(value => value)
  const accountTarget = surface?.target ?? null
  const [tab, setTab] = useState<AccountTab>('overview')
  const authPanel = useRef<HTMLElement>(null)
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [fieldError, setFieldError] = useState<{ field: 'email' | 'password' | 'code'; text: string }>()
  const [connectionExpanded, setConnectionExpanded] = useState(false)
  const formRevision = useRef(0)
  const orderPending = useRef(false)
  const billingAfterLogin = useRef(false)
  const [openingPage, setOpeningPage] = useState(false)
  const [pageError, setPageError] = useState<string>()
  const firstCheck = useRef(false)
  const startupPrompted = useRef(false)
  const [open, setOpen] = useState(false)
  useEffect(() => { props.surface?.update('authenticationOpen', open) }, [open, props.surface])
  const [account, setAccount] = useAccountData(props.surface, surface, 'account', undefined)
  const target = account?.status === 'signedIn' ? accountTarget : null
  const identityRevision = useRef(0)
  useEffect(() => () => {
    ++identityRevision.current
    ++formRevision.current
    ++configRequest.current
    ++modelSyncRequest.current
  }, [])
  const [config, setConfig] = useState<AiCloudPublicView>()
  const [gateways, setGateways] = useState<AiCloudGatewayView[]>([])
  const [checkout, setCheckout] = useAccountData(props.surface, surface, 'checkout', undefined)
  const [registering, setRegistering] = useState(false)
  const [forgotMode, setForgotMode] = useState(false)
  const [syncingModels, setSyncingModels] = useState(false)
  const modelSyncRequest = useRef(0)
  const [modelQuery, setModelQuery] = useState('')
  useEffect(() => {
    if (!surface?.request) return
    setTab(surface.tab)
    if (account?.status === 'signedIn' && props.openSettings) props.openSettings()
    else setOpen(true)
  }, [surface?.request])
  useModalLayer(authPanel, open && !target, () => setOpen(false))
  useEffect(() => {
    if (open) return
    if (account?.status !== 'signedIn') billingAfterLogin.current = false
    ++formRevision.current
    setPassword(''); setCode(''); setPasswordVisible(false)
    setOtherAccount(false)
    formEdited.current = false
  }, [open])
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [savedLogin, setSavedLogin] = useState<AiCloudSavedLogin>()
  const [otherAccount, setOtherAccount] = useState(false)
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [rememberPassword, setRememberPassword] = useState(true)
  const [code, setCode] = useState('')
  const [codeCooldown, setCodeCooldown] = useState(0)
  const [sendingCode, setSendingCode] = useState(false)
  const [resetCooldown, setResetCooldown] = useState(0)
  const authPending = useRef(false)
  const refreshPending = useRef(false)
  const formEdited = useRef(false)
  const configRequest = useRef(0)
  const billingRequest = useRef(0)
  const [codeNotice, setCodeNotice] = useState<string>()
  const [billingFailed, setBillingFailed] = useState(false)
  const [orders, setOrders] = useAccountData(props.surface, surface, 'orders', [])
  const [activeOrder, setActiveOrder] = useAccountData(props.surface, surface, 'activeOrder', undefined)
  const [amount, setAmount] = useState('100')
  const [paymentType, setPaymentType] = useState('alipay')
  const [busy, setBusy] = useState(false)
  const [relogging, setRelogging] = useState(false)
  const [polling, setPolling] = useState(false)
  const [error, setError] = useState<string>()
  const [success, setSuccess] = useState<string>()
  useEffect(() => {
    setModelQuery('')
    setBillingFailed(false)
    setPageError(undefined)
    setError(undefined)
    setSuccess(undefined)
    setQrImage(undefined)
    setAccountMenuOpen(false)
    setPolling(false)
    setAmount('100')
    setPaymentType('alipay')
  }, [account?.email, account?.gatewayBaseUrl])
  const [verificationGateway, setVerificationGateway] = useState<string>()
  const [qrImage, setQrImage] = useState<string>()
  const [balancePrompt, setBalancePrompt] = useState(false)
  const balanceDialog = useRef<HTMLDialogElement>(null)
  const balancePrompted = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (codeCooldown <= 0 && resetCooldown <= 0) return
    const codeUntil = Date.now() + codeCooldown * 1000
    const resetUntil = Date.now() + resetCooldown * 1000
    const timer = window.setInterval(() => {
      setCodeCooldown(Math.max(0, Math.ceil((codeUntil - Date.now()) / 1000)))
      setResetCooldown(Math.max(0, Math.ceil((resetUntil - Date.now()) / 1000)))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [codeCooldown, resetCooldown])

  useEffect(() => {
    if (account?.status !== 'signedIn') {
      balancePrompted.current = undefined
      setBalancePrompt(false)
      return
    }
    const amount = account.balance
    if (account.balanceFreshness !== 'current' || amount === undefined || !Number.isFinite(amount) || amount >= 5) {
      setBalancePrompt(false)
      return
    }
    const identity = account.email?.toLowerCase() ?? ''
    if (props.managed && !surface?.startupReady) return
    if (amount <= 0) {
      setBalancePrompt(false)
      if (balancePrompted.current === identity) return
      balancePrompted.current = identity
      setTab('billing')
      if (props.openSettings) props.openSettings()
      else setOpen(true)
      return
    }
    const key = 'zerowall.lowBalance.' + identity
    try {
      const last = Number(localStorage.getItem(key))
      if (last > 0 && Date.now() - last < 86_400_000) return
      localStorage.setItem(key, String(Date.now()))
    } catch (error) {
      // A restricted storage profile still gets a reminder for this login.
    }
    setBalancePrompt(true)
  }, [account, surface?.startupReady])
  useEffect(() => {
    if (!balancePrompt) return
    const previous = document.activeElement as HTMLElement | null
    balanceDialog.current?.showModal()
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setBalancePrompt(false)
    }
    window.addEventListener('keydown', escape, true)
    return () => { window.removeEventListener('keydown', escape, true); previous?.focus() }
  }, [balancePrompt])

  const loadBilling = useCallback(async () => {
    const identity = identityRevision.current
    const revision = props.surface?.identityRevision
    const request = ++billingRequest.current
    setCheckout(undefined)
    const [checkoutResult, ordersResult] = await Promise.allSettled([props.checkoutInfo(), props.listOrders()])
    if (request !== billingRequest.current || identity !== identityRevision.current || revision !== props.surface?.identityRevision) return
    if (checkoutResult.status === 'fulfilled') {
      setCheckout(checkoutResult.value)
      setAmount(current => Number(current) < checkoutResult.value.minimumAmount ? String(checkoutResult.value.minimumAmount) : current)
      const supported = checkoutResult.value.paymentTypes
      setPaymentType(current => supported.find(type => displayPaymentType(type) === displayPaymentType(current)) ?? supported[0] ?? '')
    }
    if (ordersResult.status === 'fulfilled' && Array.isArray(ordersResult.value)) setOrders(ordersResult.value)
    setBillingFailed(checkoutResult.status === 'rejected' || ordersResult.status === 'rejected')
  }, [props.checkoutInfo, props.listOrders, props.surface])

  const refresh = useCallback(async (remote = false) => {
    if (authPending.current || refreshPending.current) return
    refreshPending.current = true
    setBusy(true)
    setError(undefined)
    const identity = identityRevision.current
    const revision = props.surface?.identityRevision
    const current = () => identity === identityRevision.current && revision === props.surface?.identityRevision
    const requestId = remote ? ++configRequest.current : configRequest.current
    if (remote) {
      void props.getPublicConfig().then(value => { if (requestId === configRequest.current) setConfig(value) }).catch(() => { if (requestId === configRequest.current) setConfig(undefined) })
      void props.gateways().then(value => { if (requestId === configRequest.current) setGateways(value) }).catch(() => undefined)
    }
    try {
      const nextAccount = await props.getAccount()
      if (!current()) return
      if (!props.managed) setAccount({ ...nextAccount })
      return nextAccount
    } catch (reason) {
      if (current()) setError(message(reason))
      return undefined
    } finally {
      refreshPending.current = false
      setBusy(false)
    }
  }, [props.getAccount, props.getPublicConfig, props.gateways, props.surface])

  useEffect(() => {
    if (firstCheck.current) return
    firstCheck.current = true
    void refresh(!props.managed)
  }, [refresh, props.managed])

  useEffect(() => {
    if (props.automaticPrompt === false || (props.managed && !surface?.startupReady)) return
    if (startupPrompted.current || props.surface?.prompted || busy || !account || account.autoLoginRetryable) return
    if (account?.status === 'signedIn' || open) { startupPrompted.current = true; if (props.surface) props.surface.prompted = true; return }
    const prompt = () => {
      if (document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')) return
      startupPrompted.current = true
      if (props.surface) props.surface.prompted = true
      observer.disconnect()
      setOpen(true)
    }
    const observer = new MutationObserver(prompt)
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'aria-modal'] })
    prompt()
    return () => observer.disconnect()
  }, [account, busy, error, open, props.automaticPrompt, surface?.startupReady, props.managed])

  useEffect(() => {
    if (account?.status !== 'signedIn') return
    if (billingAfterLogin.current) {
      billingAfterLogin.current = false
      setTab('billing')
      if (props.openSettings) props.openSettings()
      else { setOpen(true); return }
    }
    if (props.managed) setOpen(false)
  }, [account?.status, props.managed, props.openSettings])

  useEffect(() => {
    if (!account?.autoLoginRetryable && !(account?.status === 'signedIn' && account.balanceFreshness === 'stale')) return
    const reconnect = () => { if (!formEdited.current && !orderPending.current) void refresh() }
    window.addEventListener('online', reconnect)
    return () => window.removeEventListener('online', reconnect)
  }, [account?.autoLoginRetryable, account?.status, account?.balanceFreshness, refresh])

  useEffect(() => {
    if (account?.status !== 'signedIn' || (props.managed && !open && !account.lowBalance)) return
    const update = () => { if (document.visibilityState === 'visible') void refresh() }
    window.addEventListener('focus', update)
    return () => window.removeEventListener('focus', update)
  }, [account?.status, account?.lowBalance, props.managed, open, refresh])

  const showing = open || !!target
  useEffect(() => {
    if (!showing || account?.status !== 'signedIn' || tab !== 'billing') return
    void loadBilling()
  }, [showing, account?.email, account?.gatewayBaseUrl, account?.status, tab])

  useEffect(() => {
    if (!showing || account === undefined) return
    let active = true
    if (props.managed) {
      const request = ++configRequest.current
      void props.gateways().then(value => { if (active && request === configRequest.current) setGateways(value) }).catch(() => { if (active) setGateways([]) })
      if (account.status !== 'signedIn') void props.getPublicConfig().then(value => {
        if (active && request === configRequest.current) setConfig(value)
      }).catch(() => { if (active && request === configRequest.current) setConfig(undefined) })
    }
    void props.savedLogin().then(saved => {
      if (!active || formEdited.current) return
      setSavedLogin(saved)
      if (account.status !== 'signedIn' && saved) setRememberPassword(true)
    }).catch(() => { if (active) setSavedLogin(undefined) })
    return () => { active = false }
  }, [account?.status, showing])

  useEffect(() => {
    if (activeOrder === undefined || TERMINAL.has(activeOrder.status.toUpperCase())) return
    let cancelled = false
    const identity = identityRevision.current
    const revision = props.surface?.identityRevision
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      if (cancelled) return
      setPolling(true)
      try {
        const next = activeOrder.outTradeNo
          ? await props.verifyOrder(activeOrder.outTradeNo)
          : await props.getOrder(activeOrder.id)
        if (cancelled || identity !== identityRevision.current || revision !== props.surface?.identityRevision) return
        const updated = mergePaymentOrder(activeOrder, next)
        setActiveOrder(updated)
        setOrders(current => [updated, ...current.filter(order => order.id !== updated.id)])
        if (updated.status.toUpperCase() === 'COMPLETED') await refresh()
        else if (!TERMINAL.has(updated.status.toUpperCase())) timer = setTimeout(() => { void poll() }, 2500)
      } catch (reason) {
        if (!cancelled && identity === identityRevision.current && revision === props.surface?.identityRevision) {
          setError(message(reason))
          timer = setTimeout(() => { void poll() }, 5000)
        }
      } finally {
        if (!cancelled) setPolling(false)
      }
    }
    timer = setTimeout(() => { void poll() }, 1800)
    return () => { cancelled = true; if (timer !== undefined) clearTimeout(timer) }
  }, [activeOrder?.id, activeOrder?.outTradeNo, activeOrder?.status, account?.email, account?.gatewayBaseUrl])

  useEffect(() => {
    let cancelled = false
    setQrImage(undefined)
    if (!activeOrder?.qrCode) return
    void QRCode.toDataURL(activeOrder.qrCode, {
      errorCorrectionLevel: 'M', margin: 2, width: 220,
      color: { dark: '#17212b', light: '#ffffff' },
    }).then((value: string) => { if (!cancelled) setQrImage(value) }).catch((reason: unknown) => { if (!cancelled) setError(message(reason)) })
    return () => { cancelled = true }
  }, [activeOrder?.qrCode])

  const authenticate = async () => {
    if (authPending.current || busy) return
    if (forgotMode && !resetAvailable) { setError(props.t('account.resetUnavailable')); return }
    if (registering && !registrationAvailable) { setError(props.t('account.registrationUnavailable')); return }
    if (!validEmail(email)) { setFieldError({ field: 'email', text: props.t('account.invalidEmail') }); return }
    if (!forgotMode && password === '') return
    if (forgotMode && resetCooldown > 0) return
    if (!forgotMode && registering && password.length < 6) { setFieldError({ field: 'password', text: props.t('account.passwordHint') }); return }
    if (!forgotMode && registering && !/^[0-9]{6}$/.test(code.trim())) { setFieldError({ field: 'code', text: props.t('account.invalidCode') }); return }
    ++identityRevision.current
    const revision = formRevision.current
    authPending.current = true
    setSuccess(undefined)
    setBusy(true)
    setError(undefined)
    try {
      if (forgotMode) {
        await props.forgotPassword(email.trim().toLowerCase(), selectedGateway)
        if (revision !== formRevision.current) return
        setResetCooldown(60)
        setPassword('')
        setSuccess(props.t('account.resetSent'))
        return
      }
      const next = registering
        ? await props.register(email.trim().toLowerCase(), password, code.trim(), rememberPassword, verificationGateway ?? selectedGateway)
        : await props.login(email.trim().toLowerCase(), password, rememberPassword)
      if (!props.managed) {
        setAccount(next)
        const identity = identityRevision.current
        void props.discoverModels().then(value => {
          if (identity === identityRevision.current) setAccount(value)
        }).catch(reason => { if (identity === identityRevision.current) setError(message(reason)) })
      }
      setCode('')
      setOpen(false)
    } catch (reason) {
      if (revision === formRevision.current) setError(message(reason))
    } finally {
      authPending.current = false
      setBusy(false)
    }
  }

  const syncModels = async (failedOnly = false) => {
    if (syncingModels || surface?.syncing || account?.status !== 'signedIn') return
    const revision = props.surface?.identityRevision
    const request = ++modelSyncRequest.current
    setSuccess(undefined)
    setSyncingModels(true)
    setError(undefined)
    try {
      const next = await props.discoverModels(failedOnly)
      if (request !== modelSyncRequest.current || revision !== props.surface?.identityRevision) return
      if (!props.managed) setAccount(next)
      await props.refreshModelCatalog?.()
      if (request !== modelSyncRequest.current || revision !== props.surface?.identityRevision) return
      if (!syncState(next).incomplete) setSuccess(props.t('account.modelsSynced', { count: next.models.length + (next.mediaModels?.length ?? 0) }))
    } catch (reason) {
      if (!props.managed && request === modelSyncRequest.current) setError(message(reason))
    } finally {
      if (request === modelSyncRequest.current) setSyncingModels(false)
    }
  }

  const sendCode = async () => {
    if (codeCooldown > 0 || busy || authPending.current) return
    if (!registrationAvailable) { setError(props.t('account.registrationUnavailable')); return }
    if (!validEmail(email)) { setError(props.t('account.invalidEmail')); return }
    const revision = formRevision.current
    const recipient = email.trim().toLowerCase()
    authPending.current = true
    setSendingCode(true)
    setBusy(true)
    setError(undefined)
    setSuccess(undefined)
    setCodeNotice(undefined)
    try {
      const result = await props.sendCode(recipient, selectedGateway)
      if (revision !== formRevision.current) return
      setVerificationGateway(result.gatewayBaseUrl)
      setCodeCooldown(result.countdown)
      setCode('')
      setCodeNotice(props.t('account.codeSent', { email: recipient }))
    } catch (reason) { if (revision === formRevision.current) setError(message(reason)) } finally { authPending.current = false; setSendingCode(false); setBusy(false) }
  }

  const logout = async () => {
    ++identityRevision.current
    ++formRevision.current
    ++modelSyncRequest.current; setSyncingModels(false)
    setBusy(true)
    setError(undefined)
    try {
      await props.logout()
      setAccount({ status: 'signedOut', balanceFreshness: 'current', lowBalance: false, models: [] })
      setOrders([])
      setActiveOrder(undefined)
      const saved = await props.savedLogin?.()
      setSavedLogin(saved)
      setOtherAccount(false)
      setForgotMode(false)
      formEdited.current = false
      setSuccess(undefined)
      setRegistering(false)
      setPasswordVisible(false)
      setEmail('')
      setPassword('')
      setOpen(true)
      setTimeout(() => authPanel.current?.querySelector<HTMLElement>('form button:not(:disabled), form input:not(:disabled)')?.focus(), 0)
    } catch (reason) {
      setError(message(reason))
    } finally {
      setBusy(false)
    }
  }

  const relogin = async () => {
    if (busy || relogging || authPending.current) return
    const identity = ++identityRevision.current
    const revision = formRevision.current
    authPending.current = true
    setRelogging(true)
    setBusy(true)
    setError(undefined)
    setSuccess(undefined)
    try {
      const next = await props.relogin()
      if (identity !== identityRevision.current || revision !== formRevision.current) return
      if (next.status !== 'signedIn') throw new Error('LOGIN_EXPIRED')
      if (!props.managed) setAccount(next)
      setOpen(false)
    } catch (reason) {
      if (identity === identityRevision.current && revision === formRevision.current) setError(message(reason))
    } finally {
      authPending.current = false
      setRelogging(false)
      setBusy(false)
    }
  }

  const forget = async () => {
    if (busy) return
    setBusy(true)
    try {
      await props.forgetLogin()
      setSavedLogin(undefined)
      setRememberPassword(false)
      setSuccess(props.t('account.loginRemoved'))
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }

  const switchGateway = async (baseUrl: string) => {
    ++modelSyncRequest.current; setSyncingModels(false)
    if (authPending.current) return
    ++identityRevision.current
    const request = ++configRequest.current
    ++formRevision.current
    formEdited.current = true
    setConfig(undefined)
    clearVerification()
    setSuccess(undefined)
    setBusy(true)
    setError(undefined)
    try {
      const next = await props.selectGateway(baseUrl)
      if (request !== configRequest.current) return
      setAccount(next)
      setGateways(current => current.map(gateway => ({ ...gateway, preferred: gateway.baseUrl === baseUrl })))
      const nextConfig = await props.getPublicConfig(baseUrl)
      if (request !== configRequest.current) return
      setConfig(nextConfig)
    } catch (reason) {
      if (request === configRequest.current) setError(message(reason))
    } finally {
      if (request === configRequest.current) setBusy(false)
    }
  }

  const createOrder = async () => {
    if (!checkout?.enabled || !checkout.paymentTypes.includes(paymentType) || orderPending.current || !Number.isFinite(Number(amount)) || Number(amount) < minimumAmount) return
    const identity = identityRevision.current
    const revision = props.surface?.identityRevision
    orderPending.current = true
    setBusy(true)
    setError(undefined)
    try {
      const order = await props.createOrder(Number(amount), paymentType)
      if (identity !== identityRevision.current || revision !== props.surface?.identityRevision) return
      setActiveOrder(order)
      setOrders(current => [order, ...current.filter(item => item.id !== order.id)])
    } catch (reason) {
      if (identity === identityRevision.current && revision === props.surface?.identityRevision) setError('ORDER_UNKNOWN')
    } finally {
      orderPending.current = false
      setBusy(false)
    }
  }

  const clearVerification = () => { setCode(''); setVerificationGateway(undefined); setCodeNotice(undefined) }
  const changeMode = (mode: 'login' | 'register' | 'reset') => {
    ++formRevision.current
    formEdited.current = true
    clearVerification()
    setForgotMode(mode === 'reset'); setRegistering(mode === 'register')
    setPasswordVisible(false)
    setFieldError(undefined)
    setError(undefined); setSuccess(undefined)
    if (mode !== 'register') setCodeNotice(undefined)
    setPassword('')
  }
  const continueOrder = (order: AiCloudOrderView) => { setActiveOrder(order); setTab('billing') }
  const openAccount = (nextTab: AccountTab = 'overview') => {
    billingAfterLogin.current = !signedIn && nextTab === 'billing'
    setTab(nextTab)
    setPageError(undefined)
    if (signedIn && props.openSettings) props.openSettings()
    else setOpen(true)
    if (!account || signedIn || account.autoLoginRetryable) void refresh(!props.managed)
  }
  const signedIn = account?.status === 'signedIn'
  const restoring = account === undefined && error === undefined
  const selectedGateway = account?.gatewayBaseUrl ?? gateways.find(gateway => gateway.preferred)?.baseUrl ?? gateways[0]?.baseUrl
  const registrationAvailable = config?.registrationEnabled === true && config.emailVerifyEnabled && !config.captchaEnabled && !config.invitationCodeEnabled
  const resetAvailable = config?.passwordResetEnabled === true && !config.captchaEnabled
  const minimumAmount = checkout?.minimumAmount ?? 10
  const paymentTypes = (checkout?.paymentTypes ?? []).filter((type, index, types) =>
    types.findIndex(candidate => displayPaymentType(candidate) === displayPaymentType(type)) === index)
  const canPay = checkout?.enabled && paymentTypes.includes(paymentType)
  const paymentUrl = activeOrder?.paymentUrl ?? checkout?.rechargeUrl ?? account?.rechargeUrl ?? config?.rechargeUrl
  const orderComplete = activeOrder && TERMINAL.has(activeOrder.status.toUpperCase())
  const activePaymentLabel = useMemo(
    () => paymentLabel(displayPaymentType(activeOrder?.paymentType || paymentType), props.t),
    [activeOrder?.paymentType, paymentType, props.t],
  )
  const platformUrl = gatewayPlatformUrl(selectedGateway)
  const openPage = async (page: 'usage' | 'pricing') => {
    if (!props.openPage || openingPage) return
    const revision = props.surface?.identityRevision
    setOpeningPage(true)
    setPageError(undefined)
    try {
      await props.openPage(page)
      if (revision === props.surface?.identityRevision) setOpen(false)
    } catch (error) {
      if (revision === props.surface?.identityRevision) {
        const missing = error instanceof Error && error.message === 'NO_BROWSER'
        setPageError(props.t(missing ? 'account.noBrowser' : 'account.pageFailed'))
      }
    } finally { setOpeningPage(false) }
  }
  const usageButton = platformUrl && props.openPage && <button className={css.externalButton} type="button" disabled={openingPage}
    onClick={() => void openPage('usage')}><FileChartColumn size={16} />{props.t('account.usageDetails')}</button>
  const metadataGroups = groupCatalog?.groups ?? account?.groups ?? []
  const groupMetadata = (groupId?: string) => metadataGroups.find(group => group.groupId === groupId)
  const filteredModels = account?.models.filter(model => `${model.groupName} ${groupMetadata(model.groupId)?.description ?? ''} ${model.modelId} ${model.providerId} ${model.capability ?? 'chat'}`.toLowerCase().includes(modelQuery.trim().toLowerCase())) ?? []
  const selectedModel = account?.models.find(row => row.providerId === surface?.selection?.provider && row.modelId === surface.selection.model)
  const defaultMissing = surface?.selection?.provider.startsWith('zerowall-ai-cloud-') && !selectedModel
  const modelGroups = groupModels(filteredModels)
  const mediaModelGroups = groupModels(account?.mediaModels?.filter(model => `${model.groupName} ${groupMetadata(model.groupId)?.description ?? ''} ${model.modelId} ${model.mediaType}`.toLowerCase().includes(modelQuery.trim().toLowerCase())) ?? [])
  const connection = accountConnection(account, account === undefined && error !== undefined)
  const accountStatusText = props.t(`account.connection.${connection}`)
  const lowBalance = signedIn && account.balanceFreshness === 'current' && account.balance !== undefined && Number.isFinite(account.balance) && account.balance < 5
  const triggerLabel = props.t(signedIn ? 'account.centerTitle' : 'account.trigger')
  const stale = account?.balanceFreshness === 'stale'
  const unknownBalance = stale && !account?.balanceUpdatedAt && !account?.balance
  const balanceLabel = signedIn && unknownBalance ? props.t('account.balanceFailed') : signedIn ? `${props.t(account.balanceFreshness === 'stale' ? 'account.lastBalance' : 'account.balance')} ${formatBalance(account)}` : undefined
  const report = syncState(account)
  const syncing = syncingModels || surface?.syncing
  const saved = !signedIn && !otherAccount && savedLogin
  useEffect(() => {
    if (open && !busy && document.activeElement === document.body) {
      authPanel.current?.querySelector<HTMLElement>('[data-modal-autofocus]')?.focus()
    }
  }, [open, busy, saved])
  const syncNotice = <SyncNotice state={report} retry={() => void syncModels(true)} disabled={!!(busy || syncing)} t={props.t} />
  const syncButton = <button className={css.syncButton} type="button" onClick={() => void syncModels()} disabled={busy || syncing}>
    <RefreshCw size={15} className={syncing ? css.spin : undefined} />{props.t(syncing ? 'account.modelsSyncing' : 'account.modelsSync')}
  </button>
  const triggerDescription = [triggerLabel, balanceLabel, lowBalance ? props.t('account.recharge') : accountStatusText].filter(Boolean).join(' · ')

  return <>
    {accountTarget && !signedIn && createPortal(<div className={css.signedOut}>
      <img src={brandIcon} width={48} height={48} alt="" /><h2>{props.t('account.title')}</h2>
      <p>{props.t(account?.status === 'authExpired' ? 'account.authExpired' : 'account.brandDescription')}</p>
      {surface?.projectFailed && <p role="alert">{props.t('account.projectFailed')}</p>}
      <button type="button" className={css.primary} onClick={() => setOpen(true)}>{props.t('account.login')}</button>
    </div>, accountTarget)}
    <div className={css.footer} data-wide={props.wide}>
    <button className={css.trigger} data-zerowall-footer-action data-connection={connection} data-low-balance={lowBalance} data-signed-in={signedIn} type="button" onClick={() => openAccount()} title={triggerDescription} aria-label={triggerDescription}>
      <span className={css.triggerIcon} data-zerowall-footer-icon><img src={brandIcon} width={18} height={18} alt="" aria-hidden="true" /><i className={css.statusDot} data-zerowall-footer-status-dot aria-hidden="true" /></span>{props.wide && <span className={css.triggerText}><span>{props.t(signedIn ? 'account.centerTitle' : 'account.nav')}</span>{balanceLabel && <small>{balanceLabel}{lowBalance && <> · {props.t('account.recharge')}</>}</small>}</span>}
    </button>
    <button type="button" className={css.quickCharge} aria-label={props.t('account.rechargeTitle')} title={props.t('account.rechargeTitle')}
      onClick={() => openAccount('billing')}><Wallet size={17} aria-hidden="true" />{props.wide && props.t('account.recharge')}</button>
    </div>
    {(open || target) && createPortal(<div className={target ? css.embedded : css.backdrop} role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setOpen(false) }}>
      <section ref={authPanel} tabIndex={-1} className={css.panel} data-auth={!signedIn} role={target ? undefined : "dialog"} aria-modal={target ? undefined : true} aria-labelledby="zerowall-account-title">
        <header className={css.header}>
          <div className={css.headerIdentity}><img className={css.brandIcon} src={brandIcon} alt="" aria-hidden="true" /><div><p>ZeroWall Science</p><h2 id="zerowall-account-title">{restoring ? props.t('account.restoring') : signedIn ? props.t('account.centerTitle') : forgotMode ? props.t('account.resetTitle') : registering ? props.t('account.registerTitle') : props.t('account.title')}</h2></div></div>
          <div className={css.headerActions}>
            {signedIn && <button className={css.secondary} type="button" disabled={busy || surface?.refreshingBalance} onClick={() => void refresh()}><RefreshCw size={15} className={busy || surface?.refreshingBalance ? css.spin : undefined} />{props.t(surface?.refreshingBalance ? 'account.refreshing' : 'account.refreshAccount')}</button>}
            {platformUrl !== undefined && <button className={css.iconButton} type="button" onClick={() => openExternal(platformUrl)} title={props.t('account.openPlatform')} aria-label={props.t('account.openPlatform')}><ExternalLink size={18} /></button>}
            {!target && <button className={css.iconButton} type="button" onClick={() => setOpen(false)} title={props.t('common.close')} aria-label={props.t('common.close')}><X size={18} /></button>}
          </div>
        </header>
        {pageError && <p role="alert" className={css.error}>{pageError}</p>}
        {surface?.projectFailed && <p role="alert" className={css.error}>{props.t('account.projectFailed')}</p>}
        {surface?.syncError && <p role="alert" className={css.error}>{surface.syncError}</p>}
        {error && <p className={css.error} role="alert">{accountError(error, props.t)}</p>}
        {success && <p className={css.success} role="status">{success}</p>}
        {!signedIn && <aside className={css.brandPanel} aria-hidden="true"><img src={brandIcon} alt="" /><p>ZeroWall Science</p><h3>{props.t('account.brandTitle')}</h3><span>{props.t('account.brandDescription')}</span><div className={css.scienceLines}><i /><i /><i /></div></aside>}
        {restoring ? <div className={css.auth} role="status" aria-live="polite" aria-busy="true">
          <RefreshCw size={22} className={css.spin} aria-hidden="true" />
          <p className={css.authLead}>{props.t('account.restoringHint')}</p>
          {!target && <button className={css.secondary} type="button" onClick={() => setOpen(false)}>{props.t('common.close')}</button>}
        </div> : saved ? <form className={css.auth} onSubmit={event => { event.preventDefault(); void relogin() }}>
          {account?.status === 'authExpired' && <p className={css.notice}>{props.t('account.authExpired')}</p>}
          {account?.autoLoginRetryable && <p className={css.notice}>{props.t('account.networkError')}</p>}
          <div className={css.savedCard}>
            <ShieldCheck size={22} aria-hidden="true" />
            <div><strong>{saved.email.replace(/^(.).*@/, '$1•••@')}</strong>
              <small>{gateways.find(node => node.baseUrl === saved.baseUrl)?.label ?? saved.baseUrl}</small>
            </div>
          </div>
          <button data-modal-autofocus type="submit" className={css.primary} disabled={busy}>{props.t(relogging ? 'account.relogging' : 'account.relogin')}</button>
          <p className={css.authLead}>{props.t('account.continueOnDevice')}</p>
          <button type="button" className={css.secondary} disabled={busy} onClick={() => { setOtherAccount(true); setError(undefined); setEmail(''); setPassword('') }}>{props.t('account.switchLogin')}</button>
          <button type="button" className={css.textButton} disabled={busy} onClick={() => void forget()}>{props.t('account.forgetLogin')}</button>
          <button type="button" className={css.textButton} onClick={() => setOpen(false)}>{props.t('account.skip')}</button>
        </form> : !signedIn ? <form className={css.auth} noValidate onSubmit={event => { event.preventDefault(); void authenticate() }}>
          {account?.status === 'authExpired' && <p className={css.notice}>{props.t('account.authExpired')}</p>}
          {forgotMode && <p className={css.authLead}>{props.t('account.resetLead')}</p>}
          <details className={css.connectionDetails} open={connectionExpanded} onToggle={event => setConnectionExpanded(event.currentTarget.open)}><summary>{props.t('account.connectionSettings')}<span>{(() => { const gateway = gateways.find(gateway => gateway.baseUrl === selectedGateway); return gateway ? gatewayLabel(gateway, props.t) : accountStatusText })()}</span></summary><GatewaySelector gateways={gateways} selected={selectedGateway} disabled={busy} onChange={switchGateway} t={props.t} /><small>{selectedGateway}</small></details>
          {!forgotMode && <div className={css.segmented} role="group" aria-label={props.t('account.actions')}>
            <button type="button" aria-pressed={!registering} disabled={busy} onClick={() => changeMode('login')}>{props.t('account.login')}</button>
            <button type="button" aria-pressed={registering} disabled={busy || !registrationAvailable} onClick={() => changeMode('register')}>{props.t('account.register')}</button>
          </div>}
          <label>{props.t('account.email')}<input data-modal-autofocus type="email" value={email} disabled={busy} onChange={event => { formEdited.current = true; ++formRevision.current; setFieldError(undefined); setEmail(event.target.value); clearVerification(); setSuccess(undefined); setError(undefined) }} aria-invalid={fieldError?.field === "email"} aria-describedby={fieldError?.field === "email" ? "zerowall-email-error" : undefined} autoComplete="username" autoCapitalize="none" spellCheck={false} /></label>{fieldError?.field === "email" && <p id="zerowall-email-error" className={css.error} role="alert">{fieldError.text}</p>}
          {!forgotMode && <>
            <div className={css.passwordField}><label htmlFor="zerowall-account-password">{props.t('account.password')}</label><div><input id="zerowall-account-password" type={passwordVisible ? 'text' : 'password'} value={password} disabled={busy} onChange={event => { formEdited.current = true; setFieldError(undefined); setPassword(event.target.value) }} autoComplete={registering ? 'new-password' : 'current-password'} /><button className={css.iconButton} type="button" disabled={busy} aria-label={props.t(passwordVisible ? 'account.hidePassword' : 'account.showPassword')} title={props.t(passwordVisible ? 'account.hidePassword' : 'account.showPassword')} onClick={() => setPasswordVisible(value => !value)}>{passwordVisible ? <EyeOff size={17} /> : <Eye size={17} />}</button></div></div>
            {fieldError?.field === 'password' && <p className={css.error} role="alert">{fieldError.text}</p>}
            {registering && <p className={css.authLead}>{props.t('account.passwordHint')}</p>}
            <label className={css.remember}><input type="checkbox" disabled={busy} checked={rememberPassword} onChange={event => setRememberPassword(event.target.checked)} />{props.t('account.rememberPassword')}</label>
          </>}
          {registering && !forgotMode && <div className={css.codeGroup}>
            <label htmlFor="zerowall-verification-code">{props.t('account.code')}</label>
            <div className={css.codeRow}>
              <input id="zerowall-verification-code" disabled={busy} value={code} onChange={event => { setFieldError(undefined); setCode(event.target.value) }} inputMode="numeric" autoComplete="one-time-code" maxLength={6} aria-describedby="zerowall-code-help" />
              <button type="button" onClick={() => void sendCode()} disabled={busy || !registrationAvailable || !validEmail(email) || codeCooldown > 0}>
                {sendingCode ? <RefreshCw className={css.spin} size={15} aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
                {sendingCode ? props.t('account.sendingCode') : codeCooldown > 0 ? props.t('account.codeResend', { seconds: codeCooldown }) : props.t('account.sendCode')}
              </button>
            </div>
            {fieldError?.field === 'code' && <p className={css.error} role="alert">{fieldError.text}</p>}
            <p id="zerowall-code-help" className={codeNotice ? css.codeNotice : css.authLead} role={codeNotice ? 'status' : undefined}>{codeNotice ?? props.t('account.codeHelp')}</p>
          </div>}
          {!registering && !forgotMode && <button className={css.textButton} type="button" disabled={busy} onClick={() => changeMode('reset')}>{props.t('account.forgotPassword')}</button>}
          {forgotMode && (config?.passwordResetEnabled === false || config?.captchaEnabled) && <p className={css.notice}>{props.t('account.resetUnavailable')}</p>}
          <div className={css.authActions}>
            {!target && <button className={css.secondary} type="button" onClick={() => setOpen(false)}>{props.t('account.skip')}</button>}
            <button className={css.primary} type="submit" disabled={busy || !validEmail(email) || (forgotMode ? resetCooldown > 0 || !resetAvailable : password === '' || (registering && (!registrationAvailable || password.length < 6 || !/^[0-9]{6}$/.test(code.trim()))))}>{busy && !sendingCode ? <><RefreshCw size={16} className={css.spin} />{props.t(registering || forgotMode ? 'account.working' : 'account.signingIn')}</> : forgotMode ? (resetCooldown > 0 ? props.t('account.codeResend', { seconds: resetCooldown }) : props.t('account.sendReset')) : registering ? props.t('account.registerConfigure') : props.t('account.loginConfigure')}</button>
          </div>
          {forgotMode && <button className={css.textButton} type="button" disabled={busy} onClick={() => changeMode('login')}>{props.t('account.backToLogin')}</button>}
        </form> : <><nav className={css.tabs} aria-label={props.t('account.centerTitle')}>{(['overview', 'billing', 'models', 'sync'] as const).map(id => <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => { setTab(id); setPageError(undefined); setSuccess(undefined) }}>{props.t(`account.tab.${id}`)}</button>)}</nav><div className={css.content}>
          {tab !== 'billing' && syncNotice}
          {tab === 'overview' && <>
          <div className={css.accountCard}>
            <div className={css.identity}><span>{props.t('account.currentAccount')}</span><strong>{account.email}</strong><small><span className={css.connectionBadge} data-connection={connection}><i aria-hidden="true" />{accountStatusText}</span>{gateways.find(node => node.baseUrl === selectedGateway)?.label}</small></div>
            <Menu open={accountMenuOpen} onClose={() => setAccountMenuOpen(false)} align="end" portal autoFocus
              anchor={<button type="button" className={css.secondary} aria-haspopup="menu" aria-expanded={accountMenuOpen} onClick={() => setAccountMenuOpen(value => !value)}>{props.t('account.actions')}</button>}>
              {savedLogin && <MenuItemButton disabled={busy} onSelect={() => { setAccountMenuOpen(false); void forget() }}>{props.t('account.forgetLogin')}</MenuItemButton>}
              <MenuItemButton disabled={busy} onSelect={() => { setAccountMenuOpen(false); void logout() }}><LogOut size={16} />{props.t('account.logout')}</MenuItemButton>
            </Menu>
          <div className={css.accountFunds}>
            <div className={css.balance}><span>{props.t(stale ? 'account.balanceFailed' : 'account.balance')}</span><strong>{unknownBalance ? '—' : formatBalance(account)}</strong>
              {account.balanceUpdatedAt && <small>{props.t('account.lastSuccess')} {formatDate(account.balanceUpdatedAt)}</small>}
            </div>
            <button className={css.primary} type="button" onClick={() => setTab('billing')}><CreditCard size={16} />{props.t('account.recharge')}</button>
          </div>
          <div className={css.externalActions}>
            {usageButton}
            {platformUrl && props.openPage && <button className={css.externalButton} type="button" disabled={openingPage} onClick={() => void openPage('pricing')}><Tags size={16} />{props.t('account.modelPricing')}</button>}
            <button className={css.externalButton} type="button" onClick={() => props.openDocs?.()}><BookOpen size={15} />{props.t('account.docsOpen')}</button>
          </div>
          </div>
          <section className={css.records}>
            <div className={css.record}>
              <div><strong>{props.t('account.syncRecords')}</strong><small>{syncing ? props.t('account.modelsSyncing') : report.groups.length ? props.t('account.syncCounts', { done: report.done, failed: report.failed.length }) : props.t('account.noHistory')}</small></div>
              <button className={css.secondary} type="button" onClick={() => setTab('sync')}>{props.t('account.reviewFailures')}</button>
            </div>
            {props.openAssistants && <div className={css.record}>
              <div><strong>{props.t('account.assistants')}</strong><small>{props.t('account.separateDefaults')}</small></div>
              <button className={css.secondary} type="button" onClick={props.openAssistants}>{props.t('account.assistantSettings')}</button>
            </div>}
          </section>
          {lowBalance && <p className={css.warning} role="status">{props.t('account.lowBalance')}</p>}</>}
          {tab === 'models' && <><section className={css.modelSync} aria-live="polite">
            <div><h3>{props.t('account.modelsTitle')}</h3><p>{props.t('account.modelsDescription')}</p>{(account.modelSync?.checkedAt || account.mediaSync?.checkedAt) && <p>{tModels('updated')}：{formatDate([account.modelSync?.checkedAt, account.mediaSync?.checkedAt].filter(Boolean).sort().at(-1))}</p>}</div>
            {syncButton}
          </section>
          {props.openAssistants && <div className={css.record}>
            <div><strong>{props.t('account.standardDefault')}</strong><small>
              {surface?.selection?.model ?? '—'}
              {selectedModel && <> · {groupMetadata(selectedModel.groupId)?.groupName ?? selectedModel.groupName} <RateBadge group={groupMetadata(selectedModel.groupId)} t={tModels} /></>}
              {selectedModel?.stale && <> · {tModels('stale')}</>}
              {defaultMissing && <> · {tModels('unavailable')}</>}
            </small></div>
            <button className={css.secondary} type="button" onClick={props.openAssistants}>{props.t('account.assistantSettings')}</button>
          </div>}
          <label className={css.modelSearch}><Search size={16} aria-hidden="true" /><input aria-label={props.t('account.modelsSearch')} placeholder={props.t('account.modelsSearch')} value={modelQuery} onChange={event => setModelQuery(event.target.value)} /></label>
          <details className={css.modelList} open>
            <summary>{props.t('account.modelsList', { count: account.models.length })}</summary>
            <div className={css.modelGroups}>{modelGroups.map(group => <details className={css.modelGroup} key={group.key} open={modelQuery.trim() ? true : undefined}>
              <summary><span className={css.groupHeading}>{group.groupName}</span><RateBadge group={groupMetadata(group.key)} t={tModels} /><GroupInfo name={group.groupName} group={groupMetadata(group.key)} t={tModels} /><small>{group.models.some(model => model.stale) && <>{tModels('stale')} · </>}{group.models.length}</small></summary>
              <div className={css.modelRows}>{group.models.map(model => <div key={`${model.providerId}:${model.modelId}`}><strong>{model.modelId}</strong><RateBadge group={groupMetadata(group.key)} t={tModels} /><small>{model.providerId.split('-').at(-1)} · {props.t(model.capability === 'image-generation' ? 'account.images' : 'account.chat')} · {props.t(model.stale ? 'account.modelsStale' : 'account.modelsAvailable')}</small></div>)}</div>
            </details>)}</div>
            {modelGroups.length === 0 && <p className={css.catalogEmpty}>{props.t(modelQuery.trim() ? 'account.modelsNoMatches' : 'account.modelsEmpty')}</p>}
          </details>
          <details className={css.modelList} open={modelQuery.trim() ? true : undefined}>
            <summary>{props.t('account.mediaModelsList', { count: account.mediaModels?.length ?? 0 })}</summary>
            <div className={css.modelGroups}>{mediaModelGroups.map(group => <details className={css.modelGroup} key={group.key} open={modelQuery.trim() ? true : undefined}>
              <summary><span className={css.groupHeading}>{group.groupName}</span><RateBadge group={groupMetadata(group.key)} t={tModels} /><GroupInfo name={group.groupName} group={groupMetadata(group.key)} media t={tModels} /><small>{group.models.some(model => model.stale) && <>{tModels('stale')} · </>}{group.models.length}</small></summary>
              <div className={css.modelRows}><p className={css.catalogEmpty}>{tModels('mediaBilling')}</p>{group.models.map(model => <div key={`${model.providerId ?? group.key}:${model.profileId}:${model.modelId}`}><strong>{model.modelId}</strong><RateBadge group={groupMetadata(group.key)} t={tModels} /><small>{model.mediaType} · {props.t(model.stale ? 'account.modelsStale' : 'account.modelsAvailable')}</small></div>)}</div>
            </details>)}</div>
            {mediaModelGroups.length === 0 && <p className={css.catalogEmpty}>{props.t(modelQuery.trim() ? 'account.modelsNoMatches' : 'account.modelsEmpty')}</p>}
          </details>
          </>}
          {tab === 'sync' && <>
            <section className={css.modelSync}>
              <div><h3>{props.t('account.tab.sync')}</h3><p>{balanceLabel}{account.balanceUpdatedAt && <> · {props.t('account.lastSuccess')} {formatDate(account.balanceUpdatedAt)}</>}</p></div>
              {syncButton}
            </section>
            <SyncRecords state={report} t={props.t} />
            <GatewaySelector gateways={gateways} selected={account.gatewayBaseUrl} disabled={!!(busy || syncing)} onChange={switchGateway} t={props.t} />
            {props.probeGateways && <ProbeNodes probe={props.probeGateways} t={props.t} modelText={tModels} />}
          </>}
          {tab === 'billing' && <>
          <section className={css.modelSync}>
            <div><h3>{balanceLabel}</h3>{account.balanceUpdatedAt && <p>{props.t('account.lastSuccess')} {formatDate(account.balanceUpdatedAt)}</p>}</div>
            {usageButton}
          </section>
          {billingFailed && <p role="alert" className={css.warning}>{props.t('account.billingUnavailable')}</p>}
          {lowBalance && <p className={css.warning} role="alert">{account.balance !== undefined && account.balance <= 0 ? props.t('account.balanceEmpty') : props.t('account.lowBalance')}</p>}
          <div className={css.billingGrid} data-payment={activeOrder !== undefined}>
            <section className={css.rechargeCard}>
              <div className={css.sectionHeading}><div><h3>{props.t('account.rechargeTitle')}</h3><p>{props.t('account.rechargeDescription')}</p></div><button className={css.externalButton} type="button" onClick={() => props.openDocs?.()}><BookOpen size={15} />{props.t('account.docsOpen')}</button></div>
              <div className={css.amountChoices} role="group" aria-label={props.t('account.amount')}>{[50, 100, 200, 500].map(value => <button key={value} type="button" disabled={value < minimumAmount} aria-pressed={Number(amount) === value} data-active={Number(amount) === value} onClick={() => setAmount(String(value))}>¥{value}</button>)}</div>
              <label>{props.t('account.customAmount')}<input type="number" min={minimumAmount} step="1" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /><small>{props.t('account.minimumAmount', { amount: minimumAmount })}</small></label>
              <div className={css.paymentTitle}>{props.t('account.payment')}</div>
              {checkout && (!checkout.enabled || !paymentTypes.length) && <p className={css.notice}>{props.t('account.noChannels')}</p>}
              <div className={css.paymentChoices} role="group" aria-label={props.t('account.payment')}>
                {paymentTypes.map(type => <button key={type} type="button" disabled={!checkout?.enabled}
                  aria-pressed={paymentType === type} data-active={paymentType === type} onClick={() => setPaymentType(type)}>
                  <PaymentMark type={type} />{paymentLabel(displayPaymentType(type), props.t)}
                  <span className={css.selected}>{paymentType === type && <Check size={12} aria-hidden="true" />}</span>
                </button>)}
              </div>
              <button className={css.primary} type="button" onClick={() => void createOrder()} disabled={busy || !canPay || !Number.isFinite(Number(amount)) || Number(amount) < minimumAmount}><CreditCard size={16} />{props.t('account.createPayment')}</button>
              <p className={css.securityNote}><ShieldCheck size={14} />{props.t('account.paymentSecurity')}</p>
            </section>
            {activeOrder !== undefined && <section className={css.paymentCard}>
              <>
                <div className={css.sectionHeading}><div><h3>{props.t('account.orderNumber', { id: activeOrder.outTradeNo || String(activeOrder.id) })}</h3><p>{props.t('account.paymentLive')}</p></div><span className={css.status} data-status={activeOrder.status.toLowerCase()}>{statusLabel(activeOrder.status, props.t)}</span></div>
                <div className={css.orderAmount}>{activeOrder.amount.toFixed(2)} {account.currency ?? 'CNY'}<small><PaymentMark type={activeOrder.paymentType} />{activePaymentLabel}</small></div>
                {qrImage && !orderComplete && <div className={css.qrFrame}><img src={qrImage} alt={props.t('account.paymentQr')} /><span>{props.t('account.scanPayment')}</span></div>}
                {paymentUrl && !orderComplete && <a className={css.payLink} href={withSelection(paymentUrl, String(activeOrder.amount), activeOrder.paymentType)} target="_blank" rel="noreferrer"><ExternalLink size={16} />{props.t('account.openPayment')}</a>}
                <div className={css.polling}>{polling ? props.t('account.checkingPayment') : TERMINAL.has(activeOrder.status.toUpperCase()) ? statusLabel(activeOrder.status, props.t) : props.t('account.waitingPayment')}</div>
              </>
            </section>}
          </div>
          <div className={css.ordersHeader}><div><h3>{props.t('account.recentOrders')}</h3><p>{props.t('account.ordersDescription')}</p></div><button className={css.iconButton} type="button" onClick={() => void loadBilling()} disabled={busy} title={props.t('common.refresh')} aria-label={props.t('common.refresh')}><RefreshCw size={17} /></button></div>
          <div className={css.orders}>{orders.length === 0 ? <p className={css.emptyOrders}>{props.t('account.noOrders')}</p> : orders.map(order => <div className={css.orderRow} key={order.id}>
            <div><strong>{order.outTradeNo || `#${order.id}`}</strong><small><PaymentMark type={order.paymentType} />{paymentLabel(displayPaymentType(order.paymentType), props.t)} · {formatDate(order.createdAt)}</small></div>
            <span>{order.amount.toFixed(2)} {account.currency ?? 'CNY'}</span>
            <span className={css.status} data-status={order.status.toLowerCase()}>{statusLabel(order.status, props.t)}</span>
            {!TERMINAL.has(order.status.toUpperCase()) && <button type="button" onClick={() => continueOrder(order)}>{props.t('account.continuePayment')}</button>}
          </div>)}</div></>}
        </div></>}
      </section>
    </div>, target ?? document.body)}
    {balancePrompt && createPortal(<dialog ref={balanceDialog} className={css.balancePrompt} aria-labelledby="zerowall-balance-prompt-title" onCancel={() => setBalancePrompt(false)}>
      <button className={css.promptClose} type="button" aria-label={props.t('common.close')} onClick={() => setBalancePrompt(false)}><X size={16} /></button>
      <div className={css.balancePromptIcon}><CreditCard size={28} /></div>
      <h3 id="zerowall-balance-prompt-title">{props.t('account.balancePromptTitle')}</h3>
      <p>{props.t('account.balancePrompt')}</p>
      <div className={css.authActions}><button className={css.secondary} type="button" onClick={() => setBalancePrompt(false)}>{props.t('account.later')}</button><button className={css.primary} type="button" onClick={() => { setBalancePrompt(false); openAccount('billing') }}>{props.t('account.rechargeTitle')}</button></div>
    </dialog>, document.body)}
  </>
}

function PaymentMark({ type }: { type: string }) {
  const method = displayPaymentType(type)
  if (!method) return <CreditCard size={16} aria-hidden="true" />
  const icon = method === 'wechat' ? wxpay : alipay
  return <img src={icon} alt="" width={22} height={22} aria-hidden="true" />
}

function gatewayLabel(gateway: AiCloudGatewayView, t: TranslateNS<typeof NS>): string {
  let hostname = ''
  try { hostname = new URL(gateway.baseUrl).hostname.toLowerCase() } catch { return gateway.label }
  return hostname === 'code.aicodeme.xyz' ? t('account.gatewayXyz')
    : hostname === 'hkcode.aicodeme.xyz' ? t('account.gatewayHk')
      : hostname === 'code.aicodeme.cn' ? t('account.gatewayCn') : gateway.label
}

function GatewaySelector({ gateways, selected, disabled, onChange, t }: { gateways: readonly AiCloudGatewayView[]; selected?: string | undefined; disabled: boolean; onChange: (baseUrl: string) => void; t: TranslateNS<typeof NS> }) {
  if (gateways.length === 0) return null
  const value = selected ?? gateways.find(gateway => gateway.preferred)?.baseUrl ?? gateways[0]?.baseUrl
  return <label className={css.gateway}><span>{t('account.gateway')}</span><select aria-label={t('account.gateway')} value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>{gateways.map(gateway => <option value={gateway.baseUrl} key={gateway.baseUrl}>{gatewayLabel(gateway, t)}</option>)}</select></label>
}

function groupModels<T extends { groupId?: string; groupName: string }>(models: readonly T[]): Array<{ key: string; groupName: string; models: T[] }> {
  const groups = new Map<string, { key: string; groupName: string; models: T[] }>()
  for (const model of models) {
    const key = model.groupId ?? model.groupName
    let group = groups.get(key)
    if (!group) { group = { key, groupName: model.groupName, models: [] }; groups.set(key, group) }
    group.models.push(model)
  }
  return [...groups.values()]
}

function displayPaymentType(value: string): 'wechat' | 'alipay' | undefined {
  if (['wechat', 'wechat_pay', 'wxpay', 'wxpay_direct'].includes(value.toLowerCase())) return 'wechat'
  if (['alipay', 'alipay_direct'].includes(value.toLowerCase())) return 'alipay'
  return undefined
}
export function mergePaymentOrder(previous: AiCloudOrderView, next: AiCloudOrderView): AiCloudOrderView {
  if (previous.id !== next.id) return next
  const paymentUrl = next.paymentUrl ?? previous.paymentUrl
  const qrCode = next.qrCode ?? previous.qrCode
  const createdAt = next.createdAt ?? previous.createdAt
  return {
    ...previous,
    ...next,
    outTradeNo: next.outTradeNo || previous.outTradeNo,
    paymentType: next.paymentType || previous.paymentType,
    ...(paymentUrl === undefined ? {} : { paymentUrl }),
    ...(qrCode === undefined ? {} : { qrCode }),
    ...(createdAt === undefined ? {} : { createdAt }),
  }
}
function paymentLabel(value: ReturnType<typeof displayPaymentType>, t: TranslateNS<typeof NS>): string {
  return value ? t(`account.${value}`) : t('account.otherPayment')
}
function statusLabel(status: string, t: TranslateNS<typeof NS>): string {
  const key = ({ PENDING: 'pending', PAID: 'paid', RECHARGING: 'paid', COMPLETED: 'completed', FAILED: 'failed', CANCELLED: 'cancelled', EXPIRED: 'expired', REFUNDED: 'refunded' } as const)[status.toUpperCase() as 'PENDING'] ?? 'pending'
  return t(`account.status.${key}`)
}
function withSelection(raw: string, amount: string, paymentType: string): string {
  try { const url = new URL(raw); if (!url.searchParams.has('amount')) url.searchParams.set('amount', amount); if (!url.searchParams.has('payment_type')) url.searchParams.set('payment_type', paymentType); return url.toString() } catch { return raw }
}
function formatBalance(account: AiCloudAccountView): string { return account.balance === undefined ? '--' : `${account.balance.toFixed(2)} ${account.currency ?? 'CNY'}` }
function formatDate(value?: string): string { if (!value) return ''; const date = new Date(value); return Number.isNaN(date.valueOf()) ? value : date.toLocaleString() }
function openExternal(url: string): void { window.open(url, '_blank', 'noopener,noreferrer') }
function message(reason: unknown): string {
  const raw = reason instanceof Error ? reason.message : String(reason)
  return raw.replace(/^zerowall\.[\w.]+ failed:\s*(?:internal:\s*)?/i, '').trim()
}

function validEmail(value: string): boolean { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) }
function accountError(error: string, t: TranslateNS<typeof NS>): string {
  if (error === 'ORDER_UNKNOWN') return t('account.orderUnknown')
  if (/GATEWAY_LOGIN_REQUIRED|GATEWAY_MODEL_UNAVAILABLE/.test(error)) return t('account.nodeFailed')
  if (/LOGIN_EXPIRED|saved AI cloud login/i.test(error)) return t('account.authExpired')
  if (/credential IPC is unavailable/i.test(error)) return t('account.desktopRequired')
  if (/invalid or expired verification code|INVALID_VERIFY_CODE/i.test(error)) return t('account.codeInvalid')
  if (/too many.*attempt|VERIFY_CODE_MAX_ATTEMPTS/i.test(error)) return t('account.codeAttempts')
  if (/too frequent|too many requests|HTTP 429|rate.limit/i.test(error)) return t('account.tooFrequent')
  if (/email.*(?:already|exists)|EMAIL_EXISTS/i.test(error)) return t('account.emailExists')
  if (/invalid.*credentials|incorrect.*password|HTTP 401/i.test(error)) return t('account.loginInvalid')
  if (/ACCOUNT_INVALID_EMAIL|email.*required/i.test(error)) return t('account.invalidEmail')
  if (/password reset is not|PASSWORD_RESET_DISABLED/i.test(error)) return t('account.resetUnavailable')
  if (/native registration is not available/i.test(error)) return t('account.registrationUnavailable')
  if (/fetch failed|failed to fetch|network|timeout|timed out|unreachable/i.test(error)) return t('account.networkError')
  return t('account.requestFailed')
}

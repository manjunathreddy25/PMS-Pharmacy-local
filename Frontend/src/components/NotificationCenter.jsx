import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  notificationApis,
  getAdminSystemNotifications,
  markAdminSystemNotificationRead,
  markAllAdminSystemNotificationsRead,
  getSuperAdminSubscriptionRequest,
  approveSuperAdminSubscriptionRequest,
  rejectSuperAdminSubscriptionRequest,
} from '../config/api'
import { hasPermission, readAdminPermissions } from '../config/permissions'
import { useToast } from './ToastProvider'
import { useLanguage } from '../i18n/language'
import { NOTIFICATION_AUDIENCES, notificationBody, notificationError, notificationList, notificationPayload, normalizeNotification, recipientRole, subscriptionPaymentDetails, subscriptionMoney } from './notificationModel'
import { fetchAdminOperationalAlerts, fetchPharmacistOperationalAlerts, inferBackendNotificationMeta } from './adminNotificationAlerts'
import {
  getLocalInquiries,
  getLocalInquiryNotifications,
  markInquiryNotificationRead,
  markAllInquiryNotificationsRead,
  deleteInquiryNotification,
} from '../services/planInquiryService'
import './NotificationCenter.css'

const PAGE_SIZE = 20

function NotificationIcon({ send = false }) {
  return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">{send ? <><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></> : <path d="M6 9a6 6 0 0 1 12 0c0 7 2 7 2 9H4c0-2 2-2 2-9M10 21h4" />}</svg>
}

function EyeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M19 6l-1 14H6L5 6" />
      <path d="M10 11v6M14 11v6" />
    </svg>
  )
}

function StockIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
      <path d="m3.3 7 8.7 5 8.7-5" />
      <path d="M12 22V12" />
    </svg>
  )
}

function OrderIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
      <path d="M14 2v6h6" />
      <path d="M16 13H8M16 17H8M10 9H8" />
    </svg>
  )
}

function TransferIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 3 4 7l4 4" />
      <path d="M4 7h16" />
      <path d="m16 21 4-4-4-4" />
      <path d="M20 17H4" />
    </svg>
  )
}

function ForwardIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m22 2-7 20-4-9-9-4Z" />
      <path d="M22 2 11 13" />
    </svg>
  )
}

function CheckReadIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 6 7 17l-5-5" />
      <path d="m22 10-7.5 7.5L13 16" />
    </svg>
  )
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </svg>
  )
}

function isSubscriptionRequestNotification(item) {
  if (!item) return false
  if (item.subscriptionRequestId || /^subscription[._-]/i.test(item.category || '')) return true
  if (item.isPlanInquiry || item.category === 'plan_inquiry' || item.category === 'subscription_request') return true
  const title = String(item.title || '').toLowerCase()
  const message = String(item.message || '').toLowerCase()
  if (title.includes('subscription request') || title.includes('plan inquiry') || title.includes('pharmacy subscription')) return true
  if (message.includes('subscription request #') || message.includes('plan inquiry') || message.includes('ready to review') || message.includes('has requested the')) return true
  return false
}

function extractSubscriptionRequestId(item) {
  if (item?.subscriptionRequestId) return String(item.subscriptionRequestId)
  if (item?.serverId) return String(item.serverId)
  if (item?.inquiryId) return String(item.inquiryId)
  const msg = String(item?.message || '')
  const match = msg.match(/subscription request #?(\d+)/i)
  if (match) return match[1]
  const idMatch = String(item?.id || '').match(/inq-(\d+)/i)
  if (idMatch) return idMatch[1]
  return null
}

function parseDetailsFromNotification(item, reqId) {
  const msg = String(item?.message || '')
  const phoneMatch = msg.match(/Phone:\s*([^\s|]+)/i)
  const emailMatch = msg.match(/Email:\s*([^\s|]+)/i)
  const noteMatch = msg.match(/Note:\s*"([^"]+)"/i) || msg.match(/Note:\s*([^|]+)/i)
  const planMatch = msg.match(/requested the ([^(|]+) plan/i) || msg.match(/Plan:\s*([^\s|]+)/i)
  const freqMatch = msg.match(/(Annual Billing|Monthly Billing)/i)
  const senderMatch = msg.match(/^([^from]+)\s+from\s+"?([^"(]+)"?/i)

  return {
    id: reqId ? `srv-inq-${reqId}` : (item?.id || 'inq-unknown'),
    serverId: reqId || null,
    fullName: (senderMatch ? senderMatch[1].trim() : '') || item?.sender || 'Pharmacy Applicant',
    pharmacyName: (senderMatch ? senderMatch[2].trim() : '') || 'Pharmacy / Clinic',
    email: emailMatch ? emailMatch[1].trim() : '',
    phone: phoneMatch ? phoneMatch[1].trim() : '',
    planName: planMatch ? planMatch[1].trim() : '',
    billingFrequency: freqMatch ? (freqMatch[1].toLowerCase().includes('annual') ? 'annual' : 'monthly') : '',
    branchCount: null,
    city: '',
    message: noteMatch ? noteMatch[1].trim() : (msg.includes('ready to review') ? '' : msg),
    status: 'Unknown',
    createdAt: item?.createdAt || new Date().toISOString(),
  }
}

export default function NotificationCenter({ role }) {
  const api = notificationApis[role]
  const audiences = NOTIFICATION_AUDIENCES[role]
  const canSend = audiences.length > 0
  const { showToast } = useToast()
  const language = useLanguage()
  const navigate = useNavigate()
  const location = useLocation()
  const modalTitle = useId()
  const dialog = useRef(null)
  const [tabState, setTabState] = useState(() => {
    if ((role === 'pharmacyAdmin' || role === 'pharmacist') && typeof window !== 'undefined') {
      const requested = new URLSearchParams(window.location?.search || '').get('tab')
      const allowed = role === 'pharmacyAdmin'
        ? ['all', 'unread', 'read', 'stock', 'expiry', 'purchase-orders', 'stock-transfers', 'sent']
        : ['all', 'unread', 'read', 'stock', 'expiry']
      if (allowed.includes(requested)) {
        return { search: window.location?.search || '', tab: requested }
      }
    }
    return { search: '', tab: 'all' }
  })
  const queryTab = (role === 'pharmacyAdmin' || role === 'pharmacist')
    ? new URLSearchParams(location.search || '').get('tab')
    : null
  const allowedQueryTabs = role === 'pharmacyAdmin'
    ? ['all', 'unread', 'read', 'stock', 'expiry', 'purchase-orders', 'stock-transfers', 'sent']
    : ['all', 'unread', 'read', 'stock', 'expiry']
  const validQueryTab = queryTab && allowedQueryTabs.includes(queryTab)
    ? queryTab
    : null
  const tab = (validQueryTab && tabState.search === (location.search || ''))
    ? tabState.tab
    : (validQueryTab && tabState.search !== (location.search || '') ? validQueryTab : tabState.tab)
  const setTab = (nextTab) => setTabState({ search: location.search || '', tab: nextTab })
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [items, setItems] = useState([])
  const [operationalAlerts, setOperationalAlerts] = useState([])
  const [counts, setCounts] = useState({})
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const itemsRef = useRef([])
  const operationalRef = useRef([])
  const [modalOpen, setModalOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [form, setForm] = useState({ title: '', message: '', audience: audiences[0]?.[0] || '', recipientId: '' })
  const [recipients, setRecipients] = useState([])
  const [recipientQuery, setRecipientQuery] = useState('')
  const [recipientPage, setRecipientPage] = useState(1)
  const [moreRecipients, setMoreRecipients] = useState(false)
  const [recipientsLoading, setRecipientsLoading] = useState(false)
  const [recipientError, setRecipientError] = useState('')
  const targeted = form.audience.startsWith('specific-')

  const [viewModalOpen, setViewModalOpen] = useState(false)
  const [viewInquiry, setViewInquiry] = useState(null)
  const [inquiryLoading, setInquiryLoading] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const viewDialog = useRef(null)
  const inquiryRequest = useRef(0)
  const [inquiryError, setInquiryError] = useState('')

  const adminPerms = useMemo(() => (role === 'pharmacyAdmin' ? readAdminPermissions() : {}), [role])
  const canViewStock = role === 'pharmacyAdmin' && hasPermission(adminPerms, 'Stock', 'view')
  const canViewExpiryAlerts = role === 'pharmacyAdmin' && (hasPermission(adminPerms, 'Expiry Alerts', 'view') || canViewStock)
  const canViewPO = role === 'pharmacyAdmin' && hasPermission(adminPerms, 'Purchase Orders', 'view')
  const canViewTransfer = role === 'pharmacyAdmin' && hasPermission(adminPerms, 'Stock Transfers', 'view')

  useEffect(() => {
    itemsRef.current = items
  }, [items])

  useEffect(() => {
    operationalRef.current = operationalAlerts
  }, [operationalAlerts])

  useEffect(() => {
    if (!api) return
    const controller = new AbortController()
    let current = true
    const isOperationalOnlyTab = (role === 'pharmacyAdmin' && ['stock', 'expiry', 'purchase-orders', 'stock-transfers'].includes(tab)) || (role === 'pharmacist' && ['stock', 'expiry'].includes(tab))
    const shouldFetchOperational = (role === 'pharmacyAdmin' && (tab === 'all' || isOperationalOnlyTab)) || (role === 'pharmacist' && (tab === 'all' || isOperationalOnlyTab))
    const hasExistingData = (isOperationalOnlyTab ? operationalRef.current.length > 0 : itemsRef.current.length > 0) && page === 1

    async function load() {
      if (hasExistingData) setRefreshing(true)
      else setLoading(true)
      setError('')
      try {
        const backendPromise = isOperationalOnlyTab
          ? Promise.resolve(null)
          : api.list(
              { folder: tab === 'sent' ? 'sent' : 'inbox', ...(tab === 'read' || tab === 'unread' ? { status: tab } : {}), page, pageSize: PAGE_SIZE },
              { signal: controller.signal }
            )
        const adminSystemPromise = (role === 'pharmacyAdmin' && tab !== 'sent' && !isOperationalOnlyTab)
          ? getAdminSystemNotifications(
              { page, pageSize: PAGE_SIZE, ...(tab === 'unread' ? { isRead: false } : tab === 'read' ? { isRead: true } : {}) },
              { signal: controller.signal }
            ).catch(() => null)
          : Promise.resolve(null)
        const operationalPromise = shouldFetchOperational
          ? (role === 'pharmacist'
              ? fetchPharmacistOperationalAlerts({ scope: tab, signal: controller.signal })
              : fetchAdminOperationalAlerts({ scope: tab, signal: controller.signal })
            ).catch((opErr) => {
              if (opErr?.name === 'AbortError' || opErr?.name === 'CanceledError') throw opErr
              return []
            })
          : Promise.resolve(null)

        const [response, sysResponse, opAlerts] = await Promise.all([backendPromise, adminSystemPromise, operationalPromise])
        if (!current || controller.signal.aborted) return

        if (opAlerts !== null) {
          if (tab === 'all') {
            setOperationalAlerts(opAlerts)
          } else {
            setOperationalAlerts((prev) => {
              const retained = prev.filter((item) => item.category !== tab)
              return [...retained, ...opAlerts]
            })
          }
        }

        if (response !== null) {
          const body = notificationBody(response)
          const total = body.total ?? body.Total ?? body.totalCount ?? body.TotalCount ?? body.pagination?.total ?? body.count ?? body.Count
          let incoming = notificationList(response).map((rawItem) => {
            const base = normalizeNotification(rawItem, tab === 'sent' ? 'sent' : 'inbox')
            return (role === 'pharmacyAdmin' || role === 'pharmacist')
              ? { ...base, ...inferBackendNotificationMeta(base, rawItem), serverId: base.id }
              : base
          })

          if (sysResponse) {
            const sysRows = notificationList(sysResponse)
              .filter((row) => row && (row.title || row.Title || row.message || row.Message))
              .map((rawItem) => {
                const base = normalizeNotification(rawItem, 'inbox')
                return {
                  ...base,
                  ...inferBackendNotificationMeta(base, rawItem),
                  id: `sys-${base.id}`,
                  serverId: base.id,
                  notificationSource: 'admin-system',
                }
              })
            if (sysRows.length > 0) {
              const seenSys = new Set(incoming.map((x) => `${x.title}|${x.message}|${x.createdAt}`))
              for (const sysItem of sysRows) {
                const sig = `${sysItem.title}|${sysItem.message}|${sysItem.createdAt}`
                if (!seenSys.has(sig)) {
                  seenSys.add(sig)
                  incoming.push(sysItem)
                }
              }
            }
          }

          if (role === 'superAdmin' && tab !== 'sent') {
            const localInquiries = getLocalInquiryNotifications(tab)
            const formattedInquiries = localInquiries.map((inq) => ({
              id: inq.id,
              inquiryId: inq.inquiryId,
              title: inq.title,
              message: inq.message,
              status: inq.status,
              createdAt: inq.createdAt,
              sender: inq.sender,
              recipient: inq.recipient,
              isPlanInquiry: true,
            }))
            incoming = [...formattedInquiries, ...incoming]
          }
          setItems((previous) => page === 1 ? incoming : [...previous, ...incoming.filter((item) => !item.id || !previous.some((old) => old.id === item.id))])
          const nextCounts = body.counts || response?.counts || body.Counts || response?.Counts || {}
          let unread = nextCounts.unread ?? nextCounts.Unread ?? body.unreadCount ?? response?.unreadCount ?? body.UnreadCount ?? response?.UnreadCount

          if (unread == null && typeof api.unreadCount === 'function' && !controller.signal.aborted) {
            try {
              const countRes = await api.unreadCount({ signal: controller.signal })
              const countBody = countRes?.data ?? countRes
              const fetched = countBody?.unreadCount ?? countBody?.UnreadCount ?? countBody?.counts?.unread
              if (fetched != null && Number.isFinite(Number(fetched))) {
                unread = Number(fetched)
              }
            } catch { /* unread fallback */ }
          }

          setCounts({ ...nextCounts, ...(Number.isFinite(Number(unread)) && unread != null ? { unread: Number(unread) } : {}) })
          if (unread != null && Number.isFinite(Number(unread))) window.dispatchEvent(new CustomEvent('pms:notifications-updated', { detail: { role, unreadCount: Number(unread) } }))
          setHasMore(total != null ? page * PAGE_SIZE < Number(total) : incoming.length === PAGE_SIZE)
        } else {
          setHasMore(false)
        }
      } catch (requestError) {
        if (!current || controller.signal.aborted || requestError?.name === 'AbortError' || requestError?.name === 'CanceledError' || requestError?.code === 'ERR_CANCELED') return
        if (current) setError(notificationError(requestError))
      } finally {
        if (current && !controller.signal.aborted) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    }
    load()
    return () => { current = false; controller.abort() }
  }, [api, role, tab, page, revision])

  useEffect(() => {
    if (!modalOpen || !targeted || !api) return
    const controller = new AbortController()
    let current = true
    async function loadRecipients() {
      setRecipientsLoading(true)
      setRecipientError('')
      try {
        const response = await api.recipients({ role: recipientRole(form.audience), q: recipientQuery.trim(), page: recipientPage, pageSize: 50 }, { signal: controller.signal })
        if (!current || controller.signal.aborted) return
        const incoming = notificationList(response).map((item) => ({
          ...item,
          id: String(item.id ?? item.pharmacistId ?? item._id ?? item.userId?.id ?? ''),
          name: item.name || item.fullName || item.pharmacistName || item.user?.name,
          email: item.email || item.user?.email,
        })).filter((item) => item.id !== '')
        setRecipients((previous) => recipientPage === 1 ? incoming : [...previous, ...incoming.filter((item) => !previous.some((old) => old.id === item.id))])
        if (incoming.length === 1 && recipientQuery.trim()) {
          setForm((value) => value.recipientId ? value : ({ ...value, recipientId: incoming[0].id }))
        }
        const body = notificationBody(response)
        const total = body.total ?? body.pagination?.total
        setMoreRecipients(body.hasMore ?? (total != null ? recipientPage * 50 < Number(total) : incoming.length === 50))
      } catch (requestError) {
        if (!current || controller.signal.aborted || requestError?.name === 'AbortError' || requestError?.name === 'CanceledError' || requestError?.code === 'ERR_CANCELED') return
        if (current) { setRecipientError(notificationError(requestError, 'recipients')); setRecipients([]); setForm((value) => ({ ...value, recipientId: '' })) }
      } finally {
        if (current && !controller.signal.aborted) setRecipientsLoading(false)
      }
    }
    const timer = window.setTimeout(loadRecipients, 250)
    return () => { current = false; window.clearTimeout(timer); controller.abort() }
  }, [api, modalOpen, targeted, form.audience, recipientQuery, recipientPage])

  useEffect(() => {
    if (!modalOpen) return
    const previousFocus = document.activeElement
    dialog.current?.querySelector('input')?.focus()
    return () => previousFocus?.isConnected && previousFocus.focus()
  }, [modalOpen])

  useEffect(() => {
    if (modalOpen) return
    let lastSync = Date.now()
    function syncVisible() {
      if (document.visibilityState === 'hidden') return
      const now = Date.now()
      // Throttle visibility/focus revalidation (30s) to avoid cancelling in-flight requests or resetting pagination
      if (now - lastSync < 30000) return
      lastSync = now
      setRevision((value) => value + 1)
    }
    const timer = window.setInterval(syncVisible, 45000)
    const handleInventorySync = () => setRevision((value) => value + 1)
    window.addEventListener('focus', syncVisible)
    window.addEventListener('pms:medicines-updated', handleInventorySync)
    window.addEventListener('pms:stock-updated', handleInventorySync)
    document.addEventListener('visibilitychange', syncVisible)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', syncVisible)
      window.removeEventListener('pms:medicines-updated', handleInventorySync)
      window.removeEventListener('pms:stock-updated', handleInventorySync)
      document.removeEventListener('visibilitychange', syncVisible)
    }
  }, [modalOpen])

  function refresh() {
    if (!items.length && !operationalAlerts.length) setLoading(true)
    else setRefreshing(true)
    setPage(1)
    setRevision((value) => value + 1)
    window.dispatchEvent(new CustomEvent('pms:notifications-updated', { detail: { role } }))
  }

  function changeTab(value) {
    if (value === tab) return
    setError('')
    setActionError('')
    setPage(1)
    setTab(value)
  }

  async function changeNotification(action, id) {
    setBusy(true)
    setActionError('')
    try {
      if (role === 'superAdmin') {
        if (action === 'all') {
          markAllInquiryNotificationsRead()
        } else if (action === 'read' && id) {
          markInquiryNotificationRead(id)
        } else if (action === 'delete' && id) {
          deleteInquiryNotification(id)
        }
      }
      const targetItem = items.find((entry) => entry.id === id)
      try {
        if (action === 'all') {
          await api.markAllRead()
          if (role === 'pharmacyAdmin') {
            await markAllAdminSystemNotificationsRead().catch(() => null)
          }
        } else if (action === 'read') {
          if (targetItem?.notificationSource === 'admin-system' && targetItem?.serverId) {
            await markAdminSystemNotificationRead(targetItem.serverId)
          } else {
            await api.markRead(targetItem?.serverId || id)
          }
        } else {
          await api.remove(targetItem?.serverId || id)
        }
      } catch (apiErr) {
        if (!String(id).startsWith('inq-noti-') && action !== 'all') {
          throw apiErr
        }
      }
      refresh()
    } catch (requestError) {
      setActionError(notificationError(requestError))
    } finally { setBusy(false) }
  }

  async function send(event) {
    event.preventDefault()
    if (sending) return
    setSendError('')
    // Read the submitted controls so validation uses exactly what is visible,
    // including values filled by the browser without a React change event.
    const submitted = new FormData(event.currentTarget)
    const submittedForm = { ...form, title: String(submitted.get('title') ?? ''), message: String(submitted.get('message') ?? ''), recipientId: String(submitted.get('recipientId') ?? '') }
    try {
      const selectedRecipient = recipients.find((item) => String(item.id) === String(submittedForm.recipientId))
      let recipientType = 'User'
      if (submittedForm.audience === 'all-admins' || submittedForm.audience === 'all-pharmacists') recipientType = 'All'
      else if (submittedForm.audience === 'specific-branch') recipientType = 'Branch'
      else recipientType = 'User'

      const payload = notificationPayload(role, {
        ...submittedForm,
        recipientType,
        ...(selectedRecipient ? {
          userId: selectedRecipient.userId || selectedRecipient.id,
          branchId: selectedRecipient.branchId,
          pharmacyId: selectedRecipient.pharmacyId
        } : {})
      })
      payload.recipientType = recipientType
      if (targeted && !recipients.some((item) => item.id === submittedForm.recipientId)) throw new Error('Select a recipient before sending.')
      setSending(true)
      await api.send(payload)
      setModalOpen(false)
      setForm({ title: '', message: '', audience: audiences[0][0], recipientId: '' })
      setTab('sent')
      refresh()
      showToast('Notification sent successfully.', 'success')
    } catch (requestError) {
      setSendError(notificationError(requestError))
    } finally { setSending(false) }
  }

  function openComposer(source) {
    setSendError('')
    setRecipientQuery('')
    setRecipientPage(1)
    setRecipients([])
    setForm({ title: source?.title || '', message: source?.message || '', audience: audiences[0][0], recipientId: '', sourceNotificationId: source?.id || '' })
    setModalOpen(true)
  }

  function handleDialogKey(event) {
    if (event.key === 'Escape' && !sending) { event.preventDefault(); setModalOpen(false) }
    if (event.key !== 'Tab') return
    const controls = [...dialog.current.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled)')]
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
  }

  function dateLabel(value) {
    if (!value) return 'Date unavailable'
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString(language === 'te' ? 'te-IN' : 'en-IN', { timeZone: 'Asia/Kolkata', timeZoneName: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  }

  async function openViewDetails(item) {
    const requestSequence = ++inquiryRequest.current
    setInquiryError('')
    setViewModalOpen(true)
    setInquiryLoading(true)
    setViewInquiry(null)

    if (item.status === 'unread' && item.id) {
      changeNotification('read', item.id)
    }

    if (item.planDetails) {
      setViewInquiry({
        ...item.planDetails,
        id: item.inquiryId || item.id,
        title: item.title,
        message: item.message,
        createdAt: item.createdAt,
        status: item.status || 'Pending',
      })
      setInquiryLoading(false)
      return
    }

    const reqId = extractSubscriptionRequestId(item)
    const localList = getLocalInquiries()
    const localMatch = localList.find((inq) =>
      (reqId && (String(inq.serverId) === String(reqId) || String(inq.id).includes(reqId))) ||
      (item.inquiryId && (inq.id === item.inquiryId || inq.inquiryId === item.inquiryId)) ||
      (item.sender && inq.fullName && item.sender.includes(inq.fullName))
    )

    if (reqId) {
      try {
        const res = await getSuperAdminSubscriptionRequest(reqId)
        if (res) {
          const rec = res.data || res
          if (requestSequence !== inquiryRequest.current) return
          const suppliedDetails = Object.fromEntries(Object.entries(subscriptionPaymentDetails(rec)).filter(([, value]) => value !== '' && value != null))
          setViewInquiry({
            ...item.subscriptionDetails,
            ...localMatch,
            ...rec,
            ...suppliedDetails,
            serverId: reqId,
            id: rec.id || reqId,
            message: rec.message || '',
          })
          setInquiryLoading(false)
          return
        }
      } catch (err) {
        if (requestSequence !== inquiryRequest.current) return
        setInquiryError(err?.message || 'Could not load current subscription details. Showing only the notification snapshot.')
      }
    }

    if (requestSequence !== inquiryRequest.current) return
    if (item.subscriptionDetails?.planName || item.subscriptionDetails?.orderId) {
      setViewInquiry({ ...item.subscriptionDetails, serverId: reqId })
      setInquiryLoading(false)
      return
    }
    if (localMatch) {
      setViewInquiry(localMatch)
      setInquiryLoading(false)
      return
    }

    setViewInquiry(parseDetailsFromNotification(item, reqId))
    setInquiryLoading(false)
  }

  async function handleApprove(inquiry) {
    if (!inquiry) return
    setActionBusy(true)
    const serverId = inquiry.serverId || (String(inquiry.id).startsWith('srv-inq-') ? inquiry.id.replace('srv-inq-', '') : null)
    try {
      if (serverId) {
        await approveSuperAdminSubscriptionRequest(serverId)
      }
      const local = getLocalInquiries()
      const updated = local.map((inq) => {
        if (inq.id === inquiry.id || (serverId && inq.serverId == serverId)) {
          return { ...inq, status: 'Approved' }
        }
        return inq
      })
      localStorage.setItem('pms_super_admin_inquiries', JSON.stringify(updated))
      setViewInquiry((prev) => prev ? { ...prev, status: 'Approved' } : null)
      showToast(`Subscription request #${serverId || inquiry.id} approved successfully!`, 'success')
      refresh()
    } catch (err) {
      showToast('Failed to approve request: ' + (err.message || 'Please try again'), 'error')
    } finally {
      setActionBusy(false)
    }
  }

  async function handleReject(inquiry) {
    if (!inquiry) return
    setActionBusy(true)
    const serverId = inquiry.serverId || (String(inquiry.id).startsWith('srv-inq-') ? inquiry.id.replace('srv-inq-', '') : null)
    try {
      if (serverId) {
        await rejectSuperAdminSubscriptionRequest(serverId)
      }
      const local = getLocalInquiries()
      const updated = local.map((inq) => {
        if (inq.id === inquiry.id || (serverId && inq.serverId == serverId)) {
          return { ...inq, status: 'Rejected' }
        }
        return inq
      })
      localStorage.setItem('pms_super_admin_inquiries', JSON.stringify(updated))
      setViewInquiry((prev) => prev ? { ...prev, status: 'Rejected' } : null)
      showToast(`Subscription request #${serverId || inquiry.id} rejected.`, 'info')
      refresh()
    } catch (err) {
      showToast('Failed to reject request: ' + (err.message || 'Please try again'), 'error')
    } finally {
      setActionBusy(false)
    }
  }

  const tabs = role === 'pharmacyAdmin'
    ? [
        ['all', 'All'],
        ['unread', 'Unread'],
        ['read', 'Read'],
        ['stock', 'Stock Alerts'],
        ['expiry', 'Expiry Alerts'],
        ['purchase-orders', 'Purchase Orders'],
        ['stock-transfers', 'Stock Transfers'],
        ['sent', 'Sent'],
      ]
    : role === 'pharmacist'
      ? [['all', 'All'], ['unread', 'Unread'], ['read', 'Read'], ['stock', 'Stock Alerts'], ['expiry', 'Expiry Alerts']]
      : [['all', 'All'], ['unread', 'Unread'], ['read', 'Read'], ...(canSend ? [['sent', 'Sent']] : [])]
  const unread = counts.unread ?? items.filter((item) => item.status === 'unread').length

  const displayedItems = useMemo(() => {
    if (role !== 'pharmacyAdmin' && role !== 'pharmacist') return items
    if (tab === 'unread' || tab === 'read' || tab === 'sent') return items
    if (tab === 'all') {
      const merged = [...items, ...operationalAlerts]
      const seen = new Set()
      return merged.filter((entry) => {
        if (!entry.id) return true
        if (seen.has(entry.id)) return false
        seen.add(entry.id)
        return true
      })
    }
    const matchingBackend = items.filter((entry) => entry.category === tab)
    const matchingOperational = operationalAlerts.filter((entry) => entry.category === tab)
    const seen = new Set()
    return [...matchingBackend, ...matchingOperational].filter((entry) => {
      if (!entry.id) return true
      if (seen.has(entry.id)) return false
      seen.add(entry.id)
      return true
    })
  }, [role, tab, items, operationalAlerts])

  const tabCounts = useMemo(() => {
    if (role !== 'pharmacyAdmin' && role !== 'pharmacist') return counts
    return {
      ...counts,
      stock: operationalAlerts.filter((a) => a.category === 'stock').length || undefined,
      expiry: operationalAlerts.filter((a) => a.category === 'expiry').length || undefined,
      'purchase-orders': operationalAlerts.filter((a) => a.category === 'purchase-orders').length || undefined,
      'stock-transfers': operationalAlerts.filter((a) => a.category === 'stock-transfers').length || undefined,
    }
  }, [role, counts, operationalAlerts])

  function navigateToExpiryDetails(item) {
    if (item.status === 'unread' && item.id && !item.isOperationalAlert) {
      changeNotification('read', item.id)
    }
    if (role === 'pharmacist') {
      const targetStatus = item.expiryViewTarget === 'expired'
        ? 'expiry:expired'
        : item.expiryViewTarget === 'expiring-today'
          ? 'expiry:expiring-today'
          : 'expiry:expiring-soon'
      const params = new URLSearchParams({ status: targetStatus })
      if (item.batchNumber || item.medicineName) params.set('search', item.batchNumber || item.medicineName)
      navigate(`/pharmacist/medicines?${params.toString()}`)
      return
    }
    const params = new URLSearchParams({ status: item.expiryViewTarget || (item.severity === 'critical' ? 'expired' : 'expiring-soon') })
    if (item.medicineName) params.set('medicine', item.medicineName)
    if (item.batchNumber) params.set('batch', item.batchNumber)
    if (item.branchName) params.set('branch', item.branchName)
    navigate(`/admin/expiry-alerts?${params.toString()}`)
  }

  function navigateToRecord(item) {
    if (role === 'pharmacist') {
      const statusParam = item.stockViewTarget === 'out'
        ? 'out of stock'
        : item.stockViewTarget === 'low'
          ? 'low stock'
          : item.expiryViewTarget === 'expired'
            ? 'expiry:expired'
            : item.expiryViewTarget === 'expiring-today'
              ? 'expiry:expiring-today'
              : 'expiry:expiring-soon'
      const params = new URLSearchParams({ status: statusParam })
      const q = item.searchTerm || item.batchNumber || item.medicineCode || item.medicineName || ''
      if (q) params.set('search', q)
      navigate(`/pharmacist/medicines?${params.toString()}`)
      return
    }
    if (item.category === 'purchase-orders' && canViewPO) {
      const q = item.searchTerm || item.purchaseOrderNumber || ''
      navigate(q ? `/admin/purchase-orders?search=${encodeURIComponent(q)}` : '/admin/purchase-orders')
    } else if (item.category === 'stock-transfers' && canViewTransfer) {
      const q = item.searchTerm || item.transferNumber || ''
      navigate(q ? `/admin/stock-transfers?search=${encodeURIComponent(q)}` : '/admin/stock-transfers')
    } else if ((item.category === 'stock' || item.category === 'expiry') && canViewStock) {
      const targetView = item.stockViewTarget || (item.category === 'expiry' ? 'near' : 'low')
      const q = item.searchTerm || item.batchNumber || item.medicineCode || item.medicineName || ''
      const params = new URLSearchParams({ view: targetView })
      if (q) params.set('search', q)
      navigate(`/admin/stock?${params.toString()}`)
    }
  }

  return <section className="notification-center">
    <header className="notification-center-heading"><div><h1>Notifications</h1><p>{role === 'superAdmin' ? 'Create and send platform notifications.' : role === 'pharmacyAdmin' ? 'Review inventory, expiry, purchase order, transfer alerts, and staff messages.' : 'Read notifications sent to you by your administrators.'}</p></div><div className="notification-center-actions"><button type="button" className={`notification-center-icon-btn notification-center-refresh-btn${refreshing ? ' is-refreshing' : ''}`} onClick={refresh} disabled={loading || refreshing || busy} title={refreshing ? 'Refreshing...' : 'Refresh'} aria-label={refreshing ? 'Refreshing...' : 'Refresh'}><RefreshIcon /></button><button type="button" onClick={() => changeNotification('all')} disabled={loading || busy || unread === 0}>Mark All Read</button>{canSend ? <button type="button" className="notification-center-send" onClick={() => openComposer()}><NotificationIcon send />Send Notification</button> : null}</div></header>
    {actionError ? <p className="notification-center-error" role="alert">{actionError}</p> : null}
    <div className="notification-center-panel">
      <nav className="notification-center-tabs" aria-label="Notification filters">{tabs.map(([value, label]) => <button type="button" key={value} className={tab === value ? 'is-active' : ''} aria-pressed={tab === value} onClick={() => changeTab(value)}>{label}{tabCounts[value] != null ? <b>{tabCounts[value]}</b> : null}</button>)}</nav>
      {error ? <div className="notification-center-error" role="alert"><p>{error}</p><button type="button" onClick={refresh}>Retry</button></div> : null}
      <div className="notification-center-list" aria-busy={loading}>
        {displayedItems.map((item, index) => {
          const severity = item.severity || 'normal'
          const severityLabel = severity === 'critical' ? 'Critical' : severity === 'high' ? 'High' : 'Normal'
          const metaPairs = (role === 'pharmacyAdmin' || (role === 'pharmacist' && (item.category === 'expiry' || item.category === 'stock'))) ? [
            item.medicineName ? ['Medicine', item.medicineName] : null,
            item.medicineCode ? ['Code', item.medicineCode] : null,
            item.batchNumber ? ['Batch', item.batchNumber] : null,
            item.pharmacyName ? ['Pharmacy', item.pharmacyName] : null,
            item.branchName ? ['Branch', item.branchName] : null,
            item.availableQuantity != null && item.availableQuantity !== '' ? ['Available Qty', String(item.availableQuantity)] : null,
            item.minimumStock != null && item.minimumStock !== '' ? ['Min Stock', String(item.minimumStock)] : null,
            item.expiryDate ? ['Expiry Date', item.expiryDate] : null,
            item.daysRemaining != null && item.daysRemaining !== '' ? ['Days Left', item.daysRemaining < 0 ? `Expired (${Math.abs(item.daysRemaining)}d ago)` : item.daysRemaining === 0 ? 'Today' : `${item.daysRemaining}d`] : null,
            item.purchaseOrderNumber ? ['PO #', item.purchaseOrderNumber] : null,
            item.transferNumber ? ['Transfer #', item.transferNumber] : null,
            item.emailDeliveryStatus ? ['Email', item.emailDeliveryStatus] : null,
          ].filter(Boolean) : []

          return <article className={`notification-center-row is-${item.status}${(role === 'pharmacyAdmin' || role === 'pharmacist') && severity ? ` is-severity-${severity}` : ''}`} key={item.id || `missing-${index}`}>
            <span className={`notification-center-icon${(role === 'pharmacyAdmin' || role === 'pharmacist') && severity ? ` is-severity-${severity}` : ''}`}><NotificationIcon send={item.status === 'sent'} /></span>
            <div className="notification-center-copy">
              <div className="notification-center-title-line">
                <h2 translate="no">{item.isPlanInquiry && <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: '99px', background: '#ccfbf1', color: '#0f766e', fontSize: '10px', fontWeight: 800, marginRight: '8px' }}>Plan Inquiry</span>}{item.title}</h2>
                {(role === 'pharmacyAdmin' || role === 'pharmacist') && (item.isOperationalAlert || (item.category && item.category !== 'system')) ? (
                  <span className={`notification-severity-badge is-${severity}`}>{severityLabel}</span>
                ) : null}
                {item.notificationType ? (
                  <span className="notification-center-status is-live" style={{ marginLeft: '6px' }}>{item.notificationType}</span>
                ) : null}
              </div>
              <p translate="no">{item.message}</p>
              {role === 'superAdmin' && item.subscriptionDetails?.planName ? <p translate="no"><strong>Plan:</strong> {item.subscriptionDetails.planName} {item.subscriptionDetails.billingFrequency} · <strong>Quoted amount:</strong> {subscriptionMoney(item.subscriptionDetails.quotedAmount, item.subscriptionDetails.currency)}{item.subscriptionDetails.orderId ? ' · Order: ' + item.subscriptionDetails.orderId : ''}</p> : null}
              {metaPairs.length > 0 ? (
                <dl className="notification-center-fields" translate="no">
                  {metaPairs.map(([label, val]) => (
                    <div key={label} className="notification-center-field">
                      <dt>{label}:</dt>
                      <dd>{val}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {(item.status === 'sent' ? item.recipient : item.sender) ? <small>{item.status === 'sent' ? 'To:' : 'From:'} <span translate="no">{item.status === 'sent' ? item.recipient : item.sender}</span></small> : null}
            </div>
            <div className="notification-center-meta">
              <div className="notification-center-meta-top">
                <span className={`notification-center-status is-${item.status}`}>
                  {item.status === 'sent' ? 'Sent' : item.status === 'read' ? 'Read' : item.isOperationalAlert ? 'Live Alert' : 'Unread'}
                </span>
                <time dateTime={item.createdAt || undefined}>{dateLabel(item.createdAt)}</time>
              </div>
              <div className="notification-center-row-actions">
                {item.category === 'expiry' && (role === 'pharmacist' || canViewExpiryAlerts) ? (
                  <button type="button" className="notification-center-icon-btn is-view" onClick={() => navigateToExpiryDetails(item)} title="View Details" aria-label="View Details"><EyeIcon /></button>
                ) : null}
                {role === 'pharmacist' && item.category === 'stock' ? (
                  <button type="button" className="notification-center-icon-btn is-stock" onClick={() => navigateToRecord(item)} title="View Stock" aria-label="View Stock"><StockIcon /></button>
                ) : null}
                {role === 'pharmacyAdmin' && (item.category === 'stock' || item.category === 'expiry') && canViewStock ? (
                  <button type="button" className="notification-center-icon-btn is-stock" onClick={() => navigateToRecord(item)} title="View Stock" aria-label="View Stock"><StockIcon /></button>
                ) : null}
                {role === 'pharmacyAdmin' && item.category === 'purchase-orders' && canViewPO ? (
                  <button type="button" className="notification-center-icon-btn is-view" onClick={() => navigateToRecord(item)} title="View Purchase Order" aria-label="View Purchase Order"><OrderIcon /></button>
                ) : null}
                {role === 'pharmacyAdmin' && item.category === 'stock-transfers' && canViewTransfer ? (
                  <button type="button" className="notification-center-icon-btn is-view" onClick={() => navigateToRecord(item)} title="View Stock Transfer" aria-label="View Stock Transfer"><TransferIcon /></button>
                ) : null}
                {isSubscriptionRequestNotification(item) ? <button type="button" className="notification-center-icon-btn is-view" onClick={() => openViewDetails(item)} title="View Request" aria-label="View Request"><EyeIcon /></button> : null}
                {role === 'pharmacyAdmin' && item.status !== 'sent' ? <button type="button" className="notification-center-icon-btn is-forward" disabled={busy || !item.id} onClick={() => openComposer(item)} title="Forward to Pharmacist" aria-label="Forward to Pharmacist"><ForwardIcon /></button> : null}
                {item.status === 'unread' && !item.isOperationalAlert ? <button type="button" className="notification-center-icon-btn is-read" disabled={busy || !item.id} onClick={() => changeNotification('read', item.id)} title="Mark as Read" aria-label="Mark as Read"><CheckReadIcon /></button> : null}
                {role === 'superAdmin' ? <button type="button" className="notification-center-icon-btn is-delete" disabled={busy || !item.id} onClick={() => changeNotification('delete', item.id)} title="Delete" aria-label="Delete"><TrashIcon /></button> : null}
              </div>
            </div>
          </article>
        })}
        {loading && !displayedItems.length ? <p className="notification-center-empty" role="status">Loading notifications...</p> : !error && !displayedItems.length ? <p className="notification-center-empty">No notifications available.</p> : null}
      </div>
      {!error && hasMore && !['stock', 'expiry', 'purchase-orders', 'stock-transfers'].includes(tab) ? <button className="notification-center-more" type="button" disabled={loading} onClick={() => { setLoading(true); setPage((value) => value + 1) }}>Load More</button> : null}
    </div>
    {modalOpen ? <div className="notification-center-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !sending) setModalOpen(false) }}><div className="notification-center-dialog" role="dialog" aria-modal="true" aria-labelledby={modalTitle} ref={dialog} onKeyDown={handleDialogKey}><form onSubmit={send}><header><div><p>New message</p><h2 id={modalTitle}>Send Notification</h2></div><button type="button" aria-label="Close" disabled={sending} onClick={() => setModalOpen(false)}>×</button></header>
      <label>Title<input name="title" required maxLength={200} value={form.title} disabled={sending} onChange={(event) => { const title = event.target.value; setForm((value) => ({ ...value, title })); setSendError('') }} placeholder="e.g. Low Stock Alert" /></label>
      <label>Message<textarea name="message" required rows={4} maxLength={5000} value={form.message} disabled={sending} onChange={(event) => { const message = event.target.value; setForm((value) => ({ ...value, message })); setSendError('') }} placeholder="Write the notification message..." /></label>
      <label>Target Audience<select value={form.audience} disabled={sending} onChange={(event) => { setForm((value) => ({ ...value, audience: event.target.value, recipientId: '' })); setRecipients([]); setRecipientQuery(''); setRecipientPage(1); setRecipientError('') }}>{audiences.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {targeted ? <><label>Find recipient<input type="search" value={recipientQuery} disabled={sending} placeholder="Search by name or email..." onChange={(event) => { setRecipientQuery(event.target.value); setRecipientPage(1); setRecipients([]); setForm((value) => ({ ...value, recipientId: '' })) }} /></label><label>{form.audience === 'specific-branch' ? 'Select Branch' : form.audience === 'specific-admin' ? 'Select Admin' : 'Select Pharmacist'}<select name="recipientId" required value={form.recipientId} disabled={sending || recipientsLoading} onChange={(event) => setForm((value) => ({ ...value, recipientId: event.target.value }))}><option value="">Select a recipient</option>{recipients.map((item) => <option key={item.id} value={item.id} translate="no">{[item.name || item.email || item.id, item.email && item.name ? item.email : '', item.branchName].filter(Boolean).join(' — ')}</option>)}</select></label>{recipientsLoading ? <p role="status">Loading recipients...</p> : null}{recipientError ? <p className="notification-center-error" role="alert">{recipientError}</p> : !recipientsLoading && !recipients.length ? <p>No eligible recipients found.</p> : null}{moreRecipients ? <button type="button" disabled={recipientsLoading || sending} onClick={() => setRecipientPage((value) => value + 1)}>Load more recipients</button> : null}</> : null}
      {sendError ? <p className="notification-center-error" role="alert">{sendError}</p> : null}
      <footer><button type="button" disabled={sending} onClick={() => setModalOpen(false)}>Cancel</button><button className="notification-center-send" type="submit" disabled={sending || (targeted && (recipientsLoading || Boolean(recipientError) || !form.recipientId))}>{sending ? 'Sending...' : 'Send'}</button></footer>
    </form></div></div> : null}

    {viewModalOpen ? (
      <div
        className="notification-center-backdrop"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !actionBusy) setViewModalOpen(false)
        }}
      >
        <div className="inquiry-modal-dialog" role="dialog" aria-modal="true" ref={viewDialog}>
          <header className="inquiry-modal-header">
            <div className="inquiry-modal-header-copy">
              <h2>
                <span>Subscription &amp; Payment Details</span>
                {viewInquiry?.serverId ? <span>#{viewInquiry.serverId}</span> : null}
                <span className={`inquiry-badge-status is-${String(viewInquiry?.status || 'pending').toLowerCase()}`}>
                  {viewInquiry?.status || 'Pending'}
                </span>
              </h2>
              <p>
                Submitted on {dateLabel(viewInquiry?.createdAt)}
              </p>
            </div>
            <button
              type="button"
              aria-label="Close"
              disabled={actionBusy}
              onClick={() => setViewModalOpen(false)}
            >
              ×
            </button>
          </header>

          {inquiryLoading ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--pms-muted, #64748b)' }}>
              Loading request details...
            </div>
          ) : viewInquiry ? (
            <>
              <div className="inquiry-modal-body">
                {inquiryError && <p className="notification-center-error" role="alert">{inquiryError}</p>}
                {/* Plan Summary Banner */}
                <div className="inquiry-plan-banner">
                  <div>
                    <span className="inquiry-badge-plan">Chosen Plan</span>
                    <h3 className="inquiry-plan-title" style={{ marginTop: 4 }}>
                      {viewInquiry.planName || 'Plan not supplied by server'}
                    </h3>
                    <p className="inquiry-plan-sub">
                      Requested branches: <strong>{viewInquiry.branchCount ?? 'Not supplied'}</strong>
                    </p>
                  </div>
                  <div>
                    <span className="inquiry-plan-price">
                      {subscriptionMoney(viewInquiry.quotedAmount, viewInquiry.currency)}
                    </span>
                    <span className="inquiry-plan-cycle">
                      Quoted plan amount
                    </span>
                  </div>
                </div>

                {/* Applicant & Pharmacy Information Grid */}
                <div className="inquiry-details-grid">
                  <div className="inquiry-field-box">
                    <div className="inquiry-field-label">Applicant Name</div>
                    <div className="inquiry-field-value">{viewInquiry.fullName || '—'}</div>
                  </div>

                  <div className="inquiry-field-box">
                    <div className="inquiry-field-label">Pharmacy / Hospital Name</div>
                    <div className="inquiry-field-value">{viewInquiry.pharmacyName || '—'}</div>
                  </div>

                  <div className="inquiry-field-box">
                    <div className="inquiry-field-label">Work Email</div>
                    <div className="inquiry-field-value">
                      {viewInquiry.email ? (
                        <a href={`mailto:${viewInquiry.email}`}>{viewInquiry.email}</a>
                      ) : (
                        '—'
                      )}
                    </div>
                  </div>

                  <div className="inquiry-field-box">
                    <div className="inquiry-field-label">Phone / Mobile</div>
                    <div className="inquiry-field-value">
                      {viewInquiry.phone ? (
                        <a href={`tel:${viewInquiry.phone}`}>{viewInquiry.phone}</a>
                      ) : (
                        '—'
                      )}
                    </div>
                  </div>

                  <div className="inquiry-field-box">
                    <div className="inquiry-field-label">City / Location</div>
                    <div className="inquiry-field-value">{viewInquiry.city || 'Not specified'}</div>
                  </div>

                  <div className="inquiry-field-box">
                    <div className="inquiry-field-label">Billing Cycle</div>
                    <div className="inquiry-field-value" style={{ textTransform: 'capitalize' }}>
                      {viewInquiry.billingFrequency || 'Not supplied by server'}
                    </div>
                  </div>
                </div>

                <h3>Payment gateway details</h3>
                <div className="inquiry-details-grid">
                  {[
                    ['Payment status', viewInquiry.paymentStatus || viewInquiry.status],
                    ['Amount paid', subscriptionMoney(viewInquiry.paidAmount, viewInquiry.currency)],
                    ['Gateway provider', viewInquiry.provider], ['Environment', viewInquiry.environment],
                    ['Gateway order reference', viewInquiry.orderId], ['Gateway payment reference', viewInquiry.paymentId],
                    ['Payment method', viewInquiry.paymentMethod], ['Paid at', viewInquiry.paidAt ? dateLabel(viewInquiry.paidAt) : ''],
                  ].map(([label, value]) => <div className="inquiry-field-box" key={label}><div className="inquiry-field-label">{label}</div><div className="inquiry-field-value" translate="no">{value || 'Not supplied by server'}</div></div>)}
                </div>
                <p>Quoted plan amounts are separate from captured payments. Gateway details must be supplied by the backend.</p>

                {/* User Message / Special Requirements Note */}
                <div className="inquiry-message-callout">
                  <div className="inquiry-message-callout-header">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ width: 16, height: 16 }}>
                      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                    </svg>
                    <span>User Message & Special Requirements</span>
                  </div>
                  <p className="inquiry-message-text">
                    {viewInquiry.message?.trim() ? `"${viewInquiry.message.trim()}"` : 'No additional message or special requirements noted.'}
                  </p>
                </div>
              </div>

              <footer className="inquiry-modal-footer">
                <div className="inquiry-modal-footer-left">
                  {viewInquiry.serverId && String(viewInquiry.status).toLowerCase() === 'pending' ? (
                    <button
                      type="button"
                      className="inquiry-action-approve"
                      disabled={actionBusy}
                      onClick={() => handleApprove(viewInquiry)}
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15 }}>
                        <path d="M20 6 9 17l-5-5" />
                      </svg>
                      Approve Request
                    </button>
                  ) : null}

                  {viewInquiry.serverId && String(viewInquiry.status).toLowerCase() === 'pending' ? (
                    <button
                      type="button"
                      className="inquiry-action-reject"
                      disabled={actionBusy}
                      onClick={() => handleReject(viewInquiry)}
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15 }}>
                        <path d="M18 6 6 18M6 6l12 12" />
                      </svg>
                      Reject Request
                    </button>
                  ) : null}
                </div>

                <div className="inquiry-modal-footer-right">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setViewModalOpen(false)}
                  >
                    Close
                  </button>
                </div>
              </footer>
            </>
          ) : null}
        </div>
      </div>
    ) : null}
  </section>
}

import { EMPTY_DASHBOARD_DATA, readDashboardResponse, dashboardMetrics, dashboardSourceResult, verifiedDispenseItems } from './dashboardLiveData.js'
import { useEffect, useRef, useState, useCallback } from 'react'
import { Link, useLocation } from 'react-router-dom'
import {
  getPharmacistDashboard,
  getPendingPharmacyPrescriptions,
  getPharmacyPrescriptions,
  listDispensingDrafts,
  getPharmacistInventoryAlerts,
  getPharmacyDispensingOverview,
  dispensePrescription,
  getPharmacyPrescription,
  notificationApis,
  markPharmacistNotificationRead,
} from '../../config/api'
import { useToast } from '../../components/ToastProvider'
import { mapPharmacistInventoryAlertsResponse } from '../../components/adminNotificationAlerts'
import PharmacistLayout from './PharmacistLayout'
import DashboardGreetingCard from '../../components/DashboardGreetingCard'
import { getPharmacistDashboardPreferences } from './Settings/pharmacistSettingsStorage'
import {
  buildActivePrescriptionQueue,
  queueReceivedLabel,
  isFinishedQueueStatus,
  isInProgressQueueStatus,
  isUrgentQueueRow,
} from './prescriptionQueueModel'
import './Dashboard.css'

const field = (object, keys) => keys.map((key) => key.split('.').reduce((value, part) => value?.[part], object)).find((value) => value !== undefined && value !== null)
const rows = (value, keys = []) => {
  if (Array.isArray(value)) return value
  const target = value?.data && !Array.isArray(value.data) ? value.data : (value?.Data && !Array.isArray(value.Data) ? value.Data : value)
  if (Array.isArray(target)) return target
  const checkKeys = [...keys, 'items', 'Items', 'notifications', 'Notifications', 'results', 'Results', 'records', 'Records', 'data', 'Data']
  for (const key of checkKeys) {
    if (Array.isArray(target?.[key])) return target[key]
  }
  for (const key of checkKeys) {
    if (Array.isArray(value?.[key])) return value[key]
  }
  return []
}
const text = (value, fallback = '—') => ['string', 'number'].includes(typeof value) ? String(value) : fallback
const count = (value) => Array.isArray(value) ? value.length : typeof value === 'number' || (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) ? Number(value).toLocaleString('en-IN') : '—'
const formatTime = (value) => {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}

const sources = [
  [0, options => getPharmacistDashboard(options)],
  [1, options => getPendingPharmacyPrescriptions({}, options)],
  [2, options => getPharmacistInventoryAlerts({}, options)],
  [5, options => getPharmacyDispensingOverview({}, options)],
  [7, options => notificationApis.pharmacist.list({ page: 1, pageSize: 10 }, { ...options, force: true })],
  [8, options => getPharmacyPrescriptions({}, options)],
  [9, options => listDispensingDrafts({}, options)],
]

function Icon({ name }) {
  const paths = {
    prescription: 'M6 3h9l4 4v14H6z M14 3v5h5 M9 12h7 M9 16h7',
    dispense: 'm8 16 8-8 M5 19a5 5 0 0 1 0-7l7-7a5 5 0 0 1 7 7l-7 7a5 5 0 0 1-7 0z',
    bill: 'M5 3h14v18l-3-2-4 2-4-2-3 2z M8 8h8 M8 12h8 M8 16h5',
    returns: 'M4 5v6h6 M4 11a8 8 0 1 1 1 7',
    alert: 'm12 3 10 18H2z M12 9v5 M12 17v1',
    stock: 'm12 2 10 5v10l-10 5-10-5V7z M2 7l10 5 10-5 M12 12v10',
    chart: 'M3 3v18h18 M7 16l5-6 4 3 5-8',
    clock: 'M12 8v5l4 2 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
    bell: 'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9 M13.73 21a2 2 0 0 1-3.46 0',
  }
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] || paths.stock} /></svg>
}

function Panel({ title, icon, to, badge, children, className = '' }) {
  return (
    <section className={`pd-panel ${className}`}>
      <div className="pd-panel-heading">
        <h2>
          <Icon name={icon} />
          {title}
          {badge ? <span className="pd-notif-panel-header-badge">{badge}</span> : null}
        </h2>
        {to && <Link to={to}>View all →</Link>}
      </div>
      {children}
    </section>
  )
}
function Empty({ error, loading, label = 'No records available.' }) {
  return <p className={`pd-empty${error ? ' pd-error' : ''}`} role={error ? 'alert' : undefined}>{loading ? 'Loading live data…' : error || label}</p>
}

export default function Dashboard() {
  const { showToast } = useToast()
  const [data, setData] = useState(EMPTY_DASHBOARD_DATA)
  const [errors, setErrors] = useState([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [updated, setUpdated] = useState(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('All')
  const [notifFilter, setNotifFilter] = useState('All')
  const requestId = useRef(0)
  const controllerRef = useRef(null)
  const detailRequestRef = useRef(0)
  const lastSyncRef = useRef(0)
  const isReloadingRef = useRef(false)
  const location = useLocation()
  const [dashboardPrefs, setDashboardPrefs] = useState(getPharmacistDashboardPreferences)

  useEffect(() => {
    function syncPrefs() {
      setDashboardPrefs(getPharmacistDashboardPreferences())
    }
    window.addEventListener('pms:pharmacist-preferences-updated', syncPrefs)
    window.addEventListener('storage', syncPrefs)
    return () => {
      window.removeEventListener('pms:pharmacist-preferences-updated', syncPrefs)
      window.removeEventListener('storage', syncPrefs)
    }
  }, [])

  // Dispense modal state
  const [dispenseModalOpen, setDispenseModalOpen] = useState(false)
  const [dispenseTargetRx, setDispenseTargetRx] = useState(null)
  const [dispenseItems, setDispenseItems] = useState([])
  const [dispensingLoading, setDispensingLoading] = useState(false)
  const [dispenseError, setDispenseError] = useState('')

  const reloadDashboard = useCallback(({ silent = false } = {}) => {
    if (silent && isReloadingRef.current) return Promise.resolve()
    isReloadingRef.current = true
    const id = ++requestId.current
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setDispenseModalOpen(false)
    detailRequestRef.current += 1
    setData(EMPTY_DASHBOARD_DATA())
    setErrors([])
    setUpdated(null)
    lastSyncRef.current = Date.now()
    if (silent) setRefreshing(true)
    else setLoading(true)

    return Promise.allSettled(
      sources.map(([idx, load]) =>
        Promise.resolve().then(() => load({ cache: 'no-store', dedupe: false, authRole: 'pharmacist', signal: controller.signal, timeout: 15000 }))
          .then((val) => {
            if (id !== requestId.current) return
            const verified = readDashboardResponse(idx, val)
            setData(prev => dashboardSourceResult(prev, idx, verified))
            setErrors((prev) => {
              if (!prev[idx]) return prev
              const next = [...prev]
              next[idx] = ''
              return next
            })
            if (idx === 0) setUpdated(new Date())
          })
          .catch((err) => {
            if (id !== requestId.current) return
            setData(prev => dashboardSourceResult(prev, idx, null, err))
            setErrors((prev) => {
              const next = [...prev]
              next[idx] = err?.message || 'Unable to load this section.'
              return next
            })
          })
      )
    ).finally(() => {
      if (id === requestId.current) {
        isReloadingRef.current = false
        setLoading(false)
        setRefreshing(false)
      }
    })
  }, [])

  useEffect(() => {
    let active = true
    Promise.resolve().then(() => {
      if (active) reloadDashboard({ silent: false })
    })
    return () => {
      active = false
      requestId.current += 1
      controllerRef.current?.abort()
      isReloadingRef.current = false
    }
  }, [location.key, reloadDashboard])

  useEffect(() => {
    function syncLiveQueue(force = false) {
      if (document.visibilityState === 'hidden' || dispenseModalOpen) return
      const now = Date.now()
      if (!force && now - lastSyncRef.current < 5000) return
      reloadDashboard({ silent: true })
    }

    const onFocus = () => syncLiveQueue(false)
    const onVisibility = () => syncLiveQueue(false)
    const onLiveUpdate = () => syncLiveQueue(true)

    const timer = dashboardPrefs.autoRefreshDashboard
      ? window.setInterval(() => syncLiveQueue(true), 30000)
      : null
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pms:prescriptions-updated', onLiveUpdate)
    window.addEventListener('pms:dispensing-updated', onLiveUpdate)

    return () => {
      if (timer) window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pms:prescriptions-updated', onLiveUpdate)
      window.removeEventListener('pms:dispensing-updated', onLiveUpdate)
    }
  }, [dispenseModalOpen, reloadDashboard, dashboardPrefs.autoRefreshDashboard])

  // Keep the queue current independently of optional summary-card refreshes.
  useEffect(() => {
    let active = true
    let controller
    let running = false
    async function refreshQueue() {
      if (!active || running || isReloadingRef.current || dispenseModalOpen || document.visibilityState === 'hidden' || navigator.onLine === false) return
      running = true
      const dashboardVersion = requestId.current
      controller = new AbortController()
      const results = await Promise.all(sources.filter(([index]) => [1, 5, 8, 9].includes(index)).map(async ([index, load]) => {
        try {
          const response = await load({ authRole: 'pharmacist', cache: 'no-store', dedupe: false, maxRetries: 0, signal: controller.signal, timeout: 10000 })
          return { index, value: readDashboardResponse(index, response) }
        } catch (error) { return { index, error: error.message || 'Unable to refresh prescription queue.' } }
      }))
      if (active && !controller.signal.aborted && dashboardVersion === requestId.current) {
        setData(previous => { const next = [...previous]; results.forEach(result => { next[result.index] = result.error ? null : result.value }); return next })
        setErrors(previous => { const next = [...previous]; results.forEach(result => { next[result.index] = result.error || '' }); return next })
      }
      running = false
    }
    const timer = window.setInterval(refreshQueue, 10000)
    window.addEventListener('focus', refreshQueue)
    document.addEventListener('visibilitychange', refreshQueue)
    return () => { active = false; controller?.abort(); window.clearInterval(timer); window.removeEventListener('focus', refreshQueue); document.removeEventListener('visibilitychange', refreshQueue) }
  }, [dispenseModalOpen])

  useEffect(() => {
    function handleNotificationsUpdated(e) {
      if (e?.detail?.role && e.detail.role !== 'pharmacist') return
      reloadDashboard({ silent: true })
    }

    window.addEventListener('pms:notifications-updated', handleNotificationsUpdated)
    return () => {
      window.removeEventListener('pms:notifications-updated', handleNotificationsUpdated)
    }
  }, [reloadDashboard])

  useEffect(() => {
    const offline = () => {
      detailRequestRef.current += 1
      requestId.current += 1
      controllerRef.current?.abort()
      isReloadingRef.current = false
      setData(EMPTY_DASHBOARD_DATA())
      setUpdated(null)
      setErrors(['Connection unavailable. Reconnect and refresh to load server data.'])
      setLoading(false)
      setRefreshing(false)
      setDispenseModalOpen(false)
      setDispenseItems([])
    }
    const online = () => reloadDashboard({ silent: true })
    window.addEventListener('offline', offline)
    window.addEventListener('online', online)
    window.addEventListener('pms:tenant-updated', online)
    return () => { window.removeEventListener('offline', offline); window.removeEventListener('online', online); window.removeEventListener('pms:tenant-updated', online) }
  }, [reloadDashboard])

  async function handleOpenDispense(row) {
    if (!hasVerifiedSummary || refreshing || loading) return
    const rxId = row.prescriptionId
    const detailId = ++detailRequestRef.current
    setDispenseTargetRx(row)
    setDispenseModalOpen(true)
    setDispensingLoading(true)
    setDispenseItems([])
    setDispenseError('')
    try {
      if (!rxId) throw new Error('A server prescription ID is required.')
      const full = await getPharmacyPrescription(rxId, { cache: 'no-store', authRole: 'pharmacist', timeout: 15000 })
      if (detailId !== detailRequestRef.current) return
      if (full?.success === false || full?.Success === false) throw new Error(full.message || full.Message || 'Could not load prescription.')
      const detailed = full?.data?.prescription || full?.data || full?.prescription || full?.Prescription || full
      setDispenseItems(verifiedDispenseItems(rows(detailed, ['medicines', 'items', 'prescriptionItems'])))
    } catch (error) {
      if (detailId === detailRequestRef.current) { setDispenseItems([]); setDispenseError(error.message || 'Prescription service unavailable.') }
    } finally {
      if (detailId === detailRequestRef.current) setDispensingLoading(false)
    }
  }

  async function handleConfirmDispense() {
    if (!dispenseTargetRx || !hasVerifiedSummary || !dispenseItems.length || dispenseError) return
    const rxId = Number(field(dispenseTargetRx, ['prescriptionId', 'id', 'externalPrescriptionId']) || 0)
    setDispensingLoading(true)
    try {
      const payload = {
        prescriptionId: rxId,
        medicines: verifiedDispenseItems(dispenseItems).map(m => ({ prescriptionItemId: m.prescriptionItemId, quantity: m.quantity }))
      }
      const response = await dispensePrescription(payload)
      showToast(response?.message || `Prescription #${rxId} dispensed and stock reduced successfully!`)
      setDispenseModalOpen(false)
      setDispenseTargetRx(null)
      window.dispatchEvent(new CustomEvent('pms:prescriptions-updated'))
      reloadDashboard({ silent: true })
    } catch (err) {
      showToast(err.message || 'Failed to dispense prescription.', 'error')
    } finally {
      setDispensingLoading(false)
    }
  }

  const hasVerifiedSummary = Boolean(data[0] && !errors[0])
  const currentData = hasVerifiedSummary ? data : EMPTY_DASHBOARD_DATA()
  const dashboard = currentData[0] || {}
  const summary = dashboard.summary || dashboard.stats || dashboard.counts || dashboard
  const pendingRows = rows(data[1], ['prescriptions', 'pendingPrescriptions', 'items', 'data'])
  const primaryAlerts = rows(currentData[2], ['alerts', 'items', 'data'])
  const liveDispensing = rows(data[5], ['items', 'dispensing', 'records', 'data'])
  const notificationsRaw = rows(currentData[7], ['notifications', 'items', 'records', 'data'])
  const allPrescriptionRows = rows(data[8], ['prescriptions', 'items', 'records', 'results', 'data'])
  const draftRows = rows(data[9], ['drafts', 'items', 'records', 'results', 'data'])

  const queue = buildActivePrescriptionQueue({
    pendingRows,
    prescriptionRows: allPrescriptionRows,
    draftRows,
    dispensingRows: liveDispensing,
  })
  const hasQueueData = [1, 8, 9].some(index => data[index] !== null)
  const rawAlertsPayload = currentData[2]
  const alerts = (() => {
    if (!rawAlertsPayload) return []
    const root = rawAlertsPayload?.data && !Array.isArray(rawAlertsPayload.data) ? rawAlertsPayload.data : rawAlertsPayload
    if (root && (Array.isArray(root.lowStock) || Array.isArray(root.LowStock) || Array.isArray(root.expiry) || Array.isArray(root.Expiry))) {
      return mapPharmacistInventoryAlertsResponse(rawAlertsPayload)
    }
    return primaryAlerts
  })()

  const notifications = notificationsRaw.map((n) => ({
    id: n.id ?? n.notificationId ?? n._id ?? n.Id ?? n.NotificationId,
    title: n.title ?? n.subject ?? n.Title ?? n.Subject ?? 'Notification from Admin',
    message: n.message ?? n.body ?? n.content ?? n.description ?? n.Message ?? n.Body ?? n.Content ?? '',
    status: String(n.status ?? n.Status ?? (n.isRead || n.IsRead ? 'read' : 'unread')).toLowerCase(),
    isRead: n.isRead === true || n.IsRead === true || String(n.status ?? n.Status).toLowerCase() === 'read',
    createdAt: n.createdAt ?? n.CreatedAt ?? n.createdDate ?? n.CreatedDate ?? n.sentAt ?? n.timestamp ?? '',
    sender: n.senderName ?? n.SenderName ?? n.sender?.name ?? n.sender ?? n.createdByName ?? n.CreatedByName ?? 'Pharmacy Admin',
  }))

  const unreadNotifCount = hasVerifiedSummary && data[7] !== null && !errors[7] ? notifications.filter(n => !n.isRead).length : 0
  const visibleNotifications = notifications.filter((n) => {
    if (notifFilter === 'Unread') return !n.isRead
    if (notifFilter === 'Read') return n.isRead
    return true
  })

  async function handleMarkNotificationRead(notifId) {
    try {
      await markPharmacistNotificationRead(notifId)
      setData((prev) => {
        const next = [...prev]
        if (next[7]) {
          const list = rows(next[7], ['notifications', 'items', 'records', 'data'])
          const updated = list.map((item) => {
            const itemId = item.id ?? item.notificationId ?? item._id
            return itemId === notifId ? { ...item, status: 'read', isRead: true } : item
          })
          next[7] = { ...next[7], notifications: updated, items: updated }
        }
        return next
      })
      showToast('Notification marked as read.')
      window.dispatchEvent(new CustomEvent('pms:notifications-updated', { detail: { role: 'pharmacist' } }))
    } catch (err) {
      showToast(err.message || 'Unable to mark notification read.', 'error')
    }
  }

  const statusOf = (row) => text(field(row, ['status', 'prescriptionStatus', 'dispensingStatus', 'draftStatus']), 'Pending')
  const urgent = (row) => isUrgentQueueRow(row)
  const visibleQueue = queue.filter((row) => (filter === 'All' || (filter === 'Urgent' ? urgent(row) : isInProgressQueueStatus(statusOf(row)))) && [row.displayId, row.prescriptionId, row.draftId, row.id, row.patientName, row.patient?.name, row.patientPhone].some((value) => String(value || '').toLowerCase().includes(search.toLowerCase())))

  const urgentCount = queue.filter((row) => urgent(row)).length
  const inProgressCount = queue.filter((row) => isInProgressQueueStatus(statusOf(row))).length
  const metricValues = dashboardMetrics(hasVerifiedSummary ? summary : {})
  const metrics = [
    ['prescription', 'Pending prescriptions', metricValues.pending],
    ['dispense', 'Dispense transactions today', metricValues.dispenseTransactions],
    ['bill', 'Total bills', metricValues.bills],
    ['returns', 'Returns today', metricValues.returns],
  ]
  const connectionStatus = loading || refreshing ? 'Checking server' : !hasVerifiedSummary ? 'Server unavailable' : errors.some(Boolean) ? 'Partial data' : 'Server connected'

  const pharmacistUser = (() => {
    try {
      return JSON.parse(sessionStorage.getItem('pharmacistUser') || localStorage.getItem('pharmacistUser') || '{}')
    } catch { return {} }
  })()
  const pharmacistName = pharmacistUser?.name || pharmacistUser?.fullName || (pharmacistUser?.email ? pharmacistUser.email.split('@')[0] : '') || 'Pharmacist'

  return <PharmacistLayout activeLabel="Dashboard" title="Pharmacist Dashboard" connectionStatus={connectionStatus}>
    <div className="pd-dashboard">
      {dashboardPrefs.showGreetingCard ? (
        <DashboardGreetingCard role="Pharmacist" name={pharmacistName} subtitle="Your daily dispensing and pharmacy overview" />
      ) : null}
      <header className="pd-heading">
        <span className={`pd-sync${errors.some(Boolean) ? ' is-warning' : ''}`}>{connectionStatus}</span>
        <div className="pd-heading-actions" style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '10px' }}>
          <small className="pd-last-refreshed">{updated ? `Last refreshed ${updated.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : 'Waiting for live data'}</small>
          <button type="button" onClick={() => reloadDashboard({ silent: true })} disabled={loading || refreshing}>
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </header>
      {errors[0] && <div className="pd-banner" role="alert">Dashboard summary: {errors[0]}</div>}
      <div className="pd-metrics">{metrics.map(([icon, label, value]) => <article className="pd-metric" key={label}><span className="pd-icon"><Icon name={icon} /></span><div><p>{label}</p><strong>{loading ? '…' : count(value)}</strong><small>{value === undefined ? (hasVerifiedSummary ? 'Not provided by the server' : 'Server data unavailable') : 'Latest verified server summary'}</small></div></article>)}</div>

      {dashboardPrefs.showQuickActions ? (
        <nav className="pd-action-cards" aria-label="Quick actions">{[['dispense', 'Dispense & Billing', 'dispensing'], ['stock', 'Check medicine stock', 'medicines'], ['bill', 'Manage bills', 'bills'], ['bell', 'Admin Notifications', 'notifications']].map(([icon, label, path]) => <Link key={path} to={`/pharmacist/${path}`}><Icon name={icon} />{label}{path === 'notifications' && unreadNotifCount > 0 ? <span className="sidebar-unread-badge" style={{ marginLeft: '6px' }}>{unreadNotifCount}</span> : null}</Link>)}</nav>
      ) : null}
      <div className="pd-main-row">
        <Panel title="Prescription Queue" icon="prescription" to="/pharmacist/dispensing">
          <div className="pd-queue-tools">
            <div className="pd-tabs">
              {['All', 'Urgent', 'In progress'].map((tab) => {
                const badgeCount = tab === 'All' ? (hasQueueData ? queue.length : null) : tab === 'Urgent' ? (urgentCount > 0 ? urgentCount : null) : (inProgressCount > 0 ? inProgressCount : null)
                return (
                  <button key={tab} type="button" aria-pressed={filter === tab} onClick={() => setFilter(tab)}>
                    {tab === 'All' ? 'All loaded' : tab}{badgeCount !== null ? ` (${badgeCount})` : ''}
                  </button>
                )
              })}
            </div>
            <input aria-label="Search prescription queue" placeholder="Search Rx ID or patient…" value={search} onChange={(event) => setSearch(event.target.value)} />
          </div>
          <div className="pd-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Rx ID</th>
                  <th>Patient</th>
                  <th>Priority</th>
                  <th>Received</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {visibleQueue.slice(0, 5).map((row, index) => {
                  const reviewUrl = row.prescriptionId
                    ? `/pharmacist/dispensing?rxId=${encodeURIComponent(row.prescriptionId)}`
                    : row.draftId
                      ? `/pharmacist/dispensing?draftId=${encodeURIComponent(row.draftId)}`
                      : '/pharmacist/dispensing'
                  const canDispense = Boolean(row.prescriptionId && !row.__isDraft && !isFinishedQueueStatus(statusOf(row)))
                  return (
                    <tr key={row.__queueKey || text(field(row, ['prescriptionId', 'id']), String(index))}>
                      <td>{text(row.displayId ?? field(row, ['prescriptionId', 'externalPrescriptionId', 'id']))}</td>
                      <td>{text(field(row, ['patientName', 'patient.name', 'patient.fullName']))}</td>
                      <td><span className={urgent(row) && dashboardPrefs.highlightUrgentAlerts ? 'pd-pill pd-urgent' : 'pd-pill'}>{text(field(row, ['priority', 'urgency']))}</span></td>
                      <td>{queueReceivedLabel(row.receivedAt)}</td>
                      <td><span className="pd-pill">{statusOf(row)}</span></td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <Link to={reviewUrl} style={{ whiteSpace: 'nowrap' }}>Review →</Link>
                          {canDispense && (
                            <button
                              type="button"
                              className="pd-dispense-action-btn"
                              onClick={() => handleOpenDispense(row)}
                              title="Dispense medicines and reduce stock"
                            >
                              Dispense
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {!visibleQueue.length && <Empty loading={loading} error={!hasQueueData ? (errors[1] || errors[8] || errors[9] || errors[5]) : ''} label={search || filter !== 'All' ? 'No matching prescriptions.' : 'No live prescriptions available.'} />}
          {hasQueueData && [1, 5, 8, 9].some(index => errors[index]) && <p className="pd-error" role="alert">Some queue sources are unavailable. Only records verified in this refresh are shown.</p>}
          <p className="pd-more">Active records loaded from the server. Queue checks for updates every 10 seconds while this page is visible. Counts cover loaded records.</p>
          {visibleQueue.length > 5 && <Link className="pd-more" to="/pharmacist/dispensing">View all {visibleQueue.length} matching prescriptions →</Link>}
        </Panel>

        <div className="pd-side-stack">
          <Panel
            title="Admin Notifications"
            icon="bell"
            to="/pharmacist/notifications"
            badge={unreadNotifCount > 0 ? `${unreadNotifCount} unread` : null}
          >
            <div className="pd-tabs" style={{ marginBottom: '10px' }}>
              {['All', 'Unread', 'Read'].map((tab) => (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={notifFilter === tab}
                  onClick={() => setNotifFilter(tab)}
                >
                  {tab}{tab === 'Unread' && unreadNotifCount > 0 ? ` (${unreadNotifCount})` : ''}
                </button>
              ))}
            </div>
            {visibleNotifications.slice(0, 4).map((notif) => {
              const isUnread = !notif.isRead
              return (
                <div key={notif.id} className="pd-notif-row">
                  <div className="pd-notif-icon">
                    <Icon name="bell" />
                    {isUnread && <span className="pd-notif-dot" />}
                  </div>
                  <div className="pd-notif-content">
                    <div className="pd-notif-title-row">
                      <strong>{notif.title}</strong>
                      <span className="pd-notif-time">{formatTime(notif.createdAt)}</span>
                    </div>
                    <p className="pd-notif-message">{notif.message}</p>
                    <div className="pd-notif-footer">
                      <small className="pd-notif-sender">From: {notif.sender}</small>
                      {isUnread && (
                        <button
                          type="button"
                          className="pd-notif-read-btn"
                          onClick={() => handleMarkNotificationRead(notif.id)}
                        >
                          Mark Read
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
            {!visibleNotifications.length && (
              <Empty
                loading={loading}
                error={errors[0] || errors[7]}
                label={notifFilter === 'Unread' ? 'No unread notifications.' : 'No notifications available.'}
              />
            )}
            {visibleNotifications.length > 4 && (
              <Link className="pd-more" to="/pharmacist/notifications">
                View all {visibleNotifications.length} notifications →
              </Link>
            )}
          </Panel>

          <Panel
            title="Needs Attention"
            icon="alert"
            to="/pharmacist/notifications?tab=stock"
            badge={dashboardPrefs.highlightUrgentAlerts && alerts.length > 0 ? `${alerts.length} alerts` : null}
          >
            {alerts.slice(0, 5).map((alert, index) => {
              const statusTarget = alert.category === 'stock'
                ? (alert.stockViewTarget === 'out' ? 'out of stock' : 'low stock')
                : alert.category === 'expiry'
                  ? (alert.expiryViewTarget === 'expired' ? 'expiry:expired' : alert.expiryViewTarget === 'expiring-today' ? 'expiry:expiring-today' : 'expiry:expiring-soon')
                  : 'all'
              const searchTarget = alert.searchTerm || alert.batchNumber || alert.medicineName || ''
              const params = new URLSearchParams()
              if (statusTarget && statusTarget !== 'all') params.set('status', statusTarget)
              if (searchTarget) params.set('search', searchTarget)
              const href = `/pharmacist/medicines${params.toString() ? `?${params.toString()}` : ''}`
              const details = [
                alert.batchNumber ? `Batch: ${alert.batchNumber}` : '',
                alert.availableQuantity != null && alert.availableQuantity !== '' ? `Stock: ${alert.availableQuantity}` : '',
                alert.expiryDate ? `Exp: ${alert.expiryDate}` : '',
                alert.daysRemaining != null && alert.daysRemaining !== '' ? (alert.daysRemaining < 0 ? `Expired ${Math.abs(alert.daysRemaining)}d ago` : alert.daysRemaining === 0 ? 'Expires today' : `${alert.daysRemaining}d left`) : '',
                [alert.pharmacyName, alert.branchName].filter(Boolean).join(' · '),
              ].filter(Boolean).join(' · ')
              return (
                <Link className="pd-alert-row" key={alert.id || index} to={href}>
                  <span className="pd-icon"><Icon name="alert" /></span>
                  <div>
                    <strong>{text(field(alert, ['title', 'type', 'medicineName']), 'Inventory alert')}</strong>
                    <small>{details || text(field(alert, ['message', 'description', 'details']), 'Review medicine inventory')}</small>
                  </div>
                  <span>→</span>
                </Link>
              )
            })}
            {!alerts.length && <Empty loading={loading} error={errors[0] || errors[2]} label="No inventory alerts reported." />}
          </Panel>
        </div>

      </div>

      {dispenseModalOpen && dispenseTargetRx && (
        <div className="pd-dispense-modal-overlay" onClick={() => setDispenseModalOpen(false)}>
          <div className="pd-dispense-modal" onClick={(e) => e.stopPropagation()}>
            <div className="pd-dispense-modal-header">
              <h3>Dispense Prescription #{field(dispenseTargetRx, ['prescriptionId', 'externalPrescriptionId', 'id'])}</h3>
              <button type="button" className="pd-dispense-modal-close" onClick={() => setDispenseModalOpen(false)}>✕</button>
            </div>
            <div className="pd-dispense-modal-body">
              <div style={{ marginBottom: '14px', fontSize: '13px', color: '#475569', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <div><strong>Patient:</strong> {text(field(dispenseTargetRx, ['patientName', 'patient.name', 'patient.fullName']))}</div>
                <div><strong>Status:</strong> <span className="pd-pill">{statusOf(dispenseTargetRx)}</span></div>
              </div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#334155', marginBottom: '8px' }}>
                Medicines to Dispense & Reduce Stock (POST /api/pharmacy/dispense):
              </label>
              {dispensingLoading ? (
                <p style={{ padding: '20px', textAlign: 'center', color: '#64748b', fontSize: '13px' }}>
                  Loading prescription medicines from server…
                </p>
              ) : dispenseItems.length > 0 ? (
                <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                    <thead>
                      <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left' }}>
                        <th style={{ padding: '8px 12px' }}>Item ID</th>
                        <th style={{ padding: '8px 12px' }}>Medicine</th>
                        <th style={{ padding: '8px 12px', width: '90px' }}>Quantity</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dispenseItems.map((item, idx) => (
                        <tr key={idx} style={{ borderBottom: idx < dispenseItems.length - 1 ? '1px solid #f1f5f9' : 'none' }}>
                          <td style={{ padding: '8px 12px' }}>#{item.prescriptionItemId}</td>
                          <td style={{ padding: '8px 12px', fontWeight: 500 }}>{item.medicineName}</td>
                          <td style={{ padding: '8px 12px' }}>
                            <input
                              type="number"
                              min="1"
                              value={item.quantity}
                              onChange={(e) => {
                                const val = Math.max(1, parseInt(e.target.value, 10) || 1)
                                setDispenseItems(prev => prev.map((p, i) => i === idx ? { ...p, quantity: val } : p))
                              }}
                              style={{ width: '60px', padding: '4px 6px', border: '1px solid #cbd5e1', borderRadius: '4px', fontSize: '12px' }}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p style={{ padding: '20px', textAlign: 'center', color: '#e11d48', fontSize: '13px' }}>
                  {dispenseError || 'No medicine items returned by the server.'}
                </p>
              )}
            </div>
            <div className="pd-dispense-modal-footer">
              <button
                type="button"
                onClick={() => setDispenseModalOpen(false)}
                style={{ background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '8px 14px', fontSize: '12px', fontWeight: 500, cursor: 'pointer' }}
                disabled={dispensingLoading}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDispense}
                style={{ background: '#10b981', color: '#fff', border: 'none', borderRadius: '6px', padding: '8px 16px', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}
                disabled={dispensingLoading || !dispenseItems.length || !!dispenseError || !hasVerifiedSummary}
              >
                {dispensingLoading ? 'Dispensing...' : 'Dispense & Reduce Stock'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  </PharmacistLayout>
}

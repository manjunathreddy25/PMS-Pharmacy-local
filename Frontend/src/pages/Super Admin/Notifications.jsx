import { useEffect, useRef, useState } from 'react'
import SuperAdminSidebar from './SuperAdminSidebar'
import SuperAdminTopbar from './SuperAdminTopbar'
import NotificationCenter from '../../components/NotificationCenter'
import { listSuperAdminSubscriptionRequests, getSuperAdminSubscriptionRequestDetails } from '../../config/api'
import { notificationBody, notificationList, notificationTimestamp, subscriptionPaymentDetails, subscriptionMoney } from '../../components/notificationModel'
import './Notifications.css'

const PAGE_SIZE = 20
const dateLabel = (value) => notificationTimestamp(value) ? new Date(notificationTimestamp(value)).toLocaleString('en-IN') : 'Not supplied by server'

export default function Notifications() {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [records, setRecords] = useState([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [details, setDetails] = useState(null)
  const [detailError, setDetailError] = useState('')
  const [detailLoading, setDetailLoading] = useState(false)
  const loadingRef = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    loadingRef.current = true
    async function load() {
      setLoading(true)
      setError('')
      try {
        const response = await listSuperAdminSubscriptionRequests({ page, pageSize: PAGE_SIZE }, { signal: controller.signal, cache: 'no-store', maxRetries: 0 })
        if (!active) return
        const incoming = notificationList(response).map(subscriptionPaymentDetails).filter((record) => record.id !== '')
        setRecords(incoming)
        const body = notificationBody(response)
        const total = body.total ?? body.Total ?? body.totalCount ?? body.TotalCount
        setHasMore(total != null ? page * PAGE_SIZE < Number(total) : incoming.length === PAGE_SIZE)
      } catch (failure) {
        if (active && !controller.signal.aborted) setError(failure.message || 'Could not load subscription payment records.')
      } finally {
        if (active) { loadingRef.current = false; setLoading(false) }
      }
    }
    load()
    return () => { active = false; controller.abort() }
  }, [page, revision])

  useEffect(() => {
    const sync = () => {
      if (document.visibilityState === 'hidden' || loadingRef.current) return
      setRevision((value) => value + 1)
    }
    const timer = window.setInterval(sync, 60000)
    window.addEventListener('focus', sync)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', sync) }
  }, [])

  useEffect(() => {
    if (!selectedId) return
    const record = records.find((row) => String(row.id) === selectedId)
    if (!record) return
    const controller = new AbortController()
    let active = true
    async function loadDetails() {
      setDetails(record)
      setDetailError('')
      setDetailLoading(true)
      try {
        const response = await getSuperAdminSubscriptionRequestDetails(selectedId, { signal: controller.signal, cache: 'no-store', maxRetries: 0 })
        if (!active) return
        const detail = subscriptionPaymentDetails(notificationBody(response))
        // The current detail endpoint omits the order reference exposed by list.
        const supplied = Object.fromEntries(Object.entries(detail).filter(([, value]) => value !== '' && value != null))
        setDetails({ ...record, ...supplied })
      } catch (failure) {
        if (active && !controller.signal.aborted) setDetailError(failure.message || 'Could not load current payment details. Showing the list record.')
      } finally {
        if (active) setDetailLoading(false)
      }
    }
    loadDetails()
    return () => { active = false; controller.abort() }
  }, [selectedId, records])

  return <div className={`super-admin-shell${sidebarOpen ? ' sidebar-open' : ''}`}>
    <SuperAdminSidebar activeLabel="Notifications" />
    <main className="super-admin-main">
      <SuperAdminTopbar onMenu={() => setSidebarOpen((value) => !value)} />
      <section className="subscription-payment-records" aria-labelledby="subscription-records-title">
        <header>
          <div>
            <h2 id="subscription-records-title">Subscription purchases &amp; payment records</h2>
            <p>Server records are shown here even when a purchase notification has not been delivered. These records do not add to the unread notification count.</p>
          </div>
          <button
            type="button"
            className="subscription-refresh-btn"
            disabled={loading}
            onClick={() => setRevision((value) => value + 1)}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={loading ? 'is-spinning' : undefined}>
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <polyline points="21 3 21 9 15 9" />
            </svg>
            <span>{loading ? 'Refreshing...' : 'Refresh purchases'}</span>
          </button>
        </header>
        {error && <p role="alert">{error}</p>}
        <div className="subscription-payment-table"><table><thead><tr><th>Pharmacy</th><th>Plan</th><th>Billing cycle</th><th>Quoted amount</th><th>Subscription status</th><th>Paid at</th><th>Details</th></tr></thead><tbody>
          {records.map((record) => <tr key={record.id}><td translate="no">{record.pharmacyName || 'Not supplied'}</td><td translate="no">{record.planName || 'Not supplied'}</td><td>{record.billingFrequency || 'Not supplied'}</td><td>{subscriptionMoney(record.quotedAmount, record.currency)}</td><td>{record.status || 'Unknown'}</td><td>{dateLabel(record.paidAt)}</td><td><button type="button" aria-expanded={selectedId === String(record.id)} onClick={() => setSelectedId((current) => current === String(record.id) ? '' : String(record.id))}>View payment details</button></td></tr>)}
        </tbody></table></div>
        {loading ? <p role="status">Loading subscription records...</p> : !error && !records.length ? <p>No subscription records were returned by the server.</p> : null}
        <nav aria-label="Subscription record pages"><button type="button" disabled={loading || page === 1} onClick={() => setPage((value) => value - 1)}>Previous</button><span>Page {page}</span><button type="button" disabled={loading || !hasMore} onClick={() => setPage((value) => value + 1)}>Next</button></nav>
        {selectedId && details && records.some((record) => String(record.id) === selectedId) && <section className="subscription-payment-details" aria-label="Subscription payment details" aria-busy={detailLoading}>
          <h3>Subscription #{details.id}: {details.planName || 'Plan not supplied'}</h3>
          {detailError && <p role="alert">{detailError}</p>}
          {detailLoading && <p role="status">Loading current payment details...</p>}
          <dl>{[
            ['Pharmacy', details.pharmacyName], ['Customer', details.fullName], ['Email', details.email],
            ['Subscription status', details.status], ['Payment status', details.paymentStatus],
            ['Quoted amount', subscriptionMoney(details.quotedAmount, details.currency)], ['Amount paid', subscriptionMoney(details.paidAmount, details.currency)],
            ['Gateway provider', details.provider], ['Environment', details.environment], ['Gateway order reference', details.orderId],
            ['Gateway payment reference', details.paymentId], ['Payment method', details.paymentMethod], ['Paid at', dateLabel(details.paidAt)],
          ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd translate="no">{value || 'Not supplied by server'}</dd></div>)}</dl>
          <p>Missing gateway details require backend support. A plan quote or pending record is not proof of a captured payment.</p>
        </section>}
      </section>
      <NotificationCenter role="superAdmin" />
    </main>
  </div>
}

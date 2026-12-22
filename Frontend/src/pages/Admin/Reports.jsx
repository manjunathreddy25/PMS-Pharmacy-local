import { reportRows, reportDateDefaults, validateReportDates, normalizeReportRow, ADMIN_REPORT_COLUMNS, csvReport } from '../reportData'
import { useCallback, useEffect, useRef, useState, useMemo } from 'react'
import { useToast } from '../../components/ToastProvider'
import AdminLayout from './AdminLayout'
import {
  getDailySalesReport,
  getPharmacyAlerts,
  getPharmacyAuditLogs,
  getPharmacyExpiryReport,
  getPharmacyPayments,
  getPharmacyPurchasesReport,
  getPharmacySalesReport,
  getPharmacyStockMovementReport,
  getPharmacyStockSummaryReport,
  getPharmacyTopSellingReport
} from '../../config/api'
import './Reports.css'

function formatHeaderName(key) {
  const MAP = {
    id: 'ID',
    userId: 'User ID',
    userName: 'User Name',
    role: 'Role',
    action: 'Action',
    ipAddress: 'IP Address',
    createdAt: 'Date & Time',
    timestamp: 'Date & Time',
    date: 'Date',
    orderDate: 'Order Date',
    medicineName: 'Medicine Name',
    medicineCode: 'Medicine Code',
    genericName: 'Generic Name',
    batchNo: 'Batch No.',
    batchNumber: 'Batch No.',
    quantity: 'Quantity',
    qty: 'Quantity',
    stock: 'Stock Qty',
    totalAmount: 'Total Amount',
    amount: 'Amount',
    total: 'Total',
    bills: 'Bills',
    gross: 'Medicine Subtotal',
    gst: 'GST (Consolidated)',
    discount: 'Discount',
    net: 'Grand Total',
    paymentMethod: 'Payment Mode',
    paymentMode: 'Payment Mode',
    status: 'Status',
    notes: 'Notes',
    expiryDate: 'Expiry Date',
    supplierName: 'Supplier Name',
    contactPerson: 'Contact Person',
    phone: 'Phone',
    email: 'Email'
  }
  if (MAP[key]) return MAP[key]
  return key.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase()).trim()
}

function formatCellValue(val, key) {
  if (val === null || val === undefined || val === '') return '-'
  if (typeof val === 'boolean') {
    return val ? 'Yes' : 'No'
  }
  if (typeof val === 'object') {
    if (val instanceof Date) return val.toLocaleString()
    return val.name || val.userName || val.label || '-'
  }
  const sKey = String(key || '').toLowerCase()
  if (sKey.includes('date') || sKey.includes('time')) {
    const str = String(val)
    if (str.includes('T') || !isNaN(Date.parse(str))) {
      const d = new Date(str)
      if (!isNaN(d.getTime())) return d.toLocaleString()
    }
  }
  if (sKey.includes('amount') || sKey.includes('price') || sKey === 'total' || sKey === 'grandtotal' || ['sales', 'totalsales', 'net', 'gross', 'gst', 'discount'].includes(sKey)) {
    if (!isNaN(Number(val)) && Number.isFinite(Number(val)) && !sKey.includes('id') && !sKey.includes('code') && !sKey.includes('qty') && !sKey.includes('quantity')) {
      return `₹${Number(val).toLocaleString('en-IN')}`
    }
  }
  return String(val)
}

export default function Reports() {
  const { showToast } = useToast()
  const [items, setItems] = useState([])
  const [searchId, setSearchId] = useState('')
  const [loading, setLoading] = useState(false)
  const [selectedReportTitle, setSelectedReportTitle] = useState('')

  const [from, setFrom] = useState(() => reportDateDefaults().from)
  const [to, setTo] = useState(() => reportDateDefaults().to)
  const [days, setDays] = useState(30)
  const [take, setTake] = useState(20)
  const [lastUpdated, setLastUpdated] = useState(null)
  const [reportError, setReportError] = useState('')
  const [exporting, setExporting] = useState(false)
  const requestRef = useRef(0)
  const inFlightRef = useRef(false)
  const activeReport = useRef({ title: 'Sales Report', fn: getPharmacySalesReport })

  const runReport = useCallback(async (reportName, reportFn, background = false) => {
    if (background && inFlightRef.current) return
    activeReport.current = { title: reportName, fn: reportFn }
    const requestId = ++requestRef.current
    inFlightRef.current = true
    setLoading(true)
    setSelectedReportTitle(reportName)
    setItems([])
    try {
      const snapshot = ['Stock Summary', 'Alerts & Notifications', 'Expiry Report'].includes(reportName)
      if (!snapshot) validateReportDates(from, to)
      const params = snapshot ? (reportName === 'Expiry Report' ? { days: Number(days) } : {})
        : reportName === 'Daily Sales' ? { range: '30d', timezone: 'Asia/Kolkata', date: to }
        : { from, to, ...(reportName === 'Top Selling Products' ? { take: Number(take) } : {}) }
      if (searchId.trim()) params.search = searchId.trim()
      const response = await reportFn(params)
      if (requestId !== requestRef.current) return
      setItems(reportRows(response).map(normalizeReportRow))
      setReportError('')
      setLastUpdated(new Date())
    } catch (error) {
      if (requestId !== requestRef.current) return
      setReportError(error.message || 'Report could not be loaded.')
    } finally {
      if (requestId === requestRef.current) { setLoading(false); inFlightRef.current = false }
    }
  }, [from, to, days, take, searchId])

  useEffect(() => {
    const timer = setTimeout(() => runReport(activeReport.current.title, activeReport.current.fn), 150)
    return () => { clearTimeout(timer); requestRef.current += 1; inFlightRef.current = false }
  }, [runReport])

  const reportCards = [
    {
      title: 'Sales Report',
      description: 'Comprehensive view of sales transactions and revenue trends.',
      bgTint: '#eff6ff',
      colorAccent: '#2563eb',
      icon: (
        <svg viewBox="0 0 24 24"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
      ),
      fn: getPharmacySalesReport
    },
    {
      title: 'Purchase Report',
      description: 'Track incoming pharmacy inventory purchases and invoice logs.',
      bgTint: '#faf5ff',
      colorAccent: '#9333ea',
      icon: (
        <svg viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>
      ),
      fn: getPharmacyPurchasesReport
    },
    {
      title: 'Daily Sales',
      description: 'Check daily breakdowns of pharmacy checkout register logs.',
      bgTint: '#fff7ed',
      colorAccent: '#ea580c',
      icon: (
        <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
      ),
      fn: getDailySalesReport
    },
    {
      title: 'Payments Report',
      description: 'Audit payment transaction history, cash, card, and digital logs.',
      bgTint: '#f0fdf4',
      colorAccent: '#16a34a',
      icon: (
        <svg viewBox="0 0 24 24"><rect x="1" y="4" width="22" height="16" rx="2" ry="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>
      ),
      fn: getPharmacyPayments
    },
    {
      title: 'Stock Summary',
      description: 'Get real-time quantity summaries of current medicine batches.',
      bgTint: '#f0fdfa',
      colorAccent: '#0d9488',
      icon: (
        <svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
      ),
      fn: getPharmacyStockSummaryReport
    },
    {
      title: 'Stock Movement',
      description: 'Monitor supply chain movement, transfers, and inventory audits.',
      bgTint: '#eef2ff',
      colorAccent: '#4f46e5',
      icon: (
        <svg viewBox="0 0 24 24"><polyline points="17 11 12 6 7 11"/><polyline points="17 18 12 13 7 18"/></svg>
      ),
      fn: getPharmacyStockMovementReport
    },
    {
      title: 'Expiry Report',
      description: 'Highlight near-expiry and already expired medicine stocks.',
      bgTint: '#fffbeb',
      colorAccent: '#d97706',
      icon: (
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
      ),
      fn: getPharmacyExpiryReport
    },
    {
      title: 'Top Selling Products',
      description: 'Identify top performing medicine brands by demand and sales.',
      bgTint: '#fdf2f8',
      colorAccent: '#db2777',
      icon: (
        <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="7"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/></svg>
      ),
      fn: getPharmacyTopSellingReport
    },
    {
      title: 'Audit Logs',
      description: 'Detailed security and system access logs for audit compliance.',
      bgTint: '#f8fafc',
      colorAccent: '#475569',
      icon: (
        <svg viewBox="0 0 24 24"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
      ),
      fn: getPharmacyAuditLogs
    },
    {
      title: 'Alerts & Notifications',
      description: 'Access triggered safety alerts, low-stock warnings, and updates.',
      bgTint: '#fff5f5',
      colorAccent: '#e03131',
      icon: (
        <svg viewBox="0 0 24 24"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
      ),
      fn: getPharmacyAlerts
    }
  ]

  const keys = useMemo(() => ADMIN_REPORT_COLUMNS[selectedReportTitle] || [], [selectedReportTitle])
  const filteredItems = useMemo(() => items.filter(item => !searchId.trim() || keys.some(key => String(item[key] ?? '').toLowerCase().includes(searchId.trim().toLowerCase()))), [items, searchId, keys])
  async function exportReport(type) {
    setExporting(true)
    try {
      const headers = keys.map(formatHeaderName)
      const rows = filteredItems.map(item => keys.map(key => item[key] ?? null))
      if (type === 'excel') {
        const XLSX = await import('xlsx')
        const workbook = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([headers, ...rows]), 'Report')
        XLSX.writeFile(workbook, selectedReportTitle.replaceAll(' ', '-') + '.xlsx')
      } else {
        const url = URL.createObjectURL(new Blob([csvReport(headers, rows)], { type: 'text/csv;charset=utf-8' }))
        const link = document.createElement('a')
        link.href = url
        link.download = selectedReportTitle.replaceAll(' ', '-') + '.csv'
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } catch (error) { showToast(error.message || 'Export failed.', 'error') }
    finally { setExporting(false) }
  }

  return (
    <AdminLayout headerAction={<button
              className="page-heading-refresh"
              type="button"
              onClick={() => {
                const active = reportCards.find(r => r.title === selectedReportTitle)
                if (active) {
                  runReport(active.title, active.fn)
                } else {
                  runReport('Sales Report', getPharmacySalesReport)
                }
              }}
            ><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M20 7v5h-5M20 12a8 8 0 1 0-2.34 5.66" /></svg>Refresh</button>} activeLabel="Reports" title="Pharmacy Reports Dashboard" subtitle="Admin / Reports">
      <div className="stock-scroll-area">
        <div className="reports-layout-container">

          {/* Report Cards Grid */}
          <div className="reports-cards-grid">
            {reportCards.map((report) => (
              <div
                key={report.title}
                className={`report-card ${selectedReportTitle === report.title ? 'is-active' : ''}`}
              >
                <div
                  className="report-card-icon"
                  style={{
                    background: report.bgTint,
                    color: report.colorAccent
                  }}
                >
                  {report.icon}
                </div>
                <div className="report-card-info">
                  <h3>{report.title}</h3>
                  <p>{report.description}</p>
                </div>
                <button
                  type="button"
                  className="report-card-action"
                  onClick={() => runReport(report.title, report.fn)}
                >
                  Open report &rarr;
                </button>
              </div>
            ))}
          </div>

          <div className="report-search-toolbar" style={{ flexWrap: 'wrap', gap: '12px' }}>
            <label>Start date <input type="date" value={from} onChange={e => setFrom(e.target.value)} disabled={['Stock Summary', 'Alerts & Notifications', 'Expiry Report', 'Daily Sales'].includes(selectedReportTitle)} /></label>
            <label>End date <input type="date" value={to} onChange={e => setTo(e.target.value)} disabled={['Stock Summary', 'Alerts & Notifications', 'Expiry Report'].includes(selectedReportTitle)} /></label>
            {selectedReportTitle === 'Expiry Report' && <label>Expiry horizon (days) <select value={days} onChange={e => setDays(e.target.value)}>{[7, 30, 60, 90, 180].map(n => <option key={n}>{n}</option>)}</select></label>}
            {selectedReportTitle === 'Top Selling Products' && <label>Top products <select value={take} onChange={e => setTake(e.target.value)}>{[10, 20, 50, 100].map(n => <option key={n}>{n}</option>)}</select></label>}
          </div>
          {selectedReportTitle === 'Daily Sales' && <p>Daily Sales shows 30 days ending on the selected end date (Asia/Kolkata).</p>}
          {['Stock Summary', 'Alerts & Notifications'].includes(selectedReportTitle) && <p>Current snapshot; date filters do not apply.</p>}
          <p role="status">{loading ? 'Loading server report...' : lastUpdated ? 'Updated ' + lastUpdated.toLocaleTimeString('en-IN') + '' : 'Waiting for server data'}</p>
          {reportError && <p role="alert">{reportError} <button type="button" onClick={() => runReport(activeReport.current.title, activeReport.current.fn)}>Retry report</button></p>}
          {/* Search Toolbar */}
          <div className="report-search-toolbar">
            <div className="report-search-input-wrap">
              <svg viewBox="0 0 24 24" aria-hidden="true" className="search-icon"><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg>
              <input
                value={searchId}
                onChange={(event) => setSearchId(event.target.value)}
                placeholder="Search displayed report fields?"
              />
            </div>
            <button 
              className="report-refresh-btn" 
              type="button" 
              onClick={() => {
                const active = reportCards.find(r => r.title === selectedReportTitle)
                if (active) {
                  runReport(active.title, active.fn)
                } else {
                  runReport('Sales Report', getPharmacySalesReport)
                }
              }}
            >
              Refresh
            </button>
          </div>

          {/* Results Details Display */}
          <section className="report-results-panel">
            <div className="report-results-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h2>{selectedReportTitle || 'Operational Records'}</h2>
                <p>Showing {filteredItems.length} of {items.length} returned records</p>
              </div>
              <div><button type="button" disabled={loading || exporting || !!reportError || !filteredItems.length} onClick={() => exportReport('csv')}>Export CSV</button> <button type="button" disabled={loading || exporting || !!reportError || !filteredItems.length} onClick={() => exportReport('excel')}>Export Excel</button></div>
            </div>

            {loading ? (
              <p style={{ padding: '24px 0', color: '#64748b' }}>Running report query, please wait...</p>
            ) : (
              <div 
                className="branch-table-wrap dashboard-table-scroll-box"
                style={{ maxHeight: '440px', overflowY: 'auto', overflowX: 'auto', scrollbarWidth: 'thin' }}
              >
                <table className="branch-table">
                  <thead style={{ position: 'sticky', top: 0, background: '#f8fafc', zIndex: 2 }}>
                    <tr>
                      <th style={{ width: '60px', position: 'sticky', top: 0, background: '#f8fafc', zIndex: 2 }}>S.No</th>
                      {keys.map((key) => (
                        <th key={key} style={{ position: 'sticky', top: 0, background: '#f8fafc', zIndex: 2 }}>
                          {formatHeaderName(key)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredItems.length ? filteredItems.map((item, index) => (
                      <tr key={item?._id || item?.id || index}>
                        <td>{index + 1}</td>
                        {keys.map((key) => {
                          const val = item?.[key]
                          const sKey = String(key).toLowerCase()
                          if (sKey === 'status') {
                            const sVal = String(val ?? 'Unknown')
                            const isGood = ['active', 'available', 'in stock', 'success', 'completed', 'paid', 'ready'].includes(sVal.toLowerCase())
                            return (
                              <td key={key}>
                                <span className={`branch-status ${isGood ? 'active' : 'expired'}`}>{sVal}</span>
                              </td>
                            )
                          }
                          if (sKey === 'role') {
                            return (
                              <td key={key}>
                                <span className="sup-cat-pill">{String(val || '-')}</span>
                              </td>
                            )
                          }
                          if (sKey === 'action') {
                            return (
                              <td key={key}>
                                <span className="branch-status active">{String(val || '-')}</span>
                              </td>
                            )
                          }
                          return (
                            <td key={key}>
                              {formatCellValue(val, key)}
                            </td>
                          )
                        })}
                      </tr>
                    )) : (
                      <tr>
                        <td colSpan={keys.length + 1} style={{ textAlign: 'center', padding: '36px 16px', color: '#64748b' }}>
                          {reportError ? 'Report unavailable. Use Retry report above.' : 'No records match this report and search.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </section>

        </div>
      </div>
    </AdminLayout>
  )
}

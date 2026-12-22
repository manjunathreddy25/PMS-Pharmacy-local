import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import PharmacistLayout from './PharmacistLayout'
import { getPharmacistReport } from '../../config/api'
import { csvReport, reportDateDefaults } from '../reportData'
import { PHARMACIST_REPORTS, pharmacistReportParams, pharmacistReportRows, pharmacistReportError } from './pharmacistReports'
import './Reports.css'

function label(key) { return key.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase()) }
function cell(value) {
  if (value == null || value === '') return '—'
  if (typeof value === 'object') return value.name || value.label || JSON.stringify(value)
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return String(value)
}

export default function Reports() {
  const [selected, setSelected] = useState('daily-sales')
  const [filters, setFilters] = useState(() => ({ ...reportDateDefaults(), days: 30, range: '30d' }))
  const [rows, setRows] = useState([])
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [stockPage, setStockPage] = useState(1)
  const [serverTotal, setServerTotal] = useState(null)
  const [refresh, setRefresh] = useState(0)
  const [updatedAt, setUpdatedAt] = useState(null)
  const report = PHARMACIST_REPORTS.find(item => item.id === selected)

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    async function load() {
      setLoading(true); setError(null); setRows([]); setUpdatedAt(null); setPage(1); setServerTotal(null)
      try {
        const params = pharmacistReportParams(report, filters)
        if (report.id === 'stock-summary') Object.assign(params, { page: stockPage, pageSize: 20 })
        const result = await getPharmacistReport(report.id, params, { signal: controller.signal })
        const items = pharmacistReportRows(result)
        if (active) {
          setRows(items); setUpdatedAt(new Date())
          const root = result?.data ?? result
          const total = root?.total ?? root?.Total
          if (report.id === 'stock-summary' && total != null && Number.isFinite(Number(total))) setServerTotal(Number(total))
        }
      } catch (failure) {
        if (active && !controller.signal.aborted) setError({ status: failure.status, message: pharmacistReportError(failure) })
      } finally { if (active) setLoading(false) }
    }
    const timer = setTimeout(load, 200)
    return () => { active = false; clearTimeout(timer); controller.abort() }
  }, [report, filters, refresh, stockPage])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? rows.filter(row => Object.values(row).some(value => cell(value).toLowerCase().includes(q))) : rows
  }, [rows, query])
  const serverPaging = report.id === 'stock-summary' && serverTotal != null
  const pages = Math.max(1, Math.ceil((serverPaging ? serverTotal : filtered.length) / 20))
  const visiblePage = serverPaging ? stockPage : Math.min(page, pages)
  const offset = serverPaging ? 0 : (visiblePage - 1) * 20
  function changePage(value) { if (serverPaging) setStockPage(value); else setPage(value) }

  function exportCsv() {
    const contents = csvReport(report.columns.map(label), filtered.map(row => report.columns.map(key => row[key])))
    const url = URL.createObjectURL(new Blob([contents], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a'); a.href = url; a.download = `pharmacist-${report.id}.csv`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <PharmacistLayout activeLabel="Reports" title="Reports and Audit" subtitle="Reports for your assigned branch" headerAction={<button className="pharmacist-report-refresh" type="button" disabled={loading} onClick={() => setRefresh(v => v + 1)}>{loading ? 'Loading…' : 'Refresh Data'}</button>}>
    <section className="pharmacist-reports">
      <nav className="pharmacist-report-tabs" aria-label="Report type">{PHARMACIST_REPORTS.map(item => <button type="button" key={item.id} aria-pressed={selected === item.id} onClick={() => { setSelected(item.id); setQuery(''); setStockPage(1) }}>{item.label}</button>)}</nav>
      <div className="pharmacist-report-filters">
        {!report.snapshot && !report.daily ? <label>From<input type="date" value={filters.from} onChange={e => setFilters(v => ({ ...v, from: e.target.value }))} /></label> : null}
        {!report.snapshot ? <label>{report.daily ? 'End date' : 'To'}<input type="date" value={filters.to} onChange={e => setFilters(v => ({ ...v, to: e.target.value }))} /></label> : null}
        {report.daily ? <label>Period<select value={filters.range} onChange={e => setFilters(v => ({ ...v, range: e.target.value }))}><option value="today">One day</option><option value="7d">7 days</option><option value="30d">30 days</option></select></label> : null}
        {report.id === 'expiry' ? <label>Expires within<select value={filters.days} onChange={e => setFilters(v => ({ ...v, days: Number(e.target.value) }))}>{[30, 60, 90].map(days => <option key={days} value={days}>{days} days</option>)}</select></label> : null}
        <label>Search loaded records<input type="search" value={query} onChange={e => { setQuery(e.target.value); setPage(1) }} placeholder="Medicine, ID, status…" /></label>
        <button type="button" disabled={loading || Boolean(error) || !filtered.length} onClick={exportCsv}>Export loaded CSV</button>
      </div>
      <h2>{report.label}</h2>
      {loading ? <p role="status">Loading {report.label.toLowerCase()}…</p> : error ? <div role="alert" className="pharmacist-report-error"><p>{error.message}</p>{error.status === 401 ? <Link to="/login">Sign in</Link> : <button type="button" onClick={() => setRefresh(v => v + 1)}>Retry report</button>}</div> : <>
        <p>{filtered.length} loaded records{serverPaging ? ` (${serverTotal} total across all pages)` : ''}{updatedAt ? ` · Updated ${updatedAt.toLocaleTimeString('en-IN')}` : ''}. Dates use India time (Asia/Kolkata).</p>
        <div className="pharmacist-report-table"><table><thead><tr>{report.columns.map(key => <th key={key}>{label(key)}</th>)}</tr></thead><tbody>{filtered.slice(offset, offset + 20).map((row, index) => <tr key={index}>{report.columns.map(key => <td key={key}>{cell(row[key])}</td>)}</tr>)}{!filtered.length ? <tr><td colSpan={report.columns.length}>No records found for these filters.</td></tr> : null}</tbody></table></div>
        <div className="pharmacist-report-pagination"><button disabled={visiblePage <= 1} onClick={() => changePage(visiblePage - 1)}>Previous</button><span>Page {visiblePage} of {pages}</span><button disabled={visiblePage >= pages} onClick={() => changePage(visiblePage + 1)}>Next</button></div>
      </>}
    </section>
  </PharmacistLayout>
}

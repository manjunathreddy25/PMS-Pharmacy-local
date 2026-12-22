import { ADMIN_REPORT_COLUMNS, reportRows, normalizeReportRow, validateReportDates } from '../reportData.js'

export const PHARMACIST_REPORTS = [
  { id: 'daily-sales', label: 'Daily Sales', columns: ADMIN_REPORT_COLUMNS['Daily Sales'], daily: true },
  { id: 'stock-summary', label: 'Stock Summary', columns: ADMIN_REPORT_COLUMNS['Stock Summary'], snapshot: true },
  { id: 'payments', label: 'Payments', columns: ADMIN_REPORT_COLUMNS['Payments Report'] },
  { id: 'expiry', label: 'Expiry', columns: ADMIN_REPORT_COLUMNS['Expiry Report'], snapshot: true },
  { id: 'purchases', label: 'Purchases', columns: ADMIN_REPORT_COLUMNS['Purchase Report'] },
  { id: 'stock-movement', label: 'Stock Movement', columns: ADMIN_REPORT_COLUMNS['Stock Movement'] },
  { id: 'top-selling', label: 'Top Selling', columns: ADMIN_REPORT_COLUMNS['Top Selling Products'] },
  { id: 'audit-logs', label: 'Audit Logs', columns: ADMIN_REPORT_COLUMNS['Audit Logs'] },
]
export function pharmacistReportParams(report, filters) {
  if (report.id === 'stock-summary') return {}
  if (report.id === 'expiry') return { days: Number(filters.days) }
  if (report.daily) return { range: filters.range, date: filters.to, timezone: 'Asia/Kolkata' }
  validateReportDates(filters.from, filters.to)
  return { from: filters.from, to: filters.to, ...(report.id === 'top-selling' ? { take: 20 } : {}) }
}
export function pharmacistReportRows(response) { return reportRows(response).map(normalizeReportRow) }
export function pharmacistReportError(error) {
  const status = Number(error?.status ?? error?.statusCode)
  if (status === 401) return 'Your pharmacist session has expired. Sign in again to load reports.'
  if (status === 403) return 'This report is not permitted for your pharmacist account. Ask your administrator to enable Reports access and confirm the server supports this report for pharmacists.'
  if (status === 404 || status === 405) return 'This report endpoint is not available on the server. Share the pharmacist reports backend implementation plan with your backend developer.'
  return error?.message || 'Unable to load this report. Please retry.'
}

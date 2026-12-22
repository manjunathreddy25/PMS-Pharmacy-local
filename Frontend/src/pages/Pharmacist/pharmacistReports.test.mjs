import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getPharmacistReport } from '../../config/api.js'
import { PHARMACIST_REPORTS, pharmacistReportParams, pharmacistReportRows, pharmacistReportError } from './pharmacistReports.js'

test('report parameters distinguish snapshot, daily period and dated reports', () => {
  const filters = { from: '2026-12-01', to: '2026-12-18', days: 60, range: '7d' }
  const params = id => pharmacistReportParams(PHARMACIST_REPORTS.find(r => r.id === id), filters)
  assert.deepEqual(params('stock-summary'), {})
  assert.deepEqual(params('expiry'), { days: 60 })
  assert.deepEqual(params('daily-sales'), { range: '7d', date: '2026-12-18', timezone: 'Asia/Kolkata' })
  assert.deepEqual(params('top-selling'), { from: filters.from, to: filters.to, take: 20 })
  assert.throws(() => pharmacistReportParams(PHARMACIST_REPORTS.find(r => r.id === 'payments'), { from: '2026-12-20', to: filters.to }), /Start date/)
})
test('rows preserve actual fields and empty results; failures never become empty success', () => {
  assert.deepEqual(pharmacistReportRows({ Items: [{ MedicineId: 4, CurrentStock: 0 }] }), [{ medicineId: 4, currentStock: 0 }])
  assert.deepEqual(pharmacistReportRows({ dailySales: [] }), [])
  assert.throws(() => pharmacistReportRows({ success: false, message: 'Denied' }), /Denied/)
  assert.match(pharmacistReportError({ status: 403 }), /not permitted/)
  assert.match(pharmacistReportError({ status: 401 }), /session has expired/)
})
test('pharmacist report requests use pharmacist credentials even when an Admin is also signed in', async () => {
  const saved = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, sessionStorage: globalThis.sessionStorage }
  globalThis.sessionStorage = globalThis.localStorage = { getItem: key => ({ pharmacistToken: 'pharmacist-test', pharmacyAdminToken: 'admin-test' })[key] || null }
  const calls = []
  globalThis.fetch = async (url, options) => { calls.push({ url, options }); return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ items: [] }) } }
  try {
    await getPharmacistReport('audit-logs', { from: '2026-12-01' })
    await getPharmacistReport('stock-summary', { page: 2, pageSize: 20 })
    for (const call of calls) { assert.equal(call.options.headers.Authorization, 'Bearer pharmacist-test'); assert.equal(call.options.cache, 'no-store') }
    assert.match(calls[0].url, /pharmacy\/audit-logs\?from=/)
    assert.match(calls[1].url, /pharmacist\/inventory\?page=2/)
  } finally { Object.assign(globalThis, saved) }
})

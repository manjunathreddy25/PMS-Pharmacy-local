export const EMPTY_DASHBOARD_DATA = () => Array(10).fill(null)

const collectionKeys = {
  1: ['prescriptions', 'pendingPrescriptions'],
  2: ['alerts'],
  5: ['dispensing'],
  7: ['notifications'],
  8: ['prescriptions'],
  9: ['drafts'],
}

export function readDashboardResponse(index, response) {
  if (!response || typeof response !== 'object') throw new Error('Server returned an invalid dashboard response.')
  if (response.success === false || response.Success === false) throw new Error(response.message || response.Message || 'Dashboard request failed.')
  const body = response.data?.dashboard ?? response.data ?? response.Data?.Dashboard ?? response.Data ?? response.dashboard ?? response
  if (body.success === false || body.Success === false) throw new Error(body.message || body.Message || 'Dashboard request failed.')
  if (index === 0) {
    const summary = body.summary ?? body.Summary ?? body.stats ?? body.counts
    if (!summary || typeof summary !== 'object' || Array.isArray(summary)) throw new Error(body.message || body.Message || 'Dashboard summary is unavailable from the server.')
    if (Object.values(dashboardMetrics(summary)).every(value => value === undefined)) throw new Error('Dashboard summary has no valid server counts.')
    return { ...body, summary }
  }
  if (index === 2) {
    if (Array.isArray(body)) return body
    if (Array.isArray(body.lowStock) || Array.isArray(body.LowStock) || Array.isArray(body.expiry) || Array.isArray(body.Expiry)) {
      return body
    }
  }
  const keys = [...(collectionKeys[index] || []), 'items', 'results', 'records', 'data']
  if (!Array.isArray(body) && !keys.some(key => Array.isArray(body[key]) || Array.isArray(body[key.charAt(0).toUpperCase() + key.slice(1)]))) {
    throw new Error('Server returned an invalid dashboard list response.')
  }
  return body
}

export function verifiedDispenseItems(items) {
  if (!Array.isArray(items) || !items.length) throw new Error('No medicine items were returned by the server.')
  return items.map(item => {
    const prescriptionItemId = Number(item.prescriptionItemId ?? item.id)
    const quantity = Number(item.quantity ?? item.qty)
    const medicineName = item.medicineName ?? item.name ?? item.medicine?.name
    if (!Number.isSafeInteger(prescriptionItemId) || prescriptionItemId <= 0 || !Number.isFinite(quantity) || quantity <= 0 || typeof medicineName !== 'string' || !medicineName.trim()) {
      throw new Error('Prescription contains missing or invalid medicine details. Reload it from the server before dispensing.')
    }
    return { prescriptionItemId, medicineName, quantity }
  })
}

export function dashboardMetrics(summary = {}) {
  const value = names => {
    for (const name of names) {
      const raw = summary[name] ?? summary[name.charAt(0).toUpperCase() + name.slice(1)]
      if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) return raw
    }
    return undefined
  }
  return {
    pending: value(['pendingPrescriptions', 'pendingCount', 'pendingPrescriptionsCount']),
    dispenseTransactions: value(['todayDispenseTransactions']),
    bills: value(['totalBills', 'billsCount']),
    returns: value(['todayReturns', 'returnsToday', 'todayReturnsCount']),
  }
}

// A failed or invalid request removes the previous value instead of preserving it.
export function dashboardSourceResult(data, index, response, error) {
  const next = [...data]
  next[index] = error ? null : readDashboardResponse(index, response)
  return next
}

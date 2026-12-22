export const DEFAULT_EXPIRY_WARNING_DAYS = 30

export function parseDateOnly(rawValue) {
  if (rawValue === undefined || rawValue === null || rawValue === '') return null
  if (rawValue instanceof Date) {
    if (Number.isNaN(rawValue.getTime())) return null
    return new Date(rawValue.getFullYear(), rawValue.getMonth(), rawValue.getDate())
  }
  const text = String(rawValue).trim()
  if (!text || text === '-') return null
  const isoMatch = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  if (isoMatch) {
    const year = Number(isoMatch[1])
    const month = Number(isoMatch[2]) - 1
    const day = Number(isoMatch[3])
    if (year < 1900) return null
    const parsed = new Date(year, month, day)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  const parsed = new Date(text)
  if (Number.isNaN(parsed.getTime()) || parsed.getFullYear() < 1900) return null
  return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate())
}

export function expiryDateIso(itemOrDate) {
  if (typeof itemOrDate === 'string' || itemOrDate instanceof Date) {
    const parsed = parseDateOnly(itemOrDate)
    if (!parsed) return ''
    const y = parsed.getFullYear()
    const m = String(parsed.getMonth() + 1).padStart(2, '0')
    const d = String(parsed.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  const raw =
    itemOrDate?.expiryDate ??
    itemOrDate?.ExpiryDate ??
    itemOrDate?.expiresAt ??
    itemOrDate?.ExpiresAt ??
    itemOrDate?.expiry ??
    itemOrDate?.Expiry ??
    itemOrDate?.batch?.expiryDate ??
    ''
  return expiryDateIso(raw)
}

export function computeDaysRemaining(rawDate, explicitDaysLeft = null, now = new Date()) {
  const exp = parseDateOnly(rawDate)
  if (exp) {
    const today = parseDateOnly(now)
    if (today) return Math.round((exp.getTime() - today.getTime()) / 86400000)
  }
  if (
    explicitDaysLeft !== undefined &&
    explicitDaysLeft !== null &&
    explicitDaysLeft !== '' &&
    Number.isFinite(Number(explicitDaysLeft))
  ) {
    return Math.trunc(Number(explicitDaysLeft))
  }
  return null
}

export function formatDaysRemainingLabel(daysLeft) {
  if (daysLeft === null || daysLeft === undefined || !Number.isFinite(Number(daysLeft))) return '—'
  const n = Math.trunc(Number(daysLeft))
  if (n < 0) return `Expired ${Math.abs(n)} day(s) ago`
  if (n === 0) return 'Expires today'
  return `${n} day(s) remaining`
}

/**
 * Classifies a single medicine or batch expiry into:
 * - expired (red)
 * - expiring-today (orange-red)
 * - expiring-soon (orange)
 * - valid (green)
 * - missing (grey)
 */
export function classifyExpiry(itemOrDate, options = {}) {
  const { warningDays = DEFAULT_EXPIRY_WARNING_DAYS, now = new Date() } = options
  const horizon = Number.isFinite(Number(warningDays)) && Number(warningDays) > 0
    ? Number(warningDays)
    : DEFAULT_EXPIRY_WARNING_DAYS

  const iso = expiryDateIso(itemOrDate)
  const explicitDays =
    typeof itemOrDate === 'object' && itemOrDate !== null
      ? (itemOrDate.daysLeft ?? itemOrDate.DaysLeft ?? itemOrDate.daysRemaining ?? itemOrDate.DaysRemaining ?? itemOrDate.daysToExpiry ?? itemOrDate.DaysToExpiry)
      : null
  const daysLeft = iso ? computeDaysRemaining(iso, explicitDays, now) : (explicitDays != null && explicitDays !== '' && Number.isFinite(Number(explicitDays)) ? Math.trunc(Number(explicitDays)) : null)

  if (!iso && daysLeft === null) {
    return {
      code: 'missing',
      label: 'Expiry Date Missing',
      tone: 'grey',
      daysLeft: null,
      expiryDate: '',
      isExpired: false,
      isExpiringToday: false,
      isExpiringSoon: false,
      isValid: false,
      isMissing: true,
    }
  }

  if (daysLeft !== null && daysLeft < 0) {
    return {
      code: 'expired',
      label: 'Expired',
      tone: 'red',
      daysLeft,
      expiryDate: iso,
      isExpired: true,
      isExpiringToday: false,
      isExpiringSoon: false,
      isValid: false,
      isMissing: false,
    }
  }

  if (daysLeft === 0) {
    return {
      code: 'expiring-today',
      label: 'Expiring Today',
      tone: 'orange-red',
      daysLeft: 0,
      expiryDate: iso,
      isExpired: false,
      isExpiringToday: true,
      isExpiringSoon: true,
      isValid: false,
      isMissing: false,
    }
  }

  if (daysLeft !== null && daysLeft <= horizon) {
    return {
      code: 'expiring-soon',
      label: 'Expiring Soon',
      tone: 'orange',
      daysLeft,
      expiryDate: iso,
      isExpired: false,
      isExpiringToday: false,
      isExpiringSoon: true,
      isValid: false,
      isMissing: false,
    }
  }

  return {
    code: 'valid',
    label: 'Valid',
    tone: 'green',
    daysLeft,
    expiryDate: iso,
    isExpired: false,
    isExpiringToday: false,
    isExpiringSoon: false,
    isValid: true,
    isMissing: false,
  }
}

/**
 * Evaluates batch-level expiry independently per batch so valid batches of the same
 * medicine are never marked expired just because another batch expired.
 */
export function summarizeBatchExpiry(medicine = {}, options = {}) {
  const batches = Array.isArray(medicine?.batches || medicine?.Batches)
    ? (medicine.batches || medicine.Batches)
    : []

  if (batches.length === 0) {
    const single = classifyExpiry(medicine, options)
    return {
      primary: single,
      batchCount: single.isMissing ? 0 : 1,
      counts: {
        expired: single.isExpired ? 1 : 0,
        expiringToday: single.isExpiringToday ? 1 : 0,
        expiringSoon: single.code === 'expiring-soon' ? 1 : 0,
        valid: single.isValid ? 1 : 0,
        missing: single.isMissing ? 1 : 0,
      },
      batchStatuses: [],
    }
  }

  const batchStatuses = batches.map((batch) => {
    const qty = Number(
      batch?.availablePieces ??
      batch?.AvailablePieces ??
      batch?.remainingQuantity ??
      batch?.RemainingQuantity ??
      batch?.quantity ??
      batch?.Quantity ??
      0
    )
    const status = classifyExpiry(batch, options)
    return {
      batchId: batch?.batchId ?? batch?.BatchId ?? batch?.id ?? batch?.Id ?? null,
      batchNumber: batch?.batchNumber ?? batch?.BatchNumber ?? batch?.batchNo ?? '',
      expiryDate: status.expiryDate,
      quantity: Number.isFinite(qty) ? qty : 0,
      isQuarantined: Boolean(batch?.isQuarantined ?? batch?.IsQuarantined),
      ...status,
    }
  })

  const activeBatches = batchStatuses.filter((b) => b.quantity > 0)
  const pool = activeBatches.length > 0 ? activeBatches : batchStatuses

  const counts = {
    expired: pool.filter((b) => b.isExpired).length,
    expiringToday: pool.filter((b) => b.isExpiringToday).length,
    expiringSoon: pool.filter((b) => b.code === 'expiring-soon').length,
    valid: pool.filter((b) => b.isValid).length,
    missing: pool.filter((b) => b.isMissing).length,
  }

  const rank = { expired: 0, 'expiring-today': 1, 'expiring-soon': 2, valid: 3, missing: 4 }
  const sortedPool = [...pool].sort((a, b) => {
    const rDiff = (rank[a.code] ?? 9) - (rank[b.code] ?? 9)
    if (rDiff !== 0) return rDiff
    if (a.daysLeft != null && b.daysLeft != null) return a.daysLeft - b.daysLeft
    return 0
  })

  return {
    primary: sortedPool[0] || classifyExpiry(medicine, options),
    batchCount: batches.length,
    counts,
    batchStatuses,
  }
}

export function recommendedExpiryAction(alert = {}) {
  const daysLeft = alert.daysRemaining ?? alert.daysLeft ?? null
  const isQuarantined = Boolean(alert.isQuarantined ?? alert.IsQuarantined)
  const qty = Number(alert.availableQuantity ?? alert.remainingQuantity ?? alert.quantity ?? 0)
  if (qty <= 0) return 'Depleted — Archive / Audit Batch'
  if (daysLeft !== null && daysLeft < 0) {
    return isQuarantined ? 'Quarantined — Schedule Disposal' : 'Quarantine & Dispose Expired Stock'
  }
  if (daysLeft === 0) return 'Urgent: Halt Sales / Return or Quarantine Today'
  if (daysLeft !== null && daysLeft <= 7) return 'Prioritize FEFO Dispensing or Supplier Return'
  if (daysLeft !== null && daysLeft <= 30) return 'Monitor Closely / FEFO Priority'
  return 'Normal FEFO Rotation'
}

export function normalizeExpiryNotificationType(rawType = '', daysRemaining = null) {
  const t = String(rawType || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_')
  if (t === 'MEDICINE_EXPIRED' || t === 'EXPIREDSTOCK' || t === 'EXPIRED_STOCK' || t === 'EXPIRED') {
    return 'MEDICINE_EXPIRED'
  }
  if (t === 'MEDICINE_EXPIRING_TODAY' || t === 'EXPIRING_TODAY') {
    return 'MEDICINE_EXPIRING_TODAY'
  }
  if (t === 'MEDICINE_EXPIRING_SOON' || t === 'NEAREXPIRY' || t === 'NEAR_EXPIRY' || t === 'EXPIRING_SOON') {
    if (daysRemaining !== null && daysRemaining !== undefined && Number(daysRemaining) < 0) return 'MEDICINE_EXPIRED'
    if (daysRemaining !== null && daysRemaining !== undefined && Number(daysRemaining) === 0) return 'MEDICINE_EXPIRING_TODAY'
    return 'MEDICINE_EXPIRING_SOON'
  }
  if (daysRemaining !== null && daysRemaining !== undefined && Number.isFinite(Number(daysRemaining))) {
    const d = Number(daysRemaining)
    if (d < 0) return 'MEDICINE_EXPIRED'
    if (d === 0) return 'MEDICINE_EXPIRING_TODAY'
    return 'MEDICINE_EXPIRING_SOON'
  }
  return ''
}

export function checkBatchEligibility(item = {}, options = {}) {
  const { allowExpiringToday = true, now = new Date() } = options
  if (!item || typeof item !== 'object') {
    return { eligible: true, reason: '' }
  }
  if (item.isQuarantined ?? item.IsQuarantined) {
    return { eligible: false, reason: `Batch ${item.batchNumber || item.batchNo || ''} is quarantined and cannot be selected.`.trim() }
  }
  if (item.isRecalled ?? item.IsRecalled) {
    return { eligible: false, reason: `Medicine/batch ${item.batchNumber || item.name || ''} is recalled and cannot be used.`.trim() }
  }

  const rawBackendStatus = String(item.expiryStatus ?? item.ExpiryStatus ?? '').trim().toLowerCase()
  const classified = classifyExpiry(item, { now })
  const medLabel = item.name || item.medicineName || 'Medicine'
  const batchLabel = item.batchNumber || item.batchNo || ''
  const batchText = batchLabel ? ` (Batch ${batchLabel})` : ''

  if (classified.isExpired || rawBackendStatus === 'expired') {
    return {
      eligible: false,
      code: 'expired',
      reason: `${medLabel}${batchText} is expired${classified.expiryDate ? ` (${classified.expiryDate})` : ''} and cannot be selected. Choose a valid batch if available.`,
    }
  }

  if (!allowExpiringToday && classified.isExpiringToday) {
    return {
      eligible: false,
      code: 'expiring-today',
      reason: `${medLabel}${batchText} expires today (${classified.expiryDate}) and cannot be transferred as saleable stock.`,
    }
  }

  return {
    eligible: true,
    code: classified.code,
    reason: classified.isExpiringToday
      ? `${medLabel}${batchText} expires today (${classified.expiryDate}). Dispense only if clinically valid today.`
      : '',
  }
}

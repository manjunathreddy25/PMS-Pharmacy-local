const readField = (object, keys) => {
  if (!object || typeof object !== 'object') return undefined
  for (const key of keys) {
    const val = key.split('.').reduce((acc, part) => acc?.[part], object)
    if (val !== undefined && val !== null && val !== '') return val
  }
  return undefined
}

export const isFinishedQueueStatus = (status) =>
  /^(dispensed|fully[\s_-]?dispensed|completed|cancelled|canceled|rejected|closed|billed|paid|expired)$/i.test(String(status || '').trim())

export const isInProgressQueueStatus = (status) =>
  /progress|processing|partial|draft/i.test(String(status || '').trim())

export const isUrgentQueueRow = (row) =>
  [true, 1, 'true'].includes(row?.isUrgent) || [true, 1, 'true'].includes(row?.urgent) ||
  /urgent|high|critical|stat/i.test(String(readField(row, ['priority', 'Priority', 'urgency', 'Urgency']) || ''))

function toTimestampMs(value) {
  if (!value) return 0
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 0 : date.getTime()
}

function normalizeSourceItem(rawItem, { isDraft = false, isDispensing = false, fallbackStatus = 'Pending' } = {}) {
  if (!rawItem || typeof rawItem !== 'object') return null
  const item = rawItem.draft && typeof rawItem.draft === 'object'
    ? { ...rawItem, ...rawItem.draft }
    : rawItem

  const rxId = readField(item, [
    'prescriptionId',
    'PrescriptionId',
    'externalPrescriptionId',
    'ExternalPrescriptionId',
  ])
  const draftId = readField(item, ['draftId', 'DraftId']) ?? (isDraft ? readField(item, ['id', 'Id', '_id']) : undefined)
  const genericId = readField(item, ['id', 'Id', '_id'])
  const effectiveRxId = rxId ?? (!isDraft ? genericId : undefined)

  if (!effectiveRxId && !draftId) return null

  const key = effectiveRxId ? `rx:${String(effectiveRxId)}` : `draft:${String(draftId)}`
  const rawStatus = readField(item, [
    'status',
    'Status',
    'prescriptionStatus',
    'PrescriptionStatus',
    'dispensingStatus',
    'DispensingStatus',
    'draftStatus',
    'DraftStatus',
  ])

  let status = rawStatus ? String(rawStatus).trim() : fallbackStatus
  if (isDraft && (!rawStatus || /^(draft|saved|open|new)$/i.test(String(rawStatus).trim()))) {
    status = 'In Progress'
  } else if (isDispensing && (!rawStatus || /^(pending)$/i.test(String(rawStatus).trim()))) {
    status = 'Dispensed'
  }

  const patientName = readField(item, [
    'patientName',
    'PatientName',
    'patient.name',
    'patient.fullName',
    'customerName',
    'CustomerName',
  ])
  const patientPhone = readField(item, [
    'patientPhone',
    'PatientPhone',
    'phoneNumber',
    'phone',
    'patient.patientPhone',
    'patient.phone',
  ])
  const priority = readField(item, ['priority', 'Priority', 'urgency', 'Urgency']) || ([true, 1, 'true'].includes(item.isUrgent) ? 'Urgent' : undefined)
  const createdAt = readField(item, [
    'createdAt',
    'CreatedAt',
    'prescriptionDate',
    'PrescriptionDate',
    'dispensedAt',
    'DispensedAt',
    'updatedAt',
    'UpdatedAt',
    'date',
    'Date',
  ])
  const updatedAt = readField(item, [
    'updatedAt',
    'UpdatedAt',
    'dispensedAt',
    'DispensedAt',
    'createdAt',
    'CreatedAt',
    'prescriptionDate',
    'PrescriptionDate',
    'date',
    'Date',
  ])

  const medicines = Array.isArray(item.medicines)
    ? item.medicines
    : Array.isArray(item.items)
      ? item.items
      : Array.isArray(item.prescriptionItems)
        ? item.prescriptionItems
        : undefined

  return {
    ...item,
    __queueKey: key,
    __isDraft: Boolean(isDraft && !effectiveRxId),
    prescriptionId: effectiveRxId != null ? String(effectiveRxId) : '',
    draftId: draftId != null ? String(draftId) : '',
    id: effectiveRxId != null ? String(effectiveRxId) : String(draftId),
    displayId: effectiveRxId != null ? String(effectiveRxId) : `Draft #${draftId}`,
    patientName: patientName != null ? String(patientName) : 'Walk-in Patient',
    patientPhone: patientPhone != null ? String(patientPhone) : '',
    priority: priority != null ? String(priority) : undefined,
    createdAt: createdAt || '',
    __receivedAt: readField(item, ['receivedAt', 'ReceivedAt', 'createdAt', 'CreatedAt']) || '',
    __sortTime: toTimestampMs(updatedAt || createdAt),
    status,
    ...(medicines ? { medicines } : {}),
  }
}

/**
 * Merges live prescription queue records from pending prescriptions, all live prescriptions,
 * active dispensing drafts, and dashboard summary lists (with zero mock or local cache data).
 * Active/pending/in-progress items appear first (newest first), followed by recent live records.
 */
export function buildLivePrescriptionQueue({
  dashboardQueue = [],
  pendingRows = [],
  prescriptionRows = [],
  draftRows = [],
  dispensingRows = [],
} = {}) {
  const merged = new Map()

  const ingest = (list, opts) => {
    if (!Array.isArray(list)) return
    for (const raw of list) {
      const normalized = normalizeSourceItem(raw, opts)
      if (!normalized) continue
      const existing = merged.get(normalized.__queueKey)
      if (!existing) {
        merged.set(normalized.__queueKey, normalized)
      } else {
        // Keep authoritative pending status if item came from /pharmacy/pending and
        // subsequent source is only dispensing overview; prefer /pharmacy/prescriptions status when explicit.
        const preservePending =
          !opts?.isDispensing &&
          /^pending$/i.test(String(existing.status || '').trim()) &&
          isFinishedQueueStatus(normalized.status) &&
          opts?.fromPending === false

        const nextStatus = opts?.isDispensing
          ? existing.status
          : preservePending
            ? existing.status
            : normalized.status || existing.status

        merged.set(normalized.__queueKey, {
          ...existing,
          ...normalized,
          patientName:
            normalized.patientName && normalized.patientName !== 'Walk-in Patient'
              ? normalized.patientName
              : existing.patientName,
          priority: normalized.priority || existing.priority,
          createdAt: normalized.createdAt || existing.createdAt,
          __sortTime: Math.max(normalized.__sortTime || 0, existing.__sortTime || 0),
          medicines: normalized.medicines?.length ? normalized.medicines : existing.medicines,
          status: nextStatus,
          __isDraft: Boolean(existing.__isDraft && normalized.__isDraft && !existing.prescriptionId && !normalized.prescriptionId),
        })
      }
    }
  }

  ingest(pendingRows, { fallbackStatus: 'Pending', fromPending: true })
  ingest(dashboardQueue, { fallbackStatus: 'Pending' })
  ingest(prescriptionRows, { fallbackStatus: 'Pending' })
  ingest(draftRows, { isDraft: true, fallbackStatus: 'In Progress' })
  ingest(dispensingRows, { isDispensing: true, fallbackStatus: 'Dispensed' })

  return Array.from(merged.values()).sort((a, b) => {
    const aFinished = isFinishedQueueStatus(a.status)
    const bFinished = isFinishedQueueStatus(b.status)
    if (aFinished !== bFinished) return aFinished ? 1 : -1

    if (!aFinished) {
      const aUrgent = isUrgentQueueRow(a)
      const bUrgent = isUrgentQueueRow(b)
      if (aUrgent !== bUrgent) return aUrgent ? -1 : 1
    }

    const aNum = Number(a.prescriptionId || a.draftId || a.id || 0)
    const bNum = Number(b.prescriptionId || b.draftId || b.id || 0)
    if (Number.isFinite(aNum) && Number.isFinite(bNum) && aNum !== bNum) {
      return bNum - aNum
    }

    const timeDiff = (b.__sortTime || 0) - (a.__sortTime || 0)
    if (timeDiff !== 0) return timeDiff

    return String(b.displayId || '').localeCompare(String(a.displayId || ''))
  })
}

// Queue cards show actionable work, not dispensing history. Terminal evidence
// must win over a stale Pending row returned by another endpoint.
export function buildActivePrescriptionQueue(sources = {}) {
  const status = row => readField(row, ['status', 'Status', 'prescriptionStatus', 'PrescriptionStatus', 'dispensingStatus', 'DispensingStatus'])
  const rx = row => readField(row, ['prescriptionId', 'PrescriptionId', 'id', 'Id'])
  const terminal = new Set()
  for (const row of [...(sources.prescriptionRows || []), ...(sources.dashboardQueue || [])]) {
    if (isFinishedQueueStatus(status(row))) terminal.add(String(rx(row)))
  }
  for (const row of sources.dispensingRows || []) {
    const id = readField(row, ['prescriptionId', 'PrescriptionId'])
    if (id && isFinishedQueueStatus(status(row))) terminal.add(String(id))
  }
  const activeStatus = row => /^(pending|new|open|in[\s_-]?progress|processing|partially[\s_-]?dispensed)$/i.test(String(status(row) || '').trim())
  const drafts = (sources.draftRows || []).filter(row => !readField(row, ['submittedPrescriptionId', 'SubmittedPrescriptionId', 'prescriptionId', 'PrescriptionId', 'billId']) && /^(draft|saved|open|new)$/i.test(String(status(row) || row.draftStatus || '').trim()))
  return buildLivePrescriptionQueue({
    pendingRows: (sources.pendingRows || []).filter(row => !status(row) || activeStatus(row)),
    prescriptionRows: (sources.prescriptionRows || []).filter(activeStatus),
    dashboardQueue: (sources.dashboardQueue || []).filter(activeStatus),
    draftRows: drafts,
  }).filter(row => !terminal.has(String(row.prescriptionId)) && !isFinishedQueueStatus(row.status))
    .map(row => ({
      ...row,
      patientName: row.patientName === 'Walk-in Patient' ? '—' : row.patientName,
      receivedAt: row.__receivedAt || '',
    }))
}

export function queueReceivedLabel(value) {
  if (!value || !/T\d{2}:\d{2}|\s\d{2}:\d{2}/.test(String(value))) return 'Not supplied'
  const raw = String(value)
  const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw.replace(' ', 'T')}Z`)
  return Number.isNaN(date.getTime()) ? 'Not supplied' : date.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}

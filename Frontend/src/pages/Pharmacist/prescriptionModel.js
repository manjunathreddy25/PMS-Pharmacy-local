import { calculateConsolidatedMedicineGst } from '../../components/billSummaryModel.js'
import { checkBatchEligibility, expiryDateIso } from '../../components/expiryAlertModel.js'

function recordKey() { return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}` }

export function newMedicine() {
  return { key: recordKey(), medicineId: null, medicineName: '', strength: '', availableStock: null, morning: '', afternoon: '', evening: '', days: '1', quantity: '', unitPrice: '', gstApplicable: false, gstRate: '0', instructions: '' }
}

export function newPrescription() {
  return { patient: { patientName: '', patientId: '', patientAge: '', patientGender: '', patientPhone: '', doctorName: '', prescriptionDate: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), notes: '' }, medicines: [newMedicine()], photo: null, photoUrl: '', draftId: '', prescriptionId: '', billId: '', billAmount: null, paymentComplete: false, paymentMethod: 'Cash', transactionReference: '', requestId: recordKey() }
}

export function updateMedicine(row, field, value) {
  const next = { ...row, [field]: value }
  if (['medicineName', 'strength'].includes(field) && value !== row[field]) {
    next.medicineId = null
    next.availableStock = null
    next.gstApplicable = false
    next.gstRate = '0'
  }
  if (['morning', 'afternoon', 'evening', 'days'].includes(field)) {
    const perDay = ['morning', 'afternoon', 'evening'].reduce((sum, key) => sum + (Number(next[key]) || 0), 0)
    if (perDay > 0 && Number(next.days) > 0) {
      next.quantity = String(Math.ceil(perDay * Number(next.days)))
    } else if (perDay === 0) {
      next.quantity = row.quantity || ''
    }
  }
  return next
}

export const DEFAULT_PHARMACY_GST_RATE = 18

export function resolveDefaultGstRate() {
  try {
    const readJson = (storage, key) => {
      if (!storage || !key) return null
      const raw = storage.getItem(key)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : null
    }
    const assignment =
      readJson(typeof sessionStorage !== 'undefined' ? sessionStorage : null, 'pharmacistAssignment') ||
      readJson(typeof localStorage !== 'undefined' ? localStorage : null, 'pharmacistAssignment') ||
      readJson(typeof sessionStorage !== 'undefined' ? sessionStorage : null, 'pharmacistUser') ||
      readJson(typeof localStorage !== 'undefined' ? localStorage : null, 'pharmacistUser') ||
      {}
    const pharmacyId = assignment.pharmacyId ?? assignment.PharmacyId ?? ''
    const cleanPharmacyScope = pharmacyId
      ? `pharmacySettings_pharmacy_${String(pharmacyId).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`
      : ''
    const storageKeys = [cleanPharmacyScope, 'pharmacySettings'].filter(Boolean)
    const sources = [assignment]
    for (const key of storageKeys) {
      if (typeof sessionStorage !== 'undefined') sources.push(readJson(sessionStorage, key))
      if (typeof localStorage !== 'undefined') sources.push(readJson(localStorage, key))
    }
    for (const source of sources) {
      if (!source || typeof source !== 'object') continue
      const raw = source.taxGSTRate ?? source.TaxGSTRate ?? source.taxRate ?? source.gstRate ?? source.GSTRate
      if (raw !== undefined && raw !== null && raw !== '') {
        const rate = Number(raw)
        if (Number.isFinite(rate) && rate >= 0 && rate <= 100) return rate
      }
    }
  } catch {
    // Ignore storage access errors and fall back to standard pharmacy GST rate.
  }
  return DEFAULT_PHARMACY_GST_RATE
}

export function normalizeMedicineGst(item = {}, defaultGstRate = 0) {
  const raw = item.gst ?? item.GST ?? item.gstRate ?? item.GSTRate ?? item.gstPercentage ?? item.GSTPercentage ?? item.taxRate ?? item.TaxRate
  const hasExplicitRate = raw !== undefined && raw !== null && raw !== '' && Number.isFinite(Number(raw))
  const parsedRate = hasExplicitRate ? Number(raw) : 0
  const applicable = item.gstApplicable ?? item.GstApplicable ?? item.GSTApplicable
  const isExplicitFalse = applicable === false || applicable === 'false'
  const isExplicitTrue = applicable === true || applicable === 'true'
  const fallbackRate = Number.isFinite(Number(defaultGstRate)) && Number(defaultGstRate) > 0 && Number(defaultGstRate) <= 100
    ? Number(defaultGstRate)
    : 0

  // Respect explicit medicine-level rates (including 0% exempt items) when present on the catalog record.
  if (hasExplicitRate) {
    const gstRate = parsedRate >= 0 && parsedRate <= 100 ? parsedRate : 0
    return {
      gstApplicable: applicable == null ? gstRate > 0 : isExplicitTrue,
      gstRate: String(gstRate),
    }
  }

  if (!isExplicitFalse && fallbackRate > 0) {
    return {
      gstApplicable: true,
      gstRate: String(fallbackRate),
    }
  }

  return {
    gstApplicable: isExplicitTrue,
    gstRate: '0',
  }
}

export function prescriptionTotals(medicines, { includeTaxBreakdown = false, discount = 0, otherCharges = 0, igst = false } = {}) {
  const summary = calculateConsolidatedMedicineGst(medicines, { discount, otherCharges, igst })
  return {
    quantity: summary.quantity,
    amount: summary.grandTotal,
    ...(includeTaxBreakdown
      ? {
          subtotal: summary.medicineSubtotal,
          discount: summary.discount,
          taxableAmount: summary.taxableAmount,
          gst: summary.gstAmount,
          cgst: summary.cgstAmount,
          sgst: summary.sgstAmount,
          igst: summary.igstAmount,
          taxes: summary.taxes,
          baseLines: summary.baseLines,
        }
      : {}),
    lines: summary.lines,
  }
}

export function validatePrescription(draft) {
  const { patient, medicines } = draft
  if (!patient.patientName?.trim()) throw new Error('Enter the patient name.')
  if (!patient.patientPhone || !/^\d{10}$/.test(String(patient.patientPhone).trim())) throw new Error('Patient phone number is required and must be exactly 10 digits.')
  if (patient.patientAge !== '' && (!Number.isInteger(Number(patient.patientAge)) || Number(patient.patientAge) < 0 || Number(patient.patientAge) > 130)) throw new Error('Enter a valid patient age.')
  if (!patient.prescriptionDate || !/^\d{4}-\d{2}-\d{2}$/.test(patient.prescriptionDate)) throw new Error('Enter a valid prescription date.')
  if (!medicines.length) throw new Error('Add at least one medicine.')
  for (const [index, row] of medicines.entries()) {
    if (!row.medicineName.trim()) throw new Error(`Enter the medicine name in row ${index + 1}.`)
    if (!Number.isFinite(Number(row.gstRate ?? 0)) || Number(row.gstRate ?? 0) < 0 || Number(row.gstRate ?? 0) > 100) throw new Error(`Enter a GST rate between 0 and 100 in row ${index + 1}.`)
    const doses = ['morning', 'afternoon', 'evening'].map((key) => Number(row[key] || 0))
    if (doses.some((dose) => !Number.isFinite(dose) || dose < 0)) throw new Error(`Enter valid doses in row ${index + 1}.`)
    if (!Number.isInteger(Number(row.days)) || Number(row.days) < 1 || !Number.isInteger(Number(row.quantity)) || Number(row.quantity) < 1 || Number(row.quantity) > 100000) throw new Error(`Enter valid days and quantity in row ${index + 1}.`)
    if (row.unitPrice === '' || !Number.isFinite(Number(row.unitPrice)) || Number(row.unitPrice) < 0) throw new Error(`Enter a valid unit price in row ${index + 1}.`)
  }
  if (!Number.isFinite(prescriptionTotals(medicines).amount)) throw new Error('Enter valid medicine amounts.')
}

export function prescriptionPayload(draft) {
  validatePrescription(draft)
  const rawPid = String(draft.patient?.patientId || '').trim()
  const cleanPatientId = rawPid && !isNaN(Number(rawPid)) ? Number(rawPid) : null
  return {
    ...draft.patient,
    patientId: cleanPatientId,
    patientAge: draft.patient.patientAge === '' ? null : Number(draft.patient.patientAge),
    clientRequestId: draft.requestId,
    medicines: draft.medicines.map((row) => ({
      medicineName: row.medicineName.trim(),
      strength: row.strength.trim(),
      days: Number(row.days),
      duration: `${row.days} days`,
      dosage: `${Number(row.morning || 0)}-${Number(row.afternoon || 0)}-${Number(row.evening || 0)}`,
      morning: Number(row.morning || 0) > 0,
      afternoon: Number(row.afternoon || 0) > 0,
      evening: Number(row.evening || 0) > 0,
      quantity: Number(row.quantity),
      unitPrice: Number(row.unitPrice),
      gstApplicable: Boolean(row.gstApplicable),
      gstRate: Number(row.gstRate || 0),
      instructions: row.instructions.trim(),
    })),
  }
}

export function savedRecord(response, type) {
  const data = response?.data ?? response
  const record = data?.[type] ?? data
  const id = record?.[`${type}Id`] ?? record?.id ?? record?._id ?? data?.[`${type}Id`]
  if (id == null || id === '') throw new Error(`The server did not return a ${type} reference. Check the saved records before trying again.`)
  return { ...record, id: String(id) }
}

export function normalizeMedicineOption(item, defaultGstRate = 0) {
  if (!item || typeof item !== 'object') return null
  const name = String(
    item.name ||
    item.medicineName ||
    item.MedicineName ||
    item.Name ||
    item.brandName ||
    item.BrandName ||
    ''
  ).trim()
  if (!name || name === '-') return null

  const strength = String(
    item.strength ||
    item.power ||
    item.dosageForm ||
    item.DosageForm ||
    item.form ||
    ''
  ).trim()

  const candidatesPrice = [
    item.sellingPrice,
    item.SellingPrice,
    item.unitPrice,
    item.UnitPrice,
    item.price,
    item.Price,
    item.mrp,
    item.MRP,
    item.costPrice,
    item.rate
  ]
  let unitPrice = ''
  for (const c of candidatesPrice) {
    if (c !== undefined && c !== null && c !== '') {
      const n = Number(c)
      if (!Number.isNaN(n) && n >= 0) {
        unitPrice = String(n)
        break
      }
    }
  }

  const stockVal =
    item.availableStock ??
    item.AvailableStock ??
    item.currentStock ??
    item.CurrentStock ??
    item.stockQuantity ??
    item.StockQuantity ??
    item.stock ??
    item.quantity ??
    item.availableQuantity ??
    null
  const stock = stockVal != null && stockVal !== '' && !Number.isNaN(Number(stockVal)) ? Number(stockVal) : null

  const id = String(
    item.id ||
    item.Id ||
    item.backendId ||
    item.BackendId ||
    item.medicineId ||
    item.MedicineId ||
    item._id ||
    item.medicineCode ||
    item.MedicineCode ||
    item.code ||
    item.Code ||
    name
  ).trim()

  const rawGst = item.gst ?? item.GST ?? item.gstRate ?? item.GSTRate ?? item.gstPercentage ?? item.GSTPercentage ?? item.taxRate ?? item.TaxRate
  const rawGstApplicable = item.gstApplicable ?? item.GstApplicable ?? item.GSTApplicable
  const hasExplicitGst = (rawGst !== undefined && rawGst !== null && rawGst !== '') || (rawGstApplicable !== undefined && rawGstApplicable !== null)
  const gstInfo = hasExplicitGst || defaultGstRate > 0
    ? normalizeMedicineGst(item, defaultGstRate)
    : { gstApplicable: undefined, gstRate: undefined }

  return {
    id,
    medicineId: item.medicineId ?? item.MedicineId ?? null,
    ...gstInfo,
    name,
    medicineName: name,
    strength,
    unitPrice,
    stock,
    availableStock: stock,
    category: item.category || item.categoryName || '',
    batchNumber: item.batchNumber || item.batchNo || '',
    expiryDate: expiryDateIso(item),
    expiryStatus: item.expiryStatus || item.ExpiryStatus || '',
    isQuarantined: Boolean(item.isQuarantined || item.IsQuarantined),
    isRecalled: Boolean(item.isRecalled || item.IsRecalled),
    ...(Array.isArray(item.batches || item.Batches) ? { batches: item.batches || item.Batches } : {}),
  }
}

export function resolveEligibleBatchForMedicine(med = {}) {
  const batches = Array.isArray(med?.batches) ? med.batches : []
  if (batches.length === 0) {
    return checkBatchEligibility(med, { allowExpiringToday: true })
  }
  const activeBatches = batches.filter((b) => Number(b?.availablePieces ?? b?.remainingQuantity ?? b?.quantity ?? 0) > 0)
  const pool = activeBatches.length > 0 ? activeBatches : batches
  const validBatches = pool
    .map((b) => ({ batch: b, check: checkBatchEligibility({ ...b, name: med.name || med.medicineName }, { allowExpiringToday: true }) }))
    .filter((entry) => entry.check.eligible)
    .sort((a, b) => (expiryDateIso(a.batch) || '9999-12-31').localeCompare(expiryDateIso(b.batch) || '9999-12-31'))

  if (validBatches.length > 0) {
    return { eligible: true, batch: validBatches[0].batch, reason: validBatches[0].check.reason }
  }
  const firstExpired = checkBatchEligibility({ ...pool[0], name: med.name || med.medicineName }, { allowExpiringToday: true })
  return { eligible: false, batch: null, reason: firstExpired.reason }
}

export function validateMedicineExpiry(medicines = [], availableMeds = []) {
  if (!Array.isArray(medicines) || !Array.isArray(availableMeds) || availableMeds.length === 0) return
  for (const [index, row] of medicines.entries()) {
    const rowId = row?.medicineId
    const rowName = String(row?.medicineName || '').trim().toLowerCase()
    if (!rowName && !rowId) continue
    const match = availableMeds.find((m) =>
      (rowId && m.medicineId != null && String(m.medicineId) === String(rowId)) ||
      (rowName && String(m.name || m.medicineName || '').trim().toLowerCase() === rowName)
    )
    if (!match) continue
    const check = resolveEligibleBatchForMedicine(match)
    if (!check.eligible) {
      throw new Error(`Row ${index + 1}: ${check.reason}`)
    }
  }
}

export function filterMedicineMatches(queryStr, availableMeds) {
  const q = (queryStr || '').trim().toLowerCase()
  if (!Array.isArray(availableMeds) || availableMeds.length === 0) return []
  if (!q) {
    return availableMeds.slice(0, 8)
  }
  const prefixMatches = []
  const containsMatches = []
  for (const med of availableMeds) {
    const lower = String(med.name || med.medicineName || '').toLowerCase()
    if (lower.startsWith(q)) {
      prefixMatches.push(med)
    } else if (lower.includes(q)) {
      containsMatches.push(med)
    }
  }
  return [...prefixMatches, ...containsMatches].slice(0, 10)
}

export function extractUniqueStrengths(availableMeds = [], apiStrengths = []) {
  const set = new Set()
  const result = []

  const apiList = Array.isArray(apiStrengths)
    ? apiStrengths
    : Array.isArray(apiStrengths?.data)
      ? apiStrengths.data
      : []
  for (const s of apiList) {
    const str = String(typeof s === 'string' ? s : (s?.strength || s?.name || s?.value || '')).trim()
    const k = str.toLowerCase()
    if (str && !set.has(k)) {
      set.add(k)
      result.push(str)
    }
  }

  for (const med of (availableMeds || [])) {
    const str = String(med.strength || med.power || med.dosageForm || '').trim()
    const k = str.toLowerCase()
    if (str && str !== '-' && str.toLowerCase() !== 'as prescribed' && !set.has(k)) {
      set.add(k)
      result.push(str)
    }
  }

  const common = ['100 mg', '250 mg', '500 mg', '650 mg', '1 g', '5 mg', '10 mg', '20 mg', '40 mg', '50 mg', '5 ml', '10 ml', '15 ml']
  for (const c of common) {
    const k = c.toLowerCase()
    if (!set.has(k)) {
      set.add(k)
      result.push(c)
    }
  }

  return result
}

export function filterStrengthMatches(queryStr, availableStrengths = [], currentMedicineName = '', availableMeds = []) {
  const q = String(queryStr || '').trim().toLowerCase()

  // 1. If row already has a medicineName, find strengths specific to that medicine
  const medSpecific = []
  if (currentMedicineName && Array.isArray(availableMeds)) {
    const cleanMedName = currentMedicineName.trim().toLowerCase()
    const matchingMeds = availableMeds.filter((m) => {
      const mName = String(m.name || m.medicineName || '').trim().toLowerCase()
      return mName === cleanMedName || mName.startsWith(cleanMedName)
    })
    for (const m of matchingMeds) {
      const str = String(m.strength || m.power || '').trim()
      if (str && !medSpecific.some((item) => item.strength.toLowerCase() === str.toLowerCase())) {
        const price = m.sellingPrice || m.unitPrice || m.price || m.costPrice
        medSpecific.push({
          strength: str,
          isSpecific: true,
          unitPrice: price != null && price !== '' ? String(price) : '',
        })
      }
    }
  }

  // 2. Combine medicine-specific strengths (first) and general strengths
  const allCandidates = []
  const seen = new Set()

  for (const item of medSpecific) {
    const k = item.strength.toLowerCase()
    if (k && !seen.has(k)) {
      seen.add(k)
      allCandidates.push(item)
    }
  }

  for (const s of (availableStrengths || [])) {
    const str = typeof s === 'string' ? s : (s?.strength || s?.name || s?.value || String(s))
    const cleanStr = String(str || '').trim()
    const k = cleanStr.toLowerCase()
    if (k && !seen.has(k)) {
      seen.add(k)
      allCandidates.push({ strength: cleanStr, isSpecific: false, unitPrice: '' })
    }
  }

  if (!q) {
    return allCandidates.slice(0, 8)
  }

  const prefixMatches = []
  const containsMatches = []

  for (const item of allCandidates) {
    const lower = item.strength.toLowerCase()
    if (lower.startsWith(q)) {
      prefixMatches.push(item)
    } else if (lower.includes(q)) {
      containsMatches.push(item)
    }
  }

  return [...prefixMatches, ...containsMatches].slice(0, 10)
}

export function normalizePatientPhone(value) {
  const digits = String(value ?? '').replace(/\D+/g, '')
  return digits.length > 10 ? digits.slice(-10) : digits
}

export function normalizeDispensingPatient(item) {
  if (!item || typeof item !== 'object') return null
  const rawId =
    item.publicPatientId ??
    item.PublicPatientId ??
    item.pharmacyPatientId ??
    item.PharmacyPatientId ??
    item.patientId ??
    item.PatientId ??
    item.id ??
    item.Id
  const idNum = Number(rawId)
  if (!Number.isInteger(idNum) || idNum <= 0 || idNum > 2147483647) return null

  const name = String(
    item.patientName ??
    item.PatientName ??
    item.name ??
    item.Name ??
    item.fullName ??
    item.FullName ??
    ''
  ).trim()
  if (!name) return null

  const rawPhone =
    item.phoneNumber ??
    item.PhoneNumber ??
    item.patientPhone ??
    item.PatientPhone ??
    item.phone ??
    item.Phone ??
    item.mobileNumber ??
    item.MobileNumber ??
    item.mobile ??
    ''
  const phoneNumber = normalizePatientPhone(rawPhone)

  const ageVal = item.patientAge ?? item.PatientAge ?? item.age ?? item.Age
  const age = ageVal !== undefined && ageVal !== null && ageVal !== '' && Number.isFinite(Number(ageVal)) && Number(ageVal) >= 0
    ? String(Math.trunc(Number(ageVal)))
    : ''

  const rawGender = String(item.patientGender ?? item.PatientGender ?? item.gender ?? item.Gender ?? '').trim()
  const gender = rawGender && rawGender.toLowerCase() !== 'unknown' ? rawGender : ''

  return {
    id: String(idNum),
    patientId: String(idNum),
    name,
    patientName: name,
    phoneNumber,
    patientPhone: phoneNumber,
    age,
    patientAge: age,
    gender,
    patientGender: gender,
    patientCode: String(item.patientCode ?? item.PatientCode ?? '').trim(),
  }
}

export function filterPatientMatches(queryStr, availablePatients = []) {
  if (!Array.isArray(availablePatients) || availablePatients.length === 0) return []
  const q = String(queryStr || '').trim().toLowerCase()
  if (!q) return availablePatients.slice(0, 10)

  const cleanIdQuery = q.replace(/^#/, '')
  const exactOrPrefix = []
  const contains = []

  for (const patient of availablePatients) {
    const pId = String(patient.id || patient.patientId || '').toLowerCase()
    const pName = String(patient.name || patient.patientName || '').toLowerCase()
    const pPhone = String(patient.phoneNumber || patient.patientPhone || '').toLowerCase()
    const pCode = String(patient.patientCode || '').toLowerCase()

    if (pId === cleanIdQuery || pName.startsWith(q) || (pPhone && pPhone.startsWith(q))) {
      exactOrPrefix.push(patient)
    } else if (
      (cleanIdQuery && pId.includes(cleanIdQuery)) ||
      pName.includes(q) ||
      (pPhone && pPhone.includes(q)) ||
      (pCode && pCode.includes(q))
    ) {
      contains.push(patient)
    }
  }

  return [...exactOrPrefix, ...contains].slice(0, 10)
}

export function extractPublicPatientId(record, { allowGenericId = false } = {}) {
  if (!record || typeof record !== 'object') return ''
  const patientObj = record.patient && typeof record.patient === 'object' ? record.patient : {}
  const hasExplicitPublicField = 'publicPatientId' in record || 'PublicPatientId' in record || 'pharmacyPatientId' in record || 'PharmacyPatientId' in record

  const candidates = hasExplicitPublicField
    ? [
        record.publicPatientId,
        record.PublicPatientId,
        record.pharmacyPatientId,
        record.PharmacyPatientId,
        patientObj.publicPatientId,
        patientObj.PublicPatientId,
        patientObj.pharmacyPatientId,
        patientObj.PharmacyPatientId,
      ]
    : [
        record.publicPatientId,
        record.PublicPatientId,
        record.pharmacyPatientId,
        record.PharmacyPatientId,
        record.patientId,
        record.PatientId,
        patientObj.publicPatientId,
        patientObj.PublicPatientId,
        patientObj.pharmacyPatientId,
        patientObj.PharmacyPatientId,
        patientObj.patientId,
        patientObj.PatientId,
        ...(allowGenericId ? [patientObj.id, record.id] : []),
      ]

  for (const val of candidates) {
    if (val === null || val === undefined || val === '') continue
    const str = String(val).trim()
    if (!/^\d+$/.test(str)) continue
    const n = Number(str)
    if (Number.isInteger(n) && n > 0 && n <= 2147483647) {
      return String(n)
    }
  }
  return ''
}

export function validatePatientSelection(patient, { requirePhone = true, requirePatientId = false } = {}) {
  if (!patient || typeof patient !== 'object') {
    throw new Error('Please select a patient.')
  }
  const name = String(patient.patientName || '').trim()
  const rawPid = String(patient.patientId ?? '').trim()
  const hasPid = Boolean(rawPid && rawPid.toLowerCase() !== 'null' && rawPid.toLowerCase() !== 'undefined')

  if (!name || (requirePatientId && !hasPid)) {
    throw new Error('Please select a patient.')
  }

  let pidNum = null
  if (hasPid) {
    pidNum = Number(rawPid)
    if (!/^\d+$/.test(rawPid) || !Number.isInteger(pidNum) || pidNum < 1 || pidNum > 2147483647) {
      throw new Error('Patient ID must be a whole number between 1 and 2147483647.')
    }
  }

  if (requirePhone) {
    const phone = String(patient.patientPhone || '').trim()
    if (!phone || !/^\d{10}$/.test(phone)) {
      throw new Error('Patient phone number is required and must be exactly 10 digits.')
    }
  }

  return pidNum
}

// Dedicated contract for POST/PUT pharmacy/dispensing/drafts.
export function dispensingDraftPayload(draft, { patientOnly = false, availableMeds = [], requirePatientId = false } = {}) {
  const p = draft.patient
  validatePatientSelection(p, { requirePhone: true, requirePatientId })
  const integer = (value, min, max, label) => {
    const n = Number(value)
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${label} must be a whole number between ${min} and ${max}.`)
    return n
  }
  const age = integer(p.patientAge || 0, 0, 125, 'Patient age')
  const rawPid = String(p.patientId ?? '').trim()
  const hasPid = Boolean(rawPid && rawPid.toLowerCase() !== 'null' && rawPid.toLowerCase() !== 'undefined')
  const patientId = hasPid ? integer(rawPid, 1, 2147483647, 'Patient ID') : null
  if (requirePatientId && !patientId) throw new Error('Please select a patient.')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.prescriptionDate || '')) throw new Error('Enter a valid prescription date.')
  const rows = patientOnly ? draft.medicines.filter(r => r.medicineName?.trim()) : draft.medicines
  if (!patientOnly) validatePrescription(draft)
  if (rows.length > 100) throw new Error('Add no more than 100 medicines.')
  return {
    patientId, patientName: p.patientName.trim(), phoneNumber: String(p.patientPhone).trim(), age,
    gender: p.patientGender || null, doctorName: String(p.doctorName || '').trim(), prescriptionDate: `${p.prescriptionDate}T00:00:00`, notes: p.notes || '',
    medicines: rows.map((row, i) => {
      const label = `Medicine row ${i + 1}`
      if (!Number.isFinite(Number(row.gstRate ?? 0)) || Number(row.gstRate ?? 0) < 0 || Number(row.gstRate ?? 0) > 100) throw new Error(`${label}: GST rate must be between 0 and 100.`)
      const matches = availableMeds.filter(m => String(m.name || m.medicineName || '').trim().toLowerCase() === row.medicineName.trim().toLowerCase() && String(m.strength || '').trim().toLowerCase() === String(row.strength || '').trim().toLowerCase())
      const ids = [...new Set(matches.map(m => m.medicineId).filter(id => Number.isInteger(Number(id)) && Number(id) > 0).map(Number))]
      const selected = Number(row.medicineId)
      const medicineId = selected > 0 ? integer(selected, 1, 2147483647, `${label} ID`) : ids.length === 1 ? ids[0] : null
      if (!medicineId) throw new Error(`${label}: select a valid medicine from the catalogue.`)
      const morning = integer(row.morning || 0, 0, 100, `${label} morning dose`)
      const afternoon = integer(row.afternoon || 0, 0, 100, `${label} afternoon dose`)
      const evening = integer(row.evening || 0, 0, 100, `${label} evening dose`)
      const durationDays = integer(row.days, 1, 365, `${label} duration`)
      const effectiveQty = row.quantity !== '' && row.quantity != null ? row.quantity : ((morning + afternoon + evening) * durationDays)
      const quantity = integer(effectiveQty, 1, 100000, `${label} quantity`)
      return { medicineId, morning, afternoon, evening, durationDays, quantity, gstApplicable: Boolean(row.gstApplicable), gstRate: Number(row.gstRate || 0), instructions: String(row.instructions || '').trim() }
    })
  }
}

/**
 * Parses prescription details from GET /api/pharmacy/dispensing/prescriptions/{prescriptionId}/details
 * extracts remaining quantities and validates whether the prescription is already dispensed.
 */
export function parsePrescriptionDispensePlan(rxDetails) {
  if (!rxDetails || typeof rxDetails !== 'object') {
    return { isAlreadyDispensed: false, itemsToDispense: [], totalItems: 0, status: 'Unknown' }
  }
  const unwrap = rxDetails?.data?.prescription || rxDetails?.data || rxDetails?.prescription || rxDetails
  const rawStatus = String(
    unwrap?.status ||
    unwrap?.dispensingStatus ||
    unwrap?.dispenseStatus ||
    unwrap?.prescriptionStatus ||
    ''
  ).trim().toLowerCase()

  const isAlreadyDispensed = rawStatus === 'dispensed' || rawStatus === 'fullydispensed' || rawStatus === 'completed'

  const rawList = Array.isArray(unwrap?.medicines)
    ? unwrap.medicines
    : Array.isArray(unwrap?.items)
      ? unwrap.items
      : Array.isArray(unwrap?.prescriptionItems)
        ? unwrap.prescriptionItems
        : Array.isArray(unwrap?.lines)
          ? unwrap.lines
          : []

  const itemsToDispense = isAlreadyDispensed
    ? []
    : rawList
        .map((item) => {
          const rawId = item?.prescriptionItemId ?? item?.PrescriptionItemId ?? item?.id ?? item?.prescriptionItem?.id
          const itemStatus = String(item?.status || item?.dispensingStatus || '').trim().toLowerCase()
          const isItemDispensed = itemStatus === 'dispensed' || itemStatus === 'completed'

          const prescribedQty = Number(item?.quantity ?? item?.Quantity ?? item?.prescribedQuantity ?? item?.qty ?? 0)
          const dispensedQty = Number(item?.dispensedQuantity ?? item?.DispensedQuantity ?? item?.dispensedQty ?? 0)
          const explicitRemaining = item?.remainingQuantity ?? item?.RemainingQuantity ?? item?.remainingQty

          let remainingQty = prescribedQty
          if (explicitRemaining != null && Number.isFinite(Number(explicitRemaining))) {
            remainingQty = Number(explicitRemaining)
          } else if (dispensedQty > 0) {
            remainingQty = Math.max(0, prescribedQty - dispensedQty)
          }

          return {
            prescriptionItemId: Number(rawId),
            quantity: Math.max(0, Math.round(remainingQty)),
            isDispensed: isItemDispensed || (dispensedQty >= prescribedQty && prescribedQty > 0)
          }
        })
        .filter((item) => {
          if (item.isDispensed) return false
          if (!Number.isInteger(item.prescriptionItemId) || item.prescriptionItemId <= 0) return false
          if (!Number.isInteger(item.quantity) || item.quantity <= 0) return false
          return true
        })
        .map(({ prescriptionItemId, quantity }) => ({ prescriptionItemId, quantity }))

  return {
    isAlreadyDispensed,
    itemsToDispense,
    totalItems: rawList.length,
    status: unwrap?.status || unwrap?.dispensingStatus || 'Pending'
  }
}

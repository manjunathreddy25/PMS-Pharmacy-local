import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { FiArrowRight, FiCamera, FiCheckCircle, FiClock, FiCreditCard, FiFileText, FiPlus, FiRefreshCw, FiTrash2, FiUpload, FiUser } from 'react-icons/fi'
import PharmacistLayout from './PharmacistLayout'
import PhoneCaptureLink from './PhoneCaptureLink'
import { ensureDispensed } from './dispensingRecovery'
import { isSubmittedDraft } from './prescriptionDraftState'
import {
  API_ASSET_BASE_URL,
  createDispensingDraft,
  updateDispensingDraft,
  getDispensingDraft,
  submitDispensingDraft,
  uploadDraftPrescriptionPhoto,
  uploadPrescriptionPhoto,
  getDispensingPatients,
  getDispensingMedicines,
  getInventoryStockDetails,
  listMedicineStrengths,
  getPharmacistAssignedBranch,
  recordManualCashPayment,
  pharmacistPrescriptionApi,
  dispensePrescription,
  getDispensingPrescriptionDetails,
  getPharmacyPrescription,
  isAbortError
} from '../../config/api'
import { useToast } from '../../components/ToastProvider'
import { confirmAction } from '../../components/confirmAction'
import { useLanguage } from '../../i18n/language'
import {
  newMedicine,
  newPrescription,
  dispensingDraftPayload,
  prescriptionTotals,
  savedRecord,
  updateMedicine,
  normalizeMedicineGst,
  normalizeMedicineOption,
  resolveDefaultGstRate,
  resolveEligibleBatchForMedicine,
  validateMedicineExpiry,
  filterMedicineMatches,
  filterStrengthMatches,
  extractUniqueStrengths,
  normalizeDispensingPatient,
  normalizePatientPhone,
  filterPatientMatches,
  extractPublicPatientId,
  validatePatientSelection
} from './prescriptionModel'
import usePrescriptionCamera from './usePrescriptionCamera'
import SavedReferencesPanel from './SavedReferencesPanel'
import { resolveSafeAttachmentUrl } from './savedReferencesModel'
import './PrescriptionWorkspace.css'

async function fetchAvailableMedicines(options = {}, onPage, search = '') {
  const assigned = getPharmacistAssignedBranch()
  const branchId = assigned?.id || assigned?.branchId
  const [response, stockDetailsRes] = await Promise.all([
    getDispensingMedicines({ ...(branchId ? { branchId } : {}), ...(search ? { search } : {}), page: 1, pageSize: 100 }, { cache: 'no-store', ...options }),
    getInventoryStockDetails({ pageNumber: 1, pageSize: 100, ...(search ? { search } : {}) }, { authRole: 'pharmacist', ...options }).catch(() => null),
  ])
  const body = response?.data ?? response
  const list = body?.medicines ?? body?.items ?? (Array.isArray(body) ? body : null)
  if (!Array.isArray(list)) throw new Error('The medicine service returned an invalid list.')
  const detailRows = Array.isArray(stockDetailsRes?.data) ? stockDetailsRes.data : Array.isArray(stockDetailsRes?.items) ? stockDetailsRes.items : []
  const stockDetailsByMedId = new Map()
  for (const d of detailRows) {
    const idKey = String(d?.medicineId ?? d?.MedicineId ?? '')
    if (idKey) stockDetailsByMedId.set(idKey, d)
  }
  const defaultGstRate = resolveDefaultGstRate()
  const medicines = new Map()
  for (const raw of list) {
    const rawIdKey = String(raw?.medicineId ?? raw?.MedicineId ?? raw?.id ?? raw?.Id ?? '')
    const detail = stockDetailsByMedId.get(rawIdKey)
    const enrichedRaw = detail
      ? {
          ...raw,
          ...(Array.isArray(detail?.batches || detail?.Batches) ? { batches: detail.batches || detail.Batches } : {}),
          ...(detail?.availableStock != null || detail?.AvailableStock != null
            ? { availableStock: detail.availableStock ?? detail.AvailableStock }
            : {}),
          ...(detail?.currentStock != null || detail?.CurrentStock != null
            ? { currentStock: detail.currentStock ?? detail.CurrentStock }
            : {}),
        }
      : raw
    const medicine = normalizeMedicineOption(enrichedRaw, defaultGstRate)
    if (!medicine) continue
    const key = String(medicine.medicineId || '') + '|' + medicine.name.toLowerCase() + '|' + medicine.strength.toLowerCase()
    medicines.set(key, medicine)
  }
  const result = [...medicines.values()].sort((left, right) => left.name.localeCompare(right.name))
  onPage?.(result)
  return result
}

async function fetchAvailablePatients(search = '', options = {}) {
  const q = String(search || '').trim()
  const res = await getDispensingPatients(
    { ...(q ? { search: q } : {}), page: 1, pageSize: q ? 20 : 50 },
    options
  )
  const rawItems =
    res?.data?.items ||
    res?.items ||
    res?.data?.patients ||
    res?.patients ||
    res?.data ||
    (Array.isArray(res) ? res : [])

  const mapById = new Map()
  if (Array.isArray(rawItems)) {
    for (const raw of rawItems) {
      const norm = normalizeDispensingPatient(raw)
      if (!norm) continue
      if (!mapById.has(norm.id)) {
        mapById.set(norm.id, norm)
      }
    }
  }
  return Array.from(mapById.values()).sort((a, b) => a.name.localeCompare(b.name))
}

function resolveRowAvailableStock(row, availableMeds = []) {
  const rowName = String(row?.medicineName || '').trim().toLowerCase()
  const rowStrength = String(row?.strength || '').trim().toLowerCase()
  const rowId = row?.medicineId != null && row?.medicineId !== '' ? String(row.medicineId) : ''
  if (!rowName && !rowId) return null

  if (Array.isArray(availableMeds) && availableMeds.length > 0) {
    const byId = rowId ? availableMeds.find((m) => m.medicineId != null && String(m.medicineId) === rowId) : null
    const byExact = !byId && rowName
      ? availableMeds.find((m) =>
          String(m.name || m.medicineName || '').trim().toLowerCase() === rowName &&
          (!rowStrength || String(m.strength || '').trim().toLowerCase() === rowStrength)
        )
      : null
    const match = byId || byExact
    if (match) {
      const val = match.availableStock ?? match.stock
      if (val != null && val !== '' && Number.isFinite(Number(val))) {
        return Math.max(0, Number(val))
      }
      return 0
    }
  }

  if (row?.availableStock != null && row?.availableStock !== '' && Number.isFinite(Number(row.availableStock))) {
    return Math.max(0, Number(row.availableStock))
  }
  return 0
}

function activeDraftStorageKey() {
  try {
    const read = (key) => JSON.parse(sessionStorage.getItem(key) || localStorage.getItem(key) || '{}')
    const user = read('pharmacistUser')
    const assignment = read('pharmacistAssignment')
    const actor = user.id || user.userId || user.pharmacistId || user.email || 'anon'
    const pharm = assignment.pharmacyId || user.pharmacyId || ''
    const branch = assignment.branchId || user.branchId || ''
    return `pms_active_dispensing_draft_${actor}_${pharm}_${branch}`
  } catch {
    return 'pms_active_dispensing_draft_default'
  }
}

function readSavedActiveDraftId() {
  try {
    return String(sessionStorage.getItem(activeDraftStorageKey()) || '').trim()
  } catch {
    return ''
  }
}

function saveActiveDraftId(draftId) {
  try {
    const key = activeDraftStorageKey()
    if (draftId) sessionStorage.setItem(key, String(draftId))
    else sessionStorage.removeItem(key)
  } catch { /* ignore storage write errors */ }
}

function highlightMatch(text, query) {
  if (!query || !text) return text
  const q = String(query).trim()
  if (!q) return text
  const lowerText = text.toLowerCase()
  const lowerQ = q.toLowerCase()
  const index = lowerText.indexOf(lowerQ)
  if (index === -1) return text
  return (
    <>
      {text.slice(0, index)}
      <strong className="rx-autocomplete-match">{text.slice(index, index + q.length)}</strong>
      {text.slice(index + q.length)}
    </>
  )
}

function Photo({ file, alt = 'Prescription image' }) {
  const image = useRef(null)
  useEffect(() => {
    if (!file) return
    const url = URL.createObjectURL(file)
    if (image.current) image.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [file])
  return file ? <img ref={image} alt={alt} /> : null
}

export default function PrescriptionWorkspace() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const { showToast } = useToast()
  const language = useLanguage()
  const [draft, setDraft] = useState(newPrescription)
  const latest = useRef(draft)
  const [loading, setLoading] = useState(() => Boolean(params.get('rxId') || params.get('draftId') || readSavedActiveDraftId()))
  const [recordLoadError, setRecordLoadError] = useState('')
  const [recordRetry, setRecordRetry] = useState(0)
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogError, setCatalogError] = useState('')
  const [medicineSearchLoading, setMedicineSearchLoading] = useState(false)
  const [catalogRetry, setCatalogRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [photoLoading, setPhotoLoading] = useState(false)
  const [medicinePage, setMedicinePage] = useState(0)
  const inFlight = useRef(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [facing, setFacing] = useState('environment')
  const [referencesOpen, setReferencesOpen] = useState(false)
  const [referencesRefreshToken, setReferencesRefreshToken] = useState(0)
  const [resumingDraftId, setResumingDraftId] = useState('')
  const resumeAbortRef = useRef(null)
  const upload = useRef(null)
  const nativeCamera = useRef(null)
  const { attachVideo, active: cameraActive, starting: cameraStarting, error: cameraError, start: openCamera, stop: stopCamera, capture: capturePhoto } = usePrescriptionCamera(attachPhoto)
  const locked = Boolean(draft.prescriptionId)
  const payment = params.get('step') === 'payment' && Boolean(draft.billId) && draft.billAmount != null
  const medicinesStep = params.get('step') === 'medicines'
  const activeStep = payment ? 2 : medicinesStep ? 1 : 0
  const pageCount = Math.max(1, Math.ceil(draft.medicines.length / 3))
  const visiblePage = Math.min(medicinePage, pageCount - 1)
  const totals = prescriptionTotals(draft.medicines, { includeTaxBreakdown: true })
  const amountDue = draft.billAmount ?? totals.amount
  const currency = (amount) => new Intl.NumberFormat(language === 'te' ? 'te-IN' : 'en-IN', { style: 'currency', currency: 'INR' }).format(amount)

  const change = useCallback((next) => {
    const value = typeof next === 'function' ? next(latest.current) : next
    latest.current = value
    setDraft(value)
  }, [])

  const applyLoadedRecord = useCallback((record, { asPrescriptionId = '', asDraftId = '', patientsCatalog = [], medsCatalog = [] } = {}) => {
    if (!record || typeof record !== 'object') return null
    const patientObj = record.patient && typeof record.patient === 'object' ? record.patient : {}
    const resolvedName = String(record.patientName || patientObj.patientName || patientObj.name || '').trim()
    const resolvedPhone = normalizePatientPhone(
      record.patientPhone || record.phoneNumber || record.phone || patientObj.patientPhone || patientObj.phone || ''
    )
    let resolvedPatientId = extractPublicPatientId(record)

    if (!resolvedPatientId && Array.isArray(patientsCatalog) && patientsCatalog.length > 0) {
      const matched = patientsCatalog.find((p) => {
        const samePhone = resolvedPhone && p.phoneNumber === resolvedPhone
        const sameName = resolvedName && p.name.toLowerCase() === resolvedName.toLowerCase()
        return samePhone && sameName
      }) || (resolvedPhone ? patientsCatalog.find((p) => p.phoneNumber === resolvedPhone) : null)
      if (matched) resolvedPatientId = matched.id
    }

    const ageVal = record.patientAge ?? record.age ?? patientObj.patientAge ?? patientObj.age
    const mappedPatient = {
      patientName: resolvedName,
      patientId: resolvedPatientId,
      patientAge: ageVal != null && ageVal !== '' ? String(ageVal) : '',
      patientGender: record.patientGender || record.gender || patientObj.gender || '',
      patientPhone: resolvedPhone || String(record.patientPhone || record.phoneNumber || record.phone || patientObj.patientPhone || patientObj.phone || '').trim(),
      doctorName: record.doctorName || record.doctor || patientObj.doctorName || '',
      prescriptionDate: String(record.prescriptionDate || record.createdAt || '').slice(0, 10) || new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }),
      notes: record.notes || '',
    }
    const rawMeds = Array.isArray(record.medicines)
      ? record.medicines
      : Array.isArray(record.items)
        ? record.items
        : Array.isArray(record.prescriptionItems)
          ? record.prescriptionItems
          : []
    const defaultGstRate = resolveDefaultGstRate()
    const mappedMeds = rawMeds.length > 0
      ? rawMeds.map((m) => {
        const medName = String(m.medicineName || m.name || m.medicine?.name || '').trim()
        const strength = String(m.strength || m.power || '').trim()
        const catalogMatch = Array.isArray(medsCatalog) && medsCatalog.length > 0 && medName
          ? medsCatalog.find((item) => {
            const sameName = String(item.name || item.medicineName || '').trim().toLowerCase() === medName.toLowerCase()
            const sameStrength = !strength || String(item.strength || '').trim().toLowerCase() === strength.toLowerCase()
            return sameName && sameStrength
          })
          : null
        const rawPrice = m.unitPrice ?? m.UnitPrice ?? m.price ?? m.sellingPrice
        let resolvedPrice = rawPrice != null && rawPrice !== '' ? String(rawPrice) : ''
        if (!resolvedPrice && catalogMatch) {
          const catalogPrice = catalogMatch.unitPrice ?? catalogMatch.sellingPrice
          if (catalogPrice != null && catalogPrice !== '') resolvedPrice = String(catalogPrice)
        }
        const hasItemGst = (m.gst ?? m.GST ?? m.gstRate ?? m.GSTRate ?? m.gstPercentage ?? m.GSTPercentage ?? m.taxRate ?? m.TaxRate ?? m.gstApplicable ?? m.GstApplicable ?? m.GSTApplicable) != null
        return {
          ...newMedicine(),
          medicineId: m.medicineId ?? m.MedicineId ?? null,
          instructions: m.instructions || '',
          medicineName: medName,
          strength,
          availableStock:
            (m.availableStock ?? m.AvailableStock ?? catalogMatch?.availableStock ?? catalogMatch?.stock) != null
              ? Math.max(0, Number(m.availableStock ?? m.AvailableStock ?? catalogMatch?.availableStock ?? catalogMatch?.stock))
              : null,
          quantity: String(m.remainingQuantity ?? m.quantity ?? m.prescribedQuantity ?? ''),
          unitPrice: resolvedPrice,
          ...normalizeMedicineGst(hasItemGst ? m : (catalogMatch || m), defaultGstRate),
          days: String(m.durationDays ?? m.days ?? '1'),
          morning: String(m.morning ?? ''),
          afternoon: String(m.afternoon ?? ''),
          evening: String(m.evening ?? ''),
        }
      })
      : [newMedicine()]

    const restoredPhotoUrl = String(
      record.photoUrl || record.prescriptionPhotoUrl || record.attachmentUrl || ''
    ).trim()

    if (asDraftId) saveActiveDraftId(asDraftId)
    const nextDraft = {
      ...latest.current,
      ...(asPrescriptionId ? { prescriptionId: String(asPrescriptionId) } : { prescriptionId: '' }),
      ...(asDraftId ? { draftId: String(asDraftId) } : {}),
      billId: record.billId ? String(record.billId) : latest.current.billId,
      photo: null,
      photoUrl: restoredPhotoUrl,
      patient: { ...latest.current.patient, ...mappedPatient },
      medicines: mappedMeds,
    }
    change(nextDraft)
    return nextDraft
  }, [change])

  const [availableMeds, setAvailableMeds] = useState([])
  const [availableStrengths, setAvailableStrengths] = useState([])
  const [availablePatients, setAvailablePatients] = useState([])
  const [patientSearchQuery, setPatientSearchQuery] = useState('')
  const [patientDropdownOpen, setPatientDropdownOpen] = useState(false)
  const [patientFocusedIndex, setPatientFocusedIndex] = useState(-1)
  const [patientLoading, setPatientLoading] = useState(false)
  const [patientLoadError, setPatientLoadError] = useState('')
  const [activeAutocompleteRow, setActiveAutocompleteRow] = useState(null)
  const [focusedOptionIndex, setFocusedOptionIndex] = useState(-1)
  const [activeStrengthRow, setActiveStrengthRow] = useState(null)
  const [focusedStrengthIndex, setFocusedStrengthIndex] = useState(-1)
  const stockRequestRef = useRef({})
  const stockWarningOpenRef = useRef(false)
  const [rowStockState, setRowStockState] = useState({})
  const [stockWarningModal, setStockWarningModal] = useState(null)
  const catalogLoadedRef = useRef(false)
  const loadedRecordKeyRef = useRef(null)
  const availablePatientsRef = useRef([])
  const availableMedsRef = useRef([])
  const patientMatches = patientDropdownOpen ? filterPatientMatches(patientSearchQuery, availablePatients) : []
  const showPatientDropdown = patientDropdownOpen && (patientMatches.length > 0 || patientLoading || Boolean(patientLoadError))

  useEffect(() => {
    availablePatientsRef.current = availablePatients
  }, [availablePatients])

  useEffect(() => {
    availableMedsRef.current = availableMeds
  }, [availableMeds])

  useEffect(() => {
    function handleClickOutside(event) {
      if (!event.target.closest('.rx-autocomplete-wrapper')) {
        setActiveAutocompleteRow(null)
        setFocusedOptionIndex(-1)
        setActiveStrengthRow(null)
        setFocusedStrengthIndex(-1)
        setPatientDropdownOpen(false)
        setPatientFocusedIndex(-1)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  function stepUrl(step = 'patient', targetDraft = null) {
    const refDraft = targetDraft || latest.current
    const query = new URLSearchParams()
    if (step === 'medicines') query.set('step', 'medicines')
    if (step === 'payment') query.set('step', 'payment')
    if (refDraft?.prescriptionId) query.set('rxId', String(refDraft.prescriptionId))
    else if (refDraft?.draftId) query.set('draftId', String(refDraft.draftId))
    const qs = query.toString()
    return qs ? `/pharmacist/dispensing?${qs}` : '/pharmacist/dispensing'
  }

  function selectPatientOption(patient) {
    if (!patient) return
    change((current) => ({
      ...current,
      patient: {
        ...current.patient,
        patientId: String(patient.id),
        patientName: patient.name || '',
        patientPhone: patient.phoneNumber || current.patient.patientPhone || '',
        patientAge: patient.age !== '' ? patient.age : current.patient.patientAge || '',
        patientGender: patient.gender || current.patient.patientGender || '',
      },
    }))
    setPatientSearchQuery('')
    setPatientDropdownOpen(false)
    setPatientFocusedIndex(-1)
    setError('')
  }

  function clearSelectedPatient() {
    change((current) => ({
      ...current,
      patient: {
        ...current.patient,
        patientId: '',
        patientName: '',
        patientPhone: '',
        patientAge: '',
        patientGender: '',
      },
    }))
    setPatientSearchQuery('')
    setPatientFocusedIndex(-1)
    setError('')
  }

  function getMatchingMedicines(queryStr) {
    return filterMedicineMatches(queryStr, availableMeds)
  }

  function getMatchingStrengths(queryStr, currentMedicineName) {
    return filterStrengthMatches(queryStr, availableStrengths, currentMedicineName, availableMeds)
  }

  const fetchRowAvailableStock = useCallback(async (rowKey, medicine = {}) => {
    const medId = medicine?.medicineId != null && medicine.medicineId !== '' ? String(medicine.medicineId) : ''
    const medName = String(medicine?.name ?? medicine?.medicineName ?? '').trim()
    const medStrength = String(medicine?.strength ?? '').trim().toLowerCase()

    const reqId = (stockRequestRef.current[rowKey] || 0) + 1
    stockRequestRef.current[rowKey] = reqId

    if (!medId && !medName) {
      setRowStockState((prev) => ({
        ...prev,
        [rowKey]: { status: 'idle', value: null, error: '' },
      }))
      return
    }

    setRowStockState((prev) => ({
      ...prev,
      [rowKey]: { status: 'loading', value: null, error: '' },
    }))

    try {
      const response = await getInventoryStockDetails(
        { pageNumber: 1, pageSize: 50, ...(medName ? { search: medName } : {}) },
        { authRole: 'pharmacist', cache: 'no-store', maxRetries: 0 }
      )
      if (stockRequestRef.current[rowKey] !== reqId) return

      const rows = Array.isArray(response?.data)
        ? response.data
        : Array.isArray(response?.Data)
          ? response.Data
          : Array.isArray(response?.items)
            ? response.items
            : null
      if (!Array.isArray(rows)) {
        throw new Error('Unexpected inventory response format.')
      }

      const byId = medId
        ? rows.find((item) => String(item?.medicineId ?? item?.MedicineId ?? '') === medId)
        : null
      const byExactName = !byId && medName
        ? rows.find((item) => {
            const itemName = String(item?.medicineName ?? item?.MedicineName ?? item?.name ?? item?.Name ?? '').trim().toLowerCase()
            const itemStrength = String(item?.strength ?? item?.Strength ?? '').trim().toLowerCase()
            return itemName === medName.toLowerCase() && (!medStrength || itemStrength === medStrength)
          })
        : null
      const match = byId || byExactName
      let confirmedStock = 0
      if (match) {
        const raw = match?.availableStock ?? match?.AvailableStock ?? match?.currentStock ?? match?.CurrentStock
        if (raw === undefined || raw === null || raw === '' || !Number.isFinite(Number(raw))) {
          throw new Error('Inventory response did not include available stock.')
        }
        confirmedStock = Math.max(0, Number(raw))
      }

      setRowStockState((prev) => ({
        ...prev,
        [rowKey]: { status: 'loaded', value: confirmedStock, error: '' },
      }))
      change((current) => ({
        ...current,
        medicines: current.medicines.map((item) =>
          item.key === rowKey ? { ...item, availableStock: confirmedStock } : item
        ),
      }))
    } catch (err) {
      if (stockRequestRef.current[rowKey] !== reqId) return
      const message = err?.message || 'Unable to fetch available stock.'
      setRowStockState((prev) => ({
        ...prev,
        [rowKey]: { status: 'error', value: null, error: message },
      }))
      change((current) => ({
        ...current,
        medicines: current.medicines.map((item) =>
          item.key === rowKey ? { ...item, availableStock: null } : item
        ),
      }))
    }
  }, [change])

  function selectMedicineOption(rowKey, medicine) {
    const eligibility = resolveEligibleBatchForMedicine(medicine)
    if (!eligibility.eligible) {
      setError(eligibility.reason)
      showToast(eligibility.reason, 'error')
      setActiveAutocompleteRow(null)
      setFocusedOptionIndex(-1)
      return
    }
    if (eligibility.reason) {
      setNotice(eligibility.reason)
    } else {
      setError('')
    }
    const defaultGstRate = resolveDefaultGstRate()
    change((current) => ({
      ...current,
      medicines: current.medicines.map((item) => {
        if (item.key !== rowKey) return item
        let updated = updateMedicine(item, 'medicineName', medicine.name)
        if (medicine.strength) {
          updated = updateMedicine(updated, 'strength', medicine.strength)
        }
        if (medicine.unitPrice !== '' && medicine.unitPrice != null) {
          updated = updateMedicine(updated, 'unitPrice', String(medicine.unitPrice))
        }
        const nextStock = medicine.availableStock ?? medicine.stock
        return {
          ...updated,
          medicineId: medicine.medicineId ?? null,
          availableStock: nextStock != null && Number.isFinite(Number(nextStock)) ? Math.max(0, Number(nextStock)) : 0,
          gstUserToggled: false,
          ...normalizeMedicineGst(medicine, defaultGstRate),
        }
      })
    }))
    setActiveAutocompleteRow(null)
    setFocusedOptionIndex(-1)
    fetchRowAvailableStock(rowKey, medicine)
  }

  function selectStrengthOption(rowKey, strengthItem) {
    const strengthVal = typeof strengthItem === 'string' ? strengthItem : strengthItem.strength
    const defaultGstRate = resolveDefaultGstRate()
    change((current) => ({
      ...current,
      medicines: current.medicines.map((item) => {
        if (item.key !== rowKey) return item
        const preservedGst = item.gstUserToggled
          ? { gstApplicable: item.gstApplicable, gstRate: item.gstRate, gstUserToggled: true }
          : item.medicineName?.trim()
            ? normalizeMedicineGst(item, defaultGstRate)
            : { gstApplicable: false, gstRate: '0', gstUserToggled: false }
        let updated = updateMedicine(item, 'strength', strengthVal)
        let matchFound = false
        if (item.medicineName && Array.isArray(availableMeds)) {
          const match = availableMeds.find((m) =>
            String(m.name || m.medicineName || '').trim().toLowerCase() === item.medicineName.trim().toLowerCase() &&
            String(m.strength || m.power || '').trim().toLowerCase() === strengthVal.trim().toLowerCase()
          )
          if (match) {
            matchFound = true
            updated.medicineId = match.medicineId ?? null
            const matchedStock = match.availableStock ?? match.stock
            updated.availableStock = matchedStock != null && Number.isFinite(Number(matchedStock)) ? Math.max(0, Number(matchedStock)) : 0
            Object.assign(updated, normalizeMedicineGst(match, defaultGstRate), { gstUserToggled: false })
            const price = match.sellingPrice || match.unitPrice || match.price || match.costPrice
            if (price != null && price !== '') {
              updated = updateMedicine(updated, 'unitPrice', String(price))
            }
          }
        }
        if (!matchFound) {
          Object.assign(updated, preservedGst)
        }
        return updated
      })
    }))
    setActiveStrengthRow(null)
    setFocusedStrengthIndex(-1)
    const activeRow = latest.current?.medicines?.find((item) => item.key === rowKey)
    if (activeRow?.medicineName?.trim()) {
      fetchRowAvailableStock(rowKey, {
        medicineId: activeRow.medicineId,
        name: activeRow.medicineName,
        strength: strengthVal,
      })
    }
  }

  const requestedRxId = params.get('rxId') || ''
  const requestedDraftId = params.get('draftId') || ''

  // Record hydration does not wait for optional autocomplete catalogs.
  useEffect(() => {
    let active = true
    const controller = new AbortController()
    const options = { signal: controller.signal, maxRetries: 0 }
    const id = requestedRxId || requestedDraftId || readSavedActiveDraftId()
    const recordKey = requestedRxId ? 'rx:' + id : id ? 'draft:' + id : 'new'
    if (loadedRecordKeyRef.current === recordKey && !recordRetry) return
    async function loadRecord() {
      setRecordLoadError('')
      setLoading(Boolean(id))
      try {
        if (id) {
          let response
          if (requestedRxId) {
            try { response = await getDispensingPrescriptionDetails(id, options) }
            catch (error) {
              if (![404, 405].includes(error.status)) throw error
              response = await getPharmacyPrescription(id, options)
            }
          } else response = await getDispensingDraft(id, options)
          if (!active) return
          const record = response?.data?.prescription || response?.data || response?.prescription || response
          if (!record || !(record.id || record.draftId || record.prescriptionId)) throw new Error('The server did not return the requested prescription draft.')
          if (!requestedRxId && isSubmittedDraft(record)) {
            saveActiveDraftId('')
            if (requestedDraftId) throw new Error('This draft has already been submitted. Open Saved References to view it, or choose New Prescription to add medicines to a new prescription.')
            change(newPrescription())
            loadedRecordKeyRef.current = 'new'
            setNotice('The previous prescription was already submitted. A new prescription is ready.')
            return
          }
          applyLoadedRecord(record, { ...(requestedRxId ? { asPrescriptionId: id } : { asDraftId: id }), patientsCatalog: availablePatientsRef.current, medsCatalog: availableMedsRef.current })
        }
        if (active) loadedRecordKeyRef.current = recordKey
      } catch (error) {
        if (active && !controller.signal.aborted) setRecordLoadError(error.message || 'Unable to load prescription. Retry when the server is available.')
      } finally { if (active) setLoading(false) }
    }
    Promise.resolve().then(() => { if (active) loadRecord() })
    return () => { active = false; controller.abort() }
  }, [requestedRxId, requestedDraftId, recordRetry, applyLoadedRecord, change])

  // Load one bounded suggestion page only when the medicine step is opened.
  useEffect(() => {
    if ((!medicinesStep && !payment) || catalogLoadedRef.current) return
    let active = true
    const controller = new AbortController()
    Promise.resolve().then(async () => {
      if (!active) return
      setCatalogLoading(true)
      setCatalogError('')
      const options = { signal: controller.signal, maxRetries: 0 }
      listMedicineStrengths(options).then(strengths => {
        if (active) setAvailableStrengths(previous => extractUniqueStrengths(availableMedsRef.current, strengths || previous))
      }).catch(() => { /* Medicine names/strengths from the medicine response remain usable. */ })
      try {
        await fetchAvailableMedicines(options, medicines => {
          if (!active) return
          setAvailableMeds(previous => {
            const merged = new Map(medicines.map(item => [String(item.medicineId) + '|' + item.name + '|' + item.strength, item]))
            for (const item of previous) merged.set(String(item.medicineId) + '|' + item.name + '|' + item.strength, item)
            return [...merged.values()].slice(-500)
          })
          setAvailableStrengths(previous => extractUniqueStrengths(medicines, previous))
        })
        if (active) catalogLoadedRef.current = true
      } catch (error) {
        if (active && !controller.signal.aborted) setCatalogError(error.message || 'Unable to load medicines.')
      } finally { if (active) setCatalogLoading(false) }
    })
    return () => { active = false; controller.abort() }
  }, [medicinesStep, payment, catalogRetry])

  const medicineSearchQuery = activeAutocompleteRow ? draft.medicines.find(row => row.key === activeAutocompleteRow)?.medicineName?.trim() || '' : ''
  useEffect(() => {
    if (!medicineSearchQuery || !medicinesStep) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setMedicineSearchLoading(true)
      try {
        const matches = await fetchAvailableMedicines({ signal: controller.signal, maxRetries: 0 }, null, medicineSearchQuery)
        if (controller.signal.aborted) return
        setCatalogError('')
        setAvailableMeds(previous => {
          const merged = new Map(previous.map(item => [String(item.medicineId) + '|' + item.name + '|' + item.strength, item]))
          for (const item of matches) merged.set(String(item.medicineId) + '|' + item.name + '|' + item.strength, item)
          return [...merged.values()].slice(-500)
        })
        setAvailableStrengths(previous => extractUniqueStrengths(matches, previous))
      } catch (error) { if (!controller.signal.aborted) setCatalogError(error.message || 'Unable to search medicines.') }
      finally { if (!controller.signal.aborted) setMedicineSearchLoading(false) }
    }, 250)
    return () => { clearTimeout(timer); controller.abort() }
  }, [medicineSearchQuery, medicinesStep, catalogRetry])

  useEffect(() => {
    if (!medicinesStep) return
    const rows = latest.current?.medicines || []
    for (const row of rows) {
      const hasMed = Boolean(String(row.medicineName || '').trim() || row.medicineId)
      if (!hasMed) continue
      const existing = rowStockState[row.key]
      if (!existing || existing.status === 'idle') {
        fetchRowAvailableStock(row.key, {
          medicineId: row.medicineId,
          name: row.medicineName,
          strength: row.strength,
        })
      }
    }
    // Only trigger when entering medicinesStep or loading a draft record
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medicinesStep, draft.draftId, draft.prescriptionId])

  useEffect(() => {
    let timer
    const handleSync = () => {
      catalogLoadedRef.current = false
      clearTimeout(timer)
      timer = setTimeout(() => {
        setCatalogRetry(value => value + 1)
        const rows = latest.current?.medicines || []
        for (const row of rows) {
          if (String(row.medicineName || '').trim() || row.medicineId) {
            fetchRowAvailableStock(row.key, {
              medicineId: row.medicineId,
              name: row.medicineName,
              strength: row.strength,
            })
          }
        }
      }, 250)
    }
    window.addEventListener('pms:medicines-updated', handleSync)
    window.addEventListener('pms:stock-updated', handleSync)
    return () => { clearTimeout(timer); window.removeEventListener('pms:medicines-updated', handleSync); window.removeEventListener('pms:stock-updated', handleSync) }
  }, [fetchRowAvailableStock])

  useEffect(() => {
    const refreshSavedList = () => setReferencesRefreshToken((v) => v + 1)
    window.addEventListener('pms:prescriptions-updated', refreshSavedList)
    window.addEventListener('pms:dispensing-updated', refreshSavedList)
    return () => {
      resumeAbortRef.current?.abort()
      window.removeEventListener('pms:prescriptions-updated', refreshSavedList)
      window.removeEventListener('pms:dispensing-updated', refreshSavedList)
    }
  }, [])

  useEffect(() => {
    if (!patientDropdownOpen) return
    const q = patientSearchQuery.trim()

    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      setPatientLoading(true)
      try {
        const fetched = await fetchAvailablePatients(q, { signal: controller.signal })
        if (controller.signal.aborted) return
        setPatientLoadError('')
        if (fetched.length > 0) {
          setAvailablePatients((prev) => {
            const merged = new Map(prev.map((p) => [p.id, p]))
            for (const item of fetched) merged.set(item.id, item)
            return Array.from(merged.values()).sort((a, b) => a.name.localeCompare(b.name))
          })
        }
      } catch (err) {
        if (!controller.signal.aborted && !isAbortError(err)) {
          setPatientLoadError(err?.message || 'Unable to search patients.')
        }
      } finally {
        if (!controller.signal.aborted) setPatientLoading(false)
      }
    }, 250)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [patientSearchQuery, patientDropdownOpen])

  async function attachPhoto(file) {
    if (!file) return
    setError('')
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) { setError('Choose a JPG, PNG, or WebP image smaller than 10 MB.'); return }
    setPhotoLoading(true)
    const url = URL.createObjectURL(file)
    try {
      const image = new Image()
      image.src = url
      await image.decode()
      change((current) => ({ ...current, photo: file }))
      stopCamera()

      // If server draft exists, immediately sync photo to server API
      if (latest.current.draftId) {
        try {
          await uploadDraftPrescriptionPhoto(latest.current.draftId, file)
        } catch { /* ignore background draft photo sync failure */ }
      }
    } catch { setError('The selected file could not be opened as an image.') }
    finally { URL.revokeObjectURL(url); setPhotoLoading(false) }
  }

  function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) { nativeCamera.current.click(); return }
    openCamera(facing)
  }

  function findStockWarnings(medicines = []) {
    const warnings = []
    for (const row of medicines) {
      const medName = String(row?.medicineName || '').trim()
      if (!medName) continue
      const state = rowStockState[row.key]
      if (state?.status === 'loading' || state?.status === 'error') continue
      const available = state?.status === 'loaded'
        ? state.value
        : resolveRowAvailableStock(row, availableMeds)
      if (available == null || !Number.isFinite(Number(available))) continue
      const addRaw = String(row?.quantity ?? '').trim()
      if (addRaw === '') continue
      const addNum = Number(addRaw)
      if (!Number.isInteger(addNum) || addNum <= 0) continue
      if (addNum > Number(available)) {
        warnings.push({
          key: row.key,
          medicineName: medName,
          strength: String(row?.strength || '').trim(),
          availableStock: Number(available),
          addStock: addNum,
          updatedStock: Number(available) + addNum,
        })
      }
    }
    return warnings
  }

  function closeStockWarning() {
    stockWarningOpenRef.current = false
    setStockWarningModal(null)
  }

  useEffect(() => {
    if (!stockWarningModal) return undefined
    const handleEsc = (e) => {
      if (e.key === 'Escape') closeStockWarning()
    }
    window.addEventListener('keydown', handleEsc)
    return () => window.removeEventListener('keydown', handleEsc)
  }, [stockWarningModal])

  async function saveDraft({ skipStockWarning = false } = {}) {
    if (inFlight.current) return
    const current = latest.current
    try {
      validatePatientSelection(current.patient, { requirePhone: true })
      if (medicinesStep) {
        dispensingDraftPayload(current, { patientOnly: false, availableMeds })
      }
    } catch (validationErr) {
      setError(validationErr.message || 'Please fix validation errors before saving.')
      return
    }
    if (medicinesStep && !skipStockWarning) {
      const warnings = findStockWarnings(current.medicines)
      if (warnings.length > 0) {
        if (!stockWarningOpenRef.current) {
          stockWarningOpenRef.current = true
          setStockWarningModal({ items: warnings, action: 'saveDraft' })
        }
        return
      }
    }
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const payload = dispensingDraftPayload(current, { patientOnly: !medicinesStep, availableMeds })
      let draftId = current.draftId
      if (draftId) {
        await updateDispensingDraft(draftId, payload)
      } else {
        const created = await createDispensingDraft(payload)
        const id = created?.draftId || created?.id || created?.data?.draftId || created?.data?.id
        if (!id) throw new Error('Server did not return a draft ID.')
        if (id) {
          draftId = String(id)
          change((prev) => ({ ...prev, draftId }))
        }
      }
      if (draftId) saveActiveDraftId(draftId)
      if (draftId && current.photo instanceof File) {
        try {
          await uploadDraftPrescriptionPhoto(draftId, current.photo)
        } catch (photoErr) {
          console.warn('Draft photo upload warning:', photoErr.message)
        }
      }
      setNotice('Draft saved to server.')
      showToast('Draft saved successfully.')
      window.dispatchEvent(new CustomEvent('pms:prescriptions-updated'))
    } catch (failure) {
      setError(failure.message || 'Unable to save draft.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function proceed(event, { skipStockWarning = false } = {}) {
    event?.preventDefault?.()
    if (inFlight.current) return
    let current = latest.current
    try {
      if (!current.prescriptionId) {
        validatePatientSelection(current.patient, { requireDoctorAndPhone: true })
      }
      validateMedicineExpiry(current.medicines, availableMeds)
      if (!current.prescriptionId) {
        dispensingDraftPayload(current, { availableMeds })
      }
    } catch (validationErr) {
      const msg = validationErr.message || 'Unable to prepare this prescription for payment.'
      setError(msg)
      showToast(msg, 'error')
      return
    }
    if (medicinesStep && !current.prescriptionId && !skipStockWarning) {
      const warnings = findStockWarnings(current.medicines)
      if (warnings.length > 0) {
        if (!stockWarningOpenRef.current) {
          stockWarningOpenRef.current = true
          setStockWarningModal({ items: warnings, action: 'proceed' })
        }
        return
      }
    }
    inFlight.current = true
    setBusy(true)
    setError('')
    stopCamera()
    try {
      const payload = current.prescriptionId ? null : dispensingDraftPayload(current, { availableMeds })

      // 1. Save and submit only when no prescription has already been created.
      if (!current.prescriptionId) {
        let draftId = current.draftId
        if (!draftId) {
          const created = await createDispensingDraft(payload)
          draftId = savedRecord(created, 'draft').id
          current = { ...current, draftId }
          change(current)
          saveActiveDraftId(draftId)
        } else {
          saveActiveDraftId(draftId)
          await updateDispensingDraft(draftId, payload)
        }
        const submitted = await submitDispensingDraft(draftId)
        const prescription = savedRecord(submitted, 'prescription')
        current = { ...current, prescriptionId: prescription.id }
        saveActiveDraftId('')
        change(current)
      }

      const rxId = Number(current.prescriptionId)
      if (!rxId || !Number.isInteger(rxId) || rxId <= 0) {
        throw new Error('Valid prescription ID was not found to proceed with dispensing and billing.')
      }

      // Read fresh server state before writing, and reconcile errors before billing.
      await ensureDispensed({
        prescriptionId: rxId,
        read: async () => {
          const options = { cache: 'no-store', dedupe: false, maxRetries: 0 }
          try { return await getDispensingPrescriptionDetails(rxId, options) }
          catch (error) {
            if (![404, 405].includes(error.status)) throw error
            return getPharmacyPrescription(rxId, options)
          }
        },
        dispense: (payload) => dispensePrescription(payload, { maxRetries: 0 }),
      })
      // 6. Only then call POST /api/pharmacy/generate-bill
      if (!current.billId) {
        const bill = savedRecord(await pharmacistPrescriptionApi.bill({ prescriptionId: rxId, discount: 0, medicineTaxes: current.medicines.map((row) => ({ medicineId: Number(row.medicineId), gstApplicable: Boolean(row.gstApplicable), gstRate: Number(row.gstRate || 0) })) }), 'bill')
        const rawAmount = bill.totalAmount ?? bill.grandTotal ?? bill.amount ?? bill.total
        const validAmount = rawAmount != null && Number.isFinite(Number(rawAmount)) && Number(rawAmount) >= 0
        current = { ...current, billId: bill.id, billAmount: validAmount ? Number(rawAmount) : null }
        change(current)
      }

      // 7. Attach photo to prescription on server if photo exists
      if (current.photo instanceof File && current.prescriptionId) {
        try {
          await uploadPrescriptionPhoto(current.prescriptionId, current.photo)
        } catch (photoErr) {
          console.warn('Prescription photo upload warning:', photoErr.message)
        }
      }

      if (current.billId) {
        saveActiveDraftId('')
        window.dispatchEvent(new CustomEvent('pms:prescriptions-updated'))
        showToast('Prescription dispensed and bill generated! Redirecting to Bills & Payments...')
        navigate(`/pharmacist/bills?billId=${current.billId}`)
        return
      }
      saveActiveDraftId('')
      window.dispatchEvent(new CustomEvent('pms:prescriptions-updated'))
      navigate('/pharmacist/bills')
    } catch (failure) {
      const msg = failure.message || 'Unable to prepare this prescription for payment.'
      setError(msg)
      showToast(msg, 'error')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function nextStep(event) {
    if (medicinesStep) return proceed(event)
    event.preventDefault()
    if (inFlight.current) return
    setError('')
    try {
      validatePatientSelection(latest.current.patient, { requireDoctorAndPhone: true })
    } catch (validationErr) {
      setError(validationErr.message)
      return
    }
    inFlight.current = true
    setBusy(true)
    stopCamera()
    try {
      // Save draft to server
      const payload = dispensingDraftPayload(latest.current, { patientOnly: true, availableMeds })
      let nextDraftId = latest.current.draftId
      if (nextDraftId) {
        await updateDispensingDraft(nextDraftId, payload)
      } else {
        const created = await createDispensingDraft(payload)
        const id = created?.draftId || created?.id || created?.data?.draftId || created?.data?.id
        if (!id) throw new Error('Server did not return a draft ID.')
        nextDraftId = String(id)
        change((prev) => ({ ...prev, draftId: nextDraftId }))
      }
      saveActiveDraftId(nextDraftId)
      loadedRecordKeyRef.current = `draft:${nextDraftId}`
      window.dispatchEvent(new CustomEvent('pms:prescriptions-updated'))
      navigate(stepUrl('medicines', { ...latest.current, draftId: nextDraftId }))
    } catch (failure) {
      setError(failure.message || 'Unable to save draft.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function pay(event) {
    event.preventDefault()
    if (inFlight.current || latest.current.paymentComplete) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const current = latest.current
      if (!current.billId || current.billAmount == null || !Number.isFinite(current.billAmount)) throw new Error('A confirmed bill is required before recording payment.')
      if (current.paymentMethod !== 'Cash' && !current.transactionReference.trim()) throw new Error('Enter the confirmed payment transaction reference.')

      if (current.paymentMethod === 'Cash') {
        await recordManualCashPayment({
          billId: current.billId,
          amount: current.billAmount,
          paymentMethod: 'Cash',
          paymentMode: 'Cash',
          notes: `Dispensing cash payment for prescription ${current.prescriptionId || ''}`,
          clientRequestId: `${current.requestId}:payment`,
        })
      } else {
        await pharmacistPrescriptionApi.pay({
          prescriptionId: current.prescriptionId,
          billId: current.billId,
          amount: current.billAmount,
          paymentMethod: current.paymentMethod,
          paymentMode: current.paymentMethod,
          transactionReference: current.transactionReference.trim(),
          clientRequestId: `${current.requestId}:payment`,
        })
      }

      const completed = { ...current, paymentComplete: true }
      change(completed)
      window.dispatchEvent(new CustomEvent('pms:prescriptions-updated'))
      showToast('Payment recorded successfully!')
    } catch (failure) {
      setError(failure.message || 'Unable to record payment.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function startNew() {
    if (!draft.paymentComplete && (draft.patient.patientName || draft.photo || draft.medicines.some((row) => row.medicineName)) && !await confirmAction('Start a new prescription? Save your draft first to keep unfinished changes.', { title: 'New Prescription', confirmLabel: 'Continue' })) return
    saveActiveDraftId('')
    loadedRecordKeyRef.current = 'new'
    change(newPrescription())
    stopCamera()
    setPatientSearchQuery('')
    setPatientDropdownOpen(false)
    setError('')
    setNotice('')
    setRecordLoadError('')
    setLoading(false)
    navigate('/pharmacist/dispensing')
  }

  const resumeSavedDraft = useCallback(async (targetDraftId) => {
    const cleanId = String(targetDraftId || '').trim()
    if (!cleanId) return
    resumeAbortRef.current?.abort()
    const controller = new AbortController()
    resumeAbortRef.current = controller
    setResumingDraftId(cleanId)
    setError('')
    try {
      const response = await getDispensingDraft(cleanId, { signal: controller.signal })
      if (controller.signal.aborted) return
      const latestDraft = response?.data || response || {}
      const resolvedId = String(latestDraft.draftId || latestDraft.id || cleanId)
      const statusLower = String(latestDraft.status || '').trim().toLowerCase()
      const linkedRxId = latestDraft.prescriptionId || latestDraft.submittedPrescriptionId
      const linkedBillId = latestDraft.billId || latestDraft.invoiceId
      if (linkedRxId || linkedBillId || statusLower === 'submitted' || statusLower === 'completed') {
        showToast('This prescription has already been submitted and is read-only.', 'info')
        setReferencesRefreshToken((v) => v + 1)
        return
      }
      const nextDraftState = applyLoadedRecord(latestDraft, {
        asDraftId: resolvedId,
        patientsCatalog: availablePatientsRef.current,
        medsCatalog: availableMedsRef.current,
      })
      if (!nextDraftState) throw new Error('Unable to restore the selected draft.')
      loadedRecordKeyRef.current = `draft:${resolvedId}`
      const hasMedicines = nextDraftState.medicines.some((m) => String(m.medicineName || '').trim())
      setReferencesOpen(false)
      setNotice(`Resumed saved draft #${resolvedId}.`)
      showToast(`Draft #${resolvedId} restored.`)
      navigate(stepUrl(hasMedicines ? 'medicines' : 'patient', nextDraftState))
    } catch (failure) {
      if (!controller.signal.aborted && !isAbortError(failure)) {
        const msg = failure?.message || 'Unable to load the selected draft.'
        setError(msg)
        showToast(msg, 'error')
      }
    } finally {
      if (!controller.signal.aborted) setResumingDraftId('')
    }
  }, [applyLoadedRecord, navigate, showToast])

  function showReferences() {
    setReferencesOpen((prev) => !prev)
  }

  function patientField(key, label, type = 'text', extra = {}) {
    return <label className="rx-field" key={key}><span>{label}{extra.required ? ' *' : ''}</span><input name={key} type={type} value={draft.patient[key]} onChange={(event) => change((current) => ({ ...current, patient: { ...current.patient, [key]: event.target.value } }))} {...extra} /></label>
  }

  function medicinePagination() {
    return pageCount > 1 ? <nav className="rx-pagination" aria-label="Medicine pages"><button type="button" disabled={busy || visiblePage === 0} onClick={() => setMedicinePage(visiblePage - 1)}>Previous</button><span>Page {visiblePage + 1} / {pageCount}</span><button type="button" disabled={busy || visiblePage === pageCount - 1} onClick={() => setMedicinePage(visiblePage + 1)}>Next</button></nav> : null
  }

  return <PharmacistLayout activeLabel="Dispensing">
    <div className="rx-workspace">
      <header className="rx-heading"><div><p className="rx-breadcrumb">Pharmacist / Dispensing</p><h1>{payment ? 'Payment & Billing' : 'New Prescription & Medicines'}</h1><p>{payment ? 'Review the bill and record the confirmed payment.' : 'Add patient details, attach the prescription, and enter medicines as prescribed.'}</p></div><div className="rx-heading-actions"><button type="button" disabled={busy} onClick={startNew}>New Prescription</button><button type="button" className={referencesOpen ? 'is-active' : undefined} aria-expanded={referencesOpen} onClick={showReferences}><FiClock /><span>Saved References</span></button></div></header>
      <ol className="rx-stepper" aria-label="Prescription progress">{['Patient & Prescription', 'Add Medicines', 'Payment'].map((label, index) => <li key={label} className={(index === activeStep) ? 'is-active' : ''} aria-current={(index === activeStep) ? 'step' : undefined} onClick={() => {
        if (index === 0) navigate(stepUrl('patient'))
        else if (index === 1) {
          try {
            validatePatientSelection(latest.current.patient, { requireDoctorAndPhone: true })
            setError('')
            navigate(stepUrl('medicines'))
          } catch (validationErr) {
            setError(validationErr.message)
          }
        } else if (index === 2) {
          if (draft.billId) navigate(`/pharmacist/bills?billId=${draft.billId}`)
          else navigate('/pharmacist/bills')
        }
      }} style={{ cursor: 'pointer' }}><b>{index + 1}</b>{label}</li>)}</ol>
      {error ? <p className="rx-message rx-error" role="alert">{error}</p> : null}
      {notice ? <p className="rx-message" role="status">{notice}</p> : null}
      <SavedReferencesPanel
        open={referencesOpen}
        onClose={() => setReferencesOpen(false)}
        onResumeDraft={resumeSavedDraft}
        resumingDraftId={resumingDraftId}
        refreshToken={referencesRefreshToken}
        currency={currency}
        showToast={showToast}
      />
      {(medicinesStep || payment) && (catalogLoading || (medicineSearchQuery && medicineSearchLoading)) && <p role="status">Loading medicine suggestions... You can continue editing. Type a name or code to search the server.</p>}
      {(medicinesStep || payment) && catalogError && <p role="alert">{catalogError} <button type="button" onClick={() => setCatalogRetry(value => value + 1)}>Retry medicines</button></p>}
      {loading ? <p role="status">Loading prescription draft...</p> : recordLoadError ? <section className="rx-card" role="alert"><p>{recordLoadError}</p><button type="button" onClick={() => setRecordRetry(value => value + 1)}>Retry draft</button></section> : draft.paymentComplete ? <section className="rx-card rx-complete"><FiCheckCircle /><h2>Payment recorded successfully!</h2><p><span>Bill ID</span>: <span translate="no">{draft.billId}</span></p><strong>{currency(amountDue)}</strong><p>{draft.photo ? 'Your prescription photo is saved on this device for reference.' : 'Your prescription has been saved.'}</p><div className="rx-heading-actions"><Link to="/pharmacist/bills">View Bills</Link><button className="rx-primary" type="button" onClick={startNew}>New Prescription</button></div></section> : payment ? <form className="rx-payment-grid" onSubmit={pay}>
        <section className="rx-card"><h2><FiFileText />Bill Summary</h2><p translate="no">{draft.patient.patientName} · {draft.patient.patientPhone}</p><p><span>Bill ID</span>: <span translate="no">{draft.billId}</span></p><div className="rx-summary-lines">{draft.medicines.slice(visiblePage * 3, visiblePage * 3 + 3).map((row, localIndex) => <div key={row.key}><span translate="no">{row.medicineName}</span><span>{row.quantity} × {currency(Number(row.unitPrice))}</span><strong>{currency(totals.baseLines[visiblePage * 3 + localIndex])}</strong></div>)}</div>{medicinePagination()}<div className="rx-totals"><span>Medicine Subtotal: {currency(totals.subtotal)}</span><span>Discount: {currency(totals.discount)}</span><span>Taxable Amount: {currency(totals.taxableAmount)}</span><span>GST (Consolidated): {currency(totals.gst)}</span><strong>Grand Total</strong><strong>{currency(amountDue)}</strong></div>{amountDue !== totals.amount ? <p>The final amount is calculated by the billing service.</p> : null}</section>
        <section className="rx-card"><h2><FiCreditCard />Payment</h2><fieldset disabled={busy}><label className="rx-field"><span>Payment Method</span><select value={draft.paymentMethod} onChange={(event) => change((current) => ({ ...current, paymentMethod: event.target.value }))}>{['Cash', 'UPI', 'Card'].map((method) => <option key={method} value={method}>{method}</option>)}</select></label>{draft.paymentMethod !== 'Cash' ? <label className="rx-field"><span>Transaction Reference *</span><input required value={draft.transactionReference} onChange={(event) => change((current) => ({ ...current, transactionReference: event.target.value }))} /></label> : null}<p>Record payment only after cash is received or the card / UPI transaction is confirmed.</p><div className="rx-payment-amount">{currency(amountDue)}</div><button className="rx-primary" type="submit">{busy ? 'Recording payment...' : 'Confirm Payment'}</button></fieldset><button disabled={busy} type="button" onClick={() => navigate('/pharmacist/dispensing?step=medicines')}>Back to Prescription</button></section>
      </form> : <form onSubmit={nextStep} noValidate>
        {locked ? <p className="rx-message">Prescription saved. Review the details below or continue to payment. Start a new prescription to change medicines.</p> : null}
        {!medicinesStep && <div className="rx-details-grid">
          <section className="rx-card"><h2><FiUser />Patient Details</h2><fieldset disabled={busy || locked}><div className="rx-patient-grid">
            <div className="rx-field rx-patient-search-field">
              <span>Select Pharmacy Patient</span>
              <div className="rx-autocomplete-wrapper">
                <input
                  type="search"
                  autoComplete="off"
                  placeholder={patientLoading ? 'Loading pharmacy patients...' : 'Search by name, ID, or 10-digit number'}
                  value={patientSearchQuery}
                  onFocus={() => {
                    setPatientDropdownOpen(true)
                    setPatientFocusedIndex(-1)
                  }}
                  onClick={() => setPatientDropdownOpen(true)}
                  onChange={(event) => {
                    setPatientSearchQuery(event.target.value)
                    setPatientDropdownOpen(true)
                    setPatientFocusedIndex(-1)
                  }}
                  onKeyDown={(event) => {
                    if (!patientDropdownOpen || patientMatches.length === 0) {
                      if (event.key === 'ArrowDown' && availablePatients.length > 0) {
                        setPatientDropdownOpen(true)
                      }
                      return
                    }
                    if (event.key === 'ArrowDown') {
                      event.preventDefault()
                      setPatientFocusedIndex((prev) => (prev + 1) % patientMatches.length)
                    } else if (event.key === 'ArrowUp') {
                      event.preventDefault()
                      setPatientFocusedIndex((prev) => (prev - 1 + patientMatches.length) % patientMatches.length)
                    } else if (event.key === 'Enter' && patientFocusedIndex >= 0 && patientFocusedIndex < patientMatches.length) {
                      event.preventDefault()
                      selectPatientOption(patientMatches[patientFocusedIndex])
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      setPatientDropdownOpen(false)
                      setPatientFocusedIndex(-1)
                    }
                  }}
                />
                {showPatientDropdown && (
                  <ul className="rx-autocomplete-dropdown rx-patient-dropdown" role="listbox" aria-label="Pharmacy patients">
                    {patientMatches.map((patient, pIdx) => {
                      const isFocused = pIdx === patientFocusedIndex
                      return (
                        <li
                          key={patient.id}
                          role="option"
                          aria-selected={isFocused}
                          className={`rx-autocomplete-item ${isFocused ? 'is-focused' : ''}`}
                          onMouseDown={(e) => {
                            e.preventDefault()
                            selectPatientOption(patient)
                          }}
                          onMouseEnter={() => setPatientFocusedIndex(pIdx)}
                        >
                          <div className="rx-autocomplete-main">
                            <span className="rx-autocomplete-name">
                              {highlightMatch(patient.name, patientSearchQuery)}
                            </span>
                            {patient.phoneNumber ? (
                              <span className="rx-autocomplete-category">{highlightMatch(patient.phoneNumber, patientSearchQuery)}</span>
                            ) : null}
                          </div>
                          <div className="rx-autocomplete-details">
                            <span className="rx-autocomplete-strength">ID #{patient.id}</span>
                            {patient.age ? <span className="rx-autocomplete-stock">{patient.age}y{patient.gender ? ` · ${patient.gender}` : ''}</span> : null}
                          </div>
                        </li>
                      )
                    })}
                    {patientMatches.length === 0 && patientLoading ? (
                      <li className="rx-autocomplete-item"><span className="rx-autocomplete-category">Searching patients...</span></li>
                    ) : null}
                    {patientMatches.length === 0 && !patientLoading && patientLoadError ? (
                      <li className="rx-autocomplete-item"><span className="rx-autocomplete-category">{patientLoadError}</span></li>
                    ) : null}
                  </ul>
                )}
              </div>
              {draft.patient.patientId ? (
                <div className="rx-selected-patient-pill">
                  <span>Selected Patient: <strong translate="no">{draft.patient.patientName || 'Patient'}</strong> (ID #{draft.patient.patientId})</span>
                  {!locked && <button type="button" className="rx-clear-patient-btn" onClick={clearSelectedPatient}>Clear</button>}
                </div>
              ) : patientLoadError ? (
                <small className="rx-error">{patientLoadError}</small>
              ) : null}
            </div>
            {patientField('patientName', 'Patient Name', 'text', { required: true, maxLength: 150 })}
            {patientField('patientPhone', 'Phone Number', 'tel', { required: true, inputMode: 'numeric', maxLength: 10, pattern: '[0-9]{10}', placeholder: 'Enter 10-digit mobile number' })}
            {patientField('patientAge', 'Age', 'number', { min: 0, max: 130, step: 1 })}
            <label className="rx-field"><span>Gender</span><select value={draft.patient.patientGender} onChange={(event) => change((current) => ({ ...current, patient: { ...current.patient, patientGender: event.target.value } }))}><option value="">Select</option>{['Female', 'Male', 'Other'].map((gender) => <option key={gender} value={gender}>{gender}</option>)}</select></label>
            {patientField('doctorName', 'Doctor Name (optional)', 'text', { maxLength: 150 })}
            {patientField('prescriptionDate', 'Prescription Date', 'date', { required: true })}
            <label className="rx-field rx-notes-field"><span>Notes</span><textarea rows={2} maxLength={2000} value={draft.patient.notes} onChange={(event) => change((current) => ({ ...current, patient: { ...current.patient, notes: event.target.value } }))} /></label>
          </div></fieldset></section>
          <section className="rx-card rx-photo-card"><h2><FiCamera />Prescription Photo</h2><div className="rx-camera-frame"><video ref={attachVideo} autoPlay muted playsInline hidden={!cameraActive} />{!cameraActive && (draft.photo ? <Photo file={draft.photo} /> : resolveSafeAttachmentUrl(draft.photoUrl, API_ASSET_BASE_URL) ? <img src={resolveSafeAttachmentUrl(draft.photoUrl, API_ASSET_BASE_URL)} alt="Saved prescription attachment" /> : <div className="rx-camera-empty"><FiCamera /><strong>Capture a prescription photo</strong><p>Use the camera or upload an image for reference.</p></div>)}{cameraActive ? <span className="rx-camera-ready">Camera ready</span> : null}</div>
            <div className="rx-photo-actions">{cameraActive ? <><button className="rx-primary" type="button" onClick={capturePhoto}><FiCamera />Capture Photo</button><button type="button" onClick={() => { const next = facing === 'environment' ? 'user' : 'environment'; setFacing(next); openCamera(next) }}><FiRefreshCw />Switch Camera</button><button type="button" onClick={stopCamera}>Cancel</button></> : <><button type="button" disabled={busy || locked || cameraStarting || photoLoading} onClick={startCamera}><FiCamera />{cameraStarting ? 'Opening camera...' : (draft.photo || draft.photoUrl) ? 'Retake' : 'Take Photo'}</button><button type="button" disabled={busy || locked || photoLoading} onClick={() => upload.current.click()}><FiUpload />Upload Image</button>{(draft.photo || draft.photoUrl) ? <button type="button" disabled={busy || locked} aria-label="Remove prescription photo" onClick={() => change((current) => ({ ...current, photo: null, photoUrl: '' }))}><FiTrash2 /></button> : null}</>}</div>
            {!locked ? <PhoneCaptureLink key={draft.draftId || 'new'} draftId={draft.draftId} onPhoto={(file) => change((current) => ({ ...current, photo: file }))} /> : null}
            <input ref={upload} hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { attachPhoto(event.target.files?.[0]); event.target.value = '' }} /><input ref={nativeCamera} hidden type="file" accept="image/*" capture="environment" onChange={(event) => { attachPhoto(event.target.files?.[0]); event.target.value = '' }} />
            {cameraError ? <p className="rx-error" role="alert">{cameraError}</p> : null}{draft.photo ? <p className="rx-attached"><FiCheckCircle /><span translate="no">{draft.photo.name}</span></p> : draft.photoUrl ? <p className="rx-attached"><FiCheckCircle /><span>Saved prescription attachment restored from server.</span></p> : null}<small>Photos are saved on this device with the prescription reference. JPG, PNG or WebP, up to 10 MB.</small>
          </section>
        </div>}
        {medicinesStep && (!draft.patient.patientName.trim() ? (
          <div className="rx-message rx-error rx-patient-banner" role="alert">
            <span>Please select a patient before adding or dispensing medicines.</span>
            <button type="button" onClick={() => navigate(stepUrl('patient'))}>Select Patient</button>
          </div>
        ) : (
          <div className="rx-message rx-patient-banner" role="status">
            <span><FiUser /> <strong translate="no">{draft.patient.patientName}</strong>{draft.patient.patientId ? <> · Patient ID: <strong>#{draft.patient.patientId}</strong></> : null}{draft.patient.patientPhone ? ` · ${draft.patient.patientPhone}` : ''}{draft.patient.doctorName ? ` · Dr. ${draft.patient.doctorName}` : ''}</span>
            {!locked && <button type="button" disabled={busy} onClick={() => navigate(stepUrl('patient'))}>Change Patient</button>}
          </div>
        ))}
        {medicinesStep && <section className="rx-card rx-medicines"><header><div><h2><FiFileText />Add Medicines Manually</h2><p>Select medicines, review available stock, and enter stock quantities to add.</p></div><button type="button" disabled={busy || locked} onClick={() => { change((current) => ({ ...current, medicines: [...current.medicines, newMedicine()] })); setMedicinePage(Math.floor(draft.medicines.length / 3)) }}><FiPlus />Add Medicine</button></header>
          <fieldset disabled={busy || locked}><div className="rx-table-scroll"><table className="rx-stock-table"><thead><tr>{['Medicine Name', 'Strength', 'Available Stock', 'Add Stock', 'Unit Price', 'Amount', 'Actions'].map((heading) => <th key={heading}>{heading}</th>)}</tr></thead><tbody>{draft.medicines.slice(visiblePage * 3, visiblePage * 3 + 3).map((row, localIndex) => {
            const index = visiblePage * 3 + localIndex
            const isThisRowActive = activeAutocompleteRow === row.key
            const rowMatches = isThisRowActive ? getMatchingMedicines(row.medicineName) : []
            const showDropdown = isThisRowActive && rowMatches.length > 0
            const hasMedicineName = Boolean(String(row.medicineName || '').trim())
            const stockState = rowStockState[row.key] || { status: hasMedicineName ? 'idle' : 'idle', value: null, error: '' }
            const isStockLoading = stockState.status === 'loading'
            const isStockError = stockState.status === 'error'
            const isStockLoaded = stockState.status === 'loaded'
            const availableStock = isStockLoaded
              ? stockState.value
              : (hasMedicineName && stockState.status === 'idle' ? resolveRowAvailableStock(row, availableMeds) : null)
            const addStockRaw = String(row.quantity ?? '').trim()
            const addStockNum = addStockRaw === '' ? NaN : Number(addStockRaw)
            const isValidAddStock = Number.isInteger(addStockNum) && addStockNum > 0
            const addStockError = addStockRaw !== '' && !isValidAddStock ? 'Enter a whole number greater than 0.' : ''
            const unitPriceRaw = String(row.unitPrice ?? '').trim()
            const unitPriceNum = unitPriceRaw === '' ? NaN : Number(unitPriceRaw)
            const unitPriceError = unitPriceRaw !== '' && (!Number.isFinite(unitPriceNum) || unitPriceNum < 0) ? 'Unit price cannot be negative.' : ''
            const updatedStockPreview = !isStockLoading && !isStockError && availableStock != null && isValidAddStock ? availableStock + addStockNum : null

            return <tr key={row.key}>
              <td className="rx-med-name-cell">
                <div className="rx-autocomplete-wrapper">
                  <input
                    aria-label={`medicineName ${index + 1}`}
                    type="text"
                    required
                    maxLength={200}
                    autoComplete="off"
                    placeholder="Enter medicine name"
                    value={row.medicineName}
                    onFocus={() => {
                      setActiveAutocompleteRow(row.key)
                      setActiveStrengthRow(null)
                      setFocusedOptionIndex(-1)
                    }}
                    onClick={() => {
                      setActiveAutocompleteRow(row.key)
                      setActiveStrengthRow(null)
                    }}
                    onKeyDown={(event) => {
                      if (!showDropdown || rowMatches.length === 0) {
                        if (event.key === 'ArrowDown' && availableMeds.length > 0) {
                          setActiveAutocompleteRow(row.key)
                        }
                        return
                      }
                      if (event.key === 'ArrowDown') {
                        event.preventDefault()
                        setFocusedOptionIndex((prev) => (prev + 1) % rowMatches.length)
                      } else if (event.key === 'ArrowUp') {
                        event.preventDefault()
                        setFocusedOptionIndex((prev) => (prev - 1 + rowMatches.length) % rowMatches.length)
                      } else if (event.key === 'Enter') {
                        if (focusedOptionIndex >= 0 && focusedOptionIndex < rowMatches.length) {
                          event.preventDefault()
                          selectMedicineOption(row.key, rowMatches[focusedOptionIndex])
                        }
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        setActiveAutocompleteRow(null)
                        setFocusedOptionIndex(-1)
                      }
                    }}
                    onChange={(event) => {
                      const val = event.target.value
                      const defaultGstRate = resolveDefaultGstRate()
                      setActiveAutocompleteRow(row.key)
                      setFocusedOptionIndex(-1)
                      let matchedPrice = null
                      let matchedStrength = null
                      let matchedId = null
                      let matchedStock = null
                      let catalogGst = null
                      if (val.trim() && Array.isArray(availableMeds) && availableMeds.length > 0) {
                        const match = availableMeds.find((m) => String(m.name || m.medicineName || '').trim().toLowerCase() === val.trim().toLowerCase())
                        if (match) {
                          matchedId = match.medicineId ?? null
                          const rawStock = match.availableStock ?? match.stock
                          matchedStock = rawStock != null && Number.isFinite(Number(rawStock)) ? Math.max(0, Number(rawStock)) : 0
                          catalogGst = { ...normalizeMedicineGst(match, defaultGstRate), gstUserToggled: false }
                          matchedPrice = match.sellingPrice || match.unitPrice || match.price || match.costPrice
                          matchedStrength = match.strength || match.power || match.dosageForm
                        } else {
                          matchedStock = 0
                        }
                      }
                      change((current) => ({
                        ...current,
                        medicines: current.medicines.map((medicine) => {
                          if (medicine.key !== row.key) return medicine
                          const fallbackGst = !val.trim()
                            ? { gstApplicable: false, gstRate: '0', gstUserToggled: false }
                            : medicine.gstUserToggled
                              ? { gstApplicable: medicine.gstApplicable, gstRate: medicine.gstRate, gstUserToggled: true }
                              : { gstApplicable: defaultGstRate > 0, gstRate: String(defaultGstRate), gstUserToggled: false }
                          const nextGst = catalogGst || fallbackGst
                          let updated = updateMedicine(medicine, 'medicineName', val)
                          if (matchedPrice != null && matchedPrice !== '') updated = updateMedicine(updated, 'unitPrice', String(matchedPrice))
                          if (matchedStrength) updated = updateMedicine(updated, 'strength', String(matchedStrength))
                          return { ...updated, medicineId: matchedId, availableStock: null, ...nextGst }
                        })
                      }))
                      if (!val.trim()) {
                        stockRequestRef.current[row.key] = (stockRequestRef.current[row.key] || 0) + 1
                        setRowStockState((prev) => ({ ...prev, [row.key]: { status: 'idle', value: null, error: '' } }))
                      } else if (matchedId || matchedStock != null) {
                        fetchRowAvailableStock(row.key, {
                          medicineId: matchedId,
                          name: val.trim(),
                          strength: matchedStrength || '',
                        })
                      } else {
                        stockRequestRef.current[row.key] = (stockRequestRef.current[row.key] || 0) + 1
                        setRowStockState((prev) => ({ ...prev, [row.key]: { status: 'idle', value: null, error: '' } }))
                      }
                    }}
                  />
                  {showDropdown && (
                    <ul className="rx-autocomplete-dropdown" role="listbox" id={`rx-med-list-${row.key}`}>
                      {rowMatches.map((med, mIdx) => {
                        const isFocused = mIdx === focusedOptionIndex
                        return (
                          <li
                            key={med.id || med.name || mIdx}
                            role="option"
                            aria-selected={isFocused}
                            className={`rx-autocomplete-item ${isFocused ? 'is-focused' : ''}`}
                            onMouseDown={(e) => {
                              e.preventDefault()
                              selectMedicineOption(row.key, med)
                            }}
                            onMouseEnter={() => setFocusedOptionIndex(mIdx)}
                          >
                            <div className="rx-autocomplete-main">
                              <span className="rx-autocomplete-name">
                                {highlightMatch(med.name, row.medicineName)}
                              </span>
                              {med.category ? <span className="rx-autocomplete-category">{med.category}</span> : null}
                            </div>
                            <div className="rx-autocomplete-details">
                              {med.strength ? <span className="rx-autocomplete-strength">{med.strength}</span> : null}
                              {med.unitPrice ? <span className="rx-autocomplete-price">₹{med.unitPrice}</span> : null}
                              {!resolveEligibleBatchForMedicine(med).eligible ? (
                                <span className="rx-autocomplete-stock is-low" style={{ color: '#dc2626', background: '#fef2f2', borderRadius: '999px', padding: '1px 7px' }}>
                                  Expired
                                </span>
                              ) : null}
                              {med.stock != null ? (
                                <span className={`rx-autocomplete-stock ${med.stock <= 5 ? 'is-low' : ''}`}>
                                  {med.stock > 0 ? `${med.stock} in stock` : 'Out of stock'}
                                </span>
                              ) : null}
                            </div>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>
              </td>
              <td className="rx-strength-cell">
                <div className="rx-autocomplete-wrapper">
                  <input
                    aria-label={`strength ${index + 1}`}
                    type="text"
                    maxLength={100}
                    autoComplete="off"
                    placeholder="Strength"
                    value={row.strength}
                    onFocus={() => {
                      setActiveStrengthRow(row.key)
                      setActiveAutocompleteRow(null)
                      setFocusedStrengthIndex(-1)
                    }}
                    onClick={() => {
                      setActiveStrengthRow(row.key)
                      setActiveAutocompleteRow(null)
                    }}
                    onKeyDown={(event) => {
                      const query = (row.strength || '').trim()
                      const strengthMatches = activeStrengthRow === row.key ? getMatchingStrengths(query, row.medicineName) : []
                      const showStrengthDropdown = activeStrengthRow === row.key && strengthMatches.length > 0
                      if (!showStrengthDropdown || strengthMatches.length === 0) {
                        if (event.key === 'ArrowDown' && availableStrengths.length > 0) {
                          setActiveStrengthRow(row.key)
                        }
                        return
                      }
                      if (event.key === 'ArrowDown') {
                        event.preventDefault()
                        setFocusedStrengthIndex((prev) => (prev + 1) % strengthMatches.length)
                      } else if (event.key === 'ArrowUp') {
                        event.preventDefault()
                        setFocusedStrengthIndex((prev) => (prev - 1 + strengthMatches.length) % strengthMatches.length)
                      } else if (event.key === 'Enter') {
                        if (focusedStrengthIndex >= 0 && focusedStrengthIndex < strengthMatches.length) {
                          event.preventDefault()
                          selectStrengthOption(row.key, strengthMatches[focusedStrengthIndex])
                        }
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        setActiveStrengthRow(null)
                        setFocusedStrengthIndex(-1)
                      }
                    }}
                    onChange={(event) => {
                      const val = event.target.value
                      const defaultGstRate = resolveDefaultGstRate()
                      setActiveStrengthRow(row.key)
                      setFocusedStrengthIndex(-1)
                      change((current) => ({
                        ...current,
                        medicines: current.medicines.map((medicine) => {
                          if (medicine.key !== row.key) return medicine
                          const preservedGst = medicine.gstUserToggled
                            ? { gstApplicable: medicine.gstApplicable, gstRate: medicine.gstRate, gstUserToggled: true }
                            : medicine.medicineName?.trim()
                              ? normalizeMedicineGst(medicine, defaultGstRate)
                              : { gstApplicable: false, gstRate: '0', gstUserToggled: false }
                          let updated = updateMedicine(medicine, 'strength', val)
                          let matchFound = false
                          if (medicine.medicineName && Array.isArray(availableMeds)) {
                            const match = availableMeds.find((m) =>
                              String(m.name || m.medicineName || '').trim().toLowerCase() === medicine.medicineName.trim().toLowerCase() &&
                              String(m.strength || m.power || '').trim().toLowerCase() === val.trim().toLowerCase()
                            )
                            if (match) {
                              matchFound = true
                              updated.medicineId = match.medicineId ?? null
                              const rawStock = match.availableStock ?? match.stock
                              updated.availableStock = rawStock != null && Number.isFinite(Number(rawStock)) ? Math.max(0, Number(rawStock)) : 0
                              Object.assign(updated, normalizeMedicineGst(match, defaultGstRate), { gstUserToggled: false })
                              const price = match.sellingPrice || match.unitPrice || match.price || match.costPrice
                              if (price != null && price !== '') {
                                updated = updateMedicine(updated, 'unitPrice', String(price))
                              }
                            }
                          }
                          if (!matchFound) {
                            updated.availableStock = medicine.medicineName?.trim() ? 0 : null
                            Object.assign(updated, preservedGst)
                          }
                          return updated
                        })
                      }))
                    }}
                  />
                  {(() => {
                    const query = (row.strength || '').trim()
                    const strengthMatches = activeStrengthRow === row.key ? getMatchingStrengths(query, row.medicineName) : []
                    if (!(activeStrengthRow === row.key && strengthMatches.length > 0)) return null
                    return (
                      <ul className="rx-autocomplete-dropdown rx-strength-dropdown" role="listbox" id={`rx-strength-list-${row.key}`}>
                        {strengthMatches.map((item, sIdx) => {
                          const isFocused = sIdx === focusedStrengthIndex
                          return (
                            <li
                              key={`${item.strength}-${sIdx}`}
                              role="option"
                              aria-selected={isFocused}
                              className={`rx-autocomplete-item ${isFocused ? 'is-focused' : ''}`}
                              onMouseDown={(e) => {
                                e.preventDefault()
                                selectStrengthOption(row.key, item)
                              }}
                              onMouseEnter={() => setFocusedStrengthIndex(sIdx)}
                            >
                              <div className="rx-autocomplete-main">
                                <span className="rx-autocomplete-name">
                                  {highlightMatch(item.strength, row.strength)}
                                </span>
                                {item.isSpecific ? (
                                  <span className="rx-autocomplete-category" style={{ color: '#168250', fontWeight: 600 }}>
                                    {row.medicineName ? `Available for ${row.medicineName}` : 'Uploaded'}
                                  </span>
                                ) : null}
                              </div>
                              <div className="rx-autocomplete-details">
                                {item.unitPrice ? <span className="rx-autocomplete-price">₹{item.unitPrice}</span> : null}
                                <span className="rx-autocomplete-strength">{item.strength}</span>
                              </div>
                            </li>
                          )
                        })}
                      </ul>
                    )
                  })()}
                </div>
              </td>
              <td className="rx-stock-cell" aria-readonly="true">
                {!hasMedicineName ? (
                  <span aria-label={`Available stock ${index + 1}`} className="rx-stock-badge is-empty" title="Select a medicine to fetch available stock">
                    —
                  </span>
                ) : isStockLoading ? (
                  <span aria-label={`Available stock ${index + 1}`} className="rx-stock-loading" role="status">
                    <FiRefreshCw className="rx-spin" aria-hidden="true" />
                    Loading...
                  </span>
                ) : isStockError ? (
                  <span aria-label={`Available stock ${index + 1}`} className="rx-stock-error" role="alert" title={stockState.error}>
                    <span>Stock error</span>
                    <button
                      type="button"
                      className="rx-stock-retry"
                      onClick={() => fetchRowAvailableStock(row.key, { medicineId: row.medicineId, name: row.medicineName, strength: row.strength })}
                    >
                      Retry
                    </button>
                  </span>
                ) : (
                  <span
                    aria-label={`Available stock ${index + 1}`}
                    className={`rx-stock-badge ${availableStock <= 0 ? 'is-zero' : availableStock <= 5 ? 'is-low' : 'is-ok'}`}
                    title={availableStock <= 0 ? 'No existing stock in pharmacy inventory' : `${availableStock} units available in pharmacy inventory`}
                  >
                    {availableStock ?? 0}
                  </span>
                )}
              </td>
              <td className="rx-add-stock-cell">
                <input
                  aria-label={`Add stock ${index + 1}`}
                  type="number"
                  required
                  min={1}
                  step={1}
                  placeholder="0"
                  value={row.quantity}
                  onKeyDown={(e) => { if (e.key === '-' || e.key === 'e' || e.key === 'E') e.preventDefault() }}
                  onChange={(event) => {
                    const val = event.target.value
                    if (val !== '' && Number(val) < 0) return
                    change((current) => ({
                      ...current,
                      medicines: current.medicines.map((medicine) => {
                        if (medicine.key !== row.key) return medicine
                        return updateMedicine(medicine, 'quantity', val)
                      })
                    }))
                  }}
                />
                {addStockError ? (
                  <small className="rx-cell-error" role="alert">{addStockError}</small>
                ) : updatedStockPreview != null ? (
                  <small className="rx-stock-preview" aria-label={`Updated stock preview ${index + 1}`}>
                    New stock: <strong>{updatedStockPreview}</strong>
                  </small>
                ) : null}
              </td>
              <td className="rx-unit-price-cell">
                <input
                  aria-label={`unitPrice ${index + 1}`}
                  type="number"
                  required
                  min={0}
                  step={0.01}
                  placeholder="0.00"
                  value={row.unitPrice}
                  onKeyDown={(e) => { if (e.key === '-' || e.key === 'e' || e.key === 'E') e.preventDefault() }}
                  onChange={(event) => {
                    const val = event.target.value
                    if (val !== '' && Number(val) < 0) return
                    change((current) => ({
                      ...current,
                      medicines: current.medicines.map((medicine) => {
                        if (medicine.key !== row.key) return medicine
                        return updateMedicine(medicine, 'unitPrice', val)
                      })
                    }))
                  }}
                />
                {unitPriceError ? <small className="rx-cell-error" role="alert">{unitPriceError}</small> : null}
              </td>
              <td className="rx-line-amount">
                <div className="rx-amount-controls">
                  <label className="rx-gst-toggle">
                    <input
                      type="checkbox"
                      checked={Boolean(row.gstApplicable)}
                      onChange={(e) => {
                        const checked = e.target.checked
                        const defaultGstRate = resolveDefaultGstRate()
                        change((current) => ({
                          ...current,
                          medicines: current.medicines.map((m) => {
                            if (m.key !== row.key) return m
                            const rateNum = Number(m.gstRate || 0)
                            return { ...m, gstApplicable: checked, gstUserToggled: true, ...(checked && (!Number.isFinite(rateNum) || rateNum <= 0) ? { gstRate: String(defaultGstRate) } : {}) }
                          })
                        }))
                      }}
                    />
                    <span>GST</span>
                  </label>
                  <input
                    className="rx-gst-rate-input"
                    aria-label={`GST rate row ${index + 1}`}
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    disabled={!row.gstApplicable}
                    value={row.gstRate ?? '0'}
                    onChange={(e) => change((current) => ({ ...current, medicines: current.medicines.map((m) => m.key === row.key ? { ...m, gstRate: e.target.value, gstUserToggled: true } : m) }))}
                  />
                </div>
                <div className="rx-amount-summary">
                  <span className="rx-line-total">{currency(totals.baseLines[index])}</span>
                </div>
              </td>
              <td>
                <button
                  type="button"
                  aria-label={`Remove medicine ${index + 1}`}
                  disabled={draft.medicines.length === 1}
                  onClick={() => {
                    stockRequestRef.current[row.key] = (stockRequestRef.current[row.key] || 0) + 1
                    setRowStockState((prev) => {
                      const next = { ...prev }
                      delete next[row.key]
                      return next
                    })
                    change((current) => ({ ...current, medicines: current.medicines.filter((medicine) => medicine.key !== row.key) }))
                  }}
                >
                  <FiTrash2 />
                </button>
              </td>
            </tr>
          })}</tbody></table></div></fieldset>
          {medicinePagination()}<p className="rx-dose-note">Updated stock preview shows Available Stock + Add Stock. Amount is calculated automatically as Add Stock × Unit Price.</p><div className="rx-totals"><span>Medicines: {draft.medicines.length}</span><span>Total stock added: {totals.quantity}</span><span>Medicine Subtotal: {currency(totals.subtotal)}</span><span>Discount: {currency(totals.discount)}</span><span>Taxable Amount: {currency(totals.taxableAmount)}</span><span>GST (Consolidated): {currency(totals.gst)}</span><strong>Grand Total: {currency(totals.amount)}</strong></div>
        </section>}
        <footer className="rx-footer"><p><FiCreditCard />{medicinesStep ? 'Next: payment method and billing' : 'Next: add medicines and stock quantities'}</p><div>{medicinesStep ? <button type="button" disabled={busy} onClick={() => navigate(stepUrl('patient'))}>Back</button> : null}<button type="button" disabled={busy || photoLoading} onClick={() => saveDraft()}>Save Draft</button><button className="rx-primary" type="submit" disabled={busy || cameraActive || photoLoading}>{busy ? 'Please wait...' : medicinesStep ? 'Proceed to Payment' : 'Next: Add Medicines'}<FiArrowRight /></button></div></footer>
      </form>}
      {stockWarningModal ? (
        <div className="rx-ref-modal-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) closeStockWarning() }}>
          <div className="rx-ref-modal rx-stock-warning-modal" role="alertdialog" aria-modal="true" aria-labelledby="rx-stock-warning-title" aria-describedby="rx-stock-warning-desc">
            <div className="rx-stock-warning-header">
              <span className="rx-stock-warning-icon" aria-hidden="true">⚠</span>
              <div>
                <h3 id="rx-stock-warning-title">Stock Quantity Warning</h3>
                <p id="rx-stock-warning-desc">The quantity you are adding is greater than the currently available stock. Do you want to continue?</p>
              </div>
            </div>
            <div className="rx-stock-warning-list">
              {stockWarningModal.items.map((item) => (
                <div className="rx-stock-warning-item" key={item.key}>
                  <strong className="rx-stock-warning-med">
                    {item.medicineName}{item.strength ? ` (${item.strength})` : ''}
                  </strong>
                  <dl className="rx-stock-warning-metrics">
                    <div>
                      <dt>Currently Available Stock</dt>
                      <dd>{item.availableStock}</dd>
                    </div>
                    <div>
                      <dt>Additional Stock Entered</dt>
                      <dd>{item.addStock}</dd>
                    </div>
                    <div>
                      <dt>Updated Stock Preview</dt>
                      <dd className="is-updated">{item.updatedStock}</dd>
                    </div>
                  </dl>
                </div>
              ))}
            </div>
            <div className="rx-stock-warning-actions">
              <button type="button" className="pms-btn pms-btn-secondary" onClick={closeStockWarning}>
                Cancel
              </button>
              <button
                type="button"
                className="pms-btn pms-btn-primary"
                onClick={() => {
                  const action = stockWarningModal.action
                  closeStockWarning()
                  if (action === 'saveDraft') saveDraft({ skipStockWarning: true })
                  else proceed(null, { skipStockWarning: true })
                }}
              >
                Continue
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  </PharmacistLayout>
}

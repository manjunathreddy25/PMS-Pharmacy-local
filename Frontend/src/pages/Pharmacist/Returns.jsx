import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { FiPlus, FiRefreshCw, FiRotateCcw, FiTrash2 } from 'react-icons/fi'
import { getPatientCompleteHistory, getBill, pharmacistReturnsApi } from '../../config/api'
import PharmacistLayout from './PharmacistLayout'
import { useToast } from '../../components/ToastProvider'
import {
  extractPatientDetailsFromLookup,
  formatConditionLabel,
  isReturnApproved,
  matchingReturnMedicine,
  medicineIdentity,
  medicineOptions,
  newReturnLine,
  normalizeReturnPhone,
  parseReturnOptions,
  patientReturnPayload,
  returnList,
  returnMedicineLabel,
  returnPayload,
  returnedRecord,
} from './returnsModel'
import { getPharmacistDashboardPreferences } from './Settings/pharmacistSettingsStorage'
import './Returns.css'
import ReturnSecondCheck from './ReturnSecondCheck'
import { assertReturnBillSettled } from './returnBillSettlement'
import { returnActionTarget, returnSubmissionNotice, returnCapabilities, canManageReturn } from './returnStockUpdate'

function isAbortError(err) {
  return (
    err?.name === 'AbortError' ||
    err?.code === 20 ||
    err?.isCanceled === true ||
    /aborted|canceled/i.test(err?.message || '')
  )
}

function classifyError(err, fallback = 'An unexpected error occurred.') {
  if (!err) return null
  if (isAbortError(err)) return { type: 'canceled', isAbort: true, message: '' }
  const status = err.status || err.response?.status
  const rawMsg = String(err.message || '')
  if (status === 400 || /400|bad request|invalid request/i.test(rawMsg)) {
    return { type: '400', status: 400, message: rawMsg || 'Invalid return request. Please check the provided information.' }
  }
  if (status === 401 || /401|unauthorized/i.test(rawMsg)) {
    return { type: '401', status: 401, message: 'Your session has expired. Please log in again to continue.' }
  }
  if (status === 403 || /403|forbidden|access denied/i.test(rawMsg)) {
    return { type: '403', status: 403, message: 'Access denied for this pharmacist account. Verify your permissions and branch assignment.' }
  }
  if (status === 404 || /404|not found/i.test(rawMsg)) {
    return { type: '404', status: 404, message: rawMsg || 'The requested returns service endpoint was not found on the server (404).' }
  }
  if (status === 500 || status === 502 || status === 503 || /500|502|503|internal server error/i.test(rawMsg)) {
    return { type: '500', status: status || 500, message: `Server error (${status || 500}). The backend service encountered an issue. Please retry.` }
  }
  if (/network|failed to fetch|unable to connect/i.test(rawMsg)) {
    return { type: 'network', message: 'Unable to connect to the server. Check your connection and retry.' }
  }
  return { type: 'general', status, message: rawMsg || fallback }
}

export default function Returns() {
  const { showToast } = useToast()
  const [tab, setTab] = useState('new')
  const [reviewReturn, setReviewReturn] = useState(null)
  const [capabilities, setCapabilities] = useState({ canApprove: false, canCancel: false })
  const [inventory, setInventory] = useState([])
  const [batches, setBatches] = useState({})
  const [batchErrors, setBatchErrors] = useState({})
  const [medicineSearch, setMedicineSearch] = useState({})
  const [returnReasons, setReturnReasons] = useState([])
  const [conditions, setConditions] = useState([])
  const [optionsLoading, setOptionsLoading] = useState(true)
  const [optionsError, setOptionsError] = useState('')

  const [history, setHistory] = useState([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyLoaded, setHistoryLoaded] = useState(false)
  const historyLoadedRef = useRef(false)
  const [historyError, setHistoryError] = useState('')
  const [historyPage, setHistoryPage] = useState(1)
  const [historyTotalCount, setHistoryTotalCount] = useState(null)

  const [form, setForm] = useState({ patientName: '', billId: '', reason: '', patientPhone: '', notes: '', verified: false })
  const [billStatus, setBillStatus] = useState({ checking: false, verified: false, error: '', patientName: '', patientPhone: '', bill: null })
  const [phoneLookup, setPhoneLookup] = useState({ checking: false, patient: null, bills: [], searchedPhone: '', notFound: false, error: '' })
  const phoneLookupAbortRef = useRef(null)
  const [lines, setLines] = useState(() => [newReturnLine()])
  const latestLines = useRef(lines)
  const lookupAbortRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  const [error, setError] = useState('')
  const [inventoryError, setInventoryError] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const [clientPage, setClientPage] = useState(0)
  const [linePage, setLinePage] = useState(0)
  const [historyPageSize, setHistoryPageSize] = useState(() => getPharmacistDashboardPreferences().itemsPerPage)

  useEffect(() => {
    function syncPrefs() {
      setHistoryPageSize(getPharmacistDashboardPreferences().itemsPerPage)
      setClientPage(0)
    }
    window.addEventListener('pms:pharmacist-preferences-updated', syncPrefs)
    window.addEventListener('storage', syncPrefs)
    return () => {
      window.removeEventListener('pms:pharmacist-preferences-updated', syncPrefs)
      window.removeEventListener('storage', syncPrefs)
    }
  }, [])

  const medicines = medicineOptions(inventory).filter((medicine) => medicine.returnableQuantity == null || medicine.returnableQuantity > 0)
  const visibleLinePage = Math.min(linePage, Math.max(0, Math.ceil(lines.length / 3) - 1))
  const filteredHistory = history.filter((row) =>
    [row.patientName, row.patientPhone, row.medicineName, row.medicine?.name, row.billId, row.returnId, row.id].some((value) =>
      String(value ?? '').toLowerCase().includes(search.toLowerCase())
    )
  )
  const visibleHistoryPage = Math.min(clientPage, Math.max(0, Math.ceil(filteredHistory.length / historyPageSize) - 1))
  const completed = lines.every((row) => row.completed)

  function changeLines(next) {
    const value = typeof next === 'function' ? next(latestLines.current) : next
    latestLines.current = value
    setLines(value)
  }
  function updateLine(key, patch) {
    changeLines((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  // Load Return Options on component mount
  useEffect(() => {
    let active = true

    async function fetchOptions(force = false) {
      setOptionsLoading(true)
      setOptionsError('')
      try {
        const data = await pharmacistReturnsApi.options({ force })
        if (!active) return
        const parsed = parseReturnOptions(data)
        setCapabilities(current => returnCapabilities(data, current))
        setReturnReasons(parsed.reasons)
        setConditions(parsed.conditions)
        if (parsed.conditions.length > 0) {
          changeLines((curr) =>
            curr.map((row) => ({
              ...row,
              condition:
                row.condition && parsed.conditions.some((c) => c.value === row.condition)
                  ? row.condition
                  : parsed.conditions[0].value,
            }))
          )
        }
      } catch (err) {
        if (!active || isAbortError(err)) return
        const classified = classifyError(err, 'Unable to load return options.')
        setOptionsError(classified?.message || 'Unable to load return options.')
      } finally {
        if (active) setOptionsLoading(false)
      }
    }

    fetchOptions()
    return () => {
      active = false
    }
  }, [])

  // Load Return History only when history tab is active and needed
  useEffect(() => {
    if (tab !== 'history') return
    if (historyLoadedRef.current) return

    let active = true

    async function fetchHistory(pageToLoad = 1, force = false) {
      setHistoryLoading(true)
      setHistoryError('')
      try {
        const response = await pharmacistReturnsApi.history(
          { page: pageToLoad, pageSize: 20 },
          { force }
        )
        if (!active) return
        const items = returnList(response)
        setCapabilities(current => returnCapabilities(response, current))
        setHistory(items)
        const total =
          response?.totalCount ??
          response?.total ??
          response?.count ??
          response?.data?.totalCount ??
          null
        setHistoryTotalCount(total)
        setHistoryLoaded(true)
        historyLoadedRef.current = true
        setHistoryPage(pageToLoad)
        setClientPage(0)
      } catch (err) {
        if (!active || isAbortError(err)) return
        const classified = classifyError(err, 'Unable to load medicine returns.')
        setHistoryError(classified?.message || 'Unable to load return history.')
      } finally {
        if (active) setHistoryLoading(false)
      }
    }

    fetchHistory(historyPage)
    return () => {
      active = false
    }
  }, [tab, historyPage])

  async function loadHistoryDirect(pageToLoad = 1, force = true) {
    setHistoryLoading(true)
    setHistoryError('')
    try {
      const response = await pharmacistReturnsApi.history(
        { page: pageToLoad, pageSize: 20 },
        { force }
      )
      const items = returnList(response)
      setCapabilities(current => returnCapabilities(response, current))
      setHistory(items)
      const total =
        response?.totalCount ??
        response?.total ??
        response?.count ??
        response?.data?.totalCount ??
        null
      setHistoryTotalCount(total)
      setHistoryLoaded(true)
      historyLoadedRef.current = true
      setHistoryPage(pageToLoad)
      setClientPage(0)
    } catch (err) {
      if (!isAbortError(err)) {
        const classified = classifyError(err, 'Unable to load medicine returns.')
        setHistoryError(classified?.message || 'Unable to load return history.')
      }
    } finally {
      setHistoryLoading(false)
    }
  }

  async function retryOptions() {
    setOptionsLoading(true)
    setOptionsError('')
    try {
      const data = await pharmacistReturnsApi.options({ force: true })
      const parsed = parseReturnOptions(data)
      setCapabilities(current => returnCapabilities(data, current))
      setReturnReasons(parsed.reasons)
      setConditions(parsed.conditions)
      if (parsed.conditions.length > 0) {
        changeLines((curr) =>
          curr.map((row) => ({
            ...row,
            condition:
              row.condition && parsed.conditions.some((c) => c.value === row.condition)
                ? row.condition
                : parsed.conditions[0].value,
          }))
        )
      }
    } catch (err) {
      if (!isAbortError(err)) {
        const classified = classifyError(err, 'Unable to load return options.')
        setOptionsError(classified?.message || 'Unable to load return options.')
      }
    } finally {
      setOptionsLoading(false)
    }
  }

  async function handleRefresh() {
    if (tab === 'new') {
      await retryOptions()
      if (form.billId.trim()) {
        await handleBillLookup(form.billId)
      }
    } else {
      await loadHistoryDirect(historyPage, true)
    }
  }

  async function retryInventory() {
    if (!form.billId.trim()) return
    await handleBillLookup(form.billId)
  }

  function normalizePhoneDigits(raw) {
    return normalizeReturnPhone(raw)
  }

  async function handleBillLookup(billIdVal) {
    const rawBillId = String(billIdVal || '').trim()
    if (!rawBillId) {
      setBillStatus({ checking: false, verified: false, error: '', patientName: '', patientPhone: '', bill: null })
      setInventory([])
      setBatches({})
      setInventoryError('')
      return
    }

    const billNum = Number(rawBillId)
    if (!/^\d+$/.test(rawBillId) || !Number.isInteger(billNum) || billNum <= 0) {
      setBillStatus({ checking: false, verified: false, error: 'Please enter a valid numeric Bill ID.', patientName: '', patientPhone: '', bill: null })
      setInventory([])
      setBatches({})
      return
    }

    if (lookupAbortRef.current) {
      lookupAbortRef.current.abort()
    }
    const controller = new AbortController()
    lookupAbortRef.current = controller

    if (String(billStatus.bill?.billId ?? billStatus.bill?.id ?? '') !== String(billNum)) {
      changeLines([newReturnLine(conditions[0]?.value)])
      setMedicineSearch({})
      setBatches({})
      setInventory([])
    }
    setBillStatus((current) => ({ ...current, checking: true, verified: false, error: '' }))
    setInventoryError('')

    try {
      const [response, detailsResponse] = await Promise.all([
        pharmacistReturnsApi.billItems(billNum, { signal: controller.signal }),
        getBill(billNum, { signal: controller.signal, cache: 'no-store', dedupe: false, maxRetries: 0 }).catch(() => null),
      ])
      if (controller.signal.aborted) return
      assertReturnBillSettled(detailsResponse, response)
      const details = detailsResponse?.data?.bill || detailsResponse?.data || detailsResponse?.bill || detailsResponse || {}
      const detailLines = returnList(details)
      const grandTotal = Number(details.grandTotal ?? details.GrandTotal)
      const paid = Number(details.paidAmount ?? details.PaidAmount)
      const priceTotal = detailLines.reduce((sum, line) => sum + Number(line.total ?? line.Total ?? 0), 0)
      const paidRatio = Number.isFinite(paid) && Number.isFinite(grandTotal) && grandTotal > 0 ? Math.min(1, Math.max(0, paid / grandTotal)) : 1
      const discountRatio = Number.isFinite(grandTotal) && priceTotal > 0 ? Math.min(1, Math.max(0, grandTotal / priceTotal)) : 1

      const billData = response?.data ?? response
      const items = returnList(billData).map((item) => {
        const matching = detailLines.filter((line) => String(medicineIdentity(line)) === String(medicineIdentity(item)))
        const quantity = matching.reduce((sum, line) => sum + Number(line.quantity ?? line.Quantity ?? 0), 0)
        const hasTotals = matching.length > 0 && matching.every((line) => line.total != null || line.Total != null)
        const total = matching.reduce((sum, line) => sum + Number(line.total ?? line.Total ?? 0), 0)
        return { ...item, refundUnitAmount: hasTotals && quantity > 0 ? Math.round(total / quantity * discountRatio * paidRatio * 100) / 100 : null }
      })
      const pName =
        billData?.patientName ||
        billData?.patient?.name ||
        billData?.patient?.fullName ||
        billData?.bill?.patientName ||
        (items.length ? items[0]?.patientName || items[0]?.patient?.name : '') ||
        ''
      const pPhone = normalizePhoneDigits(
        billData?.patientPhone ||
        billData?.mobile ||
        billData?.phoneNumber ||
        billData?.phone ||
        billData?.bill?.patientPhone ||
        billData?.bill?.mobile ||
        billData?.patient?.patientPhone ||
        billData?.patient?.mobile ||
        billData?.patient?.phone ||
        (items.length ? items[0]?.patientPhone || items[0]?.mobile || items[0]?.patient?.patientPhone || items[0]?.patient?.mobile : '') ||
        ''
      )

      if (pName || pPhone) {
        setForm((prev) => ({
          ...prev,
          patientName: !prev.patientName || prev.patientName === billStatus.patientName ? (pName || prev.patientName) : prev.patientName,
          patientPhone: !prev.patientPhone || prev.patientPhone === billStatus.patientPhone ? (pPhone || prev.patientPhone) : prev.patientPhone,
        }))
      }

      // Group batches by medicine ID
      const batchMap = {}
      for (const original of items) {
        const options = original.originalBatchOptions || original.OriginalBatchOptions
        const expanded = Array.isArray(options) && options.length ? options.map((option) => ({ ...original, ...option, batchId: option.batchId ?? option.id ?? option.Id, batchNumber: option.batchNumber ?? option.BatchNumber, expiryDate: option.expiryDate ?? option.ExpiryDate ?? original.expiryDate, returnableQuantity: option.returnableQuantity ?? option.ReturnableQuantity ?? original.returnableQuantity ?? original.ReturnableQuantity })) : [original]
        for (const item of expanded) {
          const rawMedId = medicineIdentity(item)
          if (rawMedId == null || rawMedId === '') continue
          const mId = String(rawMedId)
          if (!batchMap[mId]) batchMap[mId] = []
          const retQty =
            item.returnableQuantity ?? item.ReturnableQuantity ??
            item.remainingReturnableQuantity ??
            item.eligibleQuantity ??
            item.availableReturnQuantity ??
            item.maxReturnableQuantity ??
            (item.soldQuantity != null && item.returnedQuantity != null
              ? Math.max(0, Number(item.soldQuantity) - Number(item.returnedQuantity))
              : (item.dispensedQuantity != null && item.returnedQuantity != null
                ? Math.max(0, Number(item.dispensedQuantity) - Number(item.returnedQuantity))
                : item.quantity))
          const batchNum = String(item.originalBatch || item.batchNumber || item.batchNo || item.batch?.batchNumber || '').trim()
          batchMap[mId].push({
            ...item,
            batchId: item.batchId ?? item.id ?? '',
            batchNumber: batchNum,
            originalBatch: batchNum,
            returnableQuantity: retQty != null && Number.isFinite(Number(retQty)) ? Number(retQty) : null,
            expiryDate: item.expiryDate || item.expiry || '',
          })
        }
      }

      const prevBillKey = String(billStatus?.bill?.billId ?? billStatus?.bill?.id ?? '')
      if (prevBillKey && prevBillKey !== String(billNum)) {
        const defaultCond = conditions[0]?.value || 'EligibleForRestocking'
        changeLines([newReturnLine(defaultCond)])
        setMedicineSearch({})
        setLinePage(0)
      }

      setInventory(items)
      setBatches(batchMap)
      setBillStatus({
        checking: false,
        verified: true,
        error: '',
        patientName: pName,
        patientPhone: pPhone,
        bill: typeof billData === 'object' && !Array.isArray(billData) ? { billId: billNum, ...billData } : { billId: billNum, items },
      })
      if (pPhone && pPhone.length === 10 && phoneLookup.searchedPhone !== pPhone) {
        handlePhoneLookup(pPhone, { autoFillBill: false })
      } else if (pName || pPhone) {
        setPhoneLookup((prev) =>
          prev.searchedPhone && prev.searchedPhone === pPhone && prev.patient
            ? prev
            : {
                ...prev,
                searchedPhone: pPhone || prev.searchedPhone,
                notFound: false,
                error: '',
                patient: {
                  ...(prev.patient || {}),
                  name: pName || prev.patient?.name || 'Patient',
                  phone: pPhone || prev.patient?.phone || '',
                },
              }
        )
      }
    } catch (failure) {
      if (isAbortError(failure)) return
      setInventory([])
      setBatches({})
      const status = failure?.status || failure?.response?.status
      const msg = String(failure?.message || '')
      let userMsg
      if (status === 404 || /not found|bill not found/i.test(msg)) {
        userMsg = 'Original bill not found in your assigned branch. Please enter a valid Pharmacy Bill ID.'
      } else if (status === 401 || /unauthorized|401/i.test(msg)) {
        userMsg = 'Your session has expired. Please log in again to continue.'
      } else if (status === 403 || /forbidden|403|access denied/i.test(msg)) {
        userMsg = 'Access denied for this pharmacist account. Verify your permissions and branch assignment.'
      } else if (status === 500 || /500|server error/i.test(msg)) {
        userMsg = 'Server error (500) while verifying bill. Please try again.'
      } else if (/network|failed to fetch|unable to connect/i.test(msg)) {
        userMsg = 'Unable to connect to the server to verify the bill.'
      } else {
        userMsg = msg || 'Unable to verify the bill.'
      }
      setBillStatus({ checking: false, verified: false, error: userMsg, patientName: '', patientPhone: '', bill: null })
    }
  }

  async function handlePhoneLookup(phoneVal, { autoFillBill = true } = {}) {
    const digits = normalizePhoneDigits(phoneVal)
    if (digits.length !== 10) {
      if (phoneLookupAbortRef.current) {
        phoneLookupAbortRef.current.abort()
      }
      setPhoneLookup({ checking: false, patient: null, bills: [], searchedPhone: '', notFound: false, error: '' })
      return
    }

    if (phoneLookupAbortRef.current) {
      phoneLookupAbortRef.current.abort()
    }
    const controller = new AbortController()
    phoneLookupAbortRef.current = controller

    setPhoneLookup((prev) => ({
      checking: true,
      patient: prev.searchedPhone === digits ? prev.patient : null,
      bills: prev.searchedPhone === digits ? prev.bills : [],
      searchedPhone: digits,
      notFound: false,
      error: '',
    }))

    try {
      const historyRes = await getPatientCompleteHistory(digits, { signal: controller.signal })
      if (controller.signal.aborted) return

      const extracted = extractPatientDetailsFromLookup({
        phone: digits,
        historyRes,
      })

      setPhoneLookup({
        checking: false,
        patient: extracted.patient,
        bills: extracted.bills,
        searchedPhone: digits,
        notFound: !extracted.found,
        error: '',
      })

      setForm((prev) => ({
        ...prev,
        patientName: extracted.patient?.name || '',
      }))

      if (autoFillBill && extracted.bills.length === 1) {
        const matchedBillId = extracted.bills[0].billId
        setForm((prev) => ({
          ...prev,
          billId: matchedBillId,
          patientName: extracted.patient?.name || prev.patientName || '',
        }))
        await handleBillLookup(matchedBillId)
      }
    } catch (err) {
      if (isAbortError(err)) return
      const status = err?.status || err?.response?.status
      const msg = String(err?.message || '')
      if (status === 404 || /not found/i.test(msg)) {
        setPhoneLookup({ checking: false, patient: null, bills: [], searchedPhone: digits, notFound: true, error: '' })
        return
      }
      const classified = classifyError(err, 'Unable to fetch patient details.')
      setPhoneLookup({
        checking: false,
        patient: null,
        bills: [],
        searchedPhone: digits,
        notFound: false,
        error: classified?.message || 'Unable to fetch patient details.',
      })
    }
  }

  function selectMedicine(key, selectedMedId) {
    const medIdStr = String(selectedMedId || '')
    const available = batches[medIdStr] || []
    const firstBatch = available.length === 1 ? available[0] : null

    updateLine(key, {
      medicineId: medIdStr,
      batchId: firstBatch?.batchId ?? '',
      batchNumber: firstBatch?.batchNumber ?? '',
      originalBatch: firstBatch?.batchNumber ?? '',
      expiryDate: firstBatch?.expiryDate ?? '',
      returnableQuantity: firstBatch?.returnableQuantity ?? null,
      refundUnitAmount: firstBatch?.refundUnitAmount ?? medicines.find((m) => m.id === medIdStr)?.refundUnitAmount ?? null,
      error: '',
    })
  }

  function selectBatch(key, batchNum, medId) {
    const available = batches[String(medId)] || []
    const match = available.find((item) => String(item.batchNumber ?? item.batchNo) === batchNum)
    updateLine(key, {
      batchNumber: batchNum,
      originalBatch: batchNum,
      batchId: match?.batchId ?? match?.id ?? '',
      expiryDate: match?.expiryDate ?? match?.expiry ?? '',
      returnableQuantity: match?.returnableQuantity ?? null,
      refundUnitAmount: match?.refundUnitAmount ?? null,
      error: '',
    })
  }

  async function submit(event) {
    event.preventDefault()
    if (working.current) return
    if (billStatus.checking || !billStatus.verified || phoneLookup.checking) { setError('Select and verify a patient purchase bill first.'); return }
    setError('')
    setNotice('')

    const phoneDigits = normalizePhoneDigits(form.patientPhone)
    if (!/^\d{10}$/.test(phoneDigits)) {
      setError('Patient phone number is required and must be exactly 10 digits.')
      return
    }

    let payload
    try {
      payload = patientReturnPayload(form, latestLines.current, medicines, {
        reasons: returnReasons,
        conditions,
      })
    } catch (failure) {
      setError(failure.message)
      return
    }

    working.current = true
    setBusy(true)

    try {
      // Payment may have changed since the original lookup. Fail closed if
      // the server cannot confirm settlement; never create a pending return.
      assertReturnBillSettled(await getBill(Number(payload.billId), { cache: 'no-store', dedupe: false, maxRetries: 0 }))
      const response = await pharmacistReturnsApi.createPatientReturn(payload)
      const submissionNotice = returnSubmissionNotice(response)
      changeLines((curr) => curr.map((row) => ({ ...row, completed: true, error: '' })))
      setNotice(submissionNotice)
      showToast('Medicine return recorded successfully.')

      pharmacistReturnsApi.clearHistoryCache?.()
      setHistoryLoaded(false)
      historyLoadedRef.current = false
      setTab('history')

      window.dispatchEvent(new CustomEvent('pms:medicine-returns-updated'))
      window.dispatchEvent(new CustomEvent('pms:medicines-updated'))
      window.dispatchEvent(new CustomEvent('pms:stock-updated'))
    } catch (failure) {
      if (!isAbortError(failure)) {
        const classified = classifyError(failure, 'Unable to complete the medicine return.')
        setError(classified?.message || failure.message || 'Unable to complete the medicine return.')
      }
    } finally {
      working.current = false
      setBusy(false)
    }
  }

  async function historyAction(row, action, inspection = null) {
    if (working.current) return
    if (!canManageReturn(capabilities, row, action)) {
      setError('Your account is not authorized for this return action. Ask your Pharmacy Admin to review the return or grant the required permission.')
      return
    }
    if (action === 'approve' && inspection?.secondCheck?.confirmed !== true) {
      setError('Complete the second inspection before approving this return.')
      return false
    }
    working.current = true
    setBusy(true)
    setError('')
    try {
      const target = returnActionTarget(row)
      if (action === 'approve') {
        assertReturnBillSettled(await getBill(Number(row.billId), { cache: 'no-store', dedupe: false, maxRetries: 0 }))
        const response = target.request
          ? await pharmacistReturnsApi.approveHistoryItem(target.id, inspection)
          : await pharmacistReturnsApi.approve(target.id, inspection)
        if (response?.success === false || response?.data?.success === false) throw new Error(response?.message || response?.data?.message || 'Approval failed. Stock was not confirmed.')
      } else {
        if (target.request) await pharmacistReturnsApi.cancelHistoryItem(target.id)
        else await pharmacistReturnsApi.cancel(target.id)
      }
      pharmacistReturnsApi.clearHistoryCache?.()
      await loadHistoryDirect(historyPage, true)
      showToast(action === 'approve' ? 'Return approved. Refreshing server stock; only eligible medicines are restocked.' : 'Return cancelled.')
      if (action === 'approve') {
        setNotice('Return approved. Open Medicines to check the latest server stock. If it is unchanged, the backend stock transaction needs verification.')
        try { localStorage.setItem('pms:inventory-refresh', String(Date.now())) } catch { /* Current-tab events still refresh inventory. */ }
      }
      window.dispatchEvent(new CustomEvent('pms:medicine-returns-updated'))
      window.dispatchEvent(new CustomEvent('pms:medicines-updated'))
      window.dispatchEvent(new CustomEvent('pms:stock-updated'))
      return true
    } catch (failure) {
      if (Number(failure.status ?? failure.statusCode) === 403) {
        const key = action === 'approve' ? 'canApprove' : 'canCancel'
        setCapabilities(current => ({ ...current, [key]: false }))
        setError('The server denied this return action. Ask your Pharmacy Admin to approve it or enable the required Returns permission. Your pending return remains saved.')
      } else setError(failure.message)
      return false
    } finally {
      working.current = false
      setBusy(false)
    }
  }

  return (
    <PharmacistLayout activeLabel="Returns">
      <div className="pr-returns">
        {reviewReturn ? <ReturnSecondCheck row={reviewReturn} canApprove={canManageReturn(capabilities, reviewReturn, 'approve')} onClose={() => setReviewReturn(null)} onApprove={inspection => historyAction(reviewReturn, 'approve', inspection)} /> : null}
        <header className="pr-heading">
          <div>
            <h1>Medicine Returns</h1>
              <p>Returns require a fully settled purchase bill. Pending or partially paid bills cannot be returned or restocked.</p>
          </div>
          <button type="button" disabled={optionsLoading || historyLoading || busy} onClick={handleRefresh}>
            <FiRefreshCw />Refresh
          </button>
        </header>

        <nav className="pr-tabs" aria-label="Medicine return views">
          <button
            type="button"
            className={tab === 'new' ? 'is-active' : ''}
            aria-pressed={tab === 'new'}
            onClick={() => setTab('new')}
          >
            New Return
          </button>
          <button
            type="button"
            className={tab === 'history' ? 'is-active' : ''}
            aria-pressed={tab === 'history'}
            onClick={() => {
              setTab('history')
              if (!historyLoadedRef.current) {
                loadHistoryDirect(1, false)
              }
            }}
          >
            Return History
          </button>
          <Link to="/pharmacist/medicines">View Medicines</Link>
        </nav>

        {error ? <p className="pr-error" role="alert">{error}</p> : null}
        {notice ? <p className="pr-notice" role="status">{notice}</p> : null}
        {tab === 'history' && !capabilities.canApprove ? <div className="pr-notice" role="status"><p>Your returns remain pending until an authorized user approves them. Stock increases only after eligible medicines are approved.</p><p>Ask your Pharmacy Admin to review the request or enable approval for your account. This server currently restricts request approval to Admins unless its access policy is updated.</p><button type="button" disabled={optionsLoading || busy} onClick={retryOptions}>Check approval access</button></div> : null}

        {tab === 'new' ? (
          <form className="pr-card" onSubmit={submit}>
            <header className="pr-card-heading">
              <div>
                <h2><FiRotateCcw />Return Medicines</h2>
                <p>Select the medicine name and the number of tablets being returned.</p>
              </div>
              {completed ? (
                <button
                  type="button"
                  onClick={() => {
                    const defaultCond = conditions[0]?.value || 'EligibleForRestocking'
                    changeLines([newReturnLine(defaultCond)])
                    setForm({ patientName: '', billId: '', reason: '', patientPhone: '', notes: '', verified: false })
                    setBillStatus({ checking: false, verified: false, error: '', patientName: '', patientPhone: '', bill: null })
                    setPhoneLookup({ checking: false, patient: null, bills: [], searchedPhone: '', notFound: false, error: '' })
                    setInventory([])
                    setBatches({})
                    setNotice('')
                    setError('')
                    setLinePage(0)
                  }}
                >
                  Start New Return
                </button>
              ) : null}
            </header>

            {optionsError ? (
              <div className="pr-error-card" role="alert">
                <span>{optionsError}</span>
                <button type="button" onClick={retryOptions}>
                  <FiRefreshCw />Retry Options
                </button>
              </div>
            ) : null}

            {inventoryError ? (
              <div className="pr-error-card" role="alert">
                <span>{inventoryError}</span>
                <button type="button" onClick={retryInventory}>
                  <FiRefreshCw />Retry Medicines
                </button>
              </div>
            ) : null}

            <fieldset disabled={busy || completed}>
              <div className="pr-details">
                <label>
                  Patient Phone Number *
                  <input
                    required
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    value={form.patientPhone}
                    onBlur={(event) => {
                      const digits = normalizePhoneDigits(event.target.value)
                      if (digits.length === 10 && phoneLookup.searchedPhone !== digits) {
                        handlePhoneLookup(digits)
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        handlePhoneLookup(form.patientPhone)
                      }
                    }}
                    onChange={(event) => {
                      const digits = event.target.value.replace(/\D/g, '').slice(0, 10)
                      lookupAbortRef.current?.abort()
                      setForm((current) => ({ ...current, patientPhone: digits, patientName: '', billId: '' }))
                      setBillStatus({ checking: false, verified: false, error: '', patientName: '', patientPhone: '', bill: null })
                      setInventory([])
                      setBatches({})
                      setMedicineSearch({})
                      changeLines([newReturnLine(conditions[0]?.value)])
                      if (digits.length === 10) {
                        handlePhoneLookup(digits)
                      } else {
                        if (phoneLookupAbortRef.current) {
                          phoneLookupAbortRef.current.abort()
                        }
                        if (phoneLookup.patient || phoneLookup.bills.length || phoneLookup.notFound || phoneLookup.checking || phoneLookup.error) {
                          setPhoneLookup({ checking: false, patient: null, bills: [], searchedPhone: '', notFound: false, error: '' })
                        }
                      }
                    }}
                    placeholder="Enter 10-digit phone number"
                  />
                </label>
                <label>
                  Purchase Bill
                  <select value={form.billId} disabled={lines.some((row) => row.returnId) || phoneLookup.checking} onChange={(event) => {
                    const billId = event.target.value
                    lookupAbortRef.current?.abort()
                    changeLines([newReturnLine(conditions[0]?.value)])
                    setMedicineSearch({})
                    setInventory([])
                    setBatches({})
                    setForm((current) => ({ ...current, billId }))
                    handleBillLookup(billId)
                  }}>
                    <option value="">Select a patient purchase bill</option>
                    {phoneLookup.bills.map((bill) => <option key={bill.billId} value={bill.billId}>Bill #{bill.billId} {bill.createdAt}</option>)}
                  </select>
                  {billStatus.checking ? (
                    <small className="pr-hint">Verifying bill with branch records...</small>
                  ) : billStatus.error ? (
                    <small className="pr-error" role="alert">{billStatus.error}</small>
                  ) : billStatus.verified ? (
                    <small className="pr-success">
                      Bill fully paid and verified for this branch.{billStatus.patientName ? ` Patient: ${billStatus.patientName}` : ''}
                    </small>
                  ) : null}
                </label>
                <label>
                  Reason for Return *
                  <select
                    required
                    value={form.reason}
                    disabled={optionsLoading}
                    onChange={(event) => setForm((current) => ({ ...current, reason: event.target.value }))}
                  >
                    <option value="">{optionsLoading ? 'Loading reasons...' : 'Select a reason'}</option>
                    {returnReasons.map((reason) => (
                      <option key={reason.value} value={reason.value}>
                        {reason.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {phoneLookup.checking || phoneLookup.patient || phoneLookup.bills.length > 0 || phoneLookup.notFound || phoneLookup.error ? (
                <div className="pr-patient-card" role="region" aria-label="Patient details">
                  {phoneLookup.checking ? (
                    <small className="pr-hint" style={{ margin: 0 }}>Fetching patient details for {phoneLookup.searchedPhone}...</small>
                  ) : phoneLookup.error ? (
                    <small className="pr-error" role="alert" style={{ margin: 0, padding: '6px 8px' }}>
                      {phoneLookup.error}
                    </small>
                  ) : phoneLookup.notFound ? (
                    <small className="pr-hint" style={{ margin: 0 }}>
                      No patient record or bills found for {phoneLookup.searchedPhone}. You can enter an Original Bill ID manually.
                    </small>
                  ) : (
                    <>
                      <div className="pr-patient-meta">
                        <span className="pr-patient-badge">Patient Details</span>
                        <strong>{phoneLookup.patient?.name || 'Patient'}</strong>
                        {phoneLookup.patient?.phone ? <span>Phone: {phoneLookup.patient.phone}</span> : null}
                        {phoneLookup.patient?.age ? (
                          <span>
                            Age: {phoneLookup.patient.age} yrs
                            {phoneLookup.patient?.gender ? ` · ${phoneLookup.patient.gender}` : ''}
                          </span>
                        ) : phoneLookup.patient?.gender ? (
                          <span>Gender: {phoneLookup.patient.gender}</span>
                        ) : null}
                      </div>
                      {phoneLookup.bills.length > 0 ? (
                        <div className="pr-patient-bills">
                          <strong>Patient Bills:</strong>
                          {phoneLookup.bills.map((b) => {
                            const isSelected = String(form.billId) === String(b.billId)
                            const amtLabel =
                              b.totalAmount != null && Number.isFinite(Number(b.totalAmount))
                                ? ` · ₹${Number(b.totalAmount).toFixed(2)}`
                                : ''
                            return (
                              <button
                                key={b.billId}
                                type="button"
                                className={`pr-bill-pill ${isSelected ? 'pr-primary' : ''}`}
                                onClick={() => {
                                  setForm((prev) => ({
                                    ...prev,
                                    billId: b.billId,
                                    patientName: prev.patientName || b.patientName || phoneLookup.patient?.name || '',
                                  }))
                                  handleBillLookup(b.billId)
                                }}
                              >
                                Bill #{b.billId}
                                {amtLabel}
                                {b.status ? ` (${b.status})` : ''}
                              </button>
                            )
                          })}
                        </div>
                      ) : (
                        <small className="pr-hint" style={{ margin: 0 }}>
                          No purchase bills were found for this patient. Check the phone number.
                        </small>
                      )}
                    </>
                  )}
                </div>
              ) : null}

              <div className="pr-lines-heading">
                <h3>Returned Medicines</h3>
                <button
                  type="button"
                  onClick={() => {
                    const defaultCond = conditions[0]?.value || 'EligibleForRestocking'
                    changeLines((current) => [...current, newReturnLine(defaultCond)])
                    setLinePage(Math.floor(lines.length / 3))
                  }}
                >
                  <FiPlus />Add Medicine
                </button>
              </div>

              {medicines.length === 0 && !inventoryError ? (
                <p className="pr-empty">
                  {form.billId && billStatus.verified
                    ? 'No eligible medicines found for this bill.'
                    : 'Search by patient phone and select a purchase bill to load eligible medicines.'}
                </p>
              ) : null}

              <div className="pr-table-scroll">
                <table className="pr-return-lines">
                  <thead>
                    <tr>
                      <th>Medicine Name *</th>
                      <th>Original Batch *</th>
                      <th>Returning Quantity *</th>
                      <th>Refund Amount (estimate)</th>
                      <th>Condition</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.slice(visibleLinePage * 3, visibleLinePage * 3 + 3).map((row, localIndex) => {
                      const index = visibleLinePage * 3 + localIndex
                      const availableBatches = batches[row.medicineId] || []
                      return (
                        <tr key={row.key}>
                          <td>
                            <input
                              type="search"
                              aria-label={`Medicine ${index + 1}`}
                              required
                              autoComplete="off"
                              placeholder="Search medicine by name..."
                              disabled={Boolean(row.returnId)}
                              value={
                                medicineSearch[row.key] ??
                                returnMedicineLabel(medicines.find((medicine) => medicine.id === row.medicineId) || { name: '' })
                              }
                              onChange={(event) => {
                                const value = event.target.value
                                setMedicineSearch((current) => ({ ...current, [row.key]: value }))
                                const match = matchingReturnMedicine(medicines, value)
                                if ((match?.id || '') !== row.medicineId) selectMedicine(row.key, match?.id || '')
                              }}
                            />
                            {!row.returnId && !row.medicineId && medicineSearch[row.key] && <div className="pr-medicine-options" role="listbox" aria-label="Eligible medicines">{medicines.filter((medicine) => returnMedicineLabel(medicine).toLowerCase().includes((medicineSearch[row.key] || '').toLowerCase())).slice(0, 8).map((medicine) => <button type="button" role="option" aria-selected={row.medicineId === medicine.id} key={medicine.id} onMouseDown={(event) => event.preventDefault()} onClick={() => { selectMedicine(row.key, medicine.id); setMedicineSearch((current) => ({ ...current, [row.key]: returnMedicineLabel(medicine) })) }}>{returnMedicineLabel(medicine)}{medicine.returnableQuantity != null ? ` · Returnable: ${medicine.returnableQuantity}` : ''}</button>)}</div>}
                            {row.error ? <small className="pr-error">{row.error}</small> : null}
                          </td>
                          <td>
                            {availableBatches.length ? (
                              <select
                                aria-label={`Batch ${index + 1}`}
                                required
                                disabled={Boolean(row.returnId)}
                                value={row.batchNumber}
                                onChange={(event) => selectBatch(row.key, event.target.value, row.medicineId)}
                              >
                                <option value="">Select batch</option>
                                {availableBatches.map((batch, batchIndex) => (
                                  <option
                                    key={batch.batchId ?? batch.id ?? batchIndex}
                                    value={batch.batchNumber ?? batch.batchNo}
                                    translate="no"
                                  >
                                    {batch.label ?? batch.batchLabel ?? batch.batchNumber ?? batch.batchNo}
                                    {batch.expiryDate ? ` (Expiry: ${String(batch.expiryDate).slice(0, 10)})` : ''}
                                    {batch.returnableQuantity != null ? ` (Available: ${batch.returnableQuantity})` : ''}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                aria-label={`Batch ${index + 1}`}
                                required
                                disabled={Boolean(row.returnId)}
                                value={row.batchNumber}
                                onChange={(event) =>
                                  updateLine(row.key, { batchNumber: event.target.value, originalBatch: event.target.value })
                                }
                                placeholder="Original batch number"
                              />
                            )}
                            {batchErrors[row.medicineId] ? (
                              <small>Batch lookup unavailable. Verify the original batch number.</small>
                            ) : null}
                          </td>
                          <td>
                            <input
                              aria-label={`Returned quantity ${index + 1}`}
                              required
                              type="number"
                              min={1}
                              max={row.returnableQuantity != null && row.returnableQuantity > 0 ? row.returnableQuantity : undefined}
                              step={1}
                              disabled={Boolean(row.returnId)}
                              value={row.quantity}
                              onChange={(event) => {
                                const val = event.target.value
                                const num = Number(val)
                                let lineErr = ''
                                if (row.returnableQuantity != null && num > row.returnableQuantity) {
                                  lineErr = `Max returnable: ${row.returnableQuantity}`
                                }
                                updateLine(row.key, { quantity: val, error: lineErr })
                              }}
                            />
                            {row.returnableQuantity != null ? (
                              <small className="pr-hint">Max: {row.returnableQuantity}</small>
                            ) : null}
                          </td>
                          <td>{row.refundUnitAmount == null ? 'Unavailable' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(Math.round(row.refundUnitAmount * Number(row.quantity || 0) * 100) / 100)}</td>
                          <td>
                            <select
                              aria-label={`Condition ${index + 1}`}
                              disabled={Boolean(row.returnId)}
                              value={row.condition}
                              onChange={(event) => updateLine(row.key, { condition: event.target.value })}
                            >
                              {conditions.length === 0 ? (
                                <option value={row.condition}>{formatConditionLabel(row.condition)}</option>
                              ) : (
                                conditions.map((cond) => (
                                  <option key={cond.value} value={cond.value}>
                                    {cond.label}
                                  </option>
                                ))
                              )}
                            </select>
                          </td>
                          <td>
                            {row.completed ? (
                              <span className="pr-status">Recorded</span>
                            ) : (
                              <button
                                type="button"
                                aria-label={`Remove return medicine ${index + 1}`}
                                disabled={lines.length === 1 || Boolean(row.returnId)}
                                onClick={() => changeLines((current) => current.filter((item) => item.key !== row.key))}
                              >
                                <FiTrash2 />
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              {lines.length > 3 ? (
                <nav className="pr-pagination">
                  <button type="button" disabled={visibleLinePage === 0} onClick={() => setLinePage(visibleLinePage - 1)}>
                    Previous
                  </button>
                  <span>Page {visibleLinePage + 1} / {Math.ceil(lines.length / 3)}</span>
                  <button
                    type="button"
                    disabled={(visibleLinePage + 1) * 3 >= lines.length}
                    onClick={() => setLinePage(visibleLinePage + 1)}
                  >
                    Next
                  </button>
                </nav>
              ) : null}

              <p role="status">Estimated refund: {lines.some((row) => row.medicineId && row.refundUnitAmount == null) ? 'Unavailable for some items' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(lines.reduce((sum, row) => sum + Math.round(Number(row.refundUnitAmount || 0) * Number(row.quantity || 0) * 100), 0) / 100)}. The backend validates eligibility and approves the final refund.</p>
              <div className="pr-bottom">
                <label>
                  Notes
                  <textarea
                    rows={2}
                    maxLength={2000}
                    value={form.notes}
                    onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))}
                    placeholder="Optional return details"
                  />
                </label>
                <label className="pr-check">
                  <input
                    type="checkbox"
                    checked={form.verified}
                    onChange={(event) => setForm((current) => ({ ...current, verified: event.target.checked }))}
                  />
                  <span>I verified the batch, expiry, packaging, and condition of medicines marked for restocking.</span>
                </label>
              </div>
            </fieldset>

            <footer className="pr-footer">
              <div>
                <strong>{lines.length} medicines</strong>
                <span>Total returned quantity: {lines.reduce((sum, row) => sum + (Number(row.quantity) || 0), 0)}</span>
              </div>
              <button
                className="pr-primary"
                type="submit"
                disabled={busy || optionsLoading || completed || billStatus.checking || !billStatus.verified || phoneLookup.checking || Boolean(inventoryError)}
              >
                {busy
                  ? 'Processing return...'
                  : completed
                  ? 'Return Recorded'
                  : lines.some((row) => row.condition === 'restock' || /EligibleForRestocking/i.test(row.condition))
                  ? 'Return & Add to Stock'
                  : 'Record Return'}
              </button>
            </footer>
            <p className="pr-help">
              Stock is updated only after server approval. Damaged and expired medicines are not added to available stock.
            </p>
          </form>
        ) : (
          <section className="pr-card">
            <header className="pr-card-heading">
              <h2>Return History</h2>
              <input
                className="pr-search"
                aria-label="Search medicine returns"
                placeholder="Search medicine, patient or bill ID..."
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setClientPage(0)
                }}
              />
            </header>

            {historyError ? (
              <div className="pr-error-card" role="alert">
                <span>{historyError}</span>
                <button type="button" onClick={() => loadHistoryDirect(historyPage, true)}>
                  <FiRefreshCw />Retry History
                </button>
              </div>
            ) : null}

            <div className="pr-table-scroll">
              <table>
                <thead>
                  <tr>
                    {['Return ID', 'Patient', 'Bill ID', 'Medicine', 'Quantity', 'Status', 'Actions'].map((label) => (
                      <th key={label}>{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredHistory
                    .slice(visibleHistoryPage * historyPageSize, visibleHistoryPage * historyPageSize + historyPageSize)
                    .map((row, index) => {
                      const status = String(row.status ?? row.state ?? 'Pending')
                      const pending = /pending|requested/i.test(status)
                      const held = /damaged|expired/i.test(String(row.condition ?? ''))
                      return (
                        <tr key={row.returnId ?? row.id ?? index}>
                          <td>{row.returnId ?? row.id ?? '—'}</td>
                          <td translate="no">{row.patientName || row.patient || '—'}</td>
                          <td>{row.billId || '—'}</td>
                          <td translate="no">{row.medicineName ?? (typeof row.medicine === 'string' ? row.medicine : row.medicine?.name) ?? '—'}</td>
                          <td>{row.quantity ?? row.returnQuantity ?? '—'}</td>
                          <td>
                            <span className={`pr-status ${pending ? 'is-pending' : ''}`}>{status}</span>
                          </td>
                          <td>
                            <div className="pr-row-actions">
                              {pending && !held ? (
                                <button type="button" disabled={busy} onClick={() => setReviewReturn(row)}>
                                  Second Check & Approve
                                </button>
                              ) : null}
                              {pending && canManageReturn(capabilities, row, 'cancel') ? (
                                <button type="button" disabled={busy} onClick={() => historyAction(row, 'cancel')}>
                                  Cancel
                                </button>
                              ) : null}
                              {pending && !canManageReturn(capabilities, row, 'approve') ? <small>Awaiting authorized approval</small> : null}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                </tbody>
              </table>
            </div>

            {historyLoading ? (
              <p role="status">Loading return history...</p>
            ) : !historyError && !filteredHistory.length ? (
              <p className="pr-empty">No return history found.</p>
            ) : null}

            <nav className="pr-pagination">
              <button
                type="button"
                disabled={visibleHistoryPage === 0}
                onClick={() => setClientPage(visibleHistoryPage - 1)}
              >
                Previous
              </button>
              <span>
                Page {visibleHistoryPage + 1} / {Math.max(1, Math.ceil(filteredHistory.length / historyPageSize))}
              </span>
              <button
                type="button"
                disabled={(visibleHistoryPage + 1) * historyPageSize >= filteredHistory.length}
                onClick={() => setClientPage(visibleHistoryPage + 1)}
              >
                Next
              </button>
            </nav>
          </section>
        )}
      </div>
    </PharmacistLayout>
  )
}

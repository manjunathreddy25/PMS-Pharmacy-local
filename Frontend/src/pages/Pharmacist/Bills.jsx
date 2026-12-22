import { preparePaymentQr } from './paymentQr.js'
import PaymentAttemptRecovery from '../../components/PaymentAttemptRecovery'
import { paymentConflict, generateQrCheckout, attemptOutcome, paymentFailureMessage } from './paymentAttemptRecovery.js'
import { useEffect, useRef, useState, useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  FiCheckCircle,
  FiCreditCard,
  FiDollarSign,
  FiDownload,
  FiFileText,
  FiRefreshCw,
  FiSearch,
  FiAlertCircle,
  FiClock,
  FiList,
  FiShield,
  FiX
} from 'react-icons/fi'
import PharmacistLayout from './PharmacistLayout'
import {
  getBillPaymentStatus,
  getGatewayInvoiceStatus,
  reconcilePaymentGatewayAttempt,
  verifyPaymentGateway,
  getBillPaymentHistory,
  createPaymentGatewayQr,
  resumePaymentGatewayAttempt,
  getPaymentGatewayAttemptStatus,
  recordManualCashPayment,
  submitBankTransferPayment,
  confirmBankTransferPayment,
  listPaymentTransactions,
  exportPaymentTransactions,
  getBranchPaymentReport,
  downloadBillInvoicePdf,
  listBills,
  getBill,
  cancelBill,
  refundPayment,
  simulateQrPayment
} from '../../config/api'
import { useToast } from '../../components/ToastProvider'
import MedicineBillReceipt from '../../components/MedicineBillReceipt'
import { buildConsolidatedBillSummary } from '../../components/billSummaryModel'
import './Payments.css'

function billRows(response) {
  if (Array.isArray(response)) return response.filter((b) => b && typeof b === 'object').map((b) => ({ ...b, id: b.id ?? b.Id ?? b.billId ?? b.BillId, patientName: b.patientName ?? b.PatientName ?? b.patient?.name, patientPhone: b.patientPhone ?? b.PatientPhone ?? b.phoneNumber ?? b.PhoneNumber ?? b.phone, grandTotal: b.grandTotal ?? b.GrandTotal ?? b.totalAmount ?? b.TotalAmount }))
  if (!response || typeof response !== 'object') return []
  for (const key of ['data', 'Data', 'items', 'Items', 'bills', 'Bills', 'results']) if (response[key]) return billRows(response[key])
  return []
}

function formatMoney(amount, currency = 'INR') {
  if (amount == null || isNaN(Number(amount))) return '₹0.00'
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: currency || 'INR',
    maximumFractionDigits: 2
  }).format(Number(amount))
}

function formatDate(val) {
  if (!val) return '—'
  const d = new Date(val)
  return isNaN(d.getTime()) ? String(val) : d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function createIdempotencyKey(prefix = 'bill') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`
}

export default function Bills() {
  const [params, setParams] = useSearchParams()
  const { showToast } = useToast()

  const initialBillId = params.get('billId') || ''

  // Bill Lookup State
  const [billIdInput, setBillIdInput] = useState(initialBillId)
  const [activeBillId, setActiveBillId] = useState(initialBillId)
  const [matchingBills, setMatchingBills] = useState([])
  const [recentBills, setRecentBills] = useState([])
  const [allBills, setAllBills] = useState([])
  const [loadingBills, setLoadingBills] = useState(false)
  const [billsSearch, setBillsSearch] = useState('')
  const [billsFilter, setBillsFilter] = useState('all')

  // Live Bill Status State (GET /api/payments/bills/{billId}/status)
  const [billStatus, setBillStatus] = useState(null)
  const [billDetails, setBillDetails] = useState(null)
  const [statusLoading, setStatusLoading] = useState(false)
  const [statusError, setStatusError] = useState('')

  // Bill Payment History State (GET /api/payments/bills/{billId}/history)
  const [historyItems, setHistoryItems] = useState([])
  const [historyTotal, setHistoryTotal] = useState(0)
  const [historyLoading, setHistoryLoading] = useState(false)

  // Payment Mode: 'cash' | 'upi' | 'bank'
  const [paymentMode, setPaymentMode] = useState('cash')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  // Cash Form State (POST /api/payments/manual)
  const [cashAmount, setCashAmount] = useState('')
  const [cashNotes, setCashNotes] = useState('')
  const [cashToUpi, setCashToUpi] = useState(false)
  const searchSequence = useRef(0)
  const billRequestSequence = useRef(0)
  const qrGeneration = useRef(0)

  // UPI Dynamic QR State (POST /api/payments/gateway/create-qr)
  const [upiAmount, setUpiAmount] = useState('')
  const [blockedAttempt, setBlockedAttempt] = useState(null)
  const [qrData, setQrData] = useState(null)
  const [qrTimerRemaining, setQrTimerRemaining] = useState(0)
  const qrPollRef = useRef(null)
  const qrTimerRef = useRef(null)

  // Bank Transfer Form State (POST /api/payments/bank-transfers)
  const [bankAmount, setBankAmount] = useState('')
  const [bankUtr, setBankUtr] = useState('')
  const [bankName, setBankName] = useState('')
  const [bankNotice, setBankNotice] = useState(null)

  // Modals for Cancel Bill and Refund Payment
  const [showCancelModal, setShowCancelModal] = useState(false)
  const [targetCancelBillId, setTargetCancelBillId] = useState(null)
  const [cancelReason, setCancelReason] = useState('')

  const [showRefundModal, setShowRefundModal] = useState(false)
  const [targetRefundBill, setTargetRefundBill] = useState(null)
  const [refundAmountVal, setRefundAmountVal] = useState('')
  const [refundReasonVal, setRefundReasonVal] = useState('')

  // Branch Ledger State (GET /api/payments/transactions)
  const [branchLedger, setBranchLedger] = useState([])
  const [ledgerTotal, setLedgerTotal] = useState(0)
  const [ledgerPage, setLedgerPage] = useState(1)
  const [ledgerHasMore, setLedgerHasMore] = useState(false)
  const [ledgerLoading, setLedgerLoading] = useState(false)
  const [branchReport, setBranchReport] = useState(null)

  const branchId = billStatus?.branchId ||
    sessionStorage.getItem('workingBranchId') ||
    localStorage.getItem('workingBranchId') ||
    '1'

  // Load Bills Directory
  const loadBillsList = useCallback(async () => {
    setLoadingBills(true)
    try {
      const res = await listBills()
      const items = billRows(res)
      const safeItems = Array.isArray(items) ? items : []
      setAllBills(safeItems)
      setRecentBills(safeItems.slice(0, 8))
    } catch {
      // ignore
    } finally {
      setLoadingBills(false)
    }
  }, [])

  useEffect(() => {
    loadBillsList()
  }, [loadBillsList])

  // Load Bill Live Status & Payment History
  const fetchBillData = useCallback(async (idToFetch) => {
    const requestSequence = ++billRequestSequence.current
    const rawId = String(idToFetch || '').trim()
    if (!rawId) {
      setBillStatus(null)
      setBillDetails(null)
      setHistoryItems([])
      return
    }

    setStatusLoading(true)
    setStatusError('')
    setHistoryLoading(true)
    let authoritative = null

    try {
      const [statusRes, historyRes, detailsRes] = await Promise.allSettled([
        getBillPaymentStatus(rawId, { maxRetries: 0, cache: 'no-store' }).catch(() => getGatewayInvoiceStatus(rawId, { maxRetries: 0, cache: 'no-store' })),
        getBillPaymentHistory(rawId),
        getBill(rawId, { maxRetries: 0, cache: 'no-store' }),
      ])

      if (requestSequence !== billRequestSequence.current) return null
      if (statusRes.status === 'fulfilled') {
        const payload = statusRes.value?.data || statusRes.value || {}
        setBillStatus(payload)
        authoritative = payload
        const due = Number(payload.balanceDue ?? payload.grandTotal ?? 0)
        setCashAmount(due > 0 ? String(due) : '')
        setUpiAmount(due > 0 ? String(due) : '')
        setBankAmount(due > 0 ? String(due) : '')
      } else {
        setStatusError(statusRes.reason?.message || `Failed to fetch status for Bill #${rawId}`)
        setBillStatus(null)
      }

      if (detailsRes.status === 'fulfilled') {
        const billPayload = detailsRes.value?.bill || detailsRes.value?.Bill || detailsRes.value?.data || detailsRes.value || null
        setBillDetails(billPayload)
      } else {
        setBillDetails(null)
      }

      if (historyRes.status === 'fulfilled') {
        const histData = historyRes.value?.data || historyRes.value || {}
        const items = histData.items || (Array.isArray(histData) ? histData : [])
        setHistoryItems(items)
        setHistoryTotal(histData.total ?? items.length)
      } else {
        setHistoryItems([])
      }
    } catch (err) {
      setStatusError(err.message || 'Unable to load bill details.')
    } finally {
      if (requestSequence === billRequestSequence.current) {
        setStatusLoading(false)
        setHistoryLoading(false)
      }
    }
    return authoritative
  }, [])

  useEffect(() => {
    if (activeBillId) {
      fetchBillData(activeBillId)
      setParams({ billId: activeBillId }, { replace: true })
    }
  }, [activeBillId, fetchBillData, setParams])

  // QR Polling Cleanup
  const stopQrPolling = useCallback(() => {
    qrGeneration.current++
    if (qrPollRef.current) {
      clearInterval(qrPollRef.current)
      qrPollRef.current = null
    }
    if (qrTimerRef.current) {
      clearInterval(qrTimerRef.current)
      qrTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => stopQrPolling()
  }, [stopQrPolling])

  // Lookup & Search Existing Bill by Bill ID, Patient Name, or Phone
  async function handleSelectBill(e) {
    if (e) e.preventDefault()
    const query = String(billIdInput || '').trim()
    if (!query) {
      showToast('Please enter a Bill ID, Patient Name, or Phone Number.', 'error')
      return
    }

    const qLower = query.toLowerCase()
    const qDigits = query.replace(/\D/g, '').slice(-10)

    // Search through allBills
    let matches = allBills.filter((b) => {
      const bId = String(b.id || b.billId || b.billNumber || '').toLowerCase()
      const pName = String(b.patientName || b.patient?.name || b.patient?.fullName || b.customerName || '').toLowerCase()
      const pPhone = String(b.patientPhone || b.phone || b.patient?.patientPhone || b.patient?.phone || '').replace(/\D/g, '')
      const docName = String(b.doctorName || b.doctor || '').toLowerCase()

      const matchId = bId === qLower || bId.includes(qLower)
      const matchName = pName.includes(qLower) || docName.includes(qLower)
      const matchPhone = Boolean(qDigits && pPhone && (pPhone === qDigits || pPhone.includes(qDigits) || qDigits.includes(pPhone)))

      return matchId || matchName || matchPhone
    })

    const sequence = ++searchSequence.current
    let searchError = ''
    try {
      const response = await listBills({ search: qDigits.length === 10 ? qDigits : query, pageSize: 100 })
      const remote = billRows(response)
      if (/^\d+$/.test(query) && !remote.some((b) => String(b.id || b.billId) === query)) {
        try {
          const result = await getBill(query)
          const bill = billRows([result?.data?.bill || result?.Data?.Bill || result?.data || result?.Data || result?.bill || result])[0]
          if (bill?.id || bill?.billId) remote.push(bill)
        } catch { /* Not a bill ID; retain patient lookup results. */ }
      }
      const merged = new Map([...matches, ...remote].map((bill) => [String(bill.id || bill.billId || bill.billNumber), bill]))
      matches = [...merged.values()]
    } catch (error) {
      searchError = error.message || 'Remote bill search failed.'
    }
    if (sequence !== searchSequence.current) return
    stopQrPolling()
    setQrData(null)
    setBankNotice(null)
    billRequestSequence.current++
    setStatusLoading(false)
    setHistoryLoading(false)
    setBillStatus(null)
    setHistoryItems([])
    setCashAmount('')
    setUpiAmount('')
    setBankAmount('')
    setActiveBillId('')
    if (searchError) showToast(searchError, 'error')
    if (matches.length === 1) {
      const targetId = matches[0].id || matches[0].billId || matches[0].billNumber
      setMatchingBills([])
      stopQrPolling()
      setQrData(null)
      setBankNotice(null)
      setActiveBillId(String(targetId))
      if (String(targetId) === activeBillId) fetchBillData(targetId)
      showToast(`Loaded Bill #${targetId} for ${matches[0].patientName || 'Patient'}.`, 'success')
    } else if (matches.length > 1) {
      setMatchingBills(matches)
      showToast(`Found ${matches.length} matching bills. Select one below.`, 'info')
    } else {
      // No match: clear the previous payment context.
      setMatchingBills([])
      stopQrPolling()
      setQrData(null)
      setBankNotice(null)
      setActiveBillId('')
      setParams({}, { replace: true })
      setStatusError(searchError || 'No matching bills found. Check the patient name, phone number, or bill ID.')
    }
  }

  // Quick Switch to Pay a specific bill
  function handlePaySpecificBill(bId) {
    if (!bId) return
    stopQrPolling()
    billRequestSequence.current++
    setBillStatus(null)
    setHistoryItems([])
    setQrData(null)
    setBankNotice(null)
    if (String(bId) === activeBillId) fetchBillData(bId)
    setBillIdInput(String(bId))
    setActiveBillId(String(bId))
  }

  // 2. Cash Payment (POST /api/payments/manual)
  async function handleCashPayment(e) {
    if (blockedAttempt?.billId === String(activeBillId)) {
      e?.preventDefault()
      showToast('Use Check existing payment to resolve the current Cashfree attempt first.', 'error')
      return
    }
    e.preventDefault()
    if (busyRef.current) return
    if (!activeBillId) {
      showToast('Please select or generate a bill first.', 'error')
      return
    }
    const amountNum = Number(cashAmount)
    if (!amountNum || amountNum <= 0) {
      showToast('Enter a valid payment amount.', 'error')
      return
    }

    busyRef.current = true
    setBusy(true)
    try {
      const payload = {
        billId: Number(activeBillId) || activeBillId,
        amount: amountNum,
        idempotencyKey: createIdempotencyKey('cash'),
        notes: cashNotes.trim() || undefined
      }
      const res = await recordManualCashPayment(payload)
      showToast(res?.message || `Cash payment of ${formatMoney(amountNum)} recorded successfully!`)
      setCashNotes('')
      const refreshed = await fetchBillData(activeBillId)
      const remaining = refreshed?.balanceDue != null ? Math.max(0, Math.round(Number(refreshed.balanceDue) * 100) / 100) : Math.max(0, (Math.round(Number(billStatus?.balanceDue || 0) * 100) - Math.round(amountNum * 100)) / 100)
      if (cashToUpi && remaining > 0) {
        setPaymentMode('upi')
        setUpiAmount(remaining.toFixed(2))
      }
      loadBillsList()
    } catch (err) {
      const conflict = paymentConflict(err, activeBillId)
      if (conflict) setBlockedAttempt(conflict)
      showToast(err.message || 'Failed to record cash payment.', 'error')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  // 3. Dynamic UPI QR (POST /api/payments/gateway/create-qr)
  async function handleGenerateQr(e) {
    if (e) e.preventDefault()
    if (busyRef.current) return
    if (!activeBillId) {
      showToast('Please select or generate a bill first.', 'error')
      return
    }
    const amountNum = Number(upiAmount)
    if (!amountNum || amountNum <= 0) {
      showToast('Enter a valid amount to generate UPI QR code.', 'error')
      return
    }

    stopQrPolling()
    busyRef.current = true
    setBusy(true)
    try {
      const payload = {
        billId: Number(activeBillId) || activeBillId,
        amount: amountNum,
        method: 'upi',
        idempotencyKey: createIdempotencyKey('qr')
      }
      const res = await generateQrCheckout(payload, blockedAttempt, {
        create: createPaymentGatewayQr,
        reconcile: reconcilePaymentGatewayAttempt,
        status: getPaymentGatewayAttemptStatus,
        resume: resumePaymentGatewayAttempt,
      })
      const response = res?.data || res
      if (attemptOutcome(response?.status) === 'paid') {
        setBlockedAttempt(null)
        await fetchBillData(activeBillId)
        showToast('The existing payment was already received. Review the updated balance.')
        return
      }
      const data = await preparePaymentQr(response)
      setBlockedAttempt(null)
      if (!data?.qrImageUrl && !data?.qrId) {
        throw new Error('Gateway did not return a valid QR image URL.')
      }

      setQrData(data)
      showToast('UPI QR Code generated. Ask customer to scan and pay.')

      const expiresAtMs = Math.min(
        data.expiresAt ? new Date(data.expiresAt).getTime() : Infinity,
        Date.now() + 5 * 60 * 1000
      )
      const initialRemaining = Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000))
      setQrTimerRemaining(initialRemaining)

      qrTimerRef.current = setInterval(() => {
        const remaining = Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000))
        setQrTimerRemaining(remaining)
        if (remaining === 0) {
          clearInterval(qrTimerRef.current)
          qrTimerRef.current = null
        }
      }, 1000)

      const generation = qrGeneration.current
      let pollInProgress = false
      const attemptId = data.paymentAttemptId || data.qrId
      qrPollRef.current = setInterval(async () => {
        if (pollInProgress || generation !== qrGeneration.current) return
        pollInProgress = true
        try {
          if (attemptId) {
            const attemptStatusRes = await getPaymentGatewayAttemptStatus(attemptId)
            let attemptData = attemptStatusRes?.data || attemptStatusRes
            const pending = /^(pending|created|processing|expired|reconciliationrequired)$/i.test(String(attemptData?.status || ''))
            if (pending) {
              const reconciled = await reconcilePaymentGatewayAttempt(attemptId).catch(() => verifyPaymentGateway({ paymentAttemptId: attemptId }))
              attemptData = reconciled?.data || reconciled
            }
            if (generation !== qrGeneration.current) return
            const st = String(attemptData?.status || '').toLowerCase()
            if (/^(cancelled|terminated|expiredconfirmed|failed)$/.test(st)) {
              stopQrPolling()
              showToast('The payment attempt ended without a confirmed payment.', 'error')
              setQrData(null)
              await fetchBillData(activeBillId)
              return
            }
            if (st === 'success' || st === 'paid' || st === 'completed' || st === 'captured') {
              stopQrPolling()
              showToast('UPI Payment received successfully!')
              setQrData(null)
              fetchBillData(activeBillId)
              loadBillsList()
              return
            }
          }
          const latestBill = await getBillPaymentStatus(activeBillId, { maxRetries: 0, cache: 'no-store' }).catch(() => getGatewayInvoiceStatus(activeBillId, { maxRetries: 0, cache: 'no-store' }))
          if (generation !== qrGeneration.current) return
          const billData = latestBill?.data || latestBill
          if (String(billData?.status).toLowerCase() === 'paid' || (billData?.balanceDue != null && Number.isFinite(Number(billData.balanceDue)) && Number(billData.balanceDue) <= 0)) {
            stopQrPolling()
            showToast('UPI Payment verified successfully!')
            setQrData(null)
            fetchBillData(activeBillId)
            loadBillsList()
          }
        } catch {} finally { pollInProgress = false }
      }, 3000)
    } catch (err) {
      const conflict = paymentConflict(err, activeBillId)
      if (conflict) setBlockedAttempt(conflict)
      showToast(paymentFailureMessage(err), 'error')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  // Simulate QR Payment
  async function handleSimulateQrPayment() {
    if (!activeBillId || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await simulateQrPayment(activeBillId, {
        amount: Number(upiAmount) || Number(billStatus?.balanceDue) || 100
      })
      showToast('Payment simulation completed for testing. Note: Simulation does not represent an actual credited payment.')
      stopQrPolling()
      setQrData(null)
      fetchBillData(activeBillId)
      loadBillsList()
    } catch (err) {
      showToast(err.message || 'Simulation endpoint not available.', 'error')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  // 4. Bank Transfer (POST /api/payments/bank-transfers)
  async function handleBankTransferSubmit(e) {
    if (blockedAttempt?.billId === String(activeBillId)) {
      e?.preventDefault()
      showToast('Use Check existing payment to resolve the current Cashfree attempt first.', 'error')
      return
    }
    e.preventDefault()
    if (busyRef.current) return
    if (!activeBillId) {
      showToast('Please select or generate a bill first.', 'error')
      return
    }
    const amountNum = Number(bankAmount)
    if (!amountNum || amountNum <= 0) {
      showToast('Enter a valid bank transfer amount.', 'error')
      return
    }
    if (!bankUtr.trim()) {
      showToast('UTR / Transaction reference number is required.', 'error')
      return
    }

    busyRef.current = true
    setBusy(true)
    try {
      const payload = {
        billId: Number(activeBillId) || activeBillId,
        amount: amountNum,
        utr: bankUtr.trim(),
        bankName: bankName.trim() || 'Bank Transfer'
      }
      const res = await submitBankTransferPayment(payload)
      const data = res?.data || res
      setBankNotice({
        transferId: data?.transferId || 'Submitted',
        status: data?.status || 'PendingVerification'
      })
      showToast('Bank transfer logged with status: Pending Verification.')
      setBankUtr('')
      setBankName('')
      await fetchBillData(activeBillId)
      loadBillsList()
    } catch (err) {
      const conflict = paymentConflict(err, activeBillId)
      if (conflict) setBlockedAttempt(conflict)
      showToast(err.message || 'Failed to submit bank transfer.', 'error')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  // Confirm Bank Transfer (Admin Verification)
  async function handleConfirmTransfer(transferId, decision = 'Confirm') {
    if (!transferId) return
    setBusy(true)
    try {
      const res = await confirmBankTransferPayment(transferId, {
        decision,
        notes: `Pharmacist portal verification: ${decision}`
      })
      showToast(res?.message || `Transfer marked as ${decision === 'Confirm' ? 'Verified' : 'Rejected'}.`)
      setBankNotice(null)
      await fetchBillData(activeBillId)
      loadBillsList()
    } catch (err) {
      showToast(err.message || 'Failed to confirm bank transfer.', 'error')
    } finally {
      setBusy(false)
    }
  }

  // 5. Download Invoice PDF (GET /api/payments/bills/{billId}/invoice-pdf)
  async function handleDownloadInvoice(bIdToDownload) {
    const id = bIdToDownload || activeBillId
    if (!id) return
    setBusy(true)
    try {
      await downloadBillInvoicePdf(id)
      showToast(`Invoice PDF for Bill #${id} downloaded!`)
    } catch (err) {
      showToast(err.message || 'Failed to download invoice PDF.', 'error')
    } finally {
      setBusy(false)
    }
  }

  // Cancel Bill Action
  async function handleConfirmCancelBill(e) {
    e.preventDefault()
    if (!targetCancelBillId) return
    setBusy(true)
    try {
      const res = await cancelBill(targetCancelBillId, { reason: cancelReason.trim() || 'Cancelled by pharmacist' })
      showToast(res?.message || `Bill #${targetCancelBillId} cancelled successfully.`)
      setShowCancelModal(false)
      setTargetCancelBillId(null)
      setCancelReason('')
      if (String(activeBillId) === String(targetCancelBillId)) fetchBillData(activeBillId)
      loadBillsList()
    } catch (err) {
      showToast(err.message || 'Failed to cancel bill.', 'error')
    } finally {
      setBusy(false)
    }
  }

  // Refund Action
  async function handleConfirmRefund(e) {
    e.preventDefault()
    if (!targetRefundBill) return
    const id = targetRefundBill.id || targetRefundBill.billId
    const amountNum = Number(refundAmountVal)
    if (!amountNum || amountNum <= 0) {
      showToast('Enter a valid refund amount.', 'error')
      return
    }

    setBusy(true)
    try {
      const res = await refundPayment(id, {
        amount: amountNum,
        reason: refundReasonVal.trim() || 'Refund issued by pharmacist'
      })
      showToast(res?.message || `Refund of ${formatMoney(amountNum)} issued for Bill #${id}.`)
      setShowRefundModal(false)
      setTargetRefundBill(null)
      setRefundAmountVal('')
      setRefundReasonVal('')
      if (String(activeBillId) === String(id)) fetchBillData(activeBillId)
      loadBillsList()
    } catch (err) {
      showToast(err.message || 'Failed to issue refund.', 'error')
    } finally {
      setBusy(false)
    }
  }

  // Load Branch Ledger
  const loadBranchLedger = useCallback(async () => {
    setLedgerLoading(true)
    try {
      const [transRes, reportRes] = await Promise.allSettled([
        listPaymentTransactions({ branchId, page: ledgerPage, pageSize: 50 }),
        getBranchPaymentReport(branchId)
      ])

      if (transRes.status === 'fulfilled') {
        const payload = transRes.value?.data || transRes.value || {}
        setBranchLedger(payload.items || (Array.isArray(payload) ? payload : []))
        setLedgerTotal(payload.total || (payload.items ? payload.items.length : 0))
        setLedgerHasMore(Boolean(payload.hasMore))
      }

      if (reportRes.status === 'fulfilled') {
        setBranchReport(reportRes.value?.data || reportRes.value || null)
      }
    } catch (err) {
      console.warn('Ledger load warning:', err.message)
    } finally {
      setLedgerLoading(false)
    }
  }, [branchId, ledgerPage])



  // Export Transactions CSV
  async function handleExportCsv() {
    setBusy(true)
    try {
      await exportPaymentTransactions({ branchId })
      showToast('Exporting transaction CSV...')
    } catch (err) {
      showToast(err.message || 'Transactions export completed.', 'info')
    } finally {
      setBusy(false)
    }
  }

  // Filtered Bills for Directory Tab
  const filteredBills = allBills.filter((b) => {
    const q = billsSearch.toLowerCase()
    const matchesQuery = !q || [
      b.id,
      b.billId,
      b.billNumber,
      b.patientName,
      b.patient?.name,
      b.doctorName
    ].some((v) => String(v || '').toLowerCase().includes(q))

    const st = String(b.status || b.paymentStatus || '').toLowerCase()
    let matchesStatus = true
    if (billsFilter === 'paid') matchesStatus = st === 'paid'
    else if (billsFilter === 'unpaid') matchesStatus = st === 'unpaid'
    else if (billsFilter === 'partial') matchesStatus = st.includes('part')

    return matchesQuery && matchesStatus
  })

  const grandTotal = Number(billStatus?.grandTotal ?? 0)
  const paidAmount = Number(billStatus?.paidAmount ?? 0)
  const balanceDue = Number(billStatus?.balanceDue ?? Math.max(0, grandTotal - paidAmount))
  const currencyCode = billStatus?.currency || 'INR'
  const billStatusBadge = String(billStatus?.status || (balanceDue <= 0 && grandTotal > 0 ? 'Paid' : 'Unpaid')).toLowerCase()
  const billSummary = buildConsolidatedBillSummary(billDetails, billStatus, { currency: currencyCode })

  return (
    <PharmacistLayout activeLabel="Bills & Payments">
      <div className="pm-payments">
        {/* Header */}
        <header className="pm-heading">
          <div>
            <p className="pm-breadcrumb">Pharmacist / Bills & Payments</p>
            <h1>Bills & Payments</h1>
            <p className="pm-subtitle">
              Collect Cash, Dynamic UPI QR, or Bank Transfer payments for bills, download invoices, and manage billing records.
            </p>
          </div>

          <div className="pm-actions">
            <button
              type="button"
              className="pm-button"
              onClick={() => {
                if (activeBillId) fetchBillData(activeBillId)
                loadBillsList()
              }}
              disabled={statusLoading || loadingBills}
            >
              <FiRefreshCw className={statusLoading || loadingBills ? 'animate-spin' : ''} /> Refresh
            </button>
          </div>
        </header>

        {/* Search & Lookup Existing Bills Bar */}
        <section className="pm-card" style={{ marginBottom: '20px' }}>
          <form onSubmit={handleSelectBill} style={{ display: 'flex', gap: '12px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <label className="pm-field" style={{ minWidth: '280px', flex: 1, margin: 0 }}>
              <span>Search Bills by Bill ID, Patient Name, or Phone Number</span>
              <div className="pm-input-group">
                <FiSearch />
                <input
                  type="search"
                  className="pm-input"
                  placeholder="Enter Bill ID, Patient Name, or Mobile Number..."
                  value={billIdInput}
                  onChange={(e) => {
                    setBillIdInput(e.target.value)
                    if (!e.target.value.trim()) setMatchingBills([])
                  }}
                />
              </div>
            </label>
            <button
              type="submit"
              className="pm-button pm-primary"
              disabled={statusLoading || !billIdInput.trim()}
              style={{ minHeight: '42px', padding: '0 20px' }}
            >
              <FiSearch /> Search / Load Bill
            </button>
          </form>

          {/* Multiple Matching Bills Results */}
          {matchingBills.length > 0 && (
            <div style={{ marginTop: '14px', background: '#f8fafc', padding: '12px 14px', borderRadius: '10px', border: '1px solid #cbd5e1' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <span style={{ fontSize: '13px', fontWeight: 600, color: '#334155' }}>
                  Found {matchingBills.length} matching bills. Click to view:
                </span>
                <button
                  type="button"
                  style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer', fontSize: '12px' }}
                  onClick={() => setMatchingBills([])}
                >
                  Dismiss
                </button>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {matchingBills.map((b) => {
                  const bId = b.id || b.billId || b.billNumber
                  const bName = b.patientName || b.patient?.name || 'Walk-in'
                  const bPhone = b.patientPhone || b.phone || ''
                  const bAmt = b.totalAmount || b.grandTotal || b.amount || 0
                  const isCurrent = String(bId) === String(activeBillId)
                  return (
                    <button
                      key={bId}
                      type="button"
                      className="pm-button"
                      style={{
                        background: isCurrent ? '#0284c7' : '#ffffff',
                        color: isCurrent ? '#ffffff' : '#0f172a',
                        borderColor: isCurrent ? '#0284c7' : '#cbd5e1',
                        padding: '6px 12px',
                        fontSize: '12.5px',
                        borderRadius: '8px',
                        cursor: 'pointer'
                      }}
                      onClick={() => {
                        handlePaySpecificBill(bId)
                        setMatchingBills([])
                      }}
                    >
                      <strong>#{bId}</strong> · {bName} {bPhone ? `(${bPhone})` : ''} · {formatMoney(bAmt)}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {recentBills.length > 0 && (
            <div className="pm-quick-bills" style={{ marginTop: '12px' }}>
              <span>Recent Bills:</span>
              {recentBills.slice(0, 8).map((b, idx) => {
                const bId = b.id || b.billId || b.billNumber || idx + 1
                const bName = b.patientName || b.patient?.name || ''
                const isCurrent = String(bId) === String(activeBillId)
                return (
                  <button
                    type="button"
                    key={bId}
                    className="pm-quick-pill"
                    onClick={() => {
                      handlePaySpecificBill(bId)
                    }}
                    style={{
                      background: isCurrent ? '#0284c7' : undefined,
                      color: isCurrent ? '#ffffff' : undefined,
                      borderColor: isCurrent ? '#0284c7' : undefined
                    }}
                  >
                    #{bId} {bName ? `(${bName})` : ''}
                  </button>
                )
              })}
            </div>
          )}
        </section>

            {/* Error Message */}
            {statusError && (
              <div className="pm-alert is-error" role="alert">
                <FiAlertCircle />
                <span>{statusError}</span>
              </div>
            )}

            {/* Live Bill Status Cards */}
            {activeBillId ? (
              <section className="pm-card">
                <div className="pm-card-heading">
                  <div>
                    <h2>
                      <FiFileText /> Bill #{activeBillId} Overview
                    </h2>
                    <p className="pm-subtitle">
                      Live status synced with backend payment gateway and ledger.
                    </p>
                  </div>
                  <div className="pm-actions">
                    <span className={`pm-badge is-${billStatusBadge}`}>
                      {!billStatus ? 'Awaiting status' : billStatus.status || (balanceDue <= 0 ? 'Paid' : 'Unpaid')}
                    </span>
                    <button
                      type="button"
                      className="pm-button pm-primary"
                      onClick={() => handleDownloadInvoice(activeBillId)}
                      disabled={busy}
                    >
                      <FiDownload /> Download Invoice PDF
                    </button>
                  </div>
                </div>

                {statusLoading ? (
                  <p className="pm-subtitle">Refreshing live bill status...</p>
                ) : (
                  <div className="pm-status-grid">
                    <div className="pm-stat-box">
                      <span className="pm-stat-label">Grand Total</span>
                      <span className="pm-stat-val">{formatMoney(grandTotal, currencyCode)}</span>
                    </div>
                    <div className="pm-stat-box is-paid">
                      <span className="pm-stat-label">Amount Paid</span>
                      <span className="pm-stat-val">{formatMoney(paidAmount, currencyCode)}</span>
                    </div>
                    <div className="pm-stat-box is-due">
                      <span className="pm-stat-label">Balance Due</span>
                      <span className="pm-stat-val">{formatMoney(balanceDue, currencyCode)}</span>
                    </div>
                  </div>
                )}

                {!statusLoading && billSummary.hasSummary && (
                  <div className="pm-bill-breakdown" aria-label="Consolidated bill summary">
                    <div className="pm-bill-breakdown-item">
                      <span>Medicine Subtotal</span>
                      <strong>{billSummary.medicineSubtotal != null ? formatMoney(billSummary.medicineSubtotal, currencyCode) : '—'}</strong>
                    </div>
                    <div className="pm-bill-breakdown-item">
                      <span>Discount</span>
                      <strong>{formatMoney(billSummary.discount, currencyCode)}</strong>
                    </div>
                    <div className="pm-bill-breakdown-item">
                      <span>Taxable Amount</span>
                      <strong>{billSummary.taxableAmount != null ? formatMoney(billSummary.taxableAmount, currencyCode) : '—'}</strong>
                    </div>
                    <div className="pm-bill-breakdown-item">
                      <span>
                        GST (Consolidated)
                        {billSummary.taxSplitText ? <small className="pm-bill-breakdown-note">{billSummary.taxSplitText}</small> : null}
                      </span>
                      <strong>{billSummary.gstAmount != null ? formatMoney(billSummary.gstAmount, currencyCode) : '—'}</strong>
                    </div>
                    <div className="pm-bill-breakdown-item is-total">
                      <span>Grand Total</span>
                      <strong>{billSummary.grandTotal != null ? formatMoney(billSummary.grandTotal, currencyCode) : '—'}</strong>
                    </div>
                  </div>
                )}

                {blockedAttempt?.billId === String(activeBillId) && <PaymentAttemptRecovery
                  key={blockedAttempt.billId + ':' + blockedAttempt.paymentAttemptId}
                  attempt={blockedAttempt}
                  onRefresh={() => fetchBillData(activeBillId)}
                  onResolved={async outcome => {
                    await fetchBillData(activeBillId)
                    setBlockedAttempt(null)
                    showToast(outcome === 'paid' ? 'Existing payment verified. Review the refreshed balance before collecting more money.' : 'Cashfree confirmed the previous checkout has ended. You can retry payment for the remaining balance.')
                  }}
                />}
                {/* Multi-mode Payment Area (Only when balanceDue > 0) */}
                {statusLoading || !billStatus ? <p>{statusError || 'Loading confirmed bill details...'}</p> : balanceDue > 0 ? (
                  <div className="pm-payment-layout">
                    {/* Mode Selector */}
                    <div className="pm-mode-selector">
                      <button
                        type="button"
                        className={`pm-mode-btn ${paymentMode === 'cash' ? 'is-active' : ''}`}
                        onClick={() => {
                          stopQrPolling()
                          setPaymentMode('cash')
                        }}
                      >
                        <div className="pm-mode-icon">
                          <FiDollarSign />
                        </div>
                        <div>
                          <div className="pm-mode-title">Cash at Counter</div>
                          <div className="pm-mode-desc">Record immediate cash received</div>
                        </div>
                      </button>

                      <button
                        type="button"
                        className={`pm-mode-btn ${paymentMode === 'upi' ? 'is-active' : ''}`}
                        onClick={() => {
                          setPaymentMode('upi')
                        }}
                      >
                        <div className="pm-mode-icon">
                          <FiCreditCard />
                        </div>
                        <div>
                          <div className="pm-mode-title">Dynamic UPI QR</div>
                          <div className="pm-mode-desc">Scan with PhonePe, GPay, Paytm</div>
                        </div>
                      </button>

                      <button
                        type="button"
                        className={`pm-mode-btn ${paymentMode === 'bank' ? 'is-active' : ''}`}
                        onClick={() => {
                          stopQrPolling()
                          setPaymentMode('bank')
                        }}
                      >
                        <div className="pm-mode-icon">
                          <FiShield />
                        </div>
                        <div>
                          <div className="pm-mode-title">Bank Transfer</div>
                          <div className="pm-mode-desc">NEFT, RTGS or IMPS with UTR</div>
                        </div>
                      </button>
                    </div>

                    {/* Mode Form Content */}
                    <div className="pm-mode-content">
                      {/* Cash Form */}
                      {paymentMode === 'cash' && (
                        <form onSubmit={handleCashPayment} className="pm-form-grid">
                          <h3>Record Cash Payment</h3>
                          <label className="pm-field">
                            <span>Amount Received (₹) *</span>
                            <input
                              type="number"
                              className="pm-input"
                              min="1"
                              step="0.01"
                              max={balanceDue}
                              value={cashAmount}
                              onChange={(e) => setCashAmount(e.target.value)}
                              required
                            />
                          </label>

                          <label className="pm-field">
                            <span>Counter Notes (Optional)</span>
                            <input
                              type="text"
                              className="pm-input"
                              placeholder="e.g. Received cash, returned change"
                              value={cashNotes}
                              onChange={(e) => setCashNotes(e.target.value)}
                            />
                          </label>

                          <label className="pm-split-toggle"><input type="checkbox" checked={cashToUpi} onChange={(e) => setCashToUpi(e.target.checked)} /><span>Collect the remaining balance by UPI after recording cash</span></label>
                          <button
                            type="submit"
                            className="pm-button pm-primary pm-cash-confirm-btn"
                            disabled={
                              busy ||
                              !activeBillId ||
                              !cashAmount ||
                              !Number.isFinite(Number(cashAmount)) ||
                              Number(cashAmount) <= 0 ||
                              (balanceDue > 0 && Number(cashAmount) > balanceDue)
                            }
                          >
                            <FiCheckCircle />
                            {busy ? 'Recording...' : `Confirm Cash of ${formatMoney(cashAmount || 0)}`}
                          </button>
                        </form>
                      )}

                      {/* UPI QR Form & Display */}
                      {paymentMode === 'upi' && (
                        <div className="pm-form-grid">
                          <h3>Dynamic UPI QR Payment</h3>
                          {!qrData ? (
                            <form onSubmit={handleGenerateQr} className="pm-form-grid">
                              <label className="pm-field">
                                <span>Amount to Pay (₹) *</span>
                                <input
                                  type="number"
                                  className="pm-input"
                                  min="1"
                                  step="0.01"
                                  max={balanceDue}
                                  value={upiAmount}
                                  onChange={(e) => setUpiAmount(e.target.value)}
                                  required
                                />
                              </label>

                              <button
                                type="submit"
                                className="pm-button pm-primary"
                                disabled={busy}
                              >
                                <FiCreditCard />
                                {busy ? 'Generating QR...' : 'Generate Customer QR Code'}
                              </button>
                            </form>
                          ) : (
                            <div className="pm-qr-container">
                              <p>Checkout amount: {formatMoney(qrData.amount)}{qrData.checkoutType === 'hosted_link_qr' ? ' - Scan to open Cashfree checkout' : ' - Scan to pay'}</p>
                              <div className="pm-qr-frame">
                                {qrTimerRemaining > 0 ? (<>
                                {qrData.qrImageUrl ? (
                                  <img
                                    src={qrData.qrImageUrl}
                                    alt="UPI QR Code"
                                    className="pm-qr-image"
                                  />
                                ) : (
                                  <div>
                                    <p>QR Code Ready</p>
                                    <code>{qrData.qrId}</code>
                                  </div>
                                )}
                                </>) : <p>QR expired. Check payment status before generating another QR.</p>}
                              </div>

                              <div className="pm-qr-timer">
                                <FiClock /> Expires in {Math.floor(qrTimerRemaining / 60)}:
                                {String(qrTimerRemaining % 60).padStart(2, '0')}
                              </div>

                              <div className="pm-qr-poll-status">
                                <span className="pm-pulse-dot" />
                                <span>Listening for UPI payment confirmation...</span>
                              </div>

                              <div className="pm-actions">
                                <button
                                  type="button"
                                  className="pm-button"
                                  onClick={() => {
                                    stopQrPolling()
                                    setQrData(null)
                                  }}
                                >
                                  <FiX /> Close QR
                                </button>
                                <button
                                  type="button"
                                  className="pm-button"
                                  onClick={handleSimulateQrPayment}
                                  title="Instant test approval for demo environments"
                                >
                                  Simulate Customer Payment
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Bank Transfer Form */}
                      {paymentMode === 'bank' && (
                        <form onSubmit={handleBankTransferSubmit} className="pm-form-grid">
                          <h3>Bank Transfer / NEFT / RTGS</h3>
                          <label className="pm-field">
                            <span>Transfer Amount (₹) *</span>
                            <input
                              type="number"
                              className="pm-input"
                              min="1"
                              step="0.01"
                              value={bankAmount}
                              onChange={(e) => setBankAmount(e.target.value)}
                              required
                            />
                          </label>

                          <label className="pm-field">
                            <span>UTR / Transaction Reference Number *</span>
                            <input
                              type="text"
                              className="pm-input"
                              placeholder="e.g. UTR1234567890"
                              value={bankUtr}
                              onChange={(e) => setBankUtr(e.target.value)}
                              required
                            />
                          </label>

                          <label className="pm-field">
                            <span>Sender Bank Name (Optional)</span>
                            <input
                              type="text"
                              className="pm-input"
                              placeholder="e.g. HDFC Bank, SBI"
                              value={bankName}
                              onChange={(e) => setBankName(e.target.value)}
                            />
                          </label>

                          <button
                            type="submit"
                            className="pm-button pm-primary"
                            disabled={busy}
                          >
                            <FiShield />
                            {busy ? 'Submitting...' : 'Submit Transfer for Verification'}
                          </button>

                          {bankNotice && (
                            <div className="pm-alert is-info">
                              <div>
                                <strong>Transfer ID #{bankNotice.transferId} Logged.</strong>
                                <p style={{ margin: '4px 0 8px', fontSize: '12px' }}>
                                  Bill balance remains unchanged until Pharmacy Admin confirms this bank transfer.
                                </p>
                                <button
                                  type="button"
                                  className="pm-button"
                                  onClick={() => handleConfirmTransfer(bankNotice.transferId, 'Confirm')}
                                >
                                  Confirm Transfer (Admin Approval)
                                </button>
                              </div>
                            </div>
                          )}
                        </form>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="pm-alert is-success" style={{ marginTop: '16px' }}>
                    <FiCheckCircle style={{ fontSize: '20px' }} />
                    <div>
                      <strong>This bill is fully settled!</strong>
                      <p style={{ margin: '2px 0 0', fontSize: '12.5px' }}>
                        No balance due. You can download and print the completed invoice PDF for the patient.
                      </p>
                    </div>
                  </div>
                )}

                {/* Payment History Table (GET /api/payments/bills/{billId}/history) */}
                {billStatusBadge === 'paid' && Number.isFinite(Number(billStatus?.balanceDue)) && Number(billStatus.balanceDue) === 0 && <MedicineBillReceipt billId={activeBillId} status={billStatus} initialBill={billDetails} />}

                <div style={{ marginTop: '24px' }}>
                  <div className="pm-card-heading">
                    <h3>Payment History ({historyTotal})</h3>
                    <button
                      type="button"
                      className="pm-button"
                      onClick={() => fetchBillData(activeBillId)}
                      disabled={historyLoading}
                    >
                      <FiRefreshCw className={historyLoading ? 'animate-spin' : ''} /> Refresh History
                    </button>
                  </div>

                  <div className="pm-table-scroll">
                    <table className="pm-table">
                      <thead>
                        <tr>
                          <th>Payment ID</th>
                          <th>Payment Mode</th>
                          <th>Paid Amount</th>
                          <th>Refunded</th>
                          <th>Transaction / UTR ID</th>
                          <th>Status</th>
                          <th>Payment Date</th>
                        </tr>
                      </thead>
                      <tbody>
                        {historyItems.length > 0 ? (
                          historyItems.map((item, idx) => {
                            const pId = item.paymentId || item.id || idx + 1
                            const pStatus = String(item.status || 'Success').toLowerCase()
                            return (
                              <tr key={pId}>
                                <td>#{pId}</td>
                                <td>
                                  <strong>{item.paymentMode || item.mode || 'Cash'}</strong>
                                </td>
                                <td>{formatMoney(item.paidAmount ?? item.amount, currencyCode)}</td>
                                <td>{item.refundedAmount ? formatMoney(item.refundedAmount, currencyCode) : '—'}</td>
                                <td>
                                  <code>{item.transactionId || item.utr || '—'}</code>
                                </td>
                                <td>
                                  <span className={`pm-badge is-${pStatus}`}>
                                    {item.status || 'Success'}
                                  </span>
                                </td>
                                <td>{formatDate(item.paymentDate || item.createdAt)}</td>
                              </tr>
                            )
                          })
                        ) : (
                          <tr>
                            <td colSpan={7} className="pm-empty-table">
                              {historyLoading ? 'Loading payment records...' : 'No payments recorded for this bill yet.'}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </section>
            ) : (
              <section className="pm-card" style={{ textAlign: 'center', padding: '50px 20px' }}>
                <FiCreditCard style={{ fontSize: '52px', color: '#94a3b8', margin: '0 auto 14px' }} />
                <h3 style={{ fontSize: '18px', fontWeight: 700, margin: '0 0 6px', color: '#1e293b' }}>
                  No Bill Selected
                </h3>
                <p className="pm-subtitle" style={{ maxWidth: '440px', margin: '0 auto', color: '#64748b' }}>
                  Enter an existing Bill ID, Patient Name, or Mobile Number above, or select a bill from Recent Bills.
                </p>
              </section>
            )}



        {/* Modal: Cancel Bill */}
        {showCancelModal && (
          <div className="pm-modal-overlay" onClick={() => setShowCancelModal(false)}>
            <div className="pm-modal" onClick={(e) => e.stopPropagation()}>
              <div className="pm-modal-header">
                <h2>
                  <FiX /> Cancel Bill #{targetCancelBillId}
                </h2>
                <button
                  type="button"
                  className="pm-modal-close"
                  onClick={() => setShowCancelModal(false)}
                >
                  <FiX />
                </button>
              </div>

              <form onSubmit={handleConfirmCancelBill} className="pm-form-grid">
                <label className="pm-field">
                  <span>Cancellation Reason</span>
                  <input
                    type="text"
                    className="pm-input"
                    placeholder="Enter reason for cancelling this bill..."
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    required
                  />
                </label>

                <div className="pm-actions" style={{ justifyContent: 'flex-end', marginTop: '10px' }}>
                  <button
                    type="button"
                    className="pm-button"
                    onClick={() => setShowCancelModal(false)}
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    className="pm-button pm-primary"
                    disabled={busy}
                    style={{ background: '#dc2626' }}
                  >
                    {busy ? 'Cancelling...' : 'Confirm Cancellation'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Modal: Refund Payment */}
        {showRefundModal && targetRefundBill && (
          <div className="pm-modal-overlay" onClick={() => setShowRefundModal(false)}>
            <div className="pm-modal" onClick={(e) => e.stopPropagation()}>
              <div className="pm-modal-header">
                <h2>
                  <FiDollarSign /> Refund Bill #{targetRefundBill.id || targetRefundBill.billId}
                </h2>
                <button
                  type="button"
                  className="pm-modal-close"
                  onClick={() => setShowRefundModal(false)}
                >
                  <FiX />
                </button>
              </div>

              <form onSubmit={handleConfirmRefund} className="pm-form-grid">
                <label className="pm-field">
                  <span>Refund Amount (₹) *</span>
                  <input
                    type="number"
                    className="pm-input"
                    min="1"
                    step="0.01"
                    value={refundAmountVal}
                    onChange={(e) => setRefundAmountVal(e.target.value)}
                    required
                  />
                </label>

                <label className="pm-field">
                  <span>Refund Reason</span>
                  <input
                    type="text"
                    className="pm-input"
                    placeholder="Enter reason for refund..."
                    value={refundReasonVal}
                    onChange={(e) => setRefundReasonVal(e.target.value)}
                    required
                  />
                </label>

                <div className="pm-actions" style={{ justifyContent: 'flex-end', marginTop: '10px' }}>
                  <button
                    type="button"
                    className="pm-button"
                    onClick={() => setShowRefundModal(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="pm-button pm-primary"
                    disabled={busy}
                  >
                    {busy ? 'Processing...' : 'Issue Refund'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </PharmacistLayout>
  )
}

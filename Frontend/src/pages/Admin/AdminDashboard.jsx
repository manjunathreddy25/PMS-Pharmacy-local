import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { 
  getInventory, 
  getPharmacyAdminDashboard, 
  listMedicines, 
  listBills, 
  getDailySalesReport, 
  getPharmacyPayments,
  readLocalMedicines,
  listPharmacyBranches,
  syncPharmacyAdminTenantContext,
  isAbortError
} from '../../config/api'
import AdminLayout from './AdminLayout'
import DashboardGreetingCard from '../../components/DashboardGreetingCard'
import { buildMainBranchRecord, countDisplayBranches } from './branchUtils'

function parseFlexibleDate(raw) {
  if (!raw) return null
  if (raw instanceof Date) return isNaN(raw.getTime()) ? null : raw
  const s = String(raw).trim()
  if (!s || s === '-') return null
  let d = new Date(s)
  if (!isNaN(d.getTime())) return d
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
  if (dmy) {
    d = new Date(`${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`)
    if (!isNaN(d.getTime())) return d
  }
  const my = s.match(/^(\d{1,2})[/-](\d{4})$/)
  if (my) {
    d = new Date(`${my[2]}-${my[1].padStart(2, '0')}-01`)
    if (!isNaN(d.getTime())) return d
  }
  if (/^\d{5}$/.test(s)) {
    const excelEpoch = new Date(1899, 11, 30)
    d = new Date(excelEpoch.getTime() + Number(s) * 86400000)
    if (!isNaN(d.getTime())) return d
  }
  return null
}

const unwrap = (response) => response?.data?.dashboard || response?.data || response?.dashboard || response || {}
const unwrapArray = (response) => {
  if (Array.isArray(response)) return response
  if (!response || typeof response !== 'object') return []
  const data = response?.data ?? response?.Data ?? response
  if (Array.isArray(data)) return data
  const candidateKeys = [
    'bills', 'Bills',
    'payments', 'Payments',
    'branches', 'Branches',
    'medicines', 'Medicines',
    'inventory', 'Inventory',
    'items', 'Items',
    'results', 'Results',
    'records', 'Records',
    'prescriptions', 'Prescriptions',
    'sales', 'Sales',
    'data', 'Data',
  ]
  for (const k of candidateKeys) {
    if (Array.isArray(data?.[k])) return data[k]
    if (Array.isArray(response?.[k])) return response[k]
  }
  return []
}
const pick = (source, keys, fallback = 0) => {
  if (!source || typeof source !== 'object') return fallback
  for (const key of keys) {
    const val = source[key]
    if (val !== undefined && val !== null && val !== '') return val
  }
  return fallback
}
const list = (source, keys) => {
  if (!source || typeof source !== 'object') return []
  for (const key of keys) {
    if (Array.isArray(source[key])) return source[key]
  }
  return []
}
const text = (source, keys, fallback = '-') => {
  if (!source || typeof source !== 'object') return fallback
  const val = pick(source, keys, null)
  if (val === null || val === undefined || val === '') return fallback
  if (typeof val === 'object') {
    if (val instanceof Date) return val.toISOString().split('T')[0]
    return val.name || val.categoryName || val.title || val.medicineName || val.userName || val.label || fallback
  }
  return String(val)
}

function extractAnyStock(m) {
  if (!m || typeof m !== 'object') return 0
  const candidates = [
    m.StockQuantity, m.stockQuantity,
    m.Quantity, m.quantity,
    m.Stock, m.stock,
    m.availableQty, m.availableStock, m.AvailableStock,
    m.currentStock, m.CurrentStock,
    m.initialStockCount, m.InitialStockCount,
    m.qty, m.Qty
  ]
  for (const c of candidates) {
    const num = Number(c)
    if (c !== undefined && c !== null && c !== '' && !isNaN(num) && num > 0) {
      return num
    }
  }
  return 0
}

function getItemStock(item) {
  if (!item || typeof item !== 'object') return 0
  const candidates = [
    item.StockQuantity, item.stockQuantity,
    item.Quantity, item.quantity,
    item.Stock, item.stock,
    item.availableQty, item.availableStock, item.AvailableStock,
    item.currentStock, item.CurrentStock,
    item.initialStockCount, item.InitialStockCount,
    item.qty, item.Qty
  ]
  for (const c of candidates) {
    const num = Number(c)
    if (c !== undefined && c !== null && c !== '' && !isNaN(num) && num > 0) {
      return num
    }
  }
  const unitMatch = String(item?.unit || '').trim().match(/^(\d+)\s*(units?|tablets?|capsules?|strips?|bottles?|vials?|packs?)?$/i)
  if (unitMatch && Number(unitMatch[1]) > 0) return Number(unitMatch[1])
  for (const c of candidates) {
    const num = Number(c)
    if (c !== undefined && c !== null && c !== '' && !isNaN(num)) {
      return num
    }
  }
  return 0
}

function AdminDashboard() {
  const navigate = useNavigate()
  const [dashboard, setDashboard] = useState(null)
  const [medicinesList, setMedicinesList] = useState([])
  const [inventoryList, setInventoryList] = useState([])
  const [billsList, setBillsList] = useState([])
  const [dailySalesData, setDailySalesData] = useState(null)
  const [paymentsList, setPaymentsList] = useState([])
  const [branchesList, setBranchesList] = useState([])
  const [branchesLoaded, setBranchesLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [salesFilter, setSalesFilter] = useState('7d')
  const [dashboardError, setDashboardError] = useState('')
  const dashboardRequest = useRef(0)
  const controllersRef = useRef(new Map())

  function getChildSignal(name) {
    const prev = controllersRef.current.get(name)
    if (prev) {
      try { prev.abort('superseded') } catch {}
    }
    const ctrl = new AbortController()
    controllersRef.current.set(name, ctrl)
    return ctrl.signal
  }

  async function loadDashboardData({ forceBranches = false } = {}) {
    const token = sessionStorage.getItem('pharmacyAdminToken') || localStorage.getItem('pharmacyAdminToken') || sessionStorage.getItem('superAdminToken') || localStorage.getItem('superAdminToken')
    if (!token) {
      setLoading(false)
      return
    }

    const currentRequestId = ++dashboardRequest.current

    let activePharmacyId = String(sessionStorage.getItem('workingPharmacyId') || localStorage.getItem('workingPharmacyId') || '')
    let assignment = JSON.parse(sessionStorage.getItem('pharmacyAdminAssignment') || localStorage.getItem('pharmacyAdminAssignment') || '{}')
    let user = JSON.parse(sessionStorage.getItem('pharmacyAdminUser') || localStorage.getItem('pharmacyAdminUser') || '{}')
    let isAssigned = Boolean(assignment?.isPharmacyAssigned || user?.isPharmacyAssigned || activePharmacyId || assignment?.pharmacyId || user?.pharmacyId)

    if (!isAssigned) {
      try {
        const synced = await syncPharmacyAdminTenantContext()
        if (synced?.pharmacyId) {
          activePharmacyId = String(synced.pharmacyId)
          isAssigned = true
        }
      } catch {}
    }

    if (!isAssigned) {
      if (currentRequestId === dashboardRequest.current) {
        setDashboard({})
        setMedicinesList([])
        setInventoryList([])
        setBillsList([])
        setDailySalesData(null)
        setPaymentsList([])
        setBranchesList([])
        setBranchesLoaded(true)
        setLoading(false)
      }
      return
    }

    setLoading(true)

    // Stage 1: Fast metrics and branch overview with independent controllers
    const pDash = getPharmacyAdminDashboard({ range: 'today' }, { signal: getChildSignal('dashboard'), timeout: 15000 })
    const pBranch = listPharmacyBranches(
      {},
      { signal: getChildSignal('branches'), timeout: 15000, ...(forceBranches ? { force: true } : {}) }
    )

    Promise.allSettled([pDash, pBranch]).then(([dashRes, branchRes]) => {
      if (currentRequestId !== dashboardRequest.current) return
      if (dashRes.status === 'fulfilled') setDashboard(unwrap(dashRes.value))
      if (branchRes.status === 'fulfilled') {
        setBranchesList(unwrapArray(branchRes.value))
        setBranchesLoaded(true)
      } else if (!isAbortError(branchRes.reason)) {
        setBranchesLoaded(true)
      }
    })

    // Stage 2: Operational Data with independent controllers
    const pMed = listMedicines({}, { signal: getChildSignal('medicines'), timeout: 20000, throwOnError: true })
    const pInv = getInventory({}, { signal: getChildSignal('inventory'), timeout: 20000 })
    const pBills = listBills({}, { signal: getChildSignal('bills'), timeout: 20000 })
    const pDaily = getDailySalesReport({ range: '30d', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, { signal: getChildSignal('dailySales'), timeout: 20000 })
    const pPay = getPharmacyPayments({}, { signal: getChildSignal('payments'), timeout: 20000 })

    pMed
      .then((res) => {
        controllersRef.current.delete('medicines')
        if (currentRequestId === dashboardRequest.current) setMedicinesList(unwrapArray(res))
      })
      .catch((err) => {
        controllersRef.current.delete('medicines')
        if (isAbortError(err)) return
        if (currentRequestId === dashboardRequest.current) {
          setDashboardError(err?.message || 'Unable to load live medicines.')
        }
      })

    pInv
      .then((res) => {
        controllersRef.current.delete('inventory')
        if (currentRequestId === dashboardRequest.current) setInventoryList(unwrapArray(res))
      })
      .catch(() => { controllersRef.current.delete('inventory') })

    pBills
      .then((res) => {
        controllersRef.current.delete('bills')
        if (currentRequestId === dashboardRequest.current) setBillsList(unwrapArray(res))
      })
      .catch(() => { controllersRef.current.delete('bills') })

    pDaily
      .then((res) => {
        controllersRef.current.delete('dailySales')
        if (currentRequestId === dashboardRequest.current) setDailySalesData(unwrap(res))
      })
      .catch(() => { controllersRef.current.delete('dailySales') })

    pPay
      .then((res) => {
        controllersRef.current.delete('payments')
        if (currentRequestId === dashboardRequest.current) setPaymentsList(unwrapArray(res))
      })
      .catch(() => { controllersRef.current.delete('payments') })

    Promise.allSettled([pDash, pBranch, pMed, pInv, pBills, pDaily, pPay])
      .then((results) => {
        if (currentRequestId !== dashboardRequest.current) return
        const [dashRes, branchRes, medRes, invRes, billsRes, dailyRes, payRes] = results
        const rejections = results.filter((r) => r.status === 'rejected')
        const realRejections = rejections.filter((r) => !isAbortError(r.reason))

        let authExpired = false
        realRejections.forEach((res) => {
          if (res.reason?.status === 401 || /401|unauthorized|session has expired/i.test(res.reason?.message)) {
            authExpired = true
          }
        })

        if (authExpired) {
          setDashboardError('Your session has expired or is unauthorized. Please log in again.')
        } else if (realRejections.length === results.length && results.length > 0) {
          setDashboardError('Unable to connect to dashboard services. Check backend connection.')
        } else if (dashRes.status === 'rejected' && !isAbortError(dashRes.reason) && realRejections.length >= 4) {
          setDashboardError(dashRes.reason?.message || 'Unable to load dashboard data.')
        } else if (medRes.status === 'rejected' && !isAbortError(medRes.reason)) {
          setDashboardError(medRes.reason?.message || 'Unable to load live medicines.')
        } else {
          setDashboardError('')
        }

        if (dashRes.status === 'fulfilled') setDashboard(unwrap(dashRes.value))
        if (branchRes.status === 'fulfilled') {
          setBranchesList(unwrapArray(branchRes.value))
          setBranchesLoaded(true)
        } else if (!isAbortError(branchRes.reason)) {
          setBranchesLoaded(true)
        }
      })
      .finally(() => {
        if (currentRequestId === dashboardRequest.current) {
          setLoading(false)
        }
      })
  }

  useEffect(() => {
    let isMounted = true

    loadDashboardData()

    let syncTimeout = null
    function handleDashboardSync(e) {
      if (!isMounted) return
      if (e?.type === 'storage' && e?.key && !['workingPharmacyId', 'workingBranchId', 'pharmacyAdminAssignment', 'pharmacyAdminUser'].includes(e.key)) {
        return
      }
      const forceBranches = e?.type === 'pms:branches-updated' || e?.type === 'pms:tenant-updated' || e?.type === 'storage'
      clearTimeout(syncTimeout)
      syncTimeout = setTimeout(() => {
        if (isMounted) loadDashboardData({ forceBranches })
      }, 150)
    }

    const refreshVisibleDashboard = () => { if (document.visibilityState !== 'hidden') handleDashboardSync() }
    const reportInterval = setInterval(refreshVisibleDashboard, 30000)
    window.addEventListener('focus', refreshVisibleDashboard)
    window.addEventListener('online', refreshVisibleDashboard)
    window.addEventListener('pms:payments-updated', refreshVisibleDashboard)
    window.addEventListener('pms:reports-updated', refreshVisibleDashboard)
    document.addEventListener('visibilitychange', refreshVisibleDashboard)
    window.addEventListener('pms:medicines-updated', handleDashboardSync)
    window.addEventListener('pms:stock-updated', handleDashboardSync)
    window.addEventListener('pms:purchase-orders-updated', handleDashboardSync)
    window.addEventListener('pms:branches-updated', handleDashboardSync)
    window.addEventListener('pms:tenant-updated', handleDashboardSync)
    window.addEventListener('storage', handleDashboardSync)

    return () => {
      clearInterval(reportInterval)
      window.removeEventListener('focus', refreshVisibleDashboard)
      window.removeEventListener('online', refreshVisibleDashboard)
      window.removeEventListener('pms:payments-updated', refreshVisibleDashboard)
      window.removeEventListener('pms:reports-updated', refreshVisibleDashboard)
      document.removeEventListener('visibilitychange', refreshVisibleDashboard)
      isMounted = false
      clearTimeout(syncTimeout)
      dashboardRequest.current += 1
      controllersRef.current.forEach((ctrl) => {
        try { ctrl.abort('unmount') } catch {}
      })
      controllersRef.current.clear()
      window.removeEventListener('pms:medicines-updated', handleDashboardSync)
      window.removeEventListener('pms:stock-updated', handleDashboardSync)
      window.removeEventListener('pms:purchase-orders-updated', handleDashboardSync)
      window.removeEventListener('pms:branches-updated', handleDashboardSync)
      window.removeEventListener('pms:tenant-updated', handleDashboardSync)
      window.removeEventListener('storage', handleDashboardSync)
    }
  }, [])

  useEffect(() => {
    function handleUnauthorized(e) {
      setDashboardError(e?.detail?.message || 'Your session has expired. Please log in again.')
    }
    window.addEventListener('pms:auth-unauthorized', handleUnauthorized)
    return () => window.removeEventListener('pms:auth-unauthorized', handleUnauthorized)
  }, [])

  const view = useMemo(() => {
    const source = dashboard?.summary || dashboard?.stats || dashboard || {}

    // Master medicine pooling: ensure all local catalogue details (stock, quantity, batchNumber, expiryDate)
    // are merged with any backend records
    const localMeds = typeof readLocalMedicines === 'function' ? readLocalMedicines() : []
    const medMap = new Map()

    // 1. First populate with local medicines (which contain full imported/catalog fields)
    localMeds.forEach((m) => {
      const k = String(m?.id || m?._id || m?.medicineCode || m?.code || m?.name || '').trim().toLowerCase()
      const nameKey = String(m?.name || m?.medicineName || '').trim().toLowerCase()
      const qty = extractAnyStock(m)
      const rawBatch = m?.batchNumber || m?.BatchNumber || m?.batchNo || m?.BatchNo || m?.medicineCode || m?.code || 'BAT-01'
      const rawExpiry = m?.expiryDate || m?.ExpiryDate || m?.expiresAt || m?.expiry || '-'
      const rawStatus = m?.status || m?.catalogueStatus || (qty > 0 ? 'Active' : 'Out of Stock')

      const normalized = {
        ...m,
        medicineName: m?.name || m?.medicineName || m?.genericName || '-',
        name: m?.name || m?.medicineName || m?.genericName || '-',
        genericName: m?.genericName || m?.name || '-',
        category: m?.category || m?.categoryName || 'General',
        dosageForm: m?.dosageForm || m?.form || 'Tablet',
        strength: m?.strength || '-',
        unit: m?.unit || m?.dosageForm || 'Tablet',
        batchNo: rawBatch,
        batchNumber: rawBatch,
        quantity: qty,
        stock: qty,
        availableQty: qty,
        StockQuantity: qty,
        expiryDate: rawExpiry,
        reorderLevel: Number(m?.reorderLevel ?? m?.reorderStockLevel ?? m?.minStock ?? 5) || 5,
        status: rawStatus,
        isActive: String(rawStatus).toLowerCase() === 'active'
      }
      if (k) medMap.set(k, normalized)
      if (nameKey) medMap.set(`name:${nameKey}`, normalized)
    })

    // 2. Merge backend medicinesList
    const backendMeds = Array.isArray(medicinesList) ? medicinesList : []
    backendMeds.forEach((m) => {
      const k = String(m?.id || m?._id || m?.medicineCode || m?.code || m?.name || '').trim().toLowerCase()
      const nameKey = String(m?.name || m?.medicineName || '').trim().toLowerCase()
      const existing = (k && medMap.get(k)) || (nameKey && medMap.get(`name:${nameKey}`)) || {}
      
      const backendQty = extractAnyStock(m)
      const existingQty = extractAnyStock(existing)
      const finalQty = backendQty > 0 ? backendQty : (existingQty > 0 ? existingQty : 0)

      const rawBatch = m?.batchNo || m?.batchNumber || m?.BatchNumber || existing.batchNumber || existing.batchNo || m?.code || existing.code || 'BAT-01'
      const rawExpiry = m?.expiryDate || m?.ExpiryDate || m?.expiresAt || existing.expiryDate || existing.expiresAt || '-'
      const rawStatus = m?.status || m?.catalogueStatus || existing.status || (finalQty > 0 ? 'Active' : 'Out of Stock')

      const merged = {
        ...existing,
        ...m,
        medicineName: m?.name || m?.medicineName || existing.medicineName || '-',
        name: m?.name || m?.medicineName || existing.name || '-',
        genericName: m?.genericName || existing.genericName || m?.name || '-',
        category: m?.category || m?.categoryName || existing.category || 'General',
        dosageForm: m?.dosageForm || m?.form || existing.dosageForm || 'Tablet',
        strength: m?.strength || existing.strength || '-',
        unit: m?.unit || existing.unit || 'Tablet',
        batchNo: rawBatch,
        batchNumber: rawBatch,
        quantity: finalQty,
        stock: finalQty,
        availableQty: finalQty,
        StockQuantity: finalQty,
        expiryDate: rawExpiry,
        reorderLevel: Number(m?.reorderLevel ?? existing.reorderLevel ?? 5) || 5,
        status: rawStatus,
        isActive: String(rawStatus).toLowerCase() === 'active'
      }
      if (k) medMap.set(k, merged)
      if (nameKey) medMap.set(`name:${nameKey}`, merged)
    })

    // 3. Merge inventoryList items if not already present
    const backendInv = Array.isArray(inventoryList) ? inventoryList : []
    backendInv.forEach((inv) => {
      const k = String(inv?.id || inv?._id || inv?.medicineCode || inv?.code || inv?.medicineName || '').trim().toLowerCase()
      const nameKey = String(inv?.medicineName || inv?.name || '').trim().toLowerCase()
      if ((k && !medMap.has(k)) && (!nameKey || !medMap.has(`name:${nameKey}`))) {
        const qty = extractAnyStock(inv)
        const rawBatch = inv?.batchNo || inv?.batchNumber || inv?.BatchNumber || inv?.code || 'BAT-01'
        const rawExpiry = inv?.expiryDate || inv?.ExpiryDate || inv?.expiresAt || '-'
        const rawStatus = inv?.status || (qty > 0 ? 'Active' : 'Out of Stock')
        const invNormalized = {
          ...inv,
          medicineName: inv?.medicineName || inv?.name || '-',
          name: inv?.medicineName || inv?.name || '-',
          batchNo: rawBatch,
          batchNumber: rawBatch,
          quantity: qty,
          stock: qty,
          availableQty: qty,
          StockQuantity: qty,
          expiryDate: rawExpiry,
          reorderLevel: Number(inv?.reorderLevel ?? 5) || 5,
          status: rawStatus,
          isActive: String(rawStatus).toLowerCase() === 'active'
        }
        if (k) medMap.set(k, invNormalized)
        if (nameKey) medMap.set(`name:${nameKey}`, invNormalized)
      }
    })

    // Extract unique master medicines in reliable sequence
    const seenKeys = new Set()
    const masterMedicines = []
    medMap.forEach((m) => {
      const idKey = String(m?.id || m?._id || m?.medicineCode || m?.code || m?.name).trim().toLowerCase()
      if (idKey && !seenKeys.has(idKey)) {
        seenKeys.add(idKey)
        masterMedicines.push(m)
      }
    })

    const effectiveMedicines = masterMedicines.length > 0 
      ? masterMedicines 
      : (localMeds.length > 0 ? localMeds : backendMeds)

    // "stocks should come from medicines" - derive stock directly from the medicine records!
    const effectiveStock = effectiveMedicines.map((m, idx) => {
      const qty = getItemStock(m)
      const rawBatch = m?.batchNumber || m?.batchNo || m?.batchId || m?.medicineCode || m?.code || `BAT-${String(idx + 1).padStart(4, '0')}`
      const rawExpiry = m?.expiryDate || m?.ExpiryDate || m?.expiresAt || m?.expiry || '-'
      const reorder = Number(m?.reorderLevel ?? m?.reorderStockLevel ?? m?.minStock ?? 5) || 5
      const isInactive = String(m?.status || '').toLowerCase().includes('inactive')

      let status = 'In Stock'
      if (isInactive) status = 'Inactive'
      else if (qty <= 0) status = 'Out of Stock'
      else if (qty <= reorder) status = 'Low Stock'

      return {
        ...m,
        medicineName: m?.name || m?.medicineName || m?.genericName || '-',
        name: m?.name || m?.medicineName || m?.genericName || '-',
        batchNo: rawBatch,
        batchNumber: rawBatch,
        quantity: qty,
        stock: qty,
        availableQty: qty,
        expiryDate: rawExpiry,
        status,
      }
    })

    const computedLowStock = effectiveMedicines.filter((m) => {
      const qty = getItemStock(m)
      const reorder = Number(pick(m, ['reorderLevel', 'reorderStockLevel', 'minStock', 'minimumStock'], 5))
      return qty > 0 && qty <= reorder
    }).length

    const now = Date.now()
    const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000
    const computedExpiryAlerts = effectiveStock.filter((item) => {
      if (item?.daysLeft !== undefined && item?.daysLeft !== null && item?.daysLeft !== '') {
        return Number(item.daysLeft) <= 90
      }
      const rawDate = item?.expiryDate || item?.ExpiryDate || item?.expiry || item?.expiresAt || item?.batch?.expiryDate
      if (!rawDate || rawDate === '-') return false
      const expDate = parseFlexibleDate(rawDate)
      if (!expDate) return false
      const today = new Date()
      today.setHours(0, 0, 0, 0)
      expDate.setHours(0, 0, 0, 0)
      const daysDiff = Math.round((expDate.getTime() - today.getTime()) / 86400000)
      return daysDiff <= 90
    }).length

    // Calculate total sales from pharmacist billing, dispensing, and daily reports
    const dashSalesNum = Number(pick(source, ['todaySales', 'salesToday', 'dailySales', 'totalSales', 'totalRevenue', 'todayRevenue', 'revenue', 'sales'], 0)) || 0
    const billsTotal = billsList.reduce((acc, b) => {
      const amt = Number(b?.totalAmount || b?.total || b?.amount || b?.grandTotal || b?.paidAmount || 0)
      return acc + (!isNaN(amt) && amt > 0 ? amt : 0)
    }, 0)
    const paymentsTotal = paymentsList.reduce((acc, p) => {
      const amt = Number(p?.paidAmount || p?.amount || p?.total || 0)
      return acc + (!isNaN(amt) && amt > 0 ? amt : 0)
    }, 0)
    const dailyTotal = Number(dailySalesData?.totalSales || dailySalesData?.totalRevenue || dailySalesData?.total || dailySalesData?.sales || 0) || 0
    let localSales = 0
    try {
      const storedBills = JSON.parse(localStorage.getItem('pms_bills') || sessionStorage.getItem('pms_bills') || '[]')
      if (Array.isArray(storedBills)) {
        localSales = storedBills.reduce((acc, b) => acc + (Number(b?.totalAmount || b?.amount || 0) || 0), 0)
      }
    } catch {}

    const totalSalesValue = Math.max(dashSalesNum, billsTotal, paymentsTotal, dailyTotal, localSales)

    const rawLowStock = Number(pick(source, ['lowStock', 'lowStockCount', 'lowStockMedicines'], 0)) || 0
    const rawExpiryAlerts = Number(pick(source, ['expiryAlerts', 'expiryAlertsCount', 'nearExpiryCount'], 0)) || 0
    const lowStock = Math.max(rawLowStock, computedLowStock)
    const expiryAlerts = Math.max(rawExpiryAlerts, computedExpiryAlerts)

    // Compute total unique branches using the exact same resolution rules as the Branches page
    const activePharmacyId = String(sessionStorage.getItem('workingPharmacyId') || localStorage.getItem('workingPharmacyId') || '')
    const assignment = JSON.parse(sessionStorage.getItem('pharmacyAdminAssignment') || localStorage.getItem('pharmacyAdminAssignment') || '{}')
    const user = JSON.parse(sessionStorage.getItem('pharmacyAdminUser') || localStorage.getItem('pharmacyAdminUser') || '{}')
    const hasPharmacy = Boolean(assignment?.pharmacyId || user?.pharmacyId || activePharmacyId || assignment?.isPharmacyAssigned || user?.isPharmacyAssigned)
    const mainBranchRecord = hasPharmacy ? buildMainBranchRecord() : null
    const totalBranchesCount = hasPharmacy ? countDisplayBranches(branchesList, mainBranchRecord) : 0

    return {
      source,
      totalSalesValue,
      billsCount: billsList.length,
      stats: [
        {
          id: 'sales',
          label: 'Total Sales',
          val: `₹${Number(totalSalesValue || 0).toLocaleString('en-IN')}`,
          subText: 'From pharmacist sales',
          badgeText: '+0% today',
          route: '/admin/dispensing',
          color: '#0878e8',
          bgColor: '#eaf4ff',
          borderColor: 'rgba(8, 120, 232, 0.2)',
          icon: (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="1" x2="12" y2="23" />
              <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
            </svg>
          )
        },
        {
          id: 'branches',
          label: 'Total Branches',
          val: totalBranchesCount,
          subText: 'Active branches',
          badgeText: 'Live',
          route: '/admin/branches',
          color: '#0d9488',
          bgColor: '#f0fdfa',
          borderColor: 'rgba(13, 148, 136, 0.2)',
          icon: (
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 21h18" />
              <path d="M5 21V7l8-4v18" />
              <path d="M19 21V11l-6-4" />
              <path d="M9 9h1" />
              <path d="M9 13h1" />
              <path d="M9 17h1" />
            </svg>
          )
        },
        {
          id: 'totalMedicines',
          label: 'Total Medicines',
          val: effectiveMedicines.length,
          subText: 'All branches combined',
          badgeText: 'In Stock',
          route: '/admin/medicines',
          color: '#16a34a',
          bgColor: '#f0fdf4',
          borderColor: 'rgba(22, 163, 74, 0.2)',
          icon: (
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z" />
              <path d="m8.5 8.5 7 7" />
            </svg>
          )
        },
        {
          id: 'lowStock',
          label: 'Low Stock',
          val: lowStock,
          subText: 'All branches combined',
          badgeText: 'Alert',
          route: '/admin/stock?view=low',
          color: '#f59e0b',
          bgColor: '#fff7e6',
          borderColor: 'rgba(245, 158, 11, 0.2)',
          icon: (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
          )
        },
        {
          id: 'expiryAlerts',
          label: 'Expiry Alerts',
          val: expiryAlerts,
          subText: 'All branches combined',
          badgeText: 'Near Expiry',
          route: '/admin/expiry-alerts',
          color: '#ef4444',
          bgColor: '#fff0f0',
          borderColor: 'rgba(239, 68, 68, 0.2)',
          icon: (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
          )
        }
      ],
      topMedicines: effectiveMedicines,
      recentStock: effectiveStock,
      reports: list(dashboard, ['reports', 'recentReports', 'activities']),
    }
  }, [dashboard, inventoryList, medicinesList, billsList, dailySalesData, paymentsList, branchesList])

  const salesSeries = useMemo(() => {
    const dayCount = salesFilter === 'today' ? 1 : salesFilter === '30d' ? 30 : 7
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const days = Array.from({ length: dayCount }, (_, index) => {
      const date = new Date(today)
      date.setDate(today.getDate() - (dayCount - index - 1))
      return { date, key: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`, amount: 0, transactions: 0 }
    })
    const byDate = new Map(days.map((day) => [day.key, day]))
    const records = Array.isArray(dailySalesData)
      ? dailySalesData
      : dailySalesData?.dailySales || dailySalesData?.salesByDay || dailySalesData?.daily || dailySalesData?.items || dailySalesData?.records || dailySalesData?.sales || []

    if (Array.isArray(records) && records.length) {
      records.forEach((record) => {
        const date = parseFlexibleDate(record?.date || record?.saleDate || record?.createdAt || record?.day || record?.period)
        if (!date) return
        const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
        const day = byDate.get(key)
        if (!day) return
        day.amount += Number(record?.totalSales || record?.totalRevenue || record?.amount || record?.sales || record?.revenue || 0) || 0
        day.transactions += Number(record?.transactionCount || record?.billCount || record?.count || 0) || 0
      })
    } else {
      billsList.forEach((bill) => {
        const date = parseFlexibleDate(bill?.createdAt || bill?.billDate || bill?.date || bill?.invoiceDate || bill?.createdOn)
        if (!date) return
        const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
        const day = byDate.get(key)
        if (!day) return
        day.amount += Number(bill?.paidAmount || bill?.totalAmount || bill?.grandTotal || bill?.amount || bill?.total || 0) || 0
        day.transactions += 1
      })
    }
    return days
  }, [salesFilter, dailySalesData, billsList])
  const { salesSeriesTotal, salesSeriesTransactions, salesChartMax } = useMemo(() => ({
    salesSeriesTotal: salesSeries.reduce((sum, day) => sum + day.amount, 0),
    salesSeriesTransactions: salesSeries.reduce((sum, day) => sum + day.transactions, 0),
    salesChartMax: Math.max(...salesSeries.map((day) => day.amount), 1),
  }), [salesSeries])

  const adminName = useMemo(() => {
    const adminUser = (() => {
      try {
        return JSON.parse(sessionStorage.getItem('pharmacyAdminUser') || localStorage.getItem('pharmacyAdminUser') || '{}')
      } catch { return {} }
    })()
    const pendingAuth = (() => {
      try {
        return JSON.parse(sessionStorage.getItem('__pms_admin_pending_auth') || localStorage.getItem('__pms_admin_pending_auth') || '{}')
      } catch { return {} }
    })()
    const cleanEmail = String(adminUser?.email || pendingAuth?.email || '').trim().toLowerCase()
    let rawName = String(adminUser?.name || adminUser?.fullName || '').trim()
    if (!rawName && cleanEmail) {
      const emailPrefix = cleanEmail.split('@')[0].replace(/[0-9._-]+$/, '')
      rawName = emailPrefix ? emailPrefix.charAt(0).toUpperCase() + emailPrefix.slice(1) : ''
    }
    return rawName || 'Admin'
  }, [])

  return (
    <AdminLayout activeLabel="Dashboard" title="Admin Dashboard" subtitle="Admin / Dashboard">
      {/* Dashboard Page Header */}
      <DashboardGreetingCard role="Admin" name={adminName} subtitle="Branch-wise operations management for sales, stock, and alerts." />

      {dashboardError ? (
        <div
          role="alert"
          style={{
            margin: '0 0 16px 0',
            padding: '12px 16px',
            borderRadius: '8px',
            background: '#fef2f2',
            border: '1px solid #fecaca',
            color: '#b91c1c',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '0.875rem',
            fontWeight: 500,
          }}
        >
          <span>⚠️ {dashboardError}</span>
          <button
            type="button"
            onClick={loadDashboardData}
            style={{
              background: '#b91c1c',
              color: '#ffffff',
              border: 'none',
              borderRadius: '6px',
              padding: '6px 14px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Retry
          </button>
        </div>
      ) : null}

      {/* Top 5 Equal-Sized Statistic Cards (Combined across all branches) */}
      <section
        className="branch-summary-4grid"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: '12px',
          marginBottom: '16px',
          width: '100%'
        }}
      >
        {view.stats.map((card) => (
          <div
            key={card.id}
            className={`stat-card-redesign stat-card-${card.id}`}
            onClick={() => navigate(card.route)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === 'Enter' && navigate(card.route)}
            aria-label={`Navigate to ${card.label}`}
          >
            <div className="stat-card-icon-wrap" style={{ background: card.bgColor, color: card.color }}>
              {card.icon}
            </div>
            <div className="stat-card-body">
              <strong className="stat-card-val">
                {card.id === 'branches'
                  ? (!branchesLoaded && loading ? '—' : card.val)
                  : (loading && !dashboard ? '—' : card.val)}
              </strong>
              <label>{card.label}</label>
            </div>
          </div>
        ))}
      </section>

      {/* Analytics & Ranking Section */}
      <section className="branch-grid">
        <section className="branch-panel branch-chart-panel">
          <div className="branch-panel-heading">
            <h2>Sales Overview</h2>
            <div className="chart-filter-pills">
              <button
                type="button"
                className={salesFilter === 'today' ? 'active' : ''}
                onClick={() => setSalesFilter('today')}
              >
                Today
              </button>
              <button
                type="button"
                className={salesFilter === '7d' ? 'active' : ''}
                onClick={() => setSalesFilter('7d')}
              >
                7 Days
              </button>
              <button
                type="button"
                className={salesFilter === '30d' ? 'active' : ''}
                onClick={() => setSalesFilter('30d')}
              >
                30 Days
              </button>
            </div>
          </div>
          <div className="analytics-card-body">
            {loading && !dashboard && billsList.length === 0 ? (
              <div style={{ padding: '36px 16px', textAlign: 'center', color: '#64748b' }}>
                <p style={{ margin: 0, fontSize: '14px', fontWeight: 500 }}>Loading sales overview…</p>
              </div>
            ) : (
              <div className="admin-sales-chart">
                <div className="admin-sales-chart-summary">
                  <div>
                    <span>{salesFilter === 'today' ? 'TODAY’S SALES' : `SALES IN THE LAST ${salesFilter === '30d' ? '30 DAYS' : '7 DAYS'}`}</span>
                    <strong>₹{salesSeriesTotal.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</strong>
                  </div>
                  <span className="live-status-pill" style={{ background: '#ecfdf5', color: '#059669', borderColor: '#a7f3d0' }}>
                    <i className="pulse-dot-green" /> {salesSeriesTransactions} transactions
                  </span>
                </div>
                <div className="admin-sales-chart-scroll" tabIndex={0} aria-label="Scrollable daily sales chart">
                  <div className={`admin-sales-chart-plot${salesFilter === 'today' ? ' is-today' : ''}`}>
                    <div className="admin-sales-chart-grid" aria-hidden="true"><i /><i /><i /><i /></div>
                    {salesSeries.map((day) => {
                      const height = day.amount ? Math.max(5, (day.amount / salesChartMax) * 100) : 0
                      return (
                        <div className="admin-sales-chart-day" key={day.key} title={`${day.date.toLocaleDateString()} · ₹${day.amount.toLocaleString('en-IN')} · ${day.transactions} transactions`}>
                          <div className="admin-sales-chart-bar-wrap">
                            <span className="admin-sales-chart-value">{day.amount ? `₹${day.amount.toLocaleString('en-IN', { maximumFractionDigits: 0 })}` : '—'}</span>
                            <div className={`admin-sales-chart-bar${day.amount ? '' : ' is-empty'}`} style={{ height: `${height}%` }} />
                          </div>
                          <span className="admin-sales-chart-label">{salesFilter === '30d' ? day.date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : salesFilter === 'today' ? 'Today' : day.date.toLocaleDateString('en-IN', { weekday: 'short' })}</span>
                        </div>
                      )
                    })}
                  </div>
                </div>
                <p className="admin-sales-chart-hint">Scroll horizontally to review each day. Sales are grouped by transaction date.</p>
              </div>
            )}
          </div>
        </section>

        <section className="branch-panel">
          <div className="branch-panel-heading">
            <h2>Top Medicines</h2>
          </div>
          <div className="top-meds-card-body">
            {loading && view.topMedicines.length === 0 ? (
              <div style={{ padding: '36px 16px', textAlign: 'center', color: '#64748b' }}>
                <p style={{ margin: 0, fontSize: '14px', fontWeight: 500 }}>Loading top medicines…</p>
              </div>
            ) : view.topMedicines.length ? (
              <div className="top-meds-list">
                {view.topMedicines.slice(0, 5).map((med, idx) => (
                  <div className="top-med-item" key={getId(med, idx)}>
                    <span className="med-rank">0{idx + 1}</span>
                    <div className="med-details">
                      <strong>{text(med, ['name', 'medicineName', 'genericName'])}</strong>
                      <small>{text(med, ['category', 'categoryName'])}</small>
                    </div>
                    <div className="med-qty-badge">
                      <span>
                        {med?.quantitySold !== undefined || med?.sold !== undefined
                          ? `${text(med, ['quantitySold', 'sold'], 0)} sold`
                          : `${getItemStock(med)} in stock`}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="analytics-empty-state">
                <div className="analytics-empty-icon" style={{ background: '#ecfcff', color: '#06b6d4' }}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m10.5 11.5 5 5m-2.5-9L8 12.5a4.24 4.24 0 0 0 6 6l5-5a4.24 4.24 0 0 0-6-6Z" />
                  </svg>
                </div>
                <h3>No medicine rankings</h3>
                <p>Top fast-moving products will be ranked here.</p>
              </div>
            )}
          </div>
        </section>
      </section>

      <section className="admin-quick-actions" aria-labelledby="admin-quick-actions-title">
        <h2 id="admin-quick-actions-title">Quick Actions</h2>
        <div className="admin-quick-actions-grid">
          {[
            { title: 'Add Medicine', description: 'Create a medicine record', route: '/admin/medicines', icon: '＋' },
            { title: 'Stock In', description: 'Record incoming stock', route: '/admin/stock', icon: '↓' },
            { title: 'Add Supplier', description: 'Register a supplier', route: '/admin/suppliers', icon: '＋' },
            { title: 'Stock Transfer', description: 'Move stock between branches', route: '/admin/stock-transfers', icon: '⇄' },
            { title: 'Purchase Order', description: 'Create a supplier order', route: '/admin/purchase-orders', icon: '▤' },
          ].map((action) => (
            <button className="admin-quick-action" key={action.title} type="button" onClick={() => navigate(action.route)}>
              <span className="admin-quick-action-icon" aria-hidden="true">{action.icon}</span>
              <span className="admin-quick-action-copy">
                <strong>{action.title}</strong>
                <small>{action.description}</small>
              </span>
              <span className="admin-quick-action-arrow" aria-hidden="true">→</span>
            </button>
          ))}
        </div>
      </section>
    </AdminLayout>
  )
}

function getId(item, index) {
  return item?._id || item?.id || item?.uuid || `${index}`
}

export default AdminDashboard

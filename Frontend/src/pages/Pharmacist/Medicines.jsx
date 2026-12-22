import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import PharmacistLayout from './PharmacistLayout'
import { DEFAULT_EXPIRY_WARNING_DAYS, expiryDateIso, summarizeBatchExpiry } from '../../components/expiryAlertModel'
import {
  clearMedicineBatchCache,
  readLocalMedicines,
  listMedicines,
  getInventoryStockDetails,
  getPharmacySettings,
  getPharmacistAssignedBranch,
  matchesMedicineBranch,
  formatExcelDate,
  clearLocalMedicinesCache,
  getPharmacistInventory,
  readStoredToken
} from '../../config/api'
import { applyReturnedInventory, returnList } from './returnsModel'
import { getPharmacistDashboardPreferences } from './Settings/pharmacistSettingsStorage'
import '../Admin/Medicines.css'

function getName(item) {
  return item?.name || item?.Name || item?.medicineName || item?.MedicineName || item?.brandName || item?.BrandName || '-'
}

function getCategory(item) {
  return item?.category || item?.Category || item?.categoryName || item?.CategoryName || '-'
}

function getDosageForm(item) {
  return item?.dosageForm || item?.DosageForm || item?.form || item?.Form || '-'
}

function getStatus(item) {
  const value = item?.status ?? item?.isActive ?? item?.isAvailable ?? item?.available
  if (typeof value === 'boolean') return value ? 'Active' : 'Inactive'
  return value || 'Active'
}

function getSellingPrice(item) {
  const candidates = [
    item?.sellingPrice,
    item?.SellingPrice,
    item?.price,
    item?.Price,
    item?.mrp,
    item?.MRP,
  ]
  for (const c of candidates) {
    if (c !== undefined && c !== null && c !== '') {
      const n = Number(c)
      if (!Number.isNaN(n)) return n
    }
  }
  return 0
}

function getStock(item) {
  const candidates = [
    item?.stock,
    item?.quantity,
    item?.Quantity,
    item?.currentStock,
    item?.initialStockCount,
    item?.Stock,
    item?.CurrentStock
  ]
  for (const c of candidates) {
    if (c !== undefined && c !== null && c !== '') {
      const n = Number(c)
      if (!Number.isNaN(n)) return n
    }
  }
  return 0
}

function getReorderLevel(item) {
  const candidates = [item?.reorderLevel, item?.ReorderLevel, item?.minimumStock, item?.MinimumStock]
  for (const c of candidates) {
    if (c !== undefined && c !== null && c !== '') {
      const n = Number(c)
      if (!Number.isNaN(n)) return n
    }
  }
  return 10
}

function getId(item) {
  return item?.backendId || item?.BackendId || item?.id || item?.Id || item?.medicineId || item?.MedicineId || item?._id || item?.uuid || item?.MedicineCode || item?.medicineCode
}

export default function PharmacistMedicines() {
  const navigate = useNavigate()
  const location = useLocation()
  const [allMedicines, setAllMedicines] = useState([])
  const [loading, setLoading] = useState(true)
  const [apiError, setApiError] = useState(null)
  const [assignedBranch, setAssignedBranch] = useState(() => getPharmacistAssignedBranch())
  const [warningDays, setWarningDays] = useState(DEFAULT_EXPIRY_WARNING_DAYS)
  const inFlightRef = useRef(false)
  const refreshPendingRef = useRef(false)

  // Search & Filter state
  const [query, setQuery] = useState(() => new URLSearchParams(location.search || '').get('search') || '')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [dosageFilter, setDosageFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState(() => new URLSearchParams(location.search || '').get('status') || 'all')
  const [currentPage, setCurrentPage] = useState(1)
  const [itemsPerPage, setItemsPerPage] = useState(() => getPharmacistDashboardPreferences().itemsPerPage)

  useEffect(() => {
    function syncPrefs() {
      const nextSize = getPharmacistDashboardPreferences().itemsPerPage
      setItemsPerPage(nextSize)
      setCurrentPage(1)
    }
    window.addEventListener('pms:pharmacist-preferences-updated', syncPrefs)
    window.addEventListener('storage', syncPrefs)
    return () => {
      window.removeEventListener('pms:pharmacist-preferences-updated', syncPrefs)
      window.removeEventListener('storage', syncPrefs)
    }
  }, [])

  // View Modal state
  const [viewingMedicine, setViewingMedicine] = useState(null)

  // Load medicines - fetch from backend API with authenticated pharmacist token & assigned branch
  async function loadMedicinesData(forceFresh = false) {
    if (inFlightRef.current) { refreshPendingRef.current = true; return }
    inFlightRef.current = true

    try {
      setLoading(true)
      setApiError(null)

      const token = readStoredToken('pharmacistToken')
      if (!token) {
        setApiError({
          status: 401,
          message: 'Your session has expired. Please log in again.',
          type: '401'
        })
        setAllMedicines([])
        setLoading(false)
        inFlightRef.current = false
        return
      }

      const currentAssigned = getPharmacistAssignedBranch()
      setAssignedBranch(currentAssigned)

      if (forceFresh) {
        clearLocalMedicinesCache()
      }

      const branchId = currentAssigned?.id || currentAssigned?.branchId || ''
      const listParams = { authRole: 'pharmacist' }
      if (branchId) listParams.branchId = branchId

      const res = await listMedicines(listParams, { cache: 'no-store', dedupe: false })
      const serverList = Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : []
      let combined = serverList

      try {
        const invParams = branchId ? { branchId } : {}
        const [invRes, detailsRes, pharmSettingsRes] = await Promise.allSettled([
          getPharmacistInventory(invParams, { cache: 'no-store', dedupe: false }),
          getInventoryStockDetails({ pageNumber: 1, pageSize: 100 }, { authRole: 'pharmacist', cache: 'no-store' }).catch(() => null),
          getPharmacySettings({ authRole: 'pharmacist', cache: 'no-store' }).catch(() => null),
        ])
        if (pharmSettingsRes.status === 'fulfilled' && pharmSettingsRes.value) {
          const settings = pharmSettingsRes.value?.settings || pharmSettingsRes.value?.data?.settings || {}
          const h = Number(settings?.expiryAlertHorizonDays ?? settings?.ExpiryAlertHorizonDays ?? settings?.expiryAlertDays)
          if (Number.isFinite(h) && h > 0) setWarningDays(h)
        }
        if (invRes.status === 'fulfilled') {
          const inventory = returnList(invRes.value)
          if (inventory.length > 0) {
            combined = applyReturnedInventory(combined, inventory)
          }
        } else if (invRes.reason) {
          throw invRes.reason
        }
        if (detailsRes.status === 'fulfilled' && detailsRes.value) {
          const detailRows = returnList(detailsRes.value)
          const totalPages = Number(detailsRes.value?.pagination?.totalPages ?? detailsRes.value?.Pagination?.TotalPages ?? 1)
          if (totalPages > 1) {
            const extra = await Promise.allSettled(
              Array.from({ length: Math.min(totalPages, 10) - 1 }, (_, i) =>
                getInventoryStockDetails({ pageNumber: i + 2, pageSize: 100 }, { authRole: 'pharmacist', cache: 'no-store' })
              )
            )
            for (const pRes of extra) {
              if (pRes.status === 'fulfilled') detailRows.push(...returnList(pRes.value))
            }
          }
          const batchesByMedId = new Map()
          for (const row of detailRows) {
            const key = String(row?.medicineId ?? row?.MedicineId ?? '')
            if (key && Array.isArray(row?.batches || row?.Batches)) {
              batchesByMedId.set(key, row.batches || row.Batches)
            }
          }
          if (batchesByMedId.size > 0) {
            combined = combined.map((m) => {
              const idKey = String(m?.medicineId ?? m?.MedicineId ?? m?.id ?? m?.Id ?? '')
              const batches = batchesByMedId.get(idKey)
              if (!batches) return m
              clearMedicineBatchCache(m)
              const primaryBatch = batches.find((b) => Number(b?.availablePieces ?? b?.AvailablePieces ?? b?.remainingQuantity ?? b?.RemainingQuantity ?? 0) > 0) || batches[0]
              const batchExp = primaryBatch ? expiryDateIso(primaryBatch) : ''
              const batchNo = primaryBatch?.batchNumber ?? primaryBatch?.BatchNumber
              return {
                ...m,
                batches,
                ...(batchNo ? { batchNumber: batchNo, BatchNumber: batchNo } : {}),
                ...(batchExp ? { expiryDate: batchExp, ExpiryDate: batchExp } : {}),
              }
            })
          }
        }
      } catch (invErr) {
        console.warn('Live inventory sync note:', invErr?.message || invErr)
        if ((invErr?.status === 401 || invErr?.status === 403) && combined.length === 0) {
          throw invErr
        }
      }

      setAllMedicines(combined)
      setViewingMedicine(current => current ? combined.find(item => String(getId(item)) === String(getId(current))) || current : null)
      setApiError(null)
    } catch (err) {
      console.error('Pharmacist Medicines fetch error:', err?.status || err?.message || err)
      const status = Number(err?.status || err?.statusCode || 0)
      let errorType = 'other'
      let errorMessage = 'Unable to load medicines. Please try again later.'

      if (status === 401) {
        errorType = '401'
        errorMessage = 'Your session has expired. Please log in again.'
      } else if (status === 403) {
        errorType = '403'
        errorMessage = "You do not have permission to access this branch's inventory. Please contact your administrator."
      } else if (status >= 500) {
        errorType = '500'
        errorMessage = 'Unable to load medicines. Please try again later.'
      } else if (err?.name === 'TypeError' || /connect|network|offline|failed to fetch/i.test(err?.message || '')) {
        errorType = 'network'
        errorMessage = 'Unable to connect to the server. Check your connection and retry.'
      } else if (err?.message) {
        errorMessage = err.message
      }

      setApiError({
        status,
        message: errorMessage,
        type: errorType,
      })
      setAllMedicines([])
    } finally {
      setLoading(false)
      inFlightRef.current = false
      if (refreshPendingRef.current) {
        refreshPendingRef.current = false
        queueMicrotask(() => loadMedicinesData(true))
      }
    }
  }

  useEffect(() => {
    loadMedicinesData(true)

    function handleSync() {
      loadMedicinesData(true)
    }
    function handleStorageSync(e) {
      if (e?.key && !['pms:inventory-sync-ts', 'workingBranchId', 'pharmacistAssignment', 'pharmacistUser'].includes(e.key)) return
      handleSync()
    }
    function handleVisibilitySync() {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        handleSync()
      }
    }
    window.addEventListener('pms:medicines-updated', handleSync)
    window.addEventListener('pms:stock-updated', handleSync)
    window.addEventListener('pms:medicine-returns-updated', handleSync)
    window.addEventListener('focus', handleSync)
    window.addEventListener('storage', handleStorageSync)
    document.addEventListener('visibilitychange', handleVisibilitySync)
    return () => {
      window.removeEventListener('pms:medicines-updated', handleSync)
      window.removeEventListener('pms:stock-updated', handleSync)
      window.removeEventListener('pms:medicine-returns-updated', handleSync)
      window.removeEventListener('focus', handleSync)
      window.removeEventListener('storage', handleStorageSync)
      document.removeEventListener('visibilitychange', handleVisibilitySync)
    }
  }, [])

  // Filter medicines STRICTLY for the pharmacist's assigned branch
  const branchMedicines = useMemo(() => {
    return allMedicines
  }, [allMedicines])

  // Dynamic categories & dosage forms for this branch
  const branchCategories = useMemo(() => {
    if (apiError) return []
    const set = new Set()
    branchMedicines.forEach(m => {
      const cat = getCategory(m)
      if (cat && cat !== '-') set.add(cat)
    })
    return Array.from(set).sort()
  }, [branchMedicines, apiError])

  const branchDosageForms = useMemo(() => {
    if (apiError) return []
    const set = new Set()
    branchMedicines.forEach(m => {
      const df = getDosageForm(m)
      if (df && df !== '-') set.add(df)
    })
    return Array.from(set).sort()
  }, [branchMedicines, apiError])

  // Summary Metrics for this pharmacist's branch
  const metrics = useMemo(() => {
    if (apiError) {
      return {
        total: '—',
        active: '—',
        lowStock: '—',
        outStock: '—',
        expiredCount: '—',
        expiringSoonCount: '—',
        categoriesCount: '—'
      }
    }
    const total = branchMedicines.length
    const active = branchMedicines.filter(m => {
      const st = String(getStatus(m)).toLowerCase()
      return (st === 'active' || st === 'available') && getStock(m) > 0
    }).length
    const lowStock = branchMedicines.filter(m => {
      const qty = getStock(m)
      return qty > 0 && qty <= getReorderLevel(m)
    }).length
    const outStock = branchMedicines.filter(m => getStock(m) <= 0).length
    const expiredCount = branchMedicines.filter(m => summarizeBatchExpiry(m, { warningDays }).counts.expired > 0).length
    const expiringSoonCount = branchMedicines.filter(m => {
      const c = summarizeBatchExpiry(m, { warningDays }).counts
      return c.expiringSoon > 0 || c.expiringToday > 0
    }).length
    return {
      total,
      active,
      lowStock,
      outStock,
      expiredCount,
      expiringSoonCount,
      categoriesCount: branchCategories.length
    }
  }, [branchMedicines, branchCategories, apiError, warningDays])

  const deferredQuery = useDeferredValue(query)

  // Filtered list matching search & expiry/stock status directly for branch
  const filteredMedicines = useMemo(() => {
    if (apiError) return []
    const q = String(deferredQuery || '').toLowerCase().trim()
    const filterVal = String(statusFilter || 'all').toLowerCase()
    return branchMedicines.filter((m) => {
      const nameVal = String(getName(m) || '').toLowerCase()
      const genVal = String(m?.genericName || m?.GenericName || '').toLowerCase()
      const brandVal = String(m?.brandName || m?.BrandName || '').toLowerCase()
      const codeVal = String(m?.medicineCode || m?.MedicineCode || m?.code || '').toLowerCase()
      const batchVal = String(m?.batchNumber || m?.BatchNumber || '').toLowerCase()
      const mfgVal = String(m?.manufacturer || m?.Manufacturer || '').toLowerCase()

      const matchesSearch = !q ||
        nameVal.includes(q) ||
        genVal.includes(q) ||
        brandVal.includes(q) ||
        codeVal.includes(q) ||
        batchVal.includes(q) ||
        mfgVal.includes(q)

      if (!matchesSearch) return false
      if (filterVal === 'all') return true

      const qty = getStock(m)
      const reorder = getReorderLevel(m)
      if (filterVal === 'in stock' || filterVal === 'active') return qty > reorder
      if (filterVal === 'low stock') return qty > 0 && qty <= reorder
      if (filterVal === 'out of stock') return qty <= 0
      if (filterVal.startsWith('expiry:')) {
        const targetExpiry = filterVal.slice('expiry:'.length)
        const batchSummary = summarizeBatchExpiry(m, { warningDays })
        if (targetExpiry === 'expired') return batchSummary.counts.expired > 0
        if (targetExpiry === 'expiring-today') return batchSummary.counts.expiringToday > 0
        if (targetExpiry === 'expiring-soon') return batchSummary.counts.expiringSoon > 0 || batchSummary.counts.expiringToday > 0
        if (targetExpiry === 'valid') return batchSummary.counts.valid > 0 && batchSummary.counts.expired === 0 && batchSummary.counts.expiringSoon === 0 && batchSummary.counts.expiringToday === 0
        if (targetExpiry === 'missing') return batchSummary.primary.isMissing || batchSummary.counts.missing > 0
      }
      return true
    })
  }, [branchMedicines, deferredQuery, apiError, statusFilter, warningDays])

  const MEDICINES_PAGE_SIZE = itemsPerPage || 10
  const totalPages = Math.max(1, Math.ceil(filteredMedicines.length / MEDICINES_PAGE_SIZE))
  const safePage = Math.min(Math.max(1, currentPage), totalPages)
  const startIndex = (safePage - 1) * MEDICINES_PAGE_SIZE
  const paginatedMedicines = useMemo(
    () => filteredMedicines.slice(startIndex, startIndex + MEDICINES_PAGE_SIZE),
    [filteredMedicines, startIndex, MEDICINES_PAGE_SIZE]
  )
  const endIndex = Math.min(startIndex + paginatedMedicines.length, filteredMedicines.length)

  const pageNumbers = useMemo(() => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1)
    }
    const pages = [1]
    const windowStart = Math.max(2, safePage - 1)
    const windowEnd = Math.min(totalPages - 1, safePage + 1)
    if (windowStart > 2) pages.push('ellipsis-start')
    for (let p = windowStart; p <= windowEnd; p += 1) {
      pages.push(p)
    }
    if (windowEnd < totalPages - 1) pages.push('ellipsis-end')
    pages.push(totalPages)
    return pages
  }, [totalPages, safePage])

  const branchDisplayName = assignedBranch?.name || assignedBranch?.branchName || (assignedBranch?.id ? `Branch ${assignedBranch.id}` : 'Unassigned Branch')

  return (
    <PharmacistLayout
      activeLabel="Medicines"
      title="Medicines"
      subtitle={`Pharmacist / Medicines • ${branchDisplayName}`}
      headerAction={
        <button
          type="button"
          className="btn-secondary"
          onClick={() => loadMedicinesData(true)}
          disabled={loading}
          style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', opacity: loading ? 0.7 : 1, cursor: loading ? 'not-allowed' : 'pointer' }}
        >
          <svg
            viewBox="0 0 24 24"
            width="15"
            height="15"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ animation: loading ? 'medSpin 0.8s linear infinite' : 'none' }}
          >
            <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
            <polyline points="3 3 3 8 8 8"/>
          </svg>
          {loading ? 'Refreshing...' : 'Refresh'}
        </button>
      }
    >
      <div className="med-layout-container" style={{ margin: 0, gap: '10px' }}>
        {/* Summary Stat Cards */}
        <div
          className="med-summary-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
            gap: '12px',
            alignItems: 'stretch',
            width: '100%',
            marginTop: 0,
            marginBottom: 0
          }}
        >
          <div
            className={`med-summary-card is-clickable ${statusFilter === 'expiry:expiring-soon' ? 'is-selected' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => { setStatusFilter((prev) => (prev === 'expiry:expiring-soon' ? 'all' : 'expiry:expiring-soon')); setCurrentPage(1) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStatusFilter((prev) => (prev === 'expiry:expiring-soon' ? 'all' : 'expiry:expiring-soon')); setCurrentPage(1) } }}
          >
            <div className="med-summary-icon-container" style={{ background: '#fff7ed', color: '#ea580c' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <circle cx="12" cy="12" r="10"/>
                <polyline points="12 6 12 12 16 14"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Expiring Soon</label>
              <span style={{ color: '#ea580c' }}>{metrics.expiringSoonCount}</span>
            </div>
          </div>

          <div
            className={`med-summary-card is-clickable ${statusFilter === 'expiry:expired' ? 'is-selected' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => { setStatusFilter((prev) => (prev === 'expiry:expired' ? 'all' : 'expiry:expired')); setCurrentPage(1) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStatusFilter((prev) => (prev === 'expiry:expired' ? 'all' : 'expiry:expired')); setCurrentPage(1) } }}
          >
            <div className="med-summary-icon-container" style={{ background: '#fef2f2', color: '#dc2626' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <rect x="3" y="4" width="18" height="18" rx="2"/>
                <path d="M16 2v4M8 2v4M3 10h18M14 14l-4 4m0-4 4 4"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Expired Medicines</label>
              <span style={{ color: '#dc2626' }}>{metrics.expiredCount}</span>
            </div>
          </div>

          <div className="med-summary-card">
            <div className="med-summary-icon-container" style={{ background: '#ecfdf5', color: '#059669' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="m14.5 4.5 5 5a4.24 4.24 0 0 1-6 6l-5-5a4.24 4.24 0 0 1 6-6Z"/>
                <path d="m10 9 5 5"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Total Medicines</label>
              <span>{metrics.total}</span>
            </div>
          </div>

          <div
            className={`med-summary-card is-clickable ${statusFilter === 'expiry:expiring-soon' ? 'is-selected' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => { setStatusFilter((prev) => (prev === 'expiry:expiring-soon' ? 'all' : 'expiry:expiring-soon')); setCurrentPage(1) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStatusFilter((prev) => (prev === 'expiry:expiring-soon' ? 'all' : 'expiry:expiring-soon')); setCurrentPage(1) } }}
          >
            <div className="med-summary-icon-container" style={{ background: '#fff7ed', color: '#ea580c' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <circle cx="12" cy="12" r="10"/>
                <polyline points="12 6 12 12 16 14"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Expiring Soon</label>
              <span style={{ color: '#ea580c' }}>{metrics.expiringSoonCount}</span>
            </div>
          </div>

          <div
            className={`med-summary-card is-clickable ${statusFilter === 'expiry:expired' ? 'is-selected' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => { setStatusFilter((prev) => (prev === 'expiry:expired' ? 'all' : 'expiry:expired')); setCurrentPage(1) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStatusFilter((prev) => (prev === 'expiry:expired' ? 'all' : 'expiry:expired')); setCurrentPage(1) } }}
          >
            <div className="med-summary-icon-container" style={{ background: '#fef2f2', color: '#dc2626' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <rect x="3" y="4" width="18" height="18" rx="2"/>
                <path d="M16 2v4M8 2v4M3 10h18M14 14l-4 4m0-4 4 4"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Expired Medicines</label>
              <span style={{ color: '#dc2626' }}>{metrics.expiredCount}</span>
            </div>
          </div>

          <div className="med-summary-card">
            <div className="med-summary-icon-container" style={{ background: '#f0fdf4', color: '#16a34a' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>
                <polyline points="22 4 12 14.01 9 11.01"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Active in Stock</label>
              <span style={{ color: '#16a34a' }}>{metrics.active}</span>
            </div>
          </div>

          <div
            className={`med-summary-card is-clickable ${statusFilter === 'expiry:expiring-soon' ? 'is-selected' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => { setStatusFilter((prev) => (prev === 'expiry:expiring-soon' ? 'all' : 'expiry:expiring-soon')); setCurrentPage(1) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStatusFilter((prev) => (prev === 'expiry:expiring-soon' ? 'all' : 'expiry:expiring-soon')); setCurrentPage(1) } }}
          >
            <div className="med-summary-icon-container" style={{ background: '#fff7ed', color: '#ea580c' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <circle cx="12" cy="12" r="10"/>
                <polyline points="12 6 12 12 16 14"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Expiring Soon</label>
              <span style={{ color: '#ea580c' }}>{metrics.expiringSoonCount}</span>
            </div>
          </div>

          <div
            className={`med-summary-card is-clickable ${statusFilter === 'expiry:expired' ? 'is-selected' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => { setStatusFilter((prev) => (prev === 'expiry:expired' ? 'all' : 'expiry:expired')); setCurrentPage(1) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStatusFilter((prev) => (prev === 'expiry:expired' ? 'all' : 'expiry:expired')); setCurrentPage(1) } }}
          >
            <div className="med-summary-icon-container" style={{ background: '#fef2f2', color: '#dc2626' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <rect x="3" y="4" width="18" height="18" rx="2"/>
                <path d="M16 2v4M8 2v4M3 10h18M14 14l-4 4m0-4 4 4"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Expired Medicines</label>
              <span style={{ color: '#dc2626' }}>{metrics.expiredCount}</span>
            </div>
          </div>

          <div className="med-summary-card">
            <div className="med-summary-icon-container" style={{ background: '#fffbeb', color: '#d97706' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/>
                <line x1="12" y1="9" x2="12" y2="13"/>
                <line x1="12" y1="17" x2="12.01" y2="17"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Low Stock</label>
              <span style={{ color: '#d97706' }}>{metrics.lowStock}</span>
            </div>
          </div>

          <div
            className={`med-summary-card is-clickable ${statusFilter === 'expiry:expiring-soon' ? 'is-selected' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => { setStatusFilter((prev) => (prev === 'expiry:expiring-soon' ? 'all' : 'expiry:expiring-soon')); setCurrentPage(1) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStatusFilter((prev) => (prev === 'expiry:expiring-soon' ? 'all' : 'expiry:expiring-soon')); setCurrentPage(1) } }}
          >
            <div className="med-summary-icon-container" style={{ background: '#fff7ed', color: '#ea580c' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <circle cx="12" cy="12" r="10"/>
                <polyline points="12 6 12 12 16 14"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Expiring Soon</label>
              <span style={{ color: '#ea580c' }}>{metrics.expiringSoonCount}</span>
            </div>
          </div>

          <div
            className={`med-summary-card is-clickable ${statusFilter === 'expiry:expired' ? 'is-selected' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => { setStatusFilter((prev) => (prev === 'expiry:expired' ? 'all' : 'expiry:expired')); setCurrentPage(1) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStatusFilter((prev) => (prev === 'expiry:expired' ? 'all' : 'expiry:expired')); setCurrentPage(1) } }}
          >
            <div className="med-summary-icon-container" style={{ background: '#fef2f2', color: '#dc2626' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <rect x="3" y="4" width="18" height="18" rx="2"/>
                <path d="M16 2v4M8 2v4M3 10h18M14 14l-4 4m0-4 4 4"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Expired Medicines</label>
              <span style={{ color: '#dc2626' }}>{metrics.expiredCount}</span>
            </div>
          </div>

          <div className="med-summary-card">
            <div className="med-summary-icon-container" style={{ background: '#fef2f2', color: '#dc2626' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <circle cx="12" cy="12" r="10"/>
                <line x1="15" y1="9" x2="9" y2="15"/>
                <line x1="9" y1="9" x2="15" y2="15"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Out of Stock</label>
              <span style={{ color: '#dc2626' }}>{metrics.outStock}</span>
            </div>
          </div>

          <div
            className={`med-summary-card is-clickable ${statusFilter === 'expiry:expiring-soon' ? 'is-selected' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => { setStatusFilter((prev) => (prev === 'expiry:expiring-soon' ? 'all' : 'expiry:expiring-soon')); setCurrentPage(1) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStatusFilter((prev) => (prev === 'expiry:expiring-soon' ? 'all' : 'expiry:expiring-soon')); setCurrentPage(1) } }}
          >
            <div className="med-summary-icon-container" style={{ background: '#fff7ed', color: '#ea580c' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <circle cx="12" cy="12" r="10"/>
                <polyline points="12 6 12 12 16 14"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Expiring Soon</label>
              <span style={{ color: '#ea580c' }}>{metrics.expiringSoonCount}</span>
            </div>
          </div>

          <div
            className={`med-summary-card is-clickable ${statusFilter === 'expiry:expired' ? 'is-selected' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => { setStatusFilter((prev) => (prev === 'expiry:expired' ? 'all' : 'expiry:expired')); setCurrentPage(1) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStatusFilter((prev) => (prev === 'expiry:expired' ? 'all' : 'expiry:expired')); setCurrentPage(1) } }}
          >
            <div className="med-summary-icon-container" style={{ background: '#fef2f2', color: '#dc2626' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <rect x="3" y="4" width="18" height="18" rx="2"/>
                <path d="M16 2v4M8 2v4M3 10h18M14 14l-4 4m0-4 4 4"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Expired Medicines</label>
              <span style={{ color: '#dc2626' }}>{metrics.expiredCount}</span>
            </div>
          </div>

          <div className="med-summary-card">
            <div className="med-summary-icon-container" style={{ background: '#f5f3ff', color: '#7c3aed' }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="m2 17 10 5 10-5M2 12l10 5 10-5M2 7l10 5 10-5"/>
              </svg>
            </div>
            <div className="med-summary-info">
              <label>Categories</label>
              <span style={{ color: '#7c3aed' }}>{metrics.categoriesCount}</span>
            </div>
          </div>
        </div>

        {/* Medicines Table Card */}
        <div style={{ background: '#ffffff', borderRadius: '14px', border: '1px solid #e2e8f0', overflow: 'hidden', boxShadow: '0 2px 6px rgba(0,0,0,0.03)' }}>
          {/* Search Toolbar */}
          <div className="med-toolbar" style={{ margin: 0, borderRadius: 0, borderLeft: 'none', borderRight: 'none', borderTop: 'none', padding: '16px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '14px' }}>
            <div className="med-search-wrap" style={{ flex: 1, minWidth: '240px', maxWidth: '480px' }}>
              <svg viewBox="0 0 24 24" aria-hidden="true" className="search-icon"><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg>
              <input
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setCurrentPage(1)
                }}
                placeholder="Search by medicine name, generic name, code, brand, batch..."
              />
            </div>
            <div className="med-filters" style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <select
                value={statusFilter}
                aria-label="Filter medicines by stock or expiry status"
                onChange={(e) => {
                  setStatusFilter(e.target.value)
                  setCurrentPage(1)
                }}
                style={{ height: '38px', padding: '0 12px', border: '1px solid #cbd5e1', borderRadius: '8px', fontSize: '13px', background: '#fff' }}
              >
                <option value="all">All Status</option>
                <option value="in stock">In Stock</option>
                <option value="low stock">Low Stock</option>
                <option value="out of stock">Out of Stock</option>
                <option value="expiry:valid">Expiry: Valid</option>
                <option value="expiry:expiring-soon">Expiry: Expiring Soon</option>
                <option value="expiry:expiring-today">Expiry: Expiring Today</option>
                <option value="expiry:expired">Expiry: Expired</option>
                <option value="expiry:missing">Expiry: Date Missing</option>
              </select>
              {(query || statusFilter !== 'all') && (
                <button
                  type="button"
                  className="med-btn med-btn-secondary"
                  onClick={() => {
                    setQuery('')
                    setStatusFilter('all')
                    setCurrentPage(1)
                  }}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ width: '15px', height: '15px' }}><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                  Clear Filters
                </button>
              )}
            </div>
          </div>

          {/* Table */}
          <div className="med-table-wrap" style={{ border: 'none', borderRadius: 0 }}>
            {loading && !allMedicines.length ? (
              <div className="med-state-box" style={{ padding: '60px 20px', textAlign: 'center', color: '#64748b' }}>
                <div style={{ width: '36px', height: '36px', border: '3px solid #e2e8f0', borderTopColor: '#0284c7', borderRadius: '50%', animation: 'medSpin 0.8s linear infinite', margin: '0 auto 14px auto' }}></div>
                <h4 style={{ margin: '0 0 6px 0', fontSize: '15px', fontWeight: 600, color: '#1e293b' }}>Loading Medicines &amp; Inventory</h4>
                <p style={{ margin: 0, fontSize: '13px', color: '#64748b' }}>
                  Fetching live stock and catalogue for {branchDisplayName}...
                </p>
              </div>
            ) : apiError ? (
              <div className={`med-state-box med-error-box med-error-${apiError.type}`} style={{ padding: '60px 20px', textAlign: 'center' }}>
                <div style={{
                  width: '52px',
                  height: '52px',
                  borderRadius: '50%',
                  background: apiError.type === '403' ? '#fef2f2' : apiError.type === '401' ? '#fffbeb' : '#f8fafc',
                  color: apiError.type === '403' ? '#dc2626' : apiError.type === '401' ? '#d97706' : '#64748b',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 16px auto',
                  border: `1px solid ${apiError.type === '403' ? '#fecaca' : apiError.type === '401' ? '#fde68a' : '#e2e8f0'}`
                }}>
                  {apiError.type === '403' ? (
                    <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect width="18" height="11" x="3" y="11" rx="2" ry="2"/>
                      <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                    </svg>
                  ) : apiError.type === '401' ? (
                    <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10"/>
                      <line x1="12" y1="8" x2="12" y2="12"/>
                      <line x1="12" y1="16" x2="12.01" y2="16"/>
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10"/>
                      <line x1="12" y1="8" x2="12" y2="12"/>
                      <line x1="12" y1="16" x2="12.01" y2="16"/>
                    </svg>
                  )}
                </div>
                <h4 style={{ margin: '0 0 8px 0', fontSize: '16px', fontWeight: 700, color: '#0f172a' }}>
                  {apiError.type === '403'
                    ? 'Access Denied (403 Forbidden)'
                    : apiError.type === '401'
                    ? 'Session Expired (401 Unauthorized)'
                    : apiError.type === 'network'
                    ? 'Connection Error'
                    : 'Unable to Load Medicines'}
                </h4>
                <p style={{ margin: '0 auto 20px auto', maxWidth: '460px', fontSize: '14px', color: '#475569', lineHeight: 1.5 }}>
                  {apiError.message}
                </p>
                {apiError.type === '401' ? (
                  <button
                    type="button"
                    className="med-btn med-btn-primary"
                    onClick={() => navigate('/login')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '9px 20px',
                      borderRadius: '8px',
                      fontWeight: 600,
                      background: '#0284c7',
                      color: '#ffffff',
                      border: 'none',
                      cursor: 'pointer'
                    }}
                  >
                    Log In Again
                  </button>
                ) : (
                  <button
                    type="button"
                    className="med-btn med-btn-primary"
                    onClick={() => loadMedicinesData(true)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '9px 20px',
                      borderRadius: '8px',
                      fontWeight: 600,
                      background: '#0284c7',
                      color: '#ffffff',
                      border: 'none',
                      cursor: 'pointer'
                    }}
                  >
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                      <polyline points="3 3 3 8 8 8"/>
                    </svg>
                    Retry
                  </button>
                )}
              </div>
            ) : filteredMedicines.length === 0 ? (
              <div className="med-state-box" style={{ padding: '60px 20px', textAlign: 'center', color: '#64748b' }}>
                <svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="#94a3b8" strokeWidth="1.5" style={{ margin: '0 auto 12px auto', display: 'block' }}>
                  <path d="m14.5 4.5 5 5a4.24 4.24 0 0 1-6 6l-5-5a4.24 4.24 0 0 1 6-6Z"/>
                  <path d="m10 9 5 5"/>
                </svg>
                <h4 style={{ margin: '0 0 6px 0', fontSize: '16px', color: '#1e293b' }}>No Medicines Found</h4>
                <p style={{ margin: 0, fontSize: '13px' }}>
                  {query || categoryFilter || dosageFilter || statusFilter !== 'all'
                    ? 'No medicines match the selected filter criteria.'
                    : `No medicines have been added by Admin for ${branchDisplayName} yet.`}
                </p>
              </div>
            ) : (
              <table className="med-table">
                <thead>
                  <tr>
                    <th style={{ width: '50px' }}>S.No.</th>
                    <th>Medicine Code</th>
                    <th>Medicine Name</th>
                    <th>Generic Name</th>
                    <th>Brand Name</th>
                    <th>Category</th>
                    <th>Dosage Form</th>
                    <th>Strength</th>
                    <th>Batch No.</th>
                    <th>Expiry Date</th>
                    <th>Stock</th>
                    <th>Price (₹)</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'center', width: '80px' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedMedicines.map((m, idx) => {
                    const rowNumber = startIndex + idx + 1
                    const qty = getStock(m)
                    const reorder = getReorderLevel(m)
                    const isOut = qty <= 0
                    const isLow = qty > 0 && qty <= reorder
                    const expiryInfo = summarizeBatchExpiry(m, { warningDays })
                    const batchParts = []
                    if (expiryInfo.batchCount > 1) {
                      if (expiryInfo.counts.expired > 0) batchParts.push(`${expiryInfo.counts.expired} Expired`)
                      if (expiryInfo.counts.expiringToday > 0) batchParts.push(`${expiryInfo.counts.expiringToday} Today`)
                      if (expiryInfo.counts.expiringSoon > 0) batchParts.push(`${expiryInfo.counts.expiringSoon} Soon`)
                      if (expiryInfo.counts.valid > 0) batchParts.push(`${expiryInfo.counts.valid} Valid`)
                    }

                    return (
                      <tr key={getId(m) || rowNumber}>
                        <td>{rowNumber}</td>
                        <td><code>{m?.medicineCode || m?.MedicineCode || m?.code || `MED-${rowNumber}`}</code></td>
                        <td>
                          <div style={{ fontWeight: 600, color: '#1e293b' }}>{getName(m)}</div>
                        </td>
                        <td>{m?.genericName || m?.GenericName || '-'}</td>
                        <td>{m?.brandName || m?.BrandName || '-'}</td>
                        <td>
                          <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: '4px', background: '#f1f5f9', fontSize: '12px', color: '#334155' }}>
                            {getCategory(m)}
                          </span>
                        </td>
                        <td>{getDosageForm(m)}</td>
                        <td>{m?.strength || m?.Strength || '-'}</td>
                        <td>{m?.batchNumber || m?.BatchNumber || m?.batchNo || '-'}</td>
                        <td>
                          <div className="med-expiry-cell">
                            <span className="med-expiry-date-text">{expiryInfo.primary.expiryDate || formatExcelDate(m?.expiryDate || m?.ExpiryDate) || '-'}</span>
                            <span className={`med-expiry-badge is-${expiryInfo.primary.tone}`}>
                              {expiryInfo.primary.label}
                            </span>
                          </div>
                          {batchParts.length > 0 && (
                            <small className="med-expiry-batch-meta">{batchParts.join(' · ')}</small>
                          )}
                        </td>
                        <td>
                          <span style={{
                            fontWeight: 700,
                            color: isOut ? '#dc2626' : (isLow ? '#d97706' : '#16a34a')
                          }}>
                            {qty}
                          </span>
                        </td>
                        <td>₹{getSellingPrice(m).toFixed(2)}</td>
                        <td>
                          <span style={{
                            display: 'inline-block',
                            padding: '3px 8px',
                            borderRadius: '12px',
                            fontSize: '11px',
                            fontWeight: 600,
                            background: isOut ? '#fef2f2' : (isLow ? '#fffbeb' : '#f0fdf4'),
                            color: isOut ? '#dc2626' : (isLow ? '#d97706' : '#16a34a'),
                            border: `1px solid ${isOut ? '#fecaca' : (isLow ? '#fde68a' : '#bbf7d0')}`
                          }}>
                            {isOut ? 'Out of Stock' : (isLow ? 'Low Stock' : 'In Stock')}
                          </span>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            onClick={() => setViewingMedicine(m)}
                            title="View Details"
                            style={{
                              background: '#f8fafc',
                              border: '1px solid #cbd5e1',
                              borderRadius: '6px',
                              padding: '5px 8px',
                              cursor: 'pointer',
                              color: '#334155',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center'
                            }}
                          >
                            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/>
                              <circle cx="12" cy="12" r="3"/>
                            </svg>
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
          {!loading && !apiError && filteredMedicines.length > 0 && (
            <div
              className="med-pagination"
              role="navigation"
              aria-label="Medicines pagination"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                padding: '14px 20px',
                borderTop: '1px solid #f1e6eb',
                backgroundColor: '#fffcfd'
              }}
            >
              <span style={{ fontSize: '0.875rem', color: '#64748b' }}>
                Showing <strong>{startIndex + 1}</strong>–<strong>{endIndex}</strong> of <strong>{filteredMedicines.length}</strong> medicines
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="med-btn med-btn-secondary"
                  onClick={() => setCurrentPage((p) => Math.max(1, Math.min(p, totalPages) - 1))}
                  disabled={safePage <= 1}
                  style={{ minHeight: '34px', padding: '6px 12px', fontSize: '0.85rem' }}
                >
                  Previous
                </button>
                {pageNumbers.map((item) => (
                  typeof item === 'number' ? (
                    <button
                      key={item}
                      type="button"
                      className={`med-btn ${item === safePage ? 'med-btn-primary' : 'med-btn-secondary'}`}
                      onClick={() => setCurrentPage(item)}
                      aria-current={item === safePage ? 'page' : undefined}
                      style={{ minHeight: '34px', minWidth: '34px', padding: '6px 10px', fontSize: '0.85rem', justifyContent: 'center' }}
                    >
                      {item}
                    </button>
                  ) : (
                    <span key={item} style={{ padding: '0 4px', color: '#94a3b8', fontSize: '0.85rem' }}>
                      …
                    </span>
                  )
                ))}
                <button
                  type="button"
                  className="med-btn med-btn-secondary"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, Math.max(1, p) + 1))}
                  disabled={safePage >= totalPages}
                  style={{ minHeight: '34px', padding: '6px 12px', fontSize: '0.85rem' }}
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>

        {/* View Medicine Details Modal */}
        {viewingMedicine && (
          <div className="med-modal-overlay" onClick={() => setViewingMedicine(null)}>
            <div className="med-modal-container" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '650px' }}>
              <div className="med-modal-header">
                <div>
                  <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 700 }}>Medicine Details</h3>
                  <p style={{ margin: '2px 0 0 0', fontSize: '12px', color: '#64748b' }}>
                    Branch: {branchDisplayName}
                  </p>
                </div>
                <button
                  type="button"
                  className="med-modal-close"
                  onClick={() => setViewingMedicine(null)}
                >
                  &times;
                </button>
              </div>

              <div className="med-modal-body" style={{ padding: '20px 24px', display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '14px' }}>
                <div>
                  <label style={{ fontSize: '11px', textTransform: 'uppercase', color: '#64748b', fontWeight: 600 }}>Medicine Name</label>
                  <p style={{ margin: '3px 0 0 0', fontWeight: 700, fontSize: '15px', color: '#0f172a' }}>{getName(viewingMedicine)}</p>
                </div>
                <div>
                  <label style={{ fontSize: '11px', textTransform: 'uppercase', color: '#64748b', fontWeight: 600 }}>Medicine Code</label>
                  <p style={{ margin: '3px 0 0 0', fontWeight: 600, color: '#0f172a' }}><code>{viewingMedicine?.medicineCode || viewingMedicine?.MedicineCode || '-'}</code></p>
                </div>
                <div>
                  <label style={{ fontSize: '11px', textTransform: 'uppercase', color: '#64748b', fontWeight: 600 }}>Generic Name</label>
                  <p style={{ margin: '3px 0 0 0', color: '#334155' }}>{viewingMedicine?.genericName || viewingMedicine?.GenericName || '-'}</p>
                </div>
                <div>
                  <label style={{ fontSize: '11px', textTransform: 'uppercase', color: '#64748b', fontWeight: 600 }}>Brand Name</label>
                  <p style={{ margin: '3px 0 0 0', color: '#334155' }}>{viewingMedicine?.brandName || viewingMedicine?.BrandName || '-'}</p>
                </div>
                <div>
                  <label style={{ fontSize: '11px', textTransform: 'uppercase', color: '#64748b', fontWeight: 600 }}>Category</label>
                  <p style={{ margin: '3px 0 0 0', color: '#334155' }}>{getCategory(viewingMedicine)}</p>
                </div>
                <div>
                  <label style={{ fontSize: '11px', textTransform: 'uppercase', color: '#64748b', fontWeight: 600 }}>Dosage Form</label>
                  <p style={{ margin: '3px 0 0 0', color: '#334155' }}>{getDosageForm(viewingMedicine)}</p>
                </div>
                <div>
                  <label style={{ fontSize: '11px', textTransform: 'uppercase', color: '#64748b', fontWeight: 600 }}>Strength</label>
                  <p style={{ margin: '3px 0 0 0', color: '#334155' }}>{viewingMedicine?.strength || viewingMedicine?.Strength || '-'}</p>
                </div>
                <div>
                  <label style={{ fontSize: '11px', textTransform: 'uppercase', color: '#64748b', fontWeight: 600 }}>Batch Number</label>
                  <p style={{ margin: '3px 0 0 0', color: '#334155' }}>{viewingMedicine?.batchNumber || viewingMedicine?.BatchNumber || viewingMedicine?.batchNo || '-'}</p>
                </div>
                <div>
                  <label style={{ fontSize: '11px', textTransform: 'uppercase', color: '#64748b', fontWeight: 600 }}>Expiry Date</label>
                  <p style={{ margin: '3px 0 0 0', color: '#334155' }}>{formatExcelDate(viewingMedicine?.expiryDate || viewingMedicine?.ExpiryDate)}</p>
                </div>
                <div>
                  <label style={{ fontSize: '11px', textTransform: 'uppercase', color: '#64748b', fontWeight: 600 }}>Stock Quantity</label>
                  <p style={{ margin: '3px 0 0 0', fontWeight: 700, color: '#16a34a' }}>{getStock(viewingMedicine)}</p>
                </div>
                <div>
                  <label style={{ fontSize: '11px', textTransform: 'uppercase', color: '#64748b', fontWeight: 600 }}>Selling Price</label>
                  <p style={{ margin: '3px 0 0 0', fontWeight: 700, color: '#0f172a' }}>₹{getSellingPrice(viewingMedicine).toFixed(2)}</p>
                </div>
                <div>
                  <label style={{ fontSize: '11px', textTransform: 'uppercase', color: '#64748b', fontWeight: 600 }}>Manufacturer</label>
                  <p style={{ margin: '3px 0 0 0', color: '#334155' }}>{viewingMedicine?.manufacturer || viewingMedicine?.Manufacturer || '-'}</p>
                </div>
              </div>

              <div className="med-modal-footer" style={{ padding: '14px 24px', display: 'flex', justifyContent: 'flex-end', borderTop: '1px solid #f1f5f9' }}>
                <button
                  type="button"
                  className="med-btn med-btn-secondary"
                  onClick={() => setViewingMedicine(null)}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

      </div>
    </PharmacistLayout>
  )
}

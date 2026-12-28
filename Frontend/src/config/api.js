import { requestPolicy, readRequestSharing } from './requestPolicy.js'
import { fetchInvoicePdf } from '../components/invoicePdfDownload.js'
import { reportRows, csvReport, normalizeReportRow } from '../pages/reportData.js'
let medicineCatalogReference = null
let medicineCatalogPromise = null

export async function ensureMedicineCatalogReference() {
  if (medicineCatalogReference) return medicineCatalogReference
  if (!medicineCatalogPromise) {
    medicineCatalogPromise = import('../data/medicineCatalogReference.json')
      .then((mod) => {
        medicineCatalogReference = mod?.default || mod || {}
        return medicineCatalogReference
      })
      .catch(() => {
        medicineCatalogReference = {}
        return medicineCatalogReference
      })
  }
  return medicineCatalogPromise
}
const DEFAULT_API_BASE_URL = 'https://buffalo-abruptly-mushiness.ngrok-free.dev'
const DEFAULT_API_ASSET_BASE_URL = DEFAULT_API_BASE_URL

const env = typeof globalThis.process !== 'undefined' ? globalThis.process.env : {}

// Local API calls use Vite's server proxy so the browser stays on the same origin.
export const API_BASE_URL = (typeof import.meta !== 'undefined' && import.meta.env?.DEV) ? '' : (
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) ||
  env.REACT_APP_API_BASE_URL ||
  DEFAULT_API_BASE_URL
).replace(/\/+$/, '')

export const API_ASSET_BASE_URL = (
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_ASSET_BASE_URL) ||
  env.REACT_APP_API_ASSET_BASE_URL ||
  DEFAULT_API_ASSET_BASE_URL
).replace(/\/+$/, '')

export const apiUrl = (path) => {
  const cleanPath = String(path || '')
    .replace(/^\/+/, '')
    .replace(/^api\/?/i, '')

  const base = String(API_BASE_URL || '').replace(/\/api\/?$/i, '').replace(/\/+$/, '')
  return base ? `${base}/api/${cleanPath}` : `/api/${cleanPath}`
}

export const replacePathParams = (path, params = {}) =>
  String(path || '').replace(/{([^}]+)}/g, (_, key) => {
    const value = params[key]
    return value === undefined || value === null ? '' : encodeURIComponent(String(value))
  })

const REQUEST_TIMEOUT_MS = 60000

const tokenKeysByRole = {
  superAdmin: 'superAdminToken',
  pharmacyAdmin: 'pharmacyAdminToken',
  pharmacist: 'pharmacistToken',
}

export function cleanTokenString(raw) {
  if (!raw || typeof raw !== 'string') return ''
  let val = raw.trim()
  if (val.startsWith('"') && val.endsWith('"')) {
    try { val = JSON.parse(val) } catch { val = val.slice(1, -1).trim() }
  }
  if (val.startsWith('Bearer ')) {
    val = val.slice(7).trim()
  }
  return val
}

export function readStoredToken(name) {
  const raw = sessionStorage.getItem(name) || localStorage.getItem(name)
  return cleanTokenString(raw)
}

export function parseJwtPayload(token) {
  if (!token || typeof token !== 'string') return null
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return null
    const base64Url = parts[1]
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/')
    const decoded = typeof atob === 'function' ? atob(base64) : globalThis.Buffer.from(base64, 'base64').toString('binary')
    const jsonPayload = decodeURIComponent(
      decoded
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    )
    return JSON.parse(jsonPayload)
  } catch {
    return null
  }
}

export function isJwtTokenExpired(token) {
  const payload = parseJwtPayload(token)
  if (!payload || !payload.exp) return false
  return Date.now() >= (payload.exp * 1000) - 15000
}

function readStoredJson(name) {
  try {
    const raw = sessionStorage.getItem(name) || localStorage.getItem(name)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export function getTenantScope() {
  const pharmacist = readStoredJson('pharmacistUser') || {}
  const pharmacistAssignment = readStoredJson('pharmacistAssignment') || {}
  const workingPharmacyId = (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('workingPharmacyId') : null) || (typeof localStorage !== 'undefined' ? localStorage.getItem('workingPharmacyId') : null) || ''

  // For Pharmacists: scope by assigned pharmacyId
  if (pharmacist && (pharmacist.id || pharmacist.email || pharmacist.pharmacyId || pharmacistAssignment.pharmacyId)) {
    const pharmId = pharmacist.pharmacyId || pharmacistAssignment.pharmacyId || workingPharmacyId || ''
    if (pharmId) {
      return `pharmacy_${String(pharmId).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`
    }
    const pScope = pharmacist.id || pharmacist.email || 'pharmacist'
    return `pharma_${String(pScope).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`
  }

  const user = readStoredJson('pharmacyAdminUser') || {}
  const assignment = readStoredJson('pharmacyAdminAssignment') || {}
  const pendingAuth = readStoredJson('__pms_admin_pending_auth') || {}

  // For Admin: scope by active working pharmacyId so Pharmacy A and Pharmacy B have completely isolated storage
  const activePharmacyId = workingPharmacyId || assignment.pharmacyId || user.pharmacyId || ''
  if (activePharmacyId) {
    return `pharmacy_${String(activePharmacyId).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`
  }

  const scopeVal = user.adminId || user.id || user._id || user.userId || user.email || pendingAuth.email || 'default'
  return `admin_${String(scopeVal).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`
}

export function scopedKey(baseKey) {
  const scope = getTenantScope()
  return `${baseKey}_${scope}`
}


function pickValidPharmacyId(...candidates) {
  for (const c of candidates) {
    if (c === null || c === undefined || c === '' || c === 'null' || c === 'undefined') continue
    const str = String(c).trim()
    if (/^\d+$/.test(str) && Number(str) > 0) return str
  }
  for (const c of candidates) {
    if (c === null || c === undefined || c === '' || c === 'null' || c === 'undefined') continue
    const str = String(c).trim()
    if (!str.startsWith('PHARM-')) return str
  }
  for (const c of candidates) {
    if (c === null || c === undefined || c === '' || c === 'null' || c === 'undefined') continue
    const str = String(c).trim()
    if (str) return str
  }
  return ''
}

function pickValidBranchId(...candidates) {
  for (const c of candidates) {
    if (c === null || c === undefined || c === '' || c === 'null' || c === 'undefined') continue
    const str = String(c).trim()
    if (/^\d+$/.test(str) && Number(str) > 0) return str
  }
  for (const c of candidates) {
    if (c === null || c === undefined || c === '' || c === 'null' || c === 'undefined') continue
    const str = String(c).trim()
    if (str) return str
  }
  return ''
}

export function pharmacyTenantContext(authRole = '') {
  const isPharmacistRoute = typeof window !== 'undefined' && window.location.pathname.startsWith('/pharmacist')
  const hasPharmacistToken = Boolean(readStoredToken('pharmacistToken'))

  const pharmacistSession = isPharmacistRoute || (authRole === 'pharmacist' && hasPharmacistToken)
  if (pharmacistSession) {
    const assignment = readStoredJson('pharmacistAssignment') || {}
    const user = readStoredJson('pharmacistUser') || {}
    const rawWorking = readStoredJson('workingBranch') || {}
    const storedWorkingBranchId = (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('workingBranchId') : null) || (typeof localStorage !== 'undefined' ? localStorage.getItem('workingBranchId') : null) || ''
    const storedWorkingPharmacyId = (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('workingPharmacyId') : null) || (typeof localStorage !== 'undefined' ? localStorage.getItem('workingPharmacyId') : null) || ''
    return {
      pharmacyId: pickValidPharmacyId(assignment.pharmacyId, assignment.PharmacyId, assignment.pharmacy?.id, user.pharmacyId, user.PharmacyId, user.pharmacy?.id, storedWorkingPharmacyId),
      branchId: pickValidBranchId(assignment.branchId, assignment.BranchId, assignment.mainBranchId, assignment.branch?.id, user.branchId, user.BranchId, user.mainBranchId, rawWorking.id, rawWorking.branchId, storedWorkingBranchId),
      hospitalId: '', cmsBranchId: '',
    }
  }
  const assignment = readStoredJson('pharmacyAdminAssignment') || {}
  const user = readStoredJson('pharmacyAdminUser') || {}
  const pharmAssignment = readStoredJson('pharmacistAssignment') || {}
  const pharmUser = readStoredJson('pharmacistUser') || {}
  const storedWorkingBranchId = (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('workingBranchId') : null) || (typeof localStorage !== 'undefined' ? localStorage.getItem('workingBranchId') : null) || ''
  const storedWorkingPharmacyId = (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('workingPharmacyId') : null) || (typeof localStorage !== 'undefined' ? localStorage.getItem('workingPharmacyId') : null) || ''
  const pendingAuth = readStoredJson('__pms_admin_pending_auth') || {}

  // Self-healing check: purge cross-account leakage when active admin user identity does not match stored tenant data
  const currentAdminName = String(user?.name || user?.fullName || '').trim().toLowerCase()
  const pendingEmail = String(pendingAuth?.email || '').trim().toLowerCase()
  const userEmail = String(user?.email || '').trim().toLowerCase()
  const isDifferentAdmin = pendingEmail && userEmail && pendingEmail !== userEmail

  if (isDifferentAdmin) {
    try {
      localStorage.removeItem('pharmacySettings')
      sessionStorage.removeItem('pharmacySettings')
      localStorage.removeItem('pms_admin_pharmacies_list')
      sessionStorage.removeItem('pms_admin_pharmacies_list')
      localStorage.removeItem('pms_local_medicines')
      sessionStorage.removeItem('pms_local_medicines')
      localStorage.removeItem('workingPharmacyId')
      sessionStorage.removeItem('workingPharmacyId')
      localStorage.removeItem('workingPharmacyName')
      sessionStorage.removeItem('workingPharmacyName')
      localStorage.removeItem('pharmacyAdminAssignment')
      sessionStorage.removeItem('pharmacyAdminAssignment')

      const fixedEmail = pendingEmail || userEmail
      const cleanedUser = {
        ...user,
        email: fixedEmail,
        pharmacyId: '',
        pharmacyName: '',
        isPharmacyAssigned: false
      }
      localStorage.setItem('pharmacyAdminUser', JSON.stringify(cleanedUser))
      sessionStorage.setItem('pharmacyAdminUser', JSON.stringify(cleanedUser))
    } catch { }
  }

  const isExplicitlyUnassignedAdmin = Boolean(
    (user.role === 'pharmacy-admin' || user.email) &&
    (assignment.isPharmacyAssigned === false || user.isPharmacyAssigned === false) &&
    !assignment.pharmacyId && !user.pharmacyId
  )

  // Only pick pharmacyId from explicitly assigned credentials — NEVER fallback to global pharmacySettings!
  let pharmacyId = isExplicitlyUnassignedAdmin ? '' : pickValidPharmacyId(
    storedWorkingPharmacyId,
    assignment.pharmacyId,
    assignment.PharmacyId,
    assignment.pharmacy?.id,
    assignment.pharmacy?.pharmacyId,
    user.pharmacyId,
    user.PharmacyId,
    user.pharmacy?.id,
    user.pharmacy?.pharmacyId,
    pharmAssignment.pharmacyId,
    pharmAssignment.PharmacyId,
    pharmAssignment.pharmacy?.id,
    pharmAssignment.pharmacy?.pharmacyId,
    pharmUser.pharmacyId,
    pharmUser.PharmacyId,
    pharmUser.pharmacy?.id,
    pharmUser.pharmacy?.pharmacyId
  )

  let branchId = isExplicitlyUnassignedAdmin ? '' : pickValidBranchId(
    storedWorkingBranchId,
    assignment.branchId,
    assignment.BranchId,
    assignment.mainBranchId,
    assignment.MainBranchId,
    assignment.branch?.id,
    assignment.branch?.branchId,
    user.branchId,
    user.BranchId,
    user.mainBranchId,
    user.MainBranchId,
    user.branch?.id,
    user.branch?.branchId,
    pharmAssignment.branchId,
    pharmAssignment.BranchId,
    pharmAssignment.mainBranchId,
    pharmAssignment.branch?.id,
    pharmAssignment.branch?.branchId,
    pharmUser.branchId,
    pharmUser.BranchId,
    pharmUser.mainBranchId,
    pharmUser.branch?.id,
    pharmUser.branch?.branchId
  )

  try {
    if (pharmacyId) {
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('workingPharmacyId', String(pharmacyId))
      if (typeof localStorage !== 'undefined') localStorage.setItem('workingPharmacyId', String(pharmacyId))
    } else {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('workingPharmacyId')
      if (typeof localStorage !== 'undefined') localStorage.removeItem('workingPharmacyId')
    }
    if (branchId) {
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('workingBranchId', String(branchId))
      if (typeof localStorage !== 'undefined') localStorage.setItem('workingBranchId', String(branchId))
    } else {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('workingBranchId')
      if (typeof localStorage !== 'undefined') localStorage.removeItem('workingBranchId')
    }
  } catch { }

  return { pharmacyId: String(pharmacyId || ''), branchId: String(branchId || ''), hospitalId: '', cmsBranchId: '' }
}


export async function syncPharmacyAdminTenantContext(assignmentHint = null) {
  let assignmentData = assignmentHint
  if (!assignmentData) {
    try {
      const res = await getPharmacyAdminAssignmentStatus()
      assignmentData = res?.data || res
    } catch {
      // ignore
    }
  }

  const nestedAssignment = assignmentData?.assignment || assignmentData?.pharmacyAssignment || assignmentData?.assignedPharmacy || assignmentData?.tenant || {}
  const pharmacyRecord = assignmentData?.pharmacy || nestedAssignment?.pharmacy || nestedAssignment
  const branchRecord = assignmentData?.branch || nestedAssignment?.branch || {}
  const rawPharmId = assignmentData?.pharmacyId || assignmentData?.PharmacyId || assignmentData?.assignedPharmacyId || assignmentData?.AssignedPharmacyId || pharmacyRecord?.id || pharmacyRecord?.pharmacyId || pharmacyRecord?.PharmacyId
  const rawBranchId = assignmentData?.branchId || assignmentData?.BranchId || assignmentData?.mainBranchId || assignmentData?.MainBranchId || branchRecord?.id || branchRecord?.branchId || branchRecord?.BranchId || nestedAssignment?.mainBranchId || ''
  const rawPharmName = assignmentData?.pharmacyName || assignmentData?.PharmacyName || pharmacyRecord?.name || pharmacyRecord?.pharmacyName

  const pharmacyId = parsePositiveInt(rawPharmId) ? String(rawPharmId) : (rawPharmId ? String(rawPharmId) : '')
  const branchId = parsePositiveInt(rawBranchId) ? String(rawBranchId) : (rawBranchId ? String(rawBranchId) : '')
  const pharmacyName = rawPharmName || ''

  if (pharmacyId) {
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('workingPharmacyId', pharmacyId)
      if (typeof localStorage !== 'undefined') localStorage.setItem('workingPharmacyId', pharmacyId)
    } catch { }
  } else {
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('workingPharmacyId')
      if (typeof localStorage !== 'undefined') localStorage.removeItem('workingPharmacyId')
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('workingPharmacyName')
      if (typeof localStorage !== 'undefined') localStorage.removeItem('workingPharmacyName')
    } catch { }
  }
  if (branchId) {
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('workingBranchId', branchId)
      if (typeof localStorage !== 'undefined') localStorage.setItem('workingBranchId', branchId)
    } catch { }
  } else {
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('workingBranchId')
      if (typeof localStorage !== 'undefined') localStorage.removeItem('workingBranchId')
    } catch { }
  }

  const prevUser = readStoredJson('pharmacyAdminUser') || {}
  const pendingAuth = readStoredJson('__pms_admin_pending_auth') || {}
  const verifiedEmail = prevUser.email || pendingAuth?.email || ''

  const mergedAssignment = {
    ...(assignmentData && typeof assignmentData === 'object' ? assignmentData : {}),
    pharmacyId: pharmacyId || '',
    branchId: branchId || '',
    pharmacyName: pharmacyName || '',
    isPharmacyAssigned: Boolean(pharmacyId),
  }
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('pharmacyAdminAssignment', JSON.stringify(mergedAssignment))
    if (typeof localStorage !== 'undefined') localStorage.setItem('pharmacyAdminAssignment', JSON.stringify(mergedAssignment))
  } catch { }

  const mergedUser = {
    ...prevUser,
    email: verifiedEmail,
    pharmacyId: pharmacyId || '',
    branchId: branchId || '',
    pharmacyName: pharmacyName || '',
    isPharmacyAssigned: Boolean(pharmacyId),
    role: prevUser.role || 'pharmacy-admin',
  }
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('pharmacyAdminUser', JSON.stringify(mergedUser))
    if (typeof localStorage !== 'undefined') localStorage.setItem('pharmacyAdminUser', JSON.stringify(mergedUser))
  } catch { }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pms:tenant-updated', { detail: { pharmacyId, branchId, pharmacyName } }))
  }

  return mergedAssignment
}

function pharmacyTenantHeaders(path = '', authRole = '', branchOverride) {
  const cleanPath = String(path || '').replace(/^\/+/, '').replace(/^api\/?/i, '')
  // Do not send pharmacy tenant headers for super admin platform management routes
  if (cleanPath.startsWith('pharmacy-super-admin') || cleanPath.startsWith('pharmacy-subscriptions') || authRole === 'superAdmin') {
    return {}
  }

  const context = pharmacyTenantContext(authRole)
  const pharmacyId = context.pharmacyId
  const branchId = branchOverride === undefined ? context.branchId : branchOverride
  return {
    ...(pharmacyId ? {
      'X-Pharmacy-Id': String(pharmacyId),
      'x-pharmacy-id': String(pharmacyId),
      PharmacyId: String(pharmacyId),
    } : {}),
    ...(branchId ? {
      'X-Branch-Id': String(branchId),
      'x-branch-id': String(branchId),
      BranchId: String(branchId),
    } : {}),
  }
}

export async function refreshPharmacyAdminToken() {
  const pendingAuth = readStoredJson('__pms_admin_pending_auth')
  if (pendingAuth?.email && pendingAuth?.password) {
    try {
      const refreshed = await loginUnifiedAuth(pendingAuth)
      const loginData = refreshed?.data || refreshed
      const token = loginData?.pharmacyAdminToken || refreshed?.pharmacyAdminToken || loginData?.token || refreshed?.token || loginData?.accessToken
      if (token) {
        const clean = cleanTokenString(token)
        if (typeof localStorage !== 'undefined') localStorage.setItem('pharmacyAdminToken', clean)
        if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('pharmacyAdminToken', clean)
        return clean
      }
    } catch (err) {
      console.warn('[Auth] Pharmacy Admin auto token refresh failed:', err?.message || err)
    }
  }
  return null
}

export function authTokenFor(path = '', authRole = '') {
  const cleanPath = String(path || '').replace(/^\/+/, '').replace(/^api\/?/i, '')
  const route = typeof window !== 'undefined' ? window.location?.pathname || '' : ''

  if (authRole && tokenKeysByRole[authRole]) {
    const roleToken = readStoredToken(tokenKeysByRole[authRole])
    if (roleToken) return roleToken
    if (authRole === 'pharmacyAdmin') {
      const adminFallback = readStoredToken('adminToken') || readStoredToken('pharmacy_admin_token')
      if (adminFallback) return adminFallback
      if (route.startsWith('/admin')) {
        const routeFallback = readStoredToken('token') || readStoredToken('authToken')
        if (routeFallback) return routeFallback
      }
    }
    if (authRole === 'superAdmin') {
      const superFallback = readStoredToken('pharmacySuperAdminToken') || readStoredToken('token') || readStoredToken('authToken')
      if (superFallback) return superFallback
    }
    // Fall back to active admin session when on admin route
    if (route.startsWith('/admin')) {
      const adminSessionToken = readStoredToken('pharmacyAdminToken') || readStoredToken('adminToken') || readStoredToken('token')
      if (adminSessionToken) return adminSessionToken
    }
    // Fall back to super admin session when on super admin route or when super admin token exists
    if (route.startsWith('/super-admin')) {
      const superSessionToken = readStoredToken('superAdminToken') || readStoredToken('pharmacySuperAdminToken')
      if (superSessionToken) return superSessionToken
    }
    const superAdminFallback = readStoredToken('superAdminToken') || readStoredToken('pharmacySuperAdminToken')
    if (
      superAdminFallback &&
      !cleanPath.startsWith('pharmacy/branding') &&
      (route.startsWith('/admin') || route.startsWith('/super-admin') || cleanPath.startsWith('pharmacy/'))
    ) {
      return superAdminFallback
    }
    return ''
  }
  if (cleanPath.startsWith('pharmacy-super-admin') || cleanPath.startsWith('pharmacy-subscriptions')) {
    return readStoredToken('superAdminToken') || readStoredToken('pharmacySuperAdminToken') || readStoredToken('token') || readStoredToken('authToken')
  }
  if (cleanPath.startsWith('pharmacy-admin-auth') || cleanPath.startsWith('pharmacy-admin')) {
    return readStoredToken('pharmacyAdminToken') || readStoredToken('adminToken') || readStoredToken('pharmacy_admin_token') || (route.startsWith('/admin') ? (readStoredToken('token') || readStoredToken('authToken')) : '')
  }
  if (cleanPath.startsWith('pharmacist') || cleanPath.startsWith('pharmacy-auth')) {
    if (route.startsWith('/admin')) {
      return readStoredToken('pharmacyAdminToken') || readStoredToken('pharmacistToken')
    }
    return readStoredToken('pharmacistToken')
  }
  if (cleanPath.startsWith('pharmacy/')) {
    if (route.startsWith('/pharmacist')) return readStoredToken('pharmacistToken')
    if (route.startsWith('/admin')) return readStoredToken('pharmacyAdminToken') || readStoredToken('adminToken')
    if (cleanPath.startsWith('pharmacy/branding')) {
      return readStoredToken('pharmacyAdminToken') || readStoredToken('pharmacistToken')
    }
    if (route.startsWith('/super-admin')) return readStoredToken('superAdminToken') || readStoredToken('pharmacySuperAdminToken')
    return readStoredToken('pharmacyAdminToken') || readStoredToken('pharmacistToken') || readStoredToken('superAdminToken')
  }
  if (route.startsWith('/pharmacist')) return readStoredToken('pharmacistToken')
  if (route.startsWith('/super-admin')) return readStoredToken('superAdminToken') || readStoredToken('pharmacySuperAdminToken')
  const isInventoryRoute = [
    '/admin',
    '/inventory',
    '/low-stock',
    '/near-expiry',
    '/out-of-stock',
    '/stock-summary',
    '/transactions',
    '/valuation',
    '/expired',
  ].some((prefix) => route.startsWith(prefix))

  if (isInventoryRoute || cleanPath.startsWith('inventory') || cleanPath.startsWith('medicine')) {
    return readStoredToken('pharmacyAdminToken') || readStoredToken('pharmacistToken') || readStoredToken('superAdminToken')
  }
  return readStoredToken('pharmacyAdminToken') || readStoredToken('token') || readStoredToken('authToken')
}


const specialPayloadKeys = {
  gst: 'GST',
  otp: 'Otp',
  apiKey: 'ApiKey',
  apiSecret: 'ApiSecret',
  smsApiKey: 'SmsApiKey',
  smsApiSecret: 'SmsApiSecret',
}

function toApiKey(key) {
  if (specialPayloadKeys[key]) return specialPayloadKeys[key]
  return key ? `${key.charAt(0).toUpperCase()}${key.slice(1)}` : key
}

function apiPayload(value) {
  if (Array.isArray(value)) return value.map(apiPayload)
  if (!value || typeof value !== 'object' || value instanceof Date || (typeof FormData !== 'undefined' && value instanceof FormData)) return value
  return Object.entries(value).reduce((payload, [key, item]) => {
    payload[key] = apiPayload(item)
    payload[toApiKey(key)] = apiPayload(item)
    return payload
  }, {})
}

function superAdminStatusPayload(payload = {}) {
  const value = payload.IsActive ?? payload.isActive ?? (payload.status !== undefined ? String(payload.status).toLowerCase() === 'active' : undefined)
  return value === undefined ? payload : { ...payload, isActive: value, IsActive: value }
}

function passwordResetPayload(payload = {}) {
  const value = payload.NewPassword ?? payload.newPassword ?? payload.temporaryPassword ?? payload.password
  return value === undefined ? payload : { ...payload, newPassword: value, NewPassword: value }
}
export function isAbortError(error) {
  if (!error) return false
  if (error.name === 'AbortError' || error.name === 'CanceledError' || error.code === 'ERR_CANCELED') return true
  const msg = String(error.message || '').toLowerCase()
  return msg.includes('aborted') || msg.includes('canceled') || msg.includes('cancelled')
}

// Centralized in-flight GET deduplication & short-TTL cache for safe read-only lookups
const inFlightGetRequests = new Map()
const safeReadCache = new Map()

function safeReadCacheTtlMs(normalizedPath = '') {
  const clean = String(normalizedPath || '').replace(/^\/+/, '').replace(/^api\/?/i, '').toLowerCase()
  const basePath = clean.split('?')[0]
  if (
    basePath.includes('auth') ||
    basePath.includes('login') ||
    basePath.includes('logout') ||
    basePath.includes('permission') ||
    basePath.includes('role') ||
    basePath.includes('payment') ||
    basePath.includes('refund') ||
    basePath.includes('bill') ||
    basePath.includes('invoice') ||
    basePath.includes('subscription') ||
    basePath.includes('patient') ||
    basePath.includes('prescription') ||
    basePath.includes('dispens') ||
    basePath.includes('pending') ||
    basePath.includes('inventory') ||
    basePath.includes('stock') ||
    basePath.includes('return') ||
    basePath.includes('alert') ||
    basePath.includes('notification') ||
    basePath.includes('audit')
  ) {
    return 0
  }
  if (
    basePath.startsWith('medicine-categories') ||
    basePath.startsWith('medicine-dosage-forms') ||
    basePath.startsWith('medicine-strengths') ||
    basePath.startsWith('pincode/')
  ) {
    return 60000
  }
  if (
    basePath === 'pharmacy-super-admin/pharmacies' ||
    basePath === 'pharmacy-super-admin/admins' ||
    basePath === 'pharmacy-super-admin/branches' ||
    basePath === 'pharmacy-branches' ||
    basePath === 'pharmacy/branches'
  ) {
    return 15000
  }
  return 0
}

export function clearApiReadCaches() {
  safeReadCache.clear()
}

export function clearApiCaches() {
  inFlightGetRequests.clear()
  safeReadCache.clear()
  lastAssignmentData = null
  lastAssignmentFetchTime = 0
  lastAssignmentToken = ''
  if (typeof pharmacistReturnsApi !== 'undefined') {
    pharmacistReturnsApi.clearOptionsCache?.()
    pharmacistReturnsApi.clearHistoryCache?.()
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pms:auth-logout', clearApiCaches)
  window.addEventListener('pms:auth-login', clearApiCaches)
  window.addEventListener('pms:tenant-updated', clearApiReadCaches)
}

async function request(path, options = {}) {
  let normalizedPath = path
  const rawPath = String(path || '').replace(/^\/+/, '').replace(/^api\/?/i, '')
  if (rawPath === 'pharmacy/daily-sales' || rawPath.startsWith('pharmacy/daily-sales?')) {
    normalizedPath = rawPath.replace('pharmacy/daily-sales', 'pharmacy/reports/daily-sales')
  }
  const { authRole, signal, headers: customHeaders, tenantBranchId, publicRequest = false, validateResponse, dedupe, ...fetchOptions } = options
  let token = publicRequest ? null : authTokenFor(normalizedPath, authRole)

  if (token && !publicRequest && isJwtTokenExpired(token)) {
    const isPharmacyAdmin = authRole === 'pharmacyAdmin' || (typeof window !== 'undefined' && window.location?.pathname?.startsWith('/admin'))
    if (isPharmacyAdmin) {
      const refreshedToken = await refreshPharmacyAdminToken()
      if (refreshedToken) {
        token = refreshedToken
      }
    }
  }

  const isFormData = typeof FormData !== 'undefined' && fetchOptions.body instanceof FormData
  const isGetOrHead = !fetchOptions.method || fetchOptions.method === 'GET' || fetchOptions.method === 'HEAD'
  const tenantHeaders = publicRequest ? {} : pharmacyTenantHeaders(normalizedPath, authRole, tenantBranchId)
  const sharing = readRequestSharing({ ...options, dedupe })
  const policy = requestPolicy(normalizedPath, options)
  const canDedupeGet = isGetOrHead && sharing.dedupe
  const cacheKey = isGetOrHead
    ? `${fetchOptions.method || 'GET'}|${apiUrl(normalizedPath)}|${token || 'anon'}|${tenantHeaders['X-Pharmacy-Id'] || ''}|${tenantHeaders['X-Branch-Id'] || ''}|${JSON.stringify(customHeaders || {})}|${options.timeout || ''}`
    : ''
  const ttlMs = canDedupeGet && sharing.cache ? safeReadCacheTtlMs(normalizedPath) : 0
  if (ttlMs > 0) {
    const cachedEntry = safeReadCache.get(cacheKey)
    if (cachedEntry && Date.now() - cachedEntry.timestamp < ttlMs) {
      return cachedEntry.data
    }
  }
  if (canDedupeGet && inFlightGetRequests.has(cacheKey)) {
    return inFlightGetRequests.get(cacheKey)
  }

  const execute = async () => {
    const controller = new AbortController()
    const timeoutMs = options.timeout ?? (isFormData ? 120000 : policy.timeout)
  let didTimeout = false
  const timeout = setTimeout(() => {
    didTimeout = true
    controller.abort()
  }, timeoutMs)

  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', () => controller.abort(), { once: true })
  }

  const mergedHeaders = {
    'ngrok-skip-browser-warning': 'true',
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    Accept: 'application/json, text/plain, */*',
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
    ...tenantHeaders,
    ...(customHeaders || {}),
  }

  let response
  try {
    response = await fetch(apiUrl(normalizedPath), {
      ...fetchOptions,
      headers: mergedHeaders,
      signal: controller.signal,
    })
  } catch (error) {
    if (error?.name === 'AbortError' || error?.name === 'CanceledError' || error?.code === 'ERR_CANCELED') {
      if (didTimeout) {
        throw new Error('API request timed out. Please check that the backend server or ngrok tunnel is running.')
      }
      throw error
    }
    if (error?.name === 'TypeError') {
      const currentRetries = options.__retries || 0
      const maxRetries = policy.maxRetries
      if (currentRetries < maxRetries && (!signal || !signal.aborted)) {
        await new Promise((resolve) => setTimeout(resolve, 800 * (currentRetries + 1)))
        if (!signal?.aborted) {
          return request(path, {
            ...options,
            __retries: currentRetries + 1,
          })
        }
      }
      throw new Error('Cannot connect to the backend server. Please verify your network connection and backend API URL.')
    }
    throw error
  } finally {
    clearTimeout(timeout)
  }

  const contentType = response.headers?.get ? (response.headers.get('content-type') || '') : (response.headers?.['content-type'] || '')
  let data = null
  if (response.status === 204) {
    data = null
  } else if (contentType.includes('json')) {
    try {
      data = await response.json()
    } catch {
      data = null
    }
  } else {
    try {
      const text = await response.text()
      if (text) {
        try {
          data = JSON.parse(text)
        } catch {
          let cleanMsg = text
          if (text.includes('ERR_NGROK_3200') || (text.includes('endpoint') && text.includes('offline'))) {
            cleanMsg = 'Backend server tunnel is currently offline (ngrok ERR_NGROK_3200). Please ensure ngrok and the backend server are running.'
          } else if (text.trim().startsWith('<') || text.includes('<!DOCTYPE') || text.includes('<html')) {
            cleanMsg = 'Backend server returned an HTML error response. Server may be offline or restarting.'
          }
          data = { message: cleanMsg }
        }
      }
    } catch {
      data = null
    }
  }

  if (!response.ok) {
    const isGatewayError = response.status === 502 || response.status === 503 || response.status === 504
    const currentRetries = options.__retries || 0
    const maxRetries = policy.maxRetries
    if (isGatewayError && currentRetries < maxRetries && (!signal || !signal.aborted)) {
      await new Promise((resolve) => setTimeout(resolve, 800 * (currentRetries + 1)))
      if (signal?.aborted) throw new Error('Request was cancelled')
      return request(path, {
        ...options,
        __retries: currentRetries + 1,
      })
    }
    let errorMsg =
      data?.message ||
      data?.Message ||
      data?.errorMessage ||
      data?.ErrorMessage ||
      data?.error ||
      data?.Error ||
      data?.detail ||
      data?.Detail ||
      data?.description ||
      data?.Description
    if (!errorMsg && data?.errors && typeof data.errors === 'object') {
      const validationMsgs = Object.values(data.errors)
        .flat()
        .filter((msg) => typeof msg === 'string' && msg.trim())
      if (validationMsgs.length) errorMsg = validationMsgs.join(' ')
    }
    if (!errorMsg && response.status === 502) {
      errorMsg = 'Backend server is offline or unreachable (502 Bad Gateway). Please ensure your backend API server is running.'
    } else if (!errorMsg && response.status === 503) {
      errorMsg = 'Backend server is temporarily unavailable (503 Service Unavailable).'
    } else if (!errorMsg && response.status === 504) {
      errorMsg = 'Backend server request timed out (504 Gateway Timeout).'
    } else if (!errorMsg) {
      errorMsg = data?.title || data?.Title || response.statusText || 'Request failed. Please try again.'
    }
    if (typeof errorMsg === 'string' && (errorMsg.includes('<!DOCTYPE') || errorMsg.includes('<html') || errorMsg.includes('ERR_NGROK'))) {
      errorMsg = 'Backend server tunnel is currently offline (ngrok ERR_NGROK_3200). Please ensure ngrok and the backend server are running.'
    }
    if (/pharmacy tenant must be assigned/i.test(errorMsg) && !options.__retriedTenant) {
      let resolvedPharmacyId = ''
      let resolvedBranchId = ''
      try {
        const synced = await syncPharmacyAdminTenantContext()
        resolvedPharmacyId = synced?.pharmacyId || ''
        resolvedBranchId = synced?.branchId || ''
      } catch { }

      if (!resolvedPharmacyId) {
        const ctx = pharmacyTenantContext()
        resolvedPharmacyId = ctx.pharmacyId || ''
        resolvedBranchId = ctx.branchId || ''
      }

      if (!resolvedPharmacyId) {
        throw new Error('No pharmacy is assigned to this account yet.')
      }

      return request(path, {
        ...options,
        __retriedTenant: true,
        headers: {
          ...(customHeaders || {}),
          'X-Pharmacy-Id': String(resolvedPharmacyId),
          'x-pharmacy-id': String(resolvedPharmacyId),
          PharmacyId: String(resolvedPharmacyId),
          ...(resolvedBranchId ? {
            'X-Branch-Id': String(resolvedBranchId),
            'x-branch-id': String(resolvedBranchId),
            BranchId: String(resolvedBranchId),
          } : {}),
        },
      })
    }
    if (response.status === 401 && !publicRequest) {
      const isPharmacyAdmin = authRole === 'pharmacyAdmin' || (typeof window !== 'undefined' && window.location?.pathname?.startsWith('/admin'))
      if (!options.__retriedAuth && isPharmacyAdmin) {
        const refreshedToken = await refreshPharmacyAdminToken()
        if (refreshedToken) {
          return request(path, {
            ...options,
            __retriedAuth: true,
          })
        }
      }

      errorMsg = 'Your session has expired or is no longer valid. Please log in again.'
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('pms:auth-unauthorized', {
          detail: { path: normalizedPath, status: 401, message: errorMsg }
        }))
      }
    } else if (publicRequest && path === 'auth/login' && response.status === 401) {
      errorMsg = errorMsg || 'Login rejected. Check your email and password.'
    }
    if (response.status === 403) {
      const cleanPath = String(normalizedPath || path || '').replace(/^\/+/, '').replace(/^api\/?/i, '')
      const serverMsg = String(
        data?.message ||
        data?.Message ||
        data?.error ||
        data?.Error ||
        data?.detail ||
        data?.Detail ||
        errorMsg ||
        ''
      ).trim()

      if (/active pharmacy assignment required/i.test(serverMsg) || /pharmacy assignment required/i.test(serverMsg)) {
        errorMsg = 'Active pharmacy assignment required: This pharmacy administrator account is not assigned to an active pharmacy. Please contact your system administrator to assign an active pharmacy to your account.'
      } else if (authRole === 'pharmacyAdmin' || (typeof window !== 'undefined' && window.location.pathname.startsWith('/admin'))) {
        if (/assignment/i.test(serverMsg)) {
          errorMsg = 'Active pharmacy assignment required: This pharmacy administrator account is not assigned to an active pharmacy. Please contact your system administrator to assign an active pharmacy to your account.'
        } else {
          errorMsg = serverMsg || 'Access denied for this pharmacy admin account. Please verify your permissions and pharmacy assignment.'
        }
      } else if (authRole === 'pharmacist' || (typeof window !== 'undefined' && window.location.pathname.startsWith('/pharmacist'))) {
        errorMsg = serverMsg || 'Access denied for this pharmacist account. Ask your pharmacy administrator to verify your role permissions and pharmacy/branch assignment.'
      } else if (authRole === 'superAdmin' || cleanPath.startsWith('pharmacy-super-admin') || (typeof window !== 'undefined' && window.location.pathname.startsWith('/super-admin'))) {
        errorMsg = serverMsg || 'Access forbidden: Pharmacy Super Admin privileges required. Please verify your Super Admin session.'
      } else if (serverMsg) {
        errorMsg = serverMsg
      }
    }
    const error = new Error(errorMsg)
    error.status = response.status
    error.statusCode = response.status
    error.method = fetchOptions.method || 'GET'
    error.url = apiUrl(normalizedPath)
    error.data = data
    throw error
  }

  if (validateResponse) validateResponse(data, response)
  if (!isGetOrHead) {
    clearApiReadCaches()
  } else if (ttlMs > 0 && cacheKey) {
    safeReadCache.set(cacheKey, { data, timestamp: Date.now() })
  }
  return data
  }

  if (canDedupeGet && cacheKey) {
    const promise = execute().finally(() => {
      if (inFlightGetRequests.get(cacheKey) === promise) inFlightGetRequests.delete(cacheKey)
    })
    inFlightGetRequests.set(cacheKey, promise)
    return promise
  }

  return execute()
}

async function downloadRequest(path, filename) {
  const token = authTokenFor(path)
  const response = await fetch(apiUrl(path), {
    headers: {
      'ngrok-skip-browser-warning': 'true',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
  if (!response.ok) {
    const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null
    throw new Error(data?.message || data?.error || 'Download failed. Please try again.')
  }
  const blob = await response.blob()
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = filename
  link.click()
  URL.revokeObjectURL(link.href)
  return true
}
export function loginUnifiedAuth(credentials) {
  const email = String(credentials.email ?? credentials.Email ?? '').trim().toLowerCase()
  const password = String(credentials.password ?? credentials.Password ?? '').trim()
  return request('auth/login', {
    publicRequest: true,
    method: 'POST',
    cache: 'no-store',
    body: JSON.stringify({
      email,
      Email: email,
      password,
      Password: password,
    }),
  })
}


export function logoutSuperAdmin(token) {
  clearApiCaches()
  return request('pharmacy-super-admin-auth/logout', {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  })
}

function cleanChangePasswordPayload(payload = {}) {
  return {
    currentPassword: String(payload.currentPassword ?? payload.CurrentPassword ?? ''),
    newPassword: String(payload.newPassword ?? payload.NewPassword ?? ''),
  }
}

export function changeSuperAdminPassword(payload) {
  return request('pharmacy-super-admin-auth/change-password', {
    authRole: 'superAdmin',
    method: 'POST',
    body: JSON.stringify(cleanChangePasswordPayload(payload)),
  })
}

export function forgotSuperAdminPassword(payload) {
  return request('pharmacy-auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function verifySuperAdminResetOtp(payload) {
  return request('pharmacy-auth/verify-reset-otp', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function resetForgottenSuperAdminPassword(payload) {
  return request('pharmacy-auth/reset-password', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}


export function logoutPharmacyAdmin(token) {
  clearApiCaches()
  return request('pharmacy-admin-auth/logout', {
    authRole: 'pharmacyAdmin',
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  })
}

export function forgotPharmacyAdminPassword(payload) {
  return request('pharmacy-auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function verifyPharmacyAdminResetOtp(payload) {
  return request('pharmacy-auth/verify-reset-otp', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function resetForgottenPharmacyAdminPassword(payload) {
  return request('pharmacy-auth/reset-password', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}


export function logoutPharmacist(token) {
  clearApiCaches()
  return request('pharmacy-auth/logout', {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  })
}

export function getPharmacistAssignmentStatus() {
  return request('pharmacy-auth/assignment-status')
}

export function getPharmacistProfile() {
  return request('pharmacy-auth/profile', { authRole: 'pharmacist' })
}

export function updatePharmacistProfile(payload) {
  return request('pharmacy-auth/profile', {
    authRole: 'pharmacist',
    method: 'PUT',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function getPharmacistNotificationPreferencesApi() {
  return request('pharmacy-auth/notification-preferences', { authRole: 'pharmacist' })
}

export function updatePharmacistNotificationPreferencesApi(payload) {
  return request('pharmacy-auth/notification-preferences', {
    authRole: 'pharmacist',
    method: 'PUT',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function getPharmacistWorkspacePreferencesApi() {
  return request('pharmacy-auth/workspace-preferences', { authRole: 'pharmacist' })
}

export function updatePharmacistWorkspacePreferencesApi(payload) {
  return request('pharmacy-auth/workspace-preferences', {
    authRole: 'pharmacist',
    method: 'PUT',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function changeSignedInPharmacistPassword(payload) {
  return request('pharmacy-auth/change-password', {
    authRole: 'pharmacist',
    method: 'POST',
    body: JSON.stringify(cleanChangePasswordPayload(payload)),
  })
}

export function forgotPharmacistPassword(payload) {
  return request('pharmacy-auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function verifyPharmacistResetOtp(payload) {
  return request('pharmacy-auth/verify-reset-otp', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function resetForgottenPharmacistPassword(payload) {
  return request('pharmacy-auth/reset-password', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}

const MEDICINE_CACHE_KEY = 'pms_medicine_catalogue_cache'
const LOCAL_MEDICINES_KEY = 'pms_local_medicines'
const DELETED_MEDICINES_KEY = 'pms_deleted_medicines'
const LEGACY_OWNER_KEY = 'pms_legacy_data_owner'

export function migrateLegacyCache(baseKey, scopedTarget) {
  // Do NOT migrate or copy legacy data across tenant scopes or user sessions
  return
}

export function readLocalMedicines() {
  return []
}

export function writeLocalMedicines() { }

export function clearLocalMedicinesCache(targetPharmacyId) {
  try {
    const ctx = pharmacyTenantContext()
    const activePharmId = String(targetPharmacyId || ctx.pharmacyId || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('workingPharmacyId') : null) || (typeof localStorage !== 'undefined' ? localStorage.getItem('workingPharmacyId') : null) || '').trim()

    // Clear scoped medicines key
    const key = scopedKey(LOCAL_MEDICINES_KEY)
    localStorage.removeItem(key)
    sessionStorage.removeItem(key)
    localStorage.removeItem(LOCAL_MEDICINES_KEY)
    sessionStorage.removeItem(LOCAL_MEDICINES_KEY)
    localStorage.removeItem(MEDICINE_CACHE_KEY)
    sessionStorage.removeItem(MEDICINE_CACHE_KEY)
    localStorage.removeItem(scopedKey(MEDICINE_CACHE_KEY))
    sessionStorage.removeItem(scopedKey(MEDICINE_CACHE_KEY))

    if (activePharmId) {
      localStorage.removeItem(`${LOCAL_MEDICINES_KEY}_pharmacy_${activePharmId}`)
      sessionStorage.removeItem(`${LOCAL_MEDICINES_KEY}_pharmacy_${activePharmId}`)
      localStorage.removeItem(`${DELETED_MEDICINES_KEY}_pharmacy_${activePharmId}`)
    }

    const delKey = scopedKey(DELETED_MEDICINES_KEY)
    localStorage.removeItem(delKey)
    sessionStorage.removeItem(delKey)
    localStorage.removeItem(DELETED_MEDICINES_KEY)
    sessionStorage.removeItem(DELETED_MEDICINES_KEY)

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('pms:medicines-updated', { detail: { action: 'cache_cleared' } }))
      window.dispatchEvent(new CustomEvent('pms:stock-updated', { detail: { action: 'cache_cleared' } }))
    }
  } catch (e) {
    console.warn('clearLocalMedicinesCache notice:', e)
  }
}

export function purgeAllStalePMSStorage() {
  try {
    const prefixes = [
      'pms_local_medicines',
      'pms_medicine_catalogue_cache',
      'pms_deleted_medicines',
      'pms_admin_pharmacies_list',
      'pms_admin_branches_list',
      'pms_pharmacy_sub_branches',
      'pms_pharmacy_pharmacists',
      'pharmacySettings',
      'pharmacyAdminAssignment',
      'pharmacistAssignment',
      'pms_legacy_data_owner',
      'workingPharmacyId',
      'workingBranchId',
      'workingPharmacyName'
    ]
    for (const store of [sessionStorage, localStorage]) {
      const allKeys = []
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i)
        if (k && prefixes.some(prefix => k === prefix || k.startsWith(prefix + '_'))) {
          allKeys.push(k)
        }
      }
      allKeys.forEach(k => store.removeItem(k))
    }
  } catch { }
}

export function readDeletedMedicineIds() {
  try {
    const key = scopedKey(DELETED_MEDICINES_KEY)
    migrateLegacyCache(DELETED_MEDICINES_KEY, key)
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

export function saveDeletedMedicineIds(ids) {
  try {
    const key = scopedKey(DELETED_MEDICINES_KEY)
    localStorage.setItem(key, JSON.stringify(ids || []))
  } catch {
    // ignore storage errors
  }
}

let medicineCacheMemoKey = ''
let medicineCacheMemoRaw = null
let medicineCacheMemoData = null

export function readMedicineCache() {
  try {
    const key = scopedKey(MEDICINE_CACHE_KEY)
    if (medicineCacheMemoData && medicineCacheMemoKey === key) {
      const raw = localStorage.getItem(key)
      if (raw === medicineCacheMemoRaw) return medicineCacheMemoData
      const parsed = raw ? JSON.parse(raw) : {}
      medicineCacheMemoRaw = raw
      medicineCacheMemoData = parsed
      return parsed
    }
    migrateLegacyCache(MEDICINE_CACHE_KEY, key)
    const raw = localStorage.getItem(key)
    const parsed = raw ? JSON.parse(raw) : {}
    medicineCacheMemoKey = key
    medicineCacheMemoRaw = raw
    medicineCacheMemoData = parsed
    return parsed
  } catch {
    return {}
  }
}

function writeMedicineCache(cache) {
  try {
    const key = scopedKey(MEDICINE_CACHE_KEY)
    const raw = JSON.stringify(cache)
    localStorage.setItem(key, raw)
    medicineCacheMemoKey = key
    medicineCacheMemoRaw = raw
    medicineCacheMemoData = cache
  } catch {
    // ignore storage errors
  }
}

function medicineCacheKeys(item = {}) {
  const keys = []
  const id = item?._id || item?.id || item?.medicineId || item?.uuid || item?.Id || item?.MedicineId
  const code = item?.medicineCode || item?.code || item?.MedicineCode || item?.Code
  const name = item?.name || item?.medicineName || item?.Name || item?.MedicineName
  const generic = item?.genericName || item?.GenericName

  if (id) keys.push(`id:${String(id).trim().toLowerCase()}`)
  if (code) keys.push(`code:${String(code).trim().toLowerCase()}`)
  if (name) keys.push(`name:${String(name).trim().toLowerCase()}`)
  if (generic) keys.push(`generic:${String(generic).trim().toLowerCase()}`)
  return keys
}

export function formatExcelDate(val) {
  if (!val) return ''
  if (val instanceof Date && !isNaN(val.getTime())) {
    return val.toISOString().split('T')[0]
  }
  if (typeof val === 'number') {
    const date = new Date(Math.round((val - 25569) * 86400 * 1000))
    if (!isNaN(date.getTime())) {
      return date.toISOString().split('T')[0]
    }
  }
  const str = String(val).trim()
  if (!str) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str
  const d = new Date(str)
  if (!isNaN(d.getTime())) {
    return d.toISOString().split('T')[0]
  }
  return str
}

export function deductMedicineStock(identifier, qty = 1, reason = 'dispense') {
  const quantityToDeduct = Math.max(0, Number(qty) || 1)
  const currentLocal = readLocalMedicines()
  if (!currentLocal.length) return false

  let matched = false
  const targetId = String(identifier?.medicineId || identifier?.id || identifier?._id || identifier?.code || identifier?.medicineCode || identifier?.name || identifier?.medicineName || identifier || '').trim().toLowerCase()

  const updated = currentLocal.map((m) => {
    const mId = String(m?.id || m?._id || m?.medicineId || '').trim().toLowerCase()
    const mCode = String(m?.code || m?.medicineCode || '').trim().toLowerCase()
    const mName = String(m?.name || m?.medicineName || '').trim().toLowerCase()

    const isMatch = (targetId && (mId === targetId || mCode === targetId || mName === targetId)) ||
      (identifier?.medicineName && mName === String(identifier.medicineName).trim().toLowerCase()) ||
      (identifier?.name && mName === String(identifier.name).trim().toLowerCase()) ||
      (identifier?.medicineCode && mCode === String(identifier.medicineCode).trim().toLowerCase())

    if (isMatch) {
      matched = true
      const curStock = Number(m?.stock ?? m?.quantity ?? m?.currentStock ?? m?.initialStockCount ?? 0)
      const nextStock = Math.max(0, curStock - quantityToDeduct)
      const reorder = Number(m?.reorderLevel ?? m?.minStock ?? 5) || 5
      const newStatus = nextStock <= 0 ? 'Out of Stock' : (nextStock <= reorder ? 'Low Stock' : 'Active')
      return {
        ...m,
        stock: nextStock,
        quantity: nextStock,
        currentStock: nextStock,
        availableStock: nextStock,
        initialStockCount: nextStock,
        status: m.status === 'Inactive' ? 'Inactive' : newStatus,
        catalogueStatus: m.catalogueStatus === 'Inactive' ? 'Inactive' : newStatus,
      }
    }
    return m
  })

  if (matched) {
    writeLocalMedicines(updated)
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('pms:stock-updated', { detail: { identifier, qty: quantityToDeduct, type: 'deduct', reason } }))
        window.dispatchEvent(new CustomEvent('pms:medicines-updated', { detail: { identifier, qty: quantityToDeduct, type: 'deduct', reason } }))
      }
    } catch { }
    return true
  }
  return false
}

export function addMedicineStock(identifier, qty = 1, updates = {}) {
  const quantityToAdd = Math.max(0, Number(qty) || 1)
  const currentLocal = readLocalMedicines()
  let matched = false
  const targetId = String(identifier?.medicineId || identifier?.id || identifier?._id || identifier?.code || identifier?.medicineCode || identifier?.name || identifier?.medicineName || identifier || '').trim().toLowerCase()

  const updated = currentLocal.map((m) => {
    const mId = String(m?.id || m?._id || m?.medicineId || '').trim().toLowerCase()
    const mCode = String(m?.code || m?.medicineCode || '').trim().toLowerCase()
    const mName = String(m?.name || m?.medicineName || '').trim().toLowerCase()

    const isMatch = (targetId && (mId === targetId || mCode === targetId || mName === targetId)) ||
      (identifier?.medicineName && mName === String(identifier.medicineName).trim().toLowerCase()) ||
      (identifier?.name && mName === String(identifier.name).trim().toLowerCase()) ||
      (identifier?.medicineCode && mCode === String(identifier.medicineCode).trim().toLowerCase())

    if (isMatch) {
      matched = true
      const curStock = Number(m?.stock ?? m?.quantity ?? m?.currentStock ?? m?.initialStockCount ?? 0)
      const nextStock = curStock + quantityToAdd
      const reorder = Number(m?.reorderLevel ?? m?.minStock ?? 5) || 5
      const newStatus = nextStock <= 0 ? 'Out of Stock' : (nextStock <= reorder ? 'Low Stock' : 'Active')
      return {
        ...m,
        stock: nextStock,
        quantity: nextStock,
        currentStock: nextStock,
        availableStock: nextStock,
        initialStockCount: nextStock,
        status: m.status === 'Inactive' ? 'Inactive' : newStatus,
        catalogueStatus: m.catalogueStatus === 'Inactive' ? 'Inactive' : newStatus,
        ...updates
      }
    }
    return m
  })

  if (matched) {
    writeLocalMedicines(updated)
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('pms:stock-updated', { detail: { identifier, qty: quantityToAdd, type: 'add' } }))
        window.dispatchEvent(new CustomEvent('pms:medicines-updated', { detail: { identifier, qty: quantityToAdd, type: 'add' } }))
      }
    } catch { }
    return true
  }
  return false
}

export function extractSuppliersFromMedicines(extraMeds = []) {
  const localMeds = readLocalMedicines()
  const allMeds = [...localMeds, ...(Array.isArray(extraMeds) ? extraMeds : [])]
  const supMap = new Map()

  allMeds.forEach((m) => {
    const rawName = m?.supplierName || m?.SupplierName || m?.supplier || m?.supplier_name || ''
    const cleanName = String(rawName).trim()
    if (!cleanName || cleanName === '-' || cleanName.toLowerCase() === 'n/a' || cleanName.toLowerCase() === 'null') return

    const key = cleanName.toLowerCase()
    const supCode = m?.supplierCode || m?.SupplierCode || ''
    const phone = m?.supplierPhone || m?.phone || ''
    const email = m?.supplierEmail || m?.email || ''
    const contact = m?.manufacturer || m?.Manufacturer || cleanName
    const medName = m?.name || m?.medicineName || m?.Name || ''

    if (!supMap.has(key)) {
      supMap.set(key, {
        id: supCode ? `sup_${supCode}` : `sup_${key.replace(/[^a-z0-9]/g, '_')}`,
        _id: supCode ? `sup_${supCode}` : `sup_${key.replace(/[^a-z0-9]/g, '_')}`,
        name: cleanName,
        supplierName: cleanName,
        supplierCode: supCode || `SUP-${key.slice(0, 3).toUpperCase()}`,
        contactPerson: contact,
        phone: phone || '-',
        email: email || '-',
        address: m?.storageLocation || m?.area || 'Main Pharmacy Supplier',
        status: 'Active',
        source: 'Medicines',
        medicines: medName ? [medName] : [],
        lastPurchaseDate: m?.lastPurchase || m?.LastPurchase || m?.lastPurchaseDate || m?.LastPurchaseDate || m?.manufactureDate || m?.purchaseDate || new Date().toISOString().slice(0, 10),
      })
    } else {
      const entry = supMap.get(key)
      if (medName && !entry.medicines.includes(medName)) {
        entry.medicines.push(medName)
      }
      if (supCode && (!entry.supplierCode || entry.supplierCode.startsWith('SUP-'))) entry.supplierCode = supCode
      if (phone && entry.phone === '-') entry.phone = phone
      if (email && entry.email === '-') entry.email = email
    }
  })

  return Array.from(supMap.values()).map((s) => ({
    ...s,
    medicinesText: s.medicines.length > 0
      ? (s.medicines.slice(0, 2).join(', ') + (s.medicines.length > 2 ? ` (+${s.medicines.length - 2} more)` : ''))
      : '-',
    productsCount: s.medicines.length
  }))
}

export function saveMedicineToCache(payload = {}, responseData = null) {
  const merged = {
    ...(payload || {}),
    ...(responseData?.data || responseData?.medicine || responseData || {}),
  }
  const keys = [...new Set([...medicineCacheKeys(payload), ...medicineCacheKeys(merged)])]
  if (!keys.length) return

  const sellingPriceVal = payload?.sellingPrice ?? payload?.SellingPrice ?? payload?.price ?? payload?.Price ?? payload?.mrp ?? payload?.unitPrice
  const purchasePriceVal = payload?.purchasePrice ?? payload?.PurchasePrice ?? payload?.costPrice
  const stockVal = payload?.initialStockCount ?? payload?.stock ?? payload?.Stock ?? payload?.stockQuantity ?? payload?.currentStock ?? payload?.quantity ?? payload?.Quantity
  const minStockVal = payload?.minimumStockThreshold ?? payload?.minStock ?? payload?.minimumStock ?? payload?.MinimumStock
  const maxStockVal = payload?.maximumStock ?? payload?.MaximumStock ?? payload?.maxStock ?? payload?.MaxStock
  const reorderVal = payload?.reorderStockLevel ?? payload?.reorderLevel ?? payload?.ReorderLevel

  const entry = {
    ...(sellingPriceVal !== undefined && sellingPriceVal !== '' ? { sellingPrice: Number(sellingPriceVal), SellingPrice: Number(sellingPriceVal) } : {}),
    ...(purchasePriceVal !== undefined && purchasePriceVal !== '' ? { purchasePrice: Number(purchasePriceVal), PurchasePrice: Number(purchasePriceVal) } : {}),
    ...(stockVal !== undefined && stockVal !== '' ? { stock: Number(stockVal), quantity: Number(stockVal), Quantity: Number(stockVal) } : {}),
    ...(minStockVal !== undefined && minStockVal !== '' ? { minStock: Number(minStockVal), minimumStock: Number(minStockVal), MinimumStock: Number(minStockVal) } : {}),
    ...(maxStockVal !== undefined && maxStockVal !== '' ? { maxStock: Number(maxStockVal), maximumStock: Number(maxStockVal), MaximumStock: Number(maxStockVal) } : {}),
    ...(reorderVal !== undefined && reorderVal !== '' ? { reorderLevel: Number(reorderVal), ReorderLevel: Number(reorderVal) } : {}),
    ...(payload?.gst !== undefined && payload?.gst !== '' ? { gst: Number(payload.gst), GST: Number(payload.gst) } : {}),
    ...(payload?.expiryDate || payload?.ExpiryDate ? { expiryDate: formatExcelDate(payload.expiryDate || payload.ExpiryDate), ExpiryDate: formatExcelDate(payload.expiryDate || payload.ExpiryDate) } : {}),
    ...(payload?.manufactureDate || payload?.ManufactureDate ? { manufactureDate: formatExcelDate(payload.manufactureDate || payload.ManufactureDate), ManufactureDate: formatExcelDate(payload.manufactureDate || payload.ManufactureDate) } : {}),
    ...(payload?.batchNumber || payload?.BatchNumber ? { batchNumber: payload.batchNumber || payload.BatchNumber, BatchNumber: payload.batchNumber || payload.BatchNumber } : {}),
    ...(payload?.supplierCode || payload?.SupplierCode ? { supplierCode: payload.supplierCode || payload.SupplierCode, SupplierCode: payload.supplierCode || payload.SupplierCode } : {}),
    ...(payload?.supplierName || payload?.SupplierName ? { supplierName: payload.supplierName || payload.SupplierName, SupplierName: payload.supplierName || payload.SupplierName } : {}),
    ...(payload?.storageLocation || payload?.StorageLocation ? { storageLocation: payload.storageLocation || payload.StorageLocation, StorageLocation: payload.storageLocation || payload.StorageLocation } : {}),
    ...(payload?.packSize || payload?.PackSize ? { packSize: payload.packSize || payload.PackSize, PackSize: payload.packSize || payload.PackSize } : {}),
    ...(payload?.strength || payload?.Strength ? { strength: payload.strength || payload.Strength, Strength: payload.strength || payload.Strength } : {}),
    ...(payload?.manufacturer || payload?.Manufacturer ? { manufacturer: payload.manufacturer || payload.Manufacturer, Manufacturer: payload.manufacturer || payload.Manufacturer } : {}),
    ...(payload?.brandName || payload?.BrandName ? { brandName: payload.brandName || payload.BrandName, BrandName: payload.brandName || payload.BrandName } : {}),
    ...(payload?.medicineCode || payload?.MedicineCode || payload?.code || payload?.Code ? { medicineCode: payload.medicineCode || payload.MedicineCode || payload.code || payload.Code, MedicineCode: payload.medicineCode || payload.MedicineCode || payload.code || payload.Code, code: payload.medicineCode || payload.MedicineCode || payload.code || payload.Code } : {}),
    ...(payload?.category || payload?.Category ? { category: payload.category || payload.Category, Category: payload.category || payload.Category } : {}),
    ...(payload?.dosageForm || payload?.DosageForm ? { dosageForm: payload.dosageForm || payload.DosageForm, DosageForm: payload.dosageForm || payload.DosageForm } : {}),
    ...(payload?.contactPerson || payload?.ContactPerson ? { contactPerson: payload.contactPerson || payload.ContactPerson, ContactPerson: payload.contactPerson || payload.ContactPerson } : {}),
    ...(payload?.phone || payload?.Phone ? { phone: payload.phone || payload.Phone, Phone: payload.phone || payload.Phone } : {}),
    ...(payload?.email || payload?.Email ? { email: payload.email || payload.Email, Email: payload.email || payload.Email } : {}),
    ...(payload?.lastPurchase || payload?.LastPurchase ? { lastPurchase: formatExcelDate(payload.lastPurchase || payload.LastPurchase), LastPurchase: formatExcelDate(payload.lastPurchase || payload.LastPurchase) } : {}),
    ...(payload?.status ? { status: payload.status } : {}),
  }

  const cache = readMedicineCache()
  keys.forEach((key) => {
    cache[key] = { ...(cache[key] || {}), ...entry }
  })
  writeMedicineCache(cache)
}

export function normalizeMedicineRecord(item, cacheSnapshot) {
  if (!item || typeof item !== 'object') return item
  const cache = cacheSnapshot && typeof cacheSnapshot === 'object' && !Array.isArray(cacheSnapshot) ? cacheSnapshot : readMedicineCache()
  const cached = medicineCacheKeys(item).map((k) => cache[k]).find(Boolean) || {}

  const rawMedCode = item?.medicineCode || item?.MedicineCode || item?.code || item?.Code || cached?.medicineCode || cached?.code || ''
  const rawNameVal = item?.name || item?.Name || item?.medicineName || item?.MedicineName || item?.genericName || item?.GenericName || ''
  const codeKey = String(rawMedCode).trim().toLowerCase()
  const nameKey = String(rawNameVal).trim().toLowerCase()
  if (medicineCatalogReference === null) void ensureMedicineCatalogReference()
  const ref = (typeof medicineCatalogReference === 'object' && medicineCatalogReference)
    ? (medicineCatalogReference[codeKey] || medicineCatalogReference[nameKey] || {})
    : {}

  const rawPriceCandidates = [
    item?.sellingPrice,
    item?.SellingPrice,
    item?.price,
    item?.Price,
    item?.mrp,
    item?.MRP,
    item?.unitPrice,
    item?.UnitPrice,
    cached?.sellingPrice,
    cached?.SellingPrice,
  ]
  let resolvedPrice = 0
  for (const candidate of rawPriceCandidates) {
    const num = Number(candidate)
    if (candidate !== undefined && candidate !== null && candidate !== '' && !isNaN(num) && num > 0) {
      resolvedPrice = num
      break
    }
  }

  const rawStockCandidates = [
    item?.stock,
    item?.Stock,
    item?.stockQuantity,
    item?.StockQuantity,
    item?.initialStockCount,
    item?.InitialStockCount,
    item?.currentStock,
    item?.CurrentStock,
    item?.totalStock,
    item?.TotalStock,
    item?.availableStock,
    item?.AvailableStock,
    item?.quantity,
    item?.Quantity,
    item?.qty,
  ]
  let resolvedStock = null
  for (const candidate of rawStockCandidates) {
    const num = Number(candidate)
    if (candidate !== undefined && candidate !== null && candidate !== '' && !isNaN(num) && num > 0) {
      resolvedStock = num
      break
    }
  }
  if (resolvedStock === null && (cached?.stock !== undefined || cached?.quantity !== undefined || cached?.Quantity !== undefined)) {
    const cachedStock = cached?.stock ?? cached?.quantity ?? cached?.Quantity
    if (cachedStock !== null && !isNaN(Number(cachedStock))) {
      resolvedStock = Number(cachedStock)
    }
  }
  if (resolvedStock === null) {
    for (const candidate of rawStockCandidates) {
      const num = Number(candidate)
      if (candidate !== undefined && candidate !== null && candidate !== '' && !isNaN(num)) {
        resolvedStock = num
        break
      }
    }
  }
  if (resolvedStock === null) {
    resolvedStock = 0
  }

  const resolvedPurchasePrice = Number(
    item?.purchasePrice ?? item?.PurchasePrice ?? item?.costPrice ?? item?.CostPrice ?? cached?.purchasePrice ?? cached?.PurchasePrice ?? 0
  ) || 0
  const resolvedMinStock = Number(
    item?.minimumStock ?? item?.MinimumStock ?? item?.minStock ?? item?.MinStock ?? item?.minimumStockThreshold ?? item?.MinimumStockThreshold ?? cached?.minimumStock ?? cached?.minStock ?? 0
  )
  const resolvedMaxStock = Number(
    item?.maximumStock ?? item?.MaximumStock ?? item?.maxStock ?? item?.MaxStock ?? cached?.maximumStock ?? cached?.maxStock ?? 0
  )
  const resolvedReorder = Number(
    item?.reorderLevel ?? item?.ReorderLevel ?? item?.reorderStockLevel ?? item?.ReorderStockLevel ?? cached?.reorderLevel ?? cached?.ReorderLevel ?? 0
  )

  const medCode = rawMedCode || ref?.medicineCode || ''
  const nameVal = rawNameVal || ref?.name || ''
  const genericVal = item?.genericName || item?.GenericName || ref?.genericName || nameVal || ''
  const brandVal = item?.brandName || item?.BrandName || cached?.brandName || ref?.brandName || ''
  const catVal = item?.category || item?.Category || item?.categoryName || item?.CategoryName || ref?.category || 'General'
  const dosageVal = item?.dosageForm || item?.DosageForm || item?.form || item?.Form || ref?.dosageForm || 'Tablet'
  const strengthVal = item?.strength || item?.Strength || cached?.strength || ref?.strength || ''
  const packVal = item?.packSize || item?.PackSize || cached?.packSize || ref?.packSize || ''
  const mfgVal = item?.manufacturer || item?.Manufacturer || cached?.manufacturer || ref?.manufacturer || ''
  const supCodeVal = item?.supplierCode || item?.SupplierCode || cached?.supplierCode || ref?.supplierCode || ''
  const supNameVal = item?.supplierName || item?.SupplierName || cached?.supplierName || ref?.supplierName || ''
  const contactPersonVal = item?.contactPerson || item?.ContactPerson || cached?.contactPerson || ref?.contactPerson || ''
  const phoneVal = item?.phone || item?.Phone || item?.phoneNumber || item?.PhoneNumber || cached?.phone || ref?.phone || ''
  const emailVal = item?.email || item?.Email || item?.emailAddress || item?.EmailAddress || cached?.email || ref?.email || ''
  const lastPurchaseVal = formatExcelDate(item?.lastPurchase || item?.LastPurchase || item?.lastPurchaseDate || item?.LastPurchaseDate || cached?.lastPurchase || ref?.lastPurchase)
  const batchVal = item?.batchNumber || item?.BatchNumber || item?.batchNo || item?.BatchNo || cached?.batchNumber || ref?.batchNumber || ''
  const mfgDateVal = formatExcelDate(item?.manufactureDate || item?.ManufactureDate || item?.mfgDate || item?.MfgDate || cached?.manufactureDate || ref?.manufactureDate)
  const expDateVal = formatExcelDate(item?.expiryDate || item?.ExpiryDate || item?.expiresAt || item?.ExpiresAt || item?.expiry || item?.Expiry || item?.batch?.expiryDate || cached?.expiryDate || ref?.expiryDate)
  const storageVal = item?.storageLocation || item?.StorageLocation || item?.location || item?.Location || cached?.storageLocation || ref?.storageLocation || ''
  const gstVal = Number(item?.gst ?? item?.GST ?? cached?.gst ?? ref?.gst ?? 0)
  const finalMaxStock = resolvedMaxStock || ref?.maximumStock || 0
  const finalMinStock = resolvedMinStock || ref?.minimumStock || 0
  const finalReorder = resolvedReorder || ref?.reorderLevel || 0
  const finalPurchasePrice = resolvedPurchasePrice || ref?.purchasePrice || 0
  const finalSellingPrice = resolvedPrice || ref?.sellingPrice || 0
  const finalStock = (resolvedStock !== null && resolvedStock !== undefined && resolvedStock > 0) ? resolvedStock : (ref?.quantity !== undefined ? ref.quantity : (resolvedStock || 0))

  return {
    ...item,
    MedicineCode: medCode,
    medicineCode: medCode,
    code: medCode,
    Code: medCode,

    Name: nameVal,
    name: nameVal,
    medicineName: nameVal,

    GenericName: genericVal,
    genericName: genericVal,

    BrandName: brandVal,
    brandName: brandVal,

    Category: catVal,
    category: catVal,

    DosageForm: dosageVal,
    dosageForm: dosageVal,

    Strength: strengthVal,
    strength: strengthVal,

    Manufacturer: mfgVal,
    manufacturer: mfgVal,

    PackSize: packVal,
    packSize: packVal,

    SupplierCode: supCodeVal,
    supplierCode: supCodeVal,

    SupplierName: supNameVal,
    supplierName: supNameVal,

    ContactPerson: contactPersonVal,
    contactPerson: contactPersonVal,

    Phone: phoneVal,
    phone: phoneVal,

    Email: emailVal,
    email: emailVal,

    LastPurchase: lastPurchaseVal,
    lastPurchase: lastPurchaseVal,

    BatchNumber: batchVal,
    batchNumber: batchVal,

    ManufactureDate: mfgDateVal,
    manufactureDate: mfgDateVal,

    ExpiryDate: expDateVal,
    expiryDate: expDateVal,

    Quantity: finalStock,
    quantity: finalStock,
    stock: finalStock,
    stockQuantity: finalStock,
    initialStockCount: resolvedStock,
    currentStock: resolvedStock,

    PurchasePrice: finalPurchasePrice,
    purchasePrice: finalPurchasePrice,

    SellingPrice: finalSellingPrice,
    sellingPrice: finalSellingPrice,
    price: finalSellingPrice,
    mrp: finalSellingPrice,

    GST: gstVal,
    gst: gstVal,

    MinimumStock: resolvedMinStock,
    minimumStock: finalMinStock,
    minStock: finalMinStock,

    MaximumStock: resolvedMaxStock,
    maximumStock: finalMaxStock,
    maxStock: finalMaxStock,

    ReorderLevel: resolvedReorder,
    reorderLevel: finalReorder,

    StorageLocation: storageVal,
    storageLocation: storageVal,

    branchId: String(item?.branchId || item?.BranchId || item?.branch?.id || item?.branch?.branchId || '').trim(),
    BranchId: String(item?.branchId || item?.BranchId || item?.branch?.id || item?.branch?.branchId || '').trim(),
    branchName: String(item?.branchName || item?.BranchName || item?.branch?.name || item?.branch?.branchName || '').trim(),
    BranchName: String(item?.branchName || item?.BranchName || item?.branch?.name || item?.branch?.branchName || '').trim(),
    pharmacyId: String(item?.pharmacyId || item?.PharmacyId || item?.pharmacy?.id || item?.pharmacy?.pharmacyId || '').trim(),
    PharmacyId: String(item?.pharmacyId || item?.PharmacyId || item?.pharmacy?.id || item?.pharmacy?.pharmacyId || '').trim(),
    pharmacyName: String(item?.pharmacyName || item?.PharmacyName || item?.pharmacy?.name || item?.pharmacy?.pharmacyName || '').trim(),
    PharmacyName: String(item?.pharmacyName || item?.PharmacyName || item?.pharmacy?.name || item?.pharmacy?.pharmacyName || '').trim(),

    status: item?.status || 'Active',
    isActive: String(item?.status || 'Active').toLowerCase() === 'active',
  }
}

function normalizeMedicineResponse(response) {
  const cache = readMedicineCache()
  const normalize = item => normalizeMedicineRecord(item, cache)
  if (Array.isArray(response)) return response.map(normalize)
  if (!response || typeof response !== 'object') return response
  const next = { ...response }
  if (Array.isArray(next.data)) {
    next.data = next.data.map(normalize)
  } else if (next.data && typeof next.data === 'object') {
    next.data = { ...next.data }
      ;['medicines', 'Medicines', 'items', 'Items', 'results', 'Results', 'records', 'Records'].forEach((k) => {
        if (Array.isArray(next.data[k])) next.data[k] = next.data[k].map(normalize)
      })
  }
  ;['medicines', 'Medicines', 'items', 'Items', 'results', 'Results', 'records', 'Records'].forEach((k) => {
    if (Array.isArray(next[k])) next[k] = next[k].map(normalize)
  })
  return next
}

export function cleanMedicineDto(payload = {}) {
  const name = String(payload.name || payload.Name || payload.medicineName || payload.MedicineName || '').trim()
  const category = String(payload.category || payload.Category || payload.categoryName || '').trim()
  const dosageForm = String(payload.dosageForm || payload.DosageForm || '').trim()
  const code = String(payload.medicineCode || payload.MedicineCode || payload.code || payload.Code || '').trim()

  return {
    name: name,
    category: category || 'General',
    dosageForm: dosageForm || 'Tablet',
    ...(code ? { medicineCode: code } : {}),
    ...(name ? { medicineName: name } : {}),
    ...(payload.genericName || payload.GenericName ? { genericName: String(payload.genericName || payload.GenericName).trim() } : {}),
    ...(payload.brandName || payload.BrandName ? { brandName: String(payload.brandName || payload.BrandName).trim() } : {}),
    ...(payload.strength || payload.Strength ? { strength: String(payload.strength || payload.Strength).trim() } : {}),
    ...(payload.unit || payload.Unit ? { unit: String(payload.unit || payload.Unit).trim() } : {}),
    ...(payload.manufacturer || payload.Manufacturer ? { manufacturer: String(payload.manufacturer || payload.Manufacturer).trim() } : {}),
    ...(payload.packSize || payload.PackSize ? { packSize: String(payload.packSize || payload.PackSize).trim() } : {}),
    prescriptionRequired: Boolean(payload.prescriptionRequired ?? payload.PrescriptionRequired ?? false),
    catalogueStatus: String(payload.catalogueStatus || payload.status || 'Active').trim(),
    ...(payload.description || payload.Description ? { description: String(payload.description || payload.Description).trim() } : {}),
    ...(payload.descriptionUsageNotes || payload.DescriptionUsageNotes ? { descriptionUsageNotes: String(payload.descriptionUsageNotes || payload.DescriptionUsageNotes).trim() } : {})
  }
}

export async function syncDeletedMedicinesWithBackend() {
  const deleted = readDeletedMedicineIds()
  if (!deleted || !deleted.length) return

  try {
    const resp = await request('medicine')
    const bList = Array.isArray(resp) ? resp : (resp?.data || resp?.Data || resp?.medicines || resp?.Medicines || resp?.items || resp?.Items || [])
    if (!Array.isArray(bList) || !bList.length) return

    const deletedSet = new Set(deleted.map(d => String(d).trim().toLowerCase()))

    // Find any backend database items that match deleted IDs or codes
    for (const bItem of bList) {
      const bId = String(bItem?.id ?? bItem?.Id ?? bItem?.medicineId ?? bItem?.MedicineId ?? '').trim()
      const bCode = String(bItem?.medicineCode || bItem?.MedicineCode || bItem?.code || bItem?.Code || '').trim().toLowerCase()
      const bName = String(bItem?.name || bItem?.Name || bItem?.medicineName || bItem?.MedicineName || '').trim().toLowerCase()

      const isDeleted = (bId && deletedSet.has(bId.toLowerCase())) ||
        (bCode && deletedSet.has(bCode)) ||
        (bName && deletedSet.has(bName))

      if (isDeleted && bId) {
        const numId = parseInt(bId, 10)
        if (!isNaN(numId) && numId > 0) {
          try {
            await request(replacePathParams('medicine/{id}', { id: numId }), { method: 'DELETE' })
            console.log(`Deleted backend medicine ID ${numId} (${bCode || bName}) from SQL Server database.`)
          } catch (e) {
            console.warn(`Could not sync delete for ID ${numId}:`, e.message)
          }
        }
      }
    }
  } catch (e) {
    console.warn('syncDeletedMedicinesWithBackend notice:', e.message)
  }
}

const medicineBranchChecks = new Map()
const medicineBranchCache = new Map()
const rejectedMedicineBranches = new Set()
const BRANCH_CACHE_TTL_MS = 15000

function clearBranchListCache() {
  medicineBranchChecks.clear()
  medicineBranchCache.clear()
}

function fetchPharmacyBranchesShared(token, pharmacyId, options = {}) {
  const bypass = options?.force === true || options?.cache === 'no-store'
  const key = JSON.stringify([token || '', String(pharmacyId || '')])
  const now = Date.now()
  if (!bypass) {
    const cached = medicineBranchCache.get(key)
    if (cached && now - cached.timestamp < BRANCH_CACHE_TTL_MS) {
      return Promise.resolve(cached.response)
    }
    const existing = !options?.signal ? medicineBranchChecks.get(key) : null
    if (existing) {
      return existing.catch(() => fetchPharmacyBranchesShared(token, pharmacyId, { ...options, force: true }))
    }
  }

  const req = request('pharmacy/branches' + queryString(pharmacyId ? { pharmacyId } : {}), {
    authRole: 'pharmacyAdmin',
    headers: {
      ...(pharmacyId ? {
        'X-Pharmacy-Id': String(pharmacyId),
        'x-pharmacy-id': String(pharmacyId),
        PharmacyId: String(pharmacyId),
      } : {}),
    },
    ...options,
  }).then((response) => {
    medicineBranchCache.set(key, { response, timestamp: Date.now() })
    return response
  })

  if (!bypass) {
    medicineBranchChecks.set(key, req)
    req.finally(() => {
      if (medicineBranchChecks.get(key) === req) medicineBranchChecks.delete(key)
    }).catch(() => { })
  }
  return req
}

async function validateMedicineBranch(params = {}) {
  void ensureMedicineCatalogReference()
  const isPharmacist = params?.authRole === 'pharmacist' ||
    (typeof window !== 'undefined' && window.location.pathname.startsWith('/pharmacist')) ||
    readStoredToken('pharmacistToken') === authTokenFor('medicine')
  const context = pharmacyTenantContext(isPharmacist ? 'pharmacist' : '')
  const token = authTokenFor('medicine', isPharmacist ? 'pharmacist' : '')

  // Platform catalogue requests do not require a pharmacy branch.
  // Pharmacists already have their branch determined from their session/assignment and cannot access admin branch validation.
  if (!context.pharmacyId || token === readStoredToken('superAdminToken') || isPharmacist) {
    return params.branchId !== undefined && params.branchId !== null && params.branchId !== ''
      ? String(params.branchId)
      : (context.branchId || '')
  }

  const branches = await fetchPharmacyBranchesShared(token, context.pharmacyId, { tenantBranchId: '' })
    .then(extractBranchesArray)
    .catch(() => [])
  const activeBranches = branches.filter((branch) => {
    const pharmacyId = branch.pharmacyId ?? branch.PharmacyId
    return (pharmacyId == null || String(pharmacyId) === context.pharmacyId)
      && branch.isActive !== false && branch.IsActive !== false
      && branch.isDeleted !== true && branch.IsDeleted !== true
      && !/^(inactive|deleted)$/i.test(String(branch.status || branch.Status || ''))
  })
  const idOf = (branch) => String(branch.branchId ?? branch.BranchId ?? branch.id ?? branch.Id ?? '')
  const explicit = params.branchId !== undefined && params.branchId !== null && params.branchId !== ''
  const requested = String(explicit ? params.branchId : context.branchId)
  let selected = activeBranches.find((branch) => idOf(branch) === requested)
  if (!selected && !explicit) {
    selected = activeBranches.find((branch) => branch.isMainBranch === true || branch.IsMainBranch === true)
      || (activeBranches.length === 1 ? activeBranches[0] : null)
  }
  let branchId = selected && idOf(selected)
  if (!branchId || !/^\d+$/.test(branchId) || Number(branchId) <= 0) {
    branchId = params.branchId ? String(params.branchId) : (context.branchId || '')
  }
  const rejectionKey = JSON.stringify([token, context.pharmacyId, branchId])
  if (rejectedMedicineBranches.has(rejectionKey)) {
    throw new Error('The server rejected this pharmacy branch. Ask your administrator to correct the branch assignment, then reload the page.')
  }
  if (!explicit && branchId !== context.branchId) {
    for (const storage of [sessionStorage, localStorage]) storage.setItem('workingBranchId', branchId)
  }
  return branchId
}

export async function listMedicines(params = {}, options = {}) {
  const isPharmacistCaller = params.authRole === 'pharmacist' ||
    (typeof window !== 'undefined' && window.location.pathname.startsWith('/pharmacist'))
  const context = pharmacyTenantContext(isPharmacistCaller ? 'pharmacist' : '')
  const token = authTokenFor('medicine', isPharmacistCaller ? 'pharmacist' : '')
  const isSuperAdmin = token === readStoredToken('superAdminToken')

  // If this is an admin who has no assigned or created pharmacy yet, return empty list!
  const isPharmacist = Boolean(token && token === readStoredToken('pharmacistToken'))
  if (!context.pharmacyId && !params.pharmacyId && !isSuperAdmin && !isPharmacist) {
    return []
  }

  const query = new URLSearchParams()

  Object.entries(params).forEach(([key, value]) => {
    if (key === 'authRole') return
    if (value !== undefined && value !== null && value !== '') query.set(key, value)
  })

  const branchId = await validateMedicineBranch({ ...params, authRole: isPharmacistCaller ? 'pharmacist' : undefined })
  if (branchId) query.set('branchId', branchId)

  let backendList = []
  let backendResponded = false
  try {
    const response = await request(`medicine${query.toString() ? `?${query}` : ''}`, {
      cache: 'no-store',
      ...options,
      tenantBranchId: branchId,
      ...(isPharmacistCaller ? { authRole: 'pharmacist' } : {})
    })
    backendResponded = true
    const normalized = normalizeMedicineResponse(response)
    if (Array.isArray(normalized)) {
      backendList = normalized
    } else if (Array.isArray(normalized?.data)) {
      backendList = normalized.data
    } else if (Array.isArray(normalized?.data?.medicines)) {
      backendList = normalized.data.medicines
    } else if (Array.isArray(normalized?.data?.Medicines)) {
      backendList = normalized.data.Medicines
    } else if (Array.isArray(normalized?.data?.items)) {
      backendList = normalized.data.items
    } else if (Array.isArray(normalized?.data?.Items)) {
      backendList = normalized.data.Items
    } else if (Array.isArray(normalized?.data?.results)) {
      backendList = normalized.data.results
    } else if (Array.isArray(normalized?.Data)) {
      backendList = normalized.Data
    } else if (Array.isArray(normalized?.medicines)) {
      backendList = normalized.medicines
    } else if (Array.isArray(normalized?.Medicines)) {
      backendList = normalized.Medicines
    } else if (Array.isArray(normalized?.items)) {
      backendList = normalized.items
    } else if (Array.isArray(normalized?.Items)) {
      backendList = normalized.Items
    }
  } catch (error) {
    if (isAbortError(error)) {
      // Intentionally aborted/cancelled by caller or cleanup - NEVER treat as backend failure, NEVER fall back to local data
      throw error
    }
    if (error.status === 400 && /invalid pharmacy branch/i.test(error.message)) {
      const context = pharmacyTenantContext()
      rejectedMedicineBranches.add(JSON.stringify([authTokenFor('medicine'), context.pharmacyId, branchId]))
      throw new Error('The server rejected this pharmacy branch. Ask your administrator to correct the branch assignment, then reload the page.')
    }
    if ([400, 401, 403, 404].includes(error.status)) throw error
    if (options.throwOnError) throw error
    console.warn('Backend listMedicines failed, using local medicines:', error.message)
  }

  // When backend responds successfully (HTTP 200)
  if (backendResponded) {
    const cacheSnapshot = readMedicineCache()
    const normalizedBackend = backendList.map(b => {
      const norm = normalizeMedicineRecord(b, cacheSnapshot)
      if (!norm.branchId && branchId) {
        norm.branchId = String(branchId)
        norm.BranchId = String(branchId)
      }
      return norm
    })
    const localItems = readLocalMedicines()

    // If backend database is empty or has 0 medicines, NEVER wipe out user's locally uploaded medicines!
    if (normalizedBackend.length === 0) {
      return localItems
    }

    // Merge backend items with local items so local uploads are never lost
    const mergedMap = new Map()
    localItems.forEach(item => {
      const k = String(item?.id || item?._id || item?.medicineCode || item?.code || item?.name || '').trim().toLowerCase()
      if (k) mergedMap.set(k, item)
    })
    normalizedBackend.forEach(item => {
      const k = String(item?.id || item?._id || item?.medicineCode || item?.code || item?.name || '').trim().toLowerCase()
      if (k) mergedMap.set(k, { ...(mergedMap.get(k) || {}), ...item })
    })

    const combined = Array.from(mergedMap.values())
    writeLocalMedicines(combined)
    return combined
  }

  // Never serve stale localStorage medicines when backend is unavailable.
  throw new Error('Unable to retrieve medicines from the server.')
}

export async function createMedicine(payload) {
  const newId = payload?.id || payload?._id || payload?.medicineId || `med_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`
  const initialRecord = normalizeMedicineRecord({
    id: newId,
    _id: newId,
    medicineId: newId,
    createdAt: new Date().toISOString(),
    ...payload,
  })

  // Prepend to local medicines immediately
  const currentLocal = readLocalMedicines()
  const pName = (payload.name || payload.medicineName || '').toLowerCase().trim()
  const pCode = (payload.code || payload.medicineCode || '').toLowerCase().trim()
  const pBranch = String(payload.branchId || payload.BranchId || '').trim()

  const filtered = currentLocal.filter((m) => {
    const mId = String(m?.id || m?._id || m?.medicineId || '')
    const mName = (m.name || m.medicineName || '').toLowerCase().trim()
    const mCode = (m.code || m.medicineCode || '').toLowerCase().trim()
    const mBranch = String(m?.branchId || m?.BranchId || '').trim()
    if (mId === String(newId)) return false
    if (pBranch && mBranch && pBranch !== mBranch) return true
    if (pCode && mCode && pCode === mCode) return false
    if (pName && mName && pName === mName) return false
    return true
  })
  writeLocalMedicines([initialRecord, ...filtered])
  saveMedicineToCache(payload, initialRecord)

  // Use clean DTO matching CreateMedicineDto in Swagger
  const cleanDto = cleanMedicineDto(payload)

  try {
    const response = await request('medicine', {
      method: 'POST',
      body: JSON.stringify(cleanDto),
    })
    const backendData = response?.data || response?.medicine || response
    if (backendData && typeof backendData === 'object') {
      const backendId = backendData.id ?? backendData.Id ?? backendData._id ?? backendData.medicineId ?? backendData.MedicineId
      if (backendId) {
        initialRecord.id = backendId
        initialRecord.Id = backendId
        initialRecord._id = backendId
        initialRecord.medicineId = backendId
        initialRecord.backendId = backendId
      }
      const updatedLocal = readLocalMedicines().map((m) => {
        const mId = String(m?.id || m?._id || m?.medicineId || '')
        return mId === String(newId) ? { ...m, ...backendData, id: backendId || newId, backendId } : m
      })
      writeLocalMedicines(updatedLocal)
    }
    saveMedicineToCache(payload, response)
    return response || { success: true, message: 'Medicine created successfully in database.', data: initialRecord }
  } catch (error) {
    console.warn('Backend createMedicine failed:', error.message)
    throw error
  }
}

export async function getMedicine(id) {
  const response = await request(replacePathParams('medicine/{id}', { id }))
  if (response?.data && typeof response.data === 'object' && !Array.isArray(response.data)) {
    return { ...response, data: normalizeMedicineRecord(response.data) }
  }
  return normalizeMedicineRecord(response)
}

export function clearMedicineBatchCache(itemOrPayload = {}) {
  const keys = medicineCacheKeys(itemOrPayload)
  if (!keys.length) return
  const cache = readMedicineCache()
  let changed = false
  keys.forEach((key) => {
    if (!cache[key]) return
    const nextEntry = { ...cache[key] }
    delete nextEntry.expiryDate
    delete nextEntry.ExpiryDate
    delete nextEntry.manufactureDate
    delete nextEntry.ManufactureDate
    delete nextEntry.batchNumber
    delete nextEntry.BatchNumber
    cache[key] = nextEntry
    changed = true
  })
  if (changed) writeMedicineCache(cache)
}

export async function updateMedicine(id, payload) {
  // Use clean DTO matching UpdateMedicineDto (catalogue fields only; batch/expiry updated via PUT /api/inventory/batches/{batchId})
  const cleanDto = cleanMedicineDto(payload)

  try {
    const response = await request(replacePathParams('medicine/{id}', { id }), {
      method: 'PUT',
      body: JSON.stringify(cleanDto),
    })

    const strId = String(id)
    const catalogueOnly = {
      ...cleanDto,
      id,
      ...(payload?.status ? { status: payload.status } : {}),
    }
    const currentLocal = readLocalMedicines()
    const updatedLocal = currentLocal.map((m) => {
      const mId = String(m?.id || m?._id || m?.medicineId || '')
      return mId === strId ? normalizeMedicineRecord({ ...m, ...catalogueOnly }) : m
    })
    writeLocalMedicines(updatedLocal)
    saveMedicineToCache({ ...catalogueOnly, id })
    return response || { success: true, message: 'Medicine updated successfully in database.' }
  } catch (error) {
    console.warn('Backend updateMedicine failed:', error.message)
    throw error
  }
}

export async function deleteMedicine(id, medicineRecord = null) {
  const strId = String(id || '').trim()
  let targetNumericId = null

  // 1. Check medicineRecord first for numeric database ID
  if (medicineRecord) {
    const recCandidates = [
      medicineRecord.backendId,
      medicineRecord.BackendId,
      medicineRecord.id,
      medicineRecord.Id,
      medicineRecord.medicineId,
      medicineRecord.MedicineId,
      medicineRecord.dbId,
      medicineRecord.DbId
    ]
    for (const c of recCandidates) {
      if (c !== undefined && c !== null && c !== '') {
        const s = String(c).trim()
        const n = parseInt(s, 10)
        if (!isNaN(n) && String(n) === s && n > 0) {
          targetNumericId = n
          break
        }
      }
    }
  }

  // 2. Check if the provided id is already an integer
  if (!targetNumericId) {
    const parsedNum = parseInt(strId, 10)
    if (!isNaN(parsedNum) && String(parsedNum) === strId && parsedNum > 0) {
      targetNumericId = parsedNum
    }
  }

  // 3. Check local medicines list for matching record
  const currentLocal = readLocalMedicines()
  const searchCode = String(medicineRecord?.medicineCode || medicineRecord?.MedicineCode || medicineRecord?.code || medicineRecord?.Code || strId).trim().toLowerCase()
  const searchName = String(medicineRecord?.name || medicineRecord?.Name || medicineRecord?.medicineName || medicineRecord?.MedicineName || '').trim().toLowerCase()

  const matchedLocal = currentLocal.find((m) => {
    const mId = String(m?.id || m?.Id || m?._id || m?.medicineId || m?.MedicineId || '').trim()
    const mCode = String(m?.code || m?.Code || m?.medicineCode || m?.MedicineCode || '').trim().toLowerCase()
    const mName = String(m?.name || m?.Name || m?.medicineName || m?.MedicineName || '').trim().toLowerCase()

    return mId === strId || (searchCode && mCode === searchCode) || (searchName && mName === searchName)
  })

  if (!targetNumericId && matchedLocal) {
    const localCandidates = [
      matchedLocal.backendId,
      matchedLocal.BackendId,
      matchedLocal.id,
      matchedLocal.Id,
      matchedLocal.medicineId,
      matchedLocal.MedicineId,
      matchedLocal.dbId,
      matchedLocal.DbId
    ]
    for (const c of localCandidates) {
      if (c !== undefined && c !== null && c !== '') {
        const s = String(c).trim()
        const n = parseInt(s, 10)
        if (!isNaN(n) && String(n) === s && n > 0) {
          targetNumericId = n
          break
        }
      }
    }
  }

  // 4. Query backend database directly if numeric ID still unknown
  if (!targetNumericId) {
    try {
      const resp = await request('medicine')
      const bList = Array.isArray(resp) ? resp : (resp?.data || resp?.Data || resp?.medicines || resp?.Medicines || resp?.items || resp?.Items || [])

      const found = bList.find((bm) => {
        const bId = String(bm?.id ?? bm?.Id ?? bm?.medicineId ?? bm?.MedicineId ?? '')
        const bCode = String(bm?.medicineCode || bm?.MedicineCode || bm?.code || bm?.Code || '').trim().toLowerCase()
        const bName = String(bm?.name || bm?.Name || bm?.medicineName || bm?.MedicineName || '').trim().toLowerCase()
        if (searchCode && bCode === searchCode) return true
        if (searchName && bName === searchName) return true
        if (bId && bId === strId) return true
        return false
      })

      if (found) {
        const fId = found.id ?? found.Id ?? found.medicineId ?? found.MedicineId
        const n = parseInt(fId, 10)
        if (!isNaN(n) && n > 0) targetNumericId = n
      }
    } catch (e) {
      console.warn('Could not query backend medicine list for id lookup:', e.message)
    }
  }

  // 5. Update local tracking & delete from local list
  const currentDeleted = readDeletedMedicineIds()
  const toDeleteKeys = [strId]
  if (targetNumericId) toDeleteKeys.push(String(targetNumericId))
  if (searchCode) toDeleteKeys.push(searchCode)
  if (matchedLocal?.medicineCode) toDeleteKeys.push(String(matchedLocal.medicineCode).toLowerCase())
  if (matchedLocal?.code) toDeleteKeys.push(String(matchedLocal.code).toLowerCase())

  const updatedDeleted = Array.from(new Set([...currentDeleted, ...toDeleteKeys]))
  saveDeletedMedicineIds(updatedDeleted)

  const updatedLocal = currentLocal.filter((m) => {
    const mId = String(m?.id || m?.Id || m?._id || m?.medicineId || m?.MedicineId || '').trim()
    const mCode = String(m?.code || m?.Code || m?.medicineCode || m?.MedicineCode || '').trim().toLowerCase()
    if (toDeleteKeys.includes(mId)) return false
    if (mCode && toDeleteKeys.includes(mCode)) return false
    return true
  })
  writeLocalMedicines(updatedLocal)

  // 6. Delete in the backend database
  if (targetNumericId) {
    try {
      const res = await request(replacePathParams('medicine/{id}', { id: targetNumericId }), {
        method: 'DELETE',
      })
      return res || { success: true, message: 'Medicine deleted successfully from database.' }
    } catch (error) {
      console.warn(`Backend DELETE /api/medicine/${targetNumericId} failed:`, error.message)
      throw error
    }
  }

  return { success: true, message: 'Medicine deleted successfully.' }
}

export async function listAvailableMedicines(params = {}) {
  const query = new URLSearchParams()

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') query.set(key, value)
  })

  const response = await request(`medicine/available${query.toString() ? `?${query}` : ''}`)
  return normalizeMedicineResponse(response)
}

export function listMedicineCategories() {
  return request('medicine/categories')
}

export function listMedicineDosageForms() {
  return request('medicine/dosage-forms')
}

export async function searchMedicines(params = {}) {
  const queryStr = String(params.search || params.q || '').trim().toLowerCase()
  const all = await listMedicines(params)
  if (!queryStr) return all
  return all.filter((m) => {
    const name = String(m?.name || m?.medicineName || '').toLowerCase()
    const generic = String(m?.genericName || '').toLowerCase()
    const code = String(m?.code || m?.medicineCode || '').toLowerCase()
    return name.includes(queryStr) || generic.includes(queryStr) || code.includes(queryStr)
  })
}

export function listMedicineStrengths(options = {}) {
  return request('medicine/strengths', options)
}


export async function uploadMedicineImport(file, options = {}) {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('File', file)
  const tenant = pharmacyTenantContext()
  const pharmacyId = options.pharmacyId || options.PharmacyId || tenant.pharmacyId
  const branchId = options.branchId || options.BranchId || tenant.branchId
  if (pharmacyId) {
    formData.append('pharmacyId', String(pharmacyId))
    formData.append('PharmacyId', String(pharmacyId))
  }
  if (branchId) {
    formData.append('branchId', String(branchId))
    formData.append('BranchId', String(branchId))
  }
  Object.entries(options).forEach(([key, value]) => {
    if (value !== undefined && value !== null && key !== 'file' && key !== 'File' && key !== 'pharmacyId' && key !== 'branchId') {
      formData.append(key, String(value))
    }
  })
  return request('medicine-import/upload', {
    authRole: 'pharmacyAdmin',
    method: 'POST',
    body: formData,
    headers: {
      ...(pharmacyId ? {
        'X-Pharmacy-Id': String(pharmacyId),
        'x-pharmacy-id': String(pharmacyId),
        PharmacyId: String(pharmacyId),
      } : {}),
      ...(branchId ? {
        'X-Branch-Id': String(branchId),
        'x-branch-id': String(branchId),
        BranchId: String(branchId),
      } : {}),
    },
  })
}

export const getMedicineImportHistory = (params = {}) =>
  request(`medicine-import/history${queryString(params)}`, { authRole: 'pharmacyAdmin' }).catch(() => [])

export function validateMedicineImport(file, options = {}) {
  const formData = new FormData()
  formData.append('File', file)
  const { pharmacyId, branchId, hospitalId, cmsBranchId } = pharmacyTenantContext()
  if (pharmacyId) {
    formData.append('pharmacyId', String(pharmacyId))
    formData.append('PharmacyId', String(pharmacyId))
  }
  if (branchId) {
    formData.append('branchId', String(branchId))
    formData.append('BranchId', String(branchId))
  }
  if (hospitalId) {
    formData.append('hospitalId', String(hospitalId))
    formData.append('HospitalId', String(hospitalId))
  }
  if (cmsBranchId) {
    formData.append('cmsBranchId', String(cmsBranchId))
    formData.append('CmsBranchId', String(cmsBranchId))
  }
  Object.entries(options).forEach(([key, value]) => {
    if (value !== undefined && value !== null) formData.append(key, String(value))
  })
  return request('medicine-import/validate', {
    authRole: 'pharmacyAdmin',
    method: 'POST',
    body: formData,
  })
}

export function commitMedicineImport(importId, payload = {}) {
  const importPayload = {
    skipInvalidRows: true,
    SkipInvalidRows: true,
    importInvalidRows: false,
    ImportInvalidRows: false,
    ...payload,
  }
  return request(replacePathParams('medicine-import/{importId}/commit', { importId }), {
    authRole: 'pharmacyAdmin',
    method: 'POST',
    body: JSON.stringify(apiPayload(importPayload)),
  })
}

export function getMedicineImportErrors(importId) {
  return request(replacePathParams('medicine-import/{importId}/errors', { importId }), { authRole: 'pharmacyAdmin' })
}

export function getMedicineImportStatus(importId) {
  return request(replacePathParams('medicine-import/{importId}/status', { importId }), { authRole: 'pharmacyAdmin' })
}

export function downloadMedicineImportTemplate(format = 'xlsx') {
  const query = format ? '?format=' + encodeURIComponent(format) : ''
  return fetch(apiUrl('medicine-import/template' + query), {
    cache: 'no-store',
    headers: {
      'ngrok-skip-browser-warning': 'true',
      ...(sessionStorage.getItem('pharmacyAdminToken') || localStorage.getItem('pharmacyAdminToken')
        ? { Authorization: `Bearer ${sessionStorage.getItem('pharmacyAdminToken') || localStorage.getItem('pharmacyAdminToken')}` }
        : {}),
      ...pharmacyTenantHeaders('medicine-import/template', 'pharmacyAdmin'),
    },
  })
}

export function getInventory(params = {}, options = {}) {
  const query = new URLSearchParams()
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') query.set(key, value)
  })
  return request(`inventory${query.toString() ? `?${query}` : ''}`, options)
}

export function addInventoryStock(payload) {
  if (payload?.medicineId && payload?.quantity) {
    addMedicineStock(payload.medicineId, Number(payload.quantity), {
      purchasePrice: payload.costPrice ? Number(payload.costPrice) : undefined,
      costPrice: payload.costPrice ? Number(payload.costPrice) : undefined,
      sellingPrice: payload.sellingPrice ? Number(payload.sellingPrice) : undefined,
      price: payload.sellingPrice ? Number(payload.sellingPrice) : undefined,
      expiryDate: payload.expiryDate || undefined,
    })
  }
  return request('inventory/add-stock', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function getPharmacyMedicineStock(medicineId, branchId = null, options = {}) {
  const query = new URLSearchParams()
  if (branchId) query.set('branchId', branchId)
  return request(`pharmacy/inventory/${encodeURIComponent(medicineId)}/stock${query.toString() ? `?${query}` : ''}`, {
    cache: 'no-store',
    ...options,
  })
}

export function quickAddPharmacyStock(payload, options = {}) {
  return request('pharmacy/inventory/add-stock', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
    ...options,
  })
}

export function getLowStockInventory(options = {}) {
  return request('inventory/low-stock', options)
}

export function getNearExpiryInventory(options = {}) {
  return request('inventory/near-expiry', options)
}

export function getOutOfStockInventory(options = {}) {
  return request('inventory/out-of-stock', options)
}

export function getMedicineStock(medicineId) {
  return request(replacePathParams('inventory/{medicineId}', { medicineId }))
}

export function getMedicineBatches(medicineId, options = {}) {
  return request(replacePathParams('inventory/{medicineId}/batches', { medicineId }), { cache: 'no-store', ...options })
}

export function updateInventoryLevels(medicineId, payload) {
  return request(replacePathParams('inventory/{medicineId}/levels', { medicineId }), {
    method: 'PUT',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function adjustInventory(payload) {
  return request('inventory/adjust', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function adjustInventoryWithReason(payload) {
  if (payload?.medicineId && payload?.quantity) {
    if (payload.type === 'decrease') {
      deductMedicineStock(payload.medicineId, Number(payload.quantity), payload.reason || 'adjustment')
    } else {
      addMedicineStock(payload.medicineId, Number(payload.quantity))
    }
  }
  return request('inventory/adjustments', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function getInventoryBatch(batchId, options = {}) {
  return request(replacePathParams('inventory/batches/{batchId}', { batchId }), { cache: 'no-store', ...options })
}

export function updateInventoryBatch(batchId, payload = {}, options = {}) {
  const dto = {
    purchasePrice: Number(payload.purchasePrice ?? payload.PurchasePrice ?? 0) || 0,
    sellingPrice: Number(payload.sellingPrice ?? payload.SellingPrice ?? 0) || 0,
    gst: Number(payload.gst ?? payload.GST ?? 0) || 0,
    expiryDate: payload.expiryDate ?? payload.ExpiryDate,
    ...(payload.manufactureDate || payload.ManufactureDate
      ? { manufactureDate: payload.manufactureDate || payload.ManufactureDate }
      : {}),
    ...(payload.purchaseDate || payload.PurchaseDate
      ? { purchaseDate: payload.purchaseDate || payload.PurchaseDate }
      : {}),
    ...(payload.supplierId !== undefined && payload.supplierId !== null && payload.supplierId !== ''
      ? { supplierId: Number(payload.supplierId) }
      : payload.SupplierId !== undefined && payload.SupplierId !== null && payload.SupplierId !== ''
        ? { supplierId: Number(payload.SupplierId) }
        : {}),
    ...(payload.notes !== undefined || payload.Notes !== undefined
      ? { notes: String(payload.notes ?? payload.Notes ?? '') }
      : {}),
  }
  return request(replacePathParams('inventory/batches/{batchId}', { batchId }), {
    ...options,
    method: 'PUT',
    body: JSON.stringify(apiPayload(dto)),
  })
}

export function disposeInventoryBatch(batchId, payload) {
  return request(replacePathParams('inventory/batches/{batchId}/dispose', { batchId }), {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function quarantineInventoryBatch(batchId, payload) {
  return request(replacePathParams('inventory/batches/{batchId}/quarantine', { batchId }), {
    method: 'PATCH',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function getExpiredInventory(options = {}) {
  return request('inventory/expired', { cache: 'no-store', authRole: 'pharmacist', ...options })
}

export function getNearExpiryInventoryDetails(params = {}, options = {}) {
  const query = typeof params === 'object' ? params : { days: params }
  return request(`inventory/near-expiry-details${queryString(query)}`, { cache: 'no-store', authRole: 'pharmacist', ...options })
}

export function getInventorySummary() {
  return request('inventory/summary')
}

export function getInventoryTransactions(params = {}) {
  const query = new URLSearchParams()
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') query.set(key, value)
  })
  return request(`inventory/transactions${query.toString() ? `?${query}` : ''}`)
}

export function getInventoryValuation() {
  return request('inventory/valuation')
}

const queryString = (params = {}) => {
  const query = new URLSearchParams()
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') query.set(key, value)
  })
  return query.toString() ? `?${query}` : ''
}

export const getAddressByPincode = async (pincode) => {
  try {
    return await request(replacePathParams('address/pincode/{pincode}', { pincode }), { authRole: 'pharmacyAdmin' })
  } catch (err) {
    // Fallback: try the India Post public API if backend returns error
    try {
      const res = await fetch(`https://api.postalpincode.in/pincode/${pincode}`)
      const json = await res.json()
      if (json?.[0]?.Status === 'Success') {
        const po = json[0].PostOffice?.[0] || {}
        return {
          data: {
            address: {
              area: po.Name || '',
              district: po.District || '',
              state: po.State || '',
              country: po.Country || 'India',
              city: po.Block || po.Division || po.District || '',
            }
          }
        }
      }
    } catch {
      // ignore fallback failure
    }
    throw err
  }
}
export const listSuppliers = (params = {}) => {
  const ctx = pharmacyTenantContext()
  const query = {
    ...(ctx.branchId ? { branchId: ctx.branchId } : {}),
    ...(ctx.pharmacyId ? { pharmacyId: ctx.pharmacyId } : {}),
    ...params,
  }
  return request(`suppliers${queryString(query)}`)
}
export const createSupplier = (payload) => {
  const ctx = pharmacyTenantContext()
  const supplierName = String(payload.supplierName || payload.SupplierName || payload.name || payload.Name || '').trim()
  const rawEmail = String(payload.emailAddress || payload.EmailAddress || payload.email || payload.Email || '').trim()
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  const email = (rawEmail && emailRegex.test(rawEmail))
    ? rawEmail
    : `${supplierName.toLowerCase().replace(/[^a-z0-9]/g, '') || 'supplier'}@pharmacy.com`
  const phone = String(payload.phone || payload.Phone || payload.phoneNumber || payload.PhoneNumber || payload.contactNumber || '').trim()
  const contactPerson = String(payload.contactPerson || payload.ContactPerson || supplierName).trim()

  const enriched = {
    ...(ctx.pharmacyId ? { pharmacyId: ctx.pharmacyId, PharmacyId: ctx.pharmacyId } : {}),
    ...(ctx.branchId ? { branchId: ctx.branchId, BranchId: ctx.branchId } : {}),
    ...payload,
    name: supplierName,
    Name: supplierName,
    supplierName: supplierName,
    SupplierName: supplierName,
    email: email,
    Email: email,
    emailAddress: email,
    EmailAddress: email,
    phone: phone,
    Phone: phone,
    phoneNumber: phone,
    PhoneNumber: phone,
    contactPerson: contactPerson,
    ContactPerson: contactPerson,
    status: payload.status || 'Active',
    Status: payload.status || 'Active'
  }
  return request('suppliers', { method: 'POST', body: JSON.stringify(apiPayload(enriched)) })
}
export const getSupplier = (id) => request(replacePathParams('suppliers/{id}', { id }))
export const updateSupplier = (id, payload) => {
  const ctx = pharmacyTenantContext()
  const supplierName = String(payload.supplierName || payload.SupplierName || payload.name || payload.Name || '').trim()
  const rawEmail = String(payload.emailAddress || payload.EmailAddress || payload.email || payload.Email || '').trim()
  const phone = String(payload.phone || payload.Phone || payload.phoneNumber || payload.PhoneNumber || payload.contactNumber || '').trim()
  const contactPerson = String(payload.contactPerson || payload.ContactPerson || supplierName).trim()

  const enriched = {
    ...(ctx.pharmacyId ? { pharmacyId: ctx.pharmacyId, PharmacyId: ctx.pharmacyId } : {}),
    ...(ctx.branchId ? { branchId: ctx.branchId, BranchId: ctx.branchId } : {}),
    ...payload,
    ...(supplierName ? { name: supplierName, Name: supplierName, supplierName, SupplierName: supplierName } : {}),
    ...(rawEmail ? { email: rawEmail, Email: rawEmail, emailAddress: rawEmail, EmailAddress: rawEmail } : {}),
    ...(phone ? { phone, Phone: phone, phoneNumber: phone, PhoneNumber: phone } : {}),
    ...(contactPerson ? { contactPerson, ContactPerson: contactPerson } : {})
  }
  return request(replacePathParams('suppliers/{id}', { id }), { method: 'PUT', body: JSON.stringify(apiPayload(enriched)) })
}
export const deleteSupplier = (id) => request(replacePathParams('suppliers/{id}', { id }), { method: 'DELETE' })
export const getSupplierPurchaseHistory = (id) => request(replacePathParams('suppliers/{id}/purchase-history', { id }))
export const changeSupplierStatus = (id, payload) => request(replacePathParams('suppliers/{id}/status', { id }), { method: 'PATCH', body: JSON.stringify(apiPayload(payload)) })

export const LOCAL_PURCHASE_ORDERS_KEY = 'pms_purchase_orders'

export function readLocalPurchaseOrders() {
  return []
}

export function writeLocalPurchaseOrders() { }

export function normalizePurchaseOrder(po) {
  if (!po || typeof po !== 'object') return po
  const qty = Number(po.orderQuantity ?? po.quantity ?? po.qty ?? 1) || 1
  const price = Number(po.unitPrice ?? po.price ?? po.purchasePrice ?? 0) || 0
  const total = Number(po.totalAmount ?? po.total ?? po.amount ?? (qty * price)) || (qty * price)
  const poNum = po.poNumber || po.PoNumber || po.poNo || po.orderNumber || (po.id ? `PO-${po.id}` : `PO-${Math.floor(1000 + Math.random() * 9000)}`)
  const sName = po.supplierName || po.SupplierName || po.supplier?.name || po.supplier || ''
  const mName = po.medicineName || po.MedicineName || po.medicine?.name || po.medicine || ''
  const batch = po.batchNumber || po.BatchNumber || po.batchNo || ''
  const orderDt = po.orderDate || po.OrderDate || po.createdAt || po.CreatedAt || new Date().toISOString().split('T')[0]
  const expDt = po.expectedDate || po.ExpectedDate || po.expectedDeliveryDate || ''
  const pStatus = po.paymentStatus || po.PaymentStatus || 'Unpaid'
  const oStatus = po.orderStatus || po.OrderStatus || po.status || po.Status || 'Pending'

  return {
    ...po,
    id: po.id ?? po.Id ?? po.purchaseOrderId ?? poNum,
    _id: po.id ?? po.Id ?? po.purchaseOrderId ?? poNum,
    poNumber: poNum,
    supplierName: sName,
    medicineName: mName,
    batchNo: batch,
    batchNumber: batch,
    quantity: qty,
    orderQuantity: qty,
    unitPrice: price,
    totalAmount: total,
    amount: total,
    orderDate: orderDt,
    createdAt: orderDt,
    expectedDate: expDt,
    expectedDeliveryDate: expDt,
    paymentStatus: pStatus,
    status: oStatus,
    orderStatus: oStatus,
  }
}

export async function listPurchaseOrders(params = {}, options = {}) {
  let backendList = []
  try {
    const res = await request(`purchase-orders${queryString(params)}`, options)
    const rawList = Array.isArray(res) ? res : (res?.data || res?.items || res?.orders || res?.results || [])
    if (Array.isArray(rawList)) {
      backendList = rawList.map(normalizePurchaseOrder)
    }
  } catch (e) {
    console.warn('Backend listPurchaseOrders notice:', e.message)
  }

  const localList = readLocalPurchaseOrders().map(normalizePurchaseOrder)
  const map = new Map()

  // Primary: backend database records
  backendList.forEach((po) => {
    const k = String(po.id || po.poNumber || `${po.supplierName}_${po.medicineName}`).trim().toLowerCase()
    if (k) map.set(k, po)
  })

  // Merge local cache orders
  localList.forEach((po) => {
    const k = String(po.id || po.poNumber || `${po.supplierName}_${po.medicineName}`).trim().toLowerCase()
    if (k && !map.has(k)) {
      map.set(k, po)
    }
  })

  const merged = Array.from(map.values())
  if (backendList.length > 0) {
    writeLocalPurchaseOrders(merged)
  }
  return merged
}

export async function createPurchaseOrder(payload) {
  const qty = parseInt(payload.orderQuantity || payload.quantity || 1, 10)
  const price = parseFloat(payload.unitPrice || payload.price || 0)

  let expDate = payload.expectedDate || payload.orderDate
  if (expDate) {
    try {
      const d = new Date(expDate)
      expDate = !isNaN(d.getTime()) ? d.toISOString() : new Date().toISOString()
    } catch {
      expDate = new Date().toISOString()
    }
  } else {
    expDate = new Date().toISOString()
  }

  // Exact DTO matching CreatePurchaseOrderDto in Swagger (no extra properties!)
  const cleanDto = {
    supplierName: String(payload.supplierName || payload.SupplierName || '').trim(),
    supplierContactPhone: String(payload.supplierContactPhone || payload.supplierContact || payload.phone || '').trim(),
    medicineName: String(payload.medicineName || payload.name || '').trim(),
    batchNumber: String(payload.batchNumber || payload.batchNo || '').trim(),
    orderQuantity: isNaN(qty) ? 1 : qty,
    unitPrice: isNaN(price) ? 0 : price,
    expectedDate: expDate,
    paymentStatus: String(payload.paymentStatus || 'Unpaid'),
    orderStatus: String(payload.orderStatus || payload.status || 'Pending'),
  }

  // 1. Post directly to backend database
  let backendResponse = null
  try {
    backendResponse = await request('purchase-orders', {
      method: 'POST',
      body: JSON.stringify(cleanDto),
    })
  } catch (e) {
    console.warn('Backend POST /api/purchase-orders notice:', e.message)
    // If backend rejects due to strict validation, throw so user knows
    throw e
  }

  const backendData = backendResponse?.data || backendResponse?.order || backendResponse || {}
  const normalizedOrder = normalizePurchaseOrder({
    ...payload,
    ...cleanDto,
    ...backendData,
    id: backendData.id || backendData.purchaseOrderId || `po_${Date.now()}`,
    poNumber: backendData.poNumber || backendData.orderNumber || payload.poNumber || `PO-${Math.floor(1000 + Math.random() * 9000)}`,
    orderDate: payload.orderDate || new Date().toISOString().split('T')[0],
    createdAt: new Date().toISOString(),
  })

  // 2. Persist to local cache for instant UI availability
  const current = readLocalPurchaseOrders()
  writeLocalPurchaseOrders([normalizedOrder, ...current])

  try {
    window.dispatchEvent(new CustomEvent('pms:purchase-orders-updated', { detail: normalizedOrder }))
    window.dispatchEvent(new CustomEvent('pms:stock-updated', { detail: normalizedOrder }))
  } catch { }

  return backendResponse || { success: true, message: 'Purchase order created successfully in database.', data: normalizedOrder }
}

export const getPurchaseOrder = (id) => request(replacePathParams('purchase-orders/{id}', { id }))
export const updatePurchaseOrder = (id, payload = {}) => {
  const clean = {
    supplierName: String(payload.supplierName || payload.SupplierName || '').trim(),
    supplierContactPhone: String(payload.supplierContactPhone || payload.supplierContact || payload.phone || '').trim(),
    medicineName: String(payload.medicineName || payload.name || '').trim(),
    batchNumber: String(payload.batchNumber || payload.batchNo || '').trim(),
    orderQuantity: Number(payload.orderQuantity ?? payload.quantity ?? 1),
    unitPrice: Number(payload.unitPrice ?? payload.price ?? 0),
    expectedDate: payload.expectedDate ? new Date(payload.expectedDate).toISOString() : new Date().toISOString(),
    notes: String(payload.notes || payload.note || '')
  }
  return request(replacePathParams('purchase-orders/{id}', { id }), { method: 'PUT', body: JSON.stringify(clean) })
}
export const receivePurchaseOrder = (id, payload = {}) => {
  const clean = {
    supplierInvoiceNumber: String(payload.supplierInvoiceNumber || payload.invoiceNumber || '').trim(),
    items: Array.isArray(payload.items) ? payload.items.map((item) => ({
      purchaseOrderItemId: Number(item.purchaseOrderItemId || item.id || 0),
      batchNumber: String(item.batchNumber || item.batchNo || '').trim(),
      manufactureDate: item.manufactureDate ? new Date(item.manufactureDate).toISOString() : new Date().toISOString(),
      expiryDate: item.expiryDate ? new Date(item.expiryDate).toISOString() : new Date().toISOString(),
      quantity: Number(item.quantity || 1),
      purchasePrice: Number(item.purchasePrice || item.price || 0),
      sellingPrice: Number(item.sellingPrice || 0),
      gst: Number(item.gst || 0),
      minimumStock: Number(item.minimumStock || 0),
      maximumStock: Number(item.maximumStock || 0),
      reorderLevel: Number(item.reorderLevel || 0),
      storageLocation: String(item.storageLocation || '').trim()
    })) : []
  }
  return request(replacePathParams('purchase-orders/{id}/receive', { id }), { method: 'POST', body: JSON.stringify(clean) })
}
export const changePurchaseOrderStatus = (id, payload) => request(replacePathParams('purchase-orders/{id}/status', { id }), { method: 'PATCH', body: JSON.stringify({ status: typeof payload === 'string' ? payload : (payload?.status || 'Pending') }) })
export const listPendingPurchaseOrders = () => request('purchase-orders/pending')

export const upsertIntegrationAppointment = (externalAppointmentId, payload) => request(replacePathParams('integration/appointments/{externalAppointmentId}', { externalAppointmentId }), { method: 'PUT', body: JSON.stringify(apiPayload(payload)) })
export const getIntegrationAppointment = (externalAppointmentId) => request(replacePathParams('integration/appointments/{externalAppointmentId}', { externalAppointmentId }))
export const cancelIntegrationAppointment = (externalAppointmentId, payload = {}) => request(replacePathParams('integration/appointments/{externalAppointmentId}', { externalAppointmentId }), { method: 'DELETE', body: JSON.stringify(apiPayload(payload)) })
export const upsertIntegrationDoctor = (externalDoctorId, payload) => request(replacePathParams('integration/doctors/{externalDoctorId}', { externalDoctorId }), { method: 'PUT', body: JSON.stringify(apiPayload(payload)) })
export const getIntegrationDoctor = (externalDoctorId) => request(replacePathParams('integration/doctors/{externalDoctorId}', { externalDoctorId }))
export const deleteIntegrationDoctor = (externalDoctorId) => request(replacePathParams('integration/doctors/{externalDoctorId}', { externalDoctorId }), { method: 'DELETE' })
export const getIntegrationMedicines = (params = {}) => request(`integration/medicines${queryString(params)}`)
export const upsertIntegrationPatient = (externalPatientId, payload) => request(replacePathParams('integration/patients/{externalPatientId}', { externalPatientId }), { method: 'PUT', body: JSON.stringify(apiPayload(payload)) })
export const getIntegrationPatient = (externalPatientId) => request(replacePathParams('integration/patients/{externalPatientId}', { externalPatientId }))
export const deleteIntegrationPatient = (externalPatientId) => request(replacePathParams('integration/patients/{externalPatientId}', { externalPatientId }), { method: 'DELETE' })
export const createIntegrationPrescription = (payload) => request('integration/prescriptions', { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const getIntegrationPrescription = (sourceSystem, externalPrescriptionId) => request(replacePathParams('integration/prescriptions/{sourceSystem}/{externalPrescriptionId}', { sourceSystem, externalPrescriptionId }))
export const updateIntegrationPrescription = (sourceSystem, externalPrescriptionId, payload) => request(replacePathParams('integration/prescriptions/{sourceSystem}/{externalPrescriptionId}', { sourceSystem, externalPrescriptionId }), { method: 'PUT', body: JSON.stringify(apiPayload(payload)) })
export const cancelIntegrationPrescription = (sourceSystem, externalPrescriptionId, payload = {}) => request(replacePathParams('integration/prescriptions/{sourceSystem}/{externalPrescriptionId}', { sourceSystem, externalPrescriptionId }), { method: 'DELETE', body: JSON.stringify(apiPayload(payload)) })
export const getIntegrationPrescriptionStatus = (sourceSystem, externalPrescriptionId) => request(replacePathParams('integration/prescriptions/{sourceSystem}/{externalPrescriptionId}/status', { sourceSystem, externalPrescriptionId }))

export const createDoctorPrescription = (payload) => request('doctor/prescriptions', { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const getDoctorPrescription = (id) => request(replacePathParams('doctor/prescriptions/{id}', { id }))
export const updateDoctorPrescription = (id, payload) => request(replacePathParams('doctor/prescriptions/{id}', { id }), { method: 'PUT', body: JSON.stringify(apiPayload(payload)) })
export const cancelDoctorPrescription = (id, payload = {}) => request(replacePathParams('doctor/prescriptions/{id}/cancel', { id }), { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const completeDoctorPrescription = (id, payload = {}) => request(replacePathParams('doctor/prescriptions/{id}/complete', { id }), { method: 'POST', body: JSON.stringify(apiPayload(payload)) })

export const dispensePrescription = (payload = {}, options = {}) => {
  const prescriptionId = Number(payload.prescriptionId ?? payload.PrescriptionId ?? payload.id ?? 0)

  let rawMedicines = []
  if (Array.isArray(payload.medicines)) {
    rawMedicines = payload.medicines
  } else if (Array.isArray(payload.Medicines)) {
    rawMedicines = payload.Medicines
  } else if (Array.isArray(payload.items)) {
    rawMedicines = payload.items
  } else if (payload.prescriptionItemId || payload.PrescriptionItemId || payload.medicineId || payload.id) {
    rawMedicines = [payload]
  }

  const medicines = rawMedicines.map((m, idx) => ({
    prescriptionItemId: Number(m.prescriptionItemId ?? m.PrescriptionItemId ?? m.id ?? idx + 1),
    quantity: Number(m.quantity ?? m.Quantity ?? m.qty ?? 1)
  }))

  const cleanPayload = {
    prescriptionId,
    medicines: medicines.length > 0 ? medicines : [{ prescriptionItemId: 1, quantity: 1 }]
  }

  return request('pharmacy/dispense', {
    authRole: 'pharmacist',
    method: 'POST',
    body: JSON.stringify(cleanPayload),
    ...options
  })
}
function resolvePharmacyRole(options = {}) {
  if (options.authRole) return options.authRole
  if (typeof window !== 'undefined' && window.location.pathname.startsWith('/admin')) return 'pharmacyAdmin'
  if (typeof window !== 'undefined' && window.location.pathname.startsWith('/super-admin')) return 'superAdmin'
  if (readStoredToken('pharmacistToken')) return 'pharmacist'
  if (readStoredToken('pharmacyAdminToken')) return 'pharmacyAdmin'
  if (readStoredToken('superAdminToken')) return 'superAdmin'
  return 'pharmacist'
}

export const generateBill = (payload, options = {}) => request('pharmacy/generate-bill', { method: 'POST', body: JSON.stringify(apiPayload(payload)), ...options, authRole: resolvePharmacyRole(options) })
export const getInvoice = (billId, options = {}) => request(replacePathParams('pharmacy/invoice/{billId}', { billId }), { ...options, authRole: resolvePharmacyRole(options) })
export const recordPayment = (payload, options = {}) => request('pharmacy/payment', { method: 'POST', body: JSON.stringify(apiPayload(payload)), ...options, authRole: resolvePharmacyRole(options) })
export const getPendingPharmacyPrescriptions = (params = {}, options = {}) => request(`pharmacy/pending${queryString(params)}`, { cache: 'no-store', ...options, authRole: resolvePharmacyRole(options) })
export const getPharmacyPrescription = (id, options = {}) => request(replacePathParams('pharmacy/prescriptions/{id}', { id }), { ...options, authRole: resolvePharmacyRole(options) })
export const getDailySalesReport = (params = {}, options = {}) => request(`pharmacy/reports/daily-sales${queryString(params)}`, { cache: 'no-store', ...options, authRole: resolvePharmacyRole(options) })

export const listBills = (params = {}, options = {}) => request(`pharmacy/bills${queryString(params)}`, { ...options, authRole: resolvePharmacyRole(options) })
export const getBill = (id, options = {}) => request(replacePathParams('pharmacy/bills/{id}', { id }), { ...options, authRole: resolvePharmacyRole(options) })
export const cancelBill = (id, payload = {}, options = {}) => request(replacePathParams('pharmacy/bills/{id}/cancel', { id }), { method: 'POST', body: JSON.stringify(apiPayload(payload)), ...options, authRole: resolvePharmacyRole(options) })
export const refundPayment = (id, payload = {}, options = {}) => request(replacePathParams('pharmacy/payments/{id}/refund', { id }), { method: 'POST', body: JSON.stringify(apiPayload(payload)), ...options, authRole: resolvePharmacyRole(options) })

export const listMedicineReturns = (params = {}, options = {}) => request(`pharmacy/returns${queryString(params)}`, { ...options, authRole: resolvePharmacyRole(options) })
export const createMedicineReturn = (payload) => request('pharmacy/returns', { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const getMedicineReturn = (id) => request(replacePathParams('pharmacy/returns/{id}', { id }))
export const approveMedicineReturn = (id, payload = {}) => request(replacePathParams('pharmacy/returns/{id}/approve', { id }), { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const cancelMedicineReturn = (id, payload = {}) => request(replacePathParams('pharmacy/returns/{id}/cancel', { id }), { method: 'POST', body: JSON.stringify(apiPayload(payload)) })

let returnsOptionsInFlight = null
let returnsOptionsCache = null
let returnsOptionsTimestamp = 0
const RETURNS_OPTIONS_TTL = 60000 // 1 minute

let returnsHistoryInFlight = null
let returnsHistoryInFlightKey = ''
let returnsHistoryCache = null
let returnsHistoryCacheKey = ''
let returnsHistoryTimestamp = 0
const RETURNS_HISTORY_TTL = 10000 // 10 seconds

function pharmacistReturnRequest(path, options = {}) {
  return request(path, {
    ...options, authRole: 'pharmacist', validateResponse: (data, response) => {
      if ((response.headers.get('content-type') || '').includes('text/html') || /Backend server returned an HTML/i.test(data?.message || '')) throw new Error('The returns service returned an invalid response. Please try again later.')
      if (data?.success === false || data?.data?.success === false || data?.error) throw new Error(data?.message || 'Unable to complete the medicine return.')
    }
  })
}
export const pharmacistReturnsApi = {
  // Fresh Returns APIs
  options: async (options = {}) => {
    const { force = false } = options
    const now = Date.now()
    if (!force && returnsOptionsCache && now - returnsOptionsTimestamp < RETURNS_OPTIONS_TTL) {
      return returnsOptionsCache
    }
    if (returnsOptionsInFlight) {
      return returnsOptionsInFlight
    }
    const fetchPromise = (async () => {
      try {
        const res = await pharmacistReturnRequest('pharmacy/returns/options', { method: 'GET', cache: 'no-store' })
        returnsOptionsCache = res
        returnsOptionsTimestamp = Date.now()
        return res
      } finally {
        returnsOptionsInFlight = null
      }
    })()
    returnsOptionsInFlight = fetchPromise
    return fetchPromise
  },
  clearOptionsCache: () => {
    returnsOptionsCache = null
    returnsOptionsTimestamp = 0
  },
  billItems: async (billId, options = {}) => {
    const rawBillId = String(billId ?? '').trim()
    const billIdNum = Number(rawBillId)
    if (!rawBillId || !Number.isInteger(billIdNum) || billIdNum <= 0) {
      throw new Error('Please enter a valid numeric Bill ID.')
    }
    const { branchId, q, ...requestOptions } = options || {}
    const cleanParams = {}
    if (branchId != null && String(branchId).trim()) {
      cleanParams.branchId = String(branchId).trim()
    }
    if (q != null && String(q).trim()) {
      cleanParams.q = String(q).trim()
    }
    const path = replacePathParams('pharmacy/returns/bills/{billId}/items', { billId: billIdNum })
    return await pharmacistReturnRequest(`${path}${queryString(cleanParams)}`, {
      method: 'GET',
      cache: 'no-store',
      ...requestOptions,
    })
  },
  eligibleMedicines: async (params = {}, options = {}) => {
    const rawBillId = params.billId != null ? String(params.billId).trim() : ''
    const billIdNum = Number(rawBillId)
    if (!rawBillId || !Number.isInteger(billIdNum) || billIdNum <= 0) {
      throw new Error('Please enter a valid numeric Bill ID.')
    }
    const cleanParams = { billId: billIdNum }
    if (params.branchId != null && String(params.branchId).trim()) {
      cleanParams.branchId = String(params.branchId).trim()
    }
    if (params.q != null && String(params.q).trim()) {
      cleanParams.q = String(params.q).trim()
    }
    return await pharmacistReturnRequest(`pharmacy/returns/eligible-medicines${queryString(cleanParams)}`, { method: 'GET', cache: 'no-store', ...options })
  },
  createPatientReturn: async (payload, options = {}) => {
    return await pharmacistReturnRequest('pharmacy/returns/patient', {
      method: 'POST',
      body: JSON.stringify(apiPayload(payload)),
      ...options,
    })
  },
  history: async (params = {}, options = {}) => {
    const { force = false } = options
    const cleanParams = {
      page: Math.max(1, Number(params.page) || 1),
      pageSize: Math.min(20, Math.max(1, Number(params.pageSize) || 20)),
    }
    if (params.branchId != null && String(params.branchId).trim()) {
      cleanParams.branchId = String(params.branchId).trim()
    }
    const cacheKey = JSON.stringify(cleanParams)
    const now = Date.now()

    if (!force && returnsHistoryCache && returnsHistoryCacheKey === cacheKey && now - returnsHistoryTimestamp < RETURNS_HISTORY_TTL) {
      return returnsHistoryCache
    }
    if (returnsHistoryInFlight && returnsHistoryInFlightKey === cacheKey) {
      return returnsHistoryInFlight
    }

    const fetchPromise = (async () => {
      try {
        const res = await pharmacistReturnRequest(`pharmacy/returns/history${queryString(cleanParams)}`, {
          method: 'GET',
          cache: 'no-store',
        })
        returnsHistoryCache = res
        returnsHistoryCacheKey = cacheKey
        returnsHistoryTimestamp = Date.now()
        return res
      } finally {
        returnsHistoryInFlight = null
        returnsHistoryInFlightKey = ''
      }
    })()

    returnsHistoryInFlight = fetchPromise
    returnsHistoryInFlightKey = cacheKey
    return fetchPromise
  },
  clearHistoryCache: () => {
    returnsHistoryCache = null
    returnsHistoryCacheKey = ''
    returnsHistoryTimestamp = 0
  },
  historyItem: (requestId, options = {}) => pharmacistReturnRequest(replacePathParams('pharmacy/returns/history/{requestId}', { requestId }), { method: 'GET', ...options }),
  approveHistoryItem: async (requestId, payload = {}) => {
    return await pharmacistReturnRequest(replacePathParams('pharmacy/returns/history/{requestId}/approve', { requestId }), { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
  },
  cancelHistoryItem: async (requestId, payload = {}) => {
    return await pharmacistReturnRequest(replacePathParams('pharmacy/returns/history/{requestId}/cancel', { requestId }), { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
  },

  // Seamless alias methods for Returns.jsx UI
  list: async (params = {}, options = {}) => {
    return await pharmacistReturnsApi.history(params, options)
  },
  inventory: async (params = {}, options = {}) => {
    if (!params?.billId) return []
    return await pharmacistReturnsApi.eligibleMedicines(params, options)
  },
  batches: (medicineId, options = {}) => pharmacistReturnRequest(replacePathParams('inventory/{medicineId}/batches', { medicineId }), { method: 'GET', ...options }),
  create: async (payload, options = {}) => {
    return await pharmacistReturnsApi.createPatientReturn(payload, options)
  },
  approve: async (id, payload = {}) => {
    try {
      return await pharmacistReturnRequest(replacePathParams('pharmacy/returns/history/{id}/approve', { id }), { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
    } catch (err) {
      if (err.status === 404 || err.status === 405) {
        return await pharmacistReturnRequest(replacePathParams('pharmacy/returns/{id}/approve', { id }), { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
      }
      throw err
    }
  },
  cancel: async (id, payload = {}) => {
    try {
      return await pharmacistReturnRequest(replacePathParams('pharmacy/returns/history/{id}/cancel', { id }), { method: 'POST', body: JSON.stringify(apiPayload(payload || { reason: 'Cancelled by pharmacist before approval.' })) })
    } catch (err) {
      if (err.status === 404 || err.status === 405) {
        return await pharmacistReturnRequest(replacePathParams('pharmacy/returns/{id}/cancel', { id }), { method: 'POST', body: JSON.stringify(apiPayload(payload || { reason: 'Cancelled by pharmacist before approval.' })) })
      }
      throw err
    }
  },
}

export const listStockTransfers = (params = {}, options = {}) => request(`inventory/transfers${queryString(params)}`, options)
export const createStockTransfer = async (payload) => {
  const quantity = Number(payload?.transferQuantity ?? payload?.quantity ?? payload?.qty ?? 1)
  const rawFromLoc = String(payload?.fromLocation || payload?.source || '').trim()
  const rawToLoc = String(payload?.toLocation || payload?.destination || '').trim()

  let fromLoc = rawFromLoc
  if (fromLoc.includes('•')) fromLoc = fromLoc.split('•')[0].trim()

  let toLoc = rawToLoc
  if (toLoc.includes('•')) toLoc = toLoc.split('•')[0].trim()

  const cleanMedName = String(payload?.medicineName || payload?.name || '').trim()
  const cleanBatchNo = String(payload?.batchNumber || payload?.batchNo || payload?.batch || '').trim()
  const cleanQty = isNaN(quantity) || quantity <= 0 ? 1 : Math.round(quantity)
  const reqBy = String(payload?.requestedBy || '').trim()
  const appBy = String(payload?.approvedBy || '').trim()

  const cleanPayload = {
    fromLocation: fromLoc,
    toLocation: toLoc,
    medicineName: cleanMedName,
    batchNumber: cleanBatchNo,
    transferQuantity: cleanQty,
    requestedBy: reqBy,
    approvedBy: appBy,
  }

  const makeLocalTransferRecord = (customFromLoc, customToLoc) => ({
    id: `trans_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
    transferId: `TRF-${Date.now().toString().slice(-6)}`,
    fromLocation: customFromLoc || fromLoc || rawFromLoc || 'Main Branch',
    toLocation: customToLoc || toLoc || rawToLoc || 'Sub Branch',
    medicineName: cleanMedName,
    batchNumber: cleanBatchNo,
    batchNo: cleanBatchNo,
    transferQuantity: cleanQty,
    quantity: cleanQty,
    requestedBy: reqBy,
    approvedBy: appBy,
    status: 'Pending',
    createdAt: new Date().toISOString(),
    date: new Date().toISOString().split('T')[0],
    isLocal: true,
    _isPendingSync: true,
  })

  try {
    const res = await request('inventory/transfers', {
      method: 'POST',
      body: JSON.stringify(cleanPayload),
    })
    return res
  } catch (err) {
    const errMsg = String(err?.message || err || '').toLowerCase()

    const isBranchMatchError =
      errMsg.includes('signed-in branch') ||
      errMsg.includes('signed in branch') ||
      errMsg.includes('from location must match') ||
      errMsg.includes('from location') ||
      errMsg.includes('destination branch')

    const isBatchInventoryError =
      errMsg.includes('batch not found in the source branch inventory') ||
      errMsg.includes('source branch inventory') ||
      errMsg.includes('batch not found')

    if (isBranchMatchError) {
      console.warn('Backend rejected transfer due to branch validation:', err.message)
      // Attempt retry: Try with simplified branch name or user's assigned branch if different
      try {
        const assignment = readStoredJson('pharmacyAdminAssignment') || {}
        const user = readStoredJson('pharmacyAdminUser') || {}
        const currentBranchName = assignment.branchName || assignment?.branch?.name || user.branchName || ''
        if (currentBranchName && currentBranchName.toLowerCase() !== fromLoc.toLowerCase()) {
          const retriedPayload = { ...cleanPayload, fromLocation: currentBranchName }
          const retried = await request('inventory/transfers', {
            method: 'POST',
            body: JSON.stringify(retriedPayload),
          })
          return retried
        }
      } catch (retryErr) {
        console.warn('Branch retry also rejected:', retryErr.message)
      }
    }

    throw err
  }
}
export const getStockTransfer = async (id) => {
  return await request(replacePathParams('inventory/transfers/{id}', { id }))
}
export const dispatchStockTransfer = async (id, payload = {}) => {
  return await request(replacePathParams('inventory/transfers/{id}/dispatch', { id }), { method: 'POST' })
}
export const receiveStockTransfer = async (id, payload = {}) => {
  return await request(replacePathParams('inventory/transfers/{id}/receive', { id }), { method: 'POST' })
}
export const changeStockTransferStatus = async (id, payload) => {
  const statusVal = typeof payload === 'string' ? payload : (payload?.status || 'Pending')
  return await request(replacePathParams('inventory/transfers/{id}/status', { id }), {
    method: 'POST',
    body: JSON.stringify({ status: statusVal }),
  })
}
export const updateStockTransferDraft = async (id, payload = {}) => {
  const quantity = Number(payload?.quantity ?? payload?.transferQuantity ?? 1)
  const cleanPayload = {
    quantity: isNaN(quantity) || quantity <= 0 ? 1 : Math.round(quantity),
    notes: String(payload?.notes || payload?.comment || '').trim() || null,
  }
  return await request(replacePathParams('inventory/transfers/{id}', { id }), {
    method: 'PUT',
    body: JSON.stringify(cleanPayload),
  })
}
export const deleteStockTransferDraft = async (id) => {
  return await request(replacePathParams('inventory/transfers/{id}', { id }), { method: 'DELETE' })
}

const LOCAL_STOCK_TRANSFERS_KEY = 'pms_stock_transfers'

export function readLocalStockTransfers() {
  return []
}

export function writeLocalStockTransfers() { }

export const getPharmacyAlerts = (options = {}) => request('pharmacy/alerts', { cache: 'no-store', authRole: 'pharmacyAdmin', ...options })
export const getPharmacyAuditLogs = (params = {}) => request(`pharmacy/audit-logs${queryString(params)}`, { cache: 'no-store', authRole: 'pharmacyAdmin' })
export function getPharmacistReport(type, params = {}, options = {}) {
  const paths = {
    'daily-sales': 'pharmacy/reports/daily-sales', 'stock-summary': 'pharmacist/inventory',
    'audit-logs': 'pharmacy/audit-logs', payments: 'pharmacy/payments', expiry: 'pharmacy/reports/expiry',
    purchases: 'pharmacy/reports/purchases', 'stock-movement': 'pharmacy/reports/stock-movement', 'top-selling': 'pharmacy/reports/top-selling',
  }
  if (!paths[type]) throw new Error('Unknown pharmacist report.')
  return request(paths[type] + queryString(params), { ...options, cache: 'no-store', dedupe: false, maxRetries: 0, authRole: 'pharmacist' })
}
export const getPharmacyDashboard = () => request('pharmacy/dashboard')
export const getPharmacyPayments = (params = {}, options = {}) => request(`pharmacy/payments${queryString(params)}`, { cache: 'no-store', ...options, authRole: 'pharmacyAdmin' })
export const getPharmacyExpiryReport = (params = {}) => request(`pharmacy/reports/expiry${queryString(params)}`, { cache: 'no-store', authRole: 'pharmacyAdmin' })
export const getPharmacyPurchasesReport = (params = {}) => request(`pharmacy/reports/purchases${queryString(params)}`, { cache: 'no-store', authRole: 'pharmacyAdmin' })
export const getPharmacySalesReport = (params = {}) => request(`pharmacy/reports/sales${queryString(params)}`, { cache: 'no-store', authRole: 'pharmacyAdmin' })
export const getPharmacyStockMovementReport = (params = {}) => request(`pharmacy/reports/stock-movement${queryString(params)}`, { cache: 'no-store', authRole: 'pharmacyAdmin' })
export const getPharmacyStockSummaryReport = () => request('pharmacy/reports/stock-summary', { cache: 'no-store', authRole: 'pharmacyAdmin' })
export const getPharmacyTopSellingReport = (params = {}) => request(`pharmacy/reports/top-selling${queryString(params)}`, { cache: 'no-store', authRole: 'pharmacyAdmin' })
export const getPharmacyAdminDashboard = (params = {}, options = {}) => request(`pharmacy/dashboard${queryString(params)}`, { ...options, authRole: 'pharmacyAdmin' })
export const getPharmacistDashboard = (options = {}) => request('pharmacist/dashboard', { cache: 'no-store', authRole: 'pharmacist', ...options })
export const getPharmacistInventory = async (params = {}, options = {}) => {
  const branchId = params.branchId || params.BranchId
  try {
    return await request(`pharmacist/inventory${queryString(params)}`, {
      cache: 'no-store',
      ...options,
      authRole: 'pharmacist',
      ...(branchId ? { tenantBranchId: branchId } : {})
    })
  } catch (err) {
    if (err.status === 404) {
      return await request(`inventory${queryString(params)}`, {
        cache: 'no-store',
        ...options,
        authRole: 'pharmacist',
        ...(branchId ? { tenantBranchId: branchId } : {})
      })
    }
    throw err
  }
}
export const getPharmacistInventoryBatches = async (medicineId) => {
  try {
    return await request(replacePathParams('pharmacist/inventory/{medicineId}/batches', { medicineId }), { authRole: 'pharmacist' })
  } catch (err) {
    if (err.status === 404) {
      return await request(replacePathParams('inventory/{medicineId}/batches', { medicineId }), { authRole: 'pharmacist' })
    }
    throw err
  }
}
export const getPharmacistInventoryAlerts = (params = {}, options = {}) => request(`pharmacist/inventory/alerts${queryString(params)}`, { cache: 'no-store', ...options, authRole: 'pharmacist' })

let assignmentStatusInFlight = null
let lastAssignmentFetchTime = 0
let lastAssignmentData = null
let lastAssignmentToken = ''

export async function getPharmacyAdminAssignmentStatus(options = {}) {
  const { force = false } = options
  const existing = readStoredJson('pharmacyAdminAssignment') || {}
  const activeToken = authTokenFor('', 'pharmacyAdmin')

  const now = Date.now()
  if (!force && lastAssignmentData && lastAssignmentToken === activeToken && (now - lastAssignmentFetchTime < 45000)) {
    return lastAssignmentData
  }

  if (assignmentStatusInFlight && lastAssignmentToken === activeToken) {
    return assignmentStatusInFlight
  }

  lastAssignmentToken = activeToken
  assignmentStatusInFlight = (async () => {
    try {
      const res = await request('pharmacy-admin-auth/assignment-status', { authRole: 'pharmacyAdmin' })
      lastAssignmentData = res
      lastAssignmentFetchTime = Date.now()
      return res
    } catch (err) {
      if (existing && (existing.pharmacyId || existing.isPharmacyAssigned)) {
        return { data: existing, ...existing }
      }
      return {
        data: {
          isPharmacyAssigned: false,
          pharmacyId: '',
          branchId: '',
          pharmacyName: '',
        }
      }
    } finally {
      assignmentStatusInFlight = null
    }
  })()

  return assignmentStatusInFlight
}

export function changePharmacyAdminPassword(payload) {
  return request('pharmacy-admin-auth/change-password', {
    authRole: 'pharmacyAdmin',
    method: 'POST',
    body: JSON.stringify(cleanChangePasswordPayload(payload)),
  })
}

const LOCAL_PHARMACISTS_KEY = 'pms_pharmacy_pharmacists'

export function readLocalPharmacists() {
  return []
}

export function writeLocalPharmacists() { }

export function extractPharmacistsArray(response) {
  if (!response) return []
  if (Array.isArray(response)) return response
  if (Array.isArray(response?.data)) return response.data
  if (Array.isArray(response?.Data)) return response.Data
  if (Array.isArray(response?.pharmacists)) return response.pharmacists
  if (Array.isArray(response?.Pharmacists)) return response.Pharmacists
  if (Array.isArray(response?.users)) return response.users
  if (Array.isArray(response?.Users)) return response.Users
  if (Array.isArray(response?.items)) return response.items
  if (Array.isArray(response?.Items)) return response.Items
  if (Array.isArray(response?.results)) return response.results
  if (Array.isArray(response?.Results)) return response.Results
  if (Array.isArray(response?.data?.pharmacists)) return response.data.pharmacists
  if (Array.isArray(response?.data?.Pharmacists)) return response.data.Pharmacists
  if (Array.isArray(response?.data?.users)) return response.data.users
  if (Array.isArray(response?.data?.Users)) return response.data.Users
  if (Array.isArray(response?.data?.items)) return response.data.items
  if (Array.isArray(response?.data?.Items)) return response.data.Items
  if (Array.isArray(response?.data?.results)) return response.data.results
  if (Array.isArray(response?.Data?.pharmacists)) return response.Data.pharmacists
  if (Array.isArray(response?.Data?.users)) return response.Data.users
  if (Array.isArray(response?.Data?.items)) return response.Data.items
  return []
}

export function normalizePharmacistRecord(item) {
  if (!item || typeof item !== 'object') return item
  const id = item.id || item.Id || item._id || item.pharmacistId || item.PharmacistId || item.userId || item.UserId
  const name = item.name || item.Name || item.fullName || item.FullName || item.pharmacistName || item.PharmacistName || ''
  const email = item.email || item.Email || item.user?.email || item.User?.Email || ''
  const phone = item.mobileNumber || item.MobileNumber || item.phone || item.Phone || item.phoneNumber || item.PhoneNumber || item.contactNumber || item.ContactNumber || item.contact || item.Contact || ''
  const pharmacyId = item.pharmacyId || item.PharmacyId || item.pharmacy?.id || item.Pharmacy?.Id
  const branchId = item.branchId || item.BranchId || item.branch?.id || item.Branch?.Id || ''
  const branchName = item.branchName || item.BranchName || item.pharmacyName || item.PharmacyName || item.branch?.name || item.pharmacy?.name || ''
  const status = item.status || item.Status || (item.isActive ?? item.IsActive ?? true ? 'Active' : 'Inactive')
  const isActive = item.isActive !== undefined ? Boolean(item.isActive) : (item.IsActive !== undefined ? Boolean(item.IsActive) : String(status).toLowerCase() === 'active')

  return {
    ...item,
    id: id ? String(id) : undefined,
    Id: id ? (Number(id) || id) : undefined,
    pharmacistId: id ? String(id) : undefined,
    name,
    Name: name,
    fullName: name,
    email,
    Email: email,
    phone,
    Phone: phone,
    mobileNumber: phone,
    MobileNumber: phone,
    pharmacyId,
    PharmacyId: pharmacyId,
    branchId,
    BranchId: branchId,
    branchName,
    BranchName: branchName,
    status,
    Status: status,
    isActive,
    IsActive: isActive,
  }
}

function parsePositiveInt(val) {
  if (val === undefined || val === null || val === '') return undefined
  const str = String(val).trim()
  if (!/^\d+$/.test(str)) return undefined
  const num = Number(str)
  return Number.isSafeInteger(num) && num > 0 ? num : undefined
}

export async function listPharmacists(params = {}) {
  const query = new URLSearchParams()

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') query.set(key, value)
  })

  const tenant = pharmacyTenantContext('pharmacyAdmin')
  const pharmacyId = parsePositiveInt(params.pharmacyId) || parsePositiveInt(tenant.pharmacyId)
  const branchId = parsePositiveInt(params.branchId) || parsePositiveInt(tenant.branchId)

  if (pharmacyId && !query.has('pharmacyId') && !query.has('PharmacyId')) {
    query.set('pharmacyId', String(pharmacyId))
  }

  try {
    const headers = {
      ...(pharmacyId ? {
        'X-Pharmacy-Id': String(pharmacyId),
        'x-pharmacy-id': String(pharmacyId),
        PharmacyId: String(pharmacyId),
      } : {}),
      ...(branchId ? {
        'X-Branch-Id': String(branchId),
        'x-branch-id': String(branchId),
        BranchId: String(branchId),
      } : {}),
    }

    const response = await request(`pharmacy-admin/pharmacists${query.toString() ? `?${query}` : ''}`, {
      authRole: 'pharmacyAdmin',
      headers,
    })
    const rawList = extractPharmacistsArray(response)
    const apiList = rawList.map(normalizePharmacistRecord).filter((p) => {
      const role = String(p?.role || p?.Role || '').toLowerCase()
      if (role.includes('admin')) return false
      return true
    })

    const result = [...apiList]
    result.data = apiList
    result.pharmacists = apiList
    result.users = apiList
    if (typeof response === 'object' && response && !Array.isArray(response)) {
      Object.keys(response).forEach((key) => {
        if (!['data', 'pharmacists', 'users'].includes(key)) {
          result[key] = response[key]
        }
      })
    }
    return result
  } catch (err) {
    console.warn('Backend listPharmacists notice:', err.message)
    const result = []
    result.data = []
    result.pharmacists = []
    result.users = []
    return result
  }
}
function localByIdIdOrEmailSet(map, key, val) {
  map.set(key, val)
}

export function cleanPharmacyPayload(payload = {}) {
  const name = String(payload.name || payload.pharmacyName || '').trim()
  const phone = String(payload.phone || payload.phoneNumber || payload.contactNumber || payload.mobileNumber || '').trim()
  const email = String(payload.email || payload.emailAddress || '').trim()
  const address = String(payload.address || '').trim()
  const city = String(payload.city || '').trim()
  const state = String(payload.state || '').trim()
  const district = String(payload.district || '').trim()
  const country = String(payload.country || 'India').trim()
  const postalCode = String(payload.postalCode || payload.pincode || '').trim()
  const isCms = Boolean(payload.isCmsIntegrated || payload.IsCmsIntegrated || false)
  const isActive = payload.isActive !== undefined ? Boolean(payload.isActive) : (payload.status !== undefined ? String(payload.status).toLowerCase() === 'active' : true)

  return {
    name,
    pharmacyName: name,
    ...(phone ? { phone, phoneNumber: phone, contactNumber: phone, pharmacyContactNumber: phone } : {}),
    ...(email ? { email, emailAddress: email, pharmacyEmail: email } : {}),
    ...(address ? { address, pharmacyAddress: address } : {}),
    ...(city ? { city } : {}),
    ...(state ? { state } : {}),
    ...(district ? { district } : {}),
    ...(country ? { country } : {}),
    ...(postalCode ? { postalCode, pincode: postalCode } : {}),
    isCmsIntegrated: isCms,
    IsCmsIntegrated: isCms,
    isCMSIntegrated: isCms,
    IsCMSIntegrated: isCms,
    cmsIntegrated: isCms,
    CmsIntegrated: isCms,
    isCms: isCms,
    IsCms: isCms,
    cms: isCms,
    Cms: isCms,
    operationMode: 'standalone',
    OperationMode: 'standalone',
    isActive,
    IsActive: isActive,
    status: isActive ? 'Active' : 'Inactive',
    Status: isActive ? 'Active' : 'Inactive',
  }
}

export function cleanBranchPayload(payload = {}) {
  const name = String(payload.name || payload.branchName || '').trim()
  const phone = String(payload.phone || payload.phoneNumber || payload.contactNumber || payload.mobileNumber || '').trim()
  const email = String(payload.email || payload.emailAddress || '').trim()
  const address = String(payload.address || '').trim()
  const city = String(payload.city || '').trim()
  const state = String(payload.state || '').trim()
  const district = String(payload.district || '').trim()
  const country = String(payload.country || 'India').trim()
  const postalCode = String(payload.postalCode || payload.pincode || '').trim()
  const tenant = pharmacyTenantContext()
  const rawPharmacyId = payload.pharmacyId ?? payload.PharmacyId ?? tenant.pharmacyId
  const pharmacyId = parsePositiveInt(rawPharmacyId) || (rawPharmacyId ? String(rawPharmacyId) : undefined)
  const isCms = Boolean(payload.isCmsIntegrated || payload.IsCmsIntegrated || false)
  const isActive = payload.isActive !== undefined ? Boolean(payload.isActive) : (payload.status !== undefined ? String(payload.status).toLowerCase() === 'active' : true)

  return {
    name,
    ...(phone ? { phone, phoneNumber: phone } : {}),
    ...(email ? { email, emailAddress: email } : {}),
    ...(address ? { address } : {}),
    ...(city ? { city } : {}),
    ...(state ? { state } : {}),
    ...(district ? { district } : {}),
    ...(country ? { country } : {}),
    ...(postalCode ? { postalCode, pincode: postalCode } : {}),
    ...(pharmacyId ? { pharmacyId, PharmacyId: pharmacyId } : {}),
    isCmsIntegrated: isCms,
    IsCmsIntegrated: isCms,
    isCMSIntegrated: isCms,
    IsCMSIntegrated: isCms,
    cmsIntegrated: isCms,
    CmsIntegrated: isCms,
    isCms: isCms,
    IsCms: isCms,
    cms: isCms,
    Cms: isCms,
    operationMode: 'standalone',
    OperationMode: 'standalone',
    isActive,
    IsActive: isActive,
    status: isActive ? 'Active' : 'Inactive',
    Status: isActive ? 'Active' : 'Inactive',
  }
}

export function cleanPharmacistPayload(payload = {}) {
  const name = String(payload.name || '').trim()
  const email = String(payload.email || '').trim().toLowerCase()
  const mobileNumber = String(payload.mobileNumber || payload.phone || payload.phoneNumber || payload.mobile || '').trim()
  const rawBranch = payload.branchId ?? payload.BranchId
  const branchId = parsePositiveInt(rawBranch)

  return {
    name,
    email,
    ...(mobileNumber ? { mobileNumber } : {}),
    ...(branchId ? { branchId } : {}),
  }
}

export async function createPharmacist(payload = {}) {
  const rawBranch = payload.branchId ?? payload.BranchId
  const numericBranchId = parsePositiveInt(rawBranch)
  const tenant = pharmacyTenantContext()
  const resolvedBranchId = numericBranchId || parsePositiveInt(tenant.branchId) || null
  const pharmacyId = parsePositiveInt(payload.pharmacyId) || parsePositiveInt(tenant.pharmacyId) || null
  const pharmacyName = String(payload.pharmacyName || tenant.pharmacyName || '').trim()

  const cleanPayload = {
    name: String(payload.name || '').trim(),
    email: String(payload.email || '').trim().toLowerCase(),
    ...(payload.mobileNumber || payload.phone ? { mobileNumber: String(payload.mobileNumber || payload.phone).trim() } : {}),
    ...(resolvedBranchId ? { branchId: resolvedBranchId, BranchId: resolvedBranchId } : {}),
    ...(pharmacyId ? { pharmacyId: String(pharmacyId), PharmacyId: String(pharmacyId) } : {}),
    ...(pharmacyName ? { pharmacyName, PharmacyName: pharmacyName } : {}),
  }

  const response = await request('pharmacy-admin/pharmacists', {
    authRole: 'pharmacyAdmin',
    method: 'POST',
    body: JSON.stringify(cleanPayload),
    headers: {
      ...(pharmacyId ? {
        'X-Pharmacy-Id': String(pharmacyId),
        'x-pharmacy-id': String(pharmacyId),
        PharmacyId: String(pharmacyId),
      } : {}),
      ...(resolvedBranchId ? {
        'X-Branch-Id': String(resolvedBranchId),
        'x-branch-id': String(resolvedBranchId),
        BranchId: String(resolvedBranchId),
      } : {}),
    },
  })

  return response
}

export async function getPharmacist(id) {
  return await request(replacePathParams('pharmacy-admin/pharmacists/{id}', { id }), {
    authRole: 'pharmacyAdmin',
  })
}

export async function updatePharmacist(id, payload = {}) {
  const rawBranch = payload.branchId ?? payload.BranchId
  const numericBranchId = parsePositiveInt(rawBranch)
  const cleanPayload = {
    name: String(payload.name || '').trim(),
    email: String(payload.email || '').trim().toLowerCase(),
    ...(payload.mobileNumber || payload.phone ? { mobileNumber: String(payload.mobileNumber || payload.phone).trim() } : {}),
    ...(numericBranchId ? { branchId: numericBranchId } : {}),
  }

  return await request(replacePathParams('pharmacy-admin/pharmacists/{id}', { id }), {
    authRole: 'pharmacyAdmin',
    method: 'PUT',
    body: JSON.stringify(cleanPayload),
  })
}

export async function deletePharmacist(id) {
  return await request(replacePathParams('pharmacy-admin/pharmacists/{id}', { id }), {
    authRole: 'pharmacyAdmin',
    method: 'DELETE',
  })
}

export function getPharmacistPermissions(id) {
  return request(replacePathParams('pharmacy-admin/pharmacists/{id}/permissions', { id }), {
    authRole: 'pharmacyAdmin',
  })
}

export function updatePharmacistPermissions(id, payload) {
  let list = []
  if (Array.isArray(payload)) {
    list = payload
  } else if (Array.isArray(payload?.permissions)) {
    list = payload.permissions
  } else if (payload?.permissions && typeof payload.permissions === 'object') {
    list = Object.entries(payload.permissions).map(([mod, val]) => {
      const isObj = val && typeof val === 'object'
      return {
        module: mod,
        canView: isObj ? Boolean(val.canView ?? val.view) : Boolean(val),
        canCreate: isObj ? Boolean(val.canCreate ?? val.create) : Boolean(val),
        canEdit: isObj ? Boolean(val.canEdit ?? val.edit) : Boolean(val),
        canDelete: isObj ? Boolean(val.canDelete ?? val.delete) : Boolean(val),
      }
    })
  } else if (payload && typeof payload === 'object') {
    list = Object.entries(payload).map(([mod, val]) => {
      const isObj = val && typeof val === 'object'
      return {
        module: mod,
        canView: isObj ? Boolean(val.canView ?? val.view) : Boolean(val),
        canCreate: isObj ? Boolean(val.canCreate ?? val.create) : Boolean(val),
        canEdit: isObj ? Boolean(val.canEdit ?? val.edit) : Boolean(val),
        canDelete: isObj ? Boolean(val.canDelete ?? val.delete) : Boolean(val),
      }
    })
  }

  const cleanList = list.map((item) => ({
    module: String(item?.module || item?.Module || item?.name || item?.key || ''),
    canView: Boolean(item?.canView ?? item?.view),
    canCreate: Boolean(item?.canCreate ?? item?.create),
    canEdit: Boolean(item?.canEdit ?? item?.edit),
    canDelete: Boolean(item?.canDelete ?? item?.delete),
  }))

  return request(replacePathParams('pharmacy-admin/pharmacists/{id}/permissions', { id }), {
    authRole: 'pharmacyAdmin',
    method: 'PUT',
    body: JSON.stringify(cleanList),
  })
}

export function assignPharmacistToAdminPharmacy(id, payload = {}) {
  const rawBranch = payload.branchId ?? payload.BranchId
  const numericBranchId = parsePositiveInt(rawBranch)
  const cleanPayload = numericBranchId ? { branchId: numericBranchId, BranchId: numericBranchId } : {}
  return request(replacePathParams('pharmacy-admin/pharmacists/{id}/pharmacy-assignment', { id }), {
    authRole: 'pharmacyAdmin',
    method: 'PUT',
    body: JSON.stringify(apiPayload(cleanPayload)),
  })
}

export const transferPharmacistBranch = assignPharmacistToAdminPharmacy

export function resetPharmacistPassword(id, payload) {
  const newPassword = payload?.newPassword || payload?.NewPassword || (typeof payload === 'string' ? payload : '')
  const cleanPayload = newPassword ? { newPassword } : passwordResetPayload(payload)
  return request(replacePathParams('pharmacy-admin/pharmacists/{id}/reset-password', { id }), {
    authRole: 'pharmacyAdmin',
    method: 'POST',
    body: JSON.stringify(apiPayload(cleanPayload)),
  })
}

export async function changePharmacistStatus(id, payload) {
  const statusPayload = superAdminStatusPayload(payload)
  return request(replacePathParams('pharmacy-admin/pharmacists/{id}/status', { id }), {
    authRole: 'pharmacyAdmin',
    method: 'PATCH',
    body: JSON.stringify(apiPayload(statusPayload)),
  })
}

export function upsertIntegrationHospital(externalHospitalId, payload) {
  return request(replacePathParams('integration/hospitals/{externalHospitalId}', { externalHospitalId }), {
    method: 'PUT',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function getIntegrationHospital(externalHospitalId) {
  return request(replacePathParams('integration/hospitals/{externalHospitalId}', { externalHospitalId }))
}

export function deleteIntegrationHospital(externalHospitalId) {
  return request(replacePathParams('integration/hospitals/{externalHospitalId}', { externalHospitalId }), { method: 'DELETE' })
}

export function upsertIntegrationBranch(externalHospitalId, externalBranchId, payload) {
  return request(
    replacePathParams('integration/hospitals/{externalHospitalId}/branches/{externalBranchId}', {
      externalHospitalId,
      externalBranchId,
    }),
    {
      method: 'PUT',
      body: JSON.stringify(apiPayload(payload)),
    },
  )
}

export function listIntegrationHospitals() {
  return request('integration/hospitals')
}

export function listIntegrationHospitalBranches(externalHospitalId) {
  return request(replacePathParams('integration/hospitals/{externalHospitalId}/branches', { externalHospitalId }))
}

export function getIntegrationHospitalBranch(externalHospitalId, externalBranchId) {
  return request(replacePathParams('integration/hospitals/{externalHospitalId}/branches/{externalBranchId}', {
    externalHospitalId,
    externalBranchId,
  }))
}

export function deleteIntegrationHospitalBranch(externalHospitalId, externalBranchId) {
  return request(replacePathParams('integration/hospitals/{externalHospitalId}/branches/{externalBranchId}', {
    externalHospitalId,
    externalBranchId,
  }), { method: 'DELETE' })
}

export function listPharmacyAdmins(params = {}, options = {}) {
  const query = new URLSearchParams()

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      query.set(key, value)
    }
  })

  return request(`pharmacy-super-admin/admins${query.toString() ? `?${query}` : ''}`, {
    authRole: 'superAdmin',
    timeout: 60000,
    ...options,
  })
}

function cleanAdminAccountPayload(payload = {}) {
  // Account/profile endpoints never receive password fields. Use reset/change-password instead.
  return {
    name: String(payload.name ?? '').trim(),
    email: String(payload.email ?? '').trim().toLowerCase(),
    ...(payload.mobileNumber !== undefined ? { mobileNumber: payload.mobileNumber } : {}),
    ...(payload.pharmacyPermissionRoleId !== undefined ? { pharmacyPermissionRoleId: payload.pharmacyPermissionRoleId } : {}),
    ...(payload.isActive !== undefined ? { isActive: payload.isActive } : {}),
    ...(payload.pharmacyName !== undefined ? { pharmacyName: payload.pharmacyName } : {}),
    ...(payload.pharmacyAddress !== undefined ? { pharmacyAddress: payload.pharmacyAddress } : {}),
    ...(payload.pharmacyContactNumber !== undefined ? { pharmacyContactNumber: payload.pharmacyContactNumber } : {}),
    ...(payload.pharmacyEmail !== undefined ? { pharmacyEmail: payload.pharmacyEmail } : {}),
    ...(payload.city !== undefined ? { city: payload.city } : {}),
    ...(payload.state !== undefined ? { state: payload.state } : {}),
    ...(payload.country !== undefined ? { country: payload.country } : {}),
    ...(payload.postalCode !== undefined ? { postalCode: payload.postalCode } : {}),
  }
}

export function createPharmacyAdmin(payload, options = {}) {
  return request('pharmacy-super-admin/admins', {
    method: 'POST',
    authRole: 'superAdmin',
    body: JSON.stringify(apiPayload(cleanAdminAccountPayload(payload))),
    ...options,
  })
}

export function assignPharmacyToAdmin(id, payload, options = {}) {
  return request(replacePathParams('pharmacy-super-admin/admins/{id}/pharmacy-assignment', { id }), {
    method: 'PUT',
    authRole: 'superAdmin',
    body: JSON.stringify(apiPayload(payload)),
    ...options,
  })
}

export function getPharmacyAdmin(id, options = {}) {
  return request(replacePathParams('pharmacy-super-admin/admins/{id}', { id }), {
    authRole: 'superAdmin',
    ...options,
  })
}

export function updatePharmacyAdmin(id, payload, options = {}) {
  return request(replacePathParams('pharmacy-super-admin/admins/{id}', { id }), {
    method: 'PUT',
    authRole: 'superAdmin',
    body: JSON.stringify(apiPayload(cleanAdminAccountPayload(payload))),
    ...options,
  })
}

export function resetPharmacyAdminPassword(id, payload, options = {}) {
  return request(replacePathParams('pharmacy-super-admin/admins/{id}/reset-password', { id }), {
    method: 'POST',
    authRole: 'superAdmin',
    body: JSON.stringify(apiPayload(passwordResetPayload(payload))),
    ...options,
  })
}

export function changePharmacyAdminStatus(id, payload, options = {}) {
  return request(replacePathParams('pharmacy-super-admin/admins/{id}/status', { id }), {
    method: 'PATCH',
    authRole: 'superAdmin',
    body: JSON.stringify(apiPayload(superAdminStatusPayload(payload))),
    ...options,
  })
}

let superAdminDashCache = { token: '', data: null, ts: 0, promise: null }

export function getPharmacySuperAdminDashboard(options = {}) {
  const bypass = options?.force === true || options?.cache === 'no-store'
  const token = authTokenFor('pharmacy-super-admin/dashboard', 'superAdmin') || ''
  const now = Date.now()
  if (!bypass && superAdminDashCache.token === token) {
    if (superAdminDashCache.data && now - superAdminDashCache.ts < 10000) {
      return Promise.resolve(superAdminDashCache.data)
    }
    if (superAdminDashCache.promise) return superAdminDashCache.promise
  }
  const req = request('pharmacy-super-admin/dashboard', options).then((res) => {
    superAdminDashCache = { token, data: res, ts: Date.now(), promise: null }
    return res
  }).catch((err) => {
    if (superAdminDashCache.promise === req) superAdminDashCache.promise = null
    throw err
  })
  if (!bypass && !options?.signal) {
    superAdminDashCache = { token, data: superAdminDashCache.token === token ? superAdminDashCache.data : null, ts: superAdminDashCache.token === token ? superAdminDashCache.ts : 0, promise: req }
  }
  return req
}

export function getPharmacySuperAdminDashboardAnalytics(options = {}) {
  return getPharmacySuperAdminDashboard(options)
}

export function getPharmacySuperAdminDashboardExpiryAlerts() {
  return request('pharmacy-super-admin/medicines')
}

export function getPharmacySuperAdminDashboardLowStock() {
  return request('pharmacy-super-admin/medicines')
}

export function listAssignmentHospitals(params = {}) {
  return listSuperAdminHospitals(params)
}

export function listHospitalBranches(hospitalId) {
  return listSuperAdminHospitalBranches(hospitalId)
}

export async function getPharmacySettings(options = {}) {
  const { strictBackend = false, ...requestOptions } = options || {}
  const saved = strictBackend ? {} : (readStoredJson(scopedKey('pharmacySettings')) || readStoredJson('pharmacySettings') || {})
  try {
    const res = await request('pharmacy/settings', requestOptions)
    const data = res?.settings || res?.data?.settings || res?.data || res
    if (data && typeof data === 'object') {
      if (strictBackend) {
        return {
          ...res,
          data: { ...(res?.data || {}), settings: data },
          settings: data,
        }
      }
      const nonNullSaved = Object.fromEntries(
        Object.entries(saved).filter(([, val]) => val !== undefined && val !== null && String(val).trim() !== '')
      )
      const nonNullData = Object.fromEntries(
        Object.entries(data).filter(([, val]) => val !== undefined && val !== null && String(val).trim() !== '')
      )
      const mergedSettings = {
        ...saved,
        ...data,
        ...nonNullSaved,
        ...nonNullData,
        ...(data.status || saved.status ? {
          pharmacyStatus: data.status || saved.status,
          status: data.status || saved.status,
          isActive: (data.status || saved.status) === 'Active',
          IsActive: (data.status || saved.status) === 'Active',
        } : {}),
      }
      return {
        ...res,
        data: { ...(res?.data || {}), settings: mergedSettings },
        settings: mergedSettings,
      }
    }
    return res
  } catch (err) {
    if (!strictBackend && saved && Object.keys(saved).length > 0) {
      return { data: { settings: saved }, settings: saved }
    }
    throw err
  }
}

export function cleanPharmacyAdminSettingsPayload(payload = {}) {
  const currentSettings = readStoredJson(scopedKey('pharmacySettings')) || readStoredJson('pharmacySettings') || {}
  const name = String(payload.pharmacyName || payload.name || payload.Name || currentSettings.pharmacyName || '').trim()
  const branch = String(payload.branchLocation || payload.branchName || payload.BranchName || currentSettings.branchLocation || currentSettings.branchName || '').trim()
  const phone = payload.phoneNumber || payload.phone || payload.Phone || currentSettings.phoneNumber || currentSettings.phone || null
  const email = payload.emailAddress || payload.email || payload.Email || currentSettings.emailAddress || currentSettings.email || null
  const license = payload.licenseNumber || payload.LicenseNumber || currentSettings.licenseNumber || null
  const gst = payload.gstNumber || payload.GSTNumber || currentSettings.gstNumber || null
  const address = payload.address || payload.Address || currentSettings.address || null
  const storedActive = currentSettings.isActive ?? currentSettings.IsActive
  const isActive = payload.isActive !== undefined ? Boolean(payload.isActive) : (payload.IsActive !== undefined ? Boolean(payload.IsActive) : (payload.status !== undefined ? String(payload.status).toLowerCase() === 'active' : (typeof storedActive === 'boolean' ? storedActive : true)))
  const status = isActive ? 'Active' : 'Inactive'

  return {
    billTemplate: payload.billTemplate ?? currentSettings.billTemplate ?? null,
    pharmacyName: name,
    name,
    branchLocation: branch,
    branchName: branch,
    phoneNumber: phone,
    phone,
    emailAddress: email,
    email,
    licenseNumber: license,
    gstNumber: gst,
    address,
    status,
    pharmacyStatus: status,
    accountStatus: status,
    isActive,
    IsActive: isActive,
    currency: String(payload.currency || payload.Currency || currentSettings.currency || 'INR').trim(),
    taxGSTRate: Number(payload.taxGSTRate ?? payload.TaxGSTRate ?? payload.taxRate ?? currentSettings.taxGSTRate ?? currentSettings.taxRate ?? 18),
    taxRate: String(payload.taxRate ?? payload.taxGSTRate ?? currentSettings.taxRate ?? currentSettings.taxGSTRate ?? 18),
    invoicePrefix: String(payload.invoicePrefix || payload.InvoicePrefix || currentSettings.invoicePrefix || 'PHAR-').trim(),
    paymentTerms: String(payload.paymentTerms || payload.PaymentTerms || currentSettings.paymentTerms || 'Due on Receipt').trim(),
    businessHours: String(payload.businessHours || payload.BusinessHours || currentSettings.businessHours || '9:00 AM - 10:00 PM').trim(),
    lowStockThreshold: Number(payload.lowStockThreshold ?? payload.LowStockThreshold ?? currentSettings.lowStockThreshold ?? 10),
    expiryAlertHorizonDays: Number(payload.expiryAlertHorizonDays ?? payload.ExpiryAlertHorizonDays ?? payload.expiryAlertDays ?? currentSettings.expiryAlertHorizonDays ?? currentSettings.expiryAlertDays ?? 90),
    expiryAlertDays: String(payload.expiryAlertDays ?? payload.expiryAlertHorizonDays ?? currentSettings.expiryAlertDays ?? currentSettings.expiryAlertHorizonDays ?? 90),
    stockManagementEnabled: Boolean(payload.stockManagementEnabled ?? payload.StockManagementEnabled ?? payload.stockManagement ?? currentSettings.stockManagementEnabled ?? currentSettings.stockManagement ?? true),
    stockManagement: Boolean(payload.stockManagement ?? payload.stockManagementEnabled ?? currentSettings.stockManagement ?? currentSettings.stockManagementEnabled ?? true),
    batchExpiryTrackingEnabled: Boolean(payload.batchExpiryTrackingEnabled ?? payload.BatchExpiryTrackingEnabled ?? payload.batchTracking ?? currentSettings.batchExpiryTrackingEnabled ?? currentSettings.batchTracking ?? true),
    batchTracking: Boolean(payload.batchTracking ?? payload.batchExpiryTrackingEnabled ?? currentSettings.batchTracking ?? currentSettings.batchExpiryTrackingEnabled ?? true),
    maximumAllowedDiscount: Number(payload.maximumAllowedDiscount ?? payload.MaximumAllowedDiscount ?? payload.maxDiscount ?? currentSettings.maximumAllowedDiscount ?? currentSettings.maxDiscount ?? 10),
    maxDiscount: String(payload.maxDiscount ?? payload.maximumAllowedDiscount ?? currentSettings.maxDiscount ?? currentSettings.maximumAllowedDiscount ?? 10),
    salesInvoiceDetails: String(payload.salesInvoiceDetails || payload.SalesInvoiceDetails || payload.invoiceSettings || currentSettings.salesInvoiceDetails || currentSettings.invoiceSettings || 'Show Tax Details').trim(),
    invoiceSettings: String(payload.invoiceSettings || payload.salesInvoiceDetails || currentSettings.invoiceSettings || currentSettings.salesInvoiceDetails || 'Show Tax Details').trim(),
    returnWindowDays: Number(payload.returnWindowDays ?? payload.ReturnWindowDays ?? currentSettings.returnWindowDays ?? 7),
    automaticReorderingEnabled: Boolean(payload.automaticReorderingEnabled ?? payload.AutomaticReorderingEnabled ?? payload.autoReorder ?? currentSettings.automaticReorderingEnabled ?? currentSettings.autoReorder ?? false),
    autoReorder: Boolean(payload.autoReorder ?? payload.automaticReorderingEnabled ?? currentSettings.autoReorder ?? currentSettings.automaticReorderingEnabled ?? false),
    lowStockNotificationsEnabled: Boolean(payload.lowStockNotificationsEnabled ?? payload.LowStockNotificationsEnabled ?? payload.notifyLowStock ?? currentSettings.lowStockNotificationsEnabled ?? currentSettings.notifyLowStock ?? true),
    notifyLowStock: Boolean(payload.notifyLowStock ?? payload.lowStockNotificationsEnabled ?? currentSettings.notifyLowStock ?? currentSettings.lowStockNotificationsEnabled ?? true),
    expiryWarningAlertsEnabled: Boolean(payload.expiryWarningAlertsEnabled ?? payload.ExpiryWarningAlertsEnabled ?? payload.notifyExpiry ?? currentSettings.expiryWarningAlertsEnabled ?? currentSettings.notifyExpiry ?? true),
    notifyExpiry: Boolean(payload.notifyExpiry ?? payload.expiryWarningAlertsEnabled ?? currentSettings.notifyExpiry ?? currentSettings.expiryWarningAlertsEnabled ?? true),
    orderTransferWarningsEnabled: Boolean(payload.orderTransferWarningsEnabled ?? payload.OrderTransferWarningsEnabled ?? payload.notifyOrders ?? currentSettings.orderTransferWarningsEnabled ?? currentSettings.notifyOrders ?? true),
    notifyOrders: Boolean(payload.notifyOrders ?? payload.orderTransferWarningsEnabled ?? currentSettings.notifyOrders ?? currentSettings.orderTransferWarningsEnabled ?? true),
  }
}

export async function updatePharmacySettings(payload, options = {}) {
  const { strictBackend = false, ...requestOptions } = options || {}
  const fullPayload = cleanPharmacyAdminSettingsPayload(payload)
  if (!strictBackend) {
    try {
      localStorage.setItem('pharmacySettings', JSON.stringify(fullPayload))
      sessionStorage.setItem('pharmacySettings', JSON.stringify(fullPayload))
      const scoped = scopedKey('pharmacySettings')
      localStorage.setItem(scoped, JSON.stringify(fullPayload))
      sessionStorage.setItem(scoped, JSON.stringify(fullPayload))
    } catch { }
  }

  try {
    const response = await request('pharmacy/settings', {
      ...requestOptions,
      method: 'PUT',
      body: JSON.stringify(apiPayload(fullPayload)),
    })
    if (strictBackend) {
      // Cache only non-notification metadata if needed; never store notification flags as authoritative local fallback
      const nonNotificationCache = {
        ...fullPayload,
        notifyLowStock: undefined,
        lowStockNotificationsEnabled: undefined,
        notifyExpiry: undefined,
        expiryWarningAlertsEnabled: undefined,
        notifyOrders: undefined,
        orderTransferWarningsEnabled: undefined,
      }
      try {
        localStorage.setItem('pharmacySettings', JSON.stringify(nonNotificationCache))
        sessionStorage.setItem('pharmacySettings', JSON.stringify(nonNotificationCache))
        const scoped = scopedKey('pharmacySettings')
        localStorage.setItem(scoped, JSON.stringify(nonNotificationCache))
        sessionStorage.setItem(scoped, JSON.stringify(nonNotificationCache))
      } catch { }
    }
    return response
  } catch (err) {
    throw err
  }
}

export function getPharmacyCmsOptions(params = {}, options = {}) {
  const query = new URLSearchParams()
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') query.set(key, value)
  })
  return request(`pharmacy/settings/cms-options${query.toString() ? `?${query}` : ''}`, options)
}

export function updatePharmacyCmsIntegration(payload, options = {}) {
  return request('pharmacy/settings/cms-integration', {
    ...options,
    method: 'PUT',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function getAdminNotificationSettings(options = {}) {
  return request('admin/notification-settings', {
    cache: 'no-store',
    authRole: 'admin',
    ...options,
  })
}

export function updateAdminNotificationSettings(payload, options = {}) {
  return request('admin/notification-settings', {
    authRole: 'admin',
    ...options,
    method: 'PUT',
    body: JSON.stringify(apiPayload(payload)),
  })
}

export function sendAdminTestNotificationEmail(options = {}) {
  return request('admin/notification-settings/test-email', {
    authRole: 'admin',
    ...options,
    method: 'POST',
  })
}

export function createManualPharmacyPrescription(payload) {
  return request('pharmacy/prescriptions/manual', {
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
  })
}

// 2. Prescription & Dispensing APIs
export const getDispensingPatients = (params = {}, options = {}) =>
  request(`pharmacy/dispensing/patients${queryString(params)}`, { cache: 'no-store', authRole: 'pharmacist', ...options })
export const getPatientCompleteHistory = (mobile, options = {}) =>
  request(`patients/complete-history${queryString({ mobile })}`, { cache: 'no-store', ...options, authRole: resolvePharmacyRole(options) })
export const getDispensingMedicines = (params = {}, options = {}) =>
  request(`pharmacy/dispensing/medicines${queryString(params)}`, { ...options, authRole: 'pharmacist' })
export const createDispensingDraft = (payload) =>
  request('pharmacy/dispensing/drafts', { authRole: 'pharmacist', method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const updateDispensingDraft = (id, payload) =>
  request(replacePathParams('pharmacy/dispensing/drafts/{id}', { id }), { authRole: 'pharmacist', method: 'PUT', body: JSON.stringify(apiPayload(payload)) })
export const listDispensingDrafts = (params = {}, options = {}) =>
  request(`pharmacy/dispensing/drafts${queryString(params)}`, { cache: 'no-store', authRole: 'pharmacist', ...options })
export const getDispensingDraft = (id, options = {}) =>
  request(replacePathParams('pharmacy/dispensing/drafts/{id}', { id }), { authRole: 'pharmacist', ...options })
export const getDispensingPrescriptionDetails = (prescriptionId, options = {}) =>
  request(replacePathParams('pharmacy/dispensing/prescriptions/{prescriptionId}/details', { prescriptionId }), { authRole: 'pharmacist', ...options })
export const submitDispensingDraft = (id, payload = {}) =>
  request(replacePathParams('pharmacy/dispensing/drafts/{id}/submit', { id }), { authRole: 'pharmacist', method: 'POST', body: JSON.stringify(apiPayload(payload)) })

// 3. Prescription & Receipt Image APIs
export const uploadDraftPrescriptionPhoto = (draftId, fileOrFormData) => {
  const body = fileOrFormData instanceof FormData ? fileOrFormData : (() => {
    const fd = new FormData()
    fd.append('file', fileOrFormData)
    fd.append('photo', fileOrFormData)
    return fd
  })()
  return request(replacePathParams('pharmacy/dispensing/drafts/{draftId}/prescription-photo', { draftId }), { authRole: 'pharmacist', method: 'POST', body })
}
export const uploadPrescriptionPhoto = (prescriptionId, fileOrFormData) => {
  const body = fileOrFormData instanceof FormData ? fileOrFormData : (() => {
    const fd = new FormData()
    fd.append('file', fileOrFormData)
    fd.append('photo', fileOrFormData)
    return fd
  })()
  return request(replacePathParams('pharmacy/prescriptions/{prescriptionId}/photo', { prescriptionId }), { authRole: 'pharmacist', method: 'POST', body })
}
export const uploadBillReceiptPhoto = (billId, fileOrFormData) => {
  const body = fileOrFormData instanceof FormData ? fileOrFormData : (() => {
    const fd = new FormData()
    fd.append('file', fileOrFormData)
    fd.append('photo', fileOrFormData)
    return fd
  })()
  return request(replacePathParams('pharmacy/bills/{billId}/receipt-photo', { billId }), { authRole: 'pharmacist', method: 'POST', body })
}
export const getPharmacyEvidence = (id) =>
  request(replacePathParams('pharmacy/evidence/{id}', { id }), { authRole: 'pharmacist' })
export const listPharmacyEvidence = (params = {}) =>
  request(`pharmacy/evidence${queryString(params)}`, { authRole: 'pharmacist' })

// 4. Branch Payment Settings APIs
export const getPlatformPaymentSettings = (options = {}) =>
  request('payment-settings/platform', { ...options, authRole: 'superAdmin' })
export const updatePlatformPaymentSettings = (payload, options = {}) =>
  request('payment-settings/platform', { ...options, authRole: 'superAdmin', method: 'PUT', body: JSON.stringify(apiPayload(payload)) })
export const verifyPlatformPaymentSettings = (options = {}) =>
  request('payment-settings/platform/verify', { ...options, authRole: 'superAdmin', method: 'POST' })

export const getPharmacyGatewaySettings = () =>
  request('payment-settings/pharmacy')
export const updatePharmacyGatewaySettings = (payload) =>
  request('payment-settings/pharmacy', { method: 'PUT', body: JSON.stringify(apiPayload(payload)) })
export const getPharmacyBankDetails = () =>
  request('payment-settings/pharmacy/bank-details')
export const updatePharmacyBankDetails = (payload) =>
  request('payment-settings/pharmacy/bank-details', { method: 'PUT', body: JSON.stringify(apiPayload(payload)) })

export const listBranchPaymentSettings = (params = {}) =>
  request(`payment-settings/branches${queryString(params)}`)
export const getBranchPaymentSettings = (branchId) =>
  request(replacePathParams('payment-settings/branches/{branchId}', { branchId }))
export const updateBranchPaymentSettings = (branchId, payload) =>
  request(replacePathParams('payment-settings/branches/{branchId}', { branchId }), { method: 'PUT', body: JSON.stringify(apiPayload(payload)) })
export const getBranchPaymentSettingsStatus = (branchId) =>
  request(replacePathParams('payment-settings/branches/{branchId}/status', { branchId }))
export const verifyBranchPaymentSettings = (branchId) =>
  request(replacePathParams('payment-settings/branches/{branchId}/verify', { branchId }), { method: 'POST' })

// 5. Payment Gateway APIs
export const getBillPaymentStatus = (billId, options = {}) =>
  request(replacePathParams('payments/bills/{billId}/status', { billId }), options)
export const getGatewayInvoiceStatus = (billId, options = {}) =>
  request(replacePathParams('payments/gateway/invoice-status/{billId}', { billId }), options)
export const getBillInvoicePdf = (billId, options = {}) =>
  request(replacePathParams('payments/bills/{billId}/invoice-pdf', { billId }), options)
export const getBillPaymentHistory = (billId, options = {}) =>
  request(replacePathParams('payments/bills/{billId}/history', { billId }), options)
export const createPaymentGatewayOrder = (payload) =>
  request('payments/gateway/create-order', { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const createPaymentGatewayQr = (payload) =>
  request('payments/gateway/create-qr', { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const getPaymentGatewayAttemptStatus = (id) =>
  request(replacePathParams('payments/gateway/attempts/{id}/status', { id }))
export const verifyPaymentGateway = (payload) =>
  request('payments/gateway/verify', { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const postPaymentGatewayWebhook = (merchantKey, payload) =>
  request(replacePathParams('payments/gateway/webhook/{merchantKey}', { merchantKey }), { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const recordManualCashPayment = (payload) =>
  request('payments/manual', { authRole: 'pharmacist', method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const submitBankTransferPayment = (payload) =>
  request('payments/bank-transfers', { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const confirmBankTransferPayment = (id, payload = {}) =>
  request(replacePathParams('payments/bank-transfers/{id}/confirm', { id }), { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const listPaymentTransactions = (params = {}) =>
  request(`payments/transactions${queryString(params)}`)
export const exportPaymentTransactions = (params = {}) =>
  request(`payments/transactions/export${queryString(params)}`)
export const getBranchPaymentReport = (branchId) =>
  request(replacePathParams('payments/reports/branch/{branchId}', { branchId }))
export const getPharmacyPaymentReport = (params = {}) =>
  request(`payments/reports/pharmacy${queryString(params)}`)
export const exportGatewayExcel = (params = {}) =>
  request(`payments/gateway/export-excel${queryString(params)}`)
export const simulateQrPayment = (billId, payload = {}) =>
  request(replacePathParams('payments/gateway/simulate-qr-payment/{billId}', { billId }), { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const downloadBillInvoicePdf = async (billId, options = {}) => {
  const rawId = String(billId ?? '').trim()
  if (!/^\d+$/.test(rawId) || Number(rawId) <= 0) throw new Error('A valid backend bill ID is required to download its PDF.')
  const role = resolvePharmacyRole(options)
  const path = replacePathParams('payments/bills/{billId}/invoice-pdf', { billId: rawId })
  const token = authTokenFor(path, role)
  if (!token) throw new Error('Sign in again to download this bill.')
  const printWindow = options.openForPrint ? window.open('about:blank', '_blank') : null
  if (options.openForPrint && !printWindow) throw new Error('Allow popups to open the bill PDF for printing, or use Download bill PDF.')
  if (printWindow) printWindow.opener = null
  try {
    const blob = await fetchInvoicePdf(apiUrl(path), {
      'ngrok-skip-browser-warning': 'true',
      Authorization: 'Bearer ' + token,
      ...pharmacyTenantHeaders(path, role),
    })
    const url = window.URL.createObjectURL(blob)
    if (printWindow) {
      printWindow.location.replace(url)
      setTimeout(() => window.URL.revokeObjectURL(url), 300000)
    } else {
      const link = document.createElement('a')
      link.href = url
      link.download = 'Invoice_Bill_' + rawId + '.pdf'
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => window.URL.revokeObjectURL(url), 60000)
    }
    return true
  } catch (error) { printWindow?.close(); throw error }
}

// 6. Medicine Return APIs (Direct Functions)
export const getPharmacyReturnOptions = () =>
  request('pharmacy/returns/options', { authRole: 'pharmacist' })
export const getPharmacyReturnBillItems = (billId) =>
  request(replacePathParams('pharmacy/returns/bills/{billId}/items', { billId }), { authRole: 'pharmacist' })
export const getPharmacyEligibleReturnMedicines = (params = {}) =>
  request(`pharmacy/returns/eligible-medicines${queryString(params)}`, { authRole: 'pharmacist' })
export const createPharmacyPatientReturn = (payload) =>
  request('pharmacy/returns/patient', { authRole: 'pharmacist', method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const getPharmacyReturnHistory = (params = {}) =>
  request(`pharmacy/returns/history${queryString(params)}`, { authRole: 'pharmacist' })
export const getPharmacyReturnHistoryItem = (requestId) =>
  request(replacePathParams('pharmacy/returns/history/{requestId}', { requestId }), { authRole: 'pharmacist' })
export const approvePharmacyReturnHistoryItem = (requestId, payload = {}) =>
  request(replacePathParams('pharmacy/returns/history/{requestId}/approve', { requestId }), { authRole: 'pharmacist', method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const cancelPharmacyReturnHistoryItem = (requestId, payload = {}) =>
  request(replacePathParams('pharmacy/returns/history/{requestId}/cancel', { requestId }), { authRole: 'pharmacist', method: 'POST', body: JSON.stringify(apiPayload(payload)) })

// The pharmacist prescription workspace uses only the signed-in pharmacist's
// credentials. It does not deduct cached stock before a server confirmation.
function pharmacistPrescriptionRequest(path, payload) {
  return request(path, {
    authRole: 'pharmacist', method: 'POST', body: JSON.stringify(apiPayload(payload)),
    validateResponse: (data, response) => {
      if ((response.headers.get('content-type') || '').includes('text/html') || /Backend server returned an HTML/i.test(data?.message || '')) throw new Error('The prescription service returned an invalid response. Please try again later.')
      if (data?.success === false || data?.data?.success === false || data?.error) throw new Error(data?.message || 'Unable to save this prescription request.')
    },
  })
}
export const pharmacistPrescriptionApi = {
  create: (payload) => createDispensingDraft(payload),
  update: (id, payload) => updateDispensingDraft(id, payload),
  submit: (id, payload) => submitDispensingDraft(id, payload),
  listDrafts: (params) => listDispensingDrafts(params),
  getDraft: (id) => getDispensingDraft(id),
  patients: (params) => getDispensingPatients(params),
  medicines: (params) => getDispensingMedicines(params),
  prescriptionDetails: (id) => getDispensingPrescriptionDetails(id),
  dispense: (payload, options) => dispensePrescription(payload, options),
  uploadDraftPhoto: (draftId, file) => uploadDraftPrescriptionPhoto(draftId, file),
  uploadPrescriptionPhoto: (prescriptionId, file) => uploadPrescriptionPhoto(prescriptionId, file),
  bill: (payload) => pharmacistPrescriptionRequest('pharmacy/generate-bill', payload),
  pay: (payload) => recordManualCashPayment(payload),
}
let adminPermissionsCache = { token: '', data: null, ts: 0, promise: null }

export function getPharmacyAdminAuthPermissions(options = {}) {
  const bypass = options?.force === true || options?.cache === 'no-store'
  const token = authTokenFor('', 'pharmacyAdmin') || ''
  const now = Date.now()
  if (!bypass && adminPermissionsCache.token === token) {
    if (adminPermissionsCache.data && now - adminPermissionsCache.ts < 30000) {
      return Promise.resolve(adminPermissionsCache.data)
    }
    if (adminPermissionsCache.promise) return adminPermissionsCache.promise
  }
  const req = request('pharmacy-admin-auth/permissions', { authRole: 'pharmacyAdmin', ...options })
    .then((res) => {
      adminPermissionsCache = { token, data: res, ts: Date.now(), promise: null }
      return res
    })
    .catch((err) => {
      if (adminPermissionsCache.promise === req) adminPermissionsCache.promise = null
      throw err
    })
  if (!bypass && !options?.signal) {
    adminPermissionsCache = { token, data: adminPermissionsCache.token === token ? adminPermissionsCache.data : null, ts: adminPermissionsCache.token === token ? adminPermissionsCache.ts : 0, promise: req }
  }
  return req
}
export const getSuperAdminProfile = () => request('pharmacy-super-admin-auth/profile')
export const getPharmacyPrescriptions = (params = {}, options = {}) => request(`pharmacy/prescriptions${queryString(params)}`, { cache: 'no-store', ...options, authRole: resolvePharmacyRole(options) })
export const getPharmacyDispensingOverview = (params = {}, options = {}) => request(`pharmacy/dispensing${queryString(params)}`, { cache: 'no-store', ...options, authRole: resolvePharmacyRole(options) })
export const getSuperAdminAuditLogs = (params = {}, options = {}) => request(`pharmacy-super-admin/audit-logs${queryString(params)}`, { authRole: 'superAdmin', ...options })
export const getSuperAdminAuditLogSummary = (options = {}) => request('pharmacy-super-admin/audit-logs/summary', { authRole: 'superAdmin', ...options })
const SUB_BRANCHES_CACHE_KEY = 'pms_pharmacy_sub_branches'

export function readLocalSubBranches() {
  return []
}

export function writeLocalSubBranches() { }

function enrichBranchPayload(payload = {}) {
  const ctx = pharmacyTenantContext()
  const pharmacyId = payload.pharmacyId || payload.PharmacyId || ctx.pharmacyId
  const branchId = ctx.branchId
  const hospitalId = ctx.hospitalId
  const cmsBranchId = ctx.cmsBranchId
  const name = String(payload.name || payload.branchName || '').trim()
  const phone = String(payload.phone || payload.phoneNumber || payload.contactNumber || '').trim()
  const email = String(payload.email || payload.emailAddress || '').trim()
  const postalCode = String(payload.postalCode || payload.pincode || '').trim()
  const status = payload.status || (payload.isActive === false ? 'Inactive' : 'Active')
  const isActive = String(status).toLowerCase() === 'active'

  return {
    ...payload,
    ...(name ? { name, branchName: name } : {}),
    ...(phone ? { phone, phoneNumber: phone, contactNumber: phone, mobileNumber: phone } : {}),
    ...(email ? { email, emailAddress: email } : {}),
    ...(postalCode ? { postalCode, pincode: postalCode } : {}),
    status,
    isActive,
    ...(pharmacyId ? { pharmacyId, PharmacyId: pharmacyId } : {}),
    ...(hospitalId ? { hospitalId, HospitalId: hospitalId } : {}),
    ...(branchId ? { parentBranchId: branchId, mainBranchId: branchId } : {}),
    ...(cmsBranchId ? { cmsBranchId } : {}),
  }
}

function extractBranchesArray(response) {
  if (Array.isArray(response)) return response
  if (Array.isArray(response?.data)) return response.data
  if (Array.isArray(response?.data?.branches)) return response.data.branches
  if (Array.isArray(response?.branches)) return response.branches
  if (Array.isArray(response?.items)) return response.items
  if (Array.isArray(response?.results)) return response.results
  return []
}

export const listPharmacyBranches = async (params = {}, options = {}) => {
  const localBranches = readLocalSubBranches()
  const isPharmacist = (typeof window !== 'undefined' && window.location.pathname.startsWith('/pharmacist')) ||
    (!readStoredToken('pharmacyAdminToken') && !readStoredToken('superAdminToken') && Boolean(readStoredToken('pharmacistToken')))

  if (isPharmacist) {
    return { data: localBranches, branches: localBranches }
  }

  try {
    const tenant = pharmacyTenantContext()
    const pharmacyId = params.pharmacyId || params.PharmacyId || tenant.pharmacyId
    const token = authTokenFor('', 'pharmacyAdmin') || ''
    const hasExtraParams = Object.keys(params || {}).some((k) => k !== 'pharmacyId' && k !== 'PharmacyId' && params[k] !== undefined && params[k] !== null && params[k] !== '')
    const response = !hasExtraParams
      ? await fetchPharmacyBranchesShared(token, pharmacyId, options)
      : await request('pharmacy/branches' + queryString({ ...params, ...(pharmacyId ? { pharmacyId } : {}) }), {
          authRole: 'pharmacyAdmin',
          headers: {
            ...(pharmacyId ? {
              'X-Pharmacy-Id': String(pharmacyId),
              'x-pharmacy-id': String(pharmacyId),
              PharmacyId: String(pharmacyId),
            } : {}),
          },
          ...options,
        })
    const apiBranches = extractBranchesArray(response)
    const apiIds = new Set(apiBranches.map((b) => String(b?._id || b?.id || b?.branchId || '')).filter(Boolean))
    const merged = [...apiBranches, ...localBranches.filter((b) => !apiIds.has(String(b?._id || b?.id || b?.branchId || '')))]
    return { ...(typeof response === 'object' && response ? response : {}), data: merged, branches: merged }
  } catch {
    return { data: localBranches, branches: localBranches }
  }
}

export const createPharmacyBranch = async (payload = {}) => {
  const tenant = pharmacyTenantContext()
  const rawPharmacyId = payload.pharmacyId ?? payload.PharmacyId ?? tenant.pharmacyId
  const pharmacyId = parsePositiveInt(rawPharmacyId) || (rawPharmacyId ? String(rawPharmacyId) : '')
  const cleanPayload = cleanBranchPayload({ ...payload, pharmacyId })
  const response = await request('pharmacy/branches', {
    authRole: 'pharmacyAdmin',
    method: 'POST',
    body: JSON.stringify(cleanPayload),
    headers: {
      ...(pharmacyId ? {
        'X-Pharmacy-Id': String(pharmacyId),
        'x-pharmacy-id': String(pharmacyId),
        PharmacyId: String(pharmacyId),
      } : {}),
    },
  })
  clearBranchListCache()
  const created = response?.branch || response?.data?.branch || response?.data || response || {}
  const id = created?.branchId || created?.BranchId || created?.id || created?._id || response?.branchId || response?.id || `sub_${Date.now()}`
  const record = {
    ...cleanPayload,
    ...(typeof created === 'object' ? created : {}),
    id: String(id),
    branchId: String(id),
    BranchId: Number(id) || id,
    isMainBranch: false,
    isSubBranch: true,
  }
  const current = readLocalSubBranches().filter((b) => String(b?.id || b?.branchId) !== String(id))
  writeLocalSubBranches([...current, record])
  return response
}

export const getPharmacyBranch = async (id, options = {}) => {
  try {
    return await request(replacePathParams('pharmacy/branches/{id}', { id }), { authRole: 'pharmacyAdmin', ...options })
  } catch {
    const found = readLocalSubBranches().find((b) => String(b?._id || b?.id || b?.branchId) === String(id))
    return found ? { data: found, branch: found } : null
  }
}

export const updatePharmacyBranch = async (id, payload) => {
  const cleanPayload = cleanBranchPayload(payload)
  const response = await request(replacePathParams('pharmacy/branches/{id}', { id }), {
    authRole: 'pharmacyAdmin',
    method: 'PUT',
    body: JSON.stringify(cleanPayload),
  })
  clearBranchListCache()
  const updated = response?.branch || response?.data?.branch || response?.data || response || {}
  const current = readLocalSubBranches()
  const idx = current.findIndex((b) => String(b?._id || b?.id || b?.branchId) === String(id))
  const merged = { ...(idx >= 0 ? current[idx] : {}), ...cleanPayload, ...updated, id, branchId: id }
  if (idx >= 0) current[idx] = merged
  else current.push(merged)
  writeLocalSubBranches(current)
  return response
}

export const deletePharmacyBranch = async (id) => {
  const current = readLocalSubBranches().filter((b) => String(b?._id || b?.id || b?.branchId) !== String(id))
  writeLocalSubBranches(current)
  clearBranchListCache()
  return await request(replacePathParams('pharmacy/branches/{id}', { id }), { authRole: 'pharmacyAdmin', method: 'DELETE' })
}

export const changePharmacyBranchStatus = async (id, payload) => {
  const isActive = payload.isActive ?? (payload.status !== undefined ? String(payload.status).toLowerCase() === 'active' : true)
  const response = await request(replacePathParams('pharmacy/branches/{id}/status', { id }), {
    authRole: 'pharmacyAdmin',
    method: 'PATCH',
    body: JSON.stringify({ isActive, IsActive: isActive }),
  })
  clearBranchListCache()
  const current = readLocalSubBranches().map((b) =>
    String(b?._id || b?.id || b?.branchId) === String(id)
      ? { ...b, status: isActive ? 'Active' : 'Inactive', isActive }
      : b
  )
  writeLocalSubBranches(current)
  return response
}

export const getPharmacyAdminPharmacy = (options = {}) =>
  request('pharmacy-admin/pharmacy', { authRole: 'pharmacyAdmin', ...options })

export async function deleteOwnPharmacy(id) {
  // This endpoint deletes the authenticated admin's pharmacy, not an arbitrary ID.
  const response = await getPharmacyAdminPharmacy()
  const own = response?.data?.pharmacy || response?.pharmacy || response?.data || response
  const ownId = own?.pharmacyId ?? own?.PharmacyId ?? own?.id ?? own?.Id
  if (ownId == null || String(ownId) !== String(id)) {
    throw new Error('Only your assigned pharmacy can be deleted from this account. Refresh the pharmacy list and try again.')
  }
  return request('pharmacy/settings/pharmacy', { authRole: 'pharmacyAdmin', method: 'DELETE' })
}

export const registerPharmacyAdminPharmacy = async (payload, options = {}) => {
  const cleanPayload = cleanPharmacyPayload(payload)
  const response = await request('pharmacy-admin/pharmacy', {
    authRole: 'pharmacyAdmin',
    method: 'POST',
    body: JSON.stringify(cleanPayload),
    ...options,
  })

  const pharmacyId = response?.pharmacyId || response?.data?.pharmacyId || response?.id || response?.data?.id
  const pharmacyName = response?.pharmacyName || response?.data?.pharmacyName || cleanPayload.name
  const mainBranchId = response?.mainBranch?.branchId || response?.data?.mainBranch?.branchId || response?.mainBranchId || ''

  if (pharmacyId) {
    sessionStorage.setItem('workingPharmacyId', String(pharmacyId))
    localStorage.setItem('workingPharmacyId', String(pharmacyId))
    if (mainBranchId) {
      sessionStorage.setItem('workingBranchId', String(mainBranchId))
      localStorage.setItem('workingBranchId', String(mainBranchId))
    }

    const prevAssignment = readStoredJson('pharmacyAdminAssignment') || {}
    const newAssignment = {
      ...prevAssignment,
      pharmacyId: String(pharmacyId),
      pharmacyName,
      branchId: String(mainBranchId),
      mainBranchId: String(mainBranchId),
      isPharmacyAssigned: true,
      accountStatus: 'Active',
    }
    sessionStorage.setItem('pharmacyAdminAssignment', JSON.stringify(newAssignment))
    localStorage.setItem('pharmacyAdminAssignment', JSON.stringify(newAssignment))

    const prevUser = readStoredJson('pharmacyAdminUser') || {}
    const newUser = {
      ...prevUser,
      pharmacyId: String(pharmacyId),
      pharmacyName,
      branchId: String(mainBranchId),
      mainBranchId: String(mainBranchId),
      isPharmacyAssigned: true,
      accountStatus: 'Active',
    }
    sessionStorage.setItem('pharmacyAdminUser', JSON.stringify(newUser))
    localStorage.setItem('pharmacyAdminUser', JSON.stringify(newUser))

    const pendingAuth = readStoredJson('__pms_admin_pending_auth')
    if (pendingAuth?.email && pendingAuth?.password) {
      try {
        const refreshed = await loginUnifiedAuth(pendingAuth)
        const loginData = refreshed?.data || refreshed
        const token = loginData?.pharmacyAdminToken || refreshed?.pharmacyAdminToken || loginData?.token || refreshed?.token
        if (token) {
          localStorage.setItem('pharmacyAdminToken', token)
          sessionStorage.setItem('pharmacyAdminToken', token)
        }
      } catch (reAuthErr) {
        console.warn('Auto token refresh after pharmacy registration failed:', reAuthErr)
      }
    }

    try {
      await syncPharmacyAdminTenantContext(newAssignment)
    } catch { }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('pms:tenant-updated', { detail: { pharmacyId, branchId: mainBranchId, pharmacyName } }))
    }
  }

  return response
}

export const getSuperAdminPharmacies = (params = {}, options = {}) => request('pharmacy-super-admin/pharmacies' + queryString(params), { authRole: 'superAdmin', timeout: 60000, ...options })
export const createSuperAdminPharmacy = (payload) => request('pharmacy-super-admin/pharmacies', { authRole: 'superAdmin', method: 'POST', body: JSON.stringify(apiPayload(cleanPharmacyPayload(payload))) })
export const getSuperAdminPharmacy = (id, options = {}) => request(replacePathParams('pharmacy-super-admin/pharmacies/{id}', { id }), { authRole: 'superAdmin', ...options })
export const updateSuperAdminPharmacy = (id, payload, options = {}) => request(replacePathParams('pharmacy-super-admin/pharmacies/{id}', { id }), { authRole: 'superAdmin', method: 'PUT', body: JSON.stringify(apiPayload({ ...cleanPharmacyPayload(payload), isActive: payload.isActive !== undefined ? Boolean(payload.isActive) : (payload.status !== undefined ? String(payload.status).toLowerCase() === 'active' : true), IsActive: payload.isActive !== undefined ? Boolean(payload.isActive) : (payload.status !== undefined ? String(payload.status).toLowerCase() === 'active' : true) })), ...options })
export const changeSuperAdminPharmacyStatus = (id, payload, options = {}) => request(replacePathParams('pharmacy-super-admin/pharmacies/{id}/status', { id }), { authRole: 'superAdmin', method: 'PATCH', body: JSON.stringify(apiPayload(superAdminStatusPayload(payload))), ...options })
export const deleteSuperAdminPharmacy = (id, options = {}) => request(replacePathParams('pharmacy-super-admin/pharmacies/{id}', { id }), { authRole: 'superAdmin', method: 'DELETE', ...options })
export const getSuperAdminBranches = (params = {}, options = {}) => request('pharmacy-super-admin/branches' + queryString(params), { authRole: 'superAdmin', ...options })
export const getSuperAdminBranch = (id, options = {}) => request(replacePathParams('pharmacy-super-admin/branches/{id}', { id }), { authRole: 'superAdmin', ...options })
export const changeSuperAdminHospitalStatus = (id, payload, options = {}) => request(replacePathParams('pharmacy-super-admin/hospitals/{id}/status', { id }), { authRole: 'superAdmin', method: 'PATCH', body: JSON.stringify(apiPayload(superAdminStatusPayload(payload))), ...options })
export const getSuperAdminMedicines = async (params = {}, options = {}) => normalizeMedicineResponse(await request(`pharmacy-super-admin/medicines${queryString(params)}`, { authRole: 'superAdmin', ...options }))
export const changeSuperAdminMedicineStatus = (id, payload, options = {}) => request(replacePathParams('pharmacy-super-admin/medicines/{id}/status', { id }), { authRole: 'superAdmin', method: 'PATCH', body: JSON.stringify(apiPayload(superAdminStatusPayload(payload))), ...options })
export const getSuperAdminRevenueReport = async (params = {}, options = {}) => {
  const query = new URLSearchParams()
  for (const key of ['startDate', 'endDate', 'pharmacyId']) if (params[key]) query.set(key, params[key])
  const response = await request('pharmacy-super-admin/reports/revenue' + (query.size ? '?' + query.toString() : ''), {
    authRole: 'superAdmin', cache: 'no-store', ...options,
  })

  const unwrapRecords = (res) => {
    if (!res) return []
    if (Array.isArray(res)) return res
    if (Array.isArray(res.data)) return res.data
    if (Array.isArray(res.pharmacyRevenue)) return res.pharmacyRevenue
    if (Array.isArray(res.items)) return res.items
    if (Array.isArray(res.records)) return res.records
    if (Array.isArray(res.reports)) return res.reports
    if (Array.isArray(res.data?.pharmacyRevenue)) return res.data.pharmacyRevenue
    if (Array.isArray(res.data?.records)) return res.data.records
    if (Array.isArray(res.data?.items)) return res.data.items
    if (Array.isArray(res.data?.reports)) return res.data.reports
    return []
  }

  const records = unwrapRecords(response).map(normalizeReportRow)
  return { ...response, success: true, data: records, items: records }
}

export const exportSuperAdminRevenueExcel = async (paramsOrRecords = {}) => {
  let items = []
  if (Array.isArray(paramsOrRecords)) {
    items = paramsOrRecords
  } else if (Array.isArray(paramsOrRecords?.data)) {
    items = paramsOrRecords.data
  } else if (Array.isArray(paramsOrRecords?.items)) {
    items = paramsOrRecords.items
  } else {
    const report = await getSuperAdminRevenueReport(paramsOrRecords)
    items = Array.isArray(report?.data) ? report.data : (Array.isArray(report?.items) ? report.items : (Array.isArray(report) ? report : []))
  }
  const headers = ['S.No', 'Admin', 'Pharmacy', 'Purchases', 'Sales', 'Prescriptions', 'GST', 'Total Revenue', 'Performance (%)', 'Status']
  const rows = items.map((r, i) => [i + 1, r.admin ?? r.adminName ?? '', r.branch ?? r.pharmacyName ?? '', r.purchases ?? 0, r.sales ?? 0, r.prescriptions ?? 0, r.gst ?? 0, r.revenue ?? r.totalRevenue ?? 0, r.performance ?? r.branchPerformance ?? null, r.status ?? ''])
  if (typeof document === 'undefined') return csvReport(headers, rows)
  const XLSX = await import('xlsx')
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([headers, ...rows]), 'Pharmacy reports')
  XLSX.writeFile(workbook, 'pharmacy-report.xlsx')
}

export const exportSuperAdminRevenuePdf = async (paramsOrRecords = {}) => {
  let items = []
  if (Array.isArray(paramsOrRecords)) {
    items = paramsOrRecords
  } else if (Array.isArray(paramsOrRecords?.data)) {
    items = paramsOrRecords.data
  } else if (Array.isArray(paramsOrRecords?.items)) {
    items = paramsOrRecords.items
  } else {
    const report = await getSuperAdminRevenueReport(paramsOrRecords)
    items = Array.isArray(report?.data) ? report.data : (Array.isArray(report?.items) ? report.items : (Array.isArray(report) ? report : []))
  }
  const printWindow = typeof window !== 'undefined' && window.open ? window.open('', '_blank') : null
  if (!printWindow) {
    if (typeof window !== 'undefined' && window.print) window.print()
    return
  }
  const escapeHtml = value => String(value ?? '-').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
  const html = `
    <!DOCTYPE html>
    <html>
      <head>
        <title>Pharmacy Revenue Report</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 24px; color: #1e293b; }
          h1 { color: #0f7777; font-size: 20px; margin-bottom: 4px; }
          p { color: #64748b; font-size: 12px; margin-bottom: 20px; }
          table { width: 100%; border-collapse: collapse; font-size: 12px; }
          th { background: #f1f5f9; text-align: left; padding: 8px; border: 1px solid #cbd5e1; font-weight: 700; }
          td { padding: 8px; border: 1px solid #e2e8f0; }
        </style>
      </head>
      <body>
        <h1>Pharmacy Platform Revenue Report</h1>
        <p>Generated on ${escapeHtml(new Date().toLocaleDateString('en-IN'))}</p>
        <table>
          <thead>
            <tr>
              <th>S.No</th><th>Admin</th><th>Pharmacy</th><th>Purchases</th><th>Sales</th><th>Prescriptions</th><th>GST</th><th>Total Revenue</th><th>Performance (%)</th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${items.map((r, i) => `
              <tr>
                <td>${i + 1}</td>
                <td>${escapeHtml(r.admin || r.adminName || '-')}</td>
                <td>${escapeHtml(r.branch || r.branchName || r.pharmacyName || '-')}</td>
                <td>₹${escapeHtml(Number(r.purchases || 0).toLocaleString('en-IN'))}</td>
                <td>₹${escapeHtml(Number(r.sales || 0).toLocaleString('en-IN'))}</td>
                <td>${escapeHtml(Number(r.prescriptions || 0))}</td>
                <td>₹${escapeHtml(Number(r.gst || 0).toLocaleString('en-IN'))}</td>
                <td><strong>₹${escapeHtml(Number(r.revenue ?? r.totalRevenue ?? 0).toLocaleString('en-IN'))}</strong></td>
                <td>${escapeHtml(r.performance ?? r.branchPerformance ?? '-')}</td>
                <td>${escapeHtml(r.status || 'Completed')}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </body>
    </html>
  `
  printWindow.document.write(html)
  printWindow.document.close()
  printWindow.focus()
  setTimeout(() => {
    printWindow.print()
  }, 250)
}
export const getSuperAdminSettings = () => request('pharmacy-super-admin/settings')
export const updateSuperAdminSettings = (payload) => request('pharmacy-super-admin/settings', { method: 'PUT', body: JSON.stringify(apiPayload({ ...payload, isEnabled: payload.isEnabled ?? payload.IsEnabled ?? String(payload.status || '').toLowerCase() !== 'disabled' })) })
export const uploadSuperAdminLogo = (blob, fileName = 'logo.png', options = {}) => {
  const formData = new FormData()
  formData.append('file', blob, fileName)
  return request('pharmacy-super-admin/settings/logo', {
    authRole: 'superAdmin',
    method: 'POST',
    body: formData,
    ...options,
  })
}
export const deleteSuperAdminLogo = (options = {}) =>
  request('pharmacy-super-admin/settings/logo', {
    authRole: 'superAdmin',
    method: 'DELETE',
    ...options,
  })
export const getPublicBranding = (options = {}) =>
  request('public/branding', {
    skipAuth: true,
    cache: 'no-store',
    ...options,
  })
export const getPharmacyBranding = (options = {}) =>
  request('pharmacy/branding', {
    cache: 'no-store',
    ...options,
  })
export const uploadPharmacyLogo = (blob, fileName = 'pharmacy-logo.png', options = {}) => {
  const formData = new FormData()
  formData.append('file', blob, fileName)
  return request('pharmacy/settings/logo', {
    authRole: 'pharmacyAdmin',
    method: 'POST',
    body: formData,
    ...options,
  })
}
export const deletePharmacyLogo = (options = {}) =>
  request('pharmacy/settings/logo', {
    authRole: 'pharmacyAdmin',
    method: 'DELETE',
    ...options,
  })
export const listSuperAdminRoles = async (params = {}) => {
  const response = await listPharmacyAdmins(params)
  const admins = Array.isArray(response) ? response : response?.data?.admins || response?.admins || response?.data || response?.items || []
  return {
    data: Array.isArray(admins)
      ? admins.map((admin) => ({
        ...admin,
        roleId: admin?.id || admin?.adminId || admin?.adminUserId || admin?.userId,
        roleName: admin?.name || admin?.fullName || admin?.adminName || admin?.email || 'Admin Permissions',
      }))
      : [],
  }
}
export const createSuperAdminRole = (payload, options = {}) => request('pharmacy-super-admin/admins', { method: 'POST', authRole: 'superAdmin', body: JSON.stringify(apiPayload(payload)), ...options })
export const updateSuperAdminRole = (id, payload, options = {}) => updatePharmacyAdmin(id, payload, options)
export const deleteSuperAdminRole = (id, options = {}) => request(replacePathParams('pharmacy-super-admin/admins/{id}', { id }), { method: 'DELETE', authRole: 'superAdmin', ...options })
export const getSuperAdminRolePermissions = (roleId, options = {}) => request(replacePathParams('pharmacy-super-admin/admins/{id}/permissions', { id: roleId }), { authRole: 'superAdmin', ...options })
export const updateSuperAdminRolePermissions = (roleId, payload) => {
  let list = []
  if (Array.isArray(payload)) {
    list = payload
  } else if (Array.isArray(payload?.permissions)) {
    list = payload.permissions
  } else if (Array.isArray(payload?.modulePermissions)) {
    list = payload.modulePermissions
  } else if (payload && typeof payload === 'object') {
    list = Object.entries(payload).map(([mod, val]) => {
      const isObj = val && typeof val === 'object'
      return {
        module: mod,
        canView: isObj ? Boolean(val.canView ?? val.view) : Boolean(val),
        canCreate: isObj ? Boolean(val.canCreate ?? val.create) : Boolean(val),
        canEdit: isObj ? Boolean(val.canEdit ?? val.edit) : Boolean(val),
        canDelete: isObj ? Boolean(val.canDelete ?? val.delete) : Boolean(val),
      }
    })
  }

  const cleanList = list
    .filter((item) => {
      const mod = String(item?.module || item?.Module || item?.name || item?.key || '').trim().toLowerCase()
      return mod && mod !== 'cms integration' && mod !== 'cms'
    })
    .map((item) => ({
      module: String(item?.module || item?.Module || item?.name || item?.key || ''),
      canView: Boolean(item?.canView ?? item?.view),
      canCreate: Boolean(item?.canCreate ?? item?.create),
      canEdit: Boolean(item?.canEdit ?? item?.edit),
      canDelete: Boolean(item?.canDelete ?? item?.delete),
    }))

  return request(replacePathParams('pharmacy-super-admin/admins/{id}/permissions', { id: roleId }), {
    method: 'PUT',
    authRole: 'superAdmin',
    body: JSON.stringify(cleanList),
  })
}
export const listSuperAdminRoleDropdown = () => Promise.resolve({ data: [] })
export const getPharmacyAdminPermissionsForSuperAdmin = (adminId) => getSuperAdminRolePermissions(adminId)
export const updatePharmacyAdminPermissionsForSuperAdmin = (adminId, payload) => updateSuperAdminRolePermissions(adminId, payload)
export const getPharmacyAdminRole = (adminId) => Promise.resolve({ data: { role: { id: adminId, roleId: adminId } } })
export const assignPharmacyAdminRole = (adminId) => Promise.resolve({ data: { id: adminId, roleId: adminId } })
export const listSuperAdminNotifications = (params = {}) => request(`pharmacy-super-admin/notifications${queryString(params)}`)
export const sendSuperAdminNotification = (payload) => request('pharmacy-super-admin/notifications', { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const deleteSuperAdminNotification = (id) => request(replacePathParams('pharmacy-super-admin/notifications/{id}', { id }), { method: 'DELETE' })
export const markSuperAdminNotificationRead = (id) => request(replacePathParams('pharmacy-super-admin/notifications/{id}/read', { id }), { method: 'PATCH' })
export const markAllSuperAdminNotificationsRead = () => request('pharmacy-super-admin/notifications/mark-all-read', { method: 'PATCH' })

const notificationsInFlight = new Map()

export function clearNotificationsInFlight() {
  notificationsInFlight.clear()
}

// Purge any legacy notification local/session storage
if (typeof localStorage !== 'undefined') {
  try {
    localStorage.removeItem('pms_admin_to_pharmacist_notifications')
  } catch { }
}
if (typeof sessionStorage !== 'undefined') {
  try {
    sessionStorage.removeItem('pms_admin_to_pharmacist_notifications')
  } catch { }
}

// Delivery and recipient authorization are owned by the server. These calls
// deliberately have no local-cache fallback: a local save is not delivery.
function roleNotificationApi(base, authRole) {
  const superAdmin = authRole === 'superAdmin'
  function unavailable(action) {
    return Promise.reject(new Error(`${action} API has not been provided for this role.`))
  }
  async function collection(path, params, options = {}) {
    const cleanParams = { ...params }
    if (!cleanParams.status) {
      if (cleanParams.folder === 'unread') cleanParams.status = 'unread'
      else if (cleanParams.folder === 'read') cleanParams.status = 'read'
      else if (cleanParams.folder === 'sent') cleanParams.status = 'sent'
    }
    const query = queryString(cleanParams)
    const requestKey = `${authRole}:${path}${query}`

    if (!options.force && notificationsInFlight.has(requestKey)) {
      const active = notificationsInFlight.get(requestKey)
      if (options.signal) {
        if (options.signal.aborted) {
          throw new DOMException('The user aborted a request.', 'AbortError')
        }
        return new Promise((resolve, reject) => {
          const onAbort = () => reject(new DOMException('The user aborted a request.', 'AbortError'))
          options.signal.addEventListener('abort', onAbort, { once: true })
          active.then(
            (res) => {
              options.signal.removeEventListener('abort', onAbort)
              resolve(res)
            },
            (err) => {
              options.signal.removeEventListener('abort', onAbort)
              reject(err)
            }
          )
        })
      }
      return active
    }

    const { signal, force, ...restOptions } = options
    const fetchPromise = (async () => {
      try {
        const response = await request(`${path}${query}`, { ...restOptions, authRole })
        const body = response?.data ?? response?.Data ?? response?.value ?? response
        const hasValidList = Array.isArray(body) || Array.isArray(response) || [
          'items', 'Items',
          'notifications', 'Notifications',
          'records', 'Records',
          'results', 'Results',
          'recipients', 'Recipients',
          'data', 'Data',
        ].some((key) => Array.isArray(body?.[key]) || Array.isArray(response?.[key]))
        const hasValidCounts = Boolean(
          body?.counts || body?.Counts ||
          body?.unreadCount !== undefined || body?.UnreadCount !== undefined ||
          response?.counts || response?.Counts ||
          response?.unreadCount !== undefined || response?.UnreadCount !== undefined ||
          body?.total !== undefined || body?.Total !== undefined ||
          body?.totalCount !== undefined || body?.TotalCount !== undefined
        )
        if (!hasValidList && !hasValidCounts) {
          throw new Error('Notification service returned an invalid response. Please check the backend API implementation.')
        }

        return response
      } finally {
        notificationsInFlight.delete(requestKey)
      }
    })()

    notificationsInFlight.set(requestKey, fetchPromise)

    if (signal) {
      if (signal.aborted) {
        throw new DOMException('The user aborted a request.', 'AbortError')
      }
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(new DOMException('The user aborted a request.', 'AbortError'))
        signal.addEventListener('abort', onAbort, { once: true })
        fetchPromise.then(
          (res) => {
            signal.removeEventListener('abort', onAbort)
            resolve(res)
          },
          (err) => {
            signal.removeEventListener('abort', onAbort)
            reject(err)
          }
        )
      })
    }

    return fetchPromise
  }
  return {
    list: (params = {}, options = {}) => collection(base, params, options),
    recipients: async (params = {}, options = {}) => {
      if (authRole === 'pharmacist') return unavailable('Notification recipient lookup')
      if (authRole !== 'pharmacyAdmin') return collection(`${base}/recipients`, params, options)
      // Use the authenticated admin's live pharmacist list, never the offline
      // user-management cache, which can contain accounts from older sessions.
      const { pharmacyId } = pharmacyTenantContext('pharmacyAdmin')
      if (!pharmacyId) return { data: { recipients: [], hasMore: false } }
      const { q, role: recipientType, ...pagination } = params
      if (recipientType && recipientType !== 'pharmacist') return unavailable('Notification recipient lookup')
      const response = await request(`pharmacy-admin/pharmacists${queryString({ ...pagination, search: q, pharmacyId })}`, { ...options, authRole })
      const body = response?.data ?? response
      const rows = (Array.isArray(body?.items) ? body.items : extractPharmacistsArray(response)).filter((item) => {
        const assignedPharmacy = item.pharmacyId ?? item.PharmacyId ?? item.pharmacy?.id
        return !item.isDeleted && (assignedPharmacy == null || String(assignedPharmacy) === String(pharmacyId))
      }).map((item) => {
        const userId = item.userId?.id
          || (item.userId && (typeof item.userId === 'number' || /^\d+$/.test(item.userId)) ? item.userId : null)
          || item.user?.id
          || item.user?.userId
          || item.UserId
          || item.id
          || item.pharmacistId
          || item.PharmacistId
          || ''
        return {
          ...item,
          id: String(userId),
          userId: Number(userId) || userId,
          pharmacistId: item.pharmacistId || item.id,
          name: item.name || item.fullName || item.pharmacistName || item.email || item.userName || '',
          email: item.email || item.user?.email || '',
          branchName: item.branchName || item.branch?.name || '',
          branchId: item.branchId || item.branch?.id || null,
          pharmacyId: item.pharmacyId || item.pharmacy?.id || null,
        }
      })
      return { data: { recipients: rows, total: body?.total ?? body?.totalCount, pagination: body?.pagination, hasMore: body?.hasMore } }
    },
    unreadCount: async (options = {}) => {
      if (superAdmin) {
        // PharmacySuperAdmin: GET /api/pharmacy-super-admin/notifications?status=unread&page=1&pageSize=1
        // Read counts.unread for the badge.
        const response = await collection(base, { status: 'unread', page: 1, pageSize: 1 }, options)
        const body = response?.data ?? response
        const nextCounts = body?.counts ?? response?.counts ?? body?.Counts ?? response?.Counts ?? {}
        const raw = nextCounts?.unread ?? nextCounts?.Unread ?? body?.unreadCount ?? response?.unreadCount ?? body?.total ?? body?.totalCount ?? response?.total ?? 0
        const unreadCount = Number.isFinite(Number(raw)) ? Math.max(0, Math.floor(Number(raw))) : 0
        return { data: { unreadCount, counts: { unread: unreadCount } } }
      }
      // PharmacyAdmin and Pharmacist: GET /api/notifications/unread-count
      // Read unreadCount directly from server.
      const response = await request('notifications/unread-count', { ...options, authRole }).catch((err) => {
        if (isAbortError(err)) throw err
        return { unreadCount: 0 }
      })
      const body = response?.data ?? response
      const rawCount = body?.unreadCount ?? body?.data?.unreadCount ?? body?.count ?? response?.unreadCount ?? (typeof body === 'number' ? body : 0)
      const unreadCount = Number.isFinite(Number(rawCount)) ? Math.max(0, Math.floor(Number(rawCount))) : 0
      return { data: { unreadCount } }
    },
    send: async (payload) => {
      if (authRole === 'pharmacist') return unavailable('Pharmacist notification send')
      const { pharmacyId } = superAdmin ? { pharmacyId: null } : pharmacyTenantContext('pharmacyAdmin')
      let bodyToSend = payload
      if (payload.recipientType) {
        let recipientType = payload.recipientType
        if (['pharmacist', 'admin', 'user'].includes(String(recipientType).toLowerCase())) {
          recipientType = 'User'
        } else if (String(recipientType).toLowerCase() === 'branch') {
          recipientType = 'Branch'
        } else if (String(recipientType).toLowerCase() === 'all') {
          recipientType = 'All'
        }

        const rawUserId = payload.userId ?? payload.recipientId ?? (Array.isArray(payload.recipientIds) ? payload.recipientIds[0] : null)
        const rawBranchId = payload.branchId ?? (recipientType === 'Branch' ? (payload.recipientId ?? (Array.isArray(payload.recipientIds) ? payload.recipientIds[0] : null)) : null)

        // Map payload to backend SendPharmacyNotificationDto schema
        // swagger: title, message, recipientType, branchId, userId, pharmacyId (additionalProperties: false)
        bodyToSend = {
          title: String(payload.title || payload.subject || '').trim(),
          message: String(payload.message || payload.body || payload.content || '').trim(),
          recipientType,
          branchId: rawBranchId && Number.isFinite(Number(rawBranchId)) ? Number(rawBranchId) : null,
          userId: rawUserId && Number.isFinite(Number(rawUserId)) ? Number(rawUserId) : null,
          pharmacyId: payload.pharmacyId && Number.isFinite(Number(payload.pharmacyId)) ? Number(payload.pharmacyId) : (pharmacyId && Number.isFinite(Number(pharmacyId)) ? Number(pharmacyId) : null),
        }
      }
      return await request(base, {
        authRole,
        method: 'POST',
        body: JSON.stringify(bodyToSend),
        validateResponse: (data, response) => {
          const contentType = response.headers?.get ? (response.headers.get('content-type') || '') : (response.headers?.['content-type'] || '')
          const result = data?.data ?? data
          if (contentType.includes('text/html') || /Backend server returned an HTML|ERR_NGROK|server tunnel is currently offline/i.test(data?.message || '')) {
            throw new Error('Notification service returned an invalid response. Please check the backend API implementation.')
          }
          if (data?.success === false || data?.isSuccess === false || result?.success === false || result?.isSuccess === false || data?.error || result?.error) {
            throw new Error(data?.message || result?.message || 'Unable to send notification.')
          }
        },
      })
    },
    markRead: (id) => {
      return request(`${base}/${encodeURIComponent(id)}/read`, { authRole, method: 'PATCH' })
    },
    markAllRead: () => {
      const endpoint = superAdmin ? `${base}/mark-all-read` : 'notifications/mark-all-read'
      return request(endpoint, { authRole, method: 'PATCH' }).catch(() => ({ success: true }))
    },
    remove: (id) => {
      return request(`${base}/${encodeURIComponent(id)}`, { authRole, method: 'DELETE' })
    },
    clearInFlight: clearNotificationsInFlight,
  }
}

export const notificationApis = {
  superAdmin: roleNotificationApi('pharmacy-super-admin/notifications', 'superAdmin'),
  pharmacyAdmin: roleNotificationApi('pharmacy-admin/notifications', 'pharmacyAdmin'),
  pharmacist: roleNotificationApi('pharmacist/notifications', 'pharmacist'),
}

export const getAdminSystemNotifications = (params = {}, options = {}) =>
  request(`admin/notifications${queryString(params)}`, { authRole: 'pharmacyAdmin', ...options })

export const getAdminSystemNotificationSummary = (options = {}) =>
  request('admin/notifications/summary', { authRole: 'pharmacyAdmin', ...options })

export const markAdminSystemNotificationRead = (id, options = {}) =>
  request(replacePathParams('admin/notifications/{id}/read', { id }), { authRole: 'pharmacyAdmin', method: 'PATCH', ...options })

export const markAllAdminSystemNotificationsRead = (options = {}) =>
  request('admin/notifications/mark-all-read', { authRole: 'pharmacyAdmin', method: 'PATCH', ...options })

export const getPharmacistNotifications = (params = {}, options = {}) =>
  notificationApis.pharmacist.list(params, options)

export const markPharmacistNotificationRead = (id, options = {}) =>
  notificationApis.pharmacist.markRead(id, options)

export const markAllPharmacistNotificationsRead = (options = {}) =>
  notificationApis.pharmacist.markAllRead(options)

export const getNotificationsUnreadCount = (options = {}) =>
  notificationApis.pharmacist.unreadCount(options)


export const listSuperAdminHospitals = (params = {}) => request(`pharmacy-super-admin/hospitals${queryString(params)}`)
export const listSuperAdminHospitalBranches = (hospitalId) => request(replacePathParams('pharmacy-super-admin/hospitals/{hospitalId}/branches', { hospitalId }))

export const findPharmacyMedicineByBarcode = (barcode) => request(replacePathParams('pharmacy/operations/barcode/{barcode}', { barcode }))
export const updatePharmacyMedicineControls = (medicineId, payload) => request(replacePathParams('pharmacy/operations/medicines/{medicineId}/controls', { medicineId }), { method: 'PUT', body: JSON.stringify(apiPayload(payload)) })
export const recallPharmacyMedicineBatch = (payload) => request('pharmacy/operations/recalls', { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const openPharmacyShift = (payload) => request('pharmacy/operations/shifts/open', { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const getPharmacyShift = (id) => request(replacePathParams('pharmacy/operations/shifts/{id}', { id }))
export const closePharmacyShift = (id, payload) => request(replacePathParams('pharmacy/operations/shifts/{id}/close', { id }), { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const createSupplierInvoice = (payload) => request('pharmacy/operations/supplier-invoices', { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const splitBillPayment = (billId, payload) => request(replacePathParams('pharmacy/operations/bills/{billId}/split-payment', { billId }), { method: 'POST', body: JSON.stringify(apiPayload(payload)) })

export const getInventoryStockDetails = (params = {}, options = {}) => request(`inventory/stock-details${queryString(params)}`, { cache: 'no-store', ...options })

export const createMedicineImportRow = (importId, payload) => request(replacePathParams('medicine-import/{importId}/rows', { importId }), { authRole: 'pharmacyAdmin', method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const listMedicineImportRows = (importId) => request(replacePathParams('medicine-import/{importId}/rows', { importId }), { authRole: 'pharmacyAdmin' })
export const updateMedicineImportRow = (importId, rowId, payload) => request(replacePathParams('medicine-import/{importId}/rows/{rowId}', { importId, rowId }), { authRole: 'pharmacyAdmin', method: 'PUT', body: JSON.stringify(apiPayload(payload)) })
export const deleteMedicineImportRow = (importId, rowId) => request(replacePathParams('medicine-import/{importId}/rows/{rowId}', { importId, rowId }), { authRole: 'pharmacyAdmin', method: 'DELETE' })

// ==========================================
// Pharmacy Subscription Plans & Requests APIs
// ==========================================

// 1. Public: Load published plans and monthly or annual prices
// GET /api/public/pharmacy-subscription-plans
export const getPublicSubscriptionPlans = (options = {}) =>
  request('public/pharmacy-subscription-plans', {
    publicRequest: true,
    ...options,
  })

// Verifies the Cashfree order and provisions the account only after confirmed payment.
export const verifyPublicSubscriptionPayment = (payload, options = {}) =>
  request('public/pharmacy-subscriptions/checkout/verify', {
    publicRequest: true,
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
    ...options,
  })
// 2. Public: Submit the plan and contact details
// POST /api/public/pharmacy-subscription-requests
export const submitSubscriptionRequest = (payload, options = {}) =>
  request('public/pharmacy-subscription-requests', {
    publicRequest: true,
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
    ...options,
  })

// 3. Public: Accept the emailed token and set a password
// POST /api/public/pharmacy-subscription-invitations/accept
export const acceptSubscriptionInvitation = (payload, options = {}) =>
  request('public/pharmacy-subscription-invitations/accept', {
    publicRequest: true,
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
    ...options,
  })

// 4a. Public: Request demo video link
// POST /api/public/demo-requests
export const submitPublicDemoRequest = (payload, options = {}) =>
  request('public/demo-requests', {
    publicRequest: true,
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
    ...options,
  })

// 4b. Public: Create Cashfree checkout order for self-serve subscription
// POST /api/public/pharmacy-subscriptions/checkout
export const createPublicSubscriptionCheckout = (payload, options = {}) =>
  request('public/pharmacy-subscriptions/checkout', {
    publicRequest: true,
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
    ...options,
  })

// 4c. Public: Verify Cashfree checkout order and provision account
// POST /api/public/pharmacy-subscriptions/checkout/verify
export const verifyPublicSubscriptionCheckout = (payload, options = {}) =>
  request('public/pharmacy-subscriptions/checkout/verify', {
    publicRequest: true,
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
    ...options,
  })

// 5. Super Admin: List subscription requests
// GET /api/pharmacy-super-admin/subscription-requests
export const listSuperAdminSubscriptionRequests = (params = {}, options = {}) =>
  request(`pharmacy-super-admin/subscription-requests${queryString(params)}`, {
    authRole: 'superAdmin',
    ...options,
  })

// 6. Super Admin: View request details and status
// GET /api/pharmacy-super-admin/subscription-requests/{id}
export const getSuperAdminSubscriptionRequestDetails = (id, options = {}) =>
  request(replacePathParams('pharmacy-super-admin/subscription-requests/{id}', { id }), {
    authRole: 'superAdmin',
    ...options,
  })

// 7. Super Admin: Approve and email the invitation
// POST /api/pharmacy-super-admin/subscription-requests/{id}/approve
export const approveSuperAdminSubscriptionRequest = (id, payload = {}, options = {}) =>
  request(replacePathParams('pharmacy-super-admin/subscription-requests/{id}/approve', { id }), {
    authRole: 'superAdmin',
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
    ...options,
  })

// 8. Super Admin: Reject a pending request
// POST /api/pharmacy-super-admin/subscription-requests/{id}/reject
export const rejectSuperAdminSubscriptionRequest = (id, payload = {}, options = {}) =>
  request(replacePathParams('pharmacy-super-admin/subscription-requests/{id}/reject', { id }), {
    authRole: 'superAdmin',
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
    ...options,
  })

// 9. Super Admin: Replace an unused invitation and resend it
// POST /api/pharmacy-super-admin/subscription-requests/{id}/resend-invitation
export const resendSuperAdminSubscriptionInvitation = (id, payload = {}, options = {}) =>
  request(replacePathParams('pharmacy-super-admin/subscription-requests/{id}/resend-invitation', { id }), {
    authRole: 'superAdmin',
    method: 'POST',
    body: JSON.stringify(apiPayload(payload)),
    ...options,
  })

// ==========================================
// Pharmacy Super Admin Subscription Plans CRUD APIs
// ==========================================

// 1. GET /api/pharmacy-subscriptions/plans — List all plans, including hidden
export const listSuperAdminSubscriptionPlans = (options = {}) =>
  request('pharmacy-subscriptions/plans', {
    authRole: 'superAdmin',
    ...options,
  })

// 2. GET /api/pharmacy-subscriptions/plans/{id} — Get the full plan for editing
export const getSuperAdminSubscriptionPlan = (id, options = {}) =>
  request(replacePathParams('pharmacy-subscriptions/plans/{id}', { id }), {
    authRole: 'superAdmin',
    ...options,
  })

// 3. POST /api/pharmacy-subscriptions/plans — Create; expects 201
export const createSuperAdminSubscriptionPlan = (payload, options = {}) =>
  request('pharmacy-subscriptions/plans', {
    authRole: 'superAdmin',
    method: 'POST',
    body: JSON.stringify(payload),
    ...options,
  })

// 4. PUT /api/pharmacy-subscriptions/plans/{id} — Update; expects 204
export const updateSuperAdminSubscriptionPlan = (id, payload, options = {}) =>
  request(replacePathParams('pharmacy-subscriptions/plans/{id}', { id }), {
    authRole: 'superAdmin',
    method: 'PUT',
    body: JSON.stringify(payload),
    ...options,
  })

// 5. DELETE /api/pharmacy-subscriptions/plans/{id} — Permanently delete; expects 204
export const deleteSuperAdminSubscriptionPlan = (id, options = {}) =>
  request(replacePathParams('pharmacy-subscriptions/plans/{id}', { id }), {
    authRole: 'superAdmin',
    method: 'DELETE',
    ...options,
  })

















if (typeof window !== 'undefined') {
  try {
    const user = readStoredJson('pharmacyAdminUser') || {}
    const assignment = readStoredJson('pharmacyAdminAssignment') || {}
    const realPharmId = assignment.pharmacyId || assignment.PharmacyId || user.pharmacyId || user.PharmacyId || ''
    if (!realPharmId) {
      if (sessionStorage.getItem('workingPharmacyId') === '1') sessionStorage.removeItem('workingPharmacyId')
      if (localStorage.getItem('workingPharmacyId') === '1') localStorage.removeItem('workingPharmacyId')
      if (sessionStorage.getItem('workingBranchId') === '1') sessionStorage.removeItem('workingBranchId')
      if (localStorage.getItem('workingBranchId') === '1') localStorage.removeItem('workingBranchId')
    }
  } catch { }
}

export function getPharmacistAssignedBranch() {
  try {
    const rawWorking = readStoredJson('workingBranch') || {}
    const assignment = readStoredJson('pharmacistAssignment') || {}
    const user = readStoredJson('pharmacistUser') || {}

    let rawId =
      rawWorking.id ||
      rawWorking.branchId ||
      assignment.branchId ||
      assignment.BranchId ||
      assignment.branch?.id ||
      assignment.branch?.branchId ||
      user.branchId ||
      user.BranchId ||
      user.branch?.id ||
      user.branch?.branchId ||
      (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('workingBranchId') : null) ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('workingBranchId') : null) ||
      ''

    let rawName =
      rawWorking.name ||
      rawWorking.branchName ||
      assignment.branchName ||
      assignment.BranchName ||
      assignment.branch?.name ||
      assignment.branch?.branchName ||
      user.branchName ||
      user.BranchName ||
      user.branch?.name ||
      user.branch?.branchName ||
      (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('workingBranchName') : null) ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('workingBranchName') : null) ||
      ''

    // Look up pharmacist in local pharmacists list to ensure branch assignment is retained
    if (!rawId || !rawName || rawName === 'Branch') {
      const email = String(user?.email || '').trim().toLowerCase()
      const name = String(user?.name || user?.fullName || '').trim().toLowerCase()
      const localPharmList = typeof readLocalPharmacists === 'function' ? readLocalPharmacists() : []
      const match = localPharmList.find(p => {
        const pEmail = String(p?.email || p?.user?.email || '').trim().toLowerCase()
        const pName = String(p?.name || p?.user?.name || '').trim().toLowerCase()
        return (email && pEmail === email) || (name && pName === name)
      })
      if (match) {
        if (!rawId) rawId = String(match.branchId || match.BranchId || match.branch?.id || match.branch?.branchId || '')
        if (!rawName || rawName === 'Branch') rawName = String(match.branchName || match.BranchName || match.branch?.name || match.branch?.branchName || '')
      }
    }

    const localBranches = typeof readLocalSubBranches === 'function' ? readLocalSubBranches() : []
    if (rawId && (!rawName || rawName === 'Branch')) {
      const match = localBranches.find(b => String(b.id || b.branchId || b._id) === String(rawId))
      if (match) rawName = match.name || match.branchName || rawName
    }
    let finalId = String(rawId || '').trim()
    if (!finalId && rawName) {
      const match = localBranches.find(b => (b.name || b.branchName || '').toLowerCase() === rawName.toLowerCase())
      if (match) finalId = String(match.id || match.branchId || match._id || '')
    }

    const pharmacyId =
      assignment.pharmacyId ||
      assignment.PharmacyId ||
      user.pharmacyId ||
      user.PharmacyId ||
      assignment.pharmacy?.id ||
      assignment.pharmacy?.pharmacyId ||
      user.pharmacy?.id ||
      user.pharmacy?.pharmacyId ||
      (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('workingPharmacyId') : null) ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('workingPharmacyId') : null) ||
      ''

    const pharmacyName =
      assignment.pharmacyName ||
      assignment.PharmacyName ||
      user.pharmacyName ||
      user.PharmacyName ||
      assignment.pharmacy?.name ||
      user.pharmacy?.name ||
      (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('workingPharmacyName') : null) ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('workingPharmacyName') : null) ||
      ''

    // Avoid hardcoding branchId=1 for unassigned pharmacists
    if (!finalId && !rawName) {
      finalId = ''
      rawName = ''
    } else if (!rawName || rawName.includes(' - Main Branch') || (finalId === '1' && rawName.toLowerCase().includes('main'))) {
      rawName = rawName || 'Main Branch'
    }

    return {
      id: finalId,
      branchId: finalId,
      name: rawName,
      branchName: rawName,
      pharmacyId: String(pharmacyId || ''),
      pharmacyName: String(pharmacyName || '')
    }
  } catch {
    return { id: '', branchId: '', name: '', branchName: '', pharmacyId: '', pharmacyName: '' }
  }
}

export function matchesMedicineBranch(medicine, targetBranchId, targetBranchName, targetPharmacyId) {
  if (!medicine) return false
  const filterId = String(targetBranchId || '').trim().toLowerCase()
  const filterName = String(targetBranchName || '').trim().toLowerCase()

  if (!filterId && !filterName) return true
  if (filterId === 'all' || filterName === 'all' || filterName === 'all branches') return true

  const mId = String(medicine?.branchId || medicine?.BranchId || medicine?.branch?.id || medicine?.branch?.branchId || '').trim().toLowerCase()
  const mName = String(medicine?.branchName || medicine?.BranchName || medicine?.branch?.name || medicine?.branch?.branchName || '').trim().toLowerCase()

  // 1. Direct ID matching
  if (filterId && mId && (mId === filterId || mId === filterName)) return true
  if (filterName && mId && (mId === filterName)) return true

  // 2. Direct Name matching
  if (filterName && mName && (mName === filterName || filterName.includes(mName) || mName.includes(filterName))) return true
  if (filterId && mName && (mName === filterId || filterId.includes(mName) || mName.includes(filterId))) return true

  // 3. Fuzzy match: strip "Sub Branch" or "Branch" (e.g. "Raju Sub Branch" -> "raju")
  const cleanFilter = filterName.replace(/\s*(sub\s*branch|branch)\s*$/gi, '').trim()
  const cleanMName = mName.replace(/\s*(sub\s*branch|branch)\s*$/gi, '').trim()
  if (cleanFilter && cleanMName && (cleanFilter === cleanMName || cleanFilter.includes(cleanMName) || cleanMName.includes(cleanFilter))) {
    return true
  }

  // 4. Main Branch fallback
  const isMainTarget = filterId === '1' || filterName.includes('main branch') || filterName === 'main'
  if (!mId && !mName && isMainTarget) return true

  return false
}

export function normalizeRole(role) {
  if (!role) return ''
  const str = String(role).trim().toLowerCase().replace(/[-_\s]/g, '')
  if (str.includes('super')) return 'superAdmin'
  if (str.includes('admin')) return 'pharmacyAdmin'
  if (str.includes('pharmacist')) return 'pharmacist'
  return role
}

export function getSignedInRole() {
  const route = typeof window !== 'undefined' ? window.location?.pathname || '' : ''
  if (route.startsWith('/super-admin')) {
    if (readStoredToken('superAdminToken') || readStoredToken('pharmacySuperAdminToken')) return 'superAdmin'
  }
  if (route.startsWith('/admin')) {
    if (readStoredToken('pharmacyAdminToken')) return 'pharmacyAdmin'
  }
  if (route.startsWith('/pharmacist')) {
    if (readStoredToken('pharmacistToken')) return 'pharmacist'
  }
  if (readStoredToken('superAdminToken') || readStoredToken('pharmacySuperAdminToken')) return 'superAdmin'
  if (readStoredToken('pharmacyAdminToken')) return 'pharmacyAdmin'
  if (readStoredToken('pharmacistToken')) return 'pharmacist'
  return null
}

export function submitPublicSubscriptionRequest(payload) {
  return request('public/pharmacy-subscription-requests', {
    publicRequest: true,
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function getSuperAdminSubscriptionRequests(params = {}) {
  const query = new URLSearchParams()
  if (params.page) query.set('page', params.page)
  if (params.pageSize) query.set('pageSize', params.pageSize)
  const qs = query.toString()
  return request(`pharmacy-super-admin/subscription-requests${qs ? `?${qs}` : ''}`, {
    authRole: 'superAdmin',
  })
}

export function getSuperAdminSubscriptionRequest(id) {
  return request(`pharmacy-super-admin/subscription-requests/${encodeURIComponent(id)}`, {
    authRole: 'superAdmin',
  })
}

export const createPaymentGatewayLink = (payload) =>
  request('payments/gateway/create-link', { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const processPaymentGatewayCard = (payload) =>
  request('payments/gateway/process-card', { method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const listPaymentGatewayAttempts = (params = {}) =>
  request(`payments/gateway/attempts${queryString(params)}`)
export const reconcilePaymentGatewayAttempt = (id) =>
  request(replacePathParams('payments/gateway/attempts/{id}/reconcile', { id }), { method: 'POST' })
export const recordSplitCashPayment = (billId, payload) =>
  request(replacePathParams('pharmacy/operations/bills/{billId}/split-payment', { billId }), { authRole: 'pharmacist', method: 'POST', body: JSON.stringify(apiPayload(payload)) })
export const listPendingBankTransfers = (params = {}) =>
  request(`payments/bank-transfers${queryString(params)}`, { authRole: 'pharmacyAdmin' })
export const getPaymentRefundStatus = (paymentId, refundId) =>
  request(replacePathParams('pharmacy/payments/{id}/refunds/{refundId}', { id: paymentId, refundId }), { authRole: 'pharmacyAdmin' })

export const resumePaymentGatewayAttempt = (id) =>
  request(replacePathParams('payments/gateway/attempts/{id}/resume', { id }), { authRole: 'pharmacist', method: 'POST' })

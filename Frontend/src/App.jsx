import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import ToastProvider from './components/ToastProvider'
import { BrandingProvider } from './components/BrandingContext'
import FormValidationGuard from './components/FormValidationGuard'
import ErrorBoundary from './components/ErrorBoundary'
import './components/themeManager'
import { isJwtTokenExpired, readStoredToken } from './config/api'
import { hasPermission, hasPharmacistPermission, readAdminPermissions, readPharmacistPermissions } from './config/permissions'
import './App.css'
import './components/ButtonSystem.css'
import './components/RoleScreenStyles.css'

const CHUNK_RELOAD_STORAGE_KEY = 'pms_chunk_reload_at'
const CHUNK_RELOAD_COOLDOWN_MS = 10000

function isDynamicImportError(error) {
  const message = String(error?.message || error || '')
  return (
    message.includes('Failed to fetch dynamically imported module') ||
    message.includes('Importing a module script failed') ||
    message.includes('error loading dynamically imported module') ||
    error?.name === 'ChunkLoadError'
  )
}

function lazyWithRetry(importer) {
  return lazy(async () => {
    try {
      return await importer()
    } catch (error) {
      if (!isDynamicImportError(error)) throw error

      // Brief retry handles transient Vite dev server restarts (e.g. after vite.config.js edits).
      await new Promise((resolve) => window.setTimeout(resolve, 250))
      try {
        return await importer()
      } catch (retryError) {
        if (!isDynamicImportError(retryError)) throw retryError

        try {
          const lastReload = Number(sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY) || 0)
          const now = Date.now()
          if (!lastReload || now - lastReload > CHUNK_RELOAD_COOLDOWN_MS) {
            sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now))
            window.location.reload()
            return new Promise(() => {})
          }
        } catch {
          // Ignore storage access errors and fall through to ErrorBoundary.
        }
        throw retryError
      }
    }
  })
}

const Login = lazyWithRetry(() => import('./pages/Login'))
const PmsLanding = lazyWithRetry(() => import('./pages/PmsLanding'))
const PlanInquiry = lazyWithRetry(() => import('./pages/PlanInquiry'))
const DemoRequest = lazyWithRetry(() => import('./pages/DemoRequest'))
const AcceptInvitation = lazyWithRetry(() => import('./pages/AcceptInvitation'))
const ForgotPassword = lazyWithRetry(() => import('./pages/ForgotPassword'))
const ResetPassword = lazyWithRetry(() => import('./pages/ResetPassword'))
const VerifyOTP = lazyWithRetry(() => import('./pages/VerifyOTP'))

const SuperAdminDashboard = lazyWithRetry(() => import('./pages/Super Admin/SuperAdminDashboard'))
const UsersPermissions = lazyWithRetry(() => import('./pages/Super Admin/UsersPermissions'))
const Medicines = lazyWithRetry(() => import('./pages/Super Admin/Medicines'))
const SystemSettings = lazyWithRetry(() => import('./pages/Super Admin/SystemSettings'))
const Reports = lazyWithRetry(() => import('./pages/Super Admin/Reports'))
const ActivityLogs = lazyWithRetry(() => import('./pages/Super Admin/Audit Logs'))
const Notifications = lazyWithRetry(() => import('./pages/Super Admin/Notifications'))
const SubscriptionPlans = lazyWithRetry(() => import('./pages/Super Admin/SubscriptionPlans'))
const Admins = lazyWithRetry(() => import('./pages/Super Admin/Admins'))
const SuperAdminProfile = lazyWithRetry(() => import('./pages/Super Admin/SuperAdminProfile'))

const AdminDashboard = lazyWithRetry(() => import('./pages/Admin/AdminDashboard'))
const AdminUsers = lazyWithRetry(() => import('./pages/Admin/Users'))
const AdminRolesPermissions = lazyWithRetry(() => import('./pages/Admin/RolesPermissions'))
const MobilePrescriptionCapture = lazyWithRetry(() => import('./pages/Pharmacist/MobilePrescriptionCapture'))
const AdminMedicines = lazyWithRetry(() => import('./pages/Admin/Medicines'))
const AdminPharmacies = lazyWithRetry(() => import('./pages/Admin/Pharmacies'))
const AdminBranches = lazyWithRetry(() => import('./pages/Admin/Branches'))
const AdminStock = lazyWithRetry(() => import('./pages/Admin/Stock'))
const AdminPrescriptions = lazyWithRetry(() => import('./pages/Admin/Prescriptions'))
const AdminDispensing = lazyWithRetry(() => import('./pages/Admin/Dispensing'))
const AdminExpiryAlerts = lazyWithRetry(() => import('./pages/Admin/ExpiryAlerts'))
const AdminReports = lazyWithRetry(() => import('./pages/Admin/Reports'))
const AdminSettings = lazyWithRetry(() => import('./pages/Admin/Settings'))
const AdminSuppliers = lazyWithRetry(() => import('./pages/Admin/Suppliers'))
const AdminPurchaseOrders = lazyWithRetry(() => import('./pages/Admin/PurchaseOrders'))
const AdminStockTransfers = lazyWithRetry(() => import('./pages/Admin/StockTransfers'))
const AdminNotifications = lazyWithRetry(() => import('./pages/Admin/Notifications'))

const PharmacistDashboard = lazyWithRetry(() => import('./pages/Pharmacist/Dashboard'))
const PharmacistDispensing = lazyWithRetry(() => import('./pages/Pharmacist/Dispensing'))
const DispensingHistory = lazyWithRetry(() => import('./pages/Pharmacist/Dispensing').then((m) => ({ default: m.DispensingHistory })))
const PharmacistMedicines = lazyWithRetry(() => import('./pages/Pharmacist/Medicines'))
const PharmacistBills = lazyWithRetry(() => import('./pages/Pharmacist/Bills'))
const PharmacistReturns = lazyWithRetry(() => import('./pages/Pharmacist/Returns'))
const PharmacistReports = lazyWithRetry(() => import('./pages/Pharmacist/Reports'))
const PharmacistNotifications = lazyWithRetry(() => import('./pages/Pharmacist/Notifications'))
const PharmacistAccountSettings = lazyWithRetry(() => import('./pages/Pharmacist/Settings/AccountSettings'))
const PharmacistSecuritySettings = lazyWithRetry(() => import('./pages/Pharmacist/Settings/SecuritySettings'))
const PharmacistNotificationSettings = lazyWithRetry(() => import('./pages/Pharmacist/Settings/NotificationSettings'))
const PharmacistAppearanceSettings = lazyWithRetry(() => import('./pages/Pharmacist/Settings/AppearanceSettings'))
const PharmacistLanguageSettings = lazyWithRetry(() => import('./pages/Pharmacist/Settings/LanguageSettings'))
const PharmacistDashboardPreferences = lazyWithRetry(() => import('./pages/Pharmacist/Settings/DashboardPreferences'))
const PharmacistAboutSettings = lazyWithRetry(() => import('./pages/Pharmacist/Settings/AboutSettings'))

function RouteLoadingFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        color: '#64748b',
        fontSize: '14px',
        fontWeight: 500,
      }}
    >
      Loading...
    </div>
  )
}

function SuperAdminProtectedRoute({ children }) {
  const token = readStoredToken('superAdminToken') || readStoredToken('pharmacySuperAdminToken')
  if (!token || isJwtTokenExpired(token)) {
    return <Navigate to="/login" replace />
  }
  let invalidRole = false
  try {
    const rawUser = sessionStorage.getItem('superAdminUser') || localStorage.getItem('superAdminUser')
    if (rawUser) {
      const user = JSON.parse(rawUser)
      const role = String(user?.role || '').trim().toLowerCase()
      if (role && !role.includes('super')) {
        invalidRole = true
      }
    }
  } catch {
    // Ignore malformed optional user metadata when token is valid.
  }
  if (invalidRole) {
    return <Navigate to="/login" replace />
  }
  return children
}

function AdminPermissionRoute({ module, children }) {
  const token = readStoredToken('pharmacyAdminToken') || readStoredToken('adminToken') || readStoredToken('pharmacy_admin_token')
  if (!token || isJwtTokenExpired(token)) {
    return <Navigate to="/login" replace />
  }
  if (!module) return children
  const permissions = readAdminPermissions()
  return hasPermission(permissions, module, 'view') ? children : <Navigate to="/admin/dashboard" replace />
}

function PharmacistProtectedRoute({ module = 'Settings', children }) {
  const token = readStoredToken('pharmacistToken')
  if (!token || isJwtTokenExpired(token)) {
    return <Navigate to="/login" replace />
  }
  let invalidRole = false
  try {
    const rawUser = sessionStorage.getItem('pharmacistUser') || localStorage.getItem('pharmacistUser')
    if (rawUser) {
      const user = JSON.parse(rawUser)
      const role = String(user?.role || '').trim().toLowerCase()
      if (role && !role.includes('pharmacist')) {
        invalidRole = true
      }
    }
  } catch {
    // Ignore malformed optional user metadata when token is valid.
  }
  if (invalidRole) {
    return <Navigate to="/login" replace />
  }
  const permissions = readPharmacistPermissions()
  return hasPharmacistPermission(permissions, module, 'view')
    ? children
    : <Navigate to="/pharmacist/dashboard" replace />
}

function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <BrandingProvider>
          <FormValidationGuard />
          <BrowserRouter>
          <Suspense fallback={<RouteLoadingFallback />}>
            <Routes>
            <Route path="/" element={<PmsLanding />} />
            <Route path="/plan-inquiry" element={<PlanInquiry />} />
            <Route path="/request-demo" element={<DemoRequest />} />
            <Route path="/accept-invitation" element={<AcceptInvitation />} />
            <Route path="/invitation/accept" element={<Navigate to="/accept-invitation" replace />} />
            <Route path="/subscribe" element={<Navigate to="/plan-inquiry" replace />} />
            <Route path="/contact" element={<Navigate to="/plan-inquiry" replace />} />
            <Route path="/login" element={<Login />} />
            <Route path="/mobile/prescription-capture" element={<MobilePrescriptionCapture />} />
            <Route path="/super-admin" element={<Navigate to="/super-admin/dashboard" replace />} />
            <Route path="/superadmin" element={<Navigate to="/super-admin/dashboard" replace />} />
            <Route path="/superadmin/dashboard" element={<SuperAdminProtectedRoute><SuperAdminDashboard /></SuperAdminProtectedRoute>} />
            <Route path="/super-admin/dashboard" element={<SuperAdminProtectedRoute><SuperAdminDashboard /></SuperAdminProtectedRoute>} />
            <Route path="/super-admin/admins" element={<SuperAdminProtectedRoute><Admins /></SuperAdminProtectedRoute>} />
            <Route path="/super-admin/clinics/add" element={<Navigate to="/super-admin/dashboard" replace />} />
            <Route path="/super-admin/clinics" element={<Navigate to="/super-admin/dashboard" replace />} />
            <Route path="/super-admin/branches" element={<Navigate to="/super-admin/dashboard" replace />} />
            <Route path="/super-admin/users-permissions" element={<SuperAdminProtectedRoute><UsersPermissions /></SuperAdminProtectedRoute>} />
            <Route path="/super-admin/roles" element={<SuperAdminProtectedRoute><UsersPermissions /></SuperAdminProtectedRoute>} />
            <Route path="/superadmin/roles" element={<SuperAdminProtectedRoute><UsersPermissions /></SuperAdminProtectedRoute>} />
            <Route path="/super-admin/subscription-plans" element={<SuperAdminProtectedRoute><SubscriptionPlans /></SuperAdminProtectedRoute>} />
            <Route path="/super-admin/plans" element={<Navigate to="/super-admin/subscription-plans" replace />} />
            <Route path="/superadmin/plans" element={<Navigate to="/super-admin/subscription-plans" replace />} />
            <Route path="/super-admin/medicines" element={<SuperAdminProtectedRoute><Medicines /></SuperAdminProtectedRoute>} />
            <Route path="/super-admin/system-settings" element={<SuperAdminProtectedRoute><SystemSettings /></SuperAdminProtectedRoute>} />
            <Route path="/superadmin/settings" element={<SuperAdminProtectedRoute><SystemSettings /></SuperAdminProtectedRoute>} />
            <Route path="/super-admin/reports" element={<SuperAdminProtectedRoute><Reports /></SuperAdminProtectedRoute>} />
            <Route path="/super-admin/audit-logs" element={<SuperAdminProtectedRoute><ActivityLogs /></SuperAdminProtectedRoute>} />
            <Route path="/super-admin/activity-logs" element={<Navigate to="/super-admin/audit-logs" replace />} />
            <Route path="/super-admin/notifications" element={<SuperAdminProtectedRoute><Notifications /></SuperAdminProtectedRoute>} />
            <Route path="/profile" element={<SuperAdminProtectedRoute><SuperAdminProfile initialTab="profile" /></SuperAdminProtectedRoute>} />
            <Route path="/change-password" element={<SuperAdminProtectedRoute><SuperAdminProfile initialTab="password" /></SuperAdminProtectedRoute>} />
            <Route path="/super-admin/profile" element={<SuperAdminProtectedRoute><SuperAdminProfile initialTab="profile" /></SuperAdminProtectedRoute>} />
            <Route path="/super-admin/change-password" element={<SuperAdminProtectedRoute><SuperAdminProfile initialTab="password" /></SuperAdminProtectedRoute>} />
            <Route path="/admin" element={<Navigate to="/admin/dashboard" replace />} />
            <Route path="/admin/dashboard" element={<AdminPermissionRoute module="Dashboard"><AdminDashboard /></AdminPermissionRoute>} />
            <Route path="/admin/notifications" element={<AdminPermissionRoute module="Notifications"><AdminNotifications /></AdminPermissionRoute>} />
            <Route path="/admin/users" element={<AdminPermissionRoute module="Users"><AdminUsers /></AdminPermissionRoute>} />
            <Route path="/admin/users/add" element={<AdminPermissionRoute module="Users"><AdminUsers initialAdd={true} /></AdminPermissionRoute>} />
            <Route path="/admin/roles-permissions" element={<AdminPermissionRoute module="Roles & Permissions"><AdminRolesPermissions /></AdminPermissionRoute>} />
            <Route path="/admin/roles" element={<AdminPermissionRoute module="Roles & Permissions"><AdminRolesPermissions /></AdminPermissionRoute>} />
            <Route path="/admin/medicines" element={<AdminPermissionRoute module="Medicines"><AdminMedicines /></AdminPermissionRoute>} />
            <Route path="/admin/pharmacies" element={<AdminPermissionRoute module="Pharmacies"><AdminPharmacies /></AdminPermissionRoute>} />
            <Route path="/admin/branches" element={<AdminPermissionRoute module="Branches"><AdminBranches /></AdminPermissionRoute>} />
            <Route path="/admin/stock" element={<AdminPermissionRoute module="Stock"><AdminStock /></AdminPermissionRoute>} />
            <Route path="/inventory" element={<AdminPermissionRoute module="Stock"><AdminStock initialView="inventory" /></AdminPermissionRoute>} />
            <Route path="/low-stock" element={<AdminPermissionRoute module="Stock"><AdminStock initialView="low" /></AdminPermissionRoute>} />
            <Route path="/near-expiry" element={<AdminPermissionRoute module="Stock"><AdminStock initialView="near" /></AdminPermissionRoute>} />
            <Route path="/out-of-stock" element={<AdminPermissionRoute module="Stock"><AdminStock initialView="out" /></AdminPermissionRoute>} />
            <Route path="/stock-summary" element={<AdminPermissionRoute module="Stock"><AdminStock initialView="summary" /></AdminPermissionRoute>} />
            <Route path="/transactions" element={<AdminPermissionRoute module="Stock"><AdminStock initialView="transactions" /></AdminPermissionRoute>} />
            <Route path="/valuation" element={<AdminPermissionRoute module="Stock"><AdminStock initialView="valuation" /></AdminPermissionRoute>} />
            <Route path="/expired" element={<AdminPermissionRoute module="Stock"><AdminStock initialView="expired" /></AdminPermissionRoute>} />
            <Route path="/admin/suppliers" element={<AdminPermissionRoute module="Suppliers"><AdminSuppliers /></AdminPermissionRoute>} />
            <Route path="/admin/purchase-orders" element={<AdminPermissionRoute module="Purchase Orders"><AdminPurchaseOrders /></AdminPermissionRoute>} />
            <Route path="/admin/stock-transfers" element={<AdminPermissionRoute module="Stock Transfers"><AdminStockTransfers /></AdminPermissionRoute>} />
            <Route path="/admin/prescriptions" element={<AdminPermissionRoute module="Prescriptions"><AdminPrescriptions /></AdminPermissionRoute>} />
            <Route path="/admin/dispensing" element={<AdminPermissionRoute module="Dispensing"><AdminDispensing /></AdminPermissionRoute>} />
            <Route path="/admin/expiry-alerts" element={<AdminPermissionRoute module="Expiry Alerts"><AdminExpiryAlerts /></AdminPermissionRoute>} />
            <Route path="/admin/reports" element={<AdminPermissionRoute module="Reports"><AdminReports /></AdminPermissionRoute>} />
            <Route path="/admin/settings" element={<AdminPermissionRoute module="Settings"><AdminSettings /></AdminPermissionRoute>} />
            <Route path="/admin/profile" element={<AdminPermissionRoute><SuperAdminProfile initialTab="profile" roleType="pharmacy-admin" /></AdminPermissionRoute>} />
            <Route path="/admin/change-password" element={<AdminPermissionRoute><SuperAdminProfile initialTab="password" roleType="pharmacy-admin" /></AdminPermissionRoute>} />
            <Route path="/pharmacist/dashboard" element={<PharmacistProtectedRoute module="Dashboard"><PharmacistDashboard /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/notifications" element={<PharmacistProtectedRoute module="Notifications"><PharmacistNotifications /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/prescriptions" element={<Navigate to="/pharmacist/dispensing" replace />} />
            <Route path="/pharmacist/pending" element={<Navigate to="/pharmacist/dispensing" replace />} />
            <Route path="/pharmacist/dispensing" element={<PharmacistProtectedRoute module="Dispensing"><PharmacistDispensing /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/dispensing/history" element={<PharmacistProtectedRoute module="Dispensing"><DispensingHistory /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/medicines" element={<PharmacistProtectedRoute module="Medicines"><PharmacistMedicines /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/bills" element={<PharmacistProtectedRoute module="Bills"><PharmacistBills /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/payments" element={<Navigate to="/pharmacist/bills" replace />} />
            <Route path="/pharmacist/returns" element={<PharmacistProtectedRoute module="Returns"><PharmacistReturns /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/reports" element={<PharmacistProtectedRoute module="Reports"><PharmacistReports /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/settings" element={<PharmacistProtectedRoute><Navigate to="/pharmacist/settings/account" replace /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/settings/account" element={<PharmacistProtectedRoute><PharmacistAccountSettings /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/settings/security" element={<PharmacistProtectedRoute><PharmacistSecuritySettings /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/settings/notifications" element={<PharmacistProtectedRoute><PharmacistNotificationSettings /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/settings/appearance" element={<PharmacistProtectedRoute><PharmacistAppearanceSettings /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/settings/language" element={<PharmacistProtectedRoute><PharmacistLanguageSettings /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/settings/preferences" element={<PharmacistProtectedRoute><PharmacistDashboardPreferences /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/settings/about" element={<PharmacistProtectedRoute><PharmacistAboutSettings /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/profile" element={<PharmacistProtectedRoute><SuperAdminProfile initialTab="profile" roleType="pharmacist" /></PharmacistProtectedRoute>} />
            <Route path="/pharmacist/change-password" element={<PharmacistProtectedRoute><SuperAdminProfile initialTab="password" roleType="pharmacist" /></PharmacistProtectedRoute>} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/verify-otp" element={<VerifyOTP />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="*" element={<Navigate to="/login" replace />} />
            </Routes>
          </Suspense>
          </BrowserRouter>
        </BrandingProvider>
      </ToastProvider>
    </ErrorBoundary>
  )
}

export default App

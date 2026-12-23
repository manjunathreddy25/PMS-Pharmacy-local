import { useEffect, useMemo, useState } from 'react'
import { Navigate } from 'react-router-dom'
import UserProfileMenu from '../../components/UserProfileMenu'
import ThemeToggle from '../../components/ThemeToggle'
import NotificationBell from '../../components/NotificationBell'
import TopbarNavSearch from '../../components/TopbarNavSearch'
import AdminSidebar from './AdminSidebar'
import { adminNavigation } from './adminNavigation'
import { canonicalModule, hasPermission, normalizePermissions, permissionSource, readAdminPermissions } from '../../config/permissions'
import { getPharmacyAdminAssignmentStatus, getPharmacyAdminAuthPermissions } from '../../config/api'
import './AdminTopbar.css'
import './admin.css'

function Icon({ children }) {
  return <svg className="branch-admin-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">{children}</svg>
}

function readStoredValue(key) {
  const value = sessionStorage.getItem(key) || localStorage.getItem(key)
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function AdminLayout({ activeLabel, title, subtitle, headerAction, children }) {
  const [open, setOpen] = useState(false)
  const [permissions, setPermissions] = useState(readAdminPermissions)
  const user = readStoredValue('pharmacyAdminUser') || {}
  const assignment = readStoredValue('pharmacyAdminAssignment') || {}
  const savedSettings = readStoredValue('pharmacySettings') || {}
  const adminName = user?.name || user?.fullName || user?.email || 'Admin'
  const [hospitalName, setHospitalName] = useState(() => assignment?.hospitalName || assignment?.hospital?.name || 'PMS')
  const [branchName, setBranchName] = useState(() => {
    if (assignment?.pharmacyId && assignment?.pharmacyName) return assignment.pharmacyName
    if (user?.pharmacyId && user?.pharmacyName) return user.pharmacyName
    return 'Admin Console'
  })

  useEffect(() => {
    function handlePermissionsUpdate() {
      setPermissions(readAdminPermissions())
    }
    function handleSettingsLive(e) {
      const detail = e.detail || readStoredValue('pharmacySettings') || {}
      if (detail.pharmacyName) {
        setBranchName(detail.pharmacyName)
      }
      if (detail.hospitalName) {
        setHospitalName(detail.hospitalName)
      }
    }
    window.addEventListener('pms:permissions-updated', handlePermissionsUpdate)
    window.addEventListener('pms:pharmacy-settings-updated', handleSettingsLive)
    window.addEventListener('pms:settings-updated', handleSettingsLive)
    window.addEventListener('storage', handleSettingsLive)
    return () => {
      window.removeEventListener('pms:permissions-updated', handlePermissionsUpdate)
      window.removeEventListener('pms:pharmacy-settings-updated', handleSettingsLive)
      window.removeEventListener('pms:settings-updated', handleSettingsLive)
      window.removeEventListener('storage', handleSettingsLive)
    }
  }, [])

  const visibleNavigation = useMemo(() => adminNavigation.filter((item) => item.label === 'Dashboard' || hasPermission(permissions, item.label, 'view')), [permissions])

  // Re-fetch and persist assignment and permissions on every page load
  useEffect(() => {
    getPharmacyAdminAuthPermissions()
      .then((res) => {
        const permData = res?.data || res || {}
        const backendPerms = permissionSource(res) || permissionSource(permData)
        if (!backendPerms) return
        const normalizedBackend = normalizePermissions(backendPerms)
        const serverModules = new Set(
          (Array.isArray(backendPerms)
            ? backendPerms.map((item) => item?.module || item?.Module || item?.name || item?.key)
            : Object.keys(backendPerms || {})
          ).map((k) => canonicalModule(k)).filter(Boolean)
        )
        const existingPermissions = readAdminPermissions() || {}
        const effectivePermissions = { ...existingPermissions }
        Object.keys(normalizedBackend).forEach((module) => {
          if (serverModules.has(module)) {
            effectivePermissions[module] = normalizedBackend[module]
          }
        })
        for (const store of [sessionStorage, localStorage]) {
          const raw = store.getItem('pharmacyAdminUser')
          if (!raw) continue
          try {
            const parsed = JSON.parse(raw)
            const adminId = parsed?.id || parsed?.adminId || parsed?.adminUserId || parsed?.userId
            const email = String(parsed?.email || '').trim().toLowerCase()
            store.setItem('pharmacyAdminUser', JSON.stringify({
              ...parsed,
              permissions: effectivePermissions,
              modulePermissions: effectivePermissions,
            }))
            for (const key of [adminId ? `pms_admin_permissions_${adminId}` : '', email ? `pms_admin_permissions_${email}` : ''].filter(Boolean)) {
              const cachedRaw = store.getItem(key)
              if (!cachedRaw) continue
              const cachedPerms = normalizePermissions(JSON.parse(cachedRaw))
              const mergedPerms = { ...cachedPerms }
              Object.keys(normalizedBackend).forEach((mod) => {
                if (serverModules.has(mod)) {
                  mergedPerms[mod] = normalizedBackend[mod]
                }
              })
              store.setItem(key, JSON.stringify(mergedPerms))
            }
          } catch {
            // Ignore malformed storage entry
          }
        }
        setPermissions(effectivePermissions)
        window.dispatchEvent(new CustomEvent('pms:permissions-updated'))
      })
      .catch(() => {})

    getPharmacyAdminAssignmentStatus()
      .then((res) => {
        const data = res?.data || res || {}
        const isAssigned = Boolean(data?.isPharmacyAssigned || data?.isAssigned)
        if (!isAssigned) {
          sessionStorage.removeItem('workingPharmacyId')
          localStorage.removeItem('workingPharmacyId')
          sessionStorage.removeItem('workingPharmacyName')
          localStorage.removeItem('workingPharmacyName')
          sessionStorage.removeItem('workingBranchId')
          localStorage.removeItem('workingBranchId')
          const emptyAssignment = { isPharmacyAssigned: false, pharmacyId: '', branchId: '', pharmacyName: '' }
          sessionStorage.setItem('pharmacyAdminAssignment', JSON.stringify(emptyAssignment))
          localStorage.setItem('pharmacyAdminAssignment', JSON.stringify(emptyAssignment))
          setBranchName('Admin Console')
          return
        }
        const existing = readStoredValue('pharmacyAdminAssignment') || {}
        const nestedAssignment = data?.assignment || data?.pharmacyAssignment || data?.assignedPharmacy || data?.tenant || {}
        const pharmacyRecord = data?.pharmacy || nestedAssignment?.pharmacy || nestedAssignment
        const branchRecord = data?.branch || nestedAssignment?.branch || {}
        const rawPharmId = data?.pharmacyId || data?.PharmacyId || data?.assignedPharmacyId || data?.AssignedPharmacyId || pharmacyRecord?.id || pharmacyRecord?.pharmacyId || ''
        const rawBranchId = data?.branchId || data?.BranchId || data?.mainBranchId || branchRecord?.id || branchRecord?.branchId || nestedAssignment?.mainBranchId || ''
        const rawPharmName = data?.pharmacyName || data?.PharmacyName || pharmacyRecord?.name || pharmacyRecord?.pharmacyName || ''
        const pharmacyId = rawPharmId ? String(rawPharmId) : ''
        const branchId = rawBranchId ? String(rawBranchId) : ''
        const pharmacyName = pharmacyId ? rawPharmName : ''
        const merged = { ...existing, ...data, ...(nestedAssignment && typeof nestedAssignment === 'object' ? nestedAssignment : {}), pharmacyId, branchId, pharmacyName, isPharmacyAssigned: Boolean(pharmacyId) }
        sessionStorage.setItem('pharmacyAdminAssignment', JSON.stringify(merged))
        localStorage.setItem('pharmacyAdminAssignment', JSON.stringify(merged))
        if (pharmacyId) {
          sessionStorage.setItem('workingPharmacyId', pharmacyId)
          localStorage.setItem('workingPharmacyId', pharmacyId)
        } else {
          sessionStorage.removeItem('workingPharmacyId')
          localStorage.removeItem('workingPharmacyId')
        }
        if (branchId) {
          sessionStorage.setItem('workingBranchId', branchId)
          localStorage.setItem('workingBranchId', branchId)
        } else {
          sessionStorage.removeItem('workingBranchId')
          localStorage.removeItem('workingBranchId')
        }
        if (pharmacyName) {
          sessionStorage.setItem('workingPharmacyName', pharmacyName)
          localStorage.setItem('workingPharmacyName', pharmacyName)
          setBranchName(pharmacyName)
        } else {
          sessionStorage.removeItem('workingPharmacyName')
          localStorage.removeItem('workingPharmacyName')
          setBranchName('Admin Console')
        }
      })
      .catch(() => {
        const existing = readStoredValue('pharmacyAdminAssignment') || {}
        if (!existing.isPharmacyAssigned) {
          sessionStorage.removeItem('workingPharmacyId')
          localStorage.removeItem('workingPharmacyId')
          sessionStorage.removeItem('workingPharmacyName')
          localStorage.removeItem('workingPharmacyName')
          sessionStorage.removeItem('workingBranchId')
          localStorage.removeItem('workingBranchId')
          setBranchName('Admin Console')
        }
      })
  }, [])
  
  function handleMenuToggle() {
    if (window.innerWidth <= 1024) {
      setOpen(!open)
    } else {
      const shell = document.querySelector('.branch-admin-page')
      if (shell) shell.classList.toggle('sidebar-collapsed')
    }
  }

  if (activeLabel === 'Roles & Permissions' && !hasPermission(permissions, activeLabel, 'view')) {
    return <Navigate to="/admin/dashboard" replace />
  }

  return (
    <div className={`branch-admin-page${open ? ' branch-admin-sidebar-open' : ''}`}>
      <AdminSidebar activeLabel={activeLabel} hospitalName={hospitalName} branchName={branchName} adminName={adminName} />

      <main className="branch-admin-main">
        <header className="branch-admin-header">
          <button className="branch-admin-menu" type="button" onClick={handleMenuToggle} aria-label="Toggle sidebar">
            <Icon><path d="M4 6h16M4 12h16M4 18h16" /></Icon>
          </button>
          
          <TopbarNavSearch
            items={visibleNavigation}
            activeLabel={activeLabel}
            placeholder="Search dashboard, medicines, pharmacists, reports..."
          />

          <div className="header-right-actions">
            <ThemeToggle />
            <NotificationBell role="pharmacyAdmin" path="/admin/notifications" />
            <UserProfileMenu roleType="pharmacy-admin" />
          </div>
        </header>

        {title && activeLabel !== 'Dashboard' ? (
          <section className="reference-heading-card admin-heading-card">
            <div className="reference-heading-accent" />
            <div className="admin-heading-text-wrap">
              <h1>{title}</h1>
              {subtitle ? <p>{subtitle}</p> : null}
            </div>
            {headerAction ? <div className="admin-heading-action">{headerAction}</div> : null}
          </section>
        ) : null}

        <div className={`branch-admin-content${activeLabel === 'Dashboard' ? ' is-dashboard' : ''}`}>
          {children}
        </div>
      </main>
    </div>
  )
}

export default AdminLayout

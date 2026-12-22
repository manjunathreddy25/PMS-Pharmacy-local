import { memo, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { adminNavigation } from './adminNavigation'
import { hasPermission, readAdminPermissions } from '../../config/permissions'
import { useNotificationCount } from '../../services/notificationManager'
import PmsBrandLogo from '../../components/PmsBrandLogo'
import { useBranding } from '../../components/useBranding'
import './AdminSidebar.css'

const AdminSidebarUnreadBadge = memo(function AdminSidebarUnreadBadge() {
  const unreadCount = useNotificationCount('pharmacyAdmin')
  if (unreadCount <= 0) return null
  return <span className="sidebar-unread-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>
})

function getStoredAppName() {
  try {
    const direct = localStorage.getItem('pms_app_name') || sessionStorage.getItem('pms_app_name')
    if (direct) return direct
    const raw = localStorage.getItem('pms_system_settings') || sessionStorage.getItem('pms_system_settings')
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed.appName) return parsed.appName
    }
  } catch { /* ignore storage errors */ }
  return ''
}

function getStoredPharmacyTitle() {
  try {
    const assignment = JSON.parse(localStorage.getItem('pharmacyAdminAssignment') || sessionStorage.getItem('pharmacyAdminAssignment') || '{}')
    const user = JSON.parse(localStorage.getItem('pharmacyAdminUser') || sessionStorage.getItem('pharmacyAdminUser') || '{}')
    if (assignment?.pharmacyId && assignment?.pharmacyName) {
      return assignment.pharmacyName
    }
    if (user?.pharmacyId && user?.pharmacyName) {
      return user.pharmacyName
    }
  } catch { /* ignore storage errors */ }
  return ''
}

function AdminSidebar({ activeLabel, hospitalName = 'PMS', branchName = 'Admin Console' }) {
  const navigate = useNavigate()
  const location = useLocation()
  const branding = useBranding()
  const [localAppName, setLocalAppName] = useState(getStoredAppName)
  const appName = branding?.pharmacyName || branding?.appName || localAppName
  const [currentPharmacyName, setCurrentPharmacyName] = useState(() => getStoredPharmacyTitle() || branchName || 'Admin Console')
  const [permissions, setPermissions] = useState(readAdminPermissions)

  useEffect(() => {
    function handleSettings(e) {
      const updated = e.detail?.appName !== undefined ? e.detail.appName : (typeof e.detail === 'string' ? e.detail : '')
      if (typeof updated === 'string' && updated.trim()) {
        setLocalAppName(updated.trim())
      } else {
        setLocalAppName(getStoredAppName())
      }
    }

    function handlePharmacySettings(e) {
      const detail = e.detail || {}
      if (detail.pharmacyName) {
        setCurrentPharmacyName(detail.pharmacyName)
      } else if (typeof detail === 'string') {
        setCurrentPharmacyName(detail)
      } else {
        const title = getStoredPharmacyTitle()
        if (title) setCurrentPharmacyName(title)
      }
    }

    function handlePermissionsUpdate() {
      setPermissions(readAdminPermissions())
    }

    function handleStorage(e) {
      if (e?.key && !['pms_app_name', 'pms_system_settings', 'pharmacyAdminAssignment', 'pharmacyAdminUser'].includes(e.key)) return
      handleSettings({})
      handlePharmacySettings({})
    }

    window.addEventListener('pms:settings-updated', handleSettings)
    window.addEventListener('pms:settings-updated', handlePharmacySettings)
    window.addEventListener('pms:pharmacy-settings-updated', handlePharmacySettings)
    window.addEventListener('pms:appname-changed', handleSettings)
    window.addEventListener('pms:permissions-updated', handlePermissionsUpdate)
    window.addEventListener('storage', handleStorage)
    return () => {
      window.removeEventListener('pms:settings-updated', handleSettings)
      window.removeEventListener('pms:settings-updated', handlePharmacySettings)
      window.removeEventListener('pms:pharmacy-settings-updated', handlePharmacySettings)
      window.removeEventListener('pms:appname-changed', handleSettings)
      window.removeEventListener('pms:permissions-updated', handlePermissionsUpdate)
      window.removeEventListener('storage', handleStorage)
    }
  }, [])

  const visibleNavigation = useMemo(
    () => adminNavigation.filter((item) =>
      item.label === 'Dashboard' ||
      hasPermission(permissions, item.label, 'view')
    ),
    [permissions]
  )

  return (
    <aside className="branch-admin-sidebar" aria-label="Admin navigation">
      {/* Brand Header */}
      <div className="branch-admin-brand" onClick={() => navigate('/admin/dashboard')} role="button" tabIndex={0}>
        <PmsBrandLogo scope="pharmacy" className="branch-admin-brand-mark" alt={`${appName || hospitalName || 'PMS'} logo`} />
        <div className="branch-admin-brand-copy">
          <strong>{appName || hospitalName || 'PMS'}</strong>
          <small title={currentPharmacyName || branchName || undefined}>Admin Console</small>
        </div>
      </div>

      {/* Main Navigation */}
      <nav className="branch-admin-nav">
        {visibleNavigation.map(({ label, path, icon, color }) => {
          const isActive = activeLabel === label || location.pathname === path
          const isNotification = label === 'Notifications'
          return (
            <button
              type="button"
              className={`branch-admin-nav-link nav-color-${color || 'blue'}${isActive ? ' is-active' : ''}`}
              onClick={() => navigate(path)}
              key={label}
            >
              <span className={`nav-icon-badge badge-${color || 'blue'}`}>
                {icon}
              </span>
              <span className="nav-label">{label}</span>
              {isNotification ? <AdminSidebarUnreadBadge /> : null}
            </button>
          )
        })}
      </nav>
    </aside>
  )
}

export default memo(AdminSidebar)

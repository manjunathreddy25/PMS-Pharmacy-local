import { memo, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { pharmacistNavigation } from './pharmacistNavigation'
import { hasPharmacistPermission, readPharmacistPermissions } from '../../config/permissions'
import { useNotificationCount } from '../../services/notificationManager'
import PmsBrandLogo from '../../components/PmsBrandLogo'
import { useBranding } from '../../components/useBranding'
import '../Admin/AdminSidebar.css'
import './PharmacistSidebar.css'

const PharmacistSidebarUnreadBadge = memo(function PharmacistSidebarUnreadBadge() {
  const unreadCount = useNotificationCount('pharmacist')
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
  } catch { /* Use the default name when stored settings cannot be read. */ }
  return 'PMS'
}

function PharmacistSidebar({ activeLabel, onNavigate }) {
  const navigate = useNavigate()
  const location = useLocation()
  const branding = useBranding()
  const [localAppName, setLocalAppName] = useState(getStoredAppName)
  const appName = branding?.pharmacyName || branding?.appName || localAppName
  const [permissions, setPermissions] = useState(readPharmacistPermissions)

  function goTo(path) {
    navigate(path)
    onNavigate?.()
  }

  useEffect(() => {
    function handleSettings(e) {
      const updated = e.detail?.appName !== undefined ? e.detail.appName : (typeof e.detail === 'string' ? e.detail : '')
      if (typeof updated === 'string' && updated.trim()) {
        setLocalAppName(updated.trim())
      } else {
        setLocalAppName(getStoredAppName())
      }
    }
    window.addEventListener('pms:settings-updated', handleSettings)
    window.addEventListener('pms:appname-changed', handleSettings)

    function handlePermissionsUpdate() {
      setPermissions(readPharmacistPermissions())
    }
    window.addEventListener('pms:permissions-updated', handlePermissionsUpdate)
    window.addEventListener('storage', handlePermissionsUpdate)

    return () => {
      window.removeEventListener('pms:settings-updated', handleSettings)
      window.removeEventListener('pms:appname-changed', handleSettings)
      window.removeEventListener('pms:permissions-updated', handlePermissionsUpdate)
      window.removeEventListener('storage', handlePermissionsUpdate)
    }
  }, [])

  const visibleNavigation = useMemo(
    () => pharmacistNavigation.filter((item) =>
      item.label === 'Dashboard' || item.label === 'Notifications' || item.label === 'Settings' || hasPharmacistPermission(permissions, item.label, 'view')
    ),
    [permissions]
  )

  return (
    <aside className="branch-admin-sidebar pharmacist-sidebar" aria-label="Pharmacist navigation">
      {/* Brand Header */}
      <div className="branch-admin-brand" onClick={() => goTo('/pharmacist/dashboard')} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); goTo('/pharmacist/dashboard') } }} role="button" tabIndex={0}>
        <PmsBrandLogo scope="pharmacy" className="branch-admin-brand-mark" alt={`${appName || 'PMS'} logo`} />
        <div className="branch-admin-brand-copy">
          <strong>{appName || 'PMS'}</strong>
          <small>Pharmacist Console</small>
        </div>
      </div>

      {/* Main Navigation */}
      <nav className="branch-admin-nav">
        {visibleNavigation.map(({ label, path, icon, color }) => {
          const isActive =
            activeLabel === label ||
            location.pathname === path ||
            (path.startsWith('/pharmacist/settings') && location.pathname.startsWith('/pharmacist/settings'))
          const isNotification = label === 'Notifications'
          return (
            <button
              type="button"
              className={`branch-admin-nav-link nav-color-${color || 'blue'}${isActive ? ' is-active' : ''}`}
              onClick={() => goTo(path)}
              aria-current={isActive ? 'page' : undefined}
              key={label}
            >
              <span className={`nav-icon-badge badge-${color || 'blue'}`}>
                {icon}
              </span>
              <span className="nav-label">{label}</span>
              {isNotification ? <PharmacistSidebarUnreadBadge /> : null}
            </button>
          )
        })}
      </nav>

    </aside>
  )
}

export default memo(PharmacistSidebar)

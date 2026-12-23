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

function AdminSidebar({ activeLabel, hospitalName = 'PMS' }) {
  const navigate = useNavigate()
  const location = useLocation()
  const branding = useBranding()
  const [localAppName, setLocalAppName] = useState(getStoredAppName)
  const appName = branding?.pharmacyName || branding?.appName || localAppName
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

    function handlePermissionsUpdate() {
      setPermissions(readAdminPermissions())
    }

    function handleStorage(e) {
      if (e?.key && !['pms_app_name', 'pms_system_settings', 'pharmacyAdminAssignment', 'pharmacyAdminUser'].includes(e.key)) return
      handleSettings({})
    }

    window.addEventListener('pms:settings-updated', handleSettings)
    window.addEventListener('pms:appname-changed', handleSettings)
    window.addEventListener('pms:permissions-updated', handlePermissionsUpdate)
    window.addEventListener('storage', handleStorage)
    return () => {
      window.removeEventListener('pms:settings-updated', handleSettings)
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
      <div
        className="branch-admin-brand"
        onClick={() => navigate('/admin/dashboard')}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate('/admin/dashboard') } }}
        role="button"
        tabIndex={0}
        aria-label="Go to dashboard"
      >
        <PmsBrandLogo
          scope="pharmacy"
          className="branch-admin-brand-mark"
          alt={`${appName || hospitalName || 'PMS'} logo`}
          expandedMaxWidth={190}
          expandedMaxHeight={48}
        />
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

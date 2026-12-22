import { memo, useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { superAdminNavigation } from '../../components/superAdminNavigation'
import { useNotificationCount } from '../../services/notificationManager'
import PmsBrandLogo from '../../components/PmsBrandLogo'
import { useBranding } from '../../components/useBranding'
import './SuperAdminSidebar.css'

const SuperAdminSidebarUnreadBadge = memo(function SuperAdminSidebarUnreadBadge() {
  const unreadCount = useNotificationCount('superAdmin')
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
  return 'PMS'
}

function SuperAdminSidebar({ activeLabel = '' }) {
  const navigate = useNavigate()
  const location = useLocation()
  const branding = useBranding()
  const [localAppName, setLocalAppName] = useState(getStoredAppName)
  const appName = branding?.appName || localAppName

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
    return () => {
      window.removeEventListener('pms:settings-updated', handleSettings)
      window.removeEventListener('pms:appname-changed', handleSettings)
    }
  }, [])

  return (
    <aside className="super-admin-sidebar" aria-label="Super admin navigation">
      <div className="super-admin-brand">
        <PmsBrandLogo
          className="super-admin-brand-mark"
          alt={`${appName || 'PMS'} logo`}
          expandedMaxWidth={190}
          expandedMaxHeight={48}
        />
      </div>

      <nav className="super-admin-nav">
        {superAdminNavigation.map(({ label, path, icon, color }) => {
          const isActive = location.pathname === path || label === activeLabel
          const isNotification = label === 'Notifications'
          return (
            <button
              type="button"
              className={`super-admin-nav-link nav-color-${color || 'blue'}${isActive ? ' is-active' : ''}`}
              onClick={() => navigate(path)}
              key={label}
              title={label}
              aria-label={label}
              aria-current={isActive ? 'page' : undefined}
            >
              <span className={`nav-icon-badge badge-${color || 'blue'}`}>
                {icon}
              </span>
              <span className="nav-label">{label}</span>
              {isNotification ? <SuperAdminSidebarUnreadBadge /> : null}
            </button>
          )
        })}
      </nav>

    </aside>
  )
}

export default memo(SuperAdminSidebar)

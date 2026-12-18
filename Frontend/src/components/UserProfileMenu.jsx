import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { clearApiCaches, logoutPharmacist, logoutPharmacyAdmin, logoutSuperAdmin } from '../config/api'
import './UserProfileMenu.css'

function MenuIcon({ name, size = 20, className = '' }) {
  const paths = {
    chevronDown: <path d="m6 9 6 6 6-6" />,
    chevronRight: <path d="m9 18 6-6-6-6" />,
    user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
    key: <><circle cx="8" cy="15" r="4" /><path d="m11 12 8-8M15 4h4v4" /></>,
    logout: <><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" /><path d="M10 17l5-5-5-5M15 12H3" /></>,
  }

  return <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>
}

function initials(value) {
  const text = String(value || '').trim()
  if (!text) return 'U'
  const parts = text.split(/\s+/).filter(Boolean)
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
}

function readUser(keys) {
  for (const key of keys) {
    const value = sessionStorage.getItem(key) || localStorage.getItem(key)
    if (!value) continue
    try {
      return JSON.parse(value)
    } catch {
      return { email: value }
    }
  }
  return null
}

function getProfile(roleType) {
  if (roleType === 'pharmacist') {
    const user = readUser(['pharmacistUser'])
    const assignment = readUser(['pharmacistAssignment'])
    return {
      name: user?.name || user?.fullName || user?.email || 'Pharmacist',
      email: user?.email || '',
      roleLabel: 'Pharmacist',
      branchName: assignment?.branchName || assignment?.branch?.name || assignment?.pharmacyName || 'Branch',
      profilePath: '/pharmacist/profile',
      passwordPath: '/pharmacist/change-password',
    }
  }

  if (roleType === 'pharmacy-admin') {
    const user = readUser(['pharmacyAdminUser'])
    const assignment = readUser(['pharmacyAdminAssignment'])
    const pendingAuth = readUser(['__pms_admin_pending_auth'])

    const cleanEmail = String(user?.email || pendingAuth?.email || '').trim().toLowerCase()
    let rawName = String(user?.name || user?.fullName || assignment?.adminName || '').trim()
    if (!rawName && cleanEmail) {
      const emailPrefix = cleanEmail.split('@')[0].replace(/[0-9._-]+$/, '')
      rawName = emailPrefix ? emailPrefix.charAt(0).toUpperCase() + emailPrefix.slice(1) : ''
    }
    const displayName = rawName || 'Admin'

    // Auto-heal stored pharmacyAdminUser so stale names like "Raju" or wrong emails are replaced immediately
    if (user && (user.name !== displayName || user.email !== cleanEmail)) {
      try {
        const healedUser = { ...user, name: displayName, email: cleanEmail }
        sessionStorage.setItem('pharmacyAdminUser', JSON.stringify(healedUser))
        localStorage.setItem('pharmacyAdminUser', JSON.stringify(healedUser))
      } catch { /* Storage may be unavailable; retain the resolved profile in memory. */ }
    }

    return {
      name: displayName,
      email: cleanEmail,
      roleLabel: 'Admin',
      branchName: (assignment?.pharmacyId && assignment?.pharmacyName) ? assignment.pharmacyName : '',
      profilePath: '/admin/profile',
      passwordPath: '/admin/change-password',
    }
  }

  const user = readUser(['superAdminUser'])
  return {
    name: user?.name || user?.fullName || user?.email || 'Super Admin',
    email: user?.email || '',
    roleLabel: 'Super Admin',
    branchName: '',
    profilePath: '/profile',
    passwordPath: '/profile?tab=password',
  }
}

function clearRoleSession(roleType) {
  const keys = roleType === 'pharmacist'
    ? ['pharmacistToken', 'pharmacistUser', 'pharmacistAssignment']
    : roleType === 'pharmacy-admin'
    ? ['pharmacyAdminToken', 'pharmacyAdminUser', 'pharmacyAdminAssignment']
    : ['superAdminToken', 'superAdminUser']

  keys.forEach((key) => {
    sessionStorage.removeItem(key)
    localStorage.removeItem(key)
  })
  sessionStorage.removeItem('__pms_admin_pending_auth')
  sessionStorage.removeItem('workingBranchId')
  localStorage.removeItem('workingBranchId')
  sessionStorage.removeItem('workingPharmacyId')
  localStorage.removeItem('workingPharmacyId')
  sessionStorage.removeItem('workingPharmacyName')
  localStorage.removeItem('workingPharmacyName')
  sessionStorage.removeItem('pharmacySettings')
  localStorage.removeItem('pharmacySettings')
}

function UserProfileMenu({ roleType = 'pharmacy-admin', connectionStatus }) {
  const navigate = useNavigate()
  const wrapRef = useRef(null)
  const [open, setOpen] = useState(false)
  const [profile, setProfile] = useState(() => getProfile(roleType))

  useEffect(() => {
    const close = (event) => {
      if (!wrapRef.current?.contains(event.target)) setOpen(false)
    }

    function handleLiveSync() {
      setProfile(getProfile(roleType))
    }

    document.addEventListener('mousedown', close)
    window.addEventListener('pms:pharmacy-settings-updated', handleLiveSync)
    window.addEventListener('pms:settings-updated', handleLiveSync)
    window.addEventListener('storage', handleLiveSync)
    return () => {
      document.removeEventListener('mousedown', close)
      window.removeEventListener('pms:pharmacy-settings-updated', handleLiveSync)
      window.removeEventListener('pms:settings-updated', handleLiveSync)
      window.removeEventListener('storage', handleLiveSync)
    }
  }, [roleType])

  function logout() {
    const tokenKey = roleType === 'pharmacist' ? 'pharmacistToken' : roleType === 'pharmacy-admin' ? 'pharmacyAdminToken' : 'superAdminToken'
    const token = sessionStorage.getItem(tokenKey) || localStorage.getItem(tokenKey)
    // Capture the current session in the request before removing local credentials.
    const revoke = roleType === 'pharmacist' ? logoutPharmacist : roleType === 'pharmacy-admin' ? logoutPharmacyAdmin : logoutSuperAdmin
    if (token) revoke(token).catch(() => {})
    setOpen(false)
    clearRoleSession(roleType)
    clearApiCaches()
    window.dispatchEvent(new CustomEvent('pms:auth-logout', { detail: { roleType } }))
    navigate('/login', { replace: true })
  }

  function goTo(path) {
    setOpen(false)
    navigate(path)
  }

  return (
    <div className="user-profile-wrap" ref={wrapRef}>
      <button className={`user-profile-chip${open ? ' open' : ''}`} type="button" onClick={() => setOpen((value) => !value)} title={profile.name || profile.roleLabel || 'User'}>
        <span className="user-profile-avatar-shell">
          <span className="user-profile-avatar">{initials(profile.name || profile.roleLabel || 'User')}</span>
          <span className="user-profile-online-dot" style={roleType === 'pharmacist' ? { background: connectionStatus === 'Server connected' ? '#10b981' : '#64748b' } : undefined} />
        </span>
        <span className="user-profile-copy">
          <strong>{profile.name}</strong>
          {roleType === 'pharmacist' ? (
            <span style={{ fontSize: '11px', color: connectionStatus === 'Server connected' ? '#10b981' : '#64748b', display: 'flex', alignItems: 'center', gap: '4px', fontWeight: 600 }}>
              <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: connectionStatus === 'Server connected' ? '#10b981' : '#64748b', display: 'inline-block' }} />
              {connectionStatus || 'Pharmacist'}
            </span>
          ) : (
            <em>{profile.roleLabel || 'Admin'}</em>
          )}
        </span>
        <MenuIcon name="chevronDown" size={18} className="user-profile-chevron" />
      </button>

      {/* {open ? (
        <div className="user-profile-dropdown">
          <div className="user-profile-head">
            <span className="user-profile-head-avatar">{initials(profile.name || profile.email)}</span>
            <span className="user-profile-head-copy">
              <strong>{profile.name}</strong>
              <span>{profile.email}</span>
              <em>{profile.roleLabel}</em>
            </span>
          </div>
          {profile.branchName ? <div className="user-profile-branch-switch"><span>Branch</span><strong>{profile.branchName}</strong></div> : null}
          <button type="button" onClick={() => goTo(profile.profilePath)}>
            <span className="user-profile-menu-icon"><MenuIcon name="user" /></span>
            <span className="user-profile-menu-copy"><b>My Profile</b><small>View and edit your profile</small></span>
            <MenuIcon name="chevronRight" size={17} className="user-profile-menu-arrow" />
          </button>
          <button type="button" onClick={() => goTo(profile.passwordPath)}>
            <span className="user-profile-menu-icon"><MenuIcon name="key" /></span>
            <span className="user-profile-menu-copy"><b>Change Password</b><small>Update your password</small></span>
            <MenuIcon name="chevronRight" size={17} className="user-profile-menu-arrow" />
          </button>
          <button type="button" className="danger" onClick={logout}>
            <span className="user-profile-menu-icon danger"><MenuIcon name="logout" /></span>
            <span className="user-profile-menu-copy"><b>Logout</b><small>Sign out from your account</small></span>
          </button>
        </div>
      ) : null} */}


      {open ? (
        <div
          className="user-profile-dropdown hc-pms-profile-dropdown"
          role="menu"
          aria-label="User Profile Menu"
        >
          <button
            type="button"
            className="hc-profile-header"
            onClick={() => goTo(profile.profilePath)}
            title="View Profile"
          >
            <span className="hc-profile-avatar-box">
              <span className="hc-profile-avatar-circle">
                {initials(profile.name || profile.roleLabel || 'User')}
              </span>
              <span className="hc-profile-online-dot" aria-hidden="true" style={roleType === 'pharmacist' ? { background: connectionStatus === 'Server connected' ? '#10b981' : '#64748b' } : undefined} />
            </span>

            <span className="hc-profile-info">
              <strong className="hc-profile-name">
                {profile.name}
              </strong>

              {profile.email ? (
                <span className="hc-profile-email">
                  {profile.email}
                </span>
              ) : null}

              <span className="hc-profile-meta">
                <span className="hc-profile-badge">
                  {profile.roleLabel}
                </span>
                <span className="hc-profile-status" style={roleType === 'pharmacist' ? { color: connectionStatus === 'Server connected' ? '#10b981' : '#64748b' } : undefined}>
                  <span className="hc-profile-status-dot" aria-hidden="true" style={roleType === 'pharmacist' ? { background: connectionStatus === 'Server connected' ? '#10b981' : '#64748b' } : undefined} />
                  {roleType === 'pharmacist' ? (connectionStatus || 'Pharmacist') : 'Online'}
                </span>
              </span>
            </span>
          </button>

          <div className="hc-dropdown-list">
            <button
              type="button"
              role="menuitem"
              className="hc-dropdown-item hc-dropdown-item--profile"
              onClick={() => goTo(profile.profilePath)}
            >
              <span className="hc-hero-circle-badge">
                <MenuIcon name="user" size={16} />
              </span>

              <span className="hc-dropdown-item-content">
                <span className="hc-dropdown-item-title">
                  My Profile
                </span>
              </span>

              <MenuIcon name="chevronRight" size={16} className="hc-dropdown-chevron" />
            </button>

            <button
              type="button"
              role="menuitem"
              className="hc-dropdown-item hc-dropdown-item--security"
              onClick={() => goTo(profile.passwordPath)}
            >
              <span className="hc-hero-circle-badge">
                <MenuIcon name="key" size={16} />
              </span>

              <span className="hc-dropdown-item-content">
                <span className="hc-dropdown-item-title">
                  Change Password
                </span>
              </span>

              <MenuIcon name="chevronRight" size={16} className="hc-dropdown-chevron" />
            </button>

            <div className="hc-dropdown-divider" role="separator" />

            <button
              type="button"
              role="menuitem"
              className="hc-dropdown-item hc-dropdown-item--danger"
              onClick={logout}
            >
              <span className="hc-hero-circle-badge">
                <MenuIcon name="logout" size={16} />
              </span>

              <span className="hc-dropdown-item-content">
                <span className="hc-dropdown-item-title">
                  Logout
                </span>
              </span>
            </button>
          </div>
        </div>
      ) : null}

    </div>
  )
}

export default UserProfileMenu

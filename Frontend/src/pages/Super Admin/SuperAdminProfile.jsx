import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { clearApiCaches, logoutPharmacist, logoutPharmacyAdmin, logoutSuperAdmin } from '../../config/api'
import { clearNotificationCount } from '../../services/notificationManager'
import { hasPermission, readAdminPermissions } from '../../config/permissions'
import SuperAdminSidebar from './SuperAdminSidebar'
import SuperAdminTopbar from './SuperAdminTopbar'
import AdminSidebar from '../Admin/AdminSidebar'
import { adminNavigation } from '../Admin/adminNavigation'
import PharmacistSidebar from '../Pharmacist/PharmacistSidebar'
import { pharmacistNavigation } from '../Pharmacist/pharmacistNavigation'
import TopbarNavSearch from '../../components/TopbarNavSearch'
import UserProfileMenu from '../../components/UserProfileMenu'
import ChangePasswordForm from '../../components/ChangePasswordForm'
import './SuperAdminTopbar.css'
import './SuperAdminProfile.css'

import {
  FaHeartbeat as LuActivity,
  FaArrowLeft as LuArrowLeft,
  FaBell as LuBell,
  FaKey as LuKeyRound,
  FaSignOutAlt as LuLogOut,
  FaEnvelope as LuMail,
  FaPlus as LuPlus,
  FaShieldAlt as LuShieldCheck,
  FaStethoscope as LuStethoscope,
  FaTrash as LuTrash2,
  FaUserCircle as LuUserRound,
} from 'react-icons/fa'

const ALLOWED_PHOTO_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp'])
const ALLOWED_PHOTO_EXT = /\.(jpe?g|png|webp)$/i
const MAX_PHOTO_SIZE_BYTES = 5 * 1024 * 1024 // 5 MB

function readStoredUser(key) {
  const value = sessionStorage.getItem(key) || localStorage.getItem(key)
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return { email: value }
  }
}

export default function SuperAdminProfile({ initialTab = 'profile', roleType = 'super-admin' }) {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const photoInputRef = useRef(null)
  const photoUrlRef = useRef('')
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState('')
  const [photoFileName, setPhotoFileName] = useState('')
  const [photoError, setPhotoError] = useState('')
  const [photoNotice, setPhotoNotice] = useState('')
  const isPharmacyAdmin = roleType === 'pharmacy-admin'
  const isPharmacist = roleType === 'pharmacist'

  useEffect(() => {
    return () => {
      if (photoUrlRef.current) {
        URL.revokeObjectURL(photoUrlRef.current)
        photoUrlRef.current = ''
      }
    }
  }, [])

  function handlePhotoSelect(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    const type = String(file.type || '').toLowerCase()
    const fileName = String(file.name || '')
    const isValidFormat = type ? ALLOWED_PHOTO_TYPES.has(type) : ALLOWED_PHOTO_EXT.test(fileName)
    if (!isValidFormat || (fileName && !ALLOWED_PHOTO_EXT.test(fileName))) {
      setPhotoNotice('')
      setPhotoError('Unsupported file format. Please choose a JPG, JPEG, PNG, or WEBP image.')
      return
    }
    if (file.size > MAX_PHOTO_SIZE_BYTES) {
      setPhotoNotice('')
      setPhotoError('Image is too large. Please select a file smaller than 5 MB.')
      return
    }

    if (photoUrlRef.current) {
      URL.revokeObjectURL(photoUrlRef.current)
    }
    const nextUrl = URL.createObjectURL(file)
    photoUrlRef.current = nextUrl
    setPhotoPreviewUrl(nextUrl)
    setPhotoFileName(fileName)
    setPhotoError('')
    setPhotoNotice('Preview updated. Profile photo upload API is not configured on the backend yet, so this image is preview-only.')
  }

  function handleRemovePhoto() {
    if (photoUrlRef.current) {
      URL.revokeObjectURL(photoUrlRef.current)
      photoUrlRef.current = ''
    }
    setPhotoPreviewUrl('')
    setPhotoFileName('')
    setPhotoError('')
    setPhotoNotice('Profile photo removed. Default initials avatar restored.')
  }

  const tab = searchParams.get('tab') === 'password' ? 'password' : initialTab

  const user = readStoredUser(
    isPharmacist ? 'pharmacistUser' : isPharmacyAdmin ? 'pharmacyAdminUser' : 'superAdminUser'
  )
  const name = user?.name || user?.fullName || (isPharmacist ? 'Pharmacist' : isPharmacyAdmin ? 'Admin' : 'Super Admin')
  const email = user?.email || '—'
  const roleLabel = isPharmacist ? 'Pharmacist' : isPharmacyAdmin ? 'Admin' : 'Super Admin'
  
  const getInitials = (val) => {
    const text = String(val || '').trim()
    if (!text) return 'PH'
    const parts = text.split(/\s+/).filter(Boolean)
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
  }
  const initials = isPharmacist ? getInitials(name) : isPharmacyAdmin ? 'AD' : 'SA'

  const profilePath = isPharmacist ? '/pharmacist/profile' : isPharmacyAdmin ? '/admin/profile' : '/profile'
  const passwordPath = isPharmacist ? '/pharmacist/change-password' : isPharmacyAdmin ? '/admin/change-password' : '/profile?tab=password'

  const profileNavItems = useMemo(() => {
    if (isPharmacist) return pharmacistNavigation
    if (isPharmacyAdmin) {
      const permissions = readAdminPermissions()
      return adminNavigation.filter((item) => item.label === 'Dashboard' || hasPermission(permissions, item.label, 'view'))
    }
    return []
  }, [isPharmacist, isPharmacyAdmin])

  async function logout() {
    const logoutApi = isPharmacist ? logoutPharmacist : isPharmacyAdmin ? logoutPharmacyAdmin : logoutSuperAdmin
    try {
      await logoutApi()
    } catch {
      // Clear local session state even if logout endpoint fails
    }
    const keys = isPharmacyAdmin
      ? ['pharmacyAdminToken', 'pharmacyAdminUser', 'pharmacyAdminAssignment', '__pms_admin_pending_auth', 'workingBranchId', 'workingPharmacyId', 'workingPharmacyName', 'pharmacySettings']
      : isPharmacist
      ? ['pharmacistToken', 'pharmacistUser', 'pharmacistAssignment', 'workingBranchId', 'workingPharmacyId', 'workingPharmacyName', 'pharmacySettings']
      : ['superAdminToken', 'superAdminUser', 'pharmacySuperAdminToken', 'workingBranchId', 'workingPharmacyId', 'workingPharmacyName']

    keys.forEach((key) => {
      sessionStorage.removeItem(key)
      localStorage.removeItem(key)
    })
    clearApiCaches()
    clearNotificationCount(isPharmacist ? 'pharmacist' : isPharmacyAdmin ? 'pharmacyAdmin' : 'superAdmin')
    window.dispatchEvent(new CustomEvent('pms:auth-logout'))
    navigate('/login')
  }

  // return (
  //   <div className={`profile-page${isPharmacyAdmin || isPharmacist ? ' profile-admin-shell' : ' profile-super-admin-shell'}${sidebarOpen ? ' sidebar-open' : ''}`}>
  //     {isPharmacyAdmin || isPharmacist ? (
  //       <aside className="profile-sidebar">
  //         <div className="profile-brand">
  //           <b>+</b>
  //           <div>
  //             <strong>PMS</strong>
  //             <small>{roleLabel} Console</small>
  //           </div>
  //         </div>
  //         <nav className="profile-side-nav">
  //           <button type="button" className={tab === 'profile' ? 'active' : ''} onClick={() => { setTab('profile'); navigate(profilePath) }}>
  //             <LuUserRound size={18} />
  //             <span>My Profile</span>
  //           </button>
  //           <button type="button" className={tab === 'password' ? 'active' : ''} onClick={() => { setTab('password'); navigate(passwordPath) }}>
  //             <LuLock size={18} />
  //             <span>Change Password</span>
  //           </button>
  //           <button type="button" className="danger-text" onClick={logout}>
  //             <LuLogOut size={18} />
  //             <span>Logout</span>
  //           </button>
  //         </nav>
  //         <div className="sidebar-user-card">
  //           <div className="sidebar-user-avatar-wrap">
  //             <span className="sidebar-user-avatar">{initials}</span>
  //             <span className="sidebar-user-status-dot" />
  //           </div>
  //           <strong>{name}</strong>
  //           <small>{roleLabel}</small>
  //           <span className="status-text">🟢 Online</span>
  //         </div>
  //       </aside>
  //     ) : (
  //       <SuperAdminSidebar activeLabel="" />
  //     )}
  return (
    <div className={`profile-page profile-super-admin-shell${!isPharmacyAdmin && !isPharmacist ? ' role-super-admin' : ''}${sidebarOpen ? ' sidebar-open' : ''}`}>

      {isPharmacist ? (
        <PharmacistSidebar activeLabel="" />
      ) : isPharmacyAdmin ? (
        <AdminSidebar activeLabel="" />
      ) : (
        <SuperAdminSidebar activeLabel="" />
      )}

      <main className="profile-main">
        {isPharmacyAdmin || isPharmacist ? (
          <header className="profile-topbar">
            <TopbarNavSearch
              items={profileNavItems}
              placeholder={isPharmacist ? 'Search dashboard, pending, dispensing, reports...' : 'Search dashboard, medicines, pharmacists, reports...'}
              formClassName="super-admin-topbar-search"
              iconClassName="super-admin-icon"
              dropdownClassName="super-admin-topbar-results"
            />
            <button
              className="profile-bell"
              type="button"
              onClick={() => navigate(isPharmacist ? '/pharmacist/notifications' : '/admin/notifications')}
              aria-label="View notifications"
            >
              <LuBell size={21} strokeWidth={1.8} />
            </button>
            <UserProfileMenu roleType={roleType} />
          </header>
        ) : (
          <SuperAdminTopbar onMenu={() => setSidebarOpen((value) => !value)} />
        )}

        {/* CMS PROFILE UI - layout only. Existing routes/APIs/password logic remain unchanged. */}
        <div className="profile-content-wrap">
          <div className="profile-top-actions">
            <button type="button" className="profile-back-btn" onClick={() => navigate(isPharmacist ? '/pharmacist/dashboard' : isPharmacyAdmin ? '/admin/dashboard' : '/super-admin/dashboard')} aria-label="Go back" title="Return to previous screen">
              <LuArrowLeft size={16} />
              <span>Back</span>
            </button>
          </div>

          <section className="profile-hero">
            <div className="profile-hero-avatar-wrap">
              <div className={`profile-hero-avatar${photoPreviewUrl ? ' has-photo' : ''}`}>
                {photoPreviewUrl ? (
                  <img src={photoPreviewUrl} alt={`${name} profile`} className="profile-hero-avatar-img" />
                ) : (
                  initials
                )}
              </div>
              <input
                ref={photoInputRef}
                type="file"
                accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                hidden
                aria-label="Choose profile picture"
                onChange={handlePhotoSelect}
              />
              <button
                type="button"
                className="profile-avatar-upload-btn"
                onClick={() => photoInputRef.current?.click()}
                aria-label={photoPreviewUrl ? 'Change profile picture' : 'Upload profile picture'}
                title={photoPreviewUrl ? 'Change profile picture' : 'Upload profile picture'}
              >
                <LuPlus size={11} />
              </button>
            </div>

            <div className="profile-hero-info">
              <div className="profile-hero-top-tag">
                <span className="profile-med-cross-tag">
                  <LuShieldCheck size={12} />
                  Hospital Staff Profile
                </span>
                <span className="profile-station-status">
                  <span className="status-pulse-dot" />
                  Station Active
                </span>
              </div>
              <h2>{name}</h2>
              <p className="profile-hero-email">
                <LuMail size={13} />
                {email}
              </p>
              {(photoPreviewUrl || photoError || photoNotice) ? (
                <div className="profile-photo-meta">
                  {photoPreviewUrl ? (
                    <button
                      type="button"
                      className="profile-avatar-remove-btn"
                      onClick={handleRemovePhoto}
                    >
                      <LuTrash2 size={11} />
                      <span>Remove Photo</span>
                    </button>
                  ) : null}
                  {photoError ? (
                    <span className="profile-photo-msg is-error" role="alert">{photoError}</span>
                  ) : photoNotice ? (
                    <span className="profile-photo-msg is-notice" role="status">
                      {photoNotice}{photoFileName ? ` (${photoFileName})` : ''}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="profile-hero-ecg" aria-hidden="true">
              <svg viewBox="0 0 200 24" className="profile-ecg-svg" preserveAspectRatio="none">
                <path d="M0,12 L45,12 L52,12 L58,3 L64,19 L70,5 L76,14 L82,12 L138,12 L144,3 L150,19 L156,6 L162,14 L168,12 L200,12" fill="none" stroke="rgba(13, 148, 136, 0.45)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="82" cy="12" r="2.5" fill="#0d9488" className="profile-ecg-runner" />
              </svg>
            </div>
          </section>

          <div className="profile-layout">
            <aside className="profile-tabs">
              <div className="profile-tabs-header">
                <LuActivity size={14} />
                <span>Staff Controls</span>
              </div>

              <button type="button" className={`profile-tab-btn ${tab === 'profile' ? 'active' : ''}`} onClick={() => navigate(profilePath)} title="View staff medical profile">
                <LuStethoscope size={18} />
                <span className="profile-tab-text">
                  <strong>My Profile</strong>
                  <small>Clinical ID &amp; Credentials</small>
                </span>
              </button>

              <button type="button" className={`profile-tab-btn ${tab === 'password' ? 'active' : ''}`} onClick={() => navigate(passwordPath)} title="Update access password">
                <LuKeyRound size={18} />
                <span className="profile-tab-text">
                  <strong>Change Password</strong>
                  <small>Security &amp; HIPAA Vault</small>
                </span>
              </button>

              <button type="button" className="profile-tab-btn danger" onClick={logout} title="End current clinical session">
                <LuLogOut size={18} />
                <span className="profile-tab-text">
                  <strong>Logout</strong>
                  <small>End Hospital Session</small>
                </span>
              </button>
            </aside>

            <div className="profile-panel">
              {tab === 'profile' ? (
                <div className="profile-view-screen">
                  <div className="profile-panel-header">
                    <div className="profile-panel-title-wrap">
                      <div className="profile-panel-icon-badge">
                        <LuStethoscope size={20} />
                      </div>
                      <div>
                        <h3>Staff Medical Credentials</h3>
                        <p>Verified hospital profile and station assignments</p>
                      </div>
                    </div>
                    <span className="profile-verified-badge">
                      <LuShieldCheck size={13} />
                      Verified Staff
                    </span>
                  </div>

                  <div className="profile-info-grid">
                    <div className="profile-info-card card--email">
                      <div className="profile-card-instrument-badge"><LuMail size={22} /></div>
                      <div className="profile-card-content">
                        <span className="profile-card-label">Official Email</span>
                        <strong className="profile-card-value">{email}</strong>
                        <em className="profile-card-subtag">Primary Communication Channel</em>
                      </div>
                    </div>

                    <div className="profile-info-card card--role">
                      <div className="profile-card-instrument-badge"><LuShieldCheck size={22} /></div>
                      <div className="profile-card-content">
                        <span className="profile-card-label">Clinical Role</span>
                        <strong className="profile-card-value">{roleLabel}</strong>
                        <em className="profile-card-subtag">Authorized Medical Access</em>
                      </div>
                    </div>

                    <div className="profile-info-card card--name">
                      <div className="profile-card-instrument-badge"><LuUserRound size={22} /></div>
                      <div className="profile-card-content">
                        <span className="profile-card-label">Staff Full Name</span>
                        <strong className="profile-card-value">{name}</strong>
                        <em className="profile-card-subtag">Licensed Healthcare Personnel</em>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <ChangePasswordForm roleType={roleType} />
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  )
}

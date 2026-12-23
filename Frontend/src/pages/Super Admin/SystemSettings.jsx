import { useEffect, useRef, useState } from 'react'
import {
  getSuperAdminSettings,
  updateSuperAdminSettings,
  getPlatformPaymentSettings,
  updatePlatformPaymentSettings,
  verifyPlatformPaymentSettings,
} from '../../config/api'
import { useToast } from '../../components/ToastProvider'
import { DefaultPmsLogoIcon } from '../../components/PmsBrandLogo'
import {
  LOGO_META_STORAGE_KEY,
  LOGO_UPDATED_EVENT,
  analyzeImageContentBounds,
  computeLogoLayout,
  loadAppLogo,
  removeAppLogo,
  saveAppLogo,
  validateAndPrepareLogoFile,
} from '../../services/appLogoStorage'
import { LANGUAGES, setLanguage, useLanguage } from '../../i18n/language'
import SuperAdminSidebar from './SuperAdminSidebar'
import SuperAdminTopbar from './SuperAdminTopbar'
import './SystemSettings.css'

const initialSettings = {
  appName: '',
  currency: 'INR',
  timezone: 'Asia/Kolkata',
  status: 'Enabled',
  configurationNotes: '',
  smtpHost: '',
  smtpPort: '',
  senderName: '',
  senderEmail: '',
  smtpUsername: '',
  smtpPassword: '',
  smsProvider: '',
  smsConfigurationName: '',
  smsSenderId: '',
  smsApiKey: '',
  smsApiSecret: '',
  paymentGateway: '',
  paymentConfigurationName: '',
  merchantId: '',
  publicKey: '',
  secretKey: '',
  paymentMode: 'Test',
  paymentApiKey: '',
}

function sanitizeLocalSettings(raw = {}) {
  const {
    smtpPassword: _smtpPassword,
    smsApiKey: _smsApiKey,
    smsApiSecret: _smsApiSecret,
    secretKey: _secretKey,
    paymentApiKey: _paymentApiKey,
    ...safe
  } = raw || {}
  return safe
}

function getStoredLocalSettings() {
  try {
    const raw = localStorage.getItem('pms_system_settings') || sessionStorage.getItem('pms_system_settings')
    const storedName = localStorage.getItem('pms_app_name') || sessionStorage.getItem('pms_app_name')
    const parsed = raw ? sanitizeLocalSettings(JSON.parse(raw)) : {}
    return {
      ...initialSettings,
      ...parsed,
      ...(storedName ? { appName: storedName } : {}),
    }
  } catch {
    return initialSettings
  }
}

function unwrap(response) {
  return response?.data?.settings || response?.data?.configuration || response?.settings || response?.configuration || response?.data || response || {}
}

function isSettingsConcurrencyConflict(error) {
  const message = String(error?.message || error || '').toLowerCase()
  return message.includes('expected to affect') || message.includes('optimistic concurrency') || message.includes('data may have been modified or deleted')
}

function SettingsIcon({ name }) {
  const paths = {
    general: <><circle cx="12" cy="12" r="3" /><path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.9 4.9 7 7m10 10 2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1" /></>,
    email: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m4 7 8 6 8-6" /></>,
    sms: <><path d="M5 5h14v11H8l-3 3V5Z" /><path d="M8 9h8M8 12h5" /></>,
    payment: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 9h18M7 14h3" /></>,
    appName: <><rect x="5" y="4" width="14" height="16" rx="2" /><path d="M8 8h8M8 12h5M8 16h8" /></>,
    timezone: <><circle cx="12" cy="12" r="8" /><path d="M12 7v5l3 2" /></>,
    currency: <><circle cx="12" cy="12" r="8" /><path d="M15 9c-.5-.7-1.4-1-2.5-1-1.4 0-2.5.8-2.5 2s1 1.7 2.5 2c1.5.3 2.5 1 2.5 2s-1.1 2-2.5 2c-1.1 0-2-.3-2.5-1M12 6v12" /></>,
    status: <><circle cx="12" cy="12" r="8" /><path d="m8.5 12 2.2 2.2 4.8-5" /></>,
    notes: <><path d="M5 4h14v16H5z" /><path d="M8 8h8M8 12h8M8 16h5" /></>,
    logo: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="m21 15-4.5-4.5L7 20" /></>,
    save: <><path d="M5 4h12l2 2v14H5z" /><path d="M8 4v6h8V4M8 20v-6h8v6" /></>,
  }
  return <span className={`settings-icon settings-icon-${name}`} aria-hidden="true"><svg viewBox="0 0 24 24" fill="none">{paths[name] || paths.general}</svg></span>
}

function SystemSettings() {
  const { showToast } = useToast()
  const language = useLanguage()
  const [settings, setSettings] = useState(getStoredLocalSettings)
  const [tab, setTab] = useState(() => {
    try {
      const requested = new URLSearchParams(window?.location?.search || '').get('tab')
      if (requested && ['general', 'email', 'sms', 'payment', 'language'].includes(requested)) {
        return requested
      }
    } catch { /* ignore query string parse errors */ }
    return 'general'
  })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [showPlatformSecret, setShowPlatformSecret] = useState(false)
  const [platformPayment, setPlatformPayment] = useState({ environment: 'Test', cashfreeAppId: '', cashfreeSecretKey: '' })
  const [platformBankDetails, setPlatformBankDetails] = useState({ accountHolder: '', bankName: '', accountNumber: '', ifsc: '', branchCity: '', upiVpa: '' })
  const [platformBankConfigured, setPlatformBankConfigured] = useState(false)
  const [platformBankMaskedAccount, setPlatformBankMaskedAccount] = useState('')
  const [platformCredentialsConfigured, setPlatformCredentialsConfigured] = useState(false)
  const [platformPaymentLoading, setPlatformPaymentLoading] = useState(false)
  const [platformPaymentVerifying, setPlatformPaymentVerifying] = useState(false)
  const [showSmtpPassword, setShowSmtpPassword] = useState(false)
  const [showSmsApiKey, setShowSmsApiKey] = useState(false)
  const [savedLogo, setSavedLogo] = useState(null)
  const [pendingLogo, setPendingLogo] = useState(null)
  const [previewMetricsState, setPreviewMetricsState] = useState({ url: '', data: null })
  const [logoError, setLogoError] = useState('')
  const [logoBusy, setLogoBusy] = useState(false)
  const logoInputRef = useRef(null)
  const logoUrlsRef = useRef({ saved: '', pending: '' })

  useEffect(() => {
    let active = true
    const logoUrls = logoUrlsRef.current
    async function syncSavedLogo() {
      const stored = await loadAppLogo()
      if (!active) return
      if (!stored?.blob) {
        if (logoUrls.saved) {
          URL.revokeObjectURL(logoUrls.saved)
          logoUrls.saved = ''
        }
        setSavedLogo(null)
        return
      }
      const url = URL.createObjectURL(stored.blob)
      if (logoUrls.saved) {
        URL.revokeObjectURL(logoUrls.saved)
      }
      logoUrls.saved = url
      setSavedLogo({
        fileName: stored.fileName || 'custom-logo',
        mimeType: stored.mimeType || '',
        size: stored.size || stored.blob.size || 0,
        width: stored.width || 0,
        height: stored.height || 0,
        url,
      })
    }
    syncSavedLogo()
    function handleStorage(event) {
      if (event?.key && event.key !== LOGO_META_STORAGE_KEY) return
      syncSavedLogo()
    }
    window.addEventListener(LOGO_UPDATED_EVENT, syncSavedLogo)
    window.addEventListener('storage', handleStorage)
    return () => {
      active = false
      window.removeEventListener(LOGO_UPDATED_EVENT, syncSavedLogo)
      window.removeEventListener('storage', handleStorage)
      if (logoUrls.saved) {
        URL.revokeObjectURL(logoUrls.saved)
        logoUrls.saved = ''
      }
      if (logoUrls.pending) {
        URL.revokeObjectURL(logoUrls.pending)
        logoUrls.pending = ''
      }
    }
  }, [])

  useEffect(() => {
    if (tab !== 'payment') return undefined
    let active = true
    setPlatformPaymentLoading(true)
    setError('')
    getPlatformPaymentSettings()
      .then((response) => {
        if (!active) return
        const profile = unwrap(response)
        setPlatformPayment({
          environment: profile.environment === 'Live' ? 'Live' : 'Test',
          cashfreeAppId: profile.cashfreeAppId || '',
          cashfreeSecretKey: '',
        })
        setPlatformCredentialsConfigured(Boolean(profile.credentialsConfigured))
        const bank = profile.bankDetails || {}
        setPlatformBankConfigured(Boolean(bank.configured))
        setPlatformBankMaskedAccount(bank.maskedAccountNumber || '')
        setPlatformBankDetails({
          accountHolder: bank.accountHolder || '',
          bankName: bank.bankName || '',
          accountNumber: '',
          ifsc: bank.ifsc || '',
          branchCity: bank.branchCity || '',
          upiVpa: bank.upiVpa || '',
        })
      })
      .catch((requestError) => {
        if (active) setError(requestError?.message || 'Could not load the platform Cashfree configuration.')
      })
      .finally(() => { if (active) setPlatformPaymentLoading(false) })
    return () => { active = false }
  }, [tab])

  useEffect(() => {
    let active = true
    async function loadSettings() {
      setLoading(true)
      setError('')
      try {
        const response = await getSuperAdminSettings()
        const unwrapped = unwrap(response)
        if (active) {
          setSettings((current) => {
            const merged = { ...current, ...unwrapped }
            // If backend had no appName or empty, preserve the local appName
            if (!unwrapped.appName && current.appName) {
              merged.appName = current.appName
            }
            // Sync non-secret preferences to local storage
            try {
              const safeSettings = sanitizeLocalSettings(merged)
              localStorage.setItem('pms_system_settings', JSON.stringify(safeSettings))
              if (merged.appName) {
                localStorage.setItem('pms_app_name', merged.appName)
              }
            } catch { /* ignore storage errors */ }
            return merged
          })
        }
      } catch {
        if (active) {
          // If backend fails, fallback to local settings
          const local = getStoredLocalSettings()
          setSettings(local)
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    loadSettings()
    return () => { active = false }
  }, [])

  function update(field, value) {
    setSettings((current) => {
      const next = { ...current, [field]: value }
      if (field === 'appName') {
        try {
          localStorage.setItem('pms_app_name', value)
          sessionStorage.setItem('pms_app_name', value)
        } catch { /* ignore storage errors */ }
        // Broadcast live change so sidebar updates instantly while typing or editing
        window.dispatchEvent(new CustomEvent('pms:appname-changed', { detail: value }))
        if (value) {
          document.title = `${value} - Admin Console`
        }
      }
      return next
    })
    setFeedback('')
  }

  async function saveSettings(event) {
    event.preventDefault()
    if (tab === 'payment') {
      setSaving(true)
      setError('')
      setFeedback('')
      try {
        const response = await updatePlatformPaymentSettings({
          environment: platformPayment.environment,
          cashfreeAppId: platformPayment.cashfreeAppId.trim(),
          cashfreeSecretKey: platformPayment.cashfreeSecretKey.trim() || null,
          bankDetails: (platformBankConfigured || Object.values(platformBankDetails).some((value) => String(value || '').trim())) ? {
            ...platformBankDetails,
            accountHolder: platformBankDetails.accountHolder.trim(),
            bankName: platformBankDetails.bankName.trim(),
            accountNumber: platformBankDetails.accountNumber.trim() || null,
            ifsc: platformBankDetails.ifsc.trim().toUpperCase(),
            branchCity: platformBankDetails.branchCity.trim() || null,
            upiVpa: platformBankDetails.upiVpa.trim() || null,
          } : null,
        })
        const profile = unwrap(response)
        setPlatformCredentialsConfigured(Boolean(profile.credentialsConfigured))
        setPlatformPayment((current) => ({ ...current, cashfreeSecretKey: '' }))
        const bank = profile.bankDetails || {}
        setPlatformBankConfigured(Boolean(bank.configured))
        setPlatformBankMaskedAccount(bank.maskedAccountNumber || platformBankMaskedAccount)
        setPlatformBankDetails((current) => ({ ...current, accountNumber: '' }))
        const configured = profile.credentialsConfigured === true
        const message = configured
          ? 'Payment settings saved. Use Verify Cashfree Credentials to check the saved merchant credentials. Public checkout must use the same platform configuration on the server.'
          : 'The settings request completed, but the server did not confirm that Cashfree credentials are configured. Reload the settings and check the App ID and Secret Key before accepting payments.'
        if (configured) setFeedback(message)
        else setError(message)
        showToast(configured
          ? 'Payment settings saved. Credential verification is still required.'
          : 'Cashfree configuration was not confirmed by the server.', configured ? 'success' : 'error')
      } catch (requestError) {
        const message = requestError?.message || 'Could not save platform Cashfree settings.'
        setError(message)
        showToast(message, 'error')
      } finally {
        setSaving(false)
      }
      return
    }
    setSaving(true)
    setError('')
    setFeedback('')

    // 1. Persist non-secret preferences to localStorage and broadcast live update
    try {
      const safeSettings = sanitizeLocalSettings(settings)
      localStorage.setItem('pms_system_settings', JSON.stringify(safeSettings))
      sessionStorage.setItem('pms_system_settings', JSON.stringify(safeSettings))
      if (settings.appName) {
        localStorage.setItem('pms_app_name', settings.appName)
        sessionStorage.setItem('pms_app_name', settings.appName)
        document.title = `${settings.appName} - Admin Console`
      }
    } catch { /* ignore storage errors */ }

    window.dispatchEvent(new CustomEvent('pms:settings-updated', { detail: sanitizeLocalSettings(settings) }))
    window.dispatchEvent(new CustomEvent('pms:appname-changed', { detail: settings.appName || '' }))

    if (pendingLogo) {
      try {
        await commitPendingLogo(pendingLogo, { silent: true })
      } catch (logoFailure) {
        const msg = logoFailure?.message || 'Unable to save the selected application logo.'
        setLogoError(msg)
        showToast(msg, 'error')
      }
    }

    // 2. Persist to backend API
    try {
      await updateSuperAdminSettings(settings)
      const successMsg = 'Settings saved successfully.'
      setFeedback(successMsg)
      showToast(successMsg, 'success')
    } catch (requestError) {
      if (isSettingsConcurrencyConflict(requestError)) {
        const msg = 'These settings were changed or removed on the server. The latest settings were loaded; please review them and save again.'
        setError(msg)
        showToast(msg, 'warning')
        try {
          const latest = unwrap(await getSuperAdminSettings())
          setSettings({ ...initialSettings, ...latest })
        } catch {
          // Keep the friendly conflict message if the refresh also fails.
        }
        setSaving(false)
        return
      }
      const msg = requestError?.message || 'Failed to save system settings to the server.'
      setError(msg)
      showToast(msg, 'error')
    } finally {
      setSaving(false)
    }
  }

  async function verifyPlatformGateway() {
    setPlatformPaymentVerifying(true)
    setError('')
    setFeedback('')
    try {
      await verifyPlatformPaymentSettings()
      setFeedback('Cashfree credentials verified successfully.')
      showToast('Cashfree credentials verified.', 'success')
    } catch (requestError) {
      const message = requestError?.message || 'Cashfree credential verification failed.'
      setError(message)
      showToast(message, 'error')
    } finally {
      setPlatformPaymentVerifying(false)
    }
  }

  function formatFileSize(bytes) {
    if (!bytes || bytes <= 0) return ''
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  }

  async function handleLogoSelect(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    setLogoError('')
    setFeedback('')
    setLogoBusy(true)
    try {
      const prepared = await validateAndPrepareLogoFile(file)
      const previewUrl = URL.createObjectURL(prepared.blob)
      if (logoUrlsRef.current.pending) {
        URL.revokeObjectURL(logoUrlsRef.current.pending)
      }
      logoUrlsRef.current.pending = previewUrl
      setPendingLogo({ ...prepared, url: previewUrl })
    } catch (validationErr) {
      const message = validationErr?.message || 'Unable to load selected logo.'
      setLogoError(message)
      showToast(message, 'error')
    } finally {
      setLogoBusy(false)
    }
  }

  async function commitPendingLogo(target = pendingLogo, { silent = false } = {}) {
    if (!target?.blob) return
    const savedRecord = await saveAppLogo(target)
    const nextSavedUrl = URL.createObjectURL(savedRecord.blob)
    if (logoUrlsRef.current.saved) {
      URL.revokeObjectURL(logoUrlsRef.current.saved)
    }
    if (logoUrlsRef.current.pending) {
      URL.revokeObjectURL(logoUrlsRef.current.pending)
      logoUrlsRef.current.pending = ''
    }
    logoUrlsRef.current.saved = nextSavedUrl
    setSavedLogo({
      fileName: savedRecord.fileName,
      mimeType: savedRecord.mimeType,
      size: savedRecord.size,
      width: savedRecord.width || 0,
      height: savedRecord.height || 0,
      url: nextSavedUrl,
    })
    setPendingLogo(null)
    setLogoError('')
    if (!silent) {
      const msg = 'Application logo saved and updated across Super Admin, landing, and login pages.'
      setFeedback(msg)
      showToast(msg, 'success')
    }
  }

  async function handleSaveLogo() {
    if (logoBusy) return
    if (!pendingLogo?.blob) {
      const msg = savedLogo
        ? 'Select a replacement logo image to update the current Super Admin logo.'
        : 'Please upload a valid PNG, JPG, JPEG, SVG, or WEBP logo image before saving.'
      setLogoError(msg)
      showToast(msg, 'error')
      return
    }
    setLogoBusy(true)
    setLogoError('')
    try {
      await commitPendingLogo(pendingLogo)
    } catch (saveErr) {
      const msg = saveErr?.message || 'Unable to save application logo.'
      setLogoError(msg)
      showToast(msg, 'error')
    } finally {
      setLogoBusy(false)
    }
  }

  async function handleRemoveLogo() {
    if (logoBusy) return
    setLogoBusy(true)
    setLogoError('')
    setFeedback('')
    try {
      await removeAppLogo()
      if (logoUrlsRef.current.saved) {
        URL.revokeObjectURL(logoUrlsRef.current.saved)
        logoUrlsRef.current.saved = ''
      }
      if (logoUrlsRef.current.pending) {
        URL.revokeObjectURL(logoUrlsRef.current.pending)
        logoUrlsRef.current.pending = ''
      }
      setSavedLogo(null)
      setPendingLogo(null)
      const msg = 'Custom logo removed. Default PMS logo restored.'
      setFeedback(msg)
      showToast(msg, 'success')
    } catch (removeErr) {
      const msg = removeErr?.message || 'Unable to remove application logo.'
      setLogoError(msg)
      showToast(msg, 'error')
    } finally {
      setLogoBusy(false)
    }
  }

  const activeLogoPreview = pendingLogo || savedLogo
  const hasCustomLogo = Boolean(activeLogoPreview?.url)
  const activePreviewMetrics =
    activeLogoPreview &&
    previewMetricsState.url === activeLogoPreview.url &&
    previewMetricsState.data
      ? previewMetricsState.data
      : {
          naturalWidth: activeLogoPreview?.width || 0,
          naturalHeight: activeLogoPreview?.height || 0,
        }
  const previewLayout = hasCustomLogo
    ? computeLogoLayout(activePreviewMetrics, { maxWidth: 260, maxHeight: 116 })
    : null

  const applicationLogoSection = (
    <section className="settings-wide settings-logo-section" aria-labelledby="settings-app-logo-title">
      <div className="settings-section-heading">
        <SettingsIcon name="logo" />
        <span>
          <strong id="settings-app-logo-title">Application Logo</strong>
          <small>Customize the brand logo displayed across the Super Admin Dashboard, landing pages, and login pages. Admin and Pharmacist dashboard logos remain unchanged.</small>
        </span>
      </div>
      <div className="settings-logo-card">
        <div
          className={`settings-logo-preview-box${hasCustomLogo ? ' has-image' : ''}`}
          style={previewLayout ? previewLayout.containerStyle : undefined}
          aria-label="Application logo preview"
        >
          {hasCustomLogo ? (
            <img
              src={activeLogoPreview.url}
              alt={activeLogoPreview.fileName || 'Application logo preview'}
              style={previewLayout.imgStyle}
              onLoad={(event) => {
                const bounds = analyzeImageContentBounds(event.currentTarget, {
                  fallbackWidth: activeLogoPreview.width,
                  fallbackHeight: activeLogoPreview.height,
                })
                setPreviewMetricsState({ url: activeLogoPreview.url, data: bounds })
              }}
            />
          ) : (
            <span className="settings-logo-default-mark" aria-label="Default PMS heart-wave icon">
              <DefaultPmsLogoIcon />
            </span>
          )}
        </div>
        <div className="settings-logo-meta">
          <div className="settings-logo-status-row">
            <strong className="settings-logo-filename" translate="no">
              {activeLogoPreview?.fileName || 'Default PMS Logo'}
            </strong>
            {pendingLogo ? (
              <span className="settings-logo-badge is-pending">Preview (unsaved)</span>
            ) : savedLogo ? (
              <span className="settings-logo-badge is-saved">Active</span>
            ) : (
              <span className="settings-logo-badge">Default</span>
            )}
          </div>
          {activeLogoPreview ? (
            <p className="settings-logo-details">
              {[
                formatFileSize(activeLogoPreview.size),
                activeLogoPreview.width > 0 && activeLogoPreview.height > 0
                  ? `${activeLogoPreview.width} × ${activeLogoPreview.height} px`
                  : '',
              ].filter(Boolean).join(' · ')}
            </p>
          ) : null}
          <p className="settings-logo-hint">
            PNG, JPG, SVG, or WEBP up to 2 MB. Best results: 256×256 px square with a transparent background.
          </p>
          {logoError ? <p className="settings-logo-error" role="alert">{logoError}</p> : null}
          <div className="settings-logo-actions">
            <input
              ref={logoInputRef}
              type="file"
              hidden
              accept=".png,.jpg,.jpeg,.svg,.webp,image/png,image/jpeg,image/svg+xml,image/webp"
              onChange={handleLogoSelect}
              aria-label="Upload application logo"
            />
            <button
              type="button"
              className="settings-logo-btn settings-logo-choose"
              disabled={logoBusy || saving}
              onClick={() => logoInputRef.current?.click()}
            >
              {hasCustomLogo ? 'Replace Logo' : 'Choose Logo'}
            </button>
            {pendingLogo ? (
              <button
                type="button"
                className="settings-logo-btn settings-logo-save"
                disabled={logoBusy || saving}
                onClick={handleSaveLogo}
              >
                {logoBusy ? 'Saving...' : 'Save Logo Settings'}
              </button>
            ) : null}
            {hasCustomLogo ? (
              <button
                type="button"
                className="settings-logo-btn settings-logo-remove"
                disabled={logoBusy || saving}
                onClick={handleRemoveLogo}
              >
                Remove Logo
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  )

  const field = (label, key, type = 'text', placeholder = '') => <label className="settings-field"><span className="settings-field-label">{label}</span><span className="settings-control"><SettingsIcon name={key} /><input type={type} value={settings[key] || ''} onChange={(event) => update(key, event.target.value)} placeholder={placeholder} /></span></label>
  const selectField = (label, key, options) => <label className="settings-field"><span className="settings-field-label">{label}</span><span className="settings-control"><SettingsIcon name={key} /><select value={settings[key] || options[0]} onChange={(event) => update(key, event.target.value)}>{options.map((option) => <option key={option}>{option}</option>)}</select></span></label>
  const passwordField = (label, key, placeholder, visible, setVisible) => <div className="settings-field"><label className="settings-field-label" htmlFor={`settings-${key}`}>{label}</label><span className="settings-control"><SettingsIcon name={key} /><input id={`settings-${key}`} type={visible ? 'text' : 'password'} value={settings[key] || ''} onChange={(event) => update(key, event.target.value)} placeholder={placeholder} /><button className="settings-password-toggle" type="button" onClick={() => setVisible((current) => !current)} aria-label={visible ? `Hide ${label}` : `Show ${label}`} aria-pressed={visible}><svg viewBox="0 0 24 24" fill="none" aria-hidden="true">{visible ? <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></> : <><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8" /><path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a15.8 15.8 0 0 1-3.1 3.8M6.2 6.2C3.5 8 2 12 2 12s3.6 7 10 7a10 10 0 0 0 3.1-.5" /></>}</svg></button></span></div>
  const notesField = <label className="settings-field settings-wide settings-notes"><span className="settings-section-heading"><SettingsIcon name="notes" /><span><strong>Configuration Notes</strong></span></span><textarea value={settings.configurationNotes || ''} onChange={(event) => update('configurationNotes', event.target.value)} placeholder="Add notes about this configuration..." /></label>

  return (
    <div className={`super-admin-shell settings-page${sidebarOpen ? ' sidebar-open' : ''}`}>
      <SuperAdminSidebar activeLabel="System Settings" />
      <main className="super-admin-main">
        <SuperAdminTopbar onMenu={() => setSidebarOpen((value) => !value)} />
        <section className="settings-heading"><div><h1>System Settings</h1><span>Configure global pharmacy platform preferences.</span></div></section>
        <form className="settings-card" onSubmit={saveSettings}>
          <nav className="settings-tabs" aria-label="Settings sections">{[['general', 'General Settings'], ['email', 'Email Settings'], ['sms', 'SMS Settings'], ['payment', 'Payment Settings'], ['language', 'Language']].map(([value, label]) => <button key={value} className={`${value} ${tab === value ? 'active' : ''}`} onClick={() => { setTab(value); setError(''); setFeedback('') }} type="button" aria-pressed={tab === value}><SettingsIcon name={value} />{label}</button>)}<span className="settings-live"><i />Live</span></nav>
          {loading ? <div className="settings-state">Loading current settings...</div> : <>
            {error ? <div className="settings-alert">{error}</div> : null}
            {tab === 'language' ? <div className="settings-language-panel"><h2>Language</h2><p>Choose the display language for Super Admin, Admin, and Pharmacist screens.</p><label className="settings-field"><span className="settings-field-label">Display Language</span><span className="settings-control"><select value={language} onChange={(event) => setLanguage(event.target.value)}>{LANGUAGES.map((option) => <option key={option.value} value={option.value} lang={option.value} translate="no">{option.label}</option>)}</select></span></label><p role="status">Language changes apply immediately and are saved in this browser.</p></div> : null}
            {tab === 'general' ? <div className="settings-form-grid">{field('App Name', 'appName', 'text', 'Enter application name')}{selectField('Timezone', 'timezone', ['Asia/Kolkata', 'UTC', 'America/New_York', 'Europe/London'])}{selectField('Currency', 'currency', ['INR', 'USD', 'EUR', 'GBP'])}{selectField('Status', 'status', ['Enabled', 'Disabled'])}{applicationLogoSection}{notesField}</div> : null}
            {tab === 'email' ? <div className="settings-form-grid">{field('Sender Name', 'senderName', 'text', 'Pharmacy System')}{field('From Email', 'senderEmail', 'email', 'notifications@example.com')}{field('SMTP Host', 'smtpHost', 'text', 'smtp.example.com')}{field('SMTP Port', 'smtpPort', 'number', '587')}{field('SMTP Username', 'smtpUsername', 'text', 'SMTP username')}{passwordField('SMTP Password', 'smtpPassword', 'SMTP password', showSmtpPassword, setShowSmtpPassword)}{selectField('Status', 'status', ['Enabled', 'Disabled'])}{notesField}</div> : null}
            {tab === 'sms' ? <div className="settings-form-grid">{field('Configuration Name', 'smsConfigurationName', 'text', 'SMS configuration')}{field('Provider', 'smsProvider', 'text', 'Provider name')}{field('Sender ID', 'smsSenderId', 'text', 'Sender ID')}{passwordField('API Key', 'smsApiKey', 'Enter API key', showSmsApiKey, setShowSmsApiKey)}{field('API Secret', 'smsApiSecret', 'password', 'Enter API secret')}{selectField('Status', 'status', ['Enabled', 'Disabled'])}{notesField}</div> : null}
             {tab === 'payment' ? (
               <div className="settings-form-grid platform-cashfree-settings">
                 {platformPaymentLoading ? <div className="settings-state settings-wide">Loading platform Cashfree profile...</div> : <>
                   <div className="settings-wide platform-cashfree-status" role="status">
                     <strong>Cashfree platform account</strong>
                     <span>{platformCredentialsConfigured ? 'Credentials are configured. The secret stays encrypted and is never returned to this screen.' : 'No Cashfree credentials are configured yet.'}</span>
                   </div>
                   <label className="settings-field">
                     <span className="settings-field-label">Environment</span>
                     <span className="settings-control"><SettingsIcon name="paymentMode" /><select value={platformPayment.environment} onChange={(event) => setPlatformPayment((current) => ({ ...current, environment: event.target.value }))}><option value="Test">Test / Sandbox</option><option value="Live">Live / Production</option></select></span>
                   </label>
                   <label className="settings-field">
                     <span className="settings-field-label">Cashfree App ID</span>
                     <span className="settings-control"><SettingsIcon name="merchantId" /><input autoComplete="off" value={platformPayment.cashfreeAppId} onChange={(event) => setPlatformPayment((current) => ({ ...current, cashfreeAppId: event.target.value }))} placeholder="Enter Cashfree App ID" /></span>
                   </label>
                   <div className="settings-field settings-wide">
                     <label className="settings-field-label" htmlFor="platform-cashfree-secret">Cashfree Secret Key</label>
                     <span className="settings-control"><SettingsIcon name="secretKey" /><input id="platform-cashfree-secret" type={showPlatformSecret ? 'text' : 'password'} autoComplete="new-password" value={platformPayment.cashfreeSecretKey} onChange={(event) => setPlatformPayment((current) => ({ ...current, cashfreeSecretKey: event.target.value }))} placeholder={platformCredentialsConfigured ? 'Leave blank to keep the saved key' : 'Enter Cashfree Secret Key'} /><button className="settings-password-toggle" type="button" onClick={() => setShowPlatformSecret((visible) => !visible)} aria-label={showPlatformSecret ? 'Hide Cashfree secret key' : 'Show Cashfree secret key'}>{showPlatformSecret ? 'Hide' : 'Show'}</button></span>
                     <small className="platform-cashfree-help">The secret is sent only to the protected Super Admin API and is not stored in browser settings.</small>
                   </div>
                   <section className="settings-wide platform-settlement-bank" aria-labelledby="platform-bank-heading">
                     <div className="platform-settlement-bank-heading">
                       <div><h3 id="platform-bank-heading">Settlement Bank Details</h3><p>Enter the payout account associated with your Cashfree merchant account. Cashfree must also have this account verified for settlements.</p></div>
                       {platformBankConfigured ? <span className="platform-bank-saved">Saved {platformBankMaskedAccount}</span> : <span className="platform-bank-not-saved">Not configured</span>}
                     </div>
                     <div className="platform-bank-grid">
                       <label className="settings-field"><span className="settings-field-label">Account Holder Name</span><span className="settings-control"><input autoComplete="off" value={platformBankDetails.accountHolder} onChange={(event) => setPlatformBankDetails((current) => ({ ...current, accountHolder: event.target.value }))} placeholder="Name on bank account" /></span></label>
                       <label className="settings-field"><span className="settings-field-label">Bank Name</span><span className="settings-control"><input autoComplete="off" value={platformBankDetails.bankName} onChange={(event) => setPlatformBankDetails((current) => ({ ...current, bankName: event.target.value }))} placeholder="e.g. State Bank of India" /></span></label>
                       <label className="settings-field"><span className="settings-field-label">Account Number</span><span className="settings-control"><input type="password" inputMode="numeric" autoComplete="new-password" maxLength={34} value={platformBankDetails.accountNumber} onChange={(event) => setPlatformBankDetails((current) => ({ ...current, accountNumber: event.target.value.replace(/\D/g, '').slice(0, 34) }))} placeholder={platformBankConfigured ? `Leave blank to retain ${platformBankMaskedAccount}` : 'Enter bank account number'} /></span></label>
                       <label className="settings-field"><span className="settings-field-label">IFSC Code</span><span className="settings-control"><input autoComplete="off" maxLength={11} value={platformBankDetails.ifsc} onChange={(event) => setPlatformBankDetails((current) => ({ ...current, ifsc: event.target.value.toUpperCase().replace(/\s/g, '') }))} placeholder="e.g. SBIN0001234" /></span></label>
                       <label className="settings-field"><span className="settings-field-label">Branch City</span><span className="settings-control"><input autoComplete="off" value={platformBankDetails.branchCity} onChange={(event) => setPlatformBankDetails((current) => ({ ...current, branchCity: event.target.value }))} placeholder="City" /></span></label>
                       <label className="settings-field"><span className="settings-field-label">UPI VPA (Optional)</span><span className="settings-control"><input autoComplete="off" value={platformBankDetails.upiVpa} onChange={(event) => setPlatformBankDetails((current) => ({ ...current, upiVpa: event.target.value }))} placeholder="business@bank" /></span></label>
                     </div>
                     <small className="platform-cashfree-help">The account number is encrypted by the backend. Only its last four digits are returned to this screen. Saving these details does not update the bank account in Cashfree automatically.</small>
                   </section>
                   <div className="settings-wide platform-cashfree-footer">
                     <span>Verify the merchant credentials before switching to Live payments.</span>
                     <button className="settings-verify-button" type="button" onClick={verifyPlatformGateway} disabled={platformPaymentVerifying || saving || !platformCredentialsConfigured}>
                       {platformPaymentVerifying ? 'Verifying...' : 'Verify Cashfree Credentials'}
                     </button>
                   </div>
                 </>}
               </div>
             ) : null}
             {tab !== 'language' ? <div className="settings-actions">{feedback ? <span className="settings-feedback">{feedback}</span> : null}<button type="submit" disabled={saving || (tab === 'payment' && (platformPaymentLoading || !platformPayment.cashfreeAppId.trim()))}><SettingsIcon name="save" />{saving ? 'Saving...' : tab === 'payment' ? 'Save Cashfree Settings' : 'Save Config'}</button></div> : null}
          </>}
        </form>
      </main>
    </div>
  )
}

export default SystemSettings

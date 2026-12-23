import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useToast } from '../../components/ToastProvider'
import { LANGUAGES, setLanguage, useLanguage } from '../../i18n/language'
import AdminLayout from './AdminLayout'
import {
  getPharmacySettings, updatePharmacySettings, getPharmacyAdminAssignmentStatus, scopedKey,
  getBranchPaymentSettings, getBranchPaymentSettingsStatus, updateBranchPaymentSettings, getPharmacyBankDetails, updatePharmacyBankDetails,
  listBranchPaymentSettings, verifyBranchPaymentSettings,
  getAdminNotificationSettings, updateAdminNotificationSettings, sendAdminTestNotificationEmail,
} from '../../config/api'
import MedicineBillSettings from '../../components/MedicineBillSettings'
import { DefaultPmsLogoIcon } from '../../components/PmsBrandLogo'
import {
  PHARMACY_LOGO_META_PREFIX,
  PHARMACY_LOGO_UPDATED_EVENT,
  analyzeImageContentBounds,
  computeLogoLayout,
  loadPharmacyLogo,
  removePharmacyLogo,
  savePharmacyLogo,
  validateAndPrepareLogoFile,
} from '../../services/appLogoStorage'
import './Settings.css'

const SETTINGS_TABS = ['Pharmacy Information', 'Business Settings', 'Inventory Settings', 'Sales & Purchase', 'Notifications', 'Payment Gateway', 'Language', 'Logo Settings']

const digitsOnly = (value, limit = 10) => String(value || '').replace(/\D/g, '').slice(0, limit)

function readStoredValue(key) {
  if (typeof window === 'undefined') return null
  const value = sessionStorage.getItem(key) || localStorage.getItem(key)
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

async function readGatewayStatus(branchId) {
  try { return await getBranchPaymentSettingsStatus(branchId) }
  catch (error) {
    if (error?.status !== 404 && error?.response?.status !== 404) throw error
    // This fork exposes configuration flags on GET /branches/{id}.
    return getBranchPaymentSettings(branchId)
  }
}

async function resolvePaymentBranch() {
  const assignment = readStoredValue('pharmacyAdminAssignment') || {}
  const branch = assignment.branch || assignment.Branch || {}
  const storedId = assignment.publicBranchId || assignment.branchId || assignment.BranchId || branch.publicBranchId || branch.publicId || branch.branchId || branch.id
  if (storedId) return storedId
  const response = await listBranchPaymentSettings()
  const root = response?.data || response
  const branches = root?.items || root?.Items || (Array.isArray(root) ? root : [])
  if (branches.length === 1 && branches[0]?.branchId) return branches[0].branchId
  throw new Error('No assigned branch could be resolved. Select an assigned branch before configuring Cashfree.')
}

function firstValue(...values) {
  return values.find((value) => value !== undefined && value !== null && String(value).trim() !== '')
}

function normalizeBackendSettings(response = {}) {
  const source = response?.settings || response?.Settings || response?.data?.settings || response?.data?.Settings || response?.data || response
  const activeFlag = source?.isActive ?? source?.IsActive
  const rawStatus = firstValue(source?.pharmacyStatus, source?.PharmacyStatus, source?.status, source?.Status)
  const resolvedStatus = typeof activeFlag === 'boolean'
    ? (activeFlag ? 'Active' : 'Inactive')
    : (rawStatus ? (String(rawStatus).toLowerCase() === 'active' ? 'Active' : 'Inactive') : undefined)

  return {
    raw: source,
    mapped: {
      pharmacyName: firstValue(source?.pharmacyName, source?.PharmacyName, source?.name, source?.Name),
      branchName: firstValue(source?.branchLocation, source?.BranchLocation, source?.branchName, source?.BranchName, source?.location, source?.Location),
      address: firstValue(source?.address, source?.Address),
      phone: firstValue(source?.phoneNumber, source?.PhoneNumber, source?.phone, source?.Phone, source?.mobileNumber, source?.MobileNumber),
      email: firstValue(source?.emailAddress, source?.EmailAddress, source?.email, source?.Email),
      licenseNumber: firstValue(source?.licenseNumber, source?.LicenseNumber),
      gstNumber: firstValue(source?.gstNumber, source?.GstNumber, source?.GSTNumber),
      status: resolvedStatus,
      currency: firstValue(source?.currency, source?.Currency),
      taxRate: firstValue(source?.taxRate, source?.TaxRate, source?.taxGSTRate, source?.TaxGSTRate),
      invoicePrefix: firstValue(source?.invoicePrefix, source?.InvoicePrefix),
      paymentTerms: firstValue(source?.paymentTerms, source?.PaymentTerms),
      businessHours: firstValue(source?.businessHours, source?.BusinessHours),
      lowStockThreshold: firstValue(source?.lowStockThreshold, source?.LowStockThreshold),
      expiryAlertDays: firstValue(source?.expiryAlertDays, source?.ExpiryAlertDays, source?.expiryAlertHorizonDays, source?.ExpiryAlertHorizonDays),
      stockManagement: source?.stockManagement ?? source?.StockManagement ?? source?.stockManagementEnabled ?? source?.StockManagementEnabled,
      batchTracking: source?.batchTracking ?? source?.BatchTracking ?? source?.batchExpiryTrackingEnabled ?? source?.BatchExpiryTrackingEnabled,
      maxDiscount: firstValue(source?.maxDiscount, source?.MaxDiscount, source?.maximumAllowedDiscount, source?.MaximumAllowedDiscount),
      billTemplate: source?.billTemplate ?? source?.BillTemplate,
      invoiceSettings: firstValue(source?.invoiceSettings, source?.InvoiceSettings, source?.salesInvoiceDetails, source?.SalesInvoiceDetails),
      autoReorder: source?.autoReorder ?? source?.AutoReorder ?? source?.automaticReorderingEnabled ?? source?.AutomaticReorderingEnabled,
      returnWindowDays: firstValue(source?.returnWindowDays, source?.ReturnWindowDays),
      notifyLowStock: source?.notifyLowStock ?? source?.NotifyLowStock ?? source?.lowStockNotificationsEnabled ?? source?.LowStockNotificationsEnabled,
      notifyExpiry: source?.notifyExpiry ?? source?.NotifyExpiry ?? source?.expiryWarningAlertsEnabled ?? source?.ExpiryWarningAlertsEnabled,
      notifyOrders: source?.notifyOrders ?? source?.NotifyOrders ?? source?.orderTransferWarningsEnabled ?? source?.OrderTransferWarningsEnabled,
    },
  }
}

function getInitialSettings() {
  const assignment = readStoredValue('pharmacyAdminAssignment') || {}
  const user = readStoredValue('pharmacyAdminUser') || {}
  const scopedSettingsKey = typeof scopedKey === 'function' ? scopedKey('pharmacySettings') : null
  const savedScoped = scopedSettingsKey ? readStoredValue(scopedSettingsKey) : null
  const savedGlobal = readStoredValue('pharmacySettings') || null
  const saved = (savedScoped && typeof savedScoped === 'object') ? savedScoped : ((savedGlobal && typeof savedGlobal === 'object') ? savedGlobal : {})

  const defaultPharmacyName = assignment?.pharmacyName || assignment?.pharmacy?.name || user?.pharmacyName || 'Pharmacy Console'
  const defaultBranchName = assignment?.branchLocation || assignment?.branchName || assignment?.branch?.name || `${defaultPharmacyName} - Main Branch`
  const defaultPhone = user?.phone || user?.mobileNumber || assignment?.phone || assignment?.phoneNumber || ''
  const defaultEmail = user?.email || assignment?.email || assignment?.emailAddress || ''
  const defaultAddress = assignment?.address || assignment?.location || ''
  const defaultStatus = assignment?.status || assignment?.accountStatus || (assignment?.isActive === false ? 'Inactive' : 'Active')

  return {
    pharmacyName: saved.pharmacyName || defaultPharmacyName,
    branchName: saved.branchName || saved.branchLocation || defaultBranchName,
    address: saved.address || defaultAddress,
    phone: saved.phone || saved.phoneNumber || defaultPhone,
    email: saved.email || saved.emailAddress || defaultEmail,
    licenseNumber: saved.licenseNumber || '',
    gstNumber: saved.gstNumber || '',
    status: saved.status || saved.pharmacyStatus || defaultStatus,
    currency: saved.currency || 'INR',
    taxRate: String(saved.taxRate ?? saved.taxGSTRate ?? '18'),
    invoicePrefix: saved.invoicePrefix || 'PHAR-',
    paymentTerms: saved.paymentTerms || 'Due on Receipt',
    businessHours: saved.businessHours || '9:00 AM - 10:00 PM',
    lowStockThreshold: String(saved.lowStockThreshold ?? '10'),
    expiryAlertDays: String(saved.expiryAlertDays ?? saved.expiryAlertHorizonDays ?? '30'),
    stockManagement: saved.stockManagement ?? saved.stockManagementEnabled ?? true,
    batchTracking: saved.batchTracking ?? saved.batchExpiryTrackingEnabled ?? true,
    maxDiscount: String(saved.maxDiscount ?? saved.maximumAllowedDiscount ?? '10'),
    invoiceSettings: saved.invoiceSettings ?? saved.salesInvoiceDetails ?? 'Show Tax Details',
    autoReorder: saved.autoReorder ?? saved.automaticReorderingEnabled ?? false,
    returnWindowDays: String(saved.returnWindowDays ?? '7'),
    // Notification settings must come authoritatively from backend GET /api/pharmacy/settings
    notifyLowStock: true,
    notifyExpiry: true,
    notifyOrders: true,
  }
}

function getAuthenticatedAdminEmail() {
  const user = readStoredValue('pharmacyAdminUser') || {}
  const assignment = readStoredValue('pharmacyAdminAssignment') || {}
  const pending = readStoredValue('__pms_admin_pending_auth') || {}
  return firstValue(
    user?.email,
    user?.emailAddress,
    assignment?.adminEmail,
    assignment?.email,
    pending?.email
  ) || ''
}

export default function Settings() {
  const { showToast } = useToast()
  const location = useLocation()
  const language = useLanguage()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [settingsFeedback, setSettingsFeedback] = useState({ type: '', message: '' })
  const [backendSettingsLoaded, setBackendSettingsLoaded] = useState(false)
  const [activeTab, setActiveTab] = useState(() => {
    try {
      const tabParam = new URLSearchParams(window?.location?.search || '').get('tab')
      if (tabParam === 'notifications') return 4
      if (tabParam === 'inventory') return 2
      if (tabParam === 'logo') return 7
    } catch {}
    return 0
  })
  const [paymentLoading, setPaymentLoading] = useState(false)
  const [paymentConfigured, setPaymentConfigured] = useState(false)
  const [savedGatewayEnvironment, setSavedGatewayEnvironment] = useState(null)
  const [paymentSaving, setPaymentSaving] = useState(false)
  const [paymentVerifying, setPaymentVerifying] = useState(false)
  const [paymentSettings, setPaymentSettings] = useState({
    merchantName: '', environment: 'Test', cashfreeAppId: '', cashfreeSecretKey: '', cashfreeWebhookSecret: '',
    cash: true, upi: true, card: true, creditCard: true, debitCard: true, netBanking: false,
    bankTransfer: true, allowPartialPayments: true,
  })
  const [bankDetails, setBankDetails] = useState({ accountHolder: '', bankName: '', accountNumber: '', ifsc: '', branchCity: '', upiVpa: '' })
  const [bankConfigured, setBankConfigured] = useState(false)
  const [bankAccountMasked, setBankAccountMasked] = useState('')
  const [showGatewaySecrets, setShowGatewaySecrets] = useState(false)
  const [paymentDirty, setPaymentDirty] = useState(false)
  const [paymentFeedback, setPaymentFeedback] = useState('')
  const paymentSavingRef = useRef(false)
  const settingsSavingRef = useRef(false)
  
  const [settings, setSettings] = useState(getInitialSettings)

  const [notifSettings, setNotifSettings] = useState({
    adminEmail: '',
    lowStockInApp: true,
    lowStockEmail: true,
    outOfStockInApp: true,
    outOfStockEmail: true,
    nearExpiryInApp: true,
    nearExpiryEmail: true,
    expiredStockInApp: true,
    expiredStockEmail: true,
    purchaseOrderInApp: true,
    purchaseOrderEmail: true,
    stockTransferInApp: true,
    stockTransferEmail: true,
    expiryWarningDays: 30,
  })
  const [notifLoaded, setNotifLoaded] = useState(false)
  const [notifLoading, setNotifLoading] = useState(false)
  const [notifError, setNotifError] = useState('')
  const [testingEmail, setTestingEmail] = useState(false)
  const [testEmailStatus, setTestEmailStatus] = useState('')

  const [savedPharmacyLogo, setSavedPharmacyLogo] = useState(null)
  const [pendingPharmacyLogo, setPendingPharmacyLogo] = useState(null)
  const [logoPreviewMetrics, setLogoPreviewMetrics] = useState({ url: '', data: null })
  const [logoError, setLogoError] = useState('')
  const [logoFeedback, setLogoFeedback] = useState({ type: '', message: '' })
  const [logoBusy, setLogoBusy] = useState(false)
  const pharmacyLogoInputRef = useRef(null)
  const pharmacyLogoUrlsRef = useRef({ saved: '', pending: '' })

  const adminRecipientEmail = useMemo(
    () => notifSettings.adminEmail || getAuthenticatedAdminEmail() || settings.email || '',
    [notifSettings.adminEmail, settings.email]
  )

  useEffect(() => {
    const tabParam = new URLSearchParams(location.search || '').get('tab')
    if (tabParam === 'notifications') setActiveTab(4)
    else if (tabParam === 'inventory') setActiveTab(2)
    else if (tabParam === 'logo') setActiveTab(7)
  }, [location.search])

  useEffect(() => {
    let active = true
    const urls = pharmacyLogoUrlsRef.current

    async function syncLogo() {
      const stored = await loadPharmacyLogo()
      if (!active) return
      if (!stored?.blob) {
        if (urls.saved) {
          URL.revokeObjectURL(urls.saved)
          urls.saved = ''
        }
        setSavedPharmacyLogo(null)
        return
      }
      const nextUrl = URL.createObjectURL(stored.blob)
      if (urls.saved) URL.revokeObjectURL(urls.saved)
      urls.saved = nextUrl
      setSavedPharmacyLogo({
        fileName: stored.fileName || 'pharmacy-logo',
        mimeType: stored.mimeType || '',
        size: stored.size || stored.blob.size || 0,
        width: stored.width || 0,
        height: stored.height || 0,
        url: nextUrl,
      })
    }

    syncLogo()
    const handleStorage = (event) => {
      if (event?.key && !event.key.startsWith(PHARMACY_LOGO_META_PREFIX)) return
      syncLogo()
    }
    window.addEventListener(PHARMACY_LOGO_UPDATED_EVENT, syncLogo)
    window.addEventListener('storage', handleStorage)

    return () => {
      active = false
      window.removeEventListener(PHARMACY_LOGO_UPDATED_EVENT, syncLogo)
      window.removeEventListener('storage', handleStorage)
      if (urls.saved) {
        URL.revokeObjectURL(urls.saved)
        urls.saved = ''
      }
      if (urls.pending) {
        URL.revokeObjectURL(urls.pending)
        urls.pending = ''
      }
    }
  }, [])

  useEffect(() => {
    loadSettings()
    loadNotificationSettings()
  }, [])

  useEffect(() => {
    if (activeTab !== 5) return undefined
    let active = true
    setPaymentLoading(true)
    setPaymentFeedback('')
    resolvePaymentBranch().then(async (branchId) => {
      const [gateway, status, bank] = await Promise.all([getBranchPaymentSettings(branchId), readGatewayStatus(branchId), getPharmacyBankDetails()])
      return [{ data: { ...(gateway?.data || gateway), ...(status?.data || status) } }, bank]
    })
      .then(([gatewayResponse, bankResponse]) => {
        if (!active) return
        const gateway = gatewayResponse?.data || gatewayResponse || {}
        const methods = gateway.methods || {}
        setPaymentConfigured(Boolean(gateway.configured))
        setSavedGatewayEnvironment(gateway.environment === 'Live' ? 'Live' : 'Test')
        setPaymentSettings((current) => ({
          ...current,
          merchantName: gateway.merchantName || settings.pharmacyName || '',
          environment: gateway.environment === 'Live' ? 'Live' : 'Test',
          cashfreeAppId: gateway.cashfreeAppId || '',
          cashfreeSecretKey: '',
          cashfreeWebhookSecret: '',
          cash: methods.cash ?? true,
          upi: methods.upi ?? true,
          card: methods.card ?? true,
          creditCard: methods.creditCard ?? true,
          debitCard: methods.debitCard ?? true,
          netBanking: methods.netBanking ?? false,
          bankTransfer: methods.bankTransfer ?? true,
          allowPartialPayments: gateway.allowPartialPayments ?? true,
        }))
        const bank = bankResponse?.data || bankResponse || {}
        setBankConfigured(Boolean(bank.configured))
        setBankAccountMasked(bank.maskedAccountNumber || '')
        setBankDetails((current) => ({
          ...current,
          accountHolder: bank.accountHolder || '',
          bankName: bank.bankName || '',
          accountNumber: '',
          ifsc: bank.ifsc || '',
          branchCity: bank.branchCity || '',
          upiVpa: bank.upiVpa || '',
        }))
      })
      .catch((error) => { if (active) setPaymentFeedback(error?.message || 'Could not load payment gateway settings.') })
      .finally(() => { if (active) setPaymentLoading(false) })
    return () => { active = false }
  }, [activeTab])

  async function loadSettings() {
    setLoading(true)
    setSettingsFeedback({ type: '', message: '' })
      try {
      const scopedSettingsKey = typeof scopedKey === 'function' ? scopedKey('pharmacySettings') : null
      const savedScoped = scopedSettingsKey ? readStoredValue(scopedSettingsKey) : null
      const savedGlobal = readStoredValue('pharmacySettings') || null
      const savedLocal = (savedScoped && typeof savedScoped === 'object') ? savedScoped : ((savedGlobal && typeof savedGlobal === 'object') ? savedGlobal : {})

      let backendSettings = null
      let backendLoadError = null
        try {
        const response = await getPharmacySettings({ strictBackend: true })
        backendSettings = response
      } catch (apiError) {
        backendLoadError = apiError
      }

      if (backendSettings) {
        setBackendSettingsLoaded(true)
        const { mapped } = normalizeBackendSettings(backendSettings)
        const nonNullMapped = Object.fromEntries(
          Object.entries(mapped).filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
        )
        const nonNotificationLocal = Object.fromEntries(
          Object.entries(savedLocal).filter(([key, value]) =>
            !['notifyLowStock', 'notifyExpiry', 'notifyOrders', 'lowStockNotificationsEnabled', 'expiryWarningAlertsEnabled', 'orderTransferWarningsEnabled'].includes(key) &&
            value !== undefined && value !== null && String(value).trim() !== ''
          )
        )
        setSettings((prev) => ({
          ...prev,
          ...nonNotificationLocal,
          ...nonNullMapped,
          notifyLowStock: mapped.notifyLowStock ?? true,
          notifyExpiry: mapped.notifyExpiry ?? true,
          notifyOrders: mapped.notifyOrders ?? true,
          ...(mapped.expiryAlertDays !== undefined ? { expiryAlertDays: String(mapped.expiryAlertDays) } : {}),
          ...(mapped.lowStockThreshold !== undefined ? { lowStockThreshold: String(mapped.lowStockThreshold) } : {}),
        }))
      } else {
        setBackendSettingsLoaded(false)
        if (backendLoadError) {
          setSettingsFeedback({
            type: 'error',
            message: backendLoadError.message || 'Unable to load settings from the backend server.',
          })
        }
        const user = readStoredValue('pharmacyAdminUser') || {}
        const assignment = readStoredValue('pharmacyAdminAssignment') || {}
        const isAssigned = Boolean(assignment?.isPharmacyAssigned || user?.isPharmacyAssigned || assignment?.pharmacyId || user?.pharmacyId)
        if (!isAssigned && !savedLocal.pharmacyName && !savedLocal.address) {
          setSettings((prev) => ({
            ...prev,
            pharmacyName: '',
            branchName: '',
            address: '',
            phone: user?.phone || '',
            email: user?.email || '',
            licenseNumber: '',
            gstNumber: '',
            status: 'Active',
          }))
          return
        }
        setSettings((prev) => ({
          ...prev,
          pharmacyName: savedLocal.pharmacyName || assignment?.pharmacyName || assignment?.pharmacy?.name || prev.pharmacyName,
          branchName: savedLocal.branchName || savedLocal.branchLocation || assignment?.branchLocation || assignment?.branchName || prev.branchName,
          address: savedLocal.address || assignment?.address || prev.address,
          phone: savedLocal.phone || savedLocal.phoneNumber || user?.phone || assignment?.phone || prev.phone,
          email: savedLocal.email || savedLocal.emailAddress || user?.email || assignment?.email || prev.email,
          licenseNumber: savedLocal.licenseNumber || prev.licenseNumber,
          gstNumber: savedLocal.gstNumber || prev.gstNumber,
          status: savedLocal.status || savedLocal.pharmacyStatus || assignment?.status || prev.status,
        }))
      }
    } finally {
      setLoading(false)
    }
  }

  async function loadNotificationSettings() {
    setNotifLoading(true)
    setNotifError('')
    try {
      const res = await getAdminNotificationSettings()
      const data = res?.data || res || {}
      setNotifSettings({
        adminEmail: data.adminEmail ?? data.AdminEmail ?? '',
        lowStockInApp: Boolean(data.lowStockInApp ?? data.LowStockInApp ?? true),
        lowStockEmail: Boolean(data.lowStockEmail ?? data.LowStockEmail ?? true),
        outOfStockInApp: Boolean(data.outOfStockInApp ?? data.OutOfStockInApp ?? true),
        outOfStockEmail: Boolean(data.outOfStockEmail ?? data.OutOfStockEmail ?? true),
        nearExpiryInApp: Boolean(data.nearExpiryInApp ?? data.NearExpiryInApp ?? true),
        nearExpiryEmail: Boolean(data.nearExpiryEmail ?? data.NearExpiryEmail ?? true),
        expiredStockInApp: Boolean(data.expiredStockInApp ?? data.ExpiredStockInApp ?? true),
        expiredStockEmail: Boolean(data.expiredStockEmail ?? data.ExpiredStockEmail ?? true),
        purchaseOrderInApp: Boolean(data.purchaseOrderInApp ?? data.PurchaseOrderInApp ?? true),
        purchaseOrderEmail: Boolean(data.purchaseOrderEmail ?? data.PurchaseOrderEmail ?? true),
        stockTransferInApp: Boolean(data.stockTransferInApp ?? data.StockTransferInApp ?? true),
        stockTransferEmail: Boolean(data.stockTransferEmail ?? data.StockTransferEmail ?? true),
        expiryWarningDays: Number(data.expiryWarningDays ?? data.ExpiryWarningDays ?? 30) || 30,
      })
      setNotifLoaded(true)
    } catch (error) {
      setNotifLoaded(false)
      setNotifError(error?.message || 'Unable to load notification preferences from the backend.')
    } finally {
      setNotifLoading(false)
    }
  }

  function handleNotifChange(field, value) {
    setNotifSettings((prev) => ({ ...prev, [field]: value }))
    if (field === 'expiryWarningDays') {
      handleChange('expiryAlertDays', String(value))
    }
  }

  async function handleSendTestEmail() {
    setTestingEmail(true)
    setTestEmailStatus('')
    setSettingsFeedback({ type: '', message: '' })
    try {
      const res = await sendAdminTestNotificationEmail()
      if (res?.success === false) {
        const failMsg = res?.message || 'Test email delivery failed.'
        setTestEmailStatus('Failed')
        setSettingsFeedback({ type: 'error', message: failMsg })
        showToast(failMsg, 'error')
        return
      }
      const deliveryStatus = String(res?.emailStatus || res?.EmailStatus || '').trim()
      const lowerStatus = deliveryStatus.toLowerCase()
      if (lowerStatus === 'failed' || lowerStatus === 'error') {
        const failMsg = res?.message || 'Test email could not be delivered.'
        setTestEmailStatus('Failed')
        setSettingsFeedback({ type: 'error', message: failMsg })
        showToast(failMsg, 'error')
        return
      }
      const resolvedLabel = lowerStatus === 'sent' ? 'Sent' : deliveryStatus === 'Pending' || lowerStatus === 'queued' ? 'Pending' : (deliveryStatus || 'Queued')
      const msg = res?.message || (resolvedLabel === 'Sent' ? 'Test email sent successfully.' : 'Test email queued for delivery.')
      setTestEmailStatus(resolvedLabel)
      setSettingsFeedback({ type: 'success', message: `${msg} (Status: ${resolvedLabel})` })
      showToast(msg)
    } catch (error) {
      const msg = error?.message || 'Failed to send test email.'
      setTestEmailStatus('Failed')
      setSettingsFeedback({ type: 'error', message: msg })
      showToast(msg, 'error')
    } finally {
      setTestingEmail(false)
    }
  }

  function formatLogoSize(bytes) {
    if (!bytes || bytes <= 0) return ''
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  }

  async function handlePharmacyLogoSelect(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    setLogoError('')
    setLogoFeedback({ type: '', message: '' })
    setLogoBusy(true)
    try {
      const prepared = await validateAndPrepareLogoFile(file)
      const previewUrl = URL.createObjectURL(prepared.blob)
      if (pharmacyLogoUrlsRef.current.pending) {
        URL.revokeObjectURL(pharmacyLogoUrlsRef.current.pending)
      }
      pharmacyLogoUrlsRef.current.pending = previewUrl
      setPendingPharmacyLogo({ ...prepared, url: previewUrl })
    } catch (validationErr) {
      const message = validationErr?.message || 'Unable to load the selected logo file.'
      setLogoError(message)
      setLogoFeedback({ type: 'error', message })
      showToast(message, 'error')
    } finally {
      setLogoBusy(false)
    }
  }

  async function savePharmacyLogoSettings() {
    if (logoBusy) return
    if (!pendingPharmacyLogo?.blob) {
      const msg = savedPharmacyLogo
        ? 'Select a replacement logo image to update the current pharmacy logo.'
        : 'Please upload a valid PNG, JPG, JPEG, SVG, or WEBP logo image before saving.'
      setLogoError(msg)
      setLogoFeedback({ type: 'error', message: msg })
      showToast(msg, 'error')
      return
    }
    setLogoBusy(true)
    setLogoError('')
    setLogoFeedback({ type: '', message: '' })
    try {
      const saved = await savePharmacyLogo(pendingPharmacyLogo)
      const nextSavedUrl = URL.createObjectURL(saved.blob)
      if (pharmacyLogoUrlsRef.current.saved) {
        URL.revokeObjectURL(pharmacyLogoUrlsRef.current.saved)
      }
      if (pharmacyLogoUrlsRef.current.pending) {
        URL.revokeObjectURL(pharmacyLogoUrlsRef.current.pending)
        pharmacyLogoUrlsRef.current.pending = ''
      }
      pharmacyLogoUrlsRef.current.saved = nextSavedUrl
      setSavedPharmacyLogo({
        fileName: saved.fileName,
        mimeType: saved.mimeType,
        size: saved.size,
        width: saved.width || 0,
        height: saved.height || 0,
        url: nextSavedUrl,
      })
      setPendingPharmacyLogo(null)
      const msg = 'Pharmacy logo settings saved and applied to Admin and Pharmacist dashboards.'
      setLogoFeedback({ type: 'success', message: msg })
      showToast(msg)
    } catch (saveErr) {
      const msg = saveErr?.message || 'Unable to save pharmacy logo settings.'
      setLogoError(msg)
      setLogoFeedback({ type: 'error', message: msg })
      showToast(msg, 'error')
    } finally {
      setLogoBusy(false)
    }
  }

  async function handleRemovePharmacyLogo() {
    if (logoBusy) return
    setLogoBusy(true)
    setLogoError('')
    setLogoFeedback({ type: '', message: '' })
    try {
      await removePharmacyLogo()
      if (pharmacyLogoUrlsRef.current.saved) {
        URL.revokeObjectURL(pharmacyLogoUrlsRef.current.saved)
        pharmacyLogoUrlsRef.current.saved = ''
      }
      if (pharmacyLogoUrlsRef.current.pending) {
        URL.revokeObjectURL(pharmacyLogoUrlsRef.current.pending)
        pharmacyLogoUrlsRef.current.pending = ''
      }
      setSavedPharmacyLogo(null)
      setPendingPharmacyLogo(null)
      const msg = 'Pharmacy logo removed. Default branding restored for Admin and Pharmacist dashboards.'
      setLogoFeedback({ type: 'success', message: msg })
      showToast(msg)
    } catch (removeErr) {
      const msg = removeErr?.message || 'Unable to remove pharmacy logo.'
      setLogoError(msg)
      setLogoFeedback({ type: 'error', message: msg })
      showToast(msg, 'error')
    } finally {
      setLogoBusy(false)
    }
  }

  async function handleSave(event) {
    event.preventDefault()
    if (activeTab === 7) {
      await savePharmacyLogoSettings()
      return
    }
    if (activeTab === 5) {
      await savePaymentConfiguration()
      return
    }
    if (activeTab === 4) {
      setSaving(true)
      setSettingsFeedback({ type: '', message: '' })
      try {
        const res = await updateAdminNotificationSettings({
          lowStockInApp: Boolean(notifSettings.lowStockInApp),
          lowStockEmail: Boolean(notifSettings.lowStockEmail),
          outOfStockInApp: Boolean(notifSettings.outOfStockInApp),
          outOfStockEmail: Boolean(notifSettings.outOfStockEmail),
          nearExpiryInApp: Boolean(notifSettings.nearExpiryInApp),
          nearExpiryEmail: Boolean(notifSettings.nearExpiryEmail),
          expiredStockInApp: Boolean(notifSettings.expiredStockInApp),
          expiredStockEmail: Boolean(notifSettings.expiredStockEmail),
          purchaseOrderInApp: Boolean(notifSettings.purchaseOrderInApp),
          purchaseOrderEmail: Boolean(notifSettings.purchaseOrderEmail),
          stockTransferInApp: Boolean(notifSettings.stockTransferInApp),
          stockTransferEmail: Boolean(notifSettings.stockTransferEmail),
          expiryWarningDays: Number(notifSettings.expiryWarningDays) || 30,
        })
        setNotifLoaded(true)
        setNotifError('')
        const msg = res?.message || 'Notification settings saved to the backend successfully.'
        setSettingsFeedback({ type: 'success', message: msg })
        showToast(msg)
      } catch (error) {
        const errorMessage = error?.message || 'Unable to save notification settings to the backend server.'
        setSettingsFeedback({ type: 'error', message: errorMessage })
        showToast(errorMessage, 'error')
      } finally {
        setSaving(false)
      }
      return
    }
    setSaving(true)

    try {
      const cleanStatus = settings.status === 'Inactive' ? 'Inactive' : 'Active'
    const isActiveBool = cleanStatus === 'Active'

    const payload = {
      ...settings,
      pharmacyName: String(settings.pharmacyName || '').trim(),
      name: String(settings.pharmacyName || '').trim(),
      branchLocation: String(settings.branchName || '').trim(),
      branchName: String(settings.branchName || '').trim(),
      phoneNumber: String(settings.phone || '').trim(),
      phone: String(settings.phone || '').trim(),
      pharmacyContactNumber: String(settings.phone || '').trim(),
      emailAddress: String(settings.email || '').trim(),
      email: String(settings.email || '').trim(),
      pharmacyEmail: String(settings.email || '').trim(),
      address: String(settings.address || '').trim(),
      pharmacyAddress: String(settings.address || '').trim(),
      licenseNumber: String(settings.licenseNumber || '').trim(),
      gstNumber: String(settings.gstNumber || '').trim(),
      status: cleanStatus,
      pharmacyStatus: cleanStatus,
      accountStatus: cleanStatus,
      isActive: isActiveBool,
      IsActive: isActiveBool,
      isCmsIntegrated: false,
      IsCmsIntegrated: false,
      currency: settings.currency || 'INR',
      taxRate: String(settings.taxRate ?? '18'),
      taxGSTRate: Number(settings.taxRate ?? 18),
      expiryAlertDays: String(settings.expiryAlertDays ?? '90'),
      expiryAlertHorizonDays: Number(settings.expiryAlertDays ?? 90),
      stockManagement: Boolean(settings.stockManagement),
      stockManagementEnabled: Boolean(settings.stockManagement),
      batchTracking: Boolean(settings.batchTracking),
      batchExpiryTrackingEnabled: Boolean(settings.batchTracking),
      maxDiscount: String(settings.maxDiscount ?? '10'),
      maximumAllowedDiscount: Number(settings.maxDiscount ?? 10),
      invoiceSettings: settings.invoiceSettings || 'Show Tax Details',
      salesInvoiceDetails: settings.invoiceSettings || 'Show Tax Details',
      autoReorder: Boolean(settings.autoReorder),
      automaticReorderingEnabled: Boolean(settings.autoReorder),
      notifyLowStock: Boolean(settings.notifyLowStock),
      lowStockNotificationsEnabled: Boolean(settings.notifyLowStock),
      notifyExpiry: Boolean(settings.notifyExpiry),
      expiryWarningAlertsEnabled: Boolean(settings.notifyExpiry),
      notifyOrders: Boolean(settings.notifyOrders),
      orderTransferWarningsEnabled: Boolean(settings.notifyOrders),
    }

      try {
      setSettingsFeedback({ type: '', message: '' })
      await updatePharmacySettings(payload, { strictBackend: true })
      setBackendSettingsLoaded(true)
      setSettingsFeedback({
        type: 'success',
        message: activeTab === 4
          ? 'Notification settings saved to the backend successfully.'
          : 'Pharmacy settings saved successfully.',
      })
      showToast(
        activeTab === 4
          ? 'Notification settings saved successfully.'
          : 'Settings saved successfully!'
      )
    } catch (error) {
      const errorMessage = error?.message || 'Unable to save settings to the backend server.'
      setSettingsFeedback({ type: 'error', message: errorMessage })
      showToast(errorMessage, 'error')
      setSaving(false)
      return
    }

    // Persist non-notification tenant display metadata cleanly; notification toggles remain backend-authoritative
      const cachePayload = {
        ...payload,
        notifyLowStock: undefined,
        lowStockNotificationsEnabled: undefined,
        notifyExpiry: undefined,
        expiryWarningAlertsEnabled: undefined,
        notifyOrders: undefined,
        orderTransferWarningsEnabled: undefined,
      }
        try {
        localStorage.setItem('pharmacySettings', JSON.stringify(cachePayload))
        sessionStorage.setItem('pharmacySettings', JSON.stringify(cachePayload))
        if (typeof scopedKey === 'function') {
          localStorage.setItem(scopedKey('pharmacySettings'), JSON.stringify(cachePayload))
          sessionStorage.setItem(scopedKey('pharmacySettings'), JSON.stringify(cachePayload))
        }
      } catch {}

      // 2. Update pharmacyAdminAssignment
      const existingAssignment = readStoredValue('pharmacyAdminAssignment') || {}
      const updatedAssignment = {
        ...existingAssignment,
        pharmacyName: payload.pharmacyName,
        pharmacy: { ...(existingAssignment.pharmacy || {}), name: payload.pharmacyName },
        branchName: payload.branchName,
        branchLocation: payload.branchName,
        branch: { ...(existingAssignment.branch || {}), name: payload.branchName },
        phone: payload.phone,
        phoneNumber: payload.phone,
        pharmacyContactNumber: payload.phone,
        email: payload.email,
        emailAddress: payload.email,
        pharmacyEmail: payload.email,
        address: payload.address,
        pharmacyAddress: payload.address,
        currency: payload.currency,
        status: cleanStatus,
        accountStatus: cleanStatus,
        isActive: isActiveBool,
        IsActive: isActiveBool,
      }
        try {
        localStorage.setItem('pharmacyAdminAssignment', JSON.stringify(updatedAssignment))
        sessionStorage.setItem('pharmacyAdminAssignment', JSON.stringify(updatedAssignment))
      } catch {}

      // 3. Update pharmacyAdminUser
      const existingUser = readStoredValue('pharmacyAdminUser') || {}
      const updatedUser = {
        ...existingUser,
        pharmacyName: payload.pharmacyName,
        branchName: payload.branchName,
        branchLocation: payload.branchName,
        phone: payload.phone,
        phoneNumber: payload.phone,
        email: payload.email,
        emailAddress: payload.email,
        address: payload.address,
        status: cleanStatus,
        accountStatus: cleanStatus,
        isActive: isActiveBool,
        IsActive: isActiveBool,
      }
        try {
        localStorage.setItem('pharmacyAdminUser', JSON.stringify(updatedUser))
        sessionStorage.setItem('pharmacyAdminUser', JSON.stringify(updatedUser))
      } catch {}

      // 4. Update pms_admin_pharmacies_list across global and tenant scopes
      const syncPharmacyList = (storageKey) => {
          try {
          const raw = localStorage.getItem(storageKey)
          let list = raw ? JSON.parse(raw) : []
          if (!Array.isArray(list)) list = []
          const currentPharmId = String(existingAssignment.pharmacyId || existingUser.pharmacyId || '').trim()
          let matched = false

          list = list.map((item) => {
            const itemObj = item?.pharmacy || item || {}
            const itemId = String(itemObj.id || itemObj.pharmacyId || itemObj._id || '').trim()
            const itemName = String(itemObj.name || itemObj.pharmacyName || '').trim().toLowerCase()
            const isMatch = (currentPharmId && itemId === currentPharmId) ||
                            (itemName && itemName === payload.pharmacyName.toLowerCase()) ||
                            (!currentPharmId && list.length === 1)

            if (isMatch) {
              matched = true
              return {
                ...itemObj,
                name: payload.pharmacyName,
                pharmacyName: payload.pharmacyName,
                phone: payload.phone,
                pharmacyContactNumber: payload.phone,
                email: payload.email,
                emailAddress: payload.email,
                pharmacyEmail: payload.email,
                address: payload.address,
                pharmacyAddress: payload.address,
                status: cleanStatus,
                accountStatus: cleanStatus,
                isActive: isActiveBool,
                IsActive: isActiveBool,
              }
            }
            return item
          })

          if (!matched) {
            list.unshift({
              id: currentPharmId || '1',
              pharmacyId: currentPharmId || '1',
              name: payload.pharmacyName,
              pharmacyName: payload.pharmacyName,
              phone: payload.phone,
              pharmacyContactNumber: payload.phone,
              email: payload.email,
              pharmacyEmail: payload.email,
              address: payload.address,
              pharmacyAddress: payload.address,
              status: cleanStatus,
              accountStatus: cleanStatus,
              isActive: isActiveBool,
              IsActive: isActiveBool,
            })
          }

          localStorage.setItem(storageKey, JSON.stringify(list))
          sessionStorage.setItem(storageKey, JSON.stringify(list))
        } catch (e) {
          console.log('Error updating pharmacy list cache:', e)
        }
      }

      syncPharmacyList('pms_admin_pharmacies_list')
      if (typeof scopedKey === 'function') {
        syncPharmacyList(scopedKey('pms_admin_pharmacies_list'))
      }

      // 5. Update global currency
        try {
        localStorage.setItem('pms_currency', payload.currency || 'INR')
        sessionStorage.setItem('pms_currency', payload.currency || 'INR')
      } catch {}

      // 6. Broadcast live events so all components, sidebars, and tables update instantly
        try {
        window.dispatchEvent(new CustomEvent('pms:pharmacy-settings-updated', { detail: payload }))
        window.dispatchEvent(new CustomEvent('pms:settings-updated', { detail: payload }))
        window.dispatchEvent(new CustomEvent('pms:appname-changed', { detail: payload.pharmacyName }))
        window.dispatchEvent(new CustomEvent('pms:pharmacies-updated', { detail: payload }))
        window.dispatchEvent(new CustomEvent('pms:branches-updated', { detail: payload }))
        window.dispatchEvent(new CustomEvent('pms:currency-changed', { detail: payload.currency }))
        window.dispatchEvent(new StorageEvent('storage', { key: 'pharmacySettings' }))
        window.dispatchEvent(new StorageEvent('storage', { key: 'pharmacyAdminAssignment' }))
        window.dispatchEvent(new StorageEvent('storage', { key: 'pms_admin_pharmacies_list' }))
      } catch {}
    } finally {
      settingsSavingRef.current = false
      setSaving(false)
    }
  }

  async function savePaymentConfiguration() {
    if (paymentSavingRef.current) return
    if (paymentConfigured && savedGatewayEnvironment && paymentSettings.environment !== savedGatewayEnvironment && (!paymentSettings.cashfreeAppId.trim() || !paymentSettings.cashfreeSecretKey.trim())) {
      const message = 'Enter the App ID and Secret Key for the selected environment before switching Test/Live. Existing attempts still require their original merchant configuration.'
      setPaymentFeedback(message)
      showToast(message, 'error')
      return
    }
    paymentSavingRef.current = true
    setPaymentSaving(true)
    setPaymentFeedback('')
    try {
      const branchId = await resolvePaymentBranch()
      const response = await updateBranchPaymentSettings(branchId, {
        ...paymentSettings,
        merchantName: paymentSettings.merchantName.trim(),
        cashfreeAppId: paymentSettings.cashfreeAppId.trim() || null,
        cashfreeSecretKey: paymentSettings.cashfreeSecretKey.trim() || null,
        cashfreeWebhookSecret: paymentSettings.cashfreeWebhookSecret.trim() || null,
      })
      const gateway = response?.data || response || {}
      setPaymentConfigured(Boolean(gateway.configured ?? true))
      setSavedGatewayEnvironment(paymentSettings.environment)
      setPaymentSettings((current) => ({ ...current, cashfreeSecretKey: '', cashfreeWebhookSecret: '' }))

      const hasBankFields = Object.entries(bankDetails).some(([key, value]) => key !== 'accountNumber' && String(value || '').trim()) || bankDetails.accountNumber.trim()
      if (hasBankFields) {
        const bankResponse = await updatePharmacyBankDetails({
          ...bankDetails,
          accountHolder: bankDetails.accountHolder.trim(),
          bankName: bankDetails.bankName.trim(),
          accountNumber: bankDetails.accountNumber.trim() || null,
          ifsc: bankDetails.ifsc.trim().toUpperCase(),
          branchCity: bankDetails.branchCity.trim() || null,
          upiVpa: bankDetails.upiVpa.trim() || null,
        })
        const bank = bankResponse?.data || bankResponse || {}
        setBankConfigured(Boolean(bank.configured ?? true))
        setBankAccountMasked(bank.maskedAccountNumber || bankAccountMasked)
        setBankDetails((current) => ({ ...current, accountNumber: '' }))
      }
      setPaymentSettings((current) => ({ ...current, cashfreeSecretKey: '', cashfreeWebhookSecret: '' }))
      setPaymentDirty(false)
      setPaymentFeedback('Payment gateway settings saved. Cashfree payments will settle to the merchant account configured with Cashfree.')
      showToast('Payment gateway settings saved successfully.')
    } catch (error) {
      const message = error?.message || 'Could not save payment gateway settings.'
      setPaymentFeedback(message)
      showToast(message, 'error')
    } finally {
      paymentSavingRef.current = false
      setPaymentSaving(false)
    }
  }

  async function verifyPaymentGateway() {
    setPaymentVerifying(true)
    setPaymentFeedback('')
    try {
      const branchId = await resolvePaymentBranch()
      const response = await readGatewayStatus(branchId)
      const status = response?.data || response || {}
      if (!(status.credentialConfigured ?? status.credentialsConfigured ?? status.credentialsReadyForTest ?? false)) throw new Error('Save the Cashfree App ID and Secret Key before verifying credentials.')
      await verifyBranchPaymentSettings(branchId)
      setPaymentFeedback('Cashfree merchant credentials verified successfully.')
      showToast('Cashfree credentials verified successfully.')
    } catch (error) {
      const message = error?.message || 'Cashfree credential verification failed.'
      setPaymentFeedback(message)
      showToast(message, 'error')
    } finally {
      setPaymentVerifying(false)
    }
  }

  const handleChange = (key, value) => {
    setSettings((prev) => {
      const next = { ...prev, [key]: value }
      if (key === 'pharmacyName' || key === 'branchName' || key === 'currency') {
          try {
          window.dispatchEvent(new CustomEvent('pms:pharmacy-settings-updated', { detail: next }))
          window.dispatchEvent(new CustomEvent('pms:settings-updated', { detail: next }))
        } catch {}
      }
      return next
    })
  }

  return (
    <AdminLayout activeLabel="Settings" title="Pharmacy Settings" subtitle="Admin / Settings">
      <div className="stock-scroll-area">
        <form onSubmit={handleSave} className="settings-layout-container">
          
          {loading ? (
            <p className="settings-status-msg">Loading pharmacy settings...</p>
          ) : (
            <>
              <div className="settings-tabs" role="tablist" aria-label="Pharmacy settings sections">
                {SETTINGS_TABS.map((label, index) => (
                  <button key={label} type="button" role="tab" id={`settings-tab-${index}`}
                    aria-selected={activeTab === index} aria-controls={`settings-panel-${index}`}
                    tabIndex={activeTab === index ? 0 : -1}
                    onClick={() => {
                      setActiveTab(index)
                      setLogoFeedback({ type: '', message: '' })
                    }}
                    onKeyDown={(event) => {
                      let next
                      if (event.key === 'ArrowRight') next = (index + 1) % SETTINGS_TABS.length
                      if (event.key === 'ArrowLeft') next = (index + SETTINGS_TABS.length - 1) % SETTINGS_TABS.length
                      if (event.key === 'Home') next = 0
                      if (event.key === 'End') next = SETTINGS_TABS.length - 1
                      if (next !== undefined) {
                        event.preventDefault()
                        setActiveTab(next)
                        document.getElementById(`settings-tab-${next}`)?.focus()
                      }
                    }}>{label}</button>
                ))}
              </div>
              {activeTab === 5 && <section className="settings-section-card admin-payment-settings" role="tabpanel" id="settings-panel-5" aria-labelledby="settings-tab-5" tabIndex={0}>
                <h2>Cashfree Payment Gateway</h2>
                {paymentLoading ? <p className="settings-status-msg">Loading payment settings...</p> : <>
                  <p className="admin-payment-intro">Configure the pharmacy merchant account used by pharmacist checkout. Cashfree settles collected payments to the bank account registered in this merchant account.</p>
                  <div className="admin-payment-status">
                    <span className={`admin-payment-status-dot ${paymentConfigured ? 'is-ready' : ''}`} />
                    {paymentConfigured ? 'Gateway configuration found' : 'Cashfree merchant account not configured'}
                    {bankConfigured && <span className="admin-payment-bank-status">Bank details saved {bankAccountMasked ? `(${bankAccountMasked})` : ''}</span>}
                  </div>
                  <div className="settings-form-grid admin-payment-grid">
                    <div className="settings-form-group"><label htmlFor="admin-cashfree-merchant">Merchant / Pharmacy Name</label><input id="admin-cashfree-merchant" type="text" value={paymentSettings.merchantName} onChange={(event) => { setPaymentDirty(true); setPaymentSettings((current) => ({ ...current, merchantName: event.target.value })) }} placeholder={settings.pharmacyName || 'Pharmacy merchant name'} required /></div>
                    <div className="settings-form-group"><label htmlFor="admin-cashfree-environment">Cashfree Environment</label><select id="admin-cashfree-environment" value={paymentSettings.environment} onChange={(event) => { setPaymentDirty(true); setPaymentSettings((current) => ({ ...current, environment: event.target.value })) }}><option value="Test">Test / Sandbox</option><option value="Live">Live / Production</option></select></div>
                    <div className="settings-form-group"><label htmlFor="admin-cashfree-appid">Cashfree App ID</label><input id="admin-cashfree-appid" type="text" autoComplete="off" value={paymentSettings.cashfreeAppId} onChange={(event) => { setPaymentDirty(true); setPaymentSettings((current) => ({ ...current, cashfreeAppId: event.target.value })) }} placeholder="Enter Cashfree App ID" /></div>
                    <div className="settings-form-group"><label htmlFor="admin-cashfree-secret">Cashfree Secret Key</label><input id="admin-cashfree-secret" type={showGatewaySecrets ? 'text' : 'password'} autoComplete="new-password" value={paymentSettings.cashfreeSecretKey} onChange={(event) => { setPaymentDirty(true); setPaymentSettings((current) => ({ ...current, cashfreeSecretKey: event.target.value })) }} placeholder={paymentConfigured ? 'Leave blank to keep the saved secret' : 'Enter Cashfree Secret Key'} /></div>
                    <div className="settings-form-group"><label htmlFor="admin-cashfree-webhook">Webhook Secret</label><input id="admin-cashfree-webhook" type={showGatewaySecrets ? 'text' : 'password'} autoComplete="new-password" value={paymentSettings.cashfreeWebhookSecret} onChange={(event) => { setPaymentDirty(true); setPaymentSettings((current) => ({ ...current, cashfreeWebhookSecret: event.target.value })) }} placeholder="Optional; leave blank to retain saved secret" /></div>
                    <div className="settings-form-group admin-secret-actions"><span>Secrets are write-only and encrypted by the server.</span><button type="button" className="admin-payment-secondary" onClick={() => setShowGatewaySecrets((visible) => !visible)}>{showGatewaySecrets ? 'Hide secrets' : 'Show secrets'}</button></div>
                  </div>
                  <h3 className="admin-payment-subheading">Accepted Payment Methods</h3>
                  <div className="admin-payment-methods">
                    {[
                      ['cash', 'Cash at Counter'], ['upi', 'UPI / Cashfree QR'], ['card', 'Cards'],
                      ['creditCard', 'Credit Cards'], ['debitCard', 'Debit Cards'], ['netBanking', 'Net Banking'],
                      ['bankTransfer', 'Bank Transfer'], ['allowPartialPayments', 'Allow Partial Payments'],
                    ].map(([key, label]) => <label key={key} className="admin-payment-method"><input type="checkbox" checked={Boolean(paymentSettings[key])} onChange={(event) => {
                      const checked = event.target.checked
                      setPaymentDirty(true)
                      setPaymentSettings((current) => {
                        if (key === 'card') {
                          return { ...current, card: checked, creditCard: checked, debitCard: checked }
                        }
                        if (key === 'creditCard' || key === 'debitCard') {
                          const next = { ...current, [key]: checked }
                          return { ...next, card: Boolean(next.creditCard || next.debitCard) }
                        }
                        return { ...current, [key]: checked }
                      })
                    }} /><span>{label}</span></label>)}
                  </div>
                  <h3 className="admin-payment-subheading">Bank Transfer Details</h3>
                  <p className="admin-payment-intro">These details are shown to customers who choose bank transfer. The account number is encrypted and only shown here in masked form after saving.</p>
                  <div className="settings-form-grid admin-payment-grid">
                    <div className="settings-form-group"><label htmlFor="admin-bank-holder">Account Holder</label><input id="admin-bank-holder" type="text" value={bankDetails.accountHolder} onChange={(event) => setBankDetails((current) => ({ ...current, accountHolder: event.target.value }))} placeholder="Account holder name" /></div>
                    <div className="settings-form-group"><label htmlFor="admin-bank-name">Bank Name</label><input id="admin-bank-name" type="text" value={bankDetails.bankName} onChange={(event) => setBankDetails((current) => ({ ...current, bankName: event.target.value }))} placeholder="Bank name" /></div>
                    <div className="settings-form-group"><label htmlFor="admin-bank-account">Account Number {bankAccountMasked && <small>Saved: {bankAccountMasked}</small>}</label><input id="admin-bank-account" type={showGatewaySecrets ? 'text' : 'password'} inputMode="numeric" autoComplete="off" value={bankDetails.accountNumber} onChange={(event) => setBankDetails((current) => ({ ...current, accountNumber: event.target.value.replace(/\D/g, '').slice(0, 34) }))} placeholder={bankConfigured ? 'Leave blank to keep current account' : 'Enter account number'} /></div>
                    <div className="settings-form-group"><label htmlFor="admin-bank-ifsc">IFSC Code</label><input id="admin-bank-ifsc" type="text" value={bankDetails.ifsc} onChange={(event) => setBankDetails((current) => ({ ...current, ifsc: event.target.value.toUpperCase() }))} placeholder="e.g. SBIN0001234" /></div>
                    <div className="settings-form-group"><label htmlFor="admin-bank-city">Branch City</label><input id="admin-bank-city" type="text" value={bankDetails.branchCity} onChange={(event) => setBankDetails((current) => ({ ...current, branchCity: event.target.value }))} placeholder="City" /></div>
                    <div className="settings-form-group"><label htmlFor="admin-bank-upi">UPI VPA</label><input id="admin-bank-upi" type="text" value={bankDetails.upiVpa} onChange={(event) => setBankDetails((current) => ({ ...current, upiVpa: event.target.value }))} placeholder="pharmacy@bank" /></div>
                  </div>
                  {paymentFeedback && <p className="admin-payment-feedback" role="status">{paymentFeedback}</p>}
                  <div className="settings-save-bar admin-payment-savebar">
                    <button type="button" className="admin-payment-secondary" disabled={!paymentConfigured || paymentDirty || paymentVerifying || paymentSaving} onClick={verifyPaymentGateway}>{paymentVerifying ? 'Verifying...' : paymentDirty ? 'Save Changes Before Verifying' : 'Verify Cashfree'}</button>
                    <button type="submit" disabled={paymentSaving || paymentLoading}>{paymentSaving ? 'Saving Payment Settings...' : 'Save Payment Settings'}</button>
                  </div>
                </>}
              </section>}
              {activeTab === 6 && <section className="settings-section-card" role="tabpanel" id="settings-panel-6" aria-labelledby="settings-tab-6" tabIndex={0}>
                <h2>Language</h2>
                <div className="settings-form-grid">
                  <div className="settings-form-group">
                    <label htmlFor="admin-display-language">Display Language</label>
                    <select id="admin-display-language" value={language} onChange={(event) => setLanguage(event.target.value)}>
                      {LANGUAGES.map((option) => <option key={option.value} value={option.value} lang={option.value} translate="no">{option.label}</option>)}
                    </select>
                  </div>
                </div>
                <p role="status">Language changes apply immediately and are saved in this browser.</p>
              </section>}
              {activeTab === 7 && (() => {
                const activeLogoPreview = pendingPharmacyLogo || savedPharmacyLogo
                const hasLogo = Boolean(activeLogoPreview?.url)
                const activeMetrics =
                  activeLogoPreview &&
                  logoPreviewMetrics.url === activeLogoPreview.url &&
                  logoPreviewMetrics.data
                    ? logoPreviewMetrics.data
                    : {
                        naturalWidth: activeLogoPreview?.width || 0,
                        naturalHeight: activeLogoPreview?.height || 0,
                      }
                const previewLayout = hasLogo
                  ? computeLogoLayout(activeMetrics, { maxWidth: 260, maxHeight: 116 })
                  : null

                return (
                  <section className="settings-section-card admin-logo-settings" role="tabpanel" id="settings-panel-7" aria-labelledby="settings-tab-7" tabIndex={0}>
                    <h2>
                      <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="m21 15-4.5-4.5L7 20" /></svg>
                      Logo Settings
                    </h2>
                    <p className="admin-logo-intro">
                      Customize the pharmacy brand logo displayed across the Admin Dashboard and Pharmacist Dashboard sidebars for this pharmacy. Super Admin, authentication, and public pages remain unaffected.
                    </p>

                    {logoFeedback.message ? (
                      <div className={`admin-notif-banner ${logoFeedback.type === 'error' ? 'is-error' : 'is-success'}`} role="status">
                        <span>{logoFeedback.message}</span>
                      </div>
                    ) : null}

                    <div className="admin-logo-card">
                      <div
                        className={`admin-logo-preview-box${hasLogo ? ' has-image' : ''}`}
                        style={previewLayout ? previewLayout.containerStyle : undefined}
                        aria-label="Pharmacy logo preview"
                      >
                        {hasLogo ? (
                          <img
                            src={activeLogoPreview.url}
                            alt={activeLogoPreview.fileName || 'Pharmacy logo preview'}
                            style={previewLayout.imgStyle}
                            onLoad={(event) => {
                              const bounds = analyzeImageContentBounds(event.currentTarget, {
                                fallbackWidth: activeLogoPreview.width,
                                fallbackHeight: activeLogoPreview.height,
                              })
                              setLogoPreviewMetrics({ url: activeLogoPreview.url, data: bounds })
                            }}
                          />
                        ) : (
                          <span className="admin-logo-default-mark" aria-label="Default PMS icon">
                            <DefaultPmsLogoIcon />
                          </span>
                        )}
                      </div>

                      <div className="admin-logo-meta">
                        <div className="admin-logo-status-row">
                          <strong className="admin-logo-filename" translate="no">
                            {activeLogoPreview?.fileName || 'Default Pharmacy Branding'}
                          </strong>
                          {pendingPharmacyLogo ? (
                            <span className="admin-logo-badge is-pending">Preview (Unsaved)</span>
                          ) : savedPharmacyLogo ? (
                            <span className="admin-logo-badge is-saved">Active (Saved)</span>
                          ) : (
                            <span className="admin-logo-badge">Default</span>
                          )}
                        </div>

                        {activeLogoPreview ? (
                          <p className="admin-logo-details">
                            {[
                              formatLogoSize(activeLogoPreview.size),
                              activeLogoPreview.width > 0 && activeLogoPreview.height > 0
                                ? `${activeLogoPreview.width} × ${activeLogoPreview.height} px`
                                : '',
                            ].filter(Boolean).join(' · ')}
                          </p>
                        ) : null}

                        <p className="admin-logo-hint">
                          Supported formats: PNG, JPG, JPEG, SVG, or WEBP up to 2 MB. Proportions are preserved automatically with transparent background support. Saved locally in this browser for Admin &amp; Pharmacist views.
                        </p>

                        {logoError ? <p className="admin-logo-error" role="alert">{logoError}</p> : null}

                        <div className="admin-logo-actions">
                          <input
                            ref={pharmacyLogoInputRef}
                            type="file"
                            hidden
                            accept=".png,.jpg,.jpeg,.svg,.webp,image/png,image/jpeg,image/svg+xml,image/webp"
                            onChange={handlePharmacyLogoSelect}
                            aria-label="Upload pharmacy logo"
                          />
                          <button
                            type="button"
                            className="admin-logo-btn admin-logo-upload"
                            disabled={logoBusy || saving}
                            onClick={() => pharmacyLogoInputRef.current?.click()}
                          >
                            {hasLogo ? 'Replace Logo' : 'Upload Logo'}
                          </button>
                          {hasLogo ? (
                            <button
                              type="button"
                              className="admin-logo-btn admin-logo-remove"
                              disabled={logoBusy || saving}
                              onClick={handleRemovePharmacyLogo}
                            >
                              Remove Logo
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="settings-save-bar">
                      <button type="submit" disabled={logoBusy || saving}>
                        {logoBusy ? 'Saving Logo...' : 'Save Logo Settings'}
                      </button>
                    </div>
                  </section>
                )
              })()}

              {/* Card 1: Pharmacy Information */}
              {activeTab === 0 && <section className="settings-section-card" role="tabpanel" id="settings-panel-0" aria-labelledby="settings-tab-0" tabIndex={0}>
                <h2>
                  <svg viewBox="0 0 24 24"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
                  Pharmacy Information
                </h2>
                <div className="settings-form-grid">
                  <div className="settings-form-group">
                    <label>Pharmacy Name <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="text" 
                      value={settings.pharmacyName} 
                      onChange={(e) => handleChange('pharmacyName', e.target.value)} 
                      required 
                    />
                  </div>
                  <div className="settings-form-group">
                    <label>Branch / Location <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="text" 
                      value={settings.branchName} 
                      onChange={(e) => handleChange('branchName', e.target.value)} 
                      required 
                    />
                  </div>
                  <div className="settings-form-group">
                    <label>Phone Number <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="text" 
                      value={settings.phone} inputMode="numeric" maxLength={10} pattern="[0-9]{10}" 
                      onChange={(e) => handleChange('phone', digitsOnly(e.target.value))} 
                    />
                  </div>
                  <div className="settings-form-group">
                    <label>Email Address <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="email" 
                      value={settings.email} 
                      onChange={(e) => handleChange('email', e.target.value)} 
                    />
                  </div>
                  <div className="settings-form-group">
                    <label>License Number <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="text" 
                      value={settings.licenseNumber} 
                      onChange={(e) => handleChange('licenseNumber', e.target.value)} 
                      placeholder="e.g. DL-20B-123456"
                    />
                  </div>
                  <div className="settings-form-group">
                    <label>GST Number <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="text" 
                      value={settings.gstNumber} 
                      onChange={(e) => handleChange('gstNumber', e.target.value)} 
                      placeholder="e.g. 07AAAAA1111A1Z1"
                    />
                  </div>
                  <div className="settings-form-group" style={{ gridColumn: 'span 2' }}>
                    <label>Address <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="text" 
                      value={settings.address} 
                      onChange={(e) => handleChange('address', e.target.value)} 
                    />
                  </div>
                  <div className="settings-form-group">
                    <label>Pharmacy Status <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <select 
                      value={settings.status} 
                      onChange={(e) => handleChange('status', e.target.value)}
                    >
                      <option value="Active">Active</option>
                      <option value="Inactive">Inactive</option>
                    </select>
                  </div>
                </div>
                <div className="settings-save-bar">
                  <button type="submit" disabled={saving}>
                    {saving ? 'Saving Changes...' : 'Save Settings'}
                  </button>
                </div>
              </section>}

              {/* Card 2: Business Settings */}
              {activeTab === 1 && <section className="settings-section-card" role="tabpanel" id="settings-panel-1" aria-labelledby="settings-tab-1" tabIndex={0}>
                <h2>
                  <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>
                  Business Settings
                </h2>
                <div className="settings-form-grid">
                  <div className="settings-form-group">
                    <label>Currency <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <select 
                      value={settings.currency} 
                      onChange={(e) => handleChange('currency', e.target.value)}
                    >
                      <option value="INR">INR (₹)</option>
                      <option value="USD">USD ($)</option>
                      <option value="EUR">EUR (€)</option>
                      <option value="GBP">GBP (£)</option>
                    </select>
                  </div>
                  <div className="settings-form-group">
                    <label>Tax / GST Rate (%) <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="number" 
                      value={settings.taxRate} 
                      onChange={(e) => handleChange('taxRate', e.target.value)} 
                      min="0"
                      max="100"
                    />
                  </div>
                  <div className="settings-form-group">
                    <label>Invoice Prefix <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="text" 
                      value={settings.invoicePrefix} 
                      onChange={(e) => handleChange('invoicePrefix', e.target.value)} 
                    />
                  </div>
                  <div className="settings-form-group">
                    <label>Payment Terms <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <select 
                      value={settings.paymentTerms} 
                      onChange={(e) => handleChange('paymentTerms', e.target.value)}
                    >
                      <option value="Due on Receipt">Due on Receipt</option>
                      <option value="Net 15">Net 15</option>
                      <option value="Net 30">Net 30</option>
                      <option value="Net 60">Net 60</option>
                    </select>
                  </div>
                  <div className="settings-form-group">
                    <label>Business Hours <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="text" 
                      value={settings.businessHours} 
                      onChange={(e) => handleChange('businessHours', e.target.value)} 
                    />
                  </div>
                </div>
                <div className="settings-save-bar">
                  <button type="submit" disabled={saving}>
                    {saving ? 'Saving Changes...' : 'Save Settings'}
                  </button>
                </div>
              </section>}

              {/* Card 3: Inventory Settings */}
              {activeTab === 2 && <section className="settings-section-card" role="tabpanel" id="settings-panel-2" aria-labelledby="settings-tab-2" tabIndex={0}>
                <h2>
                  <svg viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/></svg>
                  Inventory Settings
                </h2>
                <div className="settings-form-grid" style={{ marginBottom: '20px' }}>
                  <div className="settings-form-group">
                    <label>Low Stock Threshold (units) <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="number" 
                      value={settings.lowStockThreshold} 
                      onChange={(e) => handleChange('lowStockThreshold', e.target.value)} 
                      min="1"
                    />
                  </div>
                  <div className="settings-form-group">
                    <label>Expiry Alert Horizon (Days) <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="number" 
                      value={settings.expiryAlertDays} 
                      onChange={(e) => handleChange('expiryAlertDays', e.target.value)} 
                      min="1"
                    />
                  </div>
                </div>
                <div className="settings-toggle-group">
                  <div className="settings-toggle-row">
                    <div className="settings-toggle-info">
                      <label htmlFor="toggle-stock-mgnt">Stock Management <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                      <p>Automatically adjust stock levels on sales and returns</p>
                    </div>
                    <label className="settings-switch">
                      <input 
                        id="toggle-stock-mgnt"
                        type="checkbox" 
                        checked={settings.stockManagement} 
                        onChange={(e) => handleChange('stockManagement', e.target.checked)} 
                      />
                      <span className="settings-slider"></span>
                    </label>
                  </div>
                  <div className="settings-toggle-row">
                    <div className="settings-toggle-info">
                      <label htmlFor="toggle-batch-tracking">Batch & Expiry Tracking <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                      <p>Require batch number and expiry dates for inventory stock-in</p>
                    </div>
                    <label className="settings-switch">
                      <input 
                        id="toggle-batch-tracking"
                        type="checkbox" 
                        checked={settings.batchTracking} 
                        onChange={(e) => handleChange('batchTracking', e.target.checked)} 
                      />
                      <span className="settings-slider"></span>
                    </label>
                  </div>
                </div>
                <div className="settings-save-bar">
                  <button type="submit" disabled={saving}>
                    {saving ? 'Saving Changes...' : 'Save Settings'}
                  </button>
                </div>
              </section>}

              {/* Card 4: Sales & Purchase Settings */}
              {activeTab === 3 && <section className="settings-section-card" role="tabpanel" id="settings-panel-3" aria-labelledby="settings-tab-3" tabIndex={0}>
                <h2>
                  <svg viewBox="0 0 24 24"><rect x="1" y="4" width="22" height="16" rx="2" ry="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>
                  Sales & Purchase Settings
                </h2>
                <MedicineBillSettings value={settings.billTemplate} onChange={value => handleChange('billTemplate', value)} />
                <div className="settings-form-grid" style={{ marginBottom: '20px' }}>
                  <div className="settings-form-group">
                    <label>Maximum Allowed Discount (%) <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="number" 
                      value={settings.maxDiscount} 
                      onChange={(e) => handleChange('maxDiscount', e.target.value)} 
                      min="0"
                      max="100"
                    />
                  </div>
                  <div className="settings-form-group">
                    <label>Sales Invoice Details <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <select 
                      value={settings.invoiceSettings} 
                      onChange={(e) => handleChange('invoiceSettings', e.target.value)}
                    >
                      <option value="Show Tax Details">Show Tax Details</option>
                      <option value="Hide Tax Details">Hide Tax Details</option>
                      <option value="Minimal Layout">Minimalist Layout</option>
                    </select>
                  </div>
                  <div className="settings-form-group">
                    <label>Return Window (Days) <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                    <input 
                      type="number" 
                      value={settings.returnWindowDays} 
                      onChange={(e) => handleChange('returnWindowDays', e.target.value)} 
                      min="0"
                    />
                  </div>
                </div>
                <div className="settings-toggle-group">
                  <div className="settings-toggle-row">
                    <div className="settings-toggle-info">
                      <label htmlFor="toggle-auto-reorder">Automatic Reordering <span className="req-star" style={{ color: '#ef4444', marginLeft: '3px' }}>*</span></label>
                      <p>Generate draft purchase orders when stock falls below threshold</p>
                    </div>
                    <label className="settings-switch">
                      <input 
                        id="toggle-auto-reorder"
                        type="checkbox" 
                        checked={settings.autoReorder} 
                        onChange={(e) => handleChange('autoReorder', e.target.checked)} 
                      />
                      <span className="settings-slider"></span>
                    </label>
                  </div>
                </div>
                <div className="settings-save-bar">
                  <button type="submit" disabled={saving}>
                    {saving ? 'Saving Changes...' : 'Save Settings'}
                  </button>
                </div>
              </section>}

              {/* Card 5: Notification Settings */}
              {activeTab === 4 && <section className="settings-section-card admin-notif-settings" role="tabpanel" id="settings-panel-4" aria-labelledby="settings-tab-4" tabIndex={0}>
                <h2>
                  <svg viewBox="0 0 24 24"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
                  Notification Settings
                </h2>

                <div className="admin-notif-meta-grid">
                  <div className="admin-notif-recipient-box">
                    <span className="admin-notif-meta-label">Registered Admin Notification Recipient</span>
                    <strong className="admin-notif-meta-value" translate="no">
                      {adminRecipientEmail || 'No authenticated email available on this admin profile'}
                    </strong>
                    <small className="admin-notif-meta-hint">
                      Resolved from your authenticated Admin profile. Email alerts are delivered via the backend notification outbox.
                    </small>
                    {adminRecipientEmail ? (
                      <div style={{ marginTop: '10px', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="admin-payment-secondary"
                          onClick={handleSendTestEmail}
                          disabled={testingEmail || notifLoading}
                        >
                          {testingEmail ? 'Sending Test Email...' : 'Send Test Email'}
                        </button>
                        {testEmailStatus ? (
                          <small className="admin-notif-meta-hint" role="status">
                            Delivery status: <strong>{testEmailStatus}</strong>
                          </small>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  <div className="admin-notif-threshold-box">
                    <div className="settings-form-group">
                      <label htmlFor="notif-expiry-horizon">Expiry Warning Period (Days) <span className="req-star">*</span></label>
                      <select
                        id="notif-expiry-horizon"
                        value={['7', '15', '30', '60', '90'].includes(String(notifSettings.expiryWarningDays)) ? String(notifSettings.expiryWarningDays) : '30'}
                        onChange={(e) => handleNotifChange('expiryWarningDays', Number(e.target.value))}
                      >
                        <option value="7">7 Days</option>
                        <option value="15">15 Days</option>
                        <option value="30">30 Days</option>
                        <option value="60">60 Days</option>
                        <option value="90">90 Days</option>
                      </select>
                      <small className="admin-notif-meta-hint">
                        Persisted in Admin Notification Settings · Low stock threshold: {settings.lowStockThreshold || '10'} units
                      </small>
                    </div>
                  </div>
                </div>

                {notifLoading ? (
                  <div className="admin-notif-banner" role="status">
                    <span>Loading notification settings from server...</span>
                  </div>
                ) : !notifLoaded && notifError ? (
                  <div className="admin-notif-banner is-error" role="alert">
                    <span>{notifError}</span>
                    <button type="button" className="admin-payment-secondary" onClick={loadNotificationSettings}>Retry Load</button>
                  </div>
                ) : null}

                {settingsFeedback.message ? (
                  <div className={`admin-notif-banner ${settingsFeedback.type === 'error' ? 'is-error' : 'is-success'}`} role="status">
                    <span>{settingsFeedback.message}</span>
                  </div>
                ) : null}

                <div className="admin-notif-matrix" role="region" aria-label="Notification category preferences">
                  <div className="admin-notif-matrix-head">
                    <span>Notification Category</span>
                    <span>In-App Alerts</span>
                    <span>Email Notifications</span>
                  </div>

                  {[
                    {
                      id: 'low-stock',
                      title: 'Low Stock Notifications',
                      description: `Alert when available stock drops to or below the configured reorder / low-stock threshold (${settings.lowStockThreshold || '10'} units).`,
                      inAppChecked: Boolean(notifSettings.lowStockInApp),
                      onInAppChange: (checked) => handleNotifChange('lowStockInApp', checked),
                      emailChecked: Boolean(notifSettings.lowStockEmail),
                      onEmailChange: (checked) => handleNotifChange('lowStockEmail', checked),
                    },
                    {
                      id: 'out-of-stock',
                      title: 'Out of Stock Notifications',
                      description: 'Critical alert when available stock reaches zero.',
                      inAppChecked: Boolean(notifSettings.outOfStockInApp),
                      onInAppChange: (checked) => handleNotifChange('outOfStockInApp', checked),
                      emailChecked: Boolean(notifSettings.outOfStockEmail),
                      onEmailChange: (checked) => handleNotifChange('outOfStockEmail', checked),
                    },
                    {
                      id: 'near-expiry',
                      title: 'Near Expiry Alerts',
                      description: `Alert when active batches fall within the ${notifSettings.expiryWarningDays || 30}-day expiry warning period.`,
                      inAppChecked: Boolean(notifSettings.nearExpiryInApp),
                      onInAppChange: (checked) => handleNotifChange('nearExpiryInApp', checked),
                      emailChecked: Boolean(notifSettings.nearExpiryEmail),
                      onEmailChange: (checked) => handleNotifChange('nearExpiryEmail', checked),
                    },
                    {
                      id: 'expired-medicine',
                      title: 'Expired Medicine Alerts',
                      description: 'Critical alert for medicine batches past their expiration date.',
                      inAppChecked: Boolean(notifSettings.expiredStockInApp),
                      onInAppChange: (checked) => handleNotifChange('expiredStockInApp', checked),
                      emailChecked: Boolean(notifSettings.expiredStockEmail),
                      onEmailChange: (checked) => handleNotifChange('expiredStockEmail', checked),
                    },
                    {
                      id: 'purchase-order',
                      title: 'Purchase Order Warnings',
                      description: 'Warnings for overdue, pending, or updated supplier purchase orders.',
                      inAppChecked: Boolean(notifSettings.purchaseOrderInApp),
                      onInAppChange: (checked) => handleNotifChange('purchaseOrderInApp', checked),
                      emailChecked: Boolean(notifSettings.purchaseOrderEmail),
                      onEmailChange: (checked) => handleNotifChange('purchaseOrderEmail', checked),
                    },
                    {
                      id: 'stock-transfer',
                      title: 'Stock Transfer Warnings',
                      description: 'Warnings for delayed, cancelled, dispatched, or received branch stock transfers.',
                      inAppChecked: Boolean(notifSettings.stockTransferInApp),
                      onInAppChange: (checked) => handleNotifChange('stockTransferInApp', checked),
                      emailChecked: Boolean(notifSettings.stockTransferEmail),
                      onEmailChange: (checked) => handleNotifChange('stockTransferEmail', checked),
                    },
                  ].map((row) => (
                    <div className="admin-notif-matrix-row" key={row.id}>
                      <div className="admin-notif-row-copy">
                        <strong>{row.title}</strong>
                        <p>{row.description}</p>
                      </div>

                      <div className="admin-notif-channel-cell">
                        <label className="settings-switch" aria-label={`${row.title} In-App Alerts`}>
                          <input
                            id={`toggle-${row.id}-inapp`}
                            type="checkbox"
                            checked={row.inAppChecked}
                            onChange={(e) => row.onInAppChange(e.target.checked)}
                          />
                          <span className="settings-slider"></span>
                        </label>
                        <small className="is-supported">{row.inAppChecked ? 'Enabled' : 'Disabled'}</small>
                      </div>

                      <div className="admin-notif-channel-cell">
                        <label className="settings-switch" aria-label={`${row.title} Email Notifications`}>
                          <input
                            id={`toggle-${row.id}-email`}
                            type="checkbox"
                            checked={row.emailChecked}
                            onChange={(e) => row.onEmailChange(e.target.checked)}
                          />
                          <span className="settings-slider"></span>
                        </label>
                        <small className="is-supported">{row.emailChecked ? 'Enabled' : 'Disabled'}</small>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="settings-save-bar">
                  <button type="submit" disabled={saving || notifLoading}>
                    {saving ? 'Saving Changes...' : 'Save Settings'}
                  </button>
                </div>
              </section>}

            </>
          )}

        </form>
      </div>
    </AdminLayout>
  )
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BrandingContext } from './useBranding'
import { authTokenFor, getPharmacyBranding, getPublicBranding } from '../config/api'
import {
  LOGO_META_STORAGE_KEY,
  LOGO_UPDATED_EVENT,
  PHARMACY_LOGO_META_PREFIX,
  PHARMACY_LOGO_UPDATED_EVENT,
  analyzeImageContentBounds,
  loadAppLogo,
  loadPharmacyLogo,
  readStoredLogoMeta,
  readStoredPharmacyLogoMeta,
  revalidateAppLogo,
  revalidatePharmacyLogo,
} from '../services/appLogoStorage'

function readStoredAppName() {
  try {
    const direct = localStorage.getItem('pms_app_name') || sessionStorage.getItem('pms_app_name')
    if (direct && String(direct).trim()) return String(direct).trim()
    const raw = localStorage.getItem('pms_system_settings') || sessionStorage.getItem('pms_system_settings')
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed?.appName && String(parsed.appName).trim()) {
        return String(parsed.appName).trim()
      }
    }
  } catch {
    // Ignore storage read failures
  }
  return 'PMS'
}

const emptyLogoState = {
  url: '',
  fileName: '',
  mimeType: '',
  size: 0,
  width: 0,
  height: 0,
  updatedAt: '',
  version: '',
  loading: true,
  failed: false,
}

export function BrandingProvider({ children }) {
  const [logoState, setLogoState] = useState(emptyLogoState)
  const [metricsState, setMetricsState] = useState({ url: '', data: null })
  const [pharmacyLogoState, setPharmacyLogoState] = useState({ ...emptyLogoState, loading: false })
  const [pharmacyMetricsState, setPharmacyMetricsState] = useState({ url: '', data: null })
  const [appName, setAppName] = useState(readStoredAppName)
  const [pharmacyName, setPharmacyName] = useState('')

  const objectUrlRef = useRef('')
  const pendingRevokeRef = useRef(null)
  const pharmacyUrlRef = useRef('')
  const pharmacyPendingRevokeRef = useRef(null)
  const lastRevalidateAtRef = useRef(0)

  const applyRecord = useCallback((record) => {
    const meta = readStoredLogoMeta()
    if (record?.blob && meta?.hasCustomLogo !== false) {
      const nextUrl = URL.createObjectURL(record.blob)
      const previousUrl = objectUrlRef.current
      objectUrlRef.current = nextUrl
      if (previousUrl && previousUrl !== nextUrl) {
        // Defer revocation briefly so in-flight <img> elements cleanly swap to nextUrl first.
        const timer = window.setTimeout(() => {
          try { URL.revokeObjectURL(previousUrl) } catch { /* ignore revoke failure */ }
        }, 200)
        pendingRevokeRef.current = timer
      }
      setLogoState({
        url: nextUrl,
        fileName: record.fileName || meta?.fileName || 'custom-logo',
        mimeType: record.mimeType || meta?.mimeType || '',
        size: Number(record.size || meta?.size || record.blob?.size || 0),
        width: Number(record.width || meta?.width || 0),
        height: Number(record.height || meta?.height || 0),
        updatedAt: record.updatedAt || meta?.updatedAt || '',
        version: record.signature || meta?.version || record.updatedAt || '',
        loading: false,
        failed: false,
      })
      return
    }

    const previousUrl = objectUrlRef.current
    objectUrlRef.current = ''
    if (previousUrl) {
      try { URL.revokeObjectURL(previousUrl) } catch { /* ignore revoke failure */ }
    }
    setLogoState({
      ...emptyLogoState,
      loading: false,
    })
  }, [])

  const applyPharmacyRecord = useCallback((record) => {
    const meta = readStoredPharmacyLogoMeta()
    if (record?.blob && meta?.hasCustomLogo !== false) {
      const nextUrl = URL.createObjectURL(record.blob)
      const previousUrl = pharmacyUrlRef.current
      pharmacyUrlRef.current = nextUrl
      if (previousUrl && previousUrl !== nextUrl) {
        const timer = window.setTimeout(() => {
          try { URL.revokeObjectURL(previousUrl) } catch { /* ignore revoke failure */ }
        }, 200)
        pharmacyPendingRevokeRef.current = timer
      }
      setPharmacyLogoState({
        url: nextUrl,
        fileName: record.fileName || meta?.fileName || 'pharmacy-logo',
        mimeType: record.mimeType || meta?.mimeType || '',
        size: Number(record.size || meta?.size || record.blob?.size || 0),
        width: Number(record.width || meta?.width || 0),
        height: Number(record.height || meta?.height || 0),
        updatedAt: record.updatedAt || meta?.updatedAt || '',
        version: record.signature || meta?.version || record.updatedAt || '',
        loading: false,
        failed: false,
      })
      return
    }

    const previousUrl = pharmacyUrlRef.current
    pharmacyUrlRef.current = ''
    if (previousUrl) {
      try { URL.revokeObjectURL(previousUrl) } catch { /* ignore revoke failure */ }
    }
    setPharmacyLogoState({
      ...emptyLogoState,
      loading: false,
    })
  }, [])

  const syncLogoFromStorage = useCallback(async ({ revalidate = false } = {}) => {
    try {
      const record = await loadAppLogo()
      applyRecord(record)

      if (revalidate) {
        lastRevalidateAtRef.current = Date.now()
        await revalidateAppLogo()
      }
    } catch {
      setLogoState((prev) => ({ ...prev, loading: false }))
    }
  }, [applyRecord])

  const syncSystemBrandingFromServer = useCallback(async () => {
    try {
      const data = await getPublicBranding()
      const remoteName = String(data?.appName || data?.AppName || '').trim()
      if (remoteName) {
        setAppName(remoteName)
        try {
          localStorage.setItem('pms_app_name', remoteName)
          sessionStorage.setItem('pms_app_name', remoteName)
        } catch { /* ignore storage errors */ }
      }
    } catch { /* ignore offline public branding errors */ }
  }, [])

  const hasPharmacySessionToken = useCallback(() => {
    if (typeof window !== 'undefined' && String(window.location?.pathname || '').startsWith('/super-admin')) {
      return false
    }
    const pathname = typeof window !== 'undefined' ? String(window.location?.pathname || '') : ''
    if (pathname.startsWith('/pharmacist')) {
      return Boolean(authTokenFor('pharmacy/branding', 'pharmacist'))
    }
    if (pathname.startsWith('/admin')) {
      return Boolean(authTokenFor('pharmacy/branding', 'pharmacyAdmin'))
    }
    return Boolean(authTokenFor('pharmacy/branding', 'pharmacyAdmin') || authTokenFor('pharmacy/branding', 'pharmacist'))
  }, [])

  const syncPharmacyLogoFromStorage = useCallback(async ({ revalidate = false } = {}) => {
    try {
      const record = await loadPharmacyLogo()
      applyPharmacyRecord(record)
      if (revalidate && hasPharmacySessionToken()) {
        await revalidatePharmacyLogo()
      }
    } catch {
      setPharmacyLogoState((prev) => ({ ...prev, loading: false }))
    }
  }, [applyPharmacyRecord, hasPharmacySessionToken])

  const syncPharmacyBrandingFromServer = useCallback(async () => {
    if (!hasPharmacySessionToken()) {
      setPharmacyName('')
      return
    }
    try {
      const data = await getPharmacyBranding()
      const remotePharmacyName = String(data?.pharmacyName || data?.PharmacyName || '').trim()
      if (remotePharmacyName) {
        setPharmacyName(remotePharmacyName)
      }
    } catch { /* ignore when not logged in as pharmacy user */ }
  }, [])

  useEffect(() => {
    let active = true
    ;(async () => {
      await Promise.all([
        syncLogoFromStorage({ revalidate: true }),
        syncSystemBrandingFromServer(),
        syncPharmacyLogoFromStorage({ revalidate: true }),
        syncPharmacyBrandingFromServer(),
      ])
    })()

    function handleLogoChanged() {
      if (active) syncLogoFromStorage({ revalidate: false })
    }

    function handlePharmacyLogoChanged() {
      if (active) syncPharmacyLogoFromStorage({ revalidate: false })
    }

    function handleAuthStateChanged() {
      if (active) {
        syncSystemBrandingFromServer()
        syncPharmacyLogoFromStorage({ revalidate: true })
        syncPharmacyBrandingFromServer()
      }
    }

    function handleAppNameChanged(event) {
      if (!active) return
      const updated = event?.detail?.appName !== undefined
        ? event.detail.appName
        : (typeof event?.detail === 'string' ? event.detail : '')
      if (typeof updated === 'string' && updated.trim()) {
        setAppName(updated.trim())
      } else {
        setAppName(readStoredAppName())
      }
    }

    function handleStorage(event) {
      if (!active) return
      if (!event?.key || event.key === LOGO_META_STORAGE_KEY) {
        syncLogoFromStorage({ revalidate: false })
      }
      if (
        !event?.key ||
        event.key.startsWith(PHARMACY_LOGO_META_PREFIX) ||
        event.key === 'workingPharmacyId' ||
        event.key === 'pharmacyAdminAssignment' ||
        event.key === 'pharmacistAssignment'
      ) {
        syncPharmacyLogoFromStorage()
      }
      if (!event?.key || event.key === 'pms_app_name' || event.key === 'pms_system_settings') {
        setAppName(readStoredAppName())
      }
    }

    function handleVisibilityChange() {
      if (!active || document.visibilityState !== 'visible') return
      if (Date.now() - lastRevalidateAtRef.current < 5000) return
      lastRevalidateAtRef.current = Date.now()
      revalidateAppLogo().catch(() => {})
      syncSystemBrandingFromServer().catch(() => {})
      if (hasPharmacySessionToken()) {
        revalidatePharmacyLogo().catch(() => {})
        syncPharmacyBrandingFromServer().catch(() => {})
      }
    }

    window.addEventListener(LOGO_UPDATED_EVENT, handleLogoChanged)
    window.addEventListener(PHARMACY_LOGO_UPDATED_EVENT, handlePharmacyLogoChanged)
    window.addEventListener('pms:auth-login', handleAuthStateChanged)
    window.addEventListener('pms:auth-logout', handleAuthStateChanged)
    window.addEventListener('pms:pharmacy-settings-updated', handlePharmacyLogoChanged)
    window.addEventListener('pms:settings-updated', handleAppNameChanged)
    window.addEventListener('pms:appname-changed', handleAppNameChanged)
    window.addEventListener('storage', handleStorage)
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      active = false
      window.removeEventListener(LOGO_UPDATED_EVENT, handleLogoChanged)
      window.removeEventListener(PHARMACY_LOGO_UPDATED_EVENT, handlePharmacyLogoChanged)
      window.removeEventListener('pms:auth-login', handleAuthStateChanged)
      window.removeEventListener('pms:auth-logout', handleAuthStateChanged)
      window.removeEventListener('pms:pharmacy-settings-updated', handlePharmacyLogoChanged)
      window.removeEventListener('pms:settings-updated', handleAppNameChanged)
      window.removeEventListener('pms:appname-changed', handleAppNameChanged)
      window.removeEventListener('storage', handleStorage)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      if (pendingRevokeRef.current) window.clearTimeout(pendingRevokeRef.current)
      if (pharmacyPendingRevokeRef.current) window.clearTimeout(pharmacyPendingRevokeRef.current)
      if (objectUrlRef.current) {
        try { URL.revokeObjectURL(objectUrlRef.current) } catch { /* ignore revoke failure */ }
        objectUrlRef.current = ''
      }
      if (pharmacyUrlRef.current) {
        try { URL.revokeObjectURL(pharmacyUrlRef.current) } catch { /* ignore revoke failure */ }
        pharmacyUrlRef.current = ''
      }
    }
  }, [syncLogoFromStorage, syncPharmacyBrandingFromServer, syncPharmacyLogoFromStorage, syncSystemBrandingFromServer])

  const markLogoFailed = useCallback((failedUrl) => {
    setLogoState((prev) => {
      if (!prev.url || (failedUrl && prev.url !== failedUrl)) return prev
      return { ...prev, failed: true }
    })
  }, [])

  const markPharmacyLogoFailed = useCallback((failedUrl) => {
    setPharmacyLogoState((prev) => {
      if (!prev.url || (failedUrl && prev.url !== failedUrl)) return prev
      return { ...prev, failed: true }
    })
  }, [])

  const recordLogoImageLoad = useCallback((url, imgElement) => {
    if (!url || !imgElement) return
    setMetricsState((prev) => {
      if (prev.url === url && prev.data) return prev
      const bounds = analyzeImageContentBounds(imgElement, {
        fallbackWidth: logoState.width,
        fallbackHeight: logoState.height,
      })
      return { url, data: bounds }
    })
  }, [logoState.height, logoState.width])

  const recordPharmacyLogoImageLoad = useCallback((url, imgElement) => {
    if (!url || !imgElement) return
    setPharmacyMetricsState((prev) => {
      if (prev.url === url && prev.data) return prev
      const bounds = analyzeImageContentBounds(imgElement, {
        fallbackWidth: pharmacyLogoState.width,
        fallbackHeight: pharmacyLogoState.height,
      })
      return { url, data: bounds }
    })
  }, [pharmacyLogoState.height, pharmacyLogoState.width])

  const refreshBranding = useCallback(
    () => syncLogoFromStorage({ revalidate: true }),
    [syncLogoFromStorage]
  )

  const value = useMemo(() => {
    const hasCustomLogo = Boolean(logoState.url) && !logoState.failed
    const activeMetrics =
      metricsState.url === logoState.url && metricsState.data
        ? metricsState.data
        : { naturalWidth: logoState.width, naturalHeight: logoState.height }

    const hasCustomPharmacyLogo = Boolean(pharmacyLogoState.url) && !pharmacyLogoState.failed
    const activePharmacyMetrics =
      pharmacyMetricsState.url === pharmacyLogoState.url && pharmacyMetricsState.data
        ? pharmacyMetricsState.data
        : { naturalWidth: pharmacyLogoState.width, naturalHeight: pharmacyLogoState.height }

    return {
      logoUrl: logoState.url,
      fileName: logoState.fileName,
      mimeType: logoState.mimeType,
      size: logoState.size,
      width: logoState.width,
      height: logoState.height,
      updatedAt: logoState.updatedAt,
      version: logoState.version,
      loading: logoState.loading,
      failed: logoState.failed,
      hasCustomLogo,
      activeMetrics,
      appName,
      pharmacyName,
      markLogoFailed,
      recordLogoImageLoad,
      refreshBranding,
      syncPharmacyLogo: syncPharmacyLogoFromStorage,
      pharmacyLogo: {
        url: pharmacyLogoState.url,
        fileName: pharmacyLogoState.fileName,
        mimeType: pharmacyLogoState.mimeType,
        size: pharmacyLogoState.size,
        width: pharmacyLogoState.width,
        height: pharmacyLogoState.height,
        updatedAt: pharmacyLogoState.updatedAt,
        version: pharmacyLogoState.version,
        loading: pharmacyLogoState.loading,
        failed: pharmacyLogoState.failed,
        hasCustomLogo: hasCustomPharmacyLogo,
        activeMetrics: activePharmacyMetrics,
        markFailed: markPharmacyLogoFailed,
        recordImageLoad: recordPharmacyLogoImageLoad,
      },
    }
  }, [
    appName,
    pharmacyName,
    logoState,
    markLogoFailed,
    markPharmacyLogoFailed,
    metricsState,
    pharmacyLogoState,
    pharmacyMetricsState,
    recordLogoImageLoad,
    recordPharmacyLogoImageLoad,
    refreshBranding,
    syncPharmacyLogoFromStorage,
  ])

  return (
    <BrandingContext.Provider value={value}>
      {children}
    </BrandingContext.Provider>
  )
}

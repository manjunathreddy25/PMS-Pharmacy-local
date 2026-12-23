import {
  apiUrl,
  authTokenFor,
  deletePharmacyLogo,
  deleteSuperAdminLogo,
  uploadPharmacyLogo,
  uploadSuperAdminLogo,
} from '../config/api.js'

const LOGO_DB_NAME = 'pms-branding-storage'
const LOGO_STORE_NAME = 'assets'
const LOGO_RECORD_KEY = 'app-logo'
export const LOGO_META_STORAGE_KEY = 'pms_app_logo_meta'
export const LOGO_UPDATED_EVENT = 'pms:applogo-changed'
export const MAX_LOGO_SIZE_BYTES = 2 * 1024 * 1024 // 2 MB

export const SUPPORTED_LOGO_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/svg+xml',
  'image/webp',
]

function hasBytesPrefix(bytes, prefix, offset = 0) {
  if (!bytes || bytes.length < offset + prefix.length) return false
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[offset + i] !== prefix[i]) return false
  }
  return true
}

/**
 * Inspects actual file header bytes (magic numbers / SVG XML text) rather than
 * trusting file extensions alone.
 */
export function detectLogoMimeFromBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return ''

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (hasBytesPrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png'
  }

  // JPEG / JPG: FF D8 FF
  if (hasBytesPrefix(bytes, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg'
  }

  // WEBP: "RIFF" at 0 and "WEBP" at 8
  if (
    hasBytesPrefix(bytes, [0x52, 0x49, 0x46, 0x46], 0) &&
    hasBytesPrefix(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return 'image/webp'
  }

  // SVG: UTF-8 text (optional BOM + XML declaration / comments) starting with <svg
  try {
    const sample = bytes.subarray(0, Math.min(bytes.length, 2048))
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(sample).replace(/^\uFEFF/, '').trim()
    const stripped = decoded
      .replace(/^<\?xml[\s\S]*?\?>\s*/i, '')
      .replace(/^(?:<!--[\s\S]*?-->\s*)*/g, '')
      .replace(/^<!DOCTYPE[\s\S]*?>\s*/i, '')
      .trim()
    if (/^<svg[\s>]/i.test(stripped)) {
      return 'image/svg+xml'
    }
  } catch {
    // Non-UTF8 binary data is not a valid SVG.
  }

  return ''
}

/**
 * Strips dangerous elements and inline event handlers / script URLs from SVG text.
 */
export function sanitizeSvgMarkup(svgText) {
  const raw = String(svgText || '').replace(/^\uFEFF/, '').trim()
  if (!raw) throw new Error('The selected SVG file is empty.')

  if (typeof DOMParser !== 'undefined' && typeof XMLSerializer !== 'undefined') {
    const parser = new DOMParser()
    const doc = parser.parseFromString(raw, 'image/svg+xml')
    if (doc.querySelector('parsererror')) {
      throw new Error('The selected SVG file is invalid or corrupted.')
    }
    const root = doc.documentElement
    if (!root || root.nodeName.toLowerCase() !== 'svg') {
      throw new Error('The selected file is not a valid SVG logo.')
    }

    const blockedTags = ['script', 'foreignobject', 'iframe', 'object', 'embed', 'meta', 'link']
    for (const tag of blockedTags) {
      const nodes = [...root.querySelectorAll(tag)]
      for (const node of nodes) node.remove()
    }

    const allElements = [root, ...root.querySelectorAll('*')]
    for (const el of allElements) {
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase()
        const value = String(attr.value || '').trim()
        if (name.startsWith('on')) {
          el.removeAttribute(attr.name)
          continue
        }
        if ((name === 'href' || name === 'xlink:href' || name === 'src') && /^\s*(javascript:|data:text\/html)/i.test(value)) {
          el.removeAttribute(attr.name)
        }
      }
    }

    return new XMLSerializer().serializeToString(root)
  }

  // Fallback sanitization when DOMParser is unavailable (e.g., Node tests)
  if (!/<svg[\s>]/i.test(raw) || !/<\/svg>|\/>/i.test(raw)) {
    throw new Error('The selected SVG file is invalid or corrupted.')
  }
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|xlink:href|src)\s*=\s*("javascript:[^"]*"|'javascript:[^']*')/gi, '')
}

export function parseSvgViewBoxDimensions(svgText) {
  const raw = String(svgText || '')
  const vbMatch = raw.match(/viewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i)
  if (vbMatch) {
    const w = Number(vbMatch[1])
    const h = Number(vbMatch[2])
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { width: w, height: h }
    }
  }
  const wMatch = raw.match(/\bwidth\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i)
  const hMatch = raw.match(/\bheight\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i)
  if (wMatch && hMatch) {
    const w = Number(wMatch[1])
    const h = Number(hMatch[1])
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { width: w, height: h }
    }
  }
  return { width: 0, height: 0 }
}

export function analyzeImageContentBounds(img, { fallbackWidth = 0, fallbackHeight = 0 } = {}) {
  const natW = (img?.naturalWidth || 0) > 0 ? img.naturalWidth : fallbackWidth
  const natH = (img?.naturalHeight || 0) > 0 ? img.naturalHeight : fallbackHeight
  const base = {
    naturalWidth: natW,
    naturalHeight: natH,
    contentWidth: natW,
    contentHeight: natH,
    leftFrac: 0,
    topFrac: 0,
    widthFrac: 1,
    heightFrac: 1,
    trimmed: false,
  }

  if (!img || natW <= 0 || natH <= 0 || typeof document === 'undefined') {
    return base
  }

  try {
    const maxSample = 256
    const scale = Math.min(1, maxSample / Math.max(natW, natH))
    const cw = Math.max(1, Math.round(natW * scale))
    const ch = Math.max(1, Math.round(natH * scale))
    const canvas = document.createElement('canvas')
    canvas.width = cw
    canvas.height = ch
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return base

    ctx.drawImage(img, 0, 0, cw, ch)
    const { data } = ctx.getImageData(0, 0, cw, ch)

    let hasAlpha = false
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 250) {
        hasAlpha = true
        break
      }
    }

    const cornerIdx = (x, y) => (y * cw + x) * 4
    const corners = [
      cornerIdx(0, 0),
      cornerIdx(cw - 1, 0),
      cornerIdx(0, ch - 1),
      cornerIdx(cw - 1, ch - 1),
    ]
    const trimNearWhite =
      !hasAlpha &&
      corners.every((idx) => data[idx] >= 246 && data[idx + 1] >= 246 && data[idx + 2] >= 246)

    if (!hasAlpha && !trimNearWhite) return base

    let minX = cw
    let minY = ch
    let maxX = -1
    let maxY = -1

    for (let y = 0; y < ch; y += 1) {
      for (let x = 0; x < cw; x += 1) {
        const idx = (y * cw + x) * 4
        const visible = hasAlpha
          ? data[idx + 3] > 12
          : data[idx] < 246 || data[idx + 1] < 246 || data[idx + 2] < 246
        if (visible) {
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }
    }

    if (maxX < minX || maxY < minY) return base

    const boxW = maxX - minX + 1
    const boxH = maxY - minY + 1
    const widthFrac = boxW / cw
    const heightFrac = boxH / ch

    // Ignore tiny noise or images that already fill nearly the entire frame
    if (widthFrac * heightFrac < 0.04) return base
    if (widthFrac >= 0.90 && heightFrac >= 0.90) return base

    return {
      naturalWidth: natW,
      naturalHeight: natH,
      contentWidth: Math.max(1, Math.round(natW * widthFrac)),
      contentHeight: Math.max(1, Math.round(natH * heightFrac)),
      leftFrac: minX / cw,
      topFrac: minY / ch,
      widthFrac,
      heightFrac,
      trimmed: true,
    }
  } catch {
    return base
  }
}

export function computeLogoLayout(
  metrics,
  { maxWidth = 240, maxHeight = 112 } = {}
) {
  const rawW = Number(metrics?.contentWidth || metrics?.naturalWidth || metrics?.width || 0)
  const rawH = Number(metrics?.contentHeight || metrics?.naturalHeight || metrics?.height || 0)

  if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW <= 0 || rawH <= 0) {
    return {
      containerStyle: {
        width: 'auto',
        maxWidth: `${maxWidth}px`,
        maxHeight: `${maxHeight}px`,
      },
      imgStyle: {
        width: '100%',
        height: '100%',
        maxWidth: '100%',
        maxHeight: `${maxHeight}px`,
        objectFit: 'contain',
        display: 'block',
      },
    }
  }

  const ratio = rawW / rawH
  let targetW = maxWidth
  let targetH = targetW / ratio
  if (targetH > maxHeight) {
    targetH = maxHeight
    targetW = targetH * ratio
  }
  const resolvedW = Math.max(1, Math.round(targetW))

  const containerStyle = {
    width: `${resolvedW}px`,
    maxWidth: '100%',
    maxHeight: `${maxHeight}px`,
    aspectRatio: `${rawW} / ${rawH}`,
    height: 'auto',
  }

  const trimmed = Boolean(
    metrics?.trimmed &&
      metrics.widthFrac > 0 &&
      metrics.heightFrac > 0 &&
      (metrics.widthFrac < 1 || metrics.heightFrac < 1)
  )

  const imgStyle = trimmed
    ? {
        position: 'absolute',
        top: 0,
        left: 0,
        width: `${(100 / metrics.widthFrac).toFixed(4)}%`,
        height: `${(100 / metrics.heightFrac).toFixed(4)}%`,
        maxWidth: 'none',
        maxHeight: 'none',
        transform: `translate(${(-metrics.leftFrac * 100).toFixed(4)}%, ${(-metrics.topFrac * 100).toFixed(4)}%)`,
        objectFit: 'contain',
        display: 'block',
      }
    : {
        width: '100%',
        height: '100%',
        maxWidth: '100%',
        objectFit: 'contain',
        display: 'block',
      }

  return { containerStyle, imgStyle }
}

async function decodeImageDimensions(blob, mimeType) {
  let svgFallback = { width: 0, height: 0 }
  if (mimeType === 'image/svg+xml' && typeof blob?.text === 'function') {
    try {
      svgFallback = parseSvgViewBoxDimensions(await blob.text())
    } catch { /* ignore svg text read error */ }
  }
  if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return svgFallback
  }
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => {
      const width = img.naturalWidth || svgFallback.width || 0
      const height = img.naturalHeight || svgFallback.height || 0
      URL.revokeObjectURL(objectUrl)
      if (mimeType !== 'image/svg+xml' && (width <= 0 || height <= 0)) {
        reject(new Error('The selected image file appears to be corrupted.'))
        return
      }
      resolve({ width, height })
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('The selected file could not be decoded as a valid image.'))
    }
    img.src = objectUrl
  })
}

export async function validateAndPrepareLogoFile(file) {
  if (!file) {
    throw new Error('Please choose an image file to upload.')
  }
  if (typeof file.size !== 'number' || file.size <= 0) {
    throw new Error('The selected file is empty. Please choose a valid logo image.')
  }
  if (file.size > MAX_LOGO_SIZE_BYTES) {
    throw new Error('Logo image must be 2 MB or smaller.')
  }

  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  const detectedMime = detectLogoMimeFromBytes(bytes)

  if (!detectedMime || !SUPPORTED_LOGO_MIME_TYPES.includes(detectedMime)) {
    throw new Error('Unsupported file format. Please upload a valid PNG, JPG, JPEG, SVG, or WEBP image.')
  }

  // Reject contradictory browser MIME declarations when a specific non-image type is reported
  const declaredMime = String(file.type || '').trim().toLowerCase()
  if (declaredMime && declaredMime !== detectedMime) {
    const isJpgAlias = declaredMime === 'image/jpg' && detectedMime === 'image/jpeg'
    const isGenericOctet = declaredMime === 'application/octet-stream'
    if (!isJpgAlias && !isGenericOctet && !declaredMime.startsWith('image/')) {
      throw new Error('Unsupported file format. Please upload a valid PNG, JPG, JPEG, SVG, or WEBP image.')
    }
  }

  let preparedBlob = new Blob([bytes], { type: detectedMime })
  if (detectedMime === 'image/svg+xml') {
    const rawSvg = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    const sanitizedSvg = sanitizeSvgMarkup(rawSvg)
    preparedBlob = new Blob([sanitizedSvg], { type: 'image/svg+xml' })
    if (preparedBlob.size > MAX_LOGO_SIZE_BYTES) {
      throw new Error('Logo image must be 2 MB or smaller.')
    }
  }

  const dimensions = await decodeImageDimensions(preparedBlob, detectedMime)

  return {
    blob: preparedBlob,
    fileName: String(file.name || 'custom-logo').trim() || 'custom-logo',
    mimeType: detectedMime,
    size: preparedBlob.size,
    width: dimensions.width,
    height: dimensions.height,
  }
}

function openLogoDatabase() {
  if (!globalThis.indexedDB) {
    return Promise.reject(new Error('Browser storage (IndexedDB) is unavailable.'))
  }
  return new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open(LOGO_DB_NAME, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(LOGO_STORE_NAME)) {
        db.createObjectStore(LOGO_STORE_NAME, { keyPath: 'key' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(new Error('Unable to access local logo storage.'))
  })
}

async function runLogoTransaction(mode, action) {
  const db = await openLogoDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LOGO_STORE_NAME, mode)
    const request = action(tx.objectStore(LOGO_STORE_NAME))
    tx.oncomplete = () => {
      db.close()
      resolve(request?.result ?? null)
    }
    tx.onerror = tx.onabort = () => {
      db.close()
      reject(new Error('Unable to update local logo storage.'))
    }
  })
}

export function readStoredLogoMeta() {
  try {
    const raw = localStorage.getItem(LOGO_META_STORAGE_KEY) || sessionStorage.getItem(LOGO_META_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || !parsed.hasCustomLogo) return null
    return parsed
  } catch {
    return null
  }
}

function writeStoredLogoMeta(meta) {
  try {
    if (meta) {
      const serialized = JSON.stringify(meta)
      localStorage.setItem(LOGO_META_STORAGE_KEY, serialized)
      sessionStorage.setItem(LOGO_META_STORAGE_KEY, serialized)
    } else {
      localStorage.removeItem(LOGO_META_STORAGE_KEY)
      sessionStorage.removeItem(LOGO_META_STORAGE_KEY)
    }
  } catch { /* ignore storage quota errors for metadata */ }
}

function broadcastLogoChange(meta) {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(LOGO_UPDATED_EVENT, { detail: meta }))
  }
}

async function computeBlobSignature(blob) {
  if (!blob) return ''
  try {
    if (typeof blob.arrayBuffer === 'function') {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      let hash = 2166136261
      for (let i = 0; i < bytes.length; i += 1) {
        hash ^= bytes[i]
        hash = Math.imul(hash, 16777619)
      }
      return `${bytes.length}:${(hash >>> 0).toString(16)}`
    }
  } catch { /* ignore arrayBuffer read failure */ }
  return `${Number(blob.size || 0)}:${String(blob.type || '')}`
}

let inFlightRemoteFetch = null
let lastRemoteCheckedAt = 0
let inFlightRemoteCheck = null

export async function saveAppLogo(preparedLogo) {
  if (!preparedLogo?.blob) {
    throw new Error('No valid logo image selected.')
  }
  const updatedAt = new Date().toISOString()
  const signature = await computeBlobSignature(preparedLogo.blob)
  const record = {
    key: LOGO_RECORD_KEY,
    blob: preparedLogo.blob,
    fileName: preparedLogo.fileName,
    mimeType: preparedLogo.mimeType,
    size: preparedLogo.size,
    width: preparedLogo.width || 0,
    height: preparedLogo.height || 0,
    updatedAt,
    signature,
    source: 'local',
    syncedWithBackend: false,
  }
  await runLogoTransaction('readwrite', (store) => store.put(record))
  const meta = {
    hasCustomLogo: true,
    fileName: record.fileName,
    mimeType: record.mimeType,
    size: record.size,
    width: record.width,
    height: record.height,
    updatedAt,
    version: signature || updatedAt,
  }
  writeStoredLogoMeta(meta)
  broadcastLogoChange(meta)

  if (authTokenFor('pharmacy-super-admin/settings/logo', 'superAdmin')) {
    await uploadSuperAdminLogo(preparedLogo.blob, preparedLogo.fileName || 'logo.png')
    record.syncedWithBackend = true
    try {
      await runLogoTransaction('readwrite', (store) => store.put(record))
    } catch { /* ignore secondary IndexedDB sync update */ }
  }

  return record
}

async function fetchRemoteAppLogoRecord() {
  if (typeof fetch !== 'function') return { status: 'unavailable', record: null }
  if (inFlightRemoteFetch) return inFlightRemoteFetch

  inFlightRemoteFetch = (async () => {
    try {
      const response = await fetch(`${apiUrl('public/branding/logo')}?t=${Date.now()}`, {
        cache: 'no-store',
        headers: { 'ngrok-skip-browser-warning': 'true' },
      })

      lastRemoteCheckedAt = Date.now()

      if (response.status === 404 || response.status === 204) {
        return { status: 'removed', record: null }
      }

      if (!response.ok) {
        return { status: 'unavailable', record: null }
      }

      const responseType = String(response.headers?.get?.('content-type') || '')
        .toLowerCase()
        .split(';')[0]
        .trim()
      const blob = await response.blob()
      const blobType = String(blob?.type || '').toLowerCase().split(';')[0].trim()
      const mimeType = blobType || responseType

      if (
        !blob ||
        blob.size <= 0 ||
        (responseType && !responseType.startsWith('image/')) ||
        !mimeType.startsWith('image/')
      ) {
        return { status: 'unavailable', record: null }
      }

      let safeBlob = blob
      if (mimeType === 'image/svg+xml' && typeof blob.text === 'function') {
        try {
          const sanitized = sanitizeSvgMarkup(await blob.text())
          safeBlob = new Blob([sanitized], { type: 'image/svg+xml' })
        } catch {
          return { status: 'unavailable', record: null }
        }
      }

      const signature = await computeBlobSignature(safeBlob)
      const updatedAt = new Date().toISOString()
      return {
        status: 'ok',
        record: {
          key: LOGO_RECORD_KEY,
          blob: safeBlob,
          fileName: 'custom-logo',
          mimeType,
          size: safeBlob.size,
          width: 0,
          height: 0,
          updatedAt,
          signature,
          source: 'remote',
          syncedWithBackend: true,
        },
      }
    } catch {
      return { status: 'unavailable', record: null }
    } finally {
      inFlightRemoteFetch = null
    }
  })()

  return inFlightRemoteFetch
}

export async function revalidateAppLogo({ force = false } = {}) {
  if (!force && Date.now() - lastRemoteCheckedAt < 1500) {
    return { status: 'skipped', record: null }
  }
  if (inFlightRemoteCheck) return inFlightRemoteCheck

  inFlightRemoteCheck = (async () => {
    let localRecord = null
    try {
      localRecord = await runLogoTransaction('readonly', (store) => store.get(LOGO_RECORD_KEY))
    } catch { /* ignore IndexedDB read error */ }

    const remote = await fetchRemoteAppLogoRecord()

    if (remote.status === 'removed') {
      if (localRecord && (localRecord.source === 'remote' || localRecord.syncedWithBackend)) {
        try {
          await runLogoTransaction('readwrite', (store) => store.delete(LOGO_RECORD_KEY))
        } catch { /* ignore IndexedDB delete error */ }
        writeStoredLogoMeta(null)
        broadcastLogoChange(null)
        return { status: 'removed', record: null }
      }
      return { status: 'unchanged', record: localRecord || null }
    }

    if (remote.status !== 'ok' || !remote.record) {
      return { status: 'unavailable', record: localRecord || null }
    }

    const next = remote.record
    const localSig = localRecord?.signature || (localRecord?.blob ? await computeBlobSignature(localRecord.blob) : '')
    if (localRecord?.blob && localSig && localSig === next.signature && localRecord.mimeType === next.mimeType) {
      return { status: 'unchanged', record: localRecord }
    }

    try {
      await runLogoTransaction('readwrite', (store) => store.put(next))
    } catch { /* ignore IndexedDB cache write errors */ }

    const meta = {
      hasCustomLogo: true,
      fileName: next.fileName,
      mimeType: next.mimeType,
      size: next.size,
      width: 0,
      height: 0,
      updatedAt: next.updatedAt,
      version: next.signature || next.updatedAt,
    }
    writeStoredLogoMeta(meta)
    broadcastLogoChange(meta)
    return { status: 'updated', record: next }
  })()

  try {
    return await inFlightRemoteCheck
  } finally {
    inFlightRemoteCheck = null
  }
}

export async function loadAppLogo() {
  try {
    const record = await runLogoTransaction('readonly', (store) => store.get(LOGO_RECORD_KEY))
    if (record && record.blob) {
      return record
    }
  } catch {
    // Fall through to remote fetch.
  }

  const remote = await fetchRemoteAppLogoRecord()
  if (remote.status === 'ok' && remote.record) {
    const remoteRecord = remote.record
    try {
      await runLogoTransaction('readwrite', (store) => store.put(remoteRecord))
    } catch { /* ignore IndexedDB cache write errors */ }
    writeStoredLogoMeta({
      hasCustomLogo: true,
      fileName: remoteRecord.fileName,
      mimeType: remoteRecord.mimeType,
      size: remoteRecord.size,
      width: 0,
      height: 0,
      updatedAt: remoteRecord.updatedAt,
      version: remoteRecord.signature || remoteRecord.updatedAt,
    })
    return remoteRecord
  }

  if (readStoredLogoMeta()) writeStoredLogoMeta(null)
  return null
}

export async function removeAppLogo() {
  try {
    await runLogoTransaction('readwrite', (store) => store.delete(LOGO_RECORD_KEY))
  } catch {
    // Even if IndexedDB delete fails when uninitialized, clear metadata and broadcast removal.
  }
  writeStoredLogoMeta(null)
  broadcastLogoChange(null)

  if (authTokenFor('pharmacy-super-admin/settings/logo', 'superAdmin')) {
    await deleteSuperAdminLogo()
  }
}

// ============================================================================
// Pharmacy-Scoped Custom Logo (Admin & Pharmacist Dashboards Only — Frontend)
// ============================================================================

export const PHARMACY_LOGO_META_PREFIX = 'pms_pharmacy_logo_meta_'
export const PHARMACY_LOGO_UPDATED_EVENT = 'pms:pharmacy-logo-changed'

function readJsonStore(key) {
  try {
    const raw = sessionStorage.getItem(key) || localStorage.getItem(key)
    if (!raw) return null
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function readStringStore(key) {
  try {
    return sessionStorage.getItem(key) || localStorage.getItem(key) || ''
  } catch {
    return ''
  }
}

export function resolveActivePharmacyScope(explicitPharmacyId) {
  if (explicitPharmacyId !== undefined && explicitPharmacyId !== null && String(explicitPharmacyId).trim()) {
    return String(explicitPharmacyId).trim()
  }

  const pathname = typeof window !== 'undefined' ? String(window.location?.pathname || '').toLowerCase() : ''
  const pharmAssign = readJsonStore('pharmacistAssignment')
  const pharmUser = readJsonStore('pharmacistUser')
  const adminAssign = readJsonStore('pharmacyAdminAssignment')
  const adminUser = readJsonStore('pharmacyAdminUser')
  const workingId = readStringStore('workingPharmacyId')

  const pickId = (obj) => obj?.pharmacyId ?? obj?.PharmacyId ?? obj?.pharmacy?.id ?? obj?.pharmacy?.Id ?? ''
  const pharmacistId = String(pickId(pharmAssign) || pickId(pharmUser) || '').trim()
  const adminId = String(pickId(adminAssign) || pickId(adminUser) || '').trim()
  const fallbackWorking = String(workingId || '').trim()

  const candidate = pathname.startsWith('/pharmacist')
    ? (pharmacistId || fallbackWorking || adminId)
    : (adminId || fallbackWorking || pharmacistId)

  return candidate || 'default'
}

export function getPharmacyLogoRecordKey(scopeId = resolveActivePharmacyScope()) {
  return `pharmacy-logo-${scopeId}`
}

export function getPharmacyLogoMetaKey(scopeId = resolveActivePharmacyScope()) {
  return `${PHARMACY_LOGO_META_PREFIX}${scopeId}`
}

export function readStoredPharmacyLogoMeta(explicitScope) {
  try {
    const metaKey = getPharmacyLogoMetaKey(resolveActivePharmacyScope(explicitScope))
    const raw = localStorage.getItem(metaKey) || sessionStorage.getItem(metaKey)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || !parsed.hasCustomLogo) return null
    return parsed
  } catch {
    return null
  }
}

function writeStoredPharmacyLogoMeta(scopeId, meta) {
  const metaKey = getPharmacyLogoMetaKey(scopeId)
  try {
    if (meta) {
      const serialized = JSON.stringify(meta)
      localStorage.setItem(metaKey, serialized)
      sessionStorage.setItem(metaKey, serialized)
    } else {
      localStorage.removeItem(metaKey)
      sessionStorage.removeItem(metaKey)
    }
  } catch { /* ignore storage quota errors */ }
}

function broadcastPharmacyLogoChange(meta) {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(PHARMACY_LOGO_UPDATED_EVENT, { detail: meta }))
  }
}

let inFlightPharmacyRemoteFetch = null
let lastPharmacyRemoteCheckedAt = 0

function resolvePharmacyBrandingToken() {
  if (typeof window !== 'undefined' && String(window.location?.pathname || '').startsWith('/super-admin')) {
    return ''
  }
  const pathname = typeof window !== 'undefined' ? String(window.location?.pathname || '') : ''
  if (pathname.startsWith('/pharmacist')) {
    return authTokenFor('pharmacy/branding/logo', 'pharmacist') || ''
  }
  if (pathname.startsWith('/admin')) {
    return authTokenFor('pharmacy/branding/logo', 'pharmacyAdmin') || ''
  }
  return authTokenFor('pharmacy/branding/logo', 'pharmacyAdmin') || authTokenFor('pharmacy/branding/logo', 'pharmacist') || ''
}

async function fetchRemotePharmacyLogoRecord(explicitScope) {
  if (typeof fetch !== 'function') return { status: 'unavailable', record: null }
  const token = resolvePharmacyBrandingToken()
  if (!token) return { status: 'unavailable', record: null }
  if (inFlightPharmacyRemoteFetch) return inFlightPharmacyRemoteFetch

  const scopeId = resolveActivePharmacyScope(explicitScope)
  const recordKey = getPharmacyLogoRecordKey(scopeId)

  inFlightPharmacyRemoteFetch = (async () => {
    try {
      const response = await fetch(`${apiUrl('pharmacy/branding/logo')}?t=${Date.now()}`, {
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${token}`,
          'ngrok-skip-browser-warning': 'true',
        },
      })

      lastPharmacyRemoteCheckedAt = Date.now()

      if (response.status === 404 || response.status === 204) {
        return { status: 'removed', record: null }
      }
      if (!response.ok) {
        return { status: 'unavailable', record: null }
      }

      const responseType = String(response.headers?.get?.('content-type') || '')
        .toLowerCase()
        .split(';')[0]
        .trim()
      const blob = await response.blob()
      const blobType = String(blob?.type || '').toLowerCase().split(';')[0].trim()
      const mimeType = blobType || responseType

      if (!blob || blob.size <= 0 || !mimeType.startsWith('image/')) {
        return { status: 'unavailable', record: null }
      }

      let safeBlob = blob
      if (mimeType === 'image/svg+xml' && typeof blob.text === 'function') {
        try {
          const sanitized = sanitizeSvgMarkup(await blob.text())
          safeBlob = new Blob([sanitized], { type: 'image/svg+xml' })
        } catch {
          return { status: 'unavailable', record: null }
        }
      }

      const signature = await computeBlobSignature(safeBlob)
      const updatedAt = new Date().toISOString()
      return {
        status: 'ok',
        record: {
          key: recordKey,
          scopeId,
          blob: safeBlob,
          fileName: 'pharmacy-logo',
          mimeType,
          size: safeBlob.size,
          width: 0,
          height: 0,
          updatedAt,
          signature,
          source: 'remote',
          syncedWithBackend: true,
        },
      }
    } catch {
      return { status: 'unavailable', record: null }
    } finally {
      inFlightPharmacyRemoteFetch = null
    }
  })()

  return inFlightPharmacyRemoteFetch
}

export async function revalidatePharmacyLogo({ force = false, explicitScope } = {}) {
  if (!force && Date.now() - lastPharmacyRemoteCheckedAt < 1500) {
    return { status: 'skipped', record: null }
  }
  const scopeId = resolveActivePharmacyScope(explicitScope)
  const recordKey = getPharmacyLogoRecordKey(scopeId)
  let localRecord = null
  try {
    localRecord = await runLogoTransaction('readonly', (store) => store.get(recordKey))
  } catch { /* ignore IndexedDB read error */ }

  const remote = await fetchRemotePharmacyLogoRecord(scopeId)

  if (remote.status === 'removed') {
    if (localRecord) {
      try {
        await runLogoTransaction('readwrite', (store) => store.delete(recordKey))
      } catch { /* ignore IndexedDB delete error */ }
      writeStoredPharmacyLogoMeta(scopeId, null)
      broadcastPharmacyLogoChange({ hasCustomLogo: false, scopeId })
      return { status: 'removed', record: null }
    }
    return { status: 'unchanged', record: null }
  }

  if (remote.status !== 'ok' || !remote.record) {
    return { status: 'unavailable', record: localRecord || null }
  }

  const next = remote.record
  const localSig = localRecord?.signature || (localRecord?.blob ? await computeBlobSignature(localRecord.blob) : '')
  if (localRecord?.blob && localSig && localSig === next.signature && localRecord.mimeType === next.mimeType) {
    return { status: 'unchanged', record: localRecord }
  }

  try {
    await runLogoTransaction('readwrite', (store) => store.put(next))
  } catch { /* ignore IndexedDB cache write errors */ }

  const meta = {
    hasCustomLogo: true,
    scopeId,
    fileName: next.fileName,
    mimeType: next.mimeType,
    size: next.size,
    width: 0,
    height: 0,
    updatedAt: next.updatedAt,
    version: next.signature || next.updatedAt,
  }
  writeStoredPharmacyLogoMeta(scopeId, meta)
  broadcastPharmacyLogoChange(meta)
  return { status: 'updated', record: next }
}

export async function savePharmacyLogo(preparedLogo, explicitScope) {
  if (!preparedLogo?.blob) {
    throw new Error('No valid logo image selected.')
  }
  const scopeId = resolveActivePharmacyScope(explicitScope)
  const recordKey = getPharmacyLogoRecordKey(scopeId)
  const updatedAt = new Date().toISOString()
  const signature = await computeBlobSignature(preparedLogo.blob)

  if (authTokenFor('pharmacy/settings/logo', 'pharmacyAdmin')) {
    await uploadPharmacyLogo(preparedLogo.blob, preparedLogo.fileName || 'pharmacy-logo.png')
  }

  const record = {
    key: recordKey,
    scopeId,
    blob: preparedLogo.blob,
    fileName: preparedLogo.fileName,
    mimeType: preparedLogo.mimeType,
    size: preparedLogo.size,
    width: preparedLogo.width || 0,
    height: preparedLogo.height || 0,
    updatedAt,
    signature,
    source: 'local',
    syncedWithBackend: true,
  }

  await runLogoTransaction('readwrite', (store) => store.put(record))
  const meta = {
    hasCustomLogo: true,
    scopeId,
    fileName: record.fileName,
    mimeType: record.mimeType,
    size: record.size,
    width: record.width,
    height: record.height,
    updatedAt,
    version: signature || updatedAt,
  }
  writeStoredPharmacyLogoMeta(scopeId, meta)
  broadcastPharmacyLogoChange(meta)
  return record
}

export async function loadPharmacyLogo(explicitScope) {
  const scopeId = resolveActivePharmacyScope(explicitScope)
  const recordKey = getPharmacyLogoRecordKey(scopeId)
  try {
    const existing = await runLogoTransaction('readonly', (store) => store.get(recordKey))
    if (existing && existing.blob) {
      return existing
    }
  } catch { /* fall through to remote fetch */ }

  const remote = await fetchRemotePharmacyLogoRecord(scopeId)
  if (remote.status === 'ok' && remote.record) {
    const remoteRecord = remote.record
    try {
      await runLogoTransaction('readwrite', (store) => store.put(remoteRecord))
    } catch { /* ignore IndexedDB cache write errors */ }
    writeStoredPharmacyLogoMeta(scopeId, {
      hasCustomLogo: true,
      scopeId,
      fileName: remoteRecord.fileName,
      mimeType: remoteRecord.mimeType,
      size: remoteRecord.size,
      width: 0,
      height: 0,
      updatedAt: remoteRecord.updatedAt,
      version: remoteRecord.signature || remoteRecord.updatedAt,
    })
    return remoteRecord
  }

  writeStoredPharmacyLogoMeta(scopeId, null)
  return null
}

export async function removePharmacyLogo(explicitScope) {
  if (authTokenFor('pharmacy/settings/logo', 'pharmacyAdmin')) {
    await deletePharmacyLogo()
  }
  const scopeId = resolveActivePharmacyScope(explicitScope)
  const recordKey = getPharmacyLogoRecordKey(scopeId)
  try {
    await runLogoTransaction('readwrite', (store) => store.delete(recordKey))
  } catch { /* ignore IndexedDB delete errors */ }
  writeStoredPharmacyLogoMeta(scopeId, null)
  broadcastPharmacyLogoChange({ hasCustomLogo: false, scopeId })
}

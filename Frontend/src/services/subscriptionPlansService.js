// Shared subscription plans and pricing service for Super Admin and Landing Page
// Supports both direct backend API communication and local caching/fallbacks
import {
  getPublicSubscriptionPlans,
  listSuperAdminSubscriptionPlans,
  getSuperAdminSubscriptionPlan,
  createSuperAdminSubscriptionPlan,
  updateSuperAdminSubscriptionPlan,
  deleteSuperAdminSubscriptionPlan,
} from '../config/api.js'

export const DEFAULT_SUBSCRIPTION_PLANS = []

export const STORAGE_KEY = 'pms_subscription_plans_v2'
export const EVENT_KEY = 'pms:subscription-plans-updated'

export function cleanFeatureText(text) {
  return String(text || '')
    .replace(/\s*\+\s*Cashier/gi, '')
    .replace(/\bCashier\b/gi, '')
    .replace(/\(\s*Pharmacist\s*\)/gi, '(Pharmacist)')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

export function calculateSavingsPercent(monthly, yearly) {
  const m = Number(monthly)
  const y = Number(yearly)
  if (!Number.isFinite(m) || !Number.isFinite(y) || m <= 0 || y <= 0) return 0
  const annualMonthlyRate = y > m * 1.5 ? y / 12 : y
  if (annualMonthlyRate >= m) return 0
  return Math.round(((m - annualMonthlyRate) / m) * 100)
}

export function formatRupees(amount) {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) return '-'
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(Number(amount))
}

export function getFallbackCopy() {
  return {
    tagline: '',
    badge: '',
    popular: false,
    features: [],
  }
}

export function unwrapPlansList(response) {
  if (!response) return []
  if (Array.isArray(response)) return response
  if (Array.isArray(response.data)) return response.data
  if (Array.isArray(response.plans)) return response.plans
  if (Array.isArray(response.items)) return response.items
  if (Array.isArray(response.result)) return response.result
  return []
}
export const unwrapPlansResponse = unwrapPlansList

export function normalizeSubscriptionPlan(raw = {}, index = 0) {
  if (!raw || typeof raw !== 'object') return null

  const rawId = raw.id !== undefined && raw.id !== null ? raw.id : index + 1
  const id = String(rawId)
  const code = String(raw.code ?? raw.planCode ?? raw.Code ?? `plan-${id}`).trim()
  const name = String(raw.name ?? raw.planName ?? raw.Name ?? 'Subscription Plan').trim()

  const rawMonthlyPaise = raw.monthlyAmountPaise ?? (raw.billingIntervalMonths === 1 ? raw.amountPaise : null)
  const rawAnnualPaise = raw.annualAmountPaise ?? (raw.billingIntervalMonths === 12 ? raw.amountPaise : null)

  const monthlyPrice =
    rawMonthlyPaise !== null && rawMonthlyPaise !== undefined && !Number.isNaN(Number(rawMonthlyPaise))
      ? Math.round(Number(rawMonthlyPaise) / 100)
      : raw.monthlyPrice !== undefined
        ? Number(raw.monthlyPrice)
        : null

  const yearlyPrice =
    rawAnnualPaise !== null && rawAnnualPaise !== undefined && !Number.isNaN(Number(rawAnnualPaise))
      ? Math.round(Number(rawAnnualPaise) / 100)
      : raw.yearlyPrice !== undefined
        ? Number(raw.yearlyPrice)
        : null

  const amountPaise = raw.amountPaise !== undefined ? raw.amountPaise : (monthlyPrice !== null ? monthlyPrice * 100 : null)
  const priceRupees = amountPaise !== null && amountPaise !== undefined ? Math.round(Number(amountPaise) / 100) : (monthlyPrice ?? yearlyPrice)
  const billingIntervalMonths = raw.billingIntervalMonths !== undefined ? Number(raw.billingIntervalMonths) : 1
  const branchLimit = raw.branchLimit === undefined ? undefined : raw.branchLimit === null ? null : Number(raw.branchLimit)
  const isPublished = raw.isPublished !== undefined ? Boolean(raw.isPublished) : true

  const fallback = getFallbackCopy(code, name)
  let serverFeatures = raw.features
  if (!Array.isArray(serverFeatures) && raw.featuresJson != null) {
    try { serverFeatures = JSON.parse(raw.featuresJson) } catch { serverFeatures = undefined }
  }
  const features = Array.isArray(serverFeatures)
    ? serverFeatures.map(cleanFeatureText)
    : fallback.features.filter(feature => !/branch|location|staff|pharmacist accounts/i.test(feature))

  return {
    id,
    code,
    name,
    tagline: raw.tagline ?? fallback.tagline,
    priceRupees,
    monthlyPrice,
    yearlyPrice,
    amountPaise,
    billingIntervalMonths,
    branchLimit,
    pharmacistLimit: raw.pharmacistLimit,
    isPublished,
    active: isPublished,
    popular: raw.popular !== undefined ? Boolean(raw.popular) : fallback.popular,
    badge: raw.badge ?? fallback.badge,
    features,
    ctaText: raw.ctaText || 'Get Started',
    ctaLink: raw.ctaLink || '/login',
    savingsPercent: calculateSavingsPercent(monthlyPrice, yearlyPrice),
    raw,
  }
}

// 1. Public: Load published plans and monthly or annual prices
// GET /api/public/pharmacy-subscription-plans
export async function fetchSubscriptionPlans(options = {}) {
  const response = await getPublicSubscriptionPlans(options)
  const rawList = unwrapPlansList(response)
  const normalized = rawList.map((item, idx) => normalizeSubscriptionPlan(item, idx)).filter(Boolean)
  if (normalized.length > 0) {
    try {
      saveSubscriptionPlans(normalized)
    } catch {}
  }
  return normalized
}

export async function fetchSubscriptionPlansFromServer() {
  const plans = await fetchSubscriptionPlans()
  return Array.isArray(plans) ? plans : []
}

// 2. Super Admin: List all plans, including hidden
// GET /api/pharmacy-subscriptions/plans
export async function fetchSuperAdminSubscriptionPlans(options = {}) {
  const response = await listSuperAdminSubscriptionPlans(options)
  const rawList = unwrapPlansList(response)
  return rawList.map((item, idx) => normalizeSubscriptionPlan(item, idx)).filter(Boolean)
}

// 3. Super Admin: Get the full plan for editing
// GET /api/pharmacy-subscriptions/plans/{id}
export async function getSuperAdminPlanById(id, options = {}) {
  const response = await getSuperAdminSubscriptionPlan(id, options)
  const raw = response?.data || response?.plan || response
  return normalizeSubscriptionPlan(raw, 0)
}
export const fetchSuperAdminSubscriptionPlan = getSuperAdminPlanById

function customizationPayload(form) {
  return {
    pharmacistLimit: form.pharmacistLimit == null || form.pharmacistLimit === '' ? null : Number(form.pharmacistLimit),
    tagline: String(form.tagline ?? '').trim(),
    badge: String(form.badge ?? '').trim(),
    popular: Boolean(form.popular),
    features: (form.features || []).map(value => String(value).trim()).filter(Boolean),
  }
}

// 4. Super Admin: Create plan
// POST /api/pharmacy-subscriptions/plans
export async function createSuperAdminPlan(formData = {}, options = {}) {
  const priceRupees = formData.priceRupees !== undefined && formData.priceRupees !== '' ? Number(formData.priceRupees) : null
  const amountPaise = priceRupees !== null && !Number.isNaN(priceRupees) ? Math.round(priceRupees * 100) : (formData.amountPaise ?? null)
  const branchLimit = formData.branchLimit != null && formData.branchLimit !== '' ? Number(formData.branchLimit) : null
  const billingIntervalMonths = formData.billingIntervalMonths !== undefined ? Number(formData.billingIntervalMonths) : 1

  const payload = {
    code: String(formData.code || '').trim(),
    name: String(formData.name || '').trim(),
    amountPaise,
    billingIntervalMonths,
    branchLimit,
    isPublished: Boolean(formData.isPublished),
    ...customizationPayload(formData),
  }

  return await createSuperAdminSubscriptionPlan(payload, options)
}

// 5. Super Admin: Update plan
// PUT /api/pharmacy-subscriptions/plans/{id}
export async function updateSuperAdminPlan(id, formData = {}, options = {}) {
  const priceRupees = formData.priceRupees !== undefined && formData.priceRupees !== '' ? Number(formData.priceRupees) : null
  const amountPaise = priceRupees !== null && !Number.isNaN(priceRupees) ? Math.round(priceRupees * 100) : (formData.amountPaise ?? null)
  const branchLimit = formData.branchLimit != null && formData.branchLimit !== '' ? Number(formData.branchLimit) : null
  const billingIntervalMonths = formData.billingIntervalMonths !== undefined ? Number(formData.billingIntervalMonths) : 1

  const payload = {
    name: String(formData.name || '').trim(),
    amountPaise,
    billingIntervalMonths,
    branchLimit,
    isPublished: Boolean(formData.isPublished),
    ...customizationPayload(formData),
  }

  return await updateSuperAdminSubscriptionPlan(id, payload, options)
}

// 6. Super Admin: Delete plan
// DELETE /api/pharmacy-subscriptions/plans/{id}
export async function deleteSuperAdminPlan(id, options = {}) {
  return await deleteSuperAdminSubscriptionPlan(id, options)
}

// 7. Super Admin: Hide/Show Toggle
export async function toggleSuperAdminPlanPublish(id, options = {}) {
  const currentRaw = await getSuperAdminSubscriptionPlan(id, options)
  const current = currentRaw?.data ?? currentRaw?.plan ?? currentRaw
  const norm = normalizeSubscriptionPlan(current, 0)
  const nextPublished = !norm.isPublished

  const payload = {
    name: norm.name,
    amountPaise: norm.amountPaise,
    billingIntervalMonths: norm.billingIntervalMonths,
    branchLimit: norm.branchLimit,
    isPublished: nextPublished,
    ...customizationPayload(norm),
  }

  await updateSuperAdminSubscriptionPlan(id, payload, options)
  return { success: true, isPublished: nextPublished }
}

export function getSubscriptionPlans() {
  return []
}

export function saveSubscriptionPlans(plans) {
  try {
    const sanitized = plans.map((p, i) => ({
      id: p.id || `plan-${Date.now()}-${i}`,
      serverId: p.serverId,
      name: String(p.name || '').trim() || 'Untitled Plan',
      tagline: String(p.tagline || '').trim(),
      monthlyPrice: Math.max(0, Math.round(Number(p.monthlyPrice) || 0)),
      yearlyPrice: Math.max(0, Math.round(Number(p.yearlyPrice) || 0)),
      popular: Boolean(p.popular),
      badge: String(p.badge || '').trim(),
      features: Array.isArray(p.features)
        ? p.features.map((f) => cleanFeatureText(String(f).trim())).filter(Boolean)
        : [],
      ctaText: String(p.ctaText || '').trim() || 'Get Started',
      ctaLink: String(p.ctaLink || '').trim() || '/login',
      active: p.active !== false && p.active !== 'false',
      branchLimit: p.branchLimit,
      pharmacistLimit: p.pharmacistLimit,
    }))
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized))
    window.dispatchEvent(new CustomEvent(EVENT_KEY, { detail: sanitized }))
    return { success: true, plans: sanitized }
  } catch (err) {
    console.error('Failed to save subscription plans', err)
    return { success: false, error: err.message }
  }
}

export function resetSubscriptionPlans() {
  try {
    localStorage.removeItem(STORAGE_KEY)
    localStorage.removeItem('pms_subscription_plans')
    const defaults = JSON.parse(JSON.stringify(DEFAULT_SUBSCRIPTION_PLANS))
    window.dispatchEvent(new CustomEvent(EVENT_KEY, { detail: defaults }))
    return defaults
  } catch (err) {
    console.error('Failed to reset subscription plans', err)
    return DEFAULT_SUBSCRIPTION_PLANS
  }
}

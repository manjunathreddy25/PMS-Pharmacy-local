import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import SubscriptionPlanDetails from '../components/SubscriptionPlanDetails'
import { Link, useSearchParams } from 'react-router-dom'
import { fetchSubscriptionPlans, getSubscriptionPlans, fetchSubscriptionPlansFromServer } from '../services/subscriptionPlansService'
import {
  submitPublicDemoRequest,
  createPublicSubscriptionCheckout,
  verifyPublicSubscriptionCheckout,
} from '../config/api'
import { useToast } from '../components/ToastProvider'
import ThemeToggle from '../components/ThemeToggle'
import PublicBrandLogo from '../components/PublicBrandLogo'
import './PlanInquiry.css'

const CHECKOUT_CONTEXT_KEY = 'pms_public_subscription_checkout'

let cashfreeSdkPromise

function loadCashfreeSdk() {
  if (window.Cashfree) return Promise.resolve(window.Cashfree)
  if (cashfreeSdkPromise) return cashfreeSdkPromise

  cashfreeSdkPromise = new Promise((resolve, reject) => {
    let script = document.querySelector('script[data-cashfree-sdk]')
    if (!script) {
      script = document.createElement('script')
      script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js'
      script.async = true
      script.dataset.cashfreeSdk = 'true'
      document.head.appendChild(script)
    }
    if (window.Cashfree) return resolve(window.Cashfree)
    script.addEventListener('load', () => window.Cashfree ? resolve(window.Cashfree) : reject(new Error('Cashfree checkout could not be initialized.')), { once: true })
    script.addEventListener('error', () => reject(new Error('Unable to load secure Cashfree checkout. Please try again.')), { once: true })
  })
  cashfreeSdkPromise = cashfreeSdkPromise.catch((error) => {
    cashfreeSdkPromise = undefined
    document.querySelector('script[data-cashfree-sdk]')?.remove()
    throw error
  })
  return cashfreeSdkPromise
}

function responseData(response) {
  return response?.data?.checkout || response?.data?.subscription || response?.data || response?.checkout || response?.subscription || response || {}
}

function Logo() {
  return <PublicBrandLogo showText={false} maxWidth={112} maxHeight={36} />
}

export default function PlanInquiry() {
  const [searchParams] = useSearchParams()
  const { showToast } = useToast()
  const [plans, setPlans] = useState(() => getSubscriptionPlans().filter((p) => p.active !== false && p.active !== 'false'))
  const [loadingPlans, setLoadingPlans] = useState(true)
  const [planLoadError, setPlanLoadError] = useState('')

  const urlPlan = searchParams.get('plan') || ''
  const initialCycle = searchParams.get('cycle') === 'yearly' ? 'yearly' : 'monthly'
  const isDemoMode = searchParams.get('type') === 'demo'
  const returnOrderId = searchParams.get('orderId') || ''
  const returnToken = searchParams.get('returnToken') || ''

  const [selectedPlanId, setSelectedPlanId] = useState(urlPlan)
  const [billingCycle, setBillingCycle] = useState(initialCycle)
  const [submitting, setSubmitting] = useState(false)
  const [checkoutError, setCheckoutError] = useState('')
  const checkoutInProgress = useRef(false)
  const checkoutAttempt = useRef(null)
  const [verifyingPayment, setVerifyingPayment] = useState(false)
  const [verifiedCheckout, setVerifiedCheckout] = useState(null)
  const [submittedData, setSubmittedData] = useState(null)

  const checkoutIdempotencyRef = useRef({ signature: '', key: '' })
  const initialStoredCheckout = (() => {
    try {
      const raw = sessionStorage.getItem(CHECKOUT_CONTEXT_KEY)
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  })()
  const effectiveReturnOrderId = returnOrderId || initialStoredCheckout?.orderId || ''
  const effectiveReturnToken = returnToken || initialStoredCheckout?.returnToken || ''

  useEffect(() => {
    if (!effectiveReturnOrderId || !effectiveReturnToken) return
    let active = true
    setVerifyingPayment(true)
    verifyPublicSubscriptionCheckout({ orderId: effectiveReturnOrderId, returnToken: effectiveReturnToken })
      .then((res) => {
        if (!active) return
        setVerifiedCheckout(res?.data || res)
        try { sessionStorage.removeItem(CHECKOUT_CONTEXT_KEY) } catch {}
      })
      .catch((err) => {
        if (!active) return
        showToast(err?.message || 'Unable to verify payment status.', 'error')
      })
      .finally(() => {
        if (active) setVerifyingPayment(false)
      })
    return () => { active = false }
  }, [effectiveReturnOrderId, effectiveReturnToken, showToast])

  const loadPlans = useCallback(async () => {
    try {
      setLoadingPlans(true)
      setPlanLoadError('')
      const list = await fetchSubscriptionPlans({ maxRetries: 0, cache: 'no-store' })
      const activeList = Array.isArray(list) ? list.filter((p) => p.active !== false && p.active !== 'false') : []
      setPlans(activeList)
      if (!activeList.length) setPlanLoadError('No published subscription plans are available.')
      if (activeList.length > 0) {
        setSelectedPlanId((prev) => {
          if (prev && activeList.some((p) => String(p.id) === String(prev))) return prev
          const fromUrl = searchParams.get('plan')
          if (fromUrl && activeList.some((p) => String(p.id) === String(fromUrl))) return fromUrl
          return activeList[0]?.id || ''
        })
      }
    } catch (err) {
      setPlanLoadError(err.message || 'Failed to load subscription plans.')
    } finally {
      setLoadingPlans(false)
    }
  }, [searchParams])

  useEffect(() => {
    loadPlans()
    function onPlansUpdated(e) {
      if (Array.isArray(e.detail)) {
        setPlans(e.detail.filter((p) => p.active !== false && p.active !== 'false'))
      }
    }
    function onStorageChange(e) {
      if (!e.key || e.key === 'pms_subscription_plans_v2') {
        setPlans(getSubscriptionPlans().filter((p) => p.active !== false && p.active !== 'false'))
      }
    }
    window.addEventListener('pms:subscription-plans-updated', onPlansUpdated)
    window.addEventListener('storage', onStorageChange)
    return () => {
      window.removeEventListener('pms:subscription-plans-updated', onPlansUpdated)
      window.removeEventListener('storage', onStorageChange)
    }
  }, [loadPlans])

  const allPlans = plans

  useEffect(() => {
    if (allPlans.length > 0 && !allPlans.some((p) => String(p.id) === String(selectedPlanId))) {
      setSelectedPlanId(allPlans[0].id)
    }
  }, [allPlans, selectedPlanId])

  const [form, setForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    pharmacyName: '',
    city: '',
    branchCount: '1',
    message: '',
  })

  // Keep selected plan object in sync
  const currentPlan = useMemo(() => {
    return allPlans.find((p) => String(p.id) === String(selectedPlanId)) || allPlans[0] || {
      id: selectedPlanId || 'starter',
      name: 'Subscription Plan',
      monthlyPrice: null,
      yearlyPrice: null,
      features: [],
    }
  }, [allPlans, selectedPlanId])

  const price = billingCycle === 'yearly' ? currentPlan.yearlyPrice : currentPlan.monthlyPrice

  function handleChange(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }))
  }

  function validateForm() {
    if (!form.fullName.trim()) {
      showToast('Please enter your full name', 'error')
      return false
    }
    if (!form.email.trim() || !form.email.includes('@')) {
      showToast('Please enter a valid email address', 'error')
      return false
    }
    if (!form.phone.trim()) {
      showToast('Please enter your phone number', 'error')
      return false
    }
    if (!form.pharmacyName.trim() || form.pharmacyName.trim().length < 2) {
      showToast('Please enter your pharmacy name', 'error')
      return false
    }
    return true
  }

  async function handleSubmit(e, plan = currentPlan) {
    e.preventDefault()
    if (checkoutInProgress.current || (!isDemoMode && (loadingPlans || planLoadError || !allPlans.length || (billingCycle === 'yearly' ? plan.yearlyPrice : plan.monthlyPrice) == null))) return
    const nativeForm = e.currentTarget?.form || e.currentTarget
    if (nativeForm?.reportValidity && !nativeForm.reportValidity()) return
    if (!validateForm()) return
    checkoutInProgress.current = true
    setCheckoutError('')
    setSubmitting(true)
    try {
      if (isDemoMode) {
        const demoRes = await submitPublicDemoRequest({
          fullName: form.fullName.trim(),
          pharmacyName: form.pharmacyName.trim(),
          email: form.email.trim(),
          phone: form.phone.trim(),
          city: form.city.trim() || null,
          branchCount: parseInt(form.branchCount, 10) || 1,
          message: form.message.trim() || null,
        })
        const resData = demoRes?.data || demoRes || {}
        setSubmittedData({
          ...form,
          isDemo: true,
          requestId: resData.requestId || resData.id,
          deliveryStatus: resData.deliveryStatus,
          videoUrl: resData.videoUrl,
        })
        showToast('Demo request submitted! Check your email for the demo video link.', 'success')
        window.scrollTo({ top: 0, behavior: 'smooth' })
        return
      }

      const normalizedCycle = billingCycle === 'yearly' ? 'annual' : 'monthly'
      const parsedBranchCount = Math.max(1, parseInt(form.branchCount, 10) || 1)
      const checkoutSignature = `${currentPlan.id}|${normalizedCycle}|${form.email.trim().toLowerCase()}`
      if (checkoutIdempotencyRef.current.signature !== checkoutSignature || !checkoutIdempotencyRef.current.key) {
        checkoutIdempotencyRef.current = {
          signature: checkoutSignature,
          key: window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        }
      }
      const payload = {
        ...form,
        fullName: form.fullName.trim(),
        pharmacyName: form.pharmacyName.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        message: form.message.trim(),
        city: form.city.trim() || null,
        branchCount: parsedBranchCount,
        planId: Number(currentPlan.id) || currentPlan.id,
        planCode: currentPlan.code,
        planName: currentPlan.name,
        billingCycle: normalizedCycle,
        returnUrl: `${window.location.origin}/plan-inquiry`,
        idempotencyKey: checkoutIdempotencyRef.current.key,
      }
      // Keep one key for an unchanged attempt, including uncertain API failures.
      // The backend must persist/reconcile it; this ref only lasts on this page.
      const fingerprint = JSON.stringify(payload)
      if (checkoutAttempt.current?.fingerprint !== fingerprint) {
        checkoutAttempt.current = {
          fingerprint,
          idempotencyKey: window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          checkout: null,
        }
      }
      const attempt = checkoutAttempt.current
      const checkout = attempt.checkout || responseData(await createPublicSubscriptionCheckout({
        ...payload,
        idempotencyKey: attempt.idempotencyKey,
      }, { maxRetries: 0 }))
      const orderId = checkout.orderId || checkout.order_id
      const paymentSessionId = checkout.paymentSessionId || checkout.payment_session_id
      const paymentUrl = checkout.paymentUrl || checkout.checkoutUrl || checkout.redirectUrl
      const returnToken = checkout.returnToken || checkout.verificationToken
      if (!orderId || !returnToken || (!paymentSessionId && !paymentUrl)) throw new Error('The server did not return the required secure checkout details.')
      attempt.checkout = checkout
      sessionStorage.setItem(CHECKOUT_CONTEXT_KEY, JSON.stringify({ orderId, returnToken, email: form.email.trim() }))
      if (paymentSessionId) {
        try {
          const Cashfree = await loadCashfreeSdk()
          const cashfree = Cashfree({ mode: String(checkout.environment || 'sandbox').toLowerCase() === 'production' ? 'production' : 'sandbox' })
          const result = await cashfree.checkout({ paymentSessionId, redirectTarget: '_self' })
          if (result?.error) throw new Error(result.error.message || 'Secure checkout failed.')
        } catch (error) {
          if (paymentUrl) window.location.assign(paymentUrl)
          else throw error
        }
      } else {
        window.location.assign(paymentUrl)
      }
    } catch (err) {
      const returnedMessage = err?.message || ''
      const code = String(err?.data?.code || err?.data?.errorCode || '').toUpperCase()
      const configurationMissing = /Online subscription payments are not configured|Platform Cashfree credentials are not configured/i.test(returnedMessage) || code === 'SUBSCRIPTION_GATEWAY_NOT_CONFIGURED'
      const orderFailed = /Could not initiate Cashfree checkout|Unable to resume Cashfree checkout|Cashfree did not return a payment session/i.test(returnedMessage) || ['SUBSCRIPTION_ORDER_CREATION_FAILED', 'SUBSCRIPTION_GATEWAY_UNAVAILABLE', 'SUBSCRIPTION_GATEWAY_REJECTED'].includes(code)
      let message = !isDemoMode && configurationMissing
        ? 'Online payment is currently unavailable. The server could not find the subscription payment configuration. Please contact support or try again after the platform administrator checks the gateway settings. Your payment has not been started.'
        : !isDemoMode && orderFailed
        ? 'The server could not prepare secure checkout with Cashfree. Your details have been kept. Please retry. If this continues, contact support so the platform administrator can check the payment gateway. Payment status has not been confirmed.'
        : returnedMessage || 'Unable to start secure checkout. Please try again.'
      const reference = err?.data?.correlationId || err?.data?.requestId || err?.data?.traceId
      if (typeof reference === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(reference)) message += ` Support reference: ${reference}`
      setCheckoutError(message)
      showToast(message, 'error')
    } finally {
      checkoutInProgress.current = false
      setSubmitting(false)
    }
  }

  return (
    <div className="plan-inquiry-page">
      <header className="plan-inquiry-header">
        <div className="plan-inquiry-header-inner">
          <Logo />
          <div className="plan-inquiry-header-actions">
            <ThemeToggle />
            <Link className="plan-inquiry-back" to="/#pricing">
              ← Back to Pricing
            </Link>
          </div>
        </div>
      </header>

      <div className="plan-inquiry-container">
        {verifyingPayment ? (
          <div className="plan-inquiry-success-card">
            <h2>Verifying Payment...</h2>
            <p>Please wait while we confirm your Cashfree payment and provision your pharmacy account.</p>
          </div>
        ) : verifiedCheckout ? (
          <div className="plan-inquiry-success-card">
            <div className="plan-inquiry-success-icon">{verifiedCheckout.provisioned ? '✓' : '!'}</div>
            <h2>{verifiedCheckout.provisioned ? 'Payment Confirmed & Account Ready!' : `Payment Status: ${verifiedCheckout.paymentStatus || 'Pending'}`}</h2>
            <p>
              {verifiedCheckout.provisioned
                ? 'Your pharmacy, main branch, and Pharmacy Admin account have been provisioned. Login details have also been emailed to you.'
                : 'Your payment has not been confirmed yet. If you completed payment, please refresh in a moment.'}
            </p>
            {verifiedCheckout.provisioned && (
              <div className="plan-inquiry-summary-box">
                <div><span>Admin Email</span><strong>{verifiedCheckout.email}</strong></div>
                <div><span>Login Details</span><strong>Sent to your email address</strong></div>
                <div><span>Pharmacy ID</span><strong>#{verifiedCheckout.pharmacyId}</strong></div>
                <div><span>Branch ID</span><strong>#{verifiedCheckout.branchId}</strong></div>
              </div>
            )}
            <div className="plan-inquiry-success-actions">
              <Link className="pms-primary" to="/">← Return to Home</Link>
              <Link className="pms-secondary" to="/login">Staff Login →</Link>
            </div>
          </div>
        ) : submittedData?.isDemo ? (
          <div className="plan-inquiry-success-card">
            <div className="plan-inquiry-success-icon">✓</div>
            <h2>Demo Request Received!</h2>
            <p>
              Thank you, <strong>{submittedData.fullName}</strong>. Your demo request (#{submittedData.requestId}) for{' '}
              <strong>{submittedData.pharmacyName}</strong> has been recorded.
            </p>
            <div className="plan-inquiry-summary-box">
              <div><span>Delivery Status</span><strong>{submittedData.deliveryStatus || 'Sent'}</strong></div>
              <div><span>Contact Email</span><strong>{submittedData.email}</strong></div>
              {submittedData.videoUrl && (
                <div>
                  <span>Demo Video</span>
                  <strong><a href={submittedData.videoUrl} target="_blank" rel="noreferrer">Watch Demo Video →</a></strong>
                </div>
              )}
            </div>
            <div className="plan-inquiry-success-actions">
              <Link className="pms-primary" to="/">← Return to Home</Link>
            </div>
          </div>
        ) : submittedData ? (
          <div className="plan-inquiry-success-card">
            <div className="plan-inquiry-success-icon">✓</div>
            <h2>Subscription Request Received!</h2>
            <p>
              Thank you, <strong>{submittedData.fullName}</strong>. Your inquiry for{' '}
              <strong>{submittedData.pharmacyName}</strong> has been submitted.
            </p>
            <div className="plan-inquiry-summary-box">
              <div><span>Contact Email</span><strong>{submittedData.email}</strong></div>
              {submittedData.planName && <div><span>Selected Plan</span><strong>{submittedData.planName}</strong></div>}
            </div>
            <div className="plan-inquiry-success-actions">
              <Link className="pms-primary" to="/">← Return to Home</Link>
              <Link className="pms-secondary" to="/login">Staff Login →</Link>
            </div>
          </div>
        ) : (
          <>
            <div className="plan-inquiry-title-wrap">
              <span className="pms-eyebrow">⌁ Pharmacy Activation &amp; Onboarding</span>
              <h1>Choose Your Plan &amp; Subscribe</h1>
              <p>
                Enter your pharmacy details, pay securely with Cashfree, and get your account credentials after payment is confirmed.
              </p>
            </div>

            <div className="plan-inquiry-layout">
              {/* Plan Overview Card (Left) */}
              <aside className="plan-inquiry-preview-card">
                {currentPlan.badge && (
                  <span className="plan-inquiry-preview-badge">{currentPlan.badge}</span>
                )}
                <header className="plan-inquiry-preview-header">
                  <h2>{currentPlan.name}</h2>
                  <p>{currentPlan.tagline}</p>
                </header>

                <div className="plan-inquiry-preview-price">
                  {price != null ? (
                    <>
                      <strong>₹{Number(price).toLocaleString('en-IN')}</strong>
                      <span>{billingCycle === 'yearly' ? '/ year' : '/ month'}</span>
                    </>
                  ) : (
                    <span style={{ fontSize: '1.25rem', fontWeight: 600, color: '#94a3b8' }}>
                      Option Unavailable
                    </span>
                  )}
                </div>

                <SubscriptionPlanDetails plan={currentPlan} annual={billingCycle === 'yearly'} />
                <div className="plan-inquiry-preview-features-heading">Plan highlights:</div>
                <ul className="plan-inquiry-preview-features">
                  {(currentPlan.features || []).map((feat, idx) => {
                    const cleanFeat = String(feat || '')
                      .replace(/\s*\+\s*Cashier/gi, '')
                      .replace(/\bCashier\b/gi, '')
                      .replace(/\(\s*Pharmacist\s*\)/gi, '(Pharmacist)')
                      .trim()
                    return <li key={idx}>{cleanFeat}</li>
                  })}
                </ul>

                <div className="plan-inquiry-preview-trust">
                  ✓ Secure Cashfree checkout &bull; Account activation after confirmed payment
                </div>
              </aside>

              {/* Inquiry Message Form (Right) */}
              <main className="plan-inquiry-form-card">
                <header className="plan-inquiry-form-header">
                  <h2>Account and Pharmacy Details</h2>
                  <p>These details are used to set up your pharmacy account after successful payment.</p>
                </header>

                {planLoadError && (
                  <div style={{ padding: '12px 16px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '10px', marginBottom: '16px', color: '#b91c1c', fontSize: '13px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                    <span>⚠ {planLoadError}</span>
                    <button
                      type="button"
                      onClick={loadPlans}
                      disabled={loadingPlans}
                      style={{ padding: '4px 10px', fontSize: '12px', background: '#dc2626', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer' }}
                    >
                      ↻ Retry
                    </button>
                  </div>
                )}

                {checkoutError && <div className="plan-inquiry-checkout-error" role="alert"><strong>Could not open secure checkout</strong><p>{checkoutError}</p></div>}
                <form className="plan-inquiry-form" onSubmit={handleSubmit}>
                  {/* Plan & Cycle Selection */}
                  <div className="plan-inquiry-row">
                    <div className="plan-inquiry-field">
                      <label htmlFor="inquiry-plan">
                        Selected Plan <span>*</span>
                      </label>
                      <select
                        id="inquiry-plan"
                        value={selectedPlanId}
                        disabled={loadingPlans || submitting}
                        onChange={(e) => {
                          const plan = allPlans.find((p) => String(p.id) === e.target.value)
                          setSelectedPlanId(e.target.value)
                          if (!isDemoMode && plan && e.currentTarget.form.reportValidity()) handleSubmit(e, plan)
                        }}
                        required
                      >
                        {allPlans.map((p) => {
                          const cyclePrice = billingCycle === 'yearly' ? p.yearlyPrice : p.monthlyPrice
                          const priceText = cyclePrice != null
                            ? `₹${Number(cyclePrice).toLocaleString('en-IN')}${billingCycle === 'yearly' ? '/yr' : '/mo'}`
                            : 'Unavailable'
                          return (
                            <option key={p.id} value={p.id}>
                              {p.name} ({priceText})
                            </option>
                          )
                        })}
                      </select>
                    </div>

                    <div className="plan-inquiry-field">
                      <label>Billing Frequency</label>
                      <div className="plan-inquiry-cycle-picker" role="group" aria-label="Billing frequency">
                        <button
                          type="button"
                          aria-pressed={billingCycle === 'monthly'}
                          onClick={() => setBillingCycle('monthly')}
                        >
                          Monthly Billing
                        </button>
                        <button
                          type="button"
                          aria-pressed={billingCycle === 'yearly'}
                          onClick={() => setBillingCycle('yearly')}
                        >
                          Annual (Save 20%)
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Personal & Pharmacy Details */}
                  <div className="plan-inquiry-row">
                    <div className="plan-inquiry-field">
                      <label htmlFor="inquiry-name">
                        Full Name / Pharmacist Name <span>*</span>
                      </label>
                      <input
                        id="inquiry-name"
                        type="text"
                        required
                        placeholder="e.g. Dr. Rajesh Kumar"
                        value={form.fullName}
                        onChange={(e) => handleChange('fullName', e.target.value)}
                      />
                    </div>

                    <div className="plan-inquiry-field">
                      <label htmlFor="inquiry-pharmacy">
                        Pharmacy / Hospital Name <span>*</span>
                      </label>
                      <input
                        id="inquiry-pharmacy"
                        type="text"
                        required
                        placeholder="e.g. MedPlus City Care Pharmacy"
                        value={form.pharmacyName}
                        onChange={(e) => handleChange('pharmacyName', e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="plan-inquiry-row">
                    <div className="plan-inquiry-field">
                      <label htmlFor="inquiry-email">
                        Work Email Address <span>*</span>
                      </label>
                      <input
                        id="inquiry-email"
                        type="email"
                        required
                        placeholder="e.g. rajesh@carepharmacy.in"
                        value={form.email}
                        onChange={(e) => handleChange('email', e.target.value)}
                      />
                    </div>

                    <div className="plan-inquiry-field">
                      <label htmlFor="inquiry-phone">
                        Phone / WhatsApp Mobile <span>*</span>
                      </label>
                      <input
                        id="inquiry-phone"
                        type="tel"
                        required
                        placeholder="e.g. +91 98765 43210"
                        value={form.phone}
                        onChange={(e) => handleChange('phone', e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="plan-inquiry-row">
                    <div className="plan-inquiry-field">
                      <label htmlFor="inquiry-city">City / Branch Location</label>
                      <input
                        id="inquiry-city"
                        type="text"
                        placeholder="e.g. Hyderabad, Telangana"
                        value={form.city}
                        onChange={(e) => handleChange('city', e.target.value)}
                      />
                    </div>

                    <div className="plan-inquiry-field">
                      <label htmlFor="inquiry-branches">Number of Pharmacy Branches</label>
                      <select
                        id="inquiry-branches"
                        value={form.branchCount}
                        onChange={(e) => handleChange('branchCount', e.target.value)}
                      >
                        <option value="1">1 Single Location</option>
                        <option value="2-5">2 to 5 Branches</option>
                        <option value="6-15">6 to 15 Chain Branches</option>
                        <option value="15+">15+ Multi-Hospital Network</option>
                      </select>
                    </div>
                  </div>

                  {/* Row 5: Notes & Action aligned side-by-side */}
                  <div className="plan-inquiry-row plan-inquiry-row--action">
                    <div className="plan-inquiry-field">
                      <label htmlFor="inquiry-message">
                        Message / Special Requirements
                      </label>
                      <input
                        id="inquiry-message"
                        type="text"
                        placeholder="Special requirements, data migration, notes (optional)..."
                        value={form.message}
                        onChange={(e) => handleChange('message', e.target.value)}
                      />
                    </div>

                    <div className="plan-inquiry-field plan-inquiry-field--submit">
                      <label className="plan-inquiry-label-spacer" aria-hidden="true">&nbsp;</label>
                      <button
                        type="submit"
                        className="plan-inquiry-submit-btn"
                        disabled={submitting || (!isDemoMode && (loadingPlans || Boolean(planLoadError) || !allPlans.length || price == null))}
                      >
                        {submitting
                          ? (isDemoMode ? 'Sending Request...' : 'Opening Cashfree...')
                          : isDemoMode
                          ? 'Request Demo Video →'
                          : price == null
                          ? 'Plan Option Unavailable'
                          : 'Pay & Activate with Cashfree →'}
                      </button>
                    </div>
                  </div>
                </form>
              </main>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import { validateDemoWorkEmail } from './demoEmailValidation'
import { Link } from 'react-router-dom'
import ThemeToggle from '../components/ThemeToggle'
import PublicBrandLogo from '../components/PublicBrandLogo'
import { submitPublicDemoRequest } from '../config/api'
import { useToast } from '../components/ToastProvider'
import './DemoRequest.css'

const configuredDemoUrl = import.meta.env.VITE_PMS_DEMO_VIDEO_URL || 'https://share.descript.com/view/z9nXapMuoqb'

function responseData(response) {
  return response?.data?.demoRequest || response?.data || response?.demoRequest || response || {}
}

function DemoLogo() {
  return <PublicBrandLogo showText={false} maxWidth={150} maxHeight={42} />
}

export default function DemoRequest() {
  const { showToast } = useToast()
  const emailInputRef = useRef(null)
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState(null)
  const [emailError, setEmailError] = useState('')
  const [emailTouched, setEmailTouched] = useState(false)
  const [form, setForm] = useState({
    fullName: '',
    role: '',
    pharmacyName: '',
    email: '',
    phone: '',
    city: '',
    branchCount: '1',
    preferredContact: 'email',
    message: '',
    consent: false,
  })

  const liveEmailError = validateDemoWorkEmail(form.email)

  useEffect(() => {
    if (emailInputRef.current) {
      emailInputRef.current.setCustomValidity(liveEmailError)
    }
  }, [liveEmailError])

  const update = (field) => (event) => {
    const value = field === 'consent' ? event.target.checked : event.target.value
    setForm((current) => ({ ...current, [field]: value }))
  }

  const syncEmailValidation = (value, forceShow = false) => {
    const validationMessage = validateDemoWorkEmail(value)
    if (emailInputRef.current) {
      emailInputRef.current.setCustomValidity(validationMessage)
    }
    if (!validationMessage) {
      setEmailError('')
    } else if (forceShow || emailTouched || emailError) {
      setEmailError(validationMessage)
    }
    return validationMessage
  }

  const handleEmailChange = (event) => {
    const nextValue = event.target.value
    setForm((current) => (current.email === nextValue ? current : { ...current, email: nextValue }))
    syncEmailValidation(nextValue)
  }

  const handleEmailBlur = (event) => {
    setEmailTouched(true)
    syncEmailValidation(event.target.value, true)
  }

  const handleEmailPaste = () => {
    setEmailTouched(true)
    window.requestAnimationFrame(() => {
      const nextValue = emailInputRef.current?.value ?? ''
      setForm((current) => (current.email === nextValue ? current : { ...current, email: nextValue }))
      syncEmailValidation(nextValue, true)
    })
  }

  const handleEmailInvalid = (event) => {
    event.preventDefault()
    const currentValue = emailInputRef.current?.value ?? form.email
    setEmailTouched(true)
    const validationMessage = syncEmailValidation(currentValue, true)
    if (validationMessage && emailInputRef.current) {
      emailInputRef.current.focus()
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()
    const currentEmail = emailInputRef.current?.value ?? form.email
    if (currentEmail !== form.email) {
      setForm((current) => ({ ...current, email: currentEmail }))
    }
    const validationMessage = syncEmailValidation(currentEmail, true)
    if (validationMessage) {
      setEmailTouched(true)
      emailInputRef.current?.focus()
      return
    }
    setSubmitting(true)
    try {
      const response = await submitPublicDemoRequest({
        ...form,
        fullName: form.fullName.trim(),
        pharmacyName: form.pharmacyName.trim(),
        email: currentEmail.trim().toLowerCase(),
        phone: form.phone.trim(),
        videoLanguage: 'en',
      })
      const data = responseData(response)
      setResult({ ...data, email: data.email || currentEmail.trim().toLowerCase(), demoVideoUrl: data.demoVideoUrl || data.videoUrl || configuredDemoUrl })
      showToast('Demo request received. Check your email for the walkthrough video.', 'success')
    } catch (error) {
      showToast(error.message || 'Unable to send your demo request. Please try again.', 'error')
    } finally {
      setSubmitting(false)
    }
  }

  return <main className="demo-request-page">
    <header className="demo-request-header">
      <DemoLogo />
      <div><ThemeToggle /><Link className="plan-inquiry-back" to="/">← Back to PMS</Link></div>
    </header>
    <section className="demo-request-layout">
      <div className="demo-request-intro">
        <span className="pms-eyebrow">A guided look at PMS</span>
        <h1>See your pharmacy workflow, connected.</h1>
        <p>Tell us about your pharmacy. We’ll send an English video walkthrough covering the Super Admin, Admin, and Pharmacist dashboards.</p>
        <div className="demo-request-role-list">
          <article><span>01</span><div><strong>Super Admin</strong><small>Platform overview, subscriptions, activity, and reports</small></div></article>
          <article><span>02</span><div><strong>Pharmacy Admin</strong><small>Branches, staff access, inventory, and operations</small></div></article>
          <article><span>03</span><div><strong>Pharmacist</strong><small>Prescriptions, dispensing, bills, and payments</small></div></article>
        </div>
        {result?.demoVideoUrl && <a className="demo-video-link" href={result.demoVideoUrl} target="_blank" rel="noreferrer">Watch the PMS walkthrough video →</a>}
      </div>

      <section className="demo-request-card" aria-labelledby="demo-form-title">
        {result ? <div className="demo-request-success" role="status">
          <span className="demo-success-mark">✓</span>
          <h2 id="demo-form-title">Your demo request is in</h2>
          <p>We’ll send the video walkthrough to <strong>{result.email}</strong>{result.requestId ? <>. Reference: <strong>{result.requestId}</strong></> : '.'}</p>
          <p>If it doesn’t arrive soon, check your spam folder or contact the PMS team.</p>
          {result.demoVideoUrl && <a className="demo-submit" href={result.demoVideoUrl} target="_blank" rel="noreferrer">Watch the walkthrough now →</a>}
          <Link className="demo-request-back" to="/">Return to home</Link>
        </div> : <>
          <div className="demo-card-heading"><span className="pms-eyebrow">Request your demo</span><h2 id="demo-form-title">Tell us how to reach you</h2></div>
          <form className="demo-request-form" onSubmit={handleSubmit}>
            <label>Full name *<input autoComplete="name" required maxLength={120} value={form.fullName} onChange={update('fullName')} placeholder="Your name" /></label>
            <label>Your role *<select required value={form.role} onChange={update('role')}><option value="" disabled>Select your role</option><option>Pharmacy Owner</option><option>Hospital Administrator</option><option>Pharmacist</option><option>IT / Operations Manager</option><option>Other</option></select></label>
            <label>Pharmacy or organization *<input required maxLength={160} value={form.pharmacyName} onChange={update('pharmacyName')} placeholder="Pharmacy or hospital name" /></label>
            <label>
              Work email address *
              <input
                ref={emailInputRef}
                type="email"
                name="email"
                autoComplete="email"
                required
                maxLength={254}
                value={form.email}
                onChange={handleEmailChange}
                onBlur={handleEmailBlur}
                onPaste={handleEmailPaste}
                onInvalid={handleEmailInvalid}
                aria-invalid={Boolean(emailError)}
                aria-describedby={emailError ? 'demo-email-error' : undefined}
                className={emailError ? 'is-invalid' : undefined}
                placeholder="name@organization.com"
              />
              {emailError ? (
                <span id="demo-email-error" className="demo-field-error" role="alert">
                  {emailError}
                </span>
              ) : null}
            </label>
            <label>Phone number *<input type="tel" autoComplete="tel" required maxLength={32} value={form.phone} onChange={update('phone')} placeholder="+91 98765 43210" /></label>
            <label>City / location<input autoComplete="address-level2" maxLength={100} value={form.city} onChange={update('city')} placeholder="City, state" /></label>
            <label>Number of branches<select value={form.branchCount} onChange={update('branchCount')}><option value="1">1 branch</option><option value="2-5">2–5 branches</option><option value="6-15">6–15 branches</option><option value="15+">More than 15</option></select></label>
            <label>Preferred contact method<select value={form.preferredContact} onChange={update('preferredContact')}><option value="email">Email</option><option value="phone">Phone</option><option value="whatsapp">WhatsApp</option></select></label>
            <label className="demo-form-wide">What would you like to see? (optional)<textarea rows="3" maxLength={1000} value={form.message} onChange={update('message')} placeholder="Tell us about your current workflow or questions" /></label>
            <label className="demo-consent demo-form-wide"><input type="checkbox" required checked={form.consent} onChange={update('consent')} /><span>I agree that PMS may use these details to respond to my demo request and send the requested video.</span></label>
            <button className="demo-submit demo-form-wide" type="submit" disabled={submitting}>{submitting ? 'Sending your request…' : 'Send me the demo video →'}</button>
            <small className="demo-privacy demo-form-wide">Your contact details are used to respond to this demo request.</small>
          </form>
        </>}
      </section>
    </section>
  </main>
}

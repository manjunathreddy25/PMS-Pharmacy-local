/* eslint-disable no-irregular-whitespace */
import { useEffect, useState, useCallback } from 'react'
import { Link } from 'react-router-dom'
import './PmsLanding.css'
import ThemeToggle from '../components/ThemeToggle'
import SubscriptionPlanDetails from '../components/SubscriptionPlanDetails'
import PublicBrandLogo from '../components/PublicBrandLogo'
import { useBranding } from '../components/useBranding'
import { fetchSubscriptionPlans, getSubscriptionPlans, fetchSubscriptionPlansFromServer, calculateSavingsPercent } from '../services/subscriptionPlansService'

const modules = [
  ['▣', 'Inventory', 'Track medicines, stock movement, and availability across all branches.'],
  ['₹', 'Billing', 'Create accurate pharmacy bills with patient and branch context.'],
  ['▤', 'Prescriptions', 'Review prescription queues, validate medicines, and track dispensing history.'],
  ['↗', 'Dispensing', 'Handle prescription queues, validate medicines, and dispense quickly.'],
  ['▥', 'Reports & Analytics', 'Get insights into sales, stock, expiry, dispensing, and branches.'],
  ['▥', 'Purchases & Suppliers', 'Manage suppliers, purchase orders, incoming stock, and payment status.'],
  ['♙', 'Roles & Permissions', 'Assign module permissions and control access for every pharmacy role.'],
  ['▤', 'Branch Management', 'Manage branch-wise stock, billing, operations, and performance.'],
]

const roles = [
  ['♕', 'Super Admin', 'Platform oversight, branches, roles, settings, and reports.'],
  ['⚙', 'Admin', 'Day-to-day operations, users, and configuration.'],
  ['♙', 'Pharmacist', 'Prescription review, medicine validation, and dispensing.'],
]

const testimonials = [
  ['RS', 'Dr. Rajesh Sharma', 'Sanjeevani Care Hospital', '“Fewer stock errors and smoother dispensing. PMS has made our pharmacy operations much more organized.”'],
  ['PN', 'Dr. Priya Nair', 'Arogya Multi-Speciality', '“Billing is faster, prescription handling is seamless, and we get real-time reports across branches.”'],
  ['KR', 'Dr. Karthik Reddy', 'Sri Sai MedCare Hospital', '“A complete and reliable system for our hospital pharmacy. The role-based access and branch control work really well.”'],
]

function Logo({ light = false, showText = true, maxWidth = 112, maxHeight = 34 }) {
  return <PublicBrandLogo light={light} showText={showText} maxWidth={maxWidth} maxHeight={maxHeight} />
}

function DashboardMockup({ compact = false }) {
  return <div className={`pms-dashboard-mockup${compact ? ' pms-dashboard-mockup--compact' : ''}`} aria-label="Illustrative PMS dashboard preview">
    <div className="pms-dashboard-sidebar"><b><span>+</span> PMS</b><i className="active">▦ Dashboard</i><i>▣ Inventory</i><i>↗ Dispensing</i><i>₹ Billing</i><i>▤ Reports</i><i>⌘ Branches</i><i>⚙ Settings</i></div>
    <div className="pms-dashboard-body"><div className="pms-dashboard-head"><strong>{compact ? 'Pharmacy Operations Overview' : 'Good Afternoon, Pharmacist 👋'}</strong><small>All branches⌄</small></div><div className="pms-metric-row"><span><small>Stock Items</small><b>12,840</b></span><span><small>Pending Prescriptions</small><b>1,268</b></span><span><small>Today's Revenue</small><b>₹46,600</b></span></div><div className="pms-chart-row"><div className="pms-chart"><b>Dispensing Activity</b><div className="pms-chart-line" /></div><div className="pms-stock"><b>Stock Alerts</b><i>● Amoxicillin <em>(12)</em></i><i>● Paracetamol <em>(18)</em></i><i>● Omeprazole <em>(24)</em></i></div></div></div>
  </div>
}

function PmsLanding() {
  const branding = useBranding()
  const appName = branding?.appName || 'PMS'
  const [billingCycle, setBillingCycle] = useState('monthly')
  const [activeNav, setActiveNav] = useState(() => typeof window !== 'undefined' && window.location.hash ? window.location.hash : '#home')
  const [plans, setPlans] = useState(() => getSubscriptionPlans())
  const [loadingPlans, setLoadingPlans] = useState(false)
  const [plansError, setPlansError] = useState('')

  const loadPlans = useCallback(async () => {
    try {
      setLoadingPlans(true)
      setPlansError('')
      const data = await (fetchSubscriptionPlansFromServer ? fetchSubscriptionPlansFromServer() : fetchSubscriptionPlans())
      if (Array.isArray(data) && data.length > 0) {
        setPlans(data)
      }
    } catch (err) {
      setPlansError(err.message || 'Unable to load subscription plans.')
    } finally {
      setLoadingPlans(false)
    }
  }, [])

  useEffect(() => {
    let isMounted = true
    loadPlans()

    function onPlansUpdated(e) {
      if (Array.isArray(e.detail) && isMounted) {
        setPlans(e.detail)
      }
    }
    function onStorageChange(e) {
      if ((!e.key || e.key === 'pms_subscription_plans_v2') && isMounted) {
        setPlans(getSubscriptionPlans())
      }
    }
    window.addEventListener('pms:subscription-plans-updated', onPlansUpdated)
    window.addEventListener('storage', onStorageChange)
    return () => {
      isMounted = false
      window.removeEventListener('pms:subscription-plans-updated', onPlansUpdated)
      window.removeEventListener('storage', onStorageChange)
    }
  }, [loadPlans])

  useEffect(() => {
    const onHashChange = () => setActiveNav(window.location.hash || '#home')
    window.addEventListener('hashchange', onHashChange)
    onHashChange()
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  const visiblePlans = plans.filter((p) => p.active !== false && p.active !== 'false')
  const savingsList = visiblePlans
    .map((p) => calculateSavingsPercent(p.monthlyPrice, p.yearlyPrice))
    .filter((s) => s > 0)
  const maxSavings = savingsList.length > 0 ? Math.max(...savingsList) : 0

  return <main className="pms-landing">
    <header className="pms-nav"><Logo showText={false} maxWidth={150} maxHeight={42} /><nav>{[['#home', 'Home'], ['#features', 'Features'], ['#roles', 'Roles'], ['#reports', 'Reports'], ['#pricing', 'Pricing'], ['#contact', 'Contact']].map(([href, label]) => <a key={href} className={activeNav === href ? 'is-active' : ''} href={href} onClick={() => setActiveNav(href)}>{label}</a>)}</nav><div className="pms-nav-actions"><ThemeToggle /><Link className="pms-demo-link" to="/request-demo">Request Demo</Link><Link className="pms-login-link" to="/login">♙ Staff Login</Link></div></header>
    <section className="pms-hero" id="home">
      <div className="pms-hero-glow" />
      <div className="pms-hero-content"><div className="pms-hero-copy"><h1>Complete Pharmacy Management for <em>Every Branch and Operation</em></h1><p>Manage medicines, suppliers, purchases, stock, prescriptions, dispensing, billing, reports, and role-based access from one connected platform.</p><div className="pms-actions"><Link className="pms-primary" to="/plan-inquiry?type=start">Get Started →</Link></div></div><div className="pms-hero-visual"><div className="pms-capsule pms-capsule--one" /><div className="pms-capsule pms-capsule--two" /><div className="pms-shield">+</div><DashboardMockup /><div className="pms-phone"><b>✚ PMS</b><strong>Today’s Queue</strong><span>▤ Prescriptions</span><span>↗ Dispense</span><span>▣ Stock</span><span>₹ Billing</span></div><div className="pms-bottle"><b>+</b><small>MEDICINE</small></div><div className="pms-blister"><i /><i /><i /><i /><i /><i /></div></div></div>
      <div className="pms-stats"><span><b>▣</b><strong>8+</strong><small>Branches Managed</small></span><span><b>▧</b><strong>1,20,000+</strong><small>Prescriptions Processed</small></span><span><b>⚠</b><strong>320+</strong><small>Low-Stock Alerts</small></span><span><b>◎</b><strong>99.8%</strong><small>Billing Accuracy</small></span></div>
    </section>

    <section className="pms-section pms-features" id="features"><div className="pms-section-heading"><span className="pms-eyebrow">Everything in its place</span><h2>Built for daily pharmacy work</h2></div><div className="pms-module-grid" id="modules">{modules.map(([icon, title, text]) => <article className="pms-module-card" key={title}><span className="pms-card-icon">{icon}</span><div><h3>{title}</h3><p>{text}</p></div><b className="pms-card-arrow">→</b></article>)}</div></section>

    <section className="pms-section pms-workflow"><div className="pms-section-heading pms-centered"><h2>How PMS Works</h2><p>A simple, connected workflow for complete pharmacy operations.</p></div><div className="pms-steps">{[['01','Set Up Your Pharmacy','Configure branches, users, roles, and permissions for secure operations.'],['02','Manage Medicines & Stock','Maintain medicine details, purchase orders, stock movement, and alerts.'],['03','Process Prescriptions','Review prescriptions, validate medicines, and complete dispensing safely.'],['04','Bill & Review Reports','Generate accurate bills and monitor branch performance with live reports.']].map(([number,title,text]) => <article key={number}><span>{number}</span><div><h3>{title}</h3><p>{text}</p></div><b>→</b></article>)}</div></section>

    <section className="pms-roles" id="roles"><div className="pms-section pms-roles-inner"><div className="pms-role-intro"><span className="pms-eyebrow">People at the core</span><h2>Roles &<br /><em>Responsibilities</em></h2><p>A clear and flexible role structure to run your pharmacy operations smoothly and securely.</p></div><div className="pms-role-grid">{roles.map(([icon,title,text]) => <article key={title}><span>{icon}</span><h3>{title}</h3><p>{text}</p></article>)}</div></div></section>

    <section className="pms-section pms-showcase" id="reports"><div className="pms-showcase-copy"><span className="pms-eyebrow">A closer look</span><h2>Connected Pharmacy Operations</h2><p>Bring medicines, stock, prescriptions, billing, and branch performance together in one pharmacy management system.</p><ul><li>Live medicine stock and movement tracking</li><li>Purchase orders and supplier management</li><li>Prescription review and dispensing history</li><li>Branch-wise billing and performance reports</li></ul></div><div className="pms-showcase-visual"><DashboardMockup compact /><div className="pms-showcase-bottle pms-bottle"><b>+</b><small>MEDICINE</small></div></div><div className="pms-insights"><article><b>▣</b><span>Stock Overview<strong>12,840 units <em>Live</em></strong></span></article><article><b>▤</b><span>Prescription Queue<strong>16 pending <em>Review</em></strong></span></article><article><b>▥</b><span>Reports & Analytics<strong>All branches <em>Updated</em></strong></span></article></div></section>

    <section className="pms-section pms-testimonials"><div className="pms-section-heading"><span className="pms-eyebrow">Trusted by healthcare teams</span><h2>What Our Users Say</h2></div><div className="pms-testimonial-marquee"><div className="pms-testimonial-grid pms-testimonial-track">{[...testimonials, ...testimonials].map(([avatar,name,org,quote], index) => <article key={`${name}-${index}`} aria-hidden={index >= testimonials.length ? 'true' : undefined}><span className="pms-avatar">{avatar}</span><div className="pms-testimonial-body"><strong>{name}</strong><small>{org}</small><p>{quote}</p></div></article>)}</div></div></section>

    <section className="pms-section pms-pricing" id="pricing">
      <div className="pms-section-heading pms-centered">
        <h2>Subscription Plans for Every Pharmacy</h2>
        <p>Simple, predictable plans tailored for independent chemists, multi-branch chains, and hospital networks.</p>
      </div>

      <div className="pms-pricing-toggle-wrap">
        <div className="pms-pricing-toggle" role="group" aria-label="Billing cycle">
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
            Annual Billing
          </button>
        </div>
        {maxSavings > 0 ? <span className="pms-pricing-save-badge">Save up to {maxSavings}% on Annual</span> : null}
      </div>

      <div className={`pms-pricing-grid${visiblePlans.length > 0 ? ` pms-pricing-grid--count-${Math.min(visiblePlans.length, 3)}` : ''}`}>
        {loadingPlans && visiblePlans.length === 0 ? (
          <div style={{ gridColumn: '1 / -1', textAlign: 'center', padding: '56px 24px', color: '#64748b' }}>
            <div style={{ width: '36px', height: '36px', border: '3px solid #e2e8f0', borderTopColor: '#0bb8ab', borderRadius: '50%', animation: 'pmsSpin 0.8s linear infinite', margin: '0 auto 16px' }} />
            <p style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>Loading subscription plans...</p>
          </div>
        ) : plansError && visiblePlans.length === 0 ? (
          <div style={{ gridColumn: '1 / -1', textAlign: 'center', padding: '48px 24px', background: '#fef2f2', border: '1.5px solid #fecaca', borderRadius: '18px' }}>
            <div style={{ fontSize: '36px', marginBottom: '12px' }}>⚠</div>
            <h3 style={{ margin: '0 0 8px', fontSize: '18px', fontWeight: 700, color: '#991b1b' }}>Unable to Connect to Backend</h3>
            <p style={{ margin: '0 0 20px', fontSize: '14px', color: '#b91c1c', maxWidth: '560px', marginLeft: 'auto', marginRight: 'auto', lineHeight: 1.5 }}>
              {plansError}
            </p>
            <button
              type="button"
              className="pms-primary"
              onClick={loadPlans}
              disabled={loadingPlans}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', margin: '0 auto' }}
            >
              ↻ Retry Loading Plans
            </button>
          </div>
        ) : visiblePlans.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '40px 20px', color: '#5c7485', gridColumn: '1 / -1' }}>
            <p style={{ fontSize: '15px', fontWeight: '600' }}>No subscription plans are currently available for public enrollment.</p>
            <p style={{ fontSize: '13px', marginTop: '6px' }}>Please contact support or check back soon.</p>
          </div>
        ) : (
          visiblePlans.map((plan) => {
            const price = billingCycle === 'yearly' ? plan.yearlyPrice : plan.monthlyPrice
            return (
              <article
                key={plan.id}
                className={`pms-pricing-card${plan.popular ? ' pms-pricing-card--popular' : ''}`}
              >
                {plan.badge && <span className="pms-pricing-badge">{plan.badge}</span>}
                <header className="pms-pricing-card-header">
                <h3>{plan.name}</h3>
                <p>{plan.tagline}</p>
              </header>
              <div className="pms-pricing-price">
                {price != null ? (
                  <>
                    <strong>₹{Number(price).toLocaleString('en-IN')}</strong>
                    <span>{billingCycle === 'yearly' ? '/ year' : '/ month'}</span>
                  </>
                ) : (
                  <span className="pms-pricing-unavailable" style={{ fontSize: '1.25rem', fontWeight: 600, color: '#94a3b8' }}>
                    Option Unavailable
                  </span>
                )}
              </div>
              <SubscriptionPlanDetails plan={plan} annual={billingCycle === 'yearly'} />
              <ul className="pms-pricing-features">
                {plan.features.map((feature, idx) => {
                  const label = String(feature || '')
                    .replace(/\s*\+\s*Cashier/gi, '')
                    .replace(/\bCashier\b/gi, '')
                    .replace(/\(\s*Pharmacist\s*\)/gi, '(Pharmacist)')
                    .trim()
                  return <li key={`${label}-${idx}`}>{label}</li>
                })}
              </ul>
              <div className="pms-pricing-cta">
                {price != null ? (
                  <Link
                    className={plan.popular ? 'pms-primary' : 'pms-secondary'}
                    to={`/plan-inquiry?plan=${encodeURIComponent(plan.id)}&cycle=${encodeURIComponent(billingCycle)}`}
                  >
                    {plan.ctaText} →
                  </Link>
                ) : (
                  <button
                    type="button"
                    className="pms-secondary"
                    disabled
                    style={{ opacity: 0.6, cursor: 'not-allowed', width: '100%', padding: '10px 16px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#f1f5f9', color: '#94a3b8' }}
                  >
                    Unavailable
                  </button>
                )}
              </div>
            </article>
          )
        }))}
      </div>

      <div className="pms-pricing-note">
        <span>✓ 14-day risk-free trial</span>
        <span>✓ No credit card required</span>
        <span>✓ Instant branch activation</span>
        <span>✓ GST-compliant invoices</span>
      </div>
    </section>

    <section className="pms-cta" id="contact"><div><span className="pms-eyebrow">Ready to get started?</span><h2>Ready to modernize your<br />pharmacy operations?</h2><p>Streamline inventory, dispensing, billing, and multi-branch management with PMS.</p></div><div className="pms-cta-actions"><Link className="pms-primary" to="/plan-inquiry?type=start">Start with PMS →</Link><Link className="pms-secondary" to="/plan-inquiry?type=sales">☎ Contact Sales</Link></div><div className="pms-cta-medicines"><div className="pms-bottle"><b>+</b></div><div className="pms-blister"><i /><i /><i /><i /><i /><i /></div></div></section>

    <footer className="pms-footer"><div><div className="pms-footer-brand-text"><strong>Pirnav Pharmacy</strong><small>Pharmacy Management System</small></div><p>A complete, secure, and easy-to-use platform<br />to manage pharmacy inventory, dispensing,<br />billing, and more.</p><small>© 2026 PMS — Pharmacy Management System. All rights reserved.</small></div><div className="pms-footer-links"><div><b>Product</b><a href="#features">Overview</a><a href="#features">Features</a><a href="#pricing">Pricing</a><Link to="/request-demo">Request Demo</Link></div><div><b>Modules</b><a href="#modules">Inventory</a><a href="#modules">Dispensing</a><a href="#modules">Billing</a><a href="#reports">Reports & Analytics</a></div><div><b>Company</b><a href="#home">About Us</a><a href="#contact">Contact</a><a href="#contact">Careers</a><a href="#contact">Privacy Policy</a></div><div><b>Support</b><a href="#contact">Help Center</a><a href="#contact">Documentation</a><a href="#contact">FAQs</a><a href="#contact">Release Notes</a></div></div></footer>
  </main>
}

export default PmsLanding

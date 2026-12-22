import './SubscriptionPlanDetails.css'

function planLimitLabel(value, label) {
  if (value === null) return `Unlimited ${label}`
  if (value === undefined || value === '' || !Number.isInteger(Number(value)) || Number(value) < 0) return 'Not specified'
  const noun = Number(value) === 1 ? (label === 'branches' ? 'branch' : 'pharmacist') : label
  return `Up to ${Number(value)} ${noun}`
}

export default function SubscriptionPlanDetails({ plan, annual = false }) {
  const branchLimit = plan.raw ? plan.raw.branchLimit : plan.branchLimit
  const staffLimit = plan.raw?.pharmacistLimit ?? plan.pharmacistLimit
  const staffUnlimited = plan.raw?.pharmacistLimit === null || plan.pharmacistLimit === null
  const amount = annual ? plan.yearlyPrice : plan.monthlyPrice
  return <div className="subscription-plan-details">
    <dl>
      <div><dt>Branches / locations</dt><dd>{planLimitLabel(branchLimit, 'branches')}<small>Main branch counts toward the limit.</small></dd></div>
      <div><dt>Pharmacist accounts</dt><dd>{planLimitLabel(staffUnlimited ? null : staffLimit, 'pharmacists')}<small>Separate from the Pharmacy Admin account.</small></dd></div>
      <div><dt>Subscription payment</dt><dd>{amount == null ? 'Option unavailable' : `${new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(amount)} billed ${annual ? 'annually' : 'monthly'}`}<small>{annual ? 'One payment for 12 months.' : 'One payment for one month.'}</small></dd></div>
    </dl>
    <p>Staff permissions are assigned by your administrator within the purchased plan. Confirm any unspecified limits before payment.</p>
  </div>
}

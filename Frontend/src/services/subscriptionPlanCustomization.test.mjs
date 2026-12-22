import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeSubscriptionPlan, createSuperAdminPlan, updateSuperAdminPlan, toggleSuperAdminPlanPublish } from './subscriptionPlansService.js'

test('custom descriptions and deliberately empty highlights override tier fallback copy', () => {
  const plan = normalizeSubscriptionPlan({ id: 1, code: 'starter', name: 'Custom', tagline: '', badge: '', popular: false, featuresJson: '[]', pharmacistLimit: 7 })
  assert.equal(plan.tagline, '')
  assert.equal(plan.badge, '')
  assert.deepEqual(plan.features, [])
  assert.equal(plan.pharmacistLimit, 7)
})

test('create, edit and publication changes retain saved customization and unlimited limits', async () => {
  const priorFetch = globalThis.fetch
  const priorLocal = globalThis.localStorage
  const priorSession = globalThis.sessionStorage
  globalThis.localStorage = globalThis.sessionStorage = { getItem: () => null }
  const requests = []
  const form = { id: 9, code: 'custom', name: 'Custom plan', priceRupees: 199.5, billingIntervalMonths: 1, branchLimit: null, pharmacistLimit: 4, tagline: 'Your pharmacy', badge: 'New', popular: true, features: ['Billing', 'Photo capture'], isPublished: true }
  globalThis.fetch = async (_url, options) => {
    requests.push(options)
    const data = options.method ? { id: 9 } : { ...form, amountPaise: 19950 }
    return { ok: true, status: options.method === 'PUT' ? 204 : 200, headers: { get: () => 'application/json' }, json: async () => data }
  }
  try {
    await createSuperAdminPlan(form)
    await updateSuperAdminPlan(9, form)
    await toggleSuperAdminPlanPublish(9)
    const writes = requests.filter(r => r.body).map(r => JSON.parse(r.body))
    assert.equal(writes.length, 3)
    for (const payload of writes) {
      assert.equal(payload.branchLimit, null)
      assert.equal(payload.pharmacistLimit, 4)
      assert.equal(payload.tagline, form.tagline)
      assert.equal(payload.badge, form.badge)
      assert.deepEqual(payload.features, form.features)
      assert.equal(payload.amountPaise, 19950)
    }
    assert.equal(writes[2].isPublished, false)
  } finally {
    globalThis.fetch = priorFetch
    globalThis.localStorage = priorLocal
    globalThis.sessionStorage = priorSession
  }
})

import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { createServer } from 'vite'

const savedFetch = globalThis.fetch
const storage = new Map()

globalThis.localStorage = globalThis.sessionStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
}
globalThis.document = { documentElement: { lang: 'en' }, visibilityState: 'visible' }
globalThis.window = new EventTarget()
window.location = { pathname: '/admin/dashboard' }

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' })
after(async () => {
  await server.close()
  globalThis.fetch = savedFetch
  delete globalThis.window
  delete globalThis.document
  delete globalThis.localStorage
  delete globalThis.sessionStorage
})

const {
  buildMainBranchRecord,
  countDisplayBranches,
  isDeletedBranchRecord,
  isMainBranchRecord,
  resolveDisplayBranches,
  extractBranchesList,
} = await server.ssrLoadModule('/src/pages/Admin/branchUtils.js')

const {
  listPharmacyBranches,
  createPharmacyBranch,
  updatePharmacyBranch,
  deletePharmacyBranch,
} = await server.ssrLoadModule('/src/config/api.js')

function seedAssignedAdmin({ pharmacyId = 10, branchId = 1, pharmacyName = 'Apollo Pharmacy' } = {}) {
  storage.clear()
  storage.set('pharmacyAdminToken', 'test-admin-jwt')
  storage.set('workingPharmacyId', String(pharmacyId))
  storage.set(
    'pharmacyAdminUser',
    JSON.stringify({ id: 1, email: 'admin@pms.com', pharmacyId, pharmacyName, isPharmacyAssigned: true })
  )
  storage.set(
    'pharmacyAdminAssignment',
    JSON.stringify({ isPharmacyAssigned: true, pharmacyId, branchId, pharmacyName })
  )
}

function makeBackendResponse(branches) {
  const active = branches.filter((b) => b.isActive !== false && !isDeletedBranchRecord(b))
  return {
    success: true,
    pharmacy: { id: 10, pharmacyName: 'Apollo Pharmacy', operationMode: 'Standalone' },
    summary: {
      totalBranches: branches.length,
      activeBranches: active.length,
      inactiveBranches: branches.length - active.length,
    },
    branches: active,
  }
}

beforeEach(() => {
  seedAssignedAdmin()
})

test('Test 1: Existing data - main branch without "main branch" in name is NOT double-counted', () => {
  const apiBranches = [
    { id: 1, branchId: 1, pharmacyId: 10, name: 'Apollo Pharmacy', branchName: 'Apollo Pharmacy', isMainBranch: true, isActive: true, status: 'Active' },
    { id: 2, branchId: 2, pharmacyId: 10, name: 'Madhapur Branch', branchName: 'Madhapur Branch', isMainBranch: false, isActive: true, status: 'Active' },
  ]
  const mainBranch = buildMainBranchRecord()
  const branchesPageRows = resolveDisplayBranches(apiBranches, mainBranch)
  const dashboardCount = countDisplayBranches(apiBranches, mainBranch)

  assert.equal(branchesPageRows.length, 2)
  assert.equal(dashboardCount, 2)
  assert.equal(branchesPageRows[0].isMainBranch, true)
  assert.equal(branchesPageRows[1].name, 'Madhapur Branch')
})

test('Test 2: Add branch - both pages increment from 2 to 3', async () => {
  let db = [
    { id: 1, branchId: 1, pharmacyId: 10, name: 'Apollo Pharmacy', branchName: 'Apollo Pharmacy', isMainBranch: true, isActive: true, status: 'Active' },
    { id: 2, branchId: 2, pharmacyId: 10, name: 'Madhapur', branchName: 'Madhapur', isMainBranch: false, isActive: true, status: 'Active' },
  ]

  globalThis.fetch = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase()
    if (method === 'POST' && String(url).includes('pharmacy/branches')) {
      const body = JSON.parse(options.body)
      const created = {
        id: 3,
        branchId: 3,
        pharmacyId: 10,
        name: body.name,
        branchName: body.name,
        isMainBranch: false,
        isActive: true,
        status: 'Active',
      }
      db = [...db, created]
      return new Response(JSON.stringify({ success: true, branch: created }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(JSON.stringify(makeBackendResponse(db)), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const mainBranch = buildMainBranchRecord()
  const beforeList = extractBranchesList(await listPharmacyBranches({}, { force: true }))
  assert.equal(resolveDisplayBranches(beforeList, mainBranch).length, 2)
  assert.equal(countDisplayBranches(beforeList, mainBranch), 2)

  await createPharmacyBranch({ name: 'Kukatpally', pharmacyId: 10 })

  const afterList = extractBranchesList(await listPharmacyBranches())
  assert.equal(resolveDisplayBranches(afterList, mainBranch).length, 3)
  assert.equal(countDisplayBranches(afterList, mainBranch), 3)
})

test('Test 3: Edit branch - count stays unchanged and no duplicates are created', async () => {
  let db = [
    { id: 1, branchId: 1, pharmacyId: 10, name: 'Apollo Pharmacy', branchName: 'Apollo Pharmacy', isMainBranch: true, isActive: true, status: 'Active' },
    { id: 2, branchId: 2, pharmacyId: 10, name: 'Madhapur', branchName: 'Madhapur', isMainBranch: false, isActive: true, status: 'Active' },
    { id: 3, branchId: 3, pharmacyId: 10, name: 'Kukatpally', branchName: 'Kukatpally', isMainBranch: false, isActive: true, status: 'Active' },
  ]

  globalThis.fetch = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase()
    if (method === 'PUT' && String(url).includes('pharmacy/branches/2')) {
      const body = JSON.parse(options.body)
      db = db.map((b) => (b.id === 2 ? { ...b, name: body.name, branchName: body.name } : b))
      return new Response(JSON.stringify({ success: true, branch: db.find((b) => b.id === 2) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(JSON.stringify(makeBackendResponse(db)), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const mainBranch = buildMainBranchRecord()
  await updatePharmacyBranch(2, { name: 'Madhapur West', pharmacyId: 10 })

  const afterList = extractBranchesList(await listPharmacyBranches())
  assert.equal(resolveDisplayBranches(afterList, mainBranch).length, 3)
  assert.equal(countDisplayBranches(afterList, mainBranch), 3)
})

test('Test 4: Delete branch - both pages drop from 3 to 2', async () => {
  let db = [
    { id: 1, branchId: 1, pharmacyId: 10, name: 'Apollo Pharmacy', branchName: 'Apollo Pharmacy', isMainBranch: true, isActive: true, status: 'Active' },
    { id: 2, branchId: 2, pharmacyId: 10, name: 'Madhapur West', branchName: 'Madhapur West', isMainBranch: false, isActive: true, status: 'Active' },
    { id: 3, branchId: 3, pharmacyId: 10, name: 'Kukatpally', branchName: 'Kukatpally', isMainBranch: false, isActive: true, status: 'Active' },
  ]

  globalThis.fetch = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase()
    if (method === 'DELETE' && String(url).includes('pharmacy/branches/3')) {
      db = db.filter((b) => b.id !== 3)
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(JSON.stringify(makeBackendResponse(db)), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const mainBranch = buildMainBranchRecord()
  await deletePharmacyBranch(3)

  const afterList = extractBranchesList(await listPharmacyBranches())
  assert.equal(resolveDisplayBranches(afterList, mainBranch).length, 2)
  assert.equal(countDisplayBranches(afterList, mainBranch), 2)
})

test('Soft-deleted and duplicate branch records are excluded identically', () => {
  const mainBranch = buildMainBranchRecord()
  const raw = [
    { id: 1, branchId: 1, name: 'Apollo Pharmacy', isMainBranch: true, status: 'Active' },
    { id: 1, branchId: 1, name: 'Apollo Pharmacy Duplicate', isMainBranch: true, status: 'Active' },
    { id: 2, branchId: 2, name: 'Madhapur', isMainBranch: false, status: 'Active' },
    { id: 2, branchId: 2, name: 'Madhapur Duplicate', isMainBranch: false, status: 'Active' },
    { id: 3, branchId: 3, name: 'Deleted Flag', isDeleted: true },
    { id: 4, branchId: 4, name: 'Deleted Timestamp', deletedAt: '2026-12-01T00:00:00Z' },
    { id: 5, branchId: 5, name: 'Deleted On', DeletedOn: '2026-12-01T00:00:00Z' },
  ]

  assert.equal(isDeletedBranchRecord(raw[4]), true)
  assert.equal(isDeletedBranchRecord(raw[5]), true)
  assert.equal(isDeletedBranchRecord(raw[6]), true)
  assert.equal(resolveDisplayBranches(raw, mainBranch).length, 2)
  assert.equal(countDisplayBranches(raw, mainBranch), 2)
})

test('Sub-branch named "Main Branch East" with isMainBranch=false is still counted as sub-branch', () => {
  const mainBranch = buildMainBranchRecord()
  const apiBranches = [
    { id: 1, branchId: 1, name: 'Apollo Pharmacy', isMainBranch: true, status: 'Active' },
    { id: 2, branchId: 2, name: 'Main Branch East', isMainBranch: false, status: 'Active' },
  ]

  assert.equal(isMainBranchRecord(apiBranches[0], mainBranch), true)
  assert.equal(isMainBranchRecord(apiBranches[1], mainBranch), false)
  assert.equal(resolveDisplayBranches(apiBranches, mainBranch).length, 2)
  assert.equal(countDisplayBranches(apiBranches, mainBranch), 2)
})

test('Unassigned pharmacy and missing local mainBranch name stay consistent between pages', () => {
  storage.clear()
  assert.equal(buildMainBranchRecord(), null)
  assert.equal(resolveDisplayBranches([], null).length, 0)
  assert.equal(countDisplayBranches([], null), 0)

  const apiBranches = [
    { id: 1, branchId: 1, name: 'Main HQ', isMainBranch: true, status: 'Active' },
    { id: 2, branchId: 2, name: 'Banjara Hills', isMainBranch: false, status: 'Active' },
  ]
  assert.equal(resolveDisplayBranches(apiBranches, null).length, 2)
  assert.equal(countDisplayBranches(apiBranches, null), 2)
})

test('Empty API response with assigned valid mainBranch returns 1 on both pages', () => {
  const mainBranch = buildMainBranchRecord()
  assert.ok(mainBranch)
  assert.equal(resolveDisplayBranches([], mainBranch).length, 1)
  assert.equal(countDisplayBranches([], mainBranch), 1)
})

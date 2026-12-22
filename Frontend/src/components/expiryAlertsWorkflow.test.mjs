import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import {
  classifyExpiry,
  summarizeBatchExpiry,
  recommendedExpiryAction,
  normalizeExpiryNotificationType,
  checkBatchEligibility,
} from './expiryAlertModel.js'
import { resolveEligibleBatchForMedicine, validateMedicineExpiry } from '../pages/Pharmacist/prescriptionModel.js'

const browsers = [
  { name: 'Google Chrome', path: process.env.PMS_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe' },
  { name: 'Microsoft Edge', path: process.env.PMS_TEST_EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' },
]

test('expiryAlertModel classifies valid, expiring soon, expiring today, expired, missing dates, and multi-batch medicines accurately', () => {
  const today = new Date(2026, 11, 18) // Dec 18, 2026

  assert.equal(classifyExpiry({ expiryDate: '2027-06-01' }, { now: today, warningDays: 30 }).code, 'valid')
  assert.equal(classifyExpiry({ expiryDate: '2027-06-01' }, { now: today, warningDays: 30 }).tone, 'green')

  assert.equal(classifyExpiry({ expiryDate: '2026-12-25' }, { now: today, warningDays: 30 }).code, 'expiring-soon')
  assert.equal(classifyExpiry({ expiryDate: '2026-12-25' }, { now: today, warningDays: 30 }).tone, 'orange')

  assert.equal(classifyExpiry({ expiryDate: '2026-12-18' }, { now: today, warningDays: 30 }).code, 'expiring-today')
  assert.equal(classifyExpiry({ expiryDate: '2026-12-18' }, { now: today, warningDays: 30 }).tone, 'orange-red')

  assert.equal(classifyExpiry({ expiryDate: '2026-12-10' }, { now: today, warningDays: 30 }).code, 'expired')
  assert.equal(classifyExpiry({ expiryDate: '2026-12-10' }, { now: today, warningDays: 30 }).tone, 'red')

  assert.equal(classifyExpiry({ expiryDate: '' }, { now: today, warningDays: 30 }).code, 'missing')
  assert.equal(classifyExpiry({ expiryDate: '' }, { now: today, warningDays: 30 }).tone, 'grey')

  // Multi-batch medicine: expired batch does not mark valid batch expired; zero-stock expired batch stays secondary
  const multi = summarizeBatchExpiry({
    medicineId: 10,
    name: 'Paracetamol 500mg',
    batches: [
      { batchId: 1, batchNumber: 'PCM-EXP', expiryDate: '2026-12-01', remainingQuantity: 25 },
      { batchId: 2, batchNumber: 'PCM-VALID', expiryDate: '2027-09-01', remainingQuantity: 50 },
    ],
  }, { now: today, warningDays: 30 })

  assert.equal(multi.batchCount, 2)
  assert.equal(multi.counts.expired, 1)
  assert.equal(multi.counts.valid, 1)
  assert.equal(multi.batchStatuses.find((b) => b.batchNumber === 'PCM-VALID').code, 'valid')

  // Dispensing & billing picks valid batch when at least one valid batch exists, blocks when only expired batches exist
  const validPick = resolveEligibleBatchForMedicine({
    name: 'Paracetamol 500mg',
    batches: [
      { batchId: 1, batchNumber: 'PCM-EXP', expiryDate: '2026-12-01', remainingQuantity: 25 },
      { batchId: 2, batchNumber: 'PCM-VALID', expiryDate: '2027-09-01', remainingQuantity: 50 },
    ],
  })
  assert.equal(validPick.eligible, true)
  assert.equal(validPick.batch.batchNumber, 'PCM-VALID')

  assert.throws(
    () => validateMedicineExpiry(
      [{ medicineId: 11, medicineName: 'Expired Med' }],
      [{ medicineId: 11, name: 'Expired Med', batchNumber: 'OLD-1', expiryDate: '2025-01-01' }]
    ),
    /is expired/i
  )

  // Stock transfer blocks expiring today and expired batches
  assert.equal(checkBatchEligibility({ batchNumber: 'TODAY-1', expiryDate: '2026-12-18' }, { allowExpiringToday: false, now: today }).eligible, false)
  assert.equal(checkBatchEligibility({ batchNumber: 'EXP-1', expiryDate: '2026-12-17' }, { allowExpiringToday: false, now: today }).eligible, false)
  assert.equal(checkBatchEligibility({ batchNumber: 'OK-1', expiryDate: '2027-03-01' }, { allowExpiringToday: false, now: today }).eligible, true)

  // UTC-vs-local off-by-one protection: date-only ISO string overrides stale UTC daysLeft
  assert.equal(classifyExpiry({ expiryDate: '2026-12-18', daysLeft: 1 }, { now: today, warningDays: 30 }).code, 'expiring-today')
  assert.equal(classifyExpiry({ expiryDate: '2026-12-18', daysLeft: 1 }, { now: today, warningDays: 30 }).daysLeft, 0)

  // Configured warning period (e.g., 15 days vs 30 days) determines Expiring Soon vs Safe/Valid
  assert.equal(classifyExpiry({ expiryDate: '2027-01-07' }, { now: today, warningDays: 15 }).code, 'valid')
  assert.equal(classifyExpiry({ expiryDate: '2027-01-07' }, { now: today, warningDays: 30 }).code, 'expiring-soon')

  // Notification types map cleanly
  assert.equal(normalizeExpiryNotificationType('NearExpiry', 10), 'MEDICINE_EXPIRING_SOON')
  assert.equal(normalizeExpiryNotificationType('NearExpiry', 0), 'MEDICINE_EXPIRING_TODAY')
  assert.equal(normalizeExpiryNotificationType('ExpiredStock', -1), 'MEDICINE_EXPIRED')
  assert.equal(recommendedExpiryAction({ daysRemaining: -5, isQuarantined: false, quantity: 10 }).includes('Quarantine'), true)
})

function launchBrowser(executablePath, userDataDir) {
  return spawn(
    executablePath,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }
  )
}

async function connectCdp(browser) {
  const endpoint = await new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => reject(new Error('DevTools endpoint timeout.')), 15000)
    browser.once('error', reject)
    browser.stderr.on('data', (chunk) => {
      output += chunk.toString()
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (match) {
        clearTimeout(timer)
        resolve(match[1])
      }
    })
  })

  const socket = new WebSocket(endpoint)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })

  let serial = 0
  const pending = new Map()
  const exceptions = []

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown') {
      exceptions.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || 'Runtime exception')
    }
    if (!message.id) return
    const req = pending.get(message.id)
    pending.delete(message.id)
    clearTimeout(req?.timer)
    if (message.error) req?.reject(new Error(message.error.message))
    else req?.resolve(message.result)
  })

  const call = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++serial
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`CDP timeout: ${method}`))
      }, 20000)
      pending.set(id, { resolve, reject, timer })
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })

  return { socket, call, exceptions }
}

async function createMockExpiryServer() {
  const formatLocalIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const addDaysIso = (days) => {
    const d = new Date()
    d.setDate(d.getDate() + days)
    return formatLocalIso(d)
  }
  const todayIso = addDaysIso(0)
  const diffDays = (expIso) => Math.round((new Date(`${expIso}T00:00:00`).getTime() - new Date(`${todayIso}T00:00:00`).getTime()) / 86400000)

  let markedRead = false
  const medicinesDb = [
    { id: 1, medicineId: 1, medicineCode: 'MED001', name: 'Paracetamol 500mg', genericName: 'Paracetamol', category: 'Analgesic', dosageForm: 'Tablet', sellingPrice: 15, branchId: 1, branchName: 'Madhapur' },
    { id: 2, medicineId: 2, medicineCode: 'MED002', name: 'Amoxicillin 250mg', genericName: 'Amoxicillin', category: 'Antibiotic', dosageForm: 'Capsule', sellingPrice: 30, branchId: 1, branchName: 'Madhapur' },
    { id: 3, medicineId: 3, medicineCode: 'MED003', name: 'Cetirizine 10mg', genericName: 'Cetirizine', category: 'Antihistamine', dosageForm: 'Tablet', sellingPrice: 10, branchId: 1, branchName: 'Madhapur' },
    { id: 4, medicineId: 4, medicineCode: 'MED004', name: 'ExpiredOnly Syrup', genericName: 'Chlorpheniramine', category: 'Syrup', dosageForm: 'Syrup', sellingPrice: 50, branchId: 1, branchName: 'Madhapur' },
  ]
  const batchesDb = [
    { batchId: 101, medicineId: 1, batchNumber: 'PCM001', manufactureDate: '2025-01-01', expiryDate: addDaysIso(-5), purchasePrice: 4, sellingPrice: 15, gst: 5, availablePieces: 25, isQuarantined: false },
    { batchId: 104, medicineId: 1, batchNumber: 'PCM009', manufactureDate: '2026-06-01', expiryDate: addDaysIso(240), purchasePrice: 4.5, sellingPrice: 15, gst: 5, availablePieces: 80, isQuarantined: false },
    { batchId: 102, medicineId: 2, batchNumber: 'AMX002', manufactureDate: '2025-06-01', expiryDate: todayIso, purchasePrice: 10, sellingPrice: 30, gst: 12, availablePieces: 12, isQuarantined: false },
    { batchId: 103, medicineId: 3, batchNumber: 'CET003', manufactureDate: '2026-01-01', expiryDate: addDaysIso(5), purchasePrice: 2, sellingPrice: 10, gst: 5, availablePieces: 40, isQuarantined: false },
  ]
  const batchUpdateCalls = []

  const readBody = (req) => new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}) } catch { resolve({}) }
    })
  })

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,ngrok-skip-browser-warning')

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    if (url.pathname.includes('permissions')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        success: true,
        data: {
          permissions: {
            Medicines: ['view', 'create', 'edit'],
            Stock: ['view', 'edit'],
            'Expiry Alerts': ['view'],
            Notifications: ['view', 'create'],
            'Purchase Orders': ['view'],
            'Stock Transfers': ['view'],
          },
        },
      }))
      return
    }
    if (url.pathname.includes('assignment-status')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, isPharmacyAssigned: true, pharmacyId: 10, branchId: 1, pharmacyName: 'Pirnav Pharmacy', branchName: 'Madhapur' }))
      return
    }
    if (url.pathname === '/api/pharmacy/settings') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, settings: { pharmacyName: 'Pirnav Pharmacy', branchLocation: 'Madhapur', expiryAlertHorizonDays: 30, taxGSTRate: 18 } }))
      return
    }
    if (url.pathname === '/api/admin/notification-settings') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, data: { expiryWarningDays: 30 } }))
      return
    }
    const batchPutMatch = url.pathname.match(/^\/api\/inventory\/batches\/(\d+)$/)
    if (batchPutMatch && req.method === 'PUT') {
      const bId = Number(batchPutMatch[1])
      const body = await readBody(req)
      const expIso = String(body.expiryDate || body.ExpiryDate || '').slice(0, 10)
      batchUpdateCalls.push({ batchId: bId, expiryDate: expIso })
      if (!expIso || expIso <= todayIso) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: false, message: 'Expiry date must be a future date.' }))
        return
      }
      const target = batchesDb.find((b) => b.batchId === bId)
      if (!target) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: false, message: 'Medicine batch was not found.' }))
        return
      }
      target.expiryDate = expIso
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, message: 'Medicine batch updated successfully.', batch: target }))
      return
    }
    const medPutMatch = url.pathname.match(/^\/api\/medicine\/(\d+)$/)
    if (medPutMatch && req.method === 'PUT') {
      const mId = Number(medPutMatch[1])
      const body = await readBody(req)
      const target = medicinesDb.find((m) => m.id === mId)
      if (target && body.name) target.name = body.name
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, message: 'Medicine updated successfully.' }))
      return
    }
    if (url.pathname === '/api/inventory/expired') {
      const expired = batchesDb
        .filter((b) => b.availablePieces > 0 && b.expiryDate <= todayIso)
        .map((b) => {
          const m = medicinesDb.find((med) => med.id === b.medicineId)
          return { id: b.batchId, medicineId: b.medicineId, medicineCode: m?.medicineCode, medicineName: m?.name, batchNumber: b.batchNumber, expiryDate: b.expiryDate, remainingQuantity: b.availablePieces, daysLeft: diffDays(b.expiryDate), branchName: 'Madhapur', pharmacyName: 'Pirnav Pharmacy' }
        })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(expired))
      return
    }
    if (url.pathname === '/api/inventory/near-expiry-details' || url.pathname === '/api/inventory/near-expiry') {
      const days = Math.max(1, Number(url.searchParams.get('days') || 30))
      const cutoff = addDaysIso(days)
      const near = batchesDb
        .filter((b) => b.availablePieces > 0 && b.expiryDate >= todayIso && b.expiryDate <= cutoff)
        .map((b) => {
          const m = medicinesDb.find((med) => med.id === b.medicineId)
          return { id: b.batchId, medicineId: b.medicineId, medicineCode: m?.medicineCode, medicineName: m?.name, batchNumber: b.batchNumber, expiryDate: b.expiryDate, remainingQuantity: b.availablePieces, daysLeft: diffDays(b.expiryDate), branchName: 'Madhapur', pharmacyName: 'Pirnav Pharmacy' }
        })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(near))
      return
    }
    if (url.pathname === '/api/inventory/stock-details') {
      const data = medicinesDb
        .filter((m) => batchesDb.some((b) => b.medicineId === m.id))
        .map((m) => ({
          medicineId: m.id,
          medicineCode: m.medicineCode,
          medicineName: m.name,
          batches: batchesDb
            .filter((b) => b.medicineId === m.id)
            .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate)),
        }))
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        success: true,
        summary: {
          nearExpiryBatches: batchesDb.filter((b) => b.availablePieces > 0 && b.expiryDate >= todayIso && b.expiryDate <= addDaysIso(30)).length,
          expiredBatches: batchesDb.filter((b) => b.availablePieces > 0 && b.expiryDate < todayIso).length,
        },
        pagination: { pageNumber: 1, pageSize: 100, totalRecords: data.length, totalPages: 1 },
        data,
      }))
      return
    }
    if (url.pathname.includes('/branches')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        success: true,
        data: [{ id: 1, branchId: 1, pharmacyId: 10, name: 'Madhapur', branchName: 'Madhapur', isMainBranch: true, isActive: true }],
      }))
      return
    }
    if (url.pathname === '/api/medicine' || url.pathname === '/api/medicine/search' || url.pathname === '/api/inventory/medicines' || url.pathname.includes('pharmacy/medicines') || url.pathname.includes('dispensing/medicines')) {
      const data = medicinesDb.map((m) => {
        const medBatches = batchesDb.filter((b) => b.medicineId === m.id).sort((a, b) => a.expiryDate.localeCompare(b.expiryDate))
        const primary = medBatches[0]
        const totalQty = medBatches.reduce((sum, b) => sum + b.availablePieces, 0) || (m.id === 4 ? 8 : 0)
        return {
          ...m,
          batchNumber: primary?.batchNumber || 'EXP999',
          expiryDate: primary?.expiryDate || addDaysIso(-10),
          quantity: totalQty,
        }
      })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, data }))
      return
    }
    if (url.pathname === '/api/admin/notifications') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        items: [
          {
            id: 901,
            title: 'Critical: Paracetamol 500mg',
            message: `Critical: Paracetamol 500mg, batch PCM001, expired on ${addDaysIso(-5)}. Madhapur branch has 25 units remaining.`,
            notificationType: 'MEDICINE_EXPIRED',
            severity: 'Critical',
            medicineName: 'Paracetamol 500mg',
            batchNumber: 'PCM001',
            branchName: 'Madhapur',
            pharmacyName: 'Pirnav Pharmacy',
            availableQuantity: 25,
            expiryDate: addDaysIso(-5),
            daysToExpiry: -5,
            isRead: markedRead,
            createdAt: new Date().toISOString(),
          },
        ],
        unreadCount: markedRead ? 0 : 1,
      }))
      return
    }
    if (url.pathname === '/api/admin/notifications/901/read' && req.method === 'PATCH') {
      markedRead = true
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true }))
      return
    }
    if (url.pathname === '/api/pharmacy-admin/notifications') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, notifications: [], total: 0, unreadCount: 0 }))
      return
    }
    if (url.pathname === '/api/notifications/unread-count') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, unreadCount: markedRead ? 0 : 1 }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ success: true, data: [] }))
  })

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  const port = httpServer.address().port
  return { port, addDaysIso, batchUpdateCalls, close: () => new Promise((resolve) => httpServer.close(resolve)) }
}

for (const browserInfo of browsers) {
  test(`${browserInfo.name}: Admin Medicines expiry badges, Expiry Alerts cards/table/filters, Notifications View Details, and Dispensing expiry guard`, { skip: !existsSync(browserInfo.path), timeout: 90000 }, async () => {
    const apiServer = await createMockExpiryServer()
    const vite = await createServer({
      server: {
        host: '127.0.0.1',
        port: 0,
        hmr: false,
        open: false,
        proxy: { '/api': { target: `http://127.0.0.1:${apiServer.port}`, changeOrigin: true } },
      },
    })
    const userDataDir = mkdtempSync(path.join(tmpdir(), 'pms-expiry-e2e-'))
    let browser
    let socket
    try {
      await vite.listen()
      const baseUrl = `http://127.0.0.1:${vite.httpServer.address().port}`
      browser = launchBrowser(browserInfo.path, userDataDir)
      const cdp = await connectCdp(browser)
      socket = cdp.socket
      const { call, exceptions } = cdp
      const { targetId } = await call('Target.createTarget', { url: 'about:blank' })
      const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true })
      const cmd = (method, params) => call(method, params, sessionId)
      await cmd('Page.enable')
      await cmd('Runtime.enable')
      await cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

      const seedAdmin = () => {
        const pl = btoa(JSON.stringify({ sub: '2', exp: Math.floor(Date.now() / 1000) + 3600 }))
        const jwt = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${pl}.sig`
        sessionStorage.setItem('pharmacyAdminToken', jwt)
        sessionStorage.setItem('pharmacyAdminUser', JSON.stringify({ id: 2, name: 'Admin User', email: 'admin@pirnav.test', role: 'pharmacy-admin', pharmacyId: 10, branchId: 1 }))
        sessionStorage.setItem('pharmacyAdminAssignment', JSON.stringify({ isPharmacyAssigned: true, pharmacyId: 10, branchId: 1, pharmacyName: 'Pirnav Pharmacy', branchName: 'Madhapur' }))
        sessionStorage.setItem('workingPharmacyId', '10')
      }
      await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(${seedAdmin.toString()})()` })

      const evaluate = async (expression) => {
        const r = await cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
        return r.result.value
      }
      const waitFor = async (expression) => {
        const end = Date.now() + 15000
        while (Date.now() < end) {
          try { if (await evaluate(`Boolean(${expression})`)) return } catch {}
          await new Promise((r) => setTimeout(r, 100))
        }
        throw new Error(`Timed out waiting for: ${expression}`)
      }

      // 1. Medicine Management: Summary cards & batch expiry badges
      await cmd('Page.navigate', { url: `${baseUrl}/admin/medicines` })
      await waitFor("document.querySelector('.med-expiry-badge')")
      const medSummary = await evaluate("document.querySelector('.med-summary-grid')?.textContent || ''")
      assert.equal(medSummary.includes('Expired Medicines'), true)
      assert.equal(medSummary.includes('Expiring Soon'), true)
      const tableText = await evaluate("document.querySelector('.branch-table')?.textContent || ''")
      assert.equal(tableText.includes('Expired'), true)
      assert.equal(tableText.includes('Expiring Today'), true)
      assert.equal(tableText.includes('1 Expired · 1 Valid'), true, 'Batch-level indicator preserves valid batch alongside expired batch')

      // 2. Expiry Alerts page: 5 summary cards, 12+ columns, critical alert styling, filters
      await cmd('Page.navigate', { url: `${baseUrl}/admin/expiry-alerts` })
      await waitFor("document.querySelectorAll('.expiry-summary-card').length === 5")
      await waitFor("document.querySelectorAll('.expiry-row-critical').length >= 1")
      const expText = await evaluate("document.body.textContent || ''")
      assert.equal(expText.includes('Total Expiry Alerts'), true)
      assert.equal(expText.includes('Expiring Within 7 Days'), true)
      assert.equal(expText.includes('Paracetamol 500mg') && expText.includes('PCM001'), true)
      assert.equal(expText.includes('100.00'), true, 'Affected purchase value ₹100.00 = 25 * ₹4')

      // 3. Notifications -> read + View Details navigates to filtered Expiry Alerts
      await cmd('Page.navigate', { url: `${baseUrl}/admin/notifications` })
      await waitFor("document.body.textContent.includes('MEDICINE_EXPIRED')")
      await evaluate("[...document.querySelectorAll('.notification-center-row-actions button')].find(b => b.textContent.trim() === 'Mark as Read').click()")
      await evaluate("[...document.querySelectorAll('.notification-center-row-actions button')].find(b => b.textContent.trim() === 'View Details').click()")
      await waitFor("location.pathname === '/admin/expiry-alerts' && location.search.includes('PCM001') && document.querySelector('#exp-filter-batch')")
      assert.equal(await evaluate("document.querySelector('#exp-filter-batch')?.value"), 'PCM001')

      // 4. Pharmacist Dispensing: Expired batch cannot be selected/dispensed
      await evaluate(`(() => {
        const pl = btoa(JSON.stringify({ sub: '3', exp: Math.floor(Date.now() / 1000) + 3600 }));
        const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' + pl + '.sig';
        sessionStorage.setItem('pharmacistToken', jwt);
        sessionStorage.setItem('pharmacistUser', JSON.stringify({ id: 3, name: 'Pharm', role: 'Pharmacist', pharmacyId: 10, branchId: 1 }));
        sessionStorage.setItem('pharmacistAssignment', JSON.stringify({ isPharmacyAssigned: true, pharmacyId: 10, branchId: 1, branchName: 'Madhapur' }));
      })()`)
      await cmd('Page.navigate', { url: `${baseUrl}/pharmacist/dispensing?step=medicines` })
      await waitFor("document.querySelector('.rx-medicines tbody tr input')")
      await evaluate("(() => { const input = document.querySelector('.rx-medicines tbody tr input'); input.focus(); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(input, 'ExpiredOnly'); input.dispatchEvent(new Event('input', { bubbles: true })); })()")
      await waitFor("document.querySelector('.rx-autocomplete-dropdown .rx-autocomplete-item')")
      await evaluate("document.querySelector('.rx-autocomplete-dropdown .rx-autocomplete-item').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))")
      await waitFor("[...document.querySelectorAll('.rx-error')].some((el) => el.textContent.toLowerCase().includes('expired'))")

      // 5. Updating expiry date in Medicines synchronizes live to Expiry Alerts (Expired -> Safe, Safe -> Expiring Soon, backend rejection preserved)
      const safeDateIso = apiServer.addDaysIso(120)
      const soonDateIso = apiServer.addDaysIso(10)
      const pastDateIso = apiServer.addDaysIso(-2)

      await cmd('Page.navigate', { url: `${baseUrl}/admin/medicines` })
      await waitFor("document.querySelector('.row-action-button.edit[aria-label=\"Edit Paracetamol 500mg\"]')")
      await evaluate("document.querySelector('.row-action-button.edit[aria-label=\"Edit Paracetamol 500mg\"]').click()")
      await waitFor("document.querySelector('#med-expiryDate')")
      await evaluate(`(() => {
        const expInput = document.querySelector('#med-expiryDate');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(expInput, '${safeDateIso}');
        expInput.dispatchEvent(new Event('input', { bubbles: true }));
        expInput.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await new Promise((r) => setTimeout(r, 80))
      await evaluate("document.querySelector('#med-expiryDate').closest('form').requestSubmit()")
      await waitFor(`!document.querySelector('#med-expiryDate') && document.querySelector('.branch-table')?.textContent?.includes('${safeDateIso}')`)
      assert.equal(apiServer.batchUpdateCalls.some((c) => c.batchId === 101 && c.expiryDate === safeDateIso), true)

      // Expired PCM001 must disappear from Expiry Alerts after moving to a safe future date
      await cmd('Page.navigate', { url: `${baseUrl}/admin/expiry-alerts` })
      await waitFor("document.querySelectorAll('.expiry-summary-card').length === 5 && !document.body.textContent.includes('PCM001')")
      await evaluate('window.__reloadMarker = true')
      await cmd('Page.reload')
      await waitFor("!window.__reloadMarker && document.querySelectorAll('.expiry-summary-card').length === 5 && document.body.textContent.includes('AMX002')")
      assert.equal(await evaluate("document.body.textContent.includes('PCM001')"), false, 'Moving batch to safe date removes it from Expiry Alerts across reload')

      // Now update PCM001 from safe future date to within warning period (10 days -> Expiring Soon)
      await cmd('Page.navigate', { url: `${baseUrl}/admin/medicines` })
      await waitFor("document.querySelector('.row-action-button.edit[aria-label=\"Edit Paracetamol 500mg\"]')")
      await evaluate("document.querySelector('.row-action-button.edit[aria-label=\"Edit Paracetamol 500mg\"]').click()")
      await waitFor("document.querySelector('#med-expiryDate')")
      await evaluate(`(() => {
        const expInput = document.querySelector('#med-expiryDate');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(expInput, '${soonDateIso}');
        expInput.dispatchEvent(new Event('input', { bubbles: true }));
        expInput.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await new Promise((r) => setTimeout(r, 80))
      await evaluate("document.querySelector('#med-expiryDate').closest('form').requestSubmit()")
      await waitFor(`!document.querySelector('#med-expiryDate') && document.querySelector('.branch-table')?.textContent?.includes('${soonDateIso}')`)

      await cmd('Page.navigate', { url: `${baseUrl}/admin/expiry-alerts` })
      await waitFor("document.body.textContent.includes('PCM001') && document.body.textContent.includes('Expiring Soon')")

      // Backend validation failure on past expiry date must NOT fake success or poison localStorage
      await cmd('Page.navigate', { url: `${baseUrl}/admin/medicines` })
      await waitFor("document.querySelector('.row-action-button.edit[aria-label=\"Edit Paracetamol 500mg\"]')")
      await evaluate("document.querySelector('.row-action-button.edit[aria-label=\"Edit Paracetamol 500mg\"]').click()")
      await waitFor("document.querySelector('#med-expiryDate')")
      await evaluate(`(() => {
        const expInput = document.querySelector('#med-expiryDate');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(expInput, '${pastDateIso}');
        expInput.dispatchEvent(new Event('input', { bubbles: true }));
        expInput.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await new Promise((r) => setTimeout(r, 80))
      await evaluate("document.querySelector('#med-expiryDate').closest('form').requestSubmit()")
      await waitFor("document.body.textContent.includes('Expiry date must be a future date')")
      await evaluate("document.querySelector('.med-modal-close-btn')?.click()")
      assert.equal(await evaluate(`document.querySelector('.branch-table')?.textContent?.includes('${pastDateIso}')`), false, 'Rejected expiry date must not mask live DB date')

      assert.deepEqual(exceptions, [])
    } finally {
      try { socket?.close() } catch {}
      try { browser?.kill() } catch {}
      try { vite.httpServer?.closeAllConnections?.() } catch {}
      await vite.close()
      await apiServer.close()
      try { rmSync(userDataDir, { recursive: true, force: true }) } catch {}
    }
  })
}

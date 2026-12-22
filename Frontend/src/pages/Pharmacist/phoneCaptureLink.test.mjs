import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import QRCode from 'qrcode'
import { createServer } from 'vite'

const browsers = [
  { name: 'Google Chrome', path: process.env.PMS_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe' },
  { name: 'Microsoft Edge', path: process.env.PMS_TEST_EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' },
]

test('qrcode dependency generates valid PNG data URL', async () => {
  const url = await QRCode.toDataURL('https://pms.example/mobile/prescription-capture?draftId=101', { width: 220, margin: 2 })
  assert.equal(url.startsWith('data:image/png;base64,'), true)
  assert.equal(url.length > 200, true)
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
  const consoleErrors = []

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown') {
      exceptions.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || 'Runtime exception')
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
      const text = (message.params.args || []).map((a) => a.value || a.description || '').join(' ')
      consoleErrors.push(text)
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

  return { socket, call, exceptions, consoleErrors }
}

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

async function createMockApiServer() {
  let evidenceRequested = 0
  let blobDownloaded = 0

  const httpServer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,ngrok-skip-browser-warning')

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    if (url.pathname === '/api/pharmacy-auth/assignment-status') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, isPharmacyAssigned: true, pharmacyId: 10, branchId: 1, pharmacyName: 'Care Pharmacy' }))
      return
    }
    if (url.pathname === '/api/pharmacy/dispensing/drafts/505' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        success: true,
        data: {
          draftId: 505,
          patientId: 10,
          patientName: 'Sita Rao',
          patientPhone: '9876543210',
          medicines: [
            { medicineId: 11, medicineName: 'Amoxicillin 500mg', strength: '500mg', morning: 1, afternoon: 0, evening: 1, days: 5, quantity: 10, unitPrice: 100, gstApplicable: true, gstRate: 12 },
          ],
        },
      }))
      return
    }
    if (url.pathname === '/api/pharmacy/evidence' && req.method === 'GET') {
      evidenceRequested += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        success: true,
        data: {
          items: [{ id: 505, fileName: 'phone-rx-photo.png', contentType: 'image/png' }],
        },
      }))
      return
    }
    if (url.pathname === '/api/pharmacy/evidence/505' && req.method === 'GET') {
      blobDownloaded += 1
      res.writeHead(200, { 'Content-Type': 'image/png' })
      res.end(PNG_1X1)
      return
    }
    if (url.pathname.includes('patients')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: { items: [{ id: 10, patientName: 'Sita Rao', phone: '9876543210' }] } }))
      return
    }
    if (url.pathname === '/api/payments/bills/808/status' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        success: true,
        data: {
          billId: 808,
          grandTotal: 1045,
          paidAmount: 1045,
          balanceDue: 0,
          status: 'Paid',
          currency: 'INR',
        },
      }))
      return
    }
    if (url.pathname === '/api/pharmacy/bills/808' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        success: true,
        invoice: {
          billId: 808,
          invoiceNumber: 'INV-808',
          seller: { name: 'Pirnav Pharmacy', branchName: 'Main' },
          patient: { id: 10, name: 'Sita Rao' },
          subTotal: 1000,
          discount: 50,
          cgstAmount: 47.5,
          sgstAmount: 47.5,
          igstAmount: 0,
          gstAmount: 95,
          grandTotal: 1045,
          paidAmount: 1045,
          balanceDue: 0,
          items: [
            { id: 1, medicineName: 'Med 5%', quantity: 2, rate: 250, discount: 0, total: 525 },
            { id: 2, medicineName: 'Med 18%', quantity: 1, rate: 500, discount: 0, total: 590 },
          ],
          payments: [{ paymentMode: 'Cash', transactionId: 'CASH-808', paidAmount: 1045 }],
        },
      }))
      return
    }
    if (url.pathname.includes('medicines') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        success: true,
        data: {
          items: [
            { medicineId: 77, name: 'Aceclofenac 100 mg V5', strength: '100 mg', sellingPrice: 89.52, stock: 25 },
          ],
        },
      }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ success: true, data: { items: [], unreadCount: 0 } }))
  })

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  const port = httpServer.address().port
  return {
    port,
    getCaptureMetrics: () => ({ evidenceRequested, blobDownloaded }),
    close: () => new Promise((resolve) => httpServer.close(resolve)),
  }
}

for (const browserInfo of browsers) {
  test(`${browserInfo.name}: Pharmacist Dashboard, Dispensing PhoneCaptureLink QR generation, mobile photo polling, and sibling pages load cleanly`, { skip: !existsSync(browserInfo.path), timeout: 90000 }, async () => {
    const apiServer = await createMockApiServer()
    const vite = await createServer({
      server: {
        host: '127.0.0.1',
        port: 0,
        hmr: false,
        open: false,
        proxy: {
          '/api': {
            target: `http://127.0.0.1:${apiServer.port}`,
            changeOrigin: true,
          },
        },
      },
    })

    const userDataDir = mkdtempSync(path.join(tmpdir(), 'pms-qrcode-e2e-'))
    let browser
    let socket

    try {
      await vite.listen()
      const vitePort = vite.httpServer.address().port
      const baseUrl = `http://127.0.0.1:${vitePort}`

      browser = launchBrowser(browserInfo.path, userDataDir)
      const cdp = await connectCdp(browser)
      socket = cdp.socket
      const { call, exceptions, consoleErrors } = cdp
      const { targetId } = await call('Target.createTarget', { url: 'about:blank' })
      const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true })
      const cmd = (method, params) => call(method, params, sessionId)
      await cmd('Page.enable')
      await cmd('Runtime.enable')
      await cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

      const seedPharmacist = () => {
        const payload = btoa(JSON.stringify({ sub: '3', exp: Math.floor(Date.now() / 1000) + 3600 }))
        const jwt = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${payload}.sig`
        sessionStorage.setItem('pharmacistToken', jwt)
        sessionStorage.setItem('pharmacistUser', JSON.stringify({ id: 3, name: 'Pharmacist', email: 'pharm@test.com', role: 'Pharmacist', pharmacyId: 10, branchId: 1 }))
        sessionStorage.setItem('pharmacistAssignment', JSON.stringify({ isPharmacyAssigned: true, pharmacyId: 10, branchId: 1, pharmacyName: 'Care Pharmacy' }))
        sessionStorage.setItem('workingPharmacyId', '10')
      }

      await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(${seedPharmacist.toString()})()` })

      const evaluate = async (expression) => {
        const r = await cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
        return r.result.value
      }
      const waitFor = async (expression) => {
        const end = Date.now() + 15000
        while (Date.now() < end) {
          try {
            if (await evaluate(`Boolean(${expression})`)) return
          } catch {}
          await new Promise((r) => setTimeout(r, 100))
        }
        throw new Error(`Timed out waiting for: ${expression}`)
      }

      // 1. Pharmacist Dashboard loads cleanly
      await cmd('Page.navigate', { url: `${baseUrl}/pharmacist/dashboard` })
      await waitFor("document.querySelector('.pharmacist-sidebar')")

      // 2. Navigate to Dispensing -> verify initial PhoneCaptureLink state
      await cmd('Page.navigate', { url: `${baseUrl}/pharmacist/dispensing` })
      await waitFor("document.querySelector('.rx-phone-capture')")

      // 3. With a saved draftId in URL -> PhoneCaptureLink generates live QR image & polls mobile capture photo
      await cmd('Page.navigate', { url: `${baseUrl}/pharmacist/dispensing?draftId=505` })
      await waitFor("document.querySelector('.rx-phone-capture img')?.src?.startsWith('data:image/png;base64,')")
      const qrInfo = await evaluate("(() => { const img = document.querySelector('.rx-phone-capture img'); const a = document.querySelector('.rx-phone-capture a'); return { complete: img.complete, w: img.naturalWidth, h: img.naturalHeight, href: a?.getAttribute('href') }; })()")
      assert.equal(qrInfo.complete, true)
      assert.equal(qrInfo.w > 0 && qrInfo.h > 0, true)
      assert.equal(qrInfo.href.includes('/mobile/prescription-capture?draftId=505'), true)

      await waitFor("document.querySelector('.rx-attached')?.textContent.includes('phone-rx-photo.png')")
      const captureMetrics = apiServer.getCaptureMetrics()
      assert.equal(captureMetrics.evidenceRequested >= 1, true)
      assert.equal(captureMetrics.blobDownloaded >= 1, true)

      // 4. Verify Medicines step GST checkbox dimensions (18x18), alignment, no column overlap, and GST toggle calculation
      await cmd('Page.navigate', { url: `${baseUrl}/pharmacist/dispensing?step=medicines&draftId=505` })
      await waitFor("document.querySelector('.rx-gst-toggle input[type=checkbox]')")
      const gstBox = await evaluate(`(() => {
        const td = document.querySelector('.rx-line-amount');
        const actionsTd = td.nextElementSibling;
        const rateInput = td.querySelector('.rx-gst-rate-input');
        const label = td.querySelector('.rx-gst-toggle');
        const cb = label.querySelector('input[type="checkbox"]');
        const lr = label.getBoundingClientRect();
        const cr = cb.getBoundingClientRect();
        const rr = rateInput.getBoundingClientRect();
        const tr = td.getBoundingClientRect();
        const ar = actionsTd.getBoundingClientRect();
        return {
          checked: cb.checked,
          w: Math.round(cr.width),
          h: Math.round(cr.height),
          centerDiff: Math.abs((cr.top + cr.height / 2) - (lr.top + lr.height / 2)),
          rateInsideCell: rr.right <= tr.right + 1 && rr.right <= ar.left + 1,
          labelInsideCell: lr.left >= tr.left - 1,
          totalsText: document.querySelector('.rx-totals')?.textContent || '',
        };
      })()`)
      assert.equal(gstBox.checked, true)
      assert.equal(gstBox.w, 18)
      assert.equal(gstBox.h, 18)
      assert.equal(gstBox.centerDiff <= 3, true)
      assert.equal(gstBox.rateInsideCell, true, 'GST rate input must fit cleanly inside Amount column without overlapping Actions')
      assert.equal(gstBox.labelInsideCell, true)
      assert.equal(gstBox.totalsText.includes('GST') && gstBox.totalsText.includes('120'), true)

      await evaluate("document.querySelector('.rx-gst-toggle input[type=checkbox]').click()")
      await waitFor("!document.querySelector('.rx-gst-toggle input[type=checkbox]').checked")
      assert.equal(await evaluate("document.querySelector('.rx-totals')?.textContent.includes('₹1,000.00')"), true)
      await evaluate("document.querySelector('.rx-gst-toggle input[type=checkbox]').click()")
      await waitFor("document.querySelector('.rx-gst-toggle input[type=checkbox]').checked")

      // 4b. Selecting a catalog medicine without per-medicine GST automatically applies pharmacy GST (18%),
      // consolidates multi-rate GST (12% + 18%) once in summary, and does not show per-medicine GST amounts on rows.
      await evaluate("Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Add Medicine')).click()")
      await waitFor("document.querySelectorAll('.rx-medicines tbody tr').length === 2")
      await evaluate("(() => { const input = document.querySelectorAll('.rx-medicines tbody tr')[1].querySelector('input'); input.focus(); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(input, 'Aceclofenac'); input.dispatchEvent(new Event('input', { bubbles: true })); })()")
      await waitFor("document.querySelector('.rx-autocomplete-dropdown .rx-autocomplete-item')")
      await evaluate("document.querySelector('.rx-autocomplete-dropdown .rx-autocomplete-item').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))")
      await waitFor("document.querySelectorAll('.rx-medicines tbody tr')[1].querySelector('.rx-gst-rate-input')?.value === '18'")
      await evaluate("(() => { const qInput = document.querySelectorAll('.rx-medicines tbody tr')[1].querySelector('input[aria-label^=\"morning\"]'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(qInput, '1'); qInput.dispatchEvent(new Event('input', { bubbles: true })); })()")
      await waitFor("document.querySelector('.rx-totals')?.textContent.includes('136.11')")
      const autoGstRow = await evaluate(`(() => {
        const row = document.querySelectorAll('.rx-medicines tbody tr')[1];
        return {
          checked: row.querySelector('.rx-gst-toggle input[type="checkbox"]').checked,
          rate: row.querySelector('.rx-gst-rate-input').value,
          hasPerRowGstAmount: Boolean(document.querySelector('.rx-gst-amount')),
          lineTotal: row.querySelector('.rx-line-total').textContent,
          totalsText: document.querySelector('.rx-totals')?.textContent || '',
        };
      })()`)
      assert.equal(autoGstRow.checked, true)
      assert.equal(autoGstRow.rate, '18')
      assert.equal(autoGstRow.hasPerRowGstAmount, false)
      assert.equal(autoGstRow.lineTotal.includes('89.52'), true)
      assert.equal(autoGstRow.totalsText.includes('Medicine Subtotal'), true)
      assert.equal(autoGstRow.totalsText.includes('Taxable Amount'), true)
      assert.equal(autoGstRow.totalsText.includes('GST (Consolidated)'), true)
      assert.equal(autoGstRow.totalsText.includes('136.11'), true)
      assert.equal(autoGstRow.totalsText.includes('1,225.63'), true)

      // 4c. Bills & Payments + Paid MedicineBillReceipt displays consolidated GST once without per-medicine GST columns
      await cmd('Page.navigate', { url: `${baseUrl}/pharmacist/bills?billId=808` })
      await waitFor("document.querySelector('.medicine-receipt-summary')")
      const receiptData = await evaluate(`(() => {
        const summary = document.querySelector('.medicine-receipt-summary')?.textContent || '';
        const headers = Array.from(document.querySelectorAll('.medicine-receipt th')).map(th => th.textContent.trim());
        const breakdown = document.querySelector('.pm-bill-breakdown')?.textContent || '';
        return { summary, headers, breakdown };
      })()`)
      assert.equal(receiptData.headers.some((h) => h.includes('GST')), false)
      assert.equal(receiptData.summary.includes('Medicine Subtotal'), true)
      assert.equal(receiptData.summary.includes('Taxable Amount'), true)
      assert.equal(receiptData.summary.includes('GST (Consolidated)'), true)
      assert.equal((receiptData.summary.match(/GST \(Consolidated\)/g) || []).length, 1)
      assert.equal(receiptData.summary.includes('95.00'), true)
      assert.equal(receiptData.breakdown.includes('950.00'), true)

      await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
      assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2"), true)
      await cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

      // 5. Verify sibling Pharmacist pages load cleanly
      for (const route of ['/pharmacist/medicines', '/pharmacist/bills', '/pharmacist/returns']) {
        await cmd('Page.navigate', { url: `${baseUrl}${route}` })
        await waitFor("document.querySelector('.pharmacist-sidebar')")
      }

      assert.deepEqual(exceptions, [])
      assert.deepEqual(consoleErrors, [])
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

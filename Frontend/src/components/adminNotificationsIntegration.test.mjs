import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'

const chrome = process.env.PMS_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

test('browser: Admin notification settings persistence, Admin notifications filters/severity/actions, and Header bell sync', { skip: !existsSync(chrome), timeout: 120000 }, async () => {
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'pms-admin-notif-'))
  const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false, open: false } })
  let browser
  let socket
  try {
    await server.listen()
    const port = server.httpServer.address().port
    browser = spawn(
      chrome,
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
    const endpoint = await new Promise((resolve, reject) => {
      let output = ''
      const timer = setTimeout(() => reject(new Error('Chrome DevTools timeout')), 15000)
      browser.once('error', reject)
      browser.stderr.on('data', (chunk) => {
        output += chunk.toString()
        const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/)
        if (match) { clearTimeout(timer); resolve(match[1]) }
      })
    })
    socket = new WebSocket(endpoint)
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', reject, { once: true })
    })
    let serial = 0
    const pending = new Map()
    const exceptions = []
    socket.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data)
      if (msg.method === 'Runtime.exceptionThrown') exceptions.push(msg.params?.exceptionDetails?.text || 'Uncaught exception')
      if (!msg.id) return
      const req = pending.get(msg.id)
      pending.delete(msg.id)
      clearTimeout(req?.timer)
      if (msg.error) req?.reject(new Error(msg.error.message))
      else req?.resolve(msg.result)
    })
    const call = (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = ++serial
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timeout: ${method}`)) }, 20000)
        pending.set(id, { resolve, reject, t: timer })
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
      })
    const { targetId } = await call('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true })
    const cmd = (method, params) => call(method, params, sessionId)
    await cmd('Page.enable')
    await cmd('Runtime.enable')
    await cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

    function fixture() {
      sessionStorage.setItem('pharmacyAdminToken', 'admin-test-jwt')
      sessionStorage.setItem('pharmacyAdminUser', JSON.stringify({ id: 2, name: 'Admin User', email: 'lead.admin@medplus.test', role: 'pharmacy-admin', pharmacyId: 10, branchId: 1, isPharmacyAssigned: true }))
      sessionStorage.setItem('pharmacyAdminAssignment', JSON.stringify({ isPharmacyAssigned: true, pharmacyId: 10, branchId: 1, pharmacyName: 'MedPlus Main', branchName: 'Main Branch' }))
      sessionStorage.setItem('workingPharmacyId', '10')
      localStorage.setItem('pms_language', 'en')

      // Persist mock backend DB state across page reloads in sessionStorage
      if (!sessionStorage.getItem('__mockAdminSettings')) {
        sessionStorage.setItem('__mockAdminSettings', JSON.stringify({
          pharmacyName: 'MedPlus Main',
          branchLocation: 'Main Branch',
          phoneNumber: '9876543210',
          emailAddress: 'branch@medplus.test',
          currency: 'INR',
          taxGSTRate: 18,
          invoicePrefix: 'PHAR-',
          paymentTerms: 'Due on Receipt',
          businessHours: '9:00 AM - 10:00 PM',
          lowStockThreshold: 12,
          expiryAlertHorizonDays: 30,
          stockManagementEnabled: true,
          batchExpiryTrackingEnabled: true,
          maximumAllowedDiscount: 10,
          salesInvoiceDetails: 'Show Tax Details',
          returnWindowDays: 7,
          automaticReorderingEnabled: false,
          lowStockNotificationsEnabled: true,
          expiryWarningAlertsEnabled: true,
          orderTransferWarningsEnabled: true,
          isActive: true,
        }))
      }
      if (!sessionStorage.getItem('__mockAdminInbox')) {
        sessionStorage.setItem('__mockAdminInbox', JSON.stringify([
          { id: 101, title: 'Platform Notice', message: 'Scheduled maintenance tonight.', isRead: false, createdAt: '2026-12-15T06:00:00Z', senderName: 'Super Admin' },
          { id: 102, title: 'Audit Ready', message: 'Monthly stock report archived.', isRead: true, createdAt: '2026-12-14T10:00:00Z', senderName: 'Super Admin' },
        ]))
      }

      window.__apiLog = []
      const origFetch = window.fetch.bind(window)
      window.fetch = async (url, options = {}) => {
        const u = new URL(typeof url === 'string' ? url : url.url, location.origin)
        if (!u.pathname.startsWith('/api/')) return origFetch(url, options)
        const method = (options.method || 'GET').toUpperCase()
        window.__apiLog.push({ method, path: u.pathname + u.search })

        if (u.pathname === '/api/pharmacy-admin-auth/permissions') {
          return new Response(JSON.stringify({ success: true, data: { permissions: { Settings: ['view', 'edit'], Notifications: ['view', 'create'], Stock: ['view', 'edit'], 'Expiry Alerts': ['view'], 'Purchase Orders': ['view'], 'Stock Transfers': ['view'] } } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (u.pathname === '/api/pharmacy-admin-auth/assignment-status') {
          return new Response(JSON.stringify({ success: true, isPharmacyAssigned: true, pharmacyId: 10, branchId: 1, pharmacyName: 'MedPlus Main', data: { isPharmacyAssigned: true, pharmacyId: 10, branchId: 1, pharmacyName: 'MedPlus Main' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (u.pathname === '/api/admin/notification-settings') {
          const storageKey = '__mockAdminNotifSettings'
          if (method === 'GET') {
            const raw = sessionStorage.getItem(storageKey)
            const s = raw ? JSON.parse(raw) : {
              adminEmail: 'lead.admin@medplus.test',
              lowStockInApp: true,
              lowStockEmail: true,
              outOfStockInApp: true,
              outOfStockEmail: true,
              nearExpiryInApp: true,
              nearExpiryEmail: true,
              expiredStockInApp: true,
              expiredStockEmail: true,
              purchaseOrderInApp: true,
              purchaseOrderEmail: false,
              stockTransferInApp: true,
              stockTransferEmail: false,
              expiryWarningDays: 30,
            }
            return new Response(JSON.stringify({ success: true, data: s }), { status: 200, headers: { 'Content-Type': 'application/json' } })
          }
          if (method === 'PUT') {
            if (window.__failSettingsSaveOnce) {
              window.__failSettingsSaveOnce = false
              return new Response(JSON.stringify({ success: false, message: 'Backend validation failed for settings.' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
            }
            const body = JSON.parse(options.body || '{}')
            sessionStorage.setItem(storageKey, JSON.stringify({ adminEmail: 'lead.admin@medplus.test', ...body }))
            return new Response(JSON.stringify({ success: true, message: 'Notification settings saved to the backend successfully.' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
          }
        }
        if (u.pathname === '/api/pharmacy/settings') {
          if (method === 'GET') {
            const s = JSON.parse(sessionStorage.getItem('__mockAdminSettings'))
            return new Response(JSON.stringify({ success: true, settings: s }), { status: 200, headers: { 'Content-Type': 'application/json' } })
          }
          if (method === 'PUT') {
            if (window.__failSettingsSaveOnce) {
              window.__failSettingsSaveOnce = false
              return new Response(JSON.stringify({ success: false, message: 'Backend validation failed for settings.' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
            }
            const body = JSON.parse(options.body || '{}')
            sessionStorage.setItem('__mockAdminSettings', JSON.stringify(body))
            return new Response(JSON.stringify({ success: true, message: 'Pharmacy settings saved successfully.' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
          }
        }
        if (u.pathname === '/api/notifications/unread-count') {
          const inbox = JSON.parse(sessionStorage.getItem('__mockAdminInbox'))
          const unreadCount = inbox.filter((n) => !n.isRead).length
          return new Response(JSON.stringify({ success: true, unreadCount }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (u.pathname === '/api/pharmacy-admin/notifications') {
          const inbox = JSON.parse(sessionStorage.getItem('__mockAdminInbox'))
          const st = u.searchParams.get('status')
          const list = st === 'unread' ? inbox.filter((n) => !n.isRead) : st === 'read' ? inbox.filter((n) => n.isRead) : inbox
          return new Response(JSON.stringify({ success: true, notifications: list, total: list.length, unreadCount: inbox.filter((n) => !n.isRead).length }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        const readMatch = u.pathname.match(/^\/api\/pharmacy-admin\/notifications\/(\d+)\/read$/)
        if (readMatch && method === 'PATCH') {
          const id = Number(readMatch[1])
          const inbox = JSON.parse(sessionStorage.getItem('__mockAdminInbox')).map((n) => (n.id === id ? { ...n, isRead: true } : n))
          sessionStorage.setItem('__mockAdminInbox', JSON.stringify(inbox))
          return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (u.pathname === '/api/inventory/low-stock') {
          return new Response(JSON.stringify([{ medicineId: 11, medicineCode: 'MED011', medicineName: 'Amoxicillin 500', availableStock: 4, reorderLevel: 12, minimumStock: 10 }]), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (u.pathname === '/api/inventory/out-of-stock') {
          return new Response(JSON.stringify([{ medicineId: 12, medicineCode: 'MED012', medicineName: 'Insulin Glargine', availableStock: 0, reorderLevel: 5, minimumStock: 5 }]), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (u.pathname === '/api/inventory/near-expiry') {
          return new Response(JSON.stringify([{ batchId: 21, medicineId: 13, medicineCode: 'MED013', medicineName: 'Azithromycin 250', batchNumber: 'BAT-EXP-15', expiryDate: '2026-12-30', daysLeft: 15, quantity: 40 }]), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (u.pathname === '/api/inventory/expired') {
          return new Response(JSON.stringify([{ id: 22, medicineId: 14, medicineName: 'Ciprofloxacin Syrup', batchNumber: 'BAT-OLD-01', expiryDate: '2026-11-30', daysLeft: -15, remainingQuantity: 8 }]), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (u.pathname === '/api/pharmacy/alerts') {
          return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (u.pathname === '/api/purchase-orders') {
          return new Response(JSON.stringify({ data: [{ id: 301, orderNumber: 'PO-2026-88', supplierName: 'Apex Pharma', medicineName: 'Amoxicillin 500', orderQuantity: 100, orderStatus: 'Pending', expectedDate: '2026-12-01' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (u.pathname === '/api/inventory/transfers') {
          return new Response(JSON.stringify({ data: [{ id: 401, transferNumber: 'TRF-2026-09', medicineName: 'Paracetamol', fromLocation: 'Main Branch', toLocation: 'North Branch', transferQuantity: 25, status: 'Cancelled' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response(JSON.stringify({ success: true, data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
    }

    await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(${fixture.toString()})()` })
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

    // 1. Admin Settings -> Notifications Tab
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/admin/settings?tab=notifications` })
    await waitFor("document.querySelector('#notif-expiry-horizon')")
    assert.equal(await evaluate("document.querySelector('.admin-notif-meta-value')?.textContent?.trim()"), 'lead.admin@medplus.test')
    assert.equal(await evaluate("document.querySelectorAll('.admin-notif-matrix-row').length"), 6)

    // Test real error message on backend failure (must NOT pretend save succeeded!)
    await evaluate('window.__failSettingsSaveOnce = true')
    await evaluate("document.querySelector('.settings-save-bar button[type=submit]').click()")
    await waitFor("document.querySelector('.admin-notif-banner.is-error')?.textContent.includes('Backend validation failed')")

    // Update expiry period to 60 days and toggle Low Stock In-App off, save cleanly, reload, and verify persistence
    await evaluate(`(() => {
      const sel = document.querySelector('#notif-expiry-horizon');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, '60');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#toggle-low-stock-inapp').click();
      document.querySelector('.settings-save-bar button[type=submit]').click();
    })()`)
    await waitFor("document.querySelector('.admin-notif-banner.is-success')")

    await evaluate('window.__beforeReload = true')
    await cmd('Page.reload')
    await waitFor("!window.__beforeReload && document.querySelector('#notif-expiry-horizon')?.value === '60'")
    assert.equal(await evaluate("document.querySelector('#notif-expiry-horizon').value"), '60')
    assert.equal(await evaluate("document.querySelector('#toggle-low-stock-inapp').checked"), false)

    // 2. Admin Notifications Page & Header Bell Sync
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/admin/notifications` })
    await waitFor("document.querySelectorAll('.notification-center-row').length >= 6")

    // Verify all 8 tabs render
    const tabLabels = await evaluate("[...document.querySelectorAll('.notification-center-tabs button')].map(b => b.textContent.replace(/\\d+$/, '').trim())")
    assert.deepEqual(tabLabels, ['All', 'Unread', 'Read', 'Stock Alerts', 'Expiry Alerts', 'Purchase Orders', 'Stock Transfers', 'Sent'])

    // Header Bell shows 1 unread initially, opens dropdown, allows marking read, and updates count to 0
    assert.equal(await evaluate("document.querySelector('.notification-bell-count')?.textContent?.trim()"), '1')
    await evaluate("document.querySelector('.notification-bell').click()")
    await waitFor("document.querySelector('.notification-bell-dropdown')")
    await evaluate("document.querySelector('.notification-bell-mark-read').click()")
    await waitFor("!document.querySelector('.notification-bell-count')")
    await evaluate("document.querySelector('.notification-bell').click()")

    // Filter to Expiry Alerts -> shows Expired (Critical) + Near Expiry (High) with metadata
    await evaluate("[...document.querySelectorAll('.notification-center-tabs button')].find(b => b.textContent.includes('Expiry Alerts')).click()")
    await waitFor("document.body.textContent.includes('Azithromycin 250') && document.body.textContent.includes('BAT-EXP-15')")
    assert.equal(await evaluate("document.body.textContent.includes('Critical') && document.body.textContent.includes('High')"), true)
    assert.equal(await evaluate("document.body.textContent.includes('Email Sent')"), false, 'Must never fake Email Sent')

    // Click View Stock -> navigates to /admin/stock with batch filter prefilled
    await evaluate("[...document.querySelectorAll('.notification-center-row-actions button')].find(b => b.textContent.trim() === 'View Stock').click()")
    await waitFor("location.pathname === '/admin/stock' && location.search.includes('search=')")

    // Navigate to Purchase Orders tab -> click View Purchase Order -> navigates to /admin/purchase-orders?search=PO-2026-88
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/admin/notifications?tab=purchase-orders` })
    await waitFor("document.body.textContent.includes('PO-2026-88')")
    await evaluate("[...document.querySelectorAll('.notification-center-row-actions button')].find(b => b.textContent.trim() === 'View Purchase Order').click()")
    await waitFor("location.pathname === '/admin/purchase-orders' && location.search.includes('PO-2026-88')")

    // Navigate to Stock Transfers tab -> click View Stock Transfer -> navigates to /admin/stock-transfers?search=TRF-2026-09
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/admin/notifications?tab=stock-transfers` })
    await waitFor("document.body.textContent.includes('TRF-2026-09')")
    await evaluate("[...document.querySelectorAll('.notification-center-row-actions button')].find(b => b.textContent.trim() === 'View Stock Transfer').click()")
    await waitFor("location.pathname === '/admin/stock-transfers' && location.search.includes('TRF-2026-09')")

    assert.deepEqual(exceptions, [])
  } finally {
    try { socket?.close() } catch {}
    try { browser?.kill() } catch {}
    await server.close()
    try { rmSync(userDataDir, { recursive: true, force: true }) } catch {}
  }
})

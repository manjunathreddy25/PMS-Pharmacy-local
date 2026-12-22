import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'

const browsers = [
  { name: 'Google Chrome', path: process.env.PMS_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe' },
  { name: 'Microsoft Edge', path: process.env.PMS_TEST_EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' },
]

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

  const call = (method, params = {}, sessionId) => {
    const stackHolder = new Error(`CDP error in ${method}`)
    return new Promise((resolve, reject) => {
      const id = ++serial
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`CDP timeout: ${method}`))
      }, 20000)
      pending.set(id, {
        resolve,
        reject: (err) => {
          stackHolder.message = err.message
          reject(stackHolder)
        },
        timer,
      })
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }

  return { socket, call, exceptions }
}

async function createMockApiServer() {
  let logoPostCount = 0
  let logoDeleteCount = 0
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
    if (url.pathname === '/api/public/branding/logo') {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ message: 'No Super Admin global logo configured' }))
      return
    }
    if (url.pathname === '/api/pharmacy-super-admin/settings/logo') {
      if (req.method === 'POST') logoPostCount += 1
      if (req.method === 'DELETE') logoDeleteCount += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true }))
      return
    }
    if (url.pathname === '/api/pharmacy-admin-auth/permissions') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, data: { permissions: { Dashboard: ['view'], Settings: ['view', 'edit'], Notifications: ['view'], Stock: ['view'], Medicines: ['view'], Dispensing: ['view'], Bills: ['view'], Returns: ['view'], Reports: ['view'] } } }))
      return
    }
    if (url.pathname === '/api/pharmacy-admin-auth/assignment-status' || url.pathname === '/api/pharmacy-auth/assignment-status') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, isPharmacyAssigned: true, pharmacyId: 42, branchId: 7, pharmacyName: 'Sunrise Pharmacy', data: { isPharmacyAssigned: true, pharmacyId: 42, branchId: 7 } }))
      return
    }
    if (url.pathname === '/api/pharmacy/settings') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, settings: { pharmacyName: 'Sunrise Pharmacy', branchLocation: 'Main Branch', currency: 'INR', taxGSTRate: 18 } }))
      return
    }
    if (url.pathname === '/api/pharmacy/notification-settings') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, data: { adminEmail: 'admin@sunrise.test', lowStockInApp: true, expiryWarningDays: 30 } }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ success: true, data: { items: [], unreadCount: 0 } }))
  })

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  const port = httpServer.address().port
  return {
    port,
    getBackendLogoCalls: () => logoPostCount + logoDeleteCount,
    close: () => new Promise((resolve) => httpServer.close(resolve)),
  }
}

for (const browserInfo of browsers) {
  test(`${browserInfo.name}: Admin Pharmacy Logo Settings tab, preview, validation, save, Admin+Pharmacist visibility, SuperAdmin/Public/Login isolation, replace & remove`, { skip: !existsSync(browserInfo.path), timeout: 120000 }, async () => {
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

    const userDataDir = mkdtempSync(path.join(tmpdir(), 'pms-admin-logo-e2e-'))
    let browser
    let socket

    try {
      await vite.listen()
      const vitePort = vite.httpServer.address().port
      const baseUrl = `http://127.0.0.1:${vitePort}`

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

      const seedAllRoles = () => {
        const payload = btoa(JSON.stringify({ sub: '1', exp: Math.floor(Date.now() / 1000) + 3600 }))
        const jwt = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${payload}.sig`
        if (!sessionStorage.getItem('__pharmacistOnlyMode')) {
          sessionStorage.setItem('superAdminToken', jwt)
          sessionStorage.setItem('superAdminUser', JSON.stringify({ id: 1, name: 'Super Admin', email: 'super@test.com', role: 'SuperAdmin' }))
          sessionStorage.setItem('pharmacyAdminToken', jwt)
          sessionStorage.setItem('pharmacyAdminUser', JSON.stringify({ id: 2, name: 'Admin', email: 'admin@sunrise.test', role: 'PharmacyAdmin', pharmacyId: 42, branchId: 7, isPharmacyAssigned: true }))
          sessionStorage.setItem('pharmacyAdminAssignment', JSON.stringify({ isPharmacyAssigned: true, pharmacyId: 42, branchId: 7, pharmacyName: 'Sunrise Pharmacy' }))
        }
        sessionStorage.setItem('pharmacistToken', jwt)
        sessionStorage.setItem('pharmacistUser', JSON.stringify({ id: 3, name: 'Pharmacist', email: 'pharm@sunrise.test', role: 'Pharmacist', pharmacyId: 42, branchId: 7 }))
        sessionStorage.setItem('pharmacistAssignment', JSON.stringify({ isPharmacyAssigned: true, pharmacyId: 42, branchId: 7 }))
        sessionStorage.setItem('workingPharmacyId', '42')
      }

      await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(${seedAllRoles.toString()})()` })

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

      // 1 & 2. Open Pharmacy Settings and verify all 8 tabs including Logo Settings
      await cmd('Page.navigate', { url: `${baseUrl}/admin/settings` })
      await waitFor("!document.querySelector('.settings-status-msg') && document.querySelectorAll('.settings-tabs [role=tab]').length === 8 && document.querySelector('#settings-panel-0')")
      const tabNames = await evaluate("[...document.querySelectorAll('.settings-tabs [role=tab]')].map(t => t.textContent.trim())")
      assert.deepEqual(tabNames, [
        'Pharmacy Information',
        'Business Settings',
        'Inventory Settings',
        'Sales & Purchase',
        'Notifications',
        'Payment Gateway',
        'Language',
        'Logo Settings',
      ])

      await waitFor("document.querySelector('#settings-tab-7')")
      await evaluate("document.querySelector('#settings-tab-7').click()")
      await waitFor("document.querySelector('#settings-panel-7')")

      // Saving with no uploaded logo displays validation error
      await evaluate("document.querySelector('#settings-panel-7 .settings-save-bar button[type=submit]').click()")
      await waitFor("document.querySelector('#settings-panel-7 .admin-notif-banner.is-error')?.textContent.includes('Please upload a valid')")

      // Invalid/spoofed file rejected
      await evaluate(`(() => {
        const file = new File([new Uint8Array([0x48, 0x65, 0x6c, 0x6c])], 'bad.png', { type: 'image/png' });
        const dt = new DataTransfer(); dt.items.add(file);
        const input = document.querySelector('input[aria-label="Upload pharmacy logo"]');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await waitFor("document.querySelector('.admin-logo-error')?.textContent.includes('Unsupported file format')")

      // 3 & 4. Upload transparent 128x128 PNG logo -> preview displays with object-fit: contain -> Save Logo Settings
      await evaluate(`(async () => {
        const c = document.createElement('canvas'); c.width = 128; c.height = 128;
        const ctx = c.getContext('2d'); ctx.fillStyle = '#9f1239'; ctx.fillRect(16, 16, 96, 96);
        const blob = await new Promise(r => c.toBlob(r, 'image/png'));
        const file = new File([blob], 'sunrise-pharmacy.png', { type: 'image/png' });
        const dt = new DataTransfer(); dt.items.add(file);
        const input = document.querySelector('input[aria-label="Upload pharmacy logo"]');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await waitFor("document.querySelector('.admin-logo-preview-box img') && document.querySelector('.admin-logo-badge.is-pending')")
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.admin-logo-preview-box img')).objectFit"), 'contain')

      await evaluate("document.querySelector('#settings-panel-7 .settings-save-bar button[type=submit]').click()")
      await waitFor("document.querySelector('.admin-logo-badge.is-saved') && document.querySelector('.branch-admin-brand-mark img')?.alt.includes('sunrise-pharmacy.png')")
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.branch-admin-brand-mark img')).objectFit"), 'contain')

      // 6. Browser refresh preserves Pharmacy Logo in Admin Settings & Admin Sidebar
      await cmd('Page.navigate', { url: `${baseUrl}/admin/settings?tab=logo` })
      await waitFor("document.querySelector('#settings-panel-7') && document.querySelector('.admin-logo-badge.is-saved')")
      const beforeReload = await evaluate('performance.timeOrigin')
      await cmd('Page.reload')
      await waitFor(`performance.timeOrigin !== ${beforeReload} && document.querySelector('.branch-admin-brand-mark img')?.alt.includes('sunrise-pharmacy.png') && document.querySelector('.admin-logo-badge.is-saved')`)

      // Mobile responsive check on Logo Settings
      await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
      assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2"), true)
      await cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

      // 7. Pharmacist Dashboard displays the EXACT same saved Pharmacy Logo
      await cmd('Page.navigate', { url: `${baseUrl}/pharmacist/dashboard` })
      await waitFor("document.querySelector('.branch-admin-brand-mark img')?.alt.includes('sunrise-pharmacy.png')")

      // Verify Pharmacist Settings has NO pharmacy logo modification controls
      await cmd('Page.navigate', { url: `${baseUrl}/pharmacist/settings/account` })
      await waitFor("document.querySelector('.branch-admin-brand-mark img')?.alt.includes('sunrise-pharmacy.png')")
      assert.equal(await evaluate("Boolean(document.querySelector('input[aria-label=\"Upload pharmacy logo\"]'))"), false)

      // 9. CRITICAL ISOLATION: Super Admin, Landing, Login, and Forgot Password MUST NOT show Admin's Pharmacy Logo!
      await cmd('Page.navigate', { url: `${baseUrl}/super-admin/dashboard` })
      await waitFor("document.querySelector('.super-admin-brand-mark svg')")
      assert.equal(await evaluate("Boolean(document.querySelector('.super-admin-brand-mark img'))"), false)

      await cmd('Page.navigate', { url: `${baseUrl}/` })
      await waitFor("document.querySelectorAll('.pms-logo-mark svg').length === 2")
      assert.equal(await evaluate("document.querySelectorAll('.pms-logo-mark img').length"), 0)

      await cmd('Page.navigate', { url: `${baseUrl}/login` })
      await waitFor("document.querySelector('.auth-brand-mark svg') && !document.querySelector('.auth-card .auth-logo')")
      assert.equal(await evaluate("document.querySelectorAll('.auth-logo img, .auth-brand-mark img').length"), 0)

      await cmd('Page.navigate', { url: `${baseUrl}/forgot-password` })
      await waitFor("document.querySelector('.auth-logo svg')")
      assert.equal(await evaluate("document.querySelectorAll('.auth-logo img').length"), 0)

      // 5a. Replace with horizontal 240x80 WEBP logo in Admin Logo Settings -> updates Admin & Pharmacist
      await cmd('Page.navigate', { url: `${baseUrl}/admin/settings?tab=logo` })
      await waitFor("document.querySelector('#settings-panel-7')")
      await evaluate(`(async () => {
        const c = document.createElement('canvas'); c.width = 240; c.height = 80;
        const ctx = c.getContext('2d'); ctx.fillStyle = '#881337'; ctx.fillRect(0, 0, 240, 80);
        const blob = await new Promise(r => c.toBlob(r, 'image/webp'));
        const file = new File([blob], 'sunrise-wide.webp', { type: 'image/webp' });
        const dt = new DataTransfer(); dt.items.add(file);
        const input = document.querySelector('input[aria-label="Upload pharmacy logo"]');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await waitFor("document.querySelector('.admin-logo-badge.is-pending') && document.querySelector('.admin-logo-filename')?.textContent.includes('sunrise-wide.webp')")
      await evaluate("document.querySelector('#settings-panel-7 .settings-save-bar button[type=submit]').click()")
      await waitFor("document.querySelector('.admin-logo-badge.is-saved') && document.querySelector('.branch-admin-brand-mark img')?.alt.includes('sunrise-wide.webp')")
      const wideBox = await evaluate("document.querySelector('.branch-admin-brand-mark').getBoundingClientRect().toJSON()")
      assert.equal(wideBox.width > wideBox.height * 2.2, true)

      await cmd('Page.navigate', { url: `${baseUrl}/pharmacist/dashboard` })
      await waitFor("document.querySelector('.branch-admin-brand-mark img')?.alt.includes('sunrise-wide.webp')")

      // 8. Pharmacist (without Admin token) cannot access /admin/settings?tab=logo
      await evaluate("sessionStorage.setItem('__pharmacistOnlyMode', '1'); sessionStorage.removeItem('pharmacyAdminToken'); sessionStorage.removeItem('pharmacyAdminUser'); sessionStorage.removeItem('superAdminToken');")
      await cmd('Page.navigate', { url: `${baseUrl}/admin/settings?tab=logo` })
      await waitFor("location.pathname === '/login'")

      // Restore Admin role and verify Remove Logo + regression tabs
      const beforeAdminRestore = await evaluate('performance.timeOrigin')
      await evaluate("sessionStorage.removeItem('__pharmacistOnlyMode')")
      await cmd('Page.reload')
      await waitFor(`performance.timeOrigin !== ${beforeAdminRestore}`)
      await cmd('Page.navigate', { url: `${baseUrl}/admin/settings?tab=logo` })
      await waitFor("document.querySelector('.admin-logo-remove')")
      await evaluate("document.querySelector('.admin-logo-remove').click()")
      await waitFor("document.querySelector('.branch-admin-brand-mark svg') && !document.querySelector('.branch-admin-brand-mark img')")

      // Pharmacist Dashboard also returns to default fallback
      await cmd('Page.navigate', { url: `${baseUrl}/pharmacist/dashboard` })
      await waitFor("document.querySelector('.branch-admin-brand-mark svg') && !document.querySelector('.branch-admin-brand-mark img')")

      // 10 & 12. Existing Admin Settings tabs work cleanly and ZERO backend logo APIs were called by Pharmacy Logo Settings
      await cmd('Page.navigate', { url: `${baseUrl}/admin/settings` })
      await waitFor("document.querySelector('#settings-panel-0')")
      assert.equal(apiServer.getBackendLogoCalls(), 0, 'Must never call backend logo endpoints for frontend-only Pharmacy Logo Settings')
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

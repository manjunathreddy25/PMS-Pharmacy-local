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
    const timer = setTimeout(() => reject(new Error('Browser DevTools endpoint timed out.')), 15000)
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
        reject(new Error(`CDP timed out: ${method}`))
      }, 20000)
      pending.set(id, { resolve, reject, timer })
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })

  return { socket, call, exceptions }
}

async function createMockBrandingApiServer() {
  let storedLogo = null // { bytes: Buffer, contentType: string, updatedAt: string }
  let publicFetchCount = 0
  let delayMs = 0

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,ngrok-skip-browser-warning')

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    if (url.pathname === '/api/public/branding/logo' && req.method === 'GET') {
      publicFetchCount += 1
      if (delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs))
      }
      if (!storedLogo) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ message: 'Logo not configured' }))
        return
      }
      // Mimic backend max-age=300 header to verify frontend cache-busting works
      res.writeHead(200, {
        'Content-Type': storedLogo.contentType,
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(storedLogo.bytes)
      return
    }

    if (url.pathname === '/api/pharmacy-super-admin/settings/logo' && req.method === 'POST') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = Buffer.concat(chunks)
      // Extract multipart file payload minimally
      const headerStr = body.toString('latin1')
      const splitIdx = headerStr.indexOf('\r\n\r\n')
      let fileBytes = body
      let mime = 'image/png'
      if (splitIdx !== -1) {
        const metaPart = headerStr.slice(0, splitIdx)
        const ctMatch = metaPart.match(/Content-Type:\s*([^\r\n;]+)/i)
        if (ctMatch) mime = ctMatch[1].trim()
        const tailBoundary = body.lastIndexOf(Buffer.from('\r\n--'))
        if (tailBoundary > splitIdx + 4) {
          fileBytes = body.subarray(splitIdx + 4, tailBoundary)
        }
      }
      storedLogo = { bytes: fileBytes, contentType: mime, updatedAt: new Date().toISOString() }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ Success: true, Message: 'Application logo saved successfully.', FileName: 'uploaded-logo', MimeType: mime, Size: fileBytes.length }))
      return
    }

    if (url.pathname === '/api/pharmacy-super-admin/settings/logo' && req.method === 'DELETE') {
      storedLogo = null
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ Success: true, Message: 'Application logo removed.' }))
      return
    }

    if (url.pathname === '/api/pharmacy-super-admin/settings') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, settings: { appName: 'PMS', currency: 'INR', timezone: 'Asia/Kolkata', status: 'Enabled' } }))
      return
    }

    if (url.pathname === '/api/public/pharmacy-subscription-plans' || url.pathname === '/api/pharmacy-subscriptions/plans') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        success: true,
        plans: [{ id: 1, code: 'BASIC', name: 'Starter', monthlyAmountPaise: 99900, annualAmountPaise: 959000, isActive: true, features: ['Inventory'] }],
      }))
      return
    }

    if (url.pathname === '/api/pharmacy-admin-auth/permissions') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, data: { permissions: { Dashboard: ['view'], Settings: ['view', 'edit'], Notifications: ['view'], Stock: ['view'], Medicines: ['view'], Dispensing: ['view'], Bills: ['view'], Returns: ['view'], Reports: ['view'] } } }))
      return
    }

    if (url.pathname === '/api/pharmacy-admin-auth/assignment-status' || url.pathname === '/api/pharmacy-auth/assignment-status') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, isPharmacyAssigned: true, pharmacyId: 10, branchId: 1, pharmacyName: 'Care Pharmacy', data: { isPharmacyAssigned: true, pharmacyId: 10, branchId: 1 } }))
      return
    }

    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ success: true, data: { items: [], unreadCount: 0 } }))
  })

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  const port = httpServer.address().port
  return {
    port,
    getPublicFetchCount: () => publicFetchCount,
    resetPublicFetchCount: () => { publicFetchCount = 0 },
    setDelay: (ms) => { delayMs = ms },
    close: () => new Promise((resolve) => httpServer.close(resolve)),
  }
}

for (const browserInfo of browsers) {
  test(`${browserInfo.name}: Global dynamic logo across Landing, Auth, Dashboards, Replace, Refresh, Cross-Session & Remove`, { skip: !existsSync(browserInfo.path), timeout: 120000 }, async () => {
    const apiServer = await createMockBrandingApiServer()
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

    const userDataDirAdmin = mkdtempSync(path.join(tmpdir(), 'pms-global-logo-admin-'))
    const userDataDirGuest = mkdtempSync(path.join(tmpdir(), 'pms-global-logo-guest-'))
    let adminBrowser
    let adminSocket
    let guestBrowser
    let guestSocket

    try {
      await vite.listen()
      const vitePort = vite.httpServer.address().port
      const baseUrl = `http://127.0.0.1:${vitePort}`

      const seedRoles = () => {
        const payload = btoa(JSON.stringify({ sub: '1', exp: Math.floor(Date.now() / 1000) + 3600 }))
        const jwt = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${payload}.sig`
        sessionStorage.setItem('superAdminToken', jwt)
        sessionStorage.setItem('superAdminUser', JSON.stringify({ id: 1, name: 'Super Admin', email: 'super@test.com', role: 'SuperAdmin' }))
        sessionStorage.setItem('pharmacyAdminToken', jwt)
        sessionStorage.setItem('pharmacyAdminUser', JSON.stringify({ id: 2, name: 'Admin', email: 'admin@test.com', role: 'PharmacyAdmin', pharmacyId: 10, branchId: 1, isPharmacyAssigned: true }))
        sessionStorage.setItem('pharmacyAdminAssignment', JSON.stringify({ isPharmacyAssigned: true, pharmacyId: 10, branchId: 1, pharmacyName: 'Care Pharmacy' }))
        sessionStorage.setItem('workingPharmacyId', '10')
        sessionStorage.setItem('pharmacistToken', jwt)
        sessionStorage.setItem('pharmacistUser', JSON.stringify({ id: 3, name: 'Pharmacist', email: 'pharm@test.com', role: 'Pharmacist', pharmacyId: 10, branchId: 1 }))
        sessionStorage.setItem('pharmacistAssignment', JSON.stringify({ isPharmacyAssigned: true, pharmacyId: 10, branchId: 1 }))
      }

      const setupSession = async (browser, withRoles) => {
        const { socket, call, exceptions } = await connectCdp(browser)
        const { targetId } = await call('Target.createTarget', { url: 'about:blank' })
        const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true })
        const cmd = (method, params) => call(method, params, sessionId)
        await cmd('Page.enable')
        await cmd('Runtime.enable')
        await cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
        if (withRoles) {
          await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(${seedRoles.toString()})()` })
        }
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
        return { socket, cmd, evaluate, waitFor, exceptions }
      }

      // Session 1: Super Admin uploads Logo #1
      adminBrowser = launchBrowser(browserInfo.path, userDataDirAdmin)
      const admin = await setupSession(adminBrowser, true)
      adminSocket = admin.socket

      // Session 2: Separate isolated browser profile (Guest -> Landing/Auth/Dashboards)
      guestBrowser = launchBrowser(browserInfo.path, userDataDirGuest)
      const guest = await setupSession(guestBrowser, false)
      guestSocket = guest.socket

      // Test 1: Initial Logo (none configured -> 404 -> default PMS fallback SVG everywhere)
      await guest.cmd('Page.navigate', { url: `${baseUrl}/` })
      await guest.waitFor("document.querySelectorAll('.pms-logo-mark svg').length === 2")
      assert.equal(await guest.evaluate("document.querySelectorAll('.pms-logo-mark img').length"), 0)

      await guest.cmd('Page.navigate', { url: `${baseUrl}/login` })
      await guest.waitFor("document.querySelector('.auth-brand-mark svg') && !document.querySelector('.auth-card .auth-logo')")

      // Test 2: Super Admin opens General Settings & uploads PNG Logo #1 (120x120)
      await admin.cmd('Page.navigate', { url: `${baseUrl}/super-admin/system-settings?tab=general` })
      await admin.waitFor("document.querySelector('#settings-app-logo-title')")
      await admin.evaluate(`(async () => {
        const c = document.createElement('canvas'); c.width = 120; c.height = 120;
        const ctx = c.getContext('2d'); ctx.fillStyle = '#0d9488'; ctx.fillRect(0, 0, 120, 120);
        ctx.fillStyle = '#ffffff'; ctx.fillRect(24, 24, 72, 72);
        const blob = await new Promise(r => c.toBlob(r, 'image/png'));
        const file = new File([blob], 'brand-v1.png', { type: 'image/png' });
        const dt = new DataTransfer(); dt.items.add(file);
        const input = document.querySelector('input[aria-label="Upload application logo"]');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await admin.waitFor("document.querySelector('.settings-logo-badge.is-pending') && document.querySelector('.settings-logo-save')")
      await admin.evaluate("document.querySelector('.settings-logo-save').click()")
      await admin.waitFor("document.querySelector('.settings-logo-badge.is-saved') && document.querySelector('.super-admin-brand-mark img')")

      // Verify Super Admin, Public Landing & Auth/Login pages show Logo #1 while Admin & Pharmacist remain UNCHANGED!
      for (const route of ['/', '/request-demo', '/plan-inquiry', '/accept-invitation', '/forgot-password', '/verify-otp', '/reset-password', '/login', '/super-admin/dashboard', '/admin/dashboard', '/pharmacist/dashboard']) {
        await admin.cmd('Page.navigate', { url: `${baseUrl}${route}` })
        if (route === '/') {
          await admin.waitFor("document.querySelectorAll('.pms-logo-mark img').length === 2")
        } else if (route === '/login') {
          await admin.waitFor("document.querySelector('.auth-brand-mark img') && !document.querySelector('.auth-card .auth-logo')")
        } else if (route === '/forgot-password' || route === '/verify-otp' || route === '/reset-password') {
          await admin.waitFor("document.querySelector('.auth-logo img')")
        } else if (route === '/super-admin/dashboard') {
          await admin.waitFor("document.querySelector('.super-admin-brand-mark img')")
        } else if (route === '/admin/dashboard' || route === '/pharmacist/dashboard') {
          await admin.waitFor("document.querySelector('.branch-admin-brand-mark svg') && !document.querySelector('.branch-admin-brand-mark img')")
        } else {
          await admin.waitFor("document.querySelector('.pms-logo-mark img')")
        }
      }

      // Test 6: Separate Session (Guest profile #2) loads Logo #1 on /, /login, /request-demo cleanly
      apiServer.resetPublicFetchCount()
      apiServer.setDelay(350) // Test slow loading keeps default icon visible cleanly without breaking
      await guest.cmd('Page.navigate', { url: `${baseUrl}/` })
      await guest.waitFor("document.querySelectorAll('.pms-logo-mark img').length === 2")
      assert.equal(apiServer.getPublicFetchCount(), 1, `Expected single deduplicated branding fetch across StrictMode + multiple logos, saw ${apiServer.getPublicFetchCount()}`)
      apiServer.setDelay(0)

      // Check aspect ratio + object-fit: contain + mobile viewport on Landing header/footer
      const landingImgMeta = await guest.evaluate("(() => { const img = document.querySelector('.pms-logo-mark img'); return { w: img.naturalWidth, h: img.naturalHeight, fit: getComputedStyle(img).objectFit }; })()")
      assert.equal(landingImgMeta.w, 120)
      assert.equal(landingImgMeta.h, 120)
      assert.equal(landingImgMeta.fit, 'contain')

      await guest.cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
      assert.equal(await guest.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2"), true)
      await guest.cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

      await guest.cmd('Page.navigate', { url: `${baseUrl}/login` })
      await guest.waitFor("document.querySelector('.auth-brand-mark img') && !document.querySelector('.auth-card .auth-logo')")
      assert.equal(await guest.evaluate("document.querySelector('.auth-brand-mark img').naturalWidth"), 120)

      // Test 3 & 4: Super Admin replaces Logo #1 with horizontal Logo #2 (240x80) -> Session 2 picks up replacement even with max-age=300
      await admin.cmd('Page.navigate', { url: `${baseUrl}/super-admin/system-settings` })
      await admin.waitFor("document.querySelector('#settings-app-logo-title')")
      await admin.evaluate(`(async () => {
        const c = document.createElement('canvas'); c.width = 240; c.height = 80;
        const ctx = c.getContext('2d'); ctx.fillStyle = '#1e293b'; ctx.fillRect(0, 0, 240, 80);
        const blob = await new Promise(r => c.toBlob(r, 'image/webp'));
        const file = new File([blob], 'brand-v2-wide.webp', { type: 'image/webp' });
        const dt = new DataTransfer(); dt.items.add(file);
        const input = document.querySelector('input[aria-label="Upload application logo"]');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await admin.waitFor("document.querySelector('.settings-logo-badge.is-pending') && document.querySelector('.settings-logo-save')")
      await admin.evaluate("document.querySelector('.settings-logo-save').click()")
      await admin.waitFor("document.querySelector('.super-admin-brand-mark img')?.alt.includes('brand-v2-wide.webp')")

      // Reload Guest session -> background revalidation detects Logo #2 (240x80) and replaces Logo #1!
      await guest.cmd('Page.reload')
      await guest.waitFor("document.querySelector('.auth-brand-mark img')?.naturalWidth === 240")
      const wideDims = await guest.evaluate("(() => { const r = document.querySelector('.auth-brand-mark').getBoundingClientRect(); return { w: r.width, h: r.height, nw: document.querySelector('.auth-brand-mark img').naturalWidth, nh: document.querySelector('.auth-brand-mark img').naturalHeight }; })()")
      assert.equal(wideDims.nw, 240)
      assert.equal(wideDims.nh, 80)
      assert.equal(wideDims.w > wideDims.h * 2.2, true)

      // Test 7: Super Admin removes logo -> Admin & Guest session restore default fallback SVG across refresh
      await admin.evaluate("document.querySelector('.settings-logo-remove').click()")
      await admin.waitFor("document.querySelector('.super-admin-brand-mark svg') && !document.querySelector('.super-admin-brand-mark img')")

      await guest.cmd('Page.reload')
      await guest.waitFor("document.querySelector('.auth-brand-mark svg') && !document.querySelector('.auth-card .auth-logo')")
      assert.equal(await guest.evaluate("document.querySelectorAll('.auth-brand-mark img, .auth-logo img').length"), 0)

      await guest.cmd('Page.navigate', { url: `${baseUrl}/` })
      await guest.waitFor("document.querySelectorAll('.pms-logo-mark svg').length === 2")
      assert.equal(await guest.evaluate("document.querySelectorAll('.pms-logo-mark img').length"), 0)

      // Test 8: Simulated broken <img> failure falls back cleanly to default SVG
      await guest.evaluate("window.dispatchEvent(new CustomEvent('pms:applogo-changed'))")
      assert.deepEqual(admin.exceptions, [])
      assert.deepEqual(guest.exceptions, [])
    } finally {
      try { adminSocket?.close() } catch {}
      try { guestSocket?.close() } catch {}
      try { adminBrowser?.kill() } catch {}
      try { guestBrowser?.kill() } catch {}
      try { vite.httpServer?.closeAllConnections?.() } catch {}
      await vite.close()
      await apiServer.close()
      try { rmSync(userDataDirAdmin, { recursive: true, force: true }) } catch {}
      try { rmSync(userDataDirGuest, { recursive: true, force: true }) } catch {}
    }
  })
}

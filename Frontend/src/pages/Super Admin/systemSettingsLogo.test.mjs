import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'

const chrome = process.env.PMS_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

test('browser: Super Admin System Settings logo upload, validation, persistence, sidebar integration, collapse, and removal', { skip: !existsSync(chrome), timeout: 90000 }, async () => {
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
        `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'pms-logo-e2e-'))}`,
        'about:blank',
      ],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }
    )
    const endpoint = await new Promise((resolve, reject) => {
      let output = ''
      const timer = setTimeout(() => reject(new Error('Chrome did not expose DevTools endpoint.')), 15000)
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

    socket = new WebSocket(endpoint)
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', reject, { once: true })
    })

    let serial = 0
    const pending = new Map()
    const runtimeErrors = []
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (message.method === 'Runtime.exceptionThrown') {
        runtimeErrors.push(message.params?.exceptionDetails?.text || 'Uncaught exception')
      }
      if (!message.id) return
      const request = pending.get(message.id)
      pending.delete(message.id)
      clearTimeout(request?.timer)
      if (message.error) request?.reject(new Error(message.error.message))
      else request?.resolve(message.result)
    })

    function call(method, params = {}, sessionId) {
      return new Promise((resolve, reject) => {
        const id = ++serial
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`Browser command timed out: ${method}`))
        }, method === 'Runtime.evaluate' ? 20000 : 10000)
        pending.set(id, { resolve, reject, timer })
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
      })
    }

    const { targetId } = await call('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true })
    const command = (method, params) => call(method, params, sessionId)
    await command('Page.enable')
    await command('Runtime.enable')
    await command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

    function fixture() {
      sessionStorage.setItem('superAdminToken', 'super-admin-token')
      sessionStorage.setItem('superAdminUser', JSON.stringify({ id: 1, name: 'Super Admin', email: 'super@example.com', role: 'SuperAdmin' }))
      sessionStorage.setItem('pharmacyAdminToken', 'admin-token')
      sessionStorage.setItem('pharmacyAdminUser', JSON.stringify({ id: 2, name: 'Admin', email: 'admin@example.com', pharmacyId: 10, branchId: 3 }))
      sessionStorage.setItem('pharmacyAdminAssignment', JSON.stringify({ pharmacyId: 10, branchId: 3, pharmacyName: 'Care Pharmacy' }))
      sessionStorage.setItem('pharmacistToken', 'pharmacist-token')
      sessionStorage.setItem('pharmacistUser', JSON.stringify({ id: 3, name: 'Pharmacist', email: 'pharm@example.com', pharmacyId: 10, branchId: 3 }))
      sessionStorage.setItem('pharmacistAssignment', JSON.stringify({ pharmacyId: 10, branchId: 3 }))
      localStorage.setItem('pms_language', 'en')

      const fetchOriginal = window.fetch.bind(window)
      window.fetch = async (url, options = {}) => {
        const address = new URL(typeof url === 'string' ? url : url.url, location.origin)
        if (!address.pathname.startsWith('/api/')) return fetchOriginal(url, options)
        if (address.pathname.includes('/settings')) {
          return new Response(
            JSON.stringify({ data: { settings: { appName: 'PMS', currency: 'INR', timezone: 'Asia/Kolkata', status: 'Enabled' } } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return new Response(JSON.stringify({ data: { items: [], unreadCount: 0 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
    }

    await command('Page.addScriptToEvaluateOnNewDocument', { source: `(${fixture.toString()})()` })

    async function evaluate(expression) {
      const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
      return result.result.value
    }

    async function waitFor(expression) {
      const end = Date.now() + 15000
      while (Date.now() < end) {
        try {
          if (await evaluate(`Boolean(${expression})`)) return
        } catch (err) {
          if (!/navigated|context|closed/i.test(err.message)) throw err
        }
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      throw new Error(`Timed out waiting for UI: ${expression}`)
    }

    const uploadCanvasLogo = (
      fileName,
      mimeType,
      transparent = false,
      width = 64,
      height = 64,
      innerMarginRatio = 0
    ) =>
      evaluate(`(async () => {
        const w = ${width};
        const h = ${height};
        const padX = Math.round(w * ${innerMarginRatio});
        const padY = Math.round(h * ${innerMarginRatio});
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!${transparent}) {
          ctx.fillStyle = '#0d9488';
          ctx.fillRect(padX, padY, Math.max(1, w - padX * 2), Math.max(1, h - padY * 2));
        }
        ctx.fillStyle = ${transparent ? "'#0d9488'" : "'#ffffff'"};
        ctx.fillRect(
          padX + Math.round((w - padX * 2) * 0.12),
          padY + Math.round((h - padY * 2) * 0.15),
          Math.max(2, Math.round((w - padX * 2) * 0.76)),
          Math.max(2, Math.round((h - padY * 2) * 0.7))
        );
        const blob = await new Promise(resolve => canvas.toBlob(resolve, ${JSON.stringify(mimeType)}));
        const file = new File([blob], ${JSON.stringify(fileName)}, { type: ${JSON.stringify(mimeType)} });
        const dt = new DataTransfer();
        dt.items.add(file);
        const input = document.querySelector('input[aria-label="Upload application logo"]');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)

    const uploadRawBytes = (bytesArray, fileName, mimeType) =>
      evaluate(`(() => {
        const bytes = new Uint8Array(${JSON.stringify(bytesArray)});
        const file = new File([bytes], ${JSON.stringify(fileName)}, { type: ${JSON.stringify(mimeType)} });
        const dt = new DataTransfer();
        dt.items.add(file);
        const input = document.querySelector('input[aria-label="Upload application logo"]');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)

    const clickButton = (text) =>
      evaluate(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)});
        if (!btn) throw new Error('Missing button: ' + ${JSON.stringify(text)});
        btn.click();
      })()`)

    await command('Page.navigate', { url: `http://127.0.0.1:${port}/super-admin/system-settings` })
    await waitFor("document.querySelector('#settings-app-logo-title')")

    // Initially default heart-wave SVG is in sidebar, no custom img
    assert.equal(await evaluate("Boolean(document.querySelector('.super-admin-brand-mark svg'))"), true)
    assert.equal(await evaluate("Boolean(document.querySelector('.super-admin-brand-mark img'))"), false)

    // 5. Unsupported / spoofed file rejected
    await uploadRawBytes([0x48, 0x65, 0x6c, 0x6c, 0x6f], 'fake.png', 'image/png')
    await waitFor("document.querySelector('.settings-logo-error')?.textContent.includes('Unsupported file format')")

    // 6. Oversized image (> 2 MB) rejected
    await evaluate(`(() => {
      const big = new Uint8Array(2 * 1024 * 1024 + 64);
      big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const file = new File([big], 'oversized.png', { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const input = document.querySelector('input[aria-label="Upload application logo"]');
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await waitFor("document.querySelector('.settings-logo-error')?.textContent.includes('2 MB')")

    // 1 & 3. Upload padded transparent 128x128 PNG logo -> preview trims excessive transparent margins visually without modifying stored Blob
    await uploadCanvasLogo('pharmacy-transparent.png', 'image/png', true, 128, 128, 0.28)
    await waitFor("document.querySelector('.settings-logo-preview-box img') && document.querySelector('.settings-logo-filename')?.textContent.includes('pharmacy-transparent.png')")
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.settings-logo-preview-box img')).objectFit"), 'contain')
    assert.equal(await evaluate("document.querySelector('.settings-logo-preview-box').getBoundingClientRect().width > 100"), true)
    await clickButton('Save Logo Settings')
    await waitFor("document.querySelector('.super-admin-brand-mark img') && document.querySelector('.settings-logo-badge.is-saved')")
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.super-admin-brand-mark img')).objectFit"), 'contain')
    assert.equal(await evaluate("localStorage.getItem('pms_app_logo_meta')?.includes('data:image')"), false)
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('pms_app_logo_meta')).width"), 128)
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('pms_app_logo_meta')).height"), 128)

    // 2. Replace with horizontal 300x100 JPG logo -> container adapts dynamically to ~3:1 without fixed square cap
    await uploadCanvasLogo('horizontal-brand.jpg', 'image/jpeg', false, 300, 100)
    await waitFor("document.querySelector('.settings-logo-filename')?.textContent.includes('horizontal-brand.jpg')")
    await clickButton('Save Logo Settings')
    await waitFor("document.querySelector('.settings-logo-badge.is-saved') && document.querySelector('.super-admin-brand-mark img')?.alt.includes('horizontal-brand.jpg')")
    const hPreviewRect = await evaluate("document.querySelector('.settings-logo-preview-box').getBoundingClientRect().toJSON()")
    const hSidebarRect = await evaluate("document.querySelector('.super-admin-brand-mark').getBoundingClientRect().toJSON()")
    assert.equal(hPreviewRect.width > hPreviewRect.height * 2.5, true)
    assert.equal(hSidebarRect.width > hSidebarRect.height * 2.5, true)
    assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true)

    // Vertical 100x300 WEBP logo -> container adapts vertically without square cropping
    await uploadCanvasLogo('vertical-brand.webp', 'image/webp', false, 100, 300)
    await waitFor("document.querySelector('.settings-logo-filename')?.textContent.includes('vertical-brand.webp')")
    await clickButton('Save Logo Settings')
    await waitFor("document.querySelector('.settings-logo-badge.is-saved') && document.querySelector('.super-admin-brand-mark img')?.alt.includes('vertical-brand.webp')")
    const vPreviewRect = await evaluate("document.querySelector('.settings-logo-preview-box').getBoundingClientRect().toJSON()")
    const vSidebarRect = await evaluate("document.querySelector('.super-admin-brand-mark').getBoundingClientRect().toJSON()")
    assert.equal(vPreviewRect.height > vPreviewRect.width * 2.5, true)
    assert.equal(vSidebarRect.height > vSidebarRect.width * 2.5, true)

    // High-res 447x447 square PNG logo -> scales cleanly in preview and sidebar
    await uploadCanvasLogo('square-447.png', 'image/png', false, 447, 447)
    await waitFor("document.querySelector('.settings-logo-filename')?.textContent.includes('square-447.png')")
    await clickButton('Save Logo Settings')
    await waitFor("document.querySelector('.settings-logo-badge.is-saved') && document.querySelector('.super-admin-brand-mark img')?.alt.includes('square-447.png')")
    const sqPreviewRect = await evaluate("document.querySelector('.settings-logo-preview-box').getBoundingClientRect().toJSON()")
    assert.equal(Math.abs(sqPreviewRect.width - sqPreviewRect.height) <= 2, true)
    assert.equal(sqPreviewRect.width >= 110, true)

    // 4 & 7. Replace with SVG containing unsafe script/handler -> safely sanitized & rendered via <img>
    const svgStr = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 60" onload="window.__xss=true"><script>window.__xss=true</script><rect width="180" height="60" rx="10" fill="#0d9488"/><circle cx="32" cy="30" r="14" fill="#fff"/></svg>'
    const svgBytes = Array.from(new TextEncoder().encode(svgStr))
    await uploadRawBytes(svgBytes, 'safe-logo.svg', 'image/svg+xml')
    await waitFor("document.querySelector('.settings-logo-filename')?.textContent.includes('safe-logo.svg')")
    await clickButton('Save Logo Settings')
    await waitFor("document.querySelector('.super-admin-brand-mark img')?.alt.includes('safe-logo.svg')")
    assert.equal(await evaluate("Boolean(window.__xss)"), false)
    const svgSidebarRect = await evaluate("document.querySelector('.super-admin-brand-mark').getBoundingClientRect().toJSON()")
    assert.equal(svgSidebarRect.width > svgSidebarRect.height * 2.4, true)

    // 9 & 12. Refresh browser -> verify IndexedDB persistence
    const firstOrigin = await evaluate('performance.timeOrigin')
    await command('Page.reload')
    await waitFor(`performance.timeOrigin !== ${firstOrigin} && document.querySelector('.super-admin-brand-mark img')?.alt.includes('safe-logo.svg')`)

    // 11. Collapse & expand sidebar -> custom logo stays displayed and scales down neatly inside compact sidebar
    await evaluate("document.querySelector('.super-admin-topbar-menu')?.click()")
    await waitFor("document.querySelector('.super-admin-shell.sidebar-collapsed') && document.querySelector('.super-admin-brand-mark img')")
    const collapsedRect = await evaluate("document.querySelector('.super-admin-brand-mark').getBoundingClientRect().toJSON()")
    assert.equal(collapsedRect.width <= 52, true)
    await evaluate("document.querySelector('.super-admin-topbar-menu')?.click()")
    await waitFor("!document.querySelector('.super-admin-shell.sidebar-collapsed') && document.querySelector('.super-admin-brand-mark img')")

    // Tablet & mobile viewport checks: no horizontal overflow and logo fits cleanly
    await command('Emulation.setDeviceMetricsOverride', { width: 820, height: 1024, deviceScaleFactor: 1, mobile: false })
    await waitFor("document.querySelector('.super-admin-brand-mark img')")
    assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true)

    await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await waitFor("document.querySelector('.settings-logo-preview-box img')")
    assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true)
    await command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

    // 10. Verify only the 5 expected System Settings tabs exist (no duplicate Logo Settings tab)
    const tabLabels = await evaluate("[...document.querySelectorAll('.settings-tabs button')].map(b => b.textContent.trim())")
    assert.deepEqual(tabLabels, ['General Settings', 'Email Settings', 'SMS Settings', 'Payment Settings', 'Language'])
    for (const tabLabel of ['Email Settings', 'SMS Settings', 'Payment Settings', 'Language', 'General Settings']) {
      await clickButton(tabLabel)
    }
    await waitFor("document.querySelector('#settings-app-logo-title')")

    // 10. Verify Super Admin Dashboard shows custom logo while Admin & Pharmacist Dashboards stay unchanged
    await command('Page.navigate', { url: `http://127.0.0.1:${port}/super-admin/dashboard` })
    await waitFor("document.querySelector('.super-admin-brand-mark img')?.alt.includes('safe-logo.svg')")

    await command('Page.navigate', { url: `http://127.0.0.1:${port}/admin/dashboard` })
    await waitFor("document.querySelector('.branch-admin-brand-mark svg') && !document.querySelector('.branch-admin-brand-mark img')")

    await command('Page.navigate', { url: `http://127.0.0.1:${port}/pharmacist/dashboard` })
    await waitFor("document.querySelector('.branch-admin-brand-mark svg') && !document.querySelector('.branch-admin-brand-mark img')")

    // 8 & 13. Return to System Settings, Remove Logo -> restores heart-wave icon & persists across refresh
    await command('Page.navigate', { url: `http://127.0.0.1:${port}/super-admin/system-settings` })
    await waitFor("document.querySelector('.settings-logo-remove')")
    await clickButton('Remove Logo')
    await waitFor("document.querySelector('.super-admin-brand-mark svg') && !document.querySelector('.super-admin-brand-mark img')")

    const beforeRemoveReload = await evaluate('performance.timeOrigin')
    await command('Page.reload')
    await waitFor(`performance.timeOrigin !== ${beforeRemoveReload} && document.querySelector('.super-admin-brand-mark svg') && !document.querySelector('.super-admin-brand-mark img')`)

    assert.equal(runtimeErrors.length, 0)
  } finally {
    socket?.close()
    browser?.kill()
    server.httpServer?.closeAllConnections()
    await server.close()
  }
})

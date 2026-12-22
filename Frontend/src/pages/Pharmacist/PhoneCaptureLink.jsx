import { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { captureLink, captureRequest } from './mobileCaptureApi'
import './MobilePrescriptionCapture.css'

export default function PhoneCaptureLink({ draftId, onPhoto }) {
  const [qrState, setQrState] = useState({ link: '', dataUrl: '', error: '' })
  const [message, setMessage] = useState('Waiting for a photo from your phone…')
  const received = useRef(null)
  const callback = useRef(onPhoto)
  useEffect(() => { callback.current = onPhoto }, [onPhoto])
  const link = draftId ? captureLink(draftId) : ''

  useEffect(() => {
    let active = true
    if (!link) return undefined
    const generateDataUrl = QRCode?.toDataURL || QRCode?.default?.toDataURL

    Promise.resolve()
      .then(() => {
        if (typeof generateDataUrl !== 'function') {
          throw new Error('QR code generator is unavailable.')
        }
        return generateDataUrl(link, { width: 220, margin: 2 })
      })
      .then((value) => {
        if (active) setQrState({ link, dataUrl: value, error: '' })
      })
      .catch(() => {
        if (active) {
          setQrState({
            link,
            dataUrl: '',
            error: 'Unable to generate QR code. Use the link below to open the camera page.',
          })
        }
      })

    return () => { active = false }
  }, [link])

  useEffect(() => {
    if (!draftId) return undefined
    const controller = new AbortController()
    let timer
    received.current = null
    async function poll() {
      try {
        if (document.visibilityState !== 'hidden') {
          const response = await captureRequest(`pharmacy/evidence?draftId=${encodeURIComponent(draftId)}`, { signal: controller.signal })
          const item = response?.data?.items?.[0]
          if (item && item.id !== received.current) {
            const blob = await captureRequest(`pharmacy/evidence/${item.id}`, { signal: controller.signal, blob: true })
            if (!controller.signal.aborted) {
              received.current = item.id
              callback.current(new File([blob], item.fileName || 'prescription.jpg', { type: blob.type }))
              setMessage('Prescription photo received. You can continue dispensing.')
            }
          }
        }
      } catch (e) { if (!controller.signal.aborted) setMessage(`${e.message} Retrying…`) }
      finally { if (!controller.signal.aborted) timer = setTimeout(poll, 3000) }
    }
    poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [draftId])

  if (!draftId) return <div className="rx-phone-capture">Enter patient details and save the draft to create a phone camera link.</div>

  const qrLoading = Boolean(link) && qrState.link !== link
  const qr = qrState.link === link ? qrState.dataUrl : ''
  const qrError = qrState.link === link ? qrState.error : ''

  return (
    <div className="rx-phone-capture">
      <strong>Take photo using your phone</strong>
      <p>Scan this QR code with your phone camera. Sign in as the same pharmacist on the phone.</p>
      {qrLoading ? <p role="status">Generating QR code…</p> : null}
      {qr ? <img src={qr} alt="QR code for this prescription's phone camera page" /> : null}
      {qrError ? <p role="alert">{qrError}</p> : null}
      <a href={link} target="_blank" rel="noopener noreferrer">{link}</a>
      <p role="status">{message}</p>
      {['localhost', '127.0.0.1'].includes(window.location.hostname) ? (
        <p>Open the desktop app using its shared HTTPS address first. A phone cannot connect to this computer through localhost.</p>
      ) : null}
    </div>
  )
}

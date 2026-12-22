import { useEffect, useRef, useState } from 'react'
import { getBill, pharmacistReturnsApi } from '../../config/api'
import { assertReturnBillSettled } from './returnBillSettlement'
import { returnActionTarget, secondCheckPayload } from './returnStockUpdate'
import './ReturnSecondCheck.css'

const CHECKS = [
  ['medicine', 'I checked each medicine against the original purchase and returned item.'],
  ['batch', 'I checked every original batch number and expiry date.'],
  ['quantity', 'I counted the returned units and checked the permitted return quantity.'],
  ['condition', 'I inspected packaging and condition. Damaged, expired or recalled stock must not become saleable.'],
]
const unwrap = value => value?.data ?? value
function fingerprint(record) { return JSON.stringify((record.items || []).map(line => [line.returnId, line.medicineId, line.originalBatchNumber, line.quantity, line.condition, line.status])) }

export default function ReturnSecondCheck({ row, canApprove, onApprove, onClose }) {
  const dialog = useRef(null)
  const [record, setRecord] = useState(null)
  const [checks, setChecks] = useState({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const previousFocus = document.activeElement
    return () => previousFocus?.focus?.()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const target = returnActionTarget(row)
        if (!target.request) throw new Error('This return has no request ID. Refresh history or ask your backend developer to supply the parent request ID before approving.')
        const response = unwrap(await pharmacistReturnsApi.historyItem(target.id, { signal: controller.signal, cache: 'no-store', dedupe: false }))
        if (String(response?.status).toLowerCase() !== 'pending' || !response?.items?.length) throw new Error('Only an unchanged pending request with medicine details can be reviewed.')
        assertReturnBillSettled(await getBill(response.billId, { signal: controller.signal, cache: 'no-store', dedupe: false }))
        if (!controller.signal.aborted) setRecord(response)
      } catch (failure) { if (!controller.signal.aborted) setError(failure.message) }
    }
    load()
    return () => controller.abort()
  }, [row])
  useEffect(() => {
    function escape(event) { if (event.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [busy, onClose])

  async function submit(event) {
    event.preventDefault()
    if (busy || !record || !canApprove || !CHECKS.every(([key]) => checks[key])) return
    setBusy(true); setError('')
    try {
      const current = unwrap(await pharmacistReturnsApi.historyItem(record.requestId, { cache: 'no-store', dedupe: false }))
      if (String(current?.status).toLowerCase() !== 'pending' || fingerprint(current) !== fingerprint(record)) throw new Error('This return changed during inspection. Close and reopen the second check before approving.')
      const accepted = await onApprove(secondCheckPayload(current, checks))
      if (accepted) onClose()
      else setError('Approval was not completed. Review the page message; the server must grant pharmacist approval access.')
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }

  return <div className="pr-review-backdrop"><section ref={dialog} className="pr-review-dialog" role="dialog" aria-modal="true" aria-labelledby="pr-review-title" onKeyDown={event => {
    if (event.key !== 'Tab') return
    const elements = [...dialog.current.querySelectorAll('button:not(:disabled), input:not(:disabled)')].filter(element => !element.closest('fieldset:disabled'))
    const first = elements[0], last = elements.at(-1)
    if (!first) { event.preventDefault(); return }
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }}>
    <header><h2 id="pr-review-title">Second check before restocking</h2><button autoFocus type="button" disabled={busy} onClick={onClose} aria-label="Close second check">Close</button></header>
    <p>Inspect all medicines in this request again. Approval applies to the entire request. Only eligible items may return to saleable stock.</p>
    {error ? <p role="alert" className="pr-error">{error}</p> : null}
    {!record && !error ? <p role="status">Checking return details and bill settlement…</p> : null}
    {record ? <form onSubmit={submit}>
      <p><strong>Request #{record.requestId} · Bill #{record.billId}</strong> — full bill settlement verified.</p>
      <div className="pr-review-lines">{record.items.map(item => <article key={item.returnId}><strong>{item.medicine || `Medicine #${item.medicineId}`}</strong><span>Batch: {item.originalBatchNumber || 'Not supplied'} · Quantity: {item.quantity}</span><span>Condition: {item.condition} · Stock action: {item.disposition}</span></article>)}</div>
      <fieldset disabled={busy}>{CHECKS.map(([key, text]) => <label key={key} className="pr-check"><input type="checkbox" checked={Boolean(checks[key])} onChange={event => setChecks(current => ({ ...current, [key]: event.target.checked }))} required />{text}</label>)}</fieldset>
      {!canApprove ? <p role="status">The second-check screen is ready. Pharmacist approval must be enabled on the backend before you can confirm restocking.</p> : null}
      <footer><button type="button" disabled={busy} onClick={onClose}>Back to history</button><button className="pr-primary" type="submit" disabled={busy || !canApprove || !CHECKS.every(([key]) => checks[key])}>{busy ? 'Approving…' : 'Confirm second check & approve'}</button></footer>
    </form> : null}
  </section></div>
}

import { useEffect, useState } from 'react'
import { getBill, downloadBillInvoicePdf } from '../config/api'
import { DEFAULT_BILL_TEMPLATE } from './medicineBillTemplate'
import { buildConsolidatedBillSummary, itemBaseAmount } from './billSummaryModel'
import './MedicineBillReceipt.css'

const shown = value => value === undefined || value === null || value === '' ? '—' : String(value)
export default function MedicineBillReceipt({ billId, status, initialBill = null }) {
  const [result, setResult] = useState({})
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (initialBill && String(initialBill.id ?? initialBill.billId ?? billId) === String(billId)) return
    let active = true
    getBill(billId).then(response => {
      if (!active) return
      const bill = response?.bill || response?.Bill || response?.data || response
      setResult({ billId, bill })
      setError('')
    }).catch(e => { if (active) setError(e.message || 'Unable to load medicine bill.') })
    return () => { active = false }
  }, [billId, initialBill, retry])
  const bill = (initialBill && String(initialBill.id ?? initialBill.billId ?? billId) === String(billId))
    ? initialBill
    : (result.billId === billId ? result.bill : null)
  if (!bill) return <div role="status">{error || 'Loading medicine bill…'} {error && <button type="button" onClick={() => setRetry(v => v + 1)}>Retry bill</button>}</div>
  const invoice = bill.invoice || bill
  const config = { ...DEFAULT_BILL_TEMPLATE, ...invoice.billTemplate }
  const seller = invoice.seller || {}
  const patient = invoice.patient || {}
  const currencyCode = status?.currency || invoice.currency || 'INR'
  const money = value => value == null ? '—' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: currencyCode }).format(value)
  const items = invoice.items || []
  const summary = buildConsolidatedBillSummary(bill, status, { currency: currencyCode })
  const summaryRows = [
    { label: 'Medicine Subtotal', value: summary.medicineSubtotal },
    { label: 'Discount', value: summary.discount },
    { label: 'Taxable Amount', value: summary.taxableAmount },
    ...(config.showGst
      ? [{ label: 'GST (Consolidated)', detail: summary.taxSplitText, value: summary.gstAmount }]
      : []),
    ...(summary.roundOff ? [{ label: 'Round off', value: summary.roundOff }] : []),
    { label: 'Grand Total', value: summary.grandTotal, emphasis: true },
    { label: 'Paid', value: summary.paidAmount },
    { label: 'Balance', value: summary.balanceDue },
  ]
  async function download(openForPrint = false) {
    setError('')
    setBusy(true)
    try { await downloadBillInvoicePdf(billId, { openForPrint }) } catch (e) { setError(e.message || 'Could not download bill.') } finally { setBusy(false) }
  }
  return <article className={`medicine-receipt ${config.template === 'compact' ? 'is-compact' : ''}`} aria-label="Paid medicine bill">
    <header>{/^https:\/\//i.test(config.logoUrl) && <img src={config.logoUrl} alt="Pharmacy logo" referrerPolicy="no-referrer" />}<h2>{config.title}</h2><strong>{shown(seller.name)}</strong><p>{shown(seller.branchName)} · {shown(seller.address)}</p><p>Phone: {shown(seller.phone)} · Email: {shown(seller.email)}</p><p>GSTIN: {shown(seller.gstin)} · Drug licence: {shown(seller.licenseNumber)}</p></header>
    <p><strong>Bill ID: {shown(invoice.billId || bill.id || billId)}</strong> · Invoice: {shown(invoice.invoiceNumber)} · Date: {shown(invoice.issuedAt || bill.billDate)}</p>
    <p>Patient: {shown(patient.name)} · Patient ID: {shown(patient.id || bill.patientId)} · Prescription: {shown(invoice.prescriptionId)}</p>
    {config.showGender && <p>Age: {shown(patient.age)} · Gender: {shown(patient.gender)}</p>}
    {config.showPatientContact && <p>Phone: {shown(patient.phone)} · Address: {shown(patient.address)}</p>}
    <p>Prescriber: {shown(invoice.prescriberName)} · Pharmacist: {shown(invoice.pharmacistName)}</p>
    <div className="medicine-receipt-scroll"><table><thead><tr><th>Medicine</th>{config.showBatch && <><th>Batch / Expiry</th><th>HSN</th></>}<th>Qty / Unit</th><th>Rate</th><th>Discount</th><th>Amount</th></tr></thead><tbody>{items.map((item, index) => <tr key={item.id || index}><td>{shown(item.medicineName)}<small>{item.strength} {item.dosageForm}</small></td>{config.showBatch && <><td>{shown(item.batchNumber)} / {shown(item.expiryDate)}</td><td>{shown(item.hsnCode)}</td></>}<td>{shown(item.quantity)} {item.unit}</td><td>{money(item.rate)}</td><td>{money(item.discount)}</td><td>{money(itemBaseAmount(item))}</td></tr>)}</tbody></table></div>
    {!items.length && <p>Medicine details are unavailable. Retry or download the backend PDF.</p>}
    <dl className="medicine-receipt-summary">{summaryRows.map(({ label, detail, value, emphasis }) => <div key={label} className={emphasis ? 'is-grand-total' : undefined}><dt>{label}{detail ? <small className="medicine-receipt-tax-split">{detail}</small> : null}</dt><dd>{money(value)}</dd></div>)}</dl>
    <p>Payment: {shown(status.status)} · {(invoice.payments || []).map(p => `${shown(p.paymentMode)} (${shown(p.transactionId)})`).join(', ') || 'See payment history below'}</p>
    <p>{config.terms}</p><footer>{config.footer}</footer>
    {!bill.invoice && <p>Receipt uses available backend bill records. Extended identity, tax and template snapshots require the backend update; missing fields appear as —.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="medicine-receipt-actions no-print">
      <button type="button" onClick={() => download()} disabled={busy}>{busy ? 'Downloading…' : 'Download bill PDF'}</button>
      <button type="button" onClick={() => download(true)} disabled={busy}>Open PDF to print</button>
      <button type="button" onClick={() => window.print()} disabled={busy}>Print Bill</button>
    </div>
  </article>
}

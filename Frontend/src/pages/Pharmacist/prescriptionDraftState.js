export function isSubmittedDraft(record = {}) {
  const status = String(record.status ?? record.Status ?? '').trim().toLowerCase()
  return Boolean(record.submittedPrescriptionId || record.SubmittedPrescriptionId || record.prescriptionId || record.billId || record.invoiceId)
    || ['submitted', 'completed', 'dispensed', 'billed', 'paid', 'cancelled', 'canceled'].includes(status)
}

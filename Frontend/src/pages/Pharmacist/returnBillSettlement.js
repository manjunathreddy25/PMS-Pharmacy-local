function unwrap(response) { return response?.data?.bill ?? response?.data ?? response?.bill ?? response ?? {} }

export function assertReturnBillSettled(...responses) {
  const bills = responses.filter(Boolean).map(unwrap)
  const bill = bills.find(value => value.paymentStatus != null || value.PaymentStatus != null || value.status != null || value.Status != null)
  if (!bill) throw new Error('Payment settlement could not be verified. Refresh the bill before returning medicines.')
  const status = String(bill.paymentStatus ?? bill.PaymentStatus ?? bill.status ?? bill.Status ?? '').trim().toLowerCase().replace(/[\s_-]/g, '')
  if (!['paid', 'fullypaid', 'settled'].includes(status)) {
    throw new Error('This bill is not fully settled. Complete the outstanding payment before returning or restocking medicines.')
  }
  const outstanding = bill.outstandingAmount ?? bill.OutstandingAmount ?? bill.balanceDue ?? bill.BalanceDue ?? bill.dueAmount
  if (outstanding != null && (!Number.isFinite(Number(outstanding)) || Number(outstanding) > 0)) {
    throw new Error('This bill has an outstanding balance. Settle it before returning or restocking medicines.')
  }
  const paid = bill.paidAmount ?? bill.PaidAmount
  const total = bill.grandTotal ?? bill.GrandTotal ?? bill.totalAmount
  if (paid != null && total != null && (!Number.isFinite(Number(paid)) || !Number.isFinite(Number(total)) || Math.round(Number(paid) * 100) < Math.round(Number(total) * 100))) {
    throw new Error('Full bill payment has not been confirmed. Settle the bill before returning medicines.')
  }
  return bill
}

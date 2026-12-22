export function roundCurrency(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  return Math.round((num + Number.EPSILON) * 100) / 100
}

function toPaise(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  return Math.round(num * 100)
}

/**
 * Calculates a single consolidated GST bill summary across medicines that may
 * carry different GST percentages (including 0% / exempt items) and discounts.
 */
export function calculateConsolidatedMedicineGst(medicines = [], options = {}) {
  const {
    discount = 0,
    otherCharges = 0,
    igst = false,
  } = options

  const rows = Array.isArray(medicines) ? medicines : []
  const basePaise = rows.map((row) =>
    Math.round(Number(row?.quantity || 0) * Math.round(Number(row?.unitPrice ?? row?.rate ?? 0) * 100))
  )
  const subtotalPaise = basePaise.reduce((sum, paise) => sum + paise, 0)

  const hasExplicitLineDiscounts = rows.some((row) => Number(row?.discount || 0) > 0)
  const rawBillDiscountPaise = Math.max(0, toPaise(discount))
  const cappedBillDiscountPaise = Math.min(subtotalPaise, rawBillDiscountPaise)

  let lineDiscountPaise
  if (hasExplicitLineDiscounts) {
    lineDiscountPaise = rows.map((row, index) =>
      Math.min(basePaise[index], Math.max(0, toPaise(row?.discount || 0)))
    )
  } else if (cappedBillDiscountPaise > 0 && subtotalPaise > 0) {
    const positiveIndices = basePaise
      .map((paise, idx) => (paise > 0 ? idx : -1))
      .filter((idx) => idx >= 0)
    let allocated = 0
    lineDiscountPaise = basePaise.map((paise, index) => {
      if (paise <= 0) return 0
      if (index === positiveIndices[positiveIndices.length - 1]) {
        return Math.min(paise, Math.max(0, cappedBillDiscountPaise - allocated))
      }
      const share = Math.round((cappedBillDiscountPaise * paise) / subtotalPaise)
      const clamped = Math.min(paise, share)
      allocated += clamped
      return clamped
    })
  } else {
    lineDiscountPaise = basePaise.map(() => 0)
  }

  const lineTaxablePaise = basePaise.map((paise, index) => Math.max(0, paise - lineDiscountPaise[index]))
  const lineTaxPaise = rows.map((row, index) => {
    const rawRate = row?.gstRate ?? row?.GSTRate ?? row?.gstPercentage ?? row?.GSTPercentage ?? row?.taxRate ?? row?.TaxRate ?? row?.gst ?? row?.GST ?? 0
    const rate = Number(rawRate)
    const applicable = row?.gstApplicable === undefined ? rate > 0 : Boolean(row.gstApplicable)
    if (!applicable || !Number.isFinite(rate) || rate <= 0) return 0
    return Math.round((lineTaxablePaise[index] * rate) / 100)
  })

  const totalDiscountPaise = lineDiscountPaise.reduce((sum, p) => sum + p, 0)
  const taxablePaise = Math.max(0, subtotalPaise - totalDiscountPaise)
  const gstPaise = lineTaxPaise.reduce((sum, p) => sum + p, 0)
  const otherChargesPaise = Math.max(0, toPaise(otherCharges))
  const cgstPaise = igst ? 0 : Math.round(gstPaise / 2)
  const sgstPaise = igst ? 0 : gstPaise - cgstPaise
  const igstPaise = igst ? gstPaise : 0
  const grandTotalPaise = taxablePaise + gstPaise + otherChargesPaise

  return {
    quantity: rows.reduce((sum, row) => sum + Number(row?.quantity || 0), 0),
    medicineSubtotal: subtotalPaise / 100,
    discount: totalDiscountPaise / 100,
    taxableAmount: taxablePaise / 100,
    gstAmount: gstPaise / 100,
    cgstAmount: cgstPaise / 100,
    sgstAmount: sgstPaise / 100,
    igstAmount: igstPaise / 100,
    otherCharges: otherChargesPaise / 100,
    grandTotal: grandTotalPaise / 100,
    baseLines: basePaise.map((p) => p / 100),
    taxableLines: lineTaxablePaise.map((p) => p / 100),
    taxes: lineTaxPaise.map((p) => p / 100),
    lines: lineTaxablePaise.map((p, index) => (p + lineTaxPaise[index]) / 100),
  }
}

export function itemBaseAmount(item = {}) {
  if (item.taxableAmount != null && Number.isFinite(Number(item.taxableAmount))) {
    return roundCurrency(item.taxableAmount)
  }
  const rate = Number(item.rate ?? item.unitPrice ?? item.sellingPrice)
  const qty = Number(item.quantity)
  if (Number.isFinite(rate) && Number.isFinite(qty)) {
    const lineDiscount = Number.isFinite(Number(item.discount)) ? Number(item.discount) : 0
    return roundCurrency(Math.max(0, rate * qty - lineDiscount))
  }
  if (item.total != null && Number.isFinite(Number(item.total))) {
    return roundCurrency(item.total)
  }
  return null
}

/**
 * Builds a single consolidated bill summary from authoritative backend bill/invoice data.
 */
export function buildConsolidatedBillSummary(bill = {}, status = {}, options = {}) {
  const invoice = bill?.invoice || bill || {}
  const subTotalRaw = invoice.subTotal ?? invoice.subtotal ?? bill?.subTotal ?? bill?.subtotal
  const discountRaw = invoice.discount ?? bill?.discount
  const gstRaw = invoice.gstAmount ?? invoice.gst ?? bill?.gstAmount ?? bill?.gst
  const cgstRaw = invoice.cgstAmount ?? bill?.cgstAmount
  const sgstRaw = invoice.sgstAmount ?? bill?.sgstAmount
  const igstRaw = invoice.igstAmount ?? bill?.igstAmount
  const roundOffRaw = invoice.roundOff ?? bill?.roundOff
  const grandTotalRaw = status?.grandTotal ?? invoice.grandTotal ?? bill?.grandTotal ?? bill?.totalAmount
  const paidRaw = status?.paidAmount ?? invoice.paidAmount ?? bill?.paidAmount
  const balanceRaw = status?.balanceDue ?? invoice.balanceDue ?? bill?.balanceDue

  const medicineSubtotal = subTotalRaw != null && Number.isFinite(Number(subTotalRaw)) ? roundCurrency(subTotalRaw) : null
  const discount = discountRaw != null && Number.isFinite(Number(discountRaw)) ? roundCurrency(discountRaw) : 0
  const explicitTaxable = invoice.taxableAmount ?? bill?.taxableAmount
  const taxableAmount = explicitTaxable != null && Number.isFinite(Number(explicitTaxable))
    ? roundCurrency(explicitTaxable)
    : medicineSubtotal != null
      ? roundCurrency(Math.max(0, medicineSubtotal - discount))
      : null

  const gstAmount = gstRaw != null && Number.isFinite(Number(gstRaw)) ? roundCurrency(gstRaw) : null
  const cgstAmount = cgstRaw != null && Number.isFinite(Number(cgstRaw)) ? roundCurrency(cgstRaw) : 0
  const sgstAmount = sgstRaw != null && Number.isFinite(Number(sgstRaw)) ? roundCurrency(sgstRaw) : 0
  const igstAmount = igstRaw != null && Number.isFinite(Number(igstRaw)) ? roundCurrency(igstRaw) : 0
  const roundOff = roundOffRaw != null && Number.isFinite(Number(roundOffRaw)) ? roundCurrency(roundOffRaw) : 0
  const grandTotal = grandTotalRaw != null && Number.isFinite(Number(grandTotalRaw)) ? roundCurrency(grandTotalRaw) : null
  const paidAmount = paidRaw != null && Number.isFinite(Number(paidRaw)) ? roundCurrency(paidRaw) : null
  const balanceDue = balanceRaw != null && Number.isFinite(Number(balanceRaw)) ? roundCurrency(balanceRaw) : null

  const currencyCode = options.currency || status?.currency || invoice.currency || 'INR'
  const fmt = (value) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: currencyCode, maximumFractionDigits: 2 }).format(value)

  let taxSplitText = ''
  if (igstAmount > 0) {
    taxSplitText = `IGST ${fmt(igstAmount)}`
  } else if (cgstAmount > 0 || sgstAmount > 0) {
    taxSplitText = `CGST ${fmt(cgstAmount)} + SGST ${fmt(sgstAmount)}`
  }

  return {
    medicineSubtotal,
    discount,
    taxableAmount,
    gstAmount,
    cgstAmount,
    sgstAmount,
    igstAmount,
    taxSplitText,
    roundOff,
    grandTotal,
    paidAmount,
    balanceDue,
    hasSummary: medicineSubtotal != null || gstAmount != null || grandTotal != null,
  }
}

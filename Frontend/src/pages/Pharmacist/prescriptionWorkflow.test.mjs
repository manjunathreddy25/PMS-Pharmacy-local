import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  calculateConsolidatedMedicineGst,
  buildConsolidatedBillSummary,
  itemBaseAmount,
} from '../../components/billSummaryModel.js'
import {
  newPrescription,
  prescriptionPayload,
  prescriptionTotals,
  savedRecord,
  updateMedicine,
  validatePrescription,
  parsePrescriptionDispensePlan,
  dispensingDraftPayload,
  normalizeDispensingPatient,
  filterPatientMatches,
  extractPublicPatientId,
  validatePatientSelection,
  normalizeMedicineGst,
  normalizeMedicineOption,
  resolveDefaultGstRate,
  DEFAULT_PHARMACY_GST_RATE
} from './prescriptionModel.js'

function validDraft() {
  const draft = newPrescription()
  draft.patient.patientName = 'Example Patient'
  draft.patient.doctorName = 'Example Doctor'
  draft.patient.patientPhone = '9876543210'
  draft.medicines[0] = { ...draft.medicines[0], medicineName: 'Medicine A', strength: 'As prescribed', morning: '1', afternoon: '0', evening: '1', days: '5', quantity: '10', unitPrice: '10' }
  return draft
}

test('dose schedule changes calculate quantity without losing editable medicine details', () => {
  const draft = validDraft()
  assert.equal(updateMedicine(draft.medicines[0], 'days', '7').quantity, '14')
  assert.equal(updateMedicine(draft.medicines[0], 'morning', '.5').quantity, '8')
  assert.equal(updateMedicine(draft.medicines[0], 'quantity', '20').quantity, '20')
})

test('totals use line amounts rounded to currency precision', () => {
  assert.deepEqual(prescriptionTotals([{ quantity: '3', unitPrice: '.10' }, { quantity: '2', unitPrice: '.20' }]), { quantity: 5, amount: .70, lines: [.30, .40] })
})

test('manual prescription payload preserves patient details and all three dose times', () => {
  const draft = validDraft()
  const payload = prescriptionPayload(draft)
  assert.equal(payload.patientName, 'Example Patient')
  assert.equal(payload.medicines[0].dosage, '1-0-1')
  assert.equal(payload.medicines[0].morning, true)
  assert.equal(payload.medicines[0].afternoon, false)
  assert.equal(payload.medicines[0].evening, true)
  assert.equal(payload.medicines[0].days, 5)
  assert.equal(payload.medicines[0].quantity, 10)
  assert.equal(payload.photo, undefined)
  assert.equal(payload.prescriptionDate.length, 10)
})

test('API schedule flags are booleans while fractional and multiple doses remain in dosage', () => {
  const draft = validDraft()
  draft.medicines[0] = { ...draft.medicines[0], morning: '.5', afternoon: '', evening: '2' }
  const medicine = JSON.parse(JSON.stringify(prescriptionPayload(draft))).medicines[0]
  assert.equal(medicine.morning, true)
  assert.equal(medicine.afternoon, false)
  assert.equal(medicine.evening, true)
  assert.equal(medicine.dosage, '0.5-0-2')
  assert.equal(draft.medicines[0].morning, '.5')
})

test('patient, schedule, quantity, duration and price errors prevent checkout', () => {
  const draft = validDraft()
  assert.doesNotThrow(() => validatePrescription(draft))
  for (const [key, value] of [['morning', '-1'], ['days', '0'], ['quantity', '1.5'], ['unitPrice', '-2'], ['medicineName', '']]) {
    assert.throws(() => validatePrescription({ ...draft, medicines: [{ ...draft.medicines[0], [key]: value }] }))
  }
  assert.throws(() => validatePrescription({ ...draft, patient: { ...draft.patient, patientPhone: '123' } }))
})

test('only real server prescription and bill references advance checkout', () => {
  assert.equal(savedRecord({ data: { prescription: { id: 'rx-1' } } }, 'prescription').id, 'rx-1')
  assert.equal(savedRecord({ data: { billId: 42, totalAmount: 150 } }, 'bill').id, '42')
  assert.throws(() => savedRecord({ success: true }, 'prescription'), /did not return/)
})

test('parsePrescriptionDispensePlan maps actual backend prescriptionItemId and quantities', () => {
  const backendDetails = {
    prescriptionId: 101,
    status: 'Pending',
    medicines: [
      { prescriptionItemId: 501, medicineName: 'Amoxicillin 500mg', quantity: 15, dispensedQuantity: 0 },
      { prescriptionItemId: 502, medicineName: 'Paracetamol 650mg', quantity: 10, remainingQuantity: 10 }
    ]
  }
  const plan = parsePrescriptionDispensePlan(backendDetails)
  assert.equal(plan.isAlreadyDispensed, false)
  assert.equal(plan.itemsToDispense.length, 2)
  assert.deepEqual(plan.itemsToDispense, [
    { prescriptionItemId: 501, quantity: 15 },
    { prescriptionItemId: 502, quantity: 10 }
  ])
})

test('parsePrescriptionDispensePlan skips dispensing when prescription is already fully dispensed', () => {
  const fullyDispensedDetails = {
    prescriptionId: 102,
    status: 'Dispensed',
    medicines: [
      { prescriptionItemId: 503, medicineName: 'Azithromycin 500mg', quantity: 3, dispensedQuantity: 3 }
    ]
  }
  const plan = parsePrescriptionDispensePlan(fullyDispensedDetails)
  assert.equal(plan.isAlreadyDispensed, true)
  assert.equal(plan.itemsToDispense.length, 0)
})

test('parsePrescriptionDispensePlan handles partial dispensing and ignores already dispensed items', () => {
  const partialDetails = {
    prescriptionId: 103,
    status: 'PartiallyDispensed',
    medicines: [
      { prescriptionItemId: 601, quantity: 20, dispensedQuantity: 5 }, // 15 remaining
      { prescriptionItemId: 602, quantity: 10, dispensedQuantity: 10, status: 'Dispensed' } // 0 remaining, completed
    ]
  }
  const plan = parsePrescriptionDispensePlan(partialDetails)
  assert.equal(plan.isAlreadyDispensed, false)
  assert.equal(plan.itemsToDispense.length, 1)
  assert.deepEqual(plan.itemsToDispense, [
    { prescriptionItemId: 601, quantity: 15 }
  ])
})

test('dispensing to billing execution workflow halts on dispensing failure and skips billing', async () => {
  const calls = []
  const mockApi = {
    getDetails: async (rxId) => {
      calls.push(`GET details ${rxId}`)
      return {
        status: 'Pending',
        medicines: [{ prescriptionItemId: 701, quantity: 5 }]
      }
    },
    dispense: async (payload) => {
      calls.push(`POST dispense rx=${payload.prescriptionId}`)
      throw new Error('Insufficient stock for medicine item 701')
    },
    generateBill: async (payload) => {
      calls.push(`POST generate-bill rx=${payload.prescriptionId}`)
      return { id: 'bill-1', totalAmount: 100 }
    }
  }

  let errorThrown = null
  try {
    const rxId = 1
    const details = await mockApi.getDetails(rxId)
    const plan = parsePrescriptionDispensePlan(details)
    if (!plan.isAlreadyDispensed && plan.itemsToDispense.length > 0) {
      await mockApi.dispense({ prescriptionId: rxId, medicines: plan.itemsToDispense })
    }
    await mockApi.generateBill({ prescriptionId: rxId, discount: 0 })
  } catch (err) {
    errorThrown = err
  }

  assert.equal(errorThrown?.message, 'Insufficient stock for medicine item 701')
  assert.equal(calls.includes('POST generate-bill rx=1'), false)
  assert.deepEqual(calls, ['GET details 1', 'POST dispense rx=1'])
})

test('dispensing to billing execution workflow confirms dispensing before generating bill', async () => {
  const calls = []
  let rxStatus = 'Pending'

  const mockApi = {
    getDetails: async (rxId) => {
      calls.push(`GET details ${rxId}`)
      return {
        status: rxStatus,
        medicines: [{ prescriptionItemId: 801, quantity: 10 }]
      }
    },
    dispense: async (payload) => {
      calls.push(`POST dispense rx=${payload.prescriptionId} items=${payload.medicines.length}`)
      rxStatus = 'Dispensed'
      return { success: true, prescription: { status: 'Dispensed' } }
    },
    generateBill: async (payload) => {
      calls.push(`POST generate-bill rx=${payload.prescriptionId}`)
      return { id: 'bill-99', totalAmount: 250 }
    }
  }

  const rxId = 42
  const details = await mockApi.getDetails(rxId)
  const plan = parsePrescriptionDispensePlan(details)
  if (!plan.isAlreadyDispensed && plan.itemsToDispense.length > 0) {
    const res = await mockApi.dispense({ prescriptionId: rxId, medicines: plan.itemsToDispense })
    assert.equal(res.success, true)
  }
  const bill = await mockApi.generateBill({ prescriptionId: rxId, discount: 0 })

  assert.equal(bill.id, 'bill-99')
  assert.deepEqual(calls, [
    'GET details 42',
    'POST dispense rx=42 items=1',
    'POST generate-bill rx=42'
  ])
})

test('dispensing quantity validation supports 0-0-0 doses with manual quantity (e.g. 10 at 43.12)', () => {
  const draft = validDraft()
  draft.medicines[0] = {
    ...draft.medicines[0],
    medicineId: 101,
    medicineName: 'Special Medicine',
    strength: '500mg',
    morning: '0',
    afternoon: '0',
    evening: '0',
    days: '1',
    quantity: '10',
    unitPrice: '43.12'
  }

  // 1. Totals calculation
  const totals = prescriptionTotals(draft.medicines)
  assert.equal(totals.quantity, 10)
  assert.equal(totals.amount, 431.20)
  assert.deepEqual(totals.lines, [431.20])

  // 2. Draft validation does not throw
  assert.doesNotThrow(() => validatePrescription(draft))

  // 3. Draft payload creation produces exact effective quantity 10
  const payload = dispensingDraftPayload(draft, {
    availableMeds: [{ medicineId: 101, name: 'Special Medicine', strength: '500mg' }]
  })
  assert.equal(payload.medicines[0].medicineId, 101)
  assert.equal(payload.medicines[0].morning, 0)
  assert.equal(payload.medicines[0].afternoon, 0)
  assert.equal(payload.medicines[0].evening, 0)
  assert.equal(payload.medicines[0].durationDays, 1)
  assert.equal(payload.medicines[0].quantity, 10)
})

test('updating schedule preserves manual quantity when doses are zero, and auto-calculates when positive', () => {
  const row = {
    medicineName: 'Special Medicine',
    strength: '500mg',
    morning: '0',
    afternoon: '0',
    evening: '0',
    days: '1',
    quantity: '10',
    unitPrice: '43.12'
  }

  // Changing days when perDay is 0 preserves manual quantity
  const updatedDays = updateMedicine(row, 'days', '2')
  assert.equal(updatedDays.quantity, '10')

  // Changing morning to 1 triggers auto-calculation (1 per day * 2 days = 2)
  const updatedMorning = updateMedicine(updatedDays, 'morning', '1')
  assert.equal(updatedMorning.quantity, '2')

  // Manual adjustment overwrites auto-calculation
  const manualQty = updateMedicine(updatedMorning, 'quantity', '25')
  assert.equal(manualQty.quantity, '25')
})

test('quantity validation rejects invalid, zero, negative, fractional, and out-of-range quantities', () => {
  const draft = validDraft()
  const invalidQuantities = ['0', '-1', '1.5', '100001', '', 'abc']

  for (const qty of invalidQuantities) {
    const invalidDraft = {
      ...draft,
      medicines: [{ ...draft.medicines[0], medicineId: 101, morning: '0', afternoon: '0', evening: '0', days: '1', quantity: qty }]
    }
    assert.throws(
      () => validatePrescription(invalidDraft),
      /Enter valid days and quantity/
    )
    assert.throws(
      () => dispensingDraftPayload(invalidDraft, {
        availableMeds: [{ medicineId: 101, name: 'Medicine A', strength: 'As prescribed' }]
      })
    )
  }
})

test('normalizeDispensingPatient retains PharmacyPatientId and normalizes phone, age, gender', () => {
  const norm = normalizeDispensingPatient({
    id: 14,
    name: 'Ravi Kumar',
    phoneNumber: '+91 98765-43210',
    age: 34,
    gender: 'Male',
  })
  assert.deepEqual(norm, {
    id: '14',
    patientId: '14',
    name: 'Ravi Kumar',
    patientName: 'Ravi Kumar',
    phoneNumber: '9876543210',
    patientPhone: '9876543210',
    age: '34',
    patientAge: '34',
    gender: 'Male',
    patientGender: 'Male',
    patientCode: '',
  })

  assert.equal(normalizeDispensingPatient({ id: 0, name: 'Bad' }), null)
  assert.equal(normalizeDispensingPatient({ id: 'PH-1-2', name: 'Bad' }), null)
  assert.equal(normalizeDispensingPatient({ id: 5, name: '' }), null)
})

test('filterPatientMatches searches by patient name, ID, or phone number', () => {
  const patients = [
    normalizeDispensingPatient({ id: 3, name: 'Ananya Rao', phoneNumber: '9988776655', age: 29, gender: 'Female' }),
    normalizeDispensingPatient({ id: 12, name: 'Vikram Singh', phoneNumber: '9123456789', age: 45, gender: 'Male' }),
  ]
  assert.equal(filterPatientMatches('#3', patients)[0].id, '3')
  assert.equal(filterPatientMatches('91234', patients)[0].id, '12')
  assert.equal(filterPatientMatches('ananya', patients)[0].id, '3')
})

test('extractPublicPatientId prefers publicPatientId and rejects non-numeric or internal fallback ids', () => {
  assert.equal(extractPublicPatientId({ publicPatientId: 7, patient: { id: 999 } }), '7')
  assert.equal(extractPublicPatientId({ publicPatientId: null, patient: { id: 999 } }), '')
  assert.equal(extractPublicPatientId({ patientId: 'PH-1-7' }), '')
  assert.equal(extractPublicPatientId({ patientId: 0 }), '')
  assert.equal(extractPublicPatientId({ patientId: 22 }), '22')
})

test('validatePatientSelection and dispensingDraftPayload enforce required selection when configured and allow new walk-in patients otherwise', () => {
  for (const emptyId of ['', null, undefined, '   ', 'null', 'undefined']) {
    const draft = validDraft()
    draft.patient.patientId = emptyId
    assert.throws(
      () => validatePatientSelection(draft.patient, { requirePatientId: true }),
      /Please select a patient\./
    )
    assert.throws(
      () => dispensingDraftPayload(draft, {
        patientOnly: true,
        requirePatientId: true,
        availableMeds: [{ medicineId: 101, name: 'Medicine A', strength: 'As prescribed' }]
      }),
      /Please select a patient\./
    )

    // Without requirePatientId, walk-in patients with valid name/phone/doctor produce patientId: null
    const walkInPayload = dispensingDraftPayload(draft, {
      patientOnly: true,
      availableMeds: [{ medicineId: 101, name: 'Medicine A', strength: 'As prescribed' }]
    })
    assert.equal(walkInPayload.patientId, null)
  }

  const noNameDraft = validDraft()
  noNameDraft.patient.patientName = ''
  noNameDraft.patient.patientId = '5'
  assert.throws(() => validatePatientSelection(noNameDraft.patient), /Please select a patient\./)

  const invalidIdDraft = validDraft()
  invalidIdDraft.patient.patientId = 'PH-1-5'
  assert.throws(() => validatePatientSelection(invalidIdDraft.patient), /Patient ID must be a whole number/)

  const validPatientDraft = validDraft()
  validPatientDraft.patient.patientId = '5'
  const payload = dispensingDraftPayload(validPatientDraft, {
    requirePatientId: true,
    availableMeds: [{ medicineId: 101, name: 'Medicine A', strength: 'As prescribed' }]
  })
  assert.equal(payload.patientId, 5)
  assert.equal(payload.patientName, 'Example Patient')
})

test('automatic GST normalization applies default or configured rate while preserving explicit opt-outs', () => {
  assert.equal(DEFAULT_PHARMACY_GST_RATE, 18)
  assert.deepEqual(
    normalizeMedicineGst({ name: 'Aceclofenac 100 mg V5', sellingPrice: 89.52 }, 18),
    { gstApplicable: true, gstRate: '18' }
  )
  assert.deepEqual(
    normalizeMedicineGst({ name: 'Custom 5%', gstRate: 5 }, 18),
    { gstApplicable: true, gstRate: '5' }
  )
  assert.deepEqual(
    normalizeMedicineGst({ name: 'Zero GST Exempt', gstRate: 0 }, 18),
    { gstApplicable: false, gstRate: '0' }
  )
  assert.deepEqual(
    normalizeMedicineGst({ name: 'Opted out', gstApplicable: false, gstRate: 0 }, 18),
    { gstApplicable: false, gstRate: '0' }
  )

  const catalogOption = normalizeMedicineOption({ medicineId: 77, name: 'Aceclofenac 100 mg V5', strength: '100 mg', sellingPrice: 89.52 })
  assert.deepEqual(normalizeMedicineGst(catalogOption, 18), { gstApplicable: true, gstRate: '18' })
  const zeroCatalogOption = normalizeMedicineOption({ medicineId: 78, name: 'Exempt Syrup', sellingPrice: 50, gst: 0 })
  assert.deepEqual(normalizeMedicineGst(zeroCatalogOption, 18), { gstApplicable: false, gstRate: '0' })

  const totals = prescriptionTotals([{ quantity: '1', unitPrice: '89.52', gstApplicable: true, gstRate: '18' }], { includeTaxBreakdown: true })
  assert.equal(totals.subtotal, 89.52)
  assert.equal(totals.taxableAmount, 89.52)
  assert.equal(totals.gst, 16.11)
  assert.equal(totals.amount, 105.63)

  const origSessionStorage = globalThis.sessionStorage
  try {
    const store = new Map([
      ['pharmacistAssignment', JSON.stringify({ pharmacyId: 10 })],
      ['pharmacySettings_pharmacy_10', JSON.stringify({ taxGSTRate: 12 })],
    ])
    globalThis.sessionStorage = {
      getItem: (key) => store.get(key) ?? null,
    }
    assert.equal(resolveDefaultGstRate(), 12)
  } finally {
    globalThis.sessionStorage = origSessionStorage
  }
})

test('consolidated GST calculation handles single rate, multi-rate, discounts, exempt items, CGST/SGST, and IGST', () => {
  // 1. Multiple medicines with the same GST rate
  const sameRate = calculateConsolidatedMedicineGst([
    { quantity: 2, unitPrice: 100, gstApplicable: true, gstRate: 12 },
    { quantity: 1, unitPrice: 50, gstApplicable: true, gstRate: 12 },
  ])
  assert.equal(sameRate.medicineSubtotal, 250)
  assert.equal(sameRate.taxableAmount, 250)
  assert.equal(sameRate.gstAmount, 30)
  assert.equal(sameRate.cgstAmount, 15)
  assert.equal(sameRate.sgstAmount, 15)
  assert.equal(sameRate.igstAmount, 0)
  assert.equal(sameRate.grandTotal, 280)

  // 2. Medicines with different GST rates + zero-GST exempt item (no arbitrary single % applied)
  const mixed = calculateConsolidatedMedicineGst([
    { quantity: 1, unitPrice: 200, gstApplicable: true, gstRate: 5 },
    { quantity: 1, unitPrice: 100, gstApplicable: true, gstRate: 18 },
    { quantity: 1, unitPrice: 100, gstApplicable: false, gstRate: 0 },
  ])
  assert.equal(mixed.medicineSubtotal, 400)
  assert.equal(mixed.taxableAmount, 400)
  assert.equal(mixed.gstAmount, 28) // 10 + 18 + 0
  assert.deepEqual(mixed.baseLines, [200, 100, 100])
  assert.equal(mixed.grandTotal, 428)

  // 3. Discounted bill matching prompt example (1000 - 50 = 950 taxable, 10% = 95 GST, 1045 total)
  const discounted = calculateConsolidatedMedicineGst(
    [{ quantity: 10, unitPrice: 100, gstApplicable: true, gstRate: 10 }],
    { discount: 50 }
  )
  assert.equal(discounted.medicineSubtotal, 1000)
  assert.equal(discounted.discount, 50)
  assert.equal(discounted.taxableAmount, 950)
  assert.equal(discounted.gstAmount, 95)
  assert.equal(discounted.cgstAmount, 47.5)
  assert.equal(discounted.sgstAmount, 47.5)
  assert.equal(discounted.grandTotal, 1045)

  // 4. IGST mode puts full consolidated GST into IGST and leaves CGST/SGST 0
  const igstBill = calculateConsolidatedMedicineGst(
    [{ quantity: 1, unitPrice: 1000, gstApplicable: true, gstRate: 18 }],
    { igst: true }
  )
  assert.equal(igstBill.gstAmount, 180)
  assert.equal(igstBill.igstAmount, 180)
  assert.equal(igstBill.cgstAmount, 0)
  assert.equal(igstBill.sgstAmount, 0)
  assert.equal(igstBill.grandTotal, 1180)

  // 5. Receipt / bill summary helper reuses authoritative backend totals and derives taxable amount cleanly
  const receiptSummary = buildConsolidatedBillSummary({
    invoice: {
      subTotal: 1000,
      discount: 50,
      cgstAmount: 47.5,
      sgstAmount: 47.5,
      igstAmount: 0,
      gstAmount: 95,
      grandTotal: 1045,
    },
  }, { grandTotal: 1045, paidAmount: 1045, balanceDue: 0 })
  assert.equal(receiptSummary.medicineSubtotal, 1000)
  assert.equal(receiptSummary.discount, 50)
  assert.equal(receiptSummary.taxableAmount, 950)
  assert.equal(receiptSummary.gstAmount, 95)
  assert.equal(receiptSummary.taxSplitText.includes('CGST') && receiptSummary.taxSplitText.includes('SGST'), true)
  assert.equal(receiptSummary.grandTotal, 1045)

  assert.equal(itemBaseAmount({ rate: 100, quantity: 2, discount: 10, total: 228 }), 190)
})




import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSubmittedDraft } from './prescriptionDraftState.js'

test('unfinished drafts remain editable while submitted or linked records cannot be restored for editing', () => {
  assert.equal(isSubmittedDraft({ status: 'Draft', submittedPrescriptionId: null }), false)
  assert.equal(isSubmittedDraft({ status: ' submitted ' }), true)
  assert.equal(isSubmittedDraft({ status: 'Draft', submittedPrescriptionId: 42 }), true)
  assert.equal(isSubmittedDraft({ Status: 'Completed' }), true)
  assert.equal(isSubmittedDraft({ billId: 17 }), true)
  assert.equal(isSubmittedDraft({ prescriptionId: 23 }), true)
  assert.equal(isSubmittedDraft({ status: 'Cancelled' }), true)
})

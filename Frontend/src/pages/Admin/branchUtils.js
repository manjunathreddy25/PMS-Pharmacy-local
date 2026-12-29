function readStoredValue(key) {
  if (typeof sessionStorage === 'undefined' && typeof localStorage === 'undefined') return null
  const value =
    (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(key) : null) ||
    (typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null)
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

export const branchIdOf = (branch) =>
  branch?._id ?? branch?.id ?? branch?.Id ?? branch?.branchId ?? branch?.BranchId

export const branchNameOf = (branch) =>
  branch?.name || branch?.Name || branch?.branchName || branch?.BranchName || '-'

export const branchStatusOf = (branch) => {
  const value = branch?.status ?? branch?.Status ?? branch?.isActive ?? branch?.IsActive
  if (typeof value === 'boolean') return value ? 'Active' : 'Inactive'
  return value || 'Active'
}

export const isActiveBranch = (branch) =>
  String(branchStatusOf(branch)).toLowerCase() === 'active'

export const isDeletedBranchRecord = (branch) =>
  Boolean(
    branch?.isDeleted ||
    branch?.IsDeleted ||
    branch?.deletedAt ||
    branch?.DeletedAt ||
    branch?.deletedOn ||
    branch?.DeletedOn
  )

export const isDefaultOwnerPharmacy = (name) =>
  String(name || '').trim().toLowerCase() === 'goutham pharmacy'

export function extractBranchesList(response) {
  if (Array.isArray(response)) return response
  if (!response || typeof response !== 'object') return []
  const data = response?.data ?? response?.Data ?? response
  if (Array.isArray(data)) return data
  const candidateKeys = ['branches', 'Branches', 'items', 'Items', 'results', 'Results', 'records', 'Records', 'data', 'Data']
  for (const key of candidateKeys) {
    if (Array.isArray(data?.[key])) return data[key]
    if (Array.isArray(response?.[key])) return response[key]
  }
  return []
}

export function buildMainBranchRecord(settings = {}) {
  const assignment = readStoredValue('pharmacyAdminAssignment') || {}
  const user = readStoredValue('pharmacyAdminUser') || {}
  const activePharmacyId = String(
    (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('workingPharmacyId') : null) ||
    (typeof localStorage !== 'undefined' ? localStorage.getItem('workingPharmacyId') : null) ||
    ''
  )
  const isAssigned = Boolean(assignment?.isPharmacyAssigned || user?.isPharmacyAssigned || activePharmacyId)
  if (!isAssigned) return null

  const name = assignment.pharmacyName || user.pharmacyName || settings.pharmacyName || ''
  if (!name || isDefaultOwnerPharmacy(name)) return null

  const branchId = assignment.branchId || assignment.mainBranchId || ''
  const phone = assignment.pharmacyContactNumber || assignment.phone || assignment.mobileNumber || user.phone || ''
  const email = assignment.pharmacyEmail || assignment.email || user.email || ''
  const address = assignment.pharmacyAddress || assignment.address || ''

  return {
    id: String(branchId),
    branchId: String(branchId),
    name,
    branchName: name,
    phone,
    email,
    address,
    city: assignment.city || '',
    district: assignment.district || '',
    state: assignment.state || '',
    country: assignment.country || 'India',
    postalCode: assignment.postalCode || '',
    status: 'Active',
    isMainBranch: true,
  }
}

export function isMainBranchRecord(branch, mainBranch) {
  if (!branch) return false
  if (branch.isMainBranch === false || branch.IsMainBranch === false || branch.isSubBranch === true) return false
  if (branch.isMainBranch === true || branch.IsMainBranch === true) return true
  const bName = String(branchNameOf(branch) || '').trim().toLowerCase()
  if (bName.includes('sub branch') || bName.includes('sub-branch')) return false
  if (bName.includes('main branch')) return true
  if (mainBranch) {
    const mName = String(branchNameOf(mainBranch) || '')
      .trim()
      .toLowerCase()
      .replace(/\s*-\s*main\s*branch/i, '')
    const bId = branchIdOf(branch)
    const mId = branchIdOf(mainBranch)
    if (mName && bName === mName && ((mId !== undefined && mId !== '' && String(bId) === String(mId)) || Number(bId) === 1)) {
      return true
    }
  }
  return false
}

function readTextField(branch, keys) {
  if (!branch || typeof branch !== 'object') return '-'
  for (const key of keys) {
    const value = String(branch[key] ?? '').trim()
    if (value) return value
  }
  return '-'
}

function dedupeBranches(branches) {
  const seenIds = new Set()
  const unique = []
  for (const branch of branches) {
    if (!branch || typeof branch !== 'object') continue
    const rawId = branchIdOf(branch)
    const idKey = rawId !== undefined && rawId !== null && String(rawId).trim() !== '' ? String(rawId).trim() : ''
    if (idKey) {
      if (seenIds.has(idKey)) continue
      seenIds.add(idKey)
    }
    unique.push(branch)
  }
  return unique
}

export function resolveDisplayBranches(rawBranches, mainBranch = null) {
  const sourceList = Array.isArray(rawBranches) ? rawBranches : []
  const validBranches = dedupeBranches(sourceList.filter((branch) => branch && !isDeletedBranchRecord(branch)))

  // 1. Detect if the backend branch list already includes the Main Branch record
  const backendMain = validBranches.find((branch) => isMainBranchRecord(branch, mainBranch))
  const backendMainName = backendMain ? branchNameOf(backendMain) : '-'
  const fallbackMainName = mainBranch ? branchNameOf(mainBranch) : '-'
  const preferredMainName = (fallbackMainName && fallbackMainName !== '-' ? fallbackMainName : backendMainName)
    .replace(/\s*-\s*main\s+branch/i, '')

  const resolvedMain = backendMain
    ? {
        ...(mainBranch || {}),
        ...backendMain,
        isMainBranch: true,
        name: preferredMainName,
        branchName: preferredMainName,
        phone:
          readTextField(backendMain, ['phone', 'Phone', 'phoneNumber', 'PhoneNumber']) !== '-'
            ? readTextField(backendMain, ['phone', 'Phone', 'phoneNumber', 'PhoneNumber'])
            : (mainBranch?.phone || ''),
        email:
          readTextField(backendMain, ['email', 'Email', 'emailAddress', 'EmailAddress']) !== '-'
            ? readTextField(backendMain, ['email', 'Email', 'emailAddress', 'EmailAddress'])
            : (mainBranch?.email || ''),
        address: backendMain.address || backendMain.Address || mainBranch?.address || '',
        city: backendMain.city || backendMain.City || mainBranch?.city || '',
        district: backendMain.district || backendMain.District || mainBranch?.district || '',
        state: backendMain.state || backendMain.State || mainBranch?.state || '',
        country: backendMain.country || backendMain.Country || mainBranch?.country || 'India',
        postalCode: backendMain.postalCode || backendMain.PostalCode || backendMain.pincode || mainBranch?.postalCode || '',
      }
    : (mainBranch && !isDeletedBranchRecord(mainBranch) ? mainBranch : null)

  // 2. Keep only unique non-main sub-branches (never double-counting the main branch)
  const resolvedMainId = resolvedMain ? String(branchIdOf(resolvedMain) ?? '').trim() : ''
  const subBranches = validBranches.filter((branch) => {
    if (backendMain && branch === backendMain) return false
    if (isMainBranchRecord(branch, resolvedMain)) return false
    const bId = String(branchIdOf(branch) ?? '').trim()
    if (resolvedMainId && bId && bId === resolvedMainId) return false
    return true
  })

  return resolvedMain ? [resolvedMain, ...subBranches] : subBranches
}

export function countDisplayBranches(rawBranches, mainBranch = null) {
  return resolveDisplayBranches(rawBranches, mainBranch).length
}

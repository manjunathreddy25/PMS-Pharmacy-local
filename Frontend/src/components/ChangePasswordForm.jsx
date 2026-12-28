import { useState } from 'react'
import {
  FaCheckCircle as LuCheckCircle,
  FaCircle as LuCircle,
  FaEye as LuEye,
  FaEyeSlash as LuEyeOff,
  FaKey as LuKeyRound,
  FaLock as LuLock,
  FaShieldAlt as LuShieldCheck,
} from 'react-icons/fa'
import { useToast } from './ToastProvider'
import {
  changePharmacyAdminPassword,
  changeSignedInPharmacistPassword,
  changeSuperAdminPassword,
} from '../config/api'
import './ChangePasswordForm.css'

const MAX_PASSWORD_LENGTH = 32

function getPasswordStrength(password) {
  if (!password) return { score: 0, label: 'Not entered', tone: 'empty' }
  const checks = [
    password.length >= 8,
    /[A-Z]/.test(password),
    /[a-z]/.test(password),
    /[0-9]/.test(password),
    /[^A-Za-z0-9]/.test(password),
  ]
  const passed = checks.filter(Boolean).length
  if (passed <= 2) return { score: passed, label: 'Weak', tone: 'weak' }
  if (passed === 3) return { score: passed, label: 'Fair', tone: 'fair' }
  if (passed === 4) return { score: passed, label: 'Good', tone: 'good' }
  return { score: passed, label: 'Strong', tone: 'strong' }
}

export default function ChangePasswordForm({
  roleType = 'super-admin',
  variant = 'profile',
  submitLabel = 'Update Password',
  submittingLabel = 'Updating Password...',
  showHeader = true,
  showStrengthIndicator = true,
  headerTitle = 'Hospital Security Credentials',
  headerSubtitle = 'Update access key with HIPAA & NABH compliant standards',
  headerBadge = 'Encrypted Hospital Vault',
}) {
  const { showToast } = useToast()
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' })
  const [errors, setErrors] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' })
  const [submitted, setSubmitted] = useState(false)
  const [loading, setLoading] = useState(false)
  const [apiFeedback, setApiFeedback] = useState({ type: '', text: '' })
  const [showCurrentPassword, setShowCurrentPassword] = useState(false)
  const [showNewPassword, setShowNewPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)

  const isPharmacyAdmin = roleType === 'pharmacy-admin'
  const isPharmacist = roleType === 'pharmacist'

  const hasMinLength = form.newPassword.length >= 8 && form.newPassword.length <= MAX_PASSWORD_LENGTH
  const hasUpper = /[A-Z]/.test(form.newPassword)
  const hasLower = /[a-z]/.test(form.newPassword)
  const hasNumber = /[0-9]/.test(form.newPassword)
  const hasSpecial = /[^A-Za-z0-9]/.test(form.newPassword)
  const strength = getPasswordStrength(form.newPassword)
  const passwordsMatch = Boolean(form.newPassword && form.confirmPassword && form.newPassword === form.confirmPassword)
  const formClassName = variant === 'settings' ? 'pharm-security-form' : 'profile-form-hospital'

  function validateField(fieldName, value, compareValue = '') {
    if (!value) return 'Please fill the box.'
    if (fieldName === 'newPassword') {
      if (value.length < 8) return 'Password must be at least 8 characters.'
      if (value.length > MAX_PASSWORD_LENGTH) return `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`
      if (!/[A-Z]/.test(value)) return 'At least 1 uppercase letter.'
      if (!/[a-z]/.test(value)) return 'At least 1 lowercase letter.'
      if (!/[0-9]/.test(value)) return 'At least 1 number.'
      if (!/[^A-Za-z0-9]/.test(value)) return 'At least 1 special character.'
    }
    if (fieldName === 'confirmPassword' && value !== compareValue) {
      return 'Passwords do not match.'
    }
    return ''
  }

  async function updatePassword(event) {
    event.preventDefault()
    setSubmitted(true)
    setApiFeedback({ type: '', text: '' })

    const curErr = validateField('currentPassword', form.currentPassword)
    const newErr = validateField('newPassword', form.newPassword)
    const confErr = validateField('confirmPassword', form.confirmPassword, form.newPassword)

    setErrors({
      currentPassword: curErr,
      newPassword: newErr,
      confirmPassword: confErr,
    })

    if (curErr || newErr || confErr) {
      return
    }

    setLoading(true)
    try {
      const activeRole = isPharmacist
        ? 'pharmacist'
        : isPharmacyAdmin
        ? 'pharmacy-admin'
        : (sessionStorage.getItem('superAdminToken') || localStorage.getItem('superAdminToken') || roleType === 'super-admin')
        ? 'super-admin'
        : (sessionStorage.getItem('pharmacyAdminToken') || localStorage.getItem('pharmacyAdminToken'))
        ? 'pharmacy-admin'
        : (sessionStorage.getItem('pharmacistToken') || localStorage.getItem('pharmacistToken'))
        ? 'pharmacist'
        : 'super-admin'

      const changePassword = activeRole === 'pharmacist'
        ? changeSignedInPharmacistPassword
        : activeRole === 'pharmacy-admin'
        ? changePharmacyAdminPassword
        : changeSuperAdminPassword

      const response = await changePassword({
        currentPassword: form.currentPassword.trim(),
        newPassword: form.newPassword.trim(),
      })
      const successMsg = response?.message || 'Password changed successfully.'
      setApiFeedback({ type: 'success', text: successMsg })
      showToast(successMsg)
      setForm({ currentPassword: '', newPassword: '', confirmPassword: '' })
      setSubmitted(false)
      setErrors({ currentPassword: '', newPassword: '', confirmPassword: '' })
    } catch (error) {
      const errorMsg = error?.message || 'Failed to update password. Please verify your current password.'
      setApiFeedback({ type: 'error', text: errorMsg })
      showToast(errorMsg, 'error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <form onSubmit={updatePassword} noValidate className={formClassName}>
      {showHeader ? (
        <div className="profile-panel-header">
          <div className="profile-panel-title-wrap">
            <div className="profile-panel-icon-badge badge--security"><LuKeyRound size={20} /></div>
            <div>
              <h3>{headerTitle}</h3>
              <p>{headerSubtitle}</p>
            </div>
          </div>
          {headerBadge ? (
            <span className="profile-security-badge"><LuShieldCheck size={13} /> {headerBadge}</span>
          ) : null}
        </div>
      ) : null}

      <label className="profile-field-label">
        <span className="field-label-text"><LuKeyRound size={14} className="field-label-icon" /> Current Password</span>
        <div className="profile-password-field">
          <input
            type={showCurrentPassword ? 'text' : 'password'}
            value={form.currentPassword}
            minLength={8}
            maxLength={MAX_PASSWORD_LENGTH}
            required
            aria-invalid={Boolean(submitted && errors.currentPassword)}
            placeholder="Enter current password..."
            autoComplete="current-password"
            onChange={(event) => {
              const val = event.target.value
              setForm((prev) => ({ ...prev, currentPassword: val }))
              if (submitted) {
                setErrors((prev) => ({ ...prev, currentPassword: validateField('currentPassword', val) }))
              }
            }}
          />
          <button
            type="button"
            className="profile-password-toggle profile-lens-toggle"
            onClick={() => setShowCurrentPassword((prev) => !prev)}
            aria-pressed={showCurrentPassword}
            aria-label={showCurrentPassword ? 'Hide current password' : 'Show current password'}
            title={showCurrentPassword ? 'Hide password' : 'Show password'}
          >
            <span className="profile-lens-rim">
              {showCurrentPassword ? <LuEye size={16} /> : <LuEyeOff size={16} />}
            </span>
          </button>
        </div>
        {submitted && errors.currentPassword ? <span className="field-error-msg">{errors.currentPassword}</span> : null}
      </label>

      <label className="profile-field-label">
        <span className="field-label-text"><LuKeyRound size={14} className="field-label-icon" /> New Password</span>
        <div className="profile-password-field">
          <input
            type={showNewPassword ? 'text' : 'password'}
            value={form.newPassword}
            minLength={8}
            maxLength={MAX_PASSWORD_LENGTH}
            required
            aria-invalid={Boolean(submitted && errors.newPassword)}
            placeholder="Enter strong new password..."
            autoComplete="new-password"
            onChange={(event) => {
              const val = event.target.value
              setForm((prev) => ({ ...prev, newPassword: val }))
              if (submitted) {
                setErrors((prev) => ({
                  ...prev,
                  newPassword: validateField('newPassword', val),
                  confirmPassword: validateField('confirmPassword', prev.confirmPassword, val),
                }))
              }
            }}
          />
          <button
            type="button"
            className="profile-password-toggle profile-lens-toggle"
            onClick={() => setShowNewPassword((prev) => !prev)}
            aria-pressed={showNewPassword}
            aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
            title={showNewPassword ? 'Hide password' : 'Show password'}
          >
            <span className="profile-lens-rim">
              {showNewPassword ? <LuEye size={16} /> : <LuEyeOff size={16} />}
            </span>
          </button>
        </div>
        {submitted && errors.newPassword ? <span className="field-error-msg">{errors.newPassword}</span> : null}

        {showStrengthIndicator ? (
          <div className="pharm-password-strength" aria-live="polite">
            <div className="pharm-password-strength-head">
              <span>Password Strength</span>
              <strong className={`pharm-password-strength-badge is-${strength.tone}`}>{strength.label}</strong>
            </div>
            <div className="pharm-password-strength-track" role="progressbar" aria-valuemin={0} aria-valuemax={5} aria-valuenow={strength.score}>
              <span className={`pharm-password-strength-fill is-${strength.tone}`} style={{ width: `${(strength.score / 5) * 100}%` }} />
            </div>
          </div>
        ) : null}

        <ul className="profile-password-requirements" aria-label="Password requirements">
          <li className={hasMinLength ? 'met' : ''}>
            <span className={`requirement-vital-indicator ${hasMinLength ? 'met' : ''}`}>
              {hasMinLength ? <LuCheckCircle size={15} /> : <LuCircle size={15} />}
            </span>
            <span>8–32 characters</span>
          </li>
          <li className={hasUpper ? 'met' : ''}>
            <span className={`requirement-vital-indicator ${hasUpper ? 'met' : ''}`}>
              {hasUpper ? <LuCheckCircle size={15} /> : <LuCircle size={15} />}
            </span>
            <span>At least 1 uppercase letter (A-Z)</span>
          </li>
          <li className={hasLower ? 'met' : ''}>
            <span className={`requirement-vital-indicator ${hasLower ? 'met' : ''}`}>
              {hasLower ? <LuCheckCircle size={15} /> : <LuCircle size={15} />}
            </span>
            <span>At least 1 lowercase letter (a-z)</span>
          </li>
          <li className={hasNumber ? 'met' : ''}>
            <span className={`requirement-vital-indicator ${hasNumber ? 'met' : ''}`}>
              {hasNumber ? <LuCheckCircle size={15} /> : <LuCircle size={15} />}
            </span>
            <span>At least 1 number (0-9)</span>
          </li>
          <li className={hasSpecial ? 'met' : ''}>
            <span className={`requirement-vital-indicator ${hasSpecial ? 'met' : ''}`}>
              {hasSpecial ? <LuCheckCircle size={15} /> : <LuCircle size={15} />}
            </span>
            <span>At least 1 special character (@, #, $, %, etc.)</span>
          </li>
        </ul>
      </label>

      <label className="profile-field-label">
        <span className="field-label-text"><LuKeyRound size={14} className="field-label-icon" /> Confirm Password</span>
        <div className="profile-password-field">
          <input
            type={showConfirmPassword ? 'text' : 'password'}
            value={form.confirmPassword}
            minLength={8}
            maxLength={MAX_PASSWORD_LENGTH}
            required
            aria-invalid={Boolean(submitted && errors.confirmPassword)}
            placeholder="Confirm new password..."
            autoComplete="new-password"
            onChange={(event) => {
              const val = event.target.value
              setForm((prev) => ({ ...prev, confirmPassword: val }))
              if (submitted) {
                setErrors((prev) => ({ ...prev, confirmPassword: validateField('confirmPassword', val, prev.newPassword) }))
              }
            }}
          />
          <button
            type="button"
            className="profile-password-toggle profile-lens-toggle"
            onClick={() => setShowConfirmPassword((prev) => !prev)}
            aria-pressed={showConfirmPassword}
            aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
            title={showConfirmPassword ? 'Hide password' : 'Show password'}
          >
            <span className="profile-lens-rim">
              {showConfirmPassword ? <LuEye size={16} /> : <LuEyeOff size={16} />}
            </span>
          </button>
        </div>
        {submitted && errors.confirmPassword ? (
          <span className="field-error-msg">{errors.confirmPassword}</span>
        ) : passwordsMatch ? (
          <span className="field-match-msg"><LuCheckCircle size={13} /> Passwords match</span>
        ) : null}
      </label>

      {apiFeedback.text ? (
        <div
          className={`pharm-settings-feedback ${apiFeedback.type === 'error' ? 'is-error' : 'is-success'}`}
          role={apiFeedback.type === 'error' ? 'alert' : 'status'}
        >
          {apiFeedback.text}
        </div>
      ) : null}

      <div className="profile-form-actions">
        <button
          type="button"
          className="profile-cancel-btn"
          onClick={() => {
            setForm({ currentPassword: '', newPassword: '', confirmPassword: '' })
            setErrors({ currentPassword: '', newPassword: '', confirmPassword: '' })
            setApiFeedback({ type: '', text: '' })
            setSubmitted(false)
          }}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="profile-save"
          disabled={loading}
          title={submitLabel}
        >
          <LuLock size={16} />
          <span>{loading ? submittingLabel : submitLabel}</span>
        </button>
      </div>
    </form>
  )
}

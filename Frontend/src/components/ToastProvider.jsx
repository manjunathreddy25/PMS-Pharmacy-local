import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import './ToastProvider.css'

const ToastContext = createContext(null)

function createToastId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID()
  }

  return `toast-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function isBackendUnavailableError(message) {
  return /cannot connect to the backend|server is offline|server is unavailable|current backend environment|ngrok|bad gateway|service unavailable|gateway timeout|failed to fetch|network error/i.test(String(message || ''))
}

const BACKEND_UNAVAILABLE_MESSAGE = 'The backend server is offline or unavailable. Please start the server and try again.'

function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([])

  const removeToast = useCallback((id) => {
    setToasts((currentToasts) => currentToasts.filter((toast) => toast.id !== id))
  }, [])

  const showToast = useCallback((message, type = 'success', title) => {
    const id = createToastId()
    const backendUnavailable = type === 'error' && isBackendUnavailableError(message)
    const toast = {
      id,
      message: backendUnavailable ? BACKEND_UNAVAILABLE_MESSAGE : message,
      type,
      title: backendUnavailable ? 'Server unavailable' : title,
      dedupeKey: backendUnavailable ? 'backend-unavailable' : `${type}:${String(message || '')}`,
    }

    setToasts((currentToasts) => {
      if (currentToasts.some((currentToast) => currentToast.dedupeKey === toast.dedupeKey)) return currentToasts
      if (backendUnavailable) return [...currentToasts.filter((currentToast) => currentToast.type !== 'error'), toast]
      return [...currentToasts, toast]
    })
    window.setTimeout(() => removeToast(id), 2500)
  }, [removeToast])

  const value = useMemo(() => ({ showToast }), [showToast])

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div className={`toast toast-${toast.type}`} key={toast.id}>
            <span className="toast-icon" aria-hidden="true">
              {toast.type === 'error' ? '!' : '✓'}
            </span>
            <div className="toast-copy">
              <span>{toast.title || (toast.type === 'error' ? 'Error' : 'Success')}</span>
              <p>{toast.message}</p>
            </div>
            <button type="button" onClick={() => removeToast(toast.id)} aria-label="Close message">
              x
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast() {
  const context = useContext(ToastContext)

  if (!context) {
    throw new Error('useToast must be used inside ToastProvider')
  }

  return context
}

export default ToastProvider

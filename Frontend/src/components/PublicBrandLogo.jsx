import { memo } from 'react'
import { Link } from 'react-router-dom'
import PmsBrandLogo from './PmsBrandLogo'
import { useBranding } from './useBranding'

function PublicBrandLogo({
  to = '/',
  light = false,
  className = '',
  maxWidth = 112,
  maxHeight = 36,
  subtitle = 'Pharmacy Management System',
  showText = true,
}) {
  const branding = useBranding()
  const appName = branding?.appName || 'PMS'

  return (
    <Link
      className={`pms-logo${light ? ' pms-logo--light' : ''}${className ? ` ${className}` : ''}`}
      to={to}
      aria-label={!showText ? `${appName} home` : undefined}
    >
      <PmsBrandLogo
        className="pms-logo-mark"
        alt={`${appName} logo`}
        maxWidth={maxWidth}
        maxHeight={maxHeight}
      />
      {showText ? (
        <span>
          <strong>{appName}</strong>
          {subtitle ? <small>{subtitle}</small> : null}
        </span>
      ) : null}
    </Link>
  )
}

export default memo(PublicBrandLogo)

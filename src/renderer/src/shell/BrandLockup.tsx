/** 品牌锁版：360×88 原稿按高度 32px 等比缩放；图形标保持原色，只有 cmdpower 字标随应用主题取可读渐变。 */
export default function BrandLockup() {
  return (
    <svg
      viewBox="0 0 360 88"
      fill="none"
      role="img"
      aria-label="cmdpower"
      data-testid="brand-lockup"
      style={{ display: 'block', height: 32, width: 'auto' }}
    >
      <defs>
        <linearGradient id="brand-lockup-glass" x1="8" y1="8" x2="72" y2="76" gradientUnits="userSpaceOnUse">
          <stop stopColor="#54C9FF" stopOpacity=".78" />
          <stop offset=".5" stopColor="#586BFF" stopOpacity=".55" />
          <stop offset="1" stopColor="#A23DFF" stopOpacity=".85" />
        </linearGradient>
        <linearGradient id="brand-lockup-edge" x1="12" y1="12" x2="72" y2="76" gradientUnits="userSpaceOnUse">
          <stop stopColor="#C4F0FF" />
          <stop offset=".5" stopColor="#829BFF" />
          <stop offset="1" stopColor="#D9A1FF" />
        </linearGradient>
        <linearGradient id="brand-lockup-wave" x1="10" y1="60" x2="74" y2="76" gradientUnits="userSpaceOnUse">
          <stop stopColor="#159BFF" />
          <stop offset=".55" stopColor="#6655FF" />
          <stop offset="1" stopColor="#B12AFF" />
        </linearGradient>
        <linearGradient id="brand-lockup-word" x1="90" y1="20" x2="285" y2="70" gradientUnits="userSpaceOnUse">
          <stop style={{ stopColor: 'var(--brand-word-from)' }} />
          <stop offset="1" style={{ stopColor: 'var(--brand-word-to)' }} />
        </linearGradient>
        <filter id="brand-lockup-glow" x="-10" y="-10" width="100" height="108">
          <feGaussianBlur stdDeviation="7" />
        </filter>
        <clipPath id="brand-lockup-clip">
          <rect x="10" y="12" width="64" height="64" rx="18" />
        </clipPath>
      </defs>
      <rect
        x="10"
        y="12"
        width="64"
        height="64"
        rx="18"
        fill="#6155FF"
        opacity=".35"
        filter="url(#brand-lockup-glow)"
      />
      <rect
        x="10"
        y="12"
        width="64"
        height="64"
        rx="18"
        fill="url(#brand-lockup-glass)"
        stroke="url(#brand-lockup-edge)"
        strokeWidth="1.3"
      />
      <g clipPath="url(#brand-lockup-clip)">
        <path d="M11 29 Q11 13 28 13 H54" stroke="white" strokeOpacity=".48" strokeWidth="1.6" strokeLinecap="round" />
        <path d="M10 65 C25 56 36 69 48 61 C59 54 62 49 74 49 V77 H10 Z" fill="url(#brand-lockup-wave)" />
        <path d="M10 65 C25 56 36 69 48 61 C59 54 62 49 74 49" stroke="#D3C4FF" strokeOpacity=".55" strokeWidth="1" />
        <path
          d="M27 32 L41 44 L27 56"
          stroke="#FFFFFF"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M47 56 H56" stroke="#FFFFFF" strokeWidth="5" strokeLinecap="round" />
      </g>
      <text
        x="91"
        y="56"
        fontFamily="Inter, SF Pro Display, Arial, sans-serif"
        fontSize="36"
        fontWeight="650"
        letterSpacing="-1.5"
        fill="url(#brand-lockup-word)"
      >
        cmdpower
      </text>
    </svg>
  )
}

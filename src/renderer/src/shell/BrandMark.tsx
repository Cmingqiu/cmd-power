type Props = {
  /** 需要作为品牌图像进入可访问性树时给出名称；水印等装饰场景保持默认的 aria-hidden。 */
  label?: string
  /** 同一页面可同时渲染多个实例，调用方用独立前缀避免 SVG 定义 id 冲突。 */
  idPrefix?: string
  /** 收起态使用去掉原稿留白的 1:1 视窗，让图形在窄栏中可辨认。 */
  crop?: boolean
}

/** 品牌方标：512×512 原稿，供终端水印、收起态会话栏等场景按容器尺寸缩放。 */
export default function BrandMark({ label, idPrefix = 'brand-mark', crop = false }: Props) {
  const id = (name: string): string => `${idPrefix}-${name}`
  return (
    <svg
      viewBox={crop ? '100 40 312 312' : '0 0 512 512'}
      fill="none"
      aria-hidden={label ? undefined : true}
      role={label ? 'img' : undefined}
      aria-label={label}
      data-testid={label ? 'rail-brand-mark' : undefined}
      focusable="false"
    >
      <defs>
        <linearGradient id={id('glass')} x1="90" y1="70" x2="410" y2="390" gradientUnits="userSpaceOnUse">
          <stop stopColor="#59C8FF" stopOpacity=".72" />
          <stop offset=".48" stopColor="#596CFF" stopOpacity=".48" />
          <stop offset="1" stopColor="#A13BFF" stopOpacity=".76" />
        </linearGradient>
        <linearGradient id={id('edge')} x1="120" y1="80" x2="390" y2="380" gradientUnits="userSpaceOnUse">
          <stop stopColor="#B9EAFF" />
          <stop offset=".45" stopColor="#718BFF" />
          <stop offset="1" stopColor="#E0A3FF" />
        </linearGradient>
        <linearGradient id={id('wave')} x1="140" y1="310" x2="380" y2="390" gradientUnits="userSpaceOnUse">
          <stop stopColor="#168FFF" />
          <stop offset=".5" stopColor="#6255FF" />
          <stop offset="1" stopColor="#B52BFF" />
        </linearGradient>
        <clipPath id={id('clip')}>
          <rect x="106" y="44" width="300" height="300" rx="78" />
        </clipPath>
      </defs>
      <rect
        x="106"
        y="44"
        width="300"
        height="300"
        rx="78"
        fill={`url(#${id('glass')})`}
        stroke={`url(#${id('edge')})`}
        strokeWidth="3"
      />
      <g clipPath={`url(#${id('clip')})`}>
        <rect x="108" y="46" width="296" height="296" rx="76" fill="#FFFFFF" fillOpacity=".035" />
        <path d="M110 120 Q110 48 184 46 H320" stroke="white" strokeOpacity=".42" strokeWidth="5" strokeLinecap="round" />
        <path d="M110 90 Q110 46 165 46" stroke="#C6EDFF" strokeOpacity=".65" strokeWidth="2" />
        <path
          d="M106 300 C170 266 207 325 263 308 C314 294 328 245 406 245 V344 H106 Z"
          fill={`url(#${id('wave')})`}
          fillOpacity=".9"
        />
        <path
          d="M106 300 C170 266 207 325 263 308 C314 294 328 245 406 245"
          stroke="#C5B8FF"
          strokeOpacity=".65"
          strokeWidth="2"
        />
        <path
          d="M183 139 L242 192 L183 245"
          stroke="#FFFFFF"
          strokeWidth="20"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M265 245 H310" stroke="#FFFFFF" strokeWidth="20" strokeLinecap="round" />
        <path d="M118 110 V275" stroke="#A9E9FF" strokeOpacity=".28" strokeWidth="2" />
      </g>
      <rect x="106" y="44" width="300" height="300" rx="78" stroke="#8B9AFF" strokeOpacity=".3" strokeWidth="3" />
    </svg>
  )
}

import BrandMark from '../shell/BrandMark'

/**
 * 终端右下角的品牌水印：原色 BrandMark、8% 透明度，只作底纹。
 * 不参与命中测试与可访问性树；层级压住终端画布，但低于 .hint-ghost 与补全浮层。
 */
export default function TerminalWatermark() {
  return (
    <div className="term-watermark" data-testid="term-watermark" aria-hidden="true">
      <BrandMark />
    </div>
  )
}

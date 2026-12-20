import type { View } from '../../vendor/foliate-js/view.js'
import type { ReaderFlow } from '../ipc.generated'

interface Box {
  left: number
  top: number
  width: number
  height: number
}

export type OpeningTarget = false | 'bound' | 'flat' | 'pages' | Box

export function needsFrontPage(from3D: boolean, onCover: boolean) {
  return !from3D && !onCover
}

export function advancesCover(flow: ReaderFlow, dx: number, dy: number) {
  const [forward, cross] = flow === 'scrolled' ? [-dy, dx] : [-dx, dy]
  return forward > 36 && forward > Math.abs(cross)
}

// The EPUB image element often spans the column, but object-fit: contain
// paints a much narrower rectangle inside it.
export function containCover(box: Box, aspect: number): Box {
  const width = Math.min(box.width, box.height * aspect)
  const height = width / aspect
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width,
    height,
  }
}

export function coverPosition(view: View): Box | undefined {
  const doc = view.renderer?.getContents()[0]?.doc
  if (!doc?.body.hasAttribute('data-folio-cover')) return
  const frame = doc.defaultView?.frameElement?.getBoundingClientRect()
  const image = doc.querySelector<HTMLImageElement | SVGSVGElement>('img, svg')
  if (!frame || !image) return
  const bounds = image.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return
  const aspect =
    'naturalWidth' in image
      ? image.naturalWidth / image.naturalHeight
      : image.viewBox.baseVal.width / image.viewBox.baseVal.height ||
        bounds.width / bounds.height
  if (!Number.isFinite(aspect) || aspect <= 0) return
  return containCover(
    {
      left: frame.left + bounds.left,
      top: frame.top + bounds.top,
      width: bounds.width,
      height: bounds.height,
    },
    aspect,
  )
}

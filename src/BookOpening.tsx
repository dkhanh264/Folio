import { useEffect, useState, type CSSProperties } from 'react'
import { BookCover, BookSpine, type ShelfSelection } from './BookCover'
import { containCover, type OpeningTarget } from './reader/coverPosition'

/** Move the actual cover from its shelf position, then hinge it away over the ready pages. */
export function BookOpening({
  selection,
  ready,
  finish,
}: {
  selection: ShelfSelection
  ready: OpeningTarget
  finish: () => void
}) {
  const [lifted, setLifted] = useState(false)
  // Recover to the reader's loading view if preparation stalls or a CSS
  // animation is interrupted by a window resize.
  useEffect(() => {
    const timeout = window.setTimeout(finish, 5000)
    return () => window.clearTimeout(timeout)
  }, [finish])
  const { book, source, rect } = selection
  const [wide] = useState(() => window.innerWidth >= 768)
  // The closed board in Folio.glb measures 157 × 222 mm. Match the
  // orthographic camera's 268 mm field so the handoff stays registered.
  const [height] = useState(
    () => (Math.min(window.innerHeight, window.innerWidth / 1.4) * 222) / 268,
  )
  const aspect = wide
    ? 157 / 222
    : Math.min(1.3, Math.max(0.44, selection.aspect))
  const boardHeight = wide
    ? height
    : Math.min(window.innerHeight * 0.81, (window.innerWidth * 0.84) / aspect)
  const boardWidth = boardHeight * aspect
  const scale = rect.height / boardHeight
  const artwork = containCover(
    { left: 0, top: 0, width: boardWidth, height: boardHeight },
    selection.aspect,
  )
  const cover = typeof ready === 'object' ? ready : null
  const style = {
    ...selection.binding,
    '--aspect': aspect,
    ...(cover && {
      '--land-x': `${cover.left + cover.width / 2 - window.innerWidth / 2}px`,
      '--land-y': `${cover.top + cover.height / 2 - window.innerHeight / 2}px`,
      '--land-scale': Math.min(
        cover.width / artwork.width,
        cover.height / artwork.height,
      ),
    }),
    '--case-height': `${boardHeight}px`,
    '--case-scale': scale,
    '--case-depth': `${rect.width / scale}px`,
    '--origin-x': `${rect.right - window.innerWidth / 2}px`,
    '--origin-y': `${rect.top + rect.height / 2 - window.innerHeight / 2}px`,
    '--lean': rect.left < window.innerWidth / 2 ? '-1' : '1',
    '--start-x': `${rect.right}px`,
    '--start-y': `${rect.top + rect.height / 2}px`,
    '--start-width': `${rect.width}px`,
    '--start-height': `${rect.height}px`,
  } as CSSProperties

  return (
    <div
      className="book-flight"
      style={style}
      aria-hidden="true"
      data-wide={wide}
      data-unfold={lifted && !!ready}
      data-bound={ready === 'bound' || ready === 'flat'}
      data-cover={!!cover}
      onAnimationEnd={(event) => {
        if (
          event.animationName === 'shelf-lift' ||
          event.animationName === 'take-volume'
        )
          setLifted(true)
        if (
          event.animationName === 'shelf-unfold' ||
          event.animationName === 'land-cover' ||
          event.animationName === 'pass-to-model'
        )
          finish()
      }}
    >
      <div className="flying-book">
        <div className="flying-arc">
          <div className="flying-board">
            <BookSpine book={book} source={source} eager />
            {wide && <span className="case-pages" />}
            <BookCover book={book} source={source} eager />
          </div>
        </div>
      </div>
    </div>
  )
}

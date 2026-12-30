import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { closedBoardHeight } from './reader/bookMotion'
import { isPhoneLandscape } from './reader/appearance'
import { BookCover, BookSpine, type ShelfSelection } from './BookCover'
import { containCover, type OpeningTarget } from './reader/coverPosition'

/** Lift the jacket, then dissolve into the text or hand it to the 3D model. */
export function BookOpening({
  selection,
  ready,
  onLifted,
  finish,
}: {
  selection: ShelfSelection
  ready: OpeningTarget
  onLifted?: () => void
  finish: () => void
}) {
  const [lifted, setLifted] = useState(false)
  const finishRef = useRef(finish)
  finishRef.current = finish
  const liftedRef = useRef(false)
  const onLiftedRef = useRef(onLifted)
  onLiftedRef.current = onLifted
  const markLifted = useCallback(() => {
    if (liftedRef.current) return
    liftedRef.current = true
    setLifted(true)
    onLiftedRef.current?.()
  }, [])
  // Recover to the reader's loading view if preparation stalls or a CSS
  // animation is interrupted by a window resize.
  useEffect(() => {
    const liftTimeout = window.setTimeout(markLifted, 650)
    const timeout = window.setTimeout(() => finishRef.current(), 5000)
    return () => {
      window.clearTimeout(liftTimeout)
      window.clearTimeout(timeout)
    }
  }, [markLifted])
  const { book, source, rect } = selection
  const aspect = 157 / 222
  const [boardHeight] = useState(() =>
    closedBoardHeight(
      window.innerWidth,
      window.innerHeight,
      window.innerWidth < 768 || isPhoneLandscape(),
    ),
  )
  const boardWidth = boardHeight * aspect
  const scale = rect.height / boardHeight
  // Match the visible jacket even when clicked halfway through the pull.
  // With perspective the projected width ratio is cos(yaw) / (1 + k sin(yaw)).
  const perspective = boardHeight * 3.4
  const ratio = Math.min(0.8, selection.coverWidth / (boardWidth * scale))
  const offset = (ratio * boardWidth) / perspective
  const yaw = Math.acos(ratio / Math.hypot(1, offset)) - Math.atan(offset)
  const depth = rect.width / Math.sin(yaw)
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
    '--case-depth': `${depth / scale}px`,
    '--case-perspective': `${perspective}px`,
    '--start-yaw': `${yaw}rad`,
    '--origin-x': `${rect.right - window.innerWidth / 2}px`,
    '--origin-y': `${rect.top + rect.height / 2 - window.innerHeight / 2}px`,
    '--lean': rect.left < window.innerWidth / 2 ? '-1' : '1',
    '--start-x': `${rect.right}px`,
    '--start-y': `${rect.top + rect.height / 2}px`,
    '--start-width': `${depth}px`,
    '--start-height': `${rect.height}px`,
  } as CSSProperties

  return (
    <div
      className="book-flight"
      style={style}
      aria-hidden="true"
      data-settling={lifted && !!ready}
      data-waiting={lifted && !ready}
      data-bound={ready === 'bound' || ready === 'flat'}
      data-cover={!!cover}
      onAnimationEnd={(event) => {
        if (event.animationName === 'take-volume') markLifted()
        if (
          event.animationName === 'dissolve-cover' ||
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
            <span className="case-pages" />
            <BookCover source={selection.front} />
          </div>
        </div>
      </div>
    </div>
  )
}

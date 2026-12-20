import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useTranslation } from 'react-i18next'
import { MoreHorizontalIcon } from './components/Icons'
import { BookSpine, type ShelfSelection } from './BookCover'
import { shelfLayout, spineInk, spineStyle } from './shelfLayout'
import { libraryApi } from './ipc'
import type { Book } from './ipc.generated'
import './shelf.css'

interface ShelfActions {
  open: (selection: ShelfSelection) => void
  details: (id: string) => void
}

function BookCard({
  book,
  cabinetRef,
  open,
  details,
}: ShelfActions & {
  book: Book
  cabinetRef: { current: HTMLElement | null }
}) {
  const { t } = useTranslation()
  const [cover, setCover] = useState<{ key: string; source: string } | null>(
    null,
  )
  const [preview, setPreview] = useState<DOMRect | null>(null)
  const key = book.coverKey
  const source = cover && cover.key === key ? cover.source : null
  const [art, setArt] = useState<{
    aspect: number
    color: string | null
  } | null>(null)
  const onLoad = (image: HTMLImageElement) => {
    const canvas = document.createElement('canvas')
    canvas.width = 24
    canvas.height = 32
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return
    context.drawImage(image, 0, 0, 24, 32)
    setArt({
      aspect: image.naturalWidth / image.naturalHeight,
      color: spineInk(context.getImageData(0, 0, 24, 32).data),
    })
  }
  // Only the virtualized rows request covers. Discard responses after a
  // replacement or scroll so an old cover never overwrites a newer one.
  useEffect(() => {
    if (!key) return
    let active = true
    void libraryApi
      .cover(book.id)
      .then((url) => {
        if (active && url) setCover({ key, source: url })
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [book.id, key])

  useEffect(() => {
    if (!preview) return
    const hide = () => setPreview(null)
    window.addEventListener('scroll', hide, true)
    return () => window.removeEventListener('scroll', hide, true)
  }, [preview])

  const author = book.author || t('unknownAuthor')
  const progress = Math.round(book.progressPct)
  const binding = spineStyle(
    book.id,
    source && art ? art.color : null,
  ) as CSSProperties
  const cabinetTop = cabinetRef.current?.getBoundingClientRect().top
  const placeAbove =
    preview !== null &&
    (cabinetTop !== undefined
      ? preview.top - cabinetTop > 115
      : preview.top > 250)
  return (
    <div
      className="shelf-book"
      style={binding}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch')
          setPreview(event.currentTarget.getBoundingClientRect())
      }}
      onPointerLeave={() => setPreview(null)}
      onFocus={(event) => {
        if (event.target.matches(':focus-visible'))
          setPreview(event.currentTarget.getBoundingClientRect())
      }}
      onBlur={() => setPreview(null)}
      onContextMenu={(event) => {
        event.preventDefault()
        setPreview(null)
        details(book.id)
      }}
    >
      <button
        className="book-open"
        type="button"
        onClick={({ currentTarget: trigger }) => {
          setPreview(null)
          open({
            book,
            source,
            trigger,
            binding,
            aspect: source && art ? art.aspect : 2 / 3,
            rect: trigger.getBoundingClientRect(),
          })
        }}
        aria-label={t('reader.open', { title: book.title })}
        aria-description={author}
      >
        <BookSpine
          book={book}
          source={source}
          onLoad={onLoad}
          onError={() => setCover(null)}
        />
      </button>
      <button
        className="book-details-button"
        type="button"
        aria-label={t('detailsFor', { title: book.title })}
        title={t('bookDetails')}
        onClick={() => {
          setPreview(null)
          details(book.id)
        }}
      >
        <MoreHorizontalIcon size={16} />
      </button>
      {preview &&
        createPortal(
          <div
            className="book-caption"
            data-placement={placeAbove ? 'above' : 'below'}
            aria-hidden="true"
            style={{
              left: `clamp(8.25rem, ${preview.x + preview.width / 2}px, 100vw - 8.25rem)`,
              ...(placeAbove
                ? { bottom: window.innerHeight - preview.top + 16 }
                : { top: preview.bottom + 10 }),
            }}
          >
            {source && (
              <span className="book-caption-cover">
                <img src={source} alt="" decoding="async" />
              </span>
            )}
            <span>
              <strong>{book.title}</strong>
              <span>{author}</span>
              {progress > 0 && <small>{t('bookProgress', { progress })}</small>}
            </span>
          </div>,
          document.body,
        )}
    </div>
  )
}

export function BookGrid({
  books,
  open,
  details,
  children,
}: ShelfActions & { books: Book[]; children?: ReactNode }) {
  const { t } = useTranslation()
  const cabinetRef = useRef<HTMLElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const element = scroll.current
    if (!element) return
    let raf = 0
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || !entry.contentRect.width) return
      const { width, height } = entry.contentRect
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        raf = 0
        setSize({ width, height })
      })
    })
    observer.observe(element)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [])

  const {
    bays,
    perBay,
    capacity,
    rowHeight,
    post,
    rows: count,
  } = shelfLayout(size.width, size.height, books.length)
  const rows = useVirtualizer({
    count: size.width ? count : 0,
    getScrollElement: () => scroll.current,
    estimateSize: () => rowHeight,
    overscan: 1,
  })

  useEffect(() => {
    rows.measure()
  }, [rows, rowHeight])

  const style = {
    '--post': `${post}px`,
    '--per-bay': perBay,
    '--bays': bays,
  } as CSSProperties
  return (
    <section
      className="cabinet"
      ref={cabinetRef}
      style={style}
      aria-label={t('shelf')}
    >
      <div className="book-scroll" ref={scroll}>
        <div className="virtual-canvas" style={{ height: rows.getTotalSize() }}>
          {rows.getVirtualItems().map((row) => (
            <div
              className="shelf-row"
              key={row.key}
              style={{
                transform: `translateY(${row.start}px)`,
                height: rowHeight,
              }}
            >
              {Array.from({ length: bays }, (_, bay) => {
                const start = row.index * capacity + bay * perBay
                const contents = books.slice(start, start + perBay)
                return (
                  <div
                    className="shelf-bay"
                    key={bay}
                    data-full={contents.length === perBay}
                  >
                    {contents.map((book) => (
                      <BookCard
                        key={book.id}
                        book={book}
                        cabinetRef={cabinetRef}
                        open={open}
                        details={details}
                      />
                    ))}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      </div>
      {!books.length && children}
    </section>
  )
}

import {
  useEffect,
  useMemo,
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
import { coverCloth, shelfLayout, spineInk, spineStyle } from './shelfLayout'
import { clothCover } from './clothCover'
import { libraryApi } from './ipc'
import type { Book } from './ipc.generated'
import './shelf.css'

interface ShelfActions {
  open: (selection: ShelfSelection) => void
  details: (id: string) => void
}

function sampleCover(image: HTMLImageElement) {
  const canvas = document.createElement('canvas')
  canvas.width = 24
  canvas.height = 32
  const context = canvas.getContext('2d', { willReadFrequently: true })
  context?.drawImage(image, 0, 0, canvas.width, canvas.height)
  const pixels = context?.getImageData(0, 0, canvas.width, canvas.height).data
  return {
    aspect: image.naturalWidth / image.naturalHeight,
    cloth: pixels ? coverCloth(pixels) : null,
    ink: pixels ? spineInk(pixels) : null,
  }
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
  const [cover, setCover] = useState<{
    key: string
    source: string | null
  } | null>(null)
  const [preview, setPreview] = useState<{
    slot: DOMRect
    shelf: DOMRect
  } | null>(null)
  function showPreview(slot: HTMLDivElement) {
    const shelf = cabinetRef.current
    if (shelf)
      setPreview({
        slot: slot.getBoundingClientRect(),
        shelf: shelf.getBoundingClientRect(),
      })
  }
  const pending = useRef<Promise<string | null> | null>(null)
  const key = book.coverKey
  const source = cover && cover.key === key ? cover.source : null
  const [sample, setSample] = useState<{
    key: string
    art: ReturnType<typeof sampleCover>
  } | null>(null)
  const art = source && sample?.key === key ? sample.art : null
  // Only the virtualized rows request covers. Discard responses after a
  // replacement or scroll so an old cover never overwrites a newer one.
  useEffect(() => {
    if (!key) return
    let active = true
    const request = libraryApi.cover(book.id).catch(() => null)
    pending.current = request
    void request.then((url) => {
      if (active) setCover({ key, source: url })
    })
    return () => {
      pending.current = null
      active = false
    }
  }, [book.id, key])

  useEffect(() => {
    if (!preview) return
    const hide = () => setPreview(null)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [preview])

  const author = book.author || t('unknownAuthor')
  const progress = Math.round(book.progressPct)
  const binding = spineStyle(book.id, art)
  const leather = binding['--leather']
  const fallback = useMemo(
    () =>
      !source && (!key || cover?.key === key)
        ? clothCover(book.title, author, leather)
        : null,
    [source, key, cover?.key, book.title, author, leather],
  )
  const front = source ?? fallback
  const slot = preview?.slot
  const placeAbove =
    preview !== null &&
    (preview.slot.top - preview.shelf.top > 150 ||
      window.innerHeight - preview.slot.bottom < 166)
  return (
    <div
      className="shelf-book"
      style={
        {
          ...binding,
          ...(preview && {
            '--room-left': `${preview.slot.left - preview.shelf.left - 5}px`,
            '--room-right': `${preview.shelf.right - preview.slot.right - 8}px`,
          }),
        } as CSSProperties
      }
      data-preview={preview ? 'true' : undefined}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch') showPreview(event.currentTarget)
      }}
      onPointerLeave={() => setPreview(null)}
      onPointerCancel={() => setPreview(null)}
      onFocus={(event) => {
        if (event.target.matches(':focus-visible'))
          showPreview(event.currentTarget)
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
        onClick={async ({ currentTarget: trigger }) => {
          // A tap can arrive before the virtualized shelf has decoded its image.
          const request = pending.current
          let image = source
          let artwork = art
          if (request && (!image || !artwork)) {
            image = await request
            if (image) {
              const probe = new Image()
              probe.src = image
              try {
                await probe.decode()
                artwork = sampleCover(probe)
              } catch {
                image = null
              }
            }
            if (
              request !== pending.current ||
              !trigger.isConnected ||
              trigger.closest('[inert]')
            )
              return
          }
          // The hit target stays in its slot while the binding slides out.
          const spine = trigger.querySelector('.book-spine') ?? trigger
          setPreview(null)
          open({
            book,
            source: image,
            trigger,
            binding: spineStyle(book.id, artwork) as CSSProperties,
            front: image ?? fallback ?? clothCover(book.title, author, leather),
            aspect: artwork?.aspect ?? 1120 / 1600,
            rect: spine.getBoundingClientRect(),
            coverWidth:
              trigger.querySelector('.shelf-board')?.getBoundingClientRect()
                .width ?? 0,
          })
        }}
        aria-label={t('reader.open', { title: book.title })}
        aria-description={author}
      >
        <span className="shelf-volume" aria-hidden="true">
          <span className="page-block" />
          <span className="shelf-board">
            {front && (
              <img src={front} alt="" decoding="async" draggable={false} />
            )}
          </span>
          <BookSpine
            book={book}
            source={source}
            onLoad={(image) => {
              if (key) setSample({ key, art: sampleCover(image) })
            }}
            onError={() => {
              pending.current = null
              if (key) setCover({ key, source: null })
              setSample(null)
            }}
          />
        </span>
      </button>
      <div className="shelf-tools">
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
      </div>
      {slot &&
        createPortal(
          <div
            className="book-caption"
            data-placement={placeAbove ? 'above' : 'below'}
            aria-hidden="true"
            style={{
              left: `clamp(8.25rem, ${slot.x + slot.width / 2}px, 100vw - 8.25rem)`,
              ...(placeAbove
                ? {
                    bottom: Math.min(
                      window.innerHeight - 150,
                      window.innerHeight - slot.top + 40,
                    ),
                  }
                : { top: slot.bottom + 30 }),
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
        setSize((prev) =>
          Math.abs(prev.width - width) < 0.5 &&
          Math.abs(prev.height - height) < 0.5
            ? prev
            : { width, height },
        )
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
    useAnimationFrameWithResizeObserver: true,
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
    <section className="cabinet" style={style} aria-label={t('shelf')}>
      <div className="book-scroll" ref={scroll}>
        <div className="virtual-canvas" style={{ height: rows.getTotalSize() }}>
          {rows.getVirtualItems().map((row) => (
            <div
              className="shelf-row"
              data-last={row.index === count - 1}
              key={row.key}
              style={{
                transform: `translateY(${row.start}px)`,
                height: rowHeight,
              }}
            >
              {Array.from({ length: bays }, (_, bay) => {
                const start = row.index * capacity + bay * perBay
                const contents = books.slice(start, start + perBay)
                const card = (book: Book) => (
                  <BookCard
                    key={book.id}
                    book={book}
                    cabinetRef={scroll}
                    open={open}
                    details={details}
                  />
                )
                return (
                  <div
                    className="shelf-bay"
                    key={bay}
                    data-full={contents.length === perBay}
                  >
                    <div className="shelf-run">{contents.map(card)}</div>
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

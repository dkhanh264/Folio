import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { EPUB } from '../../vendor/foliate-js/epub.js'
import {
  BookClosedIcon,
  BookmarkIcon,
  SpreadIcon,
  VolumeIcon,
  VolumeMuteIcon,
} from '../components/Icons'
import {
  mountBook,
  type CoverSide,
  type FolioReader,
  type FolioState,
} from '../folio/Folio.js'
import type { ReaderSettings } from '../ipc.generated'
import { defaultSettings, isPhoneLandscape } from './appearance'
import {
  extractEpubArtwork,
  PAGE_WIDTH,
  pageHeightForScreen,
  paginateEpub,
  type Book3DTargetPosition,
  type PaginatedBook,
} from './book3dRenderer'

const AUDIO_STORAGE_KEY = 'folio/book3d-audio'
interface AudioPrefs {
  volume: number
  muted: boolean
}

export interface Book3DSnapshot {
  state: FolioState
  sectionIndex: number
  sectionTotal: number
  sectionCfi: string
  cfi: string
  pageText: string
  sectionFraction: number
  snippet: string
  charOffsetInSection: number
  chapterLabel: string
  fraction: number
}

export interface Book3DController {
  prev: () => void
  next: () => void
  open: () => void
  close: () => void
  goToPage: (index: number) => Promise<void>
  goToFraction: (fraction: number) => Promise<void>
  goToHref: (href: string) => Promise<void>
  toggleBookmark: (pageIndex?: number) => void
  showCover: (side: CoverSide) => void
}

function readAudioPrefs(): AudioPrefs {
  try {
    const raw = localStorage.getItem(AUDIO_STORAGE_KEY)
    if (!raw) return { volume: 0.72, muted: false }
    const parsed = JSON.parse(raw) as Partial<AudioPrefs>
    const volume =
      typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
        ? Math.max(0, Math.min(1, parsed.volume))
        : 0.72
    return { volume, muted: Boolean(parsed.muted) }
  } catch {
    return { volume: 0.72, muted: false }
  }
}

function writeAudioPrefs(prefs: AudioPrefs) {
  try {
    localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // Ignore storage quota errors
  }
}

function readBookBookmarks(bookId: string): number[] {
  try {
    const raw = localStorage.getItem(`folio/book3d-marks/${bookId}`)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((n): n is number => Number.isInteger(n) && n >= 0)
  } catch {
    return []
  }
}

function writeBookBookmarks(bookId: string, marks: number[]) {
  try {
    localStorage.setItem(`folio/book3d-marks/${bookId}`, JSON.stringify(marks))
  } catch {
    // Ignore storage quota errors
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || !('closest' in target) || typeof target.closest !== 'function')
    return false
  return Boolean(
    target.closest(
      'input, textarea, select, button, a[href], [contenteditable="true"]',
    ),
  )
}

export function Book3DView({
  opening,
  id,
  title,
  book,
  coverUrl,
  settings,
  isDark,
  initialPosition,
  chrome,
  controllerRef,
  onStateChange,
  onReadyChange,
  onCenterTap,
  onError,
}: {
  opening: boolean
  id: string
  title: string
  book: EPUB
  coverUrl: string | null
  settings: ReaderSettings
  isDark: boolean
  initialPosition: Book3DTargetPosition
  chrome: boolean
  controllerRef: MutableRefObject<Book3DController | null>
  onStateChange: (snapshot: Book3DSnapshot) => void
  onReadyChange: (ready: boolean) => void
  onCenterTap: () => void
  onError: (messageKey: string) => void
}) {
  const { t } = useTranslation()
  const hostRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const readerRef = useRef<FolioReader | null>(null)
  const paginatedRef = useRef<PaginatedBook | null>(null)

  const [building, setBuilding] = useState(true)
  const [folioState, setFolioState] = useState<FolioState | null>(null)
  const [audio, setAudio] = useState<AudioPrefs>(readAudioPrefs)
  const [single, setSingle] = useState(false)
  const singleRef = useRef(false)
  const [pageHeight, setPageHeight] = useState(() =>
    pageHeightForScreen(
      window.innerWidth,
      window.innerHeight,
      isPhoneLandscape(),
    ),
  )
  useEffect(() => {
    let timer: number | undefined
    const resize = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        setPageHeight(
          pageHeightForScreen(
            window.innerWidth,
            window.innerHeight,
            isPhoneLandscape(),
          ),
        )
      }, 200)
    }
    window.addEventListener('resize', resize)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('resize', resize)
    }
  }, [])

  const hasMountedOnceRef = useRef(false)
  const openingRef = useRef(opening)
  const pendingLift = useRef(false)
  // The shelf relinquishes the closed book only after the canvas is ready.
  // Toggling the overlay must never trigger another EPUB pagination.
  useEffect(() => {
    openingRef.current = opening
    if (!opening && !building && pendingLift.current) {
      pendingLift.current = false
      readerRef.current?.open()
    }
  }, [opening, building])
  const closedStateRef = useRef(true)
  const initialPosRef = useRef<Book3DTargetPosition>(initialPosition)
  const currentPosRef = useRef<Book3DTargetPosition>(initialPosition)
  const { theme, font, fontSize, lineHeight, margin, justify, animate } =
    settings
  const animateRef = useRef(animate)
  animateRef.current = animate

  const paginationSettings = useMemo<ReaderSettings>(
    () => ({
      ...defaultSettings,
      theme,
      font,
      fontSize,
      lineHeight,
      margin,
      justify,
    }),
    [font, fontSize, justify, lineHeight, margin, theme],
  )

  const onStateChangeRef = useRef(onStateChange)
  onStateChangeRef.current = onStateChange
  const onReadyChangeRef = useRef(onReadyChange)
  onReadyChangeRef.current = onReadyChange
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError

  useEffect(() => {
    hasMountedOnceRef.current = false
    closedStateRef.current = true
    initialPosRef.current = initialPosition
    currentPosRef.current = initialPosition
    // Reset only when the opened book `id` changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const emitSnapshot = useCallback(
    (state: FolioState, paginated: PaginatedBook) => {
      const pageMeta =
        paginated.pages[state.index] ?? paginated.pages[0] ?? null
      const fraction =
        paginated.count <= 1
          ? 0
          : Math.max(0, Math.min(1, state.index / (paginated.count - 1)))
      const pageCfi = pageMeta?.cfi || pageMeta?.sectionCfi || ''
      closedStateRef.current = state.closed
      currentPosRef.current = {
        cfi: pageCfi,
        fraction,
        sectionIndex: pageMeta?.sectionIndex ?? 0,
        sectionFraction: pageMeta?.sectionFraction ?? 0,
        snippet: pageMeta?.snippet ?? '',
      }
      setFolioState(state)
      onStateChangeRef.current({
        state,
        sectionIndex: pageMeta?.sectionIndex ?? 0,
        sectionTotal: Math.max(1, book.sections.length),
        sectionCfi: pageCfi,
        cfi: pageCfi,
        pageText: pageMeta?.pageText ?? '',
        sectionFraction: pageMeta?.sectionFraction ?? 0,
        snippet: pageMeta?.snippet ?? '',
        charOffsetInSection: pageMeta?.charOffsetInSection ?? 0,
        chapterLabel: pageMeta?.chapterLabel ?? title,
        fraction,
      })
    },
    [book.sections.length, title],
  )

  // Live-update animation setting without rebuilding pages.
  useEffect(() => {
    readerRef.current?.setMotion(settings.animate)
  }, [settings.animate])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const lifetime = new AbortController()
    let cancelled = false
    let localReader: FolioReader | null = null
    let localPaginated: PaginatedBook | null = null

    setBuilding(true)
    onReadyChangeRef.current(false)

    const boot = async () => {
      const waitFlightHeadStart = openingRef.current
        ? new Promise<void>((resolve) => {
            if (document.visibilityState === 'hidden') {
              setTimeout(resolve, 0)
              return
            }
            let done = false
            let raf1 = 0
            let raf2 = 0
            const finish = () => {
              if (done) return
              done = true
              clearTimeout(timer)
              if (raf1) cancelAnimationFrame(raf1)
              if (raf2) cancelAnimationFrame(raf2)
              resolve()
            }
            const timer = setTimeout(finish, 40)
            raf1 = requestAnimationFrame(() => {
              raf2 = requestAnimationFrame(finish)
            })
          })
        : Promise.resolve()
      const [paginated, artwork] = await Promise.all([
        paginateEpub(book, {
          title,
          settings: paginationSettings,
          pageHeight,
          isDark,
          smoothYield: openingRef.current,
          signal: lifetime.signal,
        }),
        extractEpubArtwork(book, coverUrl, title),
      ])
      await waitFlightHeadStart
      if (cancelled || lifetime.signal.aborted) {
        paginated.dispose()
        return
      }
      localPaginated = paginated
      paginatedRef.current = paginated

      const targetPos = hasMountedOnceRef.current
        ? currentPosRef.current
        : initialPosRef.current
      const startIndex = paginated.resolvePositionToPage(targetPos)

      const fromShelf =
        openingRef.current &&
        !hasMountedOnceRef.current &&
        host.clientWidth >= 768 &&
        !isPhoneLandscape() &&
        !!artwork &&
        animateRef.current
      const startClosed =
        fromShelf ||
        (hasMountedOnceRef.current &&
          closedStateRef.current &&
          !pendingLift.current)
      const savedBookmarks = readBookBookmarks(id).filter(
        (n) => n < paginated.count,
      )
      const audioPrefs = readAudioPrefs()
      const mounted = await mountBook(host, {
        count: paginated.count,
        renderPage: (index) => paginated.renderPage(index),
        initial: startIndex,
        single: singleRef.current || isPhoneLandscape(),
        pageAspect: PAGE_WIDTH / pageHeight,
        onCenterTap,
        startClosed,
        bookmarks: savedBookmarks,
        volume: audioPrefs.volume,
        muted: audioPrefs.muted,
        motion: animateRef.current,
        cover: artwork,
        coverFit: 'contain',
        onChange: (nextState) => {
          if (!cancelled) emitSnapshot(nextState, paginated)
        },
        onError: () => {
          // Non-fatal cover/2D fallback errors are handled gracefully by Folio.js
        },
      })

      if (cancelled || lifetime.signal.aborted) {
        mounted.destroy()
        paginated.dispose()
        return
      }

      hasMountedOnceRef.current = true
      pendingLift.current = fromShelf
      localReader = mounted
      readerRef.current = mounted
      setBuilding(false)
      emitSnapshot(mounted.state(), paginated)
      onReadyChangeRef.current(true)
    }

    void boot().catch((error: unknown) => {
      if (cancelled || lifetime.signal.aborted) return
      if (error instanceof DOMException && error.name === 'AbortError') return
      setBuilding(false)
      onErrorRef.current('reader.book3dFailed')
    })

    return () => {
      cancelled = true
      lifetime.abort()
      onReadyChangeRef.current(false)
      if (readerRef.current === localReader) readerRef.current = null
      if (paginatedRef.current === localPaginated) paginatedRef.current = null
      localReader?.destroy()
      localPaginated?.dispose()
    }
  }, [
    book,
    coverUrl,
    emitSnapshot,
    id,
    isDark,
    onCenterTap,
    pageHeight,
    paginationSettings,
    title,
  ])

  const updateAudio = useCallback(
    (patch: { volume?: number; muted?: boolean }) => {
      const instance = readerRef.current
      if (!instance) return
      const next = instance.setAudio(patch)
      setAudio(next)
      writeAudioPrefs(next)
    },
    [],
  )

  const toggleMute = useCallback(() => {
    const instance = readerRef.current
    if (!instance) return
    const current = instance.audioState()
    const next = instance.setAudio({
      muted: !current.muted && current.volume > 0,
      volume: current.volume || 0.72,
    })
    setAudio(next)
    writeAudioPrefs(next)
  }, [])

  const toggleSingle = useCallback(() => {
    const next = !single
    setSingle(next)
    singleRef.current = next
    readerRef.current?.setSingle(next)
  }, [single])

  // Reflow can temporarily reduce the page count. Only edit stored ribbon
  // bookmarks in response to a user action, never in a resize snapshot.
  const toggleBookmark = useCallback(
    (pageIndex?: number) => {
      const instance = readerRef.current
      if (!instance) return
      instance.toggleBookmark(pageIndex)
      writeBookBookmarks(id, instance.state().bookmarks)
    },
    [id],
  )

  useEffect(() => {
    controllerRef.current = {
      prev: () => readerRef.current?.prev(),
      next: () => readerRef.current?.next(),
      open: () => readerRef.current?.open(),
      close: () => readerRef.current?.close(),
      goToPage: async (index: number) => {
        const instance = readerRef.current
        if (!instance) return
        await instance.goTo(index)
      },
      goToFraction: async (fraction: number) => {
        const instance = readerRef.current
        const paginated = paginatedRef.current
        if (!instance || !paginated) return
        await instance.goTo(paginated.resolveFractionToPage(fraction))
      },
      goToHref: async (href: string) => {
        const instance = readerRef.current
        const paginated = paginatedRef.current
        if (!instance || !paginated) return
        const pageIndex = paginated.resolveHrefToPage(href)
        await instance.goTo(pageIndex)
        if (instance.state().closed) instance.open()
      },
      toggleBookmark,
      showCover: (side: CoverSide) => {
        readerRef.current?.showCover(side)
      },
    }
    return () => {
      controllerRef.current = null
    }
  }, [controllerRef, toggleBookmark])

  // Keyboard shortcuts for 3D reading experience
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        isEditableTarget(event.target)
      ) {
        return
      }
      const instance = readerRef.current
      if (!instance) return
      switch (event.key) {
        case 'ArrowLeft':
        case 'ArrowUp':
        case 'PageUp':
          event.preventDefault()
          instance.prev()
          break
        case 'ArrowRight':
        case 'ArrowDown':
        case 'PageDown':
          event.preventDefault()
          instance.next()
          break
        case ' ':
          event.preventDefault()
          if (event.shiftKey) instance.prev()
          else instance.next()
          break
        case 'm':
        case 'M':
          if (!event.repeat) toggleMute()
          break
        case 'b':
        case 'B':
          if (!event.repeat && !instance.state().closed) {
            toggleBookmark()
          }
          break
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggleBookmark, toggleMute])

  const closed = folioState?.closed ?? true
  const coverSide = folioState?.coverSide ?? 'front'
  const soundSilent = audio.muted || audio.volume <= 0

  useEffect(() => {
    const el = barRef.current
    if (!el) return
    el.inert = !chrome
  }, [chrome, building, folioState])

  return (
    <div
      className={`book3d-shell ${closed ? 'is-closed' : 'is-open'}`}
      data-mode={folioState?.mode ?? '3d'}
    >
      <div
        className="book3d-host"
        ref={hostRef}
        aria-label={t('reader.book3d')}
      />

      {building && (
        <p className="reader-message" role="status">
          {t('reader.buildingPages')}
        </p>
      )}

      {!building && folioState && (
        <div
          ref={barRef}
          className="book3d-bar"
          data-visible={chrome}
          data-closed={closed}
          aria-hidden={!chrome}
        >
          {closed ? (
            <>
              <nav className="book3d-faces" aria-label={t('reader.appearance')}>
                {(
                  [
                    ['front', t('reader.frontCover')],
                    ['spine', t('reader.spine')],
                    ['back', t('reader.backCover')],
                  ] as const
                ).map(([side, label]) => (
                  <button
                    key={side}
                    type="button"
                    className="book3d-face-btn"
                    aria-pressed={coverSide === side}
                    onClick={() => readerRef.current?.showCover(side)}
                  >
                    {label}
                  </button>
                ))}
              </nav>
              <button
                type="button"
                className="button primary book3d-open-btn"
                onClick={() => readerRef.current?.open()}
              >
                {t('reader.openBook')}
              </button>
            </>
          ) : (
            <div className="book3d-open-controls">
              <button
                type="button"
                className="book3d-pill"
                onClick={() => readerRef.current?.close()}
              >
                <BookClosedIcon size={15} />
                <span>{t('reader.closeBook')}</span>
              </button>

              <button
                type="button"
                className="book3d-pill book3d-layout"
                aria-pressed={single}
                onClick={toggleSingle}
                title={single ? t('reader.twoPages') : t('reader.singlePage')}
              >
                <SpreadIcon size={15} />
                <span>
                  {single ? t('reader.singlePage') : t('reader.twoPages')}
                </span>
              </button>

              {folioState.size === 2 &&
              folioState.index + 1 < folioState.count ? (
                <div
                  className="book3d-ribbon-group"
                  role="group"
                  aria-label={t('reader.bookmarks3d')}
                >
                  {[folioState.index, folioState.index + 1].map(
                    (pageIdx, slot) => {
                      const marked = folioState.bookmarks.includes(pageIdx)
                      return (
                        <button
                          key={pageIdx}
                          type="button"
                          className="book3d-pill book3d-ribbon-btn"
                          aria-pressed={marked}
                          onClick={() => toggleBookmark(pageIdx)}
                          title={t(
                            slot === 0
                              ? 'reader.bookmarkLeft'
                              : 'reader.bookmarkRight',
                            { page: pageIdx + 1 },
                          )}
                        >
                          <BookmarkIcon size={14} filled={marked} />
                          <span>{pageIdx + 1}</span>
                        </button>
                      )
                    },
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  className="book3d-pill book3d-ribbon-btn"
                  aria-pressed={folioState.bookmarks.includes(folioState.index)}
                  onClick={() => toggleBookmark(folioState.index)}
                  title={t(
                    folioState.bookmarks.includes(folioState.index)
                      ? 'reader.removeBookmark'
                      : 'reader.addBookmark',
                  )}
                >
                  <BookmarkIcon
                    size={14}
                    filled={folioState.bookmarks.includes(folioState.index)}
                  />
                  <span>{folioState.index + 1}</span>
                </button>
              )}

              <div className="book3d-audio">
                <button
                  type="button"
                  className="icon-button book3d-audio-btn"
                  aria-label={
                    soundSilent ? t('reader.soundOff') : t('reader.soundOn')
                  }
                  title={
                    soundSilent ? t('reader.soundOff') : t('reader.soundOn')
                  }
                  onClick={toggleMute}
                >
                  {soundSilent ? (
                    <VolumeMuteIcon size={15} />
                  ) : (
                    <VolumeIcon size={15} />
                  )}
                </button>
                <input
                  type="range"
                  className="book3d-volume"
                  min={0}
                  max={100}
                  step={1}
                  value={soundSilent ? 0 : Math.round(audio.volume * 100)}
                  aria-label={t('reader.bookVolume')}
                  onChange={(event) =>
                    updateAudio({
                      volume: event.target.valueAsNumber / 100,
                      muted: false,
                    })
                  }
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

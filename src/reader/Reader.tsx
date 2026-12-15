import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { isAndroid, useAndroidBack } from '../useAndroidBack'
import {
  View,
  type Relocation,
  type SearchMatch,
  type SectionLoad,
} from '../../vendor/foliate-js/view.js'
import type { EPUB, TocItem } from '../../vendor/foliate-js/epub.js'
import {
  AnnotationsIcon,
  Book3dIcon,
  BookmarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  ControlsIcon,
  HeadphonesIcon,
  ListIcon,
  SearchIcon,
  SlidersIcon,
  TypeIcon,
} from '../components/Icons'
import {
  errorKey,
  libraryApi,
  readerApi,
  speechApi,
  type VoicePack,
} from '../ipc'
import type {
  ReaderBook,
  ReaderSettings,
  ReadingPosition,
  VoiceLibrary,
} from '../ipc.generated'
import {
  AnnotationList,
  NoteEditor,
  SelectionTools,
  type NoteEditorDraft,
} from './AnnotationControls'
import { bookmarkOnPage, bookmarkPage, type BookmarkPage } from './annotations'
import { applyAppearance, defaultSettings, palette } from './appearance'
import {
  Book3DView,
  type Book3DController,
  type Book3DSnapshot,
} from './Book3DView'
import { locateAnchorInDocument, normalizeSyncText } from './book3dRenderer'
import { loadEpub } from './epubLoader'
import { NarrationPlayer, NarrationSettings } from './NarrationControls'
import {
  defaultNarrationOptions,
  idleNarration,
  Narrator,
  prepare3DPage,
} from './narration'
import { DebouncedWriter } from './persistence'
import { ContentsList, ReaderSettingsPanel } from './ReaderControls'
import { useReaderAnnotations } from './useReaderAnnotations'
import './reader.css'

type Panel = 'contents' | 'search' | 'annotations' | 'appearance' | 'narration'
type ReaderViewMode = '3d' | 'text'

const VIEW_MODE_KEY = 'folio/reader-view-mode'

function readSavedViewMode(): ReaderViewMode {
  const fallback = isAndroid ? 'text' : '3d'
  try {
    const saved = localStorage.getItem(VIEW_MODE_KEY)
    return saved === 'text' || saved === '3d' ? saved : fallback
  } catch {
    return fallback
  }
}

interface BookSession {
  book: EPUB
  descriptor: ReaderBook
  coverUrl: string | null
}

interface SharedPosition {
  cfi: string | null
  fraction: number | null
  sectionIndex: number | null
  sectionFraction: number | null
  snippet: string
  charOffsetInSection: number | null
  from3D: boolean
  fromText: boolean
}

const emptySharedPosition: SharedPosition = {
  cfi: null,
  fraction: null,
  sectionIndex: null,
  sectionFraction: null,
  snippet: '',
  charOffsetInSection: null,
  from3D: false,
  fromText: false,
}

interface ReaderLocation {
  fraction: number
  chapter?: TocItem | undefined
  section: { current: number; total: number }
  pagesRemaining?: number | undefined
}

interface SearchGroup {
  label: string
  subitems: SearchMatch[]
}

function editable(target: EventTarget | null) {
  if (!target || !('closest' in target) || typeof target.closest !== 'function')
    return false
  return Boolean(
    target.closest(
      'input, textarea, select, button, a[href], [contenteditable="true"]',
    ),
  )
}

function keyAction(event: KeyboardEvent, view: View) {
  if (
    event.defaultPrevented ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    (event.shiftKey && event.key.startsWith('Arrow')) ||
    editable(event.target)
  )
    return
  switch (event.key) {
    case 'ArrowLeft':
      return () => view.goLeft()
    case 'ArrowRight':
      return () => view.goRight()
    case 'ArrowUp':
    case 'PageUp':
      return () => view.prev()
    case 'ArrowDown':
    case 'PageDown':
      return () => view.next()
    case ' ':
      return () => (event.shiftKey ? view.prev() : view.next())
  }
}

export function Reader({
  id,
  title,
  onBack,
}: {
  id: string
  title: string
  onBack: () => void
}) {
  const { t } = useTranslation()
  const target = useRef<HTMLDivElement>(null)
  const viewRef = useRef<View | null>(null)
  const book3dRef = useRef<Book3DController | null>(null)
  const darkMedia = useMemo(
    () => matchMedia('(prefers-color-scheme: dark)'),
    [],
  )
  const [isDark, setDark] = useState(darkMedia.matches)
  const [settings, setSettings] = useState(defaultSettings)
  const [viewMode, setViewModeState] =
    useState<ReaderViewMode>(readSavedViewMode)
  const [bookSession, setBookSession] = useState<BookSession | null>(null)
  const [book3dReady, setBook3dReady] = useState(false)
  const [book3dSnapshot, setBook3dSnapshot] = useState<Book3DSnapshot | null>(
    null,
  )
  const [reader, setReader] = useState<View | null>(null)
  const narrator = useRef<Narrator | null>(null)
  const [speech, setSpeech] = useState(idleNarration)
  const [voiceLibrary, setVoiceLibrary] = useState<VoiceLibrary>({
    voices: [],
    zeroTtsDownloadable: false,
    vieNeuDownloadable: [],
  })
  const [downloadBusy, setDownloadBusy] = useState<VoicePack | null>(null)
  const [downloadPercent, setDownloadPercent] = useState(0)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [speechOptions, setSpeechOptions] = useState(defaultNarrationOptions)
  const ready = viewMode === '3d' ? book3dReady : reader !== null
  const sharedPositionRef = useRef<SharedPosition>({ ...emptySharedPosition })
  const pendingTextActionRef = useRef<'search' | 'narration' | null>(null)
  const annotations = useReaderAnnotations(id, reader)
  const {
    observe: observeSelection,
    clearSelection,
    flush: flushAnnotations,
  } = annotations
  const [page, setPage] = useState<BookmarkPage | null>(null)
  const [noteDraft, setNoteDraft] = useState<NoteEditorDraft | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [warning, setWarning] = useState(false)
  const [location, setLocation] = useState<ReaderLocation | null>(null)
  const [markers, setMarkers] = useState<number[]>([])
  const [toc, setToc] = useState<TocItem[]>([])
  const [panel, setPanel] = useState<Panel | null>(null)
  const [chrome, setChrome] = useState(true)
  const [closing, setClosing] = useState(false)
  const [seek, setSeek] = useState<number | null>(null)
  const seekTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [query, setQuery] = useState('')
  const [searchGroups, setSearchGroups] = useState<SearchGroup[]>([])
  const [searched, setSearched] = useState(false)
  const [searchProgress, setSearchProgress] = useState<number | null>(null)
  const searchAbort = useRef<AbortController | null>(null)
  const preferences = useRef(defaultSettings)
  const positionWriter = useMemo(
    () =>
      new DebouncedWriter<ReadingPosition>(
        (position) => readerApi.savePosition(id, position),
        () => setWarning(true),
      ),
    [id],
  )
  const settingsWriter = useMemo(
    () =>
      new DebouncedWriter<ReaderSettings>(readerApi.saveSettings, () =>
        setWarning(true),
      ),
    [],
  )
  const flush = useCallback(async () => {
    await Promise.all([
      positionWriter.flush(),
      settingsWriter.flush(),
      flushAnnotations(),
    ])
  }, [flushAnnotations, positionWriter, settingsWriter])

  const updateVoiceLibrary = useCallback((library: VoiceLibrary) => {
    setVoiceLibrary(library)
    const first = library.voices[0]
    if (first)
      setSpeechOptions((previous) =>
        library.voices.some((voice) => voice.id === previous.voiceId)
          ? previous
          : { ...previous, voiceId: first.id },
      )
  }, [])

  useEffect(() => {
    if (!reader) return
    let active = true
    const engine = new Narrator(reader, setSpeech, (cfi, location) => {
      const fraction = Number.isFinite(location.fraction)
        ? location.fraction
        : 0
      positionWriter.schedule({
        cfi,
        fraction,
        finished: fraction >= 0.999 && reader.renderer?.atEnd === true,
      })
    })
    narrator.current = engine
    void speechApi
      .voices()
      .then((result) => {
        if (active) updateVoiceLibrary(result)
      })
      .catch(() => undefined)
    return () => {
      active = false
      engine.dispose()
      narrator.current = null
    }
  }, [positionWriter, reader, updateVoiceLibrary])

  useEffect(() => {
    narrator.current?.setOptions(speechOptions)
  }, [reader, speechOptions])

  useEffect(() => {
    if (reader && (!isAndroid || voiceLibrary.voices.length))
      narrator.current?.enablePreparation()
  }, [reader, voiceLibrary.voices.length])

  const visible3DText = viewMode === '3d' ? book3dSnapshot?.pageText : undefined
  useEffect(() => {
    if (visible3DText) return prepare3DPage(visible3DText, speechOptions)
  }, [visible3DText, speechOptions])

  useEffect(() => {
    const update = () => setDark(darkMedia.matches)
    darkMedia.addEventListener('change', update)
    return () => darkMedia.removeEventListener('change', update)
  }, [darkMedia])

  const switchViewMode = useCallback(
    (nextMode: ReaderViewMode) => {
      if (nextMode === viewMode) return
      if (nextMode === '3d') {
        narrator.current?.stop()
        clearSelection()
        setPanel((current) =>
          current === 'search' || current === 'narration' ? null : current,
        )
      }
      try {
        localStorage.setItem(VIEW_MODE_KEY, nextMode)
      } catch {
        // Ignore storage errors
      }
      setViewModeState(nextMode)
    },
    [clearSelection, viewMode],
  )

  useEffect(() => {
    if (viewMode !== 'text' || !reader) return
    const pending = pendingTextActionRef.current
    if (!pending) return
    pendingTextActionRef.current = null
    if (pending === 'search') {
      setPanel('search')
    } else if (pending === 'narration') {
      void narrator.current?.start()
    }
  }, [reader, viewMode])

  useEffect(() => {
    if (viewMode === 'text' && viewRef.current && reader)
      applyAppearance(viewRef.current, settings, isDark)
  }, [isDark, reader, settings, viewMode])

  // Load shared EPUB session once per opened book `id`.
  useEffect(() => {
    const lifetime = new AbortController()
    const { signal } = lifetime
    let loadedBook: EPUB | undefined

    setBookSession(null)
    setReader(null)
    setBook3dReady(false)
    setBook3dSnapshot(null)
    setProblem(null)

    const load = async () => {
      const [descriptor, saved, coverUrl] = await Promise.all([
        readerApi.open(id),
        readerApi.settings(),
        libraryApi.cover(id).catch(() => null),
      ])
      if (signal.aborted) return
      loadedBook = await loadEpub(id, descriptor)
      if (signal.aborted) {
        loadedBook.destroy()
        return
      }
      preferences.current = saved
      setSettings(saved)
      setToc(loadedBook.toc ?? [])
      sharedPositionRef.current = {
        ...emptySharedPosition,
        cfi: descriptor.cfi,
      }
      setBookSession({ book: loadedBook, descriptor, coverUrl })
    }

    const loading = load().catch((error: unknown) => {
      if (signal.aborted) return
      const key = errorKey(error)
      setProblem(key === 'errors.unexpected' ? 'reader.failed' : key)
    })

    return () => {
      lifetime.abort()
      void loading.then(() => {
        loadedBook?.destroy()
      })
    }
  }, [id])

  // Mount foliate-js View only when `viewMode === 'text'`.
  useEffect(() => {
    if (viewMode !== 'text' || !bookSession) {
      setReader(null)
      return
    }
    const host = target.current
    if (!host) return
    const lifetime = new AbortController()
    const { signal } = lifetime
    const { book, descriptor } = bookSession
    const initialTarget = { ...sharedPositionRef.current }
    let view: View | undefined
    let positioned = false

    const computeSectionFraction = (activeView: View) => {
      const page = activeView.renderer?.page
      const pages = activeView.renderer?.pages
      if (typeof page === 'number' && typeof pages === 'number') {
        if (pages <= 3) return 0
        return Math.max(0, Math.min(1, (page - 1) / (pages - 3)))
      }
      return null
    }

    const syncFromRelocation = (
      activeView: View,
      detail: Relocation,
      commitShared: boolean,
    ) => {
      const fraction = Number.isFinite(detail.fraction)
        ? Math.max(0, Math.min(1, detail.fraction))
        : 0
      const page = activeView.renderer?.page
      const pages = activeView.renderer?.pages
      setLocation({
        fraction,
        chapter: detail.tocItem,
        section: detail.section,
        pagesRemaining:
          typeof page === 'number' &&
          typeof pages === 'number' &&
          preferences.current.flow === 'paginated'
            ? Math.max(0, pages - page - 2)
            : undefined,
      })
      if (commitShared) {
        sharedPositionRef.current = {
          cfi: detail.cfi || sharedPositionRef.current.cfi,
          fraction,
          sectionIndex: detail.section.current,
          sectionFraction: computeSectionFraction(activeView),
          snippet: normalizeSyncText(detail.range?.toString() ?? ''),
          charOffsetInSection: null,
          from3D: false,
          fromText: true,
        }
        if (detail.cfi) {
          positionWriter.schedule({
            cfi: detail.cfi,
            fraction,
            finished: fraction >= 0.999 && activeView.renderer?.atEnd === true,
          })
          setPage(bookmarkPage(activeView, detail))
        }
      } else if (detail.cfi) {
        setPage(bookmarkPage(activeView, detail))
      }
    }

    const changePage = (event: KeyboardEvent) => {
      if (!view) return
      const action = keyAction(event, view)
      if (action) {
        event.preventDefault()
        clearSelection()
        void action().catch(() => setProblem('reader.failed'))
      }
    }

    const open = async () => {
      view = new View()
      viewRef.current = view
      host.append(view)
      view.addEventListener(
        'external-link',
        (event) => event.preventDefault(),
        { signal },
      )
      view.addEventListener(
        'relocate',
        (event) => {
          if (!view) return
          const detail = (event as CustomEvent<Relocation>).detail
          syncFromRelocation(view, detail, positioned)
        },
        { signal },
      )
      view.addEventListener(
        'load',
        (event) => {
          const { doc, index } = (event as CustomEvent<SectionLoad>).detail
          if (view) observeSelection(doc, index, view, signal)
          if (!doc.documentElement.lang && descriptor.language)
            doc.documentElement.lang = descriptor.language
          doc.addEventListener('keydown', changePage, { signal })
          let touch: { x: number; y: number } | null = null
          doc.addEventListener(
            'pointerdown',
            (pointer) => {
              touch =
                pointer.pointerType === 'touch'
                  ? { x: pointer.clientX, y: pointer.clientY }
                  : null
            },
            { signal },
          )
          doc.addEventListener(
            'pointercancel',
            () => {
              touch = null
            },
            { signal },
          )
          doc.addEventListener(
            'pointerup',
            (pointer) => {
              const start = touch
              touch = null
              if (
                !start ||
                editable(pointer.target) ||
                !doc.getSelection()?.isCollapsed ||
                Math.hypot(
                  start.x - pointer.clientX,
                  start.y - pointer.clientY,
                ) > 12
              )
                return
              const width = doc.defaultView?.innerWidth ?? 0
              if (
                preferences.current.flow === 'paginated' &&
                width &&
                pointer.clientX < width * 0.18
              ) {
                void view?.goLeft().catch(() => setProblem('reader.failed'))
              } else if (
                preferences.current.flow === 'paginated' &&
                width &&
                pointer.clientX > width * 0.82
              ) {
                void view?.goRight().catch(() => setProblem('reader.failed'))
              } else {
                setChrome((visible) => !visible)
                setPanel(null)
              }
            },
            { signal },
          )
        },
        { signal },
      )
      window.addEventListener('keydown', changePage, { signal })
      await view.open(book)
      if (signal.aborted) return
      applyAppearance(view, preferences.current, darkMedia.matches)
      const savedPosition = initialTarget.cfi ?? descriptor.cfi
      if (
        initialTarget.from3D &&
        initialTarget.sectionIndex != null &&
        view.renderer?.goTo
      ) {
        try {
          await view.renderer.goTo({
            index: initialTarget.sectionIndex,
            anchor: (doc) =>
              locateAnchorInDocument(
                doc,
                initialTarget.snippet,
                initialTarget.charOffsetInSection,
                initialTarget.sectionFraction,
              ),
          })
        } catch {
          // Fallback to CFI/fraction positioning below
        }
      }
      if (!view.lastLocation) {
        try {
          await view.init({
            ...(savedPosition ? { lastLocation: savedPosition } : {}),
            showTextStart: false,
          })
        } catch (error) {
          if (!savedPosition) throw error
          await view.goToTextStart()
        }
        if (initialTarget.from3D && initialTarget.fraction != null) {
          await view.goToFraction(initialTarget.fraction)
        }
      }
      if (!view.lastLocation) throw new Error('No renderable EPUB location')
      if (signal.aborted) return
      positioned = true
      syncFromRelocation(view, view.lastLocation, true)
      setMarkers(
        view
          .getSectionFractions()
          .slice(1, -1)
          .filter((value) => value > 0 && value < 1),
      )
      setReader(view)
    }

    const opening = open().catch((error: unknown) => {
      if (signal.aborted) return
      const key = errorKey(error)
      setProblem(key === 'errors.unexpected' ? 'reader.failed' : key)
    })
    return () => {
      lifetime.abort()
      setReader(null)
      if (viewRef.current === view) viewRef.current = null
      view?.remove()
      void opening.then(() => {
        view?.close()
      })
    }
  }, [
    bookSession,
    clearSelection,
    darkMedia,
    observeSelection,
    positionWriter,
    viewMode,
  ])

  useEffect(() => {
    if (isAndroid) return
    let disposed = false
    let disposeWindow: (() => void) | undefined
    const applicationWindow = getCurrentWindow()
    void applicationWindow
      .onCloseRequested(async (event) => {
        event.preventDefault()
        try {
          narrator.current?.stop()
          await flush()
          await applicationWindow.destroy()
        } catch {
          setWarning(true)
        }
      })
      .then((dispose) => {
        if (disposed) dispose()
        else disposeWindow = dispose
      })
      .catch(() => setWarning(true))

    return () => {
      disposed = true
      disposeWindow?.()
    }
  }, [flush])

  useEffect(() => {
    const save = () => void flush().catch(() => setWarning(true))
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') save()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', save)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', save)
      if (seekTimer.current !== null) clearTimeout(seekTimer.current)
      searchAbort.current?.abort()
      void flush().catch(() => undefined)
    }
  }, [flush])

  async function back() {
    setClosing(true)
    try {
      narrator.current?.stop()
      await flush()
      onBack()
    } catch {
      setWarning(true)
      setClosing(false)
    }
  }

  const handleBook3DStateChange = useCallback(
    (snapshot: Book3DSnapshot) => {
      setBook3dSnapshot(snapshot)
      const cfi =
        snapshot.cfi || snapshot.sectionCfi || sharedPositionRef.current.cfi
      sharedPositionRef.current = {
        cfi,
        fraction: snapshot.fraction,
        sectionIndex: snapshot.sectionIndex,
        sectionFraction: snapshot.sectionFraction,
        snippet: snapshot.snippet,
        charOffsetInSection: snapshot.charOffsetInSection,
        from3D: true,
        fromText: false,
      }
      if (cfi && cfi.startsWith('epubcfi(') && cfi.endsWith(')')) {
        positionWriter.schedule({
          cfi,
          fraction: snapshot.fraction,
          finished: snapshot.fraction >= 0.999,
        })
      }
    },
    [positionWriter],
  )

  const handleBook3DError = useCallback(
    (messageKey: string) => {
      setProblem(messageKey)
      switchViewMode('text')
    },
    [switchViewMode],
  )

  function navigate(navigation: (view: View) => Promise<unknown>) {
    clearSelection()
    if (viewRef.current)
      void navigation(viewRef.current).catch(() => setProblem('reader.failed'))
  }

  function openTarget(href: string) {
    setPanel(null)
    if (viewMode === '3d') {
      void book3dRef.current?.goToHref(href)
      return
    }
    navigate((view) => view.goTo(href))
  }

  function openAnnotationTarget(cfi: string) {
    setPanel(null)
    if (viewMode === '3d') {
      sharedPositionRef.current = {
        ...emptySharedPosition,
        cfi,
      }
      switchViewMode('text')
      return
    }
    navigate((view) => view.goTo(cfi))
  }

  function moveProgress(value: number) {
    setSeek(value)
    if (seekTimer.current !== null) clearTimeout(seekTimer.current)
    seekTimer.current = setTimeout(() => {
      if (viewMode === '3d') {
        const controller = book3dRef.current
        if (!controller) {
          setSeek(null)
          return
        }
        void controller.goToFraction(value).finally(() => setSeek(null))
        return
      }
      navigate(async (view) => {
        await view.goToFraction(value)
        setSeek(null)
      })
    }, 150)
  }

  async function search() {
    const view = viewRef.current
    const needle = query.trim().replace(/\s+/g, ' ')
    if (!view || !needle || searchAbort.current) return
    const controller = new AbortController()
    searchAbort.current = controller
    setSearched(false)
    setSearchGroups([])
    setSearchProgress(0)
    try {
      for await (const item of view.search({
        query: needle,
        matchCase: false,
        matchDiacritics: false,
        locales: 'en',
      })) {
        if (controller.signal.aborted || item === 'done') break
        if ('progress' in item) setSearchProgress(item.progress)
        else setSearchGroups((groups) => [...groups, item])
      }
      if (!controller.signal.aborted) setSearched(true)
    } catch {
      if (!controller.signal.aborted) setProblem('reader.failed')
    } finally {
      searchAbort.current = null
      if (!controller.signal.aborted) setSearchProgress(null)
    }
  }

  const book3dState = book3dSnapshot?.state ?? null
  const book3dMarked = book3dState
    ? book3dState.bookmarks.includes(book3dState.index) ||
      (book3dState.size === 2 &&
        book3dState.bookmarks.includes(book3dState.index + 1))
    : false
  const book3dPageRange = book3dState
    ? book3dState.size === 2 && book3dState.index + 1 < book3dState.count
      ? `${book3dState.index + 1}–${book3dState.index + 2}`
      : `${book3dState.index + 1}`
    : ''
  const progress =
    seek ??
    (viewMode === '3d'
      ? (book3dSnapshot?.fraction ?? 0)
      : (location?.fraction ?? 0))
  const colors = palette(settings.theme, isDark)
  const markerInterval = Math.max(1, Math.ceil(markers.length / 120))
  const bookmark = bookmarkOnPage(annotations.items, page)
  const selection =
    viewMode === 'text' &&
    annotations.selection?.index === location?.section.current
      ? annotations.selection
      : null
  const activeBookmark = viewMode === '3d' ? book3dMarked : Boolean(bookmark)
  useAndroidBack(true, () => {
    if (closing) return
    if (selection) clearSelection()
    else if (panel) setPanel(null)
    else if (!chrome) setChrome(true)
    else void back()
  })
  const bookmarkLabel = t(
    activeBookmark ? 'reader.removeBookmark' : 'reader.addBookmark',
  )
  const panelName =
    panel === 'narration'
      ? t('speech.options')
      : panel
        ? t(`reader.${panel}`)
        : ''
  return (
    <main
      className="reader-shell"
      data-reader-theme={settings.theme}
      style={{ backgroundColor: colors.paper, color: colors.ink }}
    >
      {chrome ? (
        <header className="reader-toolbar">
          <button
            type="button"
            className="button ghost reader-back"
            onClick={() => void back()}
            disabled={closing}
          >
            <ChevronLeftIcon size={17} />
            <span>{t('reader.back')}</span>
          </button>
          <h1 className="reader-title">{title}</h1>
          <nav className="reader-tools" aria-label={t('reader.controls')}>
            <button
              type="button"
              className="icon-button reader-tool-btn"
              disabled={!bookSession}
              aria-pressed={viewMode === '3d'}
              aria-label={
                viewMode === '3d' ? t('reader.textView') : t('reader.book3d')
              }
              title={
                viewMode === '3d' ? t('reader.textView') : t('reader.book3d')
              }
              onClick={() => switchViewMode(viewMode === '3d' ? 'text' : '3d')}
            >
              <Book3dIcon size={17} />
            </button>
            {(
              [
                ['contents', <ListIcon size={17} />],
                ['search', <SearchIcon size={17} />],
                ['annotations', <AnnotationsIcon size={17} />],
                ['appearance', <TypeIcon size={17} />],
              ] as const
            ).map(([name, icon]) => (
              <button
                type="button"
                className="icon-button reader-tool-btn"
                key={name}
                disabled={!ready}
                aria-expanded={panel === name}
                aria-label={t(`reader.${name}`)}
                title={t(`reader.${name}`)}
                onClick={() => {
                  if (name === 'search' && viewMode === '3d') {
                    pendingTextActionRef.current = 'search'
                    switchViewMode('text')
                    return
                  }
                  setPanel(panel === name ? null : name)
                }}
              >
                {icon}
              </button>
            ))}
            <button
              type="button"
              className="icon-button reader-tool-btn reader-read-aloud"
              disabled={!ready}
              aria-label={t('speech.readAloud')}
              title={t('speech.readAloud')}
              onClick={() => {
                if (viewMode === '3d') {
                  pendingTextActionRef.current = 'narration'
                  switchViewMode('text')
                  return
                }
                if (speech.status === 'idle') void narrator.current?.start()
                else if (speech.status !== 'loading')
                  setPanel(panel === 'narration' ? null : 'narration')
              }}
              aria-expanded={panel === 'narration'}
            >
              <HeadphonesIcon size={17} />
            </button>
            <button
              type="button"
              className="icon-button reader-tool-btn"
              disabled={!ready}
              aria-expanded={panel === 'narration'}
              aria-label={t('speech.voice')}
              title={t('speech.voice')}
              onClick={() => {
                if (viewMode === '3d') {
                  switchViewMode('text')
                  setPanel('narration')
                  return
                }
                setPanel(panel === 'narration' ? null : 'narration')
              }}
            >
              <SlidersIcon size={17} />
            </button>
            <button
              type="button"
              className="icon-button reader-tool-btn reader-bookmark"
              disabled={
                viewMode === '3d'
                  ? !ready || Boolean(book3dState?.closed)
                  : !ready || !page || !annotations.loaded || annotations.busy
              }
              aria-pressed={activeBookmark}
              aria-label={bookmarkLabel}
              title={bookmarkLabel}
              onClick={() => {
                if (viewMode === '3d') {
                  book3dRef.current?.toggleBookmark()
                  return
                }
                if (bookmark) void annotations.remove(bookmark.id)
                else if (page)
                  void annotations.save({
                    kind: 'bookmark',
                    cfi: page.cfi,
                    text: page.text,
                    note: null,
                    color: null,
                  })
              }}
            >
              <BookmarkIcon size={17} filled={activeBookmark} />
            </button>
            {viewMode === '3d' && (
              <button
                type="button"
                className="icon-button reader-tool-btn"
                aria-label={t('reader.hideControls')}
                title={t('reader.hideControls')}
                onClick={() => {
                  setPanel(null)
                  setChrome(false)
                }}
              >
                <ControlsIcon size={17} />
              </button>
            )}
          </nav>
        </header>
      ) : (
        <button
          className="icon-button reader-reveal"
          type="button"
          aria-label={t('reader.showControls')}
          title={t('reader.showControls')}
          onClick={() => setChrome(true)}
        >
          <ControlsIcon size={17} />
        </button>
      )}

      {warning && (
        <p className="reader-warning" role="alert">
          {t('reader.saveFailed')}{' '}
          <button
            className="text-button"
            type="button"
            onClick={() =>
              void flush()
                .then(() => setWarning(false))
                .catch(() => undefined)
            }
          >
            {t('retry')}
          </button>
        </p>
      )}

      <div className="reader-body">
        {panel && (
          <aside className="reader-panel" aria-label={panelName}>
            <div className="reader-panel-header">
              <h2>{panelName}</h2>
              <button
                type="button"
                className="icon-button"
                aria-label={t('close')}
                title={t('close')}
                onClick={() => setPanel(null)}
              >
                <CloseIcon size={16} />
              </button>
            </div>
            <div className="reader-panel-body">
              {panel === 'contents' &&
                (toc.length ? (
                  <ContentsList
                    entries={toc}
                    active={location?.chapter?.id}
                    open={openTarget}
                  />
                ) : (
                  <p className="muted">{t('reader.emptyToc')}</p>
                ))}
              {panel === 'appearance' && (
                <ReaderSettingsPanel
                  settings={settings}
                  viewMode={viewMode}
                  onViewModeChange={switchViewMode}
                  change={(value) => {
                    preferences.current = value
                    setSettings(value)
                    settingsWriter.schedule(value)
                  }}
                />
              )}
              {panel === 'narration' && (
                <NarrationSettings
                  library={voiceLibrary}
                  downloadBusy={downloadBusy}
                  downloadPercent={downloadPercent}
                  downloadError={downloadError}
                  onVoiceImported={(voice) =>
                    setVoiceLibrary((library) =>
                      library.voices.some(({ id }) => id === voice.id)
                        ? library
                        : { ...library, voices: [...library.voices, voice] },
                    )
                  }
                  download={(pack) => {
                    setDownloadBusy(pack)
                    setDownloadPercent(0)
                    setDownloadError(null)
                    void speechApi
                      .downloadVoice(
                        pack,
                        isAndroid ? setDownloadPercent : undefined,
                      )
                      .then(updateVoiceLibrary)
                      .catch((error: unknown) =>
                        setDownloadError(errorKey(error)),
                      )
                      .finally(() => setDownloadBusy(null))
                  }}
                  options={speechOptions}
                  change={setSpeechOptions}
                  narrator={narrator.current}
                  active={speech.sentence !== null}
                />
              )}
              {panel === 'annotations' && (
                <>
                  {viewMode === '3d' && book3dState && (
                    <section className="book3d-ribbon-marks">
                      <h3>{t('reader.bookmarks3d')}</h3>
                      {book3dState.bookmarks.length ? (
                        <ul className="book3d-ribbon-list">
                          {book3dState.bookmarks.map((pageIndex) => (
                            <li key={pageIndex} className="book3d-ribbon-item">
                              <button
                                type="button"
                                className="book3d-ribbon-jump"
                                onClick={() => {
                                  setPanel(null)
                                  void book3dRef.current
                                    ?.goToPage(pageIndex)
                                    .then(() => book3dRef.current?.open())
                                }}
                              >
                                <BookmarkIcon size={14} filled />
                                <span>
                                  {t('reader.pageCounter', {
                                    range: String(pageIndex + 1),
                                    total: book3dState.count,
                                  })}
                                </span>
                              </button>
                              <button
                                type="button"
                                className="icon-button"
                                aria-label={t('reader.removeBookmark')}
                                title={t('reader.removeBookmark')}
                                onClick={() =>
                                  book3dRef.current?.toggleBookmark(pageIndex)
                                }
                              >
                                <CloseIcon size={14} />
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="muted">{t('reader.noBookmarks3d')}</p>
                      )}
                    </section>
                  )}
                  {annotations.loaded ? (
                    <AnnotationList
                      items={annotations.items}
                      busy={annotations.busy}
                      jump={openAnnotationTarget}
                      edit={({ cfi, text, note }) => {
                        annotations.dismissFeedback()
                        setNoteDraft({ cfi, text, note })
                      }}
                      remove={(id) => void annotations.remove(id)}
                    />
                  ) : (
                    <p className="muted" role="status">
                      {t(annotations.feedback ?? 'reader.annotationsLoading')}
                    </p>
                  )}
                </>
              )}
              {panel === 'search' && (
                <>
                  <form
                    className="reader-search"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void search()
                    }}
                  >
                    <input
                      type="search"
                      aria-label={t('reader.query')}
                      placeholder={t('reader.query')}
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                    <button
                      type="submit"
                      className="button primary"
                      disabled={searchProgress !== null || !query.trim()}
                    >
                      {t('reader.find')}
                    </button>
                  </form>
                  {searchProgress !== null && (
                    <p className="muted" role="status">
                      {t('reader.finding', {
                        percent: Math.round(searchProgress * 100),
                      })}
                    </p>
                  )}
                  {searched && !searchGroups.length && (
                    <p className="muted">{t('reader.noResults')}</p>
                  )}
                  <ul className="reader-results">
                    {searchGroups.flatMap((group) =>
                      group.subitems.map(({ cfi, excerpt }) => (
                        <li key={cfi}>
                          <button type="button" onClick={() => openTarget(cfi)}>
                            {group.label && (
                              <span className="reader-result-chapter">
                                {group.label}
                              </span>
                            )}
                            {excerpt.pre}
                            <mark>{excerpt.match}</mark>
                            {excerpt.post}
                          </button>
                        </li>
                      )),
                    )}
                  </ul>
                </>
              )}
            </div>
          </aside>
        )}
        <div className="reader-stage">
          {viewMode === '3d' && bookSession ? (
            <Book3DView
              id={id}
              title={bookSession.descriptor.title || title}
              book={bookSession.book}
              coverUrl={bookSession.coverUrl}
              settings={settings}
              isDark={isDark}
              initialPosition={{
                cfi:
                  sharedPositionRef.current.cfi ?? bookSession.descriptor.cfi,
                fraction: sharedPositionRef.current.fraction,
                sectionIndex: sharedPositionRef.current.sectionIndex,
                sectionFraction: sharedPositionRef.current.sectionFraction,
                snippet: sharedPositionRef.current.snippet,
                fromText: sharedPositionRef.current.fromText,
              }}
              chrome={chrome}
              controllerRef={book3dRef}
              onStateChange={handleBook3DStateChange}
              onReadyChange={setBook3dReady}
              onError={handleBook3DError}
            />
          ) : (
            <div className="reader-page" ref={target} />
          )}
          {speech.error && (
            <div className="reader-annotation-feedback" role="alert">
              {t(speech.error)}
              <button
                className="text-button"
                type="button"
                onClick={() => setPanel('narration')}
              >
                {t('speech.options')}
              </button>
              <button
                className="text-button"
                type="button"
                onClick={() => narrator.current?.stop()}
              >
                {t('close')}
              </button>
            </div>
          )}
          {annotations.feedback && !noteDraft && (
            <div className="reader-annotation-feedback" role="alert">
              {t(annotations.feedback)}
              {annotations.feedback === 'reader.annotationsLoadFailed' ? (
                <button
                  className="text-button"
                  type="button"
                  onClick={annotations.retry}
                >
                  {t('retry')}
                </button>
              ) : (
                <button
                  className="text-button"
                  type="button"
                  onClick={annotations.dismissFeedback}
                >
                  {t('close')}
                </button>
              )}
            </div>
          )}
          {selection && !noteDraft && (
            <SelectionTools
              disabled={annotations.busy || !annotations.loaded}
              highlight={(color) => {
                const { cfi, text } = selection
                void annotations
                  .save({ kind: 'highlight', cfi, text, color, note: null })
                  .then((saved) => {
                    if (saved) clearSelection()
                  })
              }}
              note={() => {
                const { cfi, text } = selection
                const existing = annotations.items.find(
                  (item) => item.kind === 'note' && item.cfi === cfi,
                )
                annotations.dismissFeedback()
                setNoteDraft({ cfi, text, note: existing?.note ?? null })
                clearSelection()
              }}
              copy={() => void annotations.copy(selection.text)}
              readFromHere={() => {
                void narrator.current?.start(selection.cfi)
                clearSelection()
              }}
              dismiss={clearSelection}
            />
          )}
          {problem && (
            <p className="reader-message" role="alert">
              {t(problem)}
            </p>
          )}
          {!problem && (!bookSession || (viewMode === 'text' && !ready)) && (
            <p className="reader-message" role="status">
              {t('reader.loading')}
            </p>
          )}
        </div>
      </div>
      {noteDraft && (
        <NoteEditor
          draft={noteDraft}
          busy={annotations.busy}
          feedback={annotations.feedback}
          close={() => {
            annotations.dismissFeedback()
            setNoteDraft(null)
          }}
          save={(note) => {
            const { cfi, text } = noteDraft
            void annotations
              .save({ kind: 'note', cfi, text, note, color: null })
              .then((saved) => {
                if (saved) setNoteDraft(null)
              })
          }}
        />
      )}

      {chrome && ready && (viewMode === 'text' || !book3dState?.closed) && (
        <footer className="reader-footer">
          <button
            type="button"
            className="icon-button reader-arrow"
            disabled={viewMode === '3d' && !book3dState?.canPrev}
            aria-label={t('reader.prev')}
            title={t('reader.prev')}
            onClick={() => {
              if (viewMode === '3d') book3dRef.current?.prev()
              else navigate((view) => view.prev())
            }}
          >
            <ChevronLeftIcon size={17} />
          </button>
          <div className="reader-progress">
            {viewMode === 'text' && (
              <div className="reader-ticks" aria-hidden="true">
                {markers.map(
                  (value, index) =>
                    index % markerInterval === 0 && (
                      <i key={index} style={{ left: `${value * 100}%` }} />
                    ),
                )}
              </div>
            )}
            <input
              type="range"
              min="0"
              max="1"
              step="0.001"
              value={progress}
              onChange={(event) => moveProgress(event.target.valueAsNumber)}
              aria-label={t('reader.seek')}
              aria-valuetext={t('reader.percent', {
                percent: Math.round(progress * 100),
              })}
            />
            <div className="reader-caption">
              <span>
                {viewMode === '3d'
                  ? book3dSnapshot?.chapterLabel ||
                    (book3dSnapshot &&
                      t('reader.section', {
                        current: book3dSnapshot.sectionIndex + 1,
                        total: book3dSnapshot.sectionTotal,
                      }))
                  : location?.chapter?.label ||
                    (location?.section &&
                      t('reader.section', {
                        current: location.section.current + 1,
                        total: location.section.total,
                      }))}
              </span>
              <div className="reader-caption-meta">
                {viewMode === '3d' && book3dState && (
                  <span>
                    {t('reader.pageCounter', {
                      range: book3dPageRange,
                      total: book3dState.count,
                    })}
                  </span>
                )}
                {viewMode === 'text' &&
                  typeof location?.pagesRemaining === 'number' && (
                    <span>
                      {t('reader.remaining', {
                        count: location.pagesRemaining,
                      })}
                    </span>
                  )}
                <output>
                  {t('reader.percent', { percent: Math.round(progress * 100) })}
                </output>
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-button reader-arrow"
            disabled={viewMode === '3d' && !book3dState?.canNext}
            aria-label={t('reader.next')}
            title={t('reader.next')}
            onClick={() => {
              if (viewMode === '3d') book3dRef.current?.next()
              else navigate((view) => view.next())
            }}
          >
            <ChevronRightIcon size={17} />
          </button>
        </footer>
      )}
      {speech.status !== 'idle' && (
        <NarrationPlayer
          state={speech}
          narrator={narrator.current}
          openSettings={() =>
            setPanel(panel === 'narration' ? null : 'narration')
          }
        />
      )}
    </main>
  )
}

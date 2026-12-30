import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TocItem } from '../../vendor/foliate-js/epub.js'
import {
  BookClosedIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  HeadphonesIcon,
  ChevronDownIcon,
  SleepIcon,
  VoiceIcon,
  LibraryIcon,
  QueueIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SlidersIcon,
  StopIcon,
} from '../components/Icons'
import { ContentsList, rangeFill } from './ReaderControls'
import {
  readingRates,
  type NarrationOptions,
  type NarrationState,
  type Narrator,
} from './narration'
import './player.css'

type PlayerProps = {
  docked: boolean
  toggleShelf: () => void
  title: string
  author: string
  cover: string
  expanded: boolean
  expand: (value: boolean) => void
  chapters: TocItem[]
  activeChapter: number | undefined
  options: NarrationOptions
  change: (value: NarrationOptions) => void
  state: NarrationState
  narrator: Narrator | null
  openSettings: () => void
}

function Timeline({
  state,
  narrator,
}: {
  state: NarrationState
  narrator: Narrator | null
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<number | null>(null)
  const dragging = useRef(false)
  const { progress, sentence } = state
  const total = progress?.total ?? 0
  const index = draft ?? progress?.index ?? 0
  const last = Math.max(1, total - 1)
  const position = t('speech.sentenceCount', { current: index + 1, total })
  const commit = (value: number) => {
    setDraft(null)
    if (sentence && value !== progress?.index)
      void narrator?.seek(value, sentence.index)
  }
  return (
    <div className="audio-timeline">
      <div className="reader-progress">
        <input
          type="range"
          min={0}
          max={last}
          value={index}
          aria-label={t('speech.seek')}
          aria-valuetext={total ? position : t('speech.loading')}
          disabled={total < 2}
          style={rangeFill(index, 0, last)}
          onPointerDown={() => {
            dragging.current = true
          }}
          onChange={(e) => {
            const next = e.currentTarget.valueAsNumber
            if (dragging.current) setDraft(next)
            else commit(next)
          }}
          onPointerUp={(e) => {
            dragging.current = false
            commit(e.currentTarget.valueAsNumber)
          }}
          onPointerCancel={() => {
            dragging.current = false
            setDraft(null)
          }}
          onBlur={() => {
            dragging.current = false
            setDraft(null)
          }}
        />
      </div>
      <div>
        <span>{total ? position : t('speech.loading')}</span>
        <span>{total ? Math.round((index / last) * 100) + '%' : ''}</span>
      </div>
    </div>
  )
}

export function NarrationPlayer({
  docked,
  toggleShelf,
  title,
  author,
  cover,
  expanded,
  expand,
  chapters,
  activeChapter,
  state,
  options,
  change,
  narrator,
  openSettings,
}: PlayerProps) {
  const { t } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const [queue, setQueue] = useState(false)
  const { status, sentence, voice, progress } = state
  const loading = status === 'loading'
  const paused = status === 'paused'
  const label = loading
    ? t('speech.loading')
    : t(paused ? 'speech.resume' : 'speech.pause')
  const chapter = sentence?.chapter || title
  const sub = loading
    ? t('speech.loading')
    : paused
      ? t('speech.paused')
      : t('speech.nowPlaying')
  const settings = () => {
    expand(false)
    openSettings()
  }
  const play = () => {
    if (!loading) void narrator?.playPause()
  }
  useEffect(() => {
    const node = dialog.current
    if (!node) return
    if (expanded && !node.open) node.showModal()
    if (!expanded && node.open) node.close()
  }, [expanded])
  useEffect(() => {
    if (!expanded) return
    const space = (event: KeyboardEvent) => {
      if (
        event.code !== 'Space' ||
        event.repeat ||
        event.defaultPrevented ||
        (event.target as Element)?.closest?.('select,input,button')
      )
        return
      event.preventDefault()
      if (status !== 'loading') void narrator?.playPause()
    }
    window.addEventListener('keydown', space)
    return () => window.removeEventListener('keydown', space)
  }, [expanded, narrator, status])

  function transport(full: boolean) {
    const jump = (direction: -1 | 1, unit: 'sentence' | 'chapter') => {
      const hint =
        unit === 'sentence'
          ? t(direction < 0 ? 'speech.previousSentence' : 'speech.nextSentence')
          : t(direction < 0 ? 'speech.previousChapter' : 'speech.nextChapter')
      const Icon =
        unit === 'chapter'
          ? direction < 0
            ? SkipBackIcon
            : SkipForwardIcon
          : direction < 0
            ? ChevronLeftIcon
            : ChevronRightIcon
      return (
        <button
          className={'icon-button audio-' + unit}
          type="button"
          aria-label={hint}
          title={hint}
          disabled={!sentence}
          onClick={() => void narrator?.step(unit, direction)}
        >
          <Icon size={full ? 23 : 19} />
        </button>
      )
    }
    return (
      <div className="audio-transport">
        {full && jump(-1, 'chapter')}
        {jump(-1, 'sentence')}
        <button
          type="button"
          className="icon-button narration-play"
          data-playing={!paused && !loading}
          aria-label={label}
          title={label}
          onClick={play}
          disabled={loading}
        >
          {loading ? (
            <span className="audio-loading" />
          ) : paused ? (
            <PlayIcon size={full ? 26 : 18} />
          ) : (
            <PauseIcon size={full ? 26 : 18} />
          )}
        </button>
        {jump(1, 'sentence')}
        {full && jump(1, 'chapter')}
      </div>
    )
  }
  const switchLabel = t(docked ? 'speech.returnBook' : 'reader.back')
  const switchView = (
    <button
      type="button"
      className="icon-button audio-switch"
      title={switchLabel}
      aria-label={switchLabel}
      onClick={toggleShelf}
    >
      {docked ? <BookClosedIcon size={19} /> : <LibraryIcon size={19} />}
    </button>
  )
  const stop = (
    <button
      className="icon-button"
      type="button"
      aria-label={t('speech.stop')}
      title={t('speech.stop')}
      onClick={() => narrator?.stop()}
    >
      <StopIcon size={17} />
    </button>
  )
  const configure = (
    <button
      className="icon-button audio-configure"
      type="button"
      aria-label={t('speech.options')}
      title={t('speech.options')}
      onClick={settings}
    >
      <SlidersIcon size={18} />
    </button>
  )
  return (
    <>
      <section className="reader-narration" aria-label={t('speech.player')}>
        <span
          className="audio-mini-progress"
          style={{
            width:
              (progress
                ? (progress.index / Math.max(1, progress.total - 1)) * 100
                : 0) + '%',
          }}
        />
        <button
          className="audio-summary"
          type="button"
          aria-label={t('speech.expand')}
          onClick={() => {
            setQueue(false)
            expand(true)
          }}
        >
          <img src={cover} alt="" />
          <span>
            <strong>{docked ? title : chapter}</strong>
            <small>
              {loading
                ? sub
                : docked
                  ? [paused && sub, sentence?.chapter, voice?.name || author]
                      .filter(Boolean)
                      .join(' · ')
                  : sentence?.text || voice?.name || author}
            </small>
          </span>
        </button>
        {docked ? (
          <div className="audio-dock-transport">
            {transport(false)}
            <Timeline
              key={sentence?.index ?? -1}
              state={state}
              narrator={narrator}
            />
          </div>
        ) : (
          transport(false)
        )}
        <div className="audio-mini-options">
          {docked && switchView}
          {configure}
          {stop}
        </div>
      </section>
      <dialog
        className="audio-player"
        data-playing={!paused && !loading}
        ref={dialog}
        aria-label={t('speech.player')}
        onCancel={(event) => {
          event.preventDefault()
          if (queue) setQueue(false)
          else expand(false)
        }}
        onKeyDown={(e) => {
          if (e.code === 'Space' && e.target === e.currentTarget) {
            e.preventDefault()
            if (!e.repeat) play()
          }
        }}
      >
        <header className="audio-top">
          <button
            className="icon-button audio-minimize"
            type="button"
            title={t('speech.minimize')}
            aria-label={t('speech.minimize')}
            onClick={() => {
              setQueue(false)
              expand(false)
            }}
          >
            <ChevronDownIcon size={21} />
          </button>
          <span>
            <HeadphonesIcon size={15} />
            {queue ? t('speech.queue') : sub}
          </span>
          <div className="audio-top-actions">
            {switchView}
            {stop}
          </div>
        </header>
        <div className="audio-layout">
          <div className="audio-artwork">
            <img src={cover} alt={title} />
          </div>
          <div className="audio-content">
            {queue ? (
              <div className="audio-queue">
                <h2>{title}</h2>
                <ContentsList
                  entries={chapters}
                  active={activeChapter}
                  open={(href) => {
                    setQueue(false)
                    void narrator?.playChapter(href)
                  }}
                />
              </div>
            ) : (
              <>
                <div className="audio-meta">
                  <h2>{title}</h2>
                  <p>{author}</p>
                </div>
                <div className="audio-caption">
                  <strong>
                    {chapter === title
                      ? voice?.name || t('speech.readAloud')
                      : chapter}
                  </strong>
                  <p key={sentence?.id}>{sentence?.text || sub}</p>
                </div>
              </>
            )}
            <Timeline
              key={sentence?.index ?? -1}
              narrator={narrator}
              state={state}
            />
            {transport(true)}
            <div className="audio-tools">
              <label title={t('speech.rate')}>
                {options.rate}×
                <select
                  aria-label={t('speech.rate')}
                  value={options.rate}
                  onChange={(e) =>
                    change({ ...options, rate: Number(e.target.value) })
                  }
                >
                  {readingRates.map((rate) => (
                    <option key={rate} value={rate}>
                      {rate}×
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={settings}
                aria-label={t('speech.options')}
                title={t('speech.options')}
              >
                <VoiceIcon size={17} />
                <span>{voice?.name || t('speech.voice')}</span>
              </button>
              <label
                title={t('speech.sleep')}
                data-active={Boolean(
                  options.stopAtChapter || options.stopAfterMinutes,
                )}
              >
                <SleepIcon size={18} />
                {options.stopAtChapter ? '1' : options.stopAfterMinutes || ''}
                <select
                  aria-label={t('speech.sleep')}
                  value={
                    options.stopAtChapter
                      ? 'chapter'
                      : (options.stopAfterMinutes ?? '')
                  }
                  onChange={(e) => {
                    const v = e.target.value
                    change({
                      ...options,
                      stopAtChapter: v === 'chapter',
                      stopAfterMinutes: v && v !== 'chapter' ? Number(v) : null,
                    })
                  }}
                >
                  <option value="">{t('speech.noTimer')}</option>
                  {[15, 30, 45, 60].map((m) => (
                    <option value={m} key={m}>
                      {t('speech.minutes', { minutes: m })}
                    </option>
                  ))}
                  <option value="chapter">{t('speech.endChapter')}</option>
                </select>
              </label>
              <button
                type="button"
                aria-label={t('speech.queue')}
                title={t('speech.queue')}
                aria-pressed={queue}
                disabled={!chapters.length}
                onClick={() => setQueue(!queue)}
              >
                <QueueIcon size={19} />
              </button>
            </div>
          </div>
        </div>
      </dialog>
    </>
  )
}

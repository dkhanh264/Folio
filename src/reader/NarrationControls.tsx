import { useEffect, useRef, useState } from 'react'
import { voiceEngine, voiceRows } from './voiceSamples'
import { useTranslation } from 'react-i18next'
import {
  DownloadIcon,
  CheckIcon,
  PlayIcon,
  SearchIcon,
  UploadIcon,
  StopIcon,
} from '../components/Icons'
import { errorKey, speechApi } from '../ipc'
import type { SpeechVoice, VoiceLibrary } from '../ipc.generated'
import { readingRates, type NarrationOptions, type Narrator } from './narration'

export function NarrationSettings({
  library,
  loadingVoices,
  download,
  downloadBusy,
  downloadPercent,
  downloadError,
  onVoiceImported,
  options,
  change,
  narrator,
  active,
}: {
  library: VoiceLibrary
  loadingVoices: boolean
  download: (voiceId: string) => void
  downloadBusy: string | null
  downloadPercent: number
  downloadError: string | null
  onVoiceImported: (voice: SpeechVoice) => void
  options: NarrationOptions
  change: (options: NarrationOptions) => void
  narrator: Narrator | null
  active: boolean
}) {
  const { t } = useTranslation()
  const { voices, downloads } = library
  const zeroInstalled = voices.some(({ id }) => id.startsWith('zerotts:int8:'))
  const chosen = voices.find((voice) => voice.id === options.voiceId)
  const [query, setQuery] = useState('')
  const [playingId, setPlayingId] = useState<string | null>(null)
  const [sampleError, setSampleError] = useState(false)
  const list = useRef<HTMLUListElement>(null)
  const rows = voiceRows(library, options.voiceId, query)
  const downloading = downloads.find(
    ({ voice }) => voice.id === downloadBusy,
  )?.voice
  useEffect(() => () => narrator?.stopPreview(), [narrator])
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0
  }, [query, options.voiceId])
  const [importState, setImportState] = useState<
    | { status: 'busy' }
    | { status: 'imported'; name: string }
    | { status: 'error'; key: string }
    | null
  >(null)

  async function importVoice() {
    setImportState({ status: 'busy' })
    try {
      const voice = await speechApi.importVoice(t('speech.importVoiceTitle'))
      if (voice) onVoiceImported(voice)
      setImportState(voice ? { status: 'imported', name: voice.name } : null)
    } catch (error) {
      setImportState({ status: 'error', key: errorKey(error) })
    }
  }

  return (
    <div className="reader-options">
      <section
        className="option-group voice-picker"
        aria-label={t('speech.voice')}
      >
        <div className="voice-picker-title">
          <span className="option-label">{t('speech.voice')}</span>
          {zeroInstalled && (
            <button
              type="button"
              className="voice-import"
              disabled={importState?.status === 'busy' || !!downloadBusy}
              onClick={() => void importVoice()}
            >
              <UploadIcon size={14} />
              {t(
                importState?.status === 'busy'
                  ? 'speech.importingVoice'
                  : 'speech.importVoice',
              )}
            </button>
          )}
        </div>
        <label className="voice-search">
          <SearchIcon size={16} />
          <input
            type="search"
            aria-label={t('speech.searchVoices')}
            placeholder={t('speech.searchVoices')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <ul className="voice-list" ref={list}>
          {rows.map(({ voice, bytes }) => {
            const { id, name } = voice
            const engine = voiceEngine(id)
            const selected = id === options.voiceId && bytes === undefined
            const playing = playingId === id
            const busy = downloadBusy === id
            const action = selected
              ? 'speech.selected'
              : busy
                ? 'speech.downloading'
                : bytes === undefined
                  ? 'speech.choose'
                  : !bytes
                    ? 'speech.addVoice'
                    : 'speech.download'
            const sample = t(
              playing ? 'speech.stopSample' : 'speech.playSample',
              { name },
            )
            return (
              <li key={id} data-selected={selected} data-playing={playing}>
                <button
                  className="voice-play"
                  type="button"
                  title={sample}
                  aria-label={sample}
                  aria-pressed={playing}
                  disabled={!narrator}
                  onClick={() => {
                    narrator?.stopPreview()
                    setSampleError(false)
                    if (playing || !narrator) return
                    setPlayingId(id)
                    void narrator
                      .previewVoice(id, () =>
                        setPlayingId((current) =>
                          current === id ? null : current,
                        ),
                      )
                      .catch(() => {
                        setPlayingId(null)
                        setSampleError(true)
                      })
                  }}
                >
                  {playing ? <StopIcon size={15} /> : <PlayIcon size={15} />}
                </button>
                <span className="voice-name">
                  {name.replace(' · Vina Micro', '')}
                  {engine && <small>{engine}</small>}
                  {bytes !== undefined && bytes > 0 && (
                    <small>
                      {bytes < 1000000
                        ? Math.ceil(bytes / 1000) + ' KB'
                        : t('speech.sharedSize', {
                            size: Math.ceil(bytes / 1000000),
                          })}
                    </small>
                  )}
                </span>
                <button
                  type="button"
                  className="voice-use"
                  disabled={
                    selected || !!downloadBusy || importState?.status === 'busy'
                  }
                  aria-label={t(action) + ' ' + name}
                  onClick={() => {
                    narrator?.stopPreview()
                    if (bytes !== undefined) download(id)
                    else change({ ...options, voiceId: id })
                  }}
                >
                  {selected && <CheckIcon size={14} />}
                  {action === 'speech.download' && <DownloadIcon size={14} />}
                  {t(action)}
                </button>
              </li>
            )
          })}
        </ul>
        {!rows.length && (
          <p role="status">
            {t(
              loadingVoices
                ? 'speech.loadingVoices'
                : query
                  ? 'speech.noMatches'
                  : 'speech.noVoices',
            )}
          </p>
        )}
        {downloading && (
          <div className="voice-download-progress" role="status">
            <span>{downloading.name}</span>
            <progress
              aria-label={downloading.name}
              value={downloadPercent || undefined}
              max={100}
            />
            {downloadPercent > 0 && <span>{downloadPercent}%</span>}
          </div>
        )}
        {sampleError && <p role="alert">{t('speech.sampleError')}</p>}
        {importState?.status === 'imported' && (
          <p role="status">
            {t('speech.voiceImported', { name: importState.name })}
          </p>
        )}
        {importState?.status === 'error' && (
          <p role="alert">{t(importState.key)}</p>
        )}
      </section>
      {downloadError && <p role="alert">{t(downloadError)}</p>}
      <label className="option-group">
        <span className="option-label">{t('speech.rate')}</span>
        <select
          aria-label={t('speech.rate')}
          value={options.rate}
          onChange={(event) =>
            change({ ...options, rate: Number(event.target.value) })
          }
        >
          {readingRates.map((rate) => (
            <option key={rate} value={rate}>
              {rate}×
            </option>
          ))}
        </select>
      </label>
      <label className="option-group">
        <span className="option-label">{t('speech.sleep')}</span>
        <select
          aria-label={t('speech.sleep')}
          value={
            options.stopAtChapter ? 'chapter' : (options.stopAfterMinutes ?? '')
          }
          onChange={(event) => {
            const value = event.target.value
            change({
              ...options,
              stopAtChapter: value === 'chapter',
              stopAfterMinutes:
                value && value !== 'chapter' ? Number(value) : null,
            })
          }}
        >
          <option value="">{t('speech.noTimer')}</option>
          {[15, 30, 45, 60].map((minutes) => (
            <option key={minutes} value={minutes}>
              {t('speech.minutes', { minutes })}
            </option>
          ))}
          <option value="chapter">{t('speech.endChapter')}</option>
        </select>
      </label>
      <div className="option-group">
        {!chosen?.id.startsWith('android:') && (
          <label className="reader-toggle">
            <span>{t('speech.expressiveDialogue')}</span>
            <input
              type="checkbox"
              checked={options.expressiveDialogue}
              onChange={(event) =>
                change({ ...options, expressiveDialogue: event.target.checked })
              }
            />
            <span className="toggle-track" aria-hidden="true" />
          </label>
        )}
        <label className="reader-toggle">
          <span>{t('speech.follow')}</span>
          <input
            type="checkbox"
            checked={options.follow}
            onChange={(event) =>
              change({ ...options, follow: event.target.checked })
            }
          />
          <span className="toggle-track" aria-hidden="true" />
        </label>
      </div>
      <div className="narration-seek">
        <button
          className="button"
          type="button"
          disabled={!active}
          onClick={() => void narrator?.step('paragraph', -1)}
        >
          {t('speech.previousParagraph')}
        </button>
        <button
          className="button"
          type="button"
          disabled={!active}
          onClick={() => void narrator?.step('paragraph', 1)}
        >
          {t('speech.nextParagraph')}
        </button>
        <button
          className="button"
          type="button"
          disabled={!active}
          onClick={() => void narrator?.step('chapter', -1)}
        >
          {t('speech.previousChapter')}
        </button>
        <button
          className="button"
          type="button"
          disabled={!active}
          onClick={() => void narrator?.step('chapter', 1)}
        >
          {t('speech.nextChapter')}
        </button>
      </div>
    </div>
  )
}

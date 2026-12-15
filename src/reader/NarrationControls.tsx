import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SlidersIcon,
  StopIcon,
} from '../components/Icons'
import { errorKey, speechApi, type VoicePack } from '../ipc'
import type { SpeechVoice, VoiceLibrary } from '../ipc.generated'
import { isAndroid } from '../useAndroidBack'
import type { NarrationOptions, NarrationState, Narrator } from './narration'

export function NarrationPlayer({
  state,
  narrator,
  openSettings,
}: {
  state: NarrationState
  narrator: Narrator | null
  openSettings: () => void
}) {
  const { t } = useTranslation()
  const { sentence, voice, status } = state
  const playPauseLabel = t(
    status === 'paused' ? 'speech.resume' : 'speech.pause',
  )
  return (
    <section className="reader-narration" aria-label={t('speech.player')}>
      <div className="narration-details">
        <div className="narration-header">
          <strong>{sentence?.chapter || t('speech.readAloud')}</strong>
          {voice && (
            <span className="narration-voice" title={voice.language}>
              {voice.name}
            </span>
          )}
        </div>
        {status === 'loading' && (
          <span className="narration-status" role="status">
            {t('speech.loading')}
          </span>
        )}
        {sentence && (
          <span className="narration-sentence">{sentence.text}</span>
        )}
      </div>
      <div className="narration-buttons">
        <button
          className="icon-button"
          type="button"
          disabled={!sentence}
          aria-label={t('speech.previousSentence')}
          title={t('speech.previousSentence')}
          onClick={() => void narrator?.step('sentence', -1)}
        >
          <SkipBackIcon size={16} />
        </button>
        <button
          className="icon-button narration-play"
          type="button"
          disabled={status === 'loading'}
          aria-label={playPauseLabel}
          title={playPauseLabel}
          onClick={() => void narrator?.playPause()}
        >
          {status === 'paused' ? (
            <PlayIcon size={16} />
          ) : (
            <PauseIcon size={16} />
          )}
        </button>
        <button
          className="icon-button"
          type="button"
          disabled={!sentence}
          aria-label={t('speech.nextSentence')}
          title={t('speech.nextSentence')}
          onClick={() => void narrator?.step('sentence', 1)}
        >
          <SkipForwardIcon size={16} />
        </button>
        <button
          className="icon-button"
          type="button"
          aria-label={t('speech.options')}
          title={t('speech.options')}
          onClick={openSettings}
        >
          <SlidersIcon size={16} />
        </button>
        <button
          className="icon-button"
          type="button"
          aria-label={t('speech.stop')}
          title={t('speech.stop')}
          onClick={() => narrator?.stop()}
        >
          <StopIcon size={16} />
        </button>
      </div>
    </section>
  )
}

function PackProgress({ percent, name }: { percent: number; name: string }) {
  return (
    <div className="voice-download-progress" role="status">
      <progress aria-label={name} value={percent} max={100} />
      <span>{percent}%</span>
    </div>
  )
}

export function NarrationSettings({
  library,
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
  download: (pack: VoicePack) => void
  downloadBusy: VoicePack | null
  downloadPercent: number
  downloadError: string | null
  onVoiceImported: (voice: SpeechVoice) => void
  options: NarrationOptions
  change: (options: NarrationOptions) => void
  narrator: Narrator | null
  active: boolean
}) {
  const { t } = useTranslation()
  const { voices, zeroTtsDownloadable, vieNeuDownloadable } = library
  const zeroInstalled = voices.some((voice) =>
    voice.id.startsWith('zerotts:int8:'),
  )
  const chosen =
    voices.find((voice) => voice.id === options.voiceId) ?? voices[0]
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
      {isAndroid && !chosen && (
        <p role="status">{t('speech.androidVoiceHint')}</p>
      )}
      {chosen && (
        <div className="option-group">
          <label className="option-group">
            <span className="option-label">{t('speech.voice')}</span>
            <select
              aria-label={t('speech.voice')}
              value={chosen.id}
              onChange={(event) =>
                change({ ...options, voiceId: event.target.value })
              }
            >
              {voices.map((voice) => (
                <option key={voice.id} value={voice.id}>
                  {voice.name}
                </option>
              ))}
            </select>
          </label>
          <div className="narration-actions-row">
            <button
              className="button"
              type="button"
              onClick={() =>
                void narrator?.preview(
                  'Xin chào. Mời bạn nghe thử giọng đọc tiếng Việt.',
                )
              }
            >
              {t('speech.preview')}
            </button>
            {zeroInstalled && !isAndroid && (
              <button
                className="button"
                type="button"
                disabled={importState?.status === 'busy'}
                onClick={() => void importVoice()}
              >
                {t(
                  importState?.status === 'busy'
                    ? 'speech.importingVoice'
                    : 'speech.importVoice',
                )}
              </button>
            )}
          </div>
          {isAndroid && !chosen.id.startsWith('android:') && (
            <p>{t('speech.androidOfflineHint')}</p>
          )}
          {importState?.status === 'imported' && (
            <p role="status">
              {t('speech.voiceImported', { name: importState.name })}
            </p>
          )}
          {importState?.status === 'error' && (
            <p role="alert">{t(importState.key)}</p>
          )}
        </div>
      )}
      {(zeroTtsDownloadable || (!isAndroid && zeroInstalled)) && (
        <section
          className="reader-voice-pack"
          aria-busy={downloadBusy === 'zeroTts'}
        >
          <p>
            {t(
              zeroInstalled
                ? 'speech.zeroTtsInstalled'
                : isAndroid
                  ? 'speech.androidZeroDetails'
                  : 'speech.zeroTtsDetails',
            )}
          </p>
          {zeroTtsDownloadable && (
            <button
              className="button"
              type="button"
              disabled={downloadBusy !== null}
              onClick={() => download('zeroTts')}
            >
              {t(
                downloadBusy === 'zeroTts'
                  ? 'speech.downloadingZeroTts'
                  : 'speech.downloadZeroTts',
              )}
            </button>
          )}
          {isAndroid && downloadBusy === 'zeroTts' && (
            <PackProgress percent={downloadPercent} name="ZeroTTS INT8" />
          )}
        </section>
      )}
      {vieNeuDownloadable.map((model) => {
        const name =
          model === 'turbo' ? 'VieNeu-TTS v3 Turbo' : 'VieNeu-TTS v3 Nano'
        return (
          <section
            key={model}
            className="reader-voice-pack"
            aria-busy={downloadBusy === model}
          >
            <p>
              {isAndroid
                ? t(
                    model === 'turbo'
                      ? 'speech.androidTurboDetails'
                      : 'speech.androidNanoDetails',
                  )
                : t(
                    model === 'turbo'
                      ? 'speech.turboDetails'
                      : 'speech.nanoDetails',
                  )}
            </p>
            <button
              className="button"
              type="button"
              disabled={downloadBusy !== null}
              onClick={() => download(model)}
            >
              {t(
                downloadBusy === model
                  ? 'speech.downloadingPack'
                  : 'speech.downloadPack',
                { name },
              )}
            </button>
            {isAndroid && downloadBusy === model && (
              <PackProgress percent={downloadPercent} name={name} />
            )}
          </section>
        )
      })}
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
          {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3].map((rate) => (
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

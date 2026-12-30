import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ChevronRightIcon,
  CloudDownloadIcon,
  FolderIcon,
} from './components/Icons'
import { libraryApi, type DriveDownload } from './ipc'
import { Modal } from './LibraryDialogs'
import { isAndroid } from './useAndroidBack'
import './import.css'

type Props = {
  onClose: () => void
  onSelect: (paths: string[]) => void
}

export function ImportDialog({ onClose, onSelect }: Props) {
  const { t, i18n } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [session, setSession] = useState<string | null>(null)
  const [files, setFiles] = useState<DriveDownload[]>([])
  const [checked, setChecked] = useState<string[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    if (!session) return
    return () => {
      // Release a cancelled session. A successful confirmation already consumed it.
      void libraryApi.finishDrive(session, []).catch(() => {})
    }
  }, [session])

  useEffect(() => {
    if (!session || busy) return
    let disposed = false
    let timer: number
    const id = session
    const expires = Date.now() + 600_000
    async function poll() {
      if (Date.now() >= expires) {
        setSession(null)
        setError('driveTimeout')
        return
      }
      try {
        const result = await libraryApi.pollDrive(id)
        if (disposed) return
        setFiles(result)
        setChecked((prev) =>
          prev.filter((key) => result.some((file) => file.id === key)),
        )
        timer = window.setTimeout(() => void poll(), 1200)
      } catch {
        if (disposed) return
        setSession(null)
        setError('driveFailed')
      }
    }
    void poll()
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [session, busy])

  async function pick(source: 'device' | 'drive' | 'confirm' | 'openApp') {
    setBusy(true)
    setError('')
    try {
      let paths: string[]
      if (source === 'drive' && !isAndroid) {
        const result = await libraryApi.startDrive()
        if ('session' in result) {
          setFiles([])
          setChecked([])
          setSession(result.session)
          return
        }
        paths = result.files
      } else if (source === 'device') {
        paths = await libraryApi.pick(t('importEpubs'))
      } else if (source === 'confirm' && session) {
        paths = await libraryApi.finishDrive(session, checked)
      } else {
        paths = await libraryApi.pickDrive(source === 'openApp')
      }
      if (paths.length) {
        onClose()
        onSelect(paths)
      } else if (source === 'drive' && isAndroid) {
        setError('driveNoSelection')
      }
    } catch {
      if (source === 'confirm') setChecked([])
      setError(
        source === 'device'
          ? 'errors.picker'
          : source === 'confirm'
            ? 'driveChanged'
            : isAndroid
              ? 'driveMissing'
              : 'driveFailed',
      )
    } finally {
      setBusy(false)
    }
  }

  const size = new Intl.NumberFormat(i18n.language, {
    style: 'unit',
    unit: 'megabyte',
    maximumFractionDigits: 2,
  })
  return (
    <Modal
      title={session ? 'Google Drive' : t('importEpubs')}
      busy={busy}
      onClose={onClose}
    >
      {!session ? (
        <div className="import-sources">
          <button
            className="import-source"
            disabled={busy}
            onClick={() => void pick('device')}
          >
            <span>
              <FolderIcon size={24} />
            </span>
            <div>
              {t('importDevice')}
              <small>{t('importDeviceHint')}</small>
            </div>
            <ChevronRightIcon />
          </button>
          {!/iPad|iPhone|iPod/.test(navigator.userAgent) && (
            <button
              className="import-source"
              disabled={busy}
              onClick={() => void pick('drive')}
            >
              <span>
                <CloudDownloadIcon size={24} />
              </span>
              <div>
                Google Drive
                <small>
                  {t(
                    isAndroid
                      ? 'driveAndroid'
                      : /Windows/i.test(navigator.userAgent)
                        ? 'driveWindows'
                        : 'driveBrowser',
                  )}
                </small>
              </div>
              <ChevronRightIcon />
            </button>
          )}
        </div>
      ) : (
        <div className="import-downloads">
          <p>{t('driveSteps')}</p>
          {files.length ? (
            <>
              <p className="muted">{t('driveScope')}</p>
              <div className="import-files">
                {files.map((file) => (
                  <label key={file.id}>
                    <input
                      type="checkbox"
                      checked={checked.includes(file.id)}
                      disabled={busy}
                      onChange={(event) => {
                        const selected = event.target.checked
                        setChecked((prev) =>
                          selected
                            ? [...prev, file.id]
                            : prev.filter((id) => id !== file.id),
                        )
                        setError('')
                      }}
                    />
                    <bdi>{file.name}</bdi>
                    <small>{size.format(file.size / 1_000_000)}</small>
                  </label>
                ))}
              </div>
            </>
          ) : (
            <div className="import-wait" role="status">
              <CloudDownloadIcon size={23} />
              {t('driveWaiting')}
            </div>
          )}
          <div className="dialog-actions">
            <button
              className="button ghost"
              disabled={busy}
              onClick={() => void pick('device')}
            >
              {t('driveManual')}
            </button>
            <button
              className="button primary"
              disabled={busy || checked.length === 0}
              onClick={() => void pick('confirm')}
            >
              {t('driveConfirm', { count: checked.length })}
            </button>
          </div>
        </div>
      )}
      {error === 'driveNoSelection' ? (
        <div>
          <p className="muted" role="status">
            {t(error)}
          </p>
          <button
            className="button ghost"
            disabled={busy}
            onClick={() => void pick('openApp')}
          >
            {t('driveLaunch')}
          </button>
        </div>
      ) : (
        error && (
          <p className="import-message" role="alert">
            {t(error)}
          </p>
        )
      )}
    </Modal>
  )
}

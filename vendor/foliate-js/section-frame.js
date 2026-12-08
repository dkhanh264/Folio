export const loadSectionFrame = async (frame, src, { parent, signal } = {}) => {
    let markup
    if (src.startsWith('blob:tauri://localhost/')) {
        // WebKit treats Blob documents from Tauri's custom scheme as opaque.
        // srcdoc inherits the reader origin and preserves access to the sanitized EPUB DOM.
        const response = await fetch(src, { signal })
        if (!response.ok) throw new Error('Unable to load the EPUB document')
        markup = `<!doctype html>\n${await response.text()}`
    }
    signal?.throwIfAborted()
    return new Promise((resolve, reject) => {
        const cleanup = () => {
            frame.removeEventListener('load', loaded)
            signal?.removeEventListener('abort', aborted)
        }
        const loaded = () => {
            cleanup()
            const doc = frame.contentDocument
            if (doc) resolve(doc)
            else reject(new Error('Unable to access the EPUB document'))
        }
        const aborted = () => {
            cleanup()
            reject(signal.reason)
        }
        frame.addEventListener('load', loaded)
        signal?.addEventListener('abort', aborted, { once: true })
        if (markup === undefined) frame.src = src
        else frame.srcdoc = markup
        parent?.append(frame)
    })
}

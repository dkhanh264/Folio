import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'

const resources = {
  en: {
    translation: {
      library: 'Library',
      emptyTitle: 'Your library is empty',
      emptyDescription: 'EPUB books you add to Folio will appear here.',
    },
  },
  vi: {
    translation: {
      library: 'Thư viện',
      emptyTitle: 'Thư viện chưa có sách',
      emptyDescription: 'Sách EPUB bạn thêm vào Folio sẽ xuất hiện ở đây.',
    },
  },
}

export type UiLanguage = keyof typeof resources

export function preferredUiLanguage(languages: readonly string[]): UiLanguage {
  for (const locale of languages) {
    const language = locale.trim().toLowerCase().split(/[-_]/u)[0]
    if (language === 'vi' || language === 'en') return language
  }
  return 'en'
}

export async function initializeI18n(
  languages: readonly string[],
): Promise<void> {
  const language = preferredUiLanguage(languages)
  await i18next.use(initReactI18next).init({
    resources,
    lng: language,
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
  })
  document.documentElement.lang = language
}

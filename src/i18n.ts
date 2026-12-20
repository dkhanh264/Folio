import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { readerStrings } from './reader/strings'
import { speechStrings } from './reader/speechStrings'

const resources = {
  en: {
    translation: {
      reader: readerStrings.en,
      speech: speechStrings.en,
      library: 'My bookshelf',
      shelf: 'Bookshelf',
      all: 'All',
      emptyTitle: 'Your library is empty',
      emptyDescription: 'Import an EPUB to start your library.',
      collections: 'Collections',
      allBooks: 'All books',
      importEpubs: 'Import EPUB',
      dropEpubs: 'Drop EPUB files to import',
      search: 'Search title or author',
      sort: 'Sort books',
      filter: 'Reading status',
      allStatuses: 'All statuses',
      recent: 'Recently opened',
      added: 'Date added',
      title: 'Title',
      author: 'Author',
      language: 'Book language',
      unknownAuthor: 'Unknown author',
      want: 'Want to read',
      reading: 'Reading',
      finished: 'Finished',
      bookCount_one: '{{count}} book',
      bookCount_other: '{{count}} books',
      bookProgress: '{{progress}}% read',
      noMatches: 'No matching books',
      noCollections: 'No collections yet',
      collectionEmpty: 'This collection is empty',
      collectionHint: 'Open a book’s details to add it to this collection.',
      newCollection: 'New collection',
      editCollection: 'Edit collection',
      collectionName: 'Collection name',
      bookDetails: 'Book details',
      detailsFor: 'Details for {{title}}',
      addToCollections: 'Add to collections',
      changeCover: 'Change cover',
      save: 'Save',
      cancel: 'Cancel',
      deleteBook: 'Delete book',
      deleteCollection: 'Delete collection',
      confirmDeleteBook: 'Delete “{{title}}” and its copy stored in Folio?',
      confirmDeleteCollection:
        'Delete “{{name}}”? Its books will stay in your library.',
      close: 'Close',
      retry: 'Retry',
      loading: 'Loading library…',
      importing: 'Importing {{index}} of {{total}}',
      startingImport: 'Preparing import…',
      imported_one: '{{count}} book imported',
      imported_other: '{{count}} books imported',
      errors: {
        invalidEpub: 'This file is not a readable EPUB. Try another copy.',
        protectedEpub: 'This EPUB is protected by DRM.',
        duplicate: 'Already in your library.',
        fileUnavailable:
          'The file could not be read. Select it again from a local folder.',
        invalidCover: 'Choose a valid JPG, PNG, GIF, WebP or SVG under 16 MiB.',
        storage:
          'Folio could not access its local storage. Check disk space and permissions.',
        notFound: 'This item is no longer in the library.',
        emptyTitle: 'Enter a book title.',
        emptyCollection: 'Enter a collection name.',
        duplicateCollection: 'A collection already has this name.',
        picker: 'The selected file could not be opened.',
        unexpected: 'Folio could not complete the operation. Try again.',
        invalidPosition: 'Folio could not save this position in the book.',
        invalidAnnotation: 'Folio could not save this mark.',
        speechUnavailable: 'Offline reading is unavailable on this device.',
        speechFailed:
          'Folio could not play this voice. Try another voice or check your audio output.',
        zeroTtsUnavailable:
          'Folio could not play ZeroTTS. Reopen the book and check the voice pack under Reading voice.',
        voiceDownloadFailed:
          'Folio could not download the voice pack. Check your internet connection and try again.',
        invalidVoicePack:
          'This ZIP does not contain a voice compatible with Folio’s ZeroTTS model. Choose the original ZIP exported by ZeroWeight Audio.',
        voiceImportFailed:
          'Folio could not save the imported voice. Try again.',
      },
    },
  },
  vi: {
    translation: {
      reader: readerStrings.vi,
      speech: speechStrings.vi,
      library: 'Tủ sách của tôi',
      shelf: 'Tủ sách',
      all: 'Tất cả',
      emptyTitle: 'Thư viện chưa có sách',
      emptyDescription: 'Nhập một tệp EPUB để bắt đầu.',
      collections: 'Bộ sưu tập',
      allBooks: 'Tất cả sách',
      importEpubs: 'Nhập EPUB',
      dropEpubs: 'Thả tệp EPUB để nhập',
      search: 'Tìm theo tên sách hoặc tác giả',
      sort: 'Sắp xếp sách',
      filter: 'Trạng thái đọc',
      allStatuses: 'Mọi trạng thái',
      recent: 'Mở gần đây',
      added: 'Ngày thêm',
      title: 'Tên sách',
      author: 'Tác giả',
      language: 'Ngôn ngữ của sách',
      unknownAuthor: 'Chưa rõ tác giả',
      want: 'Muốn đọc',
      reading: 'Đang đọc',
      finished: 'Đã đọc xong',
      bookCount_other: '{{count}} cuốn',
      bookProgress: 'Đã đọc {{progress}}%',
      noMatches: 'Không tìm thấy sách phù hợp',
      noCollections: 'Chưa có bộ sưu tập',
      collectionEmpty: 'Bộ sưu tập chưa có sách',
      collectionHint: 'Mở thông tin sách để thêm vào bộ sưu tập này.',
      newCollection: 'Tạo bộ sưu tập',
      editCollection: 'Sửa bộ sưu tập',
      collectionName: 'Tên bộ sưu tập',
      bookDetails: 'Thông tin sách',
      detailsFor: 'Thông tin sách {{title}}',
      addToCollections: 'Thêm vào bộ sưu tập',
      changeCover: 'Đổi bìa',
      save: 'Lưu',
      cancel: 'Hủy',
      deleteBook: 'Xóa sách',
      deleteCollection: 'Xóa bộ sưu tập',
      confirmDeleteBook: 'Xóa “{{title}}” và bản sao được lưu trong Folio?',
      confirmDeleteCollection:
        'Xóa “{{name}}”? Sách trong bộ sưu tập vẫn nằm trong thư viện.',
      close: 'Đóng',
      retry: 'Thử lại',
      loading: 'Đang mở thư viện…',
      importing: 'Đang nhập tệp {{index}}/{{total}}',
      startingImport: 'Đang chuẩn bị nhập…',
      imported_other: 'Đã nhập {{count}} cuốn',
      errors: {
        invalidEpub: 'Folio không đọc được tệp EPUB này. Hãy thử bản sao khác.',
        protectedEpub: 'Tệp EPUB này được bảo vệ bằng DRM.',
        duplicate: 'Sách đã có trong thư viện.',
        fileUnavailable:
          'Không đọc được tệp. Hãy chọn lại tệp trong một thư mục cục bộ.',
        invalidCover:
          'Chọn ảnh JPG, PNG, GIF, WebP hoặc SVG hợp lệ và nhỏ hơn 16 MiB.',
        storage:
          'Folio không truy cập được dữ liệu cục bộ. Kiểm tra dung lượng và quyền truy cập.',
        notFound: 'Mục này đã được gỡ khỏi thư viện.',
        emptyTitle: 'Nhập tên sách.',
        emptyCollection: 'Nhập tên bộ sưu tập.',
        duplicateCollection: 'Tên bộ sưu tập này đã được dùng.',
        picker: 'Không mở được tệp đã chọn.',
        unexpected: 'Folio chưa hoàn tất thao tác. Hãy thử lại.',
        invalidPosition: 'Folio không lưu được vị trí này trong sách.',
        invalidAnnotation: 'Folio không lưu được dấu này.',
        speechUnavailable:
          'Tính năng đọc to ngoại tuyến chưa khả dụng trên thiết bị này.',
        speechFailed:
          'Folio không phát được giọng này. Hãy thử giọng khác hoặc kiểm tra thiết bị âm thanh.',
        zeroTtsUnavailable:
          'Folio không phát được ZeroTTS. Hãy mở lại sách và kiểm tra gói trong mục Giọng đọc.',
        voiceDownloadFailed:
          'Folio không tải được gói giọng. Hãy kiểm tra kết nối Internet và thử lại.',
        invalidVoicePack:
          'Gói ZIP này không chứa giọng tương thích với ZeroTTS trong Folio. Hãy chọn tệp ZIP gốc xuất từ ZeroWeight Audio.',
        voiceImportFailed: 'Folio không lưu được giọng đã nhập. Hãy thử lại.',
      },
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

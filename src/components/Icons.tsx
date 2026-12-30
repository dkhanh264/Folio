import type { ReactNode } from 'react'

export interface IconProps {
  size?: number | undefined
  className?: string | undefined
}

// Shared optical grid. Keep small controls legible without changing their hit area.
function icon(content: ReactNode) {
  return function Icon({ size = 18, className }: IconProps) {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={size < 17 ? 1.95 : 1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        className={className ? 'folio-icon ' + className : 'folio-icon'}
      >
        {content}
      </svg>
    )
  }
}

function Tint({ d }: { d: string }) {
  return (
    <path className="folio-tint" d={d} fill="currentColor" fillOpacity=".14" />
  )
}

function Solid({ d }: { d: string }) {
  return <path d={d} fill="currentColor" stroke="none" />
}

// Library
export const BrandMarkIcon = icon(
  <>
    <Solid d="M11.2 18.9C9 17.15 6.54 16.1 3.65 15.76Q2.6 15.64 2.6 14.5V6.36Q2.6 5.25 3.72 5.42C7.98 6.04 11.2 8.45 11.2 11.03ZM12.8 18.9C15 17.15 17.46 16.1 20.35 15.76Q21.4 15.64 21.4 14.5V6.36Q21.4 5.25 20.28 5.42C16.02 6.04 12.8 8.45 12.8 11.03Z" />
    <Solid d="M12 7.86C9.4 5.65 9.7 3.14 12 1.25C14.3 3.14 14.6 5.65 12 7.86Z" />
    <path
      strokeWidth="1.55"
      d="M2 18.2Q7.13 18.56 11.12 21.45Q12 22.1 12.88 21.45Q16.87 18.56 22 18.2"
    />
  </>,
)

export const LibraryIcon = icon(
  <>
    <Tint d="M3 5Q3 4 4 4H6Q7 4 7 5V19H3ZM10 8V19H13.5V8Q13.5 7 12.5 7H11Q10 7 10 8Z" />
    <path d="M2 20H22M3 8H7M16.5 6L20.75 18" />
  </>,
)

export const FolderIcon = icon(
  <>
    <Tint d="M2.5 7Q2.5 4.5 5 4.5H8.2Q9.3 4.5 10.1 5.4L11.6 7H19Q21.5 7 21.5 9.5V17Q21.5 19.5 19 19.5H5Q2.5 19.5 2.5 17Z" />
    <path d="M2.5 10.4H21.5" />
  </>,
)

export const ImportBookIcon = icon(
  <>
    <Tint d="M18 7V4.8Q18 3 16.2 3H7A3 3 0 0 0 4 6V18A3 3 0 0 1 7 15H11" />
    <path d="M4 18A3 3 0 0 0 7 21H12M8 3V10M17.5 11V18M14 14.5H21" />
  </>,
)

export const PlusIcon = icon(<path d="M4.5 12H19.5M12 4.5V19.5" />)
export const SearchIcon = icon(
  <>
    <circle
      cx="10.4"
      cy="10.4"
      r="7.25"
      fill="currentColor"
      fillOpacity=".08"
    />
    <path d="M15.65 15.65L21 21" strokeWidth="2.2" />
  </>,
)
export const SortIcon = icon(
  <>
    <path d="M3.25 5.5H15M3.25 10.5H11M3.25 15.5H7M17 9V20M13 16L17 20L21 16" />
  </>,
)
export const MoreHorizontalIcon = icon(
  <g stroke="none" fill="currentColor">
    <circle cx="4.8" cy="12" r="1.82" />
    <circle cx="12" cy="12" r="1.82" />
    <circle cx="19.2" cy="12" r="1.82" />
  </g>,
)
export const ImageIcon = icon(
  <>
    <rect x="3" y="3" width="18" height="18" rx="4" />
    <circle cx="8.4" cy="8.4" r="1.75" stroke="none" fill="currentColor" />
    <Tint d="M3.8 19L8 14.8Q9 13.8 10 14.8L11 15.8L15.3 11.5Q16.5 10.3 17.7 11.5L21 14.8V17Q21 21 17 21H7Q4.7 21 3.8 19Z" />
  </>,
)
export const TrashIcon = icon(
  <>
    <Tint d="M5.25 6.75H18.75L17.85 18.45Q17.65 21 15 21H9Q6.35 21 6.15 18.45Z" />
    <path d="M3 6.75H21M8.5 6.5V5Q8.5 3 10.5 3H13.5Q15.5 3 15.5 5V6.5M10 11L10.2 16.5M14 11L13.8 16.5" />
  </>,
)
export const CheckIcon = icon(
  <path strokeWidth="2.25" d="M4.5 12.2L9.65 17.25L19.7 6.8" />,
)
export const AlertIcon = icon(
  <path strokeWidth="2.6" d="M12 5.2V13M12 18.3V18.4" />,
)

// Reading
export const Book3dIcon = icon(
  <>
    <Tint d="M12 7Q8.7 4.35 3.3 4.1Q2.5 4.06 2.5 5V16.4Q8 16.4 12 19.35Z" />
    <path d="M12 7Q15.3 4.35 20.7 4.1Q21.5 4.06 21.5 5V16.4Q16 16.4 12 19.35M2.5 19.5Q7.45 19.5 11 21.5Q12 22 13 21.5Q16.55 19.5 21.5 19.5" />
  </>,
)
export const BookClosedIcon = icon(
  <>
    <Tint d="M4.25 18.5V6A3 3 0 0 1 7.25 3H18.3Q19.75 3 19.75 4.5V15.5H7.25A3 3 0 0 0 4.25 18.5Z" />
    <path d="M4.25 18.5Q4.25 21 7.25 21H19.75M18.5 16V20.5M8 3.5V11.5" />
  </>,
)
export const SpreadIcon = icon(
  <>
    <rect x="2.5" y="4.25" width="19" height="15.5" rx="2.8" />
    <path d="M12 4.5V19.5M6 9H8.5M15.5 9H18M6 12.5H8.5" />
  </>,
)
export const ListIcon = icon(
  <>
    <path d="M9 5.5H20.5M9 12H20.5M9 18.5H17" />
    <path d="M4 5.5H4.2M4 12H4.2M4 18.5H4.2" strokeWidth="3" />
  </>,
)
const ribbon =
  'M5.5 6Q5.5 3 8.5 3H15.5Q18.5 3 18.5 6V20.25Q18.5 21.45 17.4 20.8L12 17.25L6.6 20.8Q5.5 21.45 5.5 20.25Z'
const RibbonOutline = icon(<Tint d={ribbon} />)
const RibbonFilled = icon(<path d={ribbon} fill="currentColor" />)
export function BookmarkIcon({
  filled,
  ...props
}: IconProps & { filled?: boolean | undefined }) {
  return filled ? <RibbonFilled {...props} /> : <RibbonOutline {...props} />
}
export const TypeIcon = icon(
  <path d="M2.5 17.75L7.12 5.75Q7.55 4.7 8 5.75L12.5 17.75M4.25 13.5H10.8M20.75 10.4V17.75M20.75 14.05A3.32 3.88 0 1 1 14.12 14.05A3.32 3.88 0 1 1 20.75 14.05" />,
)
export const AnnotationsIcon = icon(
  <>
    <Tint d="M7.7 11L15.6 3.1Q16.8 1.9 18 3.1L21 6.1Q22.2 7.3 21 8.5L13.1 16.4Z" />
    <path d="M8 11.5L4.7 14.8L4 18H9.5L12.6 15.9M3 21H17.5" />
  </>,
)
export const NoteIcon = icon(
  <>
    <Tint d="M4 15L15.3 3.7Q17.55 1.45 19.8 3.7Q22.05 5.95 19.8 8.2L8.5 19.5L3 21Z" />
    <path d="M13.5 5.5L18 10M14 21H21" />
  </>,
)
export const CopyIcon = icon(
  <>
    <Tint d="M11 8H18Q21 8 21 11V18Q21 21 18 21H11Q8 21 8 18V11Q8 8 11 8Z" />
    <path d="M15.5 5Q15 3 12.8 3H6Q3 3 3 6V12.8Q3 15 5 15.5" />
  </>,
)
export const ControlsIcon = icon(
  <>
    <rect x="2.5" y="4" width="19" height="16" rx="3.2" />
    <path d="M2.5 10H21.5M9 16L12 13.5L15 16" />
  </>,
)
export const HideControlsIcon = icon(
  <>
    <rect x="2.5" y="4" width="19" height="16" rx="3.2" />
    <path d="M2.5 10H21.5M9 13.5L12 16L15 13.5" />
  </>,
)
export const CloseIcon = icon(
  <path d="M5.75 5.75L18.25 18.25M18.25 5.75L5.75 18.25" />,
)

// Audio
export const HeadphonesIcon = icon(
  <>
    <path d="M3 16V11.75A9 9 0 0 1 21 11.75V16" />
    <Tint d="M3 15Q3 12 6 12H7Q8.5 12 8.5 13.5V19Q8.5 20.5 7 20.5H6Q3 20.5 3 17.5ZM21 15Q21 12 18 12H17Q15.5 12 15.5 13.5V19Q15.5 20.5 17 20.5H18Q21 20.5 21 17.5Z" />
  </>,
)
export const VoiceIcon = icon(
  <path
    strokeWidth="2.25"
    d="M3.25 10V14M7.6 6.5V17.5M12 3V21M16.4 8V16M20.75 10V14"
  />,
)
export const QueueIcon = icon(
  <>
    <path d="M3 5.25H21M3 12H12M3 18.75H10.5" />
    <Solid d="M15 11.6Q15 10.15 16.35 10.95L21.8 14.4Q23 15.25 21.8 16.1L16.35 19.55Q15 20.35 15 18.9Z" />
  </>,
)
export const SleepIcon = icon(
  <>
    <Tint d="M20.6 14.2A8.9 8.9 0 1 1 9.8 3.4A8 8 0 0 0 20.6 14.2Z" />
    <Solid d="M17.3 2Q18.1 5.7 21.8 6.5Q18.1 7.3 17.3 11Q16.5 7.3 12.8 6.5Q16.5 5.7 17.3 2Z" />
  </>,
)
export const SlidersIcon = icon(
  <>
    <path d="M3 7H6M11.5 7H21M3 17H12.5M18 17H21" />
    <g fill="currentColor" fillOpacity=".16">
      <circle cx="8.75" cy="7" r="2.75" />
      <circle cx="15.25" cy="17" r="2.75" />
    </g>
  </>,
)
export const PlayIcon = icon(
  <Solid d="M5.8 5.15Q5.8 2.46 8.23 3.85L20.1 10.69Q22.35 12 20.1 13.31L8.23 20.15Q5.8 21.54 5.8 18.85Z" />,
)
export const PauseIcon = icon(
  <Solid d="M5.25 5.7Q5.25 4 6.95 4H8.15Q9.85 4 9.85 5.7V18.3Q9.85 20 8.15 20H6.95Q5.25 20 5.25 18.3ZM14.15 5.7Q14.15 4 15.85 4H17.05Q18.75 4 18.75 5.7V18.3Q18.75 20 17.05 20H15.85Q14.15 20 14.15 18.3Z" />,
)
export const StopIcon = icon(
  <Solid d="M4.75 8.25Q4.75 4.75 8.25 4.75H15.75Q19.25 4.75 19.25 8.25V15.75Q19.25 19.25 15.75 19.25H8.25Q4.75 19.25 4.75 15.75Z" />,
)
export const SkipBackIcon = icon(
  <>
    <path d="M5 5V19" strokeWidth="2.7" />
    <Solid d="M19.8 5.25Q19.8 3 17.8 4.4L8.5 11Q7.1 12 8.5 13L17.8 19.6Q19.8 21 19.8 18.75Z" />
  </>,
)
export const SkipForwardIcon = icon(
  <>
    <path d="M19 5V19" strokeWidth="2.7" />
    <Solid d="M4.2 5.25Q4.2 3 6.2 4.4L15.5 11Q16.9 12 15.5 13L6.2 19.6Q4.2 21 4.2 18.75Z" />
  </>,
)
const speaker = (
  <Tint d="M3 10Q3 8.75 4.3 8.75H6.8L11.1 5.15Q12.2 4.25 12.2 5.75V18.25Q12.2 19.75 11.1 18.85L6.8 15.25H4.3Q3 15.25 3 14Z" />
)
export const VolumeIcon = icon(
  <>
    {speaker}
    <path d="M15.75 8.75Q18.5 12 15.75 15.25M18.9 5.9Q24 12 18.9 18.1" />
  </>,
)
export const VolumeMuteIcon = icon(
  <>
    {speaker}
    <path d="M16.25 9.5L21.25 14.5M21.25 9.5L16.25 14.5" />
  </>,
)

// Navigation and transfer
export const ChevronLeftIcon = icon(
  <path strokeWidth="2.1" d="M14.8 5.9L8.7 12L14.8 18.1" />,
)
export const ChevronRightIcon = icon(
  <path strokeWidth="2.1" d="M9.2 5.9L15.3 12L9.2 18.1" />,
)
export const ChevronDownIcon = icon(
  <path strokeWidth="2.1" d="M5.9 9.2L12 15.3L18.1 9.2" />,
)
export const ArrowLeftIcon = icon(
  <path d="M20 12H4M10.75 5.25L4 12L10.75 18.75" />,
)
const tray = (
  <path d="M3.5 15V17.5Q3.5 20.5 6.5 20.5H17.5Q20.5 20.5 20.5 17.5V15" />
)
export const UploadIcon = icon(
  <>
    {tray}
    <path d="M12 14.5V3M7.4 7.6L12 3L16.6 7.6" />
  </>,
)
export const CloudDownloadIcon = icon(
  <>
    <Tint d="M6.6 17a4.5 4.5 0 0 1-.9-8.9 6.4 6.4 0 0 1 12.4 1A4 4 0 0 1 18 17Z" />
    <path d="M6.6 17a4.5 4.5 0 0 1-.9-8.9 6.4 6.4 0 0 1 12.4 1A4 4 0 0 1 18 17M12 11v10m-3.5-3.5L12 21l3.5-3.5" />
  </>,
)
export const DownloadIcon = icon(
  <>
    {tray}
    <path d="M12 3V14.5M7.4 9.9L12 14.5L16.6 9.9" />
  </>,
)

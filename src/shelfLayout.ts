/** One fixed pitch keeps the virtual rows aligned with the shelf boards. */
export function shelfLayout(width: number, height: number, count: number) {
  const bays = width < 620 ? 1 : width < 930 ? 2 : 3
  const post = Math.round(Math.min(22, Math.max(12, width / 65)))
  const bayWidth = (width - (bays - 1) * post) / bays
  const perBay = Math.max(
    1,
    Math.floor((bayWidth - 12) / (width < 768 ? 48 : 43)),
  )
  const capacity = perBay * bays
  const visible = Math.max(1, Math.round(height / 228))
  const rowHeight = Math.max(168, height / visible)
  const rows = Math.max(visible, Math.ceil(count / capacity))
  return { bays, perBay, capacity, post, rowHeight, rows }
}

// Leather colours for books without artwork.
const bindings = [
  ['#7b2430', '#8f2f38', '#632028'],
  ['#1e3d34', '#2c4f43', '#23473c'],
  ['#1e293b', '#263549', '#1b2432'],
  ['#23445c', '#7c4022', '#4f3a2c'],
  ['#4b342b', '#1d444a', '#57283b'],
]

export function spineStyle(id: string, color: string | null) {
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  const group = hash % bindings.length
  const tone = color ?? bindings[group]![(hash >>> 5) % 3]!
  return {
    '--leather': tone,
    '--light': `${((hash >>> 3) % 21) - 10}%`,
    '--trim': `${hash % 18}px`,
    '--lettering':
      group === 2 ? "'Inter Variable', sans-serif" : 'var(--serif)',
    '--foil': group === 1 ? '#f8efe0' : group === 2 ? '#e9e2d2' : '#f5d999',
    '--band': group === 3 ? 'double' : 'solid',
    '--weight': 89 + ((hash >>> 4) % 23),
  }
}

/** Favor chromatic areas over white borders and black type, then darken
 * the selected ink so the gilded title stays legible on pale covers. */
export function spineInk(pixels: Uint8ClampedArray) {
  const groups = new Map<
    number,
    { weight: number; r: number; g: number; b: number }
  >()
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i]!,
      g = pixels[i + 1]!,
      b = pixels[i + 2]!
    const strength = Math.max(r, g, b) - Math.min(r, g, b)
    const weight = (strength + 12) ** 2 * (pixels[i + 3]! / 255)
    if (!weight) continue
    const hue = Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b)
    const key = (Math.round((hue * 6) / Math.PI) + 12) % 12
    const group = groups.get(key) ?? {
      weight: 0,
      r: 0,
      g: 0,
      b: 0,
    }
    group.r += r * weight
    group.g += g * weight
    group.b += b * weight
    group.weight += weight
    groups.set(key, group)
  }
  const main = Array.from(groups.values()).sort(
    (a, b) => b.weight - a.weight,
  )[0]
  if (!main) return null
  const rgb = [main.r, main.g, main.b].map((value) => value / main.weight)
  const base = Math.min(...rgb)
  const saturation = Math.max(...rgb) - base
  const scale = Math.min(1.25, 106 / Math.max(1, saturation))
  const ink = rgb.map((value) =>
    Math.round((value - base) * scale + base * 0.2 + 13),
  )
  return `rgb(${ink.join(' ')})`
}

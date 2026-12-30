// pnpm icons — derive the platform assets and the standalone SVG set from the UI.
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile, copyFile } from 'node:fs/promises'
import { execPath } from 'node:process'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

const assets = 'src-tauri/icons'
const out = 'src-tauri/target'
const desktop = out + '/desktop-icons'
const pack = out + '/folio-icons'
await mkdir(pack + '/svg', { recursive: true })
await mkdir(assets + '/android/drawable', { recursive: true })
const server = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, watch: null, hmr: false },
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true },
})
const icons = {}
try {
  const components = await server.ssrLoadModule('/src/components/Icons.tsx')
  for (const [name, Icon] of Object.entries({
    ...components,
    BookmarkFilledIcon: components.BookmarkIcon,
  })) {
    const key = name.replace(/Icon$/, '')
    const svg = renderToStaticMarkup(
      createElement(Icon, { size: 24, filled: key === 'BookmarkFilled' }),
    )
    icons[key] = svg
    await writeFile(
      pack + '/svg/' + key + '.svg',
      svg.replace('aria-hidden="true"', 'color="#006b52"') + '\n',
    )
  }
} finally {
  await server.close()
}

function paths(name) {
  const data = Array.from(
    icons[name].matchAll(/<path [^>]*?\bd="([^"]+)"/g),
    (m) => m[1],
  )
  if (!data.length) throw new Error('No paths for ' + name)
  return data
}
const [pages, leaf, base] = paths('BrandMark')
const svg = (
  content,
) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 32 32">
${content}
</svg>\n`
const background = (radius) =>
  `  <rect width="32" height="32" rx="${radius}" fill="#006b52"/>`
const mark = (ink, accent) => `  <g transform="translate(4 4)" fill="${ink}">
    <path d="${pages}"/>
    <path d="${leaf}" fill="${accent}"/>
    <path d="${base}" stroke="${ink}" stroke-width="1.55" fill="none" stroke-linecap="round"/>
  </g>`
const colored = mark('#ffffff', '#ffdf99')
await writeFile('public/folio.svg', svg(background(7.4) + '\n' + colored))
await writeFile(assets + '/background.svg', svg(background(0)))
// Adaptive launchers expose the central 72 of 108 dp. Leave the outer third for parallax.
const adaptive = (content) => svg(content).replace('0 0 32 32', '-8 -8 48 48')
await writeFile(assets + '/foreground.svg', adaptive(colored))
await writeFile(assets + '/monochrome.svg', adaptive(mark('#fff', '#fff')))
await writeFile(pack + '/Launcher.svg', svg(background(0) + '\n' + colored))

// The small notification icon uses alpha only. The system supplies the tint.
for (const [file, name] of Object.entries({
  ic_folio: 'BrandMark',
  ic_folio_play: 'Play',
  ic_folio_stop: 'Stop',
  ic_folio_pause: 'Pause',
})) {
  const shapes = paths(name).map(
    (d) =>
      `    <path android:pathData="${d}" ${d === base ? 'android:strokeColor="#FFFFFFFF" android:strokeWidth="1.55" android:strokeLineCap="round"' : 'android:fillColor="#FFFFFFFF"'}/>`,
  )
  await writeFile(
    assets + '/android/drawable/' + file + '.xml',
    `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp"
    android:viewportWidth="24" android:viewportHeight="24">
${shapes.join('\n')}
</vector>\n`,
  )
}
function render(input, dest, ...args) {
  execFileSync(
    execPath,
    [
      'node_modules/@tauri-apps/cli/tauri.js',
      'icon',
      input,
      '-o',
      dest,
      ...args,
    ],
    { stdio: 'inherit' },
  )
}
render('public/folio.svg', desktop)
for (const file of ['32x32.png', '128x128.png', '128x128@2x.png', 'icon.ico'])
  await copyFile(desktop + '/' + file, assets + '/' + file)
render(pack + '/Launcher.svg', desktop, '-p', '1024')
await copyFile(desktop + '/1024x1024.png', assets + '/app-icon.png')
render(assets + '/launcher.json', out + '/mobile-icons')
console.log(Object.keys(icons).length + ' SVGs in ' + pack)

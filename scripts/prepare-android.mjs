import { cp, readFile, writeFile } from 'node:fs/promises'
import { platform } from 'node:os'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../src-tauri/', import.meta.url))
const app = root + 'gen/android/app/'

// Keep Android sources outside Tauri's generated tree. Subsequent edits to the
// plugin are picked up by Gradle without running init again.
async function insert(path, marker, addition) {
  const source = await readFile(path, 'utf8')
  if (source.includes(addition)) return
  if (!source.includes(marker))
    throw new Error(`Unexpected template in ${path}`)
  await writeFile(path, source.replace(marker, marker + addition))
}

await insert(
  app + 'build.gradle.kts',
  'android {',
  '\n    sourceSets["main"].java.srcDir("../../../android")',
)
// Drop the old source directory on upgrades, even if local model files remain.
const gradle = app + 'build.gradle.kts'
const previous = await readFile(gradle, 'utf8')
const clean = previous
  .replace('target/android-voice-support', 'target/android-vina-support')
  // Leave DWARF data in Cargo's target folder. Shipping it in the test APK
  // adds hundreds of megabytes on top of the offline default voice.
  .replace(/^ +jniLibs\.keepDebugSymbols\.add\(.+\)\r?\n/gm, '')
  .replace('isJniDebuggable = true', 'isJniDebuggable = false')
  .replace(
    /^ +sourceSets\["main"\]\.assets\.srcDir\("\.\.\/\.\.\/\.\.\/neural-assets\/android"\)\r?\n/m,
    '',
  )
  .replace(
    /^ +androidResources\.noCompress \+= listOf\("onnx", "data", "f32", "npz"\)\r?\n/m,
    '',
  )
if (clean !== previous) await writeFile(gradle, clean)
await insert(
  gradle,
  'android {',
  `
    val speechAssets = file("../../../target/android-vina-support")
    check(speechAssets.resolve("speech/catalog.json").isFile) {
        "Run python scripts/prepare-android-voices.py before building the APK"
    }
    sourceSets["main"].assets.srcDir(speechAssets)`,
)
await insert(
  app + 'build.gradle.kts',
  'dependencies {',
  '\n    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.32.0")',
)
// The Kotlin incremental compiler cannot relativize Cargo plugins on C:
// against a checkout on a different Windows drive.
if (platform() === 'win32') {
  await insert(
    root + 'gen/android/gradle.properties',
    'kotlin.code.style=official',
    '\nkotlin.incremental=false',
  )
}
const manifest = app + 'src/main/AndroidManifest.xml'
if (
  !(await readFile(manifest, 'utf8')).includes(
    'android.intent.action.TTS_SERVICE',
  )
) {
  await insert(
    manifest,
    '<uses-permission android:name="android.permission.INTERNET" />',
    `
    <queries>
        <intent><action android:name="android.intent.action.TTS_SERVICE" /></intent>
    </queries>`,
  )
}
await insert(
  manifest,
  '<queries>',
  '\n        <package android:name="com.google.android.apps.docs" />',
)
await insert(
  app + 'src/main/AndroidManifest.xml',
  'android:usesCleartextTraffic="${usesCleartextTraffic}">',
  `
        <provider xmlns:tools="http://schemas.android.com/tools"
            android:name="ai.onnxruntime.TelemetryInitializer" tools:node="remove" />`,
)
await cp(root + 'target/mobile-icons/android', app + 'src/main/res', {
  recursive: true,
})

await cp(root + 'icons/android', app + 'src/main/res', { recursive: true })

await cp(root + 'android/res', app + 'src/main/res', { recursive: true })

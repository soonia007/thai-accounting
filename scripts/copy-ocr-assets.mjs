// Copies the in-app OCR engine (tesseract.js worker + WebAssembly core + Thai/English data) into
// public/ocr so the app serves it itself — no CDN, works in the Android/iOS app and offline.
// Runs before `npm run dev` and `npm run build`; public/ocr is generated (git-ignored).
import { copyFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const nm = (p) => join(root, 'node_modules', p)
const out = join(root, 'public', 'ocr')
const files = [
  ['tesseract.js/dist/worker.min.js', 'worker.min.js'],
  ['tesseract.js-core/tesseract-core-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'],
  ['tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js'],
  [
    'tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js',
    'tesseract-core-relaxedsimd-lstm.wasm.js',
  ],
  ['@tesseract.js-data/tha/4.0.0_best_int/tha.traineddata.gz', 'lang/tha.traineddata.gz'],
  ['@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'lang/eng.traineddata.gz'],
]
for (const [from, to] of files) {
  const src = nm(from)
  if (!existsSync(src)) throw new Error(`missing ${from} — run npm install`)
  mkdirSync(dirname(join(out, to)), { recursive: true })
  copyFileSync(src, join(out, to))
}
console.log(`OCR engine copied to public/ocr (${files.length} files)`)

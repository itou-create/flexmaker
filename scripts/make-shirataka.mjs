// 実例（白鷹町デマンドタクシーの見本データ）の GTFS-Flex zip を作る。
// データの中身は src/gtfs/shirataka.ts（作成画面の「使い方」の「実例：山形県白鷹町」と同じ）。
// 画面と同じ変換（flexWriter → validate → zip）を通す。
//
// 使い方: node scripts/make-shirataka.mjs [出力フォルダ]   （省略時 samples/）

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildFlexFiles } from '../src/gtfs/flexWriter.ts'
import { validateFlexFiles } from '../src/gtfs/validate.ts'
import { buildZip } from '../src/gtfs/zip.ts'
import { shiratakaService } from '../src/gtfs/shirataka.ts'

const outDir = process.argv[2] ?? join(process.cwd(), 'samples')
await mkdir(outDir, { recursive: true })

const files = buildFlexFiles(shiratakaService())
const issues = validateFlexFiles(files)
for (const i of issues) console.log(`[${i.level}] ${i.file}: ${i.message}`)
if (issues.some((i) => i.level === 'error')) {
  console.error('エラーがあるため zip は出力しない')
  process.exit(1)
}

const zipPath = join(outDir, 'shirataka_demand.zip')
await writeFile(zipPath, buildZip(files))
console.log(`[ok] ${zipPath}`)
console.log(`ファイル: ${Object.keys(files).join(', ')}`)

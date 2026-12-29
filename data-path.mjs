import {existsSync} from 'node:fs'
import {dirname, isAbsolute, join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'

// Limit discovery to the installed package's parents. Never consult the client's cwd.
export function findData(start, explicit) {
  if (explicit && isAbsolute(explicit)) return explicit
  let dir=start
  for(let i=0;i<10;i++) {
    if (existsSync(join(dir,'plugins.json')) && (existsSync(join(dir,'settings.json')) || existsSync(join(dir,'usage.jsonl')) || existsSync(join(dir,'plugins.yml')))) return dir
    if (dirname(dir)===dir) break
    dir=dirname(dir)
  }
}
const root=findData(dirname(fileURLToPath(import.meta.url)),process.env.BAILUN_DATA_DIR)
export function dataURL(relative) {
  return root && new URL(relative,pathToFileURL(join(root,'.bailun')))
}

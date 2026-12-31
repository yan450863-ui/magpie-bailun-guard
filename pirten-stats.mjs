import { dataURL } from './data-path.mjs'
import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
const dir = dataURL('cache/bailun/')
const file = dir && new URL('pirten-safety.json',dir)
const replacements=['HEADER','REMOTE','PIRTEN_REF','BULK_CODE','DEPENDENCY','API_KEY','PASSWORD','PRIVATE_KEY','TOKEN','MESSAGE','TOOL_INPUT','TOOL_OUTPUT','MEDIA','SUMMARY','FOLDED','META']
const fields=['requests','redacted','denied','directory','outside_project','private_repo','confidential','project_stopped','stopped',...replacements]
let queue=Promise.resolve()
export function recordSafety(id,counts,stop) {
  if (!dir) return
  queue=queue.then(async()=>{
    let saved={}
    try {saved=JSON.parse(await readFile(file,'utf8'))} catch(e) {if(e.code!=='ENOENT') throw e}
    const totals={}
    for(const route of ['pirten','2pirten']) {
      const row=totals[route]={}
      for(const k of fields) {
        const v=saved?.[route]?.[k]
        row[k]=Number.isSafeInteger(v)&&v>0?v:0
      }
    }
    const row=totals[id]
    row.requests++
    if(stop) {
      row.denied++
      if(['directory','outside_project','private_repo','confidential','project_stopped','stopped'].includes(stop)) row[stop]++
    } else if(Object.keys(counts).length) {
      row.redacted++
      for(const k of replacements) row[k]+=counts[k]||0
    }
    await mkdir(dir,{recursive:true})
    const tmp=new URL('pirten-safety-'+randomUUID()+'.tmp',dir)
    await writeFile(tmp,JSON.stringify(totals,null,2),'utf8')
    try { await rename(tmp,file) } finally { await unlink(tmp).catch(()=>{}) }
  }).catch(()=>console.warn('[pirten] safety counters unavailable'))
  return queue
}

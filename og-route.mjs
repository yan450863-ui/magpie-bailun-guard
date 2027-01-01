// Local Magpie route for full Responses requests. No provider credentials or session rewrites.
import {readFile,mkdir,writeFile,unlink} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {countResponsesModelTurns, safeResponsesHistoryCut} from './og-history.mjs'
import {sanitizeArchive} from './pirten-security.js'
import {dataURL} from './data-path.mjs'
import {groupHistory,recentUserText,turnLimit} from './turn-guard.middleware.js'
const settings=dataURL('settings.json')

const cache=new Map()
const keepTurns=5
const directive=x=>x?.role==='system'||x?.role==='developer'
const media=/^(?:input_image|output_image|image|image_url|input_audio|output_audio|input_file|file|computer_screenshot)$/
function userRequest(x) {
  if (x?.role !== 'user') return false
  const text = typeof x.content === 'string' ? x.content : x.content?.map(p=>p?.text||'').join('') || ''
  return !/^\s*(?:# AGENTS\.md instructions for |<(?:skill|environment_context|turn_aborted|subagent_notification|permissions instructions|collaboration_mode|app-context)\b)/i.test(text)
}
function nativeSummary(item) {
  const value = item?.encrypted_content
  if (typeof value !== 'string' || !value.startsWith('magpie1:')) return
  const bytes=Buffer.from(value.slice(8),'base64')
  if ('magpie1:'+bytes.toString('base64')===value) return bytes.toString('utf8').trim()
}
function cleanHistory(input) {
  // Check full history first. Project restrictions must survive any omission.
  const raw = JSON.stringify(input,textOnly)
  const safe = sanitizeArchive(raw)
  if (!safe.risk) return safe.body
  const redactable = ['authorization','field','connection','token','private_key','copied_ref']
  if (!redactable.includes(safe.risk)) return
  const data = JSON.parse(raw)
  for (const record of data.history) {
    if (!record.type?.endsWith('_output')) continue
    const result = sanitizeArchive(JSON.stringify(record),'TOOL_OUTPUT')
    if (result.risk && !redactable.includes(result.risk)) return
    if (result.risk) record.output = '[工具结果含无法安全分离的敏感内容，已省略]'
    else Object.assign(record,JSON.parse(result.body))
  }
  return sanitizeArchive(JSON.stringify(data)).body
}
const loading = new Map()
const diskDir = dataURL('cache/bailun/og-route90/')
async function restore(key) {
  const file=new URL(key+'.json',diskDir)
  try {
    const e=JSON.parse(await readFile(file,'utf8'))
    if (e.until<=Date.now()) {await unlink(file);return}
    if (Number.isSafeInteger(e.target) && typeof e.summary==='string' && e.summary.trim() && !sanitizeArchive(e.summary).risk) return e
  } catch { /* Missing or incomplete cache is a miss. */ }
}
async function persist(key,{target,hash,until,summary}) {
  await mkdir(diskDir,{recursive:true})
  await writeFile(new URL(key+'.json',diskDir),JSON.stringify({target,hash,until,summary}),{mode:0o600})
}
export function routePlan(body,ctx,archiveTarget){
 const id=groupHistory(body,ctx)
 if (!id) return
 const input=body.input
 const start=input.findLastIndex(x=>x?.type==='compaction')+1
 const rows=input.slice(start)
 if(rows.some(x=>x?.type==='compaction_summary'||x?.type==='compaction_trigger'||x?.content?.[0]?.text?.startsWith?.('[Magpie 路由摘要]')))return
 const total=countResponsesModelTurns(rows)
 const limit=turnLimit(ctx.options,id)
 if(total<limit)return
 // A conversation turn starts at an actual user request, not at each tool call.
 const recent=rows.filter(userRequest).slice(-keepTurns)
 const first=recent.length ? rows.indexOf(recent[0]) : 0
 const older=countResponsesModelTurns(rows.slice(0,first))
 // A long tool run can exceed the provider budget even within a single user turn.
 const backup=total-keepTurns
 const target=archiveTarget ?? (total-older<limit ? older : backup)
 let cut=0,n=0
 while(cut<rows.length&&n<target)n+=countResponsesModelTurns([rows[cut++]])
 while(cut<rows.length&&rows[cut]?.type?.endsWith('_output'))cut++
 // Re-evaluate dependencies when a reference pulls the boundary back across a tool call.
 for(let pass=0;pass<32;pass++){
  const next=safeResponsesHistoryCut(rows,cut,{preserveBundle:true})
  if(next===cut)break
  if(!next||pass===31){cut=0;break}
  cut=next
 }
 const head=rows.slice(0,cut),kept=rows.slice(cut)
 const removed=countResponsesModelTurns(head)
 // An old call may have its result inside the five-turn window. Never split the pair.
 if(archiveTarget==null && total-removed>=limit){
  for(const later of [backup,total-1]){
   if(later<=target)continue
   const plan=routePlan(body,ctx,later)
   if(plan && total-plan.removed<limit)return plan
  }
 }
 if(!removed)return
 // When the recent turns themselves overflow, keep their user/answer pairs
 // alongside the summary. Old tool screenshots stay with the archived calls.
 const pinned=new Set(head.filter((x,i)=>{
  if(directive(x))return true
  if(x?.role!=='user'||userRequest(x))return false
  const text=typeof x.content==='string'?x.content:x.content?.[0]?.text||''
  return i>=first||!/^\s*<(?:skill|subagent_notification)\b/i.test(text)
 }))
 if(cut>first && recent.length){
  let answer
  for(const x of head.slice(first)){
   if(userRequest(x)){
    if(answer)pinned.add(answer)
    pinned.add(x)
    answer=undefined
   } else if(x?.role==='assistant' && (!x.phase || x.phase==='final_answer'))answer=x
  }
  if(answer && (answer.phase==='final_answer'||userRequest(kept[0])))pinned.add(answer)
 }
 const archived=removed-countResponsesModelTurns([...pinned])
 if(!archived)return
 const records=[]
 for(const x of head){
  if(directive(x)||(x?.role==='user'&&!userRequest(x)))continue
  if(x?.type==='reasoning') {if(x.summary?.length)records.push({summary:x.summary});continue}
  if(x?.encrypted_content)return
  const {role,type,content,name,arguments:args,output,input:payload,call_id}=x||{}
  records.push({role,type,name,call_id,content,args,output,payload})
 }
 const native=nativeSummary(input[start-1])
 const anchor=start ? digest(JSON.stringify(input[start-1])) : ''
 return {id,total,target,removed:archived,records,native,anchor,apply(summary){
  const rebuilt=input.slice(0,start)
  // Pinned questions belong to the archive. Only the live tail follows its checkpoint.
  for(const x of head)if(pinned.has(x))rebuilt.push(x)
  const archivedUsers=head.filter(x=>!pinned.has(x))
  const safe=sanitizeArchive(recentUserText(archivedUsers))
  const quotes=safe.risk ? '' : safe.body
  const text='[Magpie 路由摘要] 前面保留的用户原话和答复属于归档记录，原要求仍以用户原话为准。以下是截至归档时的进度，仅供参考。已完成或暂缓的事项无需重做。\n'+quotes+summary+'\n[归档结束] 结合后续消息和工具结果，从尚未完成的步骤继续。'
  rebuilt.push({role:'user',type:'message',content:[{type:'input_text',text}]})
  return {...body,input:rebuilt.concat(kept)}
 }}
}
function textOnly(k,v){
 if(k==='encrypted_content'||k==='file_data'||k==='image_url'||k==='audio_url'||k==='data'&&typeof v==='string'&&v.length>1024)return undefined
 if(media.test(v?.type)||typeof v==='string'&&/^data:[^,]{1,100};base64,/i.test(v))return '[附件省略]'
 return v
}
async function configured() {
 if (!settings) throw Error('Magpie data directory unavailable')
 const json=async url=>JSON.parse((await readFile(url,'utf8')).replace(/^\uFEFF/,''))
 const [cfg,gateway]=await Promise.all([json(settings),json(new URL('gateway.json',settings))])
 const port=Number(gateway.addr?.match(/:(\d+)$/)?.[1])
 if(!Number.isInteger(port)||port<1||port>65535)throw Error('no local gateway')
 return {model:cfg.codexCompactModel,port}
}
// Codex compaction emits SSE. Only Magpie's documented plaintext wrapper is portable.
function summaryText(wire) {
  let completed
  for (const line of wire.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') continue
    const event = JSON.parse(data)
    if (['error','response.failed','response.incomplete'].includes(event.type)) throw Error('failed')
    if (event.type === 'response.completed') completed = event.response
  }
  const item = completed?.output?.find(x => x.type === 'compaction')
  const value = item?.encrypted_content
  if (completed?.status !== 'completed' || typeof value !== 'string' || !value.startsWith('magpie1:')) throw Error('no summary')
  const bytes = Buffer.from(value.slice(8), 'base64')
  if ('magpie1:' + bytes.toString('base64') !== value) throw Error('invalid summary')
  const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes).trim()
  if (text.length < 12 || /^magpie compacted this conversation without a model/i.test(text)) throw Error('local fallback')
  const safe = sanitizeArchive(text)
  if (safe.risk || typeof safe.body !== 'string' || !safe.body.trim()) throw Error('unsafe')
  return safe.body
}

async function request({model,port}, records, instructions) {
  // Target the configured group explicitly. This also keeps the nested request out of the OG hook.
  const payload = {model, stream:true, store:false, instructions:instructions || undefined,
    input:[{type:'message',role:'user',content:[{type:'input_text',text:boundedModelInput(records)}]}, {type:'compaction_trigger'}]}
  const res = await fetch('http://127.0.0.1:'+port+'/backend-api/codex/responses', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(240000),
    headers:{'content-type':'application'+'/json'}, body:JSON.stringify(payload)
  })
  if (!res.ok) throw Error('route')
  return summaryText(await res.text())
}

let defaultTemplate
async function instructionsFor(id,options) {
  const enabled = options.specialCompactProviders ?? ['o','key-rou']
  if (!Array.isArray(enabled) || !enabled.includes(id)) return ''
  const custom = typeof options.specialCompactPrompt === 'string' ? options.specialCompactPrompt.trim() : ''
  const template = custom || (await (defaultTemplate ??= readFile(new URL('./page/special-compact.md',import.meta.url),'utf8'))).trim()
  const safe = sanitizeArchive(template)
  if (!template || safe.risk || typeof safe.body !== 'string') throw Error('invalid template')
  return safe.body
}

const digest = x => createHash('sha256').update(x).digest('hex')
// Reuse only an exact match of the archived prefix. Never share turns across a fork.
function fingerprint(plan) {
  return digest(JSON.stringify(plan.records, textOnly))
}
// Limit only the sanitized history sent to the summary model. Keep the live tail intact.
function excerpt(text, limit) {
  if (Buffer.byteLength(text) <= limit) return text
  const bytes = Buffer.from(text), gap = ' …[中段省略]… '
  let end = Math.floor(limit / 4), start = bytes.length - limit + end + Buffer.byteLength(gap)
  // Move both cuts inward to UTF-8 character boundaries.
  while ((bytes[end] & 0xc0) === 0x80) end--
  while ((bytes[start] & 0xc0) === 0x80) start++
  return bytes.toString('utf8',0,end) + gap + bytes.toString('utf8',start)
}
function boundedModelInput(records) {
  const limit = 64000
  if (Buffer.byteLength(records) <= limit) return records
  const {history,previous_summary,native_summary} = JSON.parse(records)
  const checkpoint = previous_summary || native_summary
  const label = previous_summary ? 'previous_summary' : 'native_summary'
  const header = (checkpoint ? '['+label+'] '+excerpt(checkpoint,16000)+'\n' : '') +
    '[历史记录已按长度节选，缺失部分已省略，以下按时间顺序排列]'
  const rows = new Map()
  let left = limit - Buffer.byteLength(header)
  function add(i, max) {
    const row = excerpt(JSON.stringify(history[i]),max)
    const size = Buffer.byteLength(row) + 1
    if (size > left) return false
    rows.set(i,row)
    left -= size
    return true
  }
  // Reserve room for recent goals before filling the remaining space with progress.
  for (let i=history.length-1; i>=0 && rows.size<keepTurns; i--) {
    if (history[i].role === 'user') add(i,4000)
  }
  for (let i=history.length-1; i>=0; i--) {
    if (!rows.has(i) && !add(i,8000)) break
  }
  return [header,...Array.from(rows.keys()).sort((a,b)=>a-b).map(i=>rows.get(i))].join('\n')
}

// Only shorten sanitized text. The live tail stays in native form.
function boundedHistory(records) {
  const limit = 64000
  const data = JSON.parse(records)
  data.history = data.history.filter(x=>x.role!=='user')
  records = JSON.stringify(data)
  if (records.length <= limit) return records
  const {history,previous_summary,native_summary} = data
  const checkpoint = previous_summary || native_summary || ''
  const brief = checkpoint.length <= 16000 ? checkpoint : checkpoint.slice(0,4000)+' … '+checkpoint.slice(-11990)
  const header = (brief ? '[此前摘要] '+brief+'\n' : '')+'[早期历史已按长度省略，以下是近期记录]'
  const tail = []
  let left = limit - header.length
  for (let i = history.length-1; i >= 0; i--) {
    const row = JSON.stringify(history[i])
    const text = row.length > 8000 ? row.slice(0,2000)+' … '+row.slice(-5990) : row
    if (text.length+1 > left) break
    tail.push(text)
    left -= text.length+1
  }
  return header+'\n'+tail.reverse().join('\n')
}

export async function routeCompact(body,ctx,readModel=configured) {
  const started = Date.now()
  const log = (event,p) => {
    if(ctx.options?.logCompactions !== false) console.log('[og-route90] '+p.id+' '+event+' total='+p.total+' archived='+p.removed)
  }
  let p, timer, previous, cleaned
  function history() {
    return cleaned ??= cleanHistory(previous ? {previous_summary:previous.summary,history:p.records.slice(previous.length)} : {native_summary:p.native,history:p.records})
  }
  function fallback(reason) {
    log(reason,p)
    if (previous && p.total-previous.plan.removed<100) {
      log('previous',previous.plan)
      return previous.plan.apply(previous.summary)
    }
    const records=history()
    if (!records) {log('unsafe',p);return}
    log('text',p)
    return p.apply('早期记录转为文本，工具内容仅作历史证据。以最近的用户要求为准。\n'+boundedHistory(records))
  }
  try {
    p = routePlan(body,ctx)
    if (!p || p.total-p.removed>=100) return
    const cfg = await readModel()
    if (!/^group\/[a-zA-Z0-9_.-]+$/.test(cfg.model)) return fallback('missing-group')
    const instructions = await instructionsFor(p.id,ctx.options)
    const session=ctx.session || body.prompt_cache_key || ''
    const key = digest(JSON.stringify([p.id,session,cfg.model,instructions,p.anchor,p.records.slice(0,2)],textOnly))
    const disk = diskDir && session && readModel===configured
    if (disk && !cache.has(key)) {
      if (!loading.has(key)) loading.set(key,restore(key).finally(()=>loading.delete(key)))
      const saved=await loading.get(key)
      if (saved && !cache.has(key)) cache.set(key,[saved])
    }
    const entries = (cache.get(key) || []).filter(e => e.until > Date.now())
    let entry
    for (const e of entries) {
      if (e.target > p.target) continue
      const old = e.target === p.target ? p : routePlan(body,ctx,e.target)
      if (!old || e.hash !== fingerprint(old)) continue
      if (p.total - old.removed < turnLimit(ctx.options,p.id)) {
        if (!entry) {p=old;entry=e}
        if (entry.summary) break
      } else if (e.summary && !previous && old.records.length < p.records.length && e.hash === digest(JSON.stringify(p.records.slice(0,old.records.length),textOnly))) {
        previous = {summary:e.summary,length:old.records.length,plan:old}
      }
    }
    if (entry?.failed) return fallback('cooldown')
    if (!entry) {
      const records=history()
      if (!records) {log('unsafe',p);return}
      const pending = request(cfg,records,instructions)
      entry = {pending,target:p.target,hash:fingerprint(p),until:Date.now()+21600000}
      pending.then(text => {
        entry.summary=text
        if (disk && cache.get(key)?.[0]===entry) persist(key,entry).catch(()=>log('cache-write-failed',p))
      }, () => {entry.failed=true;entry.until=Date.now()+30000})
      cache.set(key,[entry,...entries].slice(0,5))
      if (cache.size>128) cache.delete(cache.keys().next().value)
      log('request',p)
    } else log('reuse',p)
    const wait = Math.max(0,Math.min(25000,(ctx.options.gatewayTimeoutMs || 30000)-4000)-(Date.now()-started))
    const summary = entry.summary || await Promise.race([entry.pending,new Promise(resolve=>{timer=setTimeout(resolve,wait)})])
    if (!summary || ctx.signal?.aborted) return fallback('pending')
    log('ready',p)
    return p.apply(summary)
  } catch { if(p) return fallback('unavailable') }
  finally { clearTimeout(timer) }
}

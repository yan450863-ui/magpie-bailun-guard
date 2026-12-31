import { dataURL } from './data-path.mjs'
import { open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { isPirten } from './pirten-security.js'

const ledger = dataURL('usage.jsonl')
const stopped = '本会话已检测到疑似真实密钥或敏感违规内容'
const loginStop = '本会话已检测到疑似密钥或登录凭据'
const projectStop = '本会话已检测到企业内部项目或版权限制内容'
const hash = id => createHash('sha256').update(id).digest('hex')

// ctx.session and usage.session are both Magpie's inbound sessionOf(header).
// Never infer a stop from a generic 400, quota issue, or a client-side denial.
export function isStopRow(row) {
  return isPirten(row.provider) && (row.upstream_status ?? row.status) === 400 &&
    !row.rejected && typeof row.err === 'string' && (row.err.includes(stopped) || row.err.includes(loginStop) || row.err.includes(projectStop)) &&
    row.err.includes('后续请求已自动中止') && row.err.includes('新开会话')
}

// Only hashes in memory. Follow complete JSONL rows incrementally. Reopen for
// rotation, retain known stops while running, never save prompts or error text.
export function createStopCheck(file = ledger) {
  if (!file) return async () => false
  const ids = new Map()
  let identity, offset = 0, queue = Promise.resolve()
  async function sync() {
    const handle = await open(file, 'r').catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!handle) { identity = undefined; return }
    try {
      const stat = await handle.stat()
      const current = [stat.dev, stat.ino, stat.birthtimeMs].join(':')
      if (identity !== current || offset > stat.size) offset = 0
      identity = current
      if (offset === stat.size) return
      const chunk = Buffer.allocUnsafe(Math.min(256 * 1024, stat.size - offset))
      let pending = '', pos = offset
      while (pos < stat.size) {
        const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, stat.size - pos), pos)
        if (!bytesRead) break
        pos += bytesRead
        const bytes = chunk.subarray(0, bytesRead)
        const end = bytes.lastIndexOf(10)
        if (end < 0) { pending += bytes.toString('latin1'); continue }
        // Split on bytes so a multibyte character spanning chunks stays intact.
        const lines = pending + bytes.toString('latin1', 0, end + 1)
        pending = bytes.toString('latin1', end + 1)
        offset = pos - pending.length
        if (!lines.includes('pirten')) continue
        for (const line of lines.split('\n')) {
          if (!line.includes('pirten')) continue
          let row
          try { row = JSON.parse(Buffer.from(line, 'latin1').toString('utf8')) } catch { continue }
          if (!row || !isPirten(row.provider)) continue
          const stop=isStopRow(row) && (row.err.includes(projectStop)?'project_stopped':'stopped')
          const recovered=row.status===200 && row.upstream_status===200 && row.out>0 &&
            !row.rejected && !row.err && !row.err_type && (!row.request_type || ['stream','chat','responses'].includes(row.request_type))
          if (!stop && !recovered) continue
          const time=Date.parse(row.t)
          for (const id of new Set([row.session,row.native_session])) {
            if (typeof id!=='string' || !id) continue
            const key=hash(id)
            let states=ids.get(key)
            if (!states) { states=new Map(); ids.set(key,states) }
            const previous=states.get(row.provider)
            // Both routes honour a stop. Only a later successful reply from
            // the route that issued it can clear it. Never initiate a probe.
            if (previous && Number.isFinite(previous.time) &&
                ((!Number.isFinite(time) && !stop) || time<previous.time || (time===previous.time && !stop))) continue
            states.set(row.provider,{time,stop})
          }
        }
      }
    } finally { await handle.close() }
  }
  return async function isStopped(session,detail=false) {
    if (typeof session !== 'string' || !session) return false
    const key = hash(session)
    const run = queue.then(sync)
    queue = run.catch(() => {})
    await run
    const states=ids.get(key)
    const stops=states ? [...states.values()].map(s=>s.stop) : []
    const code=stops.includes('project_stopped')?'project_stopped':stops.find(Boolean)
    return detail===true ? code : !!code
  }
}

export const sessionStopped = createStopCheck()

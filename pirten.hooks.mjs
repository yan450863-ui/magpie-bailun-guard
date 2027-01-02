import {arm} from './pirten-next.mjs'
import { createHash } from 'node:crypto'
import { directKeyStream, groupHistory } from './turn-guard.middleware.js'
import { routeCompact } from './og-route.mjs'
import { compressImages, isODirect } from './image-limit.mjs'
import { recordSafety } from './pirten-stats.mjs'
import { prepareMedia } from './pirten-media.mjs'
import { checkPirtenRequest, blockedRequest, directPirten } from './pirten-security.js'
import { sessionStopped } from './pirten-stops.mjs'

// Middleware runtimes are per request. Reserve the turn in Bun until the
// original stream completes normally. A retry cannot release this reservation.
const keyTurns = new Set()
function watchKeyTurn(body, ctx) {
  const turn = body.client_metadata?.turn_id
  if (!ctx.session || !turn || !ctx.state) return false
  const key = createHash('sha256').update(JSON.stringify([ctx.session, turn])).digest('hex')
  if (keyTurns.has(key)) return false
  if (keyTurns.size >= 1024) keyTurns.delete(keyTurns.values().next().value)
  keyTurns.add(key)
  ctx.state.keyTurn = key
  return true
}

export async function onResponse(reply, ctx) {
  if (ctx.state?.keyTurn && ctx.success && reply?.status === 'completed') {
    keyTurns.delete(ctx.state.keyTurn)
  }
}

export async function onRequest(body, ctx) {
  // Never accept a routing decision supplied by the caller.
  if (body?._bailunLocal !== undefined) {
    const {_bailunLocal, ...clean} = body
    return (await prepareRequest(clean, ctx)) || clean
  }
  return prepareRequest(body, ctx)
}

async function prepareRequest(body, ctx) {
  if (ctx.options?.enabled===false) return
  let routed=await routeCompact(body,ctx)
  const key = ctx.agent === 'codex' && directKeyStream(body,ctx)
  if (key || groupHistory(body,ctx)) {
    // Magpie 0.1.6651 exposes origin to this hook but omits it in middleware.
    routed = {...(routed || body), _bailunLocal:key && watchKeyTurn(body,ctx) ? 'watch' : 'direct'}
  }
  if (isODirect(body,ctx)) {
    if (ctx.options?.oImageCompressionEnabled===false) return routed
    return (await compressImages(routed||body,'o')) || routed
  }
  if (routed) return routed
  const id=directPirten(body,ctx)
  if (!id) return
  const counts={}
  const result=await processRequest(body,{...ctx,counts})
  if(!result?._pirtenSafetyStop&&!ctx.path?.includes('/compact'))arm(ctx,id)
  await recordSafety(id,counts,result?._pirtenSafetyStop)
  return result
}

export async function processRequest(body,ctx,checkStopped=sessionStopped) {
  const id = directPirten(body,ctx)
  if (!id) return
  // Check before forwarding any data to
  // auxiliary models. Respect upstream stops.
  try {
    const stop=await checkStopped(ctx.session,true)
    if (stop) return blockedRequest(body,stop==='project_stopped'?stop:'stopped')
  } catch { return blockedRequest(body,'unavailable') }
  const initial = checkPirtenRequest(body,ctx)
  if (initial.risk) return blockedRequest(body,initial.risk)
  const clean = initial.body
  const changed = clean===body ? undefined : clean
  if (ctx.origin && !['local','magpie-key'].includes(ctx.origin)) return changed
  if (!['responses','chat'].includes(ctx.protocol)) return changed
  const media = await prepareMedia(clean,ctx)
  if (media?._pirtenSafetyStop) return blockedRequest(body,media._pirtenSafetyStop)
  return media || changed
}

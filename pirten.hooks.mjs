import { compressImages, isODirect } from './image-limit.mjs'
import { recordSafety } from './pirten-stats.mjs'
import { prepareMedia } from './pirten-media.mjs'
import { checkPirtenRequest, blockedRequest, directPirten } from './pirten-security.js'
import { sessionStopped } from './pirten-stops.mjs'

export async function onRequest(body, ctx) {
  if (ctx.options?.enabled===false) return
  if (isODirect(body,ctx)) {
    if (ctx.options?.oImageCompressionEnabled===false) return
    return compressImages(body,'o')
  }
  const id=directPirten(body,ctx)
  if (!id) return
  const counts={}
  const result=await processRequest(body,{...ctx,counts})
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

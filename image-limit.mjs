import { dataURL } from './data-path.mjs'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {appendFileSync,mkdirSync} from 'node:fs'
const limit=900*1024, cache=new Map(), load=createRequire(import.meta.url)
const history=dataURL('cache/bailun/images.jsonl')
let warned=false
export function isODirect(body,ctx){
  const model=ctx?.model || body?.model
  return ctx?.origin==='local' && !ctx.caller?.via?.length && typeof model==='string' && /^o\/.+/i.test(model.trim())
}
async function encode(buf){
  let sharp
  try { sharp=load('sharp') } catch (error) {
    if(!warned) console.warn('[bailun-guard] sharp unavailable, image unchanged')
    warned=true
    throw error
  }
  const src=sharp(buf,{limitInputPixels:64000000})
  const m=await src.metadata()
  if(m.pages>1) throw Error('animated')
  if(m.format==='png'){
    const png=await src.clone().rotate().png({compressionLevel:9}).toBuffer()
    if(png.length<limit)return {bytes:png,type:'image/png'}
  }
  const base=src.rotate().flatten({background:'#fff'})
  let side=Math.max(m.width,m.height)
  for(let i=0;i<8;i++){
    const img=base.clone().resize(side,side,{fit:'inside',withoutEnlargement:true})
    let lo=88,hi=100,best,last
    while(lo<=hi){
      const quality=hi===100?100:Math.ceil((lo+hi)/2)
      last=await img.clone().jpeg({quality,chromaSubsampling:'4:4:4'}).toBuffer()
      if(last.length<limit){best=last;lo=quality+1}else hi=quality-1
    }
    if(best)return {bytes:best,type:'image/jpeg'}
    side=Math.max(1,Math.floor(side*Math.sqrt(limit/last.length)*.97))
  }
  throw Error('size')
}
export async function compressImages(body,scope,log=history){
  // Clone only containers on modified branches, keeping the client's original intact.
  let changed=0
  async function convert(obj,key,mime){
    const s=obj[key]; if(typeof s!=='string'||s.length<1228800)return
    const head=mime?'':/^data:image\/[\w.+-]+;base64,/i.exec(s)?.[0]
    if(head===undefined)return
    const buf=Buffer.from(s.slice(head.length),'base64'); if(buf.length<limit)return
    const id=createHash('sha256').update(buf).digest('hex')
    let promise=cache.get(id), action=promise?'reuse':'compress',after=0
    try{
      if(!promise){promise=encode(buf);cache.set(id,promise);if(cache.size>64)cache.delete(cache.keys().next().value)}
      const {bytes:out,type}=await promise; after=out.length
      obj[key]=(mime?'':'data:'+type+';base64,')+out.toString('base64')
      if(mime)obj[mime]=type
      changed++
    }catch{cache.delete(id);action='failed'}
    if(!log)return
    try{if(log===history)mkdirSync(new URL('.',log),{recursive:true});appendFileSync(log,JSON.stringify({time:new Date(),action,before:buf.length,after,scope:scope==='o'?'o':'other'})+'\n')}catch{console.warn('image-limit: log unavailable')}
  }
  const notice='【Magpie】前一张图片已压缩，可能丢失小字、细线或颜色细节。需要核实时，请从可访问的原图按原分辨率裁剪相关区域，以无损 PNG 分片发送，每片不超过 800 KiB。若无法访问原图，请用户提供原图路径或局部原图。不要放大压缩图猜测。'
  async function walk(source){
    if(!source || typeof source!=='object')return source
    const start=changed
    const v=Array.isArray(source)?source.slice():{...source}
    if(Array.isArray(v)){
      for(let i=0;i<v.length;i++){
        const part=v[i],before=changed
        v[i]=await walk(part)
        if(before===changed||!part)continue
        let note
        if(part.type==='input_image')note={type:'input_text',text:notice}
        else if(part.type==='image_url'||part.type==='image')note={type:'text',text:notice}
        else if(part.inlineData||part.inline_data)note={text:notice}
        if(note)v.splice(++i,0,note)
      }
      return start===changed?source:v
    }
    if(typeof v.image_url==='string')await convert(v,'image_url')
    else if(v.image_url?.url){
      v.image_url={...v.image_url}
      await convert(v.image_url,'url')
    }
    if(v.type==='input_image'||v.type==='image')await convert(v,'url')
    const mime=v.mimeType?'mimeType':v.mime_type?'mime_type':'media_type'
    if(typeof v[mime]==='string'&&v[mime].startsWith('image/'))await convert(v,'data',mime)
    for(const k of Object.keys(v))if(k!=='image_url' && k!=='__proto__' && typeof v[k]==='object')v[k]=await walk(v[k])
    return start===changed?source:v
  }
  const out={...body}
  for(const k of ['input','messages','contents'])if(body?.[k])out[k]=await walk(body[k])
  if(changed)return out
}

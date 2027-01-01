import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {mkdtemp,readFile,unlink,rmdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {onRequest} from './pirten.hooks.mjs'
import {onProvider} from './turn-guard.middleware.js'
import {compressImages, isODirect} from './image-limit.mjs'
const sharp=createRequire(import.meta.url)('sharp')
const limit=900*1024
const part=b=>({type:'input_image',image_url:'data:image/png;base64,'+b.toString('base64')})
const make=b=>({model:'o/local',input:[{role:'user',content:[part(b)]}]})
test('direct O and the legacy entry are disjoint, disabled and below-limit requests pass',async()=>{
  const local={origin:'local'}
  for(const id of ['og','o2','key-rou','group','pirten','2pirten','other']) assert.equal(isODirect({model:'o/m'},{...local,model:id+'/m'}),false)
  assert.equal(isODirect({model:'o/m'},local),true)
  for(const ctx of [{},{origin:'remote'},{...local,caller:{via:['relay']}}]) assert.equal(isODirect({model:'o/m'},ctx),false)
  assert.equal(await onRequest(make(Buffer.alloc(limit)),{...local,options:{oImageCompressionEnabled:false}}),undefined)
  assert.equal(await onRequest(make(Buffer.alloc(limit-1)),local),undefined)
  assert.equal(await onRequest({model:'o/m',input:[{type:'input_image',image_url:'https://example.invalid/test.png'}]},local),undefined)
})
test('strict cap, notice once, cached replay, original unchanged, errors counted',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'magpie-img-')),log=join(dir,'test.jsonl')
  t.after(async()=>{await unlink(log).catch(()=>{});await rmdir(dir)})
  const png=await sharp({create:{width:1920,height:1080,channels:3,background:'#358bc1'}}).png({compressionLevel:0}).toBuffer()
  const body=make(png),src=body.input[0].content[0].image_url
  assert.ok(png.length>limit)
  for(const n of [1,2]) {
    const result=await compressImages(body,'o',log),content=result.input[0].content
    assert.equal(content.length,2)
    assert.match(content[1].text,/原分辨率裁剪/)
    assert.equal(body.input[0].content.length,1)
    assert.equal(body.input[0].content[0].image_url,src)
    const out=Buffer.from(content[0].image_url.split(',')[1],'base64')
    assert.ok(out.length<limit)
    assert.equal((await sharp(out).metadata()).width,1920)
    assert.equal(await compressImages(result,'o',log),undefined)
  }
  const padded=Buffer.alloc(limit);(await sharp(png).png().toBuffer()).copy(padded)
  const chat={messages:[{role:'user',content:[{type:'image_url',image_url:{url:part(padded).image_url}}]}]}
  assert.equal((await compressImages(chat,'o',log)).messages[0].content[1].type,'text')
  assert.equal(await compressImages(make(Buffer.alloc(limit)),'o',log),undefined)
  const rows=(await readFile(log,'utf8')).trim().split('\n').map(r=>JSON.parse(r))
  assert.deepEqual(rows.map(r=>r.action),['compress','reuse','compress','failed'])
  assert.ok(rows.every(r=>r.scope==='o'))
})
test('O checkpoint folds at the configured 90 replies',()=>{
  const ctx={provider:{id:'o'},protocol:'responses',options:{providers:['o'],maxTurns:90,keepRecentTurns:30,mode:'checkpoint',logCompactions:false}}
  const input=Array.from({length:90},()=>[{role:'user',content:'q'},{role:'assistant',content:'a'}]).flat()
  assert.equal(onProvider({input:input.slice(0,-2)},ctx),undefined)
  assert.equal(onProvider({input},ctx).input.filter(i=>i.role==='assistant').length,30)
  const result=onProvider({input:[...input,{role:'user',content:'q'},{role:'assistant',content:'a'}]},ctx)
  assert.equal(result.input.filter(i=>i.role==='assistant').length,31)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import {onProvider} from './turn-guard.middleware.js'
import {processRequest} from './pirten.hooks.mjs'
const ctx={provider:{id:'o'},protocol:'responses',options:{logCompactions:false}}
const make=n=>Array.from({length:n},()=>[{role:'user',content:'q'},{role:'assistant',content:'a'}]).flat()
test('folds Chat and Anthropic without changing routing metadata',()=>{
  for(const protocol of ['chat','anthropic']){
    const body={messages:make(91),prompt_cache_key:'sample'}
    const changed=onProvider(body,{...ctx,protocol})
    assert.equal(changed.prompt_cache_key,'sample')
    assert.ok(changed.messages.length<body.messages.length)
  }
})
test('native checkpoints, incremental requests and unrelated providers pass',()=>{
  const input=make(91)
  assert.equal(onProvider({input:[...input,{type:'compaction'}]},ctx),undefined)
  assert.equal(onProvider({input,previous_response_id:'demo'},ctx),undefined)
  assert.equal(onProvider({input},{...ctx,provider:{id:'other'}}),undefined)
  assert.equal(onProvider({input},{...ctx,options:{enabled:false}}),undefined)
})
test('token budget protects the latest instruction',()=>{
  const input=make(10)
  for(const item of input) if(item.role==='assistant') item.content='a'.repeat(50000)
  input.push({role:'user',content:'keep this'})
  const out=onProvider({input},{...ctx,options:{...ctx.options,openMindsTokenBudget:100000,tokenProviders:['o']}})
  assert.ok(out.input.length<input.length)
  assert.equal(out.input.at(-1).content,'keep this')
})
test('only direct user images are delegated and only with explicit settings',async t=>{
  const image={type:'input_image',image_url:'data:image/png;base64,QUJD'}
  const tool={type:'function_call_output',call_id:'tool',output:[{...image,image_url:'data:image/png;base64,REVG'}]}
  const body={model:'pirten/test',input:[{role:'user',content:[image]},tool]}
  const fetch=t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({output:[{type:'message',content:[{type:'output_text',text:'visual description'}]}]})}))
  const direct={...ctx,provider:{id:'pirten'}}
  const local=await processRequest(body,direct,async()=>false)
  assert.deepEqual(local.input[1],tool)
  assert.equal(fetch.mock.callCount(),0)
  const out=await processRequest(body,{...direct,options:{pirtenVisionModel:'vision/test'}},async()=>false)
  assert.equal(fetch.mock.callCount(),1)
  assert.ok(!fetch.mock.calls[0].arguments[1].body.includes('REVG'))
  assert.match(out.input[0].content[0].text,/visual description/)
})
test('settings load and save the published defaults with the host bridge',async()=>{
  const read=f=>readFileSync(new URL(f,import.meta.url),'utf8')
  const options=JSON.parse(read('package.json')).magpie.options
  const fields=Object.fromEntries([...read('page/index.html').matchAll(/ id="([^"]+)"/g)].map(m=>[m[1],{dataset:{},get valueAsNumber(){return +this.value}}]))
  fields.options.querySelector=()=>({})
  let saved
  await vm.runInNewContext(read('page/app.js'),{document:{getElementById:id=>fields[id]},magpie:{ready:true,options:{get:async()=>({}),set:v=>{saved=v}}}})
  await fields.options.onsubmit({preventDefault(){}})
  assert.deepEqual(JSON.parse(JSON.stringify(saved)),options)
})

import {findData} from './data-path.mjs'
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
test('fresh install locates the data folder before first request',()=>{
  const d=mkdtempSync(join(tmpdir(),'bailun-'))
  const a=join(d,'plugins.json'), b=join(d,'plugins.yml')
  writeFileSync(a,'{}');writeFileSync(b,'')
  try {assert.equal(findData(join(d,'plugins','node_modules','magpie-bailun-guard')),d)}
  finally {unlinkSync(a);unlinkSync(b);rmdirSync(d)}
})

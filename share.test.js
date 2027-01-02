import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import {onProvider,recentUserText} from './turn-guard.middleware.js'
import {processRequest} from './pirten.hooks.mjs'
const ctx={provider:{id:'o'},protocol:'responses',options:{logCompactions:false}}
const make=n=>Array.from({length:n},()=>[{role:'user',content:'q'},{role:'assistant',content:'a'}]).flat()
test('folds Chat and Anthropic without changing routing metadata',()=>{
  for(const protocol of ['chat','anthropic']){
    const body={messages:make(95),prompt_cache_key:'sample'}
    const changed=onProvider(body,{...ctx,protocol})
    assert.equal(changed.prompt_cache_key,'sample')
    assert.ok(changed.messages.length<body.messages.length)
  }
})
test('native checkpoints, incremental requests and unrelated providers pass',()=>{
  const input=make(95)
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
  let pending
  let saved
  await vm.runInNewContext(read('page/app.js'),{clearTimeout:()=>{pending=null},setTimeout:fn=>pending=fn,document:{getElementById:id=>fields[id]},magpie:{ready:true,options:{get:async()=>({}),set:v=>{saved=v}}}})
  await fields.options.onsubmit({preventDefault(){}})
  assert.deepEqual(JSON.parse(JSON.stringify(saved)),options)
  fields.options.oninput({target:{type:'number'}})
  fields.maxTurns.value=91;assert.equal(saved.maxTurns,95)
  pending();await Promise.resolve();assert.equal(saved.maxTurns,91)
  fields.callGuardEnabled.checked=false;await fields.options.oninput({target:{type:'checkbox'}})
  assert.equal(saved.callGuardEnabled,false)
  assert.equal(fields.state.textContent,'✓ 已保存')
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

test('recent user text excludes appended archives, handoffs and attachment metadata',()=>{
  const inputs=[
    '只留最近的\n[Magpie 路由摘要] 旧记录\n'+'旧'.repeat(31000)+'\n[归档结束] 结合后续消息和工具结果，从尚未完成的步骤继续。',
    '## Referenced chats with Codex:\n元数据\n## My request:\n继续\nAnother language model started to solve this problem and produced a summary of its thinking process. 旧交接',
    '# Files mentioned by the user:\n文件信息\n## My request:\n看这张图\n<image name=[Image #1] path="x">\n</image>',
  ]
  assert.equal(recentUserText(inputs.map(content=>({role:'user',content}))), '【近期用户原话】\n只留最近的\n\n继续\n\n看这张图\n【原话结束】\n\n')
})

test('fold at the provider threshold, quote only the newest archived user text',()=>{
  for (const [id,n] of [['pirten',75],['2pirten',75],['o',95],['key-rou',95],['xingchiapi',95],['pirten',70]]) {
    const c={...ctx,provider:{id},options:{...ctx.options,...(n===70?{pirtenTurns:70}:{})}}
    const input=make(n)
    input[2].content='old'.repeat(10001)
    input[4].content='recent archived request'
    input.at(-2).content='live request'
    const before=onProvider({input:input.slice(0,-2)},c)
    assert.equal((before?.input??input.slice(0,-2)).filter(x=>x.role==='assistant').length,n-1)
    const out=onProvider({input},c).input
    assert.equal(out.filter(x=>x.role==='assistant').length,30)
    const text=out.find(x=>x.content?.[0]?.text?.includes('【近期用户原话】')).content[0].text
    assert.match(text,/recent archived request/)
    assert.doesNotMatch(text,/oldold|live request/)
    assert.equal(out.at(-2).content,'live request')
  }
})

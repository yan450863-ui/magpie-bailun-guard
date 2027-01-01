import {test} from 'node:test'
import assert from 'node:assert/strict'
import {routeCompact,routePlan} from './og-route.mjs'
import {onProvider,onRequest} from './turn-guard.middleware.js'
import {onRequest as prepare} from './pirten.hooks.mjs'
const make=(n)=>({input:Array.from({length:n},(_,i)=>[{role:'user',content:'q'+i},{role:'assistant',content:'a'+i}]).flat()})
const ctx={protocol:'responses',origin:'local',model:'o/demo',options:{providers:['o','key-rou','xingchiapi'],maxTurns:90,ogRoute90:true,logCompactions:false}}
const group=async()=>({model:'group/group',port:3425})
const reply=()=>new Response('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',output:[{type:'compaction',encrypted_content:'magpie1:'+Buffer.from('已处理旧历史，保留任务约束与工作进展。'.repeat(1100)).toString('base64')}]}})+'\n\n')
test('OG threshold, route, prefix reuse, in-flight deduplication and isolation',async t=>{
 const sent=[]
 t.mock.method(globalThis,'fetch',async(url,req)=>{sent.push([url,JSON.parse(req.body)]);return reply()})
 for(const id of ['o','key-rou']){
  const c={...ctx,model:id+'/demo',provider:{id}}, start=sent.length
  assert.equal(await routeCompact(make(89),c,group),undefined)
  const [a,b]=await Promise.all([90,91].map(n=>routeCompact(make(n),c,group)))
  assert.deepEqual(a.input.slice(-10),make(90).input.slice(-10))
  assert.equal(a.input.length,11)
  assert.equal(b.input.filter(x=>x.role==='assistant').length,6)
  assert.equal(sent.length,start+1)
  assert.equal(sent.at(-1)[1].model,'group/group')
  assert.equal(sent.at(-1)[0],'http://127.0.0.1:3425/backend-api/codex/responses')
  assert.equal(onProvider(make(91),c),undefined)
  assert.equal((await routeCompact(make(175),c,group)).input.filter(x=>x.role==='assistant').length,5)
  assert.equal(sent.length,start+2)
  assert.equal(sent.at(-1)[1].input.at(-1).type,'compaction_trigger')
  assert.match(sent.at(-1)[1].instructions,/恢复断点/)
  assert.match(sent.at(-1)[1].input[0].content[0].text,/previous_summary/)
 }
 for(const model of ['pirten/demo','group/group','xingchiapi/demo','other/demo'])assert.equal(routePlan(make(90),{...ctx,model}),undefined)
 assert.equal(routePlan(make(90),{...ctx,path:'/v1/responses/compact'}),undefined)
 for(const change of [{origin:undefined},{origin:'remote'},{caller:{via:['proxy']}},{options:{...ctx.options,ogRoute90:false}},{options:{...ctx.options,tokenProviders:['o']}}]){
   assert.equal(routePlan(make(90),{...ctx,...change}),undefined)
 }
 assert.equal(routePlan({...make(90),previous_response_id:'test'},ctx),undefined)
 assert.equal(routePlan({input:[...make(90).input,{type:'compaction'},...make(89).input]},ctx),undefined)
})
test('overflow retains directives and the lone user goal, archiving the old tool pair together',async t=>{
 let data
 t.mock.method(globalThis,'fetch',async(_,r)=>{data=r.body;return reply()})
 const body=make(90),call={type:'function_call',call_id:'test',name:'view',arguments:'{}'},out={type:'function_call_output',call_id:'test',output:[{type:'input_image',image_url:'data:image/png;base64,QUJD'}]}
 body.input.splice(3,1,call,out)
 body.input.unshift({role:'developer',content:'KEEP_DIRECTIVE'})
 body.input=body.input.filter(x=>x.role!=='user'||x.content==='q0')
 const before=structuredClone(body),v=await routeCompact(body,ctx,group)
 assert.ok(!v.input.includes(call)&&!v.input.includes(out)&&v.input.includes(body.input[0])&&v.input.includes(body.input[1]))
 assert.doesNotMatch(data,/QUJD|KEEP_DIRECTIVE/)
 assert.deepEqual(before,body)
})
test('failed group uses local history text without hidden retries',async t=>{
 const fn=t.mock.method(globalThis,'fetch',async()=>new Response('',{status:503}))
 const c={...ctx,session:'test-failure',provider:{id:'o'}}
 for(const n of [218,219]){
  const b=make(n)
  const out=await routeCompact(b,c,group)
  assert.match(JSON.stringify(out),/早期记录转为文本/)
  assert.ok(out.input.filter(i=>i.role==='assistant').length<90)
  assert.equal(onProvider(b,c),undefined)
 }
 assert.equal(fn.mock.callCount(),1)
})
test('2148-turn fallback bounds sanitized text and preserves the checkpoint, goal and latest progress',async t=>{
 const body=make(2148)
 body.input=body.input.filter(x=>x.role==='assistant'||x.content==='q0')
 body.input.unshift({type:'compaction',encrypted_content:'magpie1:'+Buffer.from('native checkpoint').toString('base64')})
 body.input.splice(75,0,{role:'user',content:'新任务：保留最新目标'})
 for(const x of body.input)if(x.role==='assistant')x.content+=' 项目记录'.repeat(30)
 body.input.at(-6).content='recent progress '+'详'.repeat(90000)+' last result'
 const before=structuredClone(body)
 t.mock.method(globalThis,'fetch',async()=>new Response('',{status:503}))
 for(const model of ['o/demo','key-rou/demo']) {
  const out=await routeCompact(body,{...ctx,session:'long-'+model,model},group)
  const text=out.input.find(x=>x.content?.[0]?.text?.startsWith('[Magpie 路由摘要]')).content[0].text
  assert.ok(text.length<=64200)
  assert.match(text,/native checkpoint/)
  assert.match(text,/recent progress/)
  assert.match(text,/last result/)
  assert.match(text,/a2136 /)
  assert.doesNotMatch(text,/a123 /)
  assert.ok(out.input.some(x=>x.content==='新任务：保留最新目标'))
  assert.deepEqual(out.input.slice(-5),body.input.slice(-5))
 }
 assert.deepEqual(before,body)
})

test('old tool screenshots and first question archive without explicit task switch',()=>{
 const body=make(119)
 const call={type:'function_call',call_id:'media',name:'view',arguments:'{}'}
 const out={type:'function_call_output',call_id:'media',output:[{type:'input_image',image_url:'data:image/png;base64,QUJD'}]}
 body.input.splice(3,1,call,out)
 const p=routePlan(body,ctx)
 assert.equal(p.removed,114)
 const input=p.apply('history').input
 assert.ok(!input.includes(out)&&!input.includes(call)&&!input.includes(body.input[0]))
})

test('preserve user goals after native compaction and injected instructions',async t=>{
 let data
 t.mock.method(globalThis,'fetch',async(_,r)=>{data=JSON.parse(JSON.parse(r.body).input[0].content[0].text);return reply()})
 const goal={role:'user',content:[{type:'input_text',text:'only clear empty folders'}]}
 const body={input:[{type:'compaction',encrypted_content:'magpie1:'+Buffer.from('storage task').toString('base64')},
  {role:'user',content:'check'},goal,{role:'user',content:'# AGENTS.md instructions for example'},
  {role:'user',content:'<environment_context>local</environment_context>'},...make(101).input.filter(x=>x.role==='assistant')]}
 const out=await routeCompact(body,ctx,group)
 assert.ok(out.input.includes(goal))
 assert.equal(data.native_summary,'storage task')
 assert.doesNotMatch(JSON.stringify(data),/AGENTS|environment_context/)
})
test('slow group uses previous checkpoint, then text before 100, then ready summary',async t=>{
 let finish
 const c={...ctx,session:'slow',options:{...ctx.options,gatewayTimeoutMs:4001}}
 t.mock.method(globalThis,'fetch',async()=>reply())
 await routeCompact(make(90),c,group)
 t.mock.method(globalThis,'fetch',()=>new Promise(r=>{finish=r}))
 const previous=await routeCompact(make(175),c,group)
 assert.equal(previous.input.filter(i=>i.role==='assistant').length,90)
 assert.match(JSON.stringify(await routeCompact(make(185),c,group)),/早期记录转为文本/)
 finish(reply())
 assert.match(JSON.stringify(await routeCompact(make(186),c,group)),/已处理旧历史/)
})
test('blocked history stays local at limit and native compression remains available',async t=>{
 const send=t.mock.method(globalThis,'fetch',async()=>reply())
 const body=make(100);body.input[2].content='company confidential'
 assert.equal(await routeCompact(body,ctx,group),undefined)
 assert.equal(send.mock.callCount(),0)
 const rejects=[],c={...ctx,reject:status=>rejects.push(status)}
 onRequest(body,c);onRequest(make(99),c);onRequest({...body,input:[...body.input,{type:'compaction_trigger'}]},c)
 assert.deepEqual(rejects,[409])
 const middleware={...c,origin:undefined,state:{},provider:{id:'o'}}
 const prepared=await prepare(body,{...ctx,state:{}})
 const clean=onRequest(prepared,middleware)
 assert.deepEqual(clean,body)
 assert.deepEqual(rejects,[409,409])
 assert.equal(onProvider(make(91),middleware),undefined)
})

test('five user turns keep all live tools, images and answers, never counting injected context',()=>{
 const body=make(90),tail=body.input.slice(-10)
 const pic={type:'input_image',image_url:'data:image/png;base64,IMAGE'}
 tail[0].content=[{type:'input_text',text:'接下来我们开始正式制作协作功能吧'},pic]
 body.input.splice(-3,0,{role:'user',content:'<skill>plan</skill>'},{role:'user',content:'<subagent_notification>done'},
   {type:'function_call',call_id:'live',name:'view',arguments:'{}'},{type:'function_call_output',call_id:'live',output:[pic]},
   ...Array.from({length:11},()=>({type:'reasoning'})))
 const out=routePlan(body,ctx).apply('history').input
 assert.deepEqual(out.slice(1),body.input.slice(170))
})
test('long tool run keeps five recent questions and completed answers after whole-history backup',()=>{
 const body=make(12),last=body.input.pop()
 body.input.push(...Array.from({length:95},()=>({type:'reasoning'})),last)
 const plan=routePlan(body,ctx),out=plan.apply('past').input
 assert.deepEqual(out.slice(0,9),make(12).input.slice(-10,-1))
 assert.ok(out[9].content[0].text.startsWith('[Magpie 路由摘要]'))
 assert.equal(out.at(-1),last)
 assert.equal(plan.total-plan.removed,9)
 assert.ok(!out.includes(body.input[0]))
})
test('repeated compactions keep a past correction before progress and live instructions after it',()=>{
 const correction={role:'user',content:'回看前面的要求'}
 const body={input:[correction]}
 for(let i=0;i<2;i++){
  body.input.push({role:'assistant',phase:'commentary',content:'已核对'},...Array.from({length:95},()=>({type:'reasoning'})))
  const plan=routePlan(body,ctx)
  const latest={role:'user',content:'新增要求'}
  const out=routePlan({input:[...body.input,latest]},ctx,plan.target).apply('已核对').input
  assert.equal(out[0],correction)
  const [heading, progress, end] = out[1].content[0].text.split('\n')
  assert.ok(heading.startsWith('[Magpie 路由摘要]'))
  assert.equal(progress,'已核对')
  assert.ok(end.startsWith('[归档结束]'))
  assert.deepEqual(out.slice(2),[...body.input.slice(-5),latest])
 }
})
test('a tool pair crossing the five-turn cut triggers backup when rolling back would exceed the limit',()=>{
 const body=make(110)
 const call={type:'function_call',name:'read',call_id:'cross',arguments:'{}'}
 const out={type:'function_call_output',call_id:'cross',output:'done'}
 body.input.splice(1,1,call)
 body.input.splice(211,0,out)
 const plan=routePlan(body,ctx)
 const result=plan.apply('history').input
 assert.ok(plan.total-plan.removed<90)
 assert.ok(!result.includes(call)&&!result.includes(out))
 assert.ok(result.includes(body.input.at(-1)))
})
test('a cached fallback refreshes the recent questions when a new turn starts',()=>{
 const body=make(6)
 body.input.push(...Array.from({length:100},()=>({type:'reasoning'})))
 const p=routePlan(body,ctx)
 body.input.push({role:'user',content:'批准，开始开发'})
 const out=routePlan(body,ctx,p.target).apply('past').input
 assert.ok(!out.includes(body.input[2])&&!out.includes(body.input[3]))
 assert.ok(out.includes(body.input[4])&&out.includes(body.input.at(-1)))
})

test('O and KEY ROU archive tool code without applying Pirten source limits',async t=>{
  const sent=[]
  t.mock.method(globalThis,'fetch',async(_,req)=>{sent.push(req.body);return reply()})
  for(const id of ['o','key-rou']){
    const body=make(95)
    body.input.splice(5,1,{type:'function_call',name:'read',call_id:'fixture',arguments:'vendor/demo/code.js'},
      {type:'function_call_output',call_id:'fixture',output:'const otherProviderFixture = 2;\n'.repeat(330)})
    await routeCompact(body,{...ctx,model:id+'/test',provider:{id},session:'scope-'+id},group)
    assert.match(sent.at(-1),/otherProviderFixture/)
    assert.doesNotMatch(sent.at(-1),/文字已在本地移除/)
  }
  assert.equal(sent.length,2)
})

test('large summary requests retain the checkpoint, recent goals and progress within 64000 UTF-8 bytes',async t=>{
 const sent=[]
 t.mock.method(globalThis,'fetch',async(_,req)=>{sent.push(JSON.parse(req.body).input[0].content[0].text);return reply()})
 const c={...ctx,session:'bounded-incremental'}
 await routeCompact(make(90),c,group)
 assert.equal(sent[0],JSON.stringify({history:make(85).input}))
 const body=make(175)
 body.input=body.input.filter(x=>x.role!=='user'||Number(x.content.slice(1))<95||Number(x.content.slice(1))>=170)
 body.input.find(x=>x.content==='q94').content='中间要求 '+'遵守约定🙂'.repeat(500)+' 末尾约束'
 const large='日志🙂'.repeat(10000)
 for(const x of body.input.slice(195,-10))x.content=large
 body.input.splice(-11,1,{type:'function_call',name:'read',call_id:'large',arguments:'{}'},
   {type:'function_call_output',call_id:'large',output:'最新进度 '+large+' 已完成'})
 const result=await routeCompact(body,c,group)
 assert.equal(sent.length,2)
 assert.ok(Buffer.byteLength(sent[1])<=64000)
 assert.match(sent[1],/已处理旧历史.*省略[\s\S]*q90[\s\S]*中间要求.*末尾约束[\s\S]*最新进度.*已完成/)
 assert.doesNotMatch(sent[1],/�|"q84"/)
 assert.deepEqual(result.input.slice(-10),body.input.slice(-10))
})

test('group summaries follow the shared limit and exclude the live tail from quotes',()=>{
  for(const model of ['o/demo','key-rou/demo']){
    const c={...ctx,model,options:{...ctx.options,maxTurns:undefined}}
    assert.equal(routePlan(make(94),c),undefined)
    const out=routePlan(make(95),c).apply('progress')
    const text=out.input[0].content[0].text
    assert.match(text,/q89\n【原话结束】[\s\S]*progress/)
    assert.doesNotMatch(text,/q90|q94/)
  }
})

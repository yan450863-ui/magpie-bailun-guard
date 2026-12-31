import {test} from 'node:test'
import assert from 'node:assert/strict'
import {onRequest, onProvider, onEvent} from './turn-guard.middleware.js'
import {onRequest as prepare, onResponse as finish} from './pirten.hooks.mjs'

function direct() {
  return {agent:'codex',origin:'local',protocol:'responses', stream:true, model:'key-rou/demo', provider:{id:'key-rou'},
    options:{ogRoute90:true, providers:['key-rou']}, state:{}}
}

test('KEY ROU observes only direct local streaming Responses, including after a fallback', () => {
  for (const change of [{model:'group/group'}, {model:'o/demo'}, {provider:{id:'o'}}, {path:'/v1/responses/compact'},
    {origin:'remote'}, {origin:undefined}, {agent:'other'}, {options:{keyRouAutoRecover:false}}, {caller:{via:['another']}}, {stream:false}, {protocol:'chat'}, {options:{enabled:false}},
    {options:{turnGuardEnabled:false}}, {options:{mode:'paused'}}]) {
    const ctx = {...direct(), ...change}
    onProvider({}, ctx)
    assert.equal(ctx.state.keyStream, undefined)
  }
  const ctx = direct()
  onProvider({}, ctx)
  assert.ok(ctx.state.keyStream)
  ctx.provider = {id:'o'}
  onProvider({}, ctx)
  assert.equal(ctx.state.keyStream, undefined)
})

test('KEY ROU reports a gap once, preserves frames, counts UTF-8 and never prints user data', t => {
  let clock = 5000, bytes = 0
  const ctx = direct(), rows = []
  t.mock.method(Date, 'now', () => clock)
  t.mock.method(console, 'log', line => {
    assert.doesNotMatch(line, /secret|hidden|私密/)
    rows.push(JSON.parse(line.slice('[key-rou-stream] '.length)))
  })
  onProvider({input:[{role:'user',content:'secret'}]}, ctx)
  function send(ms,type,delta) {
    clock = 5000 + ms
    const frame = Object.freeze({type:'response.'+type,delta})
    bytes += Buffer.byteLength(JSON.stringify(frame))
    assert.equal(onEvent(frame, ctx), undefined)
  }
  send(5, 'created')
  send(10, 'reasoning_summary_text.delta', '私密🙂')
  send(100, 'reasoning_summary_text.delta', '私密🙂')
  send(30010, 'output_text.delta', '  ')
  send(120009, 'secret-vendor-type', 'hidden')
  assert(!rows.some(r => r.reason === 'gap'))
  send(120010, 'in_progress')
  send(120011, 'in_progress')
  const gaps = rows.filter(r => r.reason === 'gap')
  assert.equal(gaps.length, 1)
  assert.equal(gaps[0].idle_ms, 120000)
  assert.equal(gaps[0].last_ms, 10)
  assert.equal(gaps[0].repeat, 1)
  assert.equal(gaps[0].blank, 1)
  send(120020, 'function_call_arguments.delta', 'hidden')
  send(120030, 'output_text.delta', 'secret'.repeat(170000))
  assert.equal(rows.at(-1).reason, '1MB')
  send(120040, 'completed')
  const last = rows.at(-1)
  assert.equal(last.bytes, bytes)
  assert.equal(last.events, 10)
  assert.equal(last.last_ms, 120030)
  assert.equal(last.counts.other, 1)
  assert.equal(last.reason, 'completed')
  assert.equal(ctx.state.keyStream, undefined)
})

test('KEY ROU cancellation and failure only close their own observations', t => {
  const rows = []
  t.mock.method(console, 'log', line => rows.push(line))
  const a = direct(), b = direct()
  onProvider({}, a)
  onProvider({}, b)
  onEvent({type:'response.created'}, a)
  onEvent({type:'response.created'}, b)
  assert.equal(onEvent({type:'response.cancelled'}, a), undefined)
  assert.equal(a.state.keyStream, undefined)
  assert.equal(b.state.keyStream.n, 1)
  assert.equal(onEvent({type:'response.failed',error:{message:'secret'}}, b), undefined)
  assert.equal(b.state.keyStream, undefined)
  assert.equal(rows.length, 4)
  assert(!rows.join('').includes('secret'))
})

function simulate(t) {
  let time = 5000
  const logs = []
  t.mock.method(Date, 'now', () => time)
  t.mock.method(console, 'log', line => {
    assert.doesNotMatch(line, /secret|私密/)
    logs.push(JSON.parse(line.slice('[key-rou-stream] '.length)))
  })
  const ctx = {...direct(), agent:'codex', state:{keyRouWatch:true}}
  onProvider({}, ctx)
  const send = (type, extra={}) => onEvent({type:'response.'+type, ...extra}, ctx)
  const beats = count => {for (let i=0; i<count; i++) assert.equal(send('in_progress'), undefined)}
  return {ctx, send, beats, logs, wait:ms => {time+=ms}}
}

test('KEY ROU needs both 120 seconds and six heartbeats, then fails once and suppresses late tools', t => {
  const {ctx,send,beats,logs,wait} = simulate(t)
  send('created',{response:{id:'secret-id'}})
  send('custom_tool_call_input.delta',{delta:'私密',output_index:1})
  wait(119999)
  beats(6)
  send('custom_tool_call_input.delta',{delta:'secret-next',output_index:1})
  wait(120000)
  beats(5)
  assert.equal(ctx.state.keyStream.warned,true)
  send('output_text.delta',{delta:'secret-progress'})
  assert.equal(ctx.state.keyStream.warned,false)
  wait(120000)
  beats(5)
  const failure = send('in_progress',{sequence_number:30})
  assert.equal(failure.type,'response.failed')
  assert.equal(failure.response.error.code,'server_error')
  assert.equal(failure.response.id,'secret-id')
  assert.equal(failure.sequence_number,30)
  assert.equal(logs.at(-1).beats,6)
  assert.equal(send('in_progress'),null)
  assert.equal(send('output_item.done',{output_index:1}),null)
  assert.equal(send('completed'),null)
  assert.equal(ctx.state.keyStream,undefined)
  assert.equal(logs.filter(r=>r.reason==='auto-recover').length,1)
})

test('KEY ROU leaves text, reasoning and finished tools alone, including parallel calls', t => {
  const {ctx,send,beats,wait} = simulate(t)
  for (const type of ['output_text','reasoning_summary_text','custom_tool_call_input','function_call_arguments']) {
    send(type+'.delta',{delta:'secret',output_index:0})
    if (type.endsWith('input') || type.endsWith('arguments')) send(type+'.done',{output_index:0})
    wait(150000)
    beats(8)
  }
  send('function_call_arguments.delta',{output_index:1,delta:'one'})
  send('function_call_arguments.delta',{output_index:2,delta:'two'})
  send('function_call_arguments.done',{output_index:1})
  assert.equal(ctx.state.keyStream.tools.size,1)
  send('output_item.done',{output_index:1,item:{type:'function_call'}})
  wait(150000)
  beats(8)
  assert.equal(send('completed'),undefined)
})

test('KEY ROU passes terminal events unchanged even after a silent gap', t => {
  const {ctx,send,beats,wait} = simulate(t)
  for (const type of ['cancelled','canceled','failed','incomplete','completed','error']) {
    onProvider({},ctx)
    send('function_call_arguments.delta',{delta:'private'})
    beats(7)
    wait(150000)
    assert.equal(send(type),undefined)
    assert.equal(ctx.state.keyStream,undefined)
    beats(1)
  }
})

test('KEY ROU reserves one turn across retries and strips its local decision before routing', async t => {
  const {send,beats,wait,ctx} = simulate(t)
  const body={client_metadata:{thread_id:'secret-thread',turn_id:'secret-turn'},input:[]}
  async function request(turn, session='secret-thread', origin='local') {
    const hook={...direct(),agent:'codex',session,origin}
    const input={...body,client_metadata:{thread_id:session,turn_id:turn}}
    const incoming=origin==='remote'?{...input,_bailunLocal:'watch'}:input
    const prepared=await prepare(incoming,hook) || incoming
    ctx.state={}
    delete ctx.origin
    const clean=onRequest(prepared,ctx) || prepared
    const upstream=onProvider(clean,ctx) || clean
    assert.deepEqual(upstream,input)
    assert(!('_bailunLocal' in upstream))
    return hook
  }
  const turn=body.client_metadata.turn_id
  assert.equal(await prepare(body,{...direct(),session:'secret-thread',options:{enabled:false}}),undefined)
  await request(undefined)
  assert.equal(ctx.state.keyStream.armed,false)
  await request(turn,'secret-thread','remote')
  assert.equal(ctx.state.keyStream,undefined)
  const first=await request(turn)
  assert.equal(ctx.state.keyStream.armed,true)
  await finish({status:'completed'},{...first,success:true})
  const stalled=await request(turn)
  send('function_call_arguments.delta',{delta:'secret-data'})
  wait(120000)
  beats(5)
  assert.equal(send('in_progress').type,'response.failed')
  await finish(null,{...stalled,success:false})
  body.input.push({type:'reasoning'})
  const retry=await request(turn)
  send('custom_tool_call_input.delta',{delta:'secret-other'})
  wait(150000)
  beats(8)
  await finish({status:'completed'},{...retry,success:true})
  body.input.push({type:'function_call_output',call_id:'another'})
  await request(turn)
  assert.equal(ctx.state.keyStream.armed,false)
  await request(turn,'other-thread')
  assert.equal(ctx.state.keyStream.armed,true)
  await request('new-turn')
  assert.equal(ctx.state.keyStream.armed,true)
})

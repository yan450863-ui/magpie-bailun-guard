import test from 'node:test'
import assert from 'node:assert/strict'
import {matches,nextTitle,snapshot,brief,approvalSettings} from './pirten-next.mjs'
const row={t:'2027-01-02T12:00:00+08:00',ms:1000,provider:'pirten',status:400,model:'test',agent:'codex',session:'test',err:'pirten: GPT 当前会话已达 130 轮上限，请新开会话继续。'}
const watch={at:Date.parse(row.t),id:'pirten'}
test('only matching upstream failure starts a successor',()=>{
  assert.equal(nextTitle('前端'),'前端（1）')
  assert.equal(nextTitle('前端（9）'),'前端（10）')
  assert.ok(matches(row,watch))
  assert.ok(matches({...row,err:'pirten: 检测到当前会话缺少本站起始记录'},watch))
  for(const change of [{status:429},{err:'余额不足'},{rejected:true},{provider:'o'},{err:'本会话已检测到疑似密钥'}]) assert.ok(!matches({...row,...change},watch))
})
test('reference the immediate source and preserve the exact request',async()=>{
  const msg=(role,content)=>({type:'response_item',payload:{role,content,type:'message'}})
  const rows=[{payload:{id:'test',originator:'Codex Desktop'}},{type:'turn_context',payload:{model:'pirten/test',turn_id:'t'}},msg('user','原始任务'),msg('assistant','已修改文件'),{timestamp:'2027-01-02T12:00:01+08:00',payload:{turn_id:'t',type:'task_complete',error:{message:row.err+' HTTP 400'}}}]
  assert.equal(snapshot(rows,row).turn,'t')
  rows[0].payload.originator='bailun_guard'
  assert.equal(snapshot(rows,row).turn,'t')
  assert.equal(snapshot(rows.filter(r=>r.payload.role!=='assistant'),row),undefined)
  rows[0].payload.originator='other'
  assert.equal(snapshot(rows,row),undefined)
  rows[0].payload.originator='bailun_guard'
  const id='00000000-0000-4000-8000-000000000001'
  const prompt=brief(id)
  assert.deepEqual(JSON.parse(prompt.split('\n')[3]),[{hostId:'local',threadId:id}])
  assert.equal(prompt.split('## My request:\n')[1].split('\n')[0],'[@原对话](thread://'+id+'?hostId=local) 接手任务、继续工作。')
  for(const phrase of ['read_thread 读取','用户最新要求','避免重复执行','暂停或取消','无法读取原对话'])assert.ok(prompt.includes(phrase))
  assert.throws(()=>brief('invalid'))
  rows.push({payload:{type:'task_started'}})
  assert.equal(snapshot(rows,row),undefined)
})

test('approval follows the source only with explicit opt-in',()=>{
  for(const policy of ['never','on-request','untrusted',{granular:{rules:true}}]){
    const ctx={approval_policy:policy}
    assert.deepEqual(approvalSettings(ctx,false),{})
    assert.deepEqual(approvalSettings(ctx,true),{approvalPolicy:policy})
  }
  assert.deepEqual(approvalSettings({},true),{})
})

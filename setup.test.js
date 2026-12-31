import test from 'node:test'
import assert from 'node:assert/strict'
import {findGuard,preserved} from './setup.mjs'

const spec='github:yan450863-ui/magpie-bailun-guard'
test('only the same repository may be upgraded in place',()=>{
  assert.equal(findGuard([]),undefined)
  const old={spec:spec+'#v1.0.1'}
  assert.equal(findGuard({plugins:[old]}),old)
  assert.throws(()=>findGuard({plugins:[old,{spec}]}))
  assert.throws(()=>findGuard({plugins:[{spec:'xingchi-turn-guard'}]}))
  assert.throws(()=>findGuard({plugins:[],loaded:[{spec:'./local',files:['local/turn-guard.middleware.js']}]}))
  assert.equal(findGuard({plugins:[{spec:'xingchi-turn-guard',off:true}]}),undefined)
})
test('upgrades preserve custom settings, disabled state and explicit update preference',()=>{
  const item={spec,off:true,autoUpdate:'off',options:{maxTurns:77,providers:['o']}}
  assert.ok(preserved({...item,spec:spec+'#v1.0.1'},item))
  for(const change of [{off:false},{autoUpdate:'on'},{options:{}}]) assert.equal(preserved(item,{...item,...change}),false)
})

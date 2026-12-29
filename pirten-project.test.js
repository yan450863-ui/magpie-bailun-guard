// Adapted from q80480305/magpie-turn-guard v1.4.0 redaction.test.js (MIT).
import test from 'node:test'
import assert from 'node:assert/strict'
import { onProvider, onRequest } from './turn-guard.middleware.js'
import { processRequest } from './pirten.hooks.mjs'
import { sanitizePirten, pirtenRisk, checkPirtenRequest } from './pirten-security.js'
const options = {providers:['pirten','2pirten'],logCompactions:false}
const context={provider:{id:'pirten'},model:'pirten/test',protocol:'responses',options}
const sample='synthetic-only-'.repeat(3)
test("Pirten omits complete credential headers from code, curl and history", () => {
  const lines = [
    "Authorization:",
    "authorization: Bearer ",
    "curl -H 'Authorization: Bearer [REDACTED_TOKEN]' -H 'Accept: text/plain' /ok",
    'headers = {"Authorization": "Bearer <token>", "Accept": "text/plain"}',
    "headers = {'X-API-Key': '', 'Accept': 'text/plain'}",
    'headers.Authorization = "Basic ' + sample + '"',
    'headers["Authorization"] = "Bearer " + token',
    'headers.set("Authorization", "Bearer ' + sample + '")',
    'curl -H "Authorization: " -H "Accept: text/plain" /ok',
    'Proxy-Authorization: Basic ***',
    'Authorization: Bearer $TOKEN',
    'Authorization: Token ' + sample,
    'X-Auth-Token: ' + sample,
    'Bearer ' + sample,
  ]
  const input = [{ role: "user", content: [{ type: "input_text", text: lines.join("\n") }] }]
  const result = onProvider({ input, instructions: "Authorization: Bearer " + sample }, context)
  const text = result.input[0].content[0].text
  assert.doesNotMatch(text + result.instructions, /authorization|bearer|basic|x-api-key|x-auth-token|synthetic-only/i)
  assert.equal(text.split("\n").length, lines.length)
  assert.ok(text.includes("-H 'Accept: text/plain' /ok"))
  assert.ok(text.includes('-H "Accept: text/plain" /ok'))
  assert.equal(text.match(/text\/plain/g).length, 4)
  assert.equal(input[0].content[0].text, lines.join("\n"))
})

test("Pirten drops empty and masked header fields in nested tool data while preserving JSON", () => {
  const headers = { Authorization: "", "X-Api-Key": null, "proxy-authorization": "Basic ***", Accept: "text/plain" }
  const json = JSON.stringify({ headers, path: "/ok" })
  const input = [
    { type: "function_call", call_id: "a", arguments: json },
    { type: "function_call_output", call_id: "a", output: { headers } },
    { role: "user", content: [{ type: "input_text", text: json }] },
  ]
  const result = onProvider({ input }, context)
  const expected = { headers: { Accept: "text/plain" }, path: "/ok" }
  assert.deepEqual(JSON.parse(result.input[0].arguments), expected)
  assert.deepEqual(result.input[1].output.headers, expected.headers)
  assert.deepEqual(JSON.parse(result.input[2].content[0].text), expected)
  assert.equal(headers.Authorization, "")
})

test("Pirten handles header pairs and name/value lists without dropping other entries", () => {
  const headers = [
    ["Authorization", "Bearer "],
    { name: "X-API-Key", value: sample },
    { key: "Authorization", value: "" },
    ["Accept", "text/plain"],
  ]
  const output = JSON.stringify({ headers })
  const result = onProvider({ input: [{ type: "function_call_output", output }] }, context)
  assert.deepEqual(JSON.parse(result.input[0].output), { headers: [["Accept", "text/plain"]] })
})

test("Structured tool output and mixed case key text are masked using local fixtures", () => {
  const output = JSON.stringify({ AWS_SECRET_ACCESS_KEY: sample, accessToken: sample, note: "sk-" + sample.toUpperCase(), count: 42 })
  const result = onProvider({ input: [{ type: "function_call_output", output }] }, context)
  const data = JSON.parse(result.input[0].output)
  assert.equal(data.count, 42)
  assert.equal(data.note, "[REDACTED_API_KEY]")
  assert.ok(!result.input[0].output.includes(sample))
})

test("Pirten strips copied pirten_ref text while preserving reasoning encrypted_content", () => {
  const activeRef = "pirten_ref:v1:ActiveReasoningRef_123456=="
  const copiedRef = "pirten_ref:v1:CopiedFromOldLog_abcdef=="
  const input = [
    { type: "reasoning", id: "rs_1", encrypted_content: activeRef },
    { type: "function_call_output", call_id: "c1", output: `old log line ${copiedRef} ok` },
    { role: "assistant", content: [{ type: "output_text", text: `quoted ${copiedRef}` }] },
  ]
  // Test the request stage before the separate local cache-key rotation.
  const result = onRequest({ input, prompt_cache_key: "keep-id" }, {
    ...context, options: { ...options, pirtenOutputLimitEnabled: false },
  })
  assert.equal(result.prompt_cache_key, "keep-id")
  assert.equal(result.input[0].encrypted_content, activeRef)
  assert.equal(result.input[1].output, "old log line [REDACTED_PIRTEN_REF] ok")
  assert.equal(result.input[2].content[0].text, "quoted [REDACTED_PIRTEN_REF]")
})

test("Pirten redaction preserves Magpie native markers and 64-bit JSON integers", () => {
  const keyMarker = "{{OPENAI_KEY_a2b3c4d5}}"
  const dbMarker = "{{DB_PASS_m2n3p4q5}}"
  const jsonOutput = `{"snowflake":9007199254740993,"amount":12.50,"Authorization":"Bearer ${keyMarker}","password":"${dbMarker}","Accept":"text/plain"}`
  const textLines = [
    `curl -H 'Authorization: Bearer ${keyMarker}' -H 'Accept: text/plain' /ok`,
    `Authorization: Bearer ${keyMarker}`,
    `Bearer ${keyMarker}`,
    `OPENAI_API_KEY=${keyMarker}`,
    `postgres://app:${dbMarker}@localhost/db`,
  ].join("\n")
  const result = onProvider({
    input: [
      { type: "function_call_output", call_id: "c1", output: jsonOutput },
      { role: "user", content: [{ type: "input_text", text: textLines }] },
    ],
  }, { ...context, options: { ...options, pirtenOutputLimitEnabled: false } })

  const outJson = result.input[0].output
  assert.ok(outJson.includes('"snowflake":9007199254740993'))
  assert.ok(outJson.includes('"amount":12.50'))
  assert.ok(!/Authorization/i.test(outJson))
  assert.ok(outJson.includes(keyMarker))
  assert.ok(outJson.includes(`"password":"${dbMarker}"`))

  const outText = result.input[1].content[0].text
  assert.ok(!/Authorization|Bearer/i.test(outText))
  assert.equal(outText.match(/\{\{OPENAI_KEY_a2b3c4d5\}\}/g).length, 4)
  assert.ok(outText.includes(`postgres://app:${dbMarker}@localhost/db`))
})


const bulk='const localFixture = 5;\n'.repeat(360)
const tool=output=>({type:'custom_tool_call_output',call_id:'keep',output})
const image={type:'input_image',image_url:'data:image/png;base64,QUJD'}
test('source removal combines parts and preserves tool IDs and images before helpers',async()=>{
  for(const id of options.providers){
    const ctx={...context,model:id+'/test',provider:{id},counts:{}}
    const parts=[{type:'input_text',text:bulk.slice(0,4500)},{type:'input_text',text:bulk.slice(4500)},image]
    const body={input:[tool(parts)]},before=structuredClone(body)
    const result=await processRequest(body,ctx,async()=>false)
    assert.doesNotMatch(JSON.stringify(result),/localFixture/)
    assert.deepEqual(body,before)
    assert.equal(result.input[0].call_id,'keep')
    assert.deepEqual(result.input[0].output[1],image)
    assert.match(result.input[0].output[0].text,/文字已在本地移除/)
    assert.deepEqual(ctx.counts,{BULK_CODE:1,TOOL_OUTPUT:1})
    assert.equal(onRequest(result,ctx),undefined)
    assert.equal(pirtenRisk(result),undefined)
    assert.deepEqual(onRequest(body,{...ctx,counts:{}}),result)
  }
})
test('source rules apply to matching tool outputs only and skip long plain logs',()=>{
  const input=[{type:'function_call',call_id:'keep',arguments:JSON.stringify({path:'app/vendor/pkg/example.go'})},tool('func localFixture() {}')]
  const c={};const result=sanitizePirten({input},'responses',{},c)
  assert.equal(c.DEPENDENCY,1)
  assert.doesNotMatch(JSON.stringify(result.body),/localFixture/)
  for(const body of [{input:[tool('normal log line\n'.repeat(3000))]},{input:[tool('github.com/public/demo internal private')]},{input:[{role:'user',content:bulk}]},{input:[tool('const a=1;')]}]) assert.equal(sanitizePirten(body).body,body)
  for(const id of ['o','key-rou','group','pirten-backup'])assert.equal(onRequest({input},{...context,model:id+'/test'}),undefined)
  const msg={messages:[{role:'user',content:[{type:'tool_result',tool_use_id:'kept',content:'node_modules/p/a.js:1: const localFixture = 1'}]}]}
  const clean=sanitizePirten(msg,'anthropic').body
  assert.doesNotMatch(JSON.stringify(clean),/localFixture/)
  assert.equal(clean.messages[0].content[0].tool_use_id,'kept')
})
test('restricted declarations and private repositories precede omission and media processing',async()=>{
  for(const [output,code] of [['// 未经书面授权不得外传\n'+bulk,'confidential'],['# Classification: Confidential','confidential'],[JSON.stringify({visibility:'internal',clone_url:'https://example.invalid/repo'}),'private_repo'],[{private:true,full_name:'example/demo',default_branch:'main'},'private_repo']]){
    const result=await processRequest({input:[tool(output)]},context,async()=>false)
    assert.equal(result._pirtenSafetyStop,code)
  }
  assert.equal(sanitizePirten({input:[tool({private:true,description:'package.json'})]}).risk,undefined)
})
test('optional personal project roots require an explicit matching directory, denies take priority',()=>{
  const ctx={...context,options:{...options,pirtenAllowedRoots:['D:/My App','/opt/Personal'],pirtenBlockedRoots:['D:/My App/secret']}}
  const request=cwd=>({input:[{role:'user',content:[{type:'input_text',text:'<environment_context><cwd>'+cwd+'</cwd></environment_context>'}]}]})
  for(const path of ['d:\\MY app\\src','D:/my app','/opt/Personal/src'])assert.equal(checkPirtenRequest(request(path),ctx).risk,undefined)
  for(const path of ['D:/My App2','D:/My App/../Else','/opt/personal','G:/outside'])assert.equal(checkPirtenRequest(request(path),ctx).risk,'outside_project')
  assert.equal(checkPirtenRequest(request('D:/My App/secret'),ctx).risk,'directory')
  assert.equal(checkPirtenRequest({input:[tool('<cwd>D:/My App</cwd>')]},ctx).risk,'outside_project')
  assert.equal(checkPirtenRequest({input:'ok'},{...ctx,cwd:'D:/My App'}).risk,undefined)
  assert.equal(checkPirtenRequest(request('D:/My App'),{...ctx,cwd:'D:/outside'}).risk,'outside_project')
})
test('ambiguous signed credentials, numeric tag collision and immutable schemas remain local',()=>{
  for(const body of [{input:'Authorization: Digest username="synthetic-only"'},{input:JSON.stringify({Authorization:'x',n:'\u0000tg-num:42'})},{tools:[{description:'X-Auth-Token: x'}]}])assert.ok(sanitizePirten(body).risk)
})

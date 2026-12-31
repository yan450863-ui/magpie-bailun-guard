import { protectSources, toolOutput, directoryRisk } from './pirten-project.js'

// Shared by the Bun hook and Magpie's synchronous MoeJS middleware. No I/O.
export function isPirten(id) {
  return id === 'pirten' || id === '2pirten'
}

export function directPirten(body, ctx) {
  const model = ctx.model || body?.model
  if (typeof model !== 'string' || !model.includes('/')) return
  const id = model.slice(0, model.indexOf('/')).trim().toLowerCase()
  // A resolved provider takes precedence over a stale client model prefix.
  if (isPirten(id) && (!ctx.provider?.id || ctx.provider.id === id)) return id
}

// Recognise credential formats, not arbitrary long text, hashes or request IDs.
const tokenFormat = /\b(?:sk-(?:(?:proj|svcacct|ant)-)?[A-Za-z0-9_-]{18,}|(?:gh[pousr]_|github_pat_|glpat-|npm_|xox[baprs]-|hf_|rk_live_|sk_live_)[A-Za-z0-9_-]{18,}|AIza[\w-]{32,}|(?:AKIA|ASIA)[A-Z0-9]{16}\b|eyJ[\w-]{9,}\.eyJ[\w-]{6,}\.[\w-]{8,})/g
const privateKey = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----\s*(?:[A-Za-z0-9-]+:[^\r\n]{1,120}\s+){0,3}[a-zA-Z0-9+/=]{32,}/
// Header syntax, native markers, copied references and number tags adapted from
// q80480305/magpie-turn-guard v1.4.0 (3dd02ef, MIT). No routing changes.
const AUTH_HEADER = "(?:(?:proxy-)?authorization|(?:x-)?api-key|x-auth-token)"
const AUTH_FIELD = new RegExp("^" + AUTH_HEADER + "$", "i")
const QUOTED_HEADER = `["']${AUTH_HEADER}["']`
const AUTH_HEADER_LITERAL = new RegExp(
  String.raw`"${AUTH_HEADER}[ \t]*:(?:\\.|[^"\\\r\n])*"|'${AUTH_HEADER}[ \t]*:(?:\\.|[^'\\\r\n])*'`,
  "gi"
)
// Cover header lines, object literals, indexed assignments and set(name, value).
const AUTH_ASSIGNMENT = new RegExp(
  String.raw`(?:(?:\[${QUOTED_HEADER}\]|\b${AUTH_HEADER})[ \t]*[:=：]|${QUOTED_HEADER}[ \t]*[:,=：])[ \t]*` +
  String.raw`(?:(?:Bearer|Basic|Token)[ \t]+)?(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|\x60[^\x60\r\n]*\x60|[^\s,;"'\x60]*)`,
  "gi"
)
const MAGPIE_NATIVE_MARKER = /\{\{[A-Z][A-Z0-9_]*_[a-z2-7]{8}\}\}/g
const MAGPIE_NATIVE_MARKER_ONLY = /^\{\{[A-Z][A-Z0-9_]*_[a-z2-7]{8}\}\}$/
const PIRTEN_COPIED_REF = /pirten_ref:v[0-9]+:[A-Za-z0-9_-]+={0,2}/g
const JSON_NUMBER_TAG = "\u0000tg-num:"
const JSON_TOKEN_RE = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g
const JSON_TAGGED_NUMBER_RE = /"\\u0000tg-num:([-+.\deE]+)"/g

function extractNativeMarkers(text) {
  if (typeof text !== "string" || !text.includes("{{")) return ""
  const matches = text.match(MAGPIE_NATIVE_MARKER)
  return matches && matches.length > 0 ? matches.join(" ") : ""
}

const authorization = /\b(Bearer|Basic)[ \t]+(\{\{[A-Z][A-Z0-9_]*_[a-z2-7]{8}\}\}|[A-Za-z0-9+/._~=-]{6,})/gi
const authHint = /authorization|api-key|x-auth-token/i
const headerList = /^(?:headers|requestHeaders|request_headers)$/i
const copiedRef = /pirten_ref:v[0-9]+:[A-Za-z0-9_-]+/
// Some logs embed JSON in prose with multiple levels of quote escaping.
const escapedHeader = new RegExp('(?:\\\\+["\'])'+AUTH_HEADER+String.raw`\\+["'][ \t]*[:,=：][ \t]*\\+["'][^"'\\\r\n]*\\+["']`,'gi')
function headerRisk(s) {
  if (!authHint.test(s)) return false
  for (const re of [escapedHeader,AUTH_HEADER_LITERAL,AUTH_ASSIGNMENT]) {
    re.lastIndex=0
    if (re.test(s)) return true
  }
  return false
}
function headerName(entry) {
  const key=Array.isArray(entry) ? entry[0] : entry?.name ?? entry?.key
  return typeof key==='string' && AUTH_FIELD.test(key.trim())
}
function preserve(value,kind,tracker) {
  const replacement=mask(kind,tracker)
  return extractNativeMarkers(typeof value==='string'?value:JSON.stringify(value)) || replacement
}
function cleanHeaders(text,tracker) {
  if (!authHint.test(text)) return text
  // Multiple parameters make the end of a signed header ambiguous.
  if (/\b(?:proxy-)?authorization[ \t]*[:=：][ \t]*(?:digest|negotiate|aws4-hmac-sha256)\s/i.test(text)) throw Error('authorization')
  return text.replace(escapedHeader,m=>preserve(m,'HEADER',tracker))
    .replace(AUTH_HEADER_LITERAL,m=>m[0]+preserve(m,'HEADER',tracker)+m[0])
    .replace(AUTH_ASSIGNMENT,(m,i,s)=>{
      // Never leave the contents of an unterminated quoted value behind.
      if (/[:=：,][ \t]*$/.test(m) && /["'\x60]/.test(s[i+m.length] || '')) throw Error('authorization')
      return preserve(m,'HEADER',tracker)
    })
}
function cleanList(items,tracker) {
  if (!items.some(headerName)) return items
  const out=[]
  for (const entry of items) {
    if (!headerName(entry)) { out.push(entry); continue }
    const v=preserve(entry,'HEADER',tracker)
    if (v==='[REDACTED_HEADER]') continue
    if (Array.isArray(entry)) out.push(['[REDACTED_HEADER]',v])
    else out.push({[entry.name!==undefined?'name':'key']:'[REDACTED_HEADER]',value:v})
  }
  return out
}
// Only explicit remote commands and Git remote listings. Leave email and public links alone.
const remoteTarget = /(^[ \t]*(?:[\w.-]+[ \t]+(?=(?:https?:\/\/|ssh:\/\/|git@)\S+[ \t]+\((?:fetch|push)\))|git[ \t]+remote[ \t]+(?:add|set-url)[ \t]+[\w.-]+[ \t]+)|\bssh(?:\.exe)?[ \t]+(?:-(?:[ipFlJLoRWD][ \t]+\S+|[\w-]+)[ \t]+){0,12})([\w.-]+@[\w.-]+(?::[^\s"'<>;|]+)?|(?:https?|ssh):\/\/[^\s"'<>|]+)/gim
const urlLogin = /\bhttps?:\/\/[^\s/@"'<>]+@[^\s"'<>]+/gi
function remoteRisk(text) {
  if (!/(?:ssh|git|https?:\/\/)/i.test(text)) return false
  remoteTarget.lastIndex=urlLogin.lastIndex=0
  return remoteTarget.test(text) || urlLogin.test(text)
}
const connection = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/@:]{0,128}:([^\s/@]{4,256})@[^\s/]+/gi
const assignment = /(?:^|[^a-z0-9])((?:api[-_ ]?key|(?:access|refresh|auth|id|api|session|private|personal[-_]?access)[-_ ]?token|token|client[-_ ]?secret|secret[-_]?(?:access[-_]?)?key|password|passwd|pwd|密码|访问令牌|密钥))['"]?\s*[:=：]\s*(['"]?)([^\s'"\x60,;}{<>\[\]]{6,512})/gi
const field = /(?:^|[-_])(?:api[-_]?key|(?:access|refresh|auth|id|api|session|private|personal[-_]?access)[-_]?token|token|client[-_]?secret|secret[-_]?(?:access[-_]?)?key|password|passwd|pwd|密码|访问令牌|密钥)$/i

function placeholder(s) {
  return !s || MAGPIE_NATIVE_MARKER_ONLY.test(s.trim()) || /^(?:\$\{?[A-Za-z_]|%[a-z_]+%|[<\[]|(?:process\.env|import\.meta\.env|os\.environ|env|secrets|config|settings|this|ctx)\.|(?:sk-(?:proj-)?|ghp_)?(?:(?:your|example|sample|fake|dummy|placeholder|redacted|masked|replace|changeme|无效|示例|已脱敏)(?:[-_]|$)|[x*._•-]{4,}$)|(?:string|boolean|integer|undefined|null|authentication|authorization|credentials|configuration|implementation|access_token|api_key)$)/i.test(s) || /\*{3}|•{3}|\.{3}/.test(s)
}

function literal(value, quoted) {
  if (value.length < 6 || placeholder(value)) return false
  if (!quoted && (/^[a-z_$][\w$.]*\(/i.test(value) || /^[a-z_$][a-z_$.]*$/i.test(value) && value.length < 20)) return false
  if (/^[a-zA-Z]{20,}$/.test(value)) return true
  return quoted || /[0-9+_~!@#%=-]/.test(value)
}

// Check complete JSON records structurally, including JSON in tool strings.
function parseRecord(s) {
  if (!/^\s*[\[{]/.test(s) || !/(?:\bssh\b|git@|authorization|api[-_ ]?key|bearer|basic|secret|token|password|passwd|pwd|private[ _-]key|密钥|令牌|密码|pirten_ref:|:\/\/|\\u[\da-f]{4}|sk-|gh[pousr]_|github_pat_|glpat-|npm_|xox[baprs]-|hf_|rk_live_|sk_live_|AIza|AKIA|ASIA|eyJ)/i.test(s)) return
  try {return JSON.parse(s)} catch {}
}
function textRisk(raw,depth=0) {
  if (depth>32) return 'unavailable'
  const parsed=parseRecord(raw)
  if (parsed) return pirtenRisk(parsed,depth+1)
  if (copiedRef.test(raw)) return 'copied_ref'
  if (raw.length < 7) return
  // Nested tool calls often carry quoted JSON, escaped newlines and .env text.
  const text = raw.includes('\\') ? raw.replace(/\\(["'nr])/g, (_, ch) => ch === 'n' || ch === 'r' ? '\n' : ch) : raw
  if (privateKey.test(text)) return 'private_key'
  if (headerRisk(raw) || (raw!==text && headerRisk(text))) return 'authorization'
  let m
  tokenFormat.lastIndex = 0
  while ((m = tokenFormat.exec(text))) if (!placeholder(m[0])) return 'token'
  authorization.lastIndex = 0
  while ((m = authorization.exec(text))) if (MAGPIE_NATIVE_MARKER_ONLY.test(m[2]) || !placeholder(m[2])) return 'authorization'
  connection.lastIndex = 0
  while ((m = connection.exec(text))) if (!placeholder(m[1])) return 'connection'
  if (remoteRisk(raw)) return 'connection'
  quotedField.lastIndex = 0
  while ((m = quotedField.exec(text))) if (literal(m[3],true)) return 'field'
  assignment.lastIndex = 0
  while ((m = assignment.exec(text))) if (literal(m[3], !!m[2])) return 'field'
}

function binaryPart(item,key,value) {
  if (/^data:(?:image|audio|video|application)\/[\w.+-]+;base64,[A-Za-z0-9+/=\r\n]+$/.test(value)) return true
  if ((key === 'data' || key === 'file_data') && (item.type === 'base64' || item.format || key === 'file_data') && /^[a-zA-Z0-9+/=\r\n]+$/.test(value)) return true
  return false
}

// Never return a matched string, path, offset or caller-controlled field name.
export function pirtenRisk(body,depth=0) {
  try {
    const stack = [body]
    while (stack.length) {
      const item = stack.pop()
      if (typeof item === 'string') {
        const risk = textRisk(item,depth)
        if (risk) return risk
      } else if (item && typeof item === 'object') {
        for (const key of Object.keys(item)) {
          if (AUTH_FIELD.test(key.trim())) return 'authorization'
          if (key.length >= 7 && textRisk(key,depth)) return 'field'
          const value = item[key]
          if (headerList.test(key) && Array.isArray(value) && value.some(headerName)) return 'authorization'
          if (typeof value === 'string') {
            if (key === 'encrypted_content') continue
            if (binaryPart(item,key,value)) continue
            if (field.test(key) && literal(value, true)) return 'field'
            const risk = textRisk(value,depth)
            if (risk) return risk
          } else if (value && typeof value === 'object') stack.push(value)
        }
      }
    }
  } catch { return 'unavailable' }
}

// Only modify a copy. If an unsafe value cannot be delimited reliably, keep
// the existing denial path instead of passing a partial credential along.
// Only visible paths and explicit declarations. Never inspect the filesystem.
const restriction = /(?:^|[\r\n])[ \t/*#;!>\-]*(?:(?:保密等级|密级|声明|classification)\s*[:：]\s*)?(?:公司机密|内部机密|商业机密|仅限(?:本公司|公司|企业|组织)内部使用|(?:本文件|本项目|本代码|本资料)?(?:严禁|禁止|不得)(?:对外披露|对外传播|外传|外发|上传至?外部平台)|(?:company|corporate|strictly)[ \t]+confidential|(?:for[ \t]+)?internal[ \t]+use[ \t]+only|confidential[ \t]+and[ \t]+proprietary|(?:proprietary[ \t]+and[ \t]+)?confidential\s*[-–—:,][ \t]*do[ \t]+not[ \t]+distribute)(?=$|[\s。！,，、：:;；.*/!\-])/i
const restrictedLine=/(?:^|[\r\n])[ \t/*#;!>\-]*(?:\d+[:|][ \t]*)?(?:(?:密级|保密等级|classification|sensitivity|版权声明)[ \t]*[:：][ \t]*)?(?:企业内部(?:项目|资料|文件)|仅供(?:公司|企业|组织)?内部(?:使用|查阅)|内部资料[，,、 \t]*(?:严禁|禁止|不得)外(?:传|发)|未经(?:书面)?(?:许可|授权|同意)[，,、 \t]*(?:不得|禁止)(?:转载|复制|传播|外传|对外披露|对外发布)|(?:版权|授权)限制[，,、 \t]*(?:严禁|禁止|不得)(?:外传|外发|传播)|confidential[ \t]*(?:$|[/*#]|[—–-][ \t]*(?:internal|restricted))|do not distribute externally|not for external (?:distribution|use)|(?:proprietary|confidential)[ \t]+(?:source code|information)|internal only)(?=$|[\s。！,，、：:;；.*/!\-])/im
function restrictedRepo(item) {
  return (item.private===true || /^(?:internal|private)$/i.test(item.visibility || '')) &&
    (typeof item.clone_url==='string' || typeof item.ssh_url==='string' || typeof item.web_url==='string' && !!item.path_with_namespace ||
      typeof item.full_name==='string' && (typeof item.html_url==='string' || typeof item.default_branch==='string'))
}
const thirdPartyNote='[Pirten 源码提醒] 读取第三方代码前先确认授权和允许外发的范围。仅处理独立个人项目，无法确认时请停止读取并询问用户。'
function pathText(s) {
  return s.replace(/[\\/]+/g,'/').replace(/\/\.\//g,'/').toLowerCase()
}
export function projectRisk(body,options) {
  try {
    const roots=(options?.pirtenBlockedRoots || []).map(p=>pathText(p.trim()).replace(/\/+$/,'')).filter(Boolean)
    const stack=[[body,0]]
    while(stack.length) {
      const [item,depth]=stack.pop()
      if(depth>48) return 'unavailable'
      if(typeof item==='string') {
        const text=item.includes('\\')?item.replace(/\\+[rn]/g,'\n').replace(/\\+"/g,'"'):item
        if(restriction.test(text) || restrictedLine.test(text)) return 'confidential'
        if(/^\s*[\[{]/.test(item) && (roots.length || /(?:private|visibility|内部|机密|授权|许可|同意|禁止|严禁|不得|保密|confidential|proprietary|internal|distribut|external|\\u[\da-f]{4})/i.test(item))) {
          let record
          try { record=JSON.parse(item) } catch {}
          if(record) stack.push([record,depth+1])
        }
        if(!roots.length) continue
        const normalized=pathText(item)
        for(const root of roots) {
          let pos=normalized.indexOf(root)
          while(pos>=0) {
            const tail=normalized[pos+root.length]
            if(!tail || /[\/\s"'\x60:;,，。)\]<>}]/.test(tail)) return 'directory'
            pos=normalized.indexOf(root,pos+1)
          }
        }
      } else if(item && typeof item==='object') {
        if(restrictedRepo(item)) return 'private_repo'
        for(const k of Object.keys(item)) {
          const val=item[k]
          if(k==='encrypted_content' || typeof val==='string' && binaryPart(item,k,val)) continue
          stack.push([val,depth+1])
          if(!Array.isArray(item)) stack.push([k,depth+1])
        }
      }
    }
  } catch { return 'unavailable' }
}
export function sourceReminder(body,protocol) {
  const records=body.input || body.messages
  if(!Array.isArray(records)) return body
  const code=records.some(m=>m && (m.type==='function_call_output' || m.role==='tool') &&
    /(?:github\.com\/[^\s/]+\/|[\\/](?:third[_-]party|vendor|node_modules)[\\/])/i.test(JSON.stringify(m.output ?? m.content ?? '')))
  return code ? withReminder(body,protocol,thirdPartyNote) : body
}
function mask(kind,tracker) {
  if(tracker) {
    const {counts,source}=tracker
    counts[kind]=(counts[kind] || 0)+1
    counts[source]=(counts[source] || 0)+1
  }
  return '[REDACTED_'+kind+']'
}
function fieldKind(name) {
  if(/passwd|pwd|密码|password/i.test(name)) return 'PASSWORD'
  return /token|令牌/i.test(name)?'TOKEN':'API_KEY'
}
const NOTE = '部分凭据已在本地脱敏。请使用本地环境变量或配置引用，不要输出凭据或要求粘贴原值。'
const pemBlock = /-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY)-----[\s\S]*?-----END \1-----/g
const quotedField = /((?:^|[^a-z0-9])(?:api[-_ ]?key|(?:access|refresh|auth|id|api|session|private|personal[-_]?access)[-_ ]?token|token|client[-_ ]?secret|secret[-_]?(?:access[-_]?)?key|password|passwd|pwd|密码|访问令牌|密钥)['"]?\s*[:=：]\s*)(["'])((?:\\.|(?!\2)[^\\\r\n])*)\2/gi
const immutable = ['model','tools','tool_choice','function_call','functions','toolConfig','stream']
const identity = ['id','call_id','tool_call_id','previous_response_id','prompt_cache_key','session_id','thread_id','type','role','name','file_id']

// Tag numbers before serialization. Reject a collision with an existing
// string instead of turning a user-controlled string into a number.
function encodeNumbers(raw) {
  return raw.replace(JSON_TOKEN_RE,token=>{
    if (token[0]!=='"') return JSON.stringify(JSON_NUMBER_TAG+token)
    if (token.includes('\\u0000') && JSON.parse(token).startsWith(JSON_NUMBER_TAG)) throw Error('unavailable')
    return token
  })
}
function redactText(raw,depth,tracker) {
  if (depth>32) throw Error('unavailable')
  // Parse complete JSON arguments before touching escapes, and preserve every
  // non-sensitive field. Partial or ambiguous escaped records fail closed.
  if (parseRecord(raw)) {
    const parsed=JSON.parse(encodeNumbers(raw))
    const clean=redactTree(parsed,depth+1,tracker)
    if (clean===parsed || pirtenRisk(clean)) throw Error('unavailable')
    return JSON.stringify(clean).replace(JSON_TAGGED_NUMBER_RE,'$1')
  }
  let text=raw.replace(pemBlock,m=>preserve(m,'PRIVATE_KEY',tracker))
  if (privateKey.test(text.replace(/\\[rn]/g,'\n'))) throw Error('private_key')
  // A shell command can repeat a header value in assertions or build it by concatenation.
  if (headerRisk(text)) {
    if (tracker.source==='TOOL_INPUT') return preserve(text,'HEADER',tracker)
    // Plain text may contain unrelated log lines and examples. Limit masking
    // to the line with a concatenated value or a repeated assertion.
    text=text.replace(/[^\r\n]+/g,line=>
      /\b(?:assert\w*|expect)\b|["'][ \t]*\+[ \t]*["']/i.test(line) && headerRisk(line)
        ? preserve(line,'HEADER',tracker) : line)
  }
  if (remoteRisk(text)) {
    text=text.replace(remoteTarget,(_,prefix,target)=>prefix+preserve(target,'REMOTE',tracker))
      .replace(urlLogin,m=>preserve(m,'REMOTE',tracker))
  }
  text=cleanHeaders(text,tracker).replace(PIRTEN_COPIED_REF,()=>mask('PIRTEN_REF',tracker))
  text=text.replace(connection,(whole,password)=>{
    if (placeholder(password)) return whole
    const start=whole.indexOf(':',whole.indexOf('://')+3)+1
    return whole.slice(0,start)+preserve(password,'PASSWORD',tracker)+whole.slice(start+password.length)
  })
  text=text.replace(quotedField,(whole,prefix,quote,value)=>literal(value,true)?prefix+quote+preserve(value,fieldKind(prefix),tracker)+quote:whole)
  text=text.replace(assignment,(whole,key,quote,value,index,source)=>{
    if(!literal(value,!!quote)) return whole
    const next=source[index+whole.length]
    if(quote || value.includes('\\') || (next && !/[\s'"\x60,;}\]]/.test(next))) throw Error('field')
    return whole.slice(0,-value.length)+mask(fieldKind(key),tracker)
  })
  text=text.replace(authorization,(whole,scheme,value)=>MAGPIE_NATIVE_MARKER_ONLY.test(value) || !placeholder(value) ? preserve(value,'TOKEN',tracker) : whole)
  text=text.replace(tokenFormat,value=>placeholder(value)?value:mask(/^(sk-|AIza|AKIA|ASIA|rk_live_|sk_live_)/.test(value)?'API_KEY':'TOKEN',tracker))
  if (text===raw || textRisk(text)) throw Error('unavailable')
  return text
}

function sourceOf(node,key,source) {
  if (source!=='MESSAGE') return source
  if (toolOutput(node)) return 'TOOL_OUTPUT'
  if (key==='arguments' || key==='tool_calls' || node.type==='custom_tool_call' || node.type==='tool_use') return 'TOOL_INPUT'
  if (key==='metadata' || key==='client_metadata') return 'META'
  return source
}

function redactTree(node,depth=0,tracker) {
  if (depth>32) throw Error('unavailable')
  if (typeof node==='string') return textRisk(node)?redactText(node,depth,tracker):node
  if (!node || typeof node!=='object') return node
  let result=node
  for (const key of Object.keys(node)) {
    const value=node[key]
    if (key==='encrypted_content' || typeof value==='string' && binaryPart(node,key,value)) continue
    if (textRisk(key) || key==='__proto__') throw Error('unavailable')
    const source=tracker && sourceOf(node,key,tracker.source)
    const next=tracker && source!==tracker.source ? {counts:tracker.counts,source,metrics:tracker.metrics} : tracker
    const header=AUTH_FIELD.test(key.trim())
    const item=headerList.test(key) && Array.isArray(value)?cleanList(value,next):value
    const clean=header?preserve(value,'HEADER',next):
      typeof item==='string' && field.test(key) && literal(item,true) ? preserve(item,fieldKind(key),next) : redactTree(item,depth+1,next)
    if (!header && clean===value) continue
    if (node.type==='compaction' || (!depth && key==='client_metadata' && Array.isArray(node.input) && node.input.some(i=>i?.type==='compaction')) ||
      (!depth && immutable.includes(key)) || identity.includes(key) ||
      (key==='config' && !depth && (value.tools!==clean.tools || value.toolConfig!==clean.toolConfig))) throw Error('unavailable')
    if (result===node) result=Array.isArray(node)?node.slice():{...node}
    if (header) {
      delete result[key]
      if (clean!=='[REDACTED_HEADER]') {
        let label='[REDACTED_HEADER]', n=1
        while (Object.prototype.hasOwnProperty.call(result,label)) label='[REDACTED_HEADER_'+(++n)+']'
        result[label]=clean
      }
    } else result[key]=clean
  }
  return result
}

export function withReminder(body,protocol,note=NOTE) {
  if (typeof body.instructions==='string' && body.instructions.includes(note)) return body
  if (body.input!==undefined && (body.instructions==null || typeof body.instructions==='string')) {
    return {...body,instructions:body.instructions?body.instructions+'\n'+note:note}
  }
  if (Array.isArray(body.messages)) {
    if (protocol==='anthropic') {
      if (Array.isArray(body.system)) return body.system.some(p=>p.text===note)?body:{...body,system:[...body.system,{type:'text',text:note}]}
      if (typeof body.system==='string' && body.system.includes(note)) return body
      return {...body,system:body.system?body.system+'\n'+note:note}
    }
    if (body.messages.some(m=>m && m.role==='system' && m.content===note)) return body
    return {...body,messages:[{role:'system',content:note},...body.messages]}
  }
  return body
}

// Generated summaries and media descriptions have no separate directory.
export function checkPirtenRequest(body,ctx) {
  if(ctx.provider?.id && !isPirten(ctx.provider.id)) return {body}
  const risk=directoryRisk(body,ctx)
  return risk ? {risk} : sanitizePirten(body,ctx.protocol,ctx.options,ctx.counts)
}

export function sanitizePirten(body,protocol,options,counts,source='MESSAGE') {
  return sanitize(body,protocol,options,counts,source,true)
}

// O and KEY ROU keep the existing project and credential checks only.
export function sanitizeArchive(body,source='MESSAGE') {
  return sanitize(body,undefined,undefined,undefined,source,false)
}

function sanitize(body,protocol,options,counts,source,checkSources) {
  const project=projectRisk(body,options)
  if(project) return {risk:project}
  const tracker={counts:counts || {},source,metrics:counts?.metrics}
  let risk='unavailable'
  try {
    // Enforce explicit restrictions before any content is omitted.
    if(checkSources) body=protectSources(body,tracker,binaryPart,mask)
    risk=pirtenRisk(body)
    if(!risk) return {body}
    if(risk==='unavailable') return {risk}
    const clean=redactTree(body,0,tracker)
    const result=typeof clean==='string'?clean:withReminder(clean,protocol)
    if (clean===body || pirtenRisk(result)) return {risk}
    return {body:result}
  } catch { return {risk:risk || 'unavailable'} }
}

const categories = {
  private_key: '私钥', token: '密钥或令牌', authorization: '认证信息',
  copied_ref: '历史引用', connection: '含密码的连接地址', field: '凭据字段',
}
export function refusal(code) {
  const prefix = 'Pirten 安全检查已在本地拦截，本次请求未发往 Pirten。'
  if (code === 'project_stopped') return prefix + '站方因企业内部项目或版权限制已中止此会话。请确认授权并清理资料，仅在独立个人项目中新开对话。'
  if (code === 'outside_project') return prefix + '当前工作目录缺失或不在允许的个人项目目录内。请核实客户端声明的目录和外发权限。'
  if (code === 'private_repo') return prefix + '发现明确标为私有或内部的仓库信息。请勿发送受限仓库资料。'
  if (code === 'directory') return prefix + '请求包含禁止外发目录。请检查项目范围和历史工具输出。'
  if (code === 'confidential') return prefix + '检测到明确的保密或禁止外发声明。请确认资料权限，勿发送受限制的内容。'
  if (code === 'stopped') return prefix + '站方因疑似密钥、登录凭据或敏感内容中止了此会话。已停止重试。请检查历史消息和工具输出，清理后按站方要求新开对话。'
  if (code === 'unavailable') return prefix + '检查未完成，请检查本地插件和用量记录后重试。'
  const category = typeof code === 'string' && Object.prototype.hasOwnProperty.call(categories,code) ? categories[code] : '敏感信息'
  return prefix + '无法安全移除疑似' + category + '。请从消息、历史、工具输出或附件中移除凭据后重试，切勿粘贴原值。'
}

// The asynchronous hook must preserve Magpie's immutable routing/tool fields.
// The synchronous request middleware consumes the marker before routing.
export function blockedRequest(body, code) {
  const result = { _pirtenSafetyStop: code, ...noticeOnly(body) }
  if (body.model !== undefined) result.model = body.model
  for (const key of ['tools','tool_choice','function_call','functions','toolConfig']) {
    if (body[key] !== undefined) result[key] = body[key]
  }
  if (body.config?.tools !== undefined || body.config?.toolConfig !== undefined) {
    result.config = { tools: body.config.tools, toolConfig: body.config.toolConfig }
  }
  return result
}

// onProvider cannot reject. A late-bound Pirten candidate sees no original
// messages, media, function schemas or metadata. Other candidates keep theirs.
export function noticeOnly(body) {
  const text = '请仅回复「Pirten 安全检查已拦截原始内容，请检查资料权限及凭据。」'
  const result = {}
  if (typeof body.model === 'string' && !pirtenRisk(body.model)) result.model = body.model
  if (typeof body.stream === 'boolean') result.stream = body.stream
  if (body.messages !== undefined) result.messages = [{role:'user',content:text}]
  else if (body.contents !== undefined) result.contents = [{role:'user',parts:[{text}]}]
  else result.input = text
  return result
}

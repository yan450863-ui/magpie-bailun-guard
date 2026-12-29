// Pure checks shared by the Bun hook and the synchronous gateway.
const outputTypes=/^(?:function|custom_tool|computer|local_shell|shell|mcp|apply_patch)_call_output$/
export function toolOutput(item) {
  return item?.role==='tool' || item?.role==='function' || item?.type==='tool_result' || outputTypes.test(item?.type || '')
}
function normalized(value) {
  if(typeof value!=='string') return ''
  const path=value.trim().replace(/^["']|["']$/g,'').replace(/\\/g,'/').replace(/^\/\/\?\//,'')
  if(!/^(?:[a-z]:\/|\/)/i.test(path) || /[\x00-\x1f]/.test(path)) return ''
  const network=path.startsWith('//'),windows=network || path[1]===':'
  const prefix=network?'//':windows?path.slice(0,3).toLowerCase():'/'
  const parts=[]
  for(let p of path.slice(prefix.length).split('/')) {
    if(!p || p==='.') continue
    if(p==='..') { if(parts.length<=(network?2:0)) return ''; parts.pop();continue }
    if(windows) {
      if(/[:*?"<>|]|[. ]$/.test(p)) return ''
      p=p.toLowerCase()
    }
    parts.push(p)
  }
  return prefix+parts.join('/')
}
function inRoot(path,root) {
  return !!path && !!root && (root===path || path.startsWith(root.endsWith('/')?root:root+'/'))
}
// The async hook exposes cwd. For synchronous checks, read only declared
// client environment blocks or system fields, never a folder from a tool log.
function declaredDirs(body) {
  const dirs=[]
  function collect(s,system) {
    if(typeof s!=='string') return
    if(system) {
      const re=/^[ \t]*(?:CWD|Primary working directory|Current working directory|Working directory):[ \t]*([^\r\n]+)/gmi
      let m
      while((m=re.exec(s))) dirs.push(m[1])
    } else if(!/^\s*<environment_context>[\s\S]*<\/environment_context>\s*$/.test(s)) return
    const tag=/<cwd>\s*([^<>\r\n]+?)\s*<\/cwd>/gi
    let m
    while((m=tag.exec(s))) dirs.push(m[1])
  }
  function parts(v,system) {
    if(Array.isArray(v)) { for(const p of v) if(p && (p.type==='text'||p.type==='input_text')) collect(p.text,system) }
    else collect(v,system)
  }
  parts(body.instructions,true)
  parts(body.system,true)
  for(const messages of [body.input,body.messages]) if(Array.isArray(messages)) {
    for(const event of messages) if(event && ['user','system','developer'].includes(event.role) && !toolOutput(event)) parts(event.content,event.role!=='user')
  }
  return dirs
}
export function directoryRisk(body,ctx) {
  const allowed=ctx?.options?.pirtenAllowedRoots,blocked=ctx?.options?.pirtenBlockedRoots
  if(!allowed?.length && !blocked?.length) return
  try {
    const dirs=declaredDirs(body)
    if(ctx.cwd) dirs.push(ctx.cwd)
    const paths=dirs.map(normalized)
    const forbidden=(blocked || []).map(normalized)
    if(paths.some(p=>forbidden.some(r=>inRoot(p,r)))) return 'directory'
    if(!allowed?.length) return
    const roots=allowed.map(normalized).filter(r=>r && !r.endsWith('/') && (!r.startsWith('//') || r.slice(2).includes('/')))
    if(!paths.length || paths.some(p=>!roots.some(r=>inRoot(p,r)))) return 'outside_project'
  } catch { return 'unavailable' }
}

// Evaluate one tool result at a time, combining its text parts. Neither a
// public link nor a long build log by itself is evidence of private code.
const sourceFile=/\.(?:[cm]?[jt]sx?|vue|svelte|go|rs|kts?|java|scala|cs|cpp|cc|cxx|c|h|hpp|swift|mm?|dart|php|py[iw]?|rb|sh|ps1|lua|sql|gradle)\b/i
const sourceLine=/(?:^|[\s;{}:>])(?:(?:export|import|package|class|interface|const|let|var|return|func|function|fun|type|def|val|public|protected|private|static|struct|enum|fn|async|impl|from|namespace|using|require|#include)\s+[\w$"'({<.*]|(?:if|for|switch|while|catch)\s*\(|[\w$.]+\([^()\n]{0,200}\)\s*[;{]?\s*$)/
const dependency=/(?:^|[\s"'=:(\\/])(?:vendor|node_modules|third[_-]?party|external_deps|\.gradle[\\/]+caches|\.cargo[\\/]+registry|pkg[\\/]+mod)[\\/]+/i
const repoFile=/(?:github\.com|gitlab\.com)\/[^\s/]+\/[^\s/]+\/(?:blob|raw)\/|raw\.githubusercontent\.com\//i
function sourceReason(value,fromDependency,skipBinary) {
  let chars=0,lines=0,files=0,code=0,third=fromDependency
  const stack=[value]
  while(stack.length) {
    const node=stack.pop()
    if(typeof node==='string') {
      chars+=node.length
      if(!third) third=dependency.test(node) || repoFile.test(node)
      const text=node.includes('\\n')?node.replace(/\\+n/g,'\n'):node
      let start=0
      while(start<text.length) {
        const end=text.indexOf('\n',start)
        const line=text.slice(start,end<0?text.length:end)
        lines++
        if(files<24 && sourceFile.test(line)) files++
        if(code<24 && sourceLine.test(line)) code++
        if(third && (code>=2 || (files && code) || files>=4)) return 'DEPENDENCY'
        if((chars>=8192 && (code>=8 || files>=20)) || (lines>=120 && (code>=20 || files>=20))) return 'BULK_CODE'
        if(end<0) break
        start=end+1
      }
    } else if(node && typeof node==='object') {
      for(const key of Object.keys(node)) {
        const v=node[key]
        if(key==='encrypted_content' || (typeof v==='string' && skipBinary(node,key,v))) continue
        stack.push(v)
      }
    }
  }
  if(fromDependency && chars && (code || files)) return 'DEPENDENCY'
}
const omitted='[工具结果的文字已在本地移除，未发送源码。请勿推测内容或自动重读，请仅使用已获外发授权的个人项目资料。]'
function omitText(v) {
  if(!Array.isArray(v)) return omitted
  const out=[]
  let replaced=false
  for(const p of v) {
    if(p && /^(?:input_image|output_image|image_url|image|input_audio|audio)$/.test(p.type)) {out.push(p);continue}
    if(replaced) continue
    replaced=true
    out.push(typeof p==='string'?omitted:{type:p?.type==='text'?'text':'input_text',text:omitted})
  }
  return out
}
export function protectSources(body,tracker,skipBinary,mark) {
  if(!body || typeof body!=='object') return body
  let next=body
  const deps=new Set()
  function visit(item,depth) {
    if(depth>32) throw Error('unavailable')
    if(!item || typeof item!=='object' || item.type==='compaction' || item.type==='reasoning') return item
    if(Array.isArray(item)) {
      let arr=item
      for(let i=0;i<item.length;i++) {
        const clean=visit(item[i],depth+1)
        if(clean!==item[i]) {if(arr===item) arr=item.slice();arr[i]=clean}
      }
      return arr
    }
    if(item.type==='function_call' || item.type==='custom_tool_call' || item.type==='tool_use' || item.function?.arguments) {
      const id=item.call_id || item.id
      const cmd=item.arguments ?? item.input ?? item.function?.arguments
      const value=typeof cmd==='string'?cmd:JSON.stringify(cmd || '')
      if(id && (dependency.test(value) || repoFile.test(value))) deps.add(id)
    }
    let out=item
    if(toolOutput(item)) {
      const third=deps.has(item.call_id || item.tool_call_id || item.tool_use_id)
      for(const key of ['content','output','result']) {
        if(item[key]==null) continue
        const reason=sourceReason(item[key],third,skipBinary)
        if(!reason) continue
        if(out===item) out={...item}
        out[key]=omitText(item[key])
        mark(reason,tracker && {counts:tracker.counts,source:'TOOL_OUTPUT'})
      }
    } else for(const key of ['content','tool_calls']) {
      if(!Array.isArray(item[key])) continue
      const clean=visit(item[key],depth+1)
      if(clean!==item[key]) out={...out,[key]:clean}
    }
    return out
  }
  for(const key of ['input','messages']) {
    if(!Array.isArray(body[key])) continue
    const clean=visit(body[key],0)
    if(clean!==body[key]) next={...next,[key]:clean}
  }
  return next
}

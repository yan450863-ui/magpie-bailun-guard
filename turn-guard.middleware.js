// Derived from Magpie Turn Guard (MIT).
import { checkPirtenRequest, directPirten, isPirten, noticeOnly, sourceReminder, sanitizePirten, refusal } from './pirten-security.js'

const DEFAULT_OPTIONS = {
  "enabled": true,
  "callGuardEnabled": true,
  "inheritApprovalPolicy": false,
  "providers": [
    "xingchiapi",
    "o",
    "key-rou",
    "pirten",
    "2pirten"
  ],
  "maxTurns": 95,
  "pirtenTurns": 75,
  "keepRecentTurns": 30,
  "maxDigestChars": 18000,
  "logCompactions": true,
  "tokenProviders": [],
  "openMindsTokenBudget": 260000,
  "openMindsFoldStep": 50000,
  "oImageCompressionEnabled": true,
  "pirtenAllowedRoots": [],
  "pirtenBlockedRoots": [],
  "pirtenVisionModel": "off",
  "pirtenAudioModel": "local-wav",
  "gatewayPort": 3425,
  "keyRouAutoRecover": true,
  "ogRoute90": false
}
const RESPONSES_MODEL_TYPES = new Set([
  "reasoning",
  "function_call",
  "custom_tool_call",
  "web_search_call",
  "tool_search_call",
  "local_shell_call",
  "image_generation_call",
  "mcp_call",
  "computer_call",
  "code_interpreter_call",
  "file_search_call",
])

const RESPONSES_CALL_TYPES = new Set([
  "function_call",
  "custom_tool_call",
  "tool_search_call",
  "local_shell_call",
  "mcp_call",
  "computer_call",
])

const RESPONSES_OUTPUT_TYPES = new Set([
  "function_call_output",
  "custom_tool_call_output",
  "tool_search_output",
  "local_shell_call_output",
  "mcp_call_output",
  "computer_call_output",
])

function estimateTokens(value) {
  if (typeof value === "string") {
    if (value.startsWith("data:image/")) return 2048
    const step = Math.max(1, Math.ceil(value.length / 128))
    let nonAscii = 0
    for (let pos = 0; pos < value.length; pos += step) {
      if (value.charCodeAt(pos) > 127) nonAscii++
    }
    return Math.ceil((value.length + 2 * Math.min(value.length, nonAscii * step)) / 3)
  }
  if (!value || typeof value !== "object") return 1
  let tokens = 2
  if (Array.isArray(value)) {
    for (const item of value) tokens += estimateTokens(item)
  } else {
    for (const key of Object.keys(value)) {
      tokens += 3 + Math.ceil(key.length / 3) + estimateTokens(value[key])
    }
  }
  return tokens
}

function tokenBudgetCut(body, turns, protectedItems, opts) {
  const { input, ...settings } = body
  const { openMindsTokenBudget, openMindsFoldStep } = opts
  let remaining = estimateTokens(settings)
  const firstModel = turns[0].modelStart
  for (let index = 0; index < firstModel; index++) remaining += estimateTokens(input[index])
  for (const index of protectedItems) remaining += estimateTokens(input[index])
  let start = firstModel
  const costs = []
  for (const turn of turns) {
    let cost = 0
    for (; start <= turn.afterToolsEnd; start++) {
      if (!protectedItems.has(start)) cost += estimateTokens(input[start])
    }
    remaining += cost
    costs.push(cost)
  }
  for (; start < input.length; start++) {
    if (!protectedItems.has(start)) remaining += estimateTokens(input[start])
  }
  if (remaining <= openMindsTokenBudget) return 0
  let cut = 0
  const initial = remaining
  remaining += opts.maxDigestChars
  while (remaining > openMindsTokenBudget && cut < costs.length - 1) {
    const target = remaining - openMindsFoldStep
    while (remaining > target && cut < costs.length - 1) {
      remaining -= costs[cut++]
    }
  }
  if (remaining > openMindsTokenBudget && opts.logCompactions && typeof console !== "undefined") {
    console.log(`[bailun-guard] ~${Math.min(initial, remaining)} tokens after budget check, latest turn and instructions preserved`)
  }
  return remaining < initial ? cut : 0
}

function clampInt(val, fallback, min, max) {
  const n = typeof val === "number" ? Math.trunc(val) : parseInt(String(val ?? ""), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

export function turnLimit(options, id) {
  return isPirten(id) ? clampInt(options?.pirtenTurns,75,40,79) : clampInt(options?.maxTurns,95,20,98)
}

function resolveOptions(raw, id) {
  const opt = { ...DEFAULT_OPTIONS, ...raw }
  const list = v => Array.isArray(v) ? v.filter(x => typeof x==='string').map(x=>x.trim().toLowerCase()).filter(Boolean) : []
  const maxTurns = turnLimit(opt,id)
  return {
    mode:'checkpoint', maxTurns, keepRecentTurns:clampInt(opt.keepRecentTurns,30,4,maxTurns-5),
    providers:list(opt.providers), tokenProviders:list(opt.tokenProviders),
    maxDigestChars:clampInt(opt.maxDigestChars,18000,2000,60000),
    logCompactions:opt.logCompactions !== false,
    openMindsTokenBudget:clampInt(opt.openMindsTokenBudget,260000,100000,300000),
    openMindsFoldStep:clampInt(opt.openMindsFoldStep,50000,10000,80000),
  }
}
function isResponsesModelItem(it) {
  if (!it || typeof it !== "object") return false
  if (RESPONSES_MODEL_TYPES.has(it.type)) return true
  if ((it.type === "message" || it.type === undefined) && it.role === "assistant") return true
  return false
}

function isResponsesOutputItem(it) {
  return Boolean(it && typeof it === "object" && RESPONSES_OUTPUT_TYPES.has(it.type))
}

function isResponsesCallItem(it) {
  return Boolean(it && typeof it === "object" && RESPONSES_CALL_TYPES.has(it.type))
}

function cleanInlineText(s, maxLen) {
  if (typeof s !== "string" || s.length === 0) return ""
  if (s.startsWith("data:image/") || s.startsWith("data:application/")) return "[binary-data]"
  let out = s
  if (out.indexOf("<environment_context>") >= 0) {
    out = out.replace(/<environment_context>[\s\S]*?<\/environment_context>/g, "")
  }
  if (out.indexOf("<system-reminder>") >= 0) {
    out = out.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
  }
  if (out.indexOf("<codex_apps_client_time_context>") >= 0) {
    out = out.replace(/<codex_apps_client_time_context>[\s\S]*?<\/codex_apps_client_time_context>/g, "")
  }
  out = out.trim()
  if (!out) return ""
  if (maxLen && out.length > maxLen) {
    const head = Math.floor(maxLen * 0.72)
    const tail = Math.max(80, maxLen - head - 24)
    return out.slice(0, head) + " ...[略]... " + out.slice(out.length - tail)
  }
  return out
}

function extractPartsText(content, maxLen) {
  if (typeof content === "string") return cleanInlineText(content, maxLen)
  if (!Array.isArray(content)) return ""
  const chunks = []
  let images = 0
  for (let i = 0; i < content.length; i++) {
    const p = content[i]
    if (!p || typeof p !== "object") continue
    if (p.type === "input_image" || p.type === "image" || p.type === "image_url") {
      images++
      continue
    }
    if (typeof p.text === "string" && !p.thought) {
      const t = cleanInlineText(p.text, maxLen)
      if (t) chunks.push(t)
    }
  }
  if (images > 0) chunks.push(`[附带 ${images} 张图片]`)
  const joined = chunks.join("\n").trim()
  return maxLen ? cleanInlineText(joined, maxLen) : joined
}

function stripInjectedUserWrappers(text) {
  if (typeof text !== "string" || !text) return ""
  let out = text
  const wrapperPatterns = [
    /<environment_context>[\s\S]*?<\/environment_context>/gi,
    /<system-reminder>[\s\S]*?<\/system-reminder>/gi,
    /<codex_apps_client_time_context>[\s\S]*?<\/codex_apps_client_time_context>/gi,
    /<permissions instructions>[\s\S]*?<\/permissions instructions>/gi,
    /<skills_instructions>[\s\S]*?<\/skills_instructions>/gi,
    /<collaboration_mode>[\s\S]*?<\/collaboration_mode>/gi,
    /<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>/gi,
    /<subagent_notification>[\s\S]*?<\/subagent_notification>/gi,
    /<turn_aborted>[\s\S]*?<\/turn_aborted>/gi,
    /<turn-guard-(?:checkpoint|session-handoff)[^>]*>[\s\S]*?<\/turn-guard-(?:checkpoint|session-handoff)>/gi,
  ]
  for (let idx = 0; idx < wrapperPatterns.length; idx++) {
    out = out.replace(wrapperPatterns[idx], "")
  }
  out = out.replace(/^#\s*AGENTS\.md instructions for [^\n]*\n?/gim, "")
  return out.trim()
}

// Only look at messages leaving the live history. Never reserve space for the first turn.
export function recentUserText(items) {
  let remaining = 30000
  const rows = []
  for (let i = items.length - 1; i >= 0 && remaining > 0; i--) {
    const item = items[i]
    if (item?.role !== 'user' || (item.type && item.type !== 'message')) continue
    const parts = item.content
    const raw = typeof parts === 'string' ? parts : Array.isArray(parts) ? parts
      .filter(p => p && !p.thought && (!p.type || p.type === 'input_text' || p.type === 'text'))
      .map(p => p.text).join('\n') : ''
    const text = stripInjectedUserWrappers(raw
      .replace(/^\[Magpie 路由摘要\][\s\S]*?^\[归档结束\](?: 结合后续消息和工具结果，从尚未完成的步骤继续。)?/gm, '')
      .replace(/^Another language model started to solve this problem and produced a summary of its thinking process\.[\s\S]*$/m, '')
      .replace(/^#(?:# Referenced chats with Codex| Files mentioned by the user):\s[\s\S]*?^## My request:\s*/gm, '')
      .replace(/^<image name=\[Image #\d+\][^>]*>\s*<\/image>/gm, '')
      .replace(/<(skill|app-context)\b[^>]*>[\s\S]*?<\/\1>/gi, ''))
    if (!text || /^(?:\[Magpie (?:路由摘要|archived turns:)|<(?:skill|subagent_notification)\b|data:[^,]*;base64,)/i.test(text)) continue
    if (text.length > remaining) {
      if (!rows.length) rows.push('…' + text.slice(1 - remaining).replace(/^[\uDC00-\uDFFF]/, ''))
      break
    }
    rows.push(text)
    remaining -= text.length + 2
  }
  return rows.length ? '【近期用户原话】\n' + rows.reverse().join('\n\n') + '\n【原话结束】\n\n' : ''
}

function isGenuineUserMessage(item) {
  if (!item || typeof item !== "object") return false
  if (item.role !== "user") return false
  if (item.type !== undefined && item.type !== "message") return false
  if (typeof item.content === "string") {
    return stripInjectedUserWrappers(item.content).length > 0
  }
  if (!Array.isArray(item.content)) return false
  for (let idx = 0; idx < item.content.length; idx++) {
    const part = item.content[idx]
    if (!part || typeof part !== "object") continue
    if (typeof part.text === "string" && !part.thought) {
      if (stripInjectedUserWrappers(part.text).length > 0) return true
    }
  }
  return false
}

function messageHasImagePart(item) {
  if (!item || typeof item !== "object" || !Array.isArray(item.content)) return false
  for (let idx = 0; idx < item.content.length; idx++) {
    const part = item.content[idx]
    if (part && typeof part === "object" && (part.type === "input_image" || part.type === "image" || part.type === "image_url")) {
      return true
    }
  }
  return false
}

function cleanRetainedInstructionText(text) {
  if (typeof text !== "string") return ""
  return text
    .replace(/<current_time_reminder\b[^>]*>[\s\S]*?<\/current_time_reminder>/gi, "")
    .replace(/<codex_apps_client_time_context\b[^>]*>[\s\S]*?<\/codex_apps_client_time_context>/gi, "")
    .replace(/<command_sessions\b[^>]*>[\s\S]*?<\/command_sessions>/gi, "")
    .replace(/<turn_aborted\b[^>]*>[\s\S]*?<\/turn_aborted>/gi, "")
    .replace(/<model_switch\b[^>]*>[\s\S]*?<\/model_switch>/gi, "")
    .replace(/The task deadline is [^\r\n<]+? UTC/gi, "")
    .trim()
}

function sanitizeRetainedInstruction(item) {
  if (!item || typeof item !== "object") return null
  if (typeof item.content === "string") {
    const content = cleanRetainedInstructionText(item.content)
    return content ? { ...item, content } : null
  }
  if (!Array.isArray(item.content)) return item

  const content = []
  for (let index = 0; index < item.content.length; index++) {
    const part = item.content[index]
    if (part && typeof part === "object" && typeof part.text === "string") {
      const text = cleanRetainedInstructionText(part.text)
      if (text) content.push({ ...part, text })
    } else {
      content.push(part)
    }
  }
  return content.length > 0 ? { ...item, content } : null
}

function instructionContentKey(item) {
  const content = item && item.content
  if (typeof content === "string") return content.replace(/\s+/g, " ").trim()
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (part && typeof part === "object" && typeof part.text === "string") {
          return part.text.replace(/\s+/g, " ").trim()
        }
        return JSON.stringify(part)
      })
      .join("|")
  }
  return JSON.stringify(content) || ""
}

function selectRetainedInstructions(items, startIdx, endIdx) {
  const latestByContent = new Map()
  for (let index = startIdx; index < endIdx; index++) {
    const item = items[index]
    if (!item || (item.role !== "system" && item.role !== "developer")) continue
    const sanitized = sanitizeRetainedInstruction(item)
    if (!sanitized) continue
    const key = `${sanitized.role}\n${instructionContentKey(sanitized)}`
    latestByContent.set(key, { index, item: sanitized })
  }
  return new Map(
    Array.from(latestByContent.values())
      .sort((left, right) => left.index - right.index)
      .map(({ index, item }) => [index, item])
  )
}

function selectProtectedFoldedUsers(items, startIdx, endIdx, maxCount) {
  const allGenuine = []
  const compactGenuine = []
  for (let idx = startIdx; idx < endIdx; idx++) {
    const item = items[idx]
    if (!isGenuineUserMessage(item)) continue
    allGenuine.push(idx)
    if (!messageHasImagePart(item) && estimateTokens(item, "") <= 4000) {
      compactGenuine.push(idx)
    }
  }
  if (compactGenuine.length >= maxCount) return compactGenuine.slice(-maxCount)
  if (compactGenuine.length > 0) return compactGenuine
  return allGenuine.slice(-maxCount)
}

function extractPatchPaths(patchText, touchedMap) {
  if (typeof patchText !== "string" || !patchText) return
  const lines = patchText.split("\n")
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.startsWith("*** Add File: ")) {
      touchedMap.set(line.slice(14).trim(), "新增")
    } else if (line.startsWith("*** Update File: ")) {
      const f = line.slice(17).trim()
      if (!touchedMap.has(f)) touchedMap.set(f, "修改")
    } else if (line.startsWith("*** Delete File: ")) {
      touchedMap.set(line.slice(17).trim(), "删除")
    } else if (line.startsWith("*** Move to: ")) {
      touchedMap.set(line.slice(13).trim(), "重命名")
    }
  }
}

function safeJsonParse(raw) {
  if (typeof raw !== "string" || !raw || raw.length > 200000) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function summarizeToolOutput(rawOutput) {
  let text = ""
  if (typeof rawOutput === "string") {
    text = rawOutput
  } else if (Array.isArray(rawOutput)) {
    text = extractPartsText(rawOutput, 400)
  } else if (rawOutput && typeof rawOutput === "object" && typeof rawOutput.output === "string") {
    text = rawOutput.output
  }
  if (!text) return ""
  let exitMatch = /Process exited with code (\d+)/.exec(text)
  if (!exitMatch) exitMatch = /"exit_code"\s*:\s*(\d+)/.exec(text)
  const exitTag = exitMatch ? `exit=${exitMatch[1]}` : ""
  const outIdx = text.indexOf("Output:\n")
  const body = outIdx >= 0 ? text.slice(outIdx + 8) : text
  const sample = body.length > 4096 ? body.slice(0, 2048) + " ...[略]... " + body.slice(-2048) : body
  const snippet = cleanInlineText(sample.replace(/\s+/g, " "), 160)
  if (exitTag && snippet) return `${exitTag} | ${snippet}`
  return exitTag || snippet
}

function buildResponsesDigest(foldedItems, meta, opts, useTokens) {
  const userSteers = []
  const subagentReports = []
  const assistantCheckpoints = []
  const commandLogs = []
  const touchedFiles = new Map()
  const outputByCallId = new Map()
  let latestPlan = ""
  let latestGoal = ""

  for (let i = 0; i < foldedItems.length; i++) {
    const it = foldedItems[i]
    if (isResponsesOutputItem(it) && typeof it.call_id === "string") {
      outputByCallId.set(it.call_id, summarizeToolOutput(it.output))
    }
  }

  for (let i = 0; i < foldedItems.length; i++) {
    const it = foldedItems[i]
    if (!it || typeof it !== "object") continue
    const t = it.type

    if ((t === "message" || t === undefined) && it.role === "user") {
      if (useTokens) {
        const txt = extractPartsText(it.content, 1200)
        if (txt) userSteers.push(txt)
      }
      continue
    }

    if (t === "agent_message") {
      const txt = extractPartsText(it.content, 900)
      if (txt) {
        const author = typeof it.author === "string" ? it.author : "subagent"
        subagentReports.push(`[${author}] ${txt}`)
      }
      continue
    }

    if ((t === "message" || t === undefined) && it.role === "assistant") {
      const txt = extractPartsText(it.content, 700)
      if (txt) assistantCheckpoints.push(txt)
      continue
    }

    if (t === "reasoning" && Array.isArray(it.summary)) {
      const sChunks = []
      for (let j = 0; j < it.summary.length; j++) {
        const sp = it.summary[j]
        if (sp && typeof sp.text === "string") {
          const cleaned = cleanInlineText(sp.text, 350)
          if (cleaned) sChunks.push(cleaned)
        }
      }
      if (sChunks.length > 0 && assistantCheckpoints.length < 40) {
        assistantCheckpoints.push(`[思考摘要] ${sChunks.join(" ")}`)
      }
      continue
    }

    if (t === "custom_tool_call") {
      const name = typeof it.name === "string" ? it.name : "custom_tool"
      const inputStr = typeof it.input === "string" ? it.input : ""
      if (name === "apply_patch") {
        extractPatchPaths(inputStr, touchedFiles)
      }
      const res = typeof it.call_id === "string" ? (outputByCallId.get(it.call_id) || "") : ""
      commandLogs.push(`${name}${res ? " -> " + res : ""}`)
      continue
    }

    if (t === "function_call") {
      const name = typeof it.name === "string" ? it.name : "tool"
      const argsStr = typeof it.arguments === "string" ? it.arguments : ""
      if (name === "apply_patch") {
        extractPatchPaths(argsStr, touchedFiles)
        const parsed = safeJsonParse(argsStr)
        if (parsed && typeof parsed.input === "string") extractPatchPaths(parsed.input, touchedFiles)
      } else if (name === "update_plan") {
        const parsed = safeJsonParse(argsStr)
        if (parsed && Array.isArray(parsed.plan)) {
          latestPlan = parsed.plan
            .map((p) => `- [${p && p.status ? p.status : "pending"}] ${p && p.step ? p.step : ""}`)
            .join("\n")
        }
      } else if (name === "create_goal" || name === "update_goal") {
        latestGoal = cleanInlineText(argsStr, 500)
      } else if (name === "exec_command") {
        const parsed = safeJsonParse(argsStr)
        const cmd = parsed && typeof parsed.cmd === "string"
          ? cleanInlineText(parsed.cmd.replace(/\s+/g, " "), 180)
          : cleanInlineText(argsStr, 140)
        const res = typeof it.call_id === "string" ? (outputByCallId.get(it.call_id) || "") : ""
        commandLogs.push(`exec: ${cmd}${res ? " => " + res : ""}`)
        continue
      }
      const res = typeof it.call_id === "string" ? (outputByCallId.get(it.call_id) || "") : ""
      commandLogs.push(`${name}(${cleanInlineText(argsStr.replace(/\s+/g, " "), 110)})${res ? " => " + res : ""}`)
    }
  }

  const tag = opts.mode === "handoff" ? "turn-guard-session-handoff" : "turn-guard-checkpoint"
  const title = opts.mode === "handoff"
    ? `会话自动交接单（第 ${meta.epoch} 轮交接 · 已归档前 ${meta.cutTurns} 轮模型交互）`
    : `上下文锚点压缩摘要（第 ${meta.epoch} 段 · 已折叠前 ${meta.cutTurns} 轮模型交互）`

  const sections = []
  sections.push(
    `<${tag} epoch="${meta.epoch}" folded_turns="1..${meta.cutTurns}">\n` +
    `Earlier turns were folded into this structured continuation summary. Recent turns follow below.\n` +
    `【${title}】`
  )

  if (latestGoal) {
    sections.push(`## 目标状态 (Goal)\n${latestGoal}`)
  }
  if (latestPlan) {
    sections.push(`## 最新执行计划 (Plan)\n${latestPlan}`)
  }
  if (userSteers.length > 0) {
    sections.push(`## 用户历史指令与中途纠偏（全部保留，共 ${userSteers.length} 条）\n` +
      userSteers.map((u, idx) => `${idx + 1}. ${u}`).join("\n"))
  }
  if (touchedFiles.size > 0) {
    const fileLines = []
    touchedFiles.forEach((act, file) => {
      fileLines.push(`- [${act}] ${file}`)
    })
    sections.push(`## 已变更文件清单（共 ${fileLines.length} 个，无需重复修改已完成部分）\n` + fileLines.slice(-80).join("\n"))
  }
  if (subagentReports.length > 0) {
    sections.push(`## 子代理关键结论汇报（最近 ${Math.min(12, subagentReports.length)}/${subagentReports.length} 条）\n` +
      subagentReports.slice(-12).join("\n---\n"))
  }
  if (assistantCheckpoints.length > 0) {
    const picked = assistantCheckpoints.length <= 16
      ? assistantCheckpoints
      : assistantCheckpoints.slice(0, 4).concat(["...[中间进展已合并]..."], assistantCheckpoints.slice(-12))
    sections.push(`## 阶段性进展与判断记录\n` + picked.map((x) => `- ${x}`).join("\n"))
  }
  if (commandLogs.length > 0) {
    const recentCmds = commandLogs.slice(-25)
    sections.push(`## 关键工具与命令执行记录（最近 ${recentCmds.length}/${commandLogs.length} 次）\n` +
      recentCmds.map((x) => `- ${x}`).join("\n"))
  }

  sections.push(
    `## 续跑要求\n` +
    `请直接基于上述交接摘要与紧随其后的最近完整工具上下文无缝继续当前任务；已完成的工作无需重做，不要向用户提及本次网关自动压缩/交接。\n` +
    `</${tag}>`
  )

  let full = sections.join("\n\n")
  if (full.length > opts.maxDigestChars) {
    const closeTag = `\n...\n</${tag}>`
    full = full.slice(0, opts.maxDigestChars - closeTag.length) + closeTag
  }
  return full
}

function segmentResponsesInput(input) {
  let firstModelIdx = -1
  const turns = []
  let index = 0
  while (index < input.length) {
    if (!isResponsesModelItem(input[index])) {
      index++
      continue
    }
    if (firstModelIdx < 0) firstModelIdx = index
    const modelStart = index
    while (index < input.length && isResponsesModelItem(input[index])) index++
    const modelEnd = index - 1
    let afterToolsEnd = modelEnd
    let scan = index
    while (scan < input.length && !isResponsesModelItem(input[scan])) {
      if (isResponsesOutputItem(input[scan])) afterToolsEnd = scan
      scan++
    }
    turns.push({ modelStart, modelEnd, afterToolsEnd })
    index = scan
  }
  return { firstModelIdx, turns }
}

function buildFoldedResponsesBody(body, input, firstModelIdx, turns, protectedItems, cutTurns, digestEpoch, opts, retainedInstructions, useTokens) {
  const totalTurns = turns.length
  const rawCutIdx = turns[cutTurns - 1].afterToolsEnd + 1
  const foldedCallIds = new Set()
  for (let index = firstModelIdx; index < rawCutIdx; index++) {
    const item = input[index]
    if (isResponsesCallItem(item) && typeof item.call_id === "string") {
      foldedCallIds.add(item.call_id)
    }
  }

  const foldedItems = []
  const keptTail = []
  for (let index = firstModelIdx; index < rawCutIdx; index++) {
    if (protectedItems.has(index)) {
      keptTail.push(retainedInstructions.get(index) || input[index])
    }
    else foldedItems.push(input[index])
  }
  for (let index = rawCutIdx; index < input.length; index++) {
    const item = input[index]
    if (isResponsesOutputItem(item) && typeof item.call_id === "string" && foldedCallIds.has(item.call_id)) {
      foldedItems.push(item)
      continue
    }
    keptTail.push(item)
  }

  const keptTurns = totalTurns - cutTurns
  const quotes = useTokens ? '' : recentUserText(foldedItems)
  const digestText = quotes + buildResponsesDigest(foldedItems, { epoch: digestEpoch, cutTurns, keptTurns, totalTurns }, opts, useTokens)
  const digestItem = {
    type: "message",
    role: "user",
    content: [{ type: "input_text", text: digestText }],
  }

  const prefix = input.slice(0, firstModelIdx)
  return { ...body, input: prefix.concat([digestItem], keptTail) }
}

function compactResponsesBody(body, opts, ctx, useTokens) {
  if (!body || !Array.isArray(body.input) || body.input.length === 0) return undefined
  const input = body.input
  const { firstModelIdx, turns } = segmentResponsesInput(input)

  const totalTurns = turns.length
  if (firstModelIdx < 0 || (!useTokens && totalTurns < opts.maxTurns)) return undefined

  const protectedItems = new Set()
  const retainedInstructions = selectRetainedInstructions(input, firstModelIdx, input.length)
  let cutTurns
  let segment
  if (useTokens) {
    let latestUser = -1
    for (let index = firstModelIdx; index < input.length; index++) {
      const role = input[index] && input[index].role
      if (role === "user") latestUser = index
    }
    for (const index of retainedInstructions.keys()) protectedItems.add(index)
    if (latestUser >= 0) protectedItems.add(latestUser)
    cutTurns = tokenBudgetCut(body, turns, protectedItems, opts)
    segment = `tokens-${cutTurns}`
  } else {
    const stride = Math.max(5, opts.maxTurns - opts.keepRecentTurns)
    segment = Math.ceil((totalTurns - opts.maxTurns + 1) / stride)
    cutTurns = Math.min(totalTurns - 1, segment * stride)
  }
  if (!cutTurns) return undefined
  const keptTurns = totalTurns - cutTurns
  const nextBody = buildFoldedResponsesBody(body, input, firstModelIdx, turns, protectedItems, cutTurns, segment, opts, retainedInstructions, useTokens)



  if (opts.logCompactions && typeof console !== "undefined" && typeof console.log === "function") {
    const prov = ctx && ctx.provider && ctx.provider.id ? ctx.provider.id : "upstream"
    console.log(`[bailun-guard] ${ opts.mode }: ${ prov } ${ totalTurns } -> ${ keptTurns } turns (epoch ${ segment }, folded 1..${ cutTurns })`)
  }

  return nextBody
}

// Codex can replace all visible turns with a compaction item. Scope the
function segmentChatMessages(msgs) {
  let firstModelIdx = -1
  const turns = []
  let index = 0
  while (index < msgs.length) {
    const message = msgs[index]
    if (!message || message.role !== "assistant") {
      index++
      continue
    }
    if (firstModelIdx < 0) firstModelIdx = index
    const modelStart = index
    while (index < msgs.length && msgs[index] && msgs[index].role === "assistant") index++
    const modelEnd = index - 1
    let afterToolsEnd = modelEnd
    let scan = index
    while (scan < msgs.length && (!msgs[scan] || msgs[scan].role !== "assistant")) {
      if (msgs[scan] && (msgs[scan].role === "tool" || msgs[scan].role === "function")) afterToolsEnd = scan
      scan++
    }
    turns.push({ modelStart, modelEnd, afterToolsEnd })
    index = scan
  }
  return { firstModelIdx, turns }
}

function buildFoldedChatBody(body, msgs, firstModelIdx, turns, cutTurns, epoch, opts, preserveUsers) {
  const rawCutIdx = turns[cutTurns - 1].afterToolsEnd + 1
  const foldedCallIds = new Set()
  for (let index = firstModelIdx; index < rawCutIdx; index++) {
    const message = msgs[index]
    if (message && Array.isArray(message.tool_calls)) {
      for (let callIdx = 0; callIdx < message.tool_calls.length; callIdx++) {
        const toolCall = message.tool_calls[callIdx]
        if (toolCall && typeof toolCall.id === "string") foldedCallIds.add(toolCall.id)
      }
    }
  }

  let foldedMsgs
  const keptTail = []
  if (preserveUsers) {
    const retainedInstructions = selectRetainedInstructions(msgs, firstModelIdx, rawCutIdx)
    const protectedIdx = new Set(retainedInstructions.keys())
    let latestUser = -1
    for (let index = firstModelIdx; index < msgs.length; index++) {
      if (msgs[index] && msgs[index].role === "user") latestUser = index
    }
    const keptUsers = selectProtectedFoldedUsers(msgs, firstModelIdx, rawCutIdx, 2)
    for (let idx = 0; idx < keptUsers.length; idx++) protectedIdx.add(keptUsers[idx])
    if (
      latestUser >= firstModelIdx &&
      latestUser < rawCutIdx &&
      !protectedIdx.has(latestUser) &&
      isGenuineUserMessage(msgs[latestUser]) &&
      !messageHasImagePart(msgs[latestUser]) &&
      estimateTokens(msgs[latestUser], "") <= 16000
    ) {
      protectedIdx.add(latestUser)
    }
    foldedMsgs = []
    for (let index = firstModelIdx; index < rawCutIdx; index++) {
      const message = msgs[index]
      if (protectedIdx.has(index)) {
        keptTail.push(retainedInstructions.get(index) || message)
      } else {
        foldedMsgs.push(message)
      }
    }
  } else {
    foldedMsgs = msgs.slice(firstModelIdx, rawCutIdx)
  }
  for (let index = rawCutIdx; index < msgs.length; index++) {
    const message = msgs[index]
    if (message && message.role === "tool" && typeof message.tool_call_id === "string" && foldedCallIds.has(message.tool_call_id)) {
      foldedMsgs.push(message)
      continue
    }
    keptTail.push(message)
  }

  const assistantNotes = []
  const toolLogs = []
  for (let index = 0; index < foldedMsgs.length; index++) {
    const message = foldedMsgs[index]
    if (!message) continue
    if (message.role === "assistant") {
      const text = extractPartsText(message.content, 600)
      if (text) assistantNotes.push(text)
      if (Array.isArray(message.tool_calls)) {
        for (let callIdx = 0; callIdx < message.tool_calls.length; callIdx++) {
          const toolCall = message.tool_calls[callIdx]
          if (toolCall && toolCall.function) {
            toolLogs.push(`${toolCall.function.name || "tool"}(${cleanInlineText(String(toolCall.function.arguments || ""), 120)})`)
          }
        }
      }
    }
  }

  const lines = [
    `<turn-guard-checkpoint epoch="${epoch}" folded_turns="1..${cutTurns}">`,
    `已自动折叠前 ${cutTurns} 轮模型对话摘要（后续近期消息已原样保留），请直接继续当前任务：`,
  ]
  if (assistantNotes.length) lines.push(`## 阶段性结论\n` + assistantNotes.slice(-14).map((note) => `- ${note}`).join("\n"))
  if (toolLogs.length) lines.push(`## 关键工具调用\n` + toolLogs.slice(-20).map((entry) => `- ${entry}`).join("\n"))
  lines.push(`</turn-guard-checkpoint>`)

  let digest = lines.join("\n\n")
  if (digest.length > opts.maxDigestChars) {
    digest = digest.slice(0, opts.maxDigestChars - 32) + "\n...\n</turn-guard-checkpoint>"
  }

  const prefix = msgs.slice(0, firstModelIdx)
  return { ...body, messages: prefix.concat([{ role: "user", content: recentUserText(foldedMsgs) + digest }], keptTail) }
}

function compactChatBody(body, opts, ctx) {
  if (!body || !Array.isArray(body.messages) || body.messages.length === 0) return undefined
  const msgs = body.messages
  const { firstModelIdx, turns } = segmentChatMessages(msgs)

  const totalTurns = turns.length
  if (totalTurns < opts.maxTurns || firstModelIdx < 0) return undefined

  const stride = Math.max(5, opts.maxTurns - opts.keepRecentTurns)
  const epoch = Math.ceil((totalTurns - opts.maxTurns + 1) / stride)
  const cutTurns = Math.max(1, Math.min(totalTurns - 1, epoch * stride))
  const keptTurns = totalTurns - cutTurns
  const nextBody = buildFoldedChatBody(body, msgs, firstModelIdx, turns, cutTurns, epoch, opts, false)
  if (opts.logCompactions && typeof console !== "undefined" && typeof console.log === "function") {
    const prov = ctx && ctx.provider && ctx.provider.id ? ctx.provider.id : "upstream"
    console.log(`[bailun-guard] chat ${ opts.mode }: ${ prov } ${ totalTurns } -> ${ keptTurns } turns (epoch ${ epoch })`)
  }
  return nextBody
}

function hasAnthropicToolResult(msg) {
  if (!msg || msg.role !== "user" || !Array.isArray(msg.content)) return false
  for (let i = 0; i < msg.content.length; i++) {
    if (msg.content[i] && msg.content[i].type === "tool_result") return true
  }
  return false
}

function compactAnthropicBody(body, opts, ctx) {
  if (!body || !Array.isArray(body.messages) || body.messages.length === 0) return undefined
  const msgs = body.messages
  let firstModelIdx = -1
  const turns = []
  let i = 0
  while (i < msgs.length) {
    if (!msgs[i] || msgs[i].role !== "assistant") {
      i++
      continue
    }
    if (firstModelIdx < 0) firstModelIdx = i
    const modelStart = i
    while (i < msgs.length && msgs[i] && msgs[i].role === "assistant") i++
    const modelEnd = i - 1
    let afterToolsEnd = modelEnd
    let j = i
    while (j < msgs.length && (!msgs[j] || msgs[j].role !== "assistant")) {
      if (hasAnthropicToolResult(msgs[j])) afterToolsEnd = j
      j++
    }
    turns.push({ modelStart, modelEnd, afterToolsEnd })
    i = j
  }

  const totalTurns = turns.length
  if (totalTurns < opts.maxTurns || firstModelIdx < 0) return undefined

  const stride = Math.max(5, opts.maxTurns - opts.keepRecentTurns)
  const epoch = Math.ceil((totalTurns - opts.maxTurns + 1) / stride)
  const cutTurns = Math.max(1, Math.min(totalTurns - 1, epoch * stride))
  const rawCutIdx = turns[cutTurns - 1].afterToolsEnd + 1

  const foldedMsgs = msgs.slice(firstModelIdx, rawCutIdx)
  const keptTail = msgs.slice(rawCutIdx)
  const assistantNotes = []
  for (let k = 0; k < foldedMsgs.length; k++) {
    const m = foldedMsgs[k]
    if (!m) continue
    if (m.role === "assistant") {
      const t = extractPartsText(m.content, 600)
      if (t) assistantNotes.push(t)
    }
  }

  const keptTurns = totalTurns - cutTurns
  const lines = [
    `<turn-guard-checkpoint epoch="${epoch}" folded_turns="1..${cutTurns}">`,
    `已自动折叠前 ${cutTurns} 轮模型对话摘要（后续近期消息已原样保留），请直接继续当前任务：`,
  ]
  if (assistantNotes.length) lines.push(`## 阶段性结论\n` + assistantNotes.slice(-14).map((a) => `- ${a}`).join("\n"))
  lines.push(`</turn-guard-checkpoint>`)
  const digest = lines.join("\n\n").slice(0, opts.maxDigestChars)

  // Maintain strict user/assistant alternation required by Anthropic Messages API.
  const merged = msgs.slice(0, firstModelIdx).map((m) => ({ ...m }))
  const appendUserText = (txt) => {
    const last = merged.length > 0 ? merged[merged.length - 1] : null
    if (last && last.role === "user") {
      if (typeof last.content === "string") {
        last.content = last.content + "\n\n" + txt
      } else if (Array.isArray(last.content)) {
        last.content = last.content.concat([{ type: "text", text: txt }])
      }
    } else {
      merged.push({ role: "user", content: [{ type: "text", text: txt }] })
    }
  }
  appendUserText(recentUserText(foldedMsgs) + digest)
  for (let k = 0; k < keptTail.length; k++) {
    const item = keptTail[k]
    const last = merged.length > 0 ? merged[merged.length - 1] : null
    if (item && item.role === "user" && last && last.role === "user" && !hasAnthropicToolResult(item)) {
      appendUserText(extractPartsText(item.content, 4000))
    } else {
      merged.push(item)
    }
  }

  if (opts.logCompactions && typeof console !== "undefined" && typeof console.log === "function") {
    const prov = ctx && ctx.provider && ctx.provider.id ? ctx.provider.id : "upstream"
    console.log(`[bailun-guard] anthropic ${ opts.mode }: ${ prov } ${ totalTurns } -> ${ keptTurns } turns (epoch ${ epoch })`)
  }
  return { ...body, messages: merged }
}

// Vision delegation is restricted to direct user attachments. Tool results stay native.
function mediaKind(part) {
  if (!part || typeof part !== 'object') return ''
  const t = part.type
  if (['input_image','image','image_url','output_image'].includes(t)) return '图片'
  if (['input_audio','audio','audio_url','output_audio'].includes(t)) return '音频'
  if (['input_file','file','file_url','document','input_video','video','video_url'].includes(t)) return '文件或视频'
  return ''
}

export function preparePirtenParts(body, describe) {
  let changed = false
  const chat = Array.isArray(body.messages)
  function visit(item, top, userAttachment=false) {
    if (!item || typeof item !== 'object') return item
    const kind = mediaKind(item)
    // A role:user wrapper can contain tool_result blocks. Never inherit across wrappers.
    if (kind === '图片' && (!userAttachment || item.type === 'output_image' ||
        (item.role && item.role !== 'user') || item.call_id || item.tool_call_id)) return item
    if (kind) {
      changed = true
      const part = {type:chat ? 'text' : 'input_text',text:'[' + kind + '未解析，未发送原件。请勿推测内容。]'}
      if (describe) describe(item, kind, part)
      return top ? {type:'message',role:'user',content:[part]} : part
    }
    let out = item
    const fromUser = top && item.role === 'user' && (item.type == null || item.type === 'message') &&
      !item.call_id && !item.tool_call_id && !item.tool_use_id
    for (const key of ['content','output']) {
      if (Array.isArray(item[key])) out = {...out,[key]:item[key].map(p=>visit(p,false,fromUser && key==='content'))}
    }
    if (item.role === 'assistant' && item.audio) {
      out = {...out,content:out.content || '[历史音频未解析]'}
      delete out.audio
      changed = true
    }
    return out
  }
  const out = {...body}
  for (const key of ['input','messages']) {
    if (Array.isArray(body[key])) out[key] = body[key].map(p=>visit(p,true))
  }
  if (out.audio || (Array.isArray(out.modalities) && out.modalities.includes('audio'))) {
    delete out.audio
    out.modalities = ['text']
    changed = true
  }
  return changed ? out : undefined
}

function localRequest(ctx) {
  return ctx.origin === 'local' || (ctx.origin == null && ctx.state?.bailunLocal === true)
}

// Shared with the pre-routing hook. A token policy takes precedence over group summaries.
export function groupHistory(body,ctx) {
  const o=ctx.options || {}, id=(ctx.model || body?.model || "").split("/")[0].toLowerCase()
  if (o.ogRoute90!==true || o.enabled===false || o.mode==='paused' || o.turnGuardEnabled===false) return
  if (ctx.protocol!=='responses' || !localRequest(ctx) || ctx.caller?.via?.length ||
      ctx.path?.includes('/compact') || body?.previous_response_id || !Array.isArray(body?.input)) return
  if ((id==='o'||id==='key-rou') && (o.providers || DEFAULT_OPTIONS.providers).includes(id) && !o.tokenProviders?.includes(id)) return id
}

export function onRequest(body, ctx) {
  if (body?._bailunLocal === undefined) return checkRequest(body, ctx)
  // Transfer the local hook's decision to request state before routing.
  const {_bailunLocal, ...clean} = body
  if (ctx.state) {
    ctx.state.bailunLocal = _bailunLocal === 'direct' || _bailunLocal === 'watch'
    ctx.state.keyRouWatch = _bailunLocal === 'watch'
  }
  return checkRequest(clean, ctx) || clean
}

function checkRequest(body, ctx) {
  if (groupHistory(body,ctx)) {
    let count=0
    for (const row of body.input) {
      if (row?.type==='compaction') count=0
      if (row?.type==='compaction_trigger'||row?.type==='compaction_summary') return
      if (row?.role==='assistant'||row?.type==='reasoning'||row?.type==='item_reference'||row?.type?.endsWith('_call')) count++
    }
    if (count>=100) {
      ctx.reject(409,'百轮守护增强版未能安全整理历史，本次已暂停发送。请稍后重试或使用 /compact 压缩当前对话。')
      return
    }
  }
  if (ctx.options?.enabled === false || !body || !directPirten(body, ctx)) return
  const checked = body._pirtenSafetyStop ? {risk:body._pirtenSafetyStop} : checkPirtenRequest(body,ctx)
  if (checked.risk) {
    ctx.reject(400, refusal(checked.risk))
    return noticeOnly(body)
  }
  if (checked.body!==body) return checked.body
}

// Observe direct KEY ROU Responses only. Recovery also requires the Bun hook.
const keyDeltas = new Set([
  'output_text.delta', 'reasoning_text.delta', 'reasoning_summary_text.delta', 'refusal.delta',
  'function_call_arguments.delta', 'custom_tool_call_input.delta', 'mcp_call_arguments.delta',
  'code_interpreter_call_code.delta',
])
const keyMarkers = new Set([
  'created', 'queued', 'in_progress', 'output_item.added', 'output_item.done',
  'content_part.added', 'content_part.done', 'reasoning_summary_part.added', 'reasoning_summary_part.done',
  'output_text.done', 'reasoning_text.done', 'reasoning_summary_text.done',
  'function_call_arguments.done', 'custom_tool_call_input.done', 'ping', 'heartbeat',
])
const keyTerminal = new Set(['completed', 'failed', 'incomplete', 'cancelled', 'canceled', 'error'])

export function directKeyStream(body, ctx) {
  const o = ctx.options
  return (ctx.model || body?.model || '').toLowerCase().startsWith('key-rou/') &&
    ctx.protocol === 'responses' && ctx.stream && !ctx.path?.includes('/compact') &&
    localRequest(ctx) && !ctx.caller?.via?.length && o?.keyRouAutoRecover !== false &&
    o?.enabled !== false && o?.mode !== 'paused' && o?.turnGuardEnabled !== false
}

function observeKeyRoute(body, ctx, id) {
  if (!ctx?.state) return
  // A retry may choose a different provider within this same request.
  if (ctx.state.keyStream) delete ctx.state.keyStream
  if (id !== 'key-rou' || ctx.agent !== 'codex' || !directKeyStream(body,ctx)) return
  const start = Date.now()
  ctx.state.keyStream = {
    start, tag: start + '-' + Math.floor(Math.random() * 10000), counts: {}, n: 0, bytes: 0,
    armed: ctx.state.keyRouWatch === true, beats: 0, tools: new Set(),
    blank: 0, repeat: 0, last: 0, maxGap: 0, encoder: new TextEncoder(),
  }
}

export function onEvent(event, ctx) {
  const s = ctx.state?.keyStream
  if (!s) return
  const type = typeof event?.type === 'string' ? event.type.replace(/^response[.]/, '') : ''
  const terminal = keyTerminal.has(type)
  if (s.interrupted) {
    if (terminal) delete ctx.state.keyStream
    return null // Never deliver a late tool completion after the failure.
  }
  if (event?.response?.id) s.responseId = event.response.id
  const now = Date.now()
  if (!s.n) s.first = now
  const gap = now - (s.last || s.first)
  const hadProgress = !!s.last
  s.maxGap = Math.max(s.maxGap, gap)
  // Only fixed names and numbers reach the log, even for vendor-defined events.
  const delta = keyDeltas.has(type)
  const name = terminal || delta || keyMarkers.has(type) ? type : (type.endsWith('.delta') ? 'other_delta' : 'other')
  s.counts[name] = (s.counts[name] || 0) + 1
  s.n++
  const before = s.bytes
  s.bytes += s.encoder.encode(JSON.stringify(event)).length
  let progress = false
  if (delta && typeof event.delta === 'string') {
    // Compare only the preceding fragment in request memory. Never log it.
    if (!event.delta.trim()) s.blank++
    else if (s.prevType === type && s.prev === event.delta) s.repeat++
    else progress = true
    s.prev = event.delta
    s.prevType = type
  } else if (type === 'output_item.done') {
    progress = true
    s.prev = undefined
  }
  const tool = event?.output_index ?? event?.item_id ?? event?.item?.id ?? 0
  if (type === 'custom_tool_call_input.delta' || type === 'function_call_arguments.delta') {
    if (typeof event.delta === 'string' && event.delta.trim()) s.tools.add(tool)
  } else if (type === 'custom_tool_call_input.done' || type === 'function_call_arguments.done') {
    s.tools.delete(tool)
  } else if (type === 'output_item.done') {
    // A completed tool in this response may already have been dispatched.
    if (s.tools.has(tool) || event.item?.type?.endsWith('_call')) s.armed = false
    s.tools.delete(tool)
  }
  if (progress) {
    s.last = now
    s.beats = 0
    s.warned = false
  }
  if (type === 'in_progress' && s.tools.size) s.beats++
  const retry = type === 'in_progress' && s.armed && s.tools.size && s.beats >= 6 && gap >= 120000
  const suspect = !progress && gap >= 120000 && !s.warned
  if (suspect) s.warned = true
  const reason = terminal ? type : retry ? 'auto-recover' : s.n === 1 ? 'first' : suspect ? 'gap' :
    before < 1000000 && s.bytes >= 1000000 ? '1MB' : !hadProgress && s.last ? 'progress' :
    now - s.logged >= 30000 ? 'sample' : ''
  if (!reason) return
  s.logged = now
  console.log('[key-rou-stream] ' + JSON.stringify({
    tag: s.tag, reason, events: s.n, bytes: s.bytes, blank: s.blank, repeat: s.repeat,
    elapsed_ms: now - s.start, last_ms: s.last ? s.last - s.start : null,
    idle_ms: now - (s.last || s.first), max_gap_ms: s.maxGap, beats: s.beats, armed: !!s.armed, counts: s.counts,
  }))
  if (terminal) delete ctx.state.keyStream
  if (retry) {
    ctx.state.keyRouWatch = false
    s.interrupted = true
    return {type:'response.failed', sequence_number:event.sequence_number,
      response:{id:s.responseId, status:'failed', error:{code:'server_error',
        message:'KEY ROU tool input stalled for 120s (local turn guard)'}}}
  }
}

export function onProvider(body, ctx) {
  const id = ctx.provider?.id?.toLowerCase()
  observeKeyRoute(body,ctx,id)
  if (!body || ctx.options?.enabled === false) return
  const original = body
  if (isPirten(id)) {
    if (body._pirtenSafetyStop) return noticeOnly(body)
    const checked = checkPirtenRequest(body,ctx)
    if (checked.risk) return noticeOnly(body)
    body = preparePirtenParts(checked.body) || checked.body
    if (!ctx.path?.includes('/compact')) body = sourceReminder(body,ctx.protocol)
  }
  const opts = resolveOptions(ctx.options,id)
  const native = ctx.path?.includes('/compact') || body.previous_response_id ||
    (Array.isArray(body.input) && body.input.some(item=>item?.type==='compaction'))
  if (!native && opts.providers.includes(id) && groupHistory(body,ctx) !== id) {
    const tokens = opts.tokenProviders.includes(id)
    if (Array.isArray(body.input)) body = compactResponsesBody(body,opts,ctx,tokens) || body
    else if (!tokens && Array.isArray(body.messages)) {
      body = (ctx.protocol==='anthropic' ? compactAnthropicBody : compactChatBody)(body,opts,ctx) || body
    }
  }
  if (original === body) return
  if (!isPirten(id)) return body
  const checked = sanitizePirten(body,ctx.protocol,ctx.options)
  return checked.risk ? noticeOnly(body) : checked.body
}

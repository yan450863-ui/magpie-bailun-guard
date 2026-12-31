// Count Responses items and preserve dependencies across the archive boundary.
const isPlainObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isDirective = item => item?.role === "system" || item?.role === "developer";
const isModelOutput = item => {
  if (!isPlainObject(item)) return false;
  if (item.role === "assistant") return true;
  const kind = item.type;
  if (typeof kind !== "string") return false;
  return kind === "reasoning" || kind === "item_reference" ||
    (kind.endsWith("_call") && !kind.endsWith("_output"));
};
const isCall = item => typeof item?.type === "string" &&
  item.type.endsWith("_call") && !item.type.endsWith("_output");
const isCallResult = item => typeof item?.type === "string" && item.type.endsWith("_output");

/** Count native model-produced items; tool results are evidence, not another turn. */
export function countResponsesModelTurns(items) {
  if (!Array.isArray(items)) return 0;
  let total = 0;
  for (const item of items) if (isModelOutput(item)) total += 1;
  return total;
}

/** Move a proposed archive boundary left until no native dependency is severed. */
export function safeResponsesHistoryCut(items, proposed, options = {}) {
  if (!Array.isArray(items) || !Number.isInteger(proposed)) return 0;
  let cut = Math.max(0, Math.min(items.length, proposed));
  const idAt = new Map();
  const calls = new Map();
  const results = new Map();
  items.forEach((item, index) => {
    if (item?.type !== "item_reference" && typeof item?.id === "string") idAt.set(item.id, index);
    if (isCall(item) && typeof item.call_id === "string") calls.set(item.call_id, index);
    if (isCallResult(item) && typeof item.call_id === "string") results.set(item.call_id, index);
  });
  for (const [callId, callAt] of calls) {
    const resultAt = results.get(callId);
    if (callAt < cut && (resultAt === undefined || resultAt >= cut)) cut = callAt;
  }
  for (const [callId, resultAt] of results) {
    const callAt = calls.get(callId);
    if (resultAt < cut && (callAt === undefined || callAt >= cut)) cut = resultAt;
  }
  items.forEach((item, index) => {
    if (item?.type !== "item_reference") return;
    const targetAt = idAt.get(item.id);
    if (index >= cut) {
      if (targetAt === undefined) cut = Math.min(cut, index);
      else if (targetAt < cut) cut = targetAt;
    } else if (targetAt === undefined || targetAt >= cut) {
      cut = Math.min(cut, index);
    }
  });
  if (options.preserveBundle && cut > 0 && cut < items.length &&
      (isCall(items[cut]) || isCallResult(items[cut]))) {
    let start = cut;
    if (isCallResult(items[cut])) {
      const callAt = calls.get(items[cut].call_id);
      if (callAt !== undefined) start = Math.min(start, callAt);
    }
    while (start > 0 && (items[start - 1]?.type === "reasoning" || isCall(items[start - 1]))) start -= 1;
    cut = start;
  }
  return cut;
}

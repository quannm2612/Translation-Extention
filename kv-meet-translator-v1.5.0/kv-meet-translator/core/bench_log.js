/*
 * bench_log.js — Ghi log có cấu trúc (JSONL) để đối chiếu chất lượng bản dịch và benchmark độ trễ/model.
 * Tuyệt đối KHÔNG ghi API key hay dữ liệu nhạy cảm ngoài nội dung phụ đề của chính người dùng.
 */

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function metricStats(values) {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (!nums.length) return { count: 0, mean: null, p50: null, p90: null, p95: null, max: null };
  const sum = nums.reduce((a, b) => a + b, 0);
  return {
    count: nums.length,
    mean: Math.round(sum / nums.length),
    p50: Math.round(percentile(nums, 50)),
    p90: Math.round(percentile(nums, 90)),
    p95: Math.round(percentile(nums, 95)),
    max: Math.round(nums[nums.length - 1]),
  };
}

export function buildBenchEntry({
  sessionId = "",
  item,
  sentence = {},
  settings = {},
  contextUsed = [],
  glossaryMatched = [],
  timings = {},
  provider = null,
  retried = false,
  attemptType = "initial",
}) {
  const now = timings.doneAtMs || Date.now();
  const speechDurationMs = sentence.startS && sentence.speechEndS
    ? Math.max(0, Math.round((sentence.speechEndS - sentence.startS) * 1000))
    : 0;
  const endpointDelayMs = timings.enqueueAtMs && item.speechEndMs
    ? Math.max(0, Math.round(timings.enqueueAtMs - item.speechEndMs))
    : 0;
  const queueWaitMs = timings.fetchStartMs && timings.enqueueAtMs
    ? Math.max(0, Math.round(timings.fetchStartMs - timings.enqueueAtMs))
    : 0;
  const ttftMs = timings.firstTokenAtMs && timings.fetchStartMs
    ? Math.max(0, Math.round(timings.firstTokenAtMs - timings.fetchStartMs))
    : null;

  return {
    v: 1,
    type: "utterance",
    ts: new Date(now).toISOString(),
    sessionId,
    id: item.id,
    order: item.order,
    stream: item.stream,
    speaker: item.speaker,
    speakerTag: sentence.speakerTag || null,
    sonioxModel: settings.sonioxModel || null,
    streamLangSetting: settings.streams?.[item.stream]?.language || sentence.language || null,
    allowForeignTerms: !!settings.allowForeignTerms,
    diarizeRemote: settings.diarizeRemote !== false,
    finalizeReason: sentence.reason || (sentence.isFallback ? "abandon" : "endpoint"),
    sourceLang: item.sourceLang,
    targetLang: item.targetLang,
    sourceText: item.sourceText,
    translatedText: item.translatedText || "",
    provider,
    model: item.model || settings.model || null,
    register: settings.register || "haeyo",
    hasMeetingContext: !!(settings.meetingContext || "").trim(),
    contextCount: contextUsed.length,
    contextUsed: contextUsed.map((c) => ({ speaker: c.speaker || "", src: c.src || "", tgt: c.tgt || "" })),
    glossaryMatched: glossaryMatched.map((g) => ({ ko: g.ko, vi: g.vi })),
    metrics: {
      speechDurationMs,
      endpointDelayMs,
      queueWaitMs,
      ttftMs,
      llmLatencyMs: item.latencyMs || 0,
      totalE2eMs: item.totalMs || 0,
    },
    flags: [...(item.flags || [])],
    missingNumbers: timings.missingNumbers || [],
    retried: !!retried,
    attemptType,
    error: item.error || null,
    humanRef: "",
    qualityScore: null,
    notes: "",
  };
}

export function summarizeBenchLogs(entries = []) {
  const utterances = entries.filter((e) => e && e.type === "utterance");
  const ok = utterances.filter((e) => !e.error && !(e.flags || []).includes("translation_error"));
  const flags = {};
  const reasons = {};
  const byModelMap = new Map();

  for (const e of utterances) {
    for (const f of e.flags || []) flags[f] = (flags[f] || 0) + 1;
    const r = e.finalizeReason || "unknown";
    reasons[r] = (reasons[r] || 0) + 1;
    const m = e.model || "unknown";
    if (!byModelMap.has(m)) byModelMap.set(m, []);
    byModelMap.get(m).push(e);
  }

  const byModel = {};
  for (const [m, list] of byModelMap.entries()) {
    const okList = list.filter((e) => !e.error && !(e.flags || []).includes("translation_error"));
    byModel[m] = {
      total: list.length,
      succeeded: okList.length,
      errors: list.length - okList.length,
      numberMismatches: list.filter((e) => (e.flags || []).includes("number_mismatch")).length,
      ttftMs: metricStats(okList.map((e) => e.metrics?.ttftMs)),
      llmLatencyMs: metricStats(okList.map((e) => e.metrics?.llmLatencyMs)),
      totalE2eMs: metricStats(okList.map((e) => e.metrics?.totalE2eMs)),
    };
  }

  return {
    totalUtterances: utterances.length,
    succeeded: ok.length,
    failed: utterances.length - ok.length,
    retried: utterances.filter((e) => e.retried).length,
    withContext: utterances.filter((e) => (e.contextCount || 0) > 0).length,
    withGlossary: utterances.filter((e) => (e.glossaryMatched?.length || 0) > 0).length,
    flags,
    finalizeReasons: reasons,
    latency: {
      endpointDelayMs: metricStats(utterances.map((e) => e.metrics?.endpointDelayMs)),
      queueWaitMs: metricStats(utterances.map((e) => e.metrics?.queueWaitMs)),
      ttftMs: metricStats(ok.map((e) => e.metrics?.ttftMs)),
      llmLatencyMs: metricStats(ok.map((e) => e.metrics?.llmLatencyMs)),
      totalE2eMs: metricStats(ok.map((e) => e.metrics?.totalE2eMs)),
    },
    byModel,
  };
}

export function formatBenchJsonl(entries = [], extraMeta = {}) {
  // "crosstalk": câu bị bỏ vì là tiếng loa lọt vào micro — giữ trong file để kiểm tra, không tính vào thống kê
  const rows = entries.filter((e) => e && (e.type === "utterance" || e.type === "crosstalk"));
  const summary = {
    v: 1,
    type: "session_summary",
    exportedAt: new Date().toISOString(),
    ...extraMeta,
    summary: summarizeBenchLogs(rows),
  };
  return [JSON.stringify(summary), ...rows.map((e) => JSON.stringify(e))].join("\n") + "\n";
}

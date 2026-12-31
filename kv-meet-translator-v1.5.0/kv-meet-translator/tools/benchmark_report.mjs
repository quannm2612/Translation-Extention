#!/usr/bin/env node
/*
 * tools/benchmark_report.mjs — Công cụ đọc file log `.jsonl` xuất từ KV Meet Translator,
 * tổng hợp bảng so sánh độ trễ (Endpoint, TTFT, LLM, Tổng E2E p50/p90/p95) theo từng model,
 * tỉ lệ lỗi / lệch số / cắt câu chưa trọn, và liệt kê các câu cần người dùng đối chiếu.
 *
 * Cách chạy:
 *   node tools/benchmark_report.mjs <duong-dan-file.jsonl> [--markdown]
 */
import fs from "node:fs";
import { summarizeBenchLogs } from "../core/bench_log.js";

export function analyzeJsonlText(jsonlText) {
  const entries = [];
  const parseErrors = [];
  const lines = String(jsonlText || "").split(/\r?\n/);
  lines.forEach((line, idx) => {
    const t = line.trim();
    if (!t) return;
    try {
      const obj = JSON.parse(t);
      if (obj && obj.type === "utterance") entries.push(obj);
    } catch (err) {
      parseErrors.push(`Dòng ${idx + 1}: ${err.message}`);
    }
  });
  const summary = summarizeBenchLogs(entries);
  const flagged = entries.filter((e) =>
    e.error ||
    (e.flags || []).includes("number_mismatch") ||
    (e.flags || []).includes("incomplete") ||
    e.attemptType === "manual_retry",
  );
  // Gom các câu được bấm "↻ Dịch lại" nhiều lần (cùng id) để so sánh A/B giữa các model
  const byId = new Map();
  for (const e of entries) {
    if (!byId.has(e.id)) byId.set(e.id, []);
    byId.get(e.id).push(e);
  }
  const abPairs = [...byId.values()].filter((list) => list.length > 1);
  return { entries, parseErrors, summary, flagged, abPairs };
}

export function renderMarkdownReport(report) {
  const { summary: s, flagged, abPairs, parseErrors } = report;
  const lines = [
    "# Báo cáo Benchmark & Đối chiếu Dịch thuật — KV Meet Translator",
    "",
    `- **Tổng lượt dịch:** ${s.totalUtterances} (Thành công: ${s.succeeded} · Lỗi: ${s.failed} · Thử lại: ${s.retried})`,
    `- **Tỉ lệ có ngữ cảnh hội thoại:** ${s.totalUtterances ? Math.round((s.withContext / s.totalUtterances) * 100) : 0}% (${s.withContext}/${s.totalUtterances})`,
    `- **Tỉ lệ khớp từ khóa Glossary:** ${s.totalUtterances ? Math.round((s.withGlossary / s.totalUtterances) * 100) : 0}% (${s.withGlossary}/${s.totalUtterances})`,
    `- **Lý do chốt câu STT:** ${Object.entries(s.finalizeReasons).map(([k, v]) => `${k}=${v}`).join(", ") || "–"}`,
    `- **Cờ cảnh báo:** ${Object.entries(s.flags).map(([k, v]) => `${k}=${v}`).join(", ") || "không có"}`,
    "",
    "## 1. Bảng so sánh theo Model (ms)",
    "",
    "| Model | Số câu (OK/Tổng) | Lệch số | TTFT p50 / p95 | LLM p50 / p95 | Tổng E2E p50 / p95 |",
    "|---|---:|---:|---:|---:|---:|",
  ];
  for (const [model, m] of Object.entries(s.byModel)) {
    lines.push(
      `| \`${model}\` | ${m.succeeded}/${m.total} | ${m.numberMismatches} | ${m.ttftMs.p50 ?? "–"} / ${m.ttftMs.p95 ?? "–"} | ${m.llmLatencyMs.p50 ?? "–"} / ${m.llmLatencyMs.p95 ?? "–"} | ${m.totalE2eMs.p50 ?? "–"} / ${m.totalE2eMs.p95 ?? "–"} |`,
    );
  }
  if (abPairs.length) {
    lines.push("", `## 2. So sánh A/B các câu dịch lại (${abPairs.length} câu)`, "");
    for (const group of abPairs.slice(0, 20)) {
      lines.push(`- **${group[0].speaker}** (\`${group[0].sourceLang}→${group[0].targetLang}\`): ${group[0].sourceText}`);
      for (const attempt of group) {
        lines.push(`  - \`[${attempt.model} · ${attempt.attemptType} · E2E ${attempt.metrics?.totalE2eMs ?? "–"}ms]\`: ${attempt.translatedText || `(Lỗi: ${attempt.error})`}`);
      }
    }
  }
  if (flagged.length) {
    lines.push("", `## 3. Các câu cần đối chiếu (${flagged.length} câu có cảnh báo / lỗi)`, "");
    for (const e of flagged.slice(0, 30)) {
      const tag = [...(e.flags || []), e.error ? `error:${e.error}` : ""].filter(Boolean).join(", ");
      lines.push(`- **[${e.id}] ${e.speaker}** (\`${e.model}\` · ${tag}): ${e.sourceText}`);
      lines.push(`  - Dịch: ${e.translatedText || "_(trống)_"}`);
      if (e.missingNumbers?.length) lines.push(`  - Số thiếu/lệch: \`${e.missingNumbers.join(", ")}\``);
    }
  }
  if (parseErrors.length) {
    lines.push("", "## Cảnh báo đọc file", ...parseErrors.map((e) => `- ${e}`));
  }
  return lines.join("\n") + "\n";
}

// Chạy trực tiếp từ CLI
if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("benchmark_report.mjs")) {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error("Cách dùng: node tools/benchmark_report.mjs <file.jsonl>");
    process.exit(1);
  }
  const text = fs.readFileSync(filePath, "utf8");
  const report = analyzeJsonlText(text);
  process.stdout.write(renderMarkdownReport(report));
}

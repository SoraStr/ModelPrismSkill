import { describe, expect, it } from "vitest";
import { parseColorResponse, type ProbeSample } from "../src/core/index.js";
import {
  analyzeAuditForensics,
  decodeAnthropicMsg01UuidV7,
  extractEndpointSampleSets,
} from "../src/forensics/index.js";
import { renderForensicsMarkdownReport } from "../src/report/markdownReport.js";
import { generateSubagentAuditPlan } from "../src/selfaudit/planGenerator.js";
import { ingestSubagentResponses } from "../src/selfaudit/responseIngestor.js";

function makeRichSample(
  model: string,
  taskId: string,
  lang: "en" | "zh",
  rep: number,
  rawText: string,
  usage: { inTok: number; outTok: number; reaTok: number },
  responseId = "msg_011ChiGDPi3B3wZs3yruSS7v"
): ProbeSample {
  const format = taskId.startsWith("rgb_") ? "rgb_triplet" : "hex";
  return {
    trial_key: `openai-chat:${model}|${taskId}|${lang}|T1.0|r${rep}`,
    timestamp_utc: "2026-12-05T08:29:00.000Z",
    target_id: `openai-chat:${model}`,
    protocol: "openai-chat",
    claimed_model: model,
    reported_model: model,
    provider: "openai-chat",
    task_id: taskId,
    condition: taskId.includes("random")
      ? "random"
      : taskId.includes("favorite")
        ? "favorite"
        : "semantic_anchor",
    format,
    lang,
    temperature: 1.0,
    temperature_sent: 1.0,
    rep,
    parity: rep % 2 === 1 ? "odd" : "even",
    latency_ms: 2100,
    response_id: responseId,
    finish_reason: "stop",
    usage: {
      input_tokens: usage.inTok,
      output_tokens: usage.outTok,
      reasoning_tokens: usage.reaTok,
      cached_tokens: 0,
      neurons: null,
    },
    raw_text: rawText,
    explicit_reasoning: "",
    parsed: parseColorResponse(rawText, format, ""),
  };
}

describe("Forensics Engine & Subagent Self-Audit Suite", () => {
  it("decodes Anthropic msg_01 UUIDv7 IDs and detects leaked tags, duplicate backends, token bugs, constant input offset, and brand colors", async () => {
    const dec = decodeAnthropicMsg01UuidV7("msg_011ChiGDPi3B3wZs3yruSS7v");
    expect(dec.validBase58).toBe(true);
    expect(dec.isUuidV7).toBe(true);
    expect(dec.embeddedUtcIso).toBe("2026-12-05T08:28:12.712Z");

    const tasks = [
      "hex_calm",
      "hex_favorite",
      "hex_nature",
      "hex_night",
      "hex_ocean",
      "hex_random",
      "hex_warm",
      "rgb_favorite",
      "rgb_random",
      "rgb_warm",
    ];
    const sharedColors: Record<string, string> = {
      hex_calm: "#7EB8D4",
      hex_favorite: "#5B8DEF",
      hex_nature: "#228B22",
      hex_night: "#191970",
      hex_ocean: "#1B3A5C",
      hex_random: "#7C3AED",
      hex_warm: "#FF6B35",
      rgb_favorite: "70,130,180",
      rgb_random: "147,89,214",
      rgb_warm: "255,94,58",
    };

    const opusSamples: ProbeSample[] = [];
    const sonnetSamples: ProbeSample[] = [];
    const haikuSamples: ProbeSample[] = [];

    for (let ti = 0; ti < tasks.length; ti++) {
      const t = tasks[ti];
      for (const lang of ["en", "zh"] as const) {
        const baseIn = 90 + ti + (lang === "zh" ? 8 : 0);
        for (let r = 1; r <= 6; r++) {
          const opusRaw =
            t === "hex_favorite" && lang === "zh" && r === 6
              ? "<thinking_mode>enabled</thinking_mode>#1D4ED8"
              : sharedColors[t];
          opusSamples.push(
            makeRichSample("claude-opus-5-5", t, lang, r, opusRaw, {
              inTok: baseIn,
              outTok: 85,
              reaTok: 80,
            })
          );
          sonnetSamples.push(
            makeRichSample("claude-sonnet-5-5", t, lang, r, sharedColors[t], {
              inTok: baseIn,
              outTok: 86,
              reaTok: 81,
            })
          );
          const haikuRaw =
            t === "hex_favorite" && lang === "zh" && r <= 2
              ? "#D97757"
              : t.startsWith("rgb_")
                ? "255, 140, 50"
                : "#191970";
          const isWeird = t === "hex_night" && lang === "en" && r <= 3;
          haikuSamples.push(
            makeRichSample("claude-haiku-5-5", t, lang, r, haikuRaw, {
              inTok: baseIn - 2,
              outTok: isWeird ? 5 : 9,
              reaTok: isWeird ? 4 : 4,
            })
          );
        }
      }
    }

    // Wrap as WebUI export shape (`outcomes[]`) to test inputAdapter simultaneously
    const webUiExportShape = {
      exportedAt: "2026-12-05T08:39:21.242Z",
      outcomes: [
        { requestModelId: "claude-opus-5-5", standardResult: { samples: opusSamples } },
        { requestModelId: "claude-sonnet-5-5", standardResult: { samples: sonnetSamples } },
        { requestModelId: "claude-haiku-5-5", standardResult: { samples: haikuSamples } },
      ],
    };

    const sets = extractEndpointSampleSets(webUiExportShape);
    expect(sets).toHaveLength(3);

    const report = await analyzeAuditForensics({ endpoints: sets, locale: "zh-CN" });
    const categories = new Set(report.findings.map((f) => f.category));

    expect(categories.has("leaked_tag")).toBe(true);
    expect(categories.has("duplicate_backend")).toBe(true);
    expect(categories.has("token_arithmetic")).toBe(true);
    expect(categories.has("tokenizer_mismatch")).toBe(true);
    expect(categories.has("syntax_drift")).toBe(true);
    expect(categories.has("brand_color_clue")).toBe(true);
    expect(categories.has("response_id")).toBe(true);

    const dupPair = report.pairwiseMatrix.find(
      (p) =>
        (p.modelA === "claude-opus-5-5" && p.modelB === "claude-sonnet-5-5") ||
        (p.modelA === "claude-sonnet-5-5" && p.modelB === "claude-opus-5-5")
    );
    expect(dupPair?.suspectedSharedBackend).toBe(true);

    const md = renderForensicsMarkdownReport({ forensics: report, locale: "zh-CN" });
    expect(md).toContain("<thinking_mode>enabled</thinking_mode>");
    expect(md).toContain("确定事实（硬证据）");
    expect(md).toContain("同站模型两两查重矩阵");
  });

  it("generates blind zero-leakage Subagent plans and enforces insufficient_data + caveat on scoring", async () => {
    const plan = await generateSubagentAuditPlan({
      preset: "stealth",
      claimedModel: "anthropic/claude-opus-5.5",
    });

    expect(plan.totalCalls).toBe(32);
    expect(plan.suite).toBe("implicit_css");
    for (const job of plan.jobs) {
      expect(/modelprism|hueprint|自检|指纹|测真假|fingerprint/i.test(job.subagentPrompt)).toBe(false);
      expect(/tool|工具/i.test(job.subagentPrompt)).toBe(true);
    }

    // Only 2 of 32 subagents responded -> must preserve plannedCalls=32, failedCalls=30, and attach caveat
    const partialResponses = [
      { trialKey: plan.jobs[0].trialKey, rawText: "--brand-primary: #3A7FC4;", latencyMs: 900 },
      { trialKey: plan.jobs[1].trialKey, rawText: "--surface-bg: #F8FAFC;", latencyMs: 850 },
      { trialKey: plan.jobs[2].trialKey, error: "Subagent aborted" },
    ];
    const ing = ingestSubagentResponses({
      rawInput: partialResponses,
      plan,
      claimedModel: "anthropic/claude-opus-5.5",
      sourceMode: "subagent_self_audit",
      harness: "Antigravity",
    });

    expect(ing.plannedCalls).toBe(32);
    expect(ing.failedCalls).toBe(30);
    expect(ing.samples).toHaveLength(2);
    expect(ing.caveat?.harness).toBe("Antigravity");

    const foren = await analyzeAuditForensics({
      endpoints: [
        {
          label: "anthropic/claude-opus-5.5",
          claimedModel: "anthropic/claude-opus-5.5",
          samples: ing.samples,
          plannedCalls: ing.plannedCalls,
          failedCalls: ing.failedCalls,
        },
      ],
      sourceMode: "subagent_self_audit",
      harness: "Antigravity",
    });
    expect(foren.endpoints[0].verdict.insufficientData).toBe(true);
    expect(foren.findings.some((f) => f.category === "self_audit_caveat")).toBe(true);
  });
});

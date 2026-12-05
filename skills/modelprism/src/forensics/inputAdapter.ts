import { parseColorResponse, type ProbeSample, type VerificationReport } from "../core/index.js";
import type { EndpointSampleSet } from "./types.js";

function normalizeSamples(rawList: unknown[]): ProbeSample[] {
  const out: ProbeSample[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const s = item as Partial<ProbeSample>;
    if (!s.task_id || !s.lang || !s.format) continue;
    const rawText = typeof s.raw_text === "string" ? s.raw_text : "";
    const explicitReasoning = typeof s.explicit_reasoning === "string" ? s.explicit_reasoning : "";
    const parsed =
      s.parsed && typeof s.parsed === "object" && typeof s.parsed.status === "string"
        ? s.parsed
        : parseColorResponse(rawText, s.format, explicitReasoning);
    out.push({
      trial_key: s.trial_key ?? `${s.claimed_model ?? "model"}|${s.task_id}|${s.lang}|T${s.temperature ?? 1}|r${s.rep ?? 1}`,
      timestamp_utc: s.timestamp_utc ?? new Date().toISOString(),
      target_id: s.target_id ?? `${s.protocol ?? "unknown"}:${s.claimed_model ?? "unknown"}`,
      protocol: s.protocol ?? "unknown",
      claimed_model: s.claimed_model ?? "unknown",
      reported_model: s.reported_model ?? s.claimed_model ?? "unknown",
      provider: s.provider ?? "unknown",
      task_id: s.task_id,
      condition: s.condition ?? (s.task_id.startsWith("imp_") ? "implicit_ui" : "semantic_anchor"),
      format: s.format,
      lang: s.lang,
      temperature: typeof s.temperature === "number" ? s.temperature : 1.0,
      temperature_sent: s.temperature_sent ?? null,
      rep: typeof s.rep === "number" ? s.rep : 1,
      parity: s.parity ?? ((s.rep ?? 1) % 2 === 1 ? "odd" : "even"),
      latency_ms: typeof s.latency_ms === "number" ? s.latency_ms : 0,
      response_id: s.response_id ?? null,
      finish_reason: s.finish_reason ?? null,
      usage: s.usage ?? {
        input_tokens: null,
        output_tokens: null,
        reasoning_tokens: null,
        cached_tokens: null,
        neurons: null,
      },
      ...(s.anthropic_telemetry ? { anthropic_telemetry: s.anthropic_telemetry } : {}),
      raw_text: rawText,
      explicit_reasoning: explicitReasoning,
      parsed,
    });
  }
  return out;
}

/**
 * Adapt any ModelPrism WebUI export (`hueprint-site-audit-*.json`), Skill CLI `audit`/`check`/`compare`/`score`
 * output, or bare `ProbeSample[]` array into uniform `EndpointSampleSet[]` for offline forensics.
 */
export function extractEndpointSampleSets(rawData: unknown): EndpointSampleSet[] {
  if (!rawData) return [];

  // Case 1: Bare ProbeSample[] array -> group by claimed_model
  if (Array.isArray(rawData)) {
    const samples = normalizeSamples(rawData);
    const byModel = new Map<string, ProbeSample[]>();
    for (const s of samples) {
      const key = s.claimed_model || s.target_id || "unknown";
      if (!byModel.has(key)) byModel.set(key, []);
      byModel.get(key)!.push(s);
    }
    return Array.from(byModel.entries()).map(([label, list]) => ({
      label,
      claimedModel: label,
      samples: list,
      plannedCalls: list.length,
      failedCalls: 0,
    }));
  }

  if (typeof rawData !== "object") return [];
  const root = rawData as Record<string, unknown>;

  // Case 2: ModelPrism WebUI `hueprint-site-audit-*.json` (`outcomes[]`)
  if (Array.isArray(root.outcomes)) {
    const sets: EndpointSampleSet[] = [];
    for (const rawOutcome of root.outcomes) {
      if (!rawOutcome || typeof rawOutcome !== "object") continue;
      const o = rawOutcome as Record<string, unknown>;
      const stdRes = o.standardResult as Record<string, unknown> | undefined;
      const stealthRes = o.stealthResult as Record<string, unknown> | undefined;
      const stdSamples = Array.isArray(stdRes?.samples) ? normalizeSamples(stdRes.samples) : [];
      const stealthSamples = Array.isArray(stealthRes?.samples)
        ? normalizeSamples(stealthRes.samples)
        : [];
      const merged = [...stdSamples, ...stealthSamples];
      if (merged.length === 0) continue;
      const plan = o.plan as Record<string, unknown> | undefined;
      const reqId =
        (typeof o.requestModelId === "string" && o.requestModelId) ||
        merged[0]?.claimed_model ||
        "unknown";
      const claimed =
        (typeof plan?.claimedModelId === "string" && plan.claimedModelId) ||
        reqId;
      const existingReport = (o.standardReport ?? null) as VerificationReport | null;
      sets.push({
        label: reqId,
        claimedModel: claimed,
        samples: merged,
        plannedCalls: existingReport?.queryStats?.plannedCalls ?? merged.length,
        failedCalls: existingReport?.queryStats?.failedCalls ?? 0,
        existingReport,
      });
    }
    if (sets.length > 0) return sets;
  }

  // Case 3: Skill CLI `audit` JSON (`endpoints[]`)
  if (Array.isArray(root.endpoints)) {
    const sets: EndpointSampleSet[] = [];
    for (const rawEp of root.endpoints) {
      if (!rawEp || typeof rawEp !== "object") continue;
      const e = rawEp as Record<string, unknown>;
      const samples = Array.isArray(e.samples) ? normalizeSamples(e.samples) : [];
      if (samples.length === 0) continue;
      const label =
        (typeof e.requestModelId === "string" && e.requestModelId) ||
        (typeof e.label === "string" && e.label) ||
        (typeof e.model === "string" && e.model) ||
        samples[0]?.claimed_model ||
        "unknown";
      const claimed =
        (typeof e.claimedModel === "string" && e.claimedModel) || label;
      sets.push({
        label,
        claimedModel: claimed,
        samples,
        plannedCalls: typeof e.plannedCalls === "number" ? e.plannedCalls : samples.length,
        failedCalls: typeof e.failedCalls === "number" ? e.failedCalls : 0,
        existingReport: (e.report ?? null) as VerificationReport | null,
      });
    }
    if (sets.length > 0) return sets;
  }

  // Case 4: Skill CLI `compare` / `score-compare` JSON (`samplesA` & `samplesB`)
  if (Array.isArray(root.samplesA) || Array.isArray(root.samplesB)) {
    const sets: EndpointSampleSet[] = [];
    const sA = Array.isArray(root.samplesA) ? normalizeSamples(root.samplesA) : [];
    const sB = Array.isArray(root.samplesB) ? normalizeSamples(root.samplesB) : [];
    if (sA.length > 0) {
      const labelA =
        (typeof root.labelA === "string" && root.labelA) ||
        sA[0]?.claimed_model ||
        "endpoint-A";
      sets.push({ label: labelA, claimedModel: sA[0]?.claimed_model || labelA, samples: sA });
    }
    if (sB.length > 0) {
      const labelB =
        (typeof root.labelB === "string" && root.labelB) ||
        sB[0]?.claimed_model ||
        "endpoint-B";
      sets.push({ label: labelB, claimedModel: sB[0]?.claimed_model || labelB, samples: sB });
    }
    if (sets.length > 0) return sets;
  }

  // Case 5: Single `check` / `score` JSON (`samples[]` + optional `report`)
  if (Array.isArray(root.samples)) {
    const samples = normalizeSamples(root.samples);
    if (samples.length > 0) {
      const rep = (root.report ?? null) as VerificationReport | null;
      const label =
        (typeof root.model === "string" && root.model) ||
        (typeof root.claimedModel === "string" && root.claimedModel) ||
        samples[0]?.claimed_model ||
        "unknown";
      const claimed =
        (typeof root.claimedModel === "string" && root.claimedModel) ||
        rep?.claimedModelInput ||
        label;
      return [
        {
          label,
          claimedModel: claimed,
          samples,
          plannedCalls:
            typeof root.plannedCalls === "number"
              ? root.plannedCalls
              : rep?.queryStats?.plannedCalls ?? samples.length,
          failedCalls:
            typeof root.failedCalls === "number"
              ? root.failedCalls
              : rep?.queryStats?.failedCalls ?? 0,
          existingReport: rep,
        },
      ];
    }
  }

  return [];
}

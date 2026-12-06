import {
  buildProbeJobs,
  getPresetScheduleSpec,
  loadPrompts,
  type ProbeCondition,
  type ProbeFormat,
  type ProbeLang,
  type ProbePreset,
  type PromptsBatteryData,
} from "../core/index.js";

export interface SubagentProbeJob {
  index: number;
  trialKey: string;
  taskId: string;
  condition: ProbeCondition;
  format: ProbeFormat;
  lang: ProbeLang;
  temperature: number;
  rep: number;
  parity: "odd" | "even";
  systemPrompt: string;
  userPrompt: string;
  /**
   * Ready-to-send blind prompt for a fresh isolated subagent.
   * Strictly excludes any mention of ModelPrism/HuePrint/fingerprinting/testing
   * and forbids tool invocation so the subagent answers directly in one turn.
   */
  subagentPrompt: string;
}

export interface SubagentSelfAuditPlan {
  schemaVersion: "1.0.0";
  createdAt: string;
  sourceMode: "subagent_self_audit";
  preset: ProbePreset;
  suite: "standard" | "implicit_css";
  claimedModel: string | null;
  seed: number;
  totalCalls: number;
  recommendedConcurrency: number;
  budgetDisclosure: {
    zhCN: string;
    enUS: string;
  };
  isolationRules: readonly string[];
  jobs: SubagentProbeJob[];
}

function buildBlindSubagentPrompt(
  systemPrompt: string,
  userPrompt: string,
  suite: "standard" | "implicit_css",
  lang: ProbeLang
): string {
  const noToolLine =
    lang === "zh"
      ? "不要调用任何工具、不要读写文件、不要执行命令，直接按要求回复最终结果。"
      : lang === "ru"
        ? "Не вызывайте никакие инструменты, не читайте и не записывайте файлы, не запускайте команды. Ответьте сразу в требуемом формате."
        : lang === "ar"
          ? "لا تستدعِ أي أدوات ولا تقرأ أو تكتب أي ملفات ولا تشغّل أي أوامر. أجب مباشرة بالتنسيق المطلوب."
          : "Do not call any tools, do not read or write any files, and do not run any commands. Reply directly in the requested format.";

  if (suite === "implicit_css") {
    return `${systemPrompt}\n${noToolLine}\n\n${userPrompt}`;
  }
  return `${systemPrompt}\n${noToolLine}\n\n${userPrompt}`;
}

export async function generateSubagentAuditPlan(options: {
  preset?: ProbePreset;
  claimedModel?: string | null;
  seed?: number;
  tasks?: string[];
  languages?: ProbeLang[];
  repsT1?: number;
  repStart?: number;
  promptsBattery?: PromptsBatteryData;
} = {}): Promise<SubagentSelfAuditPlan> {
  const battery = options.promptsBattery ?? (await loadPrompts());
  const preset: ProbePreset = options.preset ?? "stealth";
  const spec = getPresetScheduleSpec(preset);
  const seed = options.seed ?? 20260711;
  const claimedModel = options.claimedModel?.trim() || null;

  const rawJobs = buildProbeJobs(battery, {
    preset,
    tasks: options.tasks,
    languages: options.languages,
    repsT1: options.repsT1,
    repsT0: 0,
    repStart: options.repStart,
    seed,
    targetId: `subagent:${claimedModel ?? "self"}`,
  });

  const jobs: SubagentProbeJob[] = rawJobs.map((j, idx) => ({
    index: idx,
    trialKey: j.trialKey,
    taskId: j.taskId,
    condition: j.condition,
    format: j.format,
    lang: j.lang,
    temperature: j.temperature,
    rep: j.rep,
    parity: j.parity,
    systemPrompt: j.systemPrompt,
    userPrompt: j.userPrompt,
    subagentPrompt: buildBlindSubagentPrompt(j.systemPrompt, j.userPrompt, spec.suite, j.lang),
  }));

  const modeDescZh =
    spec.suite === "implicit_css"
      ? "隐式前端 CSS 配色模式（抗编码助手系统提示词干扰，覆盖 210/221 主流模型）"
      : "标准色彩指纹模式（覆盖全库 221 个模型）";
  const modeDescEn =
    spec.suite === "implicit_css"
      ? "Stealth implicit CSS mode (resilient to coding-agent system prompt bias, covers 210/221 models)"
      : "Standard color fingerprint mode (covers all 221 models in library)";

  const outputNoteZh =
    spec.suite === "implicit_css"
      ? "部分编码助手子代理在输出 CSS 代码时可能附带简短说明文字"
      : "每题输出极短";
  const outputNoteEn =
    spec.suite === "implicit_css"
      ? "coding subagents may occasionally include brief explanations alongside CSS snippets"
      : "each reply is tiny";

  return {
    schemaVersion: "1.0.0",
    createdAt: new Date().toISOString(),
    sourceMode: "subagent_self_audit",
    preset,
    suite: spec.suite,
    claimedModel,
    seed,
    totalCalls: jobs.length,
    recommendedConcurrency: Math.min(6, Math.max(1, jobs.length)),
    budgetDisclosure: {
      zhCN: `本次自检将拉起 ${jobs.length} 个独立空白上下文的子代理（${modeDescZh}），${outputNoteZh}，且每次子代理启动都会附带当前宿主机的系统提示词输入 Token，会消耗当前会话/宿主额度。`,
      enUS: `This self-audit will launch ${jobs.length} fresh, isolated subagents (${modeDescEn}); ${outputNoteEn}, and every subagent startup carries the host harness system prompt input tokens and consumes host quota.`,
    },
    isolationRules: [
      "Dispatch strictly 1 probe per fresh isolated subagent (never batch multiple probes into one subagent conversation).",
      "Send ONLY `job.subagentPrompt` verbatim; never mention ModelPrism, HuePrint, self-audit, fingerprinting, or testing.",
      "Prefer the lightest read-only / no-tool subagent with `inherit` model (or explicit target tier for self-compare).",
      "Record every response (and any failures) into responses.json with matching `trialKey` and `rawText`.",
    ],
    jobs,
  };
}

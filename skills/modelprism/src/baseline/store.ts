import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import {
  loadReferenceLibrary,
  mergeCustomBaselines,
  type ReferenceCell,
  type ReferenceLibraryData,
  type ReferenceModel,
} from "../core/index.js";

const VALID_BASELINE_ID_RE = /^[a-zA-Z0-9._/@:-]{1,128}$/;

export function resolveBaselinesFilePath(explicitPath?: string): string {
  const fromArg = explicitPath?.trim();
  if (fromArg) return resolve(fromArg);
  const fromEnv = process.env.MODELPRISM_BASELINES_FILE?.trim();
  if (fromEnv) return resolve(fromEnv);
  return resolve(homedir(), ".modelprism-skill", "baselines.json");
}

function validateBaselineId(id: string): string {
  const clean = id.trim();
  if (!clean || !VALID_BASELINE_ID_RE.test(clean) || clean.includes("..")) {
    throw new Error(
      `Invalid baseline model ID "${id}". Use 1-128 chars from [a-zA-Z0-9._/@:-] without "..".`
    );
  }
  return clean;
}

export function loadCustomBaselines(explicitPath?: string): ReferenceModel[] {
  const filePath = resolveBaselinesFilePath(explicitPath);
  if (!existsSync(filePath)) return [];
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as { models?: ReferenceModel[] } | ReferenceModel[];
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray(parsed.models)
        ? parsed.models
        : [];
    return list.filter(
      (m): m is ReferenceModel =>
        Boolean(m) &&
        typeof m === "object" &&
        typeof m.id === "string" &&
        m.id.trim().length > 0 &&
        typeof m.cells === "object" &&
        m.cells !== null
    );
  } catch {
    return [];
  }
}

function mergeCellMaps(
  prev: Record<string, ReferenceCell> | undefined,
  next: Record<string, ReferenceCell> | undefined
): Record<string, ReferenceCell> | undefined {
  if (!prev && !next) return undefined;
  const out: Record<string, ReferenceCell> = { ...(prev ?? {}) };
  for (const [ck, cell] of Object.entries(next ?? {})) {
    const old = out[ck];
    if (!old) {
      out[ck] = cell;
    } else {
      const mergedSyntax: Record<string, number> = { ...old.syntaxCounts };
      for (const [sk, sv] of Object.entries(cell.syntaxCounts ?? {})) {
        mergedSyntax[sk] = (mergedSyntax[sk] ?? 0) + sv;
      }
      const mergedBins: Record<string, number> = { ...(old.reasonLenBins ?? {}) };
      for (const [bk, bv] of Object.entries(cell.reasonLenBins ?? {})) {
        mergedBins[bk] = (mergedBins[bk] ?? 0) + bv;
      }
      out[ck] = {
        rgb: [...old.rgb, ...cell.rgb],
        syntaxCounts: mergedSyntax,
        nTotal: (old.nTotal ?? old.rgb.length) + (cell.nTotal ?? cell.rgb.length),
        nValid: (old.nValid ?? old.rgb.length) + (cell.nValid ?? cell.rgb.length),
        reasonLenBins: mergedBins,
      };
    }
  }
  return out;
}

function writeBaselinesAtomic(filePath: string, models: ReferenceModel[]): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const payload = JSON.stringify(
    {
      version: "1.0.0",
      updatedAt: new Date().toISOString(),
      models,
    },
    null,
    2
  );
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
  renameSync(tmpPath, filePath);
}

export function saveCustomBaseline(
  model: ReferenceModel,
  options: { baselinesFile?: string; merge?: boolean } = {}
): { savedModel: ReferenceModel; filePath: string; totalCustom: number } {
  const cleanId = validateBaselineId(model.id);
  const filePath = resolveBaselinesFilePath(options.baselinesFile);
  const existing = loadCustomBaselines(filePath);
  const idx = existing.findIndex((m) => m.id.toLowerCase() === cleanId.toLowerCase());

  let toStore: ReferenceModel = {
    ...model,
    id: cleanId,
    isCustom: true,
  };

  if (idx >= 0 && options.merge) {
    const prev = existing[idx];
    const mergedCells = mergeCellMaps(prev.cells, toStore.cells) ?? {};
    const mergedImplicit = mergeCellMaps(prev.implicitCells, toStore.implicitCells);
    const mergedCot = mergeCellMaps(prev.cotCells, toStore.cotCells);
    toStore = {
      ...prev,
      ...toStore,
      aliases: Array.from(new Set([...(prev.aliases ?? []), ...(toStore.aliases ?? [])])),
      sources: Array.from(new Set([...(prev.sources ?? []), ...(toStore.sources ?? [])])),
      cells: mergedCells,
      cellCount: Object.keys(mergedCells).length,
      ...(mergedImplicit ? { implicitCells: mergedImplicit } : {}),
      ...(mergedCot ? { cotCells: mergedCot } : {}),
    };
  }

  const next = [...existing];
  if (idx >= 0) next[idx] = toStore;
  else next.push(toStore);

  writeBaselinesAtomic(filePath, next);
  return { savedModel: toStore, filePath, totalCustom: next.length };
}

export function deleteCustomBaseline(
  id: string,
  explicitPath?: string
): { deleted: boolean; filePath: string; remaining: number } {
  const cleanId = validateBaselineId(id);
  const filePath = resolveBaselinesFilePath(explicitPath);
  const existing = loadCustomBaselines(filePath);
  const next = existing.filter((m) => m.id.toLowerCase() !== cleanId.toLowerCase());
  const deleted = next.length !== existing.length;
  if (deleted) {
    writeBaselinesAtomic(filePath, next);
  }
  return { deleted, filePath, remaining: next.length };
}

export async function loadMergedReferenceLibrary(
  explicitBaselinesPath?: string
): Promise<{
  library: ReferenceLibraryData;
  customCount: number;
  baselinesFile: string;
}> {
  const baseLib = await loadReferenceLibrary();
  const baselinesFile = resolveBaselinesFilePath(explicitBaselinesPath);
  const customModels = loadCustomBaselines(baselinesFile);
  if (customModels.length === 0) {
    return { library: baseLib, customCount: 0, baselinesFile };
  }
  return {
    library: mergeCustomBaselines(baseLib, customModels),
    customCount: customModels.length,
    baselinesFile,
  };
}

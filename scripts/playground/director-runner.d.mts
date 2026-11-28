export interface CompiledScriptSummary {
  totalOps: number;
  bgChanges: number;
  uniqueBgs: string[];
  bgmChanges: number;
  uniqueBgms: string[];
  sfxCount: number;
  uniqueSfx: string[];
  actorEnterCount: number;
  uniquePortraits: string[];
  actorPoseCount: number;
  actorExitCount: number;
  narrateCount: number;
  sayCount: number;
  locationCount: number;
  decisionCount: number;
  fxCount: number;
}

export function sanitizeForExport<T>(value: T): T;
export function summarizeCompiledScript(script: unknown): CompiledScriptSummary;
export function formatDirectorRunMarkdown(
  run: unknown,
  meta?: Readonly<Record<string, unknown>>,
): string;

export interface PlaygroundExportFileItem {
  file: string;
  sizeKB: number;
  mtimeMs: number;
}

export interface ScanPlaygroundExportOptions {
  maxDepth?: number;
}

export interface NormalizedPlaygroundReplay {
  mode?: string;
  pipelineMode?: string;
  variant?: string;
  exportedAt?: string;
  jsonl?: string;
  playableScript?: { ops: unknown[] };
  script?: { ops: unknown[] };
  abMetrics?: Record<string, unknown> | null;
  qualityMetrics?: Record<string, unknown> | null;
  meta?: Record<string, unknown>;
  [key: string]: unknown;
}

export function scanPlaygroundExportFiles(
  exportsRoot: string,
  options?: ScanPlaygroundExportOptions,
): Promise<PlaygroundExportFileItem[]>;

export function resolvePlaygroundExportPath(exportsRoot: string, relFile: string): string | null;

export function normalizePlaygroundReplayPayload(raw: unknown): NormalizedPlaygroundReplay | null;

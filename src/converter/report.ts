/**
 * conversion-report.json (docs/cask-conversion.md 8.3): every input cask,
 * including skipped and failed ones, so "why is this not in the index?" has a
 * machine-readable answer.
 */

import type { ConversionStatus, ConvertedPackage, ConvertOptions } from './types.js';

export interface ReportPackage {
  token: string;
  id: string;
  status: ConversionStatus;
  version?: string;
  format?: string;
  variant?: string;
  unsupported?: string[];
  reason?: string;
}

export interface ConversionReport {
  generatedAt: string;
  target: { arch: string; macos: string };
  summary: { total: number; ok: number; skipped: number; failed: number };
  packages: ReportPackage[];
}

export function buildReport(
  packages: ConvertedPackage[],
  options: ConvertOptions,
  generatedAt: string,
): ConversionReport {
  const reportPackages: ReportPackage[] = packages.map((entry) => {
    const row: ReportPackage = {
      token: entry.token,
      id: entry.id,
      status: entry.status,
    };
    if (entry.version !== undefined) row.version = entry.version;
    if (entry.format !== undefined && entry.format !== null) row.format = entry.format;
    if (entry.variant !== undefined) row.variant = entry.variant;
    if (entry.unsupported.length > 0) row.unsupported = [...entry.unsupported];
    if (entry.reason !== undefined) row.reason = entry.reason;
    return row;
  });
  const ok = reportPackages.filter((entry) => entry.status === 'ok').length;
  const skipped = reportPackages.filter((entry) => entry.status === 'skipped').length;
  const failed = reportPackages.filter((entry) => entry.status === 'failed').length;
  return {
    generatedAt,
    target: { arch: options.arch, macos: String(options.macos) },
    summary: { total: reportPackages.length, ok, skipped, failed },
    packages: reportPackages,
  };
}

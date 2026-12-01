import type { ValidationCheck } from '../../shared/types';

/** Tolerance for comparing financial totals (SAR). Sub-unit differences arise only from float summation order. */
export const TOLERANCE = 0.05;

export function compare(
  id: string,
  label: string,
  expected: number | null | undefined,
  actual: number | null | undefined,
  source: string,
  opts: { tolerance?: number; relative?: boolean; detail?: string; failStatus?: 'fail' | 'warn' } = {},
): ValidationCheck {
  if (expected == null) {
    return { id, category: 'reconciliation', label, status: 'skipped', source, actual: actual ?? null, detail: opts.detail ?? 'Reference value not found in workbook.' };
  }
  const a = actual ?? 0;
  const diff = a - expected;
  const tol = opts.relative ? Math.abs(expected) * (opts.tolerance ?? 1e-9) + 1e-9 : opts.tolerance ?? TOLERANCE;
  return {
    id,
    category: 'reconciliation',
    label,
    status: Math.abs(diff) <= tol ? 'pass' : opts.failStatus ?? 'fail',
    source,
    expected,
    actual: a,
    difference: diff,
    detail: opts.detail,
  };
}

export class ParseError extends Error {
  constructor(message: string, public readonly checks: ValidationCheck[] = []) {
    super(message);
  }
}

/**
 * Deterministic finance calculators for the assistant (decimal arithmetic via decimal.js — never floating point,
 * never "in the model's head"). Every result returns its inputs and the formula used, so it can be shown on request.
 */
import Decimal from 'decimal.js';
import type { ToolDef } from './tools';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });

const D = (v: unknown, name: string): Decimal => {
  if (typeof v !== 'number' && typeof v !== 'string') throw new Error(`${name} must be a number.`);
  const s = String(v).replace(/,/g, '').trim();
  if (!/^[-+]?\d*\.?\d+(e[-+]?\d+)?$/i.test(s)) throw new Error(`${name} is not a number: ${v}`);
  return new Decimal(s);
};
const list = (v: unknown, name: string): Decimal[] => {
  if (!Array.isArray(v) || !v.length || v.length > 600) throw new Error(`${name} must be a list of 1–600 numbers.`);
  return v.map((x, i) => D(x, `${name}[${i}]`));
};
const out = (x: Decimal, dp = 6) => x.toDecimalPlaces(dp).toString();

export type CalcOp = 'sum' | 'ratio' | 'variance' | 'growth' | 'cagr' | 'npv' | 'irr' | 'dscr' | 'amortisation' | 'fx' | 'average' | 'share';

export function calculate(op: CalcOp, a: Record<string, unknown>): { result: unknown; formula: string; inputs: Record<string, unknown> } {
  switch (op) {
    case 'sum': { const xs = list(a.values, 'values'); return { result: out(xs.reduce((s, x) => s.plus(x), new Decimal(0)), 4), formula: 'Σ values', inputs: { values: a.values } }; }
    case 'average': { const xs = list(a.values, 'values'); return { result: out(xs.reduce((s, x) => s.plus(x), new Decimal(0)).div(xs.length)), formula: 'Σ values ÷ n', inputs: { values: a.values } }; }
    case 'ratio': { const n = D(a.numerator, 'numerator'), d = D(a.denominator, 'denominator'); if (d.isZero()) throw new Error('Denominator is zero.'); return { result: out(n.div(d)), formula: 'numerator ÷ denominator', inputs: { numerator: a.numerator, denominator: a.denominator } }; }
    case 'share': { const p = D(a.part, 'part'), w = D(a.whole, 'whole'); if (w.isZero()) throw new Error('Whole is zero.'); return { result: `${out(p.div(w).times(100), 4)} %`, formula: 'part ÷ whole × 100', inputs: { part: a.part, whole: a.whole } }; }
    case 'variance': {
      const act = D(a.actual, 'actual'), base = D(a.baseline, 'baseline');
      const v = act.minus(base);
      return { result: { variance: out(v, 4), variancePct: base.isZero() ? null : `${out(v.div(base.abs()).times(100), 4)} %` }, formula: 'actual − baseline; (actual − baseline) ÷ |baseline| × 100', inputs: { actual: a.actual, baseline: a.baseline } };
    }
    case 'growth': {
      const cur = D(a.current, 'current'), prev = D(a.previous, 'previous');
      if (prev.isZero()) throw new Error('Previous value is zero.');
      return { result: `${out(cur.minus(prev).div(prev.abs()).times(100), 4)} %`, formula: '(current − previous) ÷ |previous| × 100', inputs: { current: a.current, previous: a.previous } };
    }
    case 'cagr': {
      const s = D(a.start, 'start'), e = D(a.end, 'end'), y = D(a.years, 'years');
      if (s.lte(0) || e.lte(0) || y.lte(0)) throw new Error('Start, end and years must be positive.');
      return { result: `${out(e.div(s).pow(new Decimal(1).div(y)).minus(1).times(100), 4)} %`, formula: '(end ÷ start)^(1 ÷ years) − 1', inputs: { start: a.start, end: a.end, years: a.years } };
    }
    case 'npv': {
      const r = D(a.rate, 'rate'), cfs = list(a.cashflows, 'cashflows');
      // cashflows[0] at t = 0 (not discounted), cashflows[t] discounted by (1+r)^t
      const npv = cfs.reduce((s, cf, t) => s.plus(cf.div(new Decimal(1).plus(r).pow(t))), new Decimal(0));
      return { result: out(npv, 4), formula: 'Σ CFₜ ÷ (1 + rate)^t, t = 0…n (rate as a decimal, e.g. 0.1 = 10 %)', inputs: { rate: a.rate, cashflows: a.cashflows } };
    }
    case 'irr': {
      const cfs = list(a.cashflows, 'cashflows');
      if (!(cfs.some((c) => c.isNeg()) && cfs.some((c) => c.isPos()))) throw new Error('IRR needs at least one negative and one positive cash flow.');
      const f = (r: Decimal) => cfs.reduce((s, cf, t) => s.plus(cf.div(new Decimal(1).plus(r).pow(t))), new Decimal(0));
      // Bisection between -99.99 % and 1000 % (robust, deterministic).
      let lo = new Decimal(-0.9999), hi = new Decimal(10);
      let flo = f(lo), fhi = f(hi);
      if (flo.times(fhi).isPos()) throw new Error('No IRR found between −99.99 % and 1000 %.');
      for (let i = 0; i < 200; i++) {
        const mid = lo.plus(hi).div(2);
        const fm = f(mid);
        if (fm.abs().lt('1e-12')) { lo = hi = mid; break; }
        if (flo.times(fm).isNeg()) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
      }
      void fhi;
      return { result: `${out(lo.plus(hi).div(2).times(100), 4)} %`, formula: 'rate where Σ CFₜ ÷ (1 + rate)^t = 0 (bisection)', inputs: { cashflows: a.cashflows } };
    }
    case 'dscr': {
      const noi = D(a.cashAvailable, 'cashAvailable'), ds = D(a.debtService, 'debtService');
      if (ds.isZero()) throw new Error('Debt service is zero.');
      return { result: out(noi.div(ds), 4), formula: 'cash available for debt service ÷ debt service (principal + interest)', inputs: { cashAvailable: a.cashAvailable, debtService: a.debtService } };
    }
    case 'amortisation': {
      const P = D(a.principal, 'principal'), annual = D(a.annualRate, 'annualRate'), n = D(a.months, 'months');
      if (!n.isInteger() || n.lte(0) || n.gt(600)) throw new Error('months must be a whole number from 1 to 600.');
      const r = annual.div(12);
      const pay = r.isZero() ? P.div(n) : P.times(r).div(new Decimal(1).minus(new Decimal(1).plus(r).pow(n.neg())));
      let bal = P;
      const rows: { month: number; payment: string; interest: string; principal: string; balance: string }[] = [];
      for (let m = 1; m <= n.toNumber(); m++) {
        const interest = bal.times(r).toDecimalPlaces(2);
        let princ = pay.toDecimalPlaces(2).minus(interest);
        if (m === n.toNumber()) princ = bal;
        bal = bal.minus(princ);
        rows.push({ month: m, payment: out(princ.plus(interest), 2), interest: out(interest, 2), principal: out(princ, 2), balance: out(bal, 2) });
      }
      const totalInterest = rows.reduce((s, x) => s.plus(x.interest), new Decimal(0));
      return { result: { monthlyPayment: out(pay, 2), totalInterest: out(totalInterest, 2), schedule: rows.length > 24 ? [...rows.slice(0, 12), ...rows.slice(-12)] : rows }, formula: 'payment = P·r ÷ (1 − (1 + r)^−n), r = annual rate ÷ 12; each month interest = balance × r', inputs: { principal: a.principal, annualRate: a.annualRate, months: a.months } };
    }
    case 'fx': {
      const amt = D(a.amount, 'amount'), rate = D(a.rate, 'rate');
      const from = String(a.from ?? '').toUpperCase(), to = String(a.to ?? '').toUpperCase();
      if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) throw new Error('from and to must be ISO currency codes, e.g. USD, SAR.');
      return { result: `${to} ${out(amt.times(rate), 2)}`, formula: `${from} amount × rate (${to} per 1 ${from}); the rate must come from a source you state`, inputs: { amount: a.amount, from, to, rate: a.rate } };
    }
  }
  throw new Error('Unknown calculation.');
}

const OPS: CalcOp[] = ['sum', 'average', 'ratio', 'share', 'variance', 'growth', 'cagr', 'npv', 'irr', 'dscr', 'amortisation', 'fx'];

export const CALC_TOOLS: ToolDef[] = [
  {
    name: 'calculate',
    description:
      'Exact decimal calculator — use it for EVERY derived figure (never compute in your head). Operations and arguments: ' +
      'sum {values[]}; average {values[]}; ratio {numerator, denominator}; share {part, whole} (→ %); variance {actual, baseline}; ' +
      'growth {current, previous} (→ %); cagr {start, end, years}; npv {rate (decimal), cashflows[] (t=0 first)}; irr {cashflows[]}; ' +
      'dscr {cashAvailable, debtService}; amortisation {principal, annualRate (decimal), months}; fx {amount, from, to, rate} (rate must come from a stated source — the platform has no FX rates). ' +
      'Returns the result, the inputs and the formula.',
    input_schema: {
      type: 'object',
      properties: { op: { type: 'string', enum: OPS }, args: { type: 'object', additionalProperties: true } },
      required: ['op', 'args'],
      additionalProperties: false,
    },
    label: (i) => `Calculating (${String(i.op ?? '')})`,
    run: async (_ctx, i) => {
      try {
        const r = calculate(i.op as CalcOp, (i.args ?? {}) as Record<string, unknown>);
        return { content: JSON.stringify({ calculator: i.op, ...r }) };
      } catch (e) {
        return { content: `Calculation error: ${(e as Error).message}`, isError: true };
      }
    },
  },
];

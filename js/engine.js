// Budget calculation engine

import { db, getSetting } from './db.js';
import { today, isoDate, addDays, diffDays, daysInMonth, cycleForDate, monthlyEquivalent, dailyEquivalent } from './utils.js';

export async function getCurrentCycle() {
  const startDay = (await getSetting('cycleStartDay')) ?? 1;
  return cycleForDate(today(), startDay);
}

export async function getCycleForDate(dateStr) {
  const startDay = (await getSetting('cycleStartDay')) ?? 1;
  return cycleForDate(dateStr, startDay);
}

function inCycle(r, cycleStart, cycleEnd) {
  return r.startDate <= cycleEnd && (r.endDate == null || r.endDate === '4001-01-01' || r.endDate >= cycleStart);
}

// Days the item actually overlaps with the cycle (for pro-rata partial-month items)
function overlapDays(r, cycleStart, cycleEnd) {
  const effStart = r.startDate > cycleStart ? r.startDate : cycleStart;
  const effEnd = (!r.endDate || r.endDate === '4001-01-01' || r.endDate > cycleEnd) ? cycleEnd : r.endDate;
  return Math.max(0, diffDays(effStart, effEnd) + 1);
}

// Pro-rated daily contribution: full daily rate × (active days / cycle days)
function proratedDaily(r, cycleStart, cycleEnd, cycleLen) {
  const overlap = overlapDays(r, cycleStart, cycleEnd);
  return dailyEquivalent(r.amount ?? 0, r.frequency ?? 'monthly', cycleLen) * overlap / cycleLen;
}

const recurringTotal = (rows, cycleStart, cycleEnd, cycleLen) => rows
  .filter(r => inCycle(r, cycleStart, cycleEnd))
  .reduce((sum, r) => sum + proratedDaily(r, cycleStart, cycleEnd, cycleLen), 0);

// The savings target in force on a date (the latest-starting one that covers it).
function savingsTargetOn(targets, d) {
  const live = targets.filter(t => t.startDate <= d && (t.endDate == null || t.endDate >= d || t.endDate === '4001-01-01'));
  if (!live.length) return 0;
  live.sort((a, b) => b.startDate.localeCompare(a.startDate));
  return live[0].amount ?? 0;
}

export async function getSavingsTarget(forDate) {
  return savingsTargetOn(await db.savingsTargets.toArray(), forDate ?? today());
}

// The three small tables every allowance calculation needs. Load once, then
// work out as many cycles as required without further reads.
async function loadBudgetInputs() {
  const [income, expenses, targets] = await Promise.all([
    db.recurringIncome.toArray(), db.recurringExpenses.toArray(), db.savingsTargets.toArray(),
  ]);
  return { income, expenses, targets };
}

function dailyAllowanceFrom({ income, expenses, targets }, cycleStart, cycleEnd) {
  const cycleLen = diffDays(cycleStart, cycleEnd) + 1;
  const monthlyIncome   = recurringTotal(income, cycleStart, cycleEnd, cycleLen) * cycleLen;
  // Pro-rated daily: items active only part of the cycle contribute proportionally
  const dailyExpenses   = recurringTotal(expenses, cycleStart, cycleEnd, cycleLen);
  const monthlyExpenses = dailyExpenses * cycleLen;
  const monthlySavings  = savingsTargetOn(targets, cycleStart);
  const available = monthlyIncome - monthlyExpenses - monthlySavings;
  const dailyAllowance = monthlyIncome / cycleLen - dailyExpenses - monthlySavings / cycleLen;
  return { dailyAllowance, monthlyIncome, monthlyExpenses, monthlySavings, available, cycleLen, dailyExpenses };
}

export async function calcDailyAllowance(cycleStart, cycleEnd) {
  return dailyAllowanceFrom(await loadBudgetInputs(), cycleStart, cycleEnd);
}

const BUDGET_TYPES = new Set(['expense', 'income', 'distributed_expense', 'distributed_income']);

// Filtered after reading, not with Dexie's .filter(): that walks a cursor row by
// row, several times slower than fetching the whole date range in one go.
export async function getVariableTransactions(fromDate, toDate) {
  const rows = await db.transactions.where('date').between(fromDate, toDate, true, true).toArray();
  return rows.filter(t => BUDGET_TYPES.has(t.type));
}

// Rolling balance on each of several dates, from one read of the transactions.
export async function calcRollingBalances(targetDates) {
  if (!targetDates.length) return [];
  const startDay = (await getSetting('cycleStartDay')) ?? 1;
  const cycles = targetDates.map(d => cycleForDate(d, startDay));
  const from = cycles.map(c => c.start).sort()[0];
  const to = [...targetDates].sort().at(-1);
  const [inputs, txns] = await Promise.all([loadBudgetInputs(), getVariableTransactions(from, to)]);
  const byDay = {};
  for (const t of txns) {
    const day = (byDay[t.date] ??= { out: 0, in: 0 });
    if (t.amount < 0) day.out += Math.abs(t.amount);
    else day.in += t.amount;
  }
  return targetDates.map((targetDate, i) => {
    const cycle = cycles[i];
    const { dailyAllowance, monthlyIncome, monthlyExpenses, monthlySavings, available, cycleLen } = dailyAllowanceFrom(inputs, cycle.start, cycle.end);
    const daysElapsed = diffDays(cycle.start, targetDate) + 1;
    const budgetAccrued = dailyAllowance * daysElapsed;
    let variableExpenses = 0, variableIncome = 0;
    for (let d = cycle.start; d <= targetDate; d = addDays(d, 1)) {
      variableExpenses += byDay[d]?.out ?? 0;
      variableIncome += byDay[d]?.in ?? 0;
    }
    return {
      balance: budgetAccrued - variableExpenses + variableIncome,
      dailyAllowance, budgetAccrued, variableExpenses, variableIncome, cycle, daysElapsed, cycleLen,
      monthlyIncome, monthlyExpenses, monthlySavings, available,
    };
  });
}

export async function calcRollingBalance(targetDate) {
  return (await calcRollingBalances([targetDate]))[0];
}

export async function calcProjectedBalances(days = 3) {
  const dates = Array.from({ length: days }, (_, i) => addDays(today(), i));
  return (await calcRollingBalances(dates)).map(({ balance }, i) => ({ date: dates[i], balance }));
}

export function generateDistributionChildren(dist) {
  const children = [];
  let d = dist.startDate;
  const total = dist.totalAmount;
  let dayCount = diffDays(dist.startDate, dist.endDate) + 1;
  if (dayCount < 1) dayCount = 1;
  const daily = total / dayCount;

  while (d <= dist.endDate) {
    children.push({
      date: d,
      amount: dist.isIncome ? daily : -daily,
      categoryId: dist.categoryId,
      note: dist.description,
      type: dist.isIncome ? 'distributed_income' : 'distributed_expense',
      distributionId: dist.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      syncStatus: 'pending',
    });
    d = addDays(d, 1);
  }
  return children;
}

export async function getCycleBreakdown(cycleStart, cycleEnd) {
  const { dailyAllowance, monthlyIncome, monthlyExpenses, monthlySavings, cycleLen, dailyExpenses } = await calcDailyAllowance(cycleStart, cycleEnd);

  const txns = await getVariableTransactions(cycleStart, cycleEnd);
  let variableExpenses = 0;
  let variableIncome = 0;
  let distributionExpenses = 0;
  for (const t of txns) {
    if (t.type === 'distributed_expense') distributionExpenses += Math.abs(t.amount);
    else if (t.type === 'expense') variableExpenses += Math.abs(t.amount);
    else if (t.type === 'income' || t.type === 'distributed_income') variableIncome += t.amount;
  }

  // Use dailyExpenses*cycleLen so this matches calcRollingBalance (e.g. yearly uses amount/365*cycleLen)
  const totalRecurringExpenses = dailyExpenses * cycleLen;
  const totalIncome = monthlyIncome + variableIncome;
  const totalExpenses = totalRecurringExpenses + variableExpenses + distributionExpenses;
  const budgetLeft = totalIncome - totalExpenses - monthlySavings;

  return {
    totalIncome, regularIncome: monthlyIncome, variableIncome,
    totalExpenses, recurringExpenses: totalRecurringExpenses, variableExpenses, distributionExpenses,
    savings: monthlySavings,
    budgetLeft,
    dailyAllowance,
  };
}

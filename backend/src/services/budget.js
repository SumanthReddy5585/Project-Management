// Project budget — confidential: only the project director and administrators may see it
// (permission 'project.financials'). Every caller must check that permission first.
//
// Spent = project hourly rate × hours logged on the project by everyone on the team
// (all logged time, whatever the week's timesheet status). Worked out per person in cents,
// so the per-person costs always add up exactly to the total.
import { prisma } from '../lib/prisma.js';

const cents = (n) => Math.round(n * 100);
const money = (c) => c / 100;

export const BUDGET_METHOD = 'Spent = hourly rate × hours logged on this project by each person. Remaining = budget − spent.';

/** Budget figures for one project, or null when neither a budget nor an hourly rate is set. */
export async function projectBudget(p, { from, to } = {}, db = prisma) {
  const rate = p.hourlyRate == null ? null : Number(p.hourlyRate);
  const amount = p.budgetAmount == null ? null : Number(p.budgetAmount);
  if (rate == null && amount == null) return null;
  const date = from || to ? { date: { ...(from && { gte: new Date(`${from}T00:00:00Z`) }), ...(to && { lte: new Date(`${to}T00:00:00Z`) }) } } : {};
  const rows = await db.timeEntry.groupBy({ by: ['userId'], where: { projectId: p.id, ...date }, _sum: { hours: true } });
  const users = rows.length ? await db.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  const people = rows.map((r) => {
    const hours = Number(r._sum.hours ?? 0);
    return { userId: r.userId, name: names.get(r.userId) ?? 'Former user', hours: Math.round(hours * 100) / 100, costCents: rate == null ? null : cents(hours * rate) };
  }).sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name));
  const hours = Math.round(people.reduce((s, x) => s + x.hours, 0) * 100) / 100;
  const spentCents = rate == null ? null : people.reduce((s, x) => s + x.costCents, 0);
  const spent = spentCents == null ? null : money(spentCents);
  return {
    amount, currency: p.budgetCurrency || null, rate, hours, spent,
    consumed: spent, // kept for older screens
    remaining: amount != null && spent != null ? money(cents(amount) - spentCents) : null,
    usedPct: amount && spent != null ? Math.round((spent / amount) * 1000) / 10 : null,
    people: people.map(({ costCents, ...x }) => ({ ...x, cost: costCents == null ? null : money(costCents) })),
    method: BUDGET_METHOD,
  };
}

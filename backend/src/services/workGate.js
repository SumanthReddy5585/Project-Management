import { prisma } from '../lib/prisma.js';

// Work on a project starts in two steps: the project director approves the plan, then the project
// manager creates the sprints. Until both have happened nobody can start, progress or log time on work.
export const PLAN_MSG = 'Work can start once the project plan is approved by the project director.';
export const SPRINTS_MSG = 'Work can start once the project manager creates the sprints for this project.';

export async function workGate(project, db = prisma) {
  if (!project.planApprovedAt) return PLAN_MSG;
  if (project.status === 'COMPLETED') return null;
  const n = await db.sprint.count({ where: { projectId: project.id } });
  return n ? null : SPRINTS_MSG;
}

/** Prisma filter: projects where work has started (plan approved and sprints created). */
export const workStartedWhere = { planApprovedAt: { not: null }, sprints: { some: {} } };

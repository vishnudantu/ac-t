import type { Prisma } from '@prisma/client'
import { ApiError } from './api'
import { hasRole, type SessionPayload } from './auth'
import { ensureApprovalWorkflow } from './approval-workflow'
import { MAX_REQUEST_ITEMS } from './lifecycle-rules'

export async function validateRequest(tx: Prisma.TransactionClient, data: {
  matchId: string; requesterId: string; assignedToId?: string | null; items: { ticketCategoryId: string }[]
}, session: SessionPayload, excludeId?: string) {
  if (!data.items.length || data.items.length > MAX_REQUEST_ITEMS || new Set(data.items.map(i => i.ticketCategoryId)).size !== data.items.length) {
    throw new ApiError(422, 'Choose valid, distinct ticket categories before submitting')
  }
  const [match, requester, categories] = await Promise.all([
    tx.match.findUnique({ where: { id: data.matchId }, select: { id: true, status: true } }),
    tx.requester.findUnique({ where: { id: data.requesterId }, select: { id: true, isActive: true } }),
    tx.ticketCategory.findMany({ where: { id: { in: data.items.map((item) => item.ticketCategoryId) } }, select: { id: true, matchId: true, isActive: true } }),
  ])
  if (!match || match.status === 'CANCELLED' || match.status === 'COMPLETED') throw new ApiError(422, 'Match is not accepting requests')
  if (!requester?.isActive) throw new ApiError(422, 'Requester is not active')
  if (categories.length !== new Set(data.items.map((item) => item.ticketCategoryId)).size || categories.some((category) => category.matchId !== data.matchId || !category.isActive)) {
    throw new ApiError(422, 'Every category must be active and belong to the selected match')
  }
  if (data.assignedToId) {
    const assignedTo = await tx.user.findUnique({ where: { id: data.assignedToId }, select: { isActive: true } })
    if (!assignedTo?.isActive) throw new ApiError(422, 'Assigned user is not active')
  }
  // Duplicate detection: same requester, match and category in an open request.
  const duplicates = await tx.request.findMany({
    where: {
      id: excludeId ? { not: excludeId } : undefined,
      requesterId: data.requesterId,
      matchId: data.matchId,
      status: { in: ['DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'PARTIALLY_APPROVED'] },
      items: { some: { ticketCategoryId: { in: data.items.map((item) => item.ticketCategoryId) } } },
    },
    select: { id: true, requestNumber: true, status: true, items: { select: { ticketCategoryId: true } } },
    take: 5,
  })
  if (duplicates.length > 0 && !hasRole(session.roles, ['SUPER_ADMIN', 'APPROVAL_AUTHORITY', 'MATCH_ADMIN'])) {
    const list = duplicates.map((duplicate) => duplicate.requestNumber).join(', ')
    throw new ApiError(409, `A similar request already exists for this requester, match and category: ${list}. Review the existing request before submitting another.`)
  }
}

export async function startRequestApproval(tx: Prisma.TransactionClient, matchId: string, requestId: string) {
  const workflow = await ensureApprovalWorkflow(tx, matchId)
  if (!workflow) throw new ApiError(422, 'No active approver role is available for this match. Ask an administrator to configure a workflow.')
  await tx.approvalStep.createMany({ data: workflow.steps.map((step, index) => ({
    requestId,
    workflowId: workflow.id,
    stepDefinitionId: step.id,
    stepOrder: step.stepOrder,
    name: step.name,
    status: index === 0 ? 'IN_PROGRESS' : 'PENDING',
    assignedToId: step.approverUserId,
    assignedRoleId: step.approverRoleId,
    startedAt: index === 0 ? new Date() : null,
    deadlineAt: step.timeoutHours ? new Date(Date.now() + step.timeoutHours * 60 * 60 * 1000) : null,
  })) })
}

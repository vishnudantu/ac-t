import { NextResponse } from 'next/server'
import { ApiError, withApiHandler } from '@/lib/api'
import { hasPermission, hasRole } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { validateRequest, startRequestApproval } from '@/lib/request-submission'

export const POST = withApiHandler<{ params: Promise<{ id: string }> }>(async (_request, session, context) => {
  if (!hasPermission(session.permissions, 'requests:write') && !hasRole(session.roles, 'TICKET_ALLOCATION_OFFICER')) throw new ApiError(403, 'Forbidden')
  const id = (await context?.params)?.id
  if (!id) throw new ApiError(400, 'Request ID required')
  await prisma.$transaction(async tx => {
    const draft = await tx.request.findUnique({ where: { id }, include: { items: true } })
    if (!draft) throw new ApiError(404, 'Request not found')
    if (draft.status !== 'DRAFT') throw new ApiError(409, 'Only a draft can be submitted')
    const claimed = await tx.request.updateMany({
      where: { id, status: 'DRAFT', version: draft.version },
      data: { status: 'UNDER_REVIEW', submittedAt: new Date(), version: { increment: 1 } },
    })
    if (!claimed.count) throw new ApiError(409, 'This draft changed. Reload before submitting.')
    await validateRequest(tx, draft, session, id)
    if (draft.items.some(item => item.requestedQuantity < 1)) throw new ApiError(422, 'Each ticket quantity must be positive')
    await startRequestApproval(tx, draft.matchId, id)
    await tx.auditEvent.create({ data: { userId: session.userId, matchId: draft.matchId, entityType: 'REQUEST',
      entityId: id, action: 'SUBMIT', changedFields: ['status'], oldValues: JSON.stringify({ status: 'DRAFT' }), newValues: JSON.stringify({ status: 'UNDER_REVIEW' }) } })
  })
  return NextResponse.json({ success: true })
})

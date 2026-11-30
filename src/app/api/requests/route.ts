import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { generateRequestNumber } from '@/lib/utils'
import { prisma } from '@/lib/prisma'
import { hasPermission, type SessionPayload } from '@/lib/auth'
import { withApiHandler } from '@/lib/api'
import { requestCreateSchema, requestListQuerySchema } from '@/lib/validation'
import { apiError } from '@/lib/api-core'
import { MAX_REQUEST_ITEMS } from '@/lib/lifecycle-rules'
import { validateRequest, startRequestApproval } from '@/lib/request-submission'

export const GET = withApiHandler(async (request: NextRequest, session: SessionPayload) => {
  if (!hasPermission(session.permissions, 'requests:read')) return apiError('Forbidden', 403)
  const query = requestListQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams))
  const where: Prisma.RequestWhereInput = {
    matchId: query.matchId,
    status: query.status !== 'all' ? query.status : undefined,
    requesterId: query.requesterId,
    assignedToId: query.assignedToId,
    ...(query.search ? { OR: [
      { requestNumber: { contains: query.search, mode: 'insensitive' } },
      { requester: { fullName: { contains: query.search, mode: 'insensitive' } } },
      { requester: { mobileNumber: { contains: query.search } } },
      { requester: { email: { contains: query.search, mode: 'insensitive' } } },
    ] } : {}),
  }
  const [requests, total] = await prisma.$transaction([
    prisma.request.findMany({
      where,
      include: {
        match: { select: { id: true, title: true, matchDate: true } },
        requester: { select: { id: true, fullName: true, mobileNumber: true, email: true, organisation: { select: { name: true } } } },
        createdBy: { select: { id: true, fullName: true } },
        assignedTo: { select: { id: true, fullName: true } },
        items: { include: { ticketCategory: { select: { id: true, name: true, displayName: true } } } },
        _count: { select: { attachments: true, comments: true, approvalSteps: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: query.limit,
      skip: query.offset,
    }),
    prisma.request.count({ where }),
  ])
  return NextResponse.json({ success: true, requests, total })
})

export const POST = withApiHandler(async (request: NextRequest, session: SessionPayload) => {
  if (!hasPermission(session.permissions, 'requests:write')) return apiError('Forbidden', 403)
  const data = requestCreateSchema.parse(await request.json())
  if (data.items.length > MAX_REQUEST_ITEMS) return apiError(`A request cannot contain more than ${MAX_REQUEST_ITEMS} items`, 400)
  if (new Set(data.items.map((item) => item.ticketCategoryId)).size !== data.items.length) {
    return apiError('Duplicate ticket categories are not allowed in a request', 400)
  }
  if (data.assignedToId && !hasPermission(session.permissions, 'requests:assign')) {
    return apiError('You do not have permission to assign requests', 403)
  }
  const created = await prisma.$transaction(async (tx) => {
    await validateRequest(tx, data, session)
    const requestNumber = generateRequestNumber()
    const newRequest = await tx.request.create({
      data: {
        requestNumber,
        matchId: data.matchId,
        requesterId: data.requesterId,
        createdById: session.userId,
        assignedToId: data.assignedToId,
        source: data.source,
        sourceReference: data.sourceReference,
        priority: data.priority,
        protocolClassification: data.protocolClassification,
        status: data.status === 'SUBMITTED' ? 'UNDER_REVIEW' : data.status,
        fulfilmentStatus: 'PENDING',
        requiredDeliveryMethod: data.requiredDeliveryMethod,
        preferredStand: data.preferredStand,
        preferredType: data.preferredType,
        purpose: data.purpose,
        specialInstructions: data.specialInstructions,
        internalNotes: data.internalNotes,
        submittedAt: data.status === 'SUBMITTED' ? new Date() : null,
        totalRequested: data.items.reduce((sum, item) => sum + item.requestedQuantity, 0),
        items: { create: data.items.map((item) => ({ ...item, requesterId: item.requesterId || data.requesterId })) },
      },
      include: { items: { include: { ticketCategory: true } }, requester: true, match: true },
    })
    if (data.status === 'SUBMITTED') await startRequestApproval(tx, data.matchId, newRequest.id)
    await tx.auditEvent.create({ data: {
      userId: session.userId,
      matchId: data.matchId,
      entityType: 'REQUEST',
      entityId: newRequest.id,
      action: data.status === 'SUBMITTED' ? 'SUBMIT' : 'CREATE',
      newValues: JSON.stringify({ requestNumber, status: data.status, totalRequested: newRequest.totalRequested }),
      changedFields: ['requestNumber', 'status', 'totalRequested'],
    } })
    return newRequest
  })
  return NextResponse.json({ success: true, ...created }, { status: 201 })
})

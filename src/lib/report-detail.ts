import { purposeAllocations, purposeBalances } from '@/lib/purpose-balances'
import type { Prisma } from '@prisma/client'
import { inventoryPurposeTotals } from './inventory-purpose'

export const detailViews = ['pools', 'allocations', 'issuances', 'lookup'] as const
export type DetailView = typeof detailViews[number]
export interface DetailTable {
  headers: string[]
  rows: (string | number | null)[][]
}

export async function readReportDetail(tx: Prisma.TransactionClient, view: DetailView, matchId?: string, search = '', category?: string): Promise<DetailTable> {
  if (view === 'lookup') {
    const term = { contains: search.trim().replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const }
    const items = await tx.allocationItem.findMany({
      where: {
        ticketCategory: { displayName: category },
        allocation: { matchId, status: { in: ['CONFIRMED', 'LOCKED'] } },
        status: { in: ['CONFIRMED', 'ISSUED'] },
        OR: search.trim() ? [
          { standName: term }, { blockName: term }, { ticketCategory: { displayName: term } },
          { allocation: { request: { requester: { fullName: term } } } },
        ] : undefined,
      },
      select: {
        allocation: { select: { match: { select: { title: true } }, request: { select: {
          requestNumber: true, preferredType: true, requester: { select: { fullName: true } },
        } } } },
        ticketCategory: { select: { displayName: true } }, standName: true, blockName: true, quantity: true, ticketPurpose: true,
        issuances: { where: { status: 'ISSUED' }, select: { quantity: true } },
      },
      orderBy: [{ standName: 'asc' }, { id: 'asc' }],
    })
    return {
      headers: ['Allocated to', 'Match', 'Request', 'Category', 'Stand', 'Block', 'Allocated', 'Issued', 'Remaining to issue', 'Ticket purpose'],
      rows: items.map(item => {
        const issued = item.issuances.reduce((sum, issuance) => sum + issuance.quantity, 0)
        const { match, request } = item.allocation
        return [request.requester.fullName, match.title, request.requestNumber, item.ticketCategory.displayName,
          item.standName, item.blockName, item.quantity, issued, item.quantity - issued, item.ticketPurpose ?? request.preferredType]
      }),
    }
  }
  if (view === 'pools') {
    const pools = await tx.inventoryPool.findMany({
      where: { matchId }, include: { allocations: purposeAllocations, match: { select: { title: true } }, ticketCategory: { select: { displayName: true } } },
      orderBy: [{ matchId: 'asc' }, { standName: 'asc' }, { id: 'asc' }],
    })
    return {
      headers: ['Match', 'Category', 'Stand', 'Block', 'Gate', 'Format', 'Pool purpose', 'Pricing unit', 'Face value (INR)', 'Total', 'Complimentary stock', 'Purchase stock', 'Unclassified stock', 'Available', 'Reserved', 'Allocated unissued', 'Issued', 'Returned', 'Void', 'Complimentary available', 'Purchase available', 'Complimentary issued', 'Purchase issued'],
      rows: pools.map(p => {
        const split = inventoryPurposeTotals(p)
        const balance = purposeBalances(p)
        return [p.match.title, p.ticketCategory.displayName, p.standName, p.blockName, p.gateName, p.ticketFormat,
          p.ticketPurpose, p.pricingUnit, p.faceValue === null ? null : Number(p.faceValue), p.totalQuantity,
          split.complimentary, split.purchase, split.unclassified, p.availableQuantity, p.reservedQuantity,
          p.allocatedQuantity - p.issuedQuantity, p.issuedQuantity, p.returnedQuantity, p.voidQuantity, balance.complimentaryAvailable, balance.purchaseAvailable, balance.complimentaryIssued, balance.purchaseIssued]
      }),
    }
  }
  if (view === 'allocations') {
    const items = await tx.allocationItem.findMany({
      where: { allocation: { matchId }, ticketCategory: { displayName: category } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      include: { allocation: { select: { match: { select: { title: true } }, request: { select: { requestNumber: true, preferredType: true, requester: { select: { fullName: true } } } } } },
        ticketCategory: { select: { displayName: true } }, issuances: { select: { quantity: true } } },
    })
    return {
      headers: ['Allocated to', 'Match', 'Request', 'Category', 'Stand', 'Block', 'Item status', 'Allocation quantity', 'Recorded issuance quantity', 'From quota', 'Ticket purpose'],
      rows: items.map(i => [i.allocation.request.requester.fullName, i.allocation.match.title, i.allocation.request.requestNumber,
        i.ticketCategory.displayName, i.standName, i.blockName, i.status, i.quantity,
        i.issuances.reduce((sum, issuance) => sum + issuance.quantity, 0), i.isFromQuota ? 'Yes' : 'No', i.ticketPurpose ?? i.allocation.request.preferredType]),
    }
  }
  const records = await tx.ticketIssuance.findMany({
    where: { matchId }, orderBy: [{ issuedAt: 'desc' }, { id: 'asc' }],
    select: { match: { select: { title: true } }, request: { select: { requestNumber: true, preferredType: true } },
      allocationItem: { select: { ticketPurpose: true, allocation: { select: { allocationNumber: true } } } }, batch: { select: { batchNumber: true } },
      issuanceNumber: true, ticketCategory: true, standName: true, blockName: true, distributionMethod: true,
      quantity: true, issuedAt: true, deliveredAt: true, status: true, seatDetails: true, serialNumbers: true },
  })
  return {
    headers: ['Match', 'Request', 'Allocation', 'Issuance', 'Batch', 'Category', 'Stand', 'Block', 'Method', 'Quantity', 'Status', 'Issued (UTC)', 'Delivered (UTC)', 'Seats', 'Serial numbers', 'Ticket purpose'],
    rows: records.map(i => [i.match.title, i.request.requestNumber, i.allocationItem.allocation.allocationNumber,
      i.issuanceNumber, i.batch?.batchNumber ?? null, i.ticketCategory, i.standName, i.blockName, i.distributionMethod,
      i.quantity, i.status, i.issuedAt.toISOString(), i.deliveredAt?.toISOString() ?? null, i.seatDetails, i.serialNumbers.join(', '), i.allocationItem.ticketPurpose ?? i.request.preferredType]),
  }
}

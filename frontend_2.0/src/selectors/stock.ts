/**
 * Stock selectors (plan §5). Stock is tracked per `(unit, part)`. Everything
 * here is DERIVED — nothing is stored. `currentStock = opening + Σ received −
 * Σ (OK plus every rejection / return bucket)`.
 */
import type { Dispatch, Id, Inward } from '@/types/domain'
import { values } from '@/store/normalized'
import type { RootState } from '@/store/state'

/** Total rejected/returned quantity recorded on a dispatch. */
export const dispatchRejectionQty = (d: Dispatch): number =>
  d.mcRejQty + d.mfQty + (d.shinLineQty ?? 0) + (d.crackQty ?? 0) +
  (d.chipOffQty ?? 0) + (d.forgReturnQty ?? 0) + (d.raiiQty ?? 0) +
  (d.shortQty ?? 0) + (d.otherQty ?? 0)

/** Total quantity a dispatch consumes from stock. */
export const dispatchTotalQty = (d: Dispatch): number => d.okQty + dispatchRejectionQty(d)

/** Total quantity closed by a rejection advice against its source inward. */
export const rejectionAdviceQty = (r: { mrQty: number; frQty: number }): number => r.mrQty + r.frQty

/** Inwards for a given (unit, part). */
export function inwardsOfPart(s: RootState, unitId: Id, partId: Id): Inward[] {
  return values(s.inventory.inwards).filter((i) => i.unitId === unitId && i.partId === partId)
}

/** All dispatch children under a set of inward ids. */
export function dispatchesUnder(s: RootState, inwardIds: Set<Id>): Dispatch[] {
  return values(s.inventory.dispatches).filter((d) => inwardIds.has(d.inwardId))
}

/** Sum of opening-stock rows for a (unit, part). */
export function openingOfPart(s: RootState, unitId: Id, partId: Id): number {
  return values(s.masters.stockOpenings)
    .filter((o) => o.unitId === unitId && o.partId === partId)
    .reduce((a, o) => a + o.openingQty, 0)
}

export interface PartStock {
  unitId: Id
  partId: Id
  opening: number
  received: number
  consumed: number
  ok: number
  mcRej: number
  mf: number
  otherRejection: number
  available: number
}

/** Inclusive date-window test; an empty window passes everything. */
function inWindow(date: string | undefined, from?: string, to?: string): boolean {
  if (!from && !to) return true
  if (!date) return false
  if (from && date < from) return false
  if (to && date > to) return false
  return true
}

/**
 * Live stock for a (unit, part). With a `from`/`to` window, the MOVEMENT columns
 * (received, ok, mcRej, mf) count only inwards/dispatches dated inside it — a
 * "stock movement in period" view. Empty window ⇒ all-time live stock.
 */
export function selectPartStock(s: RootState, unitId: Id, partId: Id, from?: string, to?: string): PartStock {
  const allInwards = inwardsOfPart(s, unitId, partId)
  const inwardIds = new Set(allInwards.map((i) => i.id))
  const inwards = allInwards.filter((i) => inWindow(i.challanDate, from, to))
  const disp = dispatchesUnder(s, inwardIds).filter((d) => inWindow(d.dispatchDate ?? d.billDate, from, to))
  const received = inwards.reduce((a, i) => a + i.receivedQty, 0)
  const ok = disp.reduce((a, d) => a + d.okQty, 0)
  const mcRej = disp.reduce((a, d) => a + d.mcRejQty, 0)
  const mf = disp.reduce((a, d) => a + d.mfQty, 0)
  const otherRejection = disp.reduce((a, d) => a + dispatchRejectionQty(d) - d.mcRejQty - d.mfQty, 0)
  const adviceQty = values(s.rejection.rejectionAdvices)
    .filter((r) => inwardIds.has(r.sourceInwardId))
    .reduce((a, r) => a + rejectionAdviceQty(r), 0)
  const consumed = disp.reduce((a, d) => a + dispatchTotalQty(d), adviceQty)
  const opening = openingOfPart(s, unitId, partId)
  return { unitId, partId, opening, received, consumed, ok, mcRej, mf, otherRejection, available: Math.max(0, opening + received - consumed) }
}

export interface LedgerEntry {
  date: string
  kind: 'opening' | 'inward' | 'outward'
  ref: string
  detail: string
  qtyIn: number
  qtyOut: number
  balance: number
}

/**
 * Chronological inward/outward ledger for a (unit, part) with a running balance
 * (SRS FR-ST06 drill-down). Opening stock seeds the balance; each inward adds its
 * received qty, each dispatch removes ok + machine-reject + material-fault.
 */
export function selectPartLedger(s: RootState, unitId: Id, partId: Id): LedgerEntry[] {
  const allInwards = inwardsOfPart(s, unitId, partId)
  const inwardIds = new Set(allInwards.map((i) => i.id))
  const inwById = new Map(allInwards.map((i) => [i.id, i]))
  const disp = dispatchesUnder(s, new Set(allInwards.map((i) => i.id)))
  const opening = openingOfPart(s, unitId, partId)

  type Row = Omit<LedgerEntry, 'balance'>
  const rows: Row[] = []
  for (const i of allInwards) {
    rows.push({ date: i.challanDate ?? '', kind: 'inward', ref: i.challanNo, detail: i.batchHeatNo ? `heat ${i.batchHeatNo}` : '', qtyIn: i.receivedQty, qtyOut: 0 })
  }
  for (const d of disp) {
    const inw = inwById.get(d.inwardId)
    rows.push({
      date: d.dispatchDate ?? d.billDate ?? '',
      kind: 'outward',
      ref: d.billNo || 'D/C',
      detail: `${d.kind === 'billed' ? 'billed' : 'rejection'}${inw ? ` · vs ${inw.challanNo}` : ''}`,
      qtyIn: 0,
      qtyOut: dispatchTotalQty(d),
    })
  }
  for (const r of values(s.rejection.rejectionAdvices).filter((r) => inwardIds.has(r.sourceInwardId))) {
    const inw = inwById.get(r.sourceInwardId)
    rows.push({
      date: r.rejDate,
      kind: 'outward',
      ref: r.rejDcNo,
      detail: `rejection advice${inw ? ` · vs ${inw.challanNo}` : ''}`,
      qtyIn: 0,
      qtyOut: rejectionAdviceQty(r),
    })
  }
  // Chronological; inward before outward on the same date so the balance never dips wrongly.
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.kind === 'inward' ? -1 : 1))

  const ledger: LedgerEntry[] = []
  let bal = opening
  if (opening > 0) ledger.push({ date: '', kind: 'opening', ref: 'Opening stock', detail: '', qtyIn: opening, qtyOut: 0, balance: opening })
  for (const r of rows) {
    bal += r.qtyIn - r.qtyOut
    ledger.push({ ...r, balance: bal })
  }
  return ledger
}

/** Quantity still available against a specific inward challan. */
export function selectAvailableForInward(s: RootState, inwardId: Id): number {
  const inw = s.inventory.inwards.byId[inwardId]
  if (!inw) return 0
  const dispatchConsumed = values(s.inventory.dispatches)
    .filter((d) => d.inwardId === inwardId)
    .reduce((a, d) => a + dispatchTotalQty(d), 0)
  const adviceConsumed = values(s.rejection.rejectionAdvices)
    .filter((r) => r.sourceInwardId === inwardId)
    .reduce((a, r) => a + rejectionAdviceQty(r), 0)
  return inw.receivedQty - dispatchConsumed - adviceConsumed
}

export type InwardBalance = 'In-house' | 'Partial' | 'Dispatched'

/** Open-balance status for an inward challan. */
export function selectInwardBalance(s: RootState, inwardId: Id): InwardBalance {
  const inw = s.inventory.inwards.byId[inwardId]
  if (!inw) return 'Dispatched'
  const available = selectAvailableForInward(s, inwardId)
  if (available >= inw.receivedQty) return 'In-house'
  if (available <= 0) return 'Dispatched'
  return 'Partial'
}

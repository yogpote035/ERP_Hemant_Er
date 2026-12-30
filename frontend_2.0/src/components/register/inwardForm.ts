import { z } from 'zod'
import type { Inward } from '@/types/domain'
import { todayISO } from '@/lib/date'
import { toPaise, fromPaise } from '@/lib/money'
import type { FieldSpec } from '@/masters/types'
import { unitOptions, partOptions, rmVendorOptions, customerOptions } from '@/masters/options'
import type { InwardInput } from '@/store/registerCommands'

export const inwardSchema = z.object({
  unitId: z.string().min(1, 'Required'),
  partId: z.string().min(1, 'Required'),
  challanNo: z.string().trim().min(1, 'Inward challan number is required'),
  challanDate: z.string().trim().min(1, 'Inward challan date is required'),
  poNo: z.string().optional(),
  dieNo: z.string().optional(),
  batchHeatNo: z.string().trim().min(1, 'Batch / heat number is required'),
  binGrcType: z.enum(['BIN', 'JRC']).optional().or(z.literal('')),
  binGrcNo: z.string().optional(),
  vendorId: z.string().optional(),
  rmSupplierName: z.string().optional(),
  // Per-inward traceability (client Inward format): RM rate ₹/pc, RM & finish wt g/pc.
  rmRate: z.number({ invalid_type_error: 'Number' }).nonnegative().optional(),
  rmWtG: z.number({ invalid_type_error: 'Number' }).nonnegative().optional(),
  finishWtG: z.number({ invalid_type_error: 'Number' }).nonnegative().optional(),
  receivedQty: z.number({ invalid_type_error: 'Number' }).int().positive(),
  customerId: z.string().trim().min(1, 'Customer / owner is required'),
  remarks: z.string().optional(),
})
export type InwardFormValues = z.infer<typeof inwardSchema>

// Field order mirrors the client's Inward format:
// Challan No · Challan Date · Part No · PO No · Die No · Batch/Heat No · Bin No ·
// RM Supplier · RM Rate/pc · RM Wt/pc · Finish Wt/pc · Received QTY (+ Unit, Customer).
export const inwardFields: FieldSpec[] = [
  { kind: 'select', name: 'unitId', label: 'Assigned Unit', options: unitOptions, required: true },
  { kind: 'select', name: 'customerId', label: 'Customer / owner', options: customerOptions, required: true },
  { kind: 'text', name: 'challanNo', label: 'Challan no.', required: true },
  { kind: 'date', name: 'challanDate', label: 'Challan date', required: true },
  { kind: 'select', name: 'partId', label: 'Catalogue part', options: partOptions, required: true, hint: 'Prefills assigned unit, PO, RM rate and weights when present; missing values remain editable.' },
  { kind: 'text', name: 'poNo', label: 'PO no.' },
  { kind: 'text', name: 'dieNo', label: 'Die no.' },
  { kind: 'text', name: 'batchHeatNo', label: 'Batch / heat no.', required: true },
  { kind: 'select', name: 'binGrcType', label: 'BIN / JRC type', options: () => [
    { value: 'BIN', label: 'BIN number' },
    { value: 'JRC', label: 'JRC number' },
  ], hint: 'Optional — choose the reference you want to record.' },
  { kind: 'text', name: 'binGrcNo', label: 'BIN / JRC number', placeholder: 'Enter selected reference number' },
  { kind: 'select', name: 'vendorId', label: 'RM supplier (Vendor Master)', options: rmVendorOptions },
  { kind: 'text', name: 'rmSupplierName', label: 'Raw material supplier — manual entry', placeholder: 'Enter supplier name when not listed above' },
  { kind: 'number', name: 'rmRate', label: 'RM Rate / pc (₹)', step: 0.01, min: 0 },
  { kind: 'number', name: 'rmWtG', label: 'RM Wt / pc (g)', step: 0.001, min: 0 },
  { kind: 'number', name: 'finishWtG', label: 'Finish Wt / pc (g)', step: 0.001, min: 0 },
  { kind: 'number', name: 'receivedQty', label: 'Received qty', required: true, min: 1 },
  { kind: 'textarea', name: 'remarks', label: 'Remarks', colSpan: 2 },
]

export function inwardDefaults(): InwardFormValues {
  return {
    unitId: '', partId: '', challanNo: '', challanDate: todayISO(), vendorId: '', rmSupplierName: '', customerId: '',
    batchHeatNo: '', receivedQty: undefined as unknown as number, poNo: '', dieNo: '', binGrcType: '', binGrcNo: '',
    rmRate: undefined, rmWtG: undefined, finishWtG: undefined, remarks: '',
  }
}

export function inwardToValues(i: Inward): InwardFormValues {
  return {
    unitId: i.unitId, partId: i.partId, challanNo: i.challanNo, challanDate: i.challanDate,
    vendorId: i.vendorId ?? '', rmSupplierName: i.rmSupplierName ?? '', customerId: i.customerId ?? '', batchHeatNo: i.batchHeatNo,
    receivedQty: i.receivedQty, poNo: i.poNo ?? '', dieNo: i.dieNo ?? '',
    binGrcType: i.binGrcType === 'GRC' ? 'JRC' : (i.binGrcType ?? (i.binNo ? 'BIN' : '')), binGrcNo: i.binGrcNo ?? i.binNo ?? '',
    rmRate: i.rmRatePaise != null ? fromPaise(i.rmRatePaise) : undefined,
    rmWtG: i.rmWtMg != null ? i.rmWtMg / 1000 : undefined,
    finishWtG: i.finishWtMg != null ? i.finishWtMg / 1000 : undefined,
    remarks: i.remarks ?? '',
  }
}

const blank = (s?: string): string | undefined => (s && s.trim() ? s : undefined)

/** Map validated form values + optional id to the command input. */
export function inwardValuesToInput(v: InwardFormValues, id?: string): InwardInput {
  return {
    id,
    unitId: v.unitId,
    partId: v.partId,
    challanNo: v.challanNo,
    challanDate: v.challanDate,
    vendorId: blank(v.vendorId),
    rmSupplierName: blank(v.rmSupplierName),
    customerId: blank(v.customerId),
    batchHeatNo: v.batchHeatNo,
    receivedQty: v.receivedQty,
    poNo: blank(v.poNo),
    dieNo: blank(v.dieNo),
    binNo: v.binGrcType === 'BIN' ? blank(v.binGrcNo) : undefined,
    binGrcType: v.binGrcType || undefined,
    binGrcNo: blank(v.binGrcNo),
    rmRatePaise: v.rmRate != null ? toPaise(v.rmRate) : undefined,
    rmWtMg: v.rmWtG != null ? Math.round(v.rmWtG * 1000) : undefined,
    finishWtMg: v.finishWtG != null ? Math.round(v.finishWtG * 1000) : undefined,
    remarks: blank(v.remarks),
  }
}

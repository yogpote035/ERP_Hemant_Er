/**
 * Master entity registry (plan §7 P1). One `defineMaster` spec per entity —
 * fields, columns, zod validation, and form↔entity mapping. The Masters/Rates
 * pages render these; the command-bus enforces RBAC per `module`.
 */
import { z } from 'zod'
import {
  Building2,
  Package,
  Truck,
  Users2,
  Cpu,
  Wrench,
  UserCog,
  Layers,
  Coins,
  Gauge,
} from 'lucide-react'
import type {
  Customer,
  Employee,
  Machine,
  Operation,
  Part,
  ProductionRate,
  RmRate,
  StockOpening,
  Unit,
  Vendor,
} from '@/types/domain'
import { toPaise, fromPaise, formatINR } from '@/lib/money'
import { todayISO } from '@/lib/date'
import { Badge } from '@/components/ui'
import { getById, patchEntity, putEntity, values } from '@/store/normalized'
import { defineMaster } from './defineMaster'
import { unitOptions, partOptions, machineOptions, operationOptions, GST_OPTIONS } from './options'
import type { MasterView } from './types'

// ── shared helpers ────────────────────────────────────────────────────────────
const splitLines = (s?: string): string[] =>
  (s ?? '').split('\n').map((x) => x.trim()).filter(Boolean)
const joinLines = (xs: string[]): string => xs.join('\n')
const opt = (s?: string): string | undefined => (s && s.trim() ? s.trim() : undefined)

const activeCell = (row: { active?: boolean }) =>
  row.active === false ? <Badge tone="muted">Inactive</Badge> : <Badge tone="success">Active</Badge>

const STATE_HINT = '2-digit GST state code (e.g. 27 = MH)'

// Structural GSTIN: 2-digit state · 5-letter PAN-area · 4-digit · entity letter ·
// 1 alnum · 'Z' · 1 alnum checksum. Length-15 alone caught nothing on a legal invoice.
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/
const GSTIN_MSG = 'Invalid GSTIN (e.g. 27ABCDE1234F1Z5)'
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/i
const PAN_MSG = 'Invalid PAN (e.g. ABCDE1234F)'
/** The GSTIN's leading 2 digits ARE the place-of-supply state — they must agree with
 *  the stored stateCode, else deriveTaxKind picks the wrong CGST/SGST-vs-IGST head. */
const gstinStateMismatch = (gstin?: string, stateCode?: string): boolean =>
  !!gstin && !!stateCode && gstin.trim().toUpperCase().slice(0, 2) !== stateCode

// ── Units ─────────────────────────────────────────────────────────────────────
const invoiceFormatSchema = z.string()
  .trim()
  .min(1, 'Required')
  .refine((value) => value.includes('{seq}'), 'Include {seq} for the invoice sequence')
  .refine((value) => value.includes('{FY}'), 'Include {FY} for the financial year')
  .refine(
    (value) => !/[{}]/.test(value.replace(/\{seq\}/g, '').replace(/\{FY\}/g, '')),
    'Only {seq} and {FY} placeholders are supported',
  )
  .refine(
    (value) => /^[A-Za-z0-9/-]+$/.test(value.replace(/\{seq\}/g, '1').replace(/\{FY\}/g, '24-25')),
    'Use only letters, numbers, / and -',
  )

const unitSchema = z.object({
  name: z.string().min(1, 'Required'),
  code: z.string().min(1, 'Required'),
  gstin: z.string().regex(GSTIN_RE, GSTIN_MSG),
  stateCode: z.string().regex(/^\d{2}$/, 'Two digits'),
  invoiceFormat: invoiceFormatSchema,
  seqPad: z.number({ invalid_type_error: 'Number' }).int().min(1).max(8),
  addressLines: z.string().optional(),
  bankName: z.string().optional(),
  bankBranch: z.string().optional(),
  accountNo: z.string().optional(),
  ifsc: z.string().optional(),
})
type UnitForm = z.infer<typeof unitSchema>

const unitMaster = defineMaster<Unit, UnitForm>({
  key: 'unit',
  module: 'masters',
  label: 'Unit',
  labelPlural: 'Units',
  searchText: (u) => `${u.name} ${u.code} ${u.gstin} ${u.stateCode}`,
  searchPlaceholder: 'Search units…',
  icon: Building2,
  idPrefix: 'unit',
  softDelete: true,
  collection: (s) => s.masters.units,
  schema: unitSchema,
  columns: [
    { key: 'code', header: 'Code', render: (u) => <span className="font-medium">{u.code}</span> },
    { key: 'name', header: 'Name', render: (u) => u.name },
    { key: 'gstin', header: 'GSTIN', render: (u) => <span className="mono text-xs">{u.gstin}</span> },
    { key: 'state', header: 'State', render: (u) => u.stateCode },
    { key: 'active', header: 'Status', render: activeCell },
  ],
  fields: [
    { kind: 'text', name: 'name', label: 'Unit name', required: true, colSpan: 2 },
    { kind: 'text', name: 'code', label: 'Short code', required: true, placeholder: 'HEW', hint: 'Example: HEW for Hemant Engineering Works' },
    { kind: 'text', name: 'gstin', label: 'GSTIN', required: true },
    { kind: 'text', name: 'stateCode', label: 'State code', required: true, hint: STATE_HINT },
    { kind: 'number', name: 'seqPad', label: 'Invoice seq padding', required: true, min: 1, max: 8, hint: 'Example: padding 3 turns invoice sequence 7 into 007' },
    { kind: 'text', name: 'invoiceFormat', label: 'Invoice format', required: true, lockable: true, hint: 'HEW default: HEW/{FY}/{seq}. For FY 26-27 with padding 3, sequence 7 becomes HEW/26-27/007', colSpan: 2 },
    { kind: 'textarea', name: 'addressLines', label: 'Address (one line each)', colSpan: 2 },
    { kind: 'text', name: 'bankName', label: 'Bank name' },
    { kind: 'text', name: 'bankBranch', label: 'Bank branch' },
    { kind: 'text', name: 'accountNo', label: 'Account no.' },
    { kind: 'text', name: 'ifsc', label: 'IFSC' },
  ],
  emptyForm: () => ({ seqPad: 3, invoiceFormat: '{seq}/{FY}' }),
  toForm: (u) => ({
    name: u.name, code: u.code, gstin: u.gstin, stateCode: u.stateCode,
    invoiceFormat: u.invoiceFormat, seqPad: u.seqPad, addressLines: joinLines(u.addressLines),
    bankName: u.bankName ?? '', bankBranch: u.bankBranch ?? '', accountNo: u.accountNo ?? '', ifsc: u.ifsc ?? '',
  }),
  toEntity: (v, ctx) => ({
    id: ctx.id, name: (v.name ?? '').trim(), code: (v.code ?? '').trim(), gstin: (v.gstin ?? '').trim().toUpperCase(),
    stateCode: v.stateCode, addressLines: splitLines(v.addressLines),
    invoiceFormat: (v.invoiceFormat ?? '').trim(), seqPad: v.seqPad ?? 0,
    bankName: opt(v.bankName), bankBranch: opt(v.bankBranch), accountNo: opt(v.accountNo), ifsc: opt(v.ifsc),
    logoDataUrl: ctx.existing?.logoDataUrl,
    active: ctx.existing?.active ?? true,
  }),
  extraValidate: (v, s, existingId) => {
    const dup = !!v.code?.trim() && values(s.masters.units).some(
      (u) => u.id !== existingId && u.code.trim().toLowerCase() === v.code.trim().toLowerCase()
    )
    if (dup) return 'A unit with this code already exists'
    if (gstinStateMismatch(v.gstin, v.stateCode)) return "GSTIN's first 2 digits must match the state code"
    return null
  },
  displayName: (u) => u.code,
})

// ── Parts ───────────────────────────────────────────────────────────────────── (weights entered in grams)
const partSchema = z.object({
  unitId: z.string().min(1, 'Required'),
  partNo: z.string().min(1, 'Required'),
  materialCode: z.string().min(1, 'Required'),
  description: z.string().optional(),
  uom: z.string().min(1, 'Required'),
  hsnSac: z.string().min(1, 'Required'),
  gstPct: z.string().regex(/^(?:0|[1-9]\d?)(?:\.\d{1,2})?$/, 'Enter GST between 0 and 99.99'),
  finishWtG: z.number({ invalid_type_error: 'Number' }).nonnegative(),
  scrapWtG: z.number({ invalid_type_error: 'Number' }).nonnegative(),
  rmRate: z.number({ invalid_type_error: 'Number' }).nonnegative().optional(),
  rmWtG: z.number({ invalid_type_error: 'Number' }).nonnegative().optional(),
  avgQtyPerBox: z.number({ invalid_type_error: 'Number' }).int().positive(),
  packingMode: z.string().optional(),
  editionNo: z.string().optional(),
  defaultPoNo: z.string().optional(),
  defaultPoDate: z.string().optional(),
})
type PartForm = z.infer<typeof partSchema>

const partMaster = defineMaster<Part, PartForm>({
  key: 'part',
  module: 'masters',
  label: 'Part',
  labelPlural: 'Parts',
  icon: Package,
  idPrefix: 'part',
  softDelete: true,
  unitScoped: true,
  collection: (s) => s.masters.parts,
  schema: partSchema,
  searchPlaceholder: 'Search by part no., material, HSN…',
  searchText: (p) => `${p.partNo} ${p.materialCode} ${p.hsnSac} ${p.description ?? ''} ${p.packingMode ?? ''}`,
  columns: [
    { key: 'unit', header: 'Unit', render: (p, h) => h.unitCode(p.unitId) },
    { key: 'partNo', header: 'Part no.', render: (p) => <span className="font-medium">{p.partNo}</span> },
    { key: 'mat', header: 'Material', render: (p) => <span className="mono text-xs">{p.materialCode}</span> },
    { key: 'gst', header: 'GST', render: (p) => `${p.gstPct}%` },
    { key: 'hsn', header: 'HSN/SAC', render: (p) => <span className="mono text-xs">{p.hsnSac}</span> },
    { key: 'active', header: 'Status', render: activeCell },
  ],
  fields: [
    { kind: 'select', name: 'unitId', label: 'Unit', options: unitOptions, required: true },
    { kind: 'text', name: 'partNo', label: 'Part number', required: true },
    { kind: 'text', name: 'materialCode', label: 'Material code', required: true },
    { kind: 'text', name: 'uom', label: 'UOM', required: true, placeholder: 'NOS / KG' },
    { kind: 'text', name: 'hsnSac', label: 'HSN/SAC', required: true },
    { kind: 'select', name: 'gstPct', label: 'GST %', options: GST_OPTIONS, required: true },
    { kind: 'number', name: 'finishWtG', label: 'Finish Wt / pc (g)', required: true, step: 0.001, min: 0 },
    { kind: 'number', name: 'scrapWtG', label: 'Scrap weight (g)', required: true, step: 0.001, min: 0 },
    { kind: 'number', name: 'rmRate', label: 'RM Rate / pc (₹)', step: 0.01, min: 0 },
    { kind: 'number', name: 'rmWtG', label: 'RM Wt / pc (g)', step: 0.001, min: 0 },
    { kind: 'number', name: 'avgQtyPerBox', label: 'Avg Qty per Box', required: true, min: 1 },
    { kind: 'text', name: 'packingMode', label: 'Packing Mode', placeholder: 'GSP-2' },
    { kind: 'text', name: 'editionNo', label: 'Edition no.' },
    { kind: 'text', name: 'defaultPoNo', label: 'Default PO no.' },
    { kind: 'date', name: 'defaultPoDate', label: 'PO date' },
    { kind: 'textarea', name: 'description', label: 'Description', colSpan: 2 },
  ],
  emptyForm: () => ({ gstPct: '12', uom: 'NOS', avgQtyPerBox: 1 }),
  toForm: (p) => ({
    unitId: p.unitId, partNo: p.partNo, materialCode: p.materialCode, description: p.description ?? '',
    uom: p.uom, hsnSac: p.hsnSac, gstPct: String(p.gstPct),
    finishWtG: p.finishWtMg / 1000, scrapWtG: p.scrapWtMg / 1000, avgQtyPerBox: p.avgQtyPerBox,
    rmRate: p.rmRatePaise != null ? fromPaise(p.rmRatePaise) : undefined,
    rmWtG: p.rmWtMg != null ? p.rmWtMg / 1000 : undefined,
    packingMode: p.packingMode ?? '', editionNo: p.editionNo ?? '',
    defaultPoNo: p.defaultPoNo ?? '', defaultPoDate: p.defaultPoDate ?? '',
  }),
  toEntity: (v, ctx) => ({
    id: ctx.id, partNo: (v.partNo ?? '').trim(), materialCode: (v.materialCode ?? '').trim(),
    description: opt(v.description), category: ctx.existing?.category, editionNo: opt(v.editionNo),
    unitId: v.unitId ?? '', uom: (v.uom ?? '').trim(), hsnSac: (v.hsnSac ?? '').trim(), gstPct: Number(v.gstPct ?? 0),
    finishWtMg: Math.round((v.finishWtG ?? 0) * 1000), scrapWtMg: Math.round((v.scrapWtG ?? 0) * 1000),
    rmRatePaise: v.rmRate != null ? toPaise(v.rmRate) : undefined,
    rmWtMg: v.rmWtG != null ? Math.round(v.rmWtG * 1000) : undefined,
    avgQtyPerBox: v.avgQtyPerBox ?? 0, packingMode: opt(v.packingMode), active: ctx.existing?.active ?? true,
    defaultPoNo: opt(v.defaultPoNo), defaultPoDate: opt(v.defaultPoDate),
  }),
  // Editing RM Rate on the part creates the same versioned record shown under
  // Rate Masters, so the two screens can never maintain competing values.
  afterSave: (draft, entity, ctx) => {
    if (entity.rmRatePaise == null || ctx.existing?.rmRatePaise === entity.rmRatePaise) return
    for (const r of values(draft.masters.rmRates)) {
      if (r.partId === entity.id && !r.supersededAt && r.effectiveFrom <= ctx.today) {
        patchEntity(draft.masters.rmRates, r.id, { supersededAt: ctx.today })
      }
    }
    putEntity(draft.masters.rmRates, {
      id: ctx.newId('rm'), partId: entity.id, ratePaise: entity.rmRatePaise, effectiveFrom: ctx.today,
    })
  },
  extraValidate: (v, s, existingId) => {
    // Part numbers may repeat across companies, but must be unique inside a unit.
    const dup = !!v.partNo?.trim() && values(s.masters.parts).some(
      (p) => p.id !== existingId && p.unitId === v.unitId && p.partNo.trim().toLowerCase() === v.partNo.trim().toLowerCase()
    )
    if (dup) return 'Part number already exists in this unit'
    return null
  },
  displayName: (p) => p.partNo,
})

// ── Vendors ─────────────────────────────────────────────────────────────────────
const vendorSchema = z.object({
  unitId: z.string().min(1, 'Required'),
  name: z.string().min(1, 'Required'),
  contactPerson: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().email('Invalid email').optional().or(z.literal('')),
  // Optional, but must be well-formed when provided (RM vendors raise GST invoices).
  gstin: z.string().regex(GSTIN_RE, GSTIN_MSG).optional().or(z.literal('')),
  pan: z.string().optional(),
  stateCode: z.string().regex(/^\d{2}$/, 'Two digits').optional().or(z.literal('')),
  city: z.string().optional(),
  pincode: z.string().optional(),
  addressLines: z.string().optional(),
  bankName: z.string().optional(),
  accountNo: z.string().optional(),
  ifsc: z.string().trim().regex(/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/, 'Enter a valid IFSC code').optional().or(z.literal('')),
  remarks: z.string().optional(),
})
type VendorForm = z.infer<typeof vendorSchema>

const vendorMaster = defineMaster<Vendor, VendorForm>({
  key: 'vendor',
  module: 'masters',
  label: 'Vendor',
  labelPlural: 'Vendors',
  searchText: (v) => `${v.name} ${v.gstin ?? ''} ${v.city ?? ''}`,
  searchPlaceholder: 'Search vendors…',
  icon: Truck,
  idPrefix: 'vnd',
  softDelete: true,
  unitScoped: true,
  collection: (s) => s.masters.vendors,
  schema: vendorSchema,
  columns: [
    { key: 'unit', header: 'Unit', render: (v, h) => h.unitCode(v.unitId ?? '') },
    { key: 'name', header: 'Name', render: (v) => v.name },
    { key: 'gstin', header: 'GSTIN', render: (v) => <span className="mono text-xs">{v.gstin ?? '—'}</span> },
    { key: 'active', header: 'Status', render: activeCell },
  ],
  fields: [
    { kind: 'select', name: 'unitId', label: 'Unit', options: unitOptions, required: true },
    { kind: 'text', name: 'name', label: 'Vendor name', required: true, colSpan: 2 },
    { kind: 'text', name: 'contactPerson', label: 'Contact person' },
    { kind: 'text', name: 'phone', label: 'Phone' },
    { kind: 'text', name: 'email', label: 'Email' },
    { kind: 'text', name: 'gstin', label: 'GSTIN' },
    { kind: 'text', name: 'pan', label: 'PAN' },
    { kind: 'text', name: 'stateCode', label: 'State code', hint: STATE_HINT },
    { kind: 'text', name: 'city', label: 'City' },
    { kind: 'text', name: 'pincode', label: 'Pincode' },
    { kind: 'textarea', name: 'addressLines', label: 'Address (one line each)', colSpan: 2 },
    { kind: 'text', name: 'bankName', label: 'Bank name' },
    { kind: 'text', name: 'accountNo', label: 'Account no.' },
    { kind: 'text', name: 'ifsc', label: 'IFSC' },
    { kind: 'textarea', name: 'remarks', label: 'Remarks', colSpan: 2 },
  ],
  emptyForm: () => ({}),
  toForm: (v) => ({
    unitId: v.unitId ?? '', name: v.name, contactPerson: v.contactPerson ?? '',
    phone: v.phone ?? '', email: v.email ?? '', gstin: v.gstin ?? '', pan: v.pan ?? '',
    stateCode: v.stateCode ?? '', city: v.city ?? '', pincode: v.pincode ?? '',
    addressLines: joinLines(v.addressLines), bankName: v.bankName ?? '',
    accountNo: v.accountNo ?? '', ifsc: v.ifsc ?? '', remarks: v.remarks ?? '',
  }),
  toEntity: (v, ctx) => ({
    id: ctx.id, unitId: v.unitId ?? '', name: (v.name ?? '').trim(), code: ctx.existing?.code ?? ctx.id, type: ctx.existing?.type ?? 'service',
    contactPerson: opt(v.contactPerson), phone: opt(v.phone), email: opt(v.email),
    gstin: opt(v.gstin), pan: opt(v.pan), stateCode: opt(v.stateCode), city: opt(v.city),
    pincode: opt(v.pincode), addressLines: splitLines(v.addressLines), bankName: opt(v.bankName),
    accountNo: opt(v.accountNo), ifsc: opt(v.ifsc),
    invoiceFormat: ctx.existing?.invoiceFormat, remarks: opt(v.remarks),
    active: ctx.existing?.active ?? true,
  }),
  extraValidate: (v) => {
    if (v.gstin && gstinStateMismatch(v.gstin, v.stateCode)) return "GSTIN's first 2 digits must match the state code"
    return null
  },
  displayName: (v) => v.name,
})

// ── Customers ─────────────────────────────────────────────────────────────────────
const customerSchema = z.object({
  unitId: z.string().min(1, 'Required'),
  name: z.string().min(1, 'Required'),
  gstin: z.string().regex(GSTIN_RE, GSTIN_MSG),
  pan: z.union([z.literal(''), z.string().regex(PAN_RE, PAN_MSG)]).optional(),
  stateCode: z.string().regex(/^\d{2}$/, 'Two digits'),
  paymentTermsDays: z.number({ invalid_type_error: 'Number' }).int().min(0).optional(),
  addressLines: z.string().optional(),
  shippingName: z.string().optional(),
  shippingAddressLines: z.string().optional(),
  shippingGstin: z.union([z.literal(''), z.string().regex(GSTIN_RE, GSTIN_MSG)]).optional(),
  shippingStateCode: z.union([z.literal(''), z.string().regex(/^\d{2}$/, 'Two digits')]).optional(),
  contactPerson: z.string().optional(),
  phone: z.union([z.literal(''), z.string().regex(/^[+()\d\s-]{7,20}$/, 'Enter a valid phone number')]).optional(),
  email: z.union([z.literal(''), z.string().email('Enter a valid email address')]).optional(),
  freightTerms: z.string().optional(),
  transitInsuranceTerms: z.string().optional(),
  sez: z.boolean().optional(),
}).superRefine((v, ctx) => {
  if (v.shippingGstin && !v.shippingStateCode) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['shippingStateCode'], message: 'Required with consignee GSTIN' })
  if (gstinStateMismatch(v.shippingGstin, v.shippingStateCode)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['shippingStateCode'], message: 'Must match first 2 GSTIN digits' })
})
type CustomerForm = z.infer<typeof customerSchema>

const customerMaster = defineMaster<Customer, CustomerForm>({
  key: 'customer',
  module: 'masters',
  label: 'Customer',
  labelPlural: 'Customers',
  searchText: (c) => `${c.name} ${c.gstin} ${c.stateCode}`,
  searchPlaceholder: 'Search customers…',
  icon: Users2,
  idPrefix: 'cus',
  softDelete: true,
  unitScoped: true,
  collection: (s) => s.masters.customers,
  schema: customerSchema,
  columns: [
    { key: 'unit', header: 'Unit', render: (c, h) => h.unitCode(c.unitId ?? '') },
    { key: 'name', header: 'Name', render: (c) => <span className="font-medium">{c.name}</span> },
    { key: 'gstin', header: 'GSTIN', render: (c) => <span className="mono text-xs">{c.gstin}</span> },
    { key: 'state', header: 'State', render: (c) => c.stateCode },
    { key: 'terms', header: 'Terms', render: (c) => (c.paymentTermsDays != null ? `Net ${c.paymentTermsDays}` : '—') },
    { key: 'active', header: 'Status', render: activeCell },
  ],
  fields: [
    { kind: 'select', name: 'unitId', label: 'Unit', options: unitOptions, required: true },
    { kind: 'text', name: 'name', label: 'Customer name', required: true, colSpan: 2 },
    { kind: 'text', name: 'gstin', label: 'GSTIN', required: true },
    { kind: 'text', name: 'stateCode', label: 'State code', required: true, hint: STATE_HINT },
    { kind: 'text', name: 'pan', label: 'PAN', placeholder: 'e.g. ABCDE1234F' },
    { kind: 'number', name: 'paymentTermsDays', label: 'Payment terms (days)', min: 0 },
    { kind: 'textarea', name: 'addressLines', label: 'Address (one line each)', colSpan: 2 },
    { kind: 'text', name: 'contactPerson', label: 'Kind attention (contact person)' },
    { kind: 'text', name: 'phone', label: 'Contact no.' },
    { kind: 'text', name: 'email', label: 'Email ID', colSpan: 2 },
    { kind: 'text', name: 'shippingName', label: 'Consignee name (blank = customer)', colSpan: 2 },
    { kind: 'textarea', name: 'shippingAddressLines', label: 'Consignee / shipped-to address (blank = billing address)', colSpan: 2 },
    { kind: 'text', name: 'shippingGstin', label: 'Consignee GSTIN (blank = billing GSTIN)' },
    { kind: 'text', name: 'shippingStateCode', label: 'Consignee state code', hint: STATE_HINT },
    { kind: 'text', name: 'freightTerms', label: 'Freight charges terms', placeholder: 'e.g. Supplier Account Non Chargeable' },
    { kind: 'text', name: 'transitInsuranceTerms', label: 'Transit insurance terms' },
    { kind: 'checkbox', name: 'sez', label: 'SEZ customer / consignee' },
  ],
  emptyForm: () => ({}),
  toForm: (c) => ({
    unitId: c.unitId ?? '', name: c.name, gstin: c.gstin, pan: c.pan ?? '', stateCode: c.stateCode,
    paymentTermsDays: c.paymentTermsDays, addressLines: joinLines(c.addressLines),
    shippingName: c.shippingName ?? '', shippingAddressLines: joinLines(c.shippingAddressLines ?? []),
    shippingGstin: c.shippingGstin ?? '', shippingStateCode: c.shippingStateCode ?? '',
    contactPerson: c.contactPerson ?? '', phone: c.phone ?? '', email: c.email ?? '',
    freightTerms: c.freightTerms ?? '', transitInsuranceTerms: c.transitInsuranceTerms ?? '', sez: c.sez ?? false,
  }),
  toEntity: (v, ctx) => ({
    id: ctx.id, unitId: v.unitId ?? '', name: (v.name ?? '').trim(), gstin: (v.gstin ?? '').trim().toUpperCase(), pan: opt(v.pan)?.toUpperCase(), stateCode: v.stateCode ?? '',
    paymentTermsDays: v.paymentTermsDays, addressLines: splitLines(v.addressLines),
    shippingName: opt(v.shippingName), shippingAddressLines: splitLines(v.shippingAddressLines),
    shippingGstin: opt(v.shippingGstin)?.toUpperCase(), shippingStateCode: opt(v.shippingStateCode),
    contactPerson: opt(v.contactPerson), phone: opt(v.phone), email: opt(v.email)?.toLowerCase(),
    freightTerms: opt(v.freightTerms), transitInsuranceTerms: opt(v.transitInsuranceTerms), sez: v.sez ?? false,
    active: ctx.existing?.active ?? true,
  }),
  extraValidate: (v) => {
    if (gstinStateMismatch(v.gstin, v.stateCode)) return "GSTIN's first 2 digits must match the state code"
    return null
  },
  displayName: (c) => c.name,
})

// ── Machines ─────────────────────────────────────────────────────────────────────
const machineSchema = z.object({
  machineNo: z.string().min(1, 'Required'),
  unitId: z.string().min(1, 'Required'),
  description: z.string().optional(),
  manufacturer: z.string().optional(),
  modelNo: z.string().optional(),
  manufacturerIdNo: z.string().optional(),
  purchaseYear: z.number({ invalid_type_error: 'Enter a valid year' }).int().min(1900).max(2100).optional(),
  powerRating: z.string().optional(),
  capacity: z.string().optional(),
  referenceDocument: z.string().optional(),
  stabilizerMake: z.string().optional(),
  stabilizerManufacturerIdNo: z.string().optional(),
  stabilizerCapacity: z.string().optional(),
})
type MachineForm = z.infer<typeof machineSchema>

const machineMaster = defineMaster<Machine, MachineForm>({
  key: 'machine',
  module: 'masters',
  label: 'Machine',
  labelPlural: 'Machines',
  searchText: (m) => `${m.machineNo} ${m.description ?? ''} ${m.manufacturer ?? ''} ${m.modelNo ?? ''} ${m.manufacturerIdNo ?? ''}`,
  searchPlaceholder: 'Search machines…',
  icon: Cpu,
  idPrefix: 'mch',
  softDelete: true,
  unitScoped: true,
  collection: (s) => s.masters.machines,
  schema: machineSchema,
  columns: [
    { key: 'no', header: 'Machine no.', render: (m) => <span className="font-medium">{m.machineNo}</span> },
    { key: 'desc', header: 'Description', render: (m) => m.description ?? '—' },
    { key: 'make', header: 'Manufacturer', render: (m) => m.manufacturer ?? '—' },
    { key: 'model', header: 'Model', render: (m) => m.modelNo ?? '—' },
    { key: 'year', header: 'Purchase year', render: (m) => m.purchaseYear ?? '—' },
    { key: 'unit', header: 'Unit', render: (m, h) => h.unitCode(m.unitId) },
    { key: 'active', header: 'Status', render: activeCell },
  ],
  fields: [
    { kind: 'text', name: 'machineNo', label: 'Machine number', required: true },
    { kind: 'select', name: 'unitId', label: 'Unit', options: unitOptions, required: true },
    { kind: 'textarea', name: 'description', label: 'Description of machine', colSpan: 2 },
    { kind: 'text', name: 'manufacturer', label: 'Name of manufacturer / Make by' },
    { kind: 'text', name: 'modelNo', label: 'Machine model no.' },
    { kind: 'text', name: 'manufacturerIdNo', label: 'Manufacturer I.D. no.' },
    { kind: 'number', name: 'purchaseYear', label: 'Year of purchase', min: 1900, max: 2100, step: 1 },
    { kind: 'text', name: 'powerRating', label: 'Power rating' },
    { kind: 'text', name: 'capacity', label: 'Capacity' },
    { kind: 'text', name: 'referenceDocument', label: 'Ref document' },
    { kind: 'text', name: 'stabilizerMake', label: 'Stabilizer make' },
    { kind: 'text', name: 'stabilizerManufacturerIdNo', label: 'Stabilizer manufacturer I.D. no.' },
    { kind: 'text', name: 'stabilizerCapacity', label: 'Stabilizer capacity' },
  ],
  emptyForm: () => ({}),
  toForm: (m) => ({
    machineNo: m.machineNo, description: m.description ?? '', manufacturer: m.manufacturer ?? '',
    modelNo: m.modelNo ?? '', manufacturerIdNo: m.manufacturerIdNo ?? '', purchaseYear: m.purchaseYear,
    powerRating: m.powerRating ?? '', capacity: m.capacity ?? '', referenceDocument: m.referenceDocument ?? '',
    stabilizerMake: m.stabilizerMake ?? '', stabilizerManufacturerIdNo: m.stabilizerManufacturerIdNo ?? '',
    stabilizerCapacity: m.stabilizerCapacity ?? '', unitId: m.unitId,
  }),
  toEntity: (v, ctx) => ({
    id: ctx.id, machineNo: (v.machineNo ?? '').trim(), description: opt(v.description), unitId: v.unitId ?? '',
    manufacturer: opt(v.manufacturer), modelNo: opt(v.modelNo), manufacturerIdNo: opt(v.manufacturerIdNo),
    purchaseYear: v.purchaseYear, powerRating: opt(v.powerRating), capacity: opt(v.capacity),
    referenceDocument: opt(v.referenceDocument), stabilizerMake: opt(v.stabilizerMake),
    stabilizerManufacturerIdNo: opt(v.stabilizerManufacturerIdNo), stabilizerCapacity: opt(v.stabilizerCapacity),
    active: ctx.existing?.active ?? true,
  }),
  extraValidate: (v, s, existingId) =>
    !!v.machineNo?.trim() && values(s.masters.machines).some(
      (m) => m.id !== existingId && m.unitId === v.unitId && m.machineNo.trim().toLowerCase() === v.machineNo.trim().toLowerCase()
    )
      ? 'A machine with this number already exists in this unit'
      : null,
  displayName: (m) => m.machineNo,
})

// ── Operations ─────────────────────────────────────────────────────────────────────
const operationSchema = z.object({
  unitId: z.string().min(1, 'Required'),
  code: z.string().min(1, 'Required'),
  description: z.string().optional(),
})
type OperationForm = z.infer<typeof operationSchema>

const operationMaster = defineMaster<Operation, OperationForm>({
  key: 'operation',
  module: 'masters',
  label: 'Operation',
  labelPlural: 'Operations',
  searchText: (o) => `${o.code} ${o.description ?? ''}`,
  searchPlaceholder: 'Search operations…',
  icon: Wrench,
  idPrefix: 'op',
  softDelete: true,
  unitScoped: true,
  collection: (s) => s.masters.operations,
  schema: operationSchema,
  columns: [
    { key: 'unit', header: 'Unit', render: (o, h) => h.unitCode(o.unitId ?? '') },
    { key: 'code', header: 'Code', render: (o) => <span className="font-medium">{o.code}</span> },
    { key: 'desc', header: 'Description', render: (o) => o.description ?? '—' },
    { key: 'active', header: 'Status', render: activeCell },
  ],
  fields: [
    { kind: 'select', name: 'unitId', label: 'Unit', options: unitOptions, required: true },
    { kind: 'text', name: 'code', label: 'Operation code', required: true },
    { kind: 'textarea', name: 'description', label: 'Description', colSpan: 2 },
  ],
  emptyForm: () => ({}),
  toForm: (o) => ({ unitId: o.unitId ?? '', code: o.code, description: o.description ?? '' }),
  toEntity: (v, ctx) => ({
    id: ctx.id, unitId: v.unitId ?? '', code: (v.code ?? '').trim(), description: opt(v.description), active: ctx.existing?.active ?? true,
  }),
  extraValidate: (v, s, existingId) =>
    !!v.code?.trim() && values(s.masters.operations).some(
      (o) => o.id !== existingId && o.unitId === v.unitId && o.code.trim().toLowerCase() === v.code.trim().toLowerCase()
    )
      ? 'An operation with this code already exists in this unit'
      : null,
  displayName: (o) => o.code,
})

// ── Employees ─────────────────────────────────────────────────────────────────────
const employeeSchema = z.object({
  unitId: z.string().min(1, 'Required'),
  name: z.string().min(1, 'Required'),
  empCode: z.string().min(1, 'Required'),
  aadhaarNo: z.string().regex(/^\d{12}$/, 'Enter exactly 12 digits').optional().or(z.literal('')),
  address: z.string().optional(),
  bankAccountNo: z.string().trim().regex(/^\d{8,18}$/, 'Enter an account number with 8–18 digits').optional().or(z.literal('')),
  ifscCode: z.string().trim().regex(/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/, 'Enter a valid IFSC code, e.g. HDFC0001234').optional().or(z.literal('')),
  phone: z.string().regex(/^\d{10}$/, 'Enter exactly 10 digits').optional().or(z.literal('')),
  labourType: z.enum(['production', 'shift', 'both', 'helper', 'operator', 'supervisor', 'job_inspector']),
  standardShiftRate: z.number({ invalid_type_error: 'Number' }).nonnegative(),
})
type EmployeeForm = z.infer<typeof employeeSchema>

const employeeMaster = defineMaster<Employee, EmployeeForm>({
  key: 'employee',
  module: 'masters',
  label: 'Employee',
  labelPlural: 'Employees',
  searchText: (e) => `${e.name} ${e.empCode} ${e.aadhaarNo ?? ''} ${e.phone ?? ''} ${e.address ?? ''} ${e.labourType}`,
  searchPlaceholder: 'Search employees…',
  icon: UserCog,
  idPrefix: 'emp',
  softDelete: true,
  unitScoped: true,
  collection: (s) => s.masters.employees,
  schema: employeeSchema,
  columns: [
    { key: 'unit', header: 'Unit', render: (e, h) => h.unitCode(e.unitId ?? '') },
    { key: 'code', header: 'Code', render: (e) => <span className="font-medium">{e.empCode}</span> },
    { key: 'name', header: 'Name', render: (e) => e.name },
    { key: 'phone', header: 'Mobile', render: (e) => e.phone ?? '—' },
    { key: 'bankAccountNo', header: 'Bank account no.', render: (e) => e.bankAccountNo ?? '—' },
    { key: 'ifscCode', header: 'IFSC code', render: (e) => e.ifscCode ?? '—' },
    { key: 'type', header: 'Labour', render: (e) => e.labourType },
    { key: 'rate', header: 'Shift rate', className: 'text-right', render: (e) => <span className="mono">{formatINR(e.standardShiftRatePaise)}</span> },
    { key: 'active', header: 'Status', render: activeCell },
  ],
  fields: [
    { kind: 'select', name: 'unitId', label: 'Unit', options: unitOptions },
    { kind: 'text', name: 'name', label: 'Employee name' },
    { kind: 'text', name: 'empCode', label: 'Employee code' },
    { kind: 'text', name: 'aadhaarNo', label: 'Aadhaar no.' },
    { kind: 'textarea', name: 'address', label: 'Address' },
    { kind: 'text', name: 'phone', label: 'Mobile no.' },
    { kind: 'text', name: 'bankAccountNo', label: 'Bank account no.' },
    { kind: 'text', name: 'ifscCode', label: 'IFSC code' },
    { kind: 'select', name: 'labourType', label: 'Labour type', options: [
      { value: 'helper', label: 'Helper' }, { value: 'operator', label: 'Operator' },
      { value: 'supervisor', label: 'Supervisor' }, { value: 'job_inspector', label: 'Job inspector' },
    ] },
    { kind: 'money', name: 'standardShiftRate', label: 'Shift Rate / 8 Hr.' },
  ],
  emptyForm: () => ({ labourType: 'operator' }),
  toForm: (e) => ({
    unitId: e.unitId ?? '', name: e.name, empCode: e.empCode, aadhaarNo: e.aadhaarNo ?? '', address: e.address ?? '', phone: e.phone ?? '', bankAccountNo: e.bankAccountNo ?? '', ifscCode: e.ifscCode ?? '', labourType: e.labourType,
    standardShiftRate: fromPaise(e.standardShiftRatePaise),
  }),
  toEntity: (v, ctx) => ({
    id: ctx.id, name: (v.name ?? '').trim(), empCode: (v.empCode ?? '').trim(), aadhaarNo: opt(v.aadhaarNo), address: opt(v.address), phone: opt(v.phone), bankAccountNo: opt(v.bankAccountNo), ifscCode: opt(v.ifscCode),
    labourType: v.labourType ?? 'operator', standardShiftRatePaise: toPaise(v.standardShiftRate ?? 0), unitId: v.unitId ?? '',
    active: ctx.existing?.active ?? true,
  }),
  extraValidate: (v, s, existingId) =>
    (!!v.bankAccountNo?.trim() !== !!v.ifscCode?.trim())
      ? 'Bank account number and IFSC code must be entered together'
      : !!v.empCode?.trim() && values(s.masters.employees).some(
      (e) => e.id !== existingId && e.unitId === v.unitId && e.empCode.trim().toLowerCase() === v.empCode.trim().toLowerCase()
    )
      ? 'An employee with this code already exists in this unit'
      : null,
  displayName: (e) => e.empCode,
})

// ── Opening stock ─────────────────────────────────────────────────────────────────────
const openingSchema = z.object({
  unitId: z.string().min(1, 'Required'),
  partId: z.string().min(1, 'Required'),
  fy: z.string().regex(/^\d{2}-\d{2}$/, 'Format YY-YY (e.g. 24-25)'),
  openingQty: z.number({ invalid_type_error: 'Number' }).int().positive('Opening quantity must be greater than zero'),
  asOfDate: z.string().min(1, 'Required'),
})
type OpeningForm = z.infer<typeof openingSchema>

const openingMaster = defineMaster<StockOpening, OpeningForm>({
  key: 'opening',
  module: 'masters',
  label: 'Opening stock',
  labelPlural: 'Opening stock',
  icon: Layers,
  idPrefix: 'open',
  unitScoped: true,
  collection: (s) => s.masters.stockOpenings,
  schema: openingSchema,
  columns: [
    { key: 'unit', header: 'Unit', render: (o, h) => h.unitCode(o.unitId) },
    { key: 'part', header: 'Part', render: (o, h) => h.partLabel(o.partId) },
    { key: 'fy', header: 'FY', render: (o) => o.fy },
    { key: 'qty', header: 'Opening qty', className: 'text-right', render: (o) => <span className="mono">{o.openingQty.toLocaleString('en-IN')}</span> },
    { key: 'date', header: 'As of', render: (o) => o.asOfDate },
  ],
  fields: [
    { kind: 'select', name: 'unitId', label: 'Unit', options: unitOptions, required: true },
    { kind: 'select', name: 'partId', label: 'Part', options: partOptions, required: true },
    { kind: 'text', name: 'fy', label: 'Financial year', placeholder: '24-25', required: true },
    { kind: 'number', name: 'openingQty', label: 'Opening quantity', required: true, min: 1 },
    { kind: 'date', name: 'asOfDate', label: 'As of date', required: true },
  ],
  emptyForm: () => ({ asOfDate: todayISO() }),
  toForm: (o) => ({ unitId: o.unitId, partId: o.partId, fy: o.fy, openingQty: o.openingQty, asOfDate: o.asOfDate }),
  toEntity: (v, ctx) => ({
    id: ctx.id, unitId: v.unitId ?? '', partId: v.partId ?? '', fy: v.fy ?? '', openingQty: v.openingQty ?? 0, asOfDate: v.asOfDate ?? '',
  }),
  extraValidate: (v, s, existingId) => {
    // Opening is the single go-live carry-forward per (unit, part). Stock is
    // lifetime-cumulative (never FY-scoped), so a second opening row — e.g. one
    // per financial year — would double-count on-hand quantity. Enforce one row.
    const dup = values(s.masters.stockOpenings).some(
      (o) => o.id !== existingId && o.unitId === v.unitId && o.partId === v.partId
    )
    if (dup) return 'Opening stock already exists for this part — edit the existing row'
    return null
  },
  displayName: (o) => `${o.fy} opening`,
})

// ── RM rates ─────────────────────────────────────────────────────────────────────
const rmRateSchema = z.object({
  partId: z.string().min(1, 'Required'),
  rate: z.number({ invalid_type_error: 'Number' }).positive('Rate must be greater than zero'),
  effectiveFrom: z.string().min(1, 'Required'),
})
type RmRateForm = z.infer<typeof rmRateSchema>

const rmRateMaster = defineMaster<RmRate, RmRateForm>({
  key: 'rmRate',
  module: 'rates',
  label: 'RM rate',
  labelPlural: 'RM rates',
  icon: Coins,
  idPrefix: 'rm',
  collection: (s) => s.masters.rmRates,
  schema: rmRateSchema,
  columns: [
    { key: 'part', header: 'Part', render: (r, h) => h.partLabel(r.partId) },
    { key: 'rate', header: 'Rate', className: 'text-right', render: (r) => <span className="mono">{formatINR(r.ratePaise)}</span> },
    { key: 'from', header: 'Effective from', render: (r) => r.effectiveFrom },
    { key: 'super', header: 'Superseded', render: (r) => r.supersededAt ?? <Badge tone="success">Current</Badge> },
  ],
  fields: [
    { kind: 'select', name: 'partId', label: 'Part', options: partOptions, colSpan: 2 },
    { kind: 'money', name: 'rate', label: 'Rate per piece' },
    { kind: 'date', name: 'effectiveFrom', label: 'Effective from' },
  ],
  emptyForm: () => ({ effectiveFrom: todayISO() }),
  toForm: (r) => ({ partId: r.partId, rate: fromPaise(r.ratePaise), effectiveFrom: r.effectiveFrom }),
  toEntity: (v, ctx) => ({
    id: ctx.id, partId: v.partId ?? '', ratePaise: toPaise(v.rate ?? 0), effectiveFrom: v.effectiveFrom ?? '',
    supersededAt: ctx.existing?.supersededAt,
  }),
  // A new RM rate supersedes the prior current rate for the same part.
  afterUpsert: (draft, entity) => {
    for (const r of values(draft.masters.rmRates)) {
      if (r.id !== entity.id && r.partId === entity.partId && !r.supersededAt && r.effectiveFrom <= entity.effectiveFrom) {
        patchEntity(draft.masters.rmRates, r.id, { supersededAt: entity.effectiveFrom })
      }
    }
  },
  // A rate entered here immediately becomes the part's RM Rate / pc whenever
  // it is effective today; future-dated versions remain pending until effective.
  afterSave: (draft, entity, ctx) => {
    const affected = new Set([entity.partId, ctx.existing?.partId].filter((id): id is string => !!id))
    for (const partId of affected) {
      const versions = values(draft.masters.rmRates)
        .filter((r) => r.partId === partId)
        .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.id.localeCompare(b.id))
      versions.forEach((rate, index) => patchEntity(draft.masters.rmRates, rate.id, {
        supersededAt: versions[index + 1]?.effectiveFrom,
      }))
      const current = versions.filter((r) => r.effectiveFrom <= ctx.today).at(-1)
      const part = getById(draft.masters.parts, partId)
      if (part && current) patchEntity(draft.masters.parts, part.id, { rmRatePaise: current.ratePaise })
    }
  },
  displayName: (r) => r.id,
})

// ── Production rates ─────────────────────────────────────────────────────────────────────
const prodRateSchema = z.object({
  partId: z.string().min(1, 'Required'),
  machineId: z.string().optional(),
  operationId: z.string().optional(),
  rate: z.number({ invalid_type_error: 'Number' }).positive('Rate must be greater than zero'),
  effectiveFrom: z.string().min(1, 'Required'),
})
type ProdRateForm = z.infer<typeof prodRateSchema>

const prodRateMaster = defineMaster<ProductionRate, ProdRateForm>({
  key: 'prodRate',
  module: 'rates',
  label: 'Production rate',
  labelPlural: 'Production rates',
  icon: Gauge,
  idPrefix: 'pr',
  collection: (s) => s.masters.productionRates,
  schema: prodRateSchema,
  columns: [
    { key: 'part', header: 'Part', render: (r, h) => h.partLabel(r.partId) },
    { key: 'machine', header: 'Machine', render: (r, h) => h.machineLabel(r.machineId) },
    { key: 'op', header: 'Operation', render: (r, h) => h.operationLabel(r.operationId) },
    { key: 'rate', header: 'Rate', className: 'text-right', render: (r) => <span className="mono">{formatINR(r.ratePaise)}</span> },
    { key: 'from', header: 'Effective from', render: (r) => r.effectiveFrom },
  ],
  fields: [
    { kind: 'select', name: 'partId', label: 'Part', options: partOptions, colSpan: 2 },
    { kind: 'select', name: 'machineId', label: 'Machine', options: machineOptions },
    { kind: 'select', name: 'operationId', label: 'Operation', options: operationOptions },
    { kind: 'money', name: 'rate', label: 'Rate per piece' },
    { kind: 'date', name: 'effectiveFrom', label: 'Effective from' },
  ],
  emptyForm: () => ({ effectiveFrom: todayISO() }),
  toForm: (r) => ({
    partId: r.partId, machineId: r.machineId ?? '', operationId: r.operationId ?? '',
    rate: fromPaise(r.ratePaise), effectiveFrom: r.effectiveFrom,
  }),
  toEntity: (v, ctx) => ({
    id: ctx.id, partId: v.partId, machineId: opt(v.machineId), operationId: opt(v.operationId),
    ratePaise: toPaise(v.rate ?? 0), effectiveFrom: v.effectiveFrom ?? '', supersededAt: ctx.existing?.supersededAt,
  }),
  // A new production rate supersedes the prior current rate for the same part+machine+operation.
  afterUpsert: (draft, entity) => {
    for (const r of values(draft.masters.productionRates)) {
      if (
        r.id !== entity.id && r.partId === entity.partId &&
        r.machineId === entity.machineId && r.operationId === entity.operationId &&
        !r.supersededAt && r.effectiveFrom <= entity.effectiveFrom
      ) {
        patchEntity(draft.masters.productionRates, r.id, { supersededAt: entity.effectiveFrom })
      }
    }
  },
  afterSave: (draft, entity, ctx) => {
    const keys = [
      { partId: entity.partId, machineId: entity.machineId, operationId: entity.operationId },
      ctx.existing && {
        partId: ctx.existing.partId,
        machineId: ctx.existing.machineId,
        operationId: ctx.existing.operationId,
      },
    ].filter((key): key is { partId: string; machineId: string | undefined; operationId: string | undefined } => !!key)
    for (const key of keys) {
      const versions = values(draft.masters.productionRates)
        .filter((rate) => rate.partId === key.partId && rate.machineId === key.machineId && rate.operationId === key.operationId)
        .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.id.localeCompare(b.id))
      versions.forEach((rate, index) => patchEntity(draft.masters.productionRates, rate.id, {
        supersededAt: versions[index + 1]?.effectiveFrom,
      }))
    }
  },
  displayName: (r) => r.id,
})

// ── exports ─────────────────────────────────────────────────────────────────────
export const MASTER_SPECS: MasterView[] = [
  unitMaster, partMaster, vendorMaster, customerMaster,
  machineMaster, operationMaster, employeeMaster, openingMaster,
]
export const RATE_SPECS: MasterView[] = [rmRateMaster, prodRateMaster]
export const ALL_SPECS: MasterView[] = [...MASTER_SPECS, ...RATE_SPECS]

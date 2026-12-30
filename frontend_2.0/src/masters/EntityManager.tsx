import { Fragment, useId, useMemo, useState, type ReactNode } from 'react'
import { FormProvider, useForm, type FieldValues, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useShallow } from 'zustand/react/shallow'
import { ChevronDown, ChevronRight, CircleOff, Download, Pencil, Plus, Trash2, RotateCcw, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { currentUser, useStore } from '@/store'
import { allowedUnitIds } from '@/store/scope'
import { toastCommandError } from '@/lib/commandToast'
import { apiEnabled } from '@/api/client'
import { useCan } from '@/hooks/useCan'
import { AutoField } from '@/components/form/AutoField'
import { Button, Card, ConfirmDialog, Drawer, EmptyState, TablePager } from '@/components/ui'
import { usePagedSource } from '@/hooks/usePagedSource'
import { formatINR, type Paise } from '@/lib/money'
import { exportRowsToXlsx } from '@/lib/exportXlsx'
import { excelBoolean, excelNumber, excelText, excelValue, type ImportedRow } from '@/lib/importXlsx'
import { ExcelImportButton, type ExcelImportColumn } from '@/components/ExcelImportButton'
import { useEntryUnitContext } from '@/hooks/useEntryUnitContext'

/** Master spec key → its `/masters/:entity` segment (server-side DB pagination). */
const MASTER_SEGMENT: Record<string, string> = {
  unit: 'units', customer: 'customers', vendor: 'vendors', part: 'parts',
  machine: 'machines', operation: 'operations', employee: 'employees', opening: 'stock-openings',
}
import type { BaseEntity, MasterView, RenderHelpers } from './types'

/** Generic master manager: scoped list + create/edit modal + (soft) delete.
 *  `actions` renders extra buttons (e.g. Export) next to "New …" on the toolbar. */
export function EntityManager({ spec, actions }: { spec: MasterView; actions?: ReactNode }) {
  const entryUnit = useEntryUnitContext()
  const can = useCan()
  const isAdmin = useStore((s) => currentUser(s)?.role === 'admin')
  // Company units define the tenancy boundary. Only administrators may add or
  // bulk-import them even when a custom role has generic Master create access.
  const canCreate = can(spec.module, 'create') && (spec.key !== 'unit' || isAdmin)
  const canEdit = can(spec.module, 'edit')
  const canDelete = can(spec.module, 'delete')
  const canExport = can(spec.module, 'export') || can(spec.module, 'view')

  // useShallow: these selectors build a fresh array/Set each call, so without a
  // shallow equality check the always-listening manager would re-render on every
  // unrelated store write (incl. activity-log appends).
  const allRows = useStore(useShallow(spec.selectRows))
  const allowed = useStore(useShallow(allowedUnitIds))
  const scopedRows = useMemo(
    () => (spec.unitScoped ? allRows.filter((r) => (isAdmin && r.unitId == null) || (r.unitId != null && allowed.has(r.unitId))) : allRows),
    [allRows, allowed, isAdmin, spec]
  )
  // Server-driven in API mode. Successful writes trigger refreshAllData only
  // after the backend responds, avoiding stale GET-vs-PUT races.
  const paged = usePagedSource({
    localRows: scopedRows,
    endpoint: MASTER_SEGMENT[spec.key] ? `/masters/${MASTER_SEGMENT[spec.key]}` : '',
    searchText: spec.searchText,
    pageSize: 25,
  })
  const helpers = useRenderHelpers()

  const [editing, setEditing] = useState<{ row: BaseEntity | null } | null>(null)
  const [deactivating, setDeactivating] = useState<BaseEntity | null>(null)
  const [deleting, setDeleting] = useState<BaseEntity | null>(null)
  const [expandedParts, setExpandedParts] = useState<Set<string>>(new Set())
  type RmHistoryRow = BaseEntity & { partId: string; ratePaise: Paise; effectiveFrom: string; supersededAt?: string }
  const rmGroups = useMemo(() => {
    if (spec.key !== 'rmRate') return []
    const grouped = new Map<string, RmHistoryRow[]>()
    for (const row of scopedRows as RmHistoryRow[]) {
      const list = grouped.get(row.partId) ?? []
      list.push(row)
      grouped.set(row.partId, list)
    }
    return [...grouped.entries()].map(([partId, versions]) => ({
      partId,
      versions: versions.sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom)),
    })).sort((a, b) => helpers.partLabel(a.partId).localeCompare(helpers.partLabel(b.partId)))
  }, [helpers, scopedRows, spec.key])

  function onDeleteConfirm() {
    if (!deleting) return
    try {
      const res = spec.purge(deleting)
      // API write-through is asynchronous: the local command may be rolled
      // back by the backend, so do not show a success toast before confirmation.
      if (!apiEnabled()) toast.success(res.cascade[0] ?? 'Done')
    } catch (e) {
      toastCommandError(e)
    } finally {
      setDeleting(null)
    }
  }

  function reactivate(row: BaseEntity) {
    try {
      spec.setActive(row, true)
      if (!apiEnabled()) toast.success(`${spec.label} reactivated`)
    } catch (e) {
      toastCommandError(e)
    }
  }

  function onDeactivateConfirm() {
    if (!deactivating) return
    try {
      const res = spec.setActive(deactivating, false)
      if (!apiEnabled()) toast.success(res.cascade[0] ?? 'Deactivated')
    } catch (e) {
      toastCommandError(e)
    } finally {
      setDeactivating(null)
    }
  }

  async function exportMaster() {
    if (scopedRows.length === 0) {
      toast.error(`No ${spec.labelPlural.toLowerCase()} to export`)
      return
    }
    const columns = spec.fields.map((field) => ({ key: field.name, label: field.label }))
    const rows = scopedRows.map((row) => spec.toForm(row) as Record<string, unknown>)
    await exportRowsToXlsx(`${spec.key}-${new Date().toISOString().slice(0, 10)}.xlsx`, spec.labelPlural, columns, rows)
    toast.success(`Exported ${rows.length} ${spec.labelPlural.toLowerCase()}`)
  }

  async function importMaster(rows: ImportedRow[]) {
    const parsed = rows.map((row, index) => parseImportRow(row, index + 2))
    for (const values of parsed) spec.save(values, null)
    toast.success(`Imported ${parsed.length} ${spec.labelPlural.toLowerCase()}`)
  }

  function parseImportRow(row: ImportedRow, rowNumber: number): FieldValues {
    const formValues = { ...spec.emptyForm() } as Record<string, unknown>
    const hasUnitField = spec.fields.some((field) => field.name === 'unitId')
    if (hasUnitField && entryUnit.preferredUnitId) formValues.unitId = entryUnit.preferredUnitId
    for (const field of spec.fields) {
      const raw = excelValue(row, field.label, field.name)
      if (raw === undefined) continue
      if (field.kind === 'number' || field.kind === 'money') formValues[field.name] = excelNumber(raw)
      else if (field.kind === 'checkbox') formValues[field.name] = excelBoolean(raw)
      else formValues[field.name] = excelText(raw)
    }
    // A single-unit user's assigned unit is authoritative. A stale or malicious
    // workbook must not move imported employees (or another scoped master) into
    // a different unit.
    if (hasUnitField && entryUnit.isSingleUnit && entryUnit.preferredUnitId) formValues.unitId = entryUnit.preferredUnitId
    const result = spec.schema.safeParse(formValues)
    if (!result.success) {
      const issue = result.error.issues.find((candidate) => {
        const key = candidate.path[0]
        const value = typeof key === 'string' ? formValues[key] : undefined
        return !(value == null || (typeof value === 'string' && value.trim() === ''))
      })
      if (issue) throw new Error(`Row ${rowNumber}: ${issue.path.join('.') || 'value'} ${issue.message || 'is invalid'}`)
      return formValues
    }
    return result.data
  }

  // Employee unit ownership is selected by the system UI, never mapped from an
  // arbitrary workbook column. Other masters keep their existing import shape.
  const importFields = spec.key === 'employee' ? spec.fields.filter((field) => field.name !== 'unitId') : spec.fields
  const importColumns: ExcelImportColumn[] = importFields.map((field) => ({ key: field.name, label: field.label, required: 'required' in field ? field.required : false }))
  const employeeUnitContext = spec.key === 'employee' ? [{
    key: 'unitId', label: 'Unit', value: entryUnit.preferredUnitId,
    options: entryUnit.assignedUnits.map((unit) => ({ value: unit.id, label: unit.code, subtitle: unit.name })),
    disabled: entryUnit.isSingleUnit, required: true,
    hint: entryUnit.isSingleUnit
      ? 'Assigned automatically from your account.'
      : 'Choose one of your assigned units for every employee in this workbook.',
  }] : undefined
  const sampleRows = spec.key === 'machine' ? [{
    machineNo: 'MC-01', unitId: '', description: 'CNC turning machine',
    manufacturer: 'Ace Micromatic', modelNo: 'Jobber XL', manufacturerIdNo: 'AM-2026-001',
    purchaseYear: 2026, powerRating: '15 kW', capacity: '250 mm', referenceDocument: 'Machine manual / invoice',
    stabilizerMake: 'Servomax', stabilizerManufacturerIdNo: 'STB-2026-001', stabilizerCapacity: '25 kVA',
  }] : spec.key === 'employee' ? [{
    name: 'Example Employee', empCode: '/HI/EMP/001', aadhaarNo: '123412341234',
    address: 'Pune, Maharashtra', phone: '9876543210', standardShiftRate: 500,
    labourType: 'operator',
  }] : undefined
  const duplicateKey = (form: Record<string, unknown>) => {
    const val = (name: string) => String(form[name] ?? '').trim().toLowerCase()
    if (spec.key === 'unit') return val('shortCode')
    if (spec.key === 'customer') return `${val('unitId')}|${val('name')}|${val('gstin')}`
    if (spec.key === 'vendor') return `${val('unitId')}|${val('name')}|${val('gstin')}`
    if (spec.key === 'part') return `${val('unitId')}|${val('partNo')}`
    if (spec.key === 'machine') return `${val('unitId')}|${val('machineNo')}`
    if (spec.key === 'operation') return `${val('unitId')}|${val('code')}`
    if (spec.key === 'employee') return `${val('unitId')}|${val('empCode')}`
    if (spec.key === 'opening') return `${val('unitId')}|${val('partId')}`
    return spec.fields.filter((field) => 'required' in field && field.required).map((field) => val(field.name)).join('|')
  }
  const existingKeys = new Set(scopedRows.map((row) => duplicateKey(spec.toForm(row) as Record<string, unknown>)))
  const rowDuplicateKey = (row: ImportedRow) => {
    const values = Object.fromEntries(spec.fields.map((field) => [field.name, excelValue(row, field.label, field.name)]))
    if ((!values.unitId || entryUnit.isSingleUnit) && entryUnit.preferredUnitId) values.unitId = entryUnit.preferredUnitId
    return duplicateKey(values)
  }
  const validateImportRow = (row: ImportedRow, rowNumber: number) => {
    try { parseImportRow(row, rowNumber); return undefined }
    catch (error) { return error instanceof Error ? error.message.replace(/^Row \d+:\s*/, '') : 'Invalid row' }
  }

  const showActions = canEdit || canDelete

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <p className="text-sm text-muted">
            {spec.key === 'rmRate'
              ? `${rmGroups.length} material${rmGroups.length === 1 ? '' : 's'} · ${scopedRows.length} rate version${scopedRows.length === 1 ? '' : 's'}`
              : `${paged.total} ${paged.total === 1 ? spec.label.toLowerCase() : spec.labelPlural.toLowerCase()}`}
          </p>
          {spec.searchText && scopedRows.length > 0 ? (
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-fg" />
              <input
                type="text"
                value={paged.search}
                onChange={(e) => paged.setSearch(e.target.value)}
                placeholder={spec.searchPlaceholder ?? 'Search…'}
                aria-label={`Search ${spec.labelPlural.toLowerCase()}`}
                className="h-9 w-72 sm:w-80 rounded-md border border-border bg-card pl-8 pr-7 text-[13px] text-fg placeholder:text-muted-fg focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/30"
              />
              {paged.search !== '' ? (
                <button
                  type="button"
                  onClick={() => paged.setSearch('')}
                  aria-label="Clear search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-fg hover:bg-muted"
                >
                  <X size={13} />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {actions}
          {canExport && !actions ? (
            <Button className="w-24 shrink-0 justify-center" variant="secondary" size="sm" leftIcon={<Download size={15} />} onClick={exportMaster}>Export</Button>
          ) : null}
          {canCreate ? <ExcelImportButton size="sm" title={`Import ${spec.labelPlural}`} columns={importColumns} existingKeys={existingKeys} rowKey={rowDuplicateKey} validateRow={validateImportRow} onRows={importMaster} prefill={entryUnit.preferredUnitId ? { unitId: entryUnit.preferredUnitId } : undefined} lockedPrefillKeys={entryUnit.isSingleUnit ? ['unitId'] : undefined} contextFields={employeeUnitContext} contextMessage={spec.key === 'employee' ? undefined : spec.fields.some((field) => field.name === 'unitId') ? entryUnit.message : undefined} sampleRows={sampleRows} sampleFilename={spec.key === 'machine' ? 'machine-import-sample.xlsx' : undefined} /> : null}
          {canCreate && scopedRows.length > 0 ? (
            <Button size="sm" leftIcon={<Plus size={15} />} onClick={() => setEditing({ row: null })}>
              New {spec.label}
            </Button>
          ) : null}
        </div>
      </div>

      {scopedRows.length === 0 ? (
        <Card>
          <EmptyState
            icon={spec.icon}
            title={`No ${spec.labelPlural.toLowerCase()} yet`}
            description={canCreate ? `Add your first ${spec.label.toLowerCase()} to get started.` : 'Nothing to show in your scope.'}
            action={
              canCreate ? (
                <Button leftIcon={<Plus size={15} />} onClick={() => setEditing({ row: null })}>
                  New {spec.label}
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : paged.total === 0 ? (
        <Card>
          <EmptyState
            icon={Search}
            title="No matches"
            description={`No ${spec.labelPlural.toLowerCase()} match “${paged.search.trim()}”.`}
            action={
              <Button variant="secondary" onClick={() => paged.setSearch('')}>
                Clear search
              </Button>
            }
          />
        </Card>
      ) : spec.key === 'rmRate' ? (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-border bg-muted text-left text-[10.5px] uppercase tracking-wide text-muted-fg">
              <th className="w-10 px-3 py-2.5" />
              <th className="px-3 py-2.5 font-semibold">Material / Part</th>
              <th className="px-3 py-2.5 text-right font-semibold">Current rate</th>
              <th className="px-3 py-2.5 font-semibold">Latest effective</th>
              <th className="px-3 py-2.5 text-right font-semibold">Versions</th>
            </tr></thead>
            <tbody>
              {rmGroups.map((group) => {
                const expanded = expandedParts.has(group.partId)
                const current = group.versions.find((r) => !r.supersededAt) ?? group.versions[0]
                return (
                  <Fragment key={group.partId}>
                    <tr className="cursor-pointer border-b border-border/60 hover:bg-muted/50" onClick={() => setExpandedParts((prev) => {
                      const next = new Set(prev); if (next.has(group.partId)) next.delete(group.partId); else next.add(group.partId); return next
                    })}>
                      <td className="px-3 py-3">{expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</td>
                      <td className="px-3 py-3 font-medium">{helpers.partLabel(group.partId)}</td>
                      <td className="px-3 py-3 text-right font-mono">{current ? formatINR(current.ratePaise) : '—'}</td>
                      <td className="px-3 py-3">{current?.effectiveFrom ?? '—'}</td>
                      <td className="px-3 py-3 text-right">{group.versions.length}</td>
                    </tr>
                    {expanded ? group.versions.map((rate) => (
                      <tr key={rate.id} className="border-b border-border/40 bg-muted/20">
                        <td />
                        <td className="px-3 py-2 pl-8 text-muted-fg">Version effective {rate.effectiveFrom}</td>
                        <td className="px-3 py-2 text-right font-mono">{formatINR(rate.ratePaise)}</td>
                        <td className="px-3 py-2">{rate.supersededAt ? `Superseded ${rate.supersededAt}` : <span className="text-success">Current</span>}</td>
                        <td className="px-3 py-2"><div className="flex justify-end gap-1">
                          {canEdit ? <button type="button" className="btn btn-ghost h-8 w-8 p-0" aria-label={`Edit rate ${rate.id}`} onClick={() => setEditing({ row: rate })}><Pencil size={15} /></button> : null}
                        </div></td>
                      </tr>
                    )) : null}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </Card>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted text-left text-[10.5px] uppercase tracking-wide text-muted-fg">
                {spec.columns.map((c) => (
                  <th key={c.key} scope="col" className={`px-3 py-2.5 font-semibold ${c.className ?? ''}`}>
                    {c.header}
                  </th>
                ))}
                {showActions ? (
                  <th scope="col" className="px-3 py-2.5 text-right">
                    <span className="sr-only">Actions</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {paged.pageRows.map((row) => {
                const inactive = row.active === false
                return (
                  <tr
                    key={row.id}
                    className={`border-b border-border/60 last:border-0 hover:bg-muted/50 ${inactive ? 'opacity-60' : ''}`}
                  >
                    {spec.columns.map((c) => (
                      <td key={c.key} className={`px-3 py-2.5 ${c.className ?? ''}`}>
                        {c.render(row, helpers)}
                      </td>
                    ))}
                    {showActions ? (
                      <td className="px-3 py-2.5">
                        <div className="flex items-center justify-end gap-1">
                          {canEdit ? (
                            <button
                              type="button"
                              className="btn btn-ghost h-8 w-8 p-0"
                              aria-label={`Edit ${spec.displayName(row)}`}
                              onClick={() => setEditing({ row })}
                            >
                              <Pencil size={15} />
                            </button>
                          ) : null}
                          {spec.softDelete && inactive && canEdit ? (
                            <button
                              type="button"
                              className="btn btn-ghost h-8 w-8 p-0 text-success"
                              aria-label={`Reactivate ${spec.displayName(row)}`}
                              onClick={() => reactivate(row)}
                            >
                              <RotateCcw size={15} />
                            </button>
                          ) : null}
                          {spec.softDelete && !inactive && canDelete ? (
                            <button
                              type="button"
                              className="btn btn-ghost h-8 w-8 p-0 text-warning"
                              aria-label={`Deactivate ${spec.displayName(row)}`}
                              title="Deactivate"
                              onClick={() => setDeactivating(row)}
                            >
                              <CircleOff size={15} />
                            </button>
                          ) : null}
                          {canDelete ? (
                            <button
                              type="button"
                              className="btn btn-ghost h-8 w-8 p-0 text-danger"
                              aria-label={`Delete ${spec.displayName(row)}`}
                              title="Delete permanently"
                              onClick={() => setDeleting(row)}
                            >
                              <Trash2 size={15} />
                            </button>
                          ) : null}
                        </div>
                      </td>
                    ) : null}
                  </tr>
                )
              })}
            </tbody>
          </table>
          <TablePager page={paged.page} pageCount={paged.pageCount} total={paged.total} pageSize={paged.pageSize} onPage={paged.setPage} onPageSize={paged.setPageSize} />
        </Card>
      )}

      {editing !== null ? (
        <MasterFormModal
          key={`${editing.row?.id ?? '__new__'}:${entryUnit.preferredUnitId}`}
          spec={spec}
          existing={editing.row}
          onClose={() => setEditing(null)}
        />
      ) : null}

      <ConfirmDialog
        open={deactivating !== null}
        onClose={() => setDeactivating(null)}
        onConfirm={onDeactivateConfirm}
        tone="danger"
        title={`Deactivate ${spec.label.toLowerCase()}?`}
        confirmLabel="Deactivate"
        message={deactivating ? `“${spec.displayName(deactivating)}” will be hidden from pickers but kept for history. You can reactivate it later.` : ''}
      />

      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={onDeleteConfirm}
        tone="danger"
        title={`Permanently delete ${spec.label.toLowerCase()}?`}
        confirmLabel="Delete permanently"
        message={
          deleting
            ? `“${spec.displayName(deleting)}” will be permanently removed. Use Deactivate instead if you need to preserve it for history.`
            : ''
        }
      />
    </div>
  )
}

function MasterFormModal({
  spec,
  existing,
  onClose,
}: {
  spec: MasterView
  existing: BaseEntity | null
  onClose: () => void
}) {
  const entryUnit = useEntryUnitContext()
  const formId = useId()
  const resolver = useMemo<Resolver<FieldValues>>(() => {
    const base = zodResolver(spec.schema) as Resolver<FieldValues>
    return async (values, context, options) => {
      const result = await base(values, context, options)
      // Never discard errors for blank values. Empty master rows break stock,
      // GST, invoice numbering, and payroll calculations, so every schema
      // validation error must remain visible and block submission.
      return Object.keys(result.errors).length ? { values: {}, errors: result.errors } : { values, errors: {} }
    }
  }, [spec.schema])
  const emptyValues = existing ? spec.toForm(existing) : spec.emptyForm()
  if (spec.fields.some((field) => field.name === 'unitId') && entryUnit.preferredUnitId && (!existing || entryUnit.isSingleUnit || !emptyValues.unitId)) {
    emptyValues.unitId = entryUnit.preferredUnitId
  }
  const methods = useForm<FieldValues>({
    resolver,
    defaultValues: emptyValues,
  })

  function onValid(values: FieldValues) {
    try {
      const res = spec.save(values, existing)
      if (!apiEnabled()) toast.success(res.cascade[0] ?? 'Saved')
      onClose()
    } catch (e) {
      toastCommandError(e)
    }
  }

  return (
    <Drawer
      open
      onClose={onClose}
      size="lg"
      title={`${existing ? 'Edit' : 'New'} ${spec.label}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={methods.formState.isSubmitting}>
            {existing ? 'Save changes' : `Create ${spec.label.toLowerCase()}`}
          </Button>
        </>
      }
    >
      <FormProvider {...methods}>
        <form id={formId} onSubmit={methods.handleSubmit(onValid)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {spec.fields.filter((f) => f.name !== 'unitId' || !entryUnit.isSingleUnit).map((f) => (
            <AutoField key={f.name} field={f} disabled={f.name === 'unitId' && entryUnit.isSingleUnit} hint={!existing && f.name === 'unitId' && entryUnit.message ? entryUnit.message : undefined} />
          ))}
        </form>
      </FormProvider>
    </Drawer>
  )
}

function useRenderHelpers(): RenderHelpers {
  const units = useStore((s) => s.masters.units.byId)
  const parts = useStore((s) => s.masters.parts.byId)
  const customers = useStore((s) => s.masters.customers.byId)
  const vendors = useStore((s) => s.masters.vendors.byId)
  const machines = useStore((s) => s.masters.machines.byId)
  const operations = useStore((s) => s.masters.operations.byId)
  return useMemo<RenderHelpers>(
    () => ({
      unitCode: (id) => (id ? units[id]?.code ?? '—' : '—'),
      unitName: (id) => (id ? units[id]?.name ?? '—' : '—'),
      partLabel: (id) => {
        const p = id ? parts[id] : undefined
        return p ? p.partNo : '—'
      },
      customerName: (id) => (id ? customers[id]?.name ?? '—' : '—'),
      vendorName: (id) => (id ? vendors[id]?.name ?? '—' : '—'),
      machineLabel: (id) => (id ? machines[id]?.machineNo ?? '—' : '—'),
      operationLabel: (id) => (id ? operations[id]?.code ?? '—' : '—'),
    }),
    [units, parts, customers, vendors, machines, operations]
  )
}

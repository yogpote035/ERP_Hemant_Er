import { useId } from 'react'
import { useForm, useController } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import type { Dispatch, Inward } from '@/types/domain'
import { toPaise, fromPaise } from '@/lib/money'
import { todayISO } from '@/lib/date'
import { useStore } from '@/store'
import { runSaveDispatch, type DispatchInput } from '@/store/registerCommands'
import { selectAvailableForInward, dispatchTotalQty } from '@/selectors/stock'
import { productionRateSuggestion } from '@/selectors/register'
import { toastCommandError, toastCommandSuccess } from '@/lib/commandToast'
import { Drawer, Button, Field, Input, SearchableDropdown } from '@/components/ui'

const num = (v: unknown): number | undefined => {
  if (v === '' || v === null || v === undefined) return undefined
  const n = Number(v)
  return Number.isNaN(n) ? undefined : n
}

const schema = z
  .object({
    kind: z.enum(['billed', 'rejection']),
    okQty: z.number().int().min(0).optional(),
    mcRejQty: z.number().int().min(0).optional(),
    mfQty: z.number().int().min(0).optional(),
    shinLineQty: z.number().int().min(0).optional(),
    crackQty: z.number().int().min(0).optional(),
    chipOffQty: z.number().int().min(0).optional(),
    forgReturnQty: z.number().int().min(0).optional(),
    raiiQty: z.number().int().min(0).optional(),
    shortQty: z.number().int().min(0).optional(),
    otherQty: z.number().int().min(0).optional(),
    billNo: z.string().optional(),
    billDate: z.string().optional(),
    dispatchDate: z.string().min(1, 'Dispatch date is required'),
    custInvoiceNo: z.string().optional(),
    custInvoiceDate: z.string().optional(),
    rate: z.number().nonnegative().optional(),
  })
  .superRefine((v, ctx) => {
    const total = (v.okQty ?? 0) + (v.mcRejQty ?? 0) + (v.mfQty ?? 0) +
      (v.shinLineQty ?? 0) + (v.crackQty ?? 0) + (v.chipOffQty ?? 0) +
      (v.forgReturnQty ?? 0) + (v.raiiQty ?? 0) + (v.shortQty ?? 0) + (v.otherQty ?? 0)
    if (total <= 0) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter at least one quantity', path: ['okQty'] })
    if (v.kind === 'billed') {
      if (!v.billNo?.trim()) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Required for a billed dispatch', path: ['billNo'] })
      if (!(v.rate && v.rate > 0)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Required for a billed dispatch', path: ['rate'] })
      if (!v.billDate?.trim()) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Bill date is required for a billed dispatch', path: ['billDate'] })
    }
    if (v.billDate && v.dispatchDate && v.billDate < v.dispatchDate) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Bill date cannot be before dispatch date', path: ['billDate'] })
  })
type DispatchFormValues = z.infer<typeof schema>

export function DispatchForm({
  inward,
  existing,
  partNo,
  onClose,
}: {
  inward: Inward
  existing: Dispatch | null
  partNo: string
  onClose: () => void
}) {
  const baseAvailable = useStore((s) => selectAvailableForInward(s, inward.id))
  const defaultRate = useStore((s) => productionRateSuggestion(s, inward.partId)?.ratePaise)
  // On edit, the row's own qty is "available" to it again.
  const available = existing ? baseAvailable + dispatchTotalQty(existing) : baseAvailable

  const { register, handleSubmit, watch, formState, control } = useForm<DispatchFormValues>({
    resolver: zodResolver(schema),
    defaultValues: existing
      ? {
          kind: existing.kind,
          okQty: existing.okQty,
          mcRejQty: existing.mcRejQty,
          mfQty: existing.mfQty,
          shinLineQty: existing.shinLineQty,
          crackQty: existing.crackQty,
          chipOffQty: existing.chipOffQty,
          forgReturnQty: existing.forgReturnQty,
          raiiQty: existing.raiiQty,
          shortQty: existing.shortQty,
          otherQty: existing.otherQty,
          billNo: existing.billNo ?? '',
          billDate: existing.billDate ?? '',
          dispatchDate: existing.dispatchDate ?? '',
          custInvoiceNo: existing.custInvoiceNo ?? '',
          custInvoiceDate: existing.custInvoiceDate ?? '',
          rate: existing.rateSnapshotPaise != null ? fromPaise(existing.rateSnapshotPaise) : undefined,
        }
      : {
          kind: 'billed',
          okQty: undefined,
          mcRejQty: undefined,
          mfQty: undefined,
          shinLineQty: undefined,
          crackQty: undefined,
          chipOffQty: undefined,
          forgReturnQty: undefined,
          raiiQty: undefined,
          shortQty: undefined,
          otherQty: undefined,
          billNo: '',
          billDate: todayISO(),
          dispatchDate: todayISO(),
          custInvoiceNo: '',
          custInvoiceDate: '',
          rate: defaultRate != null ? fromPaise(defaultRate) : undefined,
        },
  })

  const formId = useId()
  const kind = watch('kind')
  const { field: kindField } = useController({ name: 'kind', control })
  const total = (num(watch('okQty')) ?? 0) + (num(watch('mcRejQty')) ?? 0) + (num(watch('mfQty')) ?? 0) +
    (num(watch('shinLineQty')) ?? 0) + (num(watch('crackQty')) ?? 0) + (num(watch('chipOffQty')) ?? 0) +
    (num(watch('forgReturnQty')) ?? 0) + (num(watch('raiiQty')) ?? 0) + (num(watch('shortQty')) ?? 0) +
    (num(watch('otherQty')) ?? 0)
  const over = total > available
  const err = (k: keyof DispatchFormValues) => {
    const m = formState.errors[k]?.message
    return typeof m === 'string' ? m : undefined
  }
  // Field renders the error <p> with id `${htmlFor}-error`; point the control at it.
  const descId = (k: keyof DispatchFormValues) => (err(k) ? `${String(k)}-error` : undefined)
  const numReg = (k: keyof DispatchFormValues) => register(k, { setValueAs: num })

  function onValid(v: DispatchFormValues) {
    const input: DispatchInput = {
      id: existing?.id,
      inwardId: inward.id,
      kind: v.kind,
      okQty: v.okQty ?? 0,
      mcRejQty: v.mcRejQty ?? 0,
      mfQty: v.mfQty ?? 0,
      shinLineQty: v.shinLineQty ?? 0,
      crackQty: v.crackQty ?? 0,
      chipOffQty: v.chipOffQty ?? 0,
      forgReturnQty: v.forgReturnQty ?? 0,
      raiiQty: v.raiiQty ?? 0,
      shortQty: v.shortQty ?? 0,
      otherQty: v.otherQty ?? 0,
      billNo: v.billNo?.trim() || undefined,
      billDate: v.billDate || undefined,
      dispatchDate: v.dispatchDate || undefined,
      custInvoiceNo: v.custInvoiceNo?.trim() || undefined,
      custInvoiceDate: v.custInvoiceDate || undefined,
      ratePaise: v.kind === 'billed' && v.rate != null ? toPaise(v.rate) : undefined,
    }
    try {
      const res = runSaveDispatch(input)
      toastCommandSuccess(existing ? 'Dispatch updated' : 'Dispatch saved', res.cascade)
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
      title={existing ? 'Edit dispatch' : 'Record dispatch'}
      description={existing
        ? `Challan ${inward.challanNo} · ${partNo} · saved details loaded — add the Tier 1 customer invoice below`
        : `Challan ${inward.challanNo} · ${partNo}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={formState.isSubmitting} disabled={over || total <= 0}>
            {existing ? 'Save changes' : 'Save dispatch'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit(onValid)} className="space-y-4">
        <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
          <span className="text-muted">Available on this challan</span>
          <span className="mono font-semibold">{available.toLocaleString('en-IN')}</span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Type" htmlFor="kind">
            <SearchableDropdown
              id="kind"
              value={kindField.value}
              onChange={(v) => kindField.onChange(v)}
              options={[
                { value: 'billed', label: 'Billed (job work out)' },
                { value: 'rejection', label: 'Rejection / return' },
              ]}
            />
          </Field>
          <Field
            label={kind === 'billed' ? 'Bill no.' : 'Rejection DC no.'}
            htmlFor="billNo"
            required={kind === 'billed'}
            error={err('billNo')}
            hint={kind === 'billed' ? 'Groups dispatches into one draft invoice' : undefined}
          >
            <Input id="billNo" {...register('billNo')} aria-invalid={err('billNo') ? true : undefined} aria-describedby={descId('billNo')} />
          </Field>
        </div>

        <div className="rounded-lg border border-primary/30 bg-primary/5 p-3">
          <div className="mb-2 text-[12px] font-semibold text-fg">Tier 1 customer invoice (optional at Delivery Challan stage)</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Customer invoice no." htmlFor="custInvoiceNo" hint="Enter later when the Tier 1 customer generates it">
              <Input id="custInvoiceNo" {...register('custInvoiceNo')} />
            </Field>
            <Field label="Customer invoice date" htmlFor="custInvoiceDate">
              <Input id="custInvoiceDate" type="date" {...register('custInvoiceDate')} />
            </Field>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="OK qty" htmlFor="okQty" error={err('okQty')}>
            <Input id="okQty" type="number" min={0} aria-invalid={err('okQty') ? true : undefined} aria-describedby={descId('okQty')} {...numReg('okQty')} />
          </Field>
          <Field label="Machine-rej qty" htmlFor="mcRejQty" error={err('mcRejQty')}>
            <Input id="mcRejQty" type="number" min={0} {...numReg('mcRejQty')} />
          </Field>
          <Field label="RM-fault qty" htmlFor="mfQty" error={err('mfQty')}>
            <Input id="mfQty" type="number" min={0} {...numReg('mfQty')} />
          </Field>
          <Field label="Shin Line" htmlFor="shinLineQty" error={err('shinLineQty')}>
            <Input id="shinLineQty" type="number" min={0} {...numReg('shinLineQty')} />
          </Field>
          <Field label="Crack" htmlFor="crackQty" error={err('crackQty')}>
            <Input id="crackQty" type="number" min={0} {...numReg('crackQty')} />
          </Field>
          <Field label="Chip Off" htmlFor="chipOffQty" error={err('chipOffQty')}>
            <Input id="chipOffQty" type="number" min={0} {...numReg('chipOffQty')} />
          </Field>
          <Field label="Forg Return" htmlFor="forgReturnQty" error={err('forgReturnQty')}>
            <Input id="forgReturnQty" type="number" min={0} {...numReg('forgReturnQty')} />
          </Field>
          <Field label="RAII" htmlFor="raiiQty" error={err('raiiQty')}>
            <Input id="raiiQty" type="number" min={0} {...numReg('raiiQty')} />
          </Field>
          <Field label="Short Qty" htmlFor="shortQty" error={err('shortQty')}>
            <Input id="shortQty" type="number" min={0} {...numReg('shortQty')} />
          </Field>
          <Field label="Other" htmlFor="otherQty" error={err('otherQty')}>
            <Input id="otherQty" type="number" min={0} {...numReg('otherQty')} />
          </Field>
        </div>

        <div className={`text-sm ${over ? 'text-danger' : 'text-muted'}`}>
          Total this dispatch: <span className="mono font-semibold">{total.toLocaleString('en-IN')}</span>
          {over ? ' — exceeds available!' : ` of ${available.toLocaleString('en-IN')}`}
        </div>

        {kind === 'billed' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Rate per piece (₹)" htmlFor="rate" required error={err('rate')} hint="Defaults to the latest production rate">
              <Input id="rate" type="number" step="0.01" min={0} aria-invalid={err('rate') ? true : undefined} aria-describedby={descId('rate')} {...register('rate', { setValueAs: num })} />
            </Field>
            <Field label="Bill date" htmlFor="billDate" required error={err('billDate')}>
              <Input id="billDate" type="date" {...register('billDate')} />
            </Field>
            <Field label="Dispatch date" htmlFor="dispatchDate" required error={err('dispatchDate')}>
              <Input id="dispatchDate" type="date" {...register('dispatchDate')} />
            </Field>
          </div>
        ) : (
          <Field label="Dispatch / return date" htmlFor="dispatchDate" className="sm:max-w-xs">
            <Input id="dispatchDate" type="date" {...register('dispatchDate')} />
          </Field>
        )}
      </form>
    </Drawer>
  )
}

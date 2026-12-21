import { useEffect, useMemo, useRef, useState } from 'react'
import { Columns3 } from 'lucide-react'

export interface ColumnOption {
  key: string
  label: string
  required?: boolean
}

export function useColumnVisibility(storageKey: string, columns: ColumnOption[]) {
  const defaults = useMemo(() => columns.map((c) => c.key), [columns])
  const [visible, setVisible] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(`hew.columns.${storageKey}`) ?? 'null')
      return Array.isArray(saved) ? saved.filter((key) => columns.some((c) => c.key === key)) : defaults
    } catch { return defaults }
  })
  useEffect(() => { localStorage.setItem(`hew.columns.${storageKey}`, JSON.stringify(visible)) }, [storageKey, visible])
  const isVisible = (key: string) => visible.includes(key)
  const toggle = (key: string) => setVisible((current) => current.includes(key) ? current.filter((v) => v !== key) : [...current, key])
  const reset = () => setVisible(defaults)
  return { visible, isVisible, toggle, reset }
}

export function ColumnVisibility({ columns, visible, onToggle, onReset }: {
  columns: ColumnOption[]
  visible: string[]
  onToggle: (key: string) => void
  onReset: () => void
}) {
  const menuRef = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (menuRef.current?.open && !menuRef.current.contains(event.target as Node)) menuRef.current.open = false
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && menuRef.current?.open) {
        menuRef.current.open = false
        menuRef.current.querySelector('summary')?.focus()
      }
    }
    document.addEventListener('mousedown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [])

  return (
    <details ref={menuRef} className="relative">
      <summary className="flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-md border border-border bg-card px-3 text-[12px] font-medium text-fg shadow-sm hover:bg-muted">
        <Columns3 size={14} /> Columns
      </summary>
      <div className="absolute right-0 z-30 mt-2 w-56 rounded-lg border border-border bg-card p-2 shadow-xl">
        <div className="mb-1 flex items-center justify-between px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-fg">
          <span>Show columns</span>
          <button type="button" className="text-primary hover:underline" onClick={onReset}>Reset</button>
        </div>
        {columns.map((column) => (
          <label key={column.key} className="flex items-center gap-2 rounded px-2 py-1.5 text-[12px] hover:bg-muted">
            <input type="checkbox" checked={visible.includes(column.key)} disabled={column.required} onChange={() => onToggle(column.key)} />
            <span>{column.label}</span>
          </label>
        ))}
      </div>
    </details>
  )
}

import type { ReactNode } from 'react'

export function LabHeading({ children }: { children: string }): React.JSX.Element {
  return (
    <h2 className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
      {children}
    </h2>
  )
}

export function LabSection({
  title,
  children
}: {
  title: string
  children: ReactNode
}): React.JSX.Element {
  return (
    <section className="flex flex-col gap-2 border-b border-border px-3 py-2.5">
      <LabHeading>{title}</LabHeading>
      {children}
    </section>
  )
}

export function LabRow({
  label,
  children
}: {
  label: string
  children: ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-h-6 items-center justify-between gap-2 text-xs">
      <span>{label}</span>
      {children}
    </div>
  )
}

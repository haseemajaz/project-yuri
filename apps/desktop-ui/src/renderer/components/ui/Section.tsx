/**
 * One block inside a view: a display heading, an optional count on the right,
 * a rule, and the block's own copy. Every view is a stack of these, so the
 * rhythm is decided once here rather than per view.
 */
interface SectionProps {
  title: string
  count?: React.ReactNode
  note?: React.ReactNode
  children: React.ReactNode
}

export default function Section({ title, count, note, children }: SectionProps) {
  return (
    <section className="viewsec">
      <h3>
        {title}
        {count !== undefined && count !== null && <span className="ct">{count}</span>}
      </h3>
      <div className="rule" />
      {note && <p>{note}</p>}
      {children}
    </section>
  )
}

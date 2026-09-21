/**
 * A labelled on/off switch — the shape every boolean setting uses.
 *
 * A real <button role="switch">, not a checkbox: the whole row is the target
 * (a 21px checkbox is a hard thing to hit), and the label is bound with
 * aria-labelledby so a screen reader announces the setting rather than "on".
 */
interface SwitchProps {
  id: string
  title: string
  sub?: React.ReactNode
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
}

export default function Switch({ id, title, sub, checked, onChange, disabled }: SwitchProps) {
  return (
    <div className="switch">
      <div className="switch-main">
        <div className="switch-title" id={`${id}-label`}>{title}</div>
        {sub && <div className="switch-sub">{sub}</div>}
      </div>
      <button
        type="button"
        role="switch"
        className="switch-btn"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      />
    </div>
  )
}

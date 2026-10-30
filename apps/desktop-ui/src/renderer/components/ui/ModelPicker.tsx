import type { ModelOption } from '../../lib/brain-choice'
import SearchSelect from './SearchSelect'

/**
 * A model picker: searchable and grouped by provider (`provider/model`) when the agent listed
 * models, free text when it listed none (opencode unreachable). Settings → Her brain and the
 * specialist form share it.
 */
export default function ModelPicker({ id, models, value, none, onChange }: { id: string; models: ModelOption[]; value: string; none?: string; onChange: (v: string) => void }) {
  if (models.length === 0) {
    return <input id={id} type="text" value={value} onChange={(e) => onChange(e.target.value)} placeholder={none ?? 'provider/model'} />
  }
  const byProvider = new Map<string, ModelOption[]>()
  for (const m of models) {
    const at = m.model.indexOf('/')
    const key = at === -1 ? '' : m.model.slice(0, at)
    byProvider.set(key, [...(byProvider.get(key) ?? []), m])
  }
  const listed = models.some((m) => m.model === value)
  return (
    <SearchSelect
      id={id}
      wide
      value={value}
      onChange={onChange}
      searchPlaceholder="Search models…"
      groups={[
        {
          label: '',
          options: [
            ...(none !== undefined ? [{ value: '', label: none }] : []),
            ...(value && !listed ? [{ value, label: value, hint: 'current — not offered' }] : []),
          ],
        },
        ...[...byProvider].map(([label, list]) => ({
          label,
          // The group already names the provider, so the full name gets the row; the id stays searchable.
          options: list.map((m) => ({ value: m.model, label: m.label, keywords: m.model })),
        })),
      ]}
    />
  )
}

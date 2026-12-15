import type { ReactNode } from 'react'

export type JsonSchema = Record<string, unknown>

// Pydantic represents an optional list/enum as anyOf:[<schema>, {type:"null"}].
function formField(field: JsonSchema): JsonSchema {
  const variants = field.anyOf ?? field.oneOf
  if (Array.isArray(variants) && variants.length === 2 && variants.some((v) => v?.type === 'null')) {
    const value = variants.find((v) => v && typeof v === 'object' && v.type !== 'null')
    if (value) return { ...value, ...field, nullable: true }
  }
  if (Array.isArray(field.type) && field.type.length === 2 && field.type.includes('null')) {
    return { ...field, type: field.type.find((t) => t !== 'null'), nullable: true }
  }
  return field
}

export function schemaProps(schema: JsonSchema | undefined): Array<[string, JsonSchema]> {
  const properties = schema?.properties
  if (!properties || typeof properties !== 'object') return []
  return Object.entries(properties as Record<string, JsonSchema>).filter(
    (entry): entry is [string, JsonSchema] => Boolean(entry[1]) && typeof entry[1] === 'object',
  ).map(([name, field]) => [name, formField(field)])
}

export function requiredKeys(schema: JsonSchema | undefined): Set<string> {
  const required = schema?.required
  return new Set(Array.isArray(required) ? required.filter((item): item is string => typeof item === 'string') : [])
}

export function enumValues(field: JsonSchema): string[] {
  const values = (field.enum ?? field.oneOf) as unknown
  if (!Array.isArray(values)) return []
  return values
    .map((item) => (typeof item === 'string' ? item : (item as { const?: string })?.const))
    .filter((item): item is string => typeof item === 'string')
}

export function defaultValue(field: JsonSchema): unknown {
  if (field.default !== undefined) return field.default
  if (field.nullable) return null
  const type = field.type
  if (type === 'boolean') return false
  if (type === 'array') return []
  const choices = enumValues(field)
  if (choices.length > 0) return choices[0]
  return ''
}

export function defaultsFor(schema: JsonSchema | undefined): Record<string, unknown> {
  const next: Record<string, unknown> = {}
  for (const [name, field] of schemaProps(schema)) next[name] = defaultValue(field)
  return next
}

export function parseValue(field: JsonSchema, raw: string, asJson: boolean): unknown {
  if (asJson) return JSON.parse(raw)
  const type = field.type
  if (type === 'integer' || type === 'number') {
    if (raw.trim() === '') return undefined
    const value = Number(raw)
    if (Number.isNaN(value)) throw new Error('not a number')
    return value
  }
  if (type === 'array') {
    return raw
      .split(/[,，]/u)
      .map((part) => part.trim())
      .filter(Boolean)
  }
  return raw
}

export function buildArguments(
  schema: JsonSchema | undefined,
  values: Record<string, unknown>,
): Record<string, unknown> {
  const converted: Record<string, unknown> = {}
  const required = requiredKeys(schema)
  for (const [name, field] of schemaProps(schema)) {
    const value = values[name]
    if (field.nullable && (value == null || value === '')) {
      if (required.has(name) || field.default === null || value === '') converted[name] = null
      continue
    }
    if (value === '' && !required.has(name)) continue
    const isJsonField =
      field.type === 'object' ||
      (field.type === 'array' && (field.items as JsonSchema | undefined)?.type === 'object')
    if (isJsonField && typeof value === 'string') {
      if (value.trim() === '' && !required.has(name)) continue
      converted[name] = parseValue(field, value, true)
    } else if (field.type === 'array' && typeof value === 'string') {
      converted[name] = parseValue(field, value, false)
    } else {
      converted[name] = value
    }
  }
  return converted
}

function Field({
  name,
  field,
  required,
  value,
  onChange,
}: {
  name: string
  field: JsonSchema
  required: boolean
  value: unknown
  onChange: (value: unknown) => void
}) {
  const nullableBoolean = field.nullable === true && field.type === 'boolean'
  const choices = nullableBoolean ? ['true', 'false'] : enumValues(field)
  const type = String(field.type ?? '')
  const isComplex = type === 'object' || (type === 'array' && field.items && (field.items as JsonSchema)?.type === 'object')
  const label = typeof field.title === 'string' && field.title ? field.title : name
  const help = typeof field.description === 'string' ? field.description : ''

  return (
    <label className="block space-y-1">
      <span className="flex items-baseline gap-1 text-[11px] text-[var(--color-text-secondary)]">
        <span className="font-mono">{label}</span>
        {required && <span className="text-[var(--color-error)]">*</span>}
        <span className="text-[10px] text-[var(--color-text-muted)]">{type}</span>
      </span>
      {help && <span className="block text-[10px] leading-relaxed text-[var(--color-text-muted)]">{help}</span>}
      {choices.length > 0 ? (
        <select
          aria-label={name}
          value={String(value ?? '')}
          onChange={(event) => {
            const selected = event.target.value
            onChange(nullableBoolean && selected !== '' ? selected === 'true' : selected)
          }}
          className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1 text-xs"
        >
          {Boolean(field.nullable) && <option value="">—</option>}
          {choices.map((choice) => (
            <option key={choice} value={choice}>
              {choice}
            </option>
          ))}
        </select>
      ) : type === 'boolean' ? (
        <input
          aria-label={name}
          type="checkbox"
          checked={value === true}
          onChange={(event) => onChange(event.target.checked)}
          className="accent-[var(--color-accent)]"
        />
      ) : isComplex ? (
        <textarea
          aria-label={name}
          value={typeof value === 'string' ? value : JSON.stringify(value ?? (field.nullable ? null : type === 'array' ? [] : {}), null, 2)}
          onChange={(event) => onChange(event.target.value)}
          rows={3}
          spellCheck={false}
          className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1 font-mono text-[11px]"
        />
      ) : type === 'integer' || type === 'number' ? (
        <input
          aria-label={name}
          type="number"
          value={value === '' || value == null ? '' : String(value)}
          onChange={(event) => onChange(event.target.value === '' ? '' : Number(event.target.value))}
          className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1 text-xs"
        />
      ) : (
        <input
          aria-label={name}
          type="text"
          value={
            Array.isArray(value)
              ? value.join(', ')
              : typeof value === 'string'
                ? value
                : value == null
                  ? ''
                  : JSON.stringify(value)
          }
          onChange={(event) => onChange(event.target.value)}
          className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1 text-xs"
        />
      )}
    </label>
  )
}

export function SchemaForm({
  schema,
  values,
  onChange,
  empty,
}: {
  schema: JsonSchema | undefined
  values: Record<string, unknown>
  onChange: (name: string, value: unknown) => void
  empty?: ReactNode
}) {
  const properties = schemaProps(schema)
  const required = requiredKeys(schema)
  if (properties.length === 0) return <>{empty ?? null}</>
  return (
    <div className="space-y-2">
      {properties.map(([name, field]) => (
        <Field
          key={name}
          name={name}
          field={field}
          required={required.has(name)}
          value={values[name]}
          onChange={(value) => onChange(name, value)}
        />
      ))}
    </div>
  )
}

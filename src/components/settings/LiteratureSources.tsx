import { useLayoutEffect, useState } from 'react'
import { BUILTIN_SOURCES, saveSource, useLiteratureCatalog, type CustomSource, type SourceKind } from '@/services/literature'
import type { Language } from '@/stores/settingsStore'

type Catalog = ReturnType<typeof useLiteratureCatalog>
const input = 'mt-1 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-2 text-sm text-[var(--color-text-primary)]'
const link = 'text-xs font-medium text-[var(--color-accent)] hover:underline disabled:opacity-50'

function SourceEditor({ lang, catalog, initial, close, saved }: {
  lang: Language; catalog: Catalog; initial?: CustomSource; close: () => void
  saved?: (key: CustomSource['key']) => void
}) {
  const zh = lang === 'zh'
  const [kind, setKind] = useState<SourceKind>(initial?.kind ?? 'web')
  const [label, setLabel] = useState(initial?.label ?? '')
  const [domain, setDomain] = useState(initial?.domain ?? '')
  const [tool, setTool] = useState(initial?.tool ?? '')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const api = kind === 'wos' || kind === 'scopus'
  const options: Record<SourceKind, string> = {
    web: zh ? '网页检索' : 'Web search',
    wos: 'Web of Science Starter API', scopus: 'Scopus API',
    mcp: zh ? 'MCP 检索工具' : 'MCP search tool',
  }
  async function submit() {
    setBusy(true)
    setError('')
    const data: Record<string, string> = { label: label.trim(), kind }
    if (kind === 'web') data.domain = domain.trim()
    if (kind === 'mcp') data.tool = tool
    if (api && secret.trim()) data.api_key = secret.trim()
    try {
      const key = await saveSource(catalog.base, initial?.key, data)
      if (key) saved?.(key)
      close()
    } catch (e) {
      const code = e instanceof Error ? e.message : ''
      const errors: Record<string, string> = {
        invalid_domain: zh ? '请输入公开网站域名，不含路径、端口或查询参数。' : 'Enter a public domain without a path, port or query.',
        duplicate_name: zh ? '该名称已被使用。' : 'This name is already in use.',
        invalid_api_key: zh ? '请检查 API Key 格式。' : 'Check the API key format.',
        invalid_tool: zh ? '工具不可用，请刷新后重选。' : 'Tool unavailable. Refresh and choose again.',
      }
      setError(errors[code] ?? (zh ? '保存失败，请检查来源和 Engine 连接。' : 'Could not save. Check the source and Engine connection.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <fieldset disabled={busy} className="mt-3 space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 text-xs text-[var(--color-text-secondary)]">
      <legend className="px-1 font-medium">{initial ? (zh ? '编辑文献来源' : 'Edit literature source') : (zh ? '添加文献来源' : 'Add literature source')}</legend>
      <label className="block">{zh ? '检索方式' : 'Search method'}
        <select className={input} value={kind} disabled={!!initial} onChange={(e) => {
          const next = e.target.value as SourceKind
          setKind(next)
          setSecret('')
          setError('')
          if (!label.trim() || (kind === 'wos' && label === 'Web of Science') || (kind === 'scopus' && label === 'Scopus')) {
            setLabel(next === 'wos' ? 'Web of Science' : next === 'scopus' ? 'Scopus' : '')
          }
        }}>
          {Object.entries(options).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </label>
      <label className="block">{zh ? '来源名称' : 'Source name'}
        <input className={input} value={label} maxLength={70} placeholder="IEEE Xplore" onChange={(e) => setLabel(e.target.value)} />
      </label>
      {kind === 'web' && <>
        <label className="block">{zh ? '网站域名' : 'Website domain'}
          <input className={input} value={domain} placeholder="ieeexplore.ieee.org" onChange={(e) => setDomain(e.target.value)} />
        </label>
        <p>{zh ? '仅检索此域名下公开可搜索的页面，无法使用机构登录权限。' : 'Only publicly indexed pages on this domain are searched. Institutional sign-in is not used.'}</p>
      </>}
      {api && <>
        <label className="block">API Key
          <input className={input} type="password" autoComplete="new-password" value={secret}
            placeholder={initial ? (zh ? '留空保留已保存的密钥' : 'Leave blank to keep the saved key') : undefined}
            onChange={(e) => setSecret(e.target.value)} />
        </label>
        <p>{zh ? '密钥保存在当前 Engine。实际可检索范围取决于数据库授权。' : 'The key is stored on the current Engine. Coverage depends on database access.'}</p>
      </>}
      {kind === 'mcp' && <>
        <label className="block">{zh ? '已连接的检索工具' : 'Connected search tool'}
          <select className={input} value={tool} onChange={(e) => setTool(e.target.value)}>
            <option value="">{zh ? '选择工具' : 'Select a tool'}</option>
            {catalog.tools.map((t) => <option value={t.tool} key={t.tool}>{t.server} / {t.original} ({t.field})</option>)}
          </select>
        </label>
        <p>{zh ? '请选择能用单个检索词调用、返回论文链接或 DOI 的工具。' : 'Choose a tool that accepts one search query and returns article URLs or DOIs.'} <button type="button" className={link} onClick={catalog.reload}>{zh ? '刷新' : 'Refresh'}</button></p>
      </>}
      {error && <p role="alert" className="text-[var(--color-danger)]">{error}</p>}
      <div className="flex justify-end gap-3">
        <button type="button" onClick={close}>{zh ? '取消' : 'Cancel'}</button>
        <button type="button" disabled={!label.trim() || (api && !initial && !secret.trim()) || (kind === 'web' && !domain.trim()) || (kind === 'mcp' && !tool)}
          className="rounded-lg bg-[var(--color-accent)] px-3 py-2 text-white disabled:opacity-50" onClick={() => void submit()}>
          {zh ? '保存来源' : 'Save source'}
        </button>
      </div>
    </fieldset>
  )
}

export function SourceControls({ lang, catalog, added, onEditingChange }: {
  lang: Language; catalog: Catalog; added?: (key: CustomSource['key']) => void
  onEditingChange?: (editing: boolean) => void
}) {
  const zh = lang === 'zh'
  const [edit, setEdit] = useState<CustomSource | 'new' | null>(null)
  const [removing, setRemoving] = useState('')
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  useLayoutEffect(() => {
    onEditingChange?.(edit !== null)
    return () => onEditingChange?.(false)
  }, [edit, onEditingChange])

  async function remove(key: string) {
    setBusy(true)
    setError(false)
    try {
      await saveSource(catalog.base, key, null)
      setRemoving('')
    } catch { setError(true) } finally { setBusy(false) }
  }
  return <div className="mt-3 text-xs text-[var(--color-text-secondary)]">
    {!added && catalog.sources.map((s) => (
      <div key={s.key} className="flex items-center gap-3 border-b border-[var(--color-border)] py-3">
        <div className="min-w-0 flex-1 break-words">
          <div className="text-sm font-medium text-[var(--color-text-primary)]">{s.label}</div>
          <div className="mt-1">{s.domain || s.tool || (s.kind === 'wos' ? 'Web of Science Starter API' : 'Scopus API')}</div>
        </div>
        {removing === s.key ? <>
          <button type="button" disabled={busy} onClick={() => setRemoving('')}>{zh ? '取消' : 'Cancel'}</button>
          <button type="button" disabled={busy} className="text-[var(--color-danger)]" onClick={() => void remove(s.key)}>{zh ? '确认删除' : 'Confirm removal'}</button>
        </> : <>
          <button type="button" className={link} onClick={() => { setRemoving(''); setEdit(s) }}>{zh ? '编辑' : 'Edit'}</button>
          <button type="button" onClick={() => { setEdit(null); setRemoving(s.key) }}>{zh ? '删除' : 'Remove'}</button>
        </>}
      </div>
    ))}
    {(catalog.failed || error) && <p className="mt-2">{zh ? '自定义来源不可用，请检查 Engine 连接和版本。' : 'Custom sources unavailable. Check the Engine connection and version.'} <button type="button" className={link} onClick={() => { setError(false); catalog.reload() }}>{zh ? '重试' : 'Retry'}</button></p>}
    {edit ? <SourceEditor key={edit === 'new' ? edit : edit.key} lang={lang} catalog={catalog}
      initial={edit === 'new' ? undefined : edit} close={() => setEdit(null)} saved={added} />
      : <button type="button" className={link + ' mt-2'} onClick={() => { setRemoving(''); setEdit('new') }}>
        ＋ {zh ? '添加文献来源' : 'Add literature source'}
      </button>}
  </div>
}

export function LiteratureSources({ lang }: { lang: Language }) {
  const catalog = useLiteratureCatalog()
  const zh = lang === 'zh'
  return <section className="space-y-3 text-sm text-[var(--color-text-secondary)]">
    <h3 className="font-semibold text-[var(--color-text-primary)]">{zh ? '文献来源' : 'Literature sources'}</h3>
    <p>{zh ? '当前 Engine 的所有项目均可使用。启动文献调研时可单独勾选，删除来源不会删除已有的调研记录。' : 'Available to all projects on this Engine. Select sources per run. Removing a source preserves past records.'}</p>
    <div className="flex flex-wrap gap-2">{BUILTIN_SOURCES.map((s) => <span key={s.key} className="rounded-md border border-[var(--color-border)] px-2 py-1 text-xs">{s.label}</span>)}</div>
    <SourceControls key={catalog.base} lang={lang} catalog={catalog} />
  </section>
}

import { useEffect, useMemo, useState } from 'react'

import {
  SchemaForm,
  buildArguments,
  defaultsFor,
  schemaProps,
  type JsonSchema,
} from '@/components/mcp/SchemaForm'
import { cn } from '@/lib/utils'
import { answerInteraction } from '@/services/mcp'
import { useAgentStore } from '@/stores/agentStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { InteractionContext } from './InteractionContext'
import { isTeamAgentRole, TEAM_ROLE_VISUALS } from './teamRoles'
import { t } from '@/i18n'
import type {
  AskUserInteraction,
  ConfirmToolInteraction,
  McpFormInteraction,
  UserInteractionRequest,
  UserQuestion,
} from '@/types'

type Answers = Record<string, string | string[]>

function answerMetadata(interaction: UserInteractionRequest) {
  return {
    _user: true,
    _interaction_answer: true,
    ...(interaction.workflow_run_id && { workflow_run_id: interaction.workflow_run_id }),
    ...(isTeamAgentRole(interaction.speaker) && { speaker: 'user', message_kind: 'answer' }),
    ...(interaction.task_id && { task_id: interaction.task_id }),
    ...(interaction.task_label && { task_label: interaction.task_label }),
  }
}

function initialAnswers(questions: UserQuestion[]): Answers {
  const answers: Answers = {}
  for (const question of questions) {
    if (question.default === undefined) continue
    answers[question.id] = Array.isArray(question.default)
      ? question.default
      : question.default
  }
  return answers
}

function initialCustom(questions: UserQuestion[]): Record<string, string> {
  const custom: Record<string, string> = {}
  for (const question of questions) {
    if (question.kind === 'text' && typeof question.default === 'string') {
      custom[question.id] = question.default
    }
  }
  return custom
}

function answerText(question: UserQuestion, answers: Answers, custom: Record<string, string>): string | string[] | null {
  const customText = (custom[question.id] ?? '').trim()
  const selected = answers[question.id]
  if (question.kind === 'multi') {
    const values = Array.isArray(selected) ? selected : []
    return customText ? [...values, customText] : values
  }
  if (customText) return customText
  if (typeof selected === 'string' && selected.trim()) return selected
  return null
}

function optionLabel(question: UserQuestion, value: string): string {
  return question.options.find((option) => option.value === value)?.label ?? value
}

function formatAskUserAnswer(
  questions: UserQuestion[],
  answers: Answers,
  lang: 'zh' | 'en',
): string {
  const separator = lang === 'zh' ? '：' : ': '
  const joiner = lang === 'zh' ? '、' : ', '
  const lines: string[] = []
  for (const question of questions) {
    const answer = answers[question.id]
    if (answer === undefined) continue
    const values = Array.isArray(answer) ? answer : [answer]
    if (values.length === 0) continue
    const display = values.map((value) => optionLabel(question, value)).join(joiner)
    if (!display) continue
    const heading = (question.header?.trim() || question.question)
      .replace(/\s+/g, ' ')
      .replace(/[\s?？:：.。]+$/u, '')
    lines.push(`${heading}${separator}${display}`)
  }
  return lines.join('\n')
}

function formatMcpValue(field: JsonSchema, value: unknown, lang: 'zh' | 'en'): string {
  if (typeof value === 'boolean') {
    return value ? (lang === 'zh' ? '开启' : 'on') : (lang === 'zh' ? '关闭' : 'off')
  }
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join(', ')
  }
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${key}=${typeof item === 'string' ? item : JSON.stringify(item)}`)
      .join(', ')
  }
  if (value == null || value === '') return lang === 'zh' ? '未设置' : 'not set'
  return String(value)
}

function formatMcpFormAnswer(
  interaction: McpFormInteraction,
  argumentsPayload: Record<string, unknown>,
  initial: Record<string, unknown>,
  lang: 'zh' | 'en',
): string {
  if (argumentsPayload.cancelled === true) {
    return lang === 'zh' ? '已取消参数设置' : 'Cancelled parameter form'
  }
  const rows: Array<{ label: string; value: string; changed: boolean }> = []
  for (const [name, field] of schemaProps(interaction.schema as JsonSchema)) {
    if (!(name in argumentsPayload)) continue
    const value = argumentsPayload[name]
    const label = typeof field.title === 'string' && field.title ? field.title : name
    rows.push({
      label,
      value: formatMcpValue(field, value, lang),
      changed: JSON.stringify(value) !== JSON.stringify(initial[name]),
    })
  }
  const changed = rows.filter((row) => row.changed)
  const visible = changed.length > 0 ? changed : rows
  const title = lang === 'zh' ? '已提交参数' : 'Submitted arguments'
  return [title, ...visible.map((row) => `${row.label}: ${row.value}`)].join('\n')
}

function QuestionBlock({
  question,
  value,
  custom,
  lang,
  onSelect,
  onCustom,
}: {
  question: UserQuestion
  value: string | string[] | undefined
  custom: string
  lang: 'zh' | 'en'
  onSelect: (value: string) => void
  onCustom: (value: string) => void
}) {
  const selected = new Set(Array.isArray(value) ? value : value ? [value] : [])
  return (
    <div className="space-y-2">
      <div>
        {question.header && (
          <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
            {question.header}
          </div>
        )}
        <div className="text-xs font-medium text-[var(--color-text-primary)]">{question.question}</div>
      </div>
      {question.kind !== 'text' && question.options.length > 0 && (
        <div className="space-y-1.5">
          {question.options.map((option) => {
            const active = selected.has(option.value)
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => onSelect(option.value)}
                className={`flex w-full items-start gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${
                  active
                    ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10'
                    : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'
                }`}
              >
                <span className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center border ${
                  question.kind === 'multi' ? 'rounded-[3px]' : 'rounded-full'
                } ${active ? 'border-[var(--color-accent)] bg-[var(--color-accent)]' : 'border-[var(--color-border)]'}`}>
                  {active && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                </span>
                <span className="min-w-0">
                  <span className="block text-xs text-[var(--color-text-primary)]">{option.label}</span>
                  {option.description && (
                    <span className="mt-0.5 block text-[10px] leading-relaxed text-[var(--color-text-muted)]">
                      {option.description}
                    </span>
                  )}
                </span>
              </button>
            )
          })}
        </div>
      )}
      {(question.kind === 'text' || question.allow_custom) && (
        <textarea
          value={custom}
          aria-label={lang === 'zh' ? `${question.question}的自定义答案` : `Custom answer for ${question.question}`}
          onChange={(event) => onCustom(event.target.value)}
          rows={2}
          placeholder={lang === 'zh' ? '也可以直接输入你的答案…' : 'Or type your own answer…'}
          className="w-full resize-y rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-3 py-2 text-xs outline-none focus:border-[var(--color-accent)]"
        />
      )}
    </div>
  )
}

function isAnswered(
  question: UserQuestion,
  answers: Answers,
  custom: Record<string, string>,
): boolean {
  if (question.required === false) return true
  const answer = answerText(question, answers, custom)
  return Array.isArray(answer) ? answer.length > 0 : Boolean(answer)
}

function AskUserCard({
  interaction,
  conversationId,
}: {
  interaction: AskUserInteraction
  conversationId: string
}) {
  const uiLang = useSettingsStore((state) => state.language)
  const lang = interaction.locale ?? (uiLang === 'zh' ? 'zh' : 'en')
  const [answers, setAnswers] = useState<Answers>(() => initialAnswers(interaction.questions))
  const [custom, setCustom] = useState<Record<string, string>>(() => initialCustom(interaction.questions))
  const [step, setStep] = useState(0)
  const [stepError, setStepError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setAnswers(initialAnswers(interaction.questions))
    setCustom(initialCustom(interaction.questions))
    setStep(0)
    setStepError(null)
    setError(null)
  }, [interaction.interaction_id, interaction.questions])

  const questions = interaction.questions
  const total = questions.length
  const safeStep = total === 0 ? 0 : Math.min(step, total - 1)
  const currentQuestion = questions[safeStep]
  const isLast = total === 0 || safeStep === total - 1
  const currentAnswered = currentQuestion ? isAnswered(currentQuestion, answers, custom) : true
  const firstUnanswered = questions.findIndex((question) => !isAnswered(question, answers, custom))

  const missingAnswerMessage = lang === 'zh'
    ? '请先回答这个问题再继续。'
    : 'Please answer this question before continuing.'

  const goNext = () => {
    if (!currentAnswered) {
      setStepError(missingAnswerMessage)
      return
    }
    setStepError(null)
    setStep((existing) => Math.min(existing + 1, total - 1))
  }

  const goBack = () => {
    setStepError(null)
    setStep((existing) => Math.max(existing - 1, 0))
  }

  const submit = async () => {
    if (firstUnanswered >= 0) {
      setStep(firstUnanswered)
      setStepError(missingAnswerMessage)
      return
    }
    setPending(true)
    setError(null)
    const payloadAnswers: Answers = {}
    const payloadCustom: Record<string, string> = {}
    for (const question of interaction.questions) {
      const answer = answerText(question, answers, custom)
      if (answer !== null) payloadAnswers[question.id] = answer
      if ((custom[question.id] ?? '').trim()) payloadCustom[question.id] = custom[question.id].trim()
    }
    try {
      await answerInteraction(interaction.interaction_id, { answers: payloadAnswers, custom: payloadCustom })
      useAgentStore.getState().resolveUserInteraction(conversationId, interaction.interaction_id)
      const summary = formatAskUserAnswer(interaction.questions, payloadAnswers, lang)
      useAgentStore.getState().addLog(conversationId, {
        id: `interaction-answer-${interaction.interaction_id}`,
        timestamp: new Date().toISOString(),
        content: summary || (lang === 'zh' ? '已提交选择' : 'Submitted choices'),
        type: 'response',
        metadata: answerMetadata(interaction),
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPending(false)
    }
  }

  const speakerVisual = isTeamAgentRole(interaction.speaker) ? TEAM_ROLE_VISUALS[interaction.speaker] : null

  return (
    <div
      data-testid="ask-user-card"
      className={cn(
        'mx-4 mb-3 rounded-xl border p-4',
        speakerVisual
          ? speakerVisual.bubbleClass
          : 'border-[var(--color-accent)]/30 bg-[var(--color-accent)]/5',
      )}
    >
      <div className="mb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {speakerVisual && (
              <span
                aria-hidden="true"
                className={cn(
                  'flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold',
                  speakerVisual.avatarClass,
                )}
              >
                {speakerVisual.monogram}
              </span>
            )}
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              {speakerVisual && (
                <span className={cn('text-xs font-semibold', speakerVisual.nameClass)}>
                  {t(speakerVisual.labelKey, lang)}
                </span>
              )}
              <span className="text-xs font-semibold text-[var(--color-text-primary)]">
                {lang === 'zh' ? '需要你确认' : 'Your input is needed'}
              </span>
              {interaction.task_label && (
                <span className="max-w-[180px] truncate rounded bg-[var(--color-bg-tertiary)] px-1.5 py-px text-[10px] text-[var(--color-text-muted)]">
                  {interaction.task_label}
                </span>
              )}
            </div>
          </div>
          {total > 1 && (
            <span className="shrink-0 text-[10px] font-medium text-[var(--color-text-muted)]">
              {lang === 'zh' ? `问题 ${safeStep + 1} / ${total}` : `Question ${safeStep + 1} of ${total}`}
            </span>
          )}
        </div>
      </div>
      <InteractionContext
        context={interaction.context}
        markdown={interaction.context_markdown}
        attachments={interaction.attachments}
        lang={lang}
      />
      <div className="space-y-4">
        {currentQuestion && (
          <QuestionBlock
            key={currentQuestion.id}
            question={currentQuestion}
            value={answers[currentQuestion.id]}
            custom={custom[currentQuestion.id] ?? ''}
            lang={lang}
            onSelect={(value) => {
              setStepError(null)
              setAnswers((existing) => {
                if (currentQuestion.kind !== 'multi') return { ...existing, [currentQuestion.id]: value }
                const values = new Set(Array.isArray(existing[currentQuestion.id]) ? existing[currentQuestion.id] as string[] : [])
                if (values.has(value)) values.delete(value)
                else values.add(value)
                return { ...existing, [currentQuestion.id]: [...values] }
              })
            }}
            onCustom={(value) => {
              setStepError(null)
              setCustom((existing) => ({ ...existing, [currentQuestion.id]: value }))
            }}
          />
        )}
      </div>
      <div className="mt-3 flex items-center gap-2">
        {total > 1 && (
          <button
            type="button"
            disabled={safeStep === 0 || pending}
            onClick={goBack}
            className="rounded-md border border-[var(--color-border)] px-3 py-2 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
          >
            {lang === 'zh' ? '上一步' : 'Back'}
          </button>
        )}
        {!isLast ? (
          <button
            type="button"
            onClick={goNext}
            className="rounded-md bg-[var(--color-accent)] px-3 py-2 text-xs font-medium text-white"
          >
            {lang === 'zh' ? '下一步' : 'Next'}
          </button>
        ) : (
          <button
            type="button"
            disabled={pending}
            onClick={() => void submit()}
            className="rounded-md bg-[var(--color-accent)] px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
          >
            {pending ? (lang === 'zh' ? '提交中…' : 'Submitting…') : (lang === 'zh' ? '提交并继续' : 'Submit and continue')}
          </button>
        )}
      </div>
      {stepError && <div className="mt-2 text-xs text-[var(--color-error)]">{stepError}</div>}
      {error && <div className="mt-2 text-xs text-[var(--color-error)]">{error}</div>}
    </div>
  )
}

function McpFormCard({
  interaction,
  conversationId,
}: {
  interaction: McpFormInteraction
  conversationId: string
}) {
  const uiLang = useSettingsStore((state) => state.language)
  const lang = interaction.locale ?? (uiLang === 'zh' ? 'zh' : 'en')
  const schema = interaction.schema as JsonSchema
  const initial = useMemo(
    () => ({ ...defaultsFor(schema), ...(interaction.prefill ?? {}) }),
    [interaction.interaction_id, schema, interaction.prefill],
  )
  const [values, setValues] = useState<Record<string, unknown>>(initial)
  const [rawMode, setRawMode] = useState(false)
  const [rawText, setRawText] = useState(() => JSON.stringify(initial, null, 2))
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const destructive = interaction.annotations?.destructiveHint === true

  useEffect(() => {
    setValues(initial)
    setRawText(JSON.stringify(initial, null, 2))
    setRawMode(false)
    setError(null)
  }, [interaction.interaction_id, initial])

  const finish = async (response: Record<string, unknown>) => {
    setPending(true)
    setError(null)
    try {
      await answerInteraction(interaction.interaction_id, response)
      useAgentStore.getState().resolveUserInteraction(conversationId, interaction.interaction_id)
      const argumentsPayload = response.arguments && typeof response.arguments === 'object'
        ? response.arguments as Record<string, unknown>
        : response
      const summary = formatMcpFormAnswer(interaction, argumentsPayload, initial, lang)
      useAgentStore.getState().addLog(conversationId, {
        id: `interaction-answer-${interaction.interaction_id}`,
        timestamp: new Date().toISOString(),
        content: summary,
        type: 'response',
        metadata: answerMetadata(interaction),
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPending(false)
    }
  }

  const submit = async () => {
    try {
      let argumentsPayload: Record<string, unknown>
      if (rawMode) {
        const parsed = JSON.parse(rawText || '{}')
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error(lang === 'zh' ? '参数必须是 JSON 对象' : 'Arguments must be a JSON object')
        }
        argumentsPayload = parsed as Record<string, unknown>
      } else {
        argumentsPayload = buildArguments(schema, values)
      }
      await finish({ arguments: argumentsPayload })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  return (
    <div className="mx-4 mb-3 rounded-xl border border-[var(--color-accent)]/30 bg-[var(--color-accent)]/5 p-4">
      <div className="mb-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-[var(--color-text-primary)]">
            {interaction.title || (lang === 'zh' ? '设置 MCP 参数' : 'Set MCP arguments')}
          </span>
          <span className="font-mono text-[10px] text-[var(--color-text-muted)]">
            {interaction.server}/{interaction.tool}
          </span>
        </div>
        <InteractionContext
          context={interaction.description}
          markdown={interaction.context_markdown}
          attachments={interaction.attachments}
          lang={lang}
        />
        {destructive && (
          <p className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-700 dark:text-amber-300">
            {lang === 'zh' ? '这个工具可能修改数据，请确认参数后再提交。' : 'This tool may change data. Review the arguments before submitting.'}
          </p>
        )}
      </div>
      <div className="mb-2 flex justify-end">
        <button
          type="button"
          onClick={() => {
            if (!rawMode) setRawText(JSON.stringify(values, null, 2))
            setRawMode((current) => !current)
          }}
          className="text-[11px] text-[var(--color-accent)] underline"
        >
          {rawMode ? (lang === 'zh' ? '表单模式' : 'Form mode') : (lang === 'zh' ? 'JSON 模式' : 'JSON mode')}
        </button>
      </div>
      {rawMode ? (
        <textarea
          value={rawText}
          onChange={(event) => setRawText(event.target.value)}
          rows={8}
          spellCheck={false}
          className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-2 font-mono text-[11px]"
        />
      ) : (
        <SchemaForm
          schema={schema}
          values={values}
          onChange={(name, value) => setValues((current) => ({ ...current, [name]: value }))}
          empty={<p className="text-[11px] text-[var(--color-text-muted)]">{lang === 'zh' ? '该工具不需要参数' : 'This tool takes no arguments'}</p>}
        />
      )}
      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => void submit()}
          className="rounded-md bg-[var(--color-accent)] px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
        >
          {pending ? (lang === 'zh' ? '提交中…' : 'Submitting…') : (lang === 'zh' ? '使用这些参数' : 'Use these arguments')}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => void finish({ cancelled: true })}
          className="rounded-md border border-[var(--color-border)] px-3 py-2 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
        >
          {lang === 'zh' ? '取消' : 'Cancel'}
        </button>
      </div>
      {error && <div className="mt-2 text-xs text-[var(--color-error)]">{error}</div>}
    </div>
  )
}

function ConfirmCard({
  interaction,
  conversationId,
}: {
  interaction: ConfirmToolInteraction
  conversationId: string
}) {
  const uiLang = useSettingsStore((state) => state.language)
  const lang = interaction.locale ?? (uiLang === 'zh' ? 'zh' : 'en')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const title =
    interaction.labels?.title?.[lang] ??
    interaction.title ??
    [interaction.server, interaction.tool].filter(Boolean).join(' / ')
  const description = interaction.labels?.description?.[lang] ?? interaction.question
  const fields = interaction.fields ?? []
  const destructive = interaction.destructive === true

  const submit = async (approved: boolean) => {
    setPending(true)
    setError(null)
    try {
      await answerInteraction(interaction.interaction_id, { approved })
      useAgentStore.getState().resolveUserInteraction(conversationId, interaction.interaction_id)
      useAgentStore.getState().addLog(conversationId, {
        id: `interaction-answer-${interaction.interaction_id}`,
        timestamp: new Date().toISOString(),
        content: approved ? (lang === 'zh' ? '已允许执行' : 'Allowed') : (lang === 'zh' ? '已拒绝执行' : 'Denied'),
        type: 'response',
        metadata: answerMetadata(interaction),
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPending(false)
    }
  }

  return (
    <div
      data-testid="confirm-card"
      className="mx-4 mb-3 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4"
    >
      <div className="text-xs font-semibold text-[var(--color-text-primary)]">{title}</div>
      <div className="mt-1">
        <InteractionContext
          context={description}
          markdown={interaction.context_markdown}
          attachments={interaction.attachments}
          lang={lang}
        />
      </div>
      {!description && (
        <p className="text-[11px] text-[var(--color-text-secondary)]">
          {lang === 'zh'
            ? '按服务器权限设置，这次调用需要你确认。'
            : 'This call needs your approval under the server permission policy.'}
        </p>
      )}
      {destructive && (
        <p className="mt-1 text-[10px] text-amber-700 dark:text-amber-300">
          {lang === 'zh' ? '这个工具可能修改数据。' : 'This tool may change data.'}
        </p>
      )}
      {fields.length > 0 && (
        <dl
          data-testid="confirm-fields"
          className="mt-2 space-y-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-2"
        >
          {fields.map((field, index) => (
            <div key={`${field.name}-${index}`} className="flex gap-2 text-[11px] leading-5">
              <dt
                className={cn(
                  'w-32 shrink-0 truncate font-mono text-[var(--color-text-muted)]',
                  field.primary && 'text-[var(--color-text-primary)]',
                )}
                title={field.label}
              >
                {field.label}
              </dt>
              <dd className="min-w-0 flex-1 break-words text-[var(--color-text-primary)]">
                {field.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {interaction.arguments && Object.keys(interaction.arguments).length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[10px] text-[var(--color-text-muted)]">
            {lang === 'zh' ? '原始参数' : 'Raw arguments'}
          </summary>
          <pre className="mt-1 max-h-40 overflow-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-2 text-[10px]">
            {JSON.stringify(interaction.arguments, null, 2)}
          </pre>
        </details>
      )}
      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => void submit(true)}
          className="rounded-md bg-[var(--color-accent)] px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
        >
          {lang === 'zh' ? '允许执行' : 'Allow once'}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => void submit(false)}
          className="rounded-md border border-[var(--color-border)] px-3 py-2 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
        >
          {lang === 'zh' ? '拒绝' : 'Deny'}
        </button>
      </div>
      {error && <div className="mt-2 text-xs text-[var(--color-error)]">{error}</div>}
    </div>
  )
}

export function UserInteractionPanel({
  conversationId,
  interactions,
}: {
  sessionId: string
  conversationId: string
  interactions: UserInteractionRequest[]
}) {
  if (interactions.length === 0) return null
  return (
    <>
      {interactions.map((interaction) => {
        if (interaction.kind === 'question') {
          return (
            <AskUserCard
              key={interaction.interaction_id}
              interaction={interaction}
              conversationId={conversationId}
            />
          )
        }
        if (interaction.kind === 'mcp_form') {
          return (
            <McpFormCard
              key={interaction.interaction_id}
              interaction={interaction}
              conversationId={conversationId}
            />
          )
        }
        return (
          <ConfirmCard
            key={interaction.interaction_id}
            interaction={interaction}
            conversationId={conversationId}
          />
        )
      })}
    </>
  )
}

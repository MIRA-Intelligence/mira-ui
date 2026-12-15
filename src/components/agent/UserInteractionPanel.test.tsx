import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { UserInteractionPanel } from './UserInteractionPanel'
import { answerInteraction } from '@/services/mcp'
import { useAgentStore } from '@/stores/agentStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type { AskUserInteraction, ConfirmToolInteraction, McpFormInteraction } from '@/types'

vi.mock('@/services/mcp', () => ({
  answerInteraction: vi.fn(),
}))

const SESSION = 'PRJ-1'
const CONVERSATION = 'PRJ-1:run:study-7'

function question(extra: Partial<AskUserInteraction> = {}): AskUserInteraction {
  return {
    interaction_id: 'int-q1',
    kind: 'question',
    locale: 'en',
    context: 'Pick the model family.',
    questions: [
      {
        id: 'task',
        header: 'Task',
        question: 'Which task?',
        kind: 'single',
        options: [
          { label: 'MR total', value: 'total_mr', description: 'Whole-body MR' },
          { label: 'CT total', value: 'total' },
        ],
        allow_custom: true,
        required: true,
      },
    ],
    ...extra,
  }
}

describe('UserInteractionPanel', () => {
  beforeEach(() => {
    useSettingsStore.setState({ language: 'en' })
    useAgentStore.setState({
      logsByProject: {},
      userInteractionsBySession: {},
    })
    vi.mocked(answerInteraction).mockResolvedValue(undefined)
  })

  it('submits a selected bullet and replaces the card with a user answer', async () => {
    const interaction = question()
    useAgentStore.getState().addUserInteraction(CONVERSATION, interaction)
    render(
      <UserInteractionPanel
        sessionId={SESSION}
        conversationId={CONVERSATION}
        interactions={[interaction]}
      />,
    )

    expect(screen.getByText('Pick the model family.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /MR total/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit and continue' }))

    await waitFor(() =>
      expect(answerInteraction).toHaveBeenCalledWith('int-q1', {
        answers: { task: 'total_mr' },
        custom: {},
      }),
    )
    expect(useAgentStore.getState().userInteractionsBySession[CONVERSATION]).toBeUndefined()
    const answer = useAgentStore.getState().getProjectLogs(CONVERSATION).at(-1)
    expect(answer?.metadata?._user).toBe(true)
    expect(answer?.content).toBe('Task: MR total')
    expect(answer?.content).not.toContain('{')
  })

  it('retains the issuing run and Student task when the user answers after turn completion', async () => {
    const agent = useAgentStore.getState()
    const metadata = { workflow_run_id: 'study-7', task_id: 'task-2', task_label: 'Study design', speaker: 'student' }
    agent.handleWsMessage({
      type: 'user_interaction', session_id: SESSION, content: '', metadata: { ...metadata, user_interaction: question() },
    })
    agent.handleWsMessage({ type: 'turn_finished', session_id: SESSION, content: '', metadata })
    const interactions = useAgentStore.getState().userInteractionsBySession[CONVERSATION]
    render(<UserInteractionPanel sessionId={SESSION} conversationId={CONVERSATION} interactions={interactions} />)
    expect(screen.getByTestId('ask-user-card')).toHaveTextContent('Student')
    expect(screen.getByTestId('ask-user-card')).toHaveTextContent('Study design')
    fireEvent.click(screen.getByRole('button', { name: /MR total/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit and continue' }))
    await waitFor(() => expect(agent.getProjectLogs(CONVERSATION)[0]?.metadata).toMatchObject({
      ...metadata, _user: true, _interaction_answer: true, speaker: 'user', message_kind: 'answer',
    }))
    expect(agent.getProjectLogs(SESSION)).toEqual([])
  })

  it('supports multiple choice plus a custom answer', async () => {
    const interaction = question({
      interaction_id: 'int-q2',
      questions: [
        {
          id: 'roi',
          question: 'Which organs?',
          kind: 'multi',
          options: [
            { label: 'Liver', value: 'liver' },
            { label: 'Spleen', value: 'spleen' },
          ],
          allow_custom: true,
          required: true,
        },
      ],
    })
    render(
      <UserInteractionPanel
        sessionId={SESSION}
        conversationId={CONVERSATION}
        interactions={[interaction]}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Liver' }))
    fireEvent.change(screen.getByLabelText('Custom answer for Which organs?'), {
      target: { value: 'pancreas' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Submit and continue' }))

    await waitFor(() =>
      expect(answerInteraction).toHaveBeenCalledWith('int-q2', {
        answers: { roi: ['liver', 'pancreas'] },
        custom: { roi: 'pancreas' },
      }),
    )
    const answer = useAgentStore.getState().getProjectLogs(CONVERSATION).at(-1)
    expect(answer?.content).toBe('Which organs: Liver, pancreas')
  })

  it('shows a default text answer in the input box', () => {
    const interaction = question({
      interaction_id: 'int-path',
      questions: [{
        id: 'input',
        question: 'Confirm the input path',
        kind: 'text',
        options: [],
        allow_custom: true,
        required: true,
        default: '/data/study/Inphase.nii.gz',
      }],
    })
    render(
      <UserInteractionPanel
        sessionId={SESSION}
        conversationId={CONVERSATION}
        interactions={[interaction]}
      />,
    )

    expect(screen.getByLabelText('Custom answer for Confirm the input path')).toHaveValue(
      '/data/study/Inphase.nii.gz',
    )
  })

  it('asks one question at a time and keeps answers while navigating', async () => {
    const interaction = question({
      interaction_id: 'int-steps',
      questions: [
        {
          id: 'task',
          header: 'Task',
          question: 'Which task?',
          kind: 'single',
          options: [
            { label: 'MR total', value: 'total_mr' },
            { label: 'CT total', value: 'total' },
          ],
          required: true,
        },
        {
          id: 'roi',
          header: 'Regions',
          question: 'Which organs?',
          kind: 'multi',
          options: [
            { label: 'Liver', value: 'liver' },
            { label: 'Spleen', value: 'spleen' },
          ],
          required: true,
        },
      ],
    })
    render(
      <UserInteractionPanel
        sessionId={SESSION}
        conversationId={CONVERSATION}
        interactions={[interaction]}
      />,
    )

    expect(screen.getByText('Question 1 of 2')).toBeInTheDocument()
    expect(screen.getByText('Which task?')).toBeInTheDocument()
    expect(screen.queryByText('Which organs?')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /MR total/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))

    expect(screen.getByText('Question 2 of 2')).toBeInTheDocument()
    expect(screen.queryByText('Which task?')).not.toBeInTheDocument()
    expect(screen.getByText('Which organs?')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Spleen' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))

    expect(screen.getByText('Question 1 of 2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /MR total/ })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByRole('button', { name: 'Spleen' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Submit and continue' }))

    await waitFor(() =>
      expect(answerInteraction).toHaveBeenCalledWith('int-steps', {
        answers: { task: 'total_mr', roi: ['spleen'] },
        custom: {},
      }),
    )
    const answer = useAgentStore.getState().getProjectLogs(CONVERSATION).at(-1)
    expect(answer?.content).toBe('Task: MR total\nRegions: Spleen')
  })

  it('blocks moving to the next question until a required answer is given', () => {
    const interaction = question({
      interaction_id: 'int-required',
      questions: [
        {
          id: 'task',
          question: 'Which task?',
          kind: 'single',
          options: [{ label: 'MR total', value: 'total_mr' }],
          required: true,
        },
        {
          id: 'roi',
          question: 'Which organs?',
          kind: 'multi',
          options: [{ label: 'Liver', value: 'liver' }],
          required: true,
        },
      ],
    })
    render(
      <UserInteractionPanel
        sessionId={SESSION}
        conversationId={CONVERSATION}
        interactions={[interaction]}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Next' }))

    expect(screen.getByText('Question 1 of 2')).toBeInTheDocument()
    expect(screen.getByText('Please answer this question before continuing.')).toBeInTheDocument()
    expect(screen.queryByText('Which organs?')).not.toBeInTheDocument()
    expect(answerInteraction).not.toHaveBeenCalled()
  })

  it('leaves scrolling to the agent conversation instead of the card', () => {
    const interaction = question({ interaction_id: 'int-scroll' })
    render(
      <UserInteractionPanel
        sessionId={SESSION}
        conversationId={CONVERSATION}
        interactions={[interaction]}
      />,
    )

    const card = screen.getByTestId('ask-user-card')
    expect(card.className).not.toMatch(/overflow-y-auto/)
    expect(card.className).not.toMatch(/max-h-/)
  })

  it('shows Markdown context and previews above the questions', () => {
    const interaction = question({
      interaction_id: 'int-context',
      context: 'I scanned the selected folder.',
      context_markdown: '## Found 2 subjects\n\n| Subject | Scan |\n| --- | --- |\n| Inphase | MR |',
      attachments: [{
        type: 'image',
        url: '/preview.png',
        alt: 'Subject preview',
        caption: 'Inphase preview',
      }],
    })
    render(
      <UserInteractionPanel
        sessionId={SESSION}
        conversationId={CONVERSATION}
        interactions={[interaction]}
      />,
    )

    expect(screen.getByText('I scanned the selected folder.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Found 2 subjects' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Subject preview' })).toBeInTheDocument()
    expect(screen.getByText('Inphase preview')).toBeInTheDocument()
  })

  it('turns an MCP schema into a prefilled form', async () => {
    const interaction: McpFormInteraction = {
      interaction_id: 'int-form',
      kind: 'mcp_form',
      locale: 'en',
      server: 'segmentation',
      tool: 'plan_batch',
      title: 'Plan segmentation',
      description: 'Review the batch options.',
      context_markdown: '**Found:** 2 subjects',
      schema: {
        type: 'object',
        properties: {
          input: { type: 'string' },
          task: { type: 'string', enum: ['total', 'total_mr'] },
          statistics: { type: 'boolean' },
        },
        required: ['input', 'task'],
      },
      prefill: { input: '/data/study' },
    }
    useAgentStore.getState().addUserInteraction(CONVERSATION, interaction)
    render(
      <UserInteractionPanel
        sessionId={SESSION}
        conversationId={CONVERSATION}
        interactions={[interaction]}
      />,
    )

    await waitFor(() => expect(screen.getByLabelText('input')).toHaveValue('/data/study'))
    expect(screen.getByText('Found:')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('task'), { target: { value: 'total_mr' } })
    fireEvent.click(screen.getByLabelText('statistics'))
    fireEvent.click(screen.getByRole('button', { name: 'Use these arguments' }))

    await waitFor(() =>
      expect(answerInteraction).toHaveBeenCalledWith('int-form', {
        arguments: { input: '/data/study', task: 'total_mr', statistics: true },
      }),
    )
    expect(useAgentStore.getState().userInteractionsBySession[CONVERSATION]).toBeUndefined()
    const answer = useAgentStore.getState().getProjectLogs(CONVERSATION).at(-1)
    expect(answer?.content).toBe('Submitted arguments\ntask: total_mr\nstatistics: on')
    expect(answer?.content).not.toContain('{')
  })

  it('allows or denies a destructive tool confirmation', async () => {
    const interaction: ConfirmToolInteraction = {
      interaction_id: 'int-confirm',
      kind: 'confirmation',
      locale: 'en',
      title: 'Run submit_batch?',
      question: 'This will start a segmentation run.',
      server: 'segmentation',
      tool: 'submit_batch',
      arguments: { input: '/data/study' },
    }
    useAgentStore.getState().addUserInteraction(CONVERSATION, interaction)
    render(
      <UserInteractionPanel
        sessionId={SESSION}
        conversationId={CONVERSATION}
        interactions={[interaction]}
      />,
    )

    expect(screen.getByText(/submit_batch/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))

    await waitFor(() =>
      expect(answerInteraction).toHaveBeenCalledWith('int-confirm', { approved: true }),
    )
    expect(useAgentStore.getState().userInteractionsBySession[CONVERSATION]).toBeUndefined()
  })

  it('renders a localized confirmation with compact fields, not raw JSON', () => {
    const interaction: ConfirmToolInteraction = {
      interaction_id: 'int-confirm-zh',
      kind: 'confirmation',
      locale: 'zh',
      server: 'segmentation',
      tool: 'submit_batch',
      destructive: true,
      labels: {
        title: { zh: '提交分割批次', en: 'Submit batch' },
        description: { zh: '确认后开始运行。', en: 'Confirm to start the run.' },
      },
      fields: [
        { name: 'options', label: 'options', value: 'task=total_mr, fast=true', primary: true },
        { name: 'input', label: 'input', value: '/data/study' },
      ],
      arguments: { options: { task: 'total_mr' }, input: '/data/study' },
    }

    render(
      <UserInteractionPanel
        sessionId={SESSION}
        conversationId={CONVERSATION}
        interactions={[interaction]}
      />,
    )

    expect(screen.getByText('提交分割批次')).toBeInTheDocument()
    expect(screen.getByText('确认后开始运行。')).toBeInTheDocument()
    expect(screen.getByText('这个工具可能修改数据。')).toBeInTheDocument()
    const fields = screen.getByTestId('confirm-fields')
    expect(fields).toHaveTextContent('task=total_mr, fast=true')
    expect(fields).toHaveTextContent('/data/study')
    expect(fields).not.toHaveTextContent('{"options"')

    const raw = screen.getByText('原始参数').closest('details')
    expect(raw).not.toHaveAttribute('open')
  })
})

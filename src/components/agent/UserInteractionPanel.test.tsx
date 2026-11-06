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
const CONVERSATION = 'PRJ-1'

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
    useAgentStore.getState().addUserInteraction(SESSION, interaction)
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
    expect(useAgentStore.getState().userInteractionsBySession[SESSION]).toBeUndefined()
    expect(useAgentStore.getState().getProjectLogs(CONVERSATION).at(-1)?.metadata?._user).toBe(true)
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
    render(
      <UserInteractionPanel
        sessionId={SESSION}
        conversationId={CONVERSATION}
        interactions={[interaction]}
      />,
    )

    await waitFor(() => expect(screen.getByLabelText('input')).toHaveValue('/data/study'))
    fireEvent.change(screen.getByLabelText('task'), { target: { value: 'total_mr' } })
    fireEvent.click(screen.getByLabelText('statistics'))
    fireEvent.click(screen.getByRole('button', { name: 'Use these arguments' }))

    await waitFor(() =>
      expect(answerInteraction).toHaveBeenCalledWith('int-form', {
        arguments: { input: '/data/study', task: 'total_mr', statistics: true },
      }),
    )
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
  })
})

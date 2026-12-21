import type { Result } from './api'

export type Run = {
  status: 'running' | 'done' | 'failed'
  stage: 'verify' | 'analysis' | 'decision' | 'end'
  times: Record<string, number>
  total?: number
  tokens?: number
  result?: Result
  message?: string
  finishedAt?: string
}

export const NEXT_STAGE: Record<string, Run['stage']> = {
  document_verification: 'analysis',
  parallel_analysis: 'decision',
}

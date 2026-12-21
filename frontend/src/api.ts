export type ClaimSummary = {
  claim_id: string
  customer_name: string
  incident_type: string
  incident_date: string
  estimated_loss: number
  scenario: string
  /** Set only on scenarios written in the dashboard. */
  expected?: 'approved' | 'denied' | null
}

export type Customer = {
  customer_id: string
  name: string
  risk_rating: string
  refused_claims: number
  coverage: string
  exclusions: string
  deductible: number
  remaining_limit: number
}

export type NewScenario = {
  title: string
  customer_id: string
  incident_type: string
  narrative: string
  estimated_loss: number
  repair_total: number
  repair_shop: string
  expected: 'approved' | 'denied' | null
}

export type SingleOutcome = {
  seconds: number
  tokens: number
  result: {
    fraud_risk_score: number
    fraud_anomalies: string
    incident_covered: boolean
    exclusion_triggered: boolean
    exclusion_reason: string
    final_payout: number
    approved: boolean
    step_by_step_reasoning: string
  }
}

export type ClaimDetail = {
  claim: {
    claim_id: string
    incident_type: string
    incident_date: string
    narrative: string
    estimated_loss: number
    ocr_extraction: {
      PolicyNumber: string
      ClaimantName: string
      RepairShopName: string
      TotalEstimate: number
    }
  }
  customer: { full_name: string; tenure_months: number; risk_rating: string } | null
  history: {
    history_id: string
    incident_type: string
    incident_date: string
    claim_status: string
    payout_amount: number
  }[]
}

export type Result = {
  final_payout: number | null
  final_decision: {
    approved: boolean
    denial_reason: string
    step_by_step_reasoning: string
  } | null
  errors: string[]
  warnings: string[]
  system_errors: string[]
  verification: { name_match: boolean; policy_match: boolean } | null
  policy_verdict: {
    aggregate_limit: number
    deductible: number
    coverage_scope: string
    exclusions: string
    total_historical_payout: number
    remaining_limit: number
    incident_covered: boolean
    exclusion_triggered: boolean
    exclusion_reason: string
    coverage_reasoning: string
  } | null
  fraud_report: {
    risk_score: 'Low' | 'Medium' | 'High'
    frequent_claims_flag: boolean
    collusion_flag: boolean
    staging_flag: boolean
    anomalies: string[]
    reasoning: string
  } | null
}

export type StreamEvent =
  | { type: 'node'; node: string; seconds: number; result: Result }
  | { type: 'done'; seconds: number; tokens: number; result: Result }
  | { type: 'error'; message: string }

export type CompareEvent =
  | StreamEvent
  | ({ type: 'single' } & SingleOutcome)
  | { type: 'single_error'; message: string }

async function request(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(`/api${path}`, init)
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    // Validation errors arrive as a list of fields.
    const detail = Array.isArray(body?.detail)
      ? body.detail.map((d: { loc: string[]; msg: string }) => `${d.loc.at(-1)}: ${d.msg}`).join('. ')
      : body?.detail
    throw new Error(detail ?? `The server answered with ${response.status}.`)
  }
  return response
}

const get = async <T>(path: string): Promise<T> => (await request(path)).json()

export const fetchClaims = () => get<ClaimSummary[]>('/claims')
export const fetchClaim = (id: string) => get<ClaimDetail>(`/claims/${id}`)
export const fetchHealth = () => get<{ status: string; model: string }>('/health')

export const fetchCustomers = () => get<Customer[]>('/customers')
export const fetchCustomClaims = () => get<ClaimSummary[]>('/custom-claims')

const post = (path: string, body: unknown) =>
  request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

export const createCustomClaim = async (scenario: NewScenario): Promise<ClaimSummary> =>
  (await post('/custom-claims', scenario)).json()

export const processClaim = (id: string, onEvent: (event: StreamEvent) => void) =>
  stream('/process-claim/stream', id, onEvent)
export const compareClaim = (id: string, onEvent: (event: CompareEvent) => void) =>
  stream('/compare/stream', id, onEvent)

async function stream<T extends { type: string }>(path: string, id: string, onEvent: (event: T) => void) {
  const response = await post(path, { claim_id: id })
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let finished = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()!
    for (const line of lines) {
      if (!line) continue
      const event = JSON.parse(line) as T
      if (event.type === 'done' || event.type === 'error') finished = true
      onEvent(event)
    }
  }
  if (!finished) throw new Error('The connection closed before a decision was made.')
}

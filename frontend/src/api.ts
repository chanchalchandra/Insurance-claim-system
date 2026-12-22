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

/**
 * A build with VITE_DEMO=1 has no server: it replays runs recorded from the live
 * system by scripts/record_demo.py, so it can be hosted as static files.
 */
export const IS_DEMO = import.meta.env.VITE_DEMO === '1'

type DemoData = {
  recorded_at: string
  health: { status: string; model: string }
  claims: ClaimSummary[]
  custom_claims: ClaimSummary[]
  customers: Customer[]
  details: Record<string, ClaimDetail>
  recordings: Record<string, CompareEvent[]>
}

let demoData: Promise<DemoData> | undefined
const demo = () =>
  (demoData ??= fetch(`${import.meta.env.BASE_URL}demo/data.json`).then((r) => {
    if (!r.ok) throw new Error('The recorded results could not be loaded.')
    return r.json()
  }))

export const demoRecordedAt = async () => (await demo()).recorded_at

async function demoGet(path: string): Promise<unknown> {
  const data = await demo()
  if (path === '/health') return data.health
  if (path === '/claims') return data.claims
  if (path === '/custom-claims') return data.custom_claims
  if (path === '/customers') return data.customers
  const detail = data.details[path.replace('/claims/', '')]
  if (!detail) throw new Error('This claim was not recorded for the demo.')
  return detail
}

// Recorded stages are replayed at half their real duration, at most 4 s each, so
// the run can be followed without long waits. The times shown are the real ones.
const pause = (seconds: number) =>
  new Promise((resolve) => setTimeout(resolve, Math.min(seconds * 500, 4000)))

async function replay<T extends CompareEvent>(id: string, keep: (event: CompareEvent) => boolean, onEvent: (event: T) => void) {
  const events = (await demo()).recordings[id]
  if (!events) throw new Error('This claim was not recorded for the demo.')
  for (const event of events.filter(keep)) {
    if ('seconds' in event && event.type !== 'done') await pause(event.seconds)
    onEvent(event as T)
  }
}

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

const get = async <T>(path: string): Promise<T> =>
  IS_DEMO ? ((await demoGet(path)) as T) : (await request(path)).json()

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

export const createCustomClaim = async (scenario: NewScenario): Promise<ClaimSummary> => {
  if (IS_DEMO) throw new Error('New scenarios need the live system. This demo replays recorded runs.')
  return (await post('/custom-claims', scenario)).json()
}

export const processClaim = (id: string, onEvent: (event: StreamEvent) => void) =>
  IS_DEMO
    ? replay(id, (e) => e.type !== 'single' && e.type !== 'single_error', onEvent)
    : stream('/process-claim/stream', id, onEvent)
export const compareClaim = (id: string, onEvent: (event: CompareEvent) => void) =>
  IS_DEMO ? replay(id, () => true, onEvent) : stream('/compare/stream', id, onEvent)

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

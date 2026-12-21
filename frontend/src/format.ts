export const SCENARIOS: Record<string, string> = {
  normal: 'Normal claim',
  frequent_claimant: 'Frequent claimant',
  collusion_ring: 'Collusion ring',
  staged_accident: 'Staged accident',
  semantic_exclusion: 'Policy exclusion',
  aggregate_breach: 'Limit exceeded',
}

/** Same rule as evals/README.md: only normal claims should be approved. */
export const expectedApproval = (scenario: string) => scenario === 'normal'

/** What should happen to a claim, or null when a written scenario doesn't say. */
export const expectedFor = (claim: { scenario: string; expected?: string | null }) =>
  claim.scenario === 'custom' ? (claim.expected ? claim.expected === 'approved' : null) : expectedApproval(claim.scenario)

/** The model sometimes repeats an anomaly as a bullet, or lists "None detected." as one. */
export const cleanAnomalies = (items: string[]) => [
  ...new Set(items.map((a) => a.replace(/^[-•\s]+/, '')).filter((a) => a && !/^none\b/i.test(a))),
]

export function load<T>(key: string): Record<string, T> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}')
  } catch {
    return {}
  }
}

export function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage can be unavailable; results then last only until the page closes.
  }
}

export const money = (value: number) =>
  value.toLocaleString('en-US', { style: 'currency', currency: 'USD' })

/** Splits "1. … 2. … 3. …" into separate steps. */
export const steps = (text: string) =>
  text
    .split(/(?:^|\s)\(?\d[.)]\s+/)
    .map((s) => s.trim())
    .filter(Boolean)

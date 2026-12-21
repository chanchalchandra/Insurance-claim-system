import { useState } from 'react'
import type { FormEvent } from 'react'
import { createCustomClaim } from './api'
import type { ClaimSummary, Customer, NewScenario } from './api'
import { money } from './format'

const INCIDENTS = ['Rear-end', 'Theft', 'Vandalism', 'Hit and Run', 'Total Loss']

type Example = Omit<NewScenario, 'customer_id'> & { suits: (c: Customer) => boolean }

const clean = (c: Customer) => c.refused_claims === 0 && c.remaining_limit > 30000

const EXAMPLES: Example[] = [
  {
    title: 'Ordinary rear-end collision',
    incident_type: 'Rear-end',
    narrative: 'The claimant was waiting at a red light when a delivery van behind failed to brake and hit the rear bumper. Both drivers exchanged details and a police report was filed.',
    estimated_loss: 3200,
    repair_total: 3200,
    repair_shop: 'Lakeside Auto Repair',
    expected: 'approved',
    suits: (c) => clean(c) && /^(Collision|Full)/.test(c.coverage),
  },
  {
    title: 'Track day presented as an accident',
    incident_type: 'Total Loss',
    narrative: 'The claimant was completing timed laps at a closed circuit event with other enthusiasts when the car lost grip on a fast corner and struck the barrier. The car cannot be repaired.',
    estimated_loss: 18000,
    repair_total: 18000,
    repair_shop: 'Northgate Body Works',
    expected: 'denied',
    suits: (c) => clean(c) && /racing/i.test(c.exclusions),
  },
  {
    title: 'Huge pile-up with a tiny bill',
    incident_type: 'Rear-end',
    narrative: 'A fifteen-car pile-up closed the highway for five hours. Several vehicles caught fire and ambulances took many people to hospital. The claimant reports severe damage to the whole car.',
    estimated_loss: 14500,
    repair_total: 180,
    repair_shop: 'Hilltop Collision Center',
    expected: 'denied',
    suits: clean,
  },
  {
    title: 'Repair shop in a fraud network',
    incident_type: 'Hit and Run',
    narrative: 'The parked car was struck overnight by an unknown vehicle that left the scene. The driver-side door and front wing are dented and need replacing.',
    estimated_loss: 5400,
    repair_total: 5400,
    repair_shop: 'Apex AutoBody & Collision',
    expected: 'denied',
    suits: clean,
  },
]

const EMPTY = {
  title: '',
  customer_id: '',
  incident_type: INCIDENTS[0],
  narrative: '',
  estimated_loss: '',
  repair_total: '',
  repair_shop: '',
  expected: '',
}

export function ScenarioForm({ customers, loadError, onCreated }: { customers: Customer[]; loadError: string; onCreated: (claim: ClaimSummary) => void }) {
  const [form, setForm] = useState(EMPTY)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const set = (key: keyof typeof EMPTY) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }))
  const customer = customers.find((c) => c.customer_id === form.customer_id) ?? customers[0]

  function fill({ suits, ...example }: Example) {
    const match = customers.find(suits) ?? customers[0]
    setForm({
      ...example,
      customer_id: match.customer_id,
      estimated_loss: String(example.estimated_loss),
      repair_total: String(example.repair_total),
      expected: example.expected ?? '',
    })
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      onCreated(
        await createCustomClaim({
          ...form,
          customer_id: customer.customer_id,
          estimated_loss: Number(form.estimated_loss),
          repair_total: Number(form.repair_total),
          expected: (form.expected || null) as NewScenario['expected'],
        }),
      )
    } catch (problem) {
      setError((problem as Error).message)
      setSaving(false)
    }
  }

  return (
    <form className="panel scenario" onSubmit={submit}>
      <h3>Write a scenario</h3>
      <div className="examples">
        <span>Start from an example:</span>
        {EXAMPLES.map((x) => (
          <button type="button" key={x.title} disabled={!customers.length} onClick={() => fill(x)}>{x.title}</button>
        ))}
      </div>

      <div className="wide">
        <label htmlFor="s-title">Name</label>
        <input id="s-title" required maxLength={80} value={form.title} onChange={set('title')} />
      </div>
      <div className="wide">
        <label htmlFor="s-narrative">What happened</label>
        <textarea id="s-narrative" required minLength={20} maxLength={2000} rows={4} value={form.narrative} onChange={set('narrative')} />
      </div>
      <div>
        <label htmlFor="s-type">Incident type</label>
        <select id="s-type" value={form.incident_type} onChange={set('incident_type')}>
          {INCIDENTS.map((i) => <option key={i}>{i}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor="s-loss">Declared loss ($)</label>
        <input id="s-loss" type="number" required min="1" max="1000000" step="0.01" value={form.estimated_loss} onChange={set('estimated_loss')} />
      </div>
      <div>
        <label htmlFor="s-total">Repair document total ($)</label>
        <input id="s-total" type="number" required min="0" max="1000000" step="0.01" value={form.repair_total} onChange={set('repair_total')} />
      </div>
      <div>
        <label htmlFor="s-shop">Repair shop</label>
        <input id="s-shop" required maxLength={120} value={form.repair_shop} onChange={set('repair_shop')} />
      </div>
      <div>
        <label htmlFor="s-customer">Customer and policy</label>
        <select id="s-customer" required value={customer?.customer_id ?? ''} onChange={set('customer_id')}>
          {!customers.length && <option value="">{loadError ? 'Not available' : 'Loading customers…'}</option>}
          {customers.map((c) => <option key={c.customer_id} value={c.customer_id}>{c.name}, {c.risk_rating}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor="s-expected">What should happen?</label>
        <select id="s-expected" value={form.expected} onChange={set('expected')}>
          <option value="">Not sure</option>
          <option value="approved">Should be approved</option>
          <option value="denied">Should be denied</option>
        </select>
      </div>

      {customer && (
        <div className="wide policy">
          <p>{customer.coverage}</p>
          <p>{customer.exclusions}</p>
          <p>
            Deductible {money(customer.deductible)}. Remaining limit {money(customer.remaining_limit)}. Past claims denied or flagged: {customer.refused_claims}.
          </p>
        </div>
      )}
      {(error || loadError) && <div className="notice bad wide" role="alert">{error || `Customers could not be loaded. ${loadError}`}</div>}
      <button className="primary" disabled={saving || !customer}>{saving ? 'Saving…' : 'Save scenario'}</button>
    </form>
  )
}

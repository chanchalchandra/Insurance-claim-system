import { useEffect, useState } from 'react'
import { IS_DEMO, compareClaim, fetchClaim, fetchCustomers, fetchCustomClaims } from './api'
import type { ClaimDetail, ClaimSummary, Customer, SingleOutcome } from './api'
import { NEXT_STAGE } from './run'
import type { Run } from './run'
import { Pipeline, Steps } from './Result'
import { ScenarioForm } from './ScenarioForm'
import { SCENARIOS, cleanAnomalies, expectedFor, load, money, save } from './format'

type Comparison = {
  status: 'running' | 'done'
  single?: SingleOutcome
  singleError?: string
  multi: Run
}

const STORE = 'aegis-comparisons'

const verdict = (approved: boolean) => (approved ? 'Approved' : 'Denied')
const matchText = (approved: boolean, expected: boolean | null) =>
  expected === null ? '' : approved === expected ? 'Matches the expected result' : 'Does not match the expected result'

export function Compare({ claims, selected, onSelect }: { claims: ClaimSummary[]; selected: string; onSelect: (id: string) => void }) {
  const [custom, setCustom] = useState<ClaimSummary[]>([])
  const [customers, setCustomers] = useState<Customer[]>([])
  const [customerError, setCustomerError] = useState('')
  const [writing, setWriting] = useState(false)
  const [opened, setOpened] = useState<{ id: string; detail?: ClaimDetail; error?: string }>({ id: '' })
  const [results, setResults] = useState<Record<string, Comparison>>(() => load(STORE))

  useEffect(() => {
    fetchCustomClaims().then(setCustom).catch(() => setCustom([]))
    fetchCustomers().then(setCustomers).catch((e: Error) => setCustomerError(e.message))
  }, [])

  useEffect(() => {
    save(STORE, Object.fromEntries(Object.entries(results).filter(([, r]) => r.status === 'done')))
  }, [results])

  useEffect(() => {
    if (!selected) return
    let current = true
    fetchClaim(selected)
      .then((detail) => current && setOpened({ id: selected, detail }))
      .catch((e: Error) => current && setOpened({ id: selected, error: e.message }))
    return () => {
      current = false
    }
  }, [selected])

  const all = [...custom, ...claims]
  const summary = all.find((c) => c.claim_id === selected)
  const { detail, error } = opened.id === selected ? opened : {}
  const result = results[selected]
  const busy = Object.values(results).some((r) => r.status === 'running')
  const expected = summary ? expectedFor(summary) : null

  async function start(id: string) {
    let current: Comparison = { status: 'running', multi: { status: 'running', stage: 'verify', times: {} } }
    const update = (change: Partial<Comparison>) => {
      current = { ...current, ...change }
      setResults((r) => ({ ...r, [id]: current }))
    }
    const updateMulti = (change: Partial<Run>) => update({ multi: { ...current.multi, ...change } })
    update({})
    try {
      await compareClaim(id, (event) => {
        if (event.type === 'single') update({ single: event })
        else if (event.type === 'single_error') update({ singleError: event.message })
        else if (event.type === 'error') updateMulti({ status: 'failed', message: event.message })
        else if (event.type === 'node') {
          updateMulti({
            stage: NEXT_STAGE[event.node] ?? 'end',
            times: { ...current.multi.times, [event.node]: event.seconds },
            result: event.result,
          })
        } else {
          const problem = event.result.system_errors[0]
          updateMulti({
            status: problem ? 'failed' : 'done',
            stage: 'end',
            message: problem,
            total: event.seconds,
            tokens: event.tokens,
            result: event.result,
            finishedAt: new Date().toISOString(),
          })
        }
      })
    } catch (e) {
      const message = (e as Error).message
      if (!current.single && !current.singleError) update({ singleError: message })
      updateMulti({ status: 'failed', message })
    }
    update({ status: 'done' })
  }

  // Only runs where both systems reached a decision count towards the score.
  const scored = all.flatMap((c) => {
    const r = results[c.claim_id]
    const multi = r?.multi.status === 'done' ? r.multi.result?.final_decision : null
    return r?.status === 'done' && r.single && multi
      ? [{ claim: c, want: expectedFor(c), single: r.single, multi: r.multi, multiApproved: multi.approved }]
      : []
  })
  const judged = scored.filter((s) => s.want !== null)
  const average = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length

  return (
    <main className="compare">
      <section className="setup">
        <div>
          <label htmlFor="compare-claim">Scenario to compare</label>
          <select id="compare-claim" value={selected} onChange={(e) => { onSelect(e.target.value); setWriting(false) }}>
            {custom.length > 0 && (
              <optgroup label="Your scenarios">
                {custom.map((c) => <option key={c.claim_id} value={c.claim_id}>{c.customer_name}, {money(c.estimated_loss)}</option>)}
              </optgroup>
            )}
            {Object.entries(SCENARIOS).map(([key, name]) => (
              <optgroup key={key} label={name}>
                {claims.filter((c) => c.scenario === key).map((c) => (
                  <option key={c.claim_id} value={c.claim_id}>{c.customer_name}, {money(c.estimated_loss)}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
        {!IS_DEMO && <button onClick={() => setWriting(!writing)} aria-expanded={writing}>{writing ? 'Close form' : 'Write your own scenario'}</button>}
        <button className="primary" disabled={busy || !detail || writing} onClick={() => start(selected)}>
          {busy ? 'Comparing…' : result ? 'Compare again' : 'Compare both systems'}
        </button>
      </section>

      {writing && (
        <ScenarioForm
          customers={customers}
          loadError={customerError}
          onCreated={(claim) => {
            setCustom((c) => [claim, ...c])
            onSelect(claim.claim_id)
            setWriting(false)
          }}
        />
      )}

      {!writing && error && <div className="notice bad" role="alert"><strong>This scenario could not be opened.</strong><p>{error}</p></div>}

      {!writing && summary && detail && (
        <>
          <section className="brief">
            <p className="narrative">{detail.claim.narrative}</p>
            <dl className="facts">
              <div><dt>Declared loss</dt><dd>{money(detail.claim.estimated_loss)}</dd></div>
              <div><dt>Repair document total</dt><dd>{money(detail.claim.ocr_extraction.TotalEstimate)}</dd></div>
              <div><dt>Repair shop</dt><dd>{detail.claim.ocr_extraction.RepairShopName}</dd></div>
              <div><dt>Expected result</dt><dd>{expected === null ? 'Not set' : verdict(expected)}</dd></div>
            </dl>
          </section>

          <div className="versus">
            <SingleCard result={result} expected={expected} />
            <MultiCard result={result} expected={expected} />
          </div>

          {result?.single && result.multi.status === 'done' && result.multi.result && (
            <Differences single={result.single} multi={result.multi} />
          )}
        </>
      )}

      {scored.length > 0 && (
        <section className="panel">
          <h3>Score so far, {scored.length} {scored.length === 1 ? 'scenario' : 'scenarios'}</h3>
          <div className="scroll">
            <table>
              <thead><tr><th>Measure</th><th>Single agent</th><th>Multi-agent</th></tr></thead>
              <tbody>
                <tr>
                  <td>Matched the expected result</td>
                  <td>{judged.filter((s) => s.single.result.approved === s.want).length} of {judged.length}</td>
                  <td>{judged.filter((s) => s.multiApproved === s.want).length} of {judged.length}</td>
                </tr>
                <tr>
                  <td>Average time</td>
                  <td>{average(scored.map((s) => s.single.seconds)).toFixed(1)} s</td>
                  <td>{average(scored.map((s) => s.multi.total ?? 0)).toFixed(1)} s</td>
                </tr>
                <tr>
                  <td>Average tokens used</td>
                  <td>{Math.round(average(scored.map((s) => s.single.tokens))).toLocaleString('en-US')}</td>
                  <td>{Math.round(average(scored.map((s) => s.multi.tokens ?? 0))).toLocaleString('en-US')}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <ul className="history">
            {scored.map((s) => (
              <li key={s.claim.claim_id}>
                <button onClick={() => { onSelect(s.claim.claim_id); setWriting(false) }}>
                  {s.claim.customer_name}: {s.single.result.approved === s.multiApproved
                    ? `both ${verdict(s.multiApproved).toLowerCase()}`
                    : `single ${verdict(s.single.result.approved).toLowerCase()}, multi ${verdict(s.multiApproved).toLowerCase()}`}
                </button>
              </li>
            ))}
          </ul>
          <p className="quiet">Times include any waiting on Groq rate limits. The two systems run one after the other.</p>
        </section>
      )}
    </main>
  )
}

function Outcome({ approved, payout, expected }: { approved: boolean; payout: number; expected: boolean | null }) {
  return (
    <div className={`verdict small ${approved ? 'yes' : 'no'}`}>
      <div className="headline"><h3>{verdict(approved)}</h3></div>
      <div><p className="amount">{money(payout)}</p><p>{matchText(approved, expected)}</p></div>
    </div>
  )
}

function SingleCard({ result, expected }: { result?: Comparison; expected: boolean | null }) {
  const single = result?.single
  const state = !result ? 'waiting' : single ? 'done' : result.singleError ? 'failed' : 'active'
  return (
    <section className="system">
      <h2>Single agent</h2>
      <p className="quiet">One prompt does every check at once</p>
      {single && <Outcome approved={single.result.approved} payout={single.result.final_payout} expected={expected} />}
      <div className="pipeline solo">
        <div className={`agent ${state}`}>
          <strong>One agent</strong>
          <span>Verification, policy, fraud and payout together</span>
          <em>{state === 'done' ? `${single!.seconds.toFixed(1)} s` : { waiting: 'Waiting', active: 'Working…', failed: 'Failed' }[state]}</em>
        </div>
      </div>
      {result?.singleError && <div className="notice bad" role="alert"><strong>No decision was made.</strong><p>{result.singleError}</p></div>}
      {single && (
        <>
          <h4>Its reasoning</h4>
          <p>{single.result.step_by_step_reasoning}</p>
        </>
      )}
    </section>
  )
}

function MultiCard({ result, expected }: { result?: Comparison; expected: boolean | null }) {
  const waiting = result && !result.single && !result.singleError
  const multi = result?.multi
  const decision = multi?.status === 'done' ? multi.result?.final_decision : null
  return (
    <section className="system">
      <h2>Multi-agent</h2>
      <p className="quiet">Four specialists, each with one job</p>
      {decision && <Outcome approved={decision.approved} payout={multi!.result!.final_payout ?? 0} expected={expected} />}
      <Pipeline run={waiting ? undefined : multi} />
      {multi?.status === 'failed' && <div className="notice bad" role="alert"><strong>No decision was made.</strong><p>{multi.message}</p></div>}
      {decision && (
        <>
          <h4>Its reasoning</h4>
          <Steps text={decision.step_by_step_reasoning || decision.denial_reason} />
        </>
      )}
    </section>
  )
}

function Differences({ single, multi }: { single: SingleOutcome; multi: Run }) {
  const s = single.result
  const policy = multi.result!.policy_verdict
  const fraud = multi.result!.fraud_report
  const noticed = cleanAnomalies(fraud?.anomalies ?? [])
  // Same bands as the single agent's prompt and its evaluation script.
  const band = s.fraud_risk_score >= 8 ? 'High' : s.fraud_risk_score >= 4 ? 'Medium' : 'Low'
  const exclusion = (triggered: boolean, reason: string) => (triggered ? reason || 'Yes' : 'None')
  const rows: [string, string, string][] = [
    ['Decision', verdict(s.approved), verdict(multi.result!.final_decision!.approved)],
    ['Payout', money(s.final_payout), money(multi.result!.final_payout ?? 0)],
    ['Incident covered', s.incident_covered ? 'Yes' : 'No', policy ? (policy.incident_covered ? 'Yes' : 'No') : 'Not available'],
    ['Policy exclusion', exclusion(s.exclusion_triggered, s.exclusion_reason), policy ? exclusion(policy.exclusion_triggered, policy.exclusion_reason) : 'Not available'],
    ['Fraud risk', `${band} (${s.fraud_risk_score} of 10)`, fraud?.risk_score ?? 'Not available'],
    ['Warning signs', cleanAnomalies([s.fraud_anomalies]).join('; ') || 'None', noticed.join(' ') || 'None'],
    ['Time', `${single.seconds.toFixed(1)} s`, `${(multi.total ?? 0).toFixed(1)} s`],
    ['Tokens used', single.tokens.toLocaleString('en-US'), (multi.tokens ?? 0).toLocaleString('en-US')],
  ]
  // Wording, time and tokens always vary, so only real differences in judgement are marked.
  const judgement = new Set(['Decision', 'Payout', 'Incident covered'])
  const differs = ([name, a, b]: [string, string, string]) =>
    (judgement.has(name) && a !== b) ||
    (name === 'Policy exclusion' && !!policy && s.exclusion_triggered !== policy.exclusion_triggered) ||
    (name === 'Fraud risk' && !!fraud && band !== fraud.risk_score)
  const count = rows.filter(differs).length
  return (
    <section className="panel">
      <h3>{count ? `They differ on ${count} ${count === 1 ? 'point' : 'points'}` : 'They agree on every judgement'}</h3>
      <div className="scroll">
        <table className="diff">
          <thead><tr><th>Finding</th><th>Single agent</th><th>Multi-agent</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row[0]} className={differs(row) ? 'differs' : ''}>
                <td>{row[0]}</td><td>{row[1]}</td><td>{row[2]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

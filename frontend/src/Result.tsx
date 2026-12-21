import type { Run } from './run'
import { SCENARIOS, cleanAnomalies, expectedApproval, money, steps } from './format'

type State = 'waiting' | 'active' | 'done' | 'failed'

const ORDER = ['verify', 'analysis', 'decision', 'end']

function Agent({ name, job, state, seconds }: { name: string; job: string; state: State; seconds?: number }) {
  const label = {
    waiting: 'Waiting',
    active: 'Working…',
    done: seconds === undefined ? 'Done' : seconds < 0.1 ? 'Under 0.1 s' : `${seconds.toFixed(1)} s`,
    failed: 'Failed',
  }[state]
  return (
    <div className={`agent ${state}`}>
      <strong>{name}</strong>
      <span>{job}</span>
      <em>{label}</em>
    </div>
  )
}

export function Pipeline({ run }: { run?: Run }) {
  const result = run?.result
  const state = (stage: string, produced: boolean): State => {
    if (!run) return 'waiting'
    const at = ORDER.indexOf(run.stage)
    const mine = ORDER.indexOf(stage)
    if (mine < at) return produced ? 'done' : 'failed'
    if (mine > at) return 'waiting'
    return run.status === 'running' ? 'active' : 'failed'
  }
  const decisionFailed = result?.system_errors.some((e) => e.startsWith('Decision agent')) ?? false
  const times = run?.times ?? {}
  return (
    <div className="pipeline" role="group" aria-label="Agent pipeline">
      <Agent name="Verification" job="Checks the documents against the customer record" state={state('verify', !!result?.verification)} seconds={times.document_verification} />
      <div className="pair">
        <Agent name="Policy" job="Finds the policy and checks cover and exclusions" state={state('analysis', !!result?.policy_verdict)} />
        <Agent name="Fraud" job="Looks for staging, collusion and repeat claims" state={state('analysis', !!result?.fraud_report)} />
        {times.parallel_analysis !== undefined && (
          <p className="quiet">Both ran together in {times.parallel_analysis.toFixed(1)} s</p>
        )}
      </div>
      <Agent name="Decision" job="Weighs both reports and sets the payout" state={state('decision', !!result?.final_decision && !decisionFailed)} seconds={times.decision} />
    </div>
  )
}

const Check = ({ bad, children }: { bad: boolean; children: string }) => (
  <li className={bad ? 'hit' : 'clear'}>{children}</li>
)

export function Steps({ text }: { text: string }) {
  const parts = steps(text)
  return parts.length > 1 ? <ol>{parts.map((p, i) => <li key={i}>{p}</li>)}</ol> : <p>{text}</p>
}

export function ResultView({ run, loss, scenario }: { run: Run; loss: number; scenario: string }) {
  const result = run.result
  const policy = result?.policy_verdict
  const fraud = result?.fraud_report
  const decision = run.status === 'done' ? result?.final_decision : null
  const anomalies = cleanAnomalies(fraud?.anomalies ?? [])
  const expected = expectedApproval(scenario)
  const payout = result?.final_payout ?? 0
  const formula = policy ? Math.max(0, Math.min(loss - policy.deductible, policy.remaining_limit)) : 0
  const scale = policy ? Math.max(loss, policy.aggregate_limit) : 1
  const share = (n: number) => `${Math.max(0, (n / scale) * 100)}%`

  return (
    <>
      {run.status === 'failed' && (
        <div className="notice bad" role="alert">
          <strong>The agents could not finish, so no decision was made.</strong>
          <p>{run.message}</p>
        </div>
      )}

      {decision && (
        <div className={`verdict ${decision.approved ? 'yes' : 'no'}`}>
          <div className="headline">
            <h3>{decision.approved ? 'Approved' : 'Denied'}</h3>
            <p className="amount">{money(payout)}</p>
            <p>payout</p>
          </div>
          <div>
            <Steps text={decision.step_by_step_reasoning || decision.denial_reason} />
            {decision.approved && policy && (
              <p className="sum">
                {money(loss)} loss − {money(policy.deductible)} deductible = {money(loss - policy.deductible)}
                {Math.abs(formula - payout) > 0.01 && `. The payout rule gives ${money(formula)}, so check this amount.`}
              </p>
            )}
          </div>
          <footer>
            <span>
              Test scenario: {SCENARIOS[scenario] ?? scenario}. Expected: {expected ? 'approved' : 'denied'}.{' '}
              <b>{decision.approved === expected ? 'Matched' : 'Did not match'}</b>
            </span>
            <span>
              {run.total?.toFixed(1)} s{run.finishedAt && `, run on ${new Date(run.finishedAt).toLocaleString()}`}
            </span>
          </footer>
        </div>
      )}

      {(policy || fraud) && (
        <div className="reports">
          {policy && (
            <div className="panel">
              <h3>Policy agent</h3>
              <ul className="checks">
                <Check bad={policy.exclusion_triggered}>{policy.exclusion_triggered ? `Excluded: ${policy.exclusion_reason}` : 'No exclusion applies'}</Check>
                <Check bad={loss > policy.remaining_limit}>{loss > policy.remaining_limit ? 'Loss is above the remaining limit' : 'Loss is within the remaining limit'}</Check>
              </ul>
              <div className="bars">
                <div><span>Declared loss</span><b>{money(loss)}</b><i className={loss > policy.remaining_limit ? 'over' : ''} style={{ width: share(loss) }} /></div>
                <div><span>Remaining limit</span><b>{money(policy.remaining_limit)}</b><i style={{ width: share(policy.remaining_limit) }} /></div>
                <div><span>Total limit</span><b>{money(policy.aggregate_limit)}</b><i style={{ width: share(policy.aggregate_limit) }} /></div>
              </div>
              <details>
                <summary>Policy wording and reasoning</summary>
                <p>{policy.coverage_scope}</p>
                <p>{policy.exclusions}</p>
                <Steps text={policy.coverage_reasoning} />
              </details>
            </div>
          )}
          {fraud && (
            <div className="panel">
              <h3>Fraud agent <span className={`risk ${fraud.risk_score.toLowerCase()}`}>{fraud.risk_score} risk</span></h3>
              <ul className="checks">
                <Check bad={fraud.staging_flag}>{fraud.staging_flag ? 'Signs of a staged accident' : 'No sign of staging'}</Check>
                <Check bad={fraud.collusion_flag}>{fraud.collusion_flag ? 'Repair shop is in a flagged network' : 'Repair shop is not flagged'}</Check>
                <Check bad={fraud.frequent_claims_flag}>{fraud.frequent_claims_flag ? 'Repeated denied or flagged claims' : 'No pattern of denied claims'}</Check>
              </ul>
              {anomalies.length > 0 && (
                <>
                  <h4>What it noticed</h4>
                  <ul className="plain">{anomalies.map((a) => <li key={a}>{a}</li>)}</ul>
                </>
              )}
              <details>
                <summary>Fraud reasoning</summary>
                <Steps text={fraud.reasoning} />
              </details>
            </div>
          )}
        </div>
      )}

      {!!result?.warnings.length && (
        <div className="notice">
          <strong>Document warnings</strong>
          {result.warnings.map((w) => <p key={w}>{w}</p>)}
        </div>
      )}
    </>
  )
}

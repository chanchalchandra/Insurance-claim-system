import { useEffect, useMemo, useState } from 'react'
import { DemoNote } from './DemoNote'
import { IS_DEMO, fetchClaim, fetchClaims, fetchHealth, processClaim } from './api'
import type { ClaimDetail, ClaimSummary } from './api'
import { NEXT_STAGE } from './run'
import type { Run } from './run'
import { Pipeline, ResultView } from './Result'
import { Compare } from './Compare'
import { SCENARIOS, expectedApproval, load as loadSaved, money, save } from './format'

type Runs = Record<string, Run>

const STORE = 'aegis-runs'

function outcome(run?: Run) {
  if (!run) return null
  if (run.status === 'running') return 'Running'
  if (run.status === 'failed') return 'Not completed'
  return run.result?.final_decision?.approved ? 'Approved' : 'Denied'
}

export default function App() {
  const [claims, setClaims] = useState<ClaimSummary[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [model, setModel] = useState('')
  const [selected, setSelected] = useState('')
  const [opened, setOpened] = useState<{ id: string; detail?: ClaimDetail; error?: string }>({ id: '' })
  const [scenario, setScenario] = useState('')
  const [search, setSearch] = useState('')
  const [runs, setRuns] = useState<Runs>(() => loadSaved(STORE))
  const [view, setView] = useState<'claims' | 'compare'>('claims')
  const [compared, setCompared] = useState('')

  const load = () => {
    fetchHealth().then((h) => setModel(h.model)).catch(() => setModel(''))
    fetchClaims()
      .then((list) => {
        setLoadError('')
        setClaims(list)
        setSelected((id) => id || (list.find((c) => c.scenario === 'normal') ?? list[0])?.claim_id || '')
      })
      .catch((e: Error) => setLoadError(e.message))
  }
  useEffect(load, [])

  useEffect(() => {
    save(STORE, Object.fromEntries(Object.entries(runs).filter(([, run]) => run.status === 'done')))
  }, [runs])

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

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase()
    return (claims ?? []).filter(
      (c) =>
        (!scenario || c.scenario === scenario) &&
        (!term || `${c.customer_name} ${c.incident_type} ${c.claim_id}`.toLowerCase().includes(term)),
    )
  }, [claims, scenario, search])

  const summary = claims?.find((c) => c.claim_id === selected)
  const { detail, error: detailError } = opened.id === selected ? opened : {}
  const run = runs[selected]
  const busy = Object.values(runs).some((r) => r.status === 'running')

  // Re-seeding the database creates new claim IDs, so old saved runs drop out here.
  const finished = (claims ?? []).filter((c) => runs[c.claim_id]?.status === 'done')
  const matched = finished.filter(
    (c) => runs[c.claim_id].result?.final_decision?.approved === expectedApproval(c.scenario),
  )

  async function start(id: string) {
    const update = (change: Partial<Run>) =>
      setRuns((all) => ({ ...all, [id]: { ...all[id], ...change } }))
    const times: Run['times'] = {}
    setRuns((all) => ({ ...all, [id]: { status: 'running', stage: 'verify', times } }))
    try {
      await processClaim(id, (event) => {
        if (event.type === 'error') {
          update({ status: 'failed', message: event.message })
        } else if (event.type === 'node') {
          times[event.node] = event.seconds
          update({ stage: NEXT_STAGE[event.node] ?? 'end', times: { ...times }, result: event.result })
        } else {
          const problem = event.result.system_errors[0]
          update({
            status: problem ? 'failed' : 'done',
            stage: 'end',
            message: problem,
            total: event.seconds,
            result: event.result,
            finishedAt: new Date().toISOString(),
          })
        }
      })
    } catch (e) {
      update({ status: 'failed', message: (e as Error).message })
    }
  }

  function openCompare(id: string) {
    setCompared(id)
    setView('compare')
    scrollTo(0, 0)
  }

  return (
    <>
      <header className="strip">
        <div>
          <h1>Aegis</h1>
          <p>Car insurance claims, decided by AI agents</p>
        </div>
        <nav aria-label="Views">
          <button aria-current={view === 'claims'} onClick={() => setView('claims')}>Claims</button>
          <button aria-current={view === 'compare'} onClick={() => openCompare(compared || selected)}>Compare systems</button>
        </nav>
        <dl>
          {view === 'claims' && <>
          <div>
            <dt>Claims decided</dt>
            <dd>{finished.length} of {claims?.length ?? 0}</dd>
          </div>
          <div>
            <dt>Matched expected outcome</dt>
            <dd>{finished.length ? `${matched.length} of ${finished.length}` : 'None yet'}</dd>
          </div>
          </>}
          <div>
            <dt>Model</dt>
            <dd>{model || 'Offline'}</dd>
          </div>
        </dl>
      </header>
      {IS_DEMO && <DemoNote />}

      {/* Both views stay mounted, so a run continues when you switch. */}
      <div hidden={view !== 'compare'}>
        <Compare claims={claims ?? []} selected={compared} onSelect={setCompared} />
      </div>
      <main hidden={view !== 'claims'}>
        <aside aria-label="Claims">
          <div className="filters">
            <label htmlFor="search">Search claims</label>
            <input id="search" type="search" placeholder="Name or incident" value={search} onChange={(e) => setSearch(e.target.value)} />
            <label htmlFor="scenario">Test scenario</label>
            <select id="scenario" value={scenario} onChange={(e) => setScenario(e.target.value)}>
              <option value="">All scenarios</option>
              {Object.entries(SCENARIOS).map(([key, name]) => (
                <option key={key} value={key}>{name}</option>
              ))}
            </select>
          </div>
          {loadError && (
            <div className="notice bad" role="alert">
              <strong>Claims could not be loaded.</strong>
              <p>{loadError}</p>
              <button onClick={load}>Try again</button>
            </div>
          )}
          {!claims && !loadError && <p className="quiet pad">Loading claims…</p>}
          {claims && !visible.length && <p className="quiet pad">No claims match these filters.</p>}
          <ul>
            {visible.map((c) => {
              const state = outcome(runs[c.claim_id])
              return (
                <li key={c.claim_id}>
                  <button className="claim" aria-current={c.claim_id === selected} onClick={() => setSelected(c.claim_id)}>
                    <strong>{c.customer_name}</strong>
                    <span className="num">{money(c.estimated_loss)}</span>
                    <span className="quiet">{c.incident_type}</span>
                    {state && <span className={`tag ${state.split(' ')[0].toLowerCase()}`}>{state}</span>}
                  </button>
                </li>
              )
            })}
          </ul>
        </aside>

        <section className="detail">
          {detailError && (
            <div className="notice bad" role="alert">
              <strong>This claim could not be opened.</strong>
              <p>{detailError}</p>
            </div>
          )}
          {summary && !detail && !detailError && <p className="quiet">Opening claim…</p>}
          {summary && detail && (
            <>
              <div className="title">
                <div>
                  <h2>{summary.customer_name}</h2>
                  <p className="quiet">
                    {detail.claim.incident_type} on {detail.claim.incident_date}, claim {detail.claim.claim_id.slice(0, 8)}
                  </p>
                </div>
                <button className="push" onClick={() => openCompare(selected)}>Compare with single agent</button>
                <button className="primary" disabled={busy} onClick={() => start(selected)}>
                  {busy ? 'Agents working…' : run ? 'Run again' : 'Run the agents'}
                </button>
              </div>

              <Pipeline run={run} />
              {run && <ResultView run={run} loss={detail.claim.estimated_loss} scenario={summary.scenario} />}

              <div className="panel">
                <h3>Submitted claim</h3>
                <p className="narrative">{detail.claim.narrative}</p>
                <dl className="facts">
                  <div><dt>Declared loss</dt><dd>{money(detail.claim.estimated_loss)}</dd></div>
                  <div><dt>Repair document total</dt><dd>{money(detail.claim.ocr_extraction.TotalEstimate)}</dd></div>
                  <div><dt>Repair shop</dt><dd>{detail.claim.ocr_extraction.RepairShopName}</dd></div>
                  <div><dt>Customer risk rating</dt><dd>{detail.customer?.risk_rating ?? 'Unknown'}</dd></div>
                  <div><dt>Customer for</dt><dd>{detail.customer ? `${detail.customer.tenure_months} months` : 'Unknown'}</dd></div>
                </dl>
              </div>

              <div className="panel">
                <h3>Past claims ({detail.history.length})</h3>
                {detail.history.length ? (
                  <div className="scroll">
                    <table>
                      <thead>
                        <tr><th>Date</th><th>Incident</th><th>Outcome</th><th className="num">Paid</th></tr>
                      </thead>
                      <tbody>
                        {detail.history.map((h) => (
                          <tr key={h.history_id}>
                            <td>{h.incident_date}</td>
                            <td>{h.incident_type}</td>
                            <td>{h.claim_status.replace('_', ' ')}</td>
                            <td className="num">{money(h.payout_amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="quiet">This customer has not claimed before.</p>
                )}
              </div>
            </>
          )}
        </section>
      </main>
    </>
  )
}

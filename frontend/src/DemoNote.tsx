import { useEffect, useState } from 'react'
import { demoRecordedAt } from './api'

const REPO = 'https://github.com/chanchalchandra/Insurance-claim-adjudication-system'

export function DemoNote() {
  const [date, setDate] = useState('')
  useEffect(() => {
    demoRecordedAt()
      .then((d) => setDate(new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })))
      .catch(() => setDate(''))
  }, [])
  return (
    <p className="demo-note">
      <strong>Demo:</strong> these are real runs of both systems{date && `, recorded on ${date}`}, replayed in your
      browser. No AI calls are made here, so new scenarios can't be written. <a href={REPO}>Source code and setup on GitHub</a>
    </p>
  )
}

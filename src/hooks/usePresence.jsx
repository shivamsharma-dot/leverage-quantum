import { useState, useEffect, useRef } from 'react'

const HEARTBEAT_MS = 45_000

// One call per heartbeat: the server records this user (from the session) and
// returns everyone active in the last 2 minutes.
async function heartbeat() {
  const res = await fetch('/api/auth?action=presence', { method: 'POST', credentials: 'include' })
  if (!res.ok) return []
  const j = await res.json()
  return Array.isArray(j.users) ? j.users : []
}

export function usePresence(user) {
  const [activeUsers, setActiveUsers] = useState([])
  const timerRef = useRef(null)

  useEffect(() => {
    if (!user?.email) return
    const tick = async () => {
      try {
        setActiveUsers(await heartbeat())
      } catch {}
    }
    tick()
    timerRef.current = setInterval(tick, HEARTBEAT_MS)
    return () => clearInterval(timerRef.current)
  }, [user?.email])

  return activeUsers
}

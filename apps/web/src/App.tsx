import { useEffect, useState } from 'react';

type Health = { status: string; db: string; version: string };

/** Starter screen: proves the web app can reach the API. Real screens come in later tasks. */
export function App() {
  const [health, setHealth] = useState<Health | 'error' | null>(null);

  useEffect(() => {
    fetch('/api/v1/health')
      .then((r) => r.json() as Promise<Health>)
      .then(setHealth)
      .catch(() => setHealth('error'));
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 480, margin: '4rem auto', padding: '0 1rem' }}>
      <h1>PayNest</h1>
      <p>Retail payroll, leave and incentives.</p>
      <p role="status">
        {health === null && 'Checking the server…'}
        {health === 'error' && 'Cannot reach the server.'}
        {health && health !== 'error' && `Server: ${health.status}, database: ${health.db}, version ${health.version}`}
      </p>
    </main>
  );
}

const appUrl = (process.env.KRIKBUZZ_APP_URL ?? 'https://krikbuzz-api-five.vercel.app').replace(/\/$/, '');
const intervalMs = Math.max(2500, Number(process.env.DEMO_BALL_INTERVAL_MS ?? 2500));
let stopping = false;

async function deliverBall() {
  if (!process.env.CRON_SECRET) throw new Error('CRON_SECRET is not configured.');
  const response = await fetch(`${appUrl}/api/cron/simulator`, {
    headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
  });
  if (!response.ok) {
    throw new Error(`Simulator request failed: ${response.status}`);
  }
  await response.json();
}

async function refreshLiveMatches() {
  if (!process.env.CRON_SECRET) throw new Error('CRON_SECRET is not configured.');
  const response = await fetch(`${appUrl}/api/cron/live`, {
    headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
  });
  if (!response.ok) {
    throw new Error(`Live refresh failed: ${response.status}`);
  }
  await response.json();
}

async function run() {
  console.log(`[demo-simulator] connected to ${appUrl}`);
  while (!stopping) {
    try {
      await deliverBall();
    } catch (error) {
      console.error('[demo-simulator]', error);
    }
    try {
      await refreshLiveMatches();
    } catch (error) {
      console.error('[live-refresh]', error);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

process.on('SIGTERM', () => {
  stopping = true;
});

run().catch((error) => {
  console.error('[demo-simulator] fatal', error);
  process.exit(1);
});

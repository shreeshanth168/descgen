// Runs once a day (see "crons" in vercel.json). One tiny database read keeps the
// free Supabase project active. It returns no data, only whether the read worked.

export default async function handler(req, res) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  res.setHeader("Cache-Control", "no-store");

  if (!url || !key) {
    return res.status(500).json({ ok: false });
  }

  try {
    const r = await fetch(`${url}/rest/v1/subscriptions?select=id&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` }
    });
    if (!r.ok) console.error("Health check failed with status", r.status);
    return res.status(r.ok ? 200 : 503).json({ ok: r.ok });
  } catch (error) {
    console.error("Database unreachable:", error.message);
    return res.status(503).json({ ok: false });
  }
}

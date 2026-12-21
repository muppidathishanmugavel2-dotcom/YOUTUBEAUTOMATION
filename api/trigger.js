export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const requiredPin = process.env.DASHBOARD_PIN;
  if (requiredPin && req.body?.pin !== requiredPin) {
    return res.status(401).json({ error: 'Invalid dashboard PIN' });
  }

  const token = process.env.GITHUB_TOKEN;
  const owner = process.env.GITHUB_OWNER;
  const repo = process.env.GITHUB_REPO;
  if (!token || !owner || !repo) {
    return res.status(400).json({
      error: 'Missing GITHUB_TOKEN, GITHUB_OWNER, or GITHUB_REPO environment variables in Vercel.',
    });
  }

  const batchSize = String(Math.min(20, Math.max(1, Number(req.body?.batchSize || 10))));
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/daily-upload.yml/dispatches`;

  try {
    const ghRes = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({
        ref: 'main',
        inputs: { batch_size: batchSize },
      }),
    });

    if (!ghRes.ok) {
      const text = await ghRes.text();
      return res.status(ghRes.status).json({ error: `GitHub dispatch failed: ${text}` });
    }

    return res.status(200).json({
      triggered: true,
      batchSize,
      actionsUrl: `https://github.com/${owner}/${repo}/actions`,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

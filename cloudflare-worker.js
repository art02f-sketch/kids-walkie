// Cloudflare Worker：發放短期 TURN 憑證給世界進步小戰隊網頁
// 需要在 Worker 的 Settings → Variables and Secrets 設定兩個 Secret：
//   TURN_KEY_ID         = Cloudflare TURN 的 Turn Token ID
//   TURN_KEY_API_TOKEN  = Cloudflare TURN 的 API Token
// 以及一個一般變數：
//   ALLOWED_ORIGIN      = 網頁網址，例如 https://你的帳號.github.io
export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
    const ok = allowed.length === 0 || allowed.includes(origin);
    const cors = {
      'Access-Control-Allow-Origin': ok && origin ? origin : 'null',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (!ok) return new Response('forbidden', { status: 403, headers: cors });

    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: 86400 }),
      },
    );
    return new Response(await res.text(), {
      status: res.status,
      headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  },
};

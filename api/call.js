// Vercel serverless funkce: nouzový telefonní hovor rodičům přes Twilio (skutečné vyzvánění na mobilu).
//
// Proměnné prostředí (Vercel → Settings → Environment Variables):
//   TWILIO_SID    – Account SID z konzole Twilio (začíná AC…)
//   TWILIO_TOKEN  – Auth Token z konzole Twilio
//   TWILIO_FROM   – číslo, ze kterého se volá (koupené číslo u Twilio, formát +420… nebo jiné E.164)
//   CALL_NUMBERS  – povolená čísla rodičů oddělená čárkou, např. +420777111222,+420606333444
//   ROHLIK_KEY    – stejný tajný klíč jako pro Rohlík (stránka ho posílá jako ?key=…)
//
// Akce (?action=…):
//   call   – ?to=+420…&text=… → zavolá, zprávu přečte česky 3×; vrací sid hovoru
//   status – ?sid=CA… → stav hovoru (queued, ringing, in-progress, completed, busy, no-answer, failed, canceled)
//            a answeredBy (human / machine_… když to vzala hlasová schránka)

const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const norm = (n) => String(n || '').replace(/[^\d+]/g, '');

async function twilio(path, form) {
  const sid = process.env.TWILIO_SID, tok = process.env.TWILIO_TOKEN;
  const r = await fetch('https://api.twilio.com/2010-04-01/Accounts/' + sid + path, {
    method: form ? 'POST' : 'GET',
    headers: {
      Authorization: 'Basic ' + Buffer.from(sid + ':' + tok).toString('base64'),
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error('Twilio: ' + (j.message || r.status) + (j.code ? ' (' + j.code + ')' : '')), { code: 502 });
  return j;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  const key = process.env.APP_KEY || process.env.ROHLIK_KEY;
  if (!key || String(req.query.key || '') !== key) { res.status(403).json({ ok: false, error: 'Neplatný klíč' }); return; }
  const miss = ['TWILIO_SID', 'TWILIO_TOKEN', 'TWILIO_FROM', 'CALL_NUMBERS'].filter((k) => !process.env[k]);
  if (miss.length) { res.status(500).json({ ok: false, error: 'Na Vercelu chybí ' + miss.join(', ') }); return; }

  try {
    const action = String(req.query.action || '');
    if (action === 'call') {
      const to = norm(req.query.to);
      const allowed = process.env.CALL_NUMBERS.split(',').map(norm);
      if (!allowed.includes(to)) { res.status(400).json({ ok: false, error: 'Číslo ' + to + ' není v CALL_NUMBERS' }); return; }
      const text = String(req.query.text || 'Děti doma potřebují pomoc. Ozvi se hned!')
        .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '').trim().slice(0, 300);
      const say = '<Say language="cs-CZ" voice="Google.cs-CZ-Standard-B">' + esc('Volá displej z předsíně. ' + text) + '</Say><Pause length="1"/>';
      const twiml = '<Response>' + say + say + say + '</Response>';
      const call = await twilio('/Calls.json', {
        To: to,
        From: process.env.TWILIO_FROM,
        Twiml: twiml,
        Timeout: '35',                 // jak dlouho nechat zvonit
        MachineDetection: 'Enable',    // poznat hlasovou schránku → displej zkusí druhého rodiče
      });
      res.status(200).json({ ok: true, sid: call.sid, status: call.status });
      return;
    }
    if (action === 'status') {
      const sid = String(req.query.sid || '');
      if (!/^CA[0-9a-f]{32}$/i.test(sid)) { res.status(400).json({ ok: false, error: 'Neplatné sid' }); return; }
      const c = await twilio('/Calls/' + sid + '.json');
      res.status(200).json({ ok: true, status: c.status, answeredBy: c.answered_by || null, duration: c.duration });
      return;
    }
    res.status(400).json({ ok: false, error: 'Neznámá akce' });
  } catch (e) {
    res.status(e.code || 502).json({ ok: false, error: e.message || String(e) });
  }
};

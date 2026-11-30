// Vercel serverless funkce: zprávy mezi displejem v předsíni a rodiči přes Telegram bota.
//
// Proměnné prostředí (Vercel → Settings → Environment Variables):
//   TG_BOT_TOKEN – token bota od @BotFather
//   ROHLIK_KEY   – stejný tajný klíč jako pro Rohlík (stránka ho posílá jako ?key=…)
//
// Akce (?action=…):
//   chats – kdo botovi napsal (pro nastavení: jména a chat ID rodičů)
//   send  – pošle zprávu rodičům (?to=id1,id2&text=…&call=URL) s tlačítky pro rychlou odpověď
//   poll  – nové odpovědi a zprávy od rodičů (?offset=…)

const QUICK = [
  [{ text: '📞 Volám domů', callback_data: 'r:📞 Volám domů' }, { text: '🏃 Jedu domů', callback_data: 'r:🏃 Jedu domů' }],
  [{ text: '👍 Viděl/a jsem, v pohodě', callback_data: 'r:👍 Viděl/a jsem, v pohodě' }, { text: '⏳ Ozvu se za chvíli', callback_data: 'r:⏳ Ozvu se za chvíli' }],
];

async function tg(method, body) {
  const r = await fetch('https://api.telegram.org/bot' + process.env.TG_BOT_TOKEN + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw Object.assign(new Error('Telegram: ' + (j.description || r.status)), { code: 502 });
  return j.result;
}
const nameOf = (u) => (u && (u.first_name || u.username)) || '?';
const hhmm = (d) => new Date(d).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Prague' });

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  const key = process.env.APP_KEY || process.env.ROHLIK_KEY;
  if (!key || String(req.query.key || '') !== key) { res.status(403).json({ ok: false, error: 'Neplatný klíč' }); return; }
  if (!process.env.TG_BOT_TOKEN) { res.status(500).json({ ok: false, error: 'Na Vercelu chybí TG_BOT_TOKEN' }); return; }
  const action = String(req.query.action || '');

  try {
    if (action === 'chats') {
      // jen nahlédnout (bez potvrzení), kdo botovi psal
      const ups = await tg('getUpdates', { limit: 100, timeout: 0 });
      const seen = {};
      for (const u of ups) {
        const m = u.message || (u.callback_query && u.callback_query.message);
        const from = u.message ? u.message.from : u.callback_query && u.callback_query.from;
        if (!m || !m.chat || m.chat.type !== 'private') continue;
        seen[m.chat.id] = { id: m.chat.id, name: nameOf(from) };
      }
      res.status(200).json({ ok: true, chats: Object.values(seen) });
      return;
    }

    if (action === 'send') {
      const to = String(req.query.to || '').split(',').map((x) => x.trim()).filter((x) => /^-?\d+$/.test(x));
      const text = String(req.query.text || '').slice(0, 300);
      const call = String(req.query.call || '');
      if (!to.length || !text) { res.status(400).json({ ok: false, error: 'Chybí příjemce nebo text' }); return; }
      const full = '🏠 Displej v předsíni (' + hhmm(Date.now()) + ')\n\n' + text + (call && /^https?:\/\//.test(call) ? '\n\nPřipoj se k hovoru: ' + call : '');
      const sent = [];
      for (const id of to) {
        try { await tg('sendMessage', { chat_id: id, text: full, reply_markup: { inline_keyboard: QUICK } }); sent.push(id); } catch (e) { /* další rodič */ }
      }
      if (!sent.length) throw Object.assign(new Error('Zprávu se nepodařilo doručit nikomu'), { code: 502 });
      res.status(200).json({ ok: true, sent });
      return;
    }

    if (action === 'poll') {
      const offset = parseInt(req.query.offset, 10) || 0;
      const ups = await tg('getUpdates', { offset: offset || undefined, limit: 50, timeout: 0, allowed_updates: ['message', 'callback_query'] });
      const out = [];
      let next = offset;
      for (const u of ups) {
        next = Math.max(next, u.update_id + 1);
        if (u.callback_query) {
          const q = u.callback_query, data = String(q.data || '');
          if (!data.startsWith('r:')) continue;
          const txt = data.slice(2);
          out.push({ kind: 'reply', id: u.update_id, chatId: q.message ? q.message.chat.id : q.from.id, name: nameOf(q.from), text: txt, date: Date.now() });
          try { await tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Ukázáno na displeji doma ✓' }); } catch (e) {}
          if (q.message && q.message.text) {
            try {
              await tg('editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id,
                text: q.message.text + '\n\n✅ Odpověď: ' + txt + ' (' + hhmm(Date.now()) + ')' });
            } catch (e) {}
          }
        } else if (u.message && u.message.chat && u.message.chat.type === 'private') {
          const m = u.message, txt = String(m.text || '').trim();
          if (!txt) continue;
          if (txt.startsWith('/start') || txt.startsWith('/id')) {
            try { await tg('sendMessage', { chat_id: m.chat.id, text: 'Ahoj ' + nameOf(m.from) + '! Tohle je bot displeje v předsíni.\nTvoje chat ID: ' + m.chat.id + '\nNa displeji v nastavení obrazovky Rodina klepni na „Najít rodiče“ a přidej se.\nCokoli sem napíšeš, objeví se doma na displeji.' }); } catch (e) {}
            out.push({ kind: 'start', id: u.update_id, chatId: m.chat.id, name: nameOf(m.from), date: m.date * 1000 });
            continue;
          }
          out.push({ kind: 'msg', id: u.update_id, chatId: m.chat.id, name: nameOf(m.from), text: txt.slice(0, 300), date: m.date * 1000 });
        }
      }
      res.status(200).json({ ok: true, updates: out, next });
      return;
    }

    res.status(400).json({ ok: false, error: 'Neznámá akce' });
  } catch (e) {
    res.status(e.code || 502).json({ ok: false, error: e.message || String(e) });
  }
};

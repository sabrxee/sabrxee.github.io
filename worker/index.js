import { DurableObject } from 'cloudflare:workers';
import { checkText, safeUrl, SKILLS, PAY, PATS } from '../public/filter.js';
const W1 = ['happy','quiet','brave','sunny','gentle','clever','lucky','mellow','cosmic','fuzzy','golden','silver','cozy','swift','bright','calm','jolly','proud','wise','kind','tiny','merry','snowy','breezy','velvet','amber','minty','peachy','rosy','dusty'];
const W2 = ['otter','panda','robin','falcon','maple','pebble','comet','lantern','garden','meadow','river','cactus','badger','dolphin','harbor','pillow','acorn','teapot','rocket','orchard','sparrow','bunny','island','kitten','lighthouse','cloud','pumpkin','marble','compass','sunbeam'];
const W3 = ['paints','carries','follows','finds','builds','draws','watches','gathers','visits','plants','lifts','shares','guards','polishes','collects'];
const W4 = ['purple','orange','green','tall','round','shiny','little','ancient','woolly','lazy','spotted','striped','curly','plain','giant'];
const W5 = ['clouds','berries','mountains','crayons','pancakes','puzzles','blankets','kites','pencils','stars','lemons','bridges','mittens','cookies','feathers'];
const pick = a => a[crypto.getRandomValues(new Uint32Array(1))[0] % a.length];
const makePhrase = () => [pick(W1), pick(W2), pick(W3), pick(W4), pick(W5)].join(' ');
const normTxt = t => String(t || '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ');
const OWNER = 'sabrxee';
/* Grandfathered account: created before this cutoff and linked to this Roblox name. New sign-ups can never match. */
/* short display-name code derived from the phrase */
function vdnOf(c) { let h = 7; for (const ch of String(c)) h = (h * 31 + ch.charCodeAt(0)) % 90000; return 'lumi' + (h + 10000); }
const TRUSTED_RBX = ['k1ng_er25', 'totallikesme'], TRUSTED_BEFORE = 1797219914000;
const isTrusted = u => !!u && u.created < TRUSTED_BEFORE && TRUSTED_RBX.includes(String(u.roblox || '').toLowerCase());
const isOwner = u => !!u && String(u.username || '').toLowerCase() === OWNER;

class Err extends Error { constructor(m, s = 400) { super(m); this.status = s; } }
const enc = new TextEncoder();
const hex = a => [...new Uint8Array(a)].map(b => b.toString(16).padStart(2, '0')).join('');
const rid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 12);
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const ITER = 100000; // Workers maximum for PBKDF2
async function pbkdf2(pw, saltHex) {
  const salt = Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, key, 256));
}
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const LOCAL = new Set(['localhost','127.0.0.1']);
const COOKIE = 'lc_sid', DAY = 864e5;
const WEAK = ['password', '12345678', '123456789', 'qwertyui', 'iloveyou', 'password1', 'robloxrobux', '11111111', '00000000'];

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.protocol === 'http:' && !LOCAL.has(url.hostname)) { url.protocol = 'https:'; return Response.redirect(url.href, 308); }
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    return env.HUB.get(env.HUB.idFromName('main')).fetch(req);
  }
};

export class Hub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, uname TEXT UNIQUE, data TEXT NOT NULL, salt TEXT, hash TEXT);
CREATE TABLE IF NOT EXISTS sessions(th TEXT PRIMARY KEY, uid TEXT NOT NULL, exp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS docs(kind TEXT NOT NULL, id TEXT NOT NULL, a TEXT, b TEXT, t INTEGER, data TEXT NOT NULL, PRIMARY KEY(kind,id));
CREATE INDEX IF NOT EXISTS docs_a ON docs(kind,a); CREATE INDEX IF NOT EXISTS docs_b ON docs(kind,b);
CREATE TABLE IF NOT EXISTS rl(k TEXT PRIMARY KEY, n INTEGER NOT NULL, r INTEGER NOT NULL);`);
    /* Launch clean-up: remove every demo account and listing, never reseed. */
    this.sql.exec("DELETE FROM docs WHERE kind IN ('jobs','assets') AND (a LIKE 'sample%' OR data LIKE '%\"sample\":true%')");
    this.sql.exec("DELETE FROM users WHERE id LIKE 'sample%'");
  }
  q(s, ...b) { return [...this.sql.exec(s, ...b)]; }
  putUser(u, salt = null, hash = null) { this.sql.exec('INSERT INTO users(id,uname,data,salt,hash) VALUES(?,?,?,?,?)', u.id, u.username.toLowerCase(), JSON.stringify(u), salt, hash); }
  saveUser(u) { this.sql.exec('UPDATE users SET data=? WHERE id=?', JSON.stringify(u), u.id); }
  getUser(id) { const r = this.q('SELECT data FROM users WHERE id=?', id)[0]; return r ? JSON.parse(r.data) : null; }
  putDoc(kind, o, a = null, b = null) { this.sql.exec('INSERT INTO docs(kind,id,a,b,t,data) VALUES(?,?,?,?,?,?)', kind, o.id, a, b, o.t || Date.now(), JSON.stringify(o)); }
  saveDoc(kind, o) { this.sql.exec('UPDATE docs SET data=? WHERE kind=? AND id=?', JSON.stringify(o), kind, o.id); }
  docs(kind, where = '', ...b) { return this.q(`SELECT data FROM docs WHERE kind=? ${where}`, kind, ...b).map(r => JSON.parse(r.data)); }
  limit(key, max, ms) {
    const now = Date.now(), r = this.q('SELECT n,r FROM rl WHERE k=?', key)[0];
    if (!r || r.r < now) { this.sql.exec('INSERT OR REPLACE INTO rl(k,n,r) VALUES(?,?,?)', key, 1, now + ms); return; }
    if (r.n >= max) throw new Err('Too many attempts. Please wait a bit and try again.', 429);
    this.sql.exec('UPDATE rl SET n=n+1 WHERE k=?', key);
  }
  async auth(req) {
    const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|; )' + COOKIE + '=([A-Za-z0-9_-]{20,80})'));
    if (!m) return null;
    const r = this.q('SELECT uid FROM sessions WHERE th=? AND exp>?', await sha(m[1]), Date.now())[0];
    return r ? r.uid : null;
  }
  async startSession(uid) {
    const tok = hex(crypto.getRandomValues(new Uint8Array(32)));
    this.sql.exec('DELETE FROM sessions WHERE exp<?', Date.now());
    this.sql.exec('DELETE FROM rl WHERE r<?', Date.now());
    this.sql.exec('INSERT INTO sessions(th,uid,exp) VALUES(?,?,?)', await sha(tok), uid, Date.now() + 30 * DAY);
    return `${COOKIE}=${tok}; Path=/; HttpOnly; ${this.sec}SameSite=Strict; Max-Age=${30 * 86400}`;
  }

  async fetch(req) {
    const url = new URL(req.url), p = url.pathname.slice(5); this.sec = LOCAL.has(url.hostname) ? '' : 'Secure; ';
    const send = (o, s = 200, cookie) => { const h = new Headers({ 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); if (cookie) h.append('set-cookie', cookie); return new Response(JSON.stringify(o), { status: s, headers: h }); };
    try {
      const uid = await this.auth(req);
      if (req.method === 'GET' && p === 'state') return send(this.state(uid));
      if (req.method !== 'POST') throw new Err('Not found', 404);
      if (req.headers.get('origin') !== url.origin) throw new Err('Blocked: bad origin', 403);
      if (!(req.headers.get('content-type') || '').startsWith('application/json')) throw new Err('Bad content type', 415);
      const raw = await req.text(); if (raw.length > 30000) throw new Err('Request too large', 413);
      let body; try { body = JSON.parse(raw); } catch { throw new Err('Bad request'); }
      if (!body || typeof body !== 'object') throw new Err('Bad request');
      const fn = this.act[p]; if (!fn) throw new Err('Not found', 404);
      const out = (await fn.call(this, { uid, body, ip: req.headers.get('cf-connecting-ip') || 'local' })) || {};
      const { cookie, ...rest } = out;
      return send({ ok: true, ...rest }, 200, cookie);
    } catch (e) {
      if (e instanceof Err) return send({ error: e.message }, e.status);
      console.error(e); return send({ error: 'Server error. Please try again.' }, 500);
    }
  }

  state(uid) {
    const users = this.q('SELECT data FROM users').map(r => {
      const u = JSON.parse(r.data), self = u.id === uid, o = { ...u };
      delete o.consent; delete o.robloxId; delete o.vcode;
      o.owner = isOwner(u); o.badge = !!u.badge || o.owner; if ((o.owner || isTrusted(o)) && o.roblox) o.verified = true;
      const st = u.set || {}; delete o.set; o.mp = st.msg || 'all'; o.busy = st.status || 'open';
      if (!uid || (!self && st.hideh)) { delete o.handles; if (!self && st.hideh) o.links = []; }
      if (self) { o.set = st; o.vcode = u.vcode || ''; o.vdn = u.vcode ? vdnOf(u.vcode) : ''; }
      return o;
    });
    return {
      meId: uid, users, jobs: this.docs('jobs'), assets: this.docs('assets').filter(a => !a.off || a.by === uid), reviews: this.docs('reviews'),
      msgs: uid ? this.docs('msgs', 'AND (a=? OR b=?)', uid, uid) : [], blocks: uid ? this.docs('blocks', 'AND (a=? OR b=?)', uid, uid) : []
    };
  }

  /* ---- Roblox ---- */
  async rbxFetch(url, opt = {}) { const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(4500) }); if (!r.ok) throw new Error('rbx'); return r.json(); }
  async rbxAvatar(id) {
    try {
      const j = await this.rbxFetch(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${id}&size=150x150&format=Png&isCircular=false`);
      const u = j.data && j.data[0] && j.data[0].imageUrl;
      if (u) { const x = new URL(u); if (x.protocol === 'https:' && x.hostname.endsWith('.rbxcdn.com')) return x.href; }
    } catch { }
    return '';
  }
  newPhrase() {
    const used = new Set(this.q('SELECT data FROM users').map(r => JSON.parse(r.data).vcode).filter(Boolean));
    let p; do { p = makePhrase(); } while (used.has(p));
    return p;
  }
  async rbxLookup(name) {
    const body = JSON.stringify({ usernames: [name], excludeBannedUsers: true });
    for (const host of ['users.roblox.com', 'users.roproxy.com']) {
      try {
        const j = await this.rbxFetch(`https://${host}/v1/usernames/users`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
        const d = j.data && j.data[0]; if (!d) return { ok: true, found: false };
        return { ok: true, found: true, id: String(d.id), name: d.name, avatar: await this.rbxAvatar(d.id) };
      } catch { }
    }
    return { ok: false };
  }
  /* Read a public Roblox profile description, trying several official and mirror endpoints. Returns string or null. */
  async rbxDesc(id) {
    const nc = Date.now(), H = { 'cache-control': 'no-cache', 'user-agent': 'Mozilla/5.0 (compatible; LumiCrate/1.0)' };
    const tries = [
      async () => (await this.rbxFetch(`https://users.roblox.com/v1/users/${id}?nc=${nc}`, { headers: H, cf: { cacheTtl: 0 } })).description,
      async () => { const j = await this.rbxFetch('https://apis.roblox.com/user-profile-api/v1/user/profiles/get-profiles', { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ userIds: [Number(id)], fields: ['names.username', 'description'] }) }); const d = j.profileDetails && j.profileDetails[0]; return d && d.description; },
      async () => (await this.rbxFetch(`https://users.roproxy.com/v1/users/${id}?nc=${nc}`, { headers: H, cf: { cacheTtl: 0 } })).description,
    ];
    for (const f of tries) { try { const d = await f(); if (typeof d === 'string') return d; } catch { } }
    return null;
  }
  /* Public display name (always exposed by Roblox's open API). Returns string or null. */
  async rbxDisplay(id) {
    const H = { 'cache-control': 'no-cache', 'user-agent': 'Mozilla/5.0 (compatible; LumiCrate/1.0)' };
    for (const host of ['users.roblox.com', 'users.roproxy.com']) { try { const j = await this.rbxFetch(`https://${host}/v1/users/${id}?nc=${Date.now()}`, { headers: H, cf: { cacheTtl: 0 } }); if (typeof j.displayName === 'string') return j.displayName; } catch { } }
    return null;
  }
  applyRbx(u, r, name) {
    if (r.ok && r.found) { if (u.robloxId !== r.id) u.verified = false; Object.assign(u, { roblox: r.name, robloxId: r.id, avatar: r.avatar || u.avatar || '' }); }
    else { if (u.roblox.toLowerCase() !== name.toLowerCase()) { u.verified = false; u.robloxId = ''; u.avatar = ''; } u.roblox = name; }
  }

  /* ---- validation ---- */
  profileFields(b, u) {
    const skills = (Array.isArray(b.skills) ? b.skills : []).filter(s => SKILLS.includes(s));
    if (!skills.length) throw new Err('Pick at least one skill.');
    const pay = (Array.isArray(b.pay) ? b.pay : []).filter(s => PAY.includes(s));
    const handles = {}; for (const p of PAY) { const v = str(b.handles && b.handles[p], 40); if (v) handles[p] = v; }
    const links = (Array.isArray(b.links) ? b.links : []).slice(0, 10).map(l => ({ label: str(l && l.label, 20), value: str(l && l.value, 120) })).filter(l => l.label && l.value);
    for (const l of links) if (/^https?:/i.test(l.value) && !safeUrl(l.value, false)) throw new Err('Connection links must start with https://');
    const display = str(b.display, 30) || u.username, bio = str(b.bio, 500);
    for (const t of [display, bio, ...Object.values(handles), ...links.flatMap(l => [l.label, l.value])]) { const w = checkText(t); if (w) throw new Err(w); }
    const accent = /^#[0-9a-fA-F]{6}$/.test(b.accent) ? b.accent.toLowerCase() : '#f59e0b';
    const avbg = b.avbg === 'none' ? 'none' : /^#[0-9a-fA-F]{6}$/.test(b.avbg) ? b.avbg.toLowerCase() : '';
    return { skills, pay, handles, links, display, bio, accent, avbg, pat: PATS.includes(b.pat) ? b.pat : 'Crate' };
  }
  needV(uid) { const u = this.need(uid); if (!u.verified && !isOwner(u) && !isTrusted(u) && !u.badge) throw new Err('Verify your Roblox account first. Open your profile, put the code phrase in your Roblox description and press Done. It takes a minute.', 403); return u; }
  need(uid) { if (!uid) throw new Err('Log in first.', 401); const u = this.getUser(uid); if (!u) throw new Err('Log in first.', 401); return u; }

  act = {
    async signup({ body: b, ip }) {
      this.limit('su:' + ip, 6, 36e5);
      const un = str(b.username, 20), pw = String(b.pw || ''), rb = str(b.roblox, 20);
      if (!/^[A-Za-z0-9_]{3,20}$/.test(un) || /^sample_/i.test(un)) throw new Err('Username must be 3-20 letters, numbers or underscores.');
      if (pw.length < 8 || pw.length > 200) throw new Err('Password must be 8 or more characters.');
      if (WEAK.includes(pw.toLowerCase()) || pw.toLowerCase() === un.toLowerCase()) throw new Err('That password is too easy to guess.');
      if (!/^[A-Za-z0-9_]{3,20}$/.test(rb)) throw new Err('Enter your Roblox username.');
      if (!(b.age && b.tos && b.risk && b.share)) throw new Err('You must accept all the agreements.');
      for (const t of [un, rb]) { const w = checkText(t); if (w) throw new Err(w); }
      if (this.q('SELECT 1 FROM users WHERE uname=?', un.toLowerCase()).length) throw new Err('That username is taken.', 409);
      const u = { id: rid(), username: un, roblox: '', robloxId: '', avatar: '', verified: false, created: Date.now(), consent: { tos: true, risk: true, age13: true, t: Date.now() } };
      Object.assign(u, this.profileFields(b, u));
      const r = await this.rbxLookup(rb);
      if (r.ok && !r.found) throw new Err('We could not find that Roblox username. Check the spelling.');
      this.applyRbx(u, r, rb);
      u.vcode = this.newPhrase();
      const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
      this.putUser(u, salt, await pbkdf2(pw, salt));
      return { id: u.id, cookie: await this.startSession(u.id) };
    },
    async login({ body: b, ip }) {
      const un = str(b.username, 20).toLowerCase();
      this.limit('li:' + ip, 15, 6e5); this.limit('lu:' + un, 8, 6e5);
      const r = this.q('SELECT id,salt,hash FROM users WHERE uname=? AND hash IS NOT NULL', un)[0];
      const salt = r ? r.salt : '00'.repeat(16), h = await pbkdf2(String(b.pw || '').slice(0, 200), salt);
      if (!r || !same(h, r.hash)) throw new Err('Wrong username or password.', 401);
      return { id: r.id, cookie: await this.startSession(r.id) };
    },
    async staffverify({ uid, body: b }) {
      const me = this.need(uid); if (!isOwner(me)) throw new Err('Only the site owner can do that.', 403);
      const t = this.getUser(str(b.id, 20)); if (!t || t.sample) throw new Err('User not found.');
      if (isOwner(t)) return {};
      t.badge = !!b.on; this.saveUser(t); return {};
    },
    async logout({ req }) { return { cookie: `${COOKIE}=; Path=/; HttpOnly; ${this.sec}SameSite=Strict; Max-Age=0` }; },
    async profile({ uid, body: b }) {
      const u = this.need(uid), rb = str(b.roblox, 20);
      if (!/^[A-Za-z0-9_]{3,20}$/.test(rb)) throw new Err('Enter your Roblox username.');
      Object.assign(u, this.profileFields(b, u));
      if (rb.toLowerCase() !== u.roblox.toLowerCase()) {
        this.limit('rb:' + uid, 10, 36e5);
        const r = await this.rbxLookup(rb);
        if (r.ok && !r.found) throw new Err('We could not find that Roblox username.');
        this.applyRbx(u, r, rb);
      }
      this.saveUser(u); return { id: u.id };
    },
    async sync({ uid }) {
      const u = this.need(uid); this.limit('sy:' + uid, 10, 36e5);
      const r = await this.rbxLookup(u.roblox);
      if (!r.ok) throw new Err('Roblox could not be reached right now. Try again soon.', 502);
      if (!r.found) throw new Err('That Roblox username no longer exists. Update it in your profile.');
      this.applyRbx(u, r, u.roblox); this.saveUser(u); return { avatar: u.avatar };
    },
    async vcode({ uid }) {
      const u = this.need(uid); if (u.verified) return {}; this.limit('vc:' + uid, 20, 36e5);
      u.vcode = this.newPhrase(); this.saveUser(u); return { code: u.vcode };
    },
    async vverify({ uid, body: b }) {
      const u = this.need(uid); this.limit('vv:' + uid, 30, 36e5);
      if (!u.vcode) throw new Err('Get a code first.');
      const nm = str(b && b.roblox, 20).replace(/^@/, '');
      if (nm && !/^[A-Za-z0-9_]{3,20}$/.test(nm)) throw new Err('Enter your Roblox username (not display name): letters, numbers and underscores only.');
      if (nm && nm.toLowerCase() !== String(u.roblox || '').toLowerCase()) { const r = await this.rbxLookup(nm); if (!r.ok) throw new Err('Roblox could not be reached right now. Try again soon.', 502); if (!r.found) throw new Err('No Roblox user named "' + nm + '". Use your username (the @name), not your display name.'); this.applyRbx(u, r, nm); this.saveUser(u); }
      if (!u.robloxId) { const r = await this.rbxLookup(u.roblox); if (!r.ok) throw new Err('Roblox could not be reached right now. Try again soon.', 502); if (!r.found) throw new Err('Roblox user not found.'); this.applyRbx(u, r, u.roblox); }
      const desc = await this.rbxDesc(u.robloxId); const dn = await this.rbxDisplay(u.robloxId);
      if (desc === null && dn === null) throw new Err('Roblox could not be reached right now. Try again in a minute.', 502);
      const okDesc = desc !== null && normTxt(desc).includes(normTxt(u.vcode));
      const okName = dn !== null && dn.toLowerCase().replace(/\s/g, '') === vdnOf(u.vcode).toLowerCase();
      if (!okDesc && !okName) throw new Err('We checked @' + u.roblox + ' and did not find the code. Set your Roblox DISPLAY NAME to ' + vdnOf(u.vcode) + ' (Roblox Settings, Account Info), then press Done again. You can change it back afterwards.');
      const taken = this.q('SELECT data FROM users').some(r => { const o = JSON.parse(r.data); return o.id !== u.id && (o.verified || isOwner(o) || isTrusted(o)) && ((o.robloxId && o.robloxId === u.robloxId) || ((isOwner(o) || isTrusted(o)) && o.roblox && o.roblox.toLowerCase() === String(u.roblox).toLowerCase())); });
      if (taken) throw new Err('That Roblox account is already verified on another Lumi Crate account.', 409);
      u.verified = true; u.vcode = ''; this.saveUser(u); return {};
    },
    async job({ uid, body: b }) {
      const u = this.needV(uid); this.limit('jb:' + uid, 20, 36e5);
      const skills = (b.skills || []).filter(s => SKILLS.includes(s)), pay = (b.pay || []).filter(s => PAY.includes(s));
      if (!skills.length) throw new Err('Pick at least one skill.'); if (!pay.length) throw new Err('Pick at least one payment method.');
      const title = str(b.title, 90), desc = str(b.desc, 2000); if (!title || !desc) throw new Err('Title and description are required.');
      for (const t of [title, desc]) { const w = checkText(t); if (w) throw new Err(w); }
      const j = { id: rid(), by: u.id, title, desc, skills, amt: Math.max(1, Math.min(b.kind === 'Revenue share' ? 100 : 1e7, +b.amt || 0)), cur: b.cur === 'USD' ? 'USD' : 'Robux', kind: ['Fixed', 'Hourly', 'Revenue share'].includes(b.kind) ? b.kind : 'Fixed', pay, t: Date.now(), open: true };
      this.putDoc('jobs', j, u.id); return { id: j.id };
    },
    async closejob({ uid, body: b }) { const u = this.need(uid), j = this.docs('jobs', 'AND id=? AND a=?', str(b.id, 20), u.id)[0]; if (j) { j.open = !j.open; this.saveDoc('jobs', j); } },
    async deljob({ uid, body: b }) { this.need(uid); this.sql.exec('DELETE FROM docs WHERE kind=? AND id=? AND a=?', 'jobs', str(b.id, 20), uid); },
    async asset({ uid, body: b }) {
      const u = this.needV(uid); this.limit('as:' + uid, 20, 36e5);
      const url = safeUrl(str(b.url, 300)); if (!url) throw new Err('Link must be https and on a trusted site (Roblox, GitHub, Gumroad, itch.io, Ko-fi, Patreon, Google Drive and similar).');
      const title = str(b.title, 80), desc = str(b.desc, 600); if (!title || !desc) throw new Err('Title and description are required.');
      for (const t of [title, desc]) { const w = checkText(t); if (w) throw new Err(w); }
      const a = { id: rid(), by: u.id, title, desc, cat: SKILLS.includes(b.cat) ? b.cat : SKILLS[0], amt: Math.max(0, Math.min(1e7, +b.amt || 0)), cur: b.cur === 'USD' ? 'USD' : 'Robux', url, t: Date.now() };
      this.putDoc('assets', a, u.id); return { id: a.id };
    },
    async toggleasset({ uid, body: b }) { const u = this.need(uid), a = this.docs('assets', 'AND id=? AND a=?', str(b.id, 20), u.id)[0]; if (a) { a.off = !a.off; this.saveDoc('assets', a); } },
    async prefs({ uid, body: b }) {
      const u = this.need(uid), o = b || {};
      u.set = { msg: ['all', 'job', 'none'].includes(o.msg) ? o.msg : 'all', nolinks: !!o.nolinks, hideh: !!o.hideh, status: ['open', 'busy', 'away'].includes(o.status) ? o.status : 'open' };
      this.saveUser(u); return {};
    },
    async unblock({ uid, body: b }) { this.need(uid); this.sql.exec('DELETE FROM docs WHERE kind=? AND a=? AND b=?', 'blocks', uid, str(b.id, 20)); },
    async readall({ uid }) { this.need(uid); for (const m of this.docs('msgs', 'AND b=?', uid)) if (!m.read) { m.read = true; this.saveDoc('msgs', m); } },
    async delasset({ uid, body: b }) { this.need(uid); this.sql.exec('DELETE FROM docs WHERE kind=? AND id=? AND a=?', 'assets', str(b.id, 20), uid); },
    async review({ uid, body: b }) {
      const u = this.needV(uid), to = str(b.to, 20); this.limit('rv:' + uid, 15, 36e5);
      if (to === u.id || !this.getUser(to)) throw new Err('You cannot review that user.');
      if (this.q('SELECT 1 FROM docs WHERE kind=? AND a=? AND b=?', 'reviews', u.id, to).length) throw new Err('You already reviewed this person.');
      const text = str(b.text, 600); if (!text) throw new Err('Write a short review.');
      const w = checkText(text); if (w) throw new Err(w);
      this.putDoc('reviews', { id: rid(), by: u.id, to, stars: Math.max(1, Math.min(5, Math.round(+b.stars) || 5)), text, t: Date.now() }, u.id, to);
    },
    async msg({ uid, body: b }) {
      const u = this.needV(uid), to = str(b.to, 20), text = str(b.text, 1000); this.limit('mg:' + uid, 25, 6e4);
      const t = this.getUser(to); if (!t || t.sample || to === u.id || !text) throw new Err('You cannot message this user.');
      if (this.q('SELECT 1 FROM docs WHERE kind=? AND ((a=? AND b=?) OR (a=? AND b=?))', 'blocks', u.id, to, to, u.id).length) throw new Err('You cannot message this user.');
      const w = checkText(text, { chat: true }); if (w) throw new Err('Message blocked: ' + w);
      const st = t.set || {}, ctx = str(b.ctx, 20);
      const had = this.q('SELECT 1 FROM docs WHERE kind=? AND ((a=? AND b=?) OR (a=? AND b=?))', 'msgs', u.id, to, to, u.id).length;
      if (!had) {
        if (st.msg === 'none') throw new Err('This user is not accepting messages.');
        if (st.msg === 'job' && !(ctx && (this.docs('jobs', 'AND id=? AND a=?', ctx, to)[0] || this.docs('assets', 'AND id=? AND a=?', ctx, to)[0]))) throw new Err('This user only accepts new messages that start from one of their jobs or listings. Open one of their listings and press Message there.');
        if (st.nolinks && /https?:|www\.|\.(com|gg|net|org)\b/i.test(text)) throw new Err('This user does not accept first messages that contain links.');
      }
      const last = this.docs('msgs', 'AND a=? ORDER BY t DESC LIMIT 1', u.id)[0];
      if (last && last.text === text && Date.now() - last.t < 6e4) throw new Err('Duplicate message blocked.');
      this.putDoc('msgs', { id: rid(), from: u.id, to, text, t: Date.now(), read: false }, u.id, to);
    },
    async read({ uid, body: b }) {
      this.need(uid);
      for (const m of this.docs('msgs', 'AND a=? AND b=?', str(b.from, 20), uid)) if (!m.read) { m.read = true; this.saveDoc('msgs', m); }
    },
    async block({ uid, body: b }) { const id = str(b.id, 20); this.need(uid); if (id !== uid && this.getUser(id) && !this.q('SELECT 1 FROM docs WHERE kind=? AND a=? AND b=?', 'blocks', uid, id).length) this.putDoc('blocks', { id: rid(), by: uid, who: id, t: Date.now() }, uid, id); },
    async report({ uid, body: b }) { this.need(uid); this.limit('rp:' + uid, 20, 36e5); this.putDoc('reports', { id: rid(), by: uid, type: str(b.type, 10), target: str(b.id, 20), why: str(b.why, 300), t: Date.now() }, uid, str(b.id, 20)); },
    async delacct({ uid, body: b }) {
      this.need(uid); this.limit('da:' + uid, 5, 36e5);
      const r = this.q('SELECT salt,hash FROM users WHERE id=?', uid)[0];
      if (!r || !same(await pbkdf2(String(b.pw || '').slice(0, 200), r.salt), r.hash)) throw new Err('Wrong password.', 401);
      this.sql.exec('DELETE FROM docs WHERE a=? OR b=?', uid, uid); this.sql.exec('DELETE FROM sessions WHERE uid=?', uid); this.sql.exec('DELETE FROM users WHERE id=?', uid);
      return { cookie: `${COOKIE}=; Path=/; HttpOnly; ${this.sec}SameSite=Strict; Max-Age=0` };
    }
  };
}

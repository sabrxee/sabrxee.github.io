'use strict';
/* Lumi Crate - static preview build. All data is stored in this browser (localStorage). */
const LS = 'lumicrate_v1', SS = 'lumicrate_session';
const SKILLS = ['Scripting (Luau)', '3D Modeling', 'Building', 'UI/UX Design', 'Animation', 'VFX', 'Music and SFX', 'Game Design', 'Terrain', 'Clothing and UGC', 'Thumbnails and GFX', 'Rigging', 'QA Testing', 'Community Management', 'Marketing'];
const PAY = ['Robux', 'PayPal', 'Cash App', 'Venmo', 'Other'];
const USD_PER_ROBUX = 0.0035;
const LINK_OK = ['roblox.com', 'github.com', 'gumroad.com', 'itch.io', 'ko-fi.com', 'patreon.com', 'payhip.com', 'discord.com', 'discord.gg', 'drive.google.com', 'dropbox.com', 'youtube.com', 'youtu.be', 'imgur.com', 'sketchfab.com', 'paypal.me', 'cash.app', 'x.com', 'twitter.com', 'artstation.com', 'behance.net', 'devforum.roblox.com'];
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
const IC = {
  home: 'M3 11l9-8 9 8M5 10v10h14V10', jobs: 'M3 7h18v13H3zM8 7V4h8v3', box: 'M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8', users: 'M16 20v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2M9 10a4 4 0 100-8 4 4 0 000 8M22 20v-2a4 4 0 00-3-3.9M16 2.1a4 4 0 010 7.8',
  chat: 'M21 12a8 8 0 01-11.5 7.2L3 21l1.8-6A8 8 0 1121 12z', user: 'M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2M12 11a4 4 0 100-8 4 4 0 000 8', plus: 'M12 5v14M5 12h14', warn: 'M12 3L2 21h20zM12 10v5M12 18h.01', star: 'M12 2l3 7 7 .6-5.3 4.7 1.6 7.2L12 17.8 5.7 21.5l1.6-7.2L2 9.6 9 9z',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', search: 'M11 19a8 8 0 100-16 8 8 0 000 16zM21 21l-4.3-4.3', code: 'M16 18l6-6-6-6M8 6l-6 6 6 6', coin: 'M12 22a10 10 0 100-20 10 10 0 000 20zM12 6v12M9 9h5a2 2 0 010 4h-4a2 2 0 000 4h5', flag: 'M4 22V4M4 4h14l-2 4 2 4H4'
};
const ic = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${IC[n]}"/></svg>`;

/* ---------- storage ---------- */
let db = load();
function load() { try { const d = JSON.parse(localStorage.getItem(LS)); if (d && d.users) return d; } catch (e) { } return seed(); }
function save() { try { localStorage.setItem(LS, JSON.stringify(db)); } catch (e) { toast('Storage is full or blocked in this browser.'); } }
function seed() {
  const now = Date.now(), mk = (id, name, bio, skills) => ({ id, username: id, display: name, bio, skills, pay: ['Robux', 'PayPal'], handles: {}, roblox: '', links: [], accent: 270, sample: true, created: now });
  const d = { users: [mk('sample_nova', 'Nova (sample)', 'Sample profile showing what a Lumi Crate developer page looks like.', ['Scripting (Luau)', 'Game Design']), mk('sample_pixel', 'Pixel (sample)', 'Sample profile. Create an account to post your own.', ['3D Modeling', 'Thumbnails and GFX'])], jobs: [], assets: [], reviews: [], msgs: [], blocks: [], reports: [] };
  d.jobs.push({ id: 'j1', by: 'sample_nova', title: 'Sample: Luau scripter for obby checkpoint system', desc: 'Sample listing. Looking for a scripter to build saving checkpoints, stage timers and a leaderboard for a obby game.', skills: ['Scripting (Luau)'], amt: 15000, cur: 'Robux', kind: 'Fixed', pay: ['Robux'], t: now - 36e5, open: true, sample: true });
  d.jobs.push({ id: 'j2', by: 'sample_pixel', title: 'Sample: Game icon and thumbnail set', desc: 'Sample listing. Need 3 thumbnails and one icon for a simulator game. Style: bright and stylized.', skills: ['Thumbnails and GFX'], amt: 40, cur: 'USD', kind: 'Fixed', pay: ['PayPal', 'Cash App'], t: now - 72e5, open: true, sample: true });
  d.assets.push({ id: 'a1', by: 'sample_pixel', title: 'Sample: Low poly tree pack', desc: 'Sample listing. 12 low poly trees, optimized for mobile.', cat: '3D Modeling', amt: 500, cur: 'Robux', url: 'https://create.roblox.com/store', t: now - 9e6, sample: true });
  return d;
}
const sess = () => localStorage.getItem(SS);
const me = () => db.users.find(u => u.id === sess() && !u.sample) || null;
const user = id => db.users.find(u => u.id === id);

/* ---------- helpers ---------- */
const ago = t => { const s = (Date.now() - t) / 1000; if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + 'm ago'; if (s < 86400) return Math.floor(s / 3600) + 'h ago'; return Math.floor(s / 86400) + 'd ago'; };
const money = (a, c) => c === 'Robux' ? 'R$ ' + Number(a).toLocaleString() : '$' + Number(a).toLocaleString();
const usd = (a, c) => c === 'Robux' ? a * USD_PER_ROBUX : a;
const hue = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 3200); }
function safeUrl(u, strict = true) {
  try { const x = new URL(String(u).trim()); if (x.protocol !== 'https:' || x.username || x.password) return null; const h = x.hostname.toLowerCase(); if (strict && !LINK_OK.some(d => h === d || h.endsWith('.' + d))) return null; return x.href; } catch (e) { return null; }
}
const av = (u, cls = '') => `<span class="av ${cls}" style="background:linear-gradient(135deg,hsl(${u.accent ?? hue(u.id)} 70% 55%),hsl(${((u.accent ?? hue(u.id)) + 60) % 360} 70% 40%))">${esc((u.display || u.username || '?').trim().charAt(0).toUpperCase())}</span>`;
const who = u => u ? `<a class="who" href="#/u/${esc(u.id)}">${av(u)}${esc(u.display)}</a>` : '<span class="mu">Deleted user</span>';
function ratingOf(id) { const r = db.reviews.filter(x => x.to === id); return { n: r.length, avg: r.length ? r.reduce((a, b) => a + b.stars, 0) / r.length : 0 }; }
function rating(id) {
  const { n, avg } = ratingOf(id);
  if (!n) return `<span class="rating un">0 Unrated <span class="tip" tabindex="0" aria-label="About unrated users">${ic('warn')}<span class="tb">This user has no reviews yet. 0 means unrated, not bad. Be careful: agree on scope in writing, use milestone payments and never pay large amounts up front.</span></span></span>`;
  return `<span class="rating">${ic('star')} ${avg.toFixed(1)} <span class="mu">(${n})</span></span>`;
}
const stars = n => '<span class="rating">' + '<svg class="i" viewBox="0 0 24 24" style="fill:currentColor"><path d="' + IC.star + '"/></svg>'.repeat(n) + '</span>';
function thumb(seed, label) {
  const h = hue(seed), id = 't' + h;
  return `<svg class="thumb" viewBox="0 0 160 100" role="img" aria-label="${esc(label)}"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h} 75% 55%)"/><stop offset="1" stop-color="hsl(${(h + 70) % 360} 75% 35%)"/></linearGradient></defs><rect width="160" height="100" fill="url(#${id})"/><path d="M80 22l30 17v32L80 88 50 71V39z" fill="#fff" opacity=".25"/><path d="M80 22l30 17-30 17-30-17z" fill="#fff" opacity=".5"/><circle cx="80" cy="54" r="7" fill="#fff"/></svg>`;
}
const chips = (a, cls = '') => (a || []).map(x => `<span class="chip ${cls}">${esc(x)}</span>`).join(' ');
async function hash(pw, saltHex) {
  const salt = saltHex ? Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16))) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, key, 256));
  const hx = a => [...a].map(b => b.toString(16).padStart(2, '0')).join('');
  return { salt: hx(salt), hash: hx(bits) };
}

/* ---------- chat / content filter ---------- */
const r13 = s => s.replace(/[a-z]/g, c => String.fromCharCode((c.charCodeAt(0) - 97 + 13) % 26 + 97));
const SEVERE = ['avttre', 'avttn', 'snttbg', 'genaal', 'ergneq'].map(r13);
const SLUR_TOK = ['xvxr', 'fcvp', 'puvax', 'snt'].map(r13);
const PROF_SUB = ['fuck', 'bitch'];
const PROF_TOK = ['shit', 'cunt', 'dick', 'pussy', 'whore', 'slut', 'bastard', 'cock', 'asshole', 'porn', 'sex', 'nude', 'nudes', 'horny', 'kys'];
const collapse = s => s.replace(/(.)\1+/g, '$1');
const leet = s => s.toLowerCase().replace(/[@4]/g, 'a').replace(/3/g, 'e').replace(/[1!|]/g, 'i').replace(/0/g, 'o').replace(/[5$]/g, 's').replace(/7/g, 't');
const SCAM = [/free\s*robux/i, /robux\s*(generator|hack|giveaway)/i, /roblosecurity/i, /\bcookie\b.*(send|give|paste)/i, /(send|give|tell|share).{0,25}(password|passcode|2fa|login code|verification code)/i, /(send|give).{0,20}(robux|money).{0,20}first/i, /gift\s*card/i, /\bbitcoin\b|\bcrypto\b|\bwallet address\b/i, /(guaranteed|100%)\s*(profit|returns?)/i];
const UNSAFE = [/how old are you/i, /\bsend\s*(me\s*)?(a\s*)?(pic|pics|photo|photos|selfie)/i, /\bsnap(chat)?\b/i, /\b(home|street)\s*address\b/i, /kill\s*(your\s*self|yourself)/i, /\bi('| a)?ll\s*(find|kill|hurt)\s*you/i, /don'?t\s*tell\s*(your\s*)?(parents|mom|dad)/i];
function checkText(raw, opt = {}) {
  const text = String(raw || '');
  const n = leet(text), toks = n.split(/[^a-z]+/).filter(Boolean), flat = n.replace(/[^a-z]/g, '');
  if (SEVERE.some(w => flat.includes(w)) || PROF_SUB.some(w => flat.includes(w))) return 'Hateful or profane language is not allowed.';
  if (toks.some(t => { const c = collapse(t); return PROF_TOK.some(w => collapse(w) === c) || SLUR_TOK.some(w => collapse(w) === c); })) return 'Profane or inappropriate language is not allowed.';
  if (SCAM.some(r => r.test(text))) return 'That looks like a scam pattern (free Robux, account details, gift cards or crypto). Blocked for safety.';
  if (UNSAFE.some(r => r.test(text))) return 'That message includes content we block to protect users, including minors.';
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(text)) return 'Do not share email addresses. Use Lumi Crate messages.';
  if (/(?:\+?\d[\s().-]?){9,}/.test(text)) return 'Do not share phone numbers, card numbers or other long number strings.';
  const urls = text.match(/(?:https?:\/\/|www\.)[^\s]+/gi) || [];
  for (const u of urls) if (!safeUrl(u.startsWith('www.') ? 'https://' + u : u)) return 'Only links to trusted sites (Roblox, GitHub, Discord, YouTube, PayPal.me, Cash App and similar) are allowed. Link blocked.';
  if (/\b[a-z0-9-]+\.(ly|gg\/|tk|ml|ga|cf|xyz|top|click|link)\b/i.test(text) && !/discord\.gg/i.test(text)) return 'Shortened or suspicious links are blocked.';
  if (opt.chat) {
    if (text.length > 1000) return 'Message too long.';
    if (text.length > 15 && text.replace(/[^A-Z]/g, '').length / text.replace(/[^A-Za-z]/g, '').length > .8) return 'Please do not shout (all caps).';
    if (/(.)\1{9,}/.test(text)) return 'Message looks like spam.';
  }
  return null;
}
/* returns true if text ok, otherwise shows error */
function guard(el, ...texts) { for (const t of texts) { const r = checkText(t); if (r) { showErr(el, r); return false; } } return true; }
function showErr(form, msg) { let e = form.querySelector('.err'); if (!e) { e = document.createElement('div'); e.className = 'err'; e.setAttribute('role', 'alert'); form.prepend(e); } e.textContent = msg; e.scrollIntoView({ block: 'center', behavior: 'smooth' }); }

/* ---------- layout ---------- */
const NAV = [['#/', 'Home', 'home'], ['#/jobs', 'Jobs', 'jobs'], ['#/market', 'Assets', 'box'], ['#/devs', 'Developers', 'users']];
function chrome() {
  const m = me(), cur = location.hash || '#/';
  $('#top').innerHTML = `<div class="wrap"><a class="brand" href="#/"><img src="assets/logo.svg" alt="">Lumi Crate</a><nav class="nav" aria-label="Main">${NAV.map(n => `<a href="${n[0]}" class="${cur === n[0] || (n[0] !== '#/' && cur.startsWith(n[0])) ? 'on' : ''}">${n[1]}</a>`).join('')}</nav><div class="row right">${m ? `<a class="btn alt sm" href="#/inbox">${ic('chat')} Messages${unread() ? ' (' + unread() + ')' : ''}</a><a class="btn alt sm hide-m" href="#/u/${m.id}">${esc(m.display)}</a>` : `<a class="btn alt sm" href="#/login">Log in</a><a class="btn sm" href="#/signup">Sign up</a>`}</div></div>`;
  const tabs = [['#/', 'Home', 'home'], ['#/jobs', 'Jobs', 'jobs'], ['#/market', 'Assets', 'box'], ['#/inbox', 'Chat', 'chat'], m ? ['#/u/' + m.id, 'Me', 'user'] : ['#/login', 'Log in', 'user']];
  $('#tabbar').innerHTML = tabs.map(t => `<a href="${t[0]}" class="${cur === t[0] ? 'on' : ''}">${ic(t[2])}${t[1]}</a>`).join('');
  $('#foot').innerHTML = `<div class="wrap"><div><b>Lumi Crate</b><br>Not affiliated with, endorsed or sponsored by Roblox Corporation. Roblox is a trademark of Roblox Corporation.</div><div class="row"><a href="#/terms">Terms</a><a href="#/privacy">Privacy</a><a href="#/safety">Safety</a></div></div>`;
  if (!localStorage.getItem('lc_notice')) $('#notice').innerHTML = `<div class="wrap"><div class="nb"><span>Preview build: accounts, posts and messages are saved only in this browser for now. Shared accounts across devices come with the live backend.</span><button data-act="hidenotice" aria-label="Dismiss">&times;</button></div></div>`; else $('#notice').innerHTML = '';
}
const unread = () => { const m = me(); return m ? db.msgs.filter(x => x.to === m.id && !x.read && !blocked(m.id, x.from)).length : 0; };
const blocked = (a, b) => db.blocks.some(x => (x.by === a && x.who === b) || (x.by === b && x.who === a));
const needLogin = () => `<div class="wrap"><section><div class="card empty"><h2>Log in required</h2><p>You need an account to do this.</p><a class="btn" href="#/login">Log in</a> <a class="btn alt" href="#/signup">Sign up</a></div></section></div>`;

/* ---------- pages ---------- */
function home() {
  const s = [db.jobs.filter(j => j.open).length, db.assets.length, db.users.filter(u => !u.sample).length];
  return `<div class="wrap"><div class="hero"><div><span class="chip">Built for Roblox developers</span><h1 style="margin-top:14px">Find the work. <span>Hire the talent.</span> Ship the game.</h1><p class="lead">We got tired of how hard it is for Roblox developers to find commissions and post jobs. So we are building one place that does it all: post jobs, get hired, sell assets and build a reputation people can trust.</p><div class="row"><a class="btn" href="#/jobs">Browse jobs</a><a class="btn alt" href="#/post-job">${ic('plus')} Post a job</a><a class="btn alt" href="#/market">Asset market</a></div></div><img src="assets/hero.svg" alt="Glowing Lumi Crate cube"></div>
<section class="grid g3">
${[['jobs', 'Post and find jobs', 'Set a price, pick the payment methods you accept, and sort listings by price, skill or payment type.'], ['star', 'Ratings you can trust', 'Every developer has a public rating. New accounts show 0 Unrated so you always know who has a track record.'], ['box', 'Sell your assets', 'List models, scripts, UI kits and more with a link to where buyers can get them.'], ['chat', 'Direct messages', 'Talk to anyone directly. Built in chat filters block scams, private info leaks and abuse.'], ['coin', 'Robux, PayPal, Cash App', 'Say how you want to be paid. Payments happen directly between users.'], ['shield', 'Safety first', 'Report and block tools, link filtering and clear rules for a safer community.']].map((f, i) => `<div class="card feat" data-n="0${i+1}"><div class="ic">${ic(f[0])}</div><h3>${f[1]}</h3><p class="mu">${f[2]}</p></div>`).join('')}
</section>
<section class="card row" style="justify-content:space-around"><div class="stat"><b>${s[0]}</b><span class="mu">open jobs</span></div><div class="stat"><b>${s[1]}</b><span class="mu">assets</span></div><div class="stat"><b>${s[2]}</b><span class="mu">members here</span></div><div class="stat"><b>15</b><span class="mu">skill categories</span></div></section><div class="tape"></div></div>`;
}
const F = { jobs: { q: '', skill: '', pay: '', min: '', max: '', sort: 'new' }, market: { q: '', skill: '', min: '', max: '', sort: 'new' }, devs: { q: '', skill: '', sort: 'rating' } };
const opt = (arr, v, all) => `<option value="">${all}</option>` + arr.map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('');
function jobsPage() {
  const f = F.jobs;
  return `<div class="wrap"><section><div class="row"><h1 style="font-size:2rem;margin:0">Jobs</h1><a class="btn right" href="#/post-job">${ic('plus')} Post a job</a></div><p class="mu">Robux is estimated at $0.0035 each for price filtering and sorting.</p>
<div class="card filters"><label class="wide">Search<input data-f="jobs.q" value="${esc(f.q)}" placeholder="Search jobs"></label><label>Skill<select data-f="jobs.skill">${opt(SKILLS, f.skill, 'Any skill')}</select></label><label>Payment<select data-f="jobs.pay">${opt(PAY, f.pay, 'Any payment')}</select></label><label>Min (USD)<input data-f="jobs.min" type="number" min="0" value="${esc(f.min)}"></label><label>Max (USD)<input data-f="jobs.max" type="number" min="0" value="${esc(f.max)}"></label><label>Sort<select data-f="jobs.sort">${[['new', 'Newest'], ['hi', 'Price: high to low'], ['lo', 'Price: low to high']].map(o => `<option value="${o[0]}" ${f.sort === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></label></div><div id="list">${jobList()}</div></section></div>`;
}
function jobList() {
  const f = F.jobs, q = f.q.toLowerCase();
  let a = db.jobs.filter(j => j.open && (!q || (j.title + j.desc).toLowerCase().includes(q)) && (!f.skill || j.skills.includes(f.skill)) && (!f.pay || j.pay.includes(f.pay)) && (f.min === '' || usd(j.amt, j.cur) >= +f.min) && (f.max === '' || usd(j.amt, j.cur) <= +f.max));
  a.sort((x, y) => f.sort === 'hi' ? usd(y.amt, y.cur) - usd(x.amt, x.cur) : f.sort === 'lo' ? usd(x.amt, x.cur) - usd(y.amt, y.cur) : y.t - x.t);
  if (!a.length) return '<div class="card empty">No jobs match. Try clearing filters or post one yourself.</div>';
  return a.map(j => { const u = user(j.by); return `<a class="card item" href="#/job/${j.id}" style="display:flex;color:inherit"><div class="body"><h3>${esc(j.title)} ${j.sample ? '<span class="chip sample">Sample</span>' : ''}</h3><div class="row sm mu" style="margin-bottom:8px">${u ? esc(u.display) : 'Deleted'} ${u ? rating(u.id) : ''} <span>${ago(j.t)}</span> <span>${esc(j.kind)}</span></div><div class="row">${chips(j.skills)} ${chips(j.pay, 'pay')}</div></div><div class="price">${money(j.amt, j.cur)}</div></a>`; }).join('');
}
function jobPage(id) {
  const j = db.jobs.find(x => x.id === id); if (!j) return nf();
  const u = user(j.by), m = me(), own = m && m.id === j.by;
  return `<div class="wrap"><section><a href="#/jobs">&larr; All jobs</a><div class="card" style="margin-top:12px"><div class="row"><h1 style="font-size:1.8rem;margin:0">${esc(j.title)}</h1><span class="price right">${money(j.amt, j.cur)}</span></div><div class="row" style="margin:10px 0">${who(u)} ${u ? rating(u.id) : ''} <span class="mu sm">${ago(j.t)} - ${esc(j.kind)} - ${j.open ? 'Open' : 'Closed'}</span></div><p style="white-space:pre-wrap">${esc(j.desc)}</p><p class="sm mu">Skills needed</p><div class="row">${chips(j.skills)}</div><p class="sm mu" style="margin-top:14px">Accepted payment</p><div class="row">${chips(j.pay, 'pay')}</div>
<div class="safe" style="border-radius:10px;margin-top:18px">Payments happen directly between you and the other person. Lumi Crate does not hold funds, verify work, or guarantee anyone. Agree on scope in writing and use milestones.</div>
<div class="row" style="margin-top:16px">${own ? `<button class="btn alt" data-act="closejob" data-id="${j.id}">${j.open ? 'Close job' : 'Reopen job'}</button><button class="btn bad" data-act="deljob" data-id="${j.id}">Delete</button>` : u && !u.sample ? `<a class="btn" href="#/inbox/${u.id}">${ic('chat')} Message ${esc(u.display)}</a>` : '<span class="mu sm">Sample listing - messaging disabled.</span>'}<button class="btn alt sm" data-act="report" data-type="job" data-id="${j.id}">${ic('flag')} Report</button></div></div></section></div>`;
}
function marketPage() {
  const f = F.market;
  return `<div class="wrap"><section><div class="row"><h1 style="font-size:2rem;margin:0">Asset market</h1><a class="btn right" href="#/sell">${ic('plus')} Sell an asset</a></div><p class="mu">Assets link out to where they are hosted (Roblox store, GitHub, Gumroad and other trusted sites). Check every asset before use.</p>
<div class="card filters"><label class="wide">Search<input data-f="market.q" value="${esc(f.q)}" placeholder="Search assets"></label><label>Category<select data-f="market.skill">${opt(SKILLS, f.skill, 'Any category')}</select></label><label>Min (USD)<input data-f="market.min" type="number" min="0" value="${esc(f.min)}"></label><label>Max (USD)<input data-f="market.max" type="number" min="0" value="${esc(f.max)}"></label><label>Sort<select data-f="market.sort">${[['new', 'Newest'], ['hi', 'Price: high to low'], ['lo', 'Price: low to high']].map(o => `<option value="${o[0]}" ${f.sort === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></label></div><div id="list">${assetList()}</div></section></div>`;
}
function assetList() {
  const f = F.market, q = f.q.toLowerCase();
  const a = db.assets.filter(x => (!q || (x.title + x.desc).toLowerCase().includes(q)) && (!f.skill || x.cat === f.skill) && (f.min === '' || usd(x.amt, x.cur) >= +f.min) && (f.max === '' || usd(x.amt, x.cur) <= +f.max));
  a.sort((x, y) => f.sort === 'hi' ? usd(y.amt, y.cur) - usd(x.amt, x.cur) : f.sort === 'lo' ? usd(x.amt, x.cur) - usd(y.amt, y.cur) : y.t - x.t);
  if (!a.length) return '<div class="card empty">No assets yet.</div>';
  return '<div class="grid g3">' + a.map(x => { const u = user(x.by), l = safeUrl(x.url); const own = me() && me().id === x.by; return `<div class="card">${thumb(x.id + x.title, x.title)}<h3>${esc(x.title)} ${x.sample ? '<span class="chip sample">Sample</span>' : ''}</h3><p class="mu sm">${esc(x.desc)}</p><div class="row" style="margin-bottom:10px">${chips([x.cat])}<span class="price right">${x.amt ? money(x.amt, x.cur) : 'Free'}</span></div><div class="row sm">${who(u)} ${u ? rating(u.id) : ''}</div><div class="row" style="margin-top:12px">${l ? `<a class="btn sm" href="${esc(l)}" target="_blank" rel="noopener noreferrer nofollow ugc">Get asset</a>` : ''}${own ? `<button class="btn bad sm" data-act="delasset" data-id="${x.id}">Delete</button>` : `<button class="btn alt sm" data-act="report" data-type="asset" data-id="${x.id}">${ic('flag')}</button>`}</div></div>`; }).join('') + '</div>';
}
function devsPage() {
  const f = F.devs;
  return `<div class="wrap"><section><h1 style="font-size:2rem">Developers</h1><div class="card filters" style="grid-template-columns:2fr 1fr 1fr"><label>Search<input data-f="devs.q" value="${esc(f.q)}" placeholder="Name or username"></label><label>Skill<select data-f="devs.skill">${opt(SKILLS, f.skill, 'Any skill')}</select></label><label>Sort<select data-f="devs.sort">${[['rating', 'Top rated'], ['new', 'Newest']].map(o => `<option value="${o[0]}" ${f.sort === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></label></div><div id="list">${devList()}</div></section></div>`;
}
function devList() {
  const f = F.devs, q = f.q.toLowerCase();
  const a = db.users.filter(u => (!q || (u.display + u.username).toLowerCase().includes(q)) && (!f.skill || u.skills.includes(f.skill)));
  a.sort((x, y) => f.sort === 'new' ? y.created - x.created : ratingOf(y.id).avg - ratingOf(x.id).avg);
  if (!a.length) return '<div class="card empty">No developers found.</div>';
  return '<div class="grid g3">' + a.map(u => `<a class="card" href="#/u/${u.id}" style="color:inherit"><div class="row">${av(u)}<div><b>${esc(u.display)}</b>${u.sample ? ' <span class="chip sample">Sample</span>' : ''}<br>${rating(u.id)}</div></div><p class="mu sm" style="margin:10px 0">${esc((u.bio || '').slice(0, 110))}</p><div class="row">${chips(u.skills.slice(0, 3))}</div></a>`).join('') + '</div>';
}
function profile(id, tab = 'reviews') {
  const u = user(id); if (!u) return nf();
  const m = me(), own = m && m.id === u.id, rv = db.reviews.filter(r => r.to === u.id).sort((a, b) => b.t - a.t);
  const jobs = db.jobs.filter(j => j.by === u.id && j.open), assets = db.assets.filter(a => a.by === u.id);
  const rb = u.roblox ? `<a href="https://www.roblox.com/search/users?keyword=${encodeURIComponent(u.roblox)}" target="_blank" rel="noopener noreferrer nofollow">Roblox: ${esc(u.roblox)}</a> <span class="chip sample">Not yet verified</span>` : '<span class="mu">No Roblox account linked</span>';
  const links = (u.links || []).map(l => { const s = safeUrl(l.value, false); return `<div>${esc(l.label)}: ${s ? `<a href="${esc(s)}" target="_blank" rel="noopener noreferrer nofollow ugc">${esc(s.replace('https://', ''))}</a>` : esc(l.value)}</div>`; }).join('');
  const handles = m ? u.pay.map(p => u.handles?.[p] ? `<div>${esc(p)}: ${esc(u.handles[p])}</div>` : '').join('') : '';
  let body = '';
  if (tab === 'reviews') {
    body = (m && !own && !u.sample ? `<form class="card" data-form="review" data-to="${u.id}" style="margin-bottom:14px"><h3>Leave a review</h3><label class="f">Rating<select name="stars">${[5, 4, 3, 2, 1].map(n => `<option value="${n}">${n} star${n > 1 ? 's' : ''}</option>`).join('')}</select></label><label class="f">Your experience<textarea name="text" maxlength="600" required></textarea></label><label class="cb"><input type="checkbox" name="real" required>I actually worked or traded with this person and this review is honest.</label><button class="btn">Post review</button></form>` : '') +
      (rv.length ? rv.map(r => { const a = user(r.by); return `<div class="card" style="margin-bottom:10px"><div class="row">${who(a)} ${stars(r.stars)}<span class="mu sm right">${ago(r.t)}</span></div><p style="margin:8px 0 0;white-space:pre-wrap">${esc(r.text)}</p></div>`; }).join('') : '<div class="card empty">No reviews yet.</div>');
  } else if (tab === 'jobs') body = jobs.length ? jobs.map(j => `<a class="card item" href="#/job/${j.id}" style="display:flex;color:inherit"><div class="body"><h3>${esc(j.title)}</h3>${chips(j.pay, 'pay')}</div><div class="price">${money(j.amt, j.cur)}</div></a>`).join('') : '<div class="card empty">No open jobs.</div>';
  else body = assets.length ? '<div class="grid g3">' + assets.map(x => `<div class="card">${thumb(x.id + x.title, x.title)}<h3>${esc(x.title)}</h3><span class="price">${x.amt ? money(x.amt, x.cur) : 'Free'}</span></div>`).join('') + '</div>' : '<div class="card empty">No assets listed.</div>';
  return `<div class="wrap"><section><div class="card" style="padding:0"><div class="banner p-${esc((u.pat || 'Crate').toLowerCase())}" style="${bannerCss(u)}"></div><div class="prof" style="padding-bottom:18px"><div class="row" style="align-items:flex-end">${av(u, 'lg')}<div style="flex:1;min-width:200px"><h1 style="font-size:1.7rem;margin:8px 0 2px">${esc(u.display)} ${u.sample ? '<span class="chip sample">Sample</span>' : ''}</h1><span class="mu">@${esc(u.username)}</span> ${rating(u.id)}</div><div class="row">${own ? `<a class="btn alt" href="#/settings">Edit profile</a>` : (!u.sample ? `<a class="btn" href="#/inbox/${u.id}">${ic('chat')} Message</a><button class="btn alt sm" data-act="block" data-id="${u.id}">Block</button>` : '') + `<button class="btn alt sm" data-act="report" data-type="user" data-id="${u.id}">${ic('flag')} Report</button>`}</div></div>
<p style="margin-top:14px;white-space:pre-wrap">${esc(u.bio || 'No bio yet.')}</p><div class="row">${chips(u.skills)}</div><div class="grid g2" style="margin-top:16px"><div><p class="sm mu">Roblox</p>${rb}</div><div><p class="sm mu">Preferred payment</p><div class="row">${chips(u.pay, 'pay')}</div>${handles}</div></div>${links ? `<p class="sm mu" style="margin-top:14px">Connections</p>${links}` : ''}</div></div>
<div class="tabs">${[['reviews', 'Reviews (' + rv.length + ')'], ['jobs', 'Jobs'], ['assets', 'Assets']].map(t => `<a href="#/u/${u.id}/${t[0]}" class="${tab === t[0] ? 'on' : ''}">${t[1]}</a>`).join('')}</div>${body}</section></div>`;
}
const skillPick = (sel = []) => `<div class="pick" role="group" aria-label="Skills">${SKILLS.map(s => `<label><input type="checkbox" name="skills" value="${esc(s)}" ${sel.includes(s) ? 'checked' : ''}><span>${esc(s)}</span></label>`).join('')}</div>`;
const payPick = (sel = [], name = 'pay') => `<div class="pick">${PAY.map(s => `<label><input type="checkbox" name="${name}" value="${s}" ${sel.includes(s) ? 'checked' : ''}><span>${s}</span></label>`).join('')}</div>`;
const HUES = [['Amber', 38], ['Ember', 14], ['Rose', 340], ['Violet', 270], ['Ocean', 205], ['Teal', 170], ['Lime', 95]];
const PATS = ['Crate', 'Dots', 'Stripes', 'Glow'];
const huePick = (v = 38) => `<div class="swatches" role="radiogroup" aria-label="Profile color">${HUES.map(h => `<label title="${h[0]}"><input type="radio" name="accent" value="${h[1]}" ${Math.abs(v - h[1]) < 20 ? 'checked' : ''}><span style="background:linear-gradient(135deg,hsl(${h[1]} 85% 58%),hsl(${(h[1] + 50) % 360} 80% 38%))"></span></label>`).join('')}</div>`;
const patPick = (v = 'Crate') => `<div class="pick" role="radiogroup" aria-label="Banner style">${PATS.map(p => `<label><input type="radio" name="pat" value="${p}" ${p === v ? 'checked' : ''}><span>${p}</span></label>`).join('')}</div>`;
const payHandles = (u = {}) => `<div class="grid g2">${PAY.map(p => `<label class="f">${p} handle<input name="h_${p}" value="${esc(u.handles?.[p] || '')}" maxlength="40" placeholder="${p === 'Robux' ? 'Roblox username' : 'handle or tag (optional)'}"></label>`).join('')}</div>`;
const step = (n, t, d) => `<div class="step"><span class="n">${n}</span><div><h3>${t}</h3><p class="mu sm">${d}</p></div></div>`;
const bannerCss = u => { const a = u.accent ?? 38, b = (a + 50) % 360, c1 = `hsl(${a} 85% 52%)`, c2 = `hsl(${b} 80% 28%)`, p = u.pat || 'Crate'; return `--b1:${c1};--b2:${c2}`; };
function signup() {
  return `<div class="wrap" style="max-width:780px"><section><span class="eyebrow">Step into the crate</span><h1 style="font-size:2.2rem;margin-top:8px">Create your account</h1><p class="mu">Sign in with Roblox is coming soon. For now, enter your Roblox username. Everything below is your public profile, and you can change it any time.</p>
<form data-form="signup" autocomplete="on" class="stack">
<div class="card">${step(1, 'Account', 'How you log in.')}<div class="grid g2"><label class="f">Username (letters, numbers, underscore)<input name="username" required minlength="3" maxlength="20" pattern="[A-Za-z0-9_]+" autocomplete="username"></label><label class="f">Password (8+ characters)<input name="pw" type="password" required minlength="8" autocomplete="new-password"></label></div><label class="f">Roblox username<input name="roblox" required maxlength="20" pattern="[A-Za-z0-9_]{3,20}" placeholder="Your Roblox username"></label></div>
<div class="card">${step(2, 'Your skills', 'Pick everything you do. At least one.')}${skillPick()}</div>
<div class="card">${step(3, 'How you get paid', 'Choose your preferred payment methods. Handles are optional and only logged-in users can see them.')}${payPick(['Robux'])}<div style="height:12px"></div>${payHandles()}</div>
<div class="card">${step(4, 'Make it yours', 'Customize your profile page.')}<label class="f">Display name<input name="display" maxlength="30" placeholder="Shown on your profile"></label><label class="f">Bio<textarea name="bio" maxlength="500" placeholder="What do you make? What are you looking for?"></textarea></label><label class="f">Profile color</label>${huePick()}<label class="f" style="margin-top:16px">Banner style</label>${patPick()}<label class="f" style="margin-top:16px">Connections (one per line, format: Label | link or handle)<textarea name="links" placeholder="GitHub | https://github.com/you&#10;Discord | yourname"></textarea></label></div>
<div class="card">${step(5, 'The fine print', 'Required before you can join.')}<label class="cb"><input type="checkbox" name="age" required>I am at least 13 years old. If I am under 18 I have my parent or guardian's permission to use this site.</label><label class="cb"><input type="checkbox" name="tos" required>I have read and agree to the <a href="#/terms" target="_blank">Terms</a>, <a href="#/privacy" target="_blank">Privacy Policy</a> and <a href="#/safety" target="_blank">Safety Rules</a>.</label><label class="cb"><input type="checkbox" name="risk" required>I understand Lumi Crate is only a place to meet. It does not employ anyone, hold payments, verify work or users, or guarantee any deal. I deal with other users at my own risk and Lumi Crate is not responsible for anything that happens between users, including messages, payments, scams, disputes or harm.</label><label class="cb"><input type="checkbox" name="share" required>I will not share passwords, private info or anything that breaks Roblox rules, and I understand reported content may be removed and accounts banned.</label></div>
<button class="btn" style="width:100%;justify-content:center">Create account</button><p class="sm mu" style="text-align:center">Have an account? <a href="#/login">Log in</a></p></form></section></div>`;
}
function login() {
  return `<div class="wrap" style="max-width:460px"><section><h1 style="font-size:2rem">Log in</h1><form class="card" data-form="login"><label class="f">Username<input name="username" required autocomplete="username"></label><label class="f">Password<input name="pw" type="password" required autocomplete="current-password"></label><button class="btn" style="width:100%;justify-content:center">Log in</button><button type="button" class="btn alt" style="width:100%;justify-content:center;margin-top:10px" disabled>Sign in with Roblox - coming soon</button><p class="sm mu" style="margin-top:12px">No account? <a href="#/signup">Sign up</a></p></form></section></div>`;
}
function settings() {
  const u = me(); if (!u) return needLogin();
  return `<div class="wrap" style="max-width:760px"><section><h1 style="font-size:2rem">Edit profile</h1><form class="card" data-form="settings"><label class="f">Display name<input name="display" value="${esc(u.display)}" maxlength="30" required></label><label class="f">Bio<textarea name="bio" maxlength="500">${esc(u.bio)}</textarea></label><label class="f">Roblox username<input name="roblox" value="${esc(u.roblox)}" maxlength="20" pattern="[A-Za-z0-9_]{0,20}"></label><label class="f">Profile color</label>${huePick(u.accent)}<label class="f" style="margin-top:16px">Banner style</label>${patPick(u.pat)}
<label class="f">Skills</label>${skillPick(u.skills)}<label class="f" style="margin-top:16px">Preferred payment methods</label>${payPick(u.pay)}<label class="f" style="margin-top:16px">Payment handles (shown only to logged-in users; leave blank to hide)</label>${payHandles(u)}
<label class="f">Connections (one per line, format: Label | link or handle)<textarea name="links" placeholder="GitHub | https://github.com/you&#10;Discord | yourname">${esc((u.links || []).map(l => l.label + ' | ' + l.value).join('\n'))}</textarea></label><button class="btn">Save profile</button></form>
<div class="card" style="margin-top:16px"><h3>Your data</h3><p class="mu sm">Download everything stored about you, or delete your account and content permanently.</p><div class="row"><button class="btn alt" data-act="export">Download my data</button><button class="btn alt" data-act="logout">Log out</button><button class="btn bad" data-act="delacct">Delete account</button></div></div></section></div>`;
}
function postJob() {
  if (!me()) return needLogin();
  return `<div class="wrap" style="max-width:760px"><section><h1 style="font-size:2rem">Post a job</h1><form class="card" data-form="job"><label class="f">Title<input name="title" required maxlength="90"></label><label class="f">Description<textarea name="desc" required maxlength="2000" placeholder="What do you need, deadline, references..."></textarea></label><label class="f">Skills needed</label>${skillPick()}<div class="grid g2" style="margin-top:16px"><label class="f">Price<input name="amt" type="number" min="1" max="10000000" required></label><label class="f">Currency<select name="cur"><option>Robux</option><option>USD</option></select></label></div><label class="f">Pay type<select name="kind"><option>Fixed</option><option>Hourly</option><option>Revenue share</option></select></label><label class="f">Accepted payment methods</label>${payPick(['Robux'])}<label class="cb" style="margin-top:14px"><input type="checkbox" name="ok" required>This job follows the Roblox Terms of Use and Lumi Crate Safety Rules. I will not ask for anyone's password or account.</label><button class="btn">Publish job</button></form></section></div>`;
}
function sell() {
  if (!me()) return needLogin();
  return `<div class="wrap" style="max-width:760px"><section><h1 style="font-size:2rem">Sell an asset</h1><form class="card" data-form="asset"><label class="f">Title<input name="title" required maxlength="80"></label><label class="f">Description<textarea name="desc" required maxlength="600"></textarea></label><label class="f">Category<select name="cat">${SKILLS.map(s => `<option>${esc(s)}</option>`).join('')}</select></label><div class="grid g2"><label class="f">Price (0 for free)<input name="amt" type="number" min="0" max="10000000" value="0" required></label><label class="f">Currency<select name="cur"><option>Robux</option><option>USD</option></select></label></div><label class="f">Link to the asset (https, trusted sites only: Roblox, GitHub, Gumroad, itch.io, etc.)<input name="url" type="url" required placeholder="https://create.roblox.com/store/asset/..."></label><label class="cb"><input type="checkbox" name="own" required>I own or have the rights to sell this asset and it follows Roblox rules. I am responsible for it.</label><button class="btn">List asset</button></form></section></div>`;
}
let activeConv = null;
function inbox(withId) {
  const m = me(); if (!m) return needLogin();
  const peers = [...new Set(db.msgs.filter(x => x.from === m.id || x.to === m.id).map(x => x.from === m.id ? x.to : x.from))].filter(p => user(p) && !blocked(m.id, p));
  if (withId && !peers.includes(withId) && user(withId) && !blocked(m.id, withId) && withId !== m.id) peers.unshift(withId);
  peers.sort((a, b) => lastT(b, m.id) - lastT(a, m.id));
  activeConv = withId && peers.includes(withId) ? withId : null;
  const list = peers.map(p => { const u = user(p), un = db.msgs.filter(x => x.from === p && x.to === m.id && !x.read).length; return `<a class="conv ${p === activeConv ? 'on' : ''}" href="#/inbox/${p}">${av(u)}<span>${esc(u.display)}</span>${un ? `<span class="u">${un}</span>` : ''}</a>`; }).join('') || '<div class="empty sm">No conversations yet. Open a profile or job and press Message.</div>';
  let thr = '<div class="empty" style="margin:auto">Select a conversation</div>';
  if (activeConv) {
    const u = user(activeConv);
    db.msgs.forEach(x => { if (x.from === activeConv && x.to === m.id) x.read = true; }); save();
    const ms = db.msgs.filter(x => (x.from === m.id && x.to === activeConv) || (x.from === activeConv && x.to === m.id)).sort((a, b) => a.t - b.t);
    thr = `<div class="row" style="padding:12px 14px;border-bottom:1px solid var(--line)"><a href="#/inbox" class="btn alt sm hide-d">&larr;</a>${who(u)}${rating(u.id)}<button class="btn alt sm right" data-act="block" data-id="${u.id}">Block</button><button class="btn alt sm" data-act="report" data-type="user" data-id="${u.id}">${ic('flag')}</button></div><div class="safe">Never share passwords or pay anyone outside agreed milestones. Messages are filtered for scams and private info.</div><div class="thread" id="thread">${ms.length ? ms.map(x => `<div class="m ${x.from === m.id ? 'me' : ''}">${esc(x.text)}<small>${ago(x.t)}</small></div>`).join('') : '<div class="empty" style="margin:auto">Say hello. Be clear about the job and price.</div>'}</div><form class="compose" data-form="msg" data-to="${activeConv}"><input name="text" maxlength="1000" autocomplete="off" placeholder="Write a message" required aria-label="Message"><button class="btn">Send</button></form>`;
  }
  return `<div class="wrap"><section><div class="chat"><div class="card listpane ${activeConv ? 'hid' : ''}"><div style="padding:14px;border-bottom:1px solid var(--line)"><b>Messages</b></div><div class="convs">${list}</div></div><div class="card thr ${activeConv ? '' : 'hid'}">${thr}</div></div></section></div>`;
}
const lastT = (p, me_) => Math.max(0, ...db.msgs.filter(x => (x.from === p && x.to === me_) || (x.from === me_ && x.to === p)).map(x => x.t));
const legal = (t, body) => `<div class="wrap" style="max-width:780px"><section class="prose"><h1 style="font-size:2rem">${t}</h1><p class="sm mu">Last updated: December 2026. Template text provided for convenience; the site owner should have it reviewed by a qualified lawyer for their jurisdiction.</p>${body}</section></div>`;
const terms = () => legal('Terms of Use', `<h2>1. What Lumi Crate is</h2><p>Lumi Crate is an online venue where Roblox developers can list jobs, offer services, list assets and message each other. We are not a party to any agreement between users. We do not employ, represent, vet or endorse any user.</p><h2>2. No responsibility for user dealings</h2><p>All jobs, payments, assets, messages and agreements are between users. We do not hold money, provide escrow, verify work, or guarantee quality, delivery, identity, age or ratings. To the fullest extent permitted by law, Lumi Crate and its owners are not liable for any loss, damage, scam, dispute, harassment, harm or illegal activity arising from use of the site or from dealing with other users, including anything said in direct messages. You use the site at your own risk.</p><h2>3. Your conduct</h2><p>No harassment, hate, sexual content, grooming or contact with minors that is inappropriate, scams, requests for passwords or account access, account selling, exploits, stolen or infringing assets, or anything that violates the Roblox Terms of Use or the law. We may remove content and ban accounts at any time.</p><h2>4. Age</h2><p>You must be at least 13. If you are under 18 you need a parent or guardian's permission. Adults must not seek private contact with minors outside the site.</p><h2>5. Payments</h2><p>Payments (Robux, PayPal, Cash App, Venmo or others) happen directly between users and are subject to those services' own rules. Robux transfers may be restricted by Roblox. Use milestones and never pay for work you cannot review.</p><h2>6. Reviews</h2><p>Reviews must be honest and from real interactions. Fake, paid or retaliatory reviews may be removed.</p><h2>7. Roblox</h2><p>Lumi Crate is independent and is not affiliated with, endorsed by or sponsored by Roblox Corporation. Roblox is a trademark of Roblox Corporation.</p><h2>8. Changes and contact</h2><p>We may change these terms. Continued use means acceptance. Report problems with the Report buttons on the site.</p>`);
const privacy = () => legal('Privacy Policy', `<h2>What we store</h2><p>Username, display name, hashed password, Roblox username you enter, bio, skills, payment preferences and handles you choose to add, connections you add, jobs, assets, reviews and messages.</p><h2>Where it is stored</h2><p>In this preview build, everything is stored in your own browser (local storage) and is not sent to any server. Passwords are salted and hashed (PBKDF2) and never stored in plain text. When the shared backend launches this policy will be updated before any data is collected on a server.</p><h2>What is public</h2><p>Your display name, username, bio, skills, ratings, reviews, jobs, assets and connections are public. Payment handles are visible only to logged-in users. Messages are visible only to the participants (and may be reviewed if reported).</p><h2>Do not share</h2><p>Do not share your Roblox password, .ROBLOSECURITY cookie, email, phone number, address, school or other private info. Messages are filtered to help block this.</p><h2>Your controls</h2><p>Edit your profile, download your data and delete your account anytime in Settings. Deleting removes your profile, jobs, assets, reviews and messages.</p><h2>Children</h2><p>The site is for ages 13 and up. We do not knowingly collect data from children under 13.</p><h2>Cookies and tracking</h2><p>No advertising or tracking cookies. Only local storage for your session and data.</p>`);
const safety = () => legal('Safety Rules', `<ul><li>Never share your password, 2FA codes or .ROBLOSECURITY cookie. Nobody legitimate needs them.</li><li>Use milestones: pay part when part is delivered. Be wary of anyone who demands full payment first.</li><li>Keep chats on Lumi Crate. Be careful when moving to other apps.</li><li>Check the rating. 0 Unrated means no track record yet, not necessarily a bad actor.</li><li>Do not click unknown links. Links are limited to trusted sites for a reason.</li><li>Adults must keep all contact with minors appropriate and public-facing. Grooming, requests for photos or personal info result in an immediate ban and may be reported to authorities.</li><li>Use Report and Block whenever something feels wrong.</li></ul>`);
const nf = () => `<div class="wrap"><section class="card empty"><h2>Page not found</h2><a class="btn" href="#/">Go home</a></section></div>`;

/* ---------- router ---------- */
const routes = [[/^$/, home], [/^jobs$/, jobsPage], [/^job\/(\w+)$/, jobPage], [/^market$/, marketPage], [/^devs$/, devsPage], [/^u\/(\w+)(?:\/(\w+))?$/, profile], [/^signup$/, signup], [/^login$/, login], [/^settings$/, settings], [/^post-job$/, postJob], [/^sell$/, sell], [/^inbox(?:\/(\w+))?$/, inbox], [/^terms$/, terms], [/^privacy$/, privacy], [/^safety$/, safety]];
function render(keepScroll) {
  const p = location.hash.replace(/^#\/?/, '');
  let out = null;
  for (const [re, fn] of routes) { const m = p.match(re); if (m) { out = fn(...m.slice(1)); break; } }
  $('#app').innerHTML = out ?? nf();
  chrome();
  if (!keepScroll) window.scrollTo(0, 0);
  const t = $('#thread'); if (t) t.scrollTop = t.scrollHeight;
}
window.addEventListener('hashchange', () => render());
window.addEventListener('storage', e => { if (e.key === LS) { db = load(); if (location.hash.startsWith('#/inbox')) render(true); } });

/* ---------- events ---------- */
document.addEventListener('input', e => {
  const k = e.target.dataset && e.target.dataset.f; if (!k) return;
  const [a, b] = k.split('.'); F[a][b] = e.target.value;
  $('#list').innerHTML = a === 'jobs' ? jobList() : a === 'market' ? assetList() : devList();
});
let lastSend = 0, lastText = '';
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const a = b.dataset.act, id = b.dataset.id, m = me();
  if (a === 'hidenotice') { localStorage.setItem('lc_notice', '1'); chrome(); }
  else if (a === 'logout') { localStorage.removeItem(SS); location.hash = '#/'; render(); }
  else if (a === 'closejob') { const j = db.jobs.find(x => x.id === id); if (j && m && j.by === m.id) { j.open = !j.open; save(); render(true); } }
  else if (a === 'deljob') { if (m && confirm('Delete this job?')) { db.jobs = db.jobs.filter(x => !(x.id === id && x.by === m.id)); save(); location.hash = '#/jobs'; } }
  else if (a === 'delasset') { if (m && confirm('Delete this asset?')) { db.assets = db.assets.filter(x => !(x.id === id && x.by === m.id)); save(); render(true); } }
  else if (a === 'block') { if (!m) return toast('Log in first.'); if (confirm('Block this user? You will no longer see each other\'s messages.')) { db.blocks.push({ by: m.id, who: id }); save(); toast('User blocked.'); location.hash = '#/inbox'; render(); } }
  else if (a === 'report') { if (!m) return toast('Log in to report.'); const why = prompt('What is wrong? (short description)'); if (why) { db.reports.push({ id: uid(), by: m.id, type: b.dataset.type, target: id, why: why.slice(0, 300), t: Date.now() }); save(); toast('Report sent. Thank you.'); } }
  else if (a === 'export') { if (!m) return; const mine = { profile: { ...m, hash: undefined, salt: undefined }, jobs: db.jobs.filter(x => x.by === m.id), assets: db.assets.filter(x => x.by === m.id), reviewsWritten: db.reviews.filter(x => x.by === m.id), reviewsReceived: db.reviews.filter(x => x.to === m.id), messages: db.msgs.filter(x => x.from === m.id || x.to === m.id) }; const l = document.createElement('a'); l.href = URL.createObjectURL(new Blob([JSON.stringify(mine, null, 2)], { type: 'application/json' })); l.download = 'lumicrate-my-data.json'; l.click(); }
  else if (a === 'delacct') { if (m && confirm('Permanently delete your account and everything you posted?')) { const i = m.id; db.users = db.users.filter(x => x.id !== i); db.jobs = db.jobs.filter(x => x.by !== i); db.assets = db.assets.filter(x => x.by !== i); db.reviews = db.reviews.filter(x => x.by !== i && x.to !== i); db.msgs = db.msgs.filter(x => x.from !== i && x.to !== i); save(); localStorage.removeItem(SS); location.hash = '#/'; render(); toast('Account deleted.'); } }
});
const arr = (fd, k) => fd.getAll(k).map(String);
document.addEventListener('submit', async e => {
  const f = e.target, kind = f.dataset.form; if (!kind) return; e.preventDefault();
  const fd = new FormData(f), m = me(), g = k => String(fd.get(k) || '').trim();
  f.querySelector('.err')?.remove();
  try {
    if (kind === 'signup') {
      const un = g('username'), skills = arr(fd, 'skills').filter(s => SKILLS.includes(s));
      if (!/^[A-Za-z0-9_]{3,20}$/.test(un)) return showErr(f, 'Username must be 3-20 letters, numbers or underscores.');
      if (!skills.length) return showErr(f, 'Pick at least one skill.');
      if (db.users.some(u => u.username.toLowerCase() === un.toLowerCase())) return showErr(f, 'That username is taken.');
      if (!guard(f, un, g('roblox'))) return;
      if (!crypto.subtle) return showErr(f, 'This browser cannot create secure accounts. Use a modern browser over HTTPS.');
      const h = await hash(g('pw'));
      const links = g('links').split('\n').map(l => l.split('|').map(x => x.trim())).filter(l => l[0] && l[1]).slice(0, 10).map(l => ({ label: l[0].slice(0, 20), value: l.slice(1).join('|').slice(0, 120) }));
      for (const l of links) if (/^https?:/i.test(l.value) && !safeUrl(l.value, false)) return showErr(f, 'Connection links must start with https://');
      const handles = {}; PAY.forEach(p => { const v = g('h_' + p); if (v) handles[p] = v; });
      if (!guard(f, g('display'), g('bio'), g('links'), ...Object.values(handles))) return;
      const u = { id: uid(), username: un, display: g('display') || un, bio: g('bio'), skills, pay: arr(fd, 'pay').filter(p => PAY.includes(p)), handles, roblox: g('roblox'), links, accent: +g('accent') || 38, pat: PATS.includes(g('pat')) ? g('pat') : 'Crate', created: Date.now(), salt: h.salt, hash: h.hash, consent: { tos: true, risk: true, age13: true, t: Date.now() } };
      db.users.push(u); save(); localStorage.setItem(SS, u.id); location.hash = '#/u/' + u.id; toast('Welcome to Lumi Crate.');
    } else if (kind === 'login') {
      const u = db.users.find(x => x.username.toLowerCase() === g('username').toLowerCase() && x.hash);
      const fail = () => showErr(f, 'Wrong username or password.');
      if (!u) { await hash('x'); return fail(); }
      const h = await hash(String(fd.get('pw')), u.salt); if (h.hash !== u.hash) return fail();
      localStorage.setItem(SS, u.id); location.hash = '#/'; render();
    } else if (kind === 'settings') {
      if (!m) return; const skills = arr(fd, 'skills').filter(s => SKILLS.includes(s)); if (!skills.length) return showErr(f, 'Pick at least one skill.');
      const links = g('links').split('\n').map(l => l.split('|').map(x => x.trim())).filter(l => l[0] && l[1]).slice(0, 10).map(l => ({ label: l[0].slice(0, 20), value: l.slice(1).join('|').slice(0, 120) }));
      for (const l of links) if (/^https?:/i.test(l.value) && !safeUrl(l.value, false)) return showErr(f, 'Connection links must start with https://');
      const handles = {}; PAY.forEach(p => { const v = g('h_' + p); if (v) handles[p] = v; });
      if (!guard(f, g('display'), g('bio'), g('links'), ...Object.values(handles))) return;
      Object.assign(m, { display: g('display'), bio: g('bio'), roblox: g('roblox'), accent: +g('accent') || 38, pat: PATS.includes(g('pat')) ? g('pat') : 'Crate', skills, pay: arr(fd, 'pay').filter(p => PAY.includes(p)), handles, links });
      save(); location.hash = '#/u/' + m.id; toast('Profile saved.');
    } else if (kind === 'job') {
      if (!m) return; const skills = arr(fd, 'skills').filter(s => SKILLS.includes(s)), pay = arr(fd, 'pay').filter(p => PAY.includes(p));
      if (!skills.length) return showErr(f, 'Pick at least one skill.'); if (!pay.length) return showErr(f, 'Pick at least one payment method.');
      if (!guard(f, g('title'), g('desc'))) return;
      const cur = g('cur') === 'USD' ? 'USD' : 'Robux', amt = Math.max(1, Math.min(1e7, +g('amt') || 0));
      const j = { id: uid(), by: m.id, title: g('title'), desc: g('desc'), skills, amt, cur, kind: ['Fixed', 'Hourly', 'Revenue share'].includes(g('kind')) ? g('kind') : 'Fixed', pay, t: Date.now(), open: true };
      db.jobs.push(j); save(); location.hash = '#/job/' + j.id; toast('Job published.');
    } else if (kind === 'asset') {
      if (!m) return; const url = safeUrl(g('url')); if (!url) return showErr(f, 'Link must be https and on a trusted site (Roblox, GitHub, Gumroad, itch.io, Ko-fi, Patreon, Google Drive and similar).');
      if (!guard(f, g('title'), g('desc'))) return;
      db.assets.push({ id: uid(), by: m.id, title: g('title'), desc: g('desc'), cat: SKILLS.includes(g('cat')) ? g('cat') : SKILLS[0], amt: Math.max(0, Math.min(1e7, +g('amt') || 0)), cur: g('cur') === 'USD' ? 'USD' : 'Robux', url, t: Date.now() }); save(); location.hash = '#/market'; toast('Asset listed.');
    } else if (kind === 'review') {
      if (!m) return; const to = f.dataset.to; if (to === m.id) return;
      if (db.reviews.some(r => r.by === m.id && r.to === to)) return showErr(f, 'You already reviewed this person.');
      if (!guard(f, g('text'))) return;
      db.reviews.push({ id: uid(), by: m.id, to, stars: Math.max(1, Math.min(5, +g('stars') || 5)), text: g('text'), t: Date.now() }); save(); render(true); toast('Review posted.');
    } else if (kind === 'msg') {
      if (!m) return; const to = f.dataset.to, text = g('text'), now = Date.now();
      if (blocked(m.id, to)) return toast('You cannot message this user.');
      if (now - lastSend < 1500) return toast('Slow down a little.');
      if (text === lastText) return toast('Duplicate message blocked.');
      const why = checkText(text, { chat: true });
      if (why) { toast('Message blocked: ' + why); return; }
      lastSend = now; lastText = text;
      db.msgs.push({ id: uid(), from: m.id, to, text, t: now, read: false }); save(); render(true);
      const i = $('.compose input'); i && i.focus();
    }
  } catch (err) { showErr(f, 'Something went wrong. Please try again.'); }
});
render();

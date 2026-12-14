'use strict';
/* Lumi Crate client. All data lives on the server; this file only renders it. */
import { SKILLS, PAY, PATS, LINK_OK, safeUrl, checkText } from './filter.js';
const USD_PER_ROBUX = 0.0035;
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const IC = {
  home: 'M3 11l9-8 9 8M5 10v10h14V10', jobs: 'M3 7h18v13H3zM8 7V4h8v3', box: 'M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8', users: 'M16 20v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2M9 10a4 4 0 100-8 4 4 0 000 8M22 20v-2a4 4 0 00-3-3.9M16 2.1a4 4 0 010 7.8',
  chat: 'M21 12a8 8 0 01-11.5 7.2L3 21l1.8-6A8 8 0 1121 12z', user: 'M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2M12 11a4 4 0 100-8 4 4 0 000 8', plus: 'M12 5v14M5 12h14', warn: 'M12 3L2 21h20zM12 10v5M12 18h.01', star: 'M12 2l3 7 7 .6-5.3 4.7 1.6 7.2L12 17.8 5.7 21.5l1.6-7.2L2 9.6 9 9z',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', search: 'M11 19a8 8 0 100-16 8 8 0 000 16zM21 21l-4.3-4.3', code: 'M16 18l6-6-6-6M8 6l-6 6 6 6', coin: 'M12 22a10 10 0 100-20 10 10 0 000 20zM12 6v12M9 9h5a2 2 0 010 4h-4a2 2 0 000 4h5', flag: 'M4 22V4M4 4h14l-2 4 2 4H4'
};
const ic = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${IC[n]}"/></svg>`;

/* ---------- server state ---------- */
let db = { meId: null, users: [], jobs: [], assets: [], reviews: [], msgs: [], blocks: [] };
async function api(action, body = {}) {
  let r;
  try { r = await fetch('/api/' + action, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) }); }
  catch (e) { const x = new Error('Cannot reach the server. Check your connection.'); x.error = x.message; throw x; }
  let j = {}; try { j = await r.json(); } catch (e) { }
  if (!r.ok || j.error) { const x = new Error(j.error || 'Something went wrong.'); x.error = x.message; throw x; }
  return j;
}
async function sync() { try { const r = await fetch('/api/state', { credentials: 'same-origin' }); if (r.ok) db = await r.json(); } catch (e) { } }
const me = () => db.users.find(u => u.id === db.meId) || null;
const user = id => db.users.find(u => u.id === id);

/* ---------- helpers ---------- */
const ago = t => { const s = (Date.now() - t) / 1000; if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + 'm ago'; if (s < 86400) return Math.floor(s / 3600) + 'h ago'; return Math.floor(s / 86400) + 'd ago'; };
const money = (a, c, k) => k === 'Revenue share' ? Number(a) + '% rev share' : c === 'Robux' ? 'R$ ' + Number(a).toLocaleString() : '$' + Number(a).toLocaleString();
const usd = (a, c) => c === 'Robux' ? a * USD_PER_ROBUX : a;
const hue = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 3200); }
const hex2hsl = h => { const r = parseInt(h.slice(1, 3), 16) / 255, g = parseInt(h.slice(3, 5), 16) / 255, b = parseInt(h.slice(5, 7), 16) / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn; let hh = 0; if (d) { hh = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; hh *= 60; if (hh < 0) hh += 360; } const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0; return [Math.round(hh), Math.round(s * 100), Math.round(l * 100)]; };
const hsl2hex = (h, s, l) => { s /= 100; l /= 100; const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l), f = n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)); return '#' + [f(0), f(8), f(4)].map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join(''); };
const pair = u => { const a = u.accent; if (typeof a === 'string' && /^#[0-9a-f]{6}$/i.test(a)) { const [h, s, l] = hex2hsl(a); return [`hsl(${h} ${Math.max(s, 40)}% ${Math.min(Math.max(l, 42), 62)}%)`, `hsl(${(h + 45) % 360} ${Math.max(s, 40)}% ${Math.min(Math.max(l, 42), 62) - 22}%)`]; } const h = typeof a === 'number' ? a : hue(u.id); return [`hsl(${h} 70% 55%)`, `hsl(${(h + 50) % 360} 70% 36%)`]; };
const av = (u, cls = '') => { const [c1, c2] = pair(u); const bg = u.avbg === 'none' ? 'transparent' : /^#[0-9a-f]{6}$/i.test(u.avbg || '') ? u.avbg : `linear-gradient(135deg,${c1},${c2})`; return `<span class="av ${cls}${u.avbg === 'none' ? ' tr' : ''}" style="background:${bg}">${u.avatar && /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\//.test(u.avatar) ? `<img src="${esc(u.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : esc((u.display || u.username || '?').trim().charAt(0).toUpperCase())}</span>`; };
const founder = u => !!u && !u.sample && db.users.filter(x => !x.sample).sort((p, q) => p.created - q.created).slice(0, 100).some(x => x.id === u.id);
const fbadge = u => founder(u) ? ' <span class="chip ok" title="One of the first 100 members. This is automatic and does not mean the person is verified or safe.">Founding Member</span>' : '';
const VCHECK = '<svg class="vchk" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1l3 2.2 3.7-.2 1.2 3.5 3 2.1-1.1 3.5 1.1 3.5-3 2.1-1.2 3.5-3.7-.2L12 23l-3-2.2-3.7.2-1.2-3.5-3-2.1 1.1-3.5L1.1 8.600l3-2.1 1.2-3.5 3.7.2z" fill="#3b9eff"/><path d="M7.500 12.2l3 3 6-6.500" stroke="#fff" stroke-width="2.400" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const vbadge = u => u && u.badge ? ` <span class="vb" title="This developer is verified. We confirm they are legit and not a scammer, so no reviews are needed to trust them.">${VCHECK}<span>Verified</span></span>${u.owner ? ' <span class="chip dev">Developer</span>' : ''}` : '';
const who = u => u ? `<a class="who" href="#/u/${esc(u.id)}">${av(u)}${esc(u.display)}</a>${vbadge(u)}${fbadge(u)}` : '<span class="mu">Deleted user</span>';
function ratingOf(id) { const r = db.reviews.filter(x => x.to === id); return { n: r.length, avg: r.length ? r.reduce((a, b) => a + b.stars, 0) / r.length : 0 }; }
function rating(id) {
  const { n, avg } = ratingOf(id);
  const vu = user(id);
  if (vu && vu.badge) return '';
  if (!n) return `<span class="rating un">0 Unrated <span class="tip" tabindex="0" aria-label="About unrated users">${ic('warn')}<span class="tb">This user has no reviews yet. 0 means unrated, not bad. Be careful: agree on scope in writing, use milestone payments and never pay large amounts up front.</span></span></span>`;
  return `<span class="rating">${ic('star')} ${avg.toFixed(1)} <span class="mu">(${n})</span></span>`;
}
const stars = n => '<span class="rating">' + ('<svg class="i" viewBox="0 0 24 24" style="fill:currentColor"><path d="' + IC.star + '"/></svg>').repeat(n) + '</span>';
function thumb(seed, label) {
  const h = hue(seed), id = 't' + h;
  return `<svg class="thumb" viewBox="0 0 160 100" role="img" aria-label="${esc(label)}"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h} 75% 55%)"/><stop offset="1" stop-color="hsl(${(h + 70) % 360} 75% 35%)"/></linearGradient></defs><rect width="160" height="100" fill="url(#${id})"/><path d="M80 22l30 17v32L80 88 50 71V39z" fill="#fff" opacity=".25"/><path d="M80 22l30 17-30 17-30-17z" fill="#fff" opacity=".5"/><circle cx="80" cy="54" r="7" fill="#fff"/></svg>`;
}
const chips = (a, cls = '') => (a || []).map(x => `<span class="chip ${cls}">${esc(x)}</span>`).join(' ');
function guard(el, ...texts) { for (const t of texts) { const r = checkText(t); if (r) { showErr(el, r); return false; } } return true; }
function showErr(form, msg) { let e = form.querySelector('.err'); if (!e) { e = document.createElement('div'); e.className = 'err'; e.setAttribute('role', 'alert'); form.prepend(e); } e.textContent = msg; e.scrollIntoView({ block: 'center', behavior: 'smooth' }); }

/* ---------- layout ---------- */
const NAV = [['#/', 'Home', 'home'], ['#/jobs', 'Jobs', 'jobs'], ['#/market', 'Assets', 'box'], ['#/devs', 'Developers', 'users']];
function chrome() {
  const m = me(), cur = location.hash || '#/';
  $('#top').innerHTML = `<div class="wrap"><a class="brand" href="#/"><img src="assets/logo.svg" alt="">Lumi Crate</a><nav class="nav" aria-label="Main">${NAV.map(n => `<a href="${n[0]}" class="${cur === n[0] || (n[0] !== '#/' && cur.startsWith(n[0])) ? 'on' : ''}">${n[1]}</a>`).join('')}</nav><div class="row right">${m ? `<a class="btn alt sm" href="#/inbox">${ic('chat')} Messages${unread() ? ' (' + unread() + ')' : ''}</a><a class="btn alt sm hide-m" href="#/mine">Dashboard</a><a class="btn alt sm hide-m" href="#/prefs">Settings</a><a class="btn alt sm hide-m" href="#/u/${m.id}">${esc(m.display)}</a>` : `<a class="btn alt sm" href="#/login">Log in</a><a class="btn sm" href="#/signup">Sign up</a>`}</div></div>`;
  const tabs = [['#/', 'Home', 'home'], ['#/jobs', 'Jobs', 'jobs'], ['#/market', 'Assets', 'box'], ['#/inbox', 'Chat', 'chat'], m ? ['#/u/' + m.id, 'Me', 'user'] : ['#/login', 'Log in', 'user']];
  $('#tabbar').innerHTML = tabs.map(t => `<a href="${t[0]}" class="${cur === t[0] ? 'on' : ''}">${ic(t[2])}${t[1]}</a>`).join('');
  $('#foot').innerHTML = `<div class="wrap"><div><b>Lumi Crate</b><br>Not affiliated with, endorsed or sponsored by Roblox Corporation. Roblox is a trademark of Roblox Corporation.</div><div class="row"><a href="#/terms">Terms</a><a href="#/privacy">Privacy</a><a href="#/safety">Safety</a></div></div>`;
}
const unread = () => { const m = me(); return m ? db.msgs.filter(x => x.to === m.id && !x.read && !blocked(m.id, x.from)).length : 0; };
const blocked = (a, b) => db.blocks.some(x => (x.by === a && x.who === b) || (x.by === b && x.who === a));
const needLogin = () => `<div class="wrap"><section><div class="card empty"><h2>Log in required</h2><p>You need an account to do this.</p><a class="btn" href="#/login">Log in</a> <a class="btn alt" href="#/signup">Sign up</a></div></section></div>`;

/* ---------- pages ---------- */
function home() {
  const s = [db.jobs.filter(j => j.open).length, db.assets.length, db.users.filter(u => !u.sample).length];
  const feats = [['jobs', 'jobs', 'Post and find jobs', 'Set a price, pick the payment methods you accept, and sort listings by price, skill or payment type.'], ['star', 'star', 'Ratings you can trust', 'Every developer has a public rating. New accounts show 0 Unrated so you always know who has a track record.'], ['box', 'box', 'Sell your assets', 'List models, scripts, UI kits and more with a link to where buyers can get them.'], ['chat', 'chat', 'Direct messages', 'Talk to anyone directly. Built in chat filters block scams, private info leaks and abuse.'], ['coin', 'coin', 'Robux, PayPal, Cash App', 'Say how you want to be paid. Payments happen directly between users.'], ['shield', 'shield', 'Safety first', 'Report and block tools, link filtering and clear rules for a safer community.']];
  const why = [['Founding member badge', 'The first 100 people to join get a permanent Founding Member badge on their profile. It cannot be bought later. It is given automatically and does not mean a member is verified or safe; only the blue Verified check does that.'], ['Be seen first', 'With few members, your profile and listings sit at the top instead of buried under thousands of others.'], ['Your reputation starts now', 'Ratings you earn today follow you as the site grows. Early members become the trusted names everyone else finds first.'], ['Shape the site', 'Small community means we actually read every message. Tell us what you want and it can ship that week.']];
  const steps = [['1', 'Make your profile', 'Pick your skills, link your Roblox account and choose how you like to be paid.'], ['2', 'Post or apply', 'Post a job with a price, or message someone whose work you like.'], ['3', 'Get rated', 'After the work, leave a review. Good ratings make you easy to hire.']];
  const faq = [['Is Lumi Crate free?', 'Yes. Joining, posting jobs and listing assets are free.'], ['How are payments handled?', 'Directly between the two people, using the method they agreed on. We never hold your money, so always agree on terms in writing first.'], ['Is it affiliated with Roblox?', 'No. Lumi Crate is an independent community site and is not made by or endorsed by Roblox Corporation.'], ['The site is small. Why join now?', 'Because early members get the Founding badge, top placement and first pick of work, and every new person you bring makes the site more useful for you.']];
  return `<div class="wrap"><div class="hero"><div><span class="chip">Built for Roblox developers</span><h1 style="margin-top:14px">Find the work. <span>Hire the talent.</span></h1><p class="lead">One home for Roblox commissions: post jobs, get hired, sell assets and build a reputation people can trust. We are new and small on purpose, which means you can get in before the crowd does.</p><div class="row"><a class="btn" href="#/signup">Claim your spot</a><a class="btn alt" href="#/jobs">Browse jobs</a><a class="btn alt" href="#/market">Asset market</a></div><p class="sm mu" style="margin:14px 0 0">Free to join. No card needed.</p></div><img src="assets/hero.svg" alt="A glowing crate with a coin, script and star floating above it"></div>
<section class="band"><span class="eyebrow">Why join us</span><h2>Early members win the most</h2><p class="mu" style="max-width:62ch">We are not the biggest marketplace yet, and we will not pretend to be. What we offer instead is a head start. Every site that grew started with a few people who showed up first, and they ended up the most trusted names on it.</p><div class="grid g2">${why.map((w, i) => `<div class="card why"><b class="num">0${i + 1}</b><h3>${w[0]}</h3><p class="mu">${w[1]}</p></div>`).join('')}</div></section>
<section><span class="eyebrow">What you get</span><h2>Everything a Roblox dev needs</h2><div class="grid g3">${feats.map(f => `<div class="card feat art"><img src="assets/art-${f[1]}.svg" alt="" loading="lazy"><div class="pad"><h3>${f[2]}</h3><p class="mu">${f[3]}</p></div></div>`).join('')}</div></section>
<section><span class="eyebrow">How it works</span><h2>Three steps</h2><div class="grid g3">${steps.map(t => `<div class="card step"><b>${t[0]}</b><h3>${t[1]}</h3><p class="mu">${t[2]}</p></div>`).join('')}</div></section>
<section class="card invite"><div><span class="eyebrow">Help us grow</span><h2>Bring a friend, build the community</h2><p class="mu" style="max-width:60ch">Lumi Crate grows when developers tell other developers. Share the link in your Discord server, your group, your game credits or with the person you always trade work with. Every member you bring makes the job board bigger for you too.</p><div class="row"><button class="btn" data-act="copyinvite">Copy invite link</button><a class="btn alt" target="_blank" rel="noopener noreferrer" href="https://twitter.com/intent/tweet?text=${encodeURIComponent('Roblox devs: find jobs, hire talent and sell assets on Lumi Crate. Join early and get a Founding Member badge.')}&url=${encodeURIComponent(location.origin)}">Share on X</a><a class="btn alt" target="_blank" rel="noopener noreferrer" href="https://www.reddit.com/submit?url=${encodeURIComponent(location.origin)}&title=${encodeURIComponent('Lumi Crate: a new home for Roblox developer jobs and assets')}">Share on Reddit</a></div></div><div class="linkbox mono">${esc(location.origin)}</div></section>
<section class="card row" style="justify-content:space-around"><div class="stat"><b>${s[0]}</b><span class="mu">open jobs</span></div><div class="stat"><b>${s[1]}</b><span class="mu">assets</span></div><div class="stat"><b>${s[2]}</b><span class="mu">members here</span></div><div class="stat"><b>15</b><span class="mu">skill categories</span></div></section>
<section><span class="eyebrow">Questions</span><h2>Good to know</h2><div class="faq">${faq.map(q => `<details class="card"><summary>${q[0]}</summary><p class="mu">${q[1]}</p></details>`).join('')}</div></section>
<section class="card cta"><h2>Be one of the first</h2><p class="mu">Founding Member badges are limited to the first 100 members. The badge is automatic and is not a safety check.</p><a class="btn" href="#/signup">Create your profile</a></section><div class="tape"></div></div>`;
}
const PD = { theme: 'sage', compact: false, motion: true, size: 'm', h24: false, favs: [], muted: [], arch: [], drafts: {}, hideSample: false, confirmDel: true, sort: 'new' };
let P = { ...PD }; try { P = { ...PD, ...JSON.parse(localStorage.getItem('lc_p') || '{}') }; } catch (e) { }
const savePrefs = () => { try { localStorage.setItem('lc_p', JSON.stringify(P)); } catch (e) { } applyPrefs(); };
function applyPrefs() { const d = document.documentElement; d.dataset.theme = P.theme; d.dataset.size = P.size; d.classList.toggle('compact', !!P.compact); d.classList.toggle('nomo', !P.motion); document.title = (unread() ? '(' + unread() + ') ' : '') + document.title.replace(/^\(\d+\) /, ''); }
const clock = t => { const d = new Date(t); return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: !P.h24 }); };
const isFav = id => P.favs.includes(id);
let CTX = null;
const F = { jobs: { q: '', skill: '', pay: '', min: '', max: '', sort: P.sort }, market: { q: '', skill: '', min: '', max: '', sort: P.sort }, devs: { q: '', skill: '', sort: 'rating' } };
const opt = (arr, v, all) => `<option value="">${all}</option>` + arr.map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('');
function jobsPage() {
  const f = F.jobs;
  return `<div class="wrap"><section><div class="row"><h1 style="font-size:2rem;margin:0">Jobs</h1><a class="btn right" href="#/post-job">${ic('plus')} Post a job</a></div>
<div class="card filters"><label class="wide">Search<input data-f="jobs.q" value="${esc(f.q)}" placeholder="Search jobs"></label><label>Skill<select data-f="jobs.skill">${opt(SKILLS, f.skill, 'Any skill')}</select></label><label>Payment<select data-f="jobs.pay">${opt(PAY, f.pay, 'Any payment')}</select></label><label>Min (USD)<input data-f="jobs.min" type="number" min="0" value="${esc(f.min)}"></label><label>Max (USD)<input data-f="jobs.max" type="number" min="0" value="${esc(f.max)}"></label><label>Sort<select data-f="jobs.sort">${[['new', 'Newest'], ['hi', 'Price: high to low'], ['lo', 'Price: low to high']].map(o => `<option value="${o[0]}" ${f.sort === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></label></div><div id="list">${jobList()}</div></section></div>`;
}
function jobList() {
  const f = F.jobs, q = f.q.toLowerCase();
  let a = db.jobs.filter(j => j.open && !(P.hideSample && j.sample) && (!q || (j.title + j.desc).toLowerCase().includes(q)) && (!f.skill || j.skills.includes(f.skill)) && (!f.pay || j.pay.includes(f.pay)) && (f.min === '' || usd(j.amt, j.cur) >= +f.min) && (f.max === '' || usd(j.amt, j.cur) <= +f.max));
  a.sort((x, y) => f.sort === 'hi' ? usd(y.amt, y.cur) - usd(x.amt, x.cur) : f.sort === 'lo' ? usd(x.amt, x.cur) - usd(y.amt, y.cur) : y.t - x.t);
  if (!a.length) return '<div class="card empty">No jobs match. Try clearing filters or post one yourself.</div>';
  return a.map(j => { const u = user(j.by); return `<a class="card item" href="#/job/${j.id}" style="display:flex;color:inherit"><div class="body"><h3>${esc(j.title)} ${j.sample ? '<span class="chip sample">Sample</span>' : ''}</h3><div class="row sm mu" style="margin-bottom:8px">${u ? esc(u.display) : 'Deleted'} ${u ? rating(u.id) : ''} <span>${ago(j.t)}</span> <span>${esc(j.kind)}</span>${isFav(j.id) ? '<span class="chip">Saved</span>' : ''}</div><div class="row">${chips(j.skills)} ${chips(j.pay, 'pay')}</div></div><div class="price">${money(j.amt, j.cur, j.kind)}</div></a>`; }).join('');
}
function jobPage(id) {
  const j = db.jobs.find(x => x.id === id); if (!j) return nf();
  const u = user(j.by), m = me(), own = m && m.id === j.by;
  return `<div class="wrap"><section><a href="#/jobs">&larr; All jobs</a><div class="card" style="margin-top:12px"><div class="row"><h1 style="font-size:1.8rem;margin:0">${esc(j.title)}</h1><span class="price right">${money(j.amt, j.cur, j.kind)}</span></div><div class="row" style="margin:10px 0">${who(u)} ${u ? rating(u.id) : ''} <span class="mu sm">${ago(j.t)} - ${esc(j.kind)} - ${j.open ? 'Open' : 'Closed'}</span></div><p style="white-space:pre-wrap">${esc(j.desc)}</p><p class="sm mu">Skills needed</p><div class="row">${chips(j.skills)}</div><p class="sm mu" style="margin-top:14px">Accepted payment</p><div class="row">${chips(j.pay, 'pay')}</div>
<div class="safe" style="border-radius:10px;margin-top:18px">Payments happen directly between you and the other person. Lumi Crate does not hold funds, verify work, or guarantee anyone. Agree on scope in writing and use milestones.</div>
<div class="row" style="margin-top:16px">${own ? `<button class="btn alt" data-act="closejob" data-id="${j.id}">${j.open ? 'Close job' : 'Reopen job'}</button><button class="btn bad" data-act="deljob" data-id="${j.id}">Delete</button>` : u && !u.sample ? (j.open ? `<a class="btn" data-ctx="${j.id}" data-to="${u.id}" href="#/inbox/${u.id}">${ic('chat')} Message ${esc(u.display)}</a>` : '<span class="chip">This job is closed</span>') : '<span class="mu sm">Sample listing - messaging disabled.</span>'}<button class="btn alt sm" data-act="fav" data-id="${j.id}">${isFav(j.id) ? 'Unsave' : 'Save'}</button><button class="btn alt sm" data-act="copylink">Copy link</button><button class="btn alt sm" data-act="report" data-type="job" data-id="${j.id}">${ic('flag')} Report</button></div></div></section></div>`;
}
function marketPage() {
  const f = F.market;
  return `<div class="wrap"><section><div class="row"><h1 style="font-size:2rem;margin:0">Asset market</h1><a class="btn right" href="#/sell">${ic('plus')} Sell an asset</a></div><p class="mu">Assets link out to where they are hosted (Roblox store, GitHub, Gumroad and other trusted sites). Check every asset before use.</p>
<div class="card filters"><label class="wide">Search<input data-f="market.q" value="${esc(f.q)}" placeholder="Search assets"></label><label>Category<select data-f="market.skill">${opt(SKILLS, f.skill, 'Any category')}</select></label><label>Min (USD)<input data-f="market.min" type="number" min="0" value="${esc(f.min)}"></label><label>Max (USD)<input data-f="market.max" type="number" min="0" value="${esc(f.max)}"></label><label>Sort<select data-f="market.sort">${[['new', 'Newest'], ['hi', 'Price: high to low'], ['lo', 'Price: low to high']].map(o => `<option value="${o[0]}" ${f.sort === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></label></div><div id="list">${assetList()}</div></section></div>`;
}
function assetList() {
  const f = F.market, q = f.q.toLowerCase();
  const a = db.assets.filter(x => !x.off && !(P.hideSample && x.sample) && (!q || (x.title + x.desc).toLowerCase().includes(q)) && (!f.skill || x.cat === f.skill) && (f.min === '' || usd(x.amt, x.cur) >= +f.min) && (f.max === '' || usd(x.amt, x.cur) <= +f.max));
  a.sort((x, y) => f.sort === 'hi' ? usd(y.amt, y.cur) - usd(x.amt, x.cur) : f.sort === 'lo' ? usd(x.amt, x.cur) - usd(y.amt, y.cur) : y.t - x.t);
  if (!a.length) return '<div class="card empty">No assets yet.</div>';
  return '<div class="grid g3">' + a.map(x => { const u = user(x.by), l = safeUrl(x.url); const own = me() && me().id === x.by; return `<div class="card">${thumb(x.id + x.title, x.title)}<h3>${esc(x.title)} ${x.sample ? '<span class="chip sample">Sample</span>' : ''}</h3><p class="mu sm">${esc(x.desc)}</p><div class="row" style="margin-bottom:10px">${chips([x.cat])}<span class="price right">${x.amt ? money(x.amt, x.cur) : 'Free'}</span></div><div class="row sm">${who(u)} ${u ? rating(u.id) : ''}</div><div class="row" style="margin-top:12px">${l && !x.off ? `<a class="btn sm" href="${esc(l)}" target="_blank" rel="noopener noreferrer nofollow ugc">Get asset</a>` : ''}${x.off ? '<span class="chip">Off sale</span>' : ''}${own ? `<button class="btn alt sm" data-act="toggleasset" data-id="${x.id}">${x.off ? 'Put on sale' : 'Take off sale'}</button><button class="btn bad sm" data-act="delasset" data-id="${x.id}">Delete</button>` : `${u && !u.sample ? `<a class="btn alt sm" data-ctx="${x.id}" data-to="${u.id}" href="#/inbox/${u.id}">${ic('chat')}</a>` : ''}<button class="btn alt sm" data-act="fav" data-id="${x.id}">${isFav(x.id) ? 'Unsave' : 'Save'}</button><button class="btn alt sm" data-act="report" data-type="asset" data-id="${x.id}">${ic('flag')}</button>`}</div></div>`; }).join('') + '</div>';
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
  return '<div class="grid g3">' + a.map(u => `<a class="card" href="#/u/${u.id}" style="color:inherit"><div class="row">${av(u)}<div><b>${esc(u.display)}</b>${fbadge(u)}${u.sample ? ' <span class="chip sample">Sample</span>' : ''}<br>${rating(u.id)}</div></div><p class="mu sm" style="margin:10px 0">${esc((u.bio || '').slice(0, 110))}</p><div class="row">${chips(u.skills.slice(0, 3))}</div></a>`).join('') + '</div>';
}
function profile(id, tab = 'reviews') {
  const u = user(id); if (!u) return nf();
  const m = me(), own = m && m.id === u.id, rv = db.reviews.filter(r => r.to === u.id).sort((a, b) => b.t - a.t);
  const jobs = db.jobs.filter(j => j.by === u.id && j.open), assets = db.assets.filter(a => a.by === u.id);
  const rb = u.roblox ? `<a href="https://www.roblox.com/search/users?keyword=${encodeURIComponent(u.roblox)}" target="_blank" rel="noopener noreferrer nofollow">Roblox: ${esc(u.roblox)}</a> ${u.verified ? (u.badge ? '' : '<span class="chip ok">Roblox verified</span>') : '<span class="chip sample">Not verified</span>'}` : '<span class="mu">No Roblox account linked</span>';
  const links = (u.links || []).map(l => { const s = safeUrl(l.value, false); return `<div>${esc(l.label)}: ${s ? `<a href="${esc(s)}" target="_blank" rel="noopener noreferrer nofollow ugc">${esc(s.replace('https://', ''))}</a>` : esc(l.value)}</div>`; }).join('');
  const handles = m ? u.pay.map(p => u.handles?.[p] ? `<div class="sm"><span class="mu">${p === 'Robux' ? 'Roblox username' : esc(p)}:</span> ${esc(u.handles[p])}</div>` : '').join('') : '';
  let body = '';
  if (tab === 'reviews') {
    body = (m && !own && !u.sample ? `<form class="card" data-form="review" data-to="${u.id}" style="margin-bottom:14px"><h3>Leave a review</h3><label class="f">Rating<select name="stars">${[5, 4, 3, 2, 1].map(n => `<option value="${n}">${n} star${n > 1 ? 's' : ''}</option>`).join('')}</select></label><label class="f">Your experience<textarea name="text" maxlength="600" required></textarea></label><label class="cb"><input type="checkbox" name="real" required>I actually worked or traded with this person and this review is honest.</label><button class="btn">Post review</button></form>` : '') +
      (rv.length ? rv.map(r => { const a = user(r.by); return `<div class="card" style="margin-bottom:10px"><div class="row">${who(a)} ${stars(r.stars)}<span class="mu sm right">${ago(r.t)}</span></div><p style="margin:8px 0 0;white-space:pre-wrap">${esc(r.text)}</p></div>`; }).join('') : '<div class="card empty">No reviews yet.</div>');
  } else if (tab === 'jobs') body = jobs.length ? jobs.map(j => `<a class="card item" href="#/job/${j.id}" style="display:flex;color:inherit"><div class="body"><h3>${esc(j.title)}</h3>${chips(j.pay, 'pay')}</div><div class="price">${money(j.amt, j.cur, j.kind)}</div></a>`).join('') : '<div class="card empty">No open jobs.</div>';
  else body = assets.length ? '<div class="grid g3">' + assets.map(x => `<div class="card">${thumb(x.id + x.title, x.title)}<h3>${esc(x.title)}</h3><span class="price">${x.amt ? money(x.amt, x.cur) : 'Free'}</span></div>`).join('') + '</div>' : '<div class="card empty">No assets listed.</div>';
  return `<div class="wrap"><section><div class="card" style="padding:0"><div class="banner p-${esc((u.pat || 'Crate').toLowerCase())}" style="${bannerCss(u)}"></div><div class="prof" style="padding-bottom:18px"><div class="row" style="align-items:flex-end">${av(u, 'lg')}<div style="flex:1;min-width:200px"><h1 style="font-size:1.7rem;margin:8px 0 2px">${esc(u.display)}${vbadge(u)} ${u.sample ? '<span class="chip sample">Sample</span>' : ''}</h1><span class="mu">@${esc(u.username)}</span> ${rating(u.id)}</div><div class="row">${own ? `<a class="btn alt" href="#/settings">Edit profile</a>` : (m && m.owner && !u.owner && !u.sample ? `<button class="btn ${u.badge ? 'bad' : 'ok'}" data-act="staffverify" data-id="${u.id}" data-on="${u.badge ? '' : '1'}">${u.badge ? 'Remove verification' : 'Verify this user'}</button>` : '') + (!u.sample ? (u.mp === 'none' ? '<span class="chip">Not accepting messages</span>' : u.mp === 'job' ? '<span class="chip">Messages via listings only</span>' : `<a class="btn" href="#/inbox/${u.id}">${ic('chat')} Message</a>`) + (u.busy && u.busy !== 'open' ? `<span class="chip">${u.busy === 'busy' ? 'Busy' : 'Away'}</span>` : '') + `<button class="btn alt sm" data-act="block" data-id="${u.id}">Block</button>` : '') + `<button class="btn alt sm" data-act="report" data-type="user" data-id="${u.id}">${ic('flag')} Report</button>`}</div></div>
<p style="margin-top:14px;white-space:pre-wrap">${esc(u.bio || 'No bio yet.')}</p><div class="row">${chips(u.skills)}</div><div class="grid g2" style="margin-top:16px"><div><p class="sm mu">Roblox</p>${rb}</div><div><p class="sm mu">Preferred payment</p><div class="row">${chips(u.pay, 'pay')}</div>${handles}</div></div>${links ? `<p class="sm mu" style="margin-top:14px">Connections</p>${links}` : ''}</div></div>
<div class="tabs">${[['reviews', 'Reviews (' + rv.length + ')'], ['jobs', 'Jobs'], ['assets', 'Assets']].map(t => `<a href="#/u/${u.id}/${t[0]}" class="${tab === t[0] ? 'on' : ''}">${t[1]}</a>`).join('')}</div>${body}</section></div>`;
}
const skillPick = (sel = []) => `<div class="pick" role="group" aria-label="Skills">${SKILLS.map(s => `<label><input type="checkbox" name="skills" value="${esc(s)}" ${sel.includes(s) ? 'checked' : ''}><span>${esc(s)}</span></label>`).join('')}</div>`;
const payPick = (sel = [], name = 'pay') => `<div class="pick">${PAY.map(s => `<label><input type="checkbox" name="${name}" value="${s}" ${sel.includes(s) ? 'checked' : ''}><span>${s}</span></label>`).join('')}</div>`;
const patPick = (v = 'Crate') => `<div class="pick" role="radiogroup" aria-label="Banner style">${PATS.map(p => `<label><input type="radio" name="pat" value="${p}" ${p === v ? 'checked' : ''}><span>${p}</span></label>`).join('')}</div>`;
const payHandles = (u = {}) => `<div class="grid g2">${PAY.map(p => `<label class="f">${p === 'Robux' ? 'Robux (Roblox username)' : p + ' handle'}<input name="h_${p}" autocomplete="off" data-lpignore="true" value="${esc(u.handles?.[p] || '')}" maxlength="40" placeholder="${p === 'Robux' ? 'Roblox username' : 'handle or tag (optional)'}"></label>`).join('')}</div>`;

const wheel = (v = '#f59e0b') => { const hx = typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : '#f59e0b'; return `<div class="wheelbox" data-wheel><div class="wheel" tabindex="0" role="slider" aria-label="Pick hue and saturation"><span class="knob"></span></div><div class="wctl"><label class="f">Brightness<input type="range" min="20" max="75" value="50" data-wl></label><label class="f">Hex color<input data-wh value="${hx}" maxlength="7" pattern="#[0-9A-Fa-f]{6}" spellcheck="false"></label><div class="wprev" data-wp></div><input type="hidden" name="accent" value="${hx}"></div></div>`; };
const verifyBox = u => u.verified ? '<p class="sm" style="color:var(--ok,#22c55e)">Roblox account verified.</p>' : `<div class="card inner" id="verify"><b>Verify your Roblox account</b><p class="mu sm" style="margin:4px 0 8px">Step 1: in Roblox go to Settings, Account Info and set your Display Name to the code below (you can change it back after). Step 2: come back and press Done. Pasting the long phrase into your profile description also works.</p>${u.vcode ? `<label class="f" style="margin:0 0 8px">Your Roblox username (the @name, not display name)<input id="vrb" value="${esc(u.roblox || '')}" maxlength="20" pattern="[A-Za-z0-9_]{3,20}" autocomplete="off" data-lpignore="true" placeholder="e.g. TotalLikesMe"></label><p class="phrase"><span class="vc" id="phrase">${esc(u.vdn)}</span> <button type="button" class="btn alt sm" data-copy="${esc(u.vdn)}">Copy</button></p><p class="mu sm" style="margin:0 0 8px">Or the long phrase for your description: <span class="vc">${esc(u.vcode)}</span> <button type="button" class="btn alt sm" data-copy="${esc(u.vcode)}">Copy</button></p><div class="row"><button type="button" class="btn sm" data-act="vverify">Done, check my Roblox</button><button type="button" class="btn alt sm" data-act="vcode">New phrase</button>${u.robloxId ? `<a class="btn alt sm" target="_blank" rel="noopener noreferrer" href="https://www.roblox.com/users/${esc(u.robloxId)}/profile">Open my Roblox profile</a>` : ''}</div><p class="mu sm" style="margin-top:8px">Each Roblox account can only be linked to one Lumi Crate account. You can remove the phrase from Roblox after you are verified.</p>` : '<button type="button" class="btn sm" data-act="vcode">Get my phrase</button>'}</div>`;
const step = (n, t, d) => `<div class="step"><span class="n">${n}</span><div><h3>${t}</h3><p class="mu sm">${d}</p></div></div>`;
const bannerCss = u => { const [c1, c2] = pair(u); return `--b1:${c1};--b2:${c2}`; };
function signup() {
  return `<div class="wrap" style="max-width:780px"><section><span class="eyebrow">Step into the crate</span><h1 style="font-size:2.2rem;margin-top:8px">Create your account</h1><p class="mu">Enter your Roblox username and we will use your Roblox avatar as your picture. Right after signing up you must prove the account is yours by putting a short random phrase in your Roblox description. Everything below is your public profile, and you can change it any time.</p>
<form data-form="signup" autocomplete="on" class="stack">
<div class="card">${step(1, 'Account', 'How you log in.')}<div class="grid g2"><label class="f">Username (letters, numbers, underscore)<input name="username" required minlength="3" maxlength="20" pattern="[A-Za-z0-9_]+" autocomplete="username"></label><label class="f">Password (8+ characters)<input name="pw" type="password" required minlength="8" autocomplete="new-password"></label></div><label class="f">Roblox username<input name="roblox" required maxlength="20" pattern="[A-Za-z0-9_]{3,20}" placeholder="Your Roblox username"></label></div>
<div class="card">${step(2, 'Your skills', 'Pick everything you do. At least one.')}${skillPick()}</div>
<div class="card">${step(3, 'How you get paid', 'Choose your preferred payment methods. Handles are optional and only logged-in users can see them.')}${payPick(['Robux'])}<div style="height:12px"></div>${payHandles()}</div>
<div class="card">${step(4, 'Make it yours', 'Customize your profile page.')}<label class="f">Display name<input name="display" maxlength="30" placeholder="Shown on your profile"></label><label class="f">Bio<textarea name="bio" maxlength="500" placeholder="What do you make? What are you looking for?"></textarea></label><label class="f">Profile color</label>${wheel()}<label class="f" style="margin-top:16px">Banner style</label>${patPick()}<label class="f" style="margin-top:16px">Connections (one per line, format: Label | link or handle)<textarea name="links" placeholder="GitHub | https://github.com/you&#10;Discord | yourname"></textarea></label></div>
<div class="card">${step(5, 'The fine print', 'Required before you can join.')}<label class="cb"><input type="checkbox" name="age" required>I am at least 13 years old. If I am under 18 I have my parent or guardian's permission to use this site.</label><label class="cb"><input type="checkbox" name="tos" required>I have read and agree to the <a href="#/terms" target="_blank">Terms</a>, <a href="#/privacy" target="_blank">Privacy Policy</a> and <a href="#/safety" target="_blank">Safety Rules</a>.</label><label class="cb"><input type="checkbox" name="risk" required>I understand Lumi Crate is only a place to meet. It does not employ anyone, hold payments, verify work or users, or guarantee any deal. I deal with other users at my own risk and Lumi Crate is not responsible for anything that happens between users, including messages, payments, scams, disputes or harm.</label><label class="cb"><input type="checkbox" name="share" required>I will not share passwords, private info or anything that breaks Roblox rules, and I understand reported content may be removed and accounts banned.</label></div>
<button class="btn" style="width:100%;justify-content:center">Create account</button><p class="sm mu" style="text-align:center">Have an account? <a href="#/login">Log in</a></p></form></section></div>`;
}
function login() {
  return `<div class="wrap" style="max-width:460px"><section><h1 style="font-size:2rem">Log in</h1><form class="card" data-form="login"><label class="f">Username<input name="username" required autocomplete="username"></label><label class="f">Password<input name="pw" type="password" required autocomplete="current-password"></label><button class="btn" style="width:100%;justify-content:center">Log in</button><button type="button" class="btn alt" style="width:100%;justify-content:center;margin-top:10px" disabled>Sign in with Roblox - coming soon</button><p class="sm mu" style="margin-top:12px">No account? <a href="#/signup">Sign up</a></p></form></section></div>`;
}
function settings() {
  const u = me(); if (!u) return needLogin();
  return `<div class="wrap" style="max-width:760px"><section><h1 style="font-size:2rem">Edit profile</h1><form class="card" data-form="settings"><label class="f">Display name<input name="display" value="${esc(u.display)}" maxlength="30" required></label><label class="f">Bio<textarea name="bio" maxlength="500">${esc(u.bio)}</textarea></label><div class="card inner avbox">${av(u,"lg")}<div style="flex:1;min-width:200px"><b>Profile picture</b><p class="mu sm" style="margin:4px 0 8px">Your picture is your Roblox avatar headshot. Enter your Roblox username, then sync.</p><div class="row"><button type="button" class="btn alt sm" data-act="syncav">Sync avatar from Roblox</button></div></div></div><label class="f" style="margin-top:10px">Picture background</label><div class="pick swatches">${[['','Auto'],['none','Transparent'],['#e5484d','#e5484d'],['#f76b15','#f76b15'],['#f5d90a','#f5d90a'],['#30a46c','#30a46c'],['#12a594','#12a594'],['#3e63dd','#3e63dd'],['#8e4ec6','#8e4ec6'],['#d6409f','#d6409f'],['#6f6e69','#6f6e69'],['#ffffff','#ffffff']].map(([v, n]) => `<label><input type="radio" name="avbg" value="${v}"${(u.avbg || '') === v ? ' checked' : ''}><span${/^#/.test(v) ? ` style="background:${v};color:transparent;min-width:34px"` : ''}>${v.startsWith('#') ? '.' : n}</span></label>`).join('')}</div><label class="f">Roblox username<input name="roblox" value="${esc(u.roblox)}" maxlength="20" pattern="[A-Za-z0-9_]{0,20}"></label>${u.roblox ? verifyBox(u) : ''}<label class="f">Profile color</label>${wheel(u.accent)}<label class="f" style="margin-top:16px">Banner style</label>${patPick(u.pat)}
<label class="f">Skills</label>${skillPick(u.skills)}<label class="f" style="margin-top:16px">Preferred payment methods</label>${payPick(u.pay)}<label class="f" style="margin-top:16px">Payment handles (shown only to logged-in users; leave blank to hide)</label>${payHandles(u)}
<label class="f">Connections (one per line, format: Label | link or handle)<textarea name="links" placeholder="GitHub | https://github.com/you&#10;Discord | yourname">${esc((u.links || []).map(l => l.label + ' | ' + l.value).join('\n'))}</textarea></label><button class="btn">Save profile</button></form>
<div class="card" style="margin-top:16px"><h3>Your data</h3><p class="mu sm">Download everything stored about you, or delete your account and content permanently.</p><div class="row"><button class="btn alt" data-act="export">Download my data</button><button class="btn alt" data-act="logout">Log out</button><button class="btn bad" data-act="delacct">Delete account</button></div></div></section></div>`;
}

const tg = (name, label, hint, on) => `<label class="tg"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}><span class="sw"></span><span><b>${label}</b><small>${hint}</small></span></label>`;
const THEMES = [['sage', 'Sage', '#7fb69a'], ['ocean', 'Ocean', '#6aa9e8'], ['violet', 'Violet', '#a58cf0'], ['sunset', 'Sunset', '#f0a070'], ['rose', 'Rose', '#ee8fb0']];
function prefsPage() {
  const u = me(); if (!u) return needLogin(); const st = u.set || {};
  const blk = db.blocks.filter(b => b.by === u.id).map(b => user(b.who)).filter(Boolean);
  return `<div class="wrap" style="max-width:760px"><section><h1 style="font-size:2rem">Settings</h1>
<form class="card" data-form="prefs"><h3>Privacy and messages</h3>
<label class="f">Who can start a conversation with you<select name="msg"><option value="all" ${(st.msg || 'all') === 'all' ? 'selected' : ''}>Anyone (verified members)</option><option value="job" ${st.msg === 'job' ? 'selected' : ''}>Only people who found me through a job or asset listing</option><option value="none" ${st.msg === 'none' ? 'selected' : ''}>Nobody (turn message requests off)</option></select></label>
<p class="mu sm">People you have already talked to can always reply. This is enforced on the server.</p>
${tg('nolinks', 'Block links in first messages', 'Strangers cannot send a link as their opening message.', st.nolinks)}
${tg('hideh', 'Hide my payment handles and connections', 'Your profile will not show them to other people.', st.hideh)}
<label class="f">Availability<select name="status"><option value="open" ${(st.status || 'open') === 'open' ? 'selected' : ''}>Open for work</option><option value="busy" ${st.status === 'busy' ? 'selected' : ''}>Busy</option><option value="away" ${st.status === 'away' ? 'selected' : ''}>Away</option></select></label>
<button class="btn">Save privacy settings</button></form>
<form class="card" style="margin-top:16px" data-form="local"><h3>Look and feel</h3><p class="mu sm">These are saved on this device.</p>
<label class="f">Color theme</label><div class="pick swatches">${THEMES.map(t => `<label title="${t[1]}"><input type="radio" name="theme" value="${t[0]}" ${P.theme === t[0] ? 'checked' : ''}><span style="background:${t[2]};color:transparent;min-width:34px">.</span></label>`).join('')}</div>
<label class="f">Text size<select name="size">${[['s', 'Small'], ['m', 'Normal'], ['l', 'Large'], ['xl', 'Extra large']].map(o => `<option value="${o[0]}" ${P.size === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></label>
<label class="f">Default sort<select name="sort">${[['new', 'Newest'], ['hi', 'Price: high to low'], ['lo', 'Price: low to high']].map(o => `<option value="${o[0]}" ${P.sort === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></label>
${tg('motion', 'Animations', 'Turn off to reduce motion.', P.motion)}${tg('compact', 'Compact layout', 'Tighter spacing, more on screen.', P.compact)}${tg('h24', '24-hour clock', 'Show message times in 24-hour format.', P.h24)}${tg('hideSample', 'Hide sample listings', 'Only show real jobs and assets.', P.hideSample)}${tg('confirmDel', 'Confirm before deleting', 'Ask before deleting jobs and assets.', P.confirmDel)}
<button class="btn">Save preferences</button></form>
<div class="card" style="margin-top:16px"><h3>Shortcuts</h3><div class="row"><a class="btn alt" href="#/mine">My dashboard</a><a class="btn alt" href="#/saved">Saved items</a><a class="btn alt" href="#/settings">Edit profile</a><button class="btn alt" data-act="readall">Mark all messages read</button><button class="btn alt" data-act="clrarch">Restore archived chats</button></div><p class="mu sm" style="margin-top:10px">Press <kbd>/</kbd> to jump to search, <kbd>g</kbd> then <kbd>j</kbd> for Jobs, <kbd>a</kbd> for Assets, <kbd>m</kbd> for Messages.</p></div>
<div class="card" style="margin-top:16px"><h3>Blocked people (${blk.length})</h3>${blk.length ? blk.map(b => `<div class="row" style="margin:8px 0">${who(b)}<button class="btn alt sm right" data-act="unblock" data-id="${b.id}">Unblock</button></div>`).join('') : '<p class="mu sm">You have not blocked anyone.</p>'}</div></section></div>`;
}
function minePage() {
  const u = me(); if (!u) return needLogin();
  const js = db.jobs.filter(j => j.by === u.id).sort((a, b) => b.t - a.t), as = db.assets.filter(a => a.by === u.id).sort((a, b) => b.t - a.t);
  const pc = id => new Set(db.msgs.filter(m => m.to === u.id).map(m => m.from)).size;
  return `<div class="wrap"><section><div class="row"><h1 style="font-size:2rem;margin:0">My dashboard</h1><a class="btn right" href="#/post-job">${ic('plus')} Post a job</a><a class="btn alt" href="#/sell">${ic('plus')} Sell an asset</a></div>
<div class="grid g3" style="margin:16px 0"><div class="card stat"><b>${js.filter(j => j.open).length}</b><span class="mu sm">Open jobs</span></div><div class="card stat"><b>${as.filter(a => !a.off).length}</b><span class="mu sm">Assets on sale</span></div><div class="card stat"><b>${unread()}</b><span class="mu sm">Unread messages</span></div></div>
<h2>My jobs</h2>${js.length ? js.map(j => `<div class="card item" style="margin:10px 0"><div class="body"><h3><a href="#/job/${j.id}">${esc(j.title)}</a> <span class="chip ${j.open ? 'ok' : ''}">${j.open ? 'Open' : 'Closed'}</span></h3><p class="mu sm">${money(j.amt, j.cur, j.kind)} - ${ago(j.t)}</p><div class="row"><button class="btn alt sm" data-act="closejob" data-id="${j.id}">${j.open ? 'Close job' : 'Reopen job'}</button><button class="btn bad sm" data-act="deljob" data-id="${j.id}">Delete</button></div></div></div>`).join('') : '<div class="card empty">You have not posted a job.</div>'}
<h2 style="margin-top:28px">My assets</h2>${as.length ? as.map(a => `<div class="card item" style="margin:10px 0"><div class="body"><h3>${esc(a.title)} <span class="chip ${a.off ? '' : 'ok'}">${a.off ? 'Off sale' : 'On sale'}</span></h3><p class="mu sm">${a.amt ? money(a.amt, a.cur) : 'Free'} - ${ago(a.t)}</p><div class="row"><button class="btn alt sm" data-act="toggleasset" data-id="${a.id}">${a.off ? 'Put on sale' : 'Take off sale'}</button><button class="btn bad sm" data-act="delasset" data-id="${a.id}">Delete</button></div></div></div>`).join('') : '<div class="card empty">You have not listed an asset.</div>'}</section></div>`;
}
function savedPage() {
  const js = db.jobs.filter(j => isFav(j.id)), as = db.assets.filter(a => isFav(a.id));
  return `<div class="wrap"><section><h1 style="font-size:2rem">Saved</h1><h2>Jobs</h2>${js.length ? js.map(j => `<a class="card item" href="#/job/${j.id}" style="display:flex;color:inherit;margin:10px 0"><div class="body"><h3>${esc(j.title)} ${j.open ? '' : '<span class="chip">Closed</span>'}</h3></div><div class="price">${money(j.amt, j.cur, j.kind)}</div></a>`).join('') : '<div class="card empty">Nothing saved. Press Save on a job.</div>'}<h2 style="margin-top:24px">Assets</h2>${as.length ? '<div class="grid g3">' + as.map(x => `<div class="card"><h3>${esc(x.title)}</h3><div class="row"><span class="price">${x.amt ? money(x.amt, x.cur) : 'Free'}</span><button class="btn alt sm right" data-act="fav" data-id="${x.id}">Unsave</button></div></div>`).join('') + '</div>' : '<div class="card empty">Nothing saved. Press Save on an asset.</div>'}</section></div>`;
}
function postJob() {
  if (!me()) return needLogin();
  return `<div class="wrap" style="max-width:760px"><section><h1 style="font-size:2rem">Post a job</h1><form class="card" data-form="job"><label class="f">Title<input name="title" required maxlength="90"></label><label class="f">Description<textarea name="desc" required maxlength="2000" placeholder="What do you need, deadline, references..."></textarea></label><label class="f">Skills needed</label>${skillPick()}<div class="grid g2" style="margin-top:16px"><label class="f"><span data-pl>Price</span><input name="amt" type="number" min="1" max="10000000" required></label><label class="f" data-cur>Currency<select name="cur"><option>Robux</option><option>USD</option></select></label></div><label class="f">Pay type<select name="kind"><option>Fixed</option><option>Hourly</option><option>Revenue share</option></select></label><label class="f">Accepted payment methods</label>${payPick(['Robux'])}<label class="cb" style="margin-top:14px"><input type="checkbox" name="ok" required>This job follows the Roblox Terms of Use and Lumi Crate Safety Rules. I will not ask for anyone's password or account.</label><button class="btn">Publish job</button></form></section></div>`;
}
function sell() {
  if (!me()) return needLogin();
  return `<div class="wrap" style="max-width:760px"><section><h1 style="font-size:2rem">Sell an asset</h1><form class="card" data-form="asset"><label class="f">Title<input name="title" required maxlength="80"></label><label class="f">Description<textarea name="desc" required maxlength="600"></textarea></label><label class="f">Category<select name="cat">${SKILLS.map(s => `<option>${esc(s)}</option>`).join('')}</select></label><div class="grid g2"><label class="f">Price (0 for free)<input name="amt" type="number" min="0" max="10000000" value="0" required></label><label class="f">Currency<select name="cur"><option>Robux</option><option>USD</option></select></label></div><label class="f">Link to the asset (https, trusted sites only: Roblox, GitHub, Gumroad, itch.io, etc.)<input name="url" type="url" required placeholder="https://create.roblox.com/store/asset/..."></label><label class="cb"><input type="checkbox" name="own" required>I own or have the rights to sell this asset and it follows Roblox rules. I am responsible for it.</label><button class="btn">List asset</button></form></section></div>`;
}
let activeConv = null;
function inbox(withId) {
  const m = me(); if (!m) return needLogin();
  const allPeers = [...new Set(db.msgs.filter(x => x.from === m.id || x.to === m.id).map(x => x.from === m.id ? x.to : x.from))].filter(p => user(p) && !blocked(m.id, p));
  const peers = allPeers.filter(p => !P.arch.includes(p) || p === withId);
  if (withId && !peers.includes(withId) && user(withId) && !blocked(m.id, withId) && withId !== m.id) peers.unshift(withId);
  peers.sort((a, b) => lastT(b, m.id) - lastT(a, m.id));
  activeConv = withId && peers.includes(withId) ? withId : null;
  const qs = (F.chat || '').toLowerCase();
  const list = peers.filter(p => !qs || user(p).display.toLowerCase().includes(qs)).map(p => { const u = user(p), un = db.msgs.filter(x => x.from === p && x.to === m.id && !x.read).length; return `<a class="conv ${p === activeConv ? 'on' : ''}" href="#/inbox/${p}">${av(u)}<span>${esc(u.display)}${u.badge ? VCHECK : ''}</span>${P.muted.includes(p) ? '<small class="mu">muted</small>' : ''}${un ? `<span class="u">${un}</span>` : ''}</a>`; }).join('') || '<div class="empty sm">No conversations yet. Open a profile or job and press Message.</div>';
  let thr = '<div class="empty" style="margin:auto">Select a conversation</div>';
  if (activeConv) {
    const u = user(activeConv);
    if (db.msgs.some(x => x.from === activeConv && x.to === m.id && !x.read)) setTimeout(markRead, 0, activeConv);
    const ms = db.msgs.filter(x => (x.from === m.id && x.to === activeConv) || (x.from === activeConv && x.to === m.id)).sort((a, b) => a.t - b.t);
    thr = `<div class="row" style="padding:12px 14px;border-bottom:1px solid var(--line)"><a href="#/inbox" class="btn alt sm hide-d">&larr;</a>${who(u)}${rating(u.id)}<button class="btn alt sm right" data-act="mute" data-id="${u.id}">${P.muted.includes(u.id) ? 'Unmute' : 'Mute'}</button><button class="btn alt sm" data-act="archive" data-id="${u.id}">Archive</button><button class="btn alt sm" data-act="block" data-id="${u.id}">Block</button><button class="btn alt sm" data-act="report" data-type="user" data-id="${u.id}">${ic('flag')}</button></div><div class="safe">Never share passwords or pay anyone outside agreed milestones. Messages are filtered for scams and private info.</div><div class="thread" id="thread">${ms.length ? ms.map(x => `<div class="m ${x.from === m.id ? 'me' : ''}">${esc(x.text)}<small>${clock(x.t)} - ${ago(x.t)}</small></div>`).join('') : '<div class="empty" style="margin:auto">Say hello. Be clear about the job and price.</div>'}</div><form class="compose" data-form="msg" data-to="${activeConv}"><input name="text" maxlength="1000" autocomplete="off" placeholder="${u.mp === 'none' && !ms.length ? 'This user is not accepting new messages' : 'Write a message'}" value="${esc(P.drafts[activeConv] || '')}" data-draft="${activeConv}" required aria-label="Message"><button class="btn">Send</button></form>`;
  }
  return `<div class="wrap"><section><div class="chat"><div class="card listpane ${activeConv ? 'hid' : ''}"><div style="padding:14px;border-bottom:1px solid var(--line)"><b>Messages</b></div><div style="padding:8px 14px 0"><input data-f="chat" id="csearch" placeholder="Search conversations" value="${esc(F.chat || '')}" aria-label="Search conversations"></div><div class="convs">${list}</div></div><div class="card thr ${activeConv ? '' : 'hid'}">${thr}</div></div></section></div>`;
}
const lastT = (p, me_) => Math.max(0, ...db.msgs.filter(x => (x.from === p && x.to === me_) || (x.from === me_ && x.to === p)).map(x => x.t));
const legal = (t, body) => `<div class="wrap" style="max-width:780px"><section class="prose"><h1 style="font-size:2rem">${t}</h1><p class="sm mu">Last updated: December 2026. Template text provided for convenience; the site owner should have it reviewed by a qualified lawyer for their jurisdiction.</p>${body}</section></div>`;
const terms = () => legal('Terms of Use', `<h2>1. What Lumi Crate is</h2><p>Lumi Crate is an online venue where Roblox developers can list jobs, offer services, list assets and message each other. We are not a party to any agreement between users. We do not employ, represent, vet or endorse any user.</p><h2>2. No responsibility for user dealings</h2><p>All jobs, payments, assets, messages and agreements are between users. We do not hold money, provide escrow, verify work, or guarantee quality, delivery, identity, age or ratings. To the fullest extent permitted by law, Lumi Crate and its owners are not liable for any loss, damage, scam, dispute, harassment, harm or illegal activity arising from use of the site or from dealing with other users, including anything said in direct messages. You use the site at your own risk.</p><h2>3. Your conduct</h2><p>No harassment, hate, sexual content, grooming or contact with minors that is inappropriate, scams, requests for passwords or account access, account selling, exploits, stolen or infringing assets, or anything that violates the Roblox Terms of Use or the law. We may remove content and ban accounts at any time.</p><h2>4. Age</h2><p>You must be at least 13. If you are under 18 you need a parent or guardian's permission. Adults must not seek private contact with minors outside the site.</p><h2>5. Payments</h2><p>Payments (Robux, PayPal, Cash App, Venmo or others) happen directly between users and are subject to those services' own rules. Robux transfers may be restricted by Roblox. Use milestones and never pay for work you cannot review.</p><h2>6. Reviews</h2><p>Reviews must be honest and from real interactions. Fake, paid or retaliatory reviews may be removed.</p><h2>7. Roblox</h2><p>Lumi Crate is independent and is not affiliated with, endorsed by or sponsored by Roblox Corporation. Roblox is a trademark of Roblox Corporation.</p><h2>8. Changes and contact</h2><p>We may change these terms. Continued use means acceptance. Report problems with the Report buttons on the site.</p>`);
const privacy = () => legal('Privacy Policy', `<h2>What we store</h2><p>Username, display name, hashed password, Roblox username you enter, bio, skills, payment preferences and handles you choose to add, connections you add, jobs, assets, reviews and messages.</p><h2>Where it is stored</h2><p>Everything is stored on our server (Cloudflare) and sent over HTTPS only. Passwords are never stored in plain text: the server hashes each one with a random salt (PBKDF2-SHA256) and we cannot read it. Your login is kept with a secure, HTTP-only session cookie. If you enter a Roblox username we look up your public Roblox profile and avatar headshot to show on your page.</p><h2>What is public</h2><p>Your display name, username, bio, skills, ratings, reviews, jobs, assets and connections are public. Payment handles are visible only to logged-in users. Messages are visible only to the participants (and may be reviewed if reported).</p><h2>Do not share</h2><p>Do not share your Roblox password, .ROBLOSECURITY cookie, email, phone number, address, school or other private info. Messages are filtered to help block this.</p><h2>Your controls</h2><p>Edit your profile, download your data and delete your account anytime in Settings. Deleting removes your profile, jobs, assets, reviews and messages.</p><h2>Children</h2><p>The site is for ages 13 and up. We do not knowingly collect data from children under 13.</p><h2>Cookies and tracking</h2><p>No advertising or tracking. One strictly necessary session cookie keeps you logged in.</p>`);
const safety = () => legal('Safety Rules', `<ul><li>Never share your password, 2FA codes or .ROBLOSECURITY cookie. Nobody legitimate needs them.</li><li>Use milestones: pay part when part is delivered. Be wary of anyone who demands full payment first.</li><li>Keep chats on Lumi Crate. Be careful when moving to other apps.</li><li>Check the rating. 0 Unrated means no track record yet, not necessarily a bad actor.</li><li>Do not click unknown links. Links are limited to trusted sites for a reason.</li><li>Adults must keep all contact with minors appropriate and public-facing. Grooming, requests for photos or personal info result in an immediate ban and may be reported to authorities.</li><li>Use Report and Block whenever something feels wrong.</li></ul>`);
const nf = () => `<div class="wrap"><section class="card empty"><h2>Page not found</h2><a class="btn" href="#/">Go home</a></section></div>`;

/* ---------- router ---------- */
const routes = [[/^$/, home], [/^jobs$/, jobsPage], [/^job\/(\w+)$/, jobPage], [/^market$/, marketPage], [/^devs$/, devsPage], [/^u\/(\w+)(?:\/(\w+))?$/, profile], [/^signup$/, signup], [/^login$/, login], [/^settings$/, settings], [/^prefs$/, prefsPage], [/^mine$/, minePage], [/^saved$/, savedPage], [/^post-job$/, postJob], [/^sell$/, sell], [/^inbox(?:\/(\w+))?$/, inbox], [/^verify$/, () => '<div class="wrap"><section><div class="card empty"><h2>Your account is verified</h2><a class="btn" href="#/">Back to home</a></div></section></div>'], [/^terms$/, terms], [/^privacy$/, privacy], [/^safety$/, safety]];
function render(keepScroll) {
  const p = location.hash.replace(/^#\/?/, '');
  let out = null;
  const me0 = me();
  if (me0 && (/^(signup|login)$/.test(p))) { location.replace('#/'); return; }
  if (me0 && !me0.verified && !me0.owner && !me0.badge && /^(verify|inbox|post-job|sell|mine|prefs|saved)/.test(p)) {
    out = `<div class="wrap" style="max-width:620px"><section><span class="eyebrow">Last step</span><h1 style="font-size:2rem;margin:8px 0">Verify your Roblox account</h1><p class="mu">Every Lumi Crate account has to prove it owns its Roblox account. It takes about a minute and stops anyone pretending to be you.</p>${verifyBox(me0)}<div class="row" style="margin-top:16px"><a class="btn alt" href="#/">Skip for now and browse</a><button class="btn alt" data-act="logout">Log out</button></div></section></div>`;
  } else
  for (const [re, fn] of routes) { const m = p.match(re); if (m) { out = fn(...m.slice(1)); break; } }
  document.body.classList.toggle('still', !!keepScroll);
  if (me0 && !me0.verified && !me0.owner && !me0.badge && out && !/^verify|^inbox|^post-job|^sell|^mine|^prefs|^saved/.test(p)) out = '<div class="wrap"><div class="card" style="margin-top:14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><span>Your Roblox account is not verified yet. You cannot message or post until it is.</span><a class="btn sm right" href="#/verify">Verify now</a></div></div>' + out;
  $('#app').innerHTML = out ?? nf();
  chrome();
  if (!keepScroll) window.scrollTo(0, 0);
  const t = $('#thread'); if (t) t.scrollTop = t.scrollHeight;
}

async function markRead(from) { try { await api('read', { from }); await sync(); chrome(); } catch (e) { } }
window.addEventListener('hashchange', () => render());
document.addEventListener('change', e => {
  if (e.target.name !== 'kind') return; const f = e.target.form, rs = e.target.value === 'Revenue share';
  const pl = f.querySelector('[data-pl]'), c = f.querySelector('[data-cur]'), a = f.querySelector('[name=amt]');
  if (pl) pl.textContent = rs ? 'Percentage of revenue (%)' : 'Price'; if (c) c.style.display = rs ? 'none' : ''; if (a) a.max = rs ? 100 : 10000000;
});
document.addEventListener('input', e => {
  const dr = e.target.dataset && e.target.dataset.draft; if (dr) { P.drafts[dr] = e.target.value; if (!e.target.value) delete P.drafts[dr]; try { localStorage.setItem('lc_p', JSON.stringify(P)); } catch (x) { } return; }
  if (e.target.id === 'csearch') { F.chat = e.target.value; const c = $('.convs'); const keep = e.target.selectionStart; render(true); const i = $('#csearch'); if (i) { i.focus(); i.setSelectionRange(keep, keep); } return; }
  const k = e.target.dataset && e.target.dataset.f; if (!k) return;
  const [a, b] = k.split('.'); F[a][b] = e.target.value;
  $('#list').innerHTML = a === 'jobs' ? jobList() : a === 'market' ? assetList() : devList();
});
/* colour wheel */
const wheelHex = (h, s, l) => { const c = hsl2hex(h, 100, l), t = s / 100, g = l / 100 * 255; return '#' + [1, 3, 5].map(i => Math.round((1 - t) * g + t * parseInt(c.slice(i, i + 2), 16)).toString(16).padStart(2, '0')).join(''); };
const wheelSet = (box, h, s, l, fromHex) => {
  const hex = fromHex || wheelHex(h, s, l);
  const [hh, ss, ll] = fromHex ? hex2hsl(fromHex) : [h, s, l];
  box.querySelector('[name=accent]').value = hex;
  const wh = box.querySelector('[data-wh]'); if (document.activeElement !== wh) wh.value = hex;
  box.querySelector('[data-wp]').style.background = hex;
  const k = box.querySelector('.knob'), r = ss / 100 * 50, a = hh * Math.PI / 180;
  k.style.left = (50 + Math.cos(a - Math.PI / 2) * r) + '%'; k.style.top = (50 + Math.sin(a - Math.PI / 2) * r) + '%';
  box.querySelector('[data-wl]').value = Math.round(ll);
  box.querySelector('.wheel').style.setProperty('--wl', Math.round(ll) + '%');
  box._hsl = [hh, ss, ll];
};
function wheelInit() {
  document.querySelectorAll('[data-wheel]').forEach(box => { if (!box._hsl) wheelSet(box, 0, 0, 0, box.querySelector('[name=accent]').value); });
}
const wheelPick = (box, e) => {
  const w = box.querySelector('.wheel'), r = w.getBoundingClientRect(), dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
  const rad = r.width / 2; let h = Math.atan2(dy, dx) * 180 / Math.PI + 90; if (h < 0) h += 360;
  const s = Math.min(100, Math.hypot(dx, dy) / rad * 100);
  wheelSet(box, Math.round(h), Math.round(s), box._hsl ? box._hsl[2] : 50);
};
let wdrag = null;
document.addEventListener('pointerdown', e => { const w = e.target.closest('.wheel'); if (!w) return; wdrag = w.closest('[data-wheel]'); wheelPick(wdrag, e); e.preventDefault(); });
document.addEventListener('pointermove', e => { if (wdrag) wheelPick(wdrag, e); });
document.addEventListener('pointerup', () => { wdrag = null; });
document.addEventListener('input', e => {
  const box = e.target.closest && e.target.closest('[data-wheel]'); if (!box) return;
  if (e.target.matches('[data-wl]')) { const [h, s] = box._hsl; wheelSet(box, h, s, +e.target.value); }
  else if (e.target.matches('[data-wh]') && /^#[0-9a-f]{6}$/i.test(e.target.value)) wheelSet(box, 0, 0, 0, e.target.value.toLowerCase());
});
new MutationObserver(wheelInit).observe(document.getElementById('app') || document.body, { childList: true, subtree: true });

const act = async (fn, okMsg) => { try { const r = await fn(); await sync(); return r; } catch (err) { toast(err.message || 'Something went wrong.'); } };
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const a = b.dataset.act, id = b.dataset.id, m = me();
  if (a === 'copyinvite') { try { await navigator.clipboard.writeText(location.origin); toast('Invite link copied'); } catch { toast('Copy this link: ' + location.origin); } }
  else if (a === 'fav') { P.favs = isFav(id) ? P.favs.filter(x => x !== id) : [...P.favs, id]; savePrefs(); toast(isFav(id) ? 'Saved.' : 'Removed from saved.'); render(true); }
  else if (a === 'copylink') { try { await navigator.clipboard.writeText(location.href); toast('Link copied'); } catch { toast('Copy this link: ' + location.href); } }
  else if (a === 'toggleasset') { if (m) { await act(() => api('toggleasset', { id })); toast('Asset updated.'); render(true); } }
  else if (a === 'unblock') { if (m) { await act(() => api('unblock', { id })); toast('Unblocked.'); render(true); } }
  else if (a === 'readall') { if (m) { await act(() => api('readall')); toast('All messages marked read.'); chrome(); applyPrefs(); } }
  else if (a === 'mute') { P.muted = P.muted.includes(id) ? P.muted.filter(x => x !== id) : [...P.muted, id]; savePrefs(); render(true); }
  else if (a === 'archive') { P.arch = [...new Set([...P.arch, id])]; savePrefs(); toast('Conversation archived. Restore it in Settings.'); location.hash = '#/inbox'; render(); }
  else if (a === 'clrarch') { P.arch = []; savePrefs(); toast('Archived chats restored.'); }
  else if (a === 'logout') { await act(() => api('logout')); location.hash = '#/'; render(); }
  else if (a === 'closejob') { if (m) { await act(() => api('closejob', { id })); toast('Job updated.'); render(true); } }
  else if (a === 'deljob') { if (m && (!P.confirmDel || confirm('Delete this job?'))) { await act(() => api('deljob', { id })); if (!location.hash.startsWith('#/mine')) location.hash = '#/jobs'; render(); } }
  else if (a === 'delasset') { if (m && (!P.confirmDel || confirm('Delete this asset?'))) { await act(() => api('delasset', { id })); render(true); } }
  else if (a === 'block') { if (!m) return toast('Log in first.'); if (confirm("Block this user? You will no longer see each other's messages.")) { await act(() => api('block', { id })); toast('User blocked.'); location.hash = '#/inbox'; render(); } }
  else if (a === 'report') { if (!m) return toast('Log in to report.'); const why = prompt('What is wrong? (short description)'); if (why) { await act(() => api('report', { type: b.dataset.type, id, why: why.slice(0, 300) })); toast('Report sent. Thank you.'); } }
  else if (a === 'staffverify') { if (m && m.owner) { await act(() => api('staffverify', { id, on: !!b.dataset.on })); toast(b.dataset.on ? 'User verified.' : 'Verification removed.'); render(true); } }
  else if (a === 'syncav') { const inp = document.querySelector('[name=roblox]'); await act(() => api('sync', { roblox: inp ? inp.value.trim() : undefined })); toast('Avatar synced.'); render(true); }
  else if (a === 'vcode') { await act(() => api('vcode')); render(true); }
  else if (a === 'vverify') { const r = await act(() => api('vverify', { roblox: (document.getElementById('vrb') || {}).value || '' })); if (r) toast('Roblox account verified.'); render(true); }
  else if (a === 'export') { if (!m) return; const mine = { profile: m, jobs: db.jobs.filter(x => x.by === m.id), assets: db.assets.filter(x => x.by === m.id), reviewsWritten: db.reviews.filter(x => x.by === m.id), reviewsReceived: db.reviews.filter(x => x.to === m.id), messages: db.msgs }; const l = document.createElement('a'); l.href = URL.createObjectURL(new Blob([JSON.stringify(mine, null, 2)], { type: 'application/json' })); l.download = 'lumi-crate-data.json'; l.click(); URL.revokeObjectURL(l.href); }
  else if (a === 'delacct') { if (!m) return; const pw = prompt('Enter your password to permanently delete your account and everything you posted:'); if (pw) { try { await api('delacct', { pw }); await sync(); location.hash = '#/'; render(); toast('Account deleted.'); } catch (err) { toast(err.message); } } }
});
document.addEventListener('click', e => { const c = e.target.closest('[data-ctx]'); if (c) CTX = { to: c.dataset.to, id: c.dataset.ctx }; }, true);
document.addEventListener('keydown', e => {
  const t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) { if (e.key === 'Escape') t.blur(); return; }
  if (e.key === '/') { const i = $('[data-f$=".q"]') || $('#csearch'); if (i) { e.preventDefault(); i.focus(); } return; }
  if (e.key === 'g') { keydown.g = Date.now(); return; }
  if (Date.now() - (keydown.g || 0) < 1200) { const to = { j: '#/jobs', a: '#/market', m: '#/inbox', d: '#/mine', s: '#/prefs' }[e.key]; if (to) location.hash = to; keydown.g = 0; }
});
const keydown = {};
const arr = (fd, k) => fd.getAll(k).map(String);
const parseLinks = s => s.split('\n').map(l => l.split('|').map(x => x.trim())).filter(l => l[0] && l[1]).slice(0, 10).map(l => ({ label: l[0].slice(0, 20), value: l.slice(1).join('|').slice(0, 120) }));
let lastSend = 0, lastText = '';
document.addEventListener('submit', async e => {
  const f = e.target, kind = f.dataset.form; if (!kind) return; e.preventDefault();
  const fd = new FormData(f), m = me(), g = k => String(fd.get(k) || '').trim();
  f.querySelector('.err')?.remove();
  const btn = f.querySelector('button[type=submit],button:not([type])'); if (btn) btn.disabled = true;
  try {
    const profile = () => {
      const skills = arr(fd, 'skills').filter(s => SKILLS.includes(s)); if (!skills.length) { showErr(f, 'Pick at least one skill.'); return null; }
      const links = parseLinks(g('links'));
      for (const l of links) if (/^https?:/i.test(l.value) && !safeUrl(l.value, false)) { showErr(f, 'Connection links must start with https://'); return null; }
      const handles = {}; PAY.forEach(p => { const v = g('h_' + p); if (v) handles[p] = v; });
      if (!guard(f, g('display'), g('bio'), g('links'), ...Object.values(handles))) return null;
      return { display: g('display'), bio: g('bio'), roblox: g('roblox'), accent: g('accent'), avbg: g('avbg'), pat: PATS.includes(g('pat')) ? g('pat') : 'Crate', skills, pay: arr(fd, 'pay').filter(p => PAY.includes(p)), handles, links };
    };
    if (kind === 'signup') {
      const un = g('username');
      if (!/^[A-Za-z0-9_]{3,20}$/.test(un)) return showErr(f, 'Username must be 3-20 letters, numbers or underscores.');
      if (!guard(f, un, g('roblox'))) return;
      const p = profile(); if (!p) return;
      const r = await api('signup', { ...p, username: un, pw: String(fd.get('pw') || ''), tos: !!fd.get('tos'), risk: !!fd.get('risk'), age: !!fd.get('age'), share: !!fd.get('share') });
      await sync(); location.hash = '#/verify'; render(); toast('Welcome! Now verify your Roblox account below.'); setTimeout(() => { const v = $('#verify'); v && v.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 150);
    } else if (kind === 'login') {
      await api('login', { username: g('username'), pw: String(fd.get('pw') || '') }); await sync(); location.hash = '#/'; render();
    } else if (kind === 'settings') {
      if (!m) return; const p = profile(); if (!p) return;
      await api('profile', p); await sync(); location.hash = '#/u/' + m.id; render(); toast('Profile saved.');
    } else if (kind === 'prefs') {
      if (!m) return; await api('prefs', { msg: g('msg'), nolinks: !!fd.get('nolinks'), hideh: !!fd.get('hideh'), status: g('status') }); await sync(); render(true); toast('Privacy settings saved.');
    } else if (kind === 'local') {
      Object.assign(P, { theme: g('theme') || 'sage', size: g('size') || 'm', sort: g('sort') || 'new', motion: !!fd.get('motion'), compact: !!fd.get('compact'), h24: !!fd.get('h24'), hideSample: !!fd.get('hideSample'), confirmDel: !!fd.get('confirmDel') });
      F.jobs.sort = F.market.sort = P.sort; savePrefs(); render(true); toast('Preferences saved.');
    } else if (kind === 'job') {
      if (!m) return; const skills = arr(fd, 'skills').filter(s => SKILLS.includes(s)), pay = arr(fd, 'pay').filter(p => PAY.includes(p));
      if (!skills.length) return showErr(f, 'Pick at least one skill.'); if (!pay.length) return showErr(f, 'Pick at least one payment method.');
      if (!guard(f, g('title'), g('desc'))) return;
      const r = await api('job', { title: g('title'), desc: g('desc'), skills, pay, amt: +g('amt') || 0, cur: g('cur'), kind: g('kind') });
      await sync(); location.hash = '#/job/' + r.id; render(); toast('Job published.');
    } else if (kind === 'asset') {
      if (!m) return; const url = safeUrl(g('url')); if (!url) return showErr(f, 'Link must be https and on a trusted site (Roblox, GitHub, Gumroad, itch.io, Ko-fi, Patreon, Google Drive and similar).');
      if (!guard(f, g('title'), g('desc'))) return;
      await api('asset', { title: g('title'), desc: g('desc'), cat: g('cat'), amt: +g('amt') || 0, cur: g('cur'), url }); await sync(); location.hash = '#/market'; render(); toast('Asset listed.');
    } else if (kind === 'review') {
      if (!m) return; const to = f.dataset.to; if (to === m.id) return;
      if (!guard(f, g('text'))) return;
      await api('review', { to, stars: +g('stars') || 5, text: g('text') }); await sync(); render(true); toast('Review posted.');
    } else if (kind === 'msg') {
      if (!m) return; const to = f.dataset.to, text = g('text'), now = Date.now();
      if (blocked(m.id, to)) return toast('You cannot message this user.');
      if (now - lastSend < 1500) return toast('Slow down a little.');
      if (text === lastText) return toast('Duplicate message blocked.');
      const why = checkText(text, { chat: true });
      if (why) return toast('Message blocked: ' + why);
      lastSend = now; lastText = text;
      await api('msg', { to, text, ctx: CTX && CTX.to === to ? CTX.id : '' }); delete P.drafts[to]; savePrefs(); await sync();
      const top = window.scrollY; render(true); window.scrollTo(0, top);
      const i = $('.compose input'); i && i.focus();
    }
  } catch (err) { showErr(f, err.message || 'Something went wrong. Please try again.'); }
  finally { if (btn) btn.disabled = false; }
});
setInterval(async () => { if (document.hidden || !me() || !location.hash.startsWith('#/inbox')) return; const t = document.activeElement; if (t && t.closest && t.closest('.compose') && t.value) return; try { const n = db.msgs.length; await sync(); if (db.msgs.length !== n) render(true); } catch (e) { } }, 8000);
(async () => { try { await sync(); } catch (e) { } applyPrefs(); render(); })();

import('./qol.js').catch(() => { });
import('./i18n.js').catch(() => { });

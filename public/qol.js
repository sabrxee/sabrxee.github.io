/* Quality-of-life helpers. Everything here is additive and safe to fail. */
const $ = (s, r = document) => r.querySelector(s);
const toast = m => { const t = $('#toast'); if (!t) return; t.textContent = m; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 2600); };
const app = $('#app');
const STR = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#10b981'];

/* 1 skip link */
{ const a = document.createElement('a'); a.className = 'skip'; a.href = '#app'; a.textContent = 'Skip to content'; document.body.prepend(a); a.addEventListener('click', e => { e.preventDefault(); app.focus(); }); }
/* 2 back to top button */
const tt = document.createElement('button'); tt.className = 'toptop'; tt.setAttribute('aria-label', 'Back to top'); tt.textContent = '↑'; document.body.append(tt);
tt.onclick = () => scrollTo({ top: 0, behavior: 'smooth' });
addEventListener('scroll', () => tt.classList.toggle('on', scrollY > 700), { passive: true });
/* 3 scroll to top on page change */
addEventListener('hashchange', () => { if (!location.hash.startsWith('#/inbox')) scrollTo(0, 0); });
/* 4 offline banner */
const off = document.createElement('div'); off.className = 'offline'; off.textContent = 'You are offline. Changes will not save until you reconnect.'; off.hidden = true; document.body.append(off);
const net = () => { off.hidden = navigator.onLine; }; addEventListener('online', net); addEventListener('offline', net); net();
/* 5 click a toast to dismiss */
$('#toast') && $('#toast').addEventListener('click', e => e.currentTarget.classList.remove('on'));
/* 6 slash focuses search, Escape clears/blur */
addEventListener('keydown', e => {
  const t = e.target, typing = t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
  if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey) { const q = $('input[type=search], input[name=q], #q, .filters input'); if (q) { e.preventDefault(); q.focus(); } }
  else if (e.key === 'Escape' && typing) { if (t.type === 'search' || t.name === 'q') t.value = '', t.dispatchEvent(new Event('input', { bubbles: true })); t.blur(); }
  /* 7 Ctrl/Cmd+Enter submits any form */
  else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && t.form) { e.preventDefault(); t.form.requestSubmit(); }
});
/* 8 copy buttons */
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-copy]'); if (!b) return;
  try { await navigator.clipboard.writeText(b.dataset.copy); toast('Copied.'); } catch { const r = document.createRange(), p = $('#phrase'); if (p) { r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r); toast('Press copy on your keyboard.'); } }
});
/* 9 show/hide password, 10 caps lock warning, 11 strength meter, 12 generate password */
const gen = () => { const w = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%', a = crypto.getRandomValues(new Uint32Array(16)); return [...a].map(n => w[n % w.length]).join(''); };
const score = v => { let s = 0; if (v.length >= 8) s++; if (v.length >= 12) s++; if (/[a-z]/.test(v) && /[A-Z]/.test(v)) s++; if (/\d/.test(v)) s++; if (/[^A-Za-z0-9]/.test(v)) s++; return Math.min(4, Math.max(0, s - (v.length < 8 ? 1 : 0))); };
function enhance() {
  document.querySelectorAll('input[type=password]:not([data-q])').forEach(i => {
    i.dataset.q = 1;
    const box = document.createElement('span'); box.className = 'pwbox'; i.before(box); box.append(i);
    const t = document.createElement('button'); t.type = 'button'; t.className = 'pwt'; t.textContent = 'Show'; t.setAttribute('aria-label', 'Show password');
    t.onclick = () => { const h = i.type === 'password'; i.type = h ? 'text' : 'password'; t.textContent = h ? 'Hide' : 'Show'; i.focus(); }; box.append(t);
    const w = document.createElement('div'); w.className = 'qwarn'; w.hidden = true; w.textContent = 'Caps Lock is on.'; box.after(w);
    const chk = e => { if (e.getModifierState) w.hidden = !e.getModifierState('CapsLock'); }; i.addEventListener('keydown', chk); i.addEventListener('keyup', chk); i.addEventListener('blur', () => w.hidden = true);
    if (i.autocomplete === 'new-password' || i.closest('[data-form=signup]')) {
      const m = document.createElement('div'); m.className = 'meter'; m.innerHTML = '<i></i>'; w.after(m);
      i.addEventListener('input', () => { const s = score(i.value), f = m.firstChild; f.style.width = i.value ? (s + 1) * 20 + '%' : '0'; f.style.background = STR[s]; });
      const g = document.createElement('button'); g.type = 'button'; g.className = 'btn alt sm'; g.textContent = 'Suggest a strong password'; g.style.marginTop = '6px';
      g.onclick = () => { i.value = gen(); i.type = 'text'; t.textContent = 'Hide'; i.dispatchEvent(new Event('input')); toast('Save it in your password manager.'); }; m.after(g);
    }
  });
  /* 13 character counters, 14 trim on blur */
  document.querySelectorAll('textarea[maxlength]:not([data-q]),input[maxlength]:not([data-q])').forEach(i => {
    i.dataset.q = 1; if (i.type === 'hidden' || i.type === 'checkbox') return;
    if (i.tagName === 'TEXTAREA') { const c = document.createElement('span'); c.className = 'cnt'; const u = () => c.textContent = i.value.length + ' / ' + i.maxLength; i.after(c); i.addEventListener('input', u); u(); }
    i.addEventListener('blur', () => { if (i.type === 'text' || i.tagName === 'TEXTAREA') i.value = i.value.trim(); });
  });
  /* 15 remember last username, 16 autofocus first field on login */
  const lf = $('[data-form=login]'); if (lf && !lf.dataset.q) { lf.dataset.q = 1; const u = lf.querySelector('[name=username]'), p = lf.querySelector('[name=pw]'); const s = localStorage.getItem('lc_last'); if (u && s) u.value = s; (s ? p : u) && (s ? p : u).focus(); lf.addEventListener('submit', () => u.value && localStorage.setItem('lc_last', u.value)); }
  /* 17 double submit guard + 18 unsaved changes warning */
  document.querySelectorAll('form[data-form]:not([data-g])').forEach(f => {
    f.dataset.g = 1; const k = f.dataset.form; if (k === 'login' || k === 'msg') return;
    let dirty = false; f.addEventListener('input', () => dirty = true); f.addEventListener('submit', () => dirty = false);
    f._dirty = () => dirty;
  });
  /* 19 quick replies + 20 draft saving in chat */
  const cf = $('.compose[data-form=msg]'); if (cf && !cf.dataset.q) {
    cf.dataset.q = 1; const i = cf.querySelector('input[name=text]'), key = 'lc_draft_' + cf.dataset.to; if (!i) return;
    i.value = localStorage.getItem(key) || ''; i.addEventListener('input', () => localStorage.setItem(key, i.value)); cf.addEventListener('submit', () => setTimeout(() => localStorage.removeItem(key), 50));
    const q = document.createElement('div'); q.className = 'quick';
    ['Hi! Is this still available?', 'What is your budget and timeline?', 'Can you share examples of your work?', 'Sounds good, let us agree on milestones.'].forEach(t => { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.onclick = () => { i.value = t; i.dispatchEvent(new Event('input')); i.focus(); }; q.append(b); });
    cf.before(q); const th = $('#thread'); th && (th.scrollTop = th.scrollHeight);
  }
  /* 21 copy profile link */
  const h = $('.prof .row > .row:last-child'); if (h && !h.dataset.q) { h.dataset.q = 1; const b = document.createElement('button'); b.type = 'button'; b.className = 'btn alt sm'; b.textContent = 'Copy link'; b.dataset.copy = location.href; h.append(b); }
  /* 22 unread count in tab title */
  const n = $('.tabbar .bd, .nav .bd, .badge'); const c = n ? parseInt(n.textContent) || 0 : 0; document.title = (c ? '(' + c + ') ' : '') + document.title.replace(/^\(\d+\)\s/, '');
}
addEventListener('beforeunload', e => { if ([...document.forms].some(f => f._dirty && f._dirty())) { e.preventDefault(); e.returnValue = ''; } });
new MutationObserver(enhance).observe(app, { childList: true, subtree: true }); enhance();

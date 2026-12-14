/* Shared by the browser app and the Worker so the server enforces the same rules. */
const SKILLS = ['Scripting (Luau)', '3D Modeling', 'Building', 'UI/UX Design', 'Animation', 'VFX', 'Music and SFX', 'Game Design', 'Terrain', 'Clothing and UGC', 'Thumbnails and GFX', 'Rigging', 'QA Testing', 'Community Management', 'Marketing'];
const PAY = ['Robux', 'PayPal', 'Cash App', 'Venmo', 'Other'];
const PATS = ['Crate', 'Dots', 'Stripes', 'Glow'];
const LINK_OK = ['roblox.com', 'github.com', 'gumroad.com', 'itch.io', 'ko-fi.com', 'patreon.com', 'payhip.com', 'discord.com', 'discord.gg', 'drive.google.com', 'dropbox.com', 'youtube.com', 'youtu.be', 'imgur.com', 'sketchfab.com', 'paypal.me', 'cash.app', 'x.com', 'twitter.com', 'artstation.com', 'behance.net', 'devforum.roblox.com'];
function safeUrl(u, strict = true) {
  try { const x = new URL(String(u).trim()); if (x.protocol !== 'https:' || x.username || x.password) return null; const h = x.hostname.toLowerCase(); if (strict && !LINK_OK.some(d => h === d || h.endsWith('.' + d))) return null; return x.href; } catch (e) { return null; }
}
const r13 = s => s.replace(/[a-z]/g, c => String.fromCharCode((c.charCodeAt(0) - 97 + 13) % 26 + 97));
/* Word lists are stored lightly encoded so the source is not full of slurs. */
const SUB = ['ovgpu','shpx','avttre','avttn','avtt','avtre','snttbg','sntbg','ergneq','zbgures','zvreqn','craqrwb','pnoeba','chgnva','pbaaneq','raphyr','raphyre','fpurvffr','nefpuybpu','uherafbua','jvpufre','pnenyub','inssnaphyb','fgebamb','chggnan','oylng','oylnq','cvmqn','fvxgve','bebfch','sbgmr','fpuynzcr','fnybcr','uvwbqrchgn','uvwhrchgn','svyubqnchgn','znqnepubq','ourapubq','orurapubq','puhgvln','oubfqv','funezbhgn','funezhgn'].map(r13);
const TOK = ['fuvg','phag','qvpx','chffl','juber','fyhg','onfgneq','pbpx','nffubyr','cbea','frk','ahqr','ahqrf','ubeal','xlf','avt','avtf','snt','sntf','gneq','qlxr','genaal','pbba','fcvp','puvax','xvxr','tbbx','cnxv','arteb','phz','wvmm','qvyqb','cravf','intvan','oybjwbo','unaqwbo','obbo','obbof','gvgf','gjng','jnax','jnaxre','cevpx','obyybpxf','chgn','chgb','crar','pbab','wbqre','phyb','iretn','zreqr','chgr','svpx','svpxra','nefpu','uher','ahggr','pnmmb','zreqn','svtn','cbeen','ohprgn','sbqn','fhxn','uhl','uhv','nzx','xhg','grevat','ubre','fvx'].map(r13);
const UNI = ['блять','бляд','сука','хуй','хуе','пизд','ебан','ебат','ебл','пидор','мудак','говно','залуп','操你妈','傻逼','他妈的','妈的','씨발','개새끼','병신','くそ'];
const collapse = s => s.replace(/(.)\1+/g, '$1');
const INVIS = /[­͏؜ᅟᅠ឴឵᠋-᠎​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ\u{e0000}-\u{e007f}]/gu;
const HOMO = { 'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'i', 'ї': 'i', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd', 'һ': 'h', 'к': 'k', 'м': 'm', 'н': 'h', 'т': 't', 'в': 'b', 'ɡ': 'g', 'ο': 'o', 'α': 'a', 'ν': 'v', 'τ': 't', 'ι': 'i', 'κ': 'k', 'ρ': 'p', 'υ': 'u', 'ε': 'e', 'η': 'n', 'β': 'b', 'χ': 'x', 'ᴀ': 'a', 'ʙ': 'b', 'ᴄ': 'c', 'ᴅ': 'd', 'ᴇ': 'e', 'ꜰ': 'f', 'ʜ': 'h', 'ɪ': 'i', 'ᴊ': 'j', 'ᴋ': 'k', 'ʟ': 'l', 'ᴍ': 'm', 'ɴ': 'n', 'ᴏ': 'o', 'ᴘ': 'p', 'ʀ': 'r', 'ꜱ': 's', 'ᴛ': 't', 'ᴜ': 'u', 'ᴠ': 'v', 'ᴡ': 'w', 'ʏ': 'y', 'ᴢ': 'z', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ø': 'o', 'đ': 'd', 'ł': 'l', 'ı': 'i' };
const LEET = { '0': 'o', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '9': 'g', '@': 'a', '$': 's', '+': 't', '€': 'e', '£': 'l', '¢': 'c', '§': 's', '(': 'c', '<': 'c', '¡': 'i' };
/* Fold fullwidth, bold, circled, accented, look-alike and invisible characters down to plain text. */
const fold = raw => String(raw || '').normalize('NFKC').replace(INVIS, '');
function clean(t, oneAs) {
  t = t.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
  let o = '';
  for (const ch of t) { const m = HOMO[ch]; if (m) o += m; else if (ch === '1' || ch === '!' || ch === '|') o += oneAs; else o += LEET[ch] || ch; }
  return o;
}
function latinBad(c) {
  const chunks = c.split(/\s+/).map(x => x.replace(/[^a-z]/g, '')).filter(Boolean);
  const hit = w => { const k = collapse(w); return SUB.some(x => w.includes(x) || k.includes(collapse(x))); };
  const exact = w => { const k = collapse(w); return TOK.some(x => collapse(x) === k); };
  for (const w of chunks) if (hit(w) || exact(w)) return true;
  for (const w of c.split(/[^a-z]+/)) if (w && (hit(w) || exact(w))) return true;
  /* letters spread out with spaces: join runs of short pieces */
  for (let i = 0; i < chunks.length; i++) {
    let j = i, j2 = '';
    while (j < chunks.length && chunks[j].length <= 3 && j - i < 8) { j2 += chunks[j]; j++; if (j - i >= 2 && (hit(j2) || exact(j2))) return true; }
  }
  return false;
}
function badLang(t) {
  const uni = t.toLowerCase().replace(/[\s\p{P}\p{S}_]/gu, '');
  if (UNI.some(w => uni.includes(w))) return true;
  return latinBad(clean(t, 'i')) || latinBad(clean(t, 'l'));
}
const DIGITW = /\b(zero|one|two|three|four|five|six|seven|eight|nine|oh)\b/gi;
const SCAM = [/free\s*robux/i, /robux\s*(generator|hack|giveaway)/i, /roblosecurity/i, /\bcookie\b.*(send|give|paste)/i, /(send|give|tell|share).{0,25}(password|passcode|2fa|login code|verification code)/i, /(send|give).{0,20}(robux|money).{0,20}first/i, /gift\s*card/i, /\bbitcoin\b|\bcrypto\b|\bwallet address\b/i, /(guaranteed|100%)\s*(profit|returns?)/i];
const UNSAFE = [/how old are you/i, /\bsend\s*(me\s*)?(a\s*)?(pic|pics|photo|photos|selfie)/i, /\bsnap(chat)?\b/i, /\b(home|street)\s*address\b/i, /kill\s*(your\s*self|yourself)/i, /\bi('| a)?ll\s*(find|kill|hurt)\s*you/i, /don'?t\s*tell\s*(your\s*)?(parents|mom|dad)/i];
function checkText(raw, opt = {}) {
  const text = fold(raw);
  const cl = clean(text, 'i').replace(/\s+/g, ' ');
  if (badLang(text)) return 'Profane, hateful or inappropriate language is not allowed (including disguised spellings).';
  if (SCAM.some(r => r.test(text) || r.test(cl))) return 'That looks like a scam pattern (free Robux, account details, gift cards or crypto). Blocked for safety.';
  if (UNSAFE.some(r => r.test(text) || r.test(cl))) return 'That message includes content we block to protect users, including minors.';
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(text) || /\b\w[\w.-]*\s*[(\[{<]?\s*(at|@)\s*[)\]}>]?\s*\w+\s*[(\[{<]?\s*(dot|\.)\s*[)\]}>]?\s*(com|net|org|co|io|me|gg)\b/i.test(text)) return 'Do not share email addresses. Use Lumi Crate messages.';
  if (/(?:\+?\d[\s().-]?){9,}/.test(text) || (text.match(DIGITW) || []).length >= 7) return 'Do not share phone numbers, card numbers or other long number strings.';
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
export { SKILLS, PAY, PATS, LINK_OK, safeUrl, checkText };

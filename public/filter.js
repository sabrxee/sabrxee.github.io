/* Shared by the browser app and the Worker so the server enforces the same rules. */
const SKILLS = ['Scripting (Luau)', '3D Modeling', 'Building', 'UI/UX Design', 'Animation', 'VFX', 'Music and SFX', 'Game Design', 'Terrain', 'Clothing and UGC', 'Thumbnails and GFX', 'Rigging', 'QA Testing', 'Community Management', 'Marketing'];
const PAY = ['Robux', 'PayPal', 'Cash App', 'Venmo', 'Other'];
const PATS = ['Crate', 'Dots', 'Stripes', 'Glow'];
const LINK_OK = ['roblox.com', 'github.com', 'gumroad.com', 'itch.io', 'ko-fi.com', 'patreon.com', 'payhip.com', 'discord.com', 'discord.gg', 'drive.google.com', 'dropbox.com', 'youtube.com', 'youtu.be', 'imgur.com', 'sketchfab.com', 'paypal.me', 'cash.app', 'x.com', 'twitter.com', 'artstation.com', 'behance.net', 'devforum.roblox.com'];
function safeUrl(u, strict = true) {
  try { const x = new URL(String(u).trim()); if (x.protocol !== 'https:' || x.username || x.password) return null; const h = x.hostname.toLowerCase(); if (strict && !LINK_OK.some(d => h === d || h.endsWith('.' + d))) return null; return x.href; } catch (e) { return null; }
}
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
export { SKILLS, PAY, PATS, LINK_OK, safeUrl, checkText };

(function(){
  /* never run inside another page, where it could be dressed up as something else */
  if (window.top !== window.self) return document.body.replaceChildren('Open the menu editor on its own page.');

  const OWNER = 'BrandonWilliamBridges', REPO = 'vivero-rosas', BRANCH = 'main';
  const MENU_PATH = 'docs/menu.json', STORE_KEY = 'vr-admin';
  const API = 'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/';
  const $ = id => document.getElementById(id);
  let token = null, data = null, dirty = false;
  let sha = null, base = ''; /* the menu file as last opened or saved: its version at GitHub, and its contents */

  /* ---------- small helpers ---------- */
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = u8 => btoa(String.fromCharCode(...u8));
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const b64utf8 = s => b64(enc.encode(s));
  const unb64utf8 = s => dec.decode(unb64(s.replace(/\n/g, '')));
  const esc = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const msg = (el, text, cls) => { el.textContent = text; el.className = 'msg ' + (cls || ''); };
  const store = {
    get(){ try{ return JSON.parse(localStorage.getItem(STORE_KEY) || 'null') }catch(e){ return null } },
    set(v){ try{ localStorage.setItem(STORE_KEY, JSON.stringify(v)); return true }catch(e){ return false } },
    clear(){ try{ localStorage.removeItem(STORE_KEY) }catch(e){} }
  };

  /* ---------- the access key lives only in this browser, encrypted with the admin password ---------- */
  const ITER = 600000; /* rounds of PBKDF2 for new locks; older locks keep their own number until the next login */
  async function deriveKey(pw, salt, iter){
    const base = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({name:'PBKDF2', salt, iterations: iter, hash:'SHA-256'}, base, {name:'AES-GCM', length:256}, false, ['encrypt','decrypt']);
  }
  async function lock(pw, secret){
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(pw, salt, ITER);
    const ct = new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM', iv}, key, enc.encode(secret)));
    return {v:1, iter: ITER, salt:b64(salt), iv:b64(iv), ct:b64(ct)};
  }
  async function unlock(pw, box){
    const key = await deriveKey(pw, unb64(box.salt), box.iter);
    return dec.decode(await crypto.subtle.decrypt({name:'AES-GCM', iv: unb64(box.iv)}, key, unb64(box.ct)));
  }

  /* ---------- GitHub contents API ---------- */
  async function gh(path, opts){
    let r;
    try{
      r = await fetch(API + path + (opts ? '' : '?ref=' + BRANCH + '&t=' + Date.now()), Object.assign({
        headers: {'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'},
        signal: AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined
      }, opts || {}));
    }catch(e){ throw trouble(0) }
    if (!r.ok) throw trouble(r.status, !!opts, await r.text().catch(() => ''));
    return r.json();
  }
  /* GitHub's answers in plain words */
  function trouble(status, writing, text){
    return Object.assign(new Error(
      !status ? 'GitHub did not answer. Check your internet connection and try again.' :
      status === 401 ? 'GitHub does not accept this access key. It may have expired. Set this device up again with a new key.' :
      /rate limit/i.test(text) ? 'GitHub is asking for a pause. Wait a few minutes and try again.' :
      writing && (status === 403 || status === 404) ? 'This access key can open the menu but not change it. It needs the permission "Contents: Read and write".' :
      status === 404 ? 'GitHub cannot find the menu file, so there is nothing to edit.' :
      status === 409 ? 'Someone else is saving at the same moment. Try again.' :
      status >= 500 ? 'GitHub is having a problem. Try again in a few minutes.' :
      'GitHub answered with an error (' + status + '): ' + text.slice(0, 200)), {status});
  }
  async function readMenu(){
    const f = await gh(MENU_PATH);
    try{ return {sha: f.sha, data: shape(JSON.parse(unb64utf8(f.content)))} }
    catch(e){ throw new Error('The menu file is damaged and cannot be opened here. Someone has to repair docs/menu.json on GitHub first.') }
  }
  async function writeMenu(d, from){
    const j = await gh(MENU_PATH, {method:'PUT', body: JSON.stringify({message:'Menu update from admin', content: b64utf8(JSON.stringify(d, null, 2) + '\n'), branch: BRANCH, sha: from})});
    return j.content.sha;
  }

  /* ---------- boot: set up this device, or log in ---------- */
  function boot(){
    const box = store.get();
    $('setup').hidden = !!box; $('login').hidden = !box;
    if (box) setTimeout(() => $('liPw').focus(), 50);
  }

  $('setupForm').addEventListener('submit', async e => {
    e.preventDefault();
    const tok = $('suToken').value.trim(), pw = $('suPw').value, pw2 = $('suPw2').value, m = $('suMsg');
    if (tok.startsWith('ghp_')) return msg(m, 'This is the older kind of key, which opens everything in the account. Make a fine-grained key instead: the steps are below.', 'err');
    if (!tok.startsWith('github_pat_')) return msg(m, 'That does not look like a GitHub access key. It starts with github_pat_.', 'err');
    if (pw.length < 8) return msg(m, 'Use a password of at least 8 characters.', 'err');
    if (pw !== pw2) return msg(m, 'The passwords do not match.', 'err');
    $('suBtn').disabled = true; msg(m, 'Checking the key with GitHub…');
    try{
      token = tok;
      await openEditor();
      if (!store.set(await lock(pw, tok))) $('saveSt').textContent = 'This browser did not keep the key. Next time you will have to paste it again.';
      $('setupForm').reset(); msg(m, ''); /* nothing secret stays in the page */
    }catch(e){ token = null; msg(m, e.message, 'err'); }
    $('suBtn').disabled = false;
  });

  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const box = store.get(), pw = $('liPw').value, m = $('liMsg'); if (!box) return boot();
    $('liBtn').disabled = true; msg(m, 'Checking…');
    try{
      token = await unlock(pw, box);
      await openEditor();
      if (box.iter < ITER) store.set(await lock(pw, token));
      $('loginForm').reset(); msg(m, '');
    }catch(e){
      token = null;
      msg(m, e.name === 'OperationError' ? 'Wrong password.' : e.message, 'err');
    }
    $('liBtn').disabled = false;
  });
  $('resetBtn').addEventListener('click', () => {
    if (!confirm('This forgets the access key saved on this device. You will need to paste the key again. Continue?')) return;
    store.clear(); token = null; boot();
  });

  $('logoutBtn').addEventListener('click', () => {
    if (dirty && !confirm('Log out and throw away your unsaved changes?')) return;
    dirty = false; token = null; location.reload();
  });
  $('pwBtn').addEventListener('click', () => { $('pwForm').reset(); msg($('pwMsg'), ''); $('pwDlg').showModal(); });
  $('pwCancel').addEventListener('click', () => $('pwDlg').close());
  $('pwForm').addEventListener('submit', async e => {
    e.preventDefault();
    const pw = $('pwNew').value, m = $('pwMsg');
    if (pw.length < 8) return msg(m, 'Use at least 8 characters.', 'err');
    if (pw !== $('pwNew2').value) return msg(m, 'The passwords do not match.', 'err');
    if (!store.set(await lock(pw, token))) return msg(m, 'This browser does not let the page save it. The password has not changed.', 'err');
    $('pwForm').reset(); $('pwDlg').close(); $('saveSt').textContent = 'Password changed on this device.';
  });

  /* ---------- editor ---------- */
  /* every part is there, even in an older or hand-made file */
  function shape(d){
    if (!Array.isArray(d.menu)) throw new Error('no menu');
    ['combos','carnes','breakfast'].forEach(k => { d[k] = d[k] || [] });
    d.catering = Object.assign({note_en:'', note_es:''}, d.catering); d.catering.items = d.catering.items || [];
    d.info = Object.assign({}, d.info); d.info.week = Object.assign({}, d.info.week);
    Object.keys(d.info.week).forEach(k => { d.info.week[k] = String(d.info.week[k] || '') });
    return d;
  }
  async function openEditor(){
    const f = await readMenu();
    data = f.data; sha = f.sha; base = JSON.stringify(neat(data));
    $('setup').hidden = true; $('login').hidden = true;
    $('editor').hidden = false; $('savebar').hidden = false; $('logoutBtn').hidden = false; $('pwBtn').hidden = false;
    render(); setDirty(false);
  }

  function setDirty(v){
    dirty = v;
    $('saveSt').innerHTML = v ? '<span class="dot"></span>Unsaved changes' : 'All changes saved';
    $('saveBtn').disabled = !v;
  }

  function itemCard(list, i, kind){
    const m = list[i], priced = kind !== 'breakfast', name = esc(m.en || 'item ' + (i + 1));
    return '<div class="card item" data-kind="' + kind + '" data-i="' + i + '">' +
      '<span class="n full">' + (i + 1) + '</span>' +
      '<label>Name (English)<input data-f="en" value="' + esc(m.en) + '"></label>' +
      '<label>Name (Spanish)<input data-f="es" value="' + esc(m.es) + '"></label>' +
      (priced ? '<label>Description (English)<input data-f="xen" value="' + esc(m.xen) + '"></label>' +
                '<label>Description (Spanish)<input data-f="xes" value="' + esc(m.xes) + '"></label>' : '') +
      '<div class="row">' +
      '<label class="price">Price' + (priced ? '' : ' (optional)') + '<input data-f="p" value="' + esc(m.p) + '"' + (priced ? ' placeholder="$12"' : '') + '></label>' +
      (kind === 'menu' ? '<label class="ck"><input type="checkbox" data-f="u"' + (m.u ? ' checked' : '') + '> each</label>' : '') +
      '<span class="sp"></span>' +
      '<button class="btn ic" data-act="up" title="Move up" aria-label="Move ' + name + ' up">↑</button>' +
      '<button class="btn ic" data-act="down" title="Move down" aria-label="Move ' + name + ' down">↓</button>' +
      '<button class="btn ic" data-act="del" title="Delete" aria-label="Delete ' + name + '">✕</button>' +
      '</div></div>';
  }
  const lists = { menu: () => data.menu, combos: () => data.combos, breakfast: () => data.breakfast, catering: () => data.catering.items };
  const holders = { menu: 'menuList', combos: 'combosList', breakfast: 'breakfastList', catering: 'cateringList' };
  /* plain fields: the box on the page, and where its text is kept */
  const FIELDS = { catEn: ['catering','note_en'], catEs: ['catering','note_es'], infoPhone: ['info','phone'], infoHoursEn: ['info','hours_en'], infoHoursEs: ['info','hours_es'], infoBack: ['info','back'],
    infoMaps: ['info','maps'], infoReview: ['info','review'], infoInstagram: ['info','instagram'], infoFacebook: ['info','facebook'], infoTiktok: ['info','tiktok'], infoDoordash: ['info','doordash'] };

  /* hours: info.week holds "06:30-20:30" for each open day; a day that is not there is closed */
  const DAYS = {mon:'Monday', tue:'Tuesday', wed:'Wednesday', thu:'Thursday', fri:'Friday', sat:'Saturday', sun:'Sunday'};
  const whole = v => /^\d\d:\d\d-\d\d:\d\d$/.test(v || '');
  function dayRow(d){
    const v = data.info.week[d], [o, c] = (v || '').split('-'), n = DAYS[d];
    return '<div class="day" data-day="' + d + '"><label class="ck"><input type="checkbox" data-w="on"' + (v ? ' checked' : '') + '> <span>' + n.slice(0, 3) + '<i>' + n.slice(3) + '</i></span></label>' +
      (v ? '<input type="time" data-w="o" value="' + esc(o) + '" aria-label="' + n + ' opens at"> to <input type="time" data-w="c" value="' + esc(c) + '" aria-label="' + n + ' closes at">' : '<span class="hint">Closed</span>') + '</div>';
  }

  function render(){
    Object.keys(lists).forEach(k => {
      const l = lists[k]();
      $(holders[k]).innerHTML = l.length ? l.map((_, i) => itemCard(l, i, k)).join('') : '<p class="hint" style="margin-top:10px">Nothing here yet.</p>';
    });
    $('carnesList').innerHTML = data.carnes.map((c, i) => '<span class="chip">' + esc(c) + '<button data-carne="' + i + '" title="Remove" aria-label="Remove ' + esc(c) + '">×</button></span>').join('') || '<p class="hint">No carnes listed.</p>';
    Object.keys(FIELDS).forEach(id => { const [part, k] = FIELDS[id]; $(id).value = data[part][k] || ''; });
    $('weekList').innerHTML = Object.keys(DAYS).map(dayRow).join('');
  }

  document.addEventListener('input', e => {
    const card = e.target.closest('.item[data-kind]');
    if (card){
      const l = lists[card.dataset.kind](), m = l[+card.dataset.i], f = e.target.dataset.f;
      if (!f) return;
      if (f === 'u') m.u = e.target.checked; else m[f] = e.target.value;
      setDirty(true); return;
    }
    if (FIELDS[e.target.id]){ const [part, k] = FIELDS[e.target.id]; data[part][k] = e.target.value; setDirty(true); return; }
    const row = e.target.closest('.day');
    if (row){
      const w = data.info.week, d = row.dataset.day, box = q => row.querySelector('[data-w="' + q + '"]');
      if (e.target.dataset.w !== 'on') w[d] = box('o').value + '-' + box('c').value;
      else{ /* a day just ticked starts with the hours of the open day before it */
        const all = Object.keys(DAYS), before = all.slice(0, all.indexOf(d)).reverse().concat(all).map(k => w[k]).find(whole);
        if (e.target.checked) w[d] = before || '-'; else delete w[d];
        row.outerHTML = dayRow(d); document.querySelector('[data-day="' + d + '"] input').focus();
      }
      setDirty(true);
    }
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.add){
      const l = lists[b.dataset.add]();
      l.push(b.dataset.add === 'breakfast' ? {en:'', es:''} : {en:'', es:'', xen:'', xes:'', p:''});
      render(); setDirty(true);
      const cards = $(holders[b.dataset.add]).querySelectorAll('.item'); const last = cards[cards.length - 1];
      if (last){ last.scrollIntoView({behavior:'smooth', block:'center'}); last.querySelector('input').focus(); }
      return;
    }
    if (b.dataset.carne !== undefined){ data.carnes.splice(+b.dataset.carne, 1); render(); setDirty(true); $('carneNew').focus(); return; }
    if (b.id === 'carneAdd'){
      const v = $('carneNew').value.trim(); if (!v) return;
      data.carnes.push(v); $('carneNew').value = ''; render(); setDirty(true); return;
    }
    const card = b.closest('.item[data-kind]'); if (!card || !b.dataset.act) return;
    const kind = card.dataset.kind, act = b.dataset.act, l = lists[kind](), i = +card.dataset.i;
    let to = i; /* where the keyboard goes next: with the item that moved, or to the one after a deleted item */
    if (act === 'del'){ if (!confirm('Delete "' + (l[i].en || 'this item') + '"?')) return; l.splice(i, 1); to = Math.min(i, l.length - 1); }
    else{ to = i + (act === 'up' ? -1 : 1); if (!l[to]) return; [l[to], l[i]] = [l[i], l[to]]; }
    render(); setDirty(true);
    ($(holders[kind]).querySelector('[data-i="' + to + '"] [data-act="' + act + '"]') || document.querySelector('[data-add="' + kind + '"]')).focus();
  });
  $('carneNew').addEventListener('keydown', e => { if (e.key === 'Enter'){ e.preventDefault(); $('carneAdd').click(); } });

  $('reloadBtn').addEventListener('click', async () => {
    if (dirty && !confirm('Throw away your unsaved changes?')) return;
    try{ await openEditor(); }catch(e){ $('saveSt').textContent = 'Nothing was thrown away. ' + e.message; }
  });

  /* what gets saved: trimmed, a plain number as a price (2.5 becomes $2.50), Spanish filled in from English. Anything this editor does not know about stays as it was. */
  function neat(d){
    const clean = v => String(v == null ? '' : v).trim(), today = new Date().toLocaleDateString('en-CA'); /* like 2027-01-04 */
    const price = v => clean(v).replace(/^\d+(\.\d\d?)?$/, '$$$&').replace(/^\$\d+\.\d$/, '$&0');
    const item = m => { const o = Object.assign({}, m, {en: clean(m.en), es: clean(m.es) || clean(m.en)});
      if ('p' in m){ o.xen = clean(m.xen); o.xes = clean(m.xes) || clean(m.xen); o.p = price(m.p); if (!m.u) delete o.u; }
      return o; };
    const bfast = m => { const o = Object.assign({}, m, {en: clean(m.en), es: clean(m.es) || clean(m.en), p: price(m.p)}); if (!o.p) delete o.p; return o; }; /* no price: only the name shows */
    const link = v => clean(v).replace(/^(?!https?:)(?=[\w-]+(\.[\w-]+)+\/)/i, 'https://');
    const i = d.info, ph = clean(i.phone).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''), week = {};
    Object.keys(DAYS).forEach(k => { if (i.week[k]) week[k] = i.week[k] });
    return Object.assign({}, d, {
      menu: d.menu.map(item), combos: d.combos.map(item), carnes: d.carnes.map(clean).filter(Boolean), breakfast: d.breakfast.map(bfast),
      catering: Object.assign({}, d.catering, {note_en: clean(d.catering.note_en), note_es: clean(d.catering.note_es), items: d.catering.items.map(item)}),
      info: Object.assign({}, i, {phone: ph.length === 10 ? ph.slice(0,3) + '-' + ph.slice(3,6) + '-' + ph.slice(6) : clean(i.phone), hours_en: clean(i.hours_en), hours_es: clean(i.hours_es),
        week, back: clean(i.back) > today ? clean(i.back) : '', maps: link(i.maps), review: link(i.review),
        instagram: clean(i.instagram), facebook: clean(i.facebook), tiktok: clean(i.tiktok), doordash: clean(i.doordash)})
    });
  }
  function problems(d){
    const out = [], names = {menu:'Menu item', combos:'Lunch combo', catering:'Catering package', breakfast:'Breakfast taco'}, i = d.info;
    Object.keys(names).forEach(k => (k === 'catering' ? d.catering.items : d[k]).forEach((m, n) => {
      if (!m.en) out.push(names[k] + ' ' + (n + 1) + ' has no English name');
      if (k !== 'breakfast' && !m.p) out.push((m.en || names[k] + ' ' + (n + 1)) + ' has no price');
    }));
    if (i.phone && !/^\d{3}-\d{3}-\d{4}$/.test(i.phone)) out.push('The phone number should have 10 digits (area code + number)');
    Object.keys(i.week).forEach(k => { const [o, c] = i.week[k].split('-');
      if (!whole(i.week[k])) out.push(DAYS[k] + ' needs an opening and a closing time'); else if (o === c) out.push(DAYS[k] + ' opens and closes at the same time'); });
    if (i.back && Date.parse(i.back) - Date.now() > 100 * 864e5) out.push('The first day open again is more than three months away. Check the date');
    if (i.maps && !/^https:\/\/\S+$/.test(i.maps)) out.push('The Google Maps link should start with https://');
    if (i.review && !/^https:\/\/\S+$/.test(i.review)) out.push('The Google review link should start with https://');
    return out;
  }
  /* Someone else saved while this editor was open: part by part, keep the side that changed something. "both" names the parts changed by the two of them; there, this editor wins. */
  function merge(was, mine, theirs){
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b), both = new Set(), out = Object.assign({}, theirs, {info: Object.assign({}, theirs.info)});
    const part = (o, a, b, c, k, name) => { if (same(b[k], a[k])) return; if (!same(c[k], a[k]) && !same(c[k], b[k])) both.add(name); o[k] = b[k]; };
    Object.entries({menu:'Menu items', combos:'Lunch combos', carnes:'Carnes', breakfast:'Breakfast tacos', catering:'Catering'}).forEach(([k, name]) => part(out, was, mine, theirs, k, name));
    Object.keys(mine.info).forEach(k => part(out.info, was.info, mine.info, theirs.info, k, 'Phone, hours and links'));
    return {out, both: [...both]};
  }

  $('saveBtn').addEventListener('click', async () => {
    const mine = neat(data), wrong = problems(mine); let out = mine, joined = false;
    if (wrong.length) return alert('Please fix before saving:\n\n• ' + wrong.join('\n• '));
    const wait = v => { $('editor').inert = v; $('saveBtn').disabled = v; $('reloadBtn').disabled = v; }; /* nothing can be typed that the save would miss */
    wait(true); $('saveSt').textContent = 'Saving…';
    try{
      for (let tries = 1; ; tries++){
        try{ sha = await writeMenu(out, sha); break; }
        catch(e){
          if (e.status !== 409 || tries > 3) throw e;
          const now = await readMenu(), theirs = neat(now.data), m = merge(JSON.parse(base), mine, theirs);
          if (m.both.length && !confirm('While you were editing, someone else changed the same part: ' + m.both.join(', ') + '.\n\nOK publishes yours in place of theirs. Cancel publishes nothing.')) throw new Error('To see what they changed, press Discard changes.');
          out = m.out; sha = now.sha; joined = JSON.stringify(out) !== JSON.stringify(mine);
          if (JSON.stringify(out) === JSON.stringify(theirs)) break; /* it is all there already */
          await new Promise(r => setTimeout(r, 500 * (tries - 1)));
        }
      }
      base = JSON.stringify(out); data = shape(JSON.parse(base));
      wait(false); render(); setDirty(false);
      $('saveSt').textContent = 'Saved at ' + new Date().toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) + (joined ? ', together with a change someone else made meanwhile' : '') + '. The site shows it in about a minute.';
    }catch(e){ wait(false); $('saveSt').textContent = 'Not saved. ' + e.message; $('saveBtn').focus(); }
  });

  window.addEventListener('beforeunload', e => { if (dirty){ e.preventDefault(); e.returnValue = ''; } });
  boot();
})();

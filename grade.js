/* Grade 9 / 10 / 11 page. Needs js/data.js (NOTES) and the school server (question sources). */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const enc = encodeURIComponent;
  const fmtSize = b => b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };

  const params = new URLSearchParams(location.search);
  const GRADE = ['9', '10', '11'].includes(params.get('grade')) ? params.get('grade') : null;
  if (!GRADE) { location.replace('/levels.html'); return; }

  const LEVELS = {
    foundation: {name: 'Foundation', msg: 'Build strong basics first: read the short notes, then try the easier practice.'},
    growth:     {name: 'Growth',     msg: 'Strengthen what you know: mix notes with practice and past questions.'},
    excellence: {name: 'Excellence', msg: 'Aim high: challenge yourself with harder questions and full exams.'}
  };
  const LEVEL = LEVELS[params.get('level')] ? params.get('level') : null;
  const qs = '?grade=' + GRADE + (LEVEL ? '&level=' + LEVEL : '');

  /* Edit these lists to match what each grade really studies. */
  const COMMON = ['Mathematics', 'English', 'Physics', 'Chemistry', 'Biology', 'Geography', 'History', 'Civics', 'Economics'];
  const SUBJ = {'9': COMMON, '10': COMMON, '11': COMMON};
  const subjects = SUBJ[GRADE];
  /* Only subjects in the list above (plus "All subjects") are shown, so removed subjects such as ICT stay hidden. */
  const inGrade = s => subjects.includes(s) || s === 'All subjects';
  const AM = typeof SUBJECT_AM !== 'undefined' ? SUBJECT_AM : {};

  /* ---------- header, footer ---------- */
  const NAV = [['#subjects', 'Subjects'], ['#sources', 'Question sources'], ['#notes', 'Short notes'], ['visualizer.html' + qs, 'Visual lab'], ['/levels.html', 'Change grade']];
  $('#site-header').innerHTML = `
    <header class="top"><div class="wrap bar">
      <a class="brand" href="grade.html${qs}">አለታ ህዳሴ <span>Grade ${GRADE}</span></a>
      <button class="menu-btn" aria-expanded="false" aria-controls="nav">Menu</button>
      <nav id="nav" aria-label="Main">
        ${NAV.map(n => `<a href="${n[0]}">${n[1]}</a>`).join('')}
        <a class="back" href="/home.html">School site</a>
      </nav></div></header>`;
  $('#site-footer').innerHTML = `<footer><div class="wrap">አለታ ህዳሴ Grade ${GRADE} study space. Study materials are linked from their original sources. <a href="/home.html">Back to the school website</a></div></footer>`;
  const btn = $('.menu-btn'), nav = $('#nav');
  btn.addEventListener('click', () => btn.setAttribute('aria-expanded', nav.classList.toggle('open')));

  document.title = 'Grade ' + GRADE + ' | አለታ ህዳሴ Prep';
  $('#gh').textContent = 'Grade ' + GRADE + ' study space';
  $('#labdoor').href = 'visualizer.html' + qs;
  if (LEVEL) {
    $('#lvl').hidden = false; $('#lvl').textContent = LEVELS[LEVEL].name + ' path';
    $('#lvlmsg').textContent = LEVELS[LEVEL].msg;
  }
  $('#gswitch').innerHTML = ['9', '10', '11'].map(g =>
    `<a href="grade.html?grade=${g}${LEVEL ? '&level=' + LEVEL : ''}" ${g === GRADE ? 'aria-current="page"' : ''}>Grade ${g}</a>`).join('') +
    '<a href="/levels.html">Change level</a>';

  /* ---------- notes: the grade is read from the title, for example "(G9)" or "(G9-10)" ---------- */
  const TAG = /\s*\(G(\d+)(?:\s*[\u2013\-]\s*(\d+))?\)\s*$/;
  function gradeRange(n) {
    const m = TAG.exec(n.title);
    if (!m) return [12, 12];                 // notes without a tag belong to Grade 12
    const a = +m[1], b = m[2] ? +m[2] : a;
    return [a, b];
  }
  const notes = (typeof NOTES !== 'undefined' ? NOTES : []).map(n => {
    const [a, b] = gradeRange(n);
    return {subject: n.subject, points: n.points || [], title: n.title.replace(TAG, ''), a, b};
  }).filter(n => +GRADE >= n.a && +GRADE <= n.b && inGrade(n.subject));

  /* ---------- question sources from the school server ---------- */
  async function getJSON(url) {
    try { const r = await fetch(url); if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) return null; return await r.json(); }
    catch (e) { return null; }
  }
  let sources = [], serverOk = true;
  const srcCard = r => {
    const url = r.file_url || r.url, isFile = !!r.file_url;
    return `<article class="card">
      <div class="meta"><span class="tag">${esc(r.subject)}</span><span class="tag hot">${esc(r.type)}</span>${r.year ? `<span class="tag date">${esc(r.year)}</span>` : ''}</div>
      <h3>${esc(r.title)}</h3>${r.description ? `<p>${esc(r.description)}</p>` : ''}
      ${url ? (isFile
        ? `<div class="res-actions"><a class="btn" href="${esc(url)}" target="_blank" rel="noopener"><span class="pdf-ic">PDF</span>Open</a><a class="btn alt" href="${esc(url + (url.includes('?') ? '&' : '?') + 'download=1')}">Download${r.file_size ? ' (' + fmtSize(r.file_size) + ')' : ''}</a></div>`
        : `<div class="res-actions"><a class="btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open source</a><span class="host">${esc(hostOf(url))}</span></div>`)
        : `<span class="pending">Link not added yet</span>`}
    </article>`;
  };
  const noteCard = n => `
    <article class="card"><div class="meta"><span class="tag">${esc(n.subject)}</span><span class="tag date">Grade ${n.a === n.b ? n.a : n.a + '\u2013' + n.b}</span></div>
      <h3>${esc(n.title)}</h3><ul>${n.points.map(p => `<li>${esc(p)}</li>`).join('')}</ul></article>`;

  /* ---------- filtering ---------- */
  let subject = subjects.includes(params.get('subject')) ? params.get('subject') : 'All', term = '';
  const chips = $('#chips');
  chips.innerHTML = ['All', ...subjects].map(s => `<button class="chip" data-s="${esc(s)}">${esc(s)}</button>`).join('');

  function draw() {
    chips.querySelectorAll('.chip').forEach(b => b.setAttribute('aria-pressed', b.dataset.s === subject));
    const t = term.trim().toLowerCase();
    const okS = s => subject === 'All' || s === subject || s === 'All subjects';
    const src = sources.filter(r => okS(r.subject) && (!t || (r.title + ' ' + (r.description || '') + ' ' + r.type + ' ' + r.subject + ' ' + (r.year || '')).toLowerCase().includes(t)));
    const nts = notes.filter(n => okS(n.subject) && (!t || (n.title + ' ' + n.points.join(' ') + ' ' + n.subject).toLowerCase().includes(t)));
    $('#slist').innerHTML = src.map(srcCard).join('');
    $('#nlist').innerHTML = nts.map(noteCard).join('');
    $('#scount').textContent = src.length + (src.length === 1 ? ' source' : ' sources');
    $('#ncount').textContent = nts.length + (nts.length === 1 ? ' note' : ' notes');
    const se = $('#sempty'), ne = $('#nempty');
    se.hidden = src.length > 0; ne.hidden = nts.length > 0;
    se.textContent = !serverOk ? 'Question sources could not be loaded. Please try again later.'
      : sources.length ? 'Nothing matches. Try another subject or word.' : 'No question sources have been added for Grade ' + GRADE + ' yet. Check back soon.';
    ne.textContent = notes.length ? 'Nothing matches. Try another subject or word.' : 'No notes have been added for Grade ' + GRADE + ' yet.';
  }
  chips.addEventListener('click', e => { const b = e.target.closest('[data-s]'); if (b) { subject = b.dataset.s; draw(); } });
  $('#q').addEventListener('input', e => { term = e.target.value; draw(); });

  function drawSubjects() {
    const count = (list, s) => list.filter(x => x.subject === s || x.subject === 'All subjects').length;
    $('#streams').innerHTML = `<div class="stream"><h3>Grade ${GRADE} <span>subjects</span></h3><div class="subj-grid">` +
      subjects.map(s => {
        const ns = count(sources, s), nn = count(notes, s);
        return `<div class="subj"><b>${esc(s)} <small>${esc(AM[s] || '')}</small></b>
          <span class="cnt">${ns} ${ns === 1 ? 'question source' : 'question sources'} \u00b7 ${nn} ${nn === 1 ? 'note' : 'notes'}</span>
          <div class="subj-links"><a class="primary" href="#sources" data-go="${esc(s)}">Question sources</a><a href="#notes" data-go="${esc(s)}">Notes</a></div></div>`;
      }).join('') + '</div></div>';
  }
  $('#streams').addEventListener('click', e => {
    const a = e.target.closest('[data-go]'); if (!a) return;
    subject = a.dataset.go; draw();
  });

  draw(); drawSubjects();
  getJSON('/api/grade/resources?grade=' + GRADE).then(rows => {
    if (Array.isArray(rows)) sources = rows.filter(r => inGrade(r.subject)); else serverOk = false;
    drawSubjects(); draw();
  });
})();

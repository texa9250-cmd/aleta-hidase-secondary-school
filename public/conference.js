/* School Conference page: LiveKit voice/video rooms plus SQLite-backed chat and Q&A. */
(function () {
  'use strict';

  var API = '/api/conference';
  var PAGE_SIZE = 12;
  var POLL_MS = 2500;
  var LK = window.LiveKitClient || null;
  var byId = function (id) { return document.getElementById(id); };

  var joinForm = byId('join-form'), joinName = byId('join-name'), joinTeacherCode = byId('join-teacher-code');
  var teacherField = byId('teacher-code-field'), joinMediaOptions = byId('join-media-options');
  var joinMic = byId('join-mic'), joinCam = byId('join-cam'), joinBtn = byId('join-btn'), joinBtnLabel = byId('join-btn-label');
  var joinStatusEl = byId('join-status'), lobby = byId('lobby'), room = byId('room');
  var noticeEl = byId('cf-notice'), roomStatusEl = byId('room-status'), roomDot = document.querySelector('.cf-live-dot');
  var roomMeta = byId('room-meta'), participantCountEl = byId('participant-count');
  var stage = byId('stage'), pager = byId('pager'), pagerPrev = byId('pager-prev'), pagerNext = byId('pager-next'), pagerLabel = byId('pager-label');
  var controls = document.querySelector('.cf-controls');
  var btnMic = byId('btn-mic'), btnCam = byId('btn-cam'), btnHand = byId('btn-hand'), btnLeave = byId('btn-leave');
  var micLabel = byId('mic-label'), camLabel = byId('cam-label'), handLabel = byId('hand-label');
  var roomMsgEl = byId('room-msg'), audioBanner = byId('audio-banner'), audioUnlock = byId('audio-unlock'), partyAudio = byId('party-audio');
  var chatList = byId('chat-list'), qaList = byId('qa-list'), chatEmpty = byId('chat-empty'), qaEmpty = byId('qa-empty');
  var tabChat = byId('tab-chat'), tabQa = byId('tab-qa'), panelChat = byId('panel-chat'), panelQa = byId('panel-qa');
  var composer = byId('composer'), composerInput = byId('composer-input'), composerBtn = byId('composer-btn'), composerHintEl = byId('composer-hint');
  var replyBanner = byId('reply-banner'), replyText = byId('reply-text'), replyCancel = byId('reply-cancel');

  var lang = 'en';
  var noticeState = null;
  var serverStatus = null, statusPromise = null;
  var joining = false, joinStatusState = null;
  var session = null, sessionSeq = 0;
  var liveKit = null, peers = new Map(), speakingIds = new Set(), tileEls = new Map();
  var blockedAudio = new Set(), page = 0;
  var uiStatus = 'idle', roomMessage = null;
  var messages = new Map(), lastMessageId = 0, pollTimer = null;
  var currentTab = 'chat', replyTarget = null, sending = false, composerHintState = null;

  /* ---------- bilingual text ---------- */
  function t(en, am) { return lang === 'am' ? (am || en) : en; }

  function applyLanguage() {
    var am = lang === 'am';
    document.documentElement.lang = am ? 'am' : 'en';
    document.querySelectorAll('[data-en]').forEach(function (el) {
      var v = am ? (el.getAttribute('data-am') || el.getAttribute('data-en')) : el.getAttribute('data-en');
      if (el.tagName === 'META') el.setAttribute('content', v);
      else el.textContent = v;
    });
    document.querySelectorAll('[data-en-placeholder]').forEach(function (el) {
      el.setAttribute('placeholder', am
        ? (el.getAttribute('data-am-placeholder') || el.getAttribute('data-en-placeholder'))
        : el.getAttribute('data-en-placeholder'));
    });
    document.querySelectorAll('[data-en-aria-label]').forEach(function (el) {
      el.setAttribute('aria-label', am
        ? (el.getAttribute('data-am-aria-label') || el.getAttribute('data-en-aria-label'))
        : el.getAttribute('data-en-aria-label'));
    });
    document.querySelectorAll('.cf-lang-btn').forEach(function (b) {
      b.setAttribute('aria-pressed', String((b.getAttribute('data-set-lang') === 'am') === am));
    });
    renderNotice();
    renderJoinStatus();
    renderJoinButton();
    renderRoomStatus();
    renderRoomMessage();
    renderMessages(false);
    renderReplyBanner();
    renderComposerHint();
    renderComposer();
    updateControls();
    renderTiles();
  }

  function setLanguage(next, persist) {
    lang = next === 'am' ? 'am' : 'en';
    if (persist) {
      try { localStorage.setItem('site_lang', lang); localStorage.setItem('lv_lang', lang); } catch (e) {}
    }
    applyLanguage();
    if (persist) {
      try { window.dispatchEvent(new CustomEvent('site-language-change', { detail: { language: lang } })); } catch (e) {}
    }
  }

  document.querySelectorAll('.cf-lang-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      var next = b.getAttribute('data-set-lang') === 'am' ? 'am' : 'en';
      if (next !== lang) setLanguage(next, true);
    });
  });
  window.addEventListener('site-language-change', function (e) {
    var next = e && e.detail && e.detail.language === 'am' ? 'am' : 'en';
    if (next !== lang) { lang = next; applyLanguage(); }
  });

  /* ---------- notices and status lines ---------- */
  function showNotice(type, en, am) {
    noticeState = en ? { type: type || '', en: en, am: am || en } : null;
    renderNotice();
  }
  function renderNotice() {
    if (!noticeState) { noticeEl.hidden = true; noticeEl.textContent = ''; noticeEl.className = 'cf-notice'; return; }
    noticeEl.hidden = false;
    noticeEl.className = 'cf-notice' + (noticeState.type ? ' ' + noticeState.type : '');
    noticeEl.textContent = t(noticeState.en, noticeState.am);
  }

  function setJoinStatus(en, am, tone) {
    joinStatusState = en ? { en: en, am: am || en, tone: tone || '' } : null;
    renderJoinStatus();
  }
  function renderJoinStatus() {
    if (!joinStatusState) { joinStatusEl.textContent = ''; joinStatusEl.className = 'cf-status'; return; }
    joinStatusEl.textContent = t(joinStatusState.en, joinStatusState.am);
    joinStatusEl.className = 'cf-status' + (joinStatusState.tone ? ' ' + joinStatusState.tone : '');
  }

  var STATUS_TEXT = {
    idle: ['', ''],
    connecting: ['Connecting\u2026', '\u1260\u1218\u1308\u1293\u1298\u1275 \u120b\u12ed\u2026'],
    connected: ['Connected \u00b7 Live voice and video', '\u1270\u1308\u1293\u129d\u1277\u12ed\u120d \u00b7 \u1260\u1240\u1325\u1273 \u12f5\u121d\u133d\u1293 \u126a\u12f2\u12ee'],
    reconnecting: ['Reconnecting\u2026', '\u12a5\u1295\u12f0\u1308\u1293 \u1260\u1218\u1308\u1293\u1298\u1275 \u120b\u12ed\u2026'],
    failed: ['Voice and video unavailable \u2014 chat still works', '\u12f5\u121d\u133d\u1293 \u126a\u12f2\u12ee \u12a0\u12ed\u1308\u129d\u121d \u2014 \u12cd\u12ed\u12ed\u1275 \u130d\u1295 \u12ed\u1230\u122b\u120d'],
    chatOnly: ['Chat & Q&A only \u2014 voice and video are not set up yet', '\u12cd\u12ed\u12ed\u1275\u1293 \u1325\u12eb\u1244 \u1265\u127b \u2014 \u12f5\u121d\u133d\u1293 \u126a\u12f2\u12ee \u1308\u1293 \u12a0\u120d\u1270\u12cb\u1240\u1229\u121d']
  };
  function renderRoomStatus() {
    var pair = STATUS_TEXT[uiStatus] || STATUS_TEXT.idle;
    roomStatusEl.textContent = pair[0] ? t(pair[0], pair[1]) : '';
    if (roomDot) roomDot.classList.toggle('off', uiStatus === 'idle' || uiStatus === 'chatOnly' || uiStatus === 'failed');
  }

  function setRoomMessage(en, am, tone) {
    roomMessage = en ? { en: en, am: am || en, tone: tone || '' } : null;
    renderRoomMessage();
  }
  function renderRoomMessage() {
    if (!roomMessage) { roomMsgEl.textContent = ''; roomMsgEl.className = 'cf-status cf-room-msg'; return; }
    roomMsgEl.textContent = t(roomMessage.en, roomMessage.am);
    roomMsgEl.className = 'cf-status cf-room-msg' + (roomMessage.tone ? ' ' + roomMessage.tone : '');
  }

  /* ---------- server status ---------- */
  function loadStatus() {
    if (statusPromise) return statusPromise;
    statusPromise = fetch(API + '/status', { cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) { serverStatus = { ok: true, configured: Boolean(d && d.configured) }; })
      .catch(function (err) {
        console.warn('[conference] status request failed', err);
        serverStatus = { ok: false, configured: false };
      })
      .then(function () { statusPromise = null; applyServerStatus(); return serverStatus; });
    return statusPromise;
  }

  function mediaAvailable() {
    return Boolean(serverStatus && serverStatus.ok && serverStatus.configured && LK);
  }

  function applyServerStatus() {
    var media = mediaAvailable();
    joinBtnLabel.setAttribute('data-en', media ? 'Join conference' : 'Join chat & Q&A');
    joinBtnLabel.setAttribute('data-am', media ? '\u12ae\u1295\u1348\u1228\u1295\u1231\u1295 \u12ed\u1240\u120b\u1240\u1209' : '\u12e8\u12cd\u12ed\u12ed\u1275\u1293 \u1325\u12eb\u1244 \u12ad\u134d\u120d\u1295 \u12ed\u1240\u120b\u1240\u1209');
    joinMediaOptions.hidden = !media;
    if (!media) { joinMic.checked = false; joinCam.checked = false; }
    if (!serverStatus) { renderJoinButton(); return; }
    if (!serverStatus.ok) {
      showNotice('bad',
        'Conference is not available right now. Please try again in a moment.',
        '\u12ae\u1295\u1348\u1228\u1295\u1235 \u12a0\u1201\u1295 \u12a0\u12ed\u1308\u129d\u121d\u1362 \u12a5\u1263\u12ad\u12ce \u1275\u1295\u123d \u1246\u12ed\u1270\u12cd \u12a5\u1295\u12f0\u1308\u1293 \u12ed\u121e\u12ad\u1229\u1362');
    } else if (!serverStatus.configured) {
      showNotice('warn',
        'Voice and video calls are not set up yet. You can still use chat and Q&A here. Ask the school administrator to add the LiveKit settings.',
        '\u12e8\u12f5\u121d\u133d\u1293 \u126a\u12f2\u12ee \u1325\u122a\u12ce\u127d \u1308\u1293 \u12a0\u120d\u1270\u12cb\u1240\u1229\u121d\u1362 \u12a5\u12da\u1205 \u12cd\u12ed\u12ed\u1275\u1295\u1293 \u1325\u12eb\u1244\u1293 \u1218\u120d\u1235\u1295 \u1218\u1320\u1240\u121d \u12ed\u127d\u120b\u1209\u1362 \u12a0\u1235\u1270\u12f3\u12f3\u122a\u12cd \u12e8LiveKit \u1245\u1295\u1265\u122e\u127d\u1295 \u12a5\u1295\u12f2\u12eb\u12ad\u120d \u12ed\u1320\u12ed\u1241\u1362');
    } else if (!LK) {
      showNotice('warn',
        'Voice and video could not load in this browser. You can still use chat and Q&A.',
        '\u1260\u12da\u1205 \u12a0\u123b\u123d \u12cd\u1235\u1275 \u12f5\u121d\u133d\u1293 \u126a\u12f2\u12ee \u121b\u1235\u132b\u1295 \u12a0\u120d\u1270\u127b\u1208\u121d\u1362 \u12a0\u1201\u1295\u121d \u12cd\u12ed\u12ed\u1275\u1295\u1293 \u1325\u12eb\u1244\u1293 \u1218\u120d\u1235\u1295 \u1218\u1320\u1240\u121d \u12ed\u127d\u120b\u1209\u1362');
    } else {
      showNotice(null);
    }
    renderJoinButton();
  }

  /* ---------- lobby ---------- */
  function getRole() {
    var checked = joinForm.querySelector('input[name="role"]:checked');
    return checked && checked.value === 'teacher' ? 'teacher' : 'student';
  }
  function updateRoleFields() {
    var teacher = getRole() === 'teacher';
    teacherField.hidden = !teacher;
    joinTeacherCode.disabled = !teacher;
  }
  joinForm.querySelectorAll('input[name="role"]').forEach(function (r) {
    r.addEventListener('change', updateRoleFields);
  });

  function renderJoinButton() {
    joinBtn.disabled = joining;
    joinBtn.setAttribute('aria-busy', joining ? 'true' : 'false');
    if (joining) joinBtnLabel.textContent = t('Joining\u2026', '\u1260\u1218\u1240\u120b\u1240\u120d \u120b\u12ed\u2026');
    else {
      var en = joinBtnLabel.getAttribute('data-en') || 'Join conference';
      var am = joinBtnLabel.getAttribute('data-am') || en;
      joinBtnLabel.textContent = t(en, am);
    }
  }

  function postJSON(path, body) {
    return fetch(API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body || {})
    });
  }
  async function readError(resp, fallbackEn, fallbackAm) {
    var data = null;
    try { data = await resp.json(); } catch (e) {}
    return {
      en: data && typeof data.error === 'string' && data.error ? data.error : fallbackEn,
      am: data && typeof data.errorAm === 'string' && data.errorAm ? data.errorAm : fallbackAm
    };
  }

  joinForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (joining) return;
    var name = joinName.value.replace(/\s+/g, ' ').trim().slice(0, 40);
    var role = getRole();
    var teacherCode = role === 'teacher' ? joinTeacherCode.value.trim().slice(0, 100) : '';
    if (!name) {
      setJoinStatus('Please enter your name.', '\u12a5\u1263\u12ad\u12ce \u1235\u121d\u12ce\u1295 \u12eb\u1235\u1308\u1261\u1362');
      joinName.focus();
      return;
    }
    if (role === 'teacher' && !teacherCode) {
      setJoinStatus('Enter the teacher code.', '\u12e8\u1218\u121d\u1205\u122d \u12ae\u12f5 \u12eb\u1235\u1308\u1261\u1362');
      joinTeacherCode.focus();
      return;
    }
    joining = true;
    setJoinStatus('Joining\u2026', '\u1260\u1218\u1240\u120b\u1240\u120d \u120b\u12ed\u2026', 'info');
    renderJoinButton();
    try {
      var st = serverStatus && serverStatus.ok ? serverStatus : await loadStatus();
      if (!st || !st.ok) {
        setJoinStatus('Conference is not available right now. Please try again in a moment.',
          '\u12ae\u1295\u1348\u1228\u1295\u1235 \u12a0\u1201\u1295 \u12a0\u12ed\u1308\u129d\u121d\u1362 \u12a5\u1263\u12ad\u12ce \u1275\u1295\u123d \u1246\u12ed\u1270\u12cd \u12a5\u1295\u12f0\u1308\u1293 \u12ed\u121e\u12ad\u1229\u1362');
        return;
      }

      var useMedia = Boolean(st.configured && LK);
      if (useMedia) {
        var resp;
        try {
          resp = await postJSON('/token', { name: name, role: role, teacherCode: teacherCode });
        } catch (err) {
          setJoinStatus('Could not reach the server. Check your internet connection and try again.',
            '\u12a8\u1230\u122d\u1268\u1229 \u130b\u122d \u1218\u1308\u1293\u1298\u1275 \u12a0\u120d\u1270\u127b\u1208\u121d\u1362 \u12e8\u12a2\u1295\u1270\u122d\u1294\u1275 \u130d\u1295\u1293\u1294\u1270\u12cd\u1295 \u12a0\u1228\u130b\u130d\u1320\u12cd \u12a5\u1295\u12f0\u1308\u1293 \u12ed\u121e\u12ad\u1229\u1362');
          return;
        }
        if (resp.ok) {
          var data = await resp.json();
          if (!data || !data.token || !data.url) throw new Error('Incomplete token response');
          enterRoom({
            name: name, role: role, teacherCode: teacherCode,
            prefs: { mic: joinMic.checked, cam: joinCam.checked },
            media: { token: data.token, url: data.url, identity: data.identity || '' }
          });
          return;
        }
        if (resp.status === 503) {
          serverStatus = { ok: true, configured: false };
          applyServerStatus();
          useMedia = false;
        } else {
          var errMsg = await readError(resp, 'Could not join the conference. Please try again.', '\u12ae\u1295\u1348\u1228\u1295\u1235\u1295 \u1218\u1240\u120b\u1240\u120d \u12a0\u120d\u1270\u127b\u1208\u121d\u1362 \u12a5\u1263\u12ad\u12ce \u12a5\u1295\u12f0\u1308\u1293 \u12ed\u121e\u12ad\u1229\u1362');
          setJoinStatus(errMsg.en, errMsg.am);
          if (role === 'teacher') joinTeacherCode.focus(); else joinName.focus();
          return;
        }
      }

      if (role === 'teacher') {
        var check;
        try { check = await postJSON('/teacher/check', { teacherCode: teacherCode }); }
        catch (err) {
          setJoinStatus('Could not reach the server. Check your internet connection and try again.',
            '\u12a8\u1230\u122d\u1268\u1229 \u130b\u122d \u1218\u1308\u1293\u1298\u1275 \u12a0\u120d\u1270\u127b\u1208\u121d\u1362 \u12e8\u12a2\u1295\u1270\u122d\u1294\u1275 \u130d\u1295\u1293\u1294\u1270\u12cd\u1295 \u12a0\u1228\u130b\u130d\u1320\u12cd \u12a5\u1295\u12f0\u1308\u1293 \u12ed\u121e\u12ad\u1229\u1362');
          return;
        }
        if (!check.ok) {
          var checkErr = await readError(check, 'Teacher code is not correct.', '\u12e8\u1218\u121d\u1205\u122d \u12ae\u12f5 \u1275\u12ad\u12ad\u120d \u12a0\u12ed\u12f0\u1208\u121d\u1362');
          setJoinStatus(checkErr.en, checkErr.am);
          joinTeacherCode.focus();
          return;
        }
      }

      enterRoom({ name: name, role: role, teacherCode: teacherCode, prefs: { mic: false, cam: false }, media: null });
    } catch (err) {
      console.warn('[conference] join failed', err);
      setJoinStatus('Could not join right now. Check your connection and try again.',
        '\u12a0\u1201\u1295 \u1218\u1240\u120b\u1240\u120d \u12a0\u120d\u1270\u127b\u1208\u121d\u1362 \u130d\u1295\u1293\u1294\u1270\u12cd\u1295 \u12a0\u1228\u130c\u130d\u1320\u12cd \u12a5\u1295\u12f0\u1308\u1293 \u12ed\u121e\u12ad\u1229\u1362');
    } finally {
      if (!session) { joining = false; renderJoinButton(); }
    }
  });

  /* ---------- chat + Q&A ---------- */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function formatTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    try { return d.toLocaleTimeString(lang === 'am' ? 'am-ET' : 'en-US', { hour: 'numeric', minute: '2-digit' }); }
    catch (e) { return d.toLocaleTimeString(); }
  }
  function timeNode(iso) {
    var tm = document.createElement('time');
    tm.dateTime = iso || '';
    tm.textContent = formatTime(iso);
    return tm;
  }
  function roleBadge(role) {
    return role === 'teacher' ? el('span', 'cf-role-badge', t('Teacher', '\u1218\u121d\u1205\u122d')) : null;
  }
  function nearBottom(list) {
    return list.scrollHeight - list.scrollTop - list.clientHeight < 70;
  }

  function chatNode(m) {
    var wrap = el('div', 'cf-msg');
    var head = el('div', 'cf-msg-head');
    head.appendChild(el('b', '', m.name || 'Student'));
    var badge = roleBadge(m.role);
    if (badge) head.appendChild(badge);
    head.appendChild(timeNode(m.createdAt));
    wrap.appendChild(head);
    wrap.appendChild(el('p', 'cf-msg-body', m.body));
    return wrap;
  }
  function answerNode(a) {
    var wrap = el('div', 'cf-answer');
    var head = el('div', 'cf-answer-head');
    head.appendChild(el('b', '', a.name || 'Student'));
    var badge = roleBadge(a.role);
    if (badge) head.appendChild(badge);
    head.appendChild(timeNode(a.createdAt));
    wrap.appendChild(head);
    wrap.appendChild(el('p', 'cf-answer-body', a.body));
    return wrap;
  }
  function questionNode(q) {
    var wrap = el('div', 'cf-q');
    var head = el('div', 'cf-q-head');
    head.appendChild(el('b', '', q.name || 'Student'));
    var badge = roleBadge(q.role);
    if (badge) head.appendChild(badge);
    head.appendChild(timeNode(q.createdAt));
    var btn = el('button', 'cf-answer-btn', t('Answer', '\u1218\u120d\u1235'));
    btn.type = 'button';
    btn.setAttribute('data-answer-id', String(q.id));
    head.appendChild(btn);
    wrap.appendChild(head);
    wrap.appendChild(el('p', 'cf-q-body', q.body));
    if (q.answers.length) {
      var answers = el('div', 'cf-answers');
      q.answers.forEach(function (a) { answers.appendChild(answerNode(a)); });
      wrap.appendChild(answers);
    }
    return wrap;
  }

  function renderMessages(forceScroll) {
    var chatNear = nearBottom(chatList), qaNear = nearBottom(qaList);
    var hadChat = chatList.children.length > 0, hadQa = qaList.children.length > 0;
    var chat = [], questions = new Map();
    messages.forEach(function (m) {
      if (m.kind === 'chat') chat.push(m);
      else if (m.kind === 'question') questions.set(m.id, { id: m.id, name: m.name, role: m.role, body: m.body, createdAt: m.createdAt, answers: [] });
    });
    messages.forEach(function (m) {
      if (m.kind === 'answer' && questions.has(m.parentId)) questions.get(m.parentId).answers.push(m);
    });
    chat.sort(function (a, b) { return a.id - b.id; });
    var qarr = Array.from(questions.values()).sort(function (a, b) { return a.id - b.id; });
    qarr.forEach(function (q) { q.answers.sort(function (a, b) { return a.id - b.id; }); });
    chatList.replaceChildren.apply(chatList, chat.map(chatNode));
    qaList.replaceChildren.apply(qaList, qarr.map(questionNode));
    chatEmpty.hidden = chat.length > 0;
    qaEmpty.hidden = qarr.length > 0;
    if (forceScroll || !hadChat || chatNear) chatList.scrollTop = chatList.scrollHeight;
    if (forceScroll || !hadQa || qaNear) qaList.scrollTop = qaList.scrollHeight;
  }

  function addMessages(list, forceScroll) {
    if (!Array.isArray(list) || !list.length) return false;
    var changed = false, maxId = lastMessageId;
    list.forEach(function (m) {
      if (!m || !Number.isInteger(m.id)) return;
      if (!messages.has(m.id)) {
        messages.set(m.id, { id: m.id, kind: m.kind, parentId: m.parentId || null, name: m.name || '', role: m.role || 'student', body: m.body || '', createdAt: m.createdAt || '' });
        changed = true;
      }
      if (m.id > maxId) maxId = m.id;
    });
    lastMessageId = maxId;
    if (changed) renderMessages(Boolean(forceScroll));
    return changed;
  }

  function resetMessages() {
    messages.clear();
    lastMessageId = 0;
    replyTarget = null;
    composerHintState = null;
    composerInput.value = '';
    renderMessages(false);
    renderReplyBanner();
    renderComposerHint();
    renderComposer();
  }

  async function fetchMessages(sid) {
    var incremental = lastMessageId > 0;
    try {
      var resp = await fetch(API + '/messages' + (incremental ? '?after=' + encodeURIComponent(lastMessageId) : ''), {
        cache: 'no-store', headers: { Accept: 'application/json' }
      });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      var data = await resp.json();
      if (!session || session.id !== sid) return;
      if (data && Array.isArray(data.messages)) addMessages(data.messages, false);
    } catch (err) {
      console.warn('[conference] messages request failed', err);
    }
  }
  function startPolling(sid) {
    stopPolling();
    (async function tick() {
      if (!session || session.id !== sid) return;
      await fetchMessages(sid);
      if (!session || session.id !== sid) return;
      pollTimer = setTimeout(tick, POLL_MS);
    })();
  }
  function stopPolling() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  }

  function renderReplyBanner() {
    if (!replyTarget) { replyBanner.hidden = true; replyText.textContent = ''; return; }
    replyBanner.hidden = false;
    replyText.textContent = t('Answering ', '\u1218\u120d\u1235 \u1260\u1218\u1235\u1320\u1275 \u120b\u12ed\u17f6 ') + replyTarget.name;
  }
  function renderComposerHint() {
    if (!composerHintState) { composerHintEl.textContent = ''; composerHintEl.className = 'cf-composer-hint'; return; }
    composerHintEl.textContent = t(composerHintState.en, composerHintState.am);
    composerHintEl.className = 'cf-composer-hint' + (composerHintState.error ? ' error' : '');
  }
  function setComposerHint(en, am, error) {
    composerHintState = en ? { en: en, am: am || en, error: Boolean(error) } : null;
    renderComposerHint();
  }
  function renderComposer() {
    var ph = replyTarget
      ? ['Write your answer\u2026', '\u1218\u120d\u1235\u12ce\u1295 \u12ed\u133b\u1349\u2026']
      : currentTab === 'qa'
        ? ['Ask a question\u2026', '\u1325\u12eb\u1244 \u12ed\u1320\u12ed\u1241\u2026']
        : ['Write a message\u2026', '\u1218\u120d\u12a5\u12ad\u1275 \u12ed\u133b\u1349\u2026'];
    composerInput.placeholder = t(ph[0], ph[1]);
    composerBtn.disabled = sending;
    composerBtn.setAttribute('aria-busy', sending ? 'true' : 'false');
  }

  function switchTab(tab) {
    currentTab = tab === 'qa' ? 'qa' : 'chat';
    var isChat = currentTab === 'chat';
    tabChat.setAttribute('aria-selected', String(isChat));
    tabQa.setAttribute('aria-selected', String(!isChat));
    panelChat.hidden = !isChat;
    panelQa.hidden = isChat;
    if (isChat && replyTarget) { replyTarget = null; renderReplyBanner(); }
    renderComposer();
    var list = isChat ? chatList : qaList;
    list.scrollTop = list.scrollHeight;
  }
  tabChat.addEventListener('click', function () { switchTab('chat'); });
  tabQa.addEventListener('click', function () { switchTab('qa'); });
  tabChat.addEventListener('keydown', function (e) { if (e.key === 'ArrowRight') { switchTab('qa'); tabQa.focus(); } });
  tabQa.addEventListener('keydown', function (e) { if (e.key === 'ArrowLeft') { switchTab('chat'); tabChat.focus(); } });

  qaList.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('.cf-answer-btn');
    if (!btn) return;
    var q = messages.get(Number(btn.getAttribute('data-answer-id')));
    if (!q) return;
    replyTarget = { id: q.id, name: q.name || 'Student' };
    renderReplyBanner();
    renderComposer();
    setComposerHint(null);
    composerInput.focus();
  });
  replyCancel.addEventListener('click', function () {
    replyTarget = null;
    renderReplyBanner();
    renderComposer();
    composerInput.focus();
  });

  composer.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (sending || !session) return;
    var text = composerInput.value.replace(/\r\n?/g, '\n').trim();
    if (!text) {
      setComposerHint('Write a message first.', '\u1218\u1308\u1308\u1218\u122a\u12eb \u1218\u120d\u12a5\u12ad\u1275 \u12ed\u133b\u1349\u1362', true);
      composerInput.focus();
      return;
    }
    var kind = currentTab === 'qa' ? (replyTarget ? 'answer' : 'question') : 'chat';
    var payload = { kind: kind, name: session.name, role: session.role, body: text.slice(0, 500) };
    if (session.role === 'teacher') payload.teacherCode = session.teacherCode;
    if (kind === 'answer') payload.parentId = replyTarget.id;
    sending = true;
    renderComposer();
    setComposerHint('Sending\u2026', '\u1260\u1218\u120b\u12ad \u120b\u12ed\u2026', false);
    try {
      var resp = await postJSON('/messages', payload);
      if (!resp.ok) {
        var msg = await readError(resp, 'Could not send your message. Please try again.', '\u1218\u120d\u12a5\u12ad\u1275\u12ce\u1295 \u1218\u120b\u12ad \u12a0\u120d\u1270\u127b\u1208\u121d\u1362 \u12a5\u1263\u12ad\u12ce \u12a5\u1295\u12f0\u1308\u1293 \u12ed\u121e\u12ad\u1229\u1362');
        setComposerHint(msg.en, msg.am, true);
        return;
      }
      var data = await resp.json();
      if (data && data.message) addMessages([data.message], true);
      composerInput.value = '';
      replyTarget = null;
      renderReplyBanner();
      renderComposer();
      setComposerHint(null);
    } catch (err) {
      console.warn('[conference] send failed', err);
      setComposerHint('Could not reach the server. Check your connection and try again.',
        '\u12a8\u1230\u122d\u1268\u1229 \u130b\u122d \u1218\u1308\u1293\u1298\u1275 \u12a0\u120d\u1270\u127b\u1208\u121d\u1362 \u130d\u1295\u1293\u1294\u1270\u12cd\u1295 \u12a0\u1228\u130c\u130d\u1320\u12cd \u12a5\u1295\u12f0\u1308\u1293 \u12ed\u121e\u12ad\u1229\u1362', true);
    } finally {
      sending = false;
      renderComposer();
    }
  });

  /* ---------- entering and leaving the hall ---------- */
  function enterRoom(opts) {
    var sid = ++sessionSeq;
    cleanupLiveKit();
    resetMessages();
    session = {
      id: sid, name: opts.name, role: opts.role,
      teacherCode: opts.role === 'teacher' ? (opts.teacherCode || '') : '',
      prefs: opts.prefs || { mic: false, cam: false }, media: opts.media || null
    };
    joining = false;
    joinTeacherCode.value = '';
    setJoinStatus(null);
    renderJoinButton();
    lobby.hidden = true;
    room.hidden = false;
    roomMessage = null;
    renderRoomMessage();
    uiStatus = session.media ? 'connecting' : 'chatOnly';
    renderRoomStatus();
    roomMeta.hidden = !session.media;
    controls.classList.toggle('chat-only', !session.media);
    page = 0;
    updateControls();
    renderTiles();
    startPolling(sid);
    if (session.media) startLiveKit(session);
    try {
      room.scrollIntoView({ behavior: window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    } catch (e) { try { room.scrollIntoView(); } catch (e2) {} }
  }

  async function leaveRoom() {
    if (!session) return;
    session = null;
    stopPolling();
    cleanupLiveKit();
    resetMessages();
    replyTarget = null;
    setComposerHint(null);
    joining = false;
    setJoinStatus(null);
    renderJoinButton();
    uiStatus = 'idle';
    roomMessage = null;
    room.hidden = true;
    lobby.hidden = false;
    controls.classList.remove('chat-only');
    roomMeta.hidden = false;
    joinTeacherCode.value = '';
    renderRoomStatus();
    renderRoomMessage();
    updateControls();
    renderTiles();
    try { lobby.scrollIntoView({ behavior: 'auto', block: 'start' }); } catch (e) {}
    setTimeout(function () { try { joinName.focus({ preventScroll: true }); } catch (e) {} }, 40);
  }
  btnLeave.addEventListener('click', function () { leaveRoom(); });
  window.addEventListener('pagehide', function () {
    session = null;
    stopPolling();
    cleanupLiveKit();
  });
  window.addEventListener('pageshow', function (e) {
    if (e && e.persisted) window.location.reload();
  });

  /* ---------- media helpers: LiveKit SFU ---------- */
  function stopTracks() {
    for (var i = 0; i < arguments.length; i++) {
      var tr = arguments[i];
      if (tr) { try { tr.stop(); } catch (e) {} }
    }
  }
  function mediaErrorKind(err) {
    var n = err && err.name;
    if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') return 'permission';
    if (n === 'NotFoundError' || n === 'DevicesNotFoundError' || n === 'OverconstrainedError') return 'missing';
    if (n === 'NotReadableError' || n === 'TrackStartError') return 'busy';
    return 'failed';
  }
  function mediaErrorMessage(kind) {
    if (kind === 'permission') return {
      en: 'Microphone or camera permission was blocked. Allow it in your browser, then press the Mic or Camera button again.',
      am: 'የማይክራፎን ወይም የካሜራ ፈቃድ ተከልክሏል። በአሳሽዎ ውስጥ ፈቅደው ከዚያ የማይክ ወይም የካሜራ ቁልፉን እንደገና ይጫኑ።'
    };
    if (kind === 'missing') return {
      en: 'No microphone or camera was found on this device. You can still use chat and Q&A.',
      am: 'በዚህ መሣሪያ ላይ ማይክራፎን ወይም ካሜራ አልተገኘም። አሁንም ውይይትና ጥያቄና መልስን መጠቀም ይችላሉ።'
    };
    if (kind === 'busy') return {
      en: 'Your microphone or camera is being used by another app. Close it and try the button again.',
      am: 'ማይክራፎንዎ ወይም ካሜራዎ በሌላ መተግበሪያ እየተጠቀመ ነው። ዘግተው ቁልፉን እንደገና ይሞክሩ።'
    };
    if (kind === 'unsupported') return {
      en: 'Voice and video are not supported in this browser. You can still use chat and Q&A.',
      am: 'በዚህ አሳሽ ውስጥ ድምፅና ቪዲዮ አይደገፉም። አሁንም ውይይትና ጥያቄና መልስን መጠቀም ይችላሉ።'
    };
    return {
      en: 'Could not start your microphone or camera. Check your browser permissions and try again.',
      am: 'ማይክራፎንዎን ወይም ካሜራዎን ማስጀመር አልተቻለም። የአሳሽ ፈቃዶችን አረጋግጠው እንደገና ይሞክሩ።'
    };
  }
  function showMediaError(kind) {
    var m = mediaErrorMessage(kind);
    setRoomMessage(m.en, m.am, kind === 'fail' ? '' : 'error');
  }

  async function getMedia(wantAudio, wantVideo) {
    if (!wantAudio && !wantVideo) return { audio: null, video: null };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return { audio: null, video: null, error: 'unsupported' };
    var constraints = {};
    if (wantAudio) constraints.audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (wantVideo) constraints.video = { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 } };
    try {
      var stream = await navigator.mediaDevices.getUserMedia(constraints);
      return { audio: stream.getAudioTracks()[0] || null, video: stream.getVideoTracks()[0] || null };
    } catch (err) {
      var hard = ['NotAllowedError', 'SecurityError', 'PermissionDeniedError'].indexOf(err && err.name) !== -1;
      if (hard || !(wantAudio && wantVideo)) return { audio: null, video: null, error: mediaErrorKind(err) };
      var audio = null, video = null, lastErr = err, audioErr = null;
      try { var as = await navigator.mediaDevices.getUserMedia({ audio: constraints.audio }); audio = as.getAudioTracks()[0] || null; }
      catch (ae) { audioErr = ae; lastErr = ae; }
      try { var vs = await navigator.mediaDevices.getUserMedia({ video: constraints.video }); video = vs.getVideoTracks()[0] || null; }
      catch (ve) { lastErr = ve; }
      if (audio || video) return { audio: audio, video: video, partial: true, error: audioErr ? mediaErrorKind(audioErr) : null };
      return { audio: null, video: null, error: mediaErrorKind(lastErr) };
    }
  }

  function roleOfParticipant(participant) {
    try {
      var meta = JSON.parse((participant && participant.metadata) || '{}');
      if (meta && meta.role === 'teacher') return 'teacher';
    } catch (e) {}
    return String((participant && participant.identity) || '').indexOf('teacher_') === 0 ? 'teacher' : 'student';
  }

  function upsertPeer(participant) {
    if (!participant) return null;
    var localId = liveKit && liveKit.room && liveKit.room.localParticipant && liveKit.room.localParticipant.identity;
    if (localId && participant.identity === localId) return null;
    var p = peers.get(participant.identity);
    if (!p) {
      p = { identity: participant.identity, name: participant.name || participant.identity || 'Member', participant: participant, audioTrack: null, cameraTrack: null, screenTrack: null, audioEl: null };
      peers.set(participant.identity, p);
    }
    p.participant = participant;
    p.name = participant.name || p.name || participant.identity || 'Member';
    return p;
  }

  function tryPlayAudioEl(audioEl) {
    if (!audioEl || !audioEl.isConnected) return;
    var p;
    try { p = audioEl.play(); } catch (e) { blockedAudio.add(audioEl); updateAudioBanner(); return; }
    if (p && typeof p.then === 'function') {
      p.then(function () { blockedAudio.delete(audioEl); updateAudioBanner(); })
        .catch(function () { blockedAudio.add(audioEl); updateAudioBanner(); });
    } else {
      blockedAudio.delete(audioEl);
      updateAudioBanner();
    }
  }
  function updateAudioBanner() {
    if (!audioBanner) return;
    var lkBlocked = Boolean(liveKit && liveKit.room && liveKit.room.canPlaybackAudio === false);
    audioBanner.hidden = !(lkBlocked || blockedAudio.size > 0);
  }

  function attachPeerAudio(p, track) {
    if (p.audioTrack && p.audioTrack !== track && p.audioEl) {
      try { p.audioTrack.detach(p.audioEl); } catch (e) {}
    }
    p.audioTrack = track;
    if (!p.audioEl) {
      var audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.setAttribute('playsinline', '');
      partyAudio.appendChild(audioEl);
      p.audioEl = audioEl;
    }
    try { track.attach(p.audioEl); } catch (e) {}
    tryPlayAudioEl(p.audioEl);
  }

  function applyRemoteTrack(track, pub, participant, skipRender) {
    if (!participant || !track) return;
    var p = upsertPeer(participant);
    if (!p) return;
    if (track.kind === 'audio') {
      if (p.audioTrack === track) return;
      attachPeerAudio(p, track);
    } else if (track.kind === 'video') {
      if (pub && pub.source === LK.Track.Source.ScreenShare) p.screenTrack = track;
      else p.cameraTrack = track;
    } else return;
    if (!skipRender) renderTiles();
  }

  function removeRemoteTrack(track, pub, participant) {
    var p = participant && peers.get(participant.identity);
    if (!p || !track) return;
    if (track.kind === 'audio') {
      if (p.audioTrack && p.audioTrack !== track) return;
      if (p.audioEl) {
        try { track.detach(p.audioEl); } catch (e) {}
        try { p.audioEl.pause(); } catch (e) {}
        blockedAudio.delete(p.audioEl);
        p.audioEl.remove();
        p.audioEl = null;
      }
      p.audioTrack = null;
      updateAudioBanner();
    } else if (track.kind === 'video') {
      if (pub && pub.source === LK.Track.Source.ScreenShare) {
        if (p.screenTrack === track) p.screenTrack = null;
      } else if (p.cameraTrack === track) {
        p.cameraTrack = null;
      }
    } else return;
    renderTiles();
  }

  function dropPeer(identity) {
    var p = peers.get(identity);
    if (!p) return;
    if (p.audioEl) {
      try { if (p.audioTrack) p.audioTrack.detach(p.audioEl); } catch (e) {}
      try { p.audioEl.pause(); } catch (e) {}
      blockedAudio.delete(p.audioEl);
      p.audioEl.remove();
    }
    peers.delete(identity);
    speakingIds.delete(identity);
    updateAudioBanner();
  }

  function syncRemoteParticipants(room) {
    if (!room) return;
    room.remoteParticipants.forEach(function (participant) { upsertPeer(participant); });
    room.remoteParticipants.forEach(function (participant) {
      participant.trackPublications.forEach(function (pub) {
        if (pub && pub.track) applyRemoteTrack(pub.track, pub, participant, true);
      });
    });
  }

  function remoteInfo(p) {
    var pubOf = function (source) { try { return p.participant.getTrackPublication(source); } catch (e) { return null; } };
    var camPub = pubOf(LK.Track.Source.Camera);
    var scrPub = pubOf(LK.Track.Source.ScreenShare);
    var micPub = pubOf(LK.Track.Source.Microphone);
    var scrOn = Boolean(p.screenTrack && (!scrPub || !scrPub.isMuted));
    var camOn = Boolean(p.cameraTrack && (!camPub || !camPub.isMuted));
    var videoTrack = scrOn ? p.screenTrack : (camOn ? p.cameraTrack : null);
    var micOn = Boolean(p.audioTrack && (!micPub || !micPub.isMuted));
    var hand = false;
    try { hand = Boolean(JSON.parse(p.participant.metadata || '{}').hand); } catch (e) {}
    return {
      id: p.identity, name: p.name, role: roleOfParticipant(p.participant), videoTrack: videoTrack,
      isLocal: false, muted: !micOn, camOff: !videoTrack, hand: hand
    };
  }

  function updateParticipantCount() {
    var count = (liveKit && liveKit.connected ? peers.size : 0) + 1;
    participantCountEl.textContent = String(count);
  }

  function updateControls() {
    var hasMedia = Boolean(session && session.media);
    if (roomMeta) roomMeta.hidden = !hasMedia;
    if (controls) controls.classList.toggle('chat-only', !hasMedia);
    var lk = liveKit;
    var connected = Boolean(hasMedia && lk && lk.connected);
    var settingUp = Boolean(connected && lk.settingUp);
    btnMic.disabled = !connected || settingUp || Boolean(lk && lk.micBusy);
    btnCam.disabled = !connected || settingUp || Boolean(lk && lk.camBusy);
    btnHand.disabled = !connected;
    var micOn = Boolean(connected && lk.micOn);
    var camOn = Boolean(connected && lk.camOn);
    var handOn = Boolean(connected && lk.handRaised);
    btnMic.classList.toggle('off', !micOn);
    btnMic.setAttribute('aria-pressed', String(micOn));
    btnCam.classList.toggle('off', !camOn);
    btnCam.setAttribute('aria-pressed', String(camOn));
    btnHand.classList.toggle('hand-active', handOn);
    btnHand.setAttribute('aria-pressed', String(handOn));
    micLabel.textContent = micOn ? t('Mic on', 'ማይክ በርቷል') : t('Mic off', 'ማይክ ጠፍቷል');
    camLabel.textContent = camOn ? t('Camera on', 'ካሜራ በርቷል') : t('Camera off', 'ካሜራ ጠፍቷል');
    handLabel.textContent = handOn ? t('Lower hand', 'እጅ ዝቅ አድርግ') : t('Raise hand', 'እጅ አንሳ');
  }

  /* ---------- video tiles ---------- */
  function initials(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    return parts.slice(0, 2).map(function (w) { return Array.from(w)[0] || ''; }).join('').toUpperCase();
  }
  function safePlayVideo(video) {
    if (!video || !video.srcObject) return;
    var p;
    try { p = video.play(); } catch (e) { return; }
    if (p && typeof p.catch === 'function') p.catch(function () {});
  }
  function detachTileTrack(tile) {
    if (!tile) return;
    if (tile.boundTrack) { try { tile.boundTrack.detach(tile.video); } catch (e) {} tile.boundTrack = null; }
    try { tile.video.pause(); } catch (e) {}
    try { tile.video.srcObject = null; } catch (e) {}
  }
  function removeTile(id) {
    var tile = tileEls.get(id);
    if (!tile) return;
    detachTileTrack(tile);
    tile.tile.remove();
    tileEls.delete(id);
  }
  function getOrCreateTile(id) {
    var tile = tileEls.get(id);
    if (tile) return tile;
    var tileEl = el('div', 'cf-tile');
    var video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.addEventListener('loadedmetadata', function () { safePlayVideo(video); });
    var avatar = el('div', 'cf-avatar');
    var top = el('div', 'cf-tile-top');
    var badge = el('span', 'cf-badge');
    badge.hidden = true;
    var hand = el('span', 'cf-hand-flag', '\u270b');
    hand.hidden = true;
    top.appendChild(badge);
    top.appendChild(hand);
    var foot = el('div', 'cf-tile-foot');
    var warn = el('span', 'cf-mic-warn');
    warn.setAttribute('aria-hidden', 'true');
    warn.innerHTML = '<svg viewBox="0 0 24 24" focusable="false"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z"/><path d="m3 3 18 18"/></svg>';
    var name = el('span', 'cf-name');
    var you = el('span', 'cf-you');
    foot.appendChild(warn);
    foot.appendChild(name);
    if (id === 'local') foot.appendChild(you);
    tileEl.appendChild(video);
    tileEl.appendChild(avatar);
    tileEl.appendChild(top);
    tileEl.appendChild(foot);
    tile = { id: id, tile: tileEl, video: video, avatar: avatar, badge: badge, hand: hand, warn: warn, name: name, you: you, boundTrack: null };
    tileEls.set(id, tile);
    return tile;
  }
  function updateTile(entry) {
    var tile = getOrCreateTile(entry.id);
    var vt = entry.videoTrack || null;
    tile.tile.classList.toggle('is-speaking', speakingIds.has(entry.id));
    tile.tile.classList.toggle('no-video', !vt);
    if (vt !== tile.boundTrack) {
      if (tile.boundTrack) { try { tile.boundTrack.detach(tile.video); } catch (e) {} }
      tile.boundTrack = vt;
      if (vt) {
        try { vt.attach(tile.video); } catch (e) {}
        safePlayVideo(tile.video);
      } else {
        try { tile.video.pause(); } catch (e) {}
        try { tile.video.srcObject = null; } catch (e) {}
      }
    } else if (vt) {
      safePlayVideo(tile.video);
    }
    tile.avatar.textContent = initials(entry.name);
    tile.name.textContent = entry.name || 'Student';
    tile.badge.hidden = entry.role !== 'teacher';
    if (entry.role === 'teacher') tile.badge.textContent = t('Teacher', 'መምህር');
    tile.hand.hidden = !entry.hand;
    tile.warn.hidden = !entry.muted;
    if (tile.you) tile.you.textContent = t('You', 'እርስዎ');
    if (tile.you) tile.you.hidden = !entry.isLocal;
    var label = entry.name + (entry.isLocal ? ' (' + t('You', 'እርስዎ') + ')' : '');
    if (entry.role === 'teacher') label += ' \u00b7 ' + t('Teacher', 'መምህር');
    if (entry.hand) label += ' \u00b7 ' + t('Hand raised', 'እጅ ተነስቷል');
    if (entry.muted) label += ' \u00b7 ' + t('Muted', 'ድምፅ ጠፍቷል');
    tile.tile.setAttribute('aria-label', label);
    return tile;
  }
  function getEntries() {
    if (!session || !session.media) return [];
    var lk = liveKit;
    var connected = Boolean(lk && lk.connected);
    var localVideo = connected && lk.camOn && lk.localVideoTrack ? lk.localVideoTrack : null;
    var entries = [{
      id: 'local', name: session.name, role: session.role, videoTrack: localVideo, isLocal: true,
      muted: !(connected && lk.micOn), camOff: !localVideo, hand: Boolean(connected && lk.handRaised)
    }];
    if (connected) {
      var list = [];
      peers.forEach(function (p) { list.push(p); });
      list.sort(function (a, b) { return a.name.localeCompare(b.name) || a.identity.localeCompare(b.identity); });
      list.forEach(function (p) { entries.push(remoteInfo(p)); });
    }
    return entries;
  }
  function renderTiles() {
    if (!stage) return;
    if (!session || !session.media) {
      Array.from(tileEls.keys()).forEach(removeTile);
      stage.replaceChildren();
      stage.className = 'cf-stage count-1';
      pager.hidden = true;
      stage.appendChild(el('div', 'cf-stage-empty', t(
        'Voice and video are not active here. Use Chat or Q&A on the side.',
        'ድምፅና ቪዲዮ እዚህ ንቁ አይደሉም። በጎን በኩል ውይይትን ወይም ጥያቄና መልስን ይጠቀሙ።')));
      return;
    }
    var entries = getEntries();
    var total = entries.length;
    var pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (page >= pages) page = pages - 1;
    if (page < 0) page = 0;
    var visible = entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    var ids = new Set(visible.map(function (e) { return e.id; }));
    Array.from(tileEls.keys()).forEach(function (id) { if (!ids.has(id)) removeTile(id); });
    Array.from(stage.children).forEach(function (child) { if (child.classList.contains('cf-stage-empty')) child.remove(); });
    stage.className = 'cf-stage' + (total === 1 ? ' count-1' : total === 2 ? ' count-2' : '');
    visible.forEach(function (entry, idx) {
      var tile = updateTile(entry);
      if (stage.children[idx] !== tile.tile) stage.insertBefore(tile.tile, stage.children[idx] || null);
    });
    if (pages <= 1) pager.hidden = true;
    else {
      pager.hidden = false;
      pagerPrev.disabled = page <= 0;
      pagerNext.disabled = page >= pages - 1;
      var start = page * PAGE_SIZE + 1, end = Math.min(total, (page + 1) * PAGE_SIZE);
      pagerLabel.textContent = t(start + '\u2013' + end + ' of ' + total, start + '\u2013' + end + ' ከ' + total + ' ውስጥ');
    }
  }
  pagerPrev.addEventListener('click', function () { if (page > 0) { page--; renderTiles(); } });
  pagerNext.addEventListener('click', function () { page++; renderTiles(); });
  audioUnlock.addEventListener('click', async function () {
    if (liveKit && liveKit.room && liveKit.room.startAudio) {
      try { await liveKit.room.startAudio(); } catch (e) {}
    }
    Array.from(blockedAudio).forEach(function (audioEl) { tryPlayAudioEl(audioEl); });
    updateAudioBanner();
  });

  /* ---------- room events ---------- */
  function wireRoomEvents(room, lk) {
    var RE = LK.RoomEvent;
    var current = function () { return liveKit === lk; };
    room.on(RE.TrackSubscribed, function (track, pub, participant) { if (current()) applyRemoteTrack(track, pub, participant, false); });
    room.on(RE.TrackUnsubscribed, function (track, pub, participant) { if (current()) removeRemoteTrack(track, pub, participant); });
    room.on(RE.TrackMuted, function () { if (current()) renderTiles(); });
    room.on(RE.TrackUnmuted, function () { if (current()) renderTiles(); });
    room.on(RE.ParticipantConnected, function (participant) {
      if (!current()) return;
      upsertPeer(participant);
      updateParticipantCount();
      renderTiles();
    });
    room.on(RE.ParticipantDisconnected, function (participant) {
      if (!current()) return;
      dropPeer(participant && participant.identity);
      updateParticipantCount();
      renderTiles();
    });
    room.on(RE.ParticipantMetadataChanged, function () { if (current()) renderTiles(); });
    room.on(RE.ActiveSpeakersChanged, function (speakers) {
      if (!current()) return;
      var localId = room.localParticipant && room.localParticipant.identity;
      var next = new Set();
      (speakers || []).forEach(function (p) {
        if (!p || !p.identity) return;
        next.add(p.identity === localId ? 'local' : p.identity);
      });
      speakingIds = next;
      renderTiles();
    });
    room.on(RE.AudioPlaybackStatusChanged, function () { if (current()) updateAudioBanner(); });
    room.on(RE.Reconnecting, function () {
      if (!current()) return;
      uiStatus = 'reconnecting';
      renderRoomStatus();
    });
    room.on(RE.Reconnected, function () {
      if (!current()) return;
      lk.connected = true;
      syncRemoteParticipants(room);
      uiStatus = 'connected';
      setRoomMessage(null);
      renderRoomStatus();
      updateParticipantCount();
      updateControls();
      renderTiles();
      updateAudioBanner();
    });
    room.on(RE.Disconnected, function () {
      if (!current()) return;
      lk.connected = false;
      uiStatus = 'failed';
      renderRoomStatus();
      setRoomMessage('Voice and video disconnected. You can still use chat and Q&A.',
        'ድምፅና ቪዲዮ ተቋርጠዋል። አሁንም ውይይትንና ጥያቄና መልስን መጠቀም ይችላሉ።', 'error');
      updateParticipantCount();
      updateControls();
      renderTiles();
      updateAudioBanner();
    });
  }

  async function publishAudio(lk, track) {
    return lk.room.localParticipant.publishTrack(track, { source: LK.Track.Source.Microphone, name: 'mic' });
  }
  async function publishVideo(lk, track) {
    var opts = { source: LK.Track.Source.Camera, name: 'camera' };
    try {
      if (LK.VideoPresets && LK.VideoPresets.h360 && LK.VideoPresets.h180) {
        opts.simulcast = true;
        opts.videoSimulcastLayers = [LK.VideoPresets.h360, LK.VideoPresets.h180];
      }
    } catch (e) {}
    return lk.room.localParticipant.publishTrack(track, opts);
  }

  async function setupInitialTracks(lk, prefs) {
    try {
      var got = await getMedia(Boolean(prefs.mic), Boolean(prefs.cam));
      if (liveKit !== lk || !lk.connected) { stopTracks(got.audio, got.video); return; }
      if (got.audio) {
        var audioTrack = got.audio;
        got.audio = null;
        try {
          var audioPub = await publishAudio(lk, audioTrack);
          if (liveKit !== lk) { stopTracks(audioTrack); return; }
          lk.audioPub = audioPub;
          lk.localAudioTrack = (audioPub && audioPub.track) || audioTrack;
          lk.micOn = true;
        } catch (err) {
          console.warn('[conference] microphone publish failed', err);
          stopTracks(audioTrack);
          setRoomMessage('Microphone could not start. Press Mic to try again.', 'ማይክራፎን ማስጀመር አልተቻለም። እንደገና ለመሞከር ማይክን ይጫኑ።', 'error');
        }
      }
      if (got.video) {
        var videoTrack = got.video;
        got.video = null;
        try {
          var videoPub = await publishVideo(lk, videoTrack);
          if (liveKit !== lk) { stopTracks(videoTrack); return; }
          lk.videoPub = videoPub;
          lk.localVideoTrack = (videoPub && videoPub.track) || videoTrack;
          lk.camOn = true;
        } catch (err) {
          console.warn('[conference] camera publish failed', err);
          stopTracks(videoTrack);
          setRoomMessage('Camera could not start. Press Camera to try again.', 'ካሜራ ማስጀመር አልተቻለም። እንደገና ለመሞከር ካሜራን ይጫኑ።', 'error');
        }
      }
      if (got.error && !lk.micOn && !lk.camOn) showMediaError(got.error);
      else if (got.partial && got.error) showMediaError(got.error);
    } catch (err) {
      console.warn('[conference] initial media setup failed', err);
      showMediaError('failed');
    } finally {
      lk.settingUp = false;
      if (liveKit === lk) { updateControls(); renderTiles(); }
    }
  }

  async function startLiveKit(s) {
    if (!LK || !s.media) return;
    var lk = {
      room: null, connected: false, settingUp: false, identity: s.media.identity || '',
      micOn: false, camOn: false, handRaised: false, micBusy: false, camBusy: false,
      localAudioTrack: null, localVideoTrack: null, audioPub: null, videoPub: null
    };
    liveKit = lk;
    peers.clear();
    speakingIds = new Set();
    blockedAudio.clear();
    tileEls.forEach(detachTileTrack);
    tileEls.clear();
    if (stage) stage.replaceChildren();
    if (partyAudio) partyAudio.replaceChildren();
    page = 0;
    try {
      var room = new LK.Room({ adaptiveStream: true, dynacast: true });
      lk.room = room;
      wireRoomEvents(room, lk);
      renderTiles();
      updateControls();
      await room.connect(s.media.url, s.media.token, { autoSubscribe: true });
      if (liveKit !== lk || session !== s) { try { await room.disconnect(); } catch (e) {} return; }
      lk.connected = true;
      if (room.localParticipant && room.localParticipant.identity) lk.identity = room.localParticipant.identity;
      syncRemoteParticipants(room);
      updateParticipantCount();
      uiStatus = 'connected';
      renderRoomStatus();
      if (s.prefs && (s.prefs.mic || s.prefs.cam)) {
        lk.settingUp = true;
        updateControls();
        setupInitialTracks(lk, s.prefs).catch(function (err) {
          console.warn('[conference] media setup failed', err);
          lk.settingUp = false;
          if (liveKit === lk) updateControls();
        });
      } else {
        updateControls();
      }
      renderTiles();
      updateAudioBanner();
      setTimeout(function () { if (liveKit === lk) updateAudioBanner(); }, 800);
    } catch (err) {
      if (liveKit !== lk) return;
      console.warn('[conference] LiveKit connection failed', err);
      lk.connected = false;
      lk.settingUp = false;
      try { if (lk.room) { var p = lk.room.disconnect(); if (p && p.catch) p.catch(function () {}); } } catch (e) {}
      uiStatus = 'failed';
      renderRoomStatus();
      setRoomMessage('Could not connect voice and video. You can still use chat and Q&A.',
        'ድምፅና ቪዲዮ መገናኘት አልተቻለም። አሁንም ውይይትንና ጥያቄና መልስን መጠቀም ይችላሉ።', 'error');
      updateParticipantCount();
      updateControls();
      renderTiles();
      updateAudioBanner();
    }
  }

  function cleanupLiveKit() {
    var lk = liveKit;
    liveKit = null;
    tileEls.forEach(detachTileTrack);
    tileEls.clear();
    peers.forEach(function (p) {
      if (p.audioEl) {
        try { if (p.audioTrack) p.audioTrack.detach(p.audioEl); } catch (e) {}
        try { p.audioEl.pause(); } catch (e) {}
        p.audioEl.remove();
      }
    });
    peers.clear();
    speakingIds = new Set();
    blockedAudio.clear();
    if (stage) stage.replaceChildren();
    if (partyAudio) partyAudio.replaceChildren();
    if (audioBanner) audioBanner.hidden = true;
    if (lk) {
      stopTracks(lk.localAudioTrack, lk.localVideoTrack);
      try { if (lk.room) { var p = lk.room.disconnect(); if (p && p.catch) p.catch(function () {}); } } catch (e) {}
    }
  }

  async function toggleMic() {
    var lk = liveKit;
    if (!lk || !lk.connected || lk.micBusy || lk.settingUp) return;
    lk.micBusy = true;
    updateControls();
    var pending = null;
    try {
      if (lk.audioPub && lk.audioPub.track) {
        if (lk.micOn) { await lk.audioPub.track.mute(); lk.micOn = false; }
        else { await lk.audioPub.track.unmute(); lk.micOn = true; }
      } else {
        var got = await getMedia(true, false);
        if (liveKit !== lk || !lk.connected) { stopTracks(got.audio); return; }
        if (!got.audio) { showMediaError(got.error); return; }
        pending = got.audio;
        var pub = await publishAudio(lk, pending);
        if (liveKit !== lk) { stopTracks(pending); return; }
        lk.localAudioTrack = (pub && pub.track) || pending;
        lk.audioPub = pub;
        lk.micOn = true;
        pending = null;
      }
      setRoomMessage(null);
    } catch (err) {
      console.warn('[conference] microphone toggle failed', err);
      stopTracks(pending);
      if (liveKit === lk) setRoomMessage('Could not start your microphone. Check browser permissions and try again.',
        'ማይክራፎንዎን ማስጀመር አልተቻለም። የአሳሽ ፈቃዶችን አረጋግጠው እንደገና ይሞክሩ።', 'error');
    } finally {
      lk.micBusy = false;
      if (liveKit === lk) { updateControls(); renderTiles(); }
    }
  }

  async function toggleCam() {
    var lk = liveKit;
    if (!lk || !lk.connected || lk.camBusy || lk.settingUp) return;
    lk.camBusy = true;
    updateControls();
    var pending = null;
    try {
      if (lk.videoPub && lk.videoPub.track) {
        if (lk.camOn) { await lk.videoPub.track.mute(); lk.camOn = false; }
        else { await lk.videoPub.track.unmute(); lk.camOn = true; }
      } else {
        var got = await getMedia(false, true);
        if (liveKit !== lk || !lk.connected) { stopTracks(got.video); return; }
        if (!got.video) { showMediaError(got.error); return; }
        pending = got.video;
        var pub = await publishVideo(lk, pending);
        if (liveKit !== lk) { stopTracks(pending); return; }
        lk.localVideoTrack = (pub && pub.track) || pending;
        lk.videoPub = pub;
        lk.camOn = true;
        pending = null;
      }
      setRoomMessage(null);
    } catch (err) {
      console.warn('[conference] camera toggle failed', err);
      stopTracks(pending);
      if (liveKit === lk) setRoomMessage('Could not start your camera. Check browser permissions and try again.',
        'ካሜራዎን ማስጀመር አልተቻለም። የአሳሽ ፈቃዶችን አረጋግጠው እንደገና ይሞክሩ።', 'error');
    } finally {
      lk.camBusy = false;
      if (liveKit === lk) { updateControls(); renderTiles(); }
    }
  }

  function toggleHand() {
    var lk = liveKit;
    if (!lk || !lk.connected) return;
    lk.handRaised = !lk.handRaised;
    if (lk.room && lk.room.localParticipant) {
      try {
        var meta = JSON.stringify({ role: session ? session.role : 'student', hand: lk.handRaised });
        var res = lk.room.localParticipant.setMetadata(meta);
        if (res && typeof res.catch === 'function') res.catch(function () {});
      } catch (e) {}
    }
    updateControls();
    renderTiles();
  }

  btnMic.addEventListener('click', toggleMic);
  btnCam.addEventListener('click', toggleCam);
  btnHand.addEventListener('click', toggleHand);

  function init() {
    try { lang = localStorage.getItem('site_lang') === 'am' ? 'am' : 'en'; } catch (e) { lang = 'en'; }
    updateRoleFields();
    applyLanguage();
    loadStatus();
  }
  init();
})();

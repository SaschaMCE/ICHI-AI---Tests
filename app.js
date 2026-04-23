/* ================== Voice Notes App ==================
   - Recording via MediaRecorder
   - Live transcription via Web Speech API
   - Project tagging, correction, translation (MyMemory)
   - localStorage persistence, dark/light theme
===================================================== */

(() => {
  'use strict';

  // ---------------- State ----------------
  const LS_KEYS = {
    notes: 'vn_notes_v1',
    projects: 'vn_projects_v1',
    theme: 'vn_theme_v1',
    filter: 'vn_filter_v1'
  };

  const state = {
    notes: [],
    projects: [],
    filter: 'All',
    currentId: null,
    theme: null,
    mediaRecorder: null,
    recStream: null,
    recChunks: [],
    recStart: 0,
    recElapsed: 0,
    recInterval: null,
    recognition: null,
    recognitionActive: false,
    liveFinal: '',
    liveInterim: '',
    audioCtx: null,
    analyser: null,
    drawRaf: null
  };

  // ---------------- Utilities ----------------
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

  const fmtTime = (ms) => {
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  };

  const fmtDate = (iso) => {
    const d = new Date(iso);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
    const within7 = (now - d) / (1000 * 60 * 60 * 24) < 7;
    if (within7) return d.toLocaleDateString([], { weekday: 'short' });
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };

  const save = () => {
    // Persist notes without audio blob (serialize as dataURL).
    const persistable = state.notes.map(n => ({ ...n, audio: n.audioData || null, audioData: undefined, audioUrl: undefined }));
    localStorage.setItem(LS_KEYS.notes, JSON.stringify(persistable));
    localStorage.setItem(LS_KEYS.projects, JSON.stringify(state.projects));
    localStorage.setItem(LS_KEYS.filter, state.filter);
  };

  const load = () => {
    try {
      const n = JSON.parse(localStorage.getItem(LS_KEYS.notes) || '[]');
      state.notes = n.map(note => {
        const copy = { ...note };
        if (copy.audio) {
          copy.audioData = copy.audio;
          copy.audioUrl = copy.audio;
        }
        delete copy.audio;
        return copy;
      });
    } catch { state.notes = []; }
    try {
      state.projects = JSON.parse(localStorage.getItem(LS_KEYS.projects) || '["Personal","Work","Ideas"]');
    } catch { state.projects = ['Personal', 'Work', 'Ideas']; }
    state.filter = localStorage.getItem(LS_KEYS.filter) || 'All';
    if (state.filter !== 'All' && state.filter !== 'Uncategorized' && !state.projects.includes(state.filter)) {
      state.filter = 'All';
    }
    state.theme = localStorage.getItem(LS_KEYS.theme);
  };

  const toast = (msg) => {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 2000);
  };

  const applyTheme = () => {
    if (state.theme === 'dark' || state.theme === 'light') {
      document.documentElement.setAttribute('data-theme', state.theme);
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
  };

  const effectiveTheme = () => {
    if (state.theme) return state.theme;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  };

  // ---------------- Navigation ----------------
  const showScreen = (id) => {
    $$('.screen').forEach(s => s.classList.remove('screen-active'));
    $(id).classList.add('screen-active');
  };

  // ---------------- Rendering ----------------
  const countFor = (name) => {
    if (name === 'All') return state.notes.length;
    if (name === 'Uncategorized') return state.notes.filter(n => !n.project).length;
    return state.notes.filter(n => n.project === name).length;
  };

  const renderChips = () => {
    // Filter pill now shows current filter + count
    $('#filter-label').textContent = state.filter === 'All' ? 'All projects' : state.filter;
    $('#filter-count').textContent = countFor(state.filter);
  };

  const renderFilterSheet = () => {
    const q = ($('#sheet-search-input').value || '').toLowerCase().trim();
    const list = $('#sheet-filter-list');
    list.innerHTML = '';
    const entries = [
      { name: 'All', label: 'All projects', icon: 'all' },
      { name: 'Uncategorized', label: 'Uncategorized', icon: 'dot' },
      ...state.projects.map(p => ({ name: p, label: p, icon: 'folder' }))
    ];
    entries
      .filter(e => !q || e.label.toLowerCase().includes(q))
      .forEach(e => {
        const li = document.createElement('li');
        li.className = 'sheet-item' + (state.filter === e.name ? ' active' : '');
        const svgIcon = e.icon === 'all'
          ? '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
          : e.icon === 'dot'
            ? '<svg viewBox="0 0 24 24" width="8" height="8" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="currentColor"/></svg>'
            : '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M3 7h7l2 2h9v10a2 2 0 01-2 2H3a2 2 0 01-2-2V9a2 2 0 012-2z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';
        li.innerHTML = `
          <span class="si-icon">${svgIcon}</span>
          <span class="si-name">${escapeHtml(e.label)}</span>
          <span class="si-count">${countFor(e.name)}</span>
          <span class="si-check">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 12l5 5L20 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </span>
        `;
        li.onclick = () => {
          state.filter = e.name;
          save();
          renderChips();
          renderList();
          renderFilterSheet();
          closeFilterSheet();
        };
        list.appendChild(li);
      });
  };

  const openFilterSheet = () => {
    $('#sheet-search-input').value = '';
    renderFilterSheet();
    $('#sheet-filter').classList.add('open');
    $('#sheet-filter').setAttribute('aria-hidden', 'false');
  };
  const closeFilterSheet = () => {
    $('#sheet-filter').classList.remove('open');
    $('#sheet-filter').setAttribute('aria-hidden', 'true');
  };

  const renderList = () => {
    const q = ($('#search-input').value || '').toLowerCase().trim();
    const list = $('#notes-list');
    const empty = $('#empty');
    list.innerHTML = '';

    let filtered = state.notes.slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    if (state.filter === 'Uncategorized') filtered = filtered.filter(n => !n.project);
    else if (state.filter !== 'All') filtered = filtered.filter(n => n.project === state.filter);
    if (q) {
      filtered = filtered.filter(n =>
        (n.title || '').toLowerCase().includes(q) ||
        (n.original || '').toLowerCase().includes(q) ||
        (n.corrected || '').toLowerCase().includes(q) ||
        (n.project || '').toLowerCase().includes(q)
      );
    }

    if (filtered.length === 0) {
      empty.classList.add('show');
      return;
    }
    empty.classList.remove('show');

    filtered.forEach(note => {
      const li = document.createElement('li');
      li.className = 'note-card';
      li.onclick = () => openDetail(note.id);

      const title = note.title || 'Untitled note';
      const snippet = note.corrected || note.original || '';
      li.innerHTML = `
        <div class="note-title">
          <span class="title-txt">${escapeHtml(title)}</span>
          <span class="note-duration">${fmtTime(note.durationMs || 0)}</span>
        </div>
        ${snippet ? `<div class="note-snippet">${escapeHtml(snippet)}</div>` : ''}
        <div class="note-meta">
          <span>${fmtDate(note.createdAt)}</span>
          ${note.project ? `<span class="note-project">${escapeHtml(note.project)}</span>` : ''}
        </div>
      `;
      list.appendChild(li);
    });
  };

  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  const renderProjectSelect = () => {
    const sel = $('#project-select');
    const current = state.currentId ? state.notes.find(n => n.id === state.currentId)?.project : '';
    sel.innerHTML = '<option value="">None</option>' +
      state.projects.map(p => `<option value="${escapeHtml(p)}"${p === current ? ' selected' : ''}>${escapeHtml(p)}</option>`).join('');
  };

  const renderProjectsPage = () => {
    const ul = $('#projects-list');
    ul.innerHTML = '';
    state.projects.forEach(p => {
      const li = document.createElement('li');
      li.className = 'project-row';
      li.innerHTML = `
        <span>${escapeHtml(p)}</span>
        <button aria-label="Delete ${escapeHtml(p)}">Remove</button>
      `;
      li.querySelector('button').onclick = () => {
        if (!confirm(`Remove project "${p}"? Notes in it will become uncategorized.`)) return;
        state.projects = state.projects.filter(x => x !== p);
        state.notes = state.notes.map(n => n.project === p ? { ...n, project: '' } : n);
        if (state.filter === p) state.filter = 'All';
        save();
        renderProjectsPage();
        renderChips();
        renderList();
      };
      ul.appendChild(li);
    });
  };

  // ---------------- Recording ----------------
  const getSupportedMime = () => {
    const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    for (const t of types) if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) return t;
    return '';
  };

  const startRecording = async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('Microphone not supported');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.recStream = stream;
      const mime = getSupportedMime();
      state.mediaRecorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      state.recChunks = [];
      state.mediaRecorder.ondataavailable = (e) => { if (e.data.size) state.recChunks.push(e.data); };
      state.mediaRecorder.onstop = onRecordingStop;
      state.mediaRecorder.start(250);
      state.recStart = Date.now();
      state.recElapsed = 0;
      updateTimer();
      state.recInterval = setInterval(updateTimer, 200);
      $('#btn-start').disabled = true;
      $('#btn-pause').disabled = false;
      $('#btn-stop').disabled = false;
      $('#btn-start').classList.add('recording');
      setupVisualizer(stream);
      startRecognition();
    } catch (e) {
      console.error(e);
      toast('Microphone permission denied');
    }
  };

  const pauseRecording = () => {
    if (!state.mediaRecorder) return;
    if (state.mediaRecorder.state === 'recording') {
      state.mediaRecorder.pause();
      state.recElapsed += Date.now() - state.recStart;
      clearInterval(state.recInterval);
      $('#btn-pause').querySelector('span:last-child').textContent = 'Resume';
      stopRecognition();
    } else if (state.mediaRecorder.state === 'paused') {
      state.mediaRecorder.resume();
      state.recStart = Date.now();
      state.recInterval = setInterval(updateTimer, 200);
      $('#btn-pause').querySelector('span:last-child').textContent = 'Pause';
      startRecognition();
    }
  };

  const stopRecording = () => {
    if (!state.mediaRecorder) return;
    if (state.mediaRecorder.state !== 'inactive') {
      if (state.mediaRecorder.state === 'recording') state.recElapsed += Date.now() - state.recStart;
      state.mediaRecorder.stop();
    }
    clearInterval(state.recInterval);
    stopRecognition();
    if (state.recStream) state.recStream.getTracks().forEach(t => t.stop());
    if (state.drawRaf) cancelAnimationFrame(state.drawRaf);
    if (state.audioCtx) { state.audioCtx.close().catch(()=>{}); state.audioCtx = null; }
  };

  const cancelRecording = () => {
    if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') {
      state.mediaRecorder.onstop = null;
      state.mediaRecorder.stop();
    }
    clearInterval(state.recInterval);
    stopRecognition();
    if (state.recStream) state.recStream.getTracks().forEach(t => t.stop());
    if (state.drawRaf) cancelAnimationFrame(state.drawRaf);
    if (state.audioCtx) { state.audioCtx.close().catch(()=>{}); state.audioCtx = null; }
    resetRecordingUI();
    showScreen('#screen-home');
  };

  const updateTimer = () => {
    const elapsed = state.recElapsed + (state.mediaRecorder && state.mediaRecorder.state === 'recording' ? Date.now() - state.recStart : 0);
    $('#timer').textContent = fmtTime(elapsed);
  };

  const onRecordingStop = async () => {
    const blob = new Blob(state.recChunks, { type: state.mediaRecorder.mimeType || 'audio/webm' });
    const dataUrl = await blobToDataURL(blob);
    const duration = state.recElapsed;
    const finalText = (state.liveFinal + ' ' + state.liveInterim).trim();

    const note = {
      id: uid(),
      title: deriveTitle(finalText),
      createdAt: new Date().toISOString(),
      durationMs: duration,
      project: state.filter && state.filter !== 'All' ? state.filter : '',
      original: finalText,
      corrected: '',
      translated: '',
      translatedLang: 'en',
      audioData: dataUrl,
      audioUrl: dataUrl,
      mime: blob.type
    };
    state.notes.unshift(note);
    save();
    resetRecordingUI();
    renderList();
    openDetail(note.id);
    toast('Note saved');
  };

  const deriveTitle = (text) => {
    if (!text) return `Note ${new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
    const clean = text.replace(/\s+/g, ' ').trim();
    const words = clean.split(' ').slice(0, 6).join(' ');
    return words.charAt(0).toUpperCase() + words.slice(1) + (clean.split(' ').length > 6 ? '…' : '');
  };

  const blobToDataURL = (blob) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });

  const resetRecordingUI = () => {
    $('#btn-start').disabled = false;
    $('#btn-pause').disabled = true;
    $('#btn-stop').disabled = true;
    $('#btn-start').classList.remove('recording');
    $('#btn-pause').querySelector('span:last-child').textContent = 'Pause';
    $('#timer').textContent = '00:00';
    $('#live-transcript').textContent = '';
    state.liveFinal = '';
    state.liveInterim = '';
    state.mediaRecorder = null;
    state.recStream = null;
  };

  // ---------------- Waveform ----------------
  const setupVisualizer = (stream) => {
    try {
      state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const src = state.audioCtx.createMediaStreamSource(stream);
      state.analyser = state.audioCtx.createAnalyser();
      state.analyser.fftSize = 1024;
      src.connect(state.analyser);
      drawWave();
    } catch (e) { /* ignore */ }
  };

  const drawWave = () => {
    const canvas = $('#wave-canvas');
    const ctx = canvas.getContext('2d');
    const resize = () => {
      canvas.width = canvas.clientWidth * (window.devicePixelRatio || 1);
      canvas.height = canvas.clientHeight * (window.devicePixelRatio || 1);
    };
    resize();
    const data = new Uint8Array(state.analyser.fftSize);

    const theme = effectiveTheme();
    const fg = theme === 'dark' ? '#ffffff' : '#000000';

    const render = () => {
      state.analyser.getByteTimeDomainData(data);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const w = canvas.width, h = canvas.height;
      const cx = w / 2, cy = h / 2;
      const bars = 48;
      const step = Math.floor(data.length / bars);
      const barW = Math.max(2, Math.floor(w / (bars * 2)));
      ctx.fillStyle = fg;
      for (let i = 0; i < bars; i++) {
        let sum = 0;
        for (let j = 0; j < step; j++) {
          const v = (data[i * step + j] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / step);
        const bh = Math.max(2, rms * h * 2.2);
        const x = cx + (i - bars / 2) * (barW * 2);
        ctx.fillRect(x, cy - bh / 2, barW, bh);
      }
      state.drawRaf = requestAnimationFrame(render);
    };
    render();
  };

  // ---------------- Speech Recognition ----------------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

  const startRecognition = () => {
    if (!SR) {
      $('#live-transcript').textContent = 'Live transcription not supported in this browser.';
      return;
    }
    try {
      const rec = new SR();
      rec.lang = (navigator.language || 'en-US');
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (ev) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const res = ev.results[i];
          if (res.isFinal) state.liveFinal += res[0].transcript + ' ';
          else interim += res[0].transcript;
        }
        state.liveInterim = interim;
        const el = $('#live-transcript');
        el.textContent = (state.liveFinal + interim).trim();
        el.scrollTop = el.scrollHeight;
      };
      rec.onerror = (e) => { /* silent */ };
      rec.onend = () => {
        if (state.recognitionActive && state.mediaRecorder && state.mediaRecorder.state === 'recording') {
          try { rec.start(); } catch {}
        }
      };
      state.recognition = rec;
      state.recognitionActive = true;
      rec.start();
    } catch (e) { /* ignore */ }
  };

  const stopRecognition = () => {
    state.recognitionActive = false;
    if (state.recognition) {
      try { state.recognition.stop(); } catch {}
      state.recognition = null;
    }
  };

  // ---------------- Detail view ----------------
  const openDetail = (id) => {
    const note = state.notes.find(n => n.id === id);
    if (!note) return;
    state.currentId = id;

    $('#detail-title').textContent = note.title || 'Note';
    $('#detail-title-input').value = note.title || '';
    $('#detail-meta').textContent = `${new Date(note.createdAt).toLocaleString()} • ${fmtTime(note.durationMs || 0)}`;
    $('#text-original').value = note.original || '';
    $('#text-corrected').value = note.corrected || '';
    $('#text-translated').value = note.translated || '';
    $('#translate-lang').value = note.translatedLang || 'en';

    renderProjectSelect();

    const audio = $('#audio-el');
    if (note.audioUrl) {
      audio.src = note.audioUrl;
    } else {
      audio.removeAttribute('src');
    }
    $('#progress-fill').style.width = '0%';
    $('#cur-time').textContent = '00:00';
    $('#dur-time').textContent = fmtTime(note.durationMs || 0);

    // Reset tabs
    $$('.seg-btn').forEach(b => b.classList.toggle('seg-active', b.dataset.tab === 'original'));
    $$('.tab-pane').forEach(p => p.classList.toggle('active', p.dataset.pane === 'original'));

    showScreen('#screen-detail');
  };

  const updateCurrent = (patch) => {
    const idx = state.notes.findIndex(n => n.id === state.currentId);
    if (idx === -1) return;
    state.notes[idx] = { ...state.notes[idx], ...patch };
    save();
    renderList();
  };

  // ---------------- Correction ----------------
  // Lightweight rule-based correction: capitalization, spacing, punctuation,
  // common filler word removal, and simple spoken-command replacements.
  const correctText = (text) => {
    if (!text || !text.trim()) return '';

    let s = text.replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim();

    // Spoken punctuation commands
    const replacements = [
      [/\s*\b(full stop|period)\b\s*/gi, '. '],
      [/\s*\b(comma)\b\s*/gi, ', '],
      [/\s*\b(question mark)\b\s*/gi, '? '],
      [/\s*\b(exclamation (mark|point))\b\s*/gi, '! '],
      [/\s*\b(colon)\b\s*/gi, ': '],
      [/\s*\b(semicolon)\b\s*/gi, '; '],
      [/\s*\b(new line|newline|line break)\b\s*/gi, '\n'],
      [/\s*\b(new paragraph)\b\s*/gi, '\n\n'],
      [/\s*\b(open quote|quote)\b\s*/gi, ' "'],
      [/\s*\b(close quote|unquote)\b\s*/gi, '" '],
      [/\s*\b(open parenthesis|open paren)\b\s*/gi, ' ('],
      [/\s*\b(close parenthesis|close paren)\b\s*/gi, ') ']
    ];
    for (const [re, rep] of replacements) s = s.replace(re, rep);

    // Remove common fillers (conservatively: only when surrounded by spaces)
    s = s.replace(/\b(?:uh|um|uhm|erm|like|you know|i mean|sort of|kind of)\b[,]?\s*/gi, '');

    // Common contractions / tidying
    s = s.replace(/\bi\b/g, 'I');
    s = s.replace(/\bim\b/gi, "I'm");
    s = s.replace(/\bive\b/gi, "I've");
    s = s.replace(/\bid\b/gi, "I'd");
    s = s.replace(/\bdont\b/gi, "don't");
    s = s.replace(/\bwont\b/gi, "won't");
    s = s.replace(/\bcant\b/gi, "can't");
    s = s.replace(/\bisnt\b/gi, "isn't");
    s = s.replace(/\barent\b/gi, "aren't");
    s = s.replace(/\bthats\b/gi, "that's");
    s = s.replace(/\bits\b/gi, "it's");
    s = s.replace(/\btheyre\b/gi, "they're");
    s = s.replace(/\byoure\b/gi, "you're");

    // Collapse extra spaces and spaces before punctuation
    s = s.replace(/\s+([,.;:!?])/g, '$1');
    s = s.replace(/\s{2,}/g, ' ');

    // Ensure trailing punctuation
    s = s.trim();
    if (s && !/[.!?]$/.test(s)) s += '.';

    // Capitalize first letter of each sentence
    s = s.replace(/(^|[.!?]\s+|\n+\s*)([a-z])/g, (m, p, c) => p + c.toUpperCase());

    return s;
  };

  // ---------------- Translation ----------------
  // Uses MyMemory free public translation endpoint. No key required.
  // Falls back to an error message if network fails.
  const detectLangHint = () => {
    const locale = (navigator.language || 'en').split('-')[0];
    return locale;
  };

  const translateText = async (text, targetLang) => {
    if (!text.trim()) return '';
    const src = detectLangHint();
    if (src === targetLang) return text;
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(src)}|${encodeURIComponent(targetLang)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('Translation request failed');
    const j = await res.json();
    if (j && j.responseData && j.responseData.translatedText) return j.responseData.translatedText;
    throw new Error('No translation returned');
  };

  // ---------------- Player ----------------
  const bindPlayer = () => {
    const audio = $('#audio-el');
    const btn = $('#btn-play');
    const icon = $('#play-icon');
    const playSvg = '<path d="M8 5l12 7-12 7V5z" fill="currentColor"/>';
    const pauseSvg = '<path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/>';

    btn.onclick = () => {
      if (!audio.src) return;
      if (audio.paused) audio.play(); else audio.pause();
    };
    audio.onplay = () => { icon.innerHTML = pauseSvg; };
    audio.onpause = () => { icon.innerHTML = playSvg; };
    audio.ontimeupdate = () => {
      const note = state.notes.find(n => n.id === state.currentId);
      const dur = (note && note.durationMs) ? note.durationMs / 1000 : (audio.duration || 0);
      const pct = dur ? Math.min(100, (audio.currentTime / dur) * 100) : 0;
      $('#progress-fill').style.width = pct + '%';
      $('#cur-time').textContent = fmtTime(audio.currentTime * 1000);
    };
    audio.onended = () => { icon.innerHTML = playSvg; $('#progress-fill').style.width = '0%'; $('#cur-time').textContent = '00:00'; };
    audio.onloadedmetadata = () => {
      const note = state.notes.find(n => n.id === state.currentId);
      if (!note || !note.durationMs) {
        const ms = isFinite(audio.duration) ? audio.duration * 1000 : 0;
        if (ms) {
          $('#dur-time').textContent = fmtTime(ms);
          updateCurrent({ durationMs: Math.round(ms) });
        }
      }
    };
    $('.progress-track').onclick = (e) => {
      if (!audio.src || !audio.duration || !isFinite(audio.duration)) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width;
      audio.currentTime = x * audio.duration;
    };
  };

  // ---------------- Event bindings ----------------
  const bindEvents = () => {
    // Theme
    $('#btn-theme').onclick = () => {
      const cur = effectiveTheme();
      state.theme = cur === 'dark' ? 'light' : 'dark';
      localStorage.setItem(LS_KEYS.theme, state.theme);
      applyTheme();
    };

    // Projects nav
    $('#btn-projects').onclick = () => { renderProjectsPage(); showScreen('#screen-projects'); };
    $('#btn-back-projects').onclick = () => showScreen('#screen-home');

    // Filter pill + sheet
    $('#btn-filter').onclick = openFilterSheet;
    $$('#sheet-filter [data-close]').forEach(el => el.onclick = closeFilterSheet);
    $('#sheet-search-input').addEventListener('input', renderFilterSheet);
    $('#sheet-manage').onclick = () => {
      closeFilterSheet();
      renderProjectsPage();
      showScreen('#screen-projects');
    };

    // Recording
    $('#btn-record').onclick = () => {
      resetRecordingUI();
      showScreen('#screen-record');
    };
    $('#btn-start').onclick = startRecording;
    $('#btn-pause').onclick = pauseRecording;
    $('#btn-stop').onclick = stopRecording;
    $('#btn-cancel-rec').onclick = () => {
      if (state.mediaRecorder) {
        if (!confirm('Discard this recording?')) return;
      }
      cancelRecording();
    };

    // Detail nav
    $('#btn-back').onclick = () => { state.currentId = null; $('#audio-el').pause(); showScreen('#screen-home'); };
    $('#btn-delete').onclick = () => {
      if (!state.currentId) return;
      if (!confirm('Delete this note?')) return;
      state.notes = state.notes.filter(n => n.id !== state.currentId);
      state.currentId = null;
      save();
      renderList();
      showScreen('#screen-home');
      toast('Deleted');
    };

    // Detail inputs
    $('#detail-title-input').oninput = (e) => updateCurrent({ title: e.target.value });
    $('#text-original').oninput = (e) => updateCurrent({ original: e.target.value });
    $('#text-corrected').oninput = (e) => updateCurrent({ corrected: e.target.value });
    $('#text-translated').oninput = (e) => updateCurrent({ translated: e.target.value });
    $('#project-select').onchange = (e) => updateCurrent({ project: e.target.value });

    $('#btn-new-project').onclick = () => {
      const name = (prompt('New project name:') || '').trim();
      if (!name) return;
      if (!state.projects.includes(name)) state.projects.push(name);
      save();
      renderChips();
      renderProjectSelect();
      $('#project-select').value = name;
      updateCurrent({ project: name });
    };

    // Tabs
    $$('.seg-btn').forEach(btn => {
      btn.onclick = () => {
        const tab = btn.dataset.tab;
        $$('.seg-btn').forEach(b => b.classList.toggle('seg-active', b === btn));
        $$('.tab-pane').forEach(p => p.classList.toggle('active', p.dataset.pane === tab));
      };
    });

    // Correct
    $('#btn-correct').onclick = () => {
      const src = $('#text-original').value;
      const out = correctText(src);
      $('#text-corrected').value = out;
      updateCurrent({ corrected: out });
      toast('Corrected');
    };

    // Translate
    $('#btn-translate').onclick = async () => {
      const src = ($('#text-corrected').value.trim() || $('#text-original').value.trim());
      if (!src) { toast('Nothing to translate'); return; }
      const lang = $('#translate-lang').value;
      $('#btn-translate').disabled = true;
      $('#btn-translate').textContent = 'Translating…';
      try {
        const out = await translateText(src, lang);
        $('#text-translated').value = out;
        updateCurrent({ translated: out, translatedLang: lang });
        toast('Translated');
      } catch (e) {
        toast('Translation failed');
      } finally {
        $('#btn-translate').disabled = false;
        $('#btn-translate').textContent = 'Translate';
      }
    };

    // Re-transcribe from audio is not universally supported; retranscribe uses current live session if any,
    // else prompts the user to re-record. We use Web Speech Recognition on playback is not supported,
    // so here we simply reuse whatever's in the live buffer / ask user.
    $('#btn-retranscribe').onclick = () => {
      toast('Tip: record again for a fresh transcript');
    };

    // Copy buttons
    const copy = (id) => {
      const t = $(id).value;
      if (!t) return toast('Nothing to copy');
      navigator.clipboard.writeText(t).then(() => toast('Copied')).catch(() => toast('Copy failed'));
    };
    $('#btn-copy-original').onclick = () => copy('#text-original');
    $('#btn-copy-corrected').onclick = () => copy('#text-corrected');
    $('#btn-copy-translated').onclick = () => copy('#text-translated');

    // Projects page
    $('#btn-add-project').onclick = () => {
      const name = $('#new-project-input').value.trim();
      if (!name) return;
      if (!state.projects.includes(name)) state.projects.push(name);
      $('#new-project-input').value = '';
      save();
      renderChips();
      renderProjectSelect();
      renderProjectsPage();
    };
    $('#new-project-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-add-project').click(); });

    // Search
    $('#search-input').addEventListener('input', renderList);

    // System theme change
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
      if (!state.theme) applyTheme();
    });
  };

  // ---------------- Clock ----------------
  const tickClock = () => {
    const el = $('#sb-time');
    const now = new Date();
    el.textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?(AM|PM)/i, '');
  };

  // ---------------- Init ----------------
  const init = () => {
    load();
    applyTheme();
    bindEvents();
    bindPlayer();
    renderChips();
    renderList();
    tickClock();
    setInterval(tickClock, 30_000);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else init();
})();

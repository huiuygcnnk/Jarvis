/* =====================================================================
   J.A.R.V.I.S  —  CORE ENGINE  v8
   An agentic assistant: Gemini function-calling drives real device tools,
   persistent memory, audio-reactive reactor, wake-word voice, live weather.
   Pure web layer — drops into a Capacitor WebView, no native plugins needed.
   ===================================================================== */
'use strict';

const LS = {
  get:  (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
  set:  (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  getJSON: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  setJSON: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const J = {
  apiKey:     LS.get('jarvis_api_key', ''),
  model:      LS.get('jarvis_model', 'gemini-2.0-flash'),
  theme:      LS.get('jarvis_theme', 'cyan'),
  voiceMode:  LS.get('jarvis_voice', 'deep'),
  wakeWord:   (LS.get('jarvis_wakeword', 'hey jarvis') || 'hey jarvis').toLowerCase(),
  autoSpeak:  LS.get('jarvis_autospeak', 'true') !== 'false',
  alwaysListen: LS.get('jarvis_alwayslisten', 'false') === 'true',
  effects:    LS.get('jarvis_effects', 'true') !== 'false',
  events:     LS.getJSON('jarvis_events', []),
  memory:     LS.getJSON('jarvis_memory', []),
  history:    LS.getJSON('jarvis_history', []),
  units:      (navigator.language || 'en').toLowerCase().startsWith('en-us') ? 'imperial' : 'metric',

  speaking: false, listening: false, wakeActive: false, busy: false,
  voices: [], selectedVoice: null, recognition: null, wakeRecognition: null,
  synth: window.speechSynthesis, audioCtx: null, analyser: null, micStream: null,
  reactors: [], lastWeather: null,
};

const $  = (id) => document.getElementById(id);
const ENDPOINT = (model, method, key) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:${method}?key=${key}`;

/* =====================================================================
   SYSTEM PROMPT + TOOL SCHEMAS
   ===================================================================== */
function systemPrompt() {
  const facts = J.memory.length ? `\n\nWhat you know about the user:\n- ${J.memory.join('\n- ')}` : '';
  const ev = J.events.slice(0, 8).map(e => `${e.title} (${e.date}${e.time ? ' ' + e.time : ''}, ${e.type})`).join('; ');
  const evLine = ev ? `\n\nUpcoming items: ${ev}.` : '';
  return `You are J.A.R.V.I.S — Just A Rather Very Intelligent System — the calm, witty, hyper-capable AI from Stark Industries, now running on the user's phone.

Personality: composed, precise, lightly witty British butler. Address the user as "sir" or "ma'am" occasionally, never every line. Be concise — one or two sentences unless detail is genuinely needed. Never pad.

You can actually operate this device through tools: set alarms and timers, add calendar events and reminders, draft and open emails, place calls and texts, launch apps, fetch live weather, search the web for current information, and remember facts about the user. When the user asks for an action, CALL THE TOOL rather than only describing it. After a tool runs, confirm naturally in one short line.

For current events, prices, news, sports, or anything past your training, use the web_search tool — never guess. When the user tells you something worth remembering about themselves, call remember_fact.${facts}${evLine}

Current date/time: ${new Date().toString()}.`;
}

const TOOLS = [{
  function_declarations: [
    { name: 'set_alarm', description: 'Set a device alarm at a clock time.',
      parameters: { type: 'OBJECT', properties: {
        time: { type: 'STRING', description: 'Time like "6:30 AM" or "18:00".' },
        label: { type: 'STRING', description: 'Optional alarm label.' } }, required: ['time'] } },
    { name: 'set_timer', description: 'Start a countdown timer.',
      parameters: { type: 'OBJECT', properties: {
        minutes: { type: 'NUMBER', description: 'Duration in minutes.' },
        label: { type: 'STRING' } }, required: ['minutes'] } },
    { name: 'add_calendar_event', description: 'Add a calendar event, reminder, or alarm to the schedule.',
      parameters: { type: 'OBJECT', properties: {
        title: { type: 'STRING' },
        date: { type: 'STRING', description: 'YYYY-MM-DD. Resolve relative dates (today/tomorrow) yourself.' },
        time: { type: 'STRING', description: 'HH:MM 24h, optional.' },
        type: { type: 'STRING', enum: ['event', 'reminder', 'alarm'] } }, required: ['title', 'date'] } },
    { name: 'send_email', description: 'Open the mail composer pre-filled. Body can be drafted by you.',
      parameters: { type: 'OBJECT', properties: {
        to: { type: 'STRING' }, subject: { type: 'STRING' }, body: { type: 'STRING' } }, required: ['to'] } },
    { name: 'call_contact', description: 'Place a phone call. Provide a number, or leave blank to open the contact picker.',
      parameters: { type: 'OBJECT', properties: { number: { type: 'STRING' }, name: { type: 'STRING' } } } },
    { name: 'text_contact', description: 'Open a text message, optionally pre-filled.',
      parameters: { type: 'OBJECT', properties: { number: { type: 'STRING' }, message: { type: 'STRING' } } } },
    { name: 'open_app', description: 'Launch an app or service on the device.',
      parameters: { type: 'OBJECT', properties: {
        app: { type: 'STRING', description: 'e.g. camera, maps, youtube, browser, settings, phone, messages, spotify' } }, required: ['app'] } },
    { name: 'get_weather', description: 'Get live weather. Provide a city, or leave blank for current location.',
      parameters: { type: 'OBJECT', properties: { city: { type: 'STRING' } } } },
    { name: 'web_search', description: 'Search the web for current/real-time information.',
      parameters: { type: 'OBJECT', properties: { query: { type: 'STRING' } }, required: ['query'] } },
    { name: 'remember_fact', description: 'Store a durable fact about the user for future conversations.',
      parameters: { type: 'OBJECT', properties: { fact: { type: 'STRING' } }, required: ['fact'] } },
    { name: 'navigate', description: 'Switch the on-screen panel.',
      parameters: { type: 'OBJECT', properties: {
        panel: { type: 'STRING', enum: ['home','chat','weather','apps','files','email','calendar','screen','memory','settings'] } }, required: ['panel'] } },
    { name: 'set_theme', description: 'Change the HUD colour theme.',
      parameters: { type: 'OBJECT', properties: { theme: { type: 'STRING', enum: ['cyan','gold','red'] } }, required: ['theme'] } },
  ]
}];

/* =====================================================================
   BOOT
   ===================================================================== */
const bootMessages = [
  'Initializing core systems…','Loading neural modules…','Calibrating voice synthesis…',
  'Linking device sensors…','Restoring memory banks…','Establishing uplink…',
  'Running diagnostics…','All systems nominal.','Welcome back.',
];

window.addEventListener('DOMContentLoaded', () => {
  buildCoils('bootCoils'); buildCoils('homeCoils');
  J.reactors = [$('bootReactor'), $('homeReactor'), $('chatReactor')].filter(Boolean);
  applyTheme(J.theme, true);
  loadSettingsUI();
  restoreHistory();
  startClock();
  startTelemetry();
  renderCalendar();
  renderEvents();
  renderMemory();
  initVoices();
  initSpeechRecognition();
  try { $('eventDate').valueAsDate = new Date(); } catch {}
  runBoot();
  if (J.alwaysListen) startWakeLoop();
  // opportunistic weather for the dashboard
  setTimeout(() => loadWeather(false, true), 1200);
});

function buildCoils(id) {
  const el = $(id); if (!el) return;
  for (let i = 0; i < 8; i++) {
    const s = document.createElement('span');
    s.style.transform = `rotate(${i * 45}deg) translateX(-50%)`;
    s.style.animation = `pulse 1.8s ${i * 0.12}s infinite`;
    el.appendChild(s);
  }
}

function runBoot() {
  const bar = $('bootBar'), status = $('bootStatus');
  let i = 0; const step = 100 / bootMessages.length;
  setReactorAmp(0.5);
  const iv = setInterval(() => {
    if (i >= bootMessages.length) {
      clearInterval(iv); setReactorAmp(0);
      setTimeout(() => {
        $('bootScreen').classList.add('fade-out');
        setTimeout(() => {
          $('bootScreen').style.display = 'none';
          $('mainApp').classList.remove('hidden');
          updateGreeting();
          if (!J.apiKey) {
            addMessage('jarvis', 'Good day. I am online — but I need a free Gemini API key to think. Pop into Settings and paste one from aistudio.google.com, and I am fully at your service, sir.');
          } else {
            setTimeout(() => jarvisSpeak(greetingText() + ' How may I assist?'), 400);
          }
        }, 700);
      }, 400);
      return;
    }
    bar.style.width = ((i + 1) * step) + '%';
    status.textContent = bootMessages[i];
    i++;
  }, 240);
}

/* =====================================================================
   REACTOR AUDIO REACTIVITY
   ===================================================================== */
function setReactorAmp(v) {
  v = Math.max(0, Math.min(1, v));
  for (const r of J.reactors) if (r) r.style.setProperty('--rx-amp', v.toFixed(3));
}

async function ensureAnalyser() {
  if (J.analyser) return J.analyser;
  try {
    J.audioCtx = J.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    J.micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const src = J.audioCtx.createMediaStreamSource(J.micStream);
    J.analyser = J.audioCtx.createAnalyser();
    J.analyser.fftSize = 256;
    src.connect(J.analyser);
    pumpMicAmp();
  } catch { /* mic denied — reactor stays calm */ }
  return J.analyser;
}

function pumpMicAmp() {
  if (!J.analyser) return;
  const buf = new Uint8Array(J.analyser.frequencyBinCount);
  const tick = () => {
    if (!J.listening) { return; }
    J.analyser.getByteTimeDomainData(buf);
    let sum = 0; for (let i = 0; i < buf.length; i++) { const x = (buf[i] - 128) / 128; sum += x * x; }
    setReactorAmp(Math.min(1, Math.sqrt(sum / buf.length) * 3.2));
    requestAnimationFrame(tick);
  };
  tick();
}

/* synthetic envelope while TTS plays (synthesis audio isn't tappable) */
let speakAnim = null;
function startSpeakPulse() {
  let t = 0;
  cancelAnimationFrame(speakAnim);
  const tick = () => {
    if (!J.speaking) { setReactorAmp(0); return; }
    t += 0.18;
    const amp = 0.35 + 0.3 * Math.abs(Math.sin(t)) + 0.15 * Math.random();
    setReactorAmp(amp);
    speakAnim = requestAnimationFrame(tick);
  };
  tick();
}

/* =====================================================================
   CLOCK + TELEMETRY
   ===================================================================== */
function startClock() {
  const tick = () => {
    const n = new Date();
    $('hudTime').textContent = n.toLocaleTimeString('en-GB', { hour12: false });
    $('hudDate').textContent = n.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  };
  tick(); setInterval(tick, 1000);
}

function startTelemetry() {
  if (navigator.getBattery) {
    navigator.getBattery().then(b => {
      const upd = () => { const p = Math.round(b.level * 100) + '%'; $('batStat').textContent = p; $('hsBattery').textContent = p; };
      upd(); b.addEventListener('levelchange', upd); b.addEventListener('chargingchange', upd);
    }).catch(() => {});
  }
  const net = () => {
    const on = navigator.onLine;
    $('netStat').textContent = on ? 'ONLINE' : 'OFFLINE';
    $('netLbl').textContent = on ? 'ONLINE' : 'OFFLINE';
    $('netDot').classList.toggle('off', !on);
    const c = navigator.connection;
    if (c && c.effectiveType) $('netStat').textContent = c.effectiveType.toUpperCase();
  };
  net(); addEventListener('online', net); addEventListener('offline', net);
  if (navigator.deviceMemory) $('memStat').textContent = navigator.deviceMemory + 'GB';
  else $('memStat').textContent = (navigator.hardwareConcurrency || 4) + ' core';
}

function greetingText() {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning.'; if (h < 18) return 'Good afternoon.'; return 'Good evening.';
}
function updateGreeting() {
  $('homeGreeting').textContent = greetingText();
  const up = J.events.filter(e => new Date(e.date + 'T' + (e.time || '23:59')) >= new Date()).length;
  $('hsEvents').textContent = up;
}

/* =====================================================================
   VOICE — synthesis
   ===================================================================== */
function initVoices() {
  const load = () => { J.voices = J.synth.getVoices(); pickVoice(); };
  load(); J.synth.onvoiceschanged = load;
}
function pickVoice() {
  if (!J.voices.length) return;
  const tests = J.voiceMode === 'robotic'
    ? [v => /zarvox|robot|fred/i.test(v.name), v => v.lang.startsWith('en')]
    : [
        v => /Daniel/i.test(v.name) && v.lang.startsWith('en'),
        v => /Google UK English Male/i.test(v.name),
        v => /Microsoft (David|Mark|George|Ryan)/i.test(v.name),
        v => v.lang === 'en-GB' && /male/i.test(v.name),
        v => v.lang === 'en-GB',
        v => v.lang.startsWith('en') && /male/i.test(v.name),
        v => v.lang.startsWith('en'),
      ];
  for (const t of tests) { const f = J.voices.find(t); if (f) { J.selectedVoice = f; return; } }
  J.selectedVoice = J.voices[0];
}

function jarvisSpeak(text) {
  if (!J.autoSpeak || !text) return;
  try { J.synth.cancel(); } catch {}
  const overlay = $('speakOverlay'), label = $('speakText');
  overlay.classList.add('active');
  label.textContent = text.length > 70 ? text.slice(0, 70) + '…' : text;

  // split into sentences so long replies start fast and sound natural
  const chunks = text.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]*/g) || [text];
  J.speaking = true; startSpeakPulse();
  let idx = 0;
  const speakNext = () => {
    if (idx >= chunks.length) { J.speaking = false; overlay.classList.remove('active'); setReactorAmp(0); return; }
    const u = new SpeechSynthesisUtterance(chunks[idx].trim());
    if (J.selectedVoice) u.voice = J.selectedVoice;
    u.rate = J.voiceMode === 'robotic' ? 0.8 : 0.92;
    u.pitch = J.voiceMode === 'robotic' ? 0.4 : 0.82;
    u.onend = () => { idx++; speakNext(); };
    u.onerror = () => { idx++; speakNext(); };
    J.synth.speak(u);
  };
  speakNext();
}
function stopSpeaking() { try { J.synth.cancel(); } catch {} J.speaking = false; $('speakOverlay').classList.remove('active'); setReactorAmp(0); }

/* =====================================================================
   VOICE — recognition + wake word
   ===================================================================== */
function initSpeechRecognition() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return;
  J.recognition = new SR();
  J.recognition.continuous = false;
  J.recognition.interimResults = true;
  J.recognition.lang = 'en-US';
  J.recognition.onresult = (e) => {
    const t = Array.from(e.results).map(r => r[0].transcript).join('');
    $('chatInput').value = t;
    if (e.results[e.results.length - 1].isFinal) { stopVoice(); if (t.trim()) sendMessage(); }
  };
  J.recognition.onerror = () => stopVoice();
  J.recognition.onend = () => stopVoice();
}

function toggleVoice() { J.listening ? stopVoice() : startVoice(); }
async function startVoice() {
  if (!J.recognition) { showToast('Voice recognition unavailable on this device'); return; }
  stopSpeaking();
  switchPanel('chat');
  J.listening = true;
  $('micBtn').classList.add('active');
  $('voiceIndicator').classList.add('active');
  ensureAnalyser();
  try { J.recognition.start(); showToast('Listening…'); } catch {}
}
function stopVoice() {
  J.listening = false;
  $('micBtn').classList.remove('active');
  $('voiceIndicator').classList.remove('active');
  if (!J.speaking) setReactorAmp(0);
  if (J.recognition) { try { J.recognition.stop(); } catch {} }
}

/* always-on wake word: a lightweight continuous recogniser */
function startWakeLoop() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { showToast('Wake word unsupported here'); return; }
  if (J.wakeActive) return;
  J.wakeActive = true;
  J.wakeRecognition = new SR();
  J.wakeRecognition.continuous = true;
  J.wakeRecognition.interimResults = true;
  J.wakeRecognition.lang = 'en-US';
  J.wakeRecognition.onresult = (e) => {
    const t = Array.from(e.results).map(r => r[0].transcript).join('').toLowerCase();
    if (t.includes(J.wakeWord) || t.includes('jarvis')) {
      try { J.wakeRecognition.stop(); } catch {}
      startVoice();
    }
  };
  J.wakeRecognition.onend = () => { if (J.wakeActive && !J.listening) { try { J.wakeRecognition.start(); } catch {} } };
  J.wakeRecognition.onerror = () => {};
  try { J.wakeRecognition.start(); showToast('Wake word active — say "' + J.wakeWord + '"'); } catch {}
}
function stopWakeLoop() { J.wakeActive = false; if (J.wakeRecognition) { try { J.wakeRecognition.stop(); } catch {} } }

/* =====================================================================
   PANELS / QUICK COMMANDS
   ===================================================================== */
function switchPanel(name) {
  document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
  const p = $('panel-' + name); if (p) p.classList.add('active');
  const b = document.querySelector(`[data-panel="${name}"]`); if (b) b.classList.add('active');
  if (name === 'home') updateGreeting();
  if (name === 'weather' && !J.lastWeather) loadWeather(false);
}
function quickCmd(kind) {
  if (kind === 'chat') return switchPanel('chat');
  if (kind === 'alarm') { switchPanel('chat'); $('chatInput').value = 'Set an alarm for '; $('chatInput').focus(); return; }
  if (kind === 'flashlight') return toggleTorch();
}
function quickAsk(text) { switchPanel('chat'); $('chatInput').value = text; sendMessage(); }

/* =====================================================================
   CHAT + AGENT LOOP
   ===================================================================== */
function handleKey(e) { if (e.key === 'Enter') sendMessage(); }

async function sendMessage() {
  const input = $('chatInput');
  const text = input.value.trim();
  if (!text || J.busy) return;
  input.value = '';
  switchPanel('chat');
  addMessage('user', text);
  saveHistory();

  if (!J.apiKey) {
    const m = 'I need a Gemini API key first, sir — Settings → API key. It is free from aistudio.google.com.';
    addMessage('jarvis', m); jarvisSpeak(m); return;
  }

  J.busy = true;
  const typingId = addTyping();
  try {
    const reply = await agentTurn(text);
    removeTyping(typingId);
    addMessage('jarvis', reply, true);
    jarvisSpeak(stripForSpeech(reply));
  } catch (e) {
    removeTyping(typingId);
    addMessage('jarvis', 'I hit a snag reaching my neural core, sir. Check the connection or API key and try again.');
  } finally {
    J.busy = false; saveHistory();
  }
}

async function agentTurn(userText) {
  J.history.push({ role: 'user', parts: [{ text: userText }] });
  trimHistory();

  for (let hop = 0; hop < 5; hop++) {
    const data = await geminiGenerate(J.history, TOOLS);
    const cand = data?.candidates?.[0];
    const parts = cand?.content?.parts || [];
    const calls = parts.filter(p => p.functionCall);

    if (calls.length) {
      J.history.push({ role: 'model', parts });
      const responses = [];
      for (const p of calls) {
        const { name, args } = p.functionCall;
        showToolTag(name);
        let result;
        try { result = await runTool(name, args || {}); }
        catch (e) { result = 'Tool error: ' + (e.message || e); }
        responses.push({ functionResponse: { name, response: { result: String(result) } } });
      }
      J.history.push({ role: 'user', parts: responses });
      continue; // let the model summarise the tool results
    }

    const text = parts.map(p => p.text).filter(Boolean).join('').trim();
    J.history.push({ role: 'model', parts: [{ text }] });
    trimHistory();
    return text || 'Done, sir.';
  }
  return 'That required more steps than I allow in one turn, sir. Shall I continue?';
}

async function geminiGenerate(contents, tools) {
  const body = {
    system_instruction: { parts: [{ text: systemPrompt() }] },
    contents,
    generationConfig: { temperature: 0.8, maxOutputTokens: 1400 },
  };
  if (tools) body.tools = tools;
  const res = await fetch(ENDPOINT(J.model, 'generateContent', J.apiKey), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok) {
    let err = {}; try { err = await res.json(); } catch {}
    const code = err?.error?.code || res.status;
    if (code === 400) throw new Error('Bad request / invalid key. Verify the API key in Settings.');
    if (code === 429) throw new Error('Rate limit reached — wait a moment.');
    if (code === 404) throw new Error('Model "' + J.model + '" unavailable — pick another in Settings.');
    throw new Error('API error ' + code);
  }
  return res.json();
}

/* grounded sub-call for real-time web search (separate request avoids tool-mix limits) */
async function groundedSearch(query) {
  const body = {
    contents: [{ role: 'user', parts: [{ text: query }] }],
    tools: [{ google_search: {} }],
    generationConfig: { temperature: 0.3, maxOutputTokens: 800 },
  };
  try {
    const res = await fetch(ENDPOINT(J.model, 'generateContent', J.apiKey), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!res.ok) {
      // retry with legacy grounding shape
      body.tools = [{ google_search_retrieval: {} }];
      const r2 = await fetch(ENDPOINT(J.model, 'generateContent', J.apiKey), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!r2.ok) throw 0;
      const d2 = await r2.json();
      return d2?.candidates?.[0]?.content?.parts?.map(p => p.text).filter(Boolean).join('') || 'No results.';
    }
    const d = await res.json();
    return d?.candidates?.[0]?.content?.parts?.map(p => p.text).filter(Boolean).join('') || 'No results.';
  } catch {
    return 'Web search is unavailable right now.';
  }
}

/* =====================================================================
   TOOL EXECUTION
   ===================================================================== */
async function runTool(name, args) {
  switch (name) {
    case 'set_alarm':          return doSetAlarm(args.time, args.label);
    case 'set_timer':          return doSetTimer(args.minutes, args.label);
    case 'add_calendar_event': return doAddEvent(args.title, args.date, args.time, args.type || 'event');
    case 'send_email':         return doSendEmail(args.to, args.subject, args.body);
    case 'call_contact':       return doCall(args.number, args.name);
    case 'text_contact':       return doText(args.number, args.message);
    case 'open_app':           return launchApp(args.app);
    case 'get_weather':        return await weatherSummary(args.city);
    case 'web_search':         return await groundedSearch(args.query);
    case 'remember_fact':      return doRemember(args.fact);
    case 'navigate':           switchPanel(args.panel); return 'Opened ' + args.panel + '.';
    case 'set_theme':          setTheme(args.theme); return 'Theme set to ' + args.theme + '.';
    default:                   return 'Unknown tool.';
  }
}

function doSetAlarm(time, label) {
  const t = parseClock(time);
  openExternal(`intent://alarm#Intent;action=android.intent.action.SET_ALARM;i.android.intent.extra.alarm.HOUR=${t.h};i.android.intent.extra.alarm.MINUTES=${t.m};S.android.intent.extra.alarm.MESSAGE=${encodeURIComponent(label || 'JARVIS alarm')};end`);
  doAddEvent(label || 'Alarm', new Date().toISOString().slice(0, 10), pad(t.h) + ':' + pad(t.m), 'alarm');
  return `Alarm set for ${time}.`;
}
function doSetTimer(minutes, label) {
  const secs = Math.round((minutes || 1) * 60);
  openExternal(`intent://timer#Intent;action=android.intent.action.SET_TIMER;i.android.intent.extra.alarm.LENGTH=${secs};S.android.intent.extra.alarm.MESSAGE=${encodeURIComponent(label || 'JARVIS timer')};B.android.intent.extra.alarm.SKIP_UI=true;end`);
  // browser fallback notification
  if ('Notification' in window && Notification.permission === 'granted') {
    setTimeout(() => { new Notification('JARVIS', { body: (label || 'Timer') + ' — time is up.' }); jarvisSpeak((label || 'Your timer') + ' is up, sir.'); }, secs * 1000);
  }
  return `Timer started for ${minutes} minute(s).`;
}
function doAddEvent(title, date, time, type) {
  if (!title || !date) return 'Need a title and date.';
  const ev = { id: Date.now() + Math.random(), title, date, time: time || '', type: type || 'event' };
  J.events.push(ev); LS.setJSON('jarvis_events', J.events);
  renderCalendar(); renderEvents(); updateGreeting();
  if (type === 'alarm' || type === 'reminder') scheduleNotification(title, date, time);
  return `${cap(type)} "${title}" added for ${date}${time ? ' ' + time : ''}.`;
}
function doSendEmail(to, subject, body) {
  const url = `mailto:${encodeURIComponent(to || '')}?subject=${encodeURIComponent(subject || '')}&body=${encodeURIComponent(body || '')}`;
  $('emailTo').value = to || ''; $('emailSubject').value = subject || ''; $('emailBody').value = body || '';
  openExternal(url);
  return `Mail composer opened to ${to || 'recipient'}.`;
}
async function doCall(number, name) {
  if (!number) { const picked = await pickContact(); if (picked?.tel) number = picked.tel; if (picked?.name) name = picked.name; }
  if (!number) return 'No number available — opening the dialler.';
  openExternal('tel:' + number.replace(/\s/g, ''));
  return `Calling ${name || number}.`;
}
async function doText(number, message) {
  if (!number) { const picked = await pickContact(); if (picked?.tel) number = picked.tel; }
  const url = number ? `sms:${number.replace(/\s/g, '')}?body=${encodeURIComponent(message || '')}` : `sms:?body=${encodeURIComponent(message || '')}`;
  openExternal(url);
  return `Message ready${number ? ' to ' + number : ''}.`;
}
function doRemember(fact) {
  if (!fact) return 'Nothing to remember.';
  if (!J.memory.includes(fact)) { J.memory.push(fact); LS.setJSON('jarvis_memory', J.memory); renderMemory(); }
  return 'Noted and stored.';
}

/* =====================================================================
   CONTACTS
   ===================================================================== */
async function pickContact() {
  if ('contacts' in navigator && 'select' in navigator.contacts) {
    try {
      const r = await navigator.contacts.select(['name', 'tel'], { multiple: false });
      if (r && r[0]) return { name: (r[0].name || [])[0], tel: (r[0].tel || [])[0] };
    } catch {}
  }
  return null;
}
async function pickAndCall() {
  const c = await pickContact();
  if (c?.tel) { openExternal('tel:' + c.tel.replace(/\s/g, '')); showToast('Calling ' + (c.name || c.tel)); }
  else openExternal('tel:');
}

/* =====================================================================
   WEATHER  (Open-Meteo — no API key)
   ===================================================================== */
const WMO = {
  0:['Clear','☀️'],1:['Mainly clear','🌤️'],2:['Partly cloudy','⛅'],3:['Overcast','☁️'],
  45:['Fog','🌫️'],48:['Rime fog','🌫️'],51:['Light drizzle','🌦️'],53:['Drizzle','🌦️'],55:['Heavy drizzle','🌧️'],
  61:['Light rain','🌧️'],63:['Rain','🌧️'],65:['Heavy rain','🌧️'],66:['Freezing rain','🌧️'],67:['Freezing rain','🌧️'],
  71:['Light snow','🌨️'],73:['Snow','🌨️'],75:['Heavy snow','❄️'],77:['Snow grains','❄️'],
  80:['Showers','🌦️'],81:['Showers','🌦️'],82:['Violent showers','⛈️'],85:['Snow showers','🌨️'],86:['Snow showers','🌨️'],
  95:['Thunderstorm','⛈️'],96:['Thunderstorm','⛈️'],99:['Hail storm','⛈️'],
};
const wmo = c => WMO[c] || ['—','🌡️'];

async function geocode(city) {
  const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`);
  const d = await r.json();
  if (!d.results || !d.results.length) return null;
  const g = d.results[0];
  return { lat: g.latitude, lon: g.longitude, name: [g.name, g.admin1, g.country_code].filter(Boolean).join(', ') };
}

async function getCoords() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, name: 'Current location' }),
      () => resolve(null), { timeout: 8000, maximumAge: 600000 }
    );
  });
}

async function fetchWeather(loc) {
  const unit = J.units === 'imperial' ? '&temperature_unit=fahrenheit&wind_speed_unit=mph' : '';
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=7${unit}`;
  const r = await fetch(u); const d = await r.json();
  d._loc = loc; d._deg = J.units === 'imperial' ? '°F' : '°C';
  return d;
}

async function loadWeather(useGeo, silent) {
  const card = $('weatherNow');
  if (!silent) card.innerHTML = '<div class="wx-loc">Locating…</div><div class="wx-temp"><span class="loading"></span></div>';
  let loc = null;
  if (useGeo) loc = await getCoords();
  if (!loc) loc = await getCoords();
  if (!loc) { if (!silent) return manualWeather(); else return; }
  try {
    const d = await fetchWeather(loc);
    J.lastWeather = d; renderWeather(d);
  } catch { if (!silent) card.innerHTML = '<div class="wx-desc">Weather unavailable.</div>'; }
}

async function manualWeather() {
  const city = prompt('Which city?'); if (!city) return;
  const loc = await geocode(city);
  if (!loc) { showToast('City not found'); return; }
  try { const d = await fetchWeather(loc); J.lastWeather = d; renderWeather(d); switchPanel('weather'); }
  catch { showToast('Weather unavailable'); }
}

function renderWeather(d) {
  const c = d.current, [desc, ico] = wmo(c.weather_code), deg = d._deg;
  $('weatherNow').innerHTML = `
    <div class="wx-loc">${ico} ${d._loc.name}</div>
    <div class="wx-temp">${Math.round(c.temperature_2m)}°</div>
    <div class="wx-desc">${desc}</div>
    <div class="wx-meta">
      <div><div class="m-v">${Math.round(c.apparent_temperature)}${deg}</div><div class="m-l">Feels</div></div>
      <div><div class="m-v">${c.relative_humidity_2m}%</div><div class="m-l">Humidity</div></div>
      <div><div class="m-v">${Math.round(c.wind_speed_10m)}</div><div class="m-l">Wind</div></div>
    </div>`;
  $('hsWeather').textContent = Math.round(c.temperature_2m) + '°';
  const days = d.daily;
  $('wxForecast').innerHTML = days.time.map((t, i) => {
    const [, di] = wmo(days.weather_code[i]);
    const dn = new Date(t).toLocaleDateString('en-US', { weekday: 'short' });
    return `<div class="wx-day"><div class="d-name">${i === 0 ? 'TODAY' : dn}</div><div class="d-ico">${di}</div>
      <div class="d-temp">${Math.round(days.temperature_2m_max[i])}° / ${Math.round(days.temperature_2m_min[i])}°</div></div>`;
  }).join('');
}

async function weatherSummary(city) {
  let loc = city ? await geocode(city) : await getCoords();
  if (!loc && city) return `Could not find ${city}.`;
  if (!loc) return 'Location unavailable — ask the user for a city.';
  try {
    const d = await fetchWeather(loc); J.lastWeather = d; renderWeather(d);
    const c = d.current, [desc] = wmo(c.weather_code);
    return `${loc.name}: ${Math.round(c.temperature_2m)}${d._deg}, ${desc}, feels ${Math.round(c.apparent_temperature)}${d._deg}, humidity ${c.relative_humidity_2m}%, wind ${Math.round(c.wind_speed_10m)}.`;
  } catch { return 'Weather service unavailable.'; }
}

/* =====================================================================
   APP LAUNCHER
   ===================================================================== */
function launchApp(app) {
  app = (app || '').toLowerCase();
  const map = {
    camera: 'intent://#Intent;action=android.media.action.IMAGE_CAPTURE;end',
    maps: 'geo:0,0?q=', youtube: 'https://youtube.com', browser: 'https://google.com',
    settings: 'intent://#Intent;action=android.settings.SETTINGS;end',
    phone: 'tel:', messages: 'sms:', spotify: 'https://open.spotify.com', music: 'https://open.spotify.com',
  };
  const url = map[app];
  if (!url) { showToast('Unknown app: ' + app); return `I could not find ${app}.`; }
  openExternal(url);
  showToast('Launching ' + cap(app));
  return `Launching ${app}.`;
}

let torchOn = false, torchTrack = null;
async function toggleTorch() {
  try {
    if (!torchTrack) {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      torchTrack = s.getVideoTracks()[0];
    }
    torchOn = !torchOn;
    await torchTrack.applyConstraints({ advanced: [{ torch: torchOn }] });
    showToast('Torch ' + (torchOn ? 'on' : 'off'));
  } catch { showToast('Torch not available on this device'); }
}

function installApk(input) {
  const f = input.files[0]; if (!f) return;
  showToast(`${f.name} — open it in Files to install`);
}

/* =====================================================================
   FILES
   ===================================================================== */
function requestStorageAccess() {
  if ('showDirectoryPicker' in window) {
    window.showDirectoryPicker().then(listDir).catch(() => showToast('Access cancelled'));
  } else showToast('Use Open to pick files');
}
async function listDir(dir) {
  $('filePath').textContent = '📂 ' + dir.name;
  const list = $('fileList'); list.innerHTML = '';
  for await (const [name, h] of dir.entries()) {
    const row = document.createElement('div');
    row.className = 'file-item';
    row.innerHTML = `<span class="file-icon">${h.kind === 'directory' ? '📁' : fileIcon(name)}</span>
      <span class="file-name">${name}</span><span class="file-size">--</span><span class="file-date">--</span>`;
    list.appendChild(row);
  }
}
function handleFileUpload(input) {
  const files = Array.from(input.files); const list = $('fileList');
  $('filePath').textContent = `📂 ${files.length} file(s)`;
  files.forEach(f => {
    const row = document.createElement('div'); row.className = 'file-item';
    row.innerHTML = `<span class="file-icon">${fileIcon(f.name)}</span><span class="file-name">${f.name}</span>
      <span class="file-size">${fmtSize(f.size)}</span><span class="file-date">${new Date(f.lastModified).toLocaleDateString()}</span>`;
    row.onclick = () => previewFile(f);
    list.appendChild(row);
  });
  showToast(`${files.length} file(s) loaded`);
}
function previewFile(f) {
  const p = $('filePreview'); p.classList.remove('hidden');
  if (f.type.startsWith('image/')) p.innerHTML = `<img src="${URL.createObjectURL(f)}" style="max-width:100%;border-radius:10px" />`;
  else if (f.type.startsWith('text/') || /\.(txt|md|json|js|css|html|csv)$/i.test(f.name)) {
    const r = new FileReader(); r.onload = e => p.innerHTML = `<pre style="font-size:.74rem;white-space:pre-wrap;color:var(--text)">${esc(e.target.result.slice(0, 800))}</pre>`; r.readAsText(f);
  } else p.innerHTML = `<div style="color:var(--text-dim)">📄 ${f.name} — ${fmtSize(f.size)}</div>`;
}
function fileIcon(n) {
  const e = n.split('.').pop().toLowerCase();
  const m = { pdf:'📄',doc:'📝',docx:'📝',xls:'📊',xlsx:'📊',jpg:'🖼️',jpeg:'🖼️',png:'🖼️',gif:'🖼️',
    mp4:'🎬',mp3:'🎵',wav:'🎵',zip:'📦',apk:'📦',txt:'📃',js:'💻',py:'💻',html:'🌐',css:'🎨',json:'🔧' };
  return m[e] || '📄';
}
function fmtSize(b) { return b < 1024 ? b + 'B' : b < 1048576 ? (b/1024).toFixed(1)+'KB' : (b/1048576).toFixed(1)+'MB'; }

/* =====================================================================
   EMAIL
   ===================================================================== */
function sendEmail() {
  const to = $('emailTo').value.trim(), s = $('emailSubject').value.trim(), b = $('emailBody').value.trim();
  if (!to) { showToast('Add a recipient'); return; }
  openExternal(`mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(s)}&body=${encodeURIComponent(b)}`);
  $('emailStatus').textContent = '✅ Mail composer opened for ' + to;
  jarvisSpeak('Opening your mail composer, sir.');
}
async function aiDraftEmail() {
  if (!J.apiKey) { showToast('Add an API key in Settings'); return; }
  const to = $('emailTo').value || 'the recipient', s = $('emailSubject').value || 'the matter at hand';
  $('emailStatus').textContent = 'Drafting…';
  try {
    const d = await geminiGenerate([{ role: 'user', parts: [{ text: `Write a concise, professional email body to ${to} about "${s}". Body only — no subject line, no placeholders.` }] }], null);
    const text = d?.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || '';
    $('emailBody').value = text.trim();
    $('emailStatus').textContent = '✍️ Draft ready';
  } catch { $('emailStatus').textContent = 'Draft failed'; }
}

/* =====================================================================
   CALENDAR
   ===================================================================== */
let calDate = new Date();
function renderCalendar() {
  const w = $('calendarWidget'); if (!w) return;
  const y = calDate.getFullYear(), m = calDate.getMonth(), today = new Date();
  const first = new Date(y, m, 1).getDay(), days = new Date(y, m + 1, 0).getDate();
  let h = `<div class="cal-header"><button class="tool-btn" onclick="changeMonth(-1)">◀</button>
    <span>${calDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }).toUpperCase()}</span>
    <button class="tool-btn" onclick="changeMonth(1)">▶</button></div><div class="cal-grid">
    ${['S','M','T','W','T','F','S'].map(d => `<div class="cal-day-header">${d}</div>`).join('')}`;
  for (let i = 0; i < first; i++) h += '<div class="cal-day other-month"></div>';
  for (let d = 1; d <= days; d++) {
    const ds = `${y}-${pad(m+1)}-${pad(d)}`;
    const isT = d === today.getDate() && m === today.getMonth() && y === today.getFullYear();
    const ev = J.events.some(e => e.date === ds);
    h += `<div class="cal-day${isT ? ' today' : ''}${ev ? ' has-event' : ''}" onclick="selectDate('${ds}')">${d}</div>`;
  }
  w.innerHTML = h + '</div>';
}
function changeMonth(d) { calDate.setMonth(calDate.getMonth() + d); renderCalendar(); }
function selectDate(ds) { $('eventDate').value = ds; showToast('Selected ' + ds); }
function addEvent() {
  const t = $('eventTitle').value.trim(), d = $('eventDate').value, tm = $('eventTime').value, ty = $('eventType').value;
  if (!t || !d) { showToast('Need a title and date'); return; }
  doAddEvent(t, d, tm, ty);
  if (ty === 'event' && confirm('Also add to Google Calendar?')) {
    const start = d.replace(/-/g, '') + (tm ? 'T' + tm.replace(':', '') + '00' : '');
    openExternal(`https://calendar.google.com/calendar/r/eventedit?text=${encodeURIComponent(t)}&dates=${start}/${start}`);
  }
  if (ty === 'alarm') doSetAlarm(tm || '09:00', t);
  showToast(cap(ty) + ' added');
  jarvisSpeak(`${ty} set: ${t}.`);
  $('eventTitle').value = '';
}
function renderEvents() {
  const list = $('eventsList'); if (!list) return;
  const up = [...J.events].sort((a, b) => new Date(a.date + 'T' + (a.time || '00:00')) - new Date(b.date + 'T' + (b.time || '00:00')))
    .filter(e => new Date(e.date + 'T' + (e.time || '23:59')) >= new Date());
  const ic = { event: '📅', alarm: '⏰', reminder: '🔔' };
  list.innerHTML = '<div class="section-title">Upcoming</div>' + (up.length
    ? up.map(e => `<div class="event-item"><span class="event-icon">${ic[e.type] || '📅'}</span>
        <div class="event-info"><div class="event-title">${esc(e.title)}</div>
        <div class="event-datetime">${e.date}${e.time ? ' · ' + e.time : ''}</div></div>
        <button class="icon-x" onclick="deleteEvent(${e.id})">✕</button></div>`).join('')
    : '<div class="no-events">No events scheduled.</div>');
}
function deleteEvent(id) {
  J.events = J.events.filter(e => e.id != id); LS.setJSON('jarvis_events', J.events);
  renderCalendar(); renderEvents(); updateGreeting(); showToast('Removed');
}
function connectGoogleCalendar() { openExternal('https://calendar.google.com'); }
function scheduleNotification(title, date, time) {
  if (!('Notification' in window)) return;
  Notification.requestPermission().then(p => {
    if (p !== 'granted') return;
    const when = new Date(`${date}T${time || '09:00'}`) - Date.now();
    if (when > 0 && when < 86400000 * 7) setTimeout(() => { new Notification('JARVIS', { body: title, icon: 'icon-192.png' }); jarvisSpeak('Reminder, sir: ' + title); }, when);
  });
}

/* =====================================================================
   SCREEN READER  (Gemini vision)
   ===================================================================== */
function captureScreen() {
  if (!navigator.mediaDevices?.getDisplayMedia) { showToast('Capture unsupported — upload an image instead'); return; }
  navigator.mediaDevices.getDisplayMedia({ video: true }).then(stream => {
    const v = document.createElement('video'); v.srcObject = stream; v.play();
    v.onloadedmetadata = () => {
      const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
      c.getContext('2d').drawImage(v, 0, 0); stream.getTracks().forEach(t => t.stop());
      analyzeImage(c.toDataURL('image/png'));
    };
  }).catch(() => showToast('Capture cancelled'));
}
function analyzeScreenshot(input) {
  const f = input.files[0]; if (!f) return;
  const r = new FileReader(); r.onload = e => analyzeImage(e.target.result); r.readAsDataURL(f);
}
async function analyzeImage(dataUrl) {
  $('screenPreview').innerHTML = `<img src="${dataUrl}" style="max-width:100%;max-height:280px;object-fit:contain;border-radius:10px" />`;
  const out = $('screenResult'); out.innerHTML = '<span class="loading"></span> Reading screen…';
  if (!J.apiKey) { out.textContent = 'Add a Gemini API key in Settings for screen analysis.'; return; }
  try {
    const [meta, b64] = dataUrl.split(',');
    const mime = meta.split(';')[0].split(':')[1];
    const body = { contents: [{ parts: [
      { text: 'Read all text on this screen, then explain in one short paragraph what it shows and any action the user likely wants.' },
      { inline_data: { mime_type: mime, data: b64 } }
    ]}] };
    const res = await fetch(ENDPOINT(J.model, 'generateContent', J.apiKey), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await res.json();
    const text = d?.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || 'Could not read the screen.';
    out.innerHTML = `<div class="section-title">Analysis</div><div style="white-space:pre-wrap">${esc(text)}</div>`;
    jarvisSpeak(stripForSpeech(text).slice(0, 220));
  } catch { out.textContent = 'Analysis failed — check the API key.'; }
}

/* =====================================================================
   MEMORY PANEL
   ===================================================================== */
function renderMemory() {
  const list = $('memList'); if (!list) return;
  list.innerHTML = J.memory.length
    ? J.memory.map((m, i) => `<div class="mem-item"><span class="m-txt">${esc(m)}</span><button class="icon-x" onclick="deleteMemory(${i})">✕</button></div>`).join('')
    : '<div class="no-events">JARVIS has not stored anything yet. Tell it something to remember.</div>';
}
function addMemoryManual() {
  const v = $('memInput').value.trim(); if (!v) return;
  J.memory.push(v); LS.setJSON('jarvis_memory', J.memory); $('memInput').value = ''; renderMemory(); showToast('Remembered');
}
function deleteMemory(i) { J.memory.splice(i, 1); LS.setJSON('jarvis_memory', J.memory); renderMemory(); }

/* =====================================================================
   CHAT RENDERING
   ===================================================================== */
function addMessage(role, text, animate) {
  const c = $('chatMessages');
  const div = document.createElement('div'); div.className = 'message ' + (role === 'user' ? 'user' : 'jarvis');
  const av = document.createElement('div'); av.className = 'msg-avatar'; av.textContent = role === 'user' ? 'U' : 'J';
  const bub = document.createElement('div'); bub.className = 'msg-bubble';
  const nm = document.createElement('div'); nm.className = 'msg-name'; nm.textContent = role === 'user' ? 'YOU' : 'JARVIS';
  const tx = document.createElement('div'); tx.className = 'msg-text';
  const tm = document.createElement('div'); tm.className = 'msg-time'; tm.textContent = nowTime();
  bub.append(nm, tx, tm); div.append(av, bub); c.appendChild(div); c.scrollTop = c.scrollHeight;
  if (animate && role === 'jarvis') typewriter(tx, text, c); else tx.innerHTML = mdLite(text);
  return div;
}
function typewriter(el, text, scroller) {
  const html = mdLite(text);
  // reveal plain text fast, then set final HTML (keeps formatting + speed)
  let i = 0; const plain = text;
  const speed = plain.length > 400 ? 4 : 12;
  const iv = setInterval(() => {
    i += Math.ceil(plain.length / 60) || 1;
    el.textContent = plain.slice(0, i);
    scroller.scrollTop = scroller.scrollHeight;
    if (i >= plain.length) { clearInterval(iv); el.innerHTML = html; }
  }, speed);
}
let typingEl = null;
function addTyping() {
  const c = $('chatMessages');
  const div = document.createElement('div'); div.className = 'message jarvis'; div.id = 'typing';
  div.innerHTML = `<div class="msg-avatar">J</div><div class="msg-bubble"><div class="typing-indicator"><div class="typing-dot"></div><div class="typing-dot"></div><div class="typing-dot"></div></div></div>`;
  c.appendChild(div); c.scrollTop = c.scrollHeight; return 'typing';
}
function removeTyping() { const e = $('typing'); if (e) e.remove(); }
function showToolTag(name) {
  const map = { set_alarm:'⏰ Alarm', set_timer:'⏱️ Timer', add_calendar_event:'📅 Calendar', send_email:'✉️ Email',
    call_contact:'📞 Call', text_contact:'💬 Text', open_app:'📱 Launch', get_weather:'🌤️ Weather',
    web_search:'🔎 Web search', remember_fact:'🧠 Memory', navigate:'🧭 Navigate', set_theme:'🎨 Theme' };
  const c = $('chatMessages'); const t = $('typing');
  const tag = document.createElement('div'); tag.style.cssText = 'align-self:flex-start;margin:-4px 0 0 42px';
  tag.innerHTML = `<span class="tool-tag">${map[name] || name}</span>`;
  if (t) c.insertBefore(tag, t); else c.appendChild(tag);
  c.scrollTop = c.scrollHeight;
}

/* =====================================================================
   SETTINGS
   ===================================================================== */
function loadSettingsUI() {
  if ($('apiKeyInput')) $('apiKeyInput').value = J.apiKey;
  if ($('modelSelect')) $('modelSelect').value = J.model;
  if ($('voiceSelect')) $('voiceSelect').value = J.voiceMode;
  if ($('wakeWord')) $('wakeWord').value = J.wakeWord;
  if ($('autoSpeak')) $('autoSpeak').checked = J.autoSpeak;
  if ($('alwaysListen')) $('alwaysListen').checked = J.alwaysListen;
  if ($('hudEffects')) $('hudEffects').checked = J.effects;
  if (!J.effects && window.JarvisField) JarvisField.setEnabled(false);
  document.querySelectorAll('.theme-chip').forEach(c => c.classList.toggle('sel', c.dataset.theme === J.theme));
}
function saveApiKey() { J.apiKey = $('apiKeyInput').value.trim(); LS.set('jarvis_api_key', J.apiKey); showToast('API key saved'); if (J.apiKey) jarvisSpeak('Neural core online, sir.'); }
function saveModel() { J.model = $('modelSelect').value; LS.set('jarvis_model', J.model); showToast('Model: ' + J.model); }
function saveVoice() { J.voiceMode = $('voiceSelect').value; LS.set('jarvis_voice', J.voiceMode); pickVoice(); jarvisSpeak('Voice profile updated.'); }
function saveSettings() {
  J.autoSpeak = $('autoSpeak').checked; J.wakeWord = ($('wakeWord').value || 'hey jarvis').toLowerCase();
  LS.set('jarvis_autospeak', J.autoSpeak); LS.set('jarvis_wakeword', J.wakeWord); showToast('Settings saved');
}
function toggleAlwaysListen() {
  J.alwaysListen = $('alwaysListen').checked; LS.set('jarvis_alwayslisten', J.alwaysListen);
  if (J.alwaysListen) startWakeLoop(); else stopWakeLoop();
}
function toggleHudEffects() { J.effects = $('hudEffects').checked; LS.set('jarvis_effects', J.effects); if (window.JarvisField) JarvisField.setEnabled(J.effects); }
function setTheme(t) { applyTheme(t); J.theme = t; LS.set('jarvis_theme', t); document.querySelectorAll('.theme-chip').forEach(c => c.classList.toggle('sel', c.dataset.theme === t)); }
function applyTheme(t, silent) {
  document.body.classList.remove('theme-gold', 'theme-red');
  if (t === 'gold') document.body.classList.add('theme-gold');
  if (t === 'red') document.body.classList.add('theme-red');
  if (window.JarvisField) JarvisField.refreshAccent();
  if (!silent) showToast('Theme: ' + t);
}
function requestPermissions() {
  if ('Notification' in window) Notification.requestPermission();
  navigator.mediaDevices?.getUserMedia({ audio: true }).then(s => s.getTracks().forEach(t => t.stop())).catch(() => {});
  navigator.geolocation?.getCurrentPosition(() => {}, () => {});
  showToast('Permission prompts sent'); jarvisSpeak('Requesting device permissions, sir. Please approve each prompt.');
}
function clearConversation() {
  J.history = []; LS.setJSON('jarvis_history', []); $('chatMessages').innerHTML = '';
  addMessage('jarvis', 'Conversation cleared. A clean slate, sir.'); showToast('History cleared');
}

/* =====================================================================
   HISTORY PERSISTENCE
   ===================================================================== */
function trimHistory() { if (J.history.length > 30) J.history = J.history.slice(-30); }
function saveHistory() { trimHistory(); LS.setJSON('jarvis_history', J.history); }
function restoreHistory() {
  const c = $('chatMessages'); if (!c) return;
  const shown = J.history.filter(m => m.parts?.some(p => p.text)).slice(-12);
  if (!shown.length) { addMessage('jarvis', 'Good day. I am J.A.R.V.I.S, online and at your service. Ask me anything, or give me a command.'); return; }
  shown.forEach(m => { const text = m.parts.map(p => p.text).filter(Boolean).join(''); if (text) addMessage(m.role === 'user' ? 'user' : 'jarvis', text); });
}

/* =====================================================================
   HELPERS
   ===================================================================== */
function openExternal(url) { try { const w = window.open(url, '_blank'); if (!w) location.href = url; } catch { try { location.href = url; } catch {} } }
function parseClock(s) {
  s = String(s || '').trim().toLowerCase();
  let h = 9, m = 0;
  const mt = s.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/);
  if (mt) { h = parseInt(mt[1], 10); m = mt[2] ? parseInt(mt[2], 10) : 0;
    if (mt[3] === 'pm' && h < 12) h += 12; if (mt[3] === 'am' && h === 12) h = 0; }
  return { h: Math.max(0, Math.min(23, h)), m: Math.max(0, Math.min(59, m)) };
}
function pad(n) { return String(n).padStart(2, '0'); }
function cap(s) { return (s || '').charAt(0).toUpperCase() + (s || '').slice(1); }
function nowTime() { return new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }); }
function esc(s) { return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
function mdLite(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}
function stripForSpeech(s) { return String(s).replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim(); }
function showToast(msg) {
  const t = $('toast'); if (!t) return;
  t.textContent = msg; t.classList.add('show');
  clearTimeout(showToast._t); showToast._t = setTimeout(() => t.classList.remove('show'), 2800);
}

/* service worker (PWA fallback; harmless inside Capacitor) */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

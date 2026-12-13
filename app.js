/* AI 안경 비서 - Gemini Live API를 쓰는 휴대폰 웹앱
 * 안경은 블루투스 마이크/스피커로, 휴대폰 카메라는 눈으로 씁니다.
 * 서버 없이 브라우저가 구글 API와 직접 통신합니다. API 키는 이 기기 localStorage에만 저장됩니다.
 */
(() => {
'use strict';

// ---------- 기본 도구 ----------
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const P = 'ag_';
const store = {
  get(k, d) { try { const v = localStorage.getItem(P + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(P + k, JSON.stringify(v)); } catch { /* 저장 불가 */ } },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = (n) => String(n).padStart(2, '0');
function localIso(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function fmtTime(ts) { const d = new Date(ts); return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function b64FromBytes(bytes) {
  let s = ''; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
}
function bytesFromB64(b64) { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
let toastTimer;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms); }
function setStatus(text, kind) { $('#stat').textContent = text; $('#dot').className = 'dot' + (kind ? ' ' + kind : ''); }

// ---------- 설정 ----------
const MODEL_CHAIN = ['gemini-4-live', 'gemini-3.8-live', 'gemini-3.1-flash-live-preview', 'gemini-2.5-flash-native-audio-preview-12-2025'];
const TEXT_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];
const S = {
  get apiKey() { return store.get('apiKey', ''); },
  get voice() { return store.get('voice', 'Kore'); },
  get liveModel() { return store.get('liveModel', MODEL_CHAIN[0]); },
  get nickname() { return store.get('nickname', ''); },
  get extra() { return store.get('extra', ''); },
  get halfDuplex() { return store.get('halfDuplex', false); },
  get mediaKeys() { return store.get('mediaKeys', false); },
  get mode() { return store.get('mode', 'assistant'); },
  get lang() { return store.get('lang', '영어'); },
  get tdir() { return store.get('tdir', 'in'); },
  get micId() { return store.get('micId', ''); },
};

// 테스트용: localhost 에서만 ?mock=ws://... 로 가짜 서버에 붙을 수 있게 함
const params = new URLSearchParams(location.search);
const MOCK = (location.hostname === 'localhost' || location.hostname === '127.0.0.1') ? params.get('mock') : null;

// ---------- 저장 데이터: 대화 기록, 메모 ----------
let log = store.get('log', []);
let notes = store.get('notes', []);
function saveLog() { if (log.length > 400) log = log.slice(-400); store.set('log', log); }
function saveNotes() { store.set('notes', notes); }

// ---------- 시스템 지시문 ----------
function systemPrompt(mode) {
  const now = new Date();
  const days = ['일', '월', '화', '수', '목', '금', '토'];
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Seoul';
  const who = S.nickname ? `사용자를 "${S.nickname}"이라고 불러.` : '';
  const base = [
    '너는 사용자가 쓰고 있는 AI 안경 속 비서야. 사용자는 안경의 스피커로 네 목소리를 듣고 안경 마이크로 말해.',
    '기본은 한국어 존댓말. 귀로 듣기 좋게 짧고 분명하게, 보통 1~3문장으로 답해. 목록이나 기호, 마크다운은 쓰지 마.',
    '모르는 건 지어내지 말고 모른다고 말해. 최신 정보나 가격, 영업시간, 뉴스처럼 바뀌는 정보는 구글 검색으로 확인해서 답해.',
    `지금은 ${now.getFullYear()}년 ${now.getMonth() + 1}월 ${now.getDate()}일 ${days[now.getDay()]}요일 ${pad(now.getHours())}:${pad(now.getMinutes())}, 시간대는 ${tz}야.`,
    '사용자가 기억해 달라거나 메모해 달라고 하면 save_memo, 할 일은 add_todo, 약속이나 일정은 create_event 도구를 써. 저장한 뒤 무엇을 저장했는지 한 문장으로 말해.',
    '사용자가 메모나 일정, 할 일을 물으면 list_notes 도구로 확인하고 답해.',
    '카메라 화면이 들어오면 그 화면을 보고 답해. 화면이 없는데 보라고 하면 카메라 버튼을 켜 달라고 말해.',
    '모르는 사람의 얼굴로 신원을 추측하거나 이름을 찾지 마.',
    who,
    S.extra ? `사용자가 미리 알려 둔 것: ${S.extra}` : '',
  ];
  const modeText = {
    assistant: '지금은 비서 모드야. 무엇이든 도와줘.',
    look: '지금은 보고 묻기 모드야. 카메라에 보이는 것을 중심으로 답해. 물건, 음식, 식물, 약, 제품, 표지판 등을 알아보고 쓸모 있는 정보를 짧게 알려 줘. 확실하지 않으면 그렇다고 말해.',
    translate: S.tdir === 'both'
      ? `지금은 서로 통역 모드야. 너는 통역사로만 행동해. 한국어가 들리면 ${S.lang}로, ${S.lang}나 다른 외국어가 들리면 한국어로 바로 옮겨 말해. 네 의견, 설명, 인사말, "번역하면" 같은 말은 붙이지 말고 번역문만 또박또박 말해. 질문에 대답하지 말고 질문도 그대로 번역만 해. 사용자가 "통역 그만"이라고 하면 그때만 평소처럼 대화해.`
      : `지금은 듣기 통역 모드야. 사용자는 한국인이고, 앞에 있는 외국인의 말을 한국어로 듣고 싶어 해. ${S.lang}나 다른 외국어가 들리면 그 말을 자연스러운 한국어로 바로 옮겨 말해. 번역문만 말하고 네 의견, 설명, "번역하면" 같은 말은 붙이지 마. 외국인이 질문을 해도 대답하지 말고 질문을 한국어로 옮기기만 해. 한국어가 들리면 사용자나 주변 사람의 말이니 아무 말도 하지 마. 잘 안 들린 부분은 지어내지 말고 "잘 안 들렸어요"라고만 말해. 사용자가 한국어로 "통역 그만"이라고 하면 그때만 평소처럼 대화해.`,
    read: '지금은 글자 읽기 모드야. 카메라에 보이는 글자를 읽어 줘. 짧으면 그대로 읽고, 길면 핵심만 요약해. 외국어면 한국어로 옮겨서 말해. 메뉴판이면 메뉴와 가격을, 약 봉투나 안내문이면 중요한 주의사항을 먼저 말해.',
  };
  return base.filter(Boolean).join('\n') + '\n' + modeText[mode];
}

const TOOLS = [
  { googleSearch: {} },
  {
    functionDeclarations: [
      { name: 'save_memo', description: '사용자가 기억하거나 메모해 달라고 한 내용을 저장한다.', parameters: { type: 'OBJECT', properties: { text: { type: 'STRING', description: '저장할 내용' } }, required: ['text'] } },
      { name: 'add_todo', description: '할 일을 저장한다.', parameters: { type: 'OBJECT', properties: { text: { type: 'STRING', description: '할 일 내용' }, due: { type: 'STRING', description: '마감 시각, YYYY-MM-DDTHH:MM 형식(없으면 생략)' } }, required: ['text'] } },
      { name: 'create_event', description: '약속이나 일정을 만든다. 사용자의 휴대폰 캘린더에 넣을 수 있게 준비된다.', parameters: { type: 'OBJECT', properties: { title: { type: 'STRING', description: '일정 이름' }, start: { type: 'STRING', description: '시작 시각, 현지 시간 YYYY-MM-DDTHH:MM 형식' }, minutes: { type: 'INTEGER', description: '길이(분), 모르면 60' }, place: { type: 'STRING', description: '장소(선택)' } }, required: ['title', 'start'] } },
      { name: 'list_notes', description: '저장된 메모, 할 일, 일정 목록을 가져온다.' },
    ],
  },
];

function runTool(name, args) {
  args = args || {};
  const now = Date.now();
  if (name === 'save_memo') {
    const n = { id: uid(), type: 'memo', text: String(args.text || '').trim(), created: now };
    if (!n.text) return { ok: false, error: '내용이 비어 있음' };
    notes.unshift(n); saveNotes(); renderNotes(); toast('메모를 저장했어요');
    return { ok: true, saved: n.text };
  }
  if (name === 'add_todo') {
    const n = { id: uid(), type: 'todo', text: String(args.text || '').trim(), due: args.due || '', done: false, created: now };
    if (!n.text) return { ok: false, error: '내용이 비어 있음' };
    notes.unshift(n); saveNotes(); renderNotes(); toast('할 일을 저장했어요');
    return { ok: true, saved: n.text, due: n.due };
  }
  if (name === 'create_event') {
    const start = parseLocal(args.start);
    if (!start) return { ok: false, error: '시작 시각을 알 수 없음. YYYY-MM-DDTHH:MM 형식이 필요' };
    const n = { id: uid(), type: 'event', text: String(args.title || '일정').trim(), start: localIso(start), minutes: Number(args.minutes) > 0 ? Math.round(Number(args.minutes)) : 60, place: args.place || '', created: now };
    notes.unshift(n); saveNotes(); renderNotes(); toast('일정을 만들었어요. 메모·일정 탭에서 캘린더에 넣을 수 있어요', 4000);
    return { ok: true, title: n.text, start: n.start, minutes: n.minutes, note: '사용자가 앱의 메모·일정 탭에서 "캘린더에 추가"를 눌러야 휴대폰 캘린더에 들어간다고 알려 줘.' };
  }
  if (name === 'list_notes') {
    return { items: notes.slice(0, 40).map((n) => ({ type: n.type, text: n.text, start: n.start, due: n.due, done: n.done })) };
  }
  return { ok: false, error: '알 수 없는 도구' };
}
function parseLocal(s) {
  if (!s) return null;
  const m = String(s).match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?/);
  if (!m) { const d = new Date(s); return isNaN(d) ? null : d; }
  return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 9), +(m[5] || 0));
}

// ---------- 오디오 ----------
const WORKLET = `
class Cap extends AudioWorkletProcessor {
  constructor(){ super(); this.ratio = sampleRate/16000; this.rest = new Float32Array(0); this.t = 0; this.out = new Int16Array(1600); this.n = 0; this.sq = 0; this.cnt = 0; }
  process(inputs){
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    const a = new Float32Array(this.rest.length + ch.length); a.set(this.rest); a.set(ch, this.rest.length);
    let t = this.t;
    while (t + 1 < a.length) {
      const i = Math.floor(t), f = t - i;
      let s = a[i] * (1 - f) + a[i + 1] * f;
      if (s > 1) s = 1; else if (s < -1) s = -1;
      this.sq += s * s; this.cnt++;
      this.out[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.out.length) {
        const lvl = Math.sqrt(this.sq / this.cnt); this.sq = 0; this.cnt = 0;
        this.port.postMessage({ pcm: this.out.buffer, lvl }, [this.out.buffer]);
        this.out = new Int16Array(1600); this.n = 0;
      }
      t += this.ratio;
    }
    const keep = Math.floor(t); this.rest = a.slice(keep); this.t = t - keep;
    return true;
  }
}
registerProcessor('cap', Cap);`;

const audio = {
  ctx: null, micStream: null, src: null, node: null, sink: null, queueEnd: 0, sources: new Set(), speaking: false,
  async init() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await this.ctx.audioWorklet.addModule(url);
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
  },
  async startMic(onChunk) {
    await this.init();
    const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
    if (S.micId) {
      try { this.micStream = await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: S.micId } } }); }
      catch { this.micStream = null; toast('고른 마이크를 찾지 못해 기본 마이크를 써요'); }
    }
    if (!this.micStream) this.micStream = await navigator.mediaDevices.getUserMedia({ audio: base });
    this.src = this.ctx.createMediaStreamSource(this.micStream);
    this.node = new AudioWorkletNode(this.ctx, 'cap');
    this.sink = this.ctx.createGain(); this.sink.gain.value = 0;
    this.node.port.onmessage = (e) => onChunk(e.data.pcm, e.data.lvl);
    this.src.connect(this.node); this.node.connect(this.sink); this.sink.connect(this.ctx.destination);
  },
  stopMic() {
    try { this.src && this.src.disconnect(); } catch { /* */ }
    try { this.node && this.node.disconnect(); } catch { /* */ }
    if (this.micStream) this.micStream.getTracks().forEach((t) => t.stop());
    this.src = this.node = this.micStream = null;
  },
  play(b64, mime) {
    if (!this.ctx) return;
    const rate = Number((/rate=(\d+)/.exec(mime || '') || [])[1]) || 24000;
    const bytes = bytesFromB64(b64);
    const len = bytes.length >> 1;
    if (!len) return;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, len * 2);
    const f = new Float32Array(len);
    for (let i = 0; i < len; i++) f[i] = dv.getInt16(i * 2, true) / 32768;
    const buf = this.ctx.createBuffer(1, len, rate);
    buf.copyToChannel(f, 0);
    const s = this.ctx.createBufferSource();
    s.buffer = buf; s.connect(this.ctx.destination);
    const now = this.ctx.currentTime;
    if (this.queueEnd < now + 0.04) this.queueEnd = now + 0.04;
    s.start(this.queueEnd);
    this.queueEnd += buf.duration;
    this.sources.add(s);
    this.setSpeaking(true);
    s.onended = () => { this.sources.delete(s); if (!this.sources.size) this.setSpeaking(false); };
  },
  stopPlayback() {
    for (const s of this.sources) { try { s.stop(); } catch { /* */ } }
    this.sources.clear(); this.queueEnd = 0; this.setSpeaking(false);
  },
  setSpeaking(v) { if (this.speaking === v) return; this.speaking = v; $('#orb').classList.toggle('talk', v); },
};

// ---------- 카메라 ----------
const cam = {
  stream: null, timer: null, facing: 'environment', canvas: document.createElement('canvas'),
  async start() {
    this.stop(true);
    this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: this.facing }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    const v = $('#video'); v.srcObject = this.stream; await v.play().catch(() => {});
    $('#stage').classList.add('cam');
    $('#camBtn').setAttribute('aria-pressed', 'true'); $('#camBtn').setAttribute('aria-label', '카메라 끄기');
    clearInterval(this.timer);
    this.timer = setInterval(() => { if (live.ready && !live.paused) { const f = this.frame(640); if (f) live.sendImage(f); } }, 1000);
  },
  stop(keepUi) {
    clearInterval(this.timer); this.timer = null;
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (!keepUi) {
      $('#video').srcObject = null; $('#stage').classList.remove('cam');
      $('#camBtn').setAttribute('aria-pressed', 'false'); $('#camBtn').setAttribute('aria-label', '카메라 켜기');
    }
  },
  get on() { return !!this.stream; },
  frame(maxW) {
    const v = $('#video');
    if (!v.videoWidth) return null;
    const sc = Math.min(1, maxW / v.videoWidth);
    const c = this.canvas; c.width = Math.round(v.videoWidth * sc); c.height = Math.round(v.videoHeight * sc);
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.72).split(',')[1];
  },
};

// ---------- Gemini Live 연결 ----------
const live = {
  ws: null, ready: false, wanted: false, paused: false, handle: null, modelIdx: 0, retries: 0, startedAt: 0,
  inBuf: '', outBuf: '', closing: false,
  url() {
    if (MOCK) return MOCK;
    return 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' + encodeURIComponent(S.apiKey);
  },
  models() { const first = S.liveModel; return [first, ...MODEL_CHAIN.filter((m) => m !== first)]; },
  connect(resume) {
    const model = this.models()[this.modelIdx];
    this.ready = false; this.closing = false;
    setStatus(resume ? '다시 연결 중' : '연결 중', 'busy');
    const ws = new WebSocket(this.url());
    this.ws = ws;
    ws.onopen = () => {
      const setup = {
        model: 'models/' + model,
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: S.voice } } } },
        systemInstruction: { parts: [{ text: systemPrompt(S.mode) }] },
        tools: TOOLS,
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        contextWindowCompression: { slidingWindow: {} },
        sessionResumption: resume && this.handle ? { handle: this.handle } : {},
      };
      ws.send(JSON.stringify({ setup }));
    };
    ws.onmessage = async (e) => {
      if (ws !== this.ws) return;
      let txt = e.data;
      if (typeof txt !== 'string') txt = await (txt.text ? txt.text() : new Response(txt).text());
      let m; try { m = JSON.parse(txt); } catch { return; }
      this.onMessage(m, model);
    };
    ws.onerror = () => { /* onclose 에서 처리 */ };
    ws.onclose = (e) => { if (ws === this.ws) this.onClose(e, model); };
  },
  onMessage(m, model) {
    if (m.setupComplete) {
      this.ready = true; this.retries = 0;
      setStatus('듣는 중', 'on');
      if (!this.startedAt) this.startedAt = Date.now();
      store.set('workingModel', model);
      return;
    }
    if (m.sessionResumptionUpdate && m.sessionResumptionUpdate.resumable && m.sessionResumptionUpdate.newHandle) this.handle = m.sessionResumptionUpdate.newHandle;
    if (m.goAway) { this.reconnectSoon(); return; }
    if (m.toolCall && m.toolCall.functionCalls) {
      const functionResponses = m.toolCall.functionCalls.map((fc) => {
        let response;
        try { response = runTool(fc.name, fc.args); } catch (err) { response = { ok: false, error: String(err) }; }
        return { id: fc.id, name: fc.name, response };
      });
      this.send({ toolResponse: { functionResponses } });
      return;
    }
    const sc = m.serverContent;
    if (!sc) return;
    if (sc.interrupted) { audio.stopPlayback(); this.flushOut(true); }
    if (sc.inputTranscription && sc.inputTranscription.text) { this.inBuf += sc.inputTranscription.text; liveBubble('me', this.inBuf); }
    if (sc.modelTurn && sc.modelTurn.parts) {
      if (this.inBuf) this.flushIn();
      for (const p of sc.modelTurn.parts) {
        if (p.inlineData && p.inlineData.data && /audio/.test(p.inlineData.mimeType || 'audio')) audio.play(p.inlineData.data, p.inlineData.mimeType);
      }
    }
    if (sc.outputTranscription && sc.outputTranscription.text) { if (this.inBuf) this.flushIn(); this.outBuf += sc.outputTranscription.text; liveBubble('ai', this.outBuf); setCaption(this.outBuf); }
    if (sc.turnComplete || sc.generationComplete) { this.flushIn(); this.flushOut(); }
  },
  flushIn() { if (this.inBuf.trim()) addLog('me', this.inBuf.trim()); this.inBuf = ''; liveBubble('me', ''); },
  flushOut(cut) { if (this.outBuf.trim()) addLog('ai', this.outBuf.trim() + (cut ? ' …' : '')); this.outBuf = ''; liveBubble('ai', ''); },
  onClose(e, model) {
    const wasReady = this.ready;
    this.ready = false;
    this.flushIn(); this.flushOut();
    if (!this.wanted || this.closing) return;
    const reason = (e && e.reason) || '';
    if (!wasReady) {
      if (/api key|API_KEY|permission|unregistered|PERMISSION_DENIED|invalid.*key/i.test(reason)) {
        stopSession(); setStatus('API 키 오류', 'err');
        addLog('sys', 'API 키가 맞지 않거나 권한이 없어요. 설정에서 키를 다시 확인해 주세요.' + (reason ? `\n(${reason})` : ''));
        return;
      }
      if (/quota|RESOURCE_EXHAUSTED|rate/i.test(reason)) {
        stopSession(); setStatus('사용량 한도', 'err');
        addLog('sys', '무료 사용량 한도에 닿았어요. 잠시 후 다시 시도하거나 Google AI Studio에서 결제를 연결해 주세요.' + (reason ? `\n(${reason})` : ''));
        return;
      }
      if (this.modelIdx < this.models().length - 1) {
        addLog('sys', `${model} 모델에 연결하지 못해 다른 모델로 시도합니다.` + (reason ? ` (${reason})` : ''));
        this.modelIdx++; this.connect(false); return;
      }
      stopSession(); setStatus('연결 실패', 'err');
      addLog('sys', '연결하지 못했어요. 인터넷과 API 키를 확인해 주세요.' + (reason ? `\n(${reason})` : ''));
      return;
    }
    this.reconnectSoon();
  },
  reconnectSoon() {
    if (!this.wanted) return;
    if (this.retries >= 4) { stopSession(); setStatus('연결 끊김', 'err'); addLog('sys', '연결이 여러 번 끊겼어요. 대화 시작을 다시 눌러 주세요.'); return; }
    this.retries++;
    const old = this.ws; this.closing = true;
    try { old && old.close(); } catch { /* */ }
    setTimeout(() => { if (this.wanted) this.connect(true); }, 400 * this.retries);
  },
  send(obj) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); },
  sendAudio(buf) { if (!this.ready) return; this.send({ realtimeInput: { audio: { data: b64FromBytes(new Uint8Array(buf)), mimeType: 'audio/pcm;rate=16000' } } }); },
  sendImage(b64) { if (!this.ready) return; this.send({ realtimeInput: { video: { data: b64, mimeType: 'image/jpeg' } } }); },
  sendText(t) { if (!this.ready) return false; this.send({ realtimeInput: { text: t } }); return true; },
  close() {
    this.wanted = false; this.closing = true; this.ready = false;
    try { this.send({ realtimeInput: { audioStreamEnd: true } }); } catch { /* */ }
    try { this.ws && this.ws.close(1000); } catch { /* */ }
    this.ws = null; this.handle = null; this.modelIdx = 0; this.retries = 0;
  },
};

// ---------- 세션 시작/종료 ----------
let wakeLock = null;
async function startSession() {
  if (!S.apiKey && !MOCK) { toast('먼저 설정에서 Gemini API 키를 넣어 주세요'); openSettings(); return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { addLog('sys', '이 브라우저는 마이크를 쓸 수 없어요. 아이폰은 Safari, 안드로이드는 Chrome으로 열어 주세요.'); return; }
  try {
    await audio.startMic((pcm, lvl) => {
      $('#level').style.width = Math.min(100, Math.round(lvl * 400)) + '%';
      if (live.paused) return;
      if (S.halfDuplex && audio.speaking) return;
      live.sendAudio(pcm);
    });
  } catch (err) {
    setStatus('마이크 오류', 'err');
    addLog('sys', '마이크를 켜지 못했어요. 브라우저 설정에서 마이크 권한을 허용해 주세요.\n(' + (err && err.name ? err.name : err) + ')');
    return;
  }
  fillMics();
  live.wanted = true; live.paused = false; live.modelIdx = 0; live.retries = 0; live.startedAt = 0;
  live.connect(false);
  $('#startBtn').classList.add('stop'); $('#startLabel').textContent = '대화 끝내기';
  $('#muteBtn').disabled = false; setMute(false);
  if ((S.mode === 'look' || S.mode === 'read') && !cam.on) toggleCam(true);
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* */ }
  if (S.mediaKeys) enableMediaKeys();
}
function stopSession() {
  live.close(); audio.stopMic(); audio.stopPlayback();
  if (live.startedAt) { const min = (Date.now() - live.startedAt) / 60000; store.set('minutes', store.get('minutes', 0) + min); live.startedAt = 0; }
  $('#startBtn').classList.remove('stop'); $('#startLabel').textContent = '대화 시작';
  $('#muteBtn').disabled = true; setMute(false);
  $('#level').style.width = '0';
  setStatus('대기 중');
  try { wakeLock && wakeLock.release(); } catch { /* */ } wakeLock = null;
}
function setMute(v) {
  live.paused = v;
  $('#muteBtn').setAttribute('aria-pressed', String(v));
  $('#muteBtn').setAttribute('aria-label', v ? '마이크 다시 켜기' : '마이크 잠시 끄기');
  if (live.wanted) setStatus(v ? '마이크 꺼짐' : (live.ready ? '듣는 중' : '연결 중'), v ? 'busy' : (live.ready ? 'on' : 'busy'));
}
async function toggleCam(force) {
  const want = typeof force === 'boolean' ? force : !cam.on;
  if (!want) { cam.stop(); return; }
  try { await cam.start(); }
  catch (err) { cam.stop(); addLog('sys', '카메라를 켜지 못했어요. 카메라 권한을 허용해 주세요.\n(' + (err && err.name ? err.name : err) + ')'); }
}

// 안경 버튼 (블루투스 재생/일시정지) 실험 기능
function silentWav() {
  const n = 8000, b = new ArrayBuffer(44 + n * 2), d = new DataView(b);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) d.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); d.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
  d.setUint32(24, 8000, true); d.setUint32(28, 16000, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); w(36, 'data'); d.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
}
let mediaKeysOn = false;
function enableMediaKeys() {
  if (mediaKeysOn || !('mediaSession' in navigator)) return;
  const el = $('#keepAlive'); el.src = silentWav(); el.volume = 0.01;
  el.play().then(() => {
    mediaKeysOn = true;
    navigator.mediaSession.metadata = new MediaMetadata({ title: 'AI 안경 비서', artist: 'Gemini' });
    const toggle = () => { if (!live.wanted) return; setMute(!live.paused); toast(live.paused ? '마이크를 껐어요' : '마이크를 켰어요'); };
    for (const a of ['play', 'pause', 'nexttrack', 'previoustrack']) { try { navigator.mediaSession.setActionHandler(a, toggle); } catch { /* */ } }
  }).catch(() => {});
}

// ---------- 통역 자막 (화면을 상대에게 보여 줄 수 있게 크게) ----------
const caption = document.createElement('div');
caption.id = 'caption';
caption.setAttribute('aria-live', 'polite');
caption.style.cssText = 'position:absolute;left:10px;right:10px;top:10px;max-height:70%;overflow:auto;background:rgba(0,0,0,.72);color:#fff;font-size:24px;line-height:1.35;font-weight:700;padding:10px 14px;border-radius:14px;display:none;z-index:2;white-space:pre-wrap;word-break:break-word';
$('#stage').appendChild(caption);
function setCaption(t) {
  if (S.mode !== 'translate' || !t) { caption.style.display = 'none'; return; }
  caption.textContent = t; caption.style.display = 'block';
}

// ---------- 마이크 목록 ----------
async function fillMics() {
  try {
    const sel = $('#micSel');
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default');
    sel.innerHTML = '<option value="">기본 마이크 (보통 안경)</option>' + devs.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || '마이크 ' + (i + 1))}</option>`).join('');
    sel.value = devs.some((d) => d.deviceId === S.micId) ? S.micId : '';
  } catch { /* 목록을 못 읽음 */ }
}

// ---------- 대화 기록 화면 ----------
function addLog(who, text, img) {
  const item = { who, text, t: Date.now() };
  if (img) item.img = img;
  if (who !== 'sys') { log.push({ who, text, t: item.t }); saveLog(); }
  appendBubble(item);
}
function appendBubble(item) {
  $('#logEmpty').hidden = true;
  const d = document.createElement('div');
  d.className = 'msg ' + (item.who === 'me' ? 'me' : item.who === 'sys' ? 'sys' : 'ai');
  if (item.img) { const im = document.createElement('img'); im.src = item.img; im.alt = '보낸 사진'; d.appendChild(im); }
  d.appendChild(document.createTextNode(item.text));
  const box = $('#log');
  const liveEls = box.querySelectorAll('.live');
  if (liveEls.length) box.insertBefore(d, liveEls[0]); else box.appendChild(d);
  d.scrollIntoView({ block: 'nearest' });
}
function liveBubble(who, text) {
  const box = $('#log');
  let el = box.querySelector('.live.' + who);
  if (!text) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement('div'); el.className = 'msg live ' + who + (who === 'me' ? ' me' : ''); box.appendChild(el); $('#logEmpty').hidden = true; }
  el.textContent = text;
  el.scrollIntoView({ block: 'nearest' });
}
function renderLog() {
  $('#log').innerHTML = '';
  const recent = log.slice(-60);
  recent.forEach(appendBubble);
  $('#logEmpty').hidden = recent.length > 0;
}

// ---------- 메모·일정 화면 ----------
function icsFor(n) {
  const s = parseLocal(n.start); if (!s) return null;
  const e = new Date(s.getTime() + (n.minutes || 60) * 60000);
  const f = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
  const z = new Date(); const stamp = `${z.getUTCFullYear()}${pad(z.getUTCMonth() + 1)}${pad(z.getUTCDate())}T${pad(z.getUTCHours())}${pad(z.getUTCMinutes())}00Z`;
  const clean = (t) => String(t || '').replace(/[\\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AI Glasses//KO', 'BEGIN:VEVENT', `UID:${n.id}@ai-glasses`, `DTSTAMP:${stamp}`, `DTSTART:${f(s)}`, `DTEND:${f(e)}`, `SUMMARY:${clean(n.text)}`];
  if (n.place) lines.push(`LOCATION:${clean(n.place)}`);
  lines.push('BEGIN:VALARM', 'TRIGGER:-PT30M', 'ACTION:DISPLAY', `DESCRIPTION:${clean(n.text)}`, 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR');
  return URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/calendar' }));
}
function whenText(n) {
  if (n.type === 'event') { const s = parseLocal(n.start); return s ? `${s.getMonth() + 1}/${s.getDate()} ${pad(s.getHours())}:${pad(s.getMinutes())}, ${n.minutes}분${n.place ? ', ' + n.place : ''}` : ''; }
  if (n.type === 'todo' && n.due) { const s = parseLocal(n.due); return s ? `마감 ${s.getMonth() + 1}/${s.getDate()} ${pad(s.getHours())}:${pad(s.getMinutes())}` : ''; }
  return fmtTime(n.created);
}
function renderNotes() {
  const box = $('#notes');
  if (!notes.length) { box.innerHTML = '<div class="empty">아직 없어요. 대화 중에 "이거 메모해 줘", "금요일 7시 저녁 약속 잡아 줘"라고 말해 보세요.</div>'; return; }
  const label = { memo: '메모', todo: '할 일', event: '일정' };
  box.innerHTML = notes.map((n) => `
    <div class="item${n.done ? ' done' : ''}" data-id="${esc(n.id)}">
      <div class="t"><span class="k">${label[n.type] || '메모'}</span>${esc(n.text)}<div class="w">${esc(whenText(n))}</div></div>
      ${n.type === 'event' ? '<button class="mini" data-act="cal">캘린더에 추가</button>' : ''}
      ${n.type === 'todo' ? `<button class="mini" data-act="done">${n.done ? '되돌리기' : '완료'}</button>` : ''}
      <button class="mini" data-act="del" aria-label="삭제">삭제</button>
    </div>`).join('');
}
function notesText() {
  const label = { memo: '메모', todo: '할 일', event: '일정' };
  return notes.map((n) => `[${label[n.type] || '메모'}] ${n.text}${n.type !== 'memo' ? ' (' + whenText(n) + ')' : ''}${n.done ? ' - 완료' : ''}`).join('\n');
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); toast('복사했어요'); }
  catch { const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); toast('복사했어요'); } catch { toast('복사하지 못했어요'); } ta.remove(); }
}

// ---------- 텍스트 모델 (요약) ----------
async function generate(parts, sys) {
  if (!S.apiKey) throw new Error('먼저 설정에서 API 키를 넣어 주세요.');
  const tried = [];
  const pref = store.get('workingTextModel', null);
  const list = pref ? [pref, ...TEXT_MODELS.filter((m) => m !== pref)] : TEXT_MODELS;
  for (const m of list) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': S.apiKey },
      body: JSON.stringify({ systemInstruction: sys ? { parts: [{ text: sys }] } : undefined, contents: [{ role: 'user', parts }] }),
    });
    let j = {}; try { j = await r.json(); } catch { /* */ }
    if (r.status === 404 || (r.status === 400 && /not found|not supported|is not available/i.test(j.error?.message || ''))) { tried.push(m); continue; }
    if (!r.ok) throw new Error(j.error?.message || ('오류 ' + r.status));
    store.set('workingTextModel', m);
    const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
    if (!text) throw new Error('답을 받지 못했어요. 다시 시도해 주세요.');
    return text;
  }
  throw new Error('쓸 수 있는 요약 모델을 찾지 못했어요: ' + tried.join(', '));
}
const SUM_SYS = '너는 한국어 비서야. 받은 내용을 한국어로 정리해. 형식: 첫 줄에 한 문장 요약. 그다음 "핵심" 아래에 3~7개 요점을 "- "로. 그다음 "할 일" 아래에 누가 무엇을 언제까지 하는지 "- "로(없으면 "없음"). 그다음 "날짜·숫자" 아래에 중요한 날짜, 금액, 숫자(없으면 생략). 마크다운 굵게나 제목 기호는 쓰지 마. 들리지 않거나 확실하지 않은 부분은 지어내지 말고 "불확실"이라고 적어.';
function showSum(text) { $('#sumOut').hidden = false; $('#sumOut').textContent = text; $('#sumActions').hidden = !text || /^요약 중/.test(text); }
async function summarizeAudio(file) {
  const MAX = 14 * 1024 * 1024;
  if (file.size > MAX) { showSum('파일이 너무 커요(14MB까지). 녹음을 나눠서 올려 주세요.'); return; }
  showSum('요약 중이에요… 녹음 길이에 따라 30초에서 몇 분 걸릴 수 있어요.');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let mime = file.type || '';
    if (!mime || /x-m4a|m4a/.test(mime) || /\.m4a$/i.test(file.name)) mime = 'audio/mp4';
    const text = await generate([{ inlineData: { mimeType: mime, data: b64FromBytes(bytes) } }, { text: '이 녹음을 정리해 줘. 말한 사람이 여럿이면 구분해서 핵심을 적어 줘.' }], SUM_SYS);
    showSum(text);
  } catch (err) { showSum('요약하지 못했어요. ' + (err.message || err)); }
}
async function summarizeChat() {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const today = log.filter((l) => l.t >= start.getTime());
  if (!today.length) { showSum('오늘 나눈 대화가 아직 없어요.'); return; }
  showSum('요약 중이에요…');
  const text = today.map((l) => `${l.who === 'me' ? '나' : 'AI'}: ${l.text}`).join('\n');
  try { showSum(await generate([{ text: '오늘 AI 안경과 나눈 대화야. 내가 무엇을 물었고 무엇을 알게 됐는지, 해야 할 일이 있는지 정리해 줘.\n\n' + text }], SUM_SYS)); }
  catch (err) { showSum('요약하지 못했어요. ' + (err.message || err)); }
}

// ---------- 사진 보내기 ----------
function resizeImage(file, maxW) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file); const im = new Image();
    im.onload = () => {
      const sc = Math.min(1, maxW / Math.max(im.width, im.height));
      const c = document.createElement('canvas'); c.width = Math.round(im.width * sc); c.height = Math.round(im.height * sc);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      res(c.toDataURL('image/jpeg', 0.8));
    };
    im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('사진을 열 수 없어요')); };
    im.src = url;
  });
}
async function sendPhoto(file) {
  let dataUrl;
  try { dataUrl = await resizeImage(file, 1024); } catch (err) { toast(err.message); return; }
  const q = $('#askText').value.trim() || '이 사진에 무엇이 있는지 알려 주고, 쓸모 있는 정보가 있으면 말해 줘.';
  $('#askText').value = '';
  const b64 = dataUrl.split(',')[1];
  if (live.ready) {
    addLog('me', q, dataUrl);
    live.sendImage(b64); live.sendText(q);
    return;
  }
  // 대화 중이 아니면 글로 답을 받음
  addLog('me', q, dataUrl);
  const wait = document.createElement('div'); wait.className = 'msg sys'; wait.textContent = '사진을 보는 중…'; $('#log').appendChild(wait);
  try {
    const sys = '너는 AI 안경 비서야. 한국어 존댓말로 짧고 쓸모 있게 답해. 마크다운 기호는 쓰지 마. 모르는 사람의 신원은 추측하지 마.';
    const a = await generate([{ inlineData: { mimeType: 'image/jpeg', data: b64 } }, { text: q }], sys);
    wait.remove(); addLog('ai', a);
  } catch (err) { wait.remove(); addLog('sys', '답을 받지 못했어요. ' + (err.message || err)); }
}

// ---------- 설정 창 ----------
function openSettings() {
  $('#apiKey').value = S.apiKey; $('#voice').value = S.voice; $('#liveModel').value = S.liveModel;
  $('#nickname').value = S.nickname; $('#extra').value = S.extra;
  $('#halfDuplex').checked = S.halfDuplex; $('#mediaKeys').checked = S.mediaKeys;
  fillMics();
  const min = store.get('minutes', 0);
  const wm = store.get('workingModel', '');
  $('#usage').textContent = `지금까지 실시간 대화 약 ${Math.round(min)}분` + (wm ? ` · 마지막 연결 모델 ${wm}` : '') + ' · 비용은 Google AI Studio에서 확인할 수 있어요.';
  $('#settings').showModal();
}

// ---------- 이벤트 연결 ----------
function setMode(mode) {
  store.set('mode', mode);
  $$('.mode').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  $('#langbar').classList.toggle('show', mode === 'translate');
  if (mode !== 'translate') setCaption('');
  if ((mode === 'look' || mode === 'read') && !cam.on) toggleCam(true);
  if (live.wanted) { // 모드가 바뀌면 지시문을 바꾸기 위해 새로 연결
    live.closing = true; try { live.ws && live.ws.close(1000); } catch { /* */ }
    live.handle = null; live.modelIdx = Math.max(0, live.models().indexOf(store.get('workingModel', S.liveModel)));
    setTimeout(() => { if (live.wanted) live.connect(false); }, 250);
    addLog('sys', { assistant: '비서 모드', look: '보고 묻기 모드', translate: S.tdir === 'both' ? `서로 통역 모드 (한국어 ↔ ${S.lang})` : `듣기 통역 모드 (${S.lang} → 한국어)`, read: '글자 읽기 모드' }[mode] + '로 바꿨어요.');
  }
}

$$('.mode').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
$('#lang').value = S.lang;
$('#lang').addEventListener('change', () => { store.set('lang', $('#lang').value); if (S.mode === 'translate') setMode('translate'); });
$('#tdir').value = S.tdir;
$('#tdir').addEventListener('change', () => { store.set('tdir', $('#tdir').value); if (S.mode === 'translate') setMode('translate'); });
$('#startBtn').addEventListener('click', () => { if (live.wanted) stopSession(); else startSession(); });
$('#muteBtn').addEventListener('click', () => setMute(!live.paused));
$('#camBtn').addEventListener('click', () => toggleCam());
$('#flipCam').addEventListener('click', async () => { cam.facing = cam.facing === 'environment' ? 'user' : 'environment'; await toggleCam(true); });
$('#snapAsk').addEventListener('click', () => {
  const f = cam.frame(1024);
  if (!f) { toast('카메라 화면이 아직 없어요'); return; }
  const q = S.mode === 'read' ? '지금 보이는 글자를 읽어 줘.' : '지금 보이는 게 뭐야? 짧게 알려 줘.';
  if (live.ready) { addLog('me', q, 'data:image/jpeg;base64,' + f); live.sendImage(f); live.sendText(q); }
  else { const blob = new Blob([bytesFromB64(f)], { type: 'image/jpeg' }); $('#askText').value = q; sendPhoto(blob); }
});
$('#askForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const t = $('#askText').value.trim(); if (!t) return;
  $('#askText').value = '';
  if (live.sendText(t)) { addLog('me', t); return; }
  addLog('me', t);
  const wait = document.createElement('div'); wait.className = 'msg sys'; wait.textContent = '생각하는 중…'; $('#log').appendChild(wait);
  try { const a = await generate([{ text: t }], systemPrompt(S.mode)); wait.remove(); addLog('ai', a); }
  catch (err) { wait.remove(); addLog('sys', '답을 받지 못했어요. ' + (err.message || err)); }
});
$('#photoBtn').addEventListener('click', () => $('#photoFile').click());
$('#photoFile').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) sendPhoto(f); });
$('#clearLog').addEventListener('click', () => { log = []; saveLog(); renderLog(); toast('대화 기록을 지웠어요'); });

$$('.tab').forEach((t) => t.addEventListener('click', () => {
  $$('.tab').forEach((x) => x.setAttribute('aria-selected', String(x === t)));
  $$('.panel').forEach((p) => p.classList.toggle('show', p.id === 'p-' + t.dataset.tab));
}));

$('#notes').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const id = b.closest('.item').dataset.id; const n = notes.find((x) => x.id === id); if (!n) return;
  if (b.dataset.act === 'del') { notes = notes.filter((x) => x.id !== id); saveNotes(); renderNotes(); toast('삭제했어요'); }
  if (b.dataset.act === 'done') { n.done = !n.done; saveNotes(); renderNotes(); }
  if (b.dataset.act === 'cal') {
    const url = icsFor(n); if (!url) { toast('일정 시각이 올바르지 않아요'); return; }
    const a = document.createElement('a'); a.href = url; a.download = (n.text || '일정').slice(0, 30) + '.ics'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
});
$('#addNote').addEventListener('click', () => { $('#noteText').value = ''; $('#noteDlg').showModal(); });
$('#noteDlg').addEventListener('close', () => {
  if ($('#noteDlg').returnValue !== 'ok') return;
  const t = $('#noteText').value.trim(); if (!t) return;
  notes.unshift({ id: uid(), type: 'memo', text: t, created: Date.now() }); saveNotes(); renderNotes();
});
$('#copyNotes').addEventListener('click', () => { if (!notes.length) { toast('복사할 메모가 없어요'); return; } copyText(notesText()); });

$('#sumAudioBtn').addEventListener('click', () => $('#audioFile').click());
$('#audioFile').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) summarizeAudio(f); });
$('#sumChatBtn').addEventListener('click', summarizeChat);
$('#copySum').addEventListener('click', () => copyText($('#sumOut').textContent));
$('#saveSum').addEventListener('click', () => { const t = $('#sumOut').textContent.trim(); if (!t) return; notes.unshift({ id: uid(), type: 'memo', text: t, created: Date.now() }); saveNotes(); renderNotes(); toast('메모로 저장했어요'); });

$('#openSettings').addEventListener('click', openSettings);
$('#settings').addEventListener('close', () => {
  if ($('#settings').returnValue !== 'save') return;
  store.set('apiKey', $('#apiKey').value.trim());
  store.set('voice', $('#voice').value);
  store.set('liveModel', $('#liveModel').value);
  store.set('nickname', $('#nickname').value.trim());
  store.set('extra', $('#extra').value.trim());
  store.set('halfDuplex', $('#halfDuplex').checked);
  store.set('mediaKeys', $('#mediaKeys').checked);
  store.set('micId', $('#micSel').value);
  toast(live.wanted ? '저장했어요. 다음 대화부터 적용돼요' : '저장했어요');
  if (S.mediaKeys && live.wanted) enableMediaKeys();
});

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && live.wanted) {
    try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* */ }
    if (audio.ctx && audio.ctx.state !== 'running') audio.ctx.resume().catch(() => {});
  }
});

// ---------- 시작 ----------
setMode(S.mode);
renderLog();
renderNotes();
if (!S.apiKey && !MOCK) setTimeout(() => { toast('처음이면 설정에서 Gemini API 키를 넣어 주세요', 4000); }, 600);
window.__ag = { live, audio, cam, runTool, notes: () => notes, log: () => log }; // 테스트용
})();

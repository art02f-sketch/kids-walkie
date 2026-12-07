// 世界進步小戰隊 — 第一階段：房間、在線狀態、文字聊天、語音（一直開麥 / 按住說話）
// 架構：Supabase Realtime（Broadcast + Presence）只負責轉送與牽線，不存任何資料；
//       語音用 WebRTC 點對點（mesh），聲音不經過伺服器。
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { CONFIG } from './config.js';

const $ = (id) => document.getElementById(id);
const supabase = createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY);

const state = {
  myId: null, name: '', room: '', joinedAt: 0,
  channel: null, subscribed: false,
  localStream: null, iceServers: CONFIG.ICE_SERVERS,
  peers: new Map(),     // peerId -> { pc, audio, pending:[], lastRestart }
  members: new Map(),   // peerId -> { name, joinedAt }
  speaking: new Set(),  // 正在說話的人
  mutedPeers: new Set(),// 我選擇不聽的人
  mode: 'open',         // 'open' 一直開麥 | 'ptt' 按住說話
  muted: false, pttDown: false,
  audioCtx: null, analyser: null, meterTimer: null, iAmSpeaking: false, silentSince: 0,
  wakeLock: null,
};

// ---------- 工具 ----------
const randomId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const COLORS = ['#ffb020', '#3ddc84', '#5ab0ff', '#ff7ab6', '#c79bff', '#ffd84d'];
const colorFor = (id) => COLORS[[...id].reduce((s, c) => s + c.charCodeAt(0), 0) % COLORS.length];

function filterText(text) {
  let t = text.replace(/(https?:\/\/|www\.)\S+/gi, '[連結已移除]');
  for (const w of CONFIG.BAD_WORDS) if (w) t = t.split(w).join('＊'.repeat(w.length));
  return t;
}

// ---------- 進房 ----------
$('nameInput').value = localStorage.getItem('nickname') || '';
const urlRoom = new URLSearchParams(location.search).get('room');
if (urlRoom) $('roomInput').value = urlRoom;

$('joinBtn').addEventListener('click', joinRoom);
$('roomInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom(); });

function showJoinError(msg) { $('joinErr').textContent = msg; }

async function joinRoom() {
  const name = $('nameInput').value.trim().slice(0, 10);
  const room = $('roomInput').value.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!name) return showJoinError('請輸入暱稱');
  if (room.length < 3) return showJoinError('房間代碼至少 3 個字（英文、數字或 -）');
  if (CONFIG.SUPABASE_URL.includes('你的專案')) return showJoinError('尚未設定 config.js 裡的 Supabase 資料');

  // iOS 規定聲音相關功能要在「按按鈕的當下」啟動，所以先建立 AudioContext
  try { state.audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch {}

  $('joinBtn').disabled = true;
  showJoinError('');
  try {
    state.localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false,
    });
  } catch (e) {
    $('joinBtn').disabled = false;
    return showJoinError('無法使用麥克風。請在瀏覽器設定中允許麥克風，然後再試一次。');
  }

  localStorage.setItem('nickname', name);
  state.myId = randomId();
  state.name = name;
  state.room = room;
  state.joinedAt = Date.now();
  history.replaceState(null, '', '?room=' + encodeURIComponent(room));

  await loadIceServers();
  setupLevelMeter();
  requestWakeLock();

  $('roomLabel').textContent = room;
  $('joinScreen').classList.add('hidden');
  $('roomScreen').classList.remove('hidden');
  $('chatlog').innerHTML = '';
  addSystem('你進入了房間 ' + room);
  applyMicState();
  connectChannel();
  $('joinBtn').disabled = false;
}

async function loadIceServers() {
  state.iceServers = [...CONFIG.ICE_SERVERS];
  if (!CONFIG.TURN_API_URL) return;
  try {
    const res = await fetch(CONFIG.TURN_API_URL);
    const data = await res.json();
    // Metered 回傳陣列；Cloudflare（經由 Worker）回傳 { iceServers: [...] } 或 { iceServers: {...} }
    let list = Array.isArray(data) ? data : data.iceServers;
    if (list && !Array.isArray(list)) list = [list];
    if (Array.isArray(list)) state.iceServers.push(...list);
  } catch (e) { console.warn('TURN 憑證取得失敗', e); }
}

// ---------- 即時頻道 ----------
function connectChannel() {
  const ch = supabase.channel('room-' + state.room, {
    config: { broadcast: { self: false }, presence: { key: state.myId } },
  });
  state.channel = ch;
  ch.on('presence', { event: 'sync' }, onPresenceSync)
    .on('broadcast', { event: 'signal' }, ({ payload }) => onSignal(payload))
    .on('broadcast', { event: 'chat' }, ({ payload }) => addChat(payload))
    .on('broadcast', { event: 'status' }, ({ payload }) => onStatus(payload))
    .subscribe(async (status) => {
      state.subscribed = status === 'SUBSCRIBED';
      const label = { SUBSCRIBED: '🟢 已連線', CHANNEL_ERROR: '🔴 連線錯誤，重新連線中…',
        TIMED_OUT: '🟡 連線逾時，重新連線中…', CLOSED: '⚪ 已離線' }[status] || status;
      $('connLabel').textContent = label;
      if (state.subscribed) trackPresence();
    });
}

function trackPresence() {
  if (!state.channel || !state.subscribed) return;
  state.channel.track({ id: state.myId, name: state.name, joinedAt: state.joinedAt }).catch(() => {});
}

function send(event, payload) {
  if (!state.channel) return;
  state.channel.send({ type: 'broadcast', event, payload }).catch(() => {});
}

function onPresenceSync() {
  const ps = state.channel.presenceState();
  const all = [];
  for (const metas of Object.values(ps)) {
    const m = metas[metas.length - 1];
    if (m && m.id) all.push([m.id, { name: String(m.name || '?').slice(0, 10), joinedAt: m.joinedAt || 0 }]);
  }
  // 先進來的人優先，超過人數上限的人要離開
  all.sort((a, b) => (a[1].joinedAt - b[1].joinedAt) || (a[0] < b[0] ? -1 : 1));
  const allowed = all.slice(0, CONFIG.MAX_MEMBERS);
  if (all.some(([id]) => id === state.myId) && !allowed.some(([id]) => id === state.myId)) {
    leaveRoom(`房間已滿（最多 ${CONFIG.MAX_MEMBERS} 人），請稍後再試`);
    return;
  }
  const before = new Set(state.members.keys());
  state.members = new Map(allowed);

  for (const [id, m] of state.members) {
    if (id === state.myId) continue;
    if (!before.has(id) && before.size > 0) addSystem(`${m.name} 進來了`);
    // 為避免雙方同時撥號，規定 id 比較小的一方主動連線
    if (!state.peers.has(id) && state.myId < id) createPeer(id, true);
  }
  for (const id of before) {
    if (!state.members.has(id) && id !== state.myId) {
      addSystem('有人離開了');
      closePeer(id);
      state.speaking.delete(id);
    }
  }
  renderMembers();
}

// ---------- WebRTC ----------
function sendSignal(to, data) { send('signal', { from: state.myId, to, data }); }

function createPeer(id, initiator) {
  const pc = new RTCPeerConnection({ iceServers: state.iceServers });
  const peer = { pc, audio: null, pending: [], lastRestart: Date.now() };
  state.peers.set(id, peer);

  state.localStream.getAudioTracks().forEach((t) => pc.addTrack(t, state.localStream));
  pc.onicecandidate = (e) => { if (e.candidate) sendSignal(id, { type: 'candidate', candidate: e.candidate.toJSON() }); };
  pc.ontrack = (e) => attachAudio(id, e.streams[0] || new MediaStream([e.track]));
  pc.onconnectionstatechange = () => {
    renderMembers();
    if (pc.connectionState === 'failed') restartPeer(id);
    if (pc.connectionState === 'disconnected') {
      setTimeout(() => { if (pc.connectionState === 'disconnected') restartPeer(id); }, 4000);
    }
  };
  if (initiator) makeOffer(id);
  return peer;
}

async function makeOffer(id) {
  const p = state.peers.get(id);
  if (!p) return;
  try {
    await p.pc.setLocalDescription(await p.pc.createOffer());
    sendSignal(id, { type: 'offer', sdp: p.pc.localDescription.sdp });
  } catch (e) { console.warn('offer 失敗', e); }
}

async function flushCandidates(p) {
  for (const c of p.pending.splice(0)) { try { await p.pc.addIceCandidate(c); } catch {} }
}

async function onSignal({ from, to, data } = {}) {
  if (to !== state.myId || !from || !data) return;
  let p = state.peers.get(from);
  try {
    if (data.type === 'offer') {
      if (p) closePeer(from);
      p = createPeer(from, false);
      await p.pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
      await flushCandidates(p);
      await p.pc.setLocalDescription(await p.pc.createAnswer());
      sendSignal(from, { type: 'answer', sdp: p.pc.localDescription.sdp });
    } else if (data.type === 'answer') {
      if (p && p.pc.signalingState === 'have-local-offer') {
        await p.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
        await flushCandidates(p);
      }
    } else if (data.type === 'candidate') {
      if (!p) return;
      if (p.pc.remoteDescription) await p.pc.addIceCandidate(data.candidate);
      else p.pending.push(data.candidate);
    } else if (data.type === 'restart') {
      if (state.myId < from) restartPeer(from, true);
    }
  } catch (e) { console.warn('signal 處理失敗', e); }
}

function restartPeer(id, force = false) {
  const p = state.peers.get(id);
  if (p && !force && Date.now() - p.lastRestart < 3000) return;
  if (state.myId < id) {
    closePeer(id);
    if (state.members.has(id)) createPeer(id, true);
  } else {
    if (p) p.lastRestart = Date.now();
    sendSignal(id, { type: 'restart' });
  }
}

function closePeer(id) {
  const p = state.peers.get(id);
  if (!p) return;
  try { p.pc.close(); } catch {}
  if (p.audio) { p.audio.srcObject = null; p.audio.remove(); }
  state.peers.delete(id);
}

function attachAudio(id, stream) {
  const p = state.peers.get(id);
  if (!p) return;
  if (!p.audio) {
    p.audio = document.createElement('audio');
    p.audio.autoplay = true;
    p.audio.setAttribute('playsinline', '');
    $('audios').appendChild(p.audio);
  }
  p.audio.srcObject = stream;
  p.audio.muted = state.mutedPeers.has(id);
  p.audio.play().catch(() => $('unlock').classList.remove('hidden'));
}

$('unlock').addEventListener('click', () => {
  state.audioCtx?.resume().catch(() => {});
  document.querySelectorAll('#audios audio').forEach((a) => a.play().catch(() => {}));
  $('unlock').classList.add('hidden');
});

// ---------- 麥克風與說話偵測 ----------
function micShouldBeOn() { return state.mode === 'open' ? !state.muted : state.pttDown; }

function applyMicState() {
  const on = micShouldBeOn();
  state.localStream?.getAudioTracks().forEach((t) => { t.enabled = on; });
  const micBtn = $('micBtn');
  micBtn.classList.toggle('hidden', state.mode !== 'open');
  $('pttBtn').classList.toggle('hidden', state.mode !== 'ptt');
  $('modeOpen').classList.toggle('on', state.mode === 'open');
  $('modePtt').classList.toggle('on', state.mode === 'ptt');
  micBtn.classList.toggle('off', state.muted);
  micBtn.classList.toggle('onair', !state.muted);
  micBtn.textContent = state.muted ? '🔇 已靜音（點一下開麥）' : '🎙️ 麥克風開著（點一下靜音）';
  $('pttBtn').classList.toggle('down', state.pttDown);
  $('pttBtn').textContent = state.pttDown ? '📢 說話中…放開就停止' : '按住這裡說話';
  $('pttHint').textContent = state.mode === 'ptt' ? '用電腦的話，也可以按住鍵盤「空白鍵」說話' : '';
  renderMembers();
}

function setupLevelMeter() {
  if (!state.audioCtx || !state.localStream) return;
  try {
    const src = state.audioCtx.createMediaStreamSource(state.localStream);
    state.analyser = state.audioCtx.createAnalyser();
    state.analyser.fftSize = 512;
    src.connect(state.analyser);
  } catch (e) { console.warn('音量偵測無法啟動', e); return; }
  const buf = new Uint8Array(state.analyser.fftSize);
  clearInterval(state.meterTimer);
  state.meterTimer = setInterval(() => {
    state.analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
    const rms = Math.sqrt(sum / buf.length);
    const loud = micShouldBeOn() && rms > 0.03;
    const now = Date.now();
    let speaking = state.iAmSpeaking;
    if (loud) { speaking = true; state.silentSince = now; }
    else if (now - state.silentSince > 600) speaking = false;
    if (speaking !== state.iAmSpeaking) {
      state.iAmSpeaking = speaking;
      speaking ? state.speaking.add(state.myId) : state.speaking.delete(state.myId);
      send('status', { id: state.myId, speaking });
      renderMembers();
    }
  }, 120);
}

function onStatus({ id, speaking } = {}) {
  if (!id || id === state.myId) return;
  speaking ? state.speaking.add(id) : state.speaking.delete(id);
  renderMembers();
}

// iPad 切到別的 App 再回來時：麥克風可能被系統關掉，連線可能斷掉 → 自動修復
async function ensureMic() {
  const track = state.localStream?.getAudioTracks()[0];
  if (track && track.readyState === 'live') return;
  try {
    const s = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false,
    });
    const newTrack = s.getAudioTracks()[0];
    for (const p of state.peers.values()) {
      const sender = p.pc.getSenders().find((x) => x.track === null || x.track?.kind === 'audio');
      if (sender) await sender.replaceTrack(newTrack).catch(() => {});
    }
    state.localStream = s;
    setupLevelMeter();
    applyMicState();
  } catch (e) { addSystem('麥克風無法重新啟動，請離開房間再進來一次'); }
}

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !state.channel) return;
  state.audioCtx?.resume().catch(() => {});
  await ensureMic();
  trackPresence();
  requestWakeLock();
  for (const [id, p] of state.peers) {
    if (!['connected', 'connecting', 'new'].includes(p.pc.connectionState)) restartPeer(id, true);
  }
  document.querySelectorAll('#audios audio').forEach((a) => a.play().catch(() => {}));
});

async function requestWakeLock() {
  try { state.wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
}

// ---------- 按鈕 ----------
$('modeOpen').addEventListener('click', () => { state.mode = 'open'; state.pttDown = false; applyMicState(); });
$('modePtt').addEventListener('click', () => { state.mode = 'ptt'; state.pttDown = false; applyMicState(); });
$('micBtn').addEventListener('click', () => { state.muted = !state.muted; applyMicState(); });

const ptt = $('pttBtn');
const pttOn = (e) => { e.preventDefault(); state.pttDown = true; applyMicState(); };
const pttOff = () => { if (state.pttDown) { state.pttDown = false; applyMicState(); } };
ptt.addEventListener('pointerdown', pttOn);
ptt.addEventListener('pointerup', pttOff);
ptt.addEventListener('pointercancel', pttOff);
ptt.addEventListener('pointerleave', pttOff);
ptt.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && state.mode === 'ptt' && document.activeElement?.tagName !== 'INPUT' && !e.repeat) pttOn(e);
});
document.addEventListener('keyup', (e) => { if (e.code === 'Space' && state.mode === 'ptt') pttOff(); });
window.addEventListener('blur', pttOff);

$('copyBtn').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(location.href); $('copyBtn').textContent = '已複製 ✓'; }
  catch { $('copyBtn').textContent = location.href; }
  setTimeout(() => { $('copyBtn').textContent = '複製邀請連結'; }, 2000);
});
$('leaveBtn').addEventListener('click', () => leaveRoom(''));

// ---------- 聊天 ----------
$('sendBtn').addEventListener('click', sendChat);
$('chatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) sendChat(); });

function sendChat() {
  const text = filterText($('chatInput').value.trim().slice(0, 200));
  if (!text) return;
  const payload = { id: state.myId, name: state.name, text };
  send('chat', payload);
  addChat(payload);
  $('chatInput').value = '';
}

function addChat({ id, name, text } = {}) {
  if (!text) return;
  const div = document.createElement('div');
  div.className = 'msg' + (id === state.myId ? ' me' : '');
  const b = document.createElement('b');
  b.textContent = String(name || '?').slice(0, 10) + '：';
  div.appendChild(b);
  div.appendChild(document.createTextNode(filterText(String(text).slice(0, 200))));
  appendLog(div);
}

function addSystem(text) {
  const div = document.createElement('div');
  div.className = 'msg sys';
  div.textContent = '・' + text;
  appendLog(div);
}

function appendLog(el) {
  const log = $('chatlog');
  log.appendChild(el);
  while (log.children.length > 100) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}

// ---------- 成員列表 ----------
function renderMembers() {
  const box = $('members');
  if (!box) return;
  box.innerHTML = '';
  const list = state.members.size ? state.members : new Map([[state.myId, { name: state.name }]]);
  for (const [id, m] of list) {
    const me = id === state.myId;
    const card = document.createElement('div');
    card.className = 'member' + (state.speaking.has(id) ? ' speaking' : '');
    const av = document.createElement('div');
    av.className = 'avatar';
    av.style.background = colorFor(id);
    av.textContent = (m.name || '?').slice(0, 1);
    const nm = document.createElement('div');
    nm.className = 'mname';
    nm.textContent = m.name + (me ? '（你）' : '');
    const st = document.createElement('div');
    st.className = 'mstat';
    if (me) {
      st.textContent = micShouldBeOn() ? '🎙️ 麥克風開' : '🔇 麥克風關';
    } else {
      const cs = state.peers.get(id)?.pc.connectionState || 'new';
      st.textContent = { connected: '🟢 聽得到', connecting: '🟡 連線中', new: '🟡 連線中',
        disconnected: '🟠 重新連線中', failed: '🔴 連不上', closed: '⚪ 已斷線' }[cs] || cs;
    }
    card.append(av, nm, st);
    if (!me) {
      const btn = document.createElement('button');
      btn.className = 'secondary';
      const muted = state.mutedPeers.has(id);
      btn.textContent = muted ? '🔈 恢復聲音' : '🔇 不聽他';
      btn.onclick = () => {
        muted ? state.mutedPeers.delete(id) : state.mutedPeers.add(id);
        const a = state.peers.get(id)?.audio;
        if (a) a.muted = state.mutedPeers.has(id);
        renderMembers();
      };
      card.appendChild(btn);
    }
    box.appendChild(card);
  }
}

// ---------- 離開 ----------
async function leaveRoom(msg) {
  for (const id of [...state.peers.keys()]) closePeer(id);
  if (state.channel) {
    try { await state.channel.untrack(); } catch {}
    supabase.removeChannel(state.channel);
  }
  state.channel = null;
  state.subscribed = false;
  state.members.clear();
  state.speaking.clear();
  clearInterval(state.meterTimer);
  state.localStream?.getTracks().forEach((t) => t.stop());
  state.localStream = null;
  try { await state.audioCtx?.close(); } catch {}
  state.audioCtx = null;
  try { await state.wakeLock?.release(); } catch {}
  state.mode = 'open'; state.muted = false; state.pttDown = false;
  $('roomScreen').classList.add('hidden');
  $('joinScreen').classList.remove('hidden');
  showJoinError(msg || '');
}

window.addEventListener('pagehide', () => { try { state.channel?.untrack(); } catch {} });

// ALL Fiction 스튜디오 접속 잠금
// 서버가 없는 정적 사이트라서, 잠금은 "이 브라우저에 저장된 비밀(Gemini 키)을 암호화"하는 방식이에요.
//  - 데이터 키(AES-GCM 256)로 비밀을 암호화해 localStorage 에 둡니다.
//  - 데이터 키는 비밀번호(PBKDF2 60만 회)로 감싸 두고, 등록한 지문(패스키)으로도 감싸 둡니다.
//  - 지문: WebAuthn PRF 를 지원하면 지문 인증 결과로만 풀리는 키(prf), 아니면 이 기기 안의 꺼낼 수 없는 키 + 서명 검증(device).
// 비밀번호나 지문 없이는 데이터 키를 풀 수 없어서, 브라우저 저장소를 그대로 복사해 가도 키가 보이지 않아요.
// 기기 간 동기화: 데이터 키는 모든 기기가 같은 것을 써요. 내 드라이브 'ALL Fiction/settings/studio_settings.json' 에
//  { 비밀번호로 감싼 데이터 키, 데이터 키로 암호화한 설정 } 을 두고, 새 기기는 Google 로그인 + 같은 비밀번호로 가져와요.

import { Drive } from './drive.js';
import { DEFAULT_CLIENT_ID } from './config.js';

const LOCK_KEY = 'allfiction.lock';
const SECRET_KEY = 'allfiction.secret';
const SETTINGS_KEY = 'allfiction.settings';
const PBKDF2_ITER = 600000;
const MIN_PW = 8;
const te = new TextEncoder();
const td = new TextDecoder();

// ───────── 바이트 도우미 ─────────
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0)); let o = 0; for (const p of parts) { out.set(new Uint8Array(p), o); o += p.byteLength; } return out; };
const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

async function seal(key, bytes) { const iv = rand(12); return { iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes)) }; }
async function open(key, box) { return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.ct))); }
const aesKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

async function pwKek(pw, salt, iter) {
  const base = await crypto.subtle.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function prfKek(prfOut) {
  const base = await crypto.subtle.importKey('raw', prfOut, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode('allfiction-lock-v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// 꺼낼 수 없는 기기 키 (PRF 없는 지문용) – IndexedDB 에 CryptoKey 그대로 보관
function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('allfiction-lock', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('keys');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction('keys', mode); const r = fn(tx.objectStore('keys'));
      tx.oncomplete = () => resolve(r?.result); tx.onerror = () => reject(tx.error);
    };
  });
}
const idbGet = (k) => idb('readonly', (s) => s.get(k));
const idbPut = (k, v) => idb('readwrite', (s) => s.put(v, k));
const idbDel = (k) => idb('readwrite', (s) => s.delete(k));
const idbClear = () => idb('readwrite', (s) => s.clear());

// ───────── 저장된 잠금 정보 ─────────
const loadLock = () => JSON.parse(localStorage.getItem(LOCK_KEY) || 'null');
const saveLock = (l) => localStorage.setItem(LOCK_KEY, JSON.stringify(l));
let lock = loadLock();
let dataKeyRaw = null; // 풀린 동안만 메모리에
let secrets = null;

async function encryptSecrets(obj) {
  const box = await seal(await aesKey(dataKeyRaw), te.encode(JSON.stringify(obj)));
  localStorage.setItem(SECRET_KEY, JSON.stringify(box));
}
async function decryptSecrets() {
  const box = JSON.parse(localStorage.getItem(SECRET_KEY) || 'null');
  return box ? JSON.parse(td.decode(await open(await aesKey(dataKeyRaw), box))) : {};
}

// ───────── 비밀번호 ─────────
async function setupPassword(pw) {
  dataKeyRaw = rand(32);
  const salt = rand(16);
  const wrapped = await seal(await pwKek(pw, salt, PBKDF2_ITER), dataKeyRaw);
  lock = { v: 1, pw: { salt: b64(salt), iter: PBKDF2_ITER, wrapped }, passkeys: [], idleMin: 15 };
  // 예전 버전이 평문으로 저장한 Gemini 키를 암호화해서 옮겨요
  const old = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
  secrets = { geminiKey: old.geminiKey || '' };
  delete old.geminiKey;
  const cid = $('lkCid').value.trim() || knownClientId();
  if (!old.clientId && cid) old.clientId = cid;
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(old));
  await encryptSecrets(secrets);
  saveLock(lock);
}
async function unlockPassword(pw) {
  const kek = await pwKek(pw, unb64(lock.pw.salt), lock.pw.iter);
  try { dataKeyRaw = await open(kek, lock.pw.wrapped); } catch { throw new Error('비밀번호가 맞지 않아요'); }
}
async function changePassword(oldPw, newPw) {
  const kek = await pwKek(oldPw, unb64(lock.pw.salt), lock.pw.iter);
  try { await open(kek, lock.pw.wrapped); } catch { throw new Error('지금 비밀번호가 맞지 않아요'); }
  const salt = rand(16);
  lock.pw = { salt: b64(salt), iter: PBKDF2_ITER, wrapped: await seal(await pwKek(newPw, salt, PBKDF2_ITER), dataKeyRaw) };
  saveLock(lock);
  changed();
}

// ───────── 지문 (WebAuthn 패스키) ─────────
const webauthnOk = () => !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext);

async function registerPasskey(label) {
  if (!webauthnOk()) throw new Error('이 브라우저는 지문(패스키)을 지원하지 않아요');
  const prfSalt = rand(32);
  const cred = await navigator.credentials.create({ publicKey: {
    rp: { name: 'ALL Fiction 스튜디오' },
    user: { id: rand(16), name: 'ALL Fiction', displayName: 'ALL Fiction 스튜디오' },
    challenge: rand(32),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
    excludeCredentials: lock.passkeys.map((p) => ({ type: 'public-key', id: unb64url(p.id) })),
    timeout: 60000,
    extensions: { prf: { eval: { first: prfSalt } } },
  } });
  if (!cred) throw new Error('등록을 취소했어요');
  const id = b64url(cred.rawId);
  const spki = cred.response.getPublicKey?.();
  const alg = cred.response.getPublicKeyAlgorithm?.();
  if (!spki) throw new Error('이 브라우저는 지문 등록에 필요한 공개키를 주지 않아요. 크롬·엣지·사파리 최신 버전을 써 주세요.');
  const entry = { id, label, alg, pub: b64(spki), created: Date.now() };

  const ext = cred.getClientExtensionResults?.() || {};
  let prfOut = ext.prf?.results?.first;
  if (!prfOut && ext.prf?.enabled) {
    // 등록할 때 결과를 안 주는 기기: 한 번 더 지문을 대서 받아요
    const a = await navigator.credentials.get({ publicKey: { challenge: rand(32), allowCredentials: [{ type: 'public-key', id: cred.rawId }], userVerification: 'required', timeout: 60000, extensions: { prf: { eval: { first: prfSalt } } } } });
    prfOut = a?.getClientExtensionResults?.().prf?.results?.first;
  }
  if (prfOut) {
    entry.mode = 'prf'; entry.prfSalt = b64(prfSalt);
    entry.wrapped = await seal(await prfKek(prfOut), dataKeyRaw);
  } else {
    entry.mode = 'device';
    const dk = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await idbPut(id, dk);
    entry.wrapped = await seal(dk, dataKeyRaw);
  }
  lock.passkeys.push(entry); saveLock(lock);
  return entry;
}

// ES256 서명(DER) → WebCrypto 가 받는 r||s
function derToRaw(der) {
  let o = 2; if (der[1] & 0x80) o += der[1] & 0x7f;
  const part = () => { const len = der[o + 1]; let v = der.slice(o + 2, o + 2 + len); o += 2 + len; while (v.length > 32 && v[0] === 0) v = v.slice(1); return concat(new Uint8Array(32 - v.length), v); };
  return concat(part(), part());
}
async function verifyAssertion(entry, a, challenge) {
  const cd = JSON.parse(td.decode(a.response.clientDataJSON));
  if (cd.type !== 'webauthn.get' || cd.origin !== location.origin || !sameBytes(unb64url(cd.challenge), challenge)) throw new Error('지문 응답이 이 페이지 것이 아니에요');
  const auth = new Uint8Array(a.response.authenticatorData);
  const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(location.hostname)));
  if (!sameBytes(auth.slice(0, 32), rpHash)) throw new Error('지문 응답의 사이트가 달라요');
  if (!(auth[32] & 0x04)) throw new Error('지문·얼굴 확인 없이 열 수는 없어요');
  const signed = concat(auth, await crypto.subtle.digest('SHA-256', a.response.clientDataJSON));
  const sig = new Uint8Array(a.response.signature);
  const ok = entry.alg === -257
    ? await crypto.subtle.verify('RSASSA-PKCS1-v1_5', await crypto.subtle.importKey('spki', unb64(entry.pub), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']), sig, signed)
    : await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await crypto.subtle.importKey('spki', unb64(entry.pub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']), derToRaw(sig), signed);
  if (!ok) throw new Error('지문 서명이 맞지 않아요');
}

async function unlockPasskey() {
  if (!webauthnOk()) throw new Error('이 브라우저는 지문(패스키)을 지원하지 않아요');
  const challenge = rand(32);
  const evalByCredential = Object.fromEntries(lock.passkeys.filter((p) => p.mode === 'prf').map((p) => [p.id, { first: unb64(p.prfSalt) }]));
  const a = await navigator.credentials.get({ publicKey: {
    challenge, userVerification: 'required', timeout: 60000,
    allowCredentials: lock.passkeys.map((p) => ({ type: 'public-key', id: unb64url(p.id) })),
    ...(Object.keys(evalByCredential).length ? { extensions: { prf: { evalByCredential } } } : {}),
  } });
  if (!a) throw new Error('취소했어요');
  const entry = lock.passkeys.find((p) => p.id === b64url(a.rawId));
  if (!entry) throw new Error('등록되지 않은 지문(패스키)이에요');
  await verifyAssertion(entry, a, challenge);
  let kek;
  if (entry.mode === 'prf') {
    const out = a.getClientExtensionResults?.().prf?.results?.first;
    if (!out) throw new Error('이 브라우저에서 지문 키를 받지 못했어요. 비밀번호로 열어 주세요.');
    kek = await prfKek(out);
  } else {
    kek = await idbGet(entry.id);
    if (!kek) throw new Error('이 기기의 지문 키가 지워졌어요. 비밀번호로 열고 지문을 다시 등록해 주세요.');
  }
  try { dataKeyRaw = await open(kek, entry.wrapped); } catch { throw new Error('지문 키로 풀지 못했어요. 비밀번호로 열어 주세요.'); }
}

async function removePasskey(id) {
  lock.passkeys = lock.passkeys.filter((p) => p.id !== id); saveLock(lock);
  await idbDel(id).catch(() => {});
}

async function resetAll() {
  localStorage.removeItem(LOCK_KEY); localStorage.removeItem(SECRET_KEY);
  const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); delete s.geminiKey;
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  await idbClear().catch(() => {});
  location.reload();
}

// ───────── 기기 간 동기화 (내 Google 드라이브) ─────────
export const drive = new Drive();
const SYNC_FOLDER = 'settings';
const SYNC_NAME = 'studio_settings.json';
export const SYNC_AT = 'allfiction.syncAt';
const kidOf = async (raw) => b64(new Uint8Array(await crypto.subtle.digest('SHA-256', raw)).slice(0, 8));
const params = new URLSearchParams(location.search);
/** 알고 있는 웹 OAuth 클라이언트 ID: 저장된 설정 → ?cid= 링크 → config.js */
export function knownClientId() {
  return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}').clientId || params.get('cid') || DEFAULT_CLIENT_ID || '';
}
async function connectDrive(cid) {
  if (!cid) throw new Error('웹 OAuth 클라이언트 ID 가 필요해요');
  if (!drive.client) drive.init(cid);
  await drive.signIn();
}
export async function readSyncFile() {
  const f = (await drive.list(SYNC_FOLDER)).find((x) => x.name === SYNC_NAME);
  return f ? JSON.parse(await drive.downloadText(f.id)) : null;
}
/** 설정을 데이터 키로 암호화해서 드라이브에 올려요 */
export async function pushSync(payload, updatedAt) {
  if (!dataKeyRaw) throw new Error('잠겨 있어요');
  const file = { v: 1, app: 'allfiction-studio', updatedAt, kid: await kidOf(dataKeyRaw), pw: lock.pw,
    box: await seal(await aesKey(dataKeyRaw), te.encode(JSON.stringify(payload))) };
  await drive.put(SYNC_FOLDER, SYNC_NAME, new Blob([JSON.stringify(file)], { type: 'application/json' }));
}
/** 드라이브 설정을 풀어요. 다른 데이터 키(다른 잠금)로 만든 파일이면 null. adoptPw 면 다른 기기에서 바꾼 비밀번호를 따라가요 */
export async function openSync(file, adoptPw) {
  if (!dataKeyRaw) throw new Error('잠겨 있어요');
  if (file.kid !== await kidOf(dataKeyRaw)) return null;
  if (adoptPw && file.pw && JSON.stringify(file.pw) !== JSON.stringify(lock.pw)) { lock.pw = file.pw; saveLock(lock); }
  return JSON.parse(td.decode(await open(await aesKey(dataKeyRaw), file.box)));
}
// 새 기기: 드라이브의 설정을 같은 비밀번호로 풀어서 이 기기 잠금으로 삼아요
async function importFromDrive(file, pw, cid) {
  try { dataKeyRaw = await open(await pwKek(pw, unb64(file.pw.salt), file.pw.iter), file.pw.wrapped); } catch { throw new Error('비밀번호가 맞지 않아요 (다른 기기에서 쓰던 비밀번호)'); }
  const p = JSON.parse(td.decode(await open(await aesKey(dataKeyRaw), file.box)));
  lock = { v: 1, pw: file.pw, passkeys: [], idleMin: 15 };
  // 이 기기에 예전(0.6.0)부터 넣어 둔 값이 있으면 드라이브에 빈 칸을 채워요 → 시작하자마자 다시 올려서 다른 기기도 받게
  const old = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
  const oldWorld = JSON.parse(localStorage.getItem('allfiction.world') || 'null');
  const filled = (!p.geminiKey && old.geminiKey) || (!p.clientId && old.clientId) || (!p.world && oldWorld);
  secrets = { geminiKey: p.geminiKey || old.geminiKey || '' };
  await encryptSecrets(secrets);
  delete old.geminiKey;
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...old, clientId: p.clientId || old.clientId || cid, ...(p.imageModel ? { imageModel: p.imageModel } : {}), ...(p.textModel ? { textModel: p.textModel } : {}) }));
  if (p.world) localStorage.setItem('allfiction.world', JSON.stringify(p.world));
  localStorage.setItem(SYNC_AT, String(filled ? Date.now() : (file.updatedAt || Date.now())));
  saveLock(lock);
}
/** 이 기기가 따로 잠금을 만들었는데 드라이브에 다른 계정 설정이 있을 때: 그 비밀번호로 계정 키를 받아 이 기기를 합쳐요.
 *  돌려주는 값은 드라이브 설정. 지문 등록은 키가 바뀌어서 다시 해야 해요. */
export async function joinAccount(file, pw) {
  if (file.kid === await kidOf(dataKeyRaw)) throw new Error('드라이브 설정은 이미 이 기기 계정이에요. 합칠 필요가 없어요. 다른 기기에서 이 기기 비밀번호로 합쳐 주세요.');
  let key;
  try { key = await open(await pwKek(pw, unb64(file.pw.salt), file.pw.iter), file.pw.wrapped); } catch { throw new Error('드라이브 계정의 비밀번호가 맞지 않아요'); }
  const p = JSON.parse(td.decode(await open(await aesKey(key), file.box)));
  const keep = rememberOn();
  for (const k of lock.passkeys) await idbDel(k.id).catch(() => {});
  dataKeyRaw = key;
  lock.pw = file.pw; lock.passkeys = [];
  saveLock(lock);
  await encryptSecrets(secrets);
  await remember(keep).catch(() => {});
  renderSettingsCard();
  return p;
}
/** 비밀번호가 바뀌면 app.js 가 드라이브에 다시 올려요 */
const changed = () => dispatchEvent(new Event('af-lock-changed'));

// ───────── 잠금 화면 ─────────
const $ = (id) => document.getElementById(id);
const screenEl = $('lockScreen');
let resolveReady;
const ready = new Promise((r) => (resolveReady = r));
let fails = 0;
let wasOpened = false;

function show(view) {
  document.body.classList.add('locked');
  screenEl.hidden = false;
  for (const v of screenEl.querySelectorAll('[data-view]')) v.hidden = v.dataset.view !== view;
  $('lkMsg').textContent = '';
  const has = lock?.passkeys?.length > 0 && webauthnOk();
  $('lkBio').hidden = !has;
  if (view === 'setup') { const cid = knownClientId(); $('lkCid').value = cid; $('lkCidWrap').hidden = !!cid; }
  if (view === 'unlock') setTimeout(() => $('lkPw').focus(), 50);
  if (view === 'create') setTimeout(() => $('lkNew1').focus(), 50);
}
function msg(t, err = true) { const m = $('lkMsg'); m.textContent = t; m.className = err ? 'err' : 'ok'; }
async function busy(btn, fn) {
  const label = btn.textContent; btn.disabled = true; btn.textContent = '잠시만요…';
  try { await fn(); } catch (e) { if (e?.name !== 'NotAllowedError') msg(e.message || String(e)); else msg('취소했어요'); } finally { btn.disabled = false; btn.textContent = label; }
}
// ───────── 로그인 유지 (이 기기에서 30일) ─────────
// 데이터 키를 이 브라우저 안의 꺼낼 수 없는 키로 한 번 더 감싸 두고, 다음에 열 때 비밀번호 없이 풀어요.
const REMEMBER_DAYS = 30;
const rememberOn = () => !!(lock?.remember && lock.remember.until > Date.now());
async function remember(on) {
  if (!on) { if (lock?.remember) { delete lock.remember; saveLock(lock); } await idbDel('remember').catch(() => {}); return; }
  const k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await idbPut('remember', k);
  lock.remember = { wrapped: await seal(k, dataKeyRaw), until: Date.now() + REMEMBER_DAYS * 86400000 };
  saveLock(lock);
}
async function tryRemembered() {
  if (!rememberOn()) return false;
  try {
    const k = await idbGet('remember');
    if (!k) return false;
    dataKeyRaw = await open(k, lock.remember.wrapped);
    return true;
  } catch { return false; }
}
/** 로그인 유지를 끄고 잠가요 */
export async function logout() { await remember(false); relock(); }

async function opened(keep) {
  fails = 0;
  if (keep !== undefined) await remember(keep).catch(() => {});
  secrets = await decryptSecrets();
  screenEl.hidden = true; document.body.classList.remove('locked');
  $('lkPw').value = '';
  lastActive = Date.now();
  if (wasOpened && $('sGeminiKey')) $('sGeminiKey').value = secrets.geminiKey || '';
  wasOpened = true;
  resolveReady(secrets);
  renderSettingsCard();
}

$('lkSetupForm').onsubmit = (e) => {
  e.preventDefault();
  const a = $('lkNew1').value, b = $('lkNew2').value;
  if (a.length < MIN_PW) return msg(`비밀번호는 ${MIN_PW}자 이상으로 해 주세요`);
  if (a !== b) return msg('두 비밀번호가 달라요');
  busy($('lkSetupBtn'), async () => { await setupPassword(a); $('lkNew1').value = $('lkNew2').value = ''; await opened(true); });
};
let importFile = null;
$('lkImport').onclick = () => busy($('lkImport'), async () => {
  const cid = $('lkCid').value.trim();
  if (!cid) { $('lkCidWrap').hidden = false; throw new Error('Google Cloud 의 웹 OAuth 클라이언트 ID 를 한 번 넣어 주세요'); }
  await connectDrive(cid);
  importFile = await readSyncFile();
  if (!importFile) { show('create'); msg('Google 로그인됐어요. 이 계정은 처음이라 잠금 비밀번호를 만들어 주세요.', false); return; }
  for (const v of screenEl.querySelectorAll('[data-view]')) v.hidden = v.dataset.view !== 'import';
  msg('', false);
  setTimeout(() => $('lkImpPw').focus(), 50);
});
$('lkImportForm').onsubmit = (e) => {
  e.preventDefault();
  busy($('lkImportBtn'), async () => { await importFromDrive(importFile, $('lkImpPw').value, $('lkCid').value.trim()); $('lkImpPw').value = ''; await opened(true); });
};
$('lkImportBack').onclick = () => show('setup');
$('lkCreateBack').onclick = () => show('setup');
$('lkLocalOnly').onclick = () => show('create');
$('lkUnlockForm').onsubmit = (e) => {
  e.preventDefault();
  busy($('lkUnlockBtn'), async () => {
    const wait = fails >= 5 ? Math.min(30, 2 ** (fails - 4)) : 0;
    if (wait) { msg(`여러 번 틀려서 ${wait}초 기다려요`, false); await new Promise((r) => setTimeout(r, wait * 1000)); }
    try { await unlockPassword($('lkPw').value); } catch (err) { fails++; $('lkPw').select(); throw err; }
    await opened($('lkKeep').checked);
  });
};
$('lkBio').onclick = () => busy($('lkBio'), async () => { await unlockPasskey(); await opened($('lkKeep').checked); });
$('lkForgot').onclick = () => { for (const v of screenEl.querySelectorAll('[data-view]')) v.hidden = v.dataset.view !== 'reset'; $('lkMsg').textContent = ''; };
$('lkResetBack').onclick = () => show('unlock');
$('lkResetGo').onclick = () => busy($('lkResetGo'), resetAll);

// 자동 잠금: 손대지 않은 채 정해진 시간이 지나면 다시 잠가요 (돌던 작업은 계속 돌아요)
let lastActive = Date.now();
for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(ev, () => (lastActive = Date.now()), { passive: true });
function relock() {
  if (!dataKeyRaw) return;
  dataKeyRaw = null;
  if ($('sGeminiKey')) $('sGeminiKey').value = '';
  show('unlock');
}
function checkIdle() {
  const min = lock?.idleMin ?? 15;
  if (min > 0 && dataKeyRaw && !rememberOn() && Date.now() - lastActive > min * 60000) relock();
}
setInterval(checkIdle, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkIdle(); });

// ───────── 설정 탭 카드 ─────────
const fmtDate = (ms) => new Date(ms).toLocaleDateString('ko-KR');
function renderSettingsCard() {
  if (!$('lkCard')) return;
  const ul = $('lkKeys'); ul.innerHTML = '';
  for (const p of lock.passkeys) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = `${p.label} · ${fmtDate(p.created)} · ${p.mode === 'prf' ? '지문 암호화' : '기기 키'}`;
    const del = document.createElement('button'); del.textContent = '삭제';
    del.onclick = async () => { await removePasskey(p.id); renderSettingsCard(); toastLock('지문 등록을 지웠어요'); };
    li.append(name, del); ul.append(li);
  }
  if (!lock.passkeys.length) ul.innerHTML = '<li class="muted">등록된 지문이 없어요</li>';
  $('lkAddKey').disabled = !webauthnOk();
  $('lkIdle').value = String(lock.idleMin ?? 15);
  $('lkKeepState').textContent = rememberOn() ? `켜짐 · ${fmtDate(lock.remember.until)}까지 (자동 잠금 안 함)` : '꺼짐';
}
function toastLock(t, err = false) {
  const el = $('toast'); if (!el) return; el.textContent = t; el.className = 'show' + (err ? ' err' : '');
  clearTimeout(toastLock.h); toastLock.h = setTimeout(() => (el.className = ''), err ? 6000 : 2500);
}
if ($('lkCard')) {
  $('lkAddKey').onclick = async () => {
    try {
      const guess = /Android/i.test(navigator.userAgent) ? '안드로이드 폰' : /iPhone|iPad/i.test(navigator.userAgent) ? '아이폰' : /Windows/i.test(navigator.userAgent) ? 'Windows PC' : /Mac/i.test(navigator.userAgent) ? 'Mac' : '이 기기';
      const e = await registerPasskey(guess);
      renderSettingsCard();
      toastLock(e.mode === 'prf' ? '지문을 등록했어요. 다음부터 지문으로 열 수 있어요.' : '지문을 등록했어요 (이 브라우저는 PRF 미지원이라 기기 키 방식).');
    } catch (e) { toastLock(e?.name === 'NotAllowedError' ? '등록을 취소했어요' : e?.name === 'InvalidStateError' ? '이 기기는 이미 등록돼 있어요' : (e.message || String(e)), true); }
  };
  $('lkChangePw').onclick = async () => {
    const o = $('lkOldPw').value, n = $('lkNewPw').value;
    try {
      if (n.length < MIN_PW) throw new Error(`새 비밀번호는 ${MIN_PW}자 이상으로 해 주세요`);
      await changePassword(o, n);
      $('lkOldPw').value = $('lkNewPw').value = '';
      toastLock('비밀번호를 바꿨어요');
    } catch (e) { toastLock(e.message || String(e), true); }
  };
  $('lkIdle').onchange = () => { lock.idleMin = Number($('lkIdle').value); saveLock(lock); };
  $('lkNow').onclick = () => logout();
}

// ───────── 바깥에 주는 것 ─────────
/** 잠금이 풀리면 비밀(예: { geminiKey })을 돌려줘요 */
export const unlocked = ready;
/** 비밀을 바꿔 암호화해서 저장해요 (잠금이 풀린 상태에서만) */
export async function saveSecrets(obj) {
  if (!dataKeyRaw) throw new Error('잠겨 있어요. 다시 열어 주세요.');
  secrets = { ...secrets, ...obj };
  await encryptSecrets(secrets);
}

if (lock && await tryRemembered()) await opened();
else show(lock ? 'unlock' : 'setup');

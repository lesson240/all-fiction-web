// Google 드라이브 'ALL Fiction' 폴더 (폰 앱과 같은 구조)
//   inbox/  폰이 올린 원재료 (voice_*.m4a, frame_*.jpg) – 처리 후 삭제
//   outbox/ 웹앱이 만든 결과 (manifest.json, voice_profile.json, 캐릭터 이미지)
// 권한: drive.file (이 앱이 만든 파일만). 폰 앱과 같은 Google Cloud 프로젝트의 OAuth 클라이언트를 써야 합니다.

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
export const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const TOKEN_KEY = 'allfiction.driveToken';

export class Drive {
  constructor() {
    this.token = null; this.expires = 0; this.client = null; this.rootId = null; this.folders = {};
    // 새로고침(당겨서 새로고침 포함)해도 연결이 유지되게, 받은 토큰(최대 1시간)을 이 탭 안에만 보관해요.
    // 탭·앱을 닫으면 지워지고, 만료되면 첫 터치 때 자동으로 다시 연결돼요.
    try {
      const s = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || 'null');
      if (s && s.token && Date.now() < s.expires) { this.token = s.token; this.expires = s.expires; }
    } catch { /* 저장 공간을 못 쓰면 그냥 새로 로그인 */ }
  }

  init(clientId) {
    if (!window.google?.accounts?.oauth2) throw new Error('Google 로그인 스크립트를 불러오지 못했어요');
    this.client = google.accounts.oauth2.initTokenClient({ client_id: clientId, scope: SCOPE, callback: () => {} });
  }

  /** 로그인 창 (버튼 클릭 안에서 불러야 팝업이 막히지 않아요) */
  signIn() {
    return new Promise((resolve, reject) => {
      this.client.callback = (r) => {
        if (r.error) return reject(new Error(r.error_description || r.error));
        this.token = r.access_token; this.expires = Date.now() + (r.expires_in - 60) * 1000;
        try { sessionStorage.setItem(TOKEN_KEY, JSON.stringify({ token: this.token, expires: this.expires })); } catch { /* 무시 */ }
        resolve();
      };
      this.client.error_callback = (e) => reject(new Error(e.message || e.type || '로그인 취소'));
      // prompt '' : 이미 허용한 계정이면 창이 잠깐 떴다 바로 닫혀요 (매번 동의 화면 안 나옴)
      this.client.requestAccessToken({ prompt: '', ...(this.hint ? { login_hint: this.hint } : {}) });
    });
  }

  get signedIn() { return !!this.token && Date.now() < this.expires; }

  async _fetch(url, opt = {}) {
    if (!this.signedIn) throw new Error('Google 로그인이 만료됐어요. ‘드라이브 연결’을 다시 눌러 주세요.');
    const res = await fetch(url, { ...opt, headers: { ...(opt.headers || {}), Authorization: `Bearer ${this.token}` } });
    if (res.status === 401) {   // 토큰이 취소·만료됨 → 다음 동작 때 다시 연결
      this.token = null; this.expires = 0;
      try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* 무시 */ }
      throw new Error('Google 연결이 끊겼어요. ‘드라이브 연결’을 다시 눌러 주세요.');
    }
    if (!res.ok) throw new Error(`드라이브 HTTP ${res.status} ${(await res.text()).slice(0, 160)}`);
    return res;
  }

  async _query(q) {
    const out = []; let page = '';
    do {
      const u = `${API}/files?q=${encodeURIComponent(q)}&orderBy=createdTime&pageSize=1000&spaces=drive&fields=${encodeURIComponent('nextPageToken,files(id,name,mimeType,modifiedTime,size,appProperties,thumbnailLink)')}${page ? '&pageToken=' + page : ''}`;
      const j = await (await this._fetch(u)).json();
      out.push(...(j.files || [])); page = j.nextPageToken || '';
    } while (page);
    return out;
  }

  async _createFolder(name, parent, props) {
    const meta = { name, mimeType: FOLDER, appProperties: props, ...(parent ? { parents: [parent] } : {}) };
    const j = await (await this._fetch(`${API}/files?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta) })).json();
    return j.id;
  }

  async root() {
    if (this.rootId) return this.rootId;
    const found = await this._query(`mimeType='${FOLDER}' and trashed=false and appProperties has { key='allfiction' and value='root' }`);
    this.rootId = found[0]?.id || await this._createFolder('ALL Fiction', null, { allfiction: 'root' });
    return this.rootId;
  }

  async folder(name) {
    if (this.folders[name]) return this.folders[name];
    const root = await this.root();
    const found = await this._query(`mimeType='${FOLDER}' and trashed=false and name='${name}' and '${root}' in parents`);
    this.folders[name] = found[0]?.id || await this._createFolder(name, root, { allfiction: name });
    return this.folders[name];
  }

  async list(name) { return this._query(`trashed=false and '${await this.folder(name)}' in parents`); }

  async download(id) { return (await this._fetch(`${API}/files/${id}?alt=media`)).arrayBuffer(); }
  async downloadText(id) { return (await this._fetch(`${API}/files/${id}?alt=media`)).text(); }
  async remove(id) { await this._fetch(`${API}/files/${id}`, { method: 'DELETE' }); }

  /** 같은 이름이 있으면 내용만 바꾸고, 없으면 새로 만듭니다 */
  async put(folderName, name, blob, props = {}) {
    const files = await this.list(folderName);
    const existing = files.find((f) => f.name === name);
    if (existing) {
      await this._fetch(`${UPLOAD}/files/${existing.id}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
      return existing.id;
    }
    const meta = { name, parents: [await this.folder(folderName)], appProperties: props };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
    form.append('file', blob);
    const j = await (await this._fetch(`${UPLOAD}/files?uploadType=multipart&fields=id`, { method: 'POST', body: form })).json();
    return j.id;
  }
}

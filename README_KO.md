# ALL Fiction 스튜디오 (웹앱)

PC 브라우저에서 무거운 AI 작업을 하고, 결과를 Google 드라이브로 폰 앱에 보내는 정적 웹앱입니다. 서버가 없고, 키와 설정은 브라우저에만 저장됩니다.

| 탭 | 하는 일 |
|---|---|
| 목소리 학습 | 폰이 보낸 녹음(또는 PC 파일)에서 반주를 걷어내고(UVR MDX-Net Kim_Vocal_2, ONNX) 음높이·억양 폭·말 빠르기만 배워 `voice_profile.json` 으로 보냄. 음색은 복제하지 않음 |
| 실사 캐릭터 | 폰이 보낸 내 챔피언 프레임을 참고해 Gemini 이미지 모델로 **오리지널** 실사 캐릭터 후보 4장 → 고르고 글로 수정 → 측면·3/4·뒷모습 + 배경 3장 → 폰으로 보냄 |
| 세계관 | 조직·도시·성격·줄거리·해시태그 편집 (Gemini 초안 가능). 캐릭터와 함께 보냄 |

## 0.5.0 (2026-12-18)
- **홈 탭**(첫 화면): 웹·폰 버전, 폰 마지막 동기화, 연결 상태(클라이언트 ID·드라이브·Gemini), 드라이브 받은편지함 개수(목소리·프레임·레시피), 폰 클립 상태, 지금 쓰는 캐릭터(정면 사진)·목소리, 최근 업로드(쇼츠 링크). 드라이브를 연결하면 채워지고 ‘새로고침’으로 다시 읽어요.
- Gemini 키는 이 브라우저(localStorage)에만 있어요. 공용 PC 에서는 쓰고 나서 설정에서 지워 주세요.

## Google 앱 게시용 주소
Google 인증 플랫폼 → 브랜딩에 넣는 주소 (아이디가 `myid`, 저장소가 `all-fiction-web` 일 때):
- 앱 홈페이지: `https://myid.github.io/all-fiction-web/`
- 개인정보처리방침: `https://myid.github.io/all-fiction-web/privacy.html`
- 승인된 도메인: `myid.github.io`

## 드라이브 구조 (폰 앱과 공유)
```
ALL Fiction/
  inbox/    폰 → 웹: voice_*.m4a, frame_*.jpg  (처리 후 삭제 → 용량 거의 안 씀)
  outbox/   웹 → 폰: manifest.json, voice_profile.json, <캐릭터id>_char_front.png …
  recipes/  폰: 업로드한 영상의 렌더 레시피 (수 KB, 다시 만들기용)
  status/   폰: phone_status.json (홈 탭에 보이는 폰 상태, 덮어씀)
```

## 1. 올리기 (GitHub Pages, 무료)
1. GitHub 에서 **공개(Public)** 저장소를 만들어요 (예: `allfiction-studio`). 무료 계정의 Pages 는 공개 저장소만 돼요. 코드만 공개되고 키·파일은 공개되지 않아요.
2. 이 폴더의 파일 전부(`index.html`, `style.css`, `tiktok-callback.html`, `js/`, `vendor/`)를 저장소 맨 위에 올려요. `vendor/ort/` 의 wasm 파일(약 29MB)도 같이 올려야 해요.
3. 저장소 Settings → Pages → Branch `main` / `/(root)` → Save. 1~2분 뒤 `https://<아이디>.github.io/allfiction-studio/` 로 열려요.

## 2. Google 연결 (폰 앱과 같은 프로젝트에서)
1. Google Cloud 콘솔에서 **폰 앱의 ‘TV 및 입력 제한 기기’ 클라이언트를 만든 같은 프로젝트**를 열어요. (드라이브 `drive.file` 권한은 같은 프로젝트의 클라이언트끼리 파일을 공유해요. 다른 프로젝트면 폰이 올린 파일이 안 보여요.)
2. API 및 서비스 → 라이브러리 → **Google Drive API 사용** 설정.
3. 사용자 인증 정보 → OAuth 클라이언트 ID 만들기 → 유형 **웹 애플리케이션** → 승인된 자바스크립트 원본에 `https://<아이디>.github.io` 추가.
4. 웹앱 ‘설정’ 탭에 그 클라이언트 ID 를 넣고 **드라이브 연결**.
5. 폰 앱은 ‘연동’ 탭에서 Google 연결을 **해제 후 다시 연결**해야 드라이브 권한이 추가돼요.

## 3. Gemini
‘설정’ 탭에 Gemini API 키를 넣어요. 이미지 모델 기본값은 `gemini-nano-banana-2.1` 이고 목록에서 바꿀 수 있어요. 이미지 1장마다 API 요금(또는 무료 한도)이 쓰여요. 만들어진 이미지에는 Google 의 SynthID 워터마크가 들어가요.

## 목소리 분리 속도
- 크롬/엣지 최신 버전이면 **WebGPU(그래픽카드)** 로 돌아요. 상태 줄에 ‘WebGPU’ 가 보이면 정상이에요.
- WebGPU 가 안 되면 CPU 로 돌아가는데 매우 느려요 (시험해 보니 18초 소리에 약 4.5분). 이럴 땐 짧은 녹음만 쓰거나 크롬 `chrome://gpu` 에서 WebGPU 상태를 확인해 주세요.
- 모델 파일(약 67MB)은 처음 한 번 Hugging Face 에서 받아 브라우저에 저장해요. 막히면 설정 탭 링크(GitHub)에서 받아 ‘모델 파일 고르기’로 넣어요.

## TikTok 자동 초안 모드를 쓸 때
`tiktok-callback.html` 주소(예: `https://<아이디>.github.io/allfiction-studio/tiktok-callback.html`)를 TikTok 개발자 앱의 리다이렉트 URI 와 폰 앱 ‘연동 → TikTok’ 에 똑같이 넣어요. 로그인 후 이 페이지가 폰 앱을 다시 열어 줘요 (페이지는 코드를 저장하지 않아요).

## 검증한 것 / 못 한 것
- 분리 신호 처리(STFT·FFT)는 파이썬 기준 구현과 결과가 일치하는 것을 확인했고(최대 차이 0.0005), 헤드리스 크롬에서 실제 모델로 끝까지 돌려 봤어요(CPU 모드).
- WebGPU 속도, 실제 드라이브 로그인, Gemini 이미지 생성은 이 환경에서 시험하지 못했어요 (네트워크 제한).

## 저작권·정책 메모
- 캐릭터는 원작 챔피언을 그대로 옮기지 않고 실루엣·색감·무기 계열만 참고한 오리지널로 만들도록 프롬프트가 짜여 있어요.
- 폰 앱이 유튜브 설명란에 Riot 팬 콘텐츠 정책 고지 문구를 자동으로 넣어요.
- 목소리는 억양·속도 통계만 쓰고 음색은 복제하지 않아요.

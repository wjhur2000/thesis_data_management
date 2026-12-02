# 연구 데이터 작업실

React + Vite 앱입니다. 사용자가 웹에서 연구 사건 데이터를 입력하고, Firebase에 저장된 목록을 실시간으로 불러와 수정·삭제하며 CSV로 내려받습니다.

## 데이터 형태

기존 `old/data.json`의 `participants[] -> { participant, task, events[] }` 구조를 기준으로 합니다. Firestore의 `researchEvents` 컬렉션에는 개별 사건을 문서 하나로 저장합니다. 각 문서에는 `participant`, `task`와 원본 사건 필드인 `id`, `elapsed`, `timestamp`, `kind`, `speaker`, `text`, `source`, `memo`가 들어갑니다. 분석 코드 `modelingStage`, `questionTypes`와 생성·수정 메타데이터도 함께 저장합니다.

`old/data.json` 내용은 앱에 번들링하거나 Firebase에 자동으로 가져오지 않습니다. 데이터는 웹에서 직접 추가해야 합니다.

## Firebase 연결

1. Firebase 프로젝트에서 웹 앱을 추가하고 Authentication의 이메일/비밀번호 로그인을 켭니다. 첫 계정은 앱에서 만들거나 Firebase Console에서 생성합니다.
2. Firestore Database를 만들고 `firestore.rules` 규칙을 적용합니다. Firebase Console의 `authorizedUsers` 컬렉션에 허용할 계정 UID를 문서 ID로 하는 문서를 만들고 `{ "enabled": true }`를 저장해야 데이터에 접근할 수 있습니다. 앱에서 계정을 새로 등록해도 이 허용 목록에는 자동으로 추가되지 않습니다.
3. 이 폴더에서 `.env.example`을 `.env`로 복사하고 값을 채웁니다. `APP_PASSWORD`는 처음 진입할 때 묻는 공유 비밀번호이며, `APP_SESSION_SECRET`은 보호 쿠키 서명용으로 서로 다른 강한 임의 문자열을 사용합니다. 두 값 모두 충분히 길고 예측하기 어려운 문자열로 설정하세요. `.env`는 Git에 포함되지 않습니다.
4. Netlify 배포 설정에서 Firebase 웹 앱 설정은 **Builds** 범위, `APP_PASSWORD`와 `APP_SESSION_SECRET`은 **Functions** 범위에 등록합니다. 두 비밀번호 값에는 `VITE_` 접두사를 붙이지 마세요. Netlify Edge Function이 비밀번호를 검사하고 12시간짜리 HttpOnly 쿠키를 발급하며, 비밀번호가 없으면 앱을 열지 않도록 실패 처리합니다.

```text
VITE_FIREBASE_API_KEY
VITE_FIREBASE_AUTH_DOMAIN
VITE_FIREBASE_PROJECT_ID
VITE_FIREBASE_STORAGE_BUCKET
VITE_FIREBASE_MESSAGING_SENDER_ID
VITE_FIREBASE_APP_ID
APP_PASSWORD
APP_SESSION_SECRET
```

## 로컬 실행 및 Netlify 배포

```bash
npm install
npm run dev
```

`npm run dev`는 Netlify CLI를 통해 Edge Function과 Vite를 함께 실행합니다. Netlify CLI를 사용하려면 Node.js 22.13 이상이 필요합니다. Netlify 빌드 명령은 `npm run build`, publish 디렉터리는 `dist`입니다. 둘 다 `netlify.toml`에 설정되어 있습니다.

## CSV

CSV는 현재 로그인한 사용자가 조회할 수 있는 전체 사건을 내보냅니다. UTF-8 BOM을 붙여 한글 스프레드시트 호환성을 높였습니다. 셀은 CSV 규격에 맞게 인용하고, 스프레드시트 수식으로 처리될 수 있는 선두 문자도 안전하게 처리합니다.

# 연구 데이터 작업실

React + Vite 앱입니다. 사용자가 웹에서 연구 사건 데이터를 입력하고, Firebase에 저장된 목록을 실시간으로 불러와 수정·삭제하며 CSV로 내려받습니다.

## 데이터 형태

기존 `old/data.json`의 `participants[] -> { participant, task, events[] }` 구조를 기준으로 합니다. Firestore의 `researchEvents` 컬렉션에는 개별 사건을 문서 하나로 저장합니다. 각 문서에는 `participant`, `task`와 원본 사건 필드인 `id`, `elapsed`, `timestamp`, `kind`, `speaker`, `text`, `source`, `memo`가 들어갑니다. 분석 코드 `modelingStage`, `questionTypes`, 공개 상태 `isPublished`와 생성·수정 메타데이터도 함께 저장합니다.

`old/data.json` 내용은 앱에 번들링하거나 Firebase에 자동으로 가져오지 않습니다. 데이터는 웹에서 직접 추가해야 합니다.

## Excel 가져오기

화면의 **서식 다운로드** 버튼으로 열 이름이 정해진 `.xlsx` 서식을 받을 수 있습니다. 각 데이터 행은 사건 하나이며, 아래 필수 열이 있어야 합니다. `participant`, `task`, `id`, `kind`, `text` 필수 열은 한글 이름(참여자, 과제, 사건 ID, 자료 종류, 발화 내용)도 인식합니다. 다른 열은 비워둘 수 있습니다.

`old/` 안에는 현재 Excel 파일이 없으므로, 앱은 `old/data.json`의 필드 구조를 기준으로 행 단위 Excel 서식을 제공합니다. 가져올 때 미리보기에서 유효한 행과 중복을 확인하고 Firebase 저장을 실행합니다. 중복 키는 `participant + task + id`이며 이미 저장된 행은 건너뜁니다.

가져온 행은 기본적으로 비공개입니다. 가져오기 미리보기에서 공개를 선택하거나, 편집 패널의 **공개** 설정을 켤 수 있습니다.

## Firebase 연결

1. Firebase 프로젝트에서 웹 앱을 추가하고 Authentication의 이메일/비밀번호 로그인을 켭니다. 첫 계정은 앱에서 만들거나 Firebase Console에서 생성합니다.
2. Firestore Database를 만들고 `firestore.rules` 규칙을 적용합니다. Firebase Console의 `authorizedUsers` 컬렉션에 허용할 계정 UID를 문서 ID로 하는 문서를 만들고 `{ "enabled": true }`를 저장해야 데이터를 수정하거나 가져올 수 있습니다. 앱에서 계정을 새로 등록해도 이 허용 목록에는 자동으로 추가되지 않습니다.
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

CSV는 현재 화면에서 조회할 수 있는 사건을 내보냅니다. 허용된 계정은 전체 사건, 비로그인 사용자는 공개 사건만 내보냅니다. UTF-8 BOM을 붙여 한글 스프레드시트 호환성을 높였습니다. 셀은 CSV 규격에 맞게 인용하고, 스프레드시트 수식으로 처리될 수 있는 선두 문자도 안전하게 처리합니다.

비로그인 사용자는 `isPublished: true`인 사건만 앱에서 볼 수 있습니다. 공개 사건은 Firestore 읽기 규칙상 누구나 데이터베이스에 직접 요청해 읽을 수도 있으므로, 공개해도 되는 데이터만 게시하세요. 로그인한 사용자는 허용 목록에 등록되어야 전체 데이터를 조회하고 수정할 수 있습니다.

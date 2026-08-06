# CLAUDE.md — WAVY (daesup-comment-app)

이 파일은 새 세션에서 프로젝트를 빠르게 파악하기 위한 안내서입니다. 코드에서 자명한 내용보다는 **잘 드러나지 않는 맥락**(배포 방식, 임시 플래그, 함정 등)에 집중합니다.

## 한 줄 요약
방탈출/보드게임 소모임 **"WAVY"**를 위한 회원제 커뮤니티 PWA. 자유게시판 + 일정(참석 관리) + 참여 랭킹.
라이브: **https://wavyescape.netlify.app**

## 아키텍처
- **프론트엔드**: 빌드 없는 순수 HTML/CSS/JS (`public/`), PWA (`manifest.webmanifest`, `sw.js`)
  - `public/index.html` · `public/app.js`(전부 여기) · `public/styles.css`
- **백엔드**: Netlify Functions 단일 함수 `netlify/functions/api.mjs` (액션 라우팅: `/api/<action>`)
- **저장소**: Netlify Blobs — store 이름 `wavy-free-board`, key `data` 하나에 **전체 데이터를 JSON 한 덩어리로** 저장
- 인증: 회원가입 승인제, 비번은 scrypt+솔트 해시, 세션은 HMAC 서명 토큰을 HttpOnly 쿠키(`wavy_sid`, 7일)로. **첫 가입자가 자동 admin**. 역할: `admin`/`staff`/`member`.

## 배포 (중요 — git push 아님!)
- **배포 방법: `npx netlify deploy --prod`** (로컬 파일을 프로덕션에 직접 업로드)
  - Netlify 프로젝트: `wavyescape` (id `1a3e0ff5-535d-4704-af24-d6e6c90aeef4`)
  - 코드만 올라가고 **프로덕션 Blobs 데이터(회원·일정)는 안전**. 로컬 리셋은 프로덕션에 영향 없음.
- **git 상태**: 작업 브랜치는 `free-board`(로컬 전용, origin에 push 안 함). 원격 `origin`엔 `main`만 있고 main엔 일정/멤버 코드가 없음. 커밋은 로컬 백업용.
  - 원격: `https://github.com/789yyyy/daesup-comment-app.git`
- 배포 후 사용자에게 **`Ctrl+F5`(또는 PWA 재실행)** 안내 필요. SW 큰 변경 시 `public/sw.js`의 `CACHE_NAME` 버전을 올려 강제 갱신.

## 로컬 개발 & 테스트
- 실행: `npx netlify dev --offline` (부팅 ~1–2분, http://localhost:8888). 샌드박스 Blobs는 `.netlify/blobs-serve/`에 저장(gitignore됨).
- **함정 ⚠️: Windows 셸에서 `curl -d '{"category":"방탈출"}'` 처럼 한글을 보내면 깨져서** 서버가 엉뚱한 값(예: `기타`)으로 받는다. → API 테스트는 **Node의 `fetch`로 하는 임시 스크립트**(프로젝트 루트에 `_*.mjs` 만들고 실행 후 삭제)로 할 것. login→쿠키(set-cookie)→호출 패턴.
- 로컬 store 리셋: `.netlify/blobs-serve/.../site%3Awavy-free-board/data`에 빈 seed JSON 쓰기 → 다음 가입자가 첫 admin.

## 데이터 모델 (Blobs `data`)
`{ version, settings, users[], posts[], comments[], events[], votes:{post,comment} }`
- **comments**: 게시글 댓글은 `postId`, 일정 댓글은 `eventId`로 구분(같은 배열 공유). 삭제/투표 로직 공통 재사용.
- **events**: 일반 = `{category, capacity, attendance:{uid:'yes'|'no'|'maybe'}}`. 연방모드 = `{federation:true, parts:[{id,category,name,capacity,attendance}]}`(슬롯별 참석). `closed`(수동 참석 마감) 필드.
- **참여 카운트 대상 카테고리**: 방탈출·크라임씬·보드게임 (기타 제외).

## 핵심 규칙/동작
- **참여 횟수 = 지난 일정(오늘 이전, KST)에 참석(RSVP 'yes')한 횟수만** 집계. 미래/오늘 참석은 제외. 랭킹·멤버 탭·유령멤버·멤버 상세 모두 이 기준.
  - 구현: `api.mjs`의 `participation`·`actualEventCount`, `app.js`의 `computeRanking`·`openMemberDetail`. (네 곳이 일관돼야 함)
- **랭킹**: 기간(전체/이번달) × 카테고리(전체/방탈출/크라임씬/보드게임). '전체 카테고리'는 백엔드 `total`/`month`(관리자 수동조정 `countAdjust` 포함), 카테고리별은 프론트 재계산(조정값 미포함).
- **일정 목록 필터**: 기간(전체/다가오는/지난)과 상태(전체/모집중/마감) **두 독립 그룹, AND 조합**.
- **참석 마감(`closed`)**: 작성자·운영자가 토글. 마감 시 RSVP 차단(댓글은 가능). 정원 마감과 별개.
- 상단 아이디 클릭 → 내 정보 팝업(총/이번달 참여, 참석 예정 다가오는 일정).

## ⏳ 임시 플래그 — 잊지 말 것
- **`ALLOW_PAST_RSVP`** (`api.mjs`와 `app.js` 양쪽 동일 상수, 현재 `true`)
  - 과거 일정 백필(뒤늦게 등록) + 회원 소급 참석 체크를 위해 지난 일정 참석을 **임시 허용** 중.
  - **백필 끝나면 두 파일 모두 `false`로 바꾸고 재배포** → 지난 일정 참석 다시 차단.

## 이번 세션(2026-08-06)에 추가된 것
일정 댓글 / 참석 마감 / 달력 '+N'·날짜 클릭 시 그날 일정 팝업 / 지난 일정만 참여 집계 / 일정 필터 2그룹화 / 내 정보 팝업 / 앱 설치 버튼 숨김 / SW 캐시 v9 / 글쓰기 버튼 버그 수정. (git log 참고)

## 스타일/관례
- 모든 UI 텍스트·주석은 한국어. 커밋 메시지도 한국어.
- `app.js`는 단일 파일. 모달은 `createModal()`로 생성. 배지 `makeBadge`/`categoryBadge`. 날짜 `ymd`/`eventDateKey`/`eventWhenLabel`.

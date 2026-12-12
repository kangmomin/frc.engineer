# frc.engineer 빌드와 배포

## 배포 단위

| 대상 | 소스 | 산출물과 역할 |
|---|---|---|
| Minmo Driver Pack | [Electron](../apps/setup-manager/package.json), [Sender](../cmd/sender/main.go) | Windows NSIS 설치 파일. Sender와 전략 데이터를 포함한다. |
| Pitwall과 PitHub | [web](../web/src/App.tsx) | 정적 사이트 `web/dist`. 홈, 라이브, 리플레이, 셋업, 분석 UI를 함께 빌드한다. |
| PitHub API | [cmd/platform](../cmd/platform/main.go) | 계정, 레이스, 마켓, 지갑과 랭킹을 처리하는 PostgreSQL 기반 서비스 |
| 시그널링과 인터컴 | [cmd/signaling](../cmd/signaling/main.go) | WebSocket 방 관리 및 WebRTC 연결 협상 서비스 |

Windows 업데이트의 배포 저장소는 [kangmomin/frc.engineer-deploy](https://github.com/kangmomin/frc.engineer-deploy)다. 웹과 두 서버는 독립적으로 배포한다. `cmd/server`와 `frc-engineer.exe`는 이 문서 끝의 로컬 호환 경로에서만 사용한다.

## Windows 빌드

Go 버전은 [go.mod](../go.mod), Node.js 버전은 [Driver Pack 설정](../apps/setup-manager/package.json)을 따른다. CI는 Node 22를 사용한다. 로컬에서도 22.12 이상을 사용한다. 아래 PowerShell 명령은 저장소 루트에서 시작한다.

```powershell
New-Item -ItemType Directory -Force -Path build/artifacts | Out-Null
$env:GOOS = 'windows'
$env:GOARCH = 'amd64'
go build -ldflags '-H windowsgui' -o build/artifacts/frc-pitwall-sender.exe ./cmd/sender
if ($LASTEXITCODE -ne 0) { throw 'Sender build failed' }
Set-Location apps/setup-manager
npm ci
npm test
npm run typecheck
npm audit --audit-level=low
npm run dist:win:unsigned -- --publish never
npm run verify:win
node scripts/smoke-electron.cjs release/win-unpacked/resources/app.asar
```

- `dist:win:unsigned`는 로컬 검사와 CI용이다. 정식 릴리스에는 [배포 체크리스트](../AGENTS.md)의 `dist:win`과 해당 환경의 서명 설정을 사용한다.
- 이 버전에서 `npm ci`는 `lodash.isequal`, `boolean`, `rimraf@2`의 지원 종료 경고를 낼 수 있다. Electron 업데이트 및 빌드 도구의 간접 의존성이며 `npm audit` 결과와 별개다.
- `verify:win`은 버전, 업데이트 YAML의 파일명·크기·SHA-512, 블록맵 범위, 내장 Sender 및 `data/strategy/normalized` 파일을 대조한다. `app.asar` 안의 렌더러와 Electron 실행 코드도 로컬 빌드와 비교해 누락·불일치·테스트 파일 포함을 검사한다. 실행 검사는 별도 사용자 프로필에서 패키지의 renderer, preload, 내장 Sender를 열고 종료한다. 검사 전 TCP 8099와 UDP 58192를 비운다.
- 앱과 설치 파일의 표시명은 Minmo Driver Pack이다. Windows가 표시하는 내부 제품명과 실행 파일명은 기존 사용자 데이터 경로와의 호환을 위해 `F1 Driver Pack`, `F1 Driver Pack.exe`를 유지한다. `win-unpacked`는 검사용 폴더다. 현재 Windows 대상은 NSIS 하나다.

## Windows 릴리스

1. `apps/setup-manager/package.json`의 `version`을 기준으로 `cmd/sender/main.go`의 `appVersion`도 `vX.Y.Z`로 맞춘다. 잠금 파일의 루트 버전도 확인한다. `cmd/server/update_notice.go`의 버전은 별개다.
2. 배포 체크리스트에서는 메인 작업 폴더와 `build/source-deploy-1`을 같은 소스 커밋으로 맞춘다. 이 클론에서 빌드한 Sender를 `../artifacts/frc-pitwall-sender.exe`로 복사한다. 메인 작업 폴더로 돌아와 `apps/setup-manager`에서 Windows 패키지를 빌드한다. Electron은 메인 작업 폴더의 `build/artifacts`에서 Sender를 가져온다. 위 로컬 빌드 예시는 같은 산출물을 한 작업 폴더 안에서 생성한다.
3. `build/deploy-inspect-1`을 동기화한다. 배포 저장소에는 다음 세 파일의 최신 한 벌을 유지한다. 파일은 `apps/setup-manager/release/`에서 가져온다.

   | 파일 | 용도 |
   |---|---|
   | `Minmo-Driver-Pack-Setup.exe` | 설치 파일 |
   | `Minmo-Driver-Pack-Setup.exe.blockmap` | 차등 업데이트 |
   | `latest.yml` | 버전, 경로, 파일 크기와 해시 |

4. 배포 저장소의 설치 파일은 Git LFS로 추적한다. 배포 커밋과 태그 `vX.Y.Z`를 올린 뒤 [GitHub Release](https://github.com/kangmomin/frc.engineer-deploy/releases/latest)에도 세 파일을 모두 첨부한다. 업로드할 EXE의 실제 크기와 SHA-512를 YAML과 다시 대조한다. LFS 포인터를 올리면 업데이트가 실패한다.
5. 배포 확인 후 소스 저장소에도 같은 태그를 붙인다. 릴리스 노트에 백틱과 경로가 포함될 때는 Markdown 파일을 작성하고 `gh release create`의 `--notes-file`로 전달한다.

## 정적 웹과 API

아래 예시는 별도 터미널에서 실행한다. `VITE_` 값은 빌드 시 브라우저 코드에 포함되므로 공개 주소만 지정한다.

```powershell
Set-Location web
npm ci
$env:VITE_PLATFORM_URL = 'http://127.0.0.1:8090'
$env:VITE_SIGNALING_URL = 'ws://127.0.0.1:9090/ws'
npm run dev -- --mode remote
```

- 개발 서버는 `http://localhost:3000`이다. `?mock=1`, `?mock=quali`, `?mock=1&view=broadcast`로 송신기 없이 각 화면을 확인한다. 실서버용 웹은 해당 환경의 API·시그널링 주소를 지정하고 `npm run build:remote`로 빌드한다. 정적 호스팅에서는 경로 새로고침 시 SPA 진입점을 제공한다.
- HTTPS 웹에서는 HTTPS와 WSS 주소를 사용한다. `VITE_PLATFORM_URL`이 비어 있으면 계정 기반 기능이 연결되지 않는다. 로컬 `/api`와 플랫폼은 데이터 출처가 다르다.
- 플랫폼은 `DATABASE_URL`이 필수이며 시작할 때 마이그레이션을 실행한다. `PORT` 기본값은 8090이다. `PUBLIC_BASE_URL`은 API의 외부 주소, `FRONTEND_URL`은 로그인 후 돌아올 웹 주소다. Steam 연동 시 `STEAM_API_KEY`를 서버에 설정한다. `go run ./cmd/platform`으로 시작하고 `/health`를 확인한다.
- 시그널링은 `PORT`, `SIGNALING_PORT` 순으로 읽고 기본 9090을 쓴다. `go run ./cmd/signaling`으로 실행한다. `/health`, `/api/rooms`, `/ws`를 제공한다. 차단 목록을 사용하면 `DATABASE_URL`과 `BAN_DB_SCHEMA`도 설정한다.
- 두 서버의 `ALLOWED_ORIGINS`에는 실제 접속할 웹 출처를 지정한다. 송신기의 `SIGNALING_URL`은 웹과 같은 서비스의 `/ws` 주소여야 한다. 로컬 테스트에는 분리된 `FRC_STORAGE_DIR` 및 전용 계정을 쓴다. 설정 파일에 저장되는 페어링 토큰, 방 비밀번호와 API 키를 배포 파일에 포함하지 않는다.

## 데이터 보관과 복구

- 기본 UDP 포트는 20777이다. 다른 프로그램이 점유하면 Sender는 HTTP 설정 화면을 유지하며 재시도한다. 내장 Sender의 설정 API는 `http://127.0.0.1:8099`다. 저장 오류 시 폴더 권한과 여유 공간을 확인한 뒤 다시 저장한다.
- 시작할 때 기존 `data/sender-config.json`을 읽지 못하면 설정 쓰기와 새 페어링을 보류한다. 원본을 따로 보존하고 파일 내용과 권한을 복구한 뒤 Sender를 다시 시작한다. Driver Pack 자체 설정 파일은 사용자 데이터 폴더의 `user-settings.json`이다. 읽기에 실패하면 `.bak`을 확인하고, 둘 다 읽지 못하면 기존 파일을 덮어쓰지 않는다.
- 업로드가 끝나지 않은 기록은 페어링된 소유자를 확인한 후 재전송한다. 소유 정보가 없는 이전 기록은 Sender의 **미전송 경기**에서 계정과 경기 정보를 확인하고 하나씩 직접 가져온다. 다른 계정에 속한 기록은 그 계정으로 다시 페어링해야 한다.
- 백업할 때 앱을 정상 종료한 뒤 저장 폴더의 `data/races` 전체를 함께 복사한다. 새 기록의 `.json`은 커밋된 프레임 범위를 가리킨다. 같은 경기 ID로 시작하는 `.replay`와 업로드 소유 정보를 담은 `.uploaded` 파일도 보존한다. 중간에 생성된 파일 일부만 교체하면 타임라인이나 이전 업로드 상태를 잃을 수 있다. 구형 단일 JSON 기록도 읽을 수 있다.
- 실데이터 회귀 검사는 [기록 안내](../test-sets/README.md)를 따른다. `FRC_REVIEW_ROOT`는 `test-sets/packets`를 포함하는 상위 디렉터리다. DB 통합 검사는 [CI 설정](../.github/workflows/ci.yml)처럼 분리된 테스트 DB에서 `go test -race -p 1 ./...`로 수행한다.

## 로컬 호환 서버

`cmd/server`는 기존 로컬 백엔드 및 임베드된 웹을 검증할 때 사용한다. 먼저 `web`에서 `npm ci`와 `npm run build`를 실행한 뒤 저장소 루트에서 `go run ./cmd/server`를 실행한다. `config.json`의 기본값은 HTTP 8081, UDP 20777이다. 기본 모드의 Vite 개발 서버가 `/api`와 `/ws`를 8081로 프록시한다. Sender와 동시에 같은 UDP 포트를 사용할 수 없다. `make build`와 `make run`도 이 호환 경로를 사용한다.

<div align="center">

# Spotify Lyrics Translator

Spotify 데스크톱 앱의 가사 화면에서 원문 줄마다 LLM 번역과 발음(한국어 발음·로마자 표기)을 붙여 보여 줍니다.<br>
Spicetify 없이 동작하고, Spotify가 업데이트되어 패치가 풀리면 알아서 다시 적용합니다.<br>
macOS, Windows, Linux 데스크톱 Spotify를 지원합니다.

[설치](#설치) · [사용법](#사용법) · [번역기 설정](#번역기-설정) · [자동 업데이트](#자동-업데이트) · [문제 해결](#문제-해결) · [제거](#제거) · [최신 릴리스](../../releases/latest)

<br>

<img src="docs/lyrics-screen.png" alt="Spotify 가사 화면. 일본어 가사 줄마다 바로 아래에 한국어 번역이 작은 글자로 붙어 있고, 지금 부르는 줄은 원문과 번역이 함께 밝게 강조됩니다." width="760">

</div>

> [!NOTE]
> **Windows 및 Linux 지원 안내**: 이 도구는 macOS 환경에서 직접 테스트하고 검증했습니다. Windows와 Linux 대응 코드는 각 운영체제의 Spotify 설치 구조와 백그라운드 서비스 등록 방식에 맞춰 이론상 동작하도록 구현했으나, 실제 Windows·Linux 환경에서 직접 테스트하지는 못했습니다. 실사용 중 예기치 않은 버그나 동작이 발생하면 [이슈(Issue)](../../issues) 또는 [PR(Pull Request)](../../pulls)을 남겨 주세요.

## 특징

- **원문 아래 번역·발음 표시**: Spotify 가사와 같은 색과 서체를 쓰고, 크기만 작고 조금 흐리게 보입니다. 설정 화면의 체크박스로 **한국어 뜻**, **한국어 발음**, **로마자 표기 발음** 중 원하는 항목을 하나 이상 골라 함께 표시할 수 있습니다. 지금 부르는 줄 강조도 원문과 함께 바뀝니다.
- **섞인 언어도 끝까지**: 일본어, 중국어, 영어, 한국어가 섞인 가사도 줄마다 번역합니다. 한 줄 안에 여러 언어가 섞여 있으면 그 줄 전체를 한국어로 옮깁니다.
- **필요 없는 줄은 건너뜀**: 빈 줄, `♪` 같은 기호 줄, "oh", "la la" 같은 추임새는 건너뜁니다. 이미 한국어인 줄은 뜻과 한국어 발음을 건너뛰고(로마자 표기 발음을 켜면 한국어 줄도 로마자로 표시), 이미 라틴 문자만 있는 줄은 로마자 표기를 건너뜁니다.
- **남은 줄은 한 번 더**: 응답을 받은 뒤 원문이 그대로 남거나 빠진 줄이 있으면, 그 줄만 곡 전체를 참고해 한 번 더 요청합니다.
- **곡 단위 캐시**: 한 번 처리한 곡은 캐시에서 바로 나옵니다. 번역기, 모델, effort, 가사 표시 항목 조합별로 따로 저장하며 180일이 지나면 지웁니다.
- **설정 화면에서 변경**: Spotify 설정 화면에서 번역기, API URL, API 키, 가사 표시 항목을 바꾸고 연결을 시험합니다.
- **번역기 선택**: Codex Gateway, OpenRouter, Claude, OpenAI 중에서 고릅니다.
- **외부 압축 도구 불필요**: 내장 ZIP 패처로 `xpui.spa`를 직접 수정하므로 별도의 `zip`·`unzip` 명령이 없어도 동작합니다.

## 설치

### 요구 사항 및 지원 환경

| 운영체제 | 테스트 상태 | 지원하는 Spotify 설치 방식 | 백그라운드 데몬 | 기본 데이터 폴더 |
|---|---|---|---|---|
| macOS | 직접 테스트 완료 (macOS 27.2, Spotify 1.3.10.2586, Bun 1.3.5) | `/Applications/Spotify.app`, `~/Applications/Spotify.app` | `launchd` LaunchAgent | `~/Library/Application Support/spotify-lyrics-translator` |
| Windows | 미테스트 (이론상 대응, 이슈·PR 환영) | 공식 데스크톱 설치 버전 (`%APPDATA%\Spotify`, `%LOCALAPPDATA%\Spotify`). Microsoft Store 버전은 보호 폴더 특성상 패치 불가 | 작업 스케줄러 (`ONLOGON`, 창 숨김 VBS) | `%LOCALAPPDATA%\spotify-lyrics-translator` |
| Linux | 미테스트 (이론상 대응, 이슈·PR 환영) | `apt`/`deb`, `rpm`, AUR (`/usr/share/spotify`, `/opt/spotify`), Flatpak (`com.spotify.Client`). Snap 버전은 읽기 전용이라 패치 불가 | `systemd --user` | `~/.local/share/spotify-lyrics-translator` (`$XDG_DATA_HOME`) |

공통 요구 사항:

- **Bun**: 1.3.5 이상 ([https://bun.sh](https://bun.sh))
- **`git`**: 자동 업데이트와 `bun run update`에 필요합니다

### 운영체제별 권한 안내

- **macOS (중요)**: 패처가 `/Applications/Spotify.app` 내부의 `xpui.spa`를 수정하므로 **시스템 설정 > 개인정보 보호 및 보안 > 앱 관리** 권한이 필요합니다. 터미널 앱만 허용하면 당장은 수동 패치가 되더라도 백그라운드 데몬이 실행하는 **Bun 실행 파일 자체**에 권한이 없어 Spotify 업데이트 뒤 자동 재패치가 실패합니다. `bun run install-agent`를 실행하면 백그라운드 데몬의 실제 쓰기 권한(`daemon.canWrite`)을 즉시 검사하며, 권한이 막혀 있으면 앱 관리 설정 화면과 Bun 실행 파일의 실제 경로를 Finder로 함께 열어 드립니다. 해당 `bun` 파일을 앱 관리 목록에 추가하고 켠 뒤 `bun run restart-agent`를 실행하세요.
- **Linux**: `/usr/share/spotify`나 `/opt/spotify`처럼 시스템 경로에 Spotify가 설치되어 있으면 데몬이 `xpui.spa`를 수정할 수 있도록 쓰기 권한을 부여해야 합니다.
  ```bash
  sudo chmod a+wr /usr/share/spotify/Apps /usr/share/spotify/Apps/xpui.spa
  ```
  (설치 경로가 `/opt/spotify`라면 해당 경로로 바꿔 실행합니다. 사용자 단위 Flatpak 설치는 별도 `sudo`가 필요 없는 경우가 많습니다.)
- **Windows**: 공식 데스크톱 설치 버전(`%APPDATA%\Spotify`)은 보통 별도 관리자 권한 없이 수정할 수 있습니다. Spotify가 실행 중일 때 `xpui.spa` 파일이 잠겨 패치가 보류되더라도, Spotify를 완전히 종료하는 순간 데몬이 이를 감지해 자동으로 패치를 적용합니다.

### 에이전트로 설치

Claude Code, Codex CLI처럼 터미널 명령을 실행할 수 있는 코딩 에이전트에 아래 프롬프트를 그대로 붙여 넣습니다. 요구 사항 확인부터 데몬 등록, 권한 검증, 패치 확인까지 에이전트가 진행합니다. API 키는 에이전트에게 주지 않고, 마지막에 Spotify 설정 화면에서 직접 넣습니다.

```text
이 컴퓨터에 Spotify Lyrics Translator를 설치해 주세요.
Spotify 데스크톱 가사 화면에 LLM 번역을 줄마다 붙여 주는 도구입니다.

꼭 지킬 것
- API 키를 대화로 받지 말고, .env 내용을 읽거나 출력하지 마세요.
- Spotify 종료와 macOS 시스템 설정 변경은 사용자에게 맡기세요.

순서
1. 운영체제(macOS, Windows, Linux), Spotify 데스크톱 설치 경로, git이 있는지 확인하고, 없는 것이 있으면 멈추고 알려 주세요.
   Windows의 Microsoft Store 버전과 Linux의 Snap 버전은 패치할 수 없으니 안내하세요.
2. 이미 등록된 서비스가 있으면 멈추고 어떻게 할지 물어보세요.
   - macOS: ~/Library/LaunchAgents/local.spotify-lyrics-translator.plist
   - Linux: ~/.config/systemd/user/spotify-lyrics-translator.service
   - Windows: 작업 스케줄러의 SpotifyLyricsTranslator
3. bun이 없으면 사용자에게 물어본 뒤 https://bun.sh 의 공식 방법으로 설치하세요.
4. https://api.github.com/repositories/1389677500 응답의 clone_url을
   ~/spotify-lyrics-translator 로 clone하세요.
   폴더가 이미 있으면 멈추고 물어보세요.
5. 그 폴더에서 실행하세요.
   - macOS/Linux:
     cp .env.example .env
     chmod 600 .env
     bun run install-agent
   - Windows(PowerShell):
     Copy-Item .env.example .env
     bun run install-agent
6. bun run status로 다음을 확인하세요.
   - upToDate가 true인지 (patchedHash가 null이 아닌지)
   - daemon.running과 daemon.canWrite가 모두 true인지
   daemon.canWrite가 false이거나 daemon.lastPatchError가 있으면 운영체제에 맞게 안내하세요.
   - macOS: 시스템 설정 > 개인정보 보호 및 보안 > 앱 관리에 로그에 표시된 bun 실행 파일을 추가하고 켠 뒤 bun run restart-agent를 실행하세요.
   - Linux: 오류 메시지에 나온 sudo chmod a+wr 명령으로 쓰기 권한을 준 뒤 bun run restart-agent를 실행하세요.
   - Windows: Spotify를 완전히 종료했다가 잠시 뒤 다시 확인하세요.
7. 끝나면 사용자에게 다음을 안내하세요.
   - Spotify를 완전히 종료했다가 다시 켭니다.
   - 설정 화면 맨 위 "가사 번역"에 번역기, API URL, API 키를 넣습니다.
   - 연결 테스트로 확인한 뒤 저장합니다.
   - 데몬이 설치 폴더를 계속 쓰므로 폴더를 옮기거나 지우면 안 됩니다.
```

### 직접 설치

1. 저장소를 `git clone`으로 받고 그 폴더로 들어갑니다. 자동 업데이트는 clone한 폴더에서만 동작합니다.

2. 설정 파일을 만듭니다.

   macOS / Linux:
   ```bash
   cp .env.example .env
   chmod 600 .env
   ```

   Windows (PowerShell):
   ```powershell
   Copy-Item .env.example .env
   ```

3. `.env`에 쓸 번역기와 키를 넣습니다. 자세한 값은 [번역기 설정](#번역기-설정)을 봅니다. 번역기, API URL, API 키는 설치가 끝난 뒤 Spotify 설정 화면에서 넣어도 됩니다.

4. 백그라운드 데몬을 등록하고 실행합니다. 운영체제에 맞는 서비스(`launchd`, `systemd --user`, Windows 작업 스케줄러)를 자동으로 등록하고, 원본 `xpui.spa`를 백업한 뒤 확장을 주입하며, 데몬의 실제 쓰기 권한까지 확인합니다.

   ```bash
   bun run install-agent
   ```

5. `bun run status`로 `upToDate: true`, `daemon.running: true`, `daemon.canWrite: true`를 확인합니다. macOS에서 `daemon.canWrite`가 `false`이면 열린 시스템 설정의 **앱 관리**에 안내된 `bun` 실행 파일을 추가하고 켠 뒤 `bun run restart-agent`를 실행합니다.

6. Spotify를 완전히 종료했다가 다시 켭니다. 주입한 스크립트는 Spotify가 시작될 때 읽힙니다.

7. 가사가 있는 곡을 틀고 가사 화면(오른쪽 패널 또는 전체 가사 화면)을 엽니다. 처음 보는 곡은 10초에서 25초쯤 뒤에 번역이 붙습니다.

## 사용법

### 설정 화면

Spotify 설정 화면 맨 위의 "가사 번역"에서 바꿉니다.

<img src="docs/settings-screen.png" alt="Spotify 설정 화면에 추가된 가사 번역 섹션. 번역기 선택칸, API URL과 API 키 입력칸, 저장 버튼과 연결 테스트 버튼이 있고, 연결에 성공했다는 메시지가 보입니다." width="760">

| 항목 | 설명 |
|---|---|
| 번역기 | 고르면 그 번역기에 저장된 주소와 키 상태로 바뀝니다 |
| API URL | 번역기 주소입니다. 다른 서버로 주소를 바꿀 때는 키도 함께 입력해야 합니다 |
| API 키 | 저장한 뒤에는 다시 표시되지 않습니다. 칸을 비워 두면 그 번역기에 저장된 키를 그대로 씁니다 |
| 가사 표시 항목 | **한국어 뜻**, **한국어 발음**, **로마자 표기 발음**을 체크박스로 복수 선택할 수 있습니다. 최소 1개 이상 선택해야 합니다 |
| 저장 | `.env`에 기록하고 데몬을 다시 시작하지 않아도 바로 적용합니다. 지금 곡도 바뀐 번역기와 표시 항목으로 다시 불러옵니다 |
| 연결 테스트 | 입력한 값으로 짧은 영어 문장 하나를 실제로 번역해 봅니다. 저장하지 않으며, 번역기 사용량이 조금 나갑니다. 키가 틀렸는지, 주소나 모델을 찾지 못했는지, 서버에 닿지 않는지를 알려 줍니다 |

### 가사 화면

- **표시 순서**: 체크박스로 여러 항목을 함께 선택하면 각 가사 원문 아래에 **한국어 발음 → 로마자 표기 발음 → 한국어 뜻** 순으로 줄을 나눠 표시합니다.
- **번역 켜고 끄기**: Spotify 창에서 `Alt+T`(macOS에서는 `Option+T`)를 누릅니다. 입력칸에 글자를 넣는 중에는 동작하지 않으며, 선택한 뜻·발음 줄을 한 번에 켜고 끕니다. 설정은 기억됩니다.
- **번역 시점**: 가사 화면이 열려 있을 때만 지금 곡을 번역합니다. 가사 화면을 닫아 두면 요청하지 않습니다.
- **곡 넘기기**: 빠르게 여러 곡을 넘기면 멈춘 곡 하나만 번역합니다. 넘어간 곡의 진행 중 요청은 번역기 호출까지 취소됩니다.
- **목표 언어**: 한국어로 고정되어 있습니다. 바꾸려면 `extension/lyrics-translator.js`의 `LANG`을 고칩니다. 쓸 수 있는 값은 `ko`, `en`, `ja`, `zh-CN`, `zh-TW`, `es`, `fr`, `de`입니다. 추적 중인 파일을 고치면 자동 업데이트가 `local changes`로 멈추므로 `SLT_AUTO_UPDATE=0`도 함께 넣습니다.

## 번역기 설정

Spotify 설정 화면이나 `.env`의 `SLT_TRANSLATOR`로 번역기를 고릅니다. `.env`를 직접 고친 뒤에는 `bun run restart-agent`로 데몬을 다시 시작합니다. Spotify 설정 화면에서 저장한 값(번역기, API URL, API 키, 가사 표시 항목)은 다시 시작하지 않아도 바로 적용됩니다. 모델과 effort는 `.env`에서만 바꿀 수 있습니다. 캐시는 번역기, 모델, effort, 가사 표시 항목 조합마다 따로 저장되므로 섞이지 않습니다.

| 번역기 | `SLT_TRANSLATOR` | 기본 모델 | 사용량 |
|---|---|---|---|
| Codex Gateway | `codex` (기본값) | `gpt-6-astra` | ChatGPT 요금제의 Codex 사용량 |
| OpenRouter | `openrouter` | `openai/gpt-6-luna` | OpenRouter 크레딧 |
| Claude | `claude` | `claude-opus-5-5` | Anthropic API 사용량 |
| OpenAI | `openai` | `gpt-6-luna` | OpenAI API 사용량 |
| 가짜 번역기 | `mock` | 없음 | 없음. 줄 번호만 붙여 돌려주며 화면 표시를 확인할 때 씁니다 |

모든 번역기에 공통으로 쓰는 값입니다.

| 변수 | 기본값 | 설명 |
|---|---|---|
| `SLT_EFFORT` | `medium` | 추론 강도. 낮을수록 빠르고 저렴합니다 |
| `SLT_SHOW_MEANING` | `1` | `1`이면 가사 아래에 한국어 뜻을 표시합니다 |
| `SLT_SHOW_PRONUNCIATION_KO` | `0` | `1`이면 외국어 가사의 한국어(한글) 발음을 표시합니다 |
| `SLT_SHOW_ROMANIZATION` | `0` | `1`이면 비라틴 문자 가사(일본어·중국어·한국어 등)의 로마자 표기 발음을 표시합니다 |
| `SLT_AUTO_UPDATE` | `1` | `0`이면 자동 업데이트를 끕니다 |
| `SLT_PORT` | `47831` | 데몬이 받는 포트. 확장의 `API`도 함께 바꿉니다 |
| `SPOTIFY_APP` | 운영체제별 자동 탐색 | 패치할 Spotify 경로. `.app` 번들, Spotify 설치 폴더, `Apps` 폴더, 또는 `xpui.spa` 파일 경로를 모두 지정할 수 있습니다 |
| `SLT_DATA_DIR` | 운영체제별 기본 데이터 폴더 | 캐시, 로그, 토큰, 상태 파일, 원본 백업을 두는 폴더 |
| `SLT_UPDATE_REPO` | 이 프로젝트의 릴리스 저장소 | 자동 업데이트가 코드를 받아 오는 `소유자/저장소`. 이 값을 바꾸면 그 저장소의 코드를 이 기기에서 실행하게 되므로 믿을 수 있는 곳만 씁니다 |
| `SLT_NO_OPEN` | 미설정 | `1`이면 macOS 권한 오류 시 시스템 설정·Finder 자동 열기를 끕니다 |

번역기별 변수는 아래를 펼쳐 봅니다.

<details>
<summary><strong>Codex Gateway</strong></summary>

<br>

OpenAI Responses API 형식의 codex-gateway로 요청합니다. 게이트웨이 규칙에 맞춰 `stream: true`, `store: false`로 보내고, 스트림으로 온 텍스트 조각을 이어 붙여 씁니다.

| 변수 | 기본값 | 설명 |
|---|---|---|
| `CODEX_GATEWAY_BASE_URL` | 없음 | 게이트웨이 주소 |
| `CODEX_GATEWAY_API_KEY` | 없음 | 관리 화면에서 만든 `cg_` 키. 이 용도 전용으로 따로 만드는 것을 권합니다 |
| `CODEX_MODEL` | `gpt-6-astra` | 게이트웨이 `/v1/models`에 있는 모델 |
| `CODEX_SERVICE_TIER` | `priority` | `priority`면 fast 모드, `default`면 표준 속도 |

fast 모드는 기본으로 켜져 있습니다. 요청에 `"service_tier": "priority"`를 넣어 Codex CLI의 `/fast on`과 같게 처리합니다. 글자가 나오는 속도가 빨라지는 대신 ChatGPT 요금제의 Codex 사용량을 표준의 2.5배 씁니다. 모델이 fast 모드를 지원하지 않으면 오류 없이 표준 속도로 처리됩니다. 사용량을 아끼려면 `CODEX_SERVICE_TIER=default`로 둡니다. 속도만 달라지고 번역 결과는 같아서, 값을 바꿔도 이미 캐시된 번역을 그대로 씁니다.

</details>

<details>
<summary><strong>OpenRouter</strong></summary>

<br>

`/chat/completions`에 JSON 스키마 형식(`strict: true`)을 붙여 요청합니다. 이 형식을 지원하는 모델에만 보내도록 `provider.require_parameters: true`를 넣습니다.

| 변수 | 기본값 | 설명 |
|---|---|---|
| `OPENROUTER_API_KEY` | 없음 | OpenRouter 키 |
| `OPENROUTER_MODEL` | `openai/gpt-6-luna` | 구조화 출력(`structured_outputs`)을 지원하는 모델 |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` | 바꿀 일이 거의 없습니다 |

</details>

<details>
<summary><strong>Claude</strong></summary>

<br>

| 변수 | 기본값 | 설명 |
|---|---|---|
| `ANTHROPIC_API_KEY` | 없음 | Anthropic API 키 |
| `ANTHROPIC_BASE_URL` | `https://api.anthropic.com` | 바꿀 일이 거의 없습니다 |
| `ANTHROPIC_MODEL` | `claude-opus-5-5` | 모델 ID. 예전 이름인 `SLT_MODEL`도 계속 읽습니다 |

</details>

<details>
<summary><strong>OpenAI</strong></summary>

<br>

OpenAI API 키로 Responses API를 직접 부릅니다. ChatGPT 요금제가 아니라 API 사용량으로 과금됩니다. `store: false`로 보내고, 응답은 JSON 스키마 형식(`strict: true`)으로 받습니다.

| 변수 | 기본값 | 설명 |
|---|---|---|
| `OPENAI_API_KEY` | 없음 | OpenAI API 키 |
| `OPENAI_MODEL` | `gpt-6-luna` | `reasoning.effort`와 구조화 출력을 지원하는 모델 |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | 바꿀 일이 거의 없습니다 |

</details>

## 명령어

| 명령 | 하는 일 |
|---|---|
| `bun run install-agent` | 운영체제별 백그라운드 서비스 등록·실행 및 데몬 쓰기 권한·패치 검증 |
| `bun run restart-agent` | 데몬 다시 시작 (`.env` 변경 또는 권한 부여 뒤) 및 패치 상태 확인 |
| `bun run uninstall-agent` | 백그라운드 서비스 등록 해제 및 실행 중인 데몬 종료 |
| `bun run logs` | 데몬 로그 실시간 보기 (`Ctrl+C`로 종료, macOS·Windows·Linux 공통) |
| `bun run update` | 새 릴리스를 바로 확인·적용하고 데몬 재시작 및 재패치 확인 |
| `bun run version` | 지금 버전 보기 |
| `bun run status` | Spotify 버전, 패치 상태, 데몬 실행 여부, 등록 경로, 쓰기 권한 및 최근 패치 오류 확인 |
| `bun run apply` | 확장을 직접 주입 (보통은 데몬이 알아서 함) |
| `bun run restore` | 주입한 스크립트를 빼고 원래대로 되돌림 |
| `bun run dev` | 개발 모드 데몬 실행 |
| `bun run test` | 테스트 실행 |

`bun run status`의 주요 항목:

- `patchedHash`: `null`이면 패치가 풀린 상태이고, 해시 문자열이 있으면 확장이 주입된 상태입니다.
- `upToDate`: 현재 폴더의 확장과 인증 토큰에 맞는 최신 패치가 적용되었는지 보여 줍니다.
- `daemon.running`: 백그라운드 데몬이 실행 중인지 보여 줍니다.
- `daemon.serviceRoot`: OS 서비스에 등록된 설치 폴더 경로입니다. 현재 폴더와 다르면 이전 폴더의 데몬이 돌고 있다는 뜻이므로 현재 폴더에서 `bun run install-agent`를 다시 실행합니다.
- `daemon.canWrite` / `daemon.lastPatchError`: 백그라운드 데몬이 실제로 `xpui.spa`를 수정할 권한이 있는지 보여 줍니다. `false`이면 앞으로 Spotify가 업데이트될 때 자동 재패치가 막히므로 오류 안내에 따라 권한을 허용해 주세요.

## 동작 방식

```mermaid
flowchart LR
    ext["Spotify 앱<br/>xpui.spa에 주입한 확장"]
    daemon["로컬 데몬<br/>Bun, OS 백그라운드 서비스"]
    cache[("번역 캐시<br/>SQLite")]
    llm["번역기<br/>Codex Gateway, OpenRouter,<br/>Claude, OpenAI"]
    github["GitHub 릴리스"]

    ext -- "가사 번역 요청" --> daemon
    daemon -- "번역 결과" --> ext
    daemon <--> cache
    daemon -- "캐시에 없는 곡" --> llm
    daemon -- "새 버전 확인" --> github
```

1. 확장이 Spotify가 받아 오는 `color-lyrics` 응답에서 곡 전체 가사를 읽고, 화면에 떠 있는 가사로 지금 곡을 알아냅니다.
2. 같은 곡이 0.4초 동안 그대로면 `http://127.0.0.1:47831/translate`로 번역을 요청합니다. 곡이 바뀌면 요청을 취소합니다.
3. 데몬이 곡 단위 캐시를 확인하고, 없으면 고른 번역기를 부릅니다.
4. 확장이 `data-testid="lyrics-line"` 줄마다 번역 줄을 붙입니다.

데몬은 설정 화면에서 받은 번역기, API URL, 키, 가사 표시 항목을 `.env`에 저장해 바로 적용합니다. 또 시작할 때, 30초마다, 그리고 Spotify가 켜지거나 꺼질 때마다 `xpui.spa`의 패치 상태와 실제 쓰기 권한을 확인해 패치가 풀렸으면 즉시 다시 적용하고, GitHub 새 릴리스도 확인합니다.

## 자동 업데이트

데몬이 GitHub의 최신 릴리스를 확인해서 새 버전이 있으면 스스로 업데이트합니다.

1. Spotify를 끄거나 켤 때, 데몬이 시작될 때, 그리고 6시간마다 `releases/latest`를 확인합니다. GitHub API 한도 때문에 Spotify를 끄고 켤 때는 1분에 한 번, 나머지는 10분에 한 번까지만 확인합니다.
2. `vX.Y.Z` 형식의 정식 릴리스가 지금 버전보다 새로우면, 그 태그를 받아 앞으로만 옮깁니다(fast-forward).
3. 새 코드를 임시 포트와 가짜 번역기로 먼저 띄워 봅니다. 번역 요청에 정상 응답하지 않으면 이전 커밋으로 되돌립니다.
4. 데몬이 새 코드로 다시 시작되고(macOS `launchd` `KeepAlive`, Linux `systemd` `Restart=always`, Windows 자체 재실행), Spotify 안의 확장도 새 버전으로 바꿔 넣습니다.
5. Spotify를 다시 켜면 새 확장이 로드됩니다.

평소에는 **Spotify를 한 번 껐다 켜면** 끌 때 업데이트되고, 켤 때 새 버전이 로드됩니다. 업데이트가 끝나기 전에 너무 빨리 다시 켜면, 그다음 재시작 때 새 버전이 적용됩니다.

다음 경우에는 업데이트하지 않고 로그만 남깁니다.

| 경우 | 로그 |
|---|---|
| 추적 중인 파일에 고친 내용이 있을 때. `.env` 같은 추적하지 않는 파일은 상관없습니다 | `local changes` |
| 릴리스에 없는 로컬 커밋이 있을 때 | `local commits are not in the release` |
| `git clone`으로 받은 폴더가 아닐 때 | `not a git checkout` |
| 서명 검증을 켰는데 서명이 없거나 등록되지 않은 키로 서명했을 때 | `release signature is not trusted` |
| 새 코드가 시작 점검을 통과하지 못해 되돌렸을 때 | `release failed its startup check and was rolled back` |

지금 버전은 `bun run version`, 즉시 업데이트는 `bun run update`로 합니다. `bun run update`는 새 태그를 적용한 뒤 OS별 백그라운드 데몬을 재시작하고 새 확장이 실제로 주입되었는지까지 확인합니다. 코드를 직접 고쳐 쓰고 있다면 `.env`에 `SLT_AUTO_UPDATE=0`을 넣어 끕니다.

### 릴리스 서명

저장소 최상위에 `release-signers` 파일이 있으면, 그 파일에 등록된 SSH 키로 서명한 태그만 업데이트합니다. 파일이 없으면 서명을 확인하지 않습니다. 검증에는 받아 온 코드가 아니라 이미 설치된 쪽의 파일을 쓰므로, 릴리스 안에서 몰래 키를 바꿔도 통과하지 못합니다.

```bash
ssh-keygen -t ed25519 -f "$HOME/.ssh/slt-release" -C slt-release
printf 'release namespaces="git" %s\n' "$(cat "$HOME/.ssh/slt-release.pub")" > release-signers
git add release-signers
git commit -m "Require signed releases"
git -c gpg.format=ssh -c user.signingkey="$HOME/.ssh/slt-release" tag -s vX.Y.Z -m vX.Y.Z
```

이 파일이 들어간 릴리스를 설치한 다음 릴리스부터 검증이 적용되므로, 이후의 릴리스 태그는 모두 같은 방법으로 서명해야 합니다.

## Spotify 업데이트와 자동 재패치

Spotify가 업데이트되면 앱 파일이 교체되어 패치가 풀립니다. 데몬이 Spotify 종료·시작 시점 또는 30초 주기 검사에서 이를 감지해 원본을 백업하고 즉시 다시 주입합니다. 백업은 지금 버전과 바로 이전 버전 하나만 남기고 지웁니다. Spotify가 켜져 있는 동안 다시 주입되었다면 다음에 Spotify를 완전히 종료했다가 다시 켤 때부터 번역이 붙습니다.

이미 패치가 되어 있는 상태에서도 데몬은 시작 시 실제 쓰기 권한을 점검(`daemon.canWrite`)합니다. 권한이 회수되었거나 빠져 있으면 즉시 `daemon.log`와 `bun run status`에 원인을 기록하며, 권한을 허용하면 다음 확인 주기에 자동으로 복구됩니다.

## 문제 해결

먼저 상태를 보고, 필요하면 로그를 봅니다.

```bash
bun run status
bun run logs
```

평소 로그에는 곡 ID, 번역된 줄 수, 걸린 시간만 남고 가사 내용은 남지 않습니다. 번역기가 오류를 돌려주면 그 응답의 앞부분(최대 300자)이 함께 남을 수 있습니다. 로그가 5MB를 넘으면 `daemon.log.1`로 한 벌 복사하고 비웁니다.

### 번역과 연결

| 로그 또는 증상 | 원인과 대응 |
|---|---|
| `listening on ...`만 있고 요청이 없음 | 가사 화면이 닫혀 있거나, Spotify를 완전히 종료했다가 다시 켜지 않아 확장이 로드되지 않았습니다. `bun run status`로 `upToDate: true`를 확인하고 Spotify를 다시 켭니다 |
| `translated <곡 ID> 37/39 lines` | 정상입니다. 번역되지 않은 줄은 빈 줄, 기호 줄, 이미 한국어인 줄입니다 |
| `cancelled <곡 ID>` | 번역 중에 곡을 넘겨서 취소된 것입니다. 정상입니다 |
| 번역이 붙지 않고 로그에 같은 실패가 멈춤 | 일시적인 실패는 10초, 30초, 120초 뒤에 다시 시도하고 멈춥니다. 키 오류처럼 다시 해도 소용없는 실패는 바로 멈춥니다. 원인을 고친 뒤 설정 화면에서 저장하거나 곡을 바꾸거나 가사 화면을 다시 열면 다시 시도합니다 |
| 데이터 폴더의 `auth-token`을 지운 뒤 번역이 멈춤 | 토큰이 새로 만들어져 Spotify 안의 확장이 쓰는 토큰과 달라졌습니다. 데몬이 확장을 다시 주입하므로 Spotify를 다시 켭니다. 데몬을 다시 시작하는 것만으로는 토큰이 바뀌지 않습니다 |
| `warning: the API URL uses plain http` | API 키와 가사가 암호화 없이 전송됩니다. 게이트웨이에 HTTPS를 붙이고 주소를 바꾸는 것을 권합니다 |
| `... is not set` | 해당 번역기의 주소나 키가 비어 있습니다. Spotify 설정 화면에서 저장하면 바로 적용되고, `.env`를 고쳤다면 `bun run restart-agent`를 실행합니다 |
| `codex gateway 401`, `openrouter 401`, `openai 401`, `Claude API 401` | 키가 틀렸거나 폐기되었습니다 |
| `codex gateway 503` | 게이트웨이의 Codex 로그인이 만료되었습니다. 다시 시도해도 소용없어 바로 멈춥니다. 게이트웨이 관리 화면에서 다시 로그인합니다 |
| `invalid translate request` | 곡이 400줄을 넘거나 한 줄이 500자를 넘어 요청이 거절되었습니다. 이 곡은 번역하지 않습니다 |
| `gateway unreachable` | 게이트웨이에 닿지 않습니다. 같은 LAN에 있는지, 방화벽이 이 기기를 허용하는지 확인합니다 |
| `openrouter 402` | OpenRouter 크레딧이 부족합니다 |
| `openai 429` | OpenAI 사용 한도를 넘었거나 크레딧이 부족합니다 |
| `connection test failed ...` | 설정 화면의 연결 테스트가 실패한 이유입니다 |

게이트웨이 연결만 따로 확인하려면 다음을 실행합니다.

```bash
curl https://gateway.example/health
```

### 패치와 업데이트

| 로그 또는 상태 | 원인과 대응 |
|---|---|
| `patch check failed` / `daemon.canWrite: false` (macOS) | 백그라운드 데몬이 실행하는 Bun에 macOS "앱 관리" 권한이 없습니다. 메시지에 나온 Bun 실행 파일 경로를 **시스템 설정 > 개인정보 보호 및 보안 > 앱 관리**에 추가하고 켠 뒤 `bun run restart-agent`를 실행합니다 |
| `patch check failed` / `daemon.canWrite: false` (Linux) | Spotify 설치 폴더에 쓰기 권한이 없습니다. 메시지에 안내된 `sudo chmod a+wr ...` 명령을 실행한 뒤 `bun run restart-agent`를 실행합니다. Snap 버전은 읽기 전용이라 지원하지 않습니다 |
| `patch check failed` / `daemon.canWrite: false` (Windows) | 실행 중인 Spotify가 `xpui.spa`를 잠그고 있거나 Microsoft Store 버전일 수 있습니다. Spotify를 완전히 종료하면 데몬이 자동으로 다시 시도합니다. Store 버전이라면 공식 데스크톱 설치 버전으로 바꿔 설치합니다 |
| `daemon.serviceRoot`가 현재 폴더와 다름 | 예전에 다른 폴더에서 등록한 서비스가 돌고 있습니다. 현재 폴더에서 `bun run install-agent`를 실행해 서비스 경로를 갱신합니다 |
| `update check on spotify quit: v0.4.0 is up to date` | 확인했고 이미 최신입니다 |
| `updated 0.4.0 to v0.5.0 on spotify quit` | 자동 업데이트가 끝났습니다. Spotify를 켜면 새 버전이 로드됩니다 |
| `update to vX.Y.Z skipped on ...` | 뒤에 붙은 이유 때문에 건너뛰었습니다. [자동 업데이트](#자동-업데이트)를 봅니다 |
| `update check failed` | GitHub에 닿지 않았거나 API 한도에 걸렸습니다. 다음 확인 때 다시 시도합니다 |

## 보안과 주의 사항

- **API 키**: `.env`에만 두고 저장소에 올리지 않습니다. `.gitignore`에 들어 있고, 데몬이 시작할 때 파일 권한을 600으로 맞춥니다(Unix 계열). 데몬은 키를 화면으로 돌려주지 않습니다.
- **데몬 접근 제한**: 데몬은 `127.0.0.1`에서만 받고, 출처가 `https://xpui.app.spotify.com`이면서 설치마다 만든 토큰이 맞는 요청만 처리합니다. 일반 웹 페이지나 토큰을 모르는 로컬 프로그램이 데몬을 부르지 못하게 하기 위해서입니다. 토큰은 `xpui.spa`에도 들어가므로 이 파일을 읽을 수 있는 프로그램은 토큰도 읽을 수 있습니다. 같은 계정으로 도는 프로그램은 `.env`도 읽을 수 있으니 이 경우는 막지 못합니다.
- **설정 저장과 연결 테스트**: 다른 서버로 주소를 바꾸려면 키도 다시 입력해야 하므로, 저장이든 연결 테스트든 저장된 키가 새 서버로 넘어가지 않습니다. 줄바꿈이나 셸 문자가 든 값은 거부합니다.
- **평문 전송**: API URL이 HTTP이고 이 컴퓨터 밖을 가리키면 키와 가사 원문이 평문으로 흐릅니다. 설정 화면과 로그에 경고가 나오며, 근본적인 해결은 게이트웨이에 HTTPS를 붙이는 것입니다.
- **외부 전송**: 가사 원문과 곡 ID가 고른 번역기(codex-gateway를 거친 Codex, OpenRouter, Anthropic, OpenAI)로 전송되고 사용량이 과금됩니다.
- **코드 서명 (macOS)**: 패치하는 동안에는 Spotify 앱의 코드 서명 검증이 실패합니다. 이미 설치된 앱은 실행할 때마다 서명을 다시 검사하지 않아서 실행에는 문제가 없습니다.
- **Spicetify와 함께 쓰기**: 같은 파일을 고치므로 `spicetify apply`와 함께 쓰면 충돌할 수 있습니다.
- **자동 업데이트**: 이 저장소의 정식 릴리스 코드를 받아 이 기기에서 실행합니다. [릴리스 서명](#릴리스-서명)을 켜면 등록한 키로 서명한 릴리스만 받습니다. 이 저장소를 믿을 수 없는 상황이면 `SLT_AUTO_UPDATE=0`으로 끕니다.
- **포트 변경**: 포트를 바꾸려면 `SLT_PORT`와 `extension/lyrics-translator.js`의 `API`를 함께 바꿔야 합니다. 개발 모드를 쓴다면 `extension/dev-loader.js`의 `API`도 바꿉니다. 추적 중인 파일을 고치므로 `SLT_AUTO_UPDATE=0`도 함께 넣습니다.

## 한계

- Windows와 Linux 환경은 직접 테스트하지 못해 실제 사용 중 예기치 않은 버그나 동작이 나타날 수 있습니다. 발견한 문제는 [이슈](../../issues)나 [PR](../../pulls)로 제보해 주세요.
- 가사 화면이 닫혀 있으면 번역하지 않으므로, 처음 듣는 곡은 가사를 연 뒤 잠시 기다려야 합니다.
- 번역은 곡 전체를 한 번에 받아서 붙입니다. 조각 단위로 먼저 보여 주지는 않습니다.
- 곡이 400줄을 넘거나 한 줄이 500자를 넘으면 그 곡은 번역하지 않고, 데몬 로그에 `invalid translate request`가 남습니다.
- 설정 화면의 "가사 번역"은 Spotify 설정 검색에 걸러지지 않고 항상 보입니다.
- 설정 화면에서는 번역기, API URL, 키, 가사 표시 항목만 바꿀 수 있습니다. 모델과 effort는 `.env`에서 바꿉니다.
- Spotify가 가사 화면 구조(`data-testid="lyrics-line"`)나 가사 API 경로(`color-lyrics/v2`)를 바꾸면 번역이 붙지 않습니다. 이때도 Spotify 원래 가사 화면은 그대로 나옵니다.

## 제거

### 에이전트로 제거

설치할 때처럼 아래 프롬프트를 코딩 에이전트에 붙여 넣습니다. 파일을 지우기 전에 에이전트가 먼저 물어봅니다.

```text
이 컴퓨터에 설치된 Spotify Lyrics Translator를 제거해 주세요.

꼭 지킬 것
- .env 내용을 읽거나 출력하지 마세요.
- Spotify 종료와 시스템 설정 변경은 사용자에게 맡기세요.
- 사용자가 허락하기 전에는 폴더를 지우지 마세요.

순서
1. 등록된 설치 폴더를 찾으세요.
   - macOS: plutil -extract WorkingDirectory raw ~/Library/LaunchAgents/local.spotify-lyrics-translator.plist
   - Linux: ~/.config/systemd/user/spotify-lyrics-translator.service 의 WorkingDirectory
   - Windows: %LOCALAPPDATA%\spotify-lyrics-translator\start-daemon.vbs 의 CurrentDirectory
2. 그 폴더에서 이 순서대로 실행하세요.
   데몬을 먼저 멈추지 않으면 패치가 다시 들어갑니다.
   bun run uninstall-agent
   bun run restore
3. 패치가 풀렸는지 bun run status로 확인하세요. patchedHash가 null이면 풀린 것입니다.
4. 패치가 풀린 것을 확인한 뒤에만 아래 두 폴더를 보여 주고 지워도 되는지 물어보세요.
   - 설치 폴더: API 키가 든 .env가 있습니다.
   - 데이터 폴더: 원본 백업, 번역 캐시, 로그가 있습니다.
5. Spotify를 완전히 종료했다가 다시 켜 달라고 안내하세요.
```

### 직접 제거

```bash
bun run uninstall-agent
bun run restore
```

그다음 Spotify를 다시 켜면 원래 상태로 돌아갑니다. 원본 백업과 번역 캐시는 운영체제별 데이터 폴더에 남아 있으니 필요 없으면 지웁니다. `restore`가 실패하면 데이터 폴더의 `xpui-<버전>.spa`를 Spotify의 `xpui.spa` 위치로 복사하면 됩니다.

## 개발

설치된 데몬과 같은 포트를 쓰므로 먼저 등록을 해제합니다.

```bash
bun run uninstall-agent
SLT_TRANSLATOR=mock bun run dev
```

개발 모드에서는 확장 대신 개발용 로더가 주입됩니다. Spotify를 한 번만 다시 켜면, 이후에는 `extension/lyrics-translator.js`를 저장할 때마다 Spotify 화면이 알아서 새로고침됩니다. 로더는 화면의 가사 줄 수와 번역 줄 수를 데몬 로그로 보냅니다.

개발을 마치면 `bun run install-agent`로 되돌립니다. 데몬이 개발용 로더를 확장으로 다시 바꿔 넣습니다.

### 구조

```
src/
  config.ts       운영체제별 경로 자동 탐색, 포트, 출처 같은 설정값
  zip.ts          외부 도구 없는 내장 ZIP 읽기·수정 유틸리티
  patcher.ts      xpui.spa 주입, 복원, 쓰기 권한 검사, 원본 백업
  translator.ts   번역기(codex, OpenRouter, Claude, OpenAI, mock), 캐시, 요청 취소
  settings.ts     설정 화면의 입력값 검증, .env 저장, 연결 테스트
  daemon.ts       로컬 번역 서버, 상태 기록, 자동 재패치
  logs.ts         daemon.log 크기 제한과 한 벌 복사
  updater.ts      GitHub 릴리스 확인과 fast-forward 업데이트, OS별 Spotify 실행 감지
  cli.ts          명령어와 OS별 백그라운드 서비스(launchd, systemd, 작업 스케줄러) 관리
extension/
  lyrics-translator.js   Spotify에 주입되는 확장
  dev-loader.js          개발 모드 로더
test/                    bun test
docs/                    README 이미지
```

## 라이선스

[MIT](LICENSE)

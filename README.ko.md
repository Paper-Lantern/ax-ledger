# ax-ledger (`ax`)

**JSON 개념 카드를 따로 만들지 않아도, 기존 마크다운과 ADR만으로 결정 생애주기 · 폐지 부활 방지 · 멀티레포 연합을 제공하는 무의존성 컨텍스트 엔진 — `grep` 기준선 대비 수치로 검증합니다.**

![Node 18+ Zero Dependencies](https://img.shields.io/badge/node-18%2B%20·%20zero%20deps-246353)
[![License: MIT](https://img.shields.io/badge/license-MIT-6b6a64)](LICENSE)
[![M8ven Score](https://m8ven.ai/badge/mcp/paper-lantern-ax-ledger-utgcd2?v=0c9493dd2be1af714a2f5548934d98c1)](https://m8ven.ai/mcp/paper-lantern-ax-ledger-utgcd2?s=readme)

**라이브 인터랙티브 지도:** [paper-lantern.github.io/ax-ledger](https://paper-lantern.github.io/ax-ledger/) · **공개 글:** [한국어](https://paper-lantern.github.io/posts/ax-ledger-zero-json-ko/) / [EN](https://paper-lantern.github.io/posts/ax-ledger-zero-json-decision-lifecycle/)

`ax-ledger`(`ax`)는 Node.js 18+ 표준 모듈만으로 동작합니다. `ax.json` 없이 바로 시작하고, 별칭이나 교차 저장소 연결이 필요할 때만 개념 카드를 덧붙입니다.

- **Zero-JSON 생애주기 · 부활 방지:** MADR/Nygard 다중 행 `## Status` 절과 YAML 머리말(`status: deprecated`, `replaced_by`, `aliases`, `keywords`)을 바로 읽습니다. 일반 검색에서 폐기된 문서를 가리고 대체 문서를 자동으로 함께 제시하며, 직접 조회와 브리핑에서 대체 경고를 표시합니다.
- **멀티레포 연합 + 소유자 측 경계 제어:** `peers` 한 줄로 저장소를 묶고 `hub: true`로 순환 방지 2-hop 탐색을 합니다. 호출자가 `kinds`를 생략해도 소유자 측 `private_kinds` / `export_kinds`가 `limit` 적용 전에 비공개 문서를 차단합니다.
- **내장 `eval` vs 단어 경계 `grep`:** 중복 제거된 `grep` 기준선 대비 `R@1`, `R@3`, `R@5`, `MRR`, `Traps`를 함께 측정하고 `--baseline` + `--fail-on-regression`으로 CI 회귀를 막습니다.
- **무의존성 인터페이스:** CLI(`ax-ledger` / `ax`, 영어 · 한국어 별칭), stdio MCP 서버(`ax mcp`, `readOnlyHint: true`), SARIF 2.1.0 지원 GitHub Action, 단일 파일 무-CDN HTML 지도(`ax map`).

> [`harness-maze`](https://github.com/Paper-Lantern/harness-maze)와 함께 쓰기 좋습니다. `harness-maze`로 상시 지침의 토큰 비용과 모순을 진단하고, `ax`로 활성 결정과 폐기 이력을 온디맨드 검색으로 옮긴 뒤 품질을 실측합니다.

---

## 10초 만에 돌려 보기 (설정 파일 없음)

`ax.json`이 없는 저장소에서도 임시 캐시를 저장소 밖(`$XDG_CACHE_HOME/ax-ledger-cache/` 또는 `0700` 권한의 `os.tmpdir()/ax-ledger-cache-<uid>/`)에 두어 작업 트리를 더럽히지 않습니다.

```bash
# GitHub Release 타르볼로 범용 전역 설치 (npm 레지스트리 불필요 · npm 10/11/12+ 공통)
curl -fsSLO https://github.com/Paper-Lantern/ax-ledger/releases/download/v0.3.0/ax-ledger-0.3.0.tgz && npm i -g ./ax-ledger-0.3.0.tgz

ax-ledger --root <저장소 경로> 찾기 "인증"
ax-ledger --root <저장소 경로> 브리핑 "웹훅 재시도"
ax-ledger --root <저장소 경로> 지도 --out ax-map.html
```

설치 없이 한 번만 실행할 수도 있습니다 (npm 10/11에서는 `--allow-remote=root` / `--allow-git=root` 생략 가능).

```bash
npx --yes --allow-remote=root https://github.com/Paper-Lantern/ax-ledger/releases/download/v0.3.0/ax-ledger-0.3.0.tgz --root <저장소 경로> 찾기 "인증"

# Git 지정자로 실행
npx --yes --allow-git=root github:Paper-Lantern/ax-ledger#v0.3.0 --root <저장소 경로> 찾기 "인증"
```

포함된 3개 저장소 연합 예제(`examples/acme-workspace`)에서 바로 확인할 수 있습니다.

```bash
node bin/ax.mjs --root examples/acme-workspace/platform-hub 브리핑 "웹훅 전달" --함께
node bin/ax.mjs --root examples/acme-workspace/platform-hub 브리핑 "멱등키" --함께
node bin/ax.mjs --root examples/acme-workspace/platform-hub 지도 --with-eval --out ax-map.html
node bin/ax.mjs --root examples/acme-workspace/platform-hub 점검
```

---

## 실측 벤치마크 (계층별 절제 실험)

모든 벤치마크는 네트워크 없이 결정론적으로 재현됩니다. zero-config와 BM25 단독 기준선은 `ontology/ax.json`을 완전히 우회해 수동 가중치가 섞이지 않도록 측정합니다.

### 소형 예제 — `examples/acme-workspace` (저장소 3개, 로컬 28 + 연합 4문항)

재현: `node eval/run.mjs` · 상세: [`eval/RESULTS.md`](eval/RESULTS.md)

| 방식 | R@1 | R@3 | R@5 | MRR | 함정(Traps) |
|---|---:|---:|---:|---:|---:|
| `grep` 기준선 (문서, 단어 경계) | 0.607 | 0.714 | 0.714 | 0.661 | 10 |
| BM25 단독 (카드 0장, 생애주기 없음) | 0.5 | 0.714 | 0.714 | 0.605 | 8 |
| `ax` zero-config (카드 0장, 생애주기 ON) | 0.786 | 0.786 | 0.786 | 0.786 | 0 |
| `ax` + 카드 (동의어 없음, 생애주기 ON) | 0.964 | 1 | 1 | 0.982 | 0 |
| `ax` + 카드 + 클리크 동의어 (생애주기 ON) | 0.964 | 1 | 1 | 0.982 | 0 |
| **`ax` (전체, 절 단위)** | **0.964** | **1** | **1** | **0.982** | **0** |
| **`ax` (전체, 파일 단위)** | **0.964** | **1** | **1** | **0.982** | **0** |

- **교차 저장소 연합 (4문항):** `R@1 = 1`, `R@3 = 1`, `MRR = 1`, 실존 `openPath` `33 / 33` (누락 `0`), 프라이버시 유출 `0`
- **컨텍스트 비용:** 상시 `AGENTS.md`/`CLAUDE.md` `143 tok` · `ax brief --with-peers` 1회 `451 tok` (코퍼스 참고 총량 `1660 tok`; 에이전트가 이후 1~2개 파일을 추가로 엽니다)

### 대규모 예제 — Forgemesh (저장소 4개, 마크다운 192개, 로컬 54 + 연합 6문항)

재현: `npm run eval:scale` · 상세 및 실제 R@1 미스: [`eval/SCALE_RESULTS.md`](eval/SCALE_RESULTS.md)

- 코퍼스: 저장소 `4`개(허브 1 + 위성 3), 마크다운 `192`개, 개념 카드 `47`개, 색인 항목 `543`개(저장소당 평균 `~136`개), `check` 문제 `0` · 경고 `0`

| 방식 | R@1 | R@3 | R@5 | MRR | 함정(Traps) |
|---|---:|---:|---:|---:|---:|
| `grep` 기준선 (문서, 단어 경계) | 0.667 | 0.889 | 0.944 | 0.773 | 26 |
| BM25 단독 (카드 0장, 생애주기 없음) | 0.481 | 0.852 | 0.944 | 0.657 | 23 |
| **`ax` zero-config (카드 0장, 생애주기 ON)** | **1** | **1** | **1** | **1** | **0** |
| `ax` + 카드 (동의어 없음, 생애주기 ON) | 0.981 | 1 | 1 | 0.991 | 0 |
| `ax` + 카드 + 클리크 동의어 (생애주기 ON) | 0.907 | 1 | 1 | 0.954 | 0 |
| `ax` (전체, 절 단위) | 0.944 | 1 | 1 | 0.972 | 0 |
| `ax` (전체, 파일 단위) | 0.944 | 1 | 1 | 0.972 | 0 |

- **시사점:** Forgemesh에서는 **카드 0장 zero-config 생애주기 파싱**만으로 함정 `26 -> 0` 및 `R@1 = 1`(`R@3 = 1`)을 달성했습니다. 개념 카드는 `acme-workspace`의 한영 별칭 질의(`0.786 -> 0.964`)에서 효과가 컸고, Forgemesh에서는 카드가 대상 ADR보다 앞선 3건(`sp04`, `sm04`, `sm08`)과 클리크 동의어의 순위 하락(`0.907` vs 단방향 `0.944`)을 그대로 확인했습니다.
- **교차 저장소 연합 (6문항):** `R@1 = 1`, `R@3 = 1`, `MRR = 1`, `openPath` `59 / 59` (누락 `0`), 프라이버시 유출 `0`
- **지연 · 컨텍스트 크기:** 콜드 색인(4개 저장소) `103 ms` · 캐시 로드 `14.5 ms` · 저장소별 질의 p50/p95 `29.08 ms / 37.47 ms` · `ax brief --with-peers` `223 ms` (`135 tok` vs 상시 지침 `164 tok`)

---

## 명령어 (영어 기본 / 한국어 별칭)

| 영어 | 한국어 | 역할 |
|---|---|---|
| `ax-ledger init` | `시작` | `ontology/ax.json`, 빈 `core.json`, 시드 `search_evals.json` 생성 및 생애주기 점검 출력 |
| `ax-ledger lookup <term>` | `개념` | 개념 카드 또는 ADR 결정, 대체 안내, 연결 관계, `external_refs`(`show: true` 미리보기) 조회 |
| `ax-ledger search "<query>"` | `찾기` | 하이브리드 검색 · 대체 자동 포워딩 (`--with-peers` / `--함께`, `--include-superseded`, `--json`) |
| `ax-ledger brief "<task>"` | `브리핑` | 예산 엄격 제한 브리핑 (`--budget`, `--compact`, `--with-peers` / `--함께`) |
| `ax-ledger doc <file> [sections...]` | `문서` | 예산 내 마크다운 목차 · 절 발췌 · `--from` 이어 보기 · `--find`/`--찾기` · `--peer <name>` |
| `ax-ledger graph [term]` | `그래프` | 개념 · ADR · 외부 연결 그래프 또는 부분 그래프 (`--format text\|json\|mermaid`) |
| `ax-ledger map` | `지도` | 오프라인 단일 HTML 지도 (`--with-eval`, `--out`) |
| `ax-ledger check` | `점검` | 스키마 · 경로 격리 · `UNSAFE_PEER_CMD` · 폐지 대체 · ADR 체인 · 낡은 근거 문서 드리프트 검사 (`--changed <ref>`, `--format sarif`) |
| `ax-ledger eval` | `시험` | 단어 경계 `grep` 기준선 대비 평가 (`--baseline`, `--fail-on-regression`) |
| `ax-ledger list` | `목록` | 개념 카드 및 상태 목록 |
| `ax-ledger misses` | `못찾은말` | 검색 실패 · 약한 일치 기록 확인 (zero-config에서는 쓰지 않음, `AX_MISS_LOG=off` 지원) |
| `ax-ledger mcp` | — | 무의존성 JSON-RPC 2.0 stdio MCP 서버 실행 |

## 실행 별칭

npm에는 별도의 `ax` 패키지가 이미 있어 충돌을 피하도록 `ax-ledger`(충돌 없는 기본 이름)와 `ax`(로컬용 짧은 별칭) 두 가지 실행 이름을 제공합니다. 현재는 GitHub Release 타르볼과 `github:Paper-Lantern/ax-ledger#v0.3.0`으로 배포하며, npmjs.com 배포가 열리면 `npx ax-ledger`도 함께 지원할 예정입니다.

## 문서

- 영문 안내: [`README.md`](README.md)
- 선언형 스키마: [`docs/schema.md`](docs/schema.md)
- 에이전트 스킬: [`skills/ax-ledger/SKILL.md`](skills/ax-ledger/SKILL.md) · [`skills/ax-ledger-care/SKILL.md`](skills/ax-ledger-care/SKILL.md)
- 도구 비교 및 한계 (`qmd`, Zep/Graphiti, Letta, Cognee, GitNexus): [`docs/comparison.md`](docs/comparison.md)
- 변경 이력: [`CHANGELOG.md`](CHANGELOG.md)
- 소형 벤치마크 (`acme-workspace`): [`eval/RESULTS.md`](eval/RESULTS.md)
- 대규모 벤치마크 (Forgemesh, 192개 문서 / 4개 저장소): [`eval/SCALE_RESULTS.md`](eval/SCALE_RESULTS.md)

## 라이선스

MIT

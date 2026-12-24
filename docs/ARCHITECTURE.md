# Architecture — EngStud_https

This document describes the design of the first version of **EngStud_https**. It takes into account the conclusions of an architecture consultation with **Claude Opus 5.5** (`claude-opus-5-5`) and the result of the first local test of the **`docker.io/ai/gemma4:4B`** model in Docker Model Runner (2026-12-24).

---

## 1. Goal and requirements

A personal web app for learning English that runs locally on a MacBook M4 (24 GB RAM, hard swap limit of `< 3 GB`) and is available over **HTTPS** on the home Wi-Fi network (also from a phone — the browser requires HTTPS to use the microphone / Web Speech API).

Four main learning areas:
1. **Conversation and corrections** — chatting with a local Gemma 4, sentence correction and optional dictation (Web Speech API with a text field as a fallback).
2. **Flashcards (SM-2)** — adding vocabulary, reviews using the SM-2 algorithm, with progress saved in SQLite.
3. **Grammar (quizzes)** — short exercises generated or checked by the model and validated in the backend.
4. **Reading** — short English texts (split to fit the context budget), questions, and adding new words straight to the flashcards.

---

## 2. System diagram

```mermaid
flowchart LR
    Phone["Phone / MacBook (Browser)"] -- "HTTPS :8443 (TLS 1.2/1.3)" --> Server["C++20 backend (tls_server)"]
    Server --> Static["React build (frontend/dist)"]
    Server --> Service["study_service (SM-2, prompts, validation)"]
    Service --> Json["json_util (json-c + RAII)"]
    Server --> Vocab["vocab_service, vocab_generator (prompts, output parsing)"]
    Vocab --> Json
    Server --> Db["db (SQLite3 WAL + std::mutex)"]
    Server --> Gate["std::counting_semaphore<1>"]
    Gate --> Gemma["gemma_client (libcurl Unix socket)"]
    Gemma -- "docker.sock" --> DMR["Docker Model Runner (gemma4:4B)"]
```

Key separation rule: **`study_service.h` and `json_util.h` do not include** `<openssl/...>`, `<sqlite3.h>` or `<curl/curl.h>`. This makes it possible to test all of the domain logic and SM-2 quickly, with no network, no database and no Docker.

---

## 3. Results of the local `gemma4:4B` test (2026-12-24)

- The Docker Model Runner endpoint works over a Unix socket:
  `$HOME/.docker/run/docker.sock` → `http://localhost/exp/vDD4.40/engines/v1/chat/completions`.
- Note: the `/exp/vDD4.40/` prefix is experimental and may change after a Docker update — the socket path and the URL must be **in the configuration**, not hard-coded.
- Speed on Metal (M4): approx. **25 tokens/s** (`prompt_n=45` in `864 ms`, `predicted_n=80` in `3168 ms`).
- **Critical observation:** the `Gemma-4-E4B-It` model (quantization `MOSTLY_Q4_K_M`, `4.74 GiB`) has **thinking mode (`reasoning_content`) enabled** by default, and its chat template checks `enable_thinking`. In the test with `max_tokens: 80`, it used up the entire limit on `reasoning_content` and returned an empty `content` (`finish_reason: "length"`). `gemma_client` therefore needs to:
  - pass `chat_template_kwargs: {"enable_thinking": false}` by default (configurable via `LlmOptions`) and use a generous `max_tokens` limit (e.g. `512–1024`),
  - check `finish_reason` and parse the response defensively (handling `content` and, if needed, extracting the first `{...}` block).
- **Impact on swap:** `1483.69 MB` before the test → `1483.69 MB` with the model loaded (0 MB increase in swap). The model was unloaded after the test (`docker model unload gemma4:4B`).

---

## 4. Conclusions from the Claude Opus 5.5 consultation — requirements for the `.h` skeletons

1. **RAII for C handles (`handles.h`):** a separate header with deleters and `std::unique_ptr` aliases for `SSL_CTX*`, `SSL*`, `CURL*`, `curl_slist*`, `sqlite3*`, `sqlite3_stmt*`, `json_object*`, plus a movable, non-copyable `Fd` class that calls `close()` in its destructor.
2. **SIGPIPE on macOS:** `MSG_NOSIGNAL` is not available on macOS → we call `signal(SIGPIPE, SIG_IGN)` at the start of `main`, and set `setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, ...)` on every accepted socket.
3. **Handshake, HTTP/TLS limits and timeouts:**
   - `accept` only hands the `Fd` over to a fixed pool of `std::jthread` (e.g. 4 threads), and `SSL_accept` runs in the worker.
   - `SO_RCVTIMEO` / `SO_SNDTIMEO` (e.g. 15 s), limits: headers up to `16 KiB`, body up to `64 KiB`, `Connection: close` to begin with (no keep-alive or `chunked`).
   - Timeout errors (`SSL_ERROR_SYSCALL` / `SSL_ERROR_WANT_READ`) are treated as a normal connection close.
4. **Queuing requests to `gemma4:4B`:** a `std::counting_semaphore<1>` gate (C++20) lets **only 1 request** through to the model at a time. If the model is busy for more than a few seconds, the API returns `503 Service Unavailable`. In `libcurl`: `CURLOPT_CONNECTTIMEOUT` approx. `5 s`, `CURLOPT_TIMEOUT` approx. `90–120 s`.
5. **Static file security (path traversal):** decode the URL, reject `\0` and `\`, compute `std::filesystem::weakly_canonical(root / rel)` and check that the relative path does not start with `..`. Allowlist of MIME extensions; paths outside `/api/*` that are not a file get `index.html` (SPA fallback).
6. **Server startup and shutdown:**
   - `SO_REUSEADDR` before `bind` on `0.0.0.0:8443` (reachable from a phone on Wi-Fi).
   - `poll()` with a timeout or a self-pipe + a `SIGINT`/`SIGTERM` handler that only sets a `std::atomic<bool>`.
   - In the server class, we declare `SslCtxPtr` **before** the `std::jthread` pool (destruction runs in reverse order — the threads finish before the SSL context is freed).
7. **Two TLS libraries in one process:** the system `libcurl` uses Apple's TLS, while the server uses Homebrew OpenSSL discovered via `pkg-config openssl` (currently `openssl@4` 4.1.1 on this Mac). We do not mix SSL objects between them; `curl_global_init` is called once in `main`, before any threads are created. Minimum server TLS version: `1.2` (`1.3` preferred).
8. **SQLite3 with multiple threads:** check `sqlite3_threadsafe()` at startup; one connection + `std::mutex`; `PRAGMA journal_mode=WAL`, `busy_timeout=5000`, `foreign_keys=ON`. Only `sqlite3_prepare_v2` with `bind`. The SM-2 update and the history entry go in a single transaction. **We never hold the database mutex during an LLM request.**
9. **Deterministic SM-2:** `study_service` takes the current time `now` (UTC in seconds) as a parameter. Easiness factor `EF >= 1.3`, grade `0..5`.
10. **Context budget of `4096` tokens:** conservative estimate of `characters / 3` (Polish tokenizes less efficiently), a margin of approx. `15%`, hard limits for the system prompt (~`400`), history (~`1500`), user input and `max_tokens` (~`512–768`, allowing for possible `reasoning_content`). Reading texts are split into chunks.
11. **Defensive JSON parsing and XSS protection:** local `json-c` in `json_util` (with `unique_ptr` and `json_object_put`); for model responses: low `temperature` (`0.2–0.3`), extraction of the first `{...}` object, validation of fields and types, and possibly 1 retry or displaying the raw text. The frontend renders responses as text only (no `dangerouslySetInnerHTML`).
12. **HTTPS certificate on the LAN:** our own Root CA (`CA:TRUE`, key with `600` permissions, kept out of git) signs the server certificate (`CA:FALSE`, `extendedKeyUsage=serverAuth`, valid for `397` days, SAN with `DNS:localhost`, `IP:127.0.0.1` and `IP:<YOUR_LAN_IP>` — the MacBook's fixed LAN IP; CN is ignored). Phone access URL: `https://<YOUR_LAN_IP>:8443`.
13. **Web Speech API:** behaves differently across platforms (`webkitSpeechRecognition` on iOS requires Dictation/Siri to be enabled; in Chrome on Android the audio goes to Google's cloud; Firefox does not support it). The frontend explicitly checks whether the API is available, sets `lang = "en-US"` and always provides a text field as a fallback.
14. **Memory:** one model at a time, `LIMIT` in SQL queries, streamed or size-limited sending of static files, and a static `frontend/dist` build served in everyday use.

---

## 5. Directory structure

```text
EngStud_https/
├── AGENTS.md
├── CMakeLists.txt                       # (Phase 2 — supervisor)
├── docs/
│   └── ARCHITECTURE.md
├── scripts/
│   └── gen_cert.sh                      # Generator for the local CA + TLS certificate (397 days)
├── certs/                               # Ignored by git (*.key, *.crt, *.pem, *.srl)
├── data/                                # Ignored by git (*.db, *.db-wal, *.db-shm)
├── backend/
│   ├── include/engstud/
│   │   ├── config.h                     # Configuration of the port, paths, socket and model URL
│   │   ├── handles.h                    # RAII deleters + Fd
│   │   ├── json_util.h                  # Thin wrapper around json-c (no SSL/SQL/curl)
│   │   ├── study_service.h              # Pure SM-2 logic, quiz validation, prompt budget
│   │   ├── vocab_service.h              # Translation prompt and output parsing
│   │   ├── vocab_generator.h            # Word generation prompt, avoid list, output parsing
│   │   ├── english_words.h              # English dictionary check (macOS word list)
│   │   ├── llm_client.h                 # ILlmClient interface (easy to mock in tests)
│   │   ├── gemma_client.h               # Implementation using libcurl + Unix socket
│   │   ├── db.h                         # SQLite3 (WAL, mutex, prepared statements)
│   │   └── tls_server.h                 # HTTPS server + router + secure static files
│   ├── src/
│   │   ├── main.cpp
│   │   ├── json_util.cpp
│   │   ├── study_service.cpp
│   │   ├── vocab_service.cpp
│   │   ├── vocab_generator.cpp
│   │   ├── english_words.cpp
│   │   ├── gemma_client.cpp
│   │   ├── db.cpp
│   │   └── tls_server.cpp
│   └── tests/
│       ├── test_main.cpp                # Simple test runner (no external frameworks)
│       ├── test_json_util.cpp
│       ├── test_study_service.cpp
│       ├── test_db.cpp
│       ├── test_card_delete.cpp
│       ├── test_cards_bulk.cpp
│       ├── test_vocab_service.cpp
│       ├── test_vocab_generator.cpp
│       ├── test_vocab_api.cpp
│       ├── test_words.cpp
│       ├── test_gemma_client.cpp
│       └── test_static_path.cpp
└── frontend/                            # (Phase 2 — simple React + TypeScript + Vite)
    ├── package.json
    ├── vite.config.ts
    ├── index.html
    └── src/
        ├── App.tsx
        ├── api.ts
        ├── vocabGeneration.ts       # Batch loop of "Generate words" (stop, skipped words)
        ├── vocabImport.ts           # Word extraction for Import
        ├── pdfText.ts               # PDF text extraction (pdfjs-dist)
        ├── readingChunks.ts         # Splits a passage into chunks and word tokens
        ├── wordContext.ts           # Phrase extension and the sentence around a word
        ├── latestOnly.ts            # One lookup at a time; only the newest answer counts
        ├── speech.ts                # Web Speech API wrapper
        ├── i18n/                    # EN/PL interface
        │   ├── dictionary.ts        # All interface texts
        │   ├── language.ts          # Language context, choice kept in localStorage
        │   └── messages.ts          # Translates known errors when they are shown
        └── tabs/
            ├── TutorTab.tsx             # Conversation / Corrections + Web Speech API microphone
            ├── CardsTab.tsx             # SM-2 flashcards
            ├── VocabGenerator.tsx       # "Generate words" form on the Cards tab
            ├── DeleteCardButton.tsx     # Delete a card, with inline confirmation
            ├── WordsTab.tsx             # Table of all saved words, in pages
            ├── Pager.tsx                # Page bar of the Words tab and the import list
            ├── GrammarTab.tsx           # Grammar quizzes
            ├── ReadingTab.tsx           # Reading + meaning of the clicked word or phrase
            ├── WordCardPanel.tsx        # Meaning and card form under the clicked chunk
            └── ImportTab.tsx            # Vocabulary import and bulk saving
```

---

## 6. REST API routes (`/api/*`)

| Method and path | Description |
|---|---|
| `GET /api/health` | Status of the server and the SQLite database, and availability of `gemma4:4B` |
| `GET /api/cards` | List of flashcards (`?due=1` for only those due for review, with `LIMIT`) |
| `POST /api/cards` | Add a new flashcard (`front`, `back`, `example`, `source`) |
| `POST /api/cards/review` | SM-2 review grade (`cardId`, `quality` 0–5) + history entry |
| `POST /api/cards/delete` | Delete a card (`cardId`); its review history goes with it (`ON DELETE CASCADE`); `404` if unknown |
| `GET /api/words` | One alphabetical page of all cards and their total number |
| `POST /api/words/check` | Which of the given words are in the English dictionary; all of them when the file is missing |
| `POST /api/cards/lookup` | Which of the given fronts already have a card |
| `POST /api/cards/bulk` | Add many cards, skipping duplicate fronts |
| `POST /api/vocab/translate` | Polish translations by `gemma4:4B`, using an optional context sentence |
| `POST /api/vocab/generate` | `gemma4:4B` writes up to 10 new cards for a CEFR level and topic; the server skips known words and saves the rest |
| `POST /api/tutor/chat` | Conversation or sentence correction by `gemma4:4B` (`503` when the model is busy) |
| `POST /api/quiz/grammar` | Generate or check a short grammar quiz |
| `GET /api/reading` | List of saved reading texts (split into chunks) |
| `POST /api/reading` | Add/generate a short reading text |

---

## 7. Planned division of work for Phase 2 (`one file = one owner`)

Phase 2 starts with a new working branch (after Commit 0 is approved on `main`). The supervisor first creates the `.h` skeletons and `CMakeLists.txt` (Commit 1, together with disabled tests), and only then starts the workers in separate `git worktree` directories (Commit 2: code and enabling the tests).

| Who | Model | Files (exclusive ownership) | Task |
|---|---|---|---|
| **Supervisor** | Antigravity (Gemini Carbon/Helium) | `CMakeLists.txt`, `backend/include/engstud/*.h`, `backend/tests/tests.h`, `backend/tests/test_main.cpp`, `frontend/package.json` | Skeletons, shared contracts, integration, final tests (2 runs), merging |
| **Worker A (CLI)** | `claude -p --model claude-sonnet-5-6` | `backend/tests/test_static_path.cpp`, `backend/tests/test_gemma_client.cpp` (and later `tls_server.cpp` / `main.cpp`) | Static path & Gemma client tests; HTTPS server in implementation phase |
| **Reviewer (CLI)** | `claude -p` (default = **Claude Opus 5.6**, `claude-opus-5-6`) | *read-only* | Architecture and security/C++20 code review (fallback: `--model claude-opus-5-5`) |
| **Worker B (Subagent)** | Gemini `flash` | `backend/tests/test_json_util.cpp`, `backend/tests/test_study_service.cpp` | JSON (`json-c`) and pure SM-2 / prompt / quiz tests |
| **Worker C (Subagent)** | Gemini `flash` | `backend/tests/test_db.cpp` | SQLite3 WAL & transaction tests |

*(If local workers run in parallel, we run at most 2 local processes at a time and check `sysctl vm.swapusage` before each start.)*

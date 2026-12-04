# TaskMind AI — Backend

> Hệ thống **quản lý công việc và lập lịch thông minh bằng AI** — kết hợp thuật toán lập lịch Hybrid + Weekly Sprint Load Balancing, kiến trúc **System AI Agent 8 tầng** (Hybrid RAG + Fuzzy chống sai chính tả/nói lái + ReAct Tool-Calling + Admin Dynamic Knowledge Base), và giao thức **MCP 2 chiều** trên nền Node.js 22 + TypeScript 5.9 + Express 5.

---

## Bài toán & Giá trị cốt lõi

Người dùng thường gặp 3 vấn đề khi quản lý thời gian:
1. Có danh sách việc cần làm lớn nhưng không biết **chia nhỏ** và ước lượng thời gian thực tế.
2. Không biết **xếp việc cá nhân & việc nhiều nhóm vào giờ nào** để không đè lên lịch cố định, khung giờ **đi làm** và thói quen sinh hoạt hằng ngày.
3. Gặp tình trạng quá tải hoặc thay đổi đột xuất cần **điều phối lại lịch (reschedule)** ngay bằng ngôn ngữ tự nhiên trong khung chat.

**TaskMind AI Backend** giải quyết bài toán này bằng sự kết hợp giữa **thuật toán lập lịch xác định (deterministic algorithms)** và **AI Agent có kiểm soát** (Router 0-token, Multi-Provider Circuit Breaker ưu tiên Groq, Hybrid RAG + Damerau-Levenshtein fuzzy search, Dynamic Admin KB, Guardrails và bộ Eval tự động).

---

## Kiến trúc hệ thống & Luồng AI Agent 8 tầng

```mermaid
flowchart TD
    Client["Client Web FE (Vercel) / IDE MCP Client"] --> API["Express 5 API + JWT HttpOnly + Rate Limiter"]
    API --> Router["Hybrid Router (0-token + Typo/Slang Normalizer)"]
    Router -->|GREETING| QuickReply["Quick Reply (0-token)"]
    Router -->|APP_GUIDE| Guide["Guide & Docs Agent + Hybrid RAG (BM25 + Vector RRF + Fuzzy)"]
    Router -->|CALENDAR_TASK| CalTools["Calendar Agent (Tools + ScheduleActionCard Adjustment)"]
    Router -->|GENERAL_CHAT| SysAgent["System AI Agent (ReAct Tool-Calling + Auto-RAG)"]
    Router -->|BREAKDOWN| Breakdown["Shared Cache + Template KB (0-token) + Guardrails"]
    Guide --> Provider["AI Provider Fallback (Groq -> OpenAI -> Gemini + 5m Circuit Breaker)"]
    CalTools --> Provider
    SysAgent --> Provider
    Breakdown --> Provider
    Provider --> OutputGuard["Output Guardrails (API Key Redaction, Route Check, Daily Quota)"]
    OutputGuard --> Telemetry["Telemetry (ai_usage_logs) + MongoDB & Redis"]
    API --> McpHub["Outbound MCP Client Hub (GitHub / Notion / Google Calendar)"]
```

### Đối chiếu 8 tầng Production AI trong Backend

| Tầng | Triển khai thực tế | File chính |
|---|---|---|
| **1. Model & Resilience** | Đa provider ưu tiên **Groq (`openai/gpt-oss-20b`, `reasoning_effort: "low"`)** → `OpenAI` → `Gemini` (`gemini-2.5-flash`), **Circuit Breaker 5 phút** bỏ qua key `429`/`401` trong `0ms`, tự cứu `tool_use_failed` không để rớt HTTP 500, HTTP keep-alive client pool. | `src/modules/ai/ai.provider.ts` |
| **2. System Prompt & Ngôn ngữ** | Tự động nhận diện tiếng Việt không dấu/teencode (`detectUserLanguage`), phân nhánh prompt theo intent, chịu lỗi chính tả/nói lái/thiếu-thừa ý và ép chặt định dạng `json_schedule_action`. | `src/modules/ai/ai-intent.ts` |
| **3. Hybrid RAG & Dynamic KB** | **Hybrid Search (BM25 + Vector Embedding RRF + Damerau-Levenshtein ≤ 1)** trên 6 module KB Markdown + **Kho Tài Liệu động do Admin nạp** (`AiKbDoc`, `isGlobal: true`), chuẩn hóa teencode/nói lái tiếng Việt, batch embedding song song + fallback offline `local:char-ngram-256`. | `src/modules/ai/agents/kb-retriever.service.ts`, `embedding.service.ts`, `kb-doc.model.ts` |
| **4. System Agent, Tools & MCP** | **System AI Agent** (ReAct tool-calling đọc task/quá hạn, kiểm tra nhóm & khung giờ, tạo task, chạy Sprint tuần) + **MCP 2 chiều** (`@modelcontextprotocol/sdk`): Inbound Server (`6 tools + 1 resource`) qua `/mcp` HTTP & `stdio`, và Outbound Client Hub (`/mcp/connectors`). | `src/modules/ai/agents/system-agent.service.ts`, `src/modules/ai/ai-tools.ts`, `src/modules/ai/mcp/` |
| **5. Phân quyền & Bảo mật** | JWT + HttpOnly cookies (`authMiddleware`), phân quyền `adminMiddleware` cho Kho tài liệu RAG & quản lý Logo thương hiệu Cloudinary (`GET/POST/DELETE /admin/site-logo`), `aiLimiter` (20 req/phút/user), `trust proxy`, `userId` luôn bind từ server, Outbound MCP whitelist chống SSRF. | `src/middleware/auth.middleware.ts`, `admin.middleware.ts`, `rate-limit.middleware.ts` |
| **6. Rào chắn (Guardrails)** | Input guardrails (chặn prompt injection Anh/Việt, giới hạn độ dài), Output guardrails (che key rò rỉ, lọc route nội bộ hợp lệ), giới hạn token ngày trên Redis, Jaccard grounding check cho Breakdown. | `src/modules/ai/agents/ai-guardrails.service.ts`, `ai-breakdown.service.ts` |
| **7. Cache + Router** | Hybrid Router 0-token + Shared Breakdown Cache 24h + 8 Breakdown Templates 0-token + Redis Guide Cache (`guide:v4`) + MemoryStore fast-path cho `globalLimiter` trên cloud single-instance. | `src/modules/ai/agents/agent-router.ts`, `ai.cache.service.ts`, `breakdown-templates.ts` |
| **8. Giám sát + Eval** | Log chi tiết token, chi phí ước tính, latency, cacheHit, guardrail flags vào `ai_usage_logs` (`GET /ai/usage-summary`) + bộ benchmark tự động `npm run ai:eval` & `npm run mcp:test`. | `src/modules/ai/ai-usage.service.ts`, `src/modules/ai/eval/` |

---

## Thuật toán lập lịch lõi

> Chi tiết toán học & ví dụ minh họa: **[ALGORITHMS.md](./ALGORITHMS.md)**

| # | Thuật toán | Vai trò trong bài toán xếp lịch | File chính |
|---|---|---|---|
| 1 | **Binary Search Conflict Detection** | Kiểm tra trùng lịch `O(log n)` trên tập slot đã sắp xếp | `src/modules/scheduler/` |
| 2 | **Bayesian Productivity Scoring** | Chấm điểm năng suất theo khung giờ từ lịch sử hoàn thành | `src/modules/scheduler/` |
| 3 | **Multi-Factor Weighted Scoring** | Chấm điểm slot trống theo 5 tiêu chí (năng suất, urgency, độ khớp thời lượng...) | `src/modules/scheduler/` |
| 4 | **Interval Merging + Adaptive Buffer** | Gộp khoảng bận (gồm Daily Routines co giãn), chèn khoảng nghỉ hợp lý | `src/modules/scheduler/` |
| 5 | **Weekly Sprint Load Balancing** | Gắn **nhiều Nhóm (`linkedTeamIds`)** vào khung giờ **đi làm** (Routine) và phân bổ đều việc nhóm còn hạn từ T2→T6 (EDF + Priority, tự chừa nghỉ 15 phút, bỏ qua giờ đã trôi qua), đồng bộ với AI Tối ưu Lịch & Smart Reschedule | `src/modules/routine/routine.service.ts`, `src/modules/scheduler/hybrid-schedule.*` |

---

## Tích hợp MCP 2 chiều (Model Context Protocol)

> Hướng dẫn cấu hình & test chi tiết: **[MCP_GUIDE.md](./MCP_GUIDE.md)** · File mẫu IDE: **[.mcp.example.json](./.mcp.example.json)**

- **Chiều VÀO (`TaskMind MCP Server`)**:
  - Mount tại `POST /mcp` (Stateless Streamable HTTP, bảo vệ bởi JWT) và `npm run mcp:stdio` (dành cho Cursor, Claude Desktop, VS Code, Antigravity).
  - Cung cấp 6 tool (`list_tasks`, `create_task`, `breakdown_task`, `get_free_busy`, `propose_schedule`, `search_kb`) và resource `taskmind://kb/overview`.
- **Chiều RA (`Outbound MCP Client Hub`)**:
  - Endpoint `GET /mcp/connectors`, `POST /mcp/connectors/:id/tools`, `POST /mcp/connectors/:id/call` kết nối tới `github`, `notion`, `google_calendar` với token riêng theo từng user (`x-mcp-token` hoặc Google OAuth), timeout 15s và output guardrail.

---

## Tối ưu hiệu năng Production (Render + MongoDB Atlas + Redis)

- **Lazy Swagger Docs (`/docs`)**: chỉ parse `openapi.yml` khi có người truy cập `/docs`, giúp Render cold start mở cổng nhanh hơn.
- **MongoDB Connection Pool**: cấu hình `maxPoolSize: 10`, `minPoolSize: 2`, `serverSelectionTimeoutMS: 5000`, `family: 4` (tránh timeout IPv6 DNS trên Render/Atlas) kèm 6 compound index bám sát query thực tế.
- **Redis Fast-Fail**: tách client HTTP (`connectTimeout: 3s`, `commandTimeout: 2s`, `maxRetriesPerRequest: 1`) riêng với cấu hình BullMQ (`maxRetriesPerRequest: null`), gắn `passOnStoreError: true` cho rate-limiter để API không bao giờ bị treo khi Redis trục trặc.
- **Healthcheck nhẹ `<1ms`**: route `GET /healthz` chạy trước rate-limiter, sẵn sàng cho UptimeRobot/Render health probe.

---

## Cấu trúc dự án

```text
src/
├── config/                 # Database (MongoDB pool), Passport (Google OAuth), Redis & cache versioning
├── middleware/             # JWT auth, Admin guard, validation, rate limiters
├── modules/
│   ├── ai/
│   │   ├── agents/         # Hybrid router, System Agent, Guide agent, Guardrails, Hybrid RAG, Dynamic KB
│   │   ├── mcp/            # TaskMind MCP Server (/mcp, stdio) & Outbound MCP Client Hub
│   │   ├── kb/             # Markdown Knowledge Base (tasks, calendar, teams, notifications, chat-and-profile, system)
│   │   ├── eval/           # Automated AI Eval (run-eval.ts) & MCP Test (test-mcp.ts)
│   │   ├── ai-breakdown.service.ts
│   │   ├── ai-chat.service.ts
│   │   ├── ai-calendar-action.service.ts
│   │   ├── ai-usage.service.ts
│   │   └── ai.provider.ts
│   ├── scheduler/          # Modular Hybrid Scheduling (types, estimator, slots, service), slot finder, productivity
│   ├── task/               # CRUD tasks, AI breakdown persistence, extension requests, calendar events
│   ├── free-time/          # User availability slots
│   ├── routine/            # Daily routines, linkedTeamIds & Weekly Sprint Load Balancing
│   ├── ai-schedule/        # AI schedule plans
│   ├── notification/       # Deadline/session reminder cron, Snooze, Quiet Hours, Digest Email + BullMQ
│   ├── auth/ & user/       # Register (OTP), Login, Google OAuth 2.0, JWT refresh, user habits
│   ├── team/ & guest/      # Collaboration (Teams, task assignments, @mention comments, Guests)
│   └── admin/              # Dashboard stats, User management, Guide Video & Cloudinary Brand Logo
├── services/               # Redis, Mail (Brevo/SMTP), Cloudinary (image/video + cleanup), Cron cleanup
├── app.ts                  # Express 5 app setup, Trust Proxy, Helmet, CORS, Compression, routes
└── server.ts               # Bootstrap HTTP + Lazy Swagger + Reminder/Cleanup Crons
```

---

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Node.js 22 + TypeScript 5.9 |
| Framework | Express 5 + Compression + Helmet |
| Database | MongoDB (Mongoose 9 + Compound Indexes) |
| Cache / Queue | Redis (`ioredis`) + BullMQ 5 |
| Media Storage | Cloudinary (Avatar, Brand Logo, Guide Video) |
| AI Providers | Groq (`openai/gpt-oss-20b`) · OpenAI (`gpt-4o-mini`) · Google Gemini (`gemini-2.5-flash`, `gemini-embedding-001`) |
| Protocol | Model Context Protocol (`@modelcontextprotocol/sdk`) + Zod |
| Auth & Security | JWT (Access + Refresh), HttpOnly Cookies, Google OAuth 2.0, Express Rate Limit |
| Docs & Testing | Swagger/OpenAPI (`/docs`), Jest, Supertest, fast-check, AI Eval Suite |

---

## Cài đặt & Chạy local

```bash
# 1. Cài đặt thư viện
npm install

# 2. Tạo file biến môi trường
cp .env.example .env
# -> Điền MONGO_URL, REDIS_HOST/PORT, CLOUDINARY_*, JWT secrets và AI keys (GROQ_API_KEY, GEMINI_API_KEY...)

# 3. Khởi động Redis (Docker hoặc Redis service local)
docker compose -f docker-compose.local.yml up -d

# 4. Chạy dev server (mặc định http://localhost:3002)
npm run dev

# 5. Build production
npm run build
npm start
```

- **Swagger API Docs**: `http://localhost:3002/docs`
- **Health Check**: `http://localhost:3002/healthz`

---

## Kiểm thử & Đánh giá (Verification & Eval)

```bash
# Kiểm tra kiểu TypeScript nghiêm ngặt
npm run ts.check

# Chạy toàn bộ Jest unit & integration tests
npm test

# Chạy bộ Eval AI 4 tầng (Router, Hybrid RAG, Guardrails, Breakdown Optimization)
npm run ai:eval

# Chạy kiểm thử giao thức MCP 2 chiều
npm run mcp:test
```

Kết quả đo kiểm xác minh gần nhất:
- `npm run ts.check` & `npm run build`: **PASS (0 lỗi)**
- `npx jest --forceExit`: **16/16 suites — 277/277 tests PASS (100%)**
- `npm run ai:eval`: **44/44 cases PASS (100%)** (`Router 16/16`, `Hybrid RAG 12/12`, `Guardrails 8/8`, `Breakdown Optimization 8/8`)

---

## Repository liên quan

- **Frontend (React 19 + Vite 7 + Ant Design 6)**: [anhkkk5/Fe_Task_AI](https://github.com/anhkkk5/Fe_Task_AI)

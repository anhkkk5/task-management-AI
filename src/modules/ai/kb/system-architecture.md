# Kiến trúc hệ thống và Cơ chế hoạt động của TaskMind AI (/guide)

Route: `/guide`

## Tổng quan TaskMind AI và điểm khác biệt cốt lõi
- **TaskMind AI** là nền tảng quản lý công việc và lập lịch chủ động (Active Auto-Scheduling) kết hợp giữa **thuật toán lập lịch xác định** và **AI Agent hỗ trợ thông minh**.
- Khác với lịch thụ động (như Google Calendar chỉ hiển thị khung giờ do bạn tự điền tay), TaskMind tự động:
  1. Ước lượng thời lượng công việc bằng **Hybrid Estimator** (kết hợp từ khóa ngành nghề, lịch sử hoàn thành và AI).
  2. Tách việc lớn thành các bước nhỏ bằng **AI Breakdown**.
  3. Xếp lịch tự động theo thuật toán **EDF (Earliest Deadline First)** + **Interval Conflict Detection `O(n log n)`** + **Điểm năng suất theo giờ (Productivity Score)**.
  4. Kết nối mượt mà giữa **việc cá nhân** (xếp ngoài giờ làm) và **việc nhóm** (gắn nhiều nhóm vào khung giờ **đi làm** rồi chia đều theo tuần kiểu **Sprint tuần**).

## Kiến trúc AI Agent và Hybrid RAG trong TaskMind
- **Agent Router & ReAct Tool-Calling**: Nhận diện ý định, tự động chọn giữa trả lời nhanh 0-token, tra cứu tài liệu hệ thống, hoặc gọi các công cụ thực thi (`search_system_docs`, `list_my_tasks`, `list_my_teams_and_routines`, `get_free_busy_report`, `create_task`, `schedule_team_sprint`).
- **Hybrid RAG (BM25 + Vector Embeddings + Reciprocal Rank Fusion)**: Kết hợp tìm kiếm từ khóa chính xác (BM25 có mở rộng từ đồng nghĩa tiếng Việt) và tìm kiếm ngữ nghĩa Vector để truy xuất đúng đoạn tài liệu hệ thống mới nhất.
- **Đa nhà cung cấp AI & Tiết kiệm chi phí**: Hỗ trợ tự động chuyển dự phòng **OpenAI → Groq → Gemini**, bộ nhớ đệm Redis cho Breakdown & Guide, và **Guardrails** chống Prompt Injection, bảo vệ bí mật và giới hạn hạn mức token mỗi ngày.
- **Tích hợp MCP (Model Context Protocol) 2 chiều**:
  - **Inbound MCP Server** (`/mcp` & `stdio`): Cho phép trợ lý ngoài như Claude Desktop, Cursor đọc/tạo công việc và xem lịch của TaskMind.
  - **Outbound MCP Connectors** (`/mcp/connectors`): Hỗ trợ kết nối tới GitHub, Notion, Google Calendar.

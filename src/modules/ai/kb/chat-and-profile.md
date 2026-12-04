# Chat AI, Hồ sơ cá nhân và Tài khoản (/chat, /profile, /guide)

Route: `/chat`, `/profile`, `/guide`

## TaskMind AI Agent, Kho Tài Liệu Hệ Thống và Widget Chatbot
- Vào trang [Chat AI](/chat) từ menu bên trái để làm việc với **TaskMind AI Agent** — trợ lý thông minh kết hợp **Hybrid RAG (BM25 + Vector RRF)** và **ReAct Tool-Calling**.
- Agent tự động tra cứu **Kho Tài Liệu Hệ Thống** trước khi trả lời câu hỏi về sản phẩm, đồng thời gắn nút chuyển nhanh tới trang tính năng tương ứng.
- Agent có thể trực tiếp thực thi công cụ trên dữ liệu thật của bạn: đọc danh sách công việc đang có/quá hạn, kiểm tra lịch bận/rảnh 7 ngày, tạo công việc mới, đề xuất lịch, và chạy **Xếp đều Sprint tuần** cho các nhóm đã gắn với khung giờ **đi làm**.
- **Quản trị viên (Admin)** có quyền xem và bổ sung tài liệu mới vào **Kho Tài Liệu Hệ Thống (RAG)** ngay tại trang [Quản trị](/admin) hoặc trên [Chat AI](/chat) để toàn bộ người dùng được Agent trả lời theo tài liệu mới nhất.
- Trên các trang khác, nhấn nút tròn màu xanh ở góc dưới bên phải để mở **Widget Chatbot nổi** (hỗ trợ bôi đen đoạn trả lời để bấm **Hỏi về đoạn này**).

## Thêm lịch và tạo công việc trực tiếp trong khung Chat AI
- Ngay trong khung [Chat AI](/chat), bạn có thể thêm sự kiện hoặc tạo công việc mới bằng ngôn ngữ tự nhiên mà không cần rời khỏi trang chat:
  1. **Tạo công việc/sự kiện cụ thể kèm ngày giờ**: Nhắn trực tiếp ví dụ *"Tạo công việc mua sắm 20h-22h tối nay"* hoặc *"Thêm lịch họp nhóm 14h ngày mai"*. AI sẽ tự động gọi công cụ tạo việc và đưa thẳng lên [Lịch](/calendar). Nếu thiếu thông tin quan trọng (chưa có ngày hoặc khung giờ), AI sẽ hỏi ngắn 1 câu để chốt.
  2. **Lên lịch nhiều buổi tự động theo lịch rảnh**: Nhắn ví dụ *"Sắp xếp lịch học tiếng Anh 3 buổi/tuần khung 20h-22h"* hoặc bấm các nút gợi ý **Bắt đầu từng bước**, **Mẫu nhập nhanh**, **Kiểm tra lịch rảnh trước** trên khung chat. AI sẽ kiểm tra khung giờ trống thật của bạn, đề xuất các buổi phù hợp; bạn chỉ cần nhắn **"ok"**, **"chốt"** hoặc **"tạo đi"** để hệ thống tự lưu toàn bộ lên [Lịch](/calendar).
  3. **Xếp đều việc nhóm bằng câu lệnh chat**: Nhắn *"Xếp đều công việc nhóm tuần này vào giờ đi làm"* — Agent tự chạy thuật toán **Weekly Sprint Load Balancing** cho khung giờ **đi làm** đã gắn nhóm.

## Chỉnh sửa, dời giờ và hủy lịch trực tiếp trong khung Chat AI
- Bạn hoàn toàn có thể chỉnh sửa, dời giờ, thay thế hoạt động hoặc hủy lịch 1 ngày ngay trong khung [Chat AI](/chat):
  1. **Thay thế hoặc đổi giờ một hoạt động trong ngày**: Nhắn tự nhiên ví dụ *"Thứ 5 từ 17h-18h tôi muốn đi khám thay vì tập gym"* hoặc *"Đổi lịch đi dạo tối nay sang gặp bạn"*.
  2. **Báo nghỉ làm, ngủ nướng hoặc hủy thói quen đột xuất**: Nhắn ví dụ *"Thứ 6 công ty cho nghỉ làm"* hoặc *"Sáng mai cho mình dậy muộn hơn 1 tiếng"*.
  3. **Xác nhận nhanh qua Thẻ điều chỉnh lịch**: AI đọc sẵn **Lịch hàng ngày (Routines)** và các sự kiện 7 ngày tới, tự giữ nguyên các cuộc họp cố định, sau đó hiển thị **Thẻ đề xuất điều chỉnh lịch** ngay dưới câu trả lời để bạn tick chọn từng thay đổi (hủy thói quen ngày đó, thay thế sự kiện, tạo lịch mới) rồi bấm **Áp dụng** — mọi thay đổi được cập nhật ngay lên [Lịch](/calendar).
  4. **Hỗ trợ nhập tự nhiên**: Bạn có thể nhắn không dấu, viết tắt, sai chính tả nhẹ hoặc nói thiếu ý — AI vẫn hiểu ý định và sẽ hỏi lại ngắn gọn 1–2 thông tin nếu thật sự cần làm rõ trước khi lưu.

## Thiết lập Thói quen làm việc (User Habits) và Hồ sơ cá nhân
- Bấm vào Avatar của bạn ở góc dưới bên trái menu để vào trang [Hồ sơ cá nhân](/profile).
- Tại đây bạn có thể cập nhật **Tên hiển thị**, **Ảnh đại diện**, **Đổi mật khẩu** và cấu hình **Thói quen làm việc (User Habits)**: khung giờ hiệu quả nhất (Sáng / Chiều / Tối / Linh hoạt), thời gian tập trung tối đa và thời gian nghỉ giữa phiên.
- Sau khi bấm **Lưu thói quen**, AI Tối Ưu Lịch sẽ ưu tiên xếp công việc khó vào đúng khung giờ năng suất nhất của bạn.

## Trang Hướng dẫn và Quên mật khẩu
- Vào trang [Hướng dẫn](/guide) để xem quy trình 6 bước sử dụng TaskMind AI, xem video hướng dẫn hoặc khởi động lại tour tương tác.
- Nếu quên mật khẩu khi đăng nhập, ở màn hình Đăng nhập bấm **Quên mật khẩu?**, nhập email để nhận mã OTP 6 chữ số và đặt lại mật khẩu mới.

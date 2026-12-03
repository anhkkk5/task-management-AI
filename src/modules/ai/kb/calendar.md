# Lịch biểu và Lập lịch thông minh (/calendar)

Route: `/calendar`

## Xem lịch và thao tác kéo thả sự kiện
- Truy cập trang [Lịch](/calendar) để xem lịch làm việc theo **Tuần**, **Tháng** hoặc **Ngày** ở bộ chọn góc trên bên phải.
- Nhấn nút **Hôm nay** hoặc mũi tên `<` `>` để di chuyển nhanh giữa các tuần.
- Nhấn nút **+ Tạo** ở thanh bên trái (hoặc click trực tiếp vào ô giờ trống trên lưới lịch) để tạo sự kiện mới.
- Với các phiên chưa tới giờ thực hiện, bạn có thể **kéo thả** trực tiếp khối lịch sang khung giờ hoặc ngày khác, hoặc click vào khối lịch để xem chi tiết.

## Cài đặt Lịch rảnh (Availability)
- Trên trang [Lịch](/calendar), nhấn nút **Lịch rảnh** ở thanh bên trái để mở cửa sổ cài đặt khung giờ làm việc trong tuần.
- Thiết lập các khoảng thời gian bạn rảnh mỗi ngày trong tuần (ví dụ: sáng `08:00 - 11:30`, tối `19:30 - 22:00`) để thuật toán AI chỉ xếp công việc vào đúng giờ bạn rảnh.

## Lịch hàng ngày (Daily Routines) và Quy tắc chèn việc
- Nhấn nút **Lịch hàng ngày (Routines)** ở thanh bên trái của trang [Lịch](/calendar) để thêm các hoạt động lặp lại (đi làm, ngủ, ăn sáng, tập thể dục...).
- Chọn các ngày lặp lại trong tuần (T2–CN), giờ bắt đầu/kết thúc và màu hiển thị.
- Thuộc tính **Cho phép chèn công việc**:
  - **Không cho phép chèn**: khung giờ cố định (họp, đi làm, ngủ), AI sẽ không bao giờ xếp việc cá nhân đè lên.
  - **Cho phép chèn**: khung giờ linh hoạt (tự học, đọc sách), AI có thể tự co giãn hoặc chèn công việc ưu tiên vào.

## Gắn nhiều Nhóm vào khung giờ đi làm và Xếp đều Sprint tuần
- Khi click trực tiếp vào một khung giờ hàng ngày trên [Lịch](/calendar) (ví dụ: **đi làm** `08:30 - 17:00`), bạn có thể chọn **một hoặc nhiều Nhóm** trong mục **Nhóm được phép xếp việc trong khung giờ này** rồi bấm **Lưu khung giờ**.
- Ngay khi chọn nhóm, danh sách **Công việc của tôi** thuộc các nhóm đó tự động hiển thị (hệ thống tự động ẩn các công việc đã quá hạn).
- Nhấn nút **Xếp đều tuần này** (Weekly Sprint Load Balancing) để phân bổ đều các công việc nhóm vào bên trong khung giờ **đi làm** từ T2 → T6, ưu tiên Deadline gần nhất (EDF) và độ ưu tiên cao, tự chừa nghỉ 15 phút và không xếp vào giờ đã trôi qua.
- Nút **AI Tối ưu Lịch** tổng và tính năng **Smart Reschedule** cũng tự động nhận biết danh sách nhóm đã gắn: việc thuộc nhóm gắn với khung **đi làm** sẽ ưu tiên xếp vào trong giờ làm, còn việc cá nhân luôn được xếp ngoài giờ làm.

## AI Tối Ưu Lịch và Xóa lịch AI
- Nhấn nút **AI Tối ưu Lịch** ở góc trên bên phải trang [Lịch](/calendar) hoặc [Công việc](/tasks).
- Chọn các công việc cần xếp lịch và khoảng ngày mong muốn → xem trước lịch đề xuất → nhấn **Áp dụng lịch trình** để đưa toàn bộ lên Calendar.
- Nếu muốn làm lại lịch, nhấn nút **Xóa lịch AI** (màu đỏ) trên thanh công cụ ở trang [Lịch](/calendar).

# Kế hoạch TẾT PARTY

Trạng thái: `[x]` hoàn thành và kiểm tra, `[~]` có nền tảng nhưng còn giới hạn, `[ ]` chưa làm.

1. **Khung ứng dụng và sảnh**
   - [x] Server Node.js không cần package ngoài; sảnh responsive với sáu trò và trạng thái rõ ràng
   - [x] Nhận diện đồ họa riêng bằng CSS, điều hướng cơ bản, cảnh báo điểm ảo, cài đặt có thông báo
   - [ ] Ảnh/texture chất lượng cao, asset game có quyền sử dụng, âm thanh và 3D model
2. **Kiên – Phi**
   - [x] Phiên chung, vòng mở 30 giây / nghỉ 30 giây, kết quả xúc xắc từ server, tổng điểm hai cửa, lịch sử và hoạt ảnh
   - [x] Đặt điểm ảo ở server, giới hạn số nguyên, hoàn/thắng/thua, chào mừng 200.000Đ
   - [x] BOT được gắn nhãn, với ngân quỹ tối thiểu 800 triệu Đ
   - [~] SSE và tiến trình đơn; chưa có database dùng chung, authentication hoặc scale ngang
3. **Tài khoản và dữ liệu**
   - [~] Cookie khách `HttpOnly`/`SameSite=Strict`; điểm và lịch sử lưu JSON cục bộ
   - [ ] Đăng nhập/đăng ký, hash mật khẩu, session revoke, PostgreSQL, giao dịch nguyên tử, idempotency key, lịch sử tài khoản
4. **Phòng multiplayer**
   - [ ] Tạo/tham gia phòng, mã/link mời, quyền Host, khóa ghế, chat, reconnect, khán giả
   - [ ] Bạn bè và lời mời
5. **Năm game phòng**
   - [ ] Tiến lên miền Nam (4 người)
   - [ ] Xì dách (2–15 người)
   - [ ] Bầu cua (2–10 người)
   - [ ] Lô tô (2–20 người)
   - [ ] Ma sói (5–16 người)
6. **Quản trị và vận hành**
   - [ ] Admin phân quyền server-side, nhật ký, quản lý người chơi/phòng
   - [ ] Database và pub/sub dùng chung trước khi chạy đa instance
   - [ ] Tải thực tế, đo FPS trên thiết bị thật, reconnect và bảo mật production

## Luật/hiển thị hiện hành

- Đồng là điểm ảo, không nạp/rút, mua bán, chuyển nhượng hoặc quy đổi tiền thật.
- Kết quả Kiên–Phi do server sinh; client chỉ trình chiếu.
- Kết quả tổng 11–17 là Kiên/Tài; 4–10 là Phi/Xỉu. Bộ ba hoàn lại điểm đã chọn.
- Không dùng hoa rơi liên tục, không hiển thị “Chúc Mừng Năm Mới” ở giao diện chính, không dùng emoji trong tên game.

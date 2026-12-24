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
   - [~] SSE và tiến trình đơn; cần Redis pub/sub để scale ngang
3. **Tài khoản và dữ liệu**
   - [x] Đăng ký/đăng nhập, mật khẩu scrypt, cookie `HttpOnly`/`SameSite=Strict`, rate limit auth cơ bản
   - [x] SQLite, session token lưu dạng hash, lịch sử điểm và transaction ví chống âm
   - [x] Lượt điểm đang mở được lưu cùng debit; hoàn điểm tự động nếu server khởi động lại giữa vòng
   - [x] Request điểm có idempotency key, kiểm tra Origin và rate limit
   - [x] Chuyển dữ liệu người chơi/lịch sử từ `data/state.json` nếu có
   - [ ] PostgreSQL production, thu hồi mọi phiên thiết bị, đặt lại mật khẩu, idempotency key dùng được đa instance
4. **Phòng multiplayer**
   - [x] Tạo/tham gia phòng công khai hoặc bằng mã, quyền Host, ghế giới hạn, sẵn sàng, SSE và lưu trạng thái SQLite trên một tiến trình
   - [x] Khán giả tham gia giữa trận, reconnect SSE và chat phòng
   - [~] Link mời bằng mã, reconnect ứng dụng sau đóng tab và quản lý danh sách bạn bè
   - [ ] Bạn bè và lời mời
5. **Năm game phòng**
   - [~] Tiến lên miền Nam (4 người): chia bài, lượt, bộ bài cơ bản; cần hoàn thiện/đối soát các biến thể luật
   - [~] Xì dách (2–15 người): rút/dừng, nhà cái và tính điểm cơ bản; chưa có cược hoặc các luật phụ
   - [~] Bầu cua (2–10 người): chọn linh vật và Host mở kết quả server-side; chưa có vòng tự động/timer
   - [~] Lô tô (2–20 người): vé riêng, gọi số và báo hàng; chưa có bot gọi tự động
   - [~] Ma sói (5–16 người): vai trò bí mật, hành động đêm và biểu quyết; chuyển pha còn do Host điều khiển
6. **Quản trị và vận hành**
   - [ ] Admin phân quyền server-side, nhật ký, quản lý người chơi/phòng
   - [ ] Database và pub/sub dùng chung trước khi chạy đa instance
   - [ ] Tải thực tế, đo FPS trên thiết bị thật, reconnect và bảo mật production

## Luật/hiển thị hiện hành

- Đồng là điểm ảo, không nạp/rút, mua bán, chuyển nhượng hoặc quy đổi tiền thật.
- Kết quả Kiên–Phi do server sinh; client chỉ trình chiếu.
- Kết quả tổng 11–17 là Kiên/Tài; 4–10 là Phi/Xỉu. Bộ ba hoàn lại điểm đã chọn.
- Không dùng hoa rơi liên tục, không hiển thị “Chúc Mừng Năm Mới” ở giao diện chính, không dùng emoji trong tên game.
- Các trò trong phòng hiện dùng điểm để hiển thị trạng thái nhưng chưa đặt cược/settle ví.

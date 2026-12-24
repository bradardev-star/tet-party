# TẾT PARTY

Sảnh trò chơi Tết Việt, ưu tiên trình duyệt desktop và mobile. Phiên **Kiên – Phi** có thể chơi trực tuyến theo vòng; năm trò còn lại có nền tảng phòng multiplayer và luật cơ bản, nhưng chưa phải game production hoàn thiện.

## Chạy tại máy

Yêu cầu Node.js 22.22 trở lên. Không cần cài package bên ngoài.

```bash
npm run dev
# mở http://localhost:3000
```

`npm start` chạy server không có chế độ watch. `npm test` chạy test luật điểm/xúc xắc; `npm run typecheck` kiểm tra cú pháp JavaScript.

## Có thể chơi ngay

- Sảnh Tết responsive, sáu trò có nhận diện hình ảnh riêng và trạng thái mở/sắp ra mắt.
- Kiên – Phi là phiên chung cho mọi khách đang kết nối, dùng Server-Sent Events để cập nhật tổng điểm, trạng thái vòng và người tham gia.
- Máy chủ mở cửa chọn điểm 30 giây, khóa vòng và nghỉ 30 giây trước khi mở vòng kế tiếp. Ba viên xúc xắc được sinh từ `crypto.randomInt` ở máy chủ.
- Điểm tham gia bị trừ ở máy chủ; thắng nhận lại điểm gốc cộng điểm ngang, thua mất điểm đã chọn, bộ ba hoàn điểm. Mỗi lượt từ 1.000Đ đến 100.000.000Đ, có idempotency key để chặn request lặp.
- Có 9 NPC được đánh dấu BOT. Điểm NPC không thể chuyển cho người chơi; ngân quỹ mỗi BOT được giữ ở mức tối thiểu 800 triệu Đ.
- Khách mới nhận 200.000Đ. Tạo tài khoản hoặc đăng nhập bằng username/mật khẩu, mật khẩu hash qua `scrypt`; cookie phiên `HttpOnly`/`SameSite=Strict`, token được xoay khi đăng nhập.
- SQLite lưu tài khoản, phiên đã hash, số dư, lịch sử giao dịch và kết quả vòng; cập nhật số dư trong transaction chống âm và chuyển dữ liệu khách cũ từ `data/state.json`.
- Cược đang mở được ghi trong SQLite cùng lúc trừ điểm; nếu server dừng giữa vòng, điểm chưa xử lý được tự động hoàn lại khi khởi động lại.
- Màn hình chơi toàn khung, bàn xúc xắc CSS 3D, hiệu ứng mở chén, lịch sử, tổng điểm hai cửa, tùy chọn giảm chuyển động và bố cục mobile.
- Tạo phòng công khai/riêng tư, vào bằng mã, danh sách phòng, ghế có giới hạn, sẵn sàng, quyền Host và cập nhật phòng qua SSE; trạng thái phòng/ván được lưu trong SQLite.
- Có engine và giao diện cơ bản cho Tiến lên, Xì dách, Bầu cua, Lô tô và Ma sói; dữ liệu bài, vé, dự đoán và vai trò được lọc theo người xem ở máy chủ.
- Host có thể thêm/xóa BOT trong phòng; BOT chủ động hành động theo timer server cho các ván phòng.
- Người chơi có thể tham gia ván đang diễn ra với tư cách khán giả, xem trạng thái và chat trong phòng; SSE vẫn giữ snapshot riêng theo người xem.

**Đồng là điểm ảo trong trò chơi, không nạp/rút, mua bán, chuyển nhượng hay quy đổi tiền thật.** Không có thanh toán hoặc phần thưởng tiền thật.

## Giới hạn vận hành hiện tại

Đây là bản nền single-process để phát triển, không phải cấu hình production có khả năng chịu tải đã được đo. SQLite là file local; phiên online và vòng Kiên–Phi nằm trong bộ nhớ tiến trình, nên chưa dùng đa instance được. Cược chưa xử lý được hoàn lại khi restart. Các trò phòng chưa có cược/settlement, bot, chat, reconnect, spectator, join giữa trận, bạn bè hay timer tự động cho Ma sói. Chưa có PostgreSQL/Redis dùng chung hoặc quản trị. Triển khai nhiều máy chủ cần chuyển sang database và pub/sub dùng chung, kèm đo tải/bảo mật.

## Tiến độ

Xem [PLAN.md](PLAN.md) để biết phần nào đã chạy và giới hạn còn lại. Không có GLTF/model game tải ngoài; bàn và xúc xắc hiện dựng bằng CSS. Engine game phòng mới là luật cơ bản, chưa xác nhận đầy đủ các biến thể luật thực tế.

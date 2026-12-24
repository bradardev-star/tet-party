# TẾT PARTY

Sảnh trò chơi Tết Việt, ưu tiên trình duyệt desktop và mobile. Hiện repository có một vertical slice chạy được cho phiên **Kiên – Phi**; các trò còn lại đang được liệt kê rõ là chưa mở, không dùng gameplay giả để tạo cảm giác đã hoàn thiện.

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
- Điểm cược bị trừ ở máy chủ; thắng nhận lại điểm gốc cộng điểm ngang cược, thua mất điểm đã chọn, bộ ba hoàn điểm. Mỗi lượt cho phép từ 1.000Đ đến 100.000.000Đ.
- Có 9 NPC được đánh dấu BOT. Điểm NPC không thể chuyển cho người chơi; ngân quỹ mỗi BOT được giữ ở mức tối thiểu 800 triệu Đ.
- Khách mới nhận 200.000Đ. Cookie phiên `HttpOnly`/`SameSite=Strict`; sổ điểm khách và lịch sử kết quả được ghi vào `data/state.json`.
- Màn hình chơi toàn khung, bàn xúc xắc CSS 3D, hiệu ứng mở chén, lịch sử, tổng điểm hai cửa, tùy chọn giảm chuyển động và bố cục mobile.

**Đồng là điểm ảo trong trò chơi, không nạp/rút, mua bán, chuyển nhượng hay quy đổi tiền thật.** Không có thanh toán hoặc phần thưởng tiền thật.

## Giới hạn vận hành hiện tại

Đây là bản nền single-process để phát triển, không phải cấu hình production có khả năng chịu tải đã được đo. Phiên online và vòng chơi nằm trong bộ nhớ của một tiến trình; sổ điểm lưu cục bộ dạng JSON. Không có đăng nhập tài khoản, database dùng chung, Redis, phân cụm nhiều instance, quản trị, phòng host, chat, bạn bè, chống bot ngoài rate limit cơ bản hay khả năng reconnect nhiều thiết bị. Dùng nhiều instance hoặc khởi động lại giữa vòng sẽ không khôi phục trạng thái vòng đang chơi. Cần thay lớp lưu trữ bằng database giao dịch và dùng pub/sub dùng chung trước khi triển khai cho nhiều máy chủ.

## Tiến độ

Xem [PLAN.md](PLAN.md) để biết phần nào đã chạy, phần nào chưa có. Không có GLTF/model game tải ngoài; bàn và xúc xắc hiện dựng bằng CSS. Các game phòng, luật game khác, tài khoản thật và Admin chưa được triển khai.

# Hướng dẫn cập nhật nhanh `/var/www/cloudscholar/server.js` trên VPS

File `server.js` hiện nằm trên VPS và chưa có trong repo GitHub. Khi muốn bật đầy đủ **Hybrid BYOK** trên bản chạy thật:

1. Thêm đoạn đọc header `x-gemini-key` ngay trong route `POST /api/papers/:id/analysis`:

```js
const rawUserKey = req.headers['x-gemini-key'];
const userGeminiKey = typeof rawUserKey === 'string' ? rawUserKey.trim() : '';
const hasByok = userGeminiKey.length > 0;

// Chỉ kiểm tra quota 5 lượt/IP/ngày khi dùng key hệ thống
if (!hasByok) {
  // giữ nguyên logic rate limit & FinOps hiện tại
}

const activeGeminiKey = hasByok ? userGeminiKey : process.env.GEMINI_API_KEY;
// Truyền activeGeminiKey khi gọi Gemini API.
// Tuyệt đối không console.log(userGeminiKey) và không lưu vào SQLite.
```

2. Dùng `process.env.IP_HASH_SALT` khi băm IP bằng SHA-256 thay cho chuỗi salt hardcode.
3. Ưu tiên đọc `req.headers['cf-connecting-ip']` để rate limit tính đúng IP thật của từng người dùng thay vì IP của `cloudflared`.
4. Ở khối `catch` tổng của API, chỉ `console.error(err)` ở server và trả thông báo chung cho client (không trả `err.message`).
5. Khởi động lại PM2: `pm2 restart all`.

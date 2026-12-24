# CloudScholar — Hệ thống Tra cứu Học thuật trên VPS

Website tra cứu bài báo khoa học kết hợp dữ liệu mở **OpenAlex**, tóm tắt/phân loại câu Abstract bằng AI, xuất trích dẫn **BibTeX / IEEE**, lưu bookmark và vẽ đồ thị trích dẫn (Citation Graph).

- **Website:** https://cloudscholar.id.vn
- **Tác giả:** Phan Đức Tài Nguyên (2424802010025), Tạ Khắc Sáng (2424802010427)
- **Môn học:** Điện toán Đám mây — Viện Công nghệ số, Trường Đại học Thủ Dầu Một (TDMU)

## Kiến trúc triển khai (2-Server Zero-Trust VPS)

1. **VPS Production (`cloudscholar`)**: Ubuntu 24.04 LTS, Nginx + Node.js (PM2) + SQLite (WAL), **0 cổng public mở trên UFW**. Lưu lượng đi qua **Cloudflare Tunnel (`cloudflared`)** kèm WAF & SSL `Full (strict)`.
2. **VPS Monitoring (`sangnguyenit`)**: Docker Compose gồm **Prometheus**, **Grafana** (Dashboard 1860) và **Uptime Kuma** (cảnh báo Gmail SMTP & Discord Webhook) kết nối qua mạng riêng **Tailscale**.
3. **CI/CD**: GitHub Actions dùng `tailscale/github-action@v3` (OAuth ephemeral node) để tự động triển khai khi push lên nhánh `main`.

## Tính năng chính

- Tìm kiếm bài báo từ OpenAlex kèm bộ lọc năm, trích dẫn tối thiểu và phân trang.
- Cache phân tầng (RAM session cache trên trình duyệt + SQLite/D1 phía server).
- Phân tích Abstract bằng AI: gán nhãn `background` / `method` / `result` / `other`, tóm tắt tiếng Việt và gợi ý hướng đề tài.
- **Hybrid BYOK (Bring Your Own Key)**: Người dùng có thể tự nhập Gemini API Key qua nút **API Key** (chỉ lưu ở `localStorage` của trình duyệt và gửi qua header `X-Gemini-Key`, không lưu vào CSDL hay log phía server).
- Xuất trích dẫn BibTeX / IEEE, lưu bài viết kèm ghi chú cá nhân và hiển thị đồ thị trích dẫn với Cytoscape.
- Chế độ kỹ thuật ẩn mặc định (truy cập `?debug=1` hoặc bấm **Chế độ kỹ thuật** ở footer để xem thông số cache/timing).

## Biến môi trường khuyến nghị trên Production

- `GEMINI_API_KEY`: API key mặc định của hệ thống (có áp dụng giới hạn FinOps theo IP/ngày).
- `IP_HASH_SALT`: Chuỗi ngẫu nhiên để băm SHA-256 địa chỉ IP người dùng khi đếm quota theo ngày.
- `DAILY_AI_BUDGET`: Trần lượt gọi AI toàn hệ thống/ngày (mặc định `50`).
- `PER_IP_DAILY_AI_LIMIT`: Trần lượt gọi AI mỗi IP/ngày (mặc định `5`).
- `OPENALEX_API_KEY`: (Tùy chọn) key OpenAlex nếu cần tăng hạn mức.

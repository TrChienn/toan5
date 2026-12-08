# Hệ thống Ôn Tập (Lớp 1 – 12 & Đại học)

Ứng dụng web tĩnh (HTML + CSS + Vanilla JS + KaTeX), miễn phí 100%, chạy tốt trên điện thoại/máy tính bảng (hỗ trợ lưu ngoại tuyến qua Service Worker) với **GitHub Pages + Google Apps Script + Google Sheets**.

Hiện tại dự án **kích hoạt đầy đủ 4 cấp học: Tiểu học (Lớp 1–5), THCS (Lớp 6–9), THPT (Lớp 10–12) và Đại học** trong `data/grades.json`, hỗ trợ mở rộng thêm đề thi/môn học mà không cần sửa code lõi.

---

## 1. Cấu trúc thư mục

```text
toan5/
├── index.html                  # Giao diện chính (Chọn cấp/lớp/tên/đề -> Làm bài -> Kết quả & Phân tích)
├── style.css                   # Giao diện mobile-first, chủ đề màu theo cấp học (Tiểu học/THCS/THPT/Đại học), WCAG AA
├── app.js                      # Logic tải đề (có cache phiên), đồng hồ, chấm điểm, phân tích kết quả, lưu nháp, gửi GAS
├── sw.js                       # Service Worker hỗ trợ ngoại tuyến (Network-first cho HTML/JS/CSS/JSON đề)
├── manifest.webmanifest        # Cấu hình PWA để cài đặt như ứng dụng trên điện thoại
├── gas/
│   └── Code.gs                 # Backend Google Apps Script (NhatKy_LamBai, TienDo_HocSinh, ThongKe_GiaoVien & AI Gemini)
├── assets/
│   ├── icon.svg                # Biểu tượng ứng dụng PWA
│   └── lop-5..9/*.svg          # Hình vẽ minh họa hình học
├── scripts/
│   └── validate-data.mjs       # Script kiểm tra toàn bộ JSON trước khi push
└── data/
    ├── grades.json             # Cấu hình bật/tắt các cấp & khối lớp (Lớp 1–12 & Đại học)
    ├── lop-1/ ... lop-12/      # Đề và danh sách học sinh từng khối lớp 1–12
    └── dai-hoc/                # Mục Đại học (chia thư mục con theo môn học)
        ├── danh-sach.json      # Danh sách đề Đại học (khai báo "file" và "topic")
        ├── hoc-sinh.json       # Danh sách sinh viên (tùy chọn)
        └── toan-cao-cap/       # Ví dụ thư mục con theo môn học
            └── de-1.json       # File đề của môn học tương ứng
```

---

## 2. Các dạng câu hỏi được hỗ trợ

1. `mcq`: Trắc nghiệm 2–4 đáp án (`A, B, C, D`).
2. `true_false`: Câu Đúng/Sai nhiều ý (hỗ trợ cả chấm chia đều và `"scoring_mode": "thpt_2025"`).
3. `short_answer`: Điền đáp án ngắn / số (tự chuẩn hóa dấu phẩy `,`, dấu chấm `.`, phân số `3/4`, dấu trừ Unicode).
4. `essay`: Tự luận (nhập tóm tắt + chụp/tải ảnh bài làm trong vở, hỗ trợ AI chấm gợi ý 2 bước độc lập).

Mọi dạng câu hỏi đều hỗ trợ công thức **KaTeX** (`$...$`, `$$...$$`), bảng biểu `<table>` và hình vẽ minh họa qua trường `"image": "assets/lop-X/ten-hinh.svg"`. Sau khi nộp bài, người học có bảng phân tích kết quả, bộ lọc câu sai, chế độ tự luyện lại câu chưa đúng tại chỗ và xem lại bài cũ từ Lịch sử.

---

## 3. Cách thêm đề mới (Lớp 1–12 & Đại học)

### Thêm đề cho các lớp 1–12
1. Tạo file đề mới trong thư mục lớp tương ứng, ví dụ `data/lop-8/de-2.json`.
2. Khai báo đề mới vào mảng `"exams"` trong `data/lop-8/danh-sach.json`:
   ```json
   {
     "id": "lop8-de-2",
     "title": "Đề ôn tập Toán 8 - Giữa học kỳ 1",
     "date": "2026-12-10",
     "duration": 45,
     "book": "Kết nối tri thức",
     "term": "Học kỳ 1",
     "topic": "Tứ giác & Hằng đẳng thức",
     "file": "data/lop-8/de-2.json"
   }
   ```

### Thêm đề cho mục Đại học
1. Tạo thư mục con theo môn học bên trong `data/dai-hoc/`, ví dụ `data/dai-hoc/toan-cao-cap/`, rồi tạo file đề `de-1.json` bên trong (trong file đề đặt `"grade": "dai-hoc"`).
2. Khai báo đề mới vào mảng `"exams"` trong `data/dai-hoc/danh-sach.json`, trỏ `"file"` vào đường dẫn tương đối trong thư mục con và ghi rõ tên môn học ở trường `"topic"`:
   ```json
   {
     "id": "dh-toan-cao-cap-de-1",
     "title": "Đề ôn tập Toán cao cấp - Giữa kỳ",
     "date": "2026-12-10",
     "duration": 60,
     "topic": "Toán cao cấp",
     "file": "toan-cao-cap/de-1.json"
   }
   ```
   *(Giao diện chọn đề sẽ tự động tạo thanh nút lọc theo từng `topic` và gắn huy hiệu tên môn học trên mỗi thẻ đề. Có thể chia sẻ link trực tiếp tới mục Đại học bằng tham số `?lop=dai-hoc`.)*

3. Chạy kiểm tra nhanh JSON trước khi đẩy lên GitHub:
   ```bash
   node scripts/validate-data.mjs
   ```

---

## 4. Quản lý cấp học & Google Sheets

1. Trong `data/grades.json`, có thể bật/tắt từng khối lớp bằng `"enabled": true / false` hoặc cấu hình thêm mục mới trong `levels` và `grades`.
2. Giao diện tự động hiển thị tab chuyển cấp (**Tiểu học / THCS / THPT / Đại học**) và đổi bảng màu chủ đề tương ứng (`body[data-level="..."]`).
3. Google Sheets lưu tập trung trong sheet `NhatKy_LamBai` kèm cột **Khối lớp** (cột M, ví dụ `"Lớp 5"` hoặc `"Đại học"`) và tổng hợp riêng theo từng khối + người học trong `TienDo_HocSinh` mà không cần sửa `index.html` hay `app.js`.

---

## 5. Cài đặt Google Apps Script (nhận bài nộp & sổ điểm giáo viên)

1. Tạo một Google Sheet mới và một thư mục Google Drive mới.
2. Trong Google Sheet chọn **Extensions → Apps Script**, dán nội dung từ `gas/Code.gs`.
3. Điền `SPREADSHEET_ID`, `DRIVE_FOLDER_ID` và `SECRET_TOKEN` (khớp với `CONFIG.SECRET_TOKEN` trong `app.js`).
4. Trong Apps Script Editor, chạy hàm `setupSheets()` 1 lần để tạo 3 sheet chuẩn: `NhatKy_LamBai` (cột `I` chỉ dành cho điểm giáo viên chốt, cột `N` chứa điểm AI gợi ý, cột `O` báo trạng thái chấm), `TienDo_HocSinh` và `ThongKe_GiaoVien`.
   - Nếu nâng cấp từ Google Sheet đang chạy cũ (trước Giai đoạn 3), hãy tạo bản sao dự phòng rồi chạy `migrateStage3Gradebook()` 1 lần để chuyển điểm AI cũ từ cột `I` sang cột `N`, dựng lại `TienDo_HocSinh` theo khóa **Khối lớp + Tên chuẩn hóa** và tạo `ThongKe_GiaoVien`.
   - Để cập nhật `ThongKe_GiaoVien` tự động mỗi ngày (thống kê theo mã đề và học sinh quá 7 ngày chưa nộp), chạy `refreshTeacherStats()` hoặc tạo **Trigger theo thời gian (Time-driven)** gọi hàm `refreshTeacherStats`.
5. Chọn **Deploy → New deployment → Web app** (Execute as: *Me*, Who has access: *Anyone*), copy URL `/exec` dán vào `CONFIG.GAS_URL` trong `app.js`.

---

## 6. Bật AI chấm tự luận (Gemini API) an toàn, không lộ Key

1. Tạo API key tại Google AI Studio (`https://aistudio.google.com/apikey`).
2. **Tuyệt đối không** dán key này vào `app.js` hay `gas/Code.gs` trên GitHub.
3. Trong trình soạn thảo **Google Apps Script**, vào **Project Settings (⚙️) → Script properties → Add script property**:
   - **Property**: `GEMINI_API_KEY`
   - **Value**: dán API key của bạn vào rồi bấm **Save script properties**.
4. Mở lại link `/exec` của Web App trên trình duyệt: thấy `"aiConfigured": true` là AI đã sẵn sàng chấm tự luận (hỗ trợ cả chữ gõ lẫn ảnh chụp vở). Nếu chưa cấu hình `GEMINI_API_KEY`, bài nộp vẫn lưu vào Sheet & Drive bình thường để giáo viên chấm tay.


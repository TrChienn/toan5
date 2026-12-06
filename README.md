# Hệ thống Ôn Tập Toán (Lớp 5 – 9) & Sẵn sàng mở rộng Lớp 1 – 12

Ứng dụng web tĩnh (HTML + CSS + Vanilla JS + KaTeX), miễn phí 100%, chạy tốt trên điện thoại/máy tính bảng (hỗ trợ lưu ngoại tuyến qua Service Worker) với **GitHub Pages + Google Apps Script + Google Sheets**.

Hiện tại dự án **kích hoạt sẵn Lớp 5 và khối THCS (Lớp 6, 7, 8, 9)** và đã thiết kế sẵn cấu trúc để mở rộng thêm các lớp khác (**Lớp 1–4**, **THPT 10–12**) mà không cần sửa code lõi.

---

## 1. Cấu trúc thư mục

```text
toan5/
├── index.html                  # Giao diện chính (Chọn lớp/tên/đề -> Làm bài -> Kết quả & Phân tích)
├── style.css                   # Giao diện mobile-first, chủ đề màu theo cấp học, WCAG AA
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
    ├── grades.json             # Bật/tắt các khối lớp 1-12
    ├── lop-5/                  # Đề và danh sách học sinh Lớp 5
    ├── lop-6/
    │   ├── danh-sach.json      # Danh sách đề lớp 6 (có bộ sách, học kỳ, chuyên đề)
    │   ├── hoc-sinh.json       # Danh sách học sinh (tùy chọn)
    │   └── de-1.json           # Đề mẫu lớp 6
    ├── lop-7/ ...
    ├── lop-8/ ...
    └── lop-9/ ...
```

---

## 2. Các dạng câu hỏi được hỗ trợ

1. `mcq`: Trắc nghiệm 2–4 đáp án (`A, B, C, D`).
2. `true_false`: Câu Đúng/Sai nhiều ý (hỗ trợ cả chấm chia đều và `"scoring_mode": "thpt_2025"`).
3. `short_answer`: Điền đáp án ngắn / số (tự chuẩn hóa dấu phẩy `,`, dấu chấm `.`, phân số `3/4`, dấu trừ Unicode).
4. `essay`: Tự luận (nhập tóm tắt + chụp/tải ảnh bài làm trong vở, hỗ trợ AI chấm gợi ý 2 bước độc lập).

Mọi dạng câu hỏi đều hỗ trợ công thức **KaTeX** (`$...$`, `$$...$$`), bảng biểu `<table>` và hình vẽ minh họa qua trường `"image": "assets/lop-X/ten-hinh.svg"`. Sau khi nộp bài, học sinh có bảng phân tích kết quả, bộ lọc câu sai, chế độ tự luyện lại câu chưa đúng tại chỗ và xem lại bài cũ từ Lịch sử.

---

## 3. Cách thêm đề mới cho Lớp 5 – 9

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
3. Chạy kiểm tra nhanh JSON trước khi đẩy lên GitHub:
   ```bash
   node scripts/validate-data.mjs
   ```

---

## 4. Cách mở rộng thêm Tiểu học (1–5) hoặc THPT (10–12) sau này

1. Tạo thư mục dữ liệu `data/lop-X/` gồm `danh-sach.json`, `hoc-sinh.json` (nếu có) và các file đề `.json`.
2. Mở `data/grades.json`, tìm khối lớp tương ứng và đổi `"enabled": false` thành `"enabled": true`.
3. Giao diện tự động hiển thị thêm tab chuyển cấp (**Tiểu học / THCS / THPT**), còn Google Sheets lưu tập trung trong sheet `NhatKy_LamBai` kèm cột **Khối lớp** (cột M) và tổng hợp riêng theo từng khối + học sinh trong `TienDo_HocSinh` mà không cần sửa `index.html` hay `app.js`.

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


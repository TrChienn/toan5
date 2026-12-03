# Ứng dụng Ôn tập Toán lớp 5 (GitHub Pages + Google Apps Script + Google Sheets)

Ứng dụng web nhẹ, miễn phí 100%, giúp học sinh lớp 5 luyện đề Toán hằng ngày trên điện thoại/máy tính bảng (chương trình **Kết nối tri thức**, định hướng đề **Sở GD&ĐT Hà Nội**). Giáo viên chỉ cần thêm 1 file JSON cho mỗi đề mới mà không phải sửa code.

---

## Bước 1: Tạo Google Sheet và Thư mục Google Drive

1. Truy cập [Google Sheets](https://sheets.google.com) → tạo một bảng tính trống mới, đặt tên ví dụ: `Theo doi On tap Toan 5`.
2. Nhìn thanh địa chỉ trình duyệt:
   `https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit`
   Đoạn nằm giữa `/d/` và `/edit` chính là **`SPREADSHEET_ID`**. Lưu lại đoạn này.
3. Truy cập [Google Drive](https://drive.google.com) → tạo một thư mục mới, đặt tên ví dụ: `Anh_BaiLam_Toan5`.
4. Mở thư mục đó lên và nhìn thanh địa chỉ:
   `https://drive.google.com/drive/folders/1ZyXwVuTsRqPoNmLkJiHgFeDcBa`
   Đoạn sau `/folders/` chính là **`DRIVE_FOLDER_ID`**. Lưu lại đoạn này.

---

## Bước 2: Cài đặt Google Apps Script và cấp quyền

1. Trong file Google Sheet vừa tạo, chọn menu **Extensions (Tiện ích mở rộng)** → **Apps Script**.
2. Xóa toàn bộ code mặc định trong file `Code.gs`, dán toàn bộ nội dung từ file `gas/Code.gs` của dự án này vào.
3. Ở đầu file `Code.gs`, sửa 3 dòng cấu hình:
   ```javascript
   const SPREADSHEET_ID = 'DÁN_SPREADSHEET_ID_VÀO_ĐÂY';
   const DRIVE_FOLDER_ID = 'DÁN_DRIVE_FOLDER_ID_VÀO_ĐÂY';
   const SECRET_TOKEN = 'TOAN5_HANOI_2026'; // Có thể đổi thành chuỗi bất kỳ
const SPREADSHEET_ID = "DÁN_SPREADSHEET_ID_VÀO_ĐÂY";
const DRIVE_FOLDER_ID = "DÁN_DRIVE_FOLDER_ID_VÀO_ĐÂY";
const SECRET_TOKEN = "TOAN5_HANOI_2026";

function extractGoogleId(raw) {
  const val = String(raw || "").trim();
  if (!val || val.indexOf("DÁN_") === 0) return "";
  const sheetMatch = val.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (sheetMatch) return sheetMatch[1];
  const folderMatch = val.match(/\/folders\/([a-zA-Z0-9-_]+)/);
  if (folderMatch) return folderMatch[1];
  const idParamMatch = val.match(/[?&]id=([a-zA-Z0-9-_]+)/);
  if (idParamMatch) return idParamMatch[1];
  return val;
}

function doGet() {
  return jsonResponse({
    ok: true,
    service: "OnTapToanK12_GAS",
    spreadsheetConfigured: Boolean(extractGoogleId(SPREADSHEET_ID)),
    driveConfigured: Boolean(extractGoogleId(DRIVE_FOLDER_ID)),
    timestamp: new Date().toISOString(),
  });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
    const rawBody = e && e.postData && e.postData.contents ? e.postData.contents : "";
    if (!rawBody) {
      return jsonResponse({ ok: false, error: "Empty request body" });
    }

    const payload = JSON.parse(rawBody);
    if (!payload || payload.token !== SECRET_TOKEN) {
      return jsonResponse({ ok: false, error: "Mã xác thực (SECRET_TOKEN) không khớp giữa app.js và Code.gs." });
    }

    const sheetId = extractGoogleId(SPREADSHEET_ID);
    if (!sheetId) {
      return jsonResponse({ ok: false, error: "Chưa cấu hình SPREADSHEET_ID trong Code.gs." });
    }

    const gradeNum = Number(payload.grade) || 5;
    const sheetName = "Lop_" + gradeNum;
    const ss = SpreadsheetApp.openById(sheetId);
    const sheet = getOrCreateGradeSheet(ss, sheetName);

    // Chống trùng lặp nếu client retry do mạng yếu
    if (payload.submissionId && isDuplicateSubmission(sheet, payload.submissionId)) {
      return jsonResponse({
        ok: true,
        duplicate: true,
        submissionId: payload.submissionId,
      });
    }

    const imageLinks = saveSubmissionImages(payload, gradeNum);
    const autoScore =
      payload.autoScore !== undefined ? payload.autoScore : payload.mcqScore;

    sheet.appendRow([
      new Date(),
      payload.submissionId || "",
      "Lớp " + gradeNum,
      payload.examId || "",
      payload.examTitle || "",
      payload.studentName || "",
      payload.durationUsedMin || 0,
      autoScore !== undefined ? autoScore : 0,
      payload.autoMaxScore !== undefined ? payload.autoMaxScore : "",
      payload.essayMaxScore !== undefined ? payload.essayMaxScore : "",
      payload.mcqDetails || "",
      payload.essayText || "",
      imageLinks.join("\n"),
      "", // Cột điểm tự luận GV chấm
      "", // Cột nhận xét GV
    ]);

    return jsonResponse({
      ok: true,
      sheet: sheetName,
      submissionId: payload.submissionId || "",
      uploadedImages: imageLinks.length,
    });
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  } finally {
    lock.releaseLock();
  }
}

function getOrCreateGradeSheet(ss, sheetName) {
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    sheet.appendRow([
      "Thời gian nộp",
      "Mã bài nộp",
      "Khối lớp",
      "Mã đề",
      "Tên đề",
      "Học sinh",
      "Thời gian làm (phút)",
      "Điểm tự động",
      "Điểm tối đa tự động",
      "Điểm tối đa tự luận",
      "Chi tiết đáp án",
      "Bài tự luận (chữ)",
      "Link ảnh bài làm",
      "Điểm tự luận (GV chấm)",
      "Nhận xét GV",
    ]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function isDuplicateSubmission(sheet, submissionId) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return false;
  const startRow = Math.max(2, lastRow - 300);
  const values = sheet.getRange(startRow, 2, lastRow - startRow + 1, 1).getValues();
  for (let i = 0; i < values.length; i++) {
    if (String(values[i][0]) === String(submissionId)) {
      return true;
    }
  }
  return false;
}

function saveSubmissionImages(payload, gradeNum) {
  const links = [];
  if (!Array.isArray(payload.images) || payload.images.length === 0) {
    return links;
  }
  const driveFolderId = extractGoogleId(DRIVE_FOLDER_ID);
  if (!driveFolderId) {
    throw new Error("Chưa cấu hình DRIVE_FOLDER_ID trong Code.gs để lưu ảnh bài làm.");
  }

  const rootFolder = DriveApp.getFolderById(driveFolderId);
  const gradeFolder = getOrCreateSubFolder(rootFolder, "Lop_" + gradeNum);
  const examFolder = getOrCreateSubFolder(
    gradeFolder,
    sanitizeFilePart(payload.examId || "khac"),
  );

  const safeStudent = sanitizeFilePart(payload.studentName || "hoc-sinh");
  const shortId = String(payload.submissionId || "").slice(0, 8) || Date.now();

  payload.images.forEach((imgObj, idx) => {
    if (!imgObj || !imgObj.dataUrl) return;
    const match = String(imgObj.dataUrl).match(
      /^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/,
    );
    if (!match) return;

    const mimeType = match[1];
    const base64Data = match[2];
    const bytes = Utilities.base64Decode(base64Data);
    const ext = mimeType.indexOf("png") !== -1 ? "png" : "jpg";
    const fileName =
      safeStudent +
      "_Cau" +
      (imgObj.questionNo || idx + 1) +
      "_" +
      (imgObj.index || idx + 1) +
      "_" +
      shortId +
      "." +
      ext;

    const blob = Utilities.newBlob(bytes, mimeType, fileName);
    const file = examFolder.createFile(blob);
    links.push(file.getUrl());
  });

  return links;
}

function getOrCreateSubFolder(parentFolder, folderName) {
  const iter = parentFolder.getFoldersByName(folderName);
  if (iter.hasNext()) {
    return iter.next();
  }
  return parentFolder.createFolder(folderName);
}

function sanitizeFilePart(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

/**
 * === CẤU HÌNH GOOGLE APPS SCRIPT ===
 * 1. Điền SPREADSHEET_ID và DRIVE_FOLDER_ID (hoặc dán nguyên link Sheet/Folder).
 * 2. KHÔNG dán GEMINI_API_KEY trực tiếp vào file này để tránh lộ key trên GitHub.
 *    Hãy lưu GEMINI_API_KEY trong Apps Script:
 *    Project Settings (Cài đặt dự án) -> Script properties -> Add script property:
 *      Property: GEMINI_API_KEY
 *      Value:    <API key từ https://aistudio.google.com/apikey>
 */
const SPREADSHEET_ID = "DÁN_SPREADSHEET_ID_VÀO_ĐÂY";
const DRIVE_FOLDER_ID = "DÁN_DRIVE_FOLDER_ID_VÀO_ĐÂY";
const SECRET_TOKEN = "TOAN5_HANOI_2026";

const GEMINI_MODEL = "gemini-2.5-flash";
const MAX_AI_IMAGES = 6;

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

function getGeminiApiKey() {
  try {
    const key = PropertiesService.getScriptProperties().getProperty("GEMINI_API_KEY");
    return key ? String(key).trim() : "";
  } catch (e) {
    return "";
  }
}

function doGet() {
  return jsonResponse({
    ok: true,
    service: "OnTapToanK12_GAS",
    spreadsheetConfigured: Boolean(extractGoogleId(SPREADSHEET_ID)),
    driveConfigured: Boolean(extractGoogleId(DRIVE_FOLDER_ID)),
    aiConfigured: Boolean(getGeminiApiKey()),
    aiModel: GEMINI_MODEL,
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
      return jsonResponse({
        ok: false,
        error: "Mã xác thực (SECRET_TOKEN) không khớp giữa app.js và Code.gs.",
      });
    }

    const sheetId = extractGoogleId(SPREADSHEET_ID);
    if (!sheetId) {
      return jsonResponse({
        ok: false,
        error: "Chưa cấu hình SPREADSHEET_ID trong Code.gs.",
      });
    }

    const gradeNum = Number(payload.grade) || 5;
    const sheetName = "Lop_" + gradeNum;
    const ss = SpreadsheetApp.openById(sheetId);
    const sheet = getOrCreateGradeSheet(ss, sheetName);

    // Chống trùng lặp trước khi lưu ảnh hoặc gọi AI
    if (payload.submissionId && isDuplicateSubmission(sheet, payload.submissionId)) {
      return jsonResponse({
        ok: true,
        duplicate: true,
        submissionId: payload.submissionId,
      });
    }

    const imageLinks = saveSubmissionImages(payload, gradeNum);
    const autoScore =
      payload.autoScore !== undefined ? Number(payload.autoScore) || 0 : Number(payload.mcqScore) || 0;
    const autoMaxScore =
      payload.autoMaxScore !== undefined ? Number(payload.autoMaxScore) || 0 : 0;
    const essayMaxScore =
      payload.essayMaxScore !== undefined ? Number(payload.essayMaxScore) || 0 : 0;

    // Lưu dòng bài nộp ngay để đảm bảo không bao giờ mất dữ liệu nếu AI lỗi/chậm
    sheet.appendRow([
      new Date(),
      payload.submissionId || "",
      "Lớp " + gradeNum,
      payload.examId || "",
      payload.examTitle || "",
      payload.studentName || "",
      payload.durationUsedMin || 0,
      autoScore,
      payload.autoMaxScore !== undefined ? payload.autoMaxScore : "",
      payload.essayMaxScore !== undefined ? payload.essayMaxScore : "",
      payload.mcqDetails || "",
      payload.essayText || "",
      imageLinks.join("\n"),
      "", // Cột 14: Điểm tự luận (AI gợi ý / GV chốt)
      "", // Cột 15: Nhận xét (AI / GV)
      autoScore, // Cột 16: Tổng điểm tạm tính
    ]);

    const rowIndex = sheet.getLastRow();
    const aiGrading = runAiEssayGradingSafe(payload, autoScore, autoMaxScore, essayMaxScore);

    if (aiGrading && aiGrading.status === "ok") {
      sheet.getRange(rowIndex, 14).setValue(aiGrading.essayScore);
      sheet.getRange(rowIndex, 15).setValue("[AI gợi ý]\n" + aiGrading.feedback);
      sheet.getRange(rowIndex, 16).setValue(aiGrading.totalScore);
    } else if (aiGrading && aiGrading.status === "error" && aiGrading.error) {
      sheet.getRange(rowIndex, 15).setValue("[AI chưa chấm được] " + aiGrading.error);
    }

    return jsonResponse({
      ok: true,
      sheet: sheetName,
      submissionId: payload.submissionId || "",
      uploadedImages: imageLinks.length,
      aiGrading: aiGrading,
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

function runAiEssayGradingSafe(payload, autoScore, autoMaxScore, essayMaxScore) {
  const essayQuestions = Array.isArray(payload.essayQuestions) ? payload.essayQuestions : [];
  if (essayQuestions.length === 0 || essayMaxScore <= 0) {
    return { enabled: false, status: "no_essay" };
  }

  const images = Array.isArray(payload.images) ? payload.images : [];
  const hasAnyAnswer = essayQuestions.some(function (q) {
    const hasText = q && q.studentText && String(q.studentText).trim().length > 0;
    const hasImg = images.some(function (img) {
      return img && Number(img.questionNo) === Number(q.no) && img.dataUrl;
    });
    return hasText || hasImg;
  });

  if (!hasAnyAnswer) {
    const emptyResults = essayQuestions.map(function (q) {
      return {
        no: Number(q.no),
        score: 0,
        maxScore: Number(q.points) || 0,
        comment: "Chưa nhập bài làm hoặc ảnh chụp.",
      };
    });
    return {
      enabled: true,
      status: "ok",
      essayScore: 0,
      essayMaxScore: roundScore(essayMaxScore),
      totalScore: roundScore(autoScore),
      totalMaxScore: roundScore(autoMaxScore + essayMaxScore),
      feedback: emptyResults
        .map(function (r) {
          return "Câu " + r.no + " (0/" + r.maxScore + "đ): " + r.comment;
        })
        .join("\n"),
      questions: emptyResults,
    };
  }

  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    return {
      enabled: false,
      status: "not_configured",
      error: "Chưa thiết lập GEMINI_API_KEY trong Script properties.",
    };
  }

  try {
    return gradeEssaysWithGemini(
      apiKey,
      payload,
      essayQuestions,
      images,
      autoScore,
      autoMaxScore,
      essayMaxScore,
    );
  } catch (aiErr) {
    return {
      enabled: true,
      status: "error",
      error: aiErr && aiErr.message ? aiErr.message : "Không thể chấm AI lúc này.",
    };
  }
}

function gradeEssaysWithGemini(
  apiKey,
  payload,
  essayQuestions,
  images,
  autoScore,
  autoMaxScore,
  essayMaxScore,
) {
  const parts = [];
  const gradeLabel = "Lớp " + (Number(payload.grade) || 5);

  const promptLines = [
    "Bạn là giáo viên Toán tiểu học/THCS tại Việt Nam (" + gradeLabel + ").",
    "Hãy chấm bài tự luận của học sinh dựa vào đề bài, đáp án chuẩn, phần chữ học sinh gõ và ảnh chụp vở (nếu có).",
    "Quy tắc chấm:",
    "- Chấm công bằng, cho điểm từng phần (bước đúng vẫn có điểm thành phần, làm tròn theo mức 0.25 điểm).",
    "- Nếu học sinh trình bày cách giải khác nhưng hợp lý và đúng kết quả vẫn cho đủ điểm.",
    "- Nếu học sinh không làm câu nào hoặc ảnh mờ không đọc được thì ghi rõ lý do và cho 0 điểm câu đó.",
    "- Điểm mỗi câu phải nằm trong khoảng [0, maxScore].",
    "- Nhận xét ngắn gọn, khích lệ, chỉ ra chỗ đúng và chỗ sai/thiếu bằng tiếng Việt rõ ràng.",
    "",
    "DANH SÁCH CÂU TỰ LUẬN CẦN CHẤM:",
  ];

  essayQuestions.forEach(function (q) {
    const qNo = Number(q.no);
    const qMax = Number(q.points) || 0;
    const qImgs = images.filter(function (img) {
      return img && Number(img.questionNo) === qNo && img.dataUrl;
    });
    promptLines.push("---");
    promptLines.push("Câu " + qNo + " (Điểm tối đa: " + qMax + "):");
    promptLines.push("Đề bài: " + stripHtmlForPrompt(q.question, 2500));
    promptLines.push("Đáp án/Hướng dẫn chuẩn: " + stripHtmlForPrompt(q.solution, 2500));
    promptLines.push(
      "Học sinh nhập chữ: " +
        (q.studentText ? String(q.studentText).trim().slice(0, 2000) : "(Không nhập chữ)"),
    );
    promptLines.push("Số ảnh đính kèm cho câu " + qNo + ": " + qImgs.length);
  });

  parts.push({ text: promptLines.join("\n") });

  let attachedCount = 0;
  essayQuestions.forEach(function (q) {
    const qNo = Number(q.no);
    const qImgs = images.filter(function (img) {
      return img && Number(img.questionNo) === qNo && img.dataUrl;
    });
    qImgs.forEach(function (imgObj, idx) {
      if (attachedCount >= MAX_AI_IMAGES) return;
      const match = String(imgObj.dataUrl).match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (!match) return;
      parts.push({ text: "Ảnh bài làm của Câu " + qNo + " (ảnh " + (idx + 1) + "):" });
      parts.push({
        inline_data: {
          mime_type: match[1],
          data: match[2],
        },
      });
      attachedCount++;
    });
  });

  const url =
    "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(GEMINI_MODEL) +
    ":generateContent";

  const requestBody = {
    contents: [{ role: "user", parts: parts }],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 1024,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          questions: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                no: { type: "INTEGER" },
                score: { type: "NUMBER" },
                comment: { type: "STRING" },
              },
              required: ["no", "score", "comment"],
            },
          },
          summary: { type: "STRING" },
        },
        required: ["questions", "summary"],
      },
    },
  };

  const response = UrlFetchApp.fetch(url, {
    method: "post",
    contentType: "application/json",
    headers: {
      "x-goog-api-key": apiKey,
    },
    payload: JSON.stringify(requestBody),
    muteHttpExceptions: true,
  });

  const statusCode = response.getResponseCode();
  const rawResp = response.getContentText();
  if (statusCode < 200 || statusCode >= 300) {
    if (statusCode === 400 || statusCode === 401 || statusCode === 403) {
      throw new Error("GEMINI_API_KEY không hợp lệ hoặc chưa bật quyền Gemini API.");
    }
    if (statusCode === 429) {
      throw new Error("Đã hết hạn mức gọi Gemini API tạm thời (429).");
    }
    throw new Error("Gemini API phản hồi mã " + statusCode + ".");
  }

  const parsed = JSON.parse(rawResp);
  const candidateText =
    parsed &&
    parsed.candidates &&
    parsed.candidates[0] &&
    parsed.candidates[0].content &&
    parsed.candidates[0].content.parts &&
    parsed.candidates[0].content.parts[0] &&
    parsed.candidates[0].content.parts[0].text;

  if (!candidateText) {
    throw new Error("AI không trả về nội dung chấm.");
  }

  const aiJson = JSON.parse(candidateText);
  const aiItems = Array.isArray(aiJson.questions) ? aiJson.questions : [];

  let totalEssay = 0;
  const normalizedQuestions = essayQuestions.map(function (q) {
    const qNo = Number(q.no);
    const qMax = Number(q.points) || 0;
    const found = aiItems.find(function (item) {
      return Number(item && item.no) === qNo;
    });
    const clamped = found ? clampAndRoundQuarter(found.score, 0, qMax) : 0;
    totalEssay += clamped;
    return {
      no: qNo,
      score: clamped,
      maxScore: roundScore(qMax),
      comment:
        found && found.comment
          ? String(found.comment).trim()
          : "Chưa có nhận xét chi tiết cho câu này.",
    };
  });

  const essayScoreRounded = roundScore(Math.min(essayMaxScore, totalEssay));
  const totalScoreRounded = roundScore(autoScore + essayScoreRounded);
  const totalMaxRounded = roundScore(autoMaxScore + essayMaxScore);

  const feedbackLines = normalizedQuestions.map(function (item) {
    return "Câu " + item.no + " (" + item.score + "/" + item.maxScore + "đ): " + item.comment;
  });
  if (aiJson.summary) {
    feedbackLines.push("Tổng kết: " + String(aiJson.summary).trim());
  }

  return {
    enabled: true,
    status: "ok",
    essayScore: essayScoreRounded,
    essayMaxScore: roundScore(essayMaxScore),
    totalScore: totalScoreRounded,
    totalMaxScore: totalMaxRounded,
    feedback: feedbackLines.join("\n"),
    questions: normalizedQuestions,
  };
}

function stripHtmlForPrompt(str, maxLen) {
  return String(str || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxLen || 2500);
}

function clampAndRoundQuarter(val, minVal, maxVal) {
  const num = Number(val);
  if (!isFinite(num)) return minVal;
  const clamped = Math.max(minVal, Math.min(maxVal, num));
  return Math.round(clamped * 4) / 4;
}

function roundScore(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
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
      "Điểm tự luận (AI/GV)",
      "Nhận xét (AI/GV)",
      "Tổng điểm",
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

  payload.images.forEach(function (imgObj, idx) {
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

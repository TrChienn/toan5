/**
 * Google Apps Script Backend - Ứng dụng Ôn tập Toán (Lớp 5–9)
 * Triển khai: Execute as Me | Who has access: Anyone
 *
 * Bảo mật Gemini API Key:
 * - KHÔNG dán GEMINI_API_KEY trực tiếp vào file này.
 * - Vào Project Settings (Cài đặt dự án) -> Script properties -> Add script property:
 *     Property: GEMINI_API_KEY
 *     Value:    <API key từ https://aistudio.google.com/apikey>
 */

// === CẤU HÌNH BẮT BUỘC (Giáo viên điền 3 giá trị này trước khi Deploy) ===
const SPREADSHEET_ID = 'DÁN_SPREADSHEET_ID_VÀO_ĐÂY';
const DRIVE_FOLDER_ID = 'DÁN_DRIVE_FOLDER_ID_VÀO_ĐÂY';
const SECRET_TOKEN = 'TOAN5_HANOI_2026';

// Tên 2 sheet chuẩn của hệ thống
const SHEET_LOG = 'NhatKy_LamBai';
const SHEET_PROGRESS = 'TienDo_HocSinh';
const TIMEZONE = 'Asia/Ho_Chi_Minh';

// Cấu hình AI chấm tự luận (Gemini) - thử lần lượt nếu model trả về 404
const GEMINI_MODELS = [
  'gemini-flash-latest',
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-2.5-flash'
];
const MAX_AI_IMAGES = 6;

function extractGoogleId(raw) {
  const val = String(raw || '').trim();
  if (!val || val.indexOf('DÁN_') === 0) return '';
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
    const key = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
    return key ? String(key).trim() : '';
  } catch (e) {
    return '';
  }
}

/**
 * Kiểm tra nhanh API qua trình duyệt (mở URL /exec sẽ thấy kết quả)
 */
function doGet() {
  return createJsonResponse({
    ok: true,
    message: 'API hoạt động',
    spreadsheetConfigured: Boolean(extractGoogleId(SPREADSHEET_ID)),
    driveConfigured: Boolean(extractGoogleId(DRIVE_FOLDER_ID)),
    aiConfigured: Boolean(getGeminiApiKey()),
    aiModels: GEMINI_MODELS,
    timestamp: new Date().toISOString()
  });
}

/**
 * Nhận bài nộp từ ứng dụng web tĩnh (client gửi Content-Type: text/plain;charset=utf-8 để tránh CORS preflight)
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  let lockAcquired = false;

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return createJsonResponse({ ok: false, error: 'Thiếu dữ liệu gửi lên.' });
    }

    let payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      console.error('Lỗi parse JSON:', parseErr);
      return createJsonResponse({ ok: false, error: 'Dữ liệu JSON không hợp lệ.' });
    }

    // 1. Kiểm tra mã bảo mật cơ bản
    if (!payload.token || payload.token !== SECRET_TOKEN) {
      return createJsonResponse({ ok: false, error: 'Mã xác thực (token) không đúng.' });
    }

    const sheetId = extractGoogleId(SPREADSHEET_ID);
    if (!sheetId) {
      return createJsonResponse({ ok: false, error: 'Chưa cấu hình SPREADSHEET_ID trong Code.gs.' });
    }

    // 2. Kiểm tra các trường bắt buộc
    const submissionId = String(payload.submissionId || '').trim();
    const studentName = normalizeName(payload.studentName || '');
    const examId = String(payload.examId || '').trim();

    if (!submissionId || !studentName || !examId) {
      return createJsonResponse({
        ok: false,
        error: 'Thiếu thông tin bắt buộc (submissionId, studentName hoặc examId).'
      });
    }

    const durationUsedMin = Number(payload.durationUsedMin);
    const rawAutoScore = payload.autoScore !== undefined ? payload.autoScore : payload.mcqScore;
    const mcqScore = Number(rawAutoScore);
    if (isNaN(durationUsedMin) || isNaN(mcqScore)) {
      return createJsonResponse({
        ok: false,
        error: 'Giá trị thời gian làm bài hoặc điểm tự động không hợp lệ.'
      });
    }

    const autoMaxScore = payload.autoMaxScore !== undefined ? Number(payload.autoMaxScore) || 0 : 0;
    const essayMaxScore = payload.essayMaxScore !== undefined ? Number(payload.essayMaxScore) || 0 : 0;
    const gradeNum = Number(payload.grade) || 5;
    const gradeLabel = 'Lớp ' + gradeNum;

    // 3. Khóa đồng bộ tránh ghi đè khi nhiều học sinh nộp cùng lúc
    lock.waitLock(30000);
    lockAcquired = true;

    const ss = SpreadsheetApp.openById(sheetId);
    let logSheet = ss.getSheetByName(SHEET_LOG);
    let progressSheet = ss.getSheetByName(SHEET_PROGRESS);

    // Tự động khởi tạo nếu chưa chạy setupSheets()
    if (!logSheet || !progressSheet) {
      setupSheets();
      logSheet = ss.getSheetByName(SHEET_LOG);
      progressSheet = ss.getSheetByName(SHEET_PROGRESS);
    } else {
      ensureExtraLogColumns(logSheet);
    }

    // 4. Chống ghi trùng dựa trên cột K (Submission ID) trước khi lưu ảnh hoặc gọi AI
    if (isDuplicateSubmission(logSheet, submissionId)) {
      return createJsonResponse({
        ok: true,
        duplicate: true,
        message: 'Bài nộp đã được ghi nhận trước đó.'
      });
    }

    // 5. Lưu ảnh bài làm tự luận lên Google Drive (nếu có)
    const now = new Date();
    const timestampStr = Utilities.formatDate(now, TIMEZONE, 'dd/MM/yyyy HH:mm:ss');
    const fileTimeStamp = Utilities.formatDate(now, TIMEZONE, 'yyyyMMdd-HHmmss');
    const imageLinks = saveEssayImagesToDrive(
      payload.images || [],
      examId,
      studentName,
      fileTimeStamp
    );

    // 6. Ghi dòng mới vào NhatKy_LamBai ngay để không bao giờ mất dữ liệu nếu AI chậm/lỗi
    const nextRow = logSheet.getLastRow() + 1;
    const mcqDetails = sanitizeForSheet(String(payload.mcqDetails || ''));
    const essayText = sanitizeForSheet(String(payload.essayText || ''));
    const safeStudentName = sanitizeForSheet(studentName);
    const safeExamId = sanitizeForSheet(examId);
    const imageLinksText = imageLinks.join('\n');

    const totalFormula = `=IF($A${nextRow}="";"";E${nextRow}+IF(I${nextRow}="";0;I${nextRow}))`;

    const rowValues = [
      timestampStr,       // A: Thời gian nộp
      safeStudentName,    // B: Tên học sinh
      safeExamId,         // C: Mã đề
      durationUsedMin,    // D: Thời gian làm (phút)
      mcqScore,           // E: Điểm Trắc nghiệm / Tự động
      mcqDetails,         // F: Chi tiết chọn từng câu
      essayText,          // G: Bài làm Tự luận (Text)
      imageLinksText,     // H: Link ảnh bài giải Drive
      '',                 // I: Điểm Tự luận (AI gợi ý / GV chấm)
      totalFormula,       // J: Tổng điểm (công thức tự cộng)
      submissionId,       // K: Submission ID (cột kỹ thuật)
      '',                 // L: Nhận xét (AI / GV)
      gradeLabel          // M: Khối lớp
    ];

    const targetRange = logSheet.getRange(nextRow, 1, 1, rowValues.length);
    targetRange.setValues([rowValues]);
    logSheet.getRange(nextRow, 4, 1, 2).setNumberFormat('0.00');
    logSheet.getRange(nextRow, 9, 1, 2).setNumberFormat('0.00');
    logSheet.getRange(nextRow, 6, 1, 3).setWrap(true);
    logSheet.getRange(nextRow, 12).setWrap(true);

    // 7. Cập nhật bảng tổng hợp TienDo_HocSinh
    updateProgressSheet(progressSheet, safeStudentName, safeExamId);
    SpreadsheetApp.flush();

    // 8. Chấm gợi ý phần tự luận bằng Gemini AI (nếu có câu tự luận & đã cấu hình GEMINI_API_KEY)
    const aiGrading = runAiEssayGradingSafe(payload, mcqScore, autoMaxScore, essayMaxScore);

    if (aiGrading && aiGrading.status === 'ok') {
      logSheet.getRange(nextRow, 9).setValue(aiGrading.essayScore);
      logSheet.getRange(nextRow, 12).setValue(sanitizeForSheet('[AI gợi ý]\n' + aiGrading.feedback));
      SpreadsheetApp.flush();
    } else if (aiGrading && aiGrading.status === 'error' && aiGrading.error) {
      logSheet.getRange(nextRow, 12).setValue(sanitizeForSheet('[AI chưa chấm được] ' + aiGrading.error));
      SpreadsheetApp.flush();
    }

    return createJsonResponse({
      ok: true,
      duplicate: false,
      imageCount: imageLinks.length,
      message: 'Đã lưu bài làm thành công.',
      aiGrading: aiGrading
    });
  } catch (err) {
    console.error('Lỗi doPost:', err);
    return createJsonResponse({
      ok: false,
      error: err && err.message ? err.message : 'Không thể lưu bài làm lên máy chủ.'
    });
  } finally {
    if (lockAcquired) {
      lock.releaseLock();
    }
  }
}

/**
 * Chấm tự luận an toàn bằng Gemini API (đọc key từ Script Properties)
 */
function collectAllSubmittedImages(payload, essayQuestions) {
  const merged = [];
  const seen = {};

  function pushImg(imgObj, fallbackQuestionNo, fallbackIndex) {
    if (!imgObj || !imgObj.dataUrl) return;
    const qNo = Number(imgObj.questionNo !== undefined ? imgObj.questionNo : fallbackQuestionNo) || 0;
    const idx = Number(imgObj.index !== undefined ? imgObj.index : fallbackIndex) || (merged.length + 1);
    const dataUrl = String(imgObj.dataUrl);
    const sig = qNo + '|' + idx + '|' + dataUrl.slice(0, 64) + '|' + dataUrl.length;
    if (seen[sig]) return;
    seen[sig] = true;
    merged.push({
      questionNo: qNo,
      index: idx,
      dataUrl: dataUrl
    });
  }

  if (Array.isArray(payload.images)) {
    payload.images.forEach(function (img, i) {
      pushImg(img, 0, i + 1);
    });
  }

  if (Array.isArray(essayQuestions)) {
    essayQuestions.forEach(function (q) {
      if (q && Array.isArray(q.images)) {
        q.images.forEach(function (img, i) {
          pushImg(img, q.no, i + 1);
        });
      }
    });
  }

  return merged;
}

function runAiEssayGradingSafe(payload, autoScore, autoMaxScore, essayMaxScore) {
  const essayQuestions = Array.isArray(payload.essayQuestions) ? payload.essayQuestions : [];
  if (essayQuestions.length === 0 || essayMaxScore <= 0) {
    return { enabled: false, status: 'no_essay' };
  }

  const images = collectAllSubmittedImages(payload, essayQuestions);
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
        comment: 'Chưa nhập bài làm hoặc ảnh chụp.'
      };
    });
    return {
      enabled: true,
      status: 'ok',
      essayScore: 0,
      essayMaxScore: roundScore(essayMaxScore),
      totalScore: roundScore(autoScore),
      totalMaxScore: roundScore(autoMaxScore + essayMaxScore),
      feedback: emptyResults.map(function (r) {
        return `Câu ${r.no} (0/${r.maxScore}đ): ${r.comment}`;
      }).join('\n'),
      questions: emptyResults
    };
  }

  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    return {
      enabled: false,
      status: 'not_configured',
      error: 'Chưa thiết lập GEMINI_API_KEY trong Script properties.'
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
      essayMaxScore
    );
  } catch (aiErr) {
    console.error('Lỗi AI chấm tự luận:', aiErr);
    return {
      enabled: true,
      status: 'error',
      error: aiErr && aiErr.message ? aiErr.message : 'Không thể chấm AI lúc này.'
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
  essayMaxScore
) {
  const parts = [];
  const gradeLabel = 'Lớp ' + (Number(payload.grade) || 5);

  const promptLines = [
    `Bạn là giáo viên Toán tiểu học/THCS tại Việt Nam (${gradeLabel}).`,
    'Hãy chấm bài tự luận của học sinh dựa vào đề bài, đáp án chuẩn, phần chữ học sinh gõ và ảnh chụp vở (nếu có).',
    'Quy tắc chấm:',
    '- Chấm công bằng, cho điểm từng phần (bước đúng vẫn có điểm thành phần, làm tròn theo mức 0.25 điểm).',
    '- Nếu học sinh trình bày cách giải khác nhưng hợp lý và đúng kết quả vẫn cho đủ điểm.',
    '- Nếu học sinh không làm câu nào hoặc ảnh mờ không đọc được thì ghi rõ lý do và cho 0 điểm câu đó.',
    '- Điểm mỗi câu phải nằm trong khoảng [0, maxScore].',
    '- Nhận xét ngắn gọn (tối đa 2 câu, dưới 45 từ mỗi câu), khích lệ, chỉ ra chỗ đúng và chỗ sai/thiếu bằng tiếng Việt rõ ràng.',
    '',
    'DANH SÁCH CÂU TỰ LUẬN CẦN CHẤM:'
  ];

  essayQuestions.forEach(function (q) {
    const qNo = Number(q.no);
    const qMax = Number(q.points) || 0;
    const qImgs = images.filter(function (img) {
      return img && Number(img.questionNo) === qNo && img.dataUrl;
    });
    promptLines.push('---');
    promptLines.push(`Câu ${qNo} (Điểm tối đa: ${qMax}):`);
    promptLines.push('Đề bài: ' + stripHtmlForPrompt(q.question, 2500));
    promptLines.push('Đáp án/Hướng dẫn chuẩn: ' + stripHtmlForPrompt(q.solution, 2500));
    promptLines.push(
      'Học sinh nhập chữ: ' +
      (q.studentText ? String(q.studentText).trim().slice(0, 2000) : '(Không nhập chữ)')
    );
    promptLines.push(`Số ảnh đính kèm cho câu ${qNo}: ${qImgs.length}`);
  });

  parts.push({ text: promptLines.join('\n') });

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
      parts.push({ text: `Ảnh bài làm của Câu ${qNo} (ảnh ${idx + 1}):` });
      parts.push({
        inline_data: {
          mime_type: match[1],
          data: match[2]
        }
      });
      attachedCount++;
    });
  });

  const requestBody = {
    contents: [{ role: 'user', parts: parts }],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 8192,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          questions: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                no: { type: 'INTEGER' },
                score: { type: 'NUMBER' },
                comment: { type: 'STRING' }
              },
              required: ['no', 'score', 'comment']
            }
          },
          summary: { type: 'STRING' }
        },
        required: ['questions', 'summary']
      }
    }
  };

  const payloadJson = JSON.stringify(requestBody);
  let usedModel = '';
  let candidateText = '';
  let lastStatusCode = 0;
  let lastRawResp = '';
  const attemptErrors = [];

  for (let m = 0; m < GEMINI_MODELS.length; m++) {
    const modelName = GEMINI_MODELS[m];
    const url =
      'https://generativelanguage.googleapis.com/v1beta/models/' +
      encodeURIComponent(modelName) +
      ':generateContent';

    const response = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'x-goog-api-key': apiKey
      },
      payload: payloadJson,
      muteHttpExceptions: true
    });

    const statusCode = response.getResponseCode();
    const rawResp = response.getContentText() || '';
    lastStatusCode = statusCode;
    lastRawResp = rawResp;
    const snippet = rawResp.replace(/\s+/g, ' ').trim().slice(0, 150);

    if (statusCode === 404) {
      attemptErrors.push(`${modelName}: HTTP 404 (${snippet})`);
      continue;
    }

    if (statusCode < 200 || statusCode >= 300) {
      attemptErrors.push(`${modelName}: HTTP ${statusCode} (${snippet})`);
      if (statusCode === 400 || statusCode === 401 || statusCode === 403) {
        throw new Error(
          `GEMINI_API_KEY không hợp lệ hoặc chưa bật quyền Gemini API (HTTP ${statusCode}): ${snippet}`
        );
      }
      continue;
    }

    try {
      const parsed = JSON.parse(rawResp);
      const candidate = parsed && parsed.candidates && parsed.candidates[0];
      const finishReason = candidate && candidate.finishReason ? candidate.finishReason : '';
      const outParts =
        candidate && candidate.content && Array.isArray(candidate.content.parts)
          ? candidate.content.parts
          : [];
      const textParts = outParts.filter(function (p) {
        return p && !p.thought && p.text;
      });
      const rawTextOut = textParts.length > 0
        ? textParts.map(function (p) { return p.text; }).join('')
        : (outParts[0] && outParts[0].text ? outParts[0].text : '');

      if (!rawTextOut) {
        attemptErrors.push(`${modelName}: HTTP ${statusCode} thiếu nội dung (${finishReason || snippet})`);
        continue;
      }

      const cleanedText = String(rawTextOut)
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```\s*$/i, '')
        .trim();

      JSON.parse(cleanedText);
      candidateText = cleanedText;
      usedModel = modelName;
      break;
    } catch (parseModelErr) {
      attemptErrors.push(`${modelName}: HTTP ${statusCode} JSON lỗi (${snippet})`);
    }
  }

  if (!candidateText) {
    const lastSnippet = String(lastRawResp || '').replace(/\s+/g, ' ').trim().slice(0, 150);
    throw new Error(
      `Không gọi được model Gemini nào (HTTP ${lastStatusCode}): ${lastSnippet}` +
      (attemptErrors.length > 1 ? ` | Chi tiết: ${attemptErrors.join(' ; ')}` : '')
    );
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
          : 'Chưa có nhận xét chi tiết cho câu này.'
    };
  });

  const essayScoreRounded = roundScore(Math.min(essayMaxScore, totalEssay));
  const totalScoreRounded = roundScore(autoScore + essayScoreRounded);
  const totalMaxRounded = roundScore(autoMaxScore + essayMaxScore);

  const feedbackLines = normalizedQuestions.map(function (item) {
    return `Câu ${item.no} (${item.score}/${item.maxScore}đ): ${item.comment}`;
  });
  if (aiJson.summary) {
    feedbackLines.push('Tổng kết: ' + String(aiJson.summary).trim());
  }

  return {
    enabled: true,
    status: 'ok',
    model: usedModel,
    essayScore: essayScoreRounded,
    essayMaxScore: roundScore(essayMaxScore),
    totalScore: totalScoreRounded,
    totalMaxScore: totalMaxRounded,
    feedback: feedbackLines.join('\n'),
    questions: normalizedQuestions
  };
}

function stripHtmlForPrompt(str, maxLen) {
  return String(str || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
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

function ensureExtraLogColumns(logSheet) {
  if (logSheet.getLastColumn() < 12) {
    logSheet.getRange(1, 12).setValue('Nhận xét (AI / GV)')
      .setFontWeight('bold')
      .setBackground('#1d4ed8')
      .setFontColor('#ffffff')
      .setVerticalAlignment('middle')
      .setWrap(true);
    logSheet.setColumnWidth(12, 320);
  }
  if (logSheet.getLastColumn() < 13) {
    logSheet.getRange(1, 13).setValue('Khối lớp')
      .setFontWeight('bold')
      .setBackground('#1d4ed8')
      .setFontColor('#ffffff')
      .setVerticalAlignment('middle')
      .setWrap(true);
    logSheet.setColumnWidth(13, 95);
  }
}

/**
 * Khởi tạo và định dạng 2 sheet: NhatKy_LamBai và TienDo_HocSinh.
 * Giáo viên chạy hàm này 1 lần đầu tiên trong Apps Script Editor để cấp quyền và tạo bảng.
 */
function setupSheets() {
  const sheetId = extractGoogleId(SPREADSHEET_ID);
  const ss = SpreadsheetApp.openById(sheetId);

  // --- 1. Sheet NhatKy_LamBai ---
  let logSheet = ss.getSheetByName(SHEET_LOG);
  if (!logSheet) {
    logSheet = ss.insertSheet(SHEET_LOG);
  }

  const logHeaders = [
    'Thời gian nộp',
    'Tên học sinh',
    'Mã đề',
    'Thời gian làm (phút)',
    'Điểm Trắc nghiệm',
    'Chi tiết chọn từng câu',
    'Bài làm Tự luận (Text)',
    'Link ảnh bài giải Drive',
    'Điểm Tự luận (GV chấm)',
    'Tổng điểm',
    'Submission ID',
    'Nhận xét (AI / GV)',
    'Khối lớp'
  ];

  logSheet.getRange(1, 1, 1, logHeaders.length).setValues([logHeaders]);
  logSheet.setFrozenRows(1);
  logSheet.getRange(1, 1, 1, logHeaders.length)
    .setFontWeight('bold')
    .setBackground('#1d4ed8')
    .setFontColor('#ffffff')
    .setVerticalAlignment('middle')
    .setWrap(true);
  logSheet.setRowHeight(1, 36);

  const logWidths = [155, 180, 95, 110, 110, 260, 280, 260, 120, 100, 160, 320, 95];
  logWidths.forEach(function (w, idx) {
    logSheet.setColumnWidth(idx + 1, w);
  });

  // Bật wrap text cho các cột nội dung dài và ẩn cột K (Submission ID)
  logSheet.getRange('F:H').setWrap(true);
  logSheet.getRange('L:L').setWrap(true);
  logSheet.hideColumns(11);

  // --- 2. Sheet TienDo_HocSinh ---
  let progressSheet = ss.getSheetByName(SHEET_PROGRESS);
  if (!progressSheet) {
    progressSheet = ss.insertSheet(SHEET_PROGRESS);
  }

  const progressBaseHeaders = [
    'Tên học sinh',
    'Số đề đã hoàn thành',
    'Điểm TB Trắc nghiệm',
    'Điểm TB Tổng'
  ];

  progressSheet.getRange(1, 1, 1, progressBaseHeaders.length).setValues([progressBaseHeaders]);
  progressSheet.setFrozenRows(1);
  progressSheet.setFrozenColumns(1);
  progressSheet.getRange(1, 1, 1, Math.max(progressSheet.getLastColumn(), progressBaseHeaders.length))
    .setFontWeight('bold')
    .setBackground('#0f766e')
    .setFontColor('#ffffff')
    .setVerticalAlignment('middle')
    .setWrap(true);
  progressSheet.setRowHeight(1, 36);

  progressSheet.setColumnWidth(1, 190);
  progressSheet.setColumnWidth(2, 130);
  progressSheet.setColumnWidth(3, 135);
  progressSheet.setColumnWidth(4, 120);
}

/**
 * Kiểm tra submissionId đã tồn tại ở cột K của NhatKy_LamBai chưa
 */
function isDuplicateSubmission(logSheet, submissionId) {
  const lastRow = logSheet.getLastRow();
  if (lastRow < 2) return false;

  const idValues = logSheet.getRange(2, 11, lastRow - 1, 1).getValues();
  for (let i = 0; i < idValues.length; i++) {
    if (String(idValues[i][0]).trim() === submissionId) {
      return true;
    }
  }
  return false;
}

/**
 * Lưu mảng ảnh Base64 lên Google Drive và trả về danh sách link xem trực tiếp
 */
function saveEssayImagesToDrive(images, examId, studentName, fileTimeStamp) {
  if (!Array.isArray(images) || images.length === 0) {
    return [];
  }

  const driveFolderId = extractGoogleId(DRIVE_FOLDER_ID);
  if (!driveFolderId) {
    throw new Error('Chưa cấu hình DRIVE_FOLDER_ID trong Code.gs.');
  }

  const folder = DriveApp.getFolderById(driveFolderId);
  const slugName = toSlug(studentName);
  const safeExam = toSlug(examId);
  const links = [];

  for (let i = 0; i < images.length; i++) {
    const item = images[i];
    if (!item || !item.dataUrl) continue;

    const match = String(item.dataUrl).match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
    const mimeType = match ? match[1] : 'image/jpeg';
    const base64Data = match ? match[2] : String(item.dataUrl).replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    if (!base64Data) continue;

    const ext = mimeType.indexOf('png') !== -1 ? 'png' : 'jpg';
    const questionNo = item.questionNo || 0;
    const indexInQuestion = item.index || (i + 1);
    const fileName = `${safeExam}_${slugName}_${fileTimeStamp}_cau${questionNo}_${indexInQuestion}.${ext}`;

    const bytes = Utilities.base64Decode(base64Data);
    const blob = Utilities.newBlob(bytes, mimeType, fileName);
    const file = folder.createFile(blob);
    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (shareErr) {
      console.warn('Không set được quyền chia sẻ link Drive:', shareErr);
    }
    links.push(`Câu ${questionNo} (ảnh ${indexInQuestion}): ${file.getUrl()}`);
  }

  return links;
}

/**
 * Cập nhật sheet TienDo_HocSinh:
 * - Nếu học sinh chưa có -> thêm dòng mới kèm đầy đủ công thức.
 * - Nếu mã đề chưa có cột -> thêm cột mới và điền công thức MAXIFS cho mọi dòng học sinh.
 */
function updateProgressSheet(progressSheet, studentName, examId) {
  let lastRow = progressSheet.getLastRow();
  let lastCol = Math.max(progressSheet.getLastColumn(), 4);

  // 1. Tìm hoặc thêm cột mã đề (từ cột E trở đi, tức cột 5)
  const headerValues = progressSheet.getRange(1, 1, 1, lastCol).getValues()[0];
  let examColIndex = -1;
  for (let c = 4; c < headerValues.length; c++) {
    if (String(headerValues[c]).trim().toLowerCase() === examId.toLowerCase()) {
      examColIndex = c + 1;
      break;
    }
  }

  let addedNewExamCol = false;
  if (examColIndex === -1) {
    examColIndex = lastCol + 1;
    lastCol = examColIndex;
    addedNewExamCol = true;

    const headerCell = progressSheet.getRange(1, examColIndex);
    headerCell.setValue(examId)
      .setFontWeight('bold')
      .setBackground('#0f766e')
      .setFontColor('#ffffff')
      .setVerticalAlignment('middle')
      .setHorizontalAlignment('center');
    progressSheet.setColumnWidth(examColIndex, 95);
  }

  // 2. Tìm học sinh trong cột A (so khớp không phân biệt hoa thường, bỏ khoảng trắng thừa)
  const targetKey = normalizeCompareKey(studentName);
  let studentRowIndex = -1;

  if (lastRow >= 2) {
    const names = progressSheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let r = 0; r < names.length; r++) {
      if (normalizeCompareKey(names[r][0]) === targetKey) {
        studentRowIndex = r + 2;
        break;
      }
    }
  }

  // Nếu là học sinh mới -> thêm dòng mới với đủ công thức từ cột B đến lastCol
  if (studentRowIndex === -1) {
    studentRowIndex = lastRow + 1;
    lastRow = studentRowIndex;

    const newRow = [
      studentName,
      buildCompletedCountFormula(studentRowIndex),
      buildAvgMcqFormula(studentRowIndex),
      buildAvgTotalFormula(studentRowIndex)
    ];

    for (let c = 5; c <= lastCol; c++) {
      const colLetter = columnToLetter(c);
      newRow.push(buildExamScoreFormula(studentRowIndex, colLetter));
    }

    progressSheet.getRange(studentRowIndex, 1, 1, newRow.length).setValues([newRow]);
    progressSheet.getRange(studentRowIndex, 2).setNumberFormat('0');
    progressSheet.getRange(studentRowIndex, 3, 1, lastCol - 2).setNumberFormat('0.00');
  }

  // 3. Nếu vừa thêm cột mã đề mới -> điền công thức MAXIFS cho toàn bộ học sinh hiện có
  if (addedNewExamCol && lastRow >= 2) {
    const colLetter = columnToLetter(examColIndex);
    const formulas = [];
    for (let r = 2; r <= lastRow; r++) {
      formulas.push([buildExamScoreFormula(r, colLetter)]);
    }
    const colRange = progressSheet.getRange(2, examColIndex, formulas.length, 1);
    colRange.setValues(formulas);
    colRange.setNumberFormat('0.00');
  }
}

function buildCompletedCountFormula(row) {
  return `=IF($A${row}="";"";IFERROR(COUNTA(UNIQUE(FILTER(${SHEET_LOG}!$C$2:$C; ${SHEET_LOG}!$B$2:$B=$A${row}))); 0))`;
}

function buildAvgMcqFormula(row) {
  return `=IF($A${row}="";"";IFERROR(AVERAGEIFS(${SHEET_LOG}!$E$2:$E; ${SHEET_LOG}!$B$2:$B; $A${row}); ""))`;
}

function buildAvgTotalFormula(row) {
  return `=IF($A${row}="";"";IFERROR(AVERAGEIFS(${SHEET_LOG}!$J$2:$J; ${SHEET_LOG}!$B$2:$B; $A${row}); ""))`;
}

function buildExamScoreFormula(row, colLetter) {
  return `=IF($A${row}="";"";IFERROR(MAXIFS(${SHEET_LOG}!$J:$J; ${SHEET_LOG}!$B:$B; $A${row}; ${SHEET_LOG}!$C:$C; ${colLetter}$1); ""))`;
}

/**
 * Chống Formula Injection: thêm dấu nháy đơn nếu chuỗi bắt đầu bằng =, +, -, @
 */
function sanitizeForSheet(str) {
  if (!str) return '';
  if (/^[=+\-@]/.test(str)) {
    return "'" + str;
  }
  return str;
}

/**
 * Chuẩn hóa tên học sinh (loại bỏ khoảng trắng thừa, ký tự điều khiển)
 */
function normalizeName(str) {
  return String(str || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 50);
}

function normalizeCompareKey(str) {
  return String(str || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Chuyển chuỗi tiếng Việt có dấu thành không dấu an toàn cho tên file Drive
 */
function toSlug(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase() || 'file';
}

/**
 * Chuyển số cột (1 -> A, 5 -> E, 27 -> AA)
 */
function columnToLetter(column) {
  let temp;
  let letter = '';
  let col = column;
  while (col > 0) {
    temp = (col - 1) % 26;
    letter = String.fromCharCode(temp + 65) + letter;
    col = (col - temp - 1) / 26;
  }
  return letter;
}

function createJsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

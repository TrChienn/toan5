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

// Tên các sheet chuẩn của hệ thống
const SHEET_LOG = 'NhatKy_LamBai';
const SHEET_PROGRESS = 'TienDo_HocSinh';
const SHEET_AI_CONTEXT = 'AI_NguCanh';
const SHEET_STATS = 'ThongKe_GiaoVien';
const TIMEZONE = 'Asia/Ho_Chi_Minh';
const LOG_FORMULA_ROW_CHUNK = 1000;
const INACTIVE_DAYS_THRESHOLD = 7;

// Cấu hình AI chấm tự luận (Gemini) - danh sách mặc định, có thể ghi đè qua Script Property GEMINI_MODELS
const DEFAULT_GEMINI_MODELS = [
  'gemini-2.5-flash',
  'gemini-flash-latest',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash'
];
const MAX_AI_IMAGES = 6;
const MAX_IMAGES_PER_QUESTION = 2;
const MAX_IMAGES_PER_SUBMISSION = 12;
const MAX_SINGLE_IMAGE_BYTES = 800 * 1024;
const MAX_TOTAL_PAYLOAD_CHARS = 7 * 1024 * 1024;
const MAX_ESSAY_TEXT_LEN = 20000;
const MAX_MCQ_DETAILS_LEN = 5000;
const RATE_LIMIT_WINDOW_SEC = 60;
const RATE_LIMIT_MAX_SUBMISSIONS = 3;
const AI_CONTEXT_CACHE_TTL_SEC = 21600;
const AI_CONTEXT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SHEET_CELL_CHARS = 48000;
const AI_INFLIGHT_TTL_SEC = 120;
const MODEL_404_CACHE_TTL_SEC = 21600;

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

function getGeminiModels() {
  try {
    const raw = PropertiesService.getScriptProperties().getProperty('GEMINI_MODELS');
    if (raw && String(raw).trim()) {
      const trimmed = String(raw).trim();
      let parsedList = [];
      if (trimmed.charAt(0) === '[') {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) parsedList = parsed;
      } else {
        parsedList = trimmed.split(',');
      }
      const cleaned = parsedList
        .map(function (m) { return String(m || '').trim(); })
        .filter(Boolean);
      if (cleaned.length > 0) return cleaned;
    }
  } catch (e) {
    console.warn('Không đọc được GEMINI_MODELS từ Script Properties, dùng mặc định:', e);
  }
  return DEFAULT_GEMINI_MODELS.slice();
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
    aiModels: getGeminiModels(),
    timestamp: new Date().toISOString()
  });
}

/**
 * Nhận yêu cầu POST từ ứng dụng web tĩnh (client gửi Content-Type: text/plain;charset=utf-8 để tránh CORS preflight)
 * - action mặc định ("submit"): Lưu bài làm + ảnh Drive + Sheet, nhả khóa ngay, không gọi AI.
 * - action "gradeEssay": Chạy AI chấm tự luận cho submissionId đã lưu (idempotent, đọc ảnh từ Drive).
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return createJsonResponse({ ok: false, error: 'Thiếu dữ liệu gửi lên.' });
    }

    const rawContents = String(e.postData.contents);
    if (rawContents.length > MAX_TOTAL_PAYLOAD_CHARS) {
      return createJsonResponse({
        ok: false,
        error: 'Tổng dung lượng dữ liệu gửi lên vượt quá giới hạn cho phép.'
      });
    }

    let payload;
    try {
      payload = JSON.parse(rawContents);
    } catch (parseErr) {
      console.error('Lỗi parse JSON:', parseErr);
      return createJsonResponse({ ok: false, error: 'Dữ liệu JSON không hợp lệ.' });
    }

    if (!payload || typeof payload !== 'object') {
      return createJsonResponse({ ok: false, error: 'Dữ liệu JSON không hợp lệ.' });
    }

    if (!payload.token || payload.token !== SECRET_TOKEN) {
      return createJsonResponse({ ok: false, error: 'Mã xác thực (token) không đúng.' });
    }

    const sheetId = extractGoogleId(SPREADSHEET_ID);
    if (!sheetId) {
      return createJsonResponse({ ok: false, error: 'Chưa cấu hình SPREADSHEET_ID trong Code.gs.' });
    }

    const action = String(payload.action || 'submit').trim();
    if (action === 'gradeEssay') {
      return handleGradeEssay(payload, sheetId);
    }
    if (action === 'submit' || action === '') {
      return handleSubmitExam(payload, sheetId);
    }

    return createJsonResponse({ ok: false, error: 'Hành động không được hỗ trợ.' });
  } catch (err) {
    console.error('Lỗi doPost:', err);
    return createJsonResponse({
      ok: false,
      error: err && err.message ? err.message : 'Không thể xử lý yêu cầu trên máy chủ.'
    });
  }
}

/**
 * Kiểm tra & chuẩn hóa dữ liệu nộp bài phía server (không tin client)
 */
function validateAndNormalizeSubmission(payload) {
  const submissionId = String(payload.submissionId || '').trim();
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(submissionId)) {
    return { ok: false, error: 'Mã bài nộp (submissionId) không hợp lệ.' };
  }

  const studentName = normalizeName(payload.studentName || '');
  if (!studentName || studentName.length > 50) {
    return { ok: false, error: 'Tên học sinh không hợp lệ (1–50 ký tự).' };
  }

  const examId = String(payload.examId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(examId)) {
    return { ok: false, error: 'Mã đề (examId) chỉ được chứa chữ, số, dấu gạch ngang hoặc gạch dưới.' };
  }

  const rawGrade = String(payload.grade !== undefined ? payload.grade : '').trim();
  const gradeNum = Number(rawGrade);
  const isK12 = Number.isInteger(gradeNum) && gradeNum >= 1 && gradeNum <= 12;
  const isUni = rawGrade === 'dai-hoc';
  if (!isK12 && !isUni) {
    return { ok: false, error: 'Khối lớp phải là số nguyên từ 1 đến 12 hoặc dai-hoc.' };
  }
  const normalizedGrade = isUni ? 'dai-hoc' : gradeNum;
  const gradeLabel = isUni ? 'Đại học' : 'Lớp ' + gradeNum;

  const durationUsedMin = Number(payload.durationUsedMin);
  if (!isFinite(durationUsedMin) || durationUsedMin < 0 || durationUsedMin > 300) {
    return { ok: false, error: 'Thời gian làm bài không hợp lệ (0–300 phút).' };
  }

  const rawAutoScore = payload.autoScore !== undefined ? payload.autoScore : payload.mcqScore;
  const autoScore = Number(rawAutoScore);
  const autoMaxScore = payload.autoMaxScore !== undefined ? Number(payload.autoMaxScore) : 0;
  const essayMaxScore = payload.essayMaxScore !== undefined ? Number(payload.essayMaxScore) : 0;

  if (!isFinite(autoMaxScore) || autoMaxScore < 0 || autoMaxScore > 100) {
    return { ok: false, error: 'Điểm tự động tối đa không hợp lệ.' };
  }
  if (!isFinite(essayMaxScore) || essayMaxScore < 0 || essayMaxScore > 100) {
    return { ok: false, error: 'Điểm tự luận tối đa không hợp lệ.' };
  }
  if (!isFinite(autoScore) || autoScore < 0 || autoScore > autoMaxScore + 0.01) {
    return { ok: false, error: 'Điểm tự động nằm ngoài khoảng hợp lệ [0, autoMaxScore].' };
  }

  const mcqDetailsRaw = String(payload.mcqDetails || '');
  if (mcqDetailsRaw.length > MAX_MCQ_DETAILS_LEN) {
    return { ok: false, error: 'Chi tiết câu trả lời vượt quá độ dài cho phép.' };
  }

  const essayTextRaw = String(payload.essayText || '');
  if (essayTextRaw.length > MAX_ESSAY_TEXT_LEN) {
    return { ok: false, error: `Nội dung tự luận vượt quá ${MAX_ESSAY_TEXT_LEN} ký tự.` };
  }

  const essayQuestionsRaw = Array.isArray(payload.essayQuestions) ? payload.essayQuestions : [];
  if (essayQuestionsRaw.length > 30) {
    return { ok: false, error: 'Số lượng câu tự luận vượt quá giới hạn.' };
  }

  const normalizedEssayQuestions = essayQuestionsRaw.map(function (q) {
    return {
      no: Number(q && q.no) || 0,
      points: Number((q && (q.points !== undefined ? q.points : q.maxScore)) || 0),
      question: String((q && q.question) || '').slice(0, 5000),
      solution: String((q && q.solution) || '').slice(0, 5000),
      studentText: String((q && q.studentText) || '').trim().slice(0, 5000)
    };
  });

  const images = collectAllSubmittedImages(payload, essayQuestionsRaw);
  if (images.length > MAX_IMAGES_PER_SUBMISSION) {
    return {
      ok: false,
      error: `Tổng số ảnh mỗi bài tối đa ${MAX_IMAGES_PER_SUBMISSION} ảnh.`
    };
  }

  const perQuestionCount = {};
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const qKey = String(img.questionNo || 0);
    perQuestionCount[qKey] = (perQuestionCount[qKey] || 0) + 1;
    if (perQuestionCount[qKey] > MAX_IMAGES_PER_QUESTION) {
      return {
        ok: false,
        error: `Mỗi câu tự luận chỉ được gửi tối đa ${MAX_IMAGES_PER_QUESTION} ảnh.`
      };
    }

    const match = String(img.dataUrl || '').match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) {
      return { ok: false, error: 'Định dạng ảnh gửi lên không hợp lệ.' };
    }
    const base64Clean = match[2].replace(/\s+/g, '');
    const estimatedBytes = Math.ceil((base64Clean.length * 3) / 4);
    if (estimatedBytes > MAX_SINGLE_IMAGE_BYTES) {
      return {
        ok: false,
        error: `Dung lượng một ảnh vượt quá giới hạn (${Math.round(MAX_SINGLE_IMAGE_BYTES / 1024)} KB).`
      };
    }
  }

  return {
    ok: true,
    data: {
      submissionId: submissionId,
      studentName: studentName,
      examId: examId,
      gradeNum: normalizedGrade,
      gradeLabel: gradeLabel,
      durationUsedMin: durationUsedMin,
      autoScore: roundScore(autoScore),
      autoMaxScore: roundScore(autoMaxScore),
      essayMaxScore: roundScore(essayMaxScore),
      mcqDetails: mcqDetailsRaw,
      essayText: essayTextRaw,
      essayQuestions: normalizedEssayQuestions,
      images: images
    }
  };
}

/**
 * Giới hạn tần suất nộp bài: tối đa N bài trong 1 phút cho cùng học sinh + đề
 */
function checkAndConsumeRateLimit(gradeNum, examId, studentName) {
  try {
    const cache = CacheService.getScriptCache();
    const key = 'rl_' + toSlug(gradeNum + '_' + examId + '_' + studentName).slice(0, 120);
    const raw = cache.get(key);
    const count = raw ? Number(raw) || 0 : 0;
    if (count >= RATE_LIMIT_MAX_SUBMISSIONS) {
      return {
        allowed: false,
        error: `Bạn đang nộp bài quá nhanh (tối đa ${RATE_LIMIT_MAX_SUBMISSIONS} lần/${RATE_LIMIT_WINDOW_SEC} giây cho cùng một đề). Vui lòng đợi 1 phút rồi thử lại.`
      };
    }
    cache.put(key, String(count + 1), RATE_LIMIT_WINDOW_SEC);
    return { allowed: true };
  } catch (e) {
    return { allowed: true };
  }
}

/**
 * Bước 1: Lưu bài nộp, ảnh Drive, dòng NhatKy_LamBai và cập nhật TienDo_HocSinh.
 * Không gọi Gemini trong bước này; chỉ khóa ngắn quanh thao tác đọc/ghi Sheet.
 */
function handleSubmitExam(payload, sheetId) {
  const validated = validateAndNormalizeSubmission(payload);
  if (!validated.ok) {
    return createJsonResponse({ ok: false, error: validated.error });
  }
  const data = validated.data;
  const needsAi = data.essayMaxScore > 0 && data.essayQuestions.length > 0;

  // Kiểm tra nhanh duplicate trước khi upload Drive hoặc tính rate limit
  const cachedAi = getCachedAiResult(data.submissionId);
  if (cachedAi) {
    return createJsonResponse({
      ok: true,
      saved: true,
      duplicate: true,
      needsAi: needsAi,
      aiGrading: cachedAi,
      message: 'Bài nộp đã được ghi nhận trước đó.'
    });
  }

  const ss = SpreadsheetApp.openById(sheetId);
  let logSheet = ss.getSheetByName(SHEET_LOG);
  if (logSheet) {
    const existingRow = findSubmissionRowIndex(logSheet, data.submissionId);
    if (existingRow !== -1) {
      const existingAi = readAiGradingFromRow(logSheet, existingRow, data.autoMaxScore, data.essayMaxScore);
      return createJsonResponse({
        ok: true,
        saved: true,
        duplicate: true,
        needsAi: needsAi,
        aiGrading: existingAi,
        message: 'Bài nộp đã được ghi nhận trước đó.'
      });
    }
  }

  // Giới hạn tần suất cho bài nộp mới
  const rateCheck = checkAndConsumeRateLimit(data.gradeNum, data.examId, data.studentName);
  if (!rateCheck.allowed) {
    return createJsonResponse({ ok: false, error: rateCheck.error });
  }

  // Upload ảnh lên Drive NGOÀI khóa ScriptLock để 20 học sinh nộp cùng lúc không chờ nhau khi upload ảnh
  const now = new Date();
  const timestampStr = Utilities.formatDate(now, TIMEZONE, 'dd/MM/yyyy HH:mm:ss');
  const fileTimeStamp = Utilities.formatDate(now, TIMEZONE, 'yyyyMMdd-HHmmss');
  const driveResult = saveEssayImagesToDrive(
    data.images,
    data.examId,
    data.studentName,
    fileTimeStamp
  );
  const imageLinks = driveResult.links;
  const uploadedFileIds = driveResult.fileIds;

  // Chỉ giữ khóa ngắn cho phần kiểm tra duplicate lại + ghi Sheet + cập nhật TienDo
  const lock = LockService.getScriptLock();
  let lockAcquired = false;
  try {
    lock.waitLock(30000);
    lockAcquired = true;

    logSheet = ss.getSheetByName(SHEET_LOG);
    let progressSheet = ss.getSheetByName(SHEET_PROGRESS);

    if (!logSheet || !progressSheet) {
      setupSheets({ skipStats: true });
      logSheet = ss.getSheetByName(SHEET_LOG);
      progressSheet = ss.getSheetByName(SHEET_PROGRESS);
    } else {
      ensureExtraLogColumns(logSheet);
    }

    // Kiểm tra lại duplicate sau khi giữ khóa để hai request đồng thời không ghi trùng
    if (isDuplicateSubmission(logSheet, data.submissionId)) {
      trashDriveFilesSafe(uploadedFileIds);
      const dupRow = findSubmissionRowIndex(logSheet, data.submissionId);
      const existingAi = dupRow !== -1
        ? readAiGradingFromRow(logSheet, dupRow, data.autoMaxScore, data.essayMaxScore)
        : null;
      return createJsonResponse({
        ok: true,
        saved: true,
        duplicate: true,
        needsAi: needsAi,
        aiGrading: existingAi,
        message: 'Bài nộp đã được ghi nhận trước đó.'
      });
    }

    const nextRow = logSheet.getLastRow() + 1;
    const mcqDetails = sanitizeForSheet(data.mcqDetails);
    const essayText = sanitizeForSheet(data.essayText);
    const safeStudentName = sanitizeForSheet(data.studentName);
    const safeExamId = sanitizeForSheet(data.examId);
    const imageLinksText = imageLinks.join('\n');

    const totalFormula = `=IF($A${nextRow}="";"";E${nextRow}+IF(I${nextRow}="";0;I${nextRow}))`;
    const gradingStatusFormula = needsAi
      ? `=IF($A${nextRow}="";"";IF(I${nextRow}<>"";"GV đã chấm";"Chưa chấm tự luận"))`
      : `=IF($A${nextRow}="";"";IF(I${nextRow}<>"";"GV đã chấm";IF(OR(N${nextRow}<>"";G${nextRow}<>"";H${nextRow}<>"");"Chưa chấm tự luận";"Chỉ trắc nghiệm")))`;
    const normalizedStudentKey = normalizeStudentCompareKey(safeStudentName);

    const rowValues = [
      timestampStr,       // A (1): Thời gian nộp
      safeStudentName,    // B (2): Tên học sinh
      safeExamId,         // C (3): Mã đề
      data.durationUsedMin, // D (4): Thời gian làm (phút)
      data.autoScore,     // E (5): Điểm Trắc nghiệm / Tự động
      mcqDetails,         // F (6): Chi tiết chọn từng câu
      essayText,          // G (7): Bài làm Tự luận (Text)
      imageLinksText,     // H (8): Link ảnh bài giải Drive (kèm [id:...])
      '',                 // I (9): Điểm Tự luận (chỉ GV chốt)
      totalFormula,       // J (10): Tổng điểm (= E + GV chốt; GV chưa chấm -> hiển thị E)
      data.submissionId,  // K (11): Submission ID (cột kỹ thuật)
      '',                 // L (12): Nhận xét (AI / GV)
      data.gradeLabel,    // M (13): Khối lớp
      '',                 // N (14): Điểm tự luận AI gợi ý
      gradingStatusFormula, // O (15): Trạng thái chấm
      normalizedStudentKey  // P (16): Tên chuẩn hóa (bỏ dấu, kỹ thuật)
    ];

    const targetRange = logSheet.getRange(nextRow, 1, 1, rowValues.length);
    targetRange.setValues([rowValues]);
    logSheet.getRange(nextRow, 4, 1, 2).setNumberFormat('0.00');
    logSheet.getRange(nextRow, 9, 1, 2).setNumberFormat('0.00');
    logSheet.getRange(nextRow, 14).setNumberFormat('0.00');
    logSheet.getRange(nextRow, 6, 1, 3).setWrap(true);
    logSheet.getRange(nextRow, 12).setWrap(true);

    updateProgressSheet(progressSheet, safeStudentName, safeExamId, data.gradeLabel, logSheet);

    // Lưu ngữ cảnh đề tự luận (chỉ text) để Bước 2 dùng; mọi lỗi tuyệt đối không làm hỏng Bước 1
    if (needsAi) {
      saveAiContext(ss, data.submissionId, {
        grade: data.gradeNum,
        autoScore: data.autoScore,
        autoMaxScore: data.autoMaxScore,
        essayMaxScore: data.essayMaxScore,
        essayQuestions: data.essayQuestions
      });
    }

    SpreadsheetApp.flush();
  } finally {
    if (lockAcquired) {
      lock.releaseLock();
    }
  }

  return createJsonResponse({
    ok: true,
    saved: true,
    duplicate: false,
    needsAi: needsAi,
    imageCount: imageLinks.length,
    message: 'Đã lưu bài làm thành công.'
  });
}

/**
 * Bước 2: Chấm tự luận AI độc lập theo submissionId (idempotent, đọc ảnh từ Drive).
 * Khóa chỉ giữ quanh đọc/ghi trạng thái, tuyệt đối không giữ khóa trong lúc gọi Gemini.
 */
function handleGradeEssay(payload, sheetId) {
  const submissionId = String(payload.submissionId || '').trim();
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(submissionId)) {
    return createJsonResponse({ ok: false, error: 'Mã bài nộp (submissionId) không hợp lệ.' });
  }

  const cachedDone = getCachedAiResult(submissionId);
  if (cachedDone) {
    return createJsonResponse({
      ok: true,
      alreadyGraded: true,
      aiGrading: cachedDone
    });
  }

  const ss = SpreadsheetApp.openById(sheetId);
  const lock = LockService.getScriptLock();
  let lockAcquired = false;
  let rowInfo = null;
  let aiContext = null;

  try {
    lock.waitLock(15000);
    lockAcquired = true;

    const logSheet = ss.getSheetByName(SHEET_LOG);
    if (!logSheet) {
      return createJsonResponse({ ok: false, error: 'Chưa có dữ liệu nhật ký bài nộp.' });
    }

    const rowIdx = findSubmissionRowIndex(logSheet, submissionId);
    if (rowIdx === -1) {
      return createJsonResponse({ ok: false, error: 'Không tìm thấy bài nộp để chấm tự luận.' });
    }

    aiContext = loadAiContext(ss, submissionId);
    const autoMaxFromCtx = aiContext ? Number(aiContext.autoMaxScore) || 0 : 0;
    const essayMaxFromCtx = aiContext ? Number(aiContext.essayMaxScore) || 0 : 0;

    const existingAi = readAiGradingFromRow(logSheet, rowIdx, autoMaxFromCtx, essayMaxFromCtx);
    if (existingAi && existingAi.status === 'ok') {
      cacheAiResult(submissionId, existingAi);
      return createJsonResponse({
        ok: true,
        alreadyGraded: true,
        aiGrading: existingAi
      });
    }

    if (isAiGradingInflight(submissionId)) {
      return createJsonResponse({
        ok: true,
        pending: true,
        message: 'AI đang chấm bài này, vui lòng chờ giây lát.'
      });
    }

    setAiGradingInflight(submissionId, true);

    const rowValues = logSheet.getRange(rowIdx, 1, 1, Math.max(logSheet.getLastColumn(), 13)).getValues()[0];
    rowInfo = {
      autoScore: Number(rowValues[4]) || 0,
      essayText: String(rowValues[6] || ''),
      imageLinksText: String(rowValues[7] || ''),
      gradeLabel: String(rowValues[12] || 'Lớp 5')
    };
  } finally {
    if (lockAcquired) {
      lock.releaseLock();
      lockAcquired = false;
    }
  }

  // Từ đây KHÔNG còn giữ ScriptLock: đọc ảnh Drive và gọi Gemini
  let aiGrading;
  try {
    const isUni = /đại học|dai-hoc/i.test(rowInfo.gradeLabel) || (aiContext && String(aiContext.grade) === 'dai-hoc');
    const gradeMatch = rowInfo.gradeLabel.match(/(\d+)/);
    const gradeNum = isUni ? 'dai-hoc' : ((aiContext && Number(aiContext.grade)) || (gradeMatch ? Number(gradeMatch[1]) : 5));
    const autoScore = aiContext && aiContext.autoScore !== undefined ? Number(aiContext.autoScore) : rowInfo.autoScore;
    const autoMaxScore = aiContext ? Number(aiContext.autoMaxScore) || 0 : 0;
    const essayMaxScore = aiContext ? Number(aiContext.essayMaxScore) || 0 : 0;
    const essayQuestions = aiContext && Array.isArray(aiContext.essayQuestions) ? aiContext.essayQuestions : [];

    if (essayQuestions.length === 0 || essayMaxScore <= 0) {
      aiGrading = {
        enabled: false,
        status: 'teacher_grade',
        message: 'Bài đã lưu, thầy/cô sẽ chấm phần tự luận.'
      };
    } else {
      const driveImages = loadImagesFromDriveLinks(rowInfo.imageLinksText);
      const gradingPayload = {
        grade: gradeNum,
        essayQuestions: essayQuestions,
        images: driveImages
      };
      aiGrading = runAiEssayGradingSafe(gradingPayload, autoScore, autoMaxScore, essayMaxScore);
    }

    // Khóa ngắn để ghi kết quả AI vào Sheet (idempotent check lần nữa)
    lock.waitLock(15000);
    lockAcquired = true;

    const logSheet = ss.getSheetByName(SHEET_LOG);
    if (logSheet) {
      const rowIdx = findSubmissionRowIndex(logSheet, submissionId);
      if (rowIdx !== -1) {
        const already = readAiGradingFromRow(logSheet, rowIdx, autoMaxScore, essayMaxScore);
        if (already && already.status === 'ok') {
          aiGrading = already;
          cacheAiResult(submissionId, already);
        } else if (aiGrading && aiGrading.status === 'ok') {
          ensureExtraLogColumns(logSheet);
          const aiScoreCell = logSheet.getRange(rowIdx, 14);
          aiScoreCell.setValue(aiGrading.essayScore);
          aiScoreCell.setNumberFormat('0.00');
          logSheet.getRange(rowIdx, 12).setValue(sanitizeForSheet('[AI gợi ý]\n' + aiGrading.feedback));
          SpreadsheetApp.flush();
          cacheAiResult(submissionId, aiGrading);
          deleteAiContext(ss, submissionId);
        } else if (aiGrading && aiGrading.status === 'error' && aiGrading.error) {
          logSheet.getRange(rowIdx, 12).setValue(sanitizeForSheet('[AI chưa chấm được] ' + aiGrading.error));
          SpreadsheetApp.flush();
        }
      }
    }
  } finally {
    if (lockAcquired) {
      lock.releaseLock();
    }
    setAiGradingInflight(submissionId, false);
  }

  return createJsonResponse({
    ok: true,
    aiGrading: aiGrading
  });
}

function getCachedAiResult(submissionId) {
  try {
    const raw = CacheService.getScriptCache().get('ai_done_' + submissionId);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function cacheAiResult(submissionId, aiGrading) {
  try {
    if (!aiGrading || aiGrading.status !== 'ok') return;
    CacheService.getScriptCache().put(
      'ai_done_' + submissionId,
      JSON.stringify(aiGrading),
      AI_CONTEXT_CACHE_TTL_SEC
    );
  } catch (e) {
    // Bỏ qua nếu vượt dung lượng cache
  }
}

function isAiGradingInflight(submissionId) {
  try {
    return Boolean(CacheService.getScriptCache().get('ai_inflight_' + submissionId));
  } catch (e) {
    return false;
  }
}

function setAiGradingInflight(submissionId, active) {
  try {
    const cache = CacheService.getScriptCache();
    const key = 'ai_inflight_' + submissionId;
    if (active) {
      cache.put(key, '1', AI_INFLIGHT_TTL_SEC);
    } else {
      cache.remove(key);
    }
  } catch (e) {
    // Bỏ qua
  }
}

function getOrCreateAiContextSheet(ss) {
  let sheet = ss.getSheetByName(SHEET_AI_CONTEXT);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_AI_CONTEXT);
    sheet.getRange(1, 1, 1, 3).setValues([
      ['Submission ID', 'Ngữ cảnh AI (JSON)', 'Thời gian tạo (ms)']
    ]);
    sheet.setFrozenRows(1);
    try {
      sheet.hideSheet();
    } catch (e) {
      // Bỏ qua nếu không ẩn được sheet
    }
  }
  return sheet;
}

function cleanupOldAiContextRows(ctxSheet) {
  try {
    const lastRow = ctxSheet.getLastRow();
    if (lastRow < 2) return;
    const nowMs = Date.now();
    const tsValues = ctxSheet.getRange(2, 3, lastRow - 1, 1).getValues();
    for (let i = tsValues.length - 1; i >= 0; i--) {
      const ts = Number(tsValues[i][0]);
      if (!isFinite(ts) || ts <= 0 || (nowMs - ts) > AI_CONTEXT_RETENTION_MS) {
        ctxSheet.deleteRow(i + 2);
      }
    }
  } catch (e) {
    console.warn('Không dọn được dòng cũ trong AI_NguCanh:', e);
  }
}

function compactAiContextForCell(ctx) {
  const jsonStr = JSON.stringify(ctx);
  if (jsonStr.length <= MAX_SHEET_CELL_CHARS) {
    return jsonStr;
  }
  const questions = Array.isArray(ctx.essayQuestions) ? ctx.essayQuestions : [];
  const trimmed = {
    grade: ctx.grade,
    autoScore: ctx.autoScore,
    autoMaxScore: ctx.autoMaxScore,
    essayMaxScore: ctx.essayMaxScore,
    essayQuestions: questions.map(function (q) {
      return {
        no: q.no,
        points: q.points,
        question: String(q.question || '').slice(0, 1500),
        solution: String(q.solution || '').slice(0, 1500),
        studentText: String(q.studentText || '').slice(0, 1500)
      };
    })
  };
  const compactStr = JSON.stringify(trimmed);
  if (compactStr.length <= MAX_SHEET_CELL_CHARS) {
    return compactStr;
  }
  throw new Error('Ngữ cảnh AI vượt quá giới hạn ô Google Sheet.');
}

function saveAiContext(ss, submissionId, ctx) {
  try {
    const cacheStr = JSON.stringify(ctx);
    CacheService.getScriptCache().put('ai_ctx_' + submissionId, cacheStr, AI_CONTEXT_CACHE_TTL_SEC);
  } catch (e) {
    console.warn('Không lưu được ngữ cảnh AI vào CacheService:', e);
  }

  try {
    if (!ss) return;
    const cellJson = compactAiContextForCell(ctx);
    const ctxSheet = getOrCreateAiContextSheet(ss);
    cleanupOldAiContextRows(ctxSheet);

    const lastRow = ctxSheet.getLastRow();
    let targetRow = -1;
    if (lastRow >= 2) {
      const ids = ctxSheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (let i = 0; i < ids.length; i++) {
        if (String(ids[i][0]).trim() === submissionId) {
          targetRow = i + 2;
          break;
        }
      }
    }
    if (targetRow === -1) {
      targetRow = ctxSheet.getLastRow() + 1;
    }
    ctxSheet.getRange(targetRow, 1, 1, 3).setValues([
      [submissionId, cellJson, Date.now()]
    ]);
  } catch (e) {
    console.warn('Không lưu được ngữ cảnh AI vào sheet AI_NguCanh:', e);
  }
}

function loadAiContext(ss, submissionId) {
  try {
    const cached = CacheService.getScriptCache().get('ai_ctx_' + submissionId);
    if (cached) return JSON.parse(cached);
  } catch (e) {
    // Tiếp tục thử đọc từ sheet AI_NguCanh
  }

  try {
    if (!ss) return null;
    const ctxSheet = ss.getSheetByName(SHEET_AI_CONTEXT);
    if (!ctxSheet) return null;
    const lastRow = ctxSheet.getLastRow();
    if (lastRow < 2) return null;

    const nowMs = Date.now();
    const rows = ctxSheet.getRange(2, 1, lastRow - 1, 3).getValues();
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === submissionId) {
        const ts = Number(rows[i][2]);
        if (isFinite(ts) && ts > 0 && (nowMs - ts) > AI_CONTEXT_RETENTION_MS) {
          return null;
        }
        return rows[i][1] ? JSON.parse(String(rows[i][1])) : null;
      }
    }
    return null;
  } catch (e) {
    console.warn('Không đọc được ngữ cảnh AI từ sheet AI_NguCanh:', e);
    return null;
  }
}

function deleteAiContext(ss, submissionId) {
  try {
    CacheService.getScriptCache().remove('ai_ctx_' + submissionId);
  } catch (e) {
    // Bỏ qua
  }
  try {
    if (!ss) return;
    const ctxSheet = ss.getSheetByName(SHEET_AI_CONTEXT);
    if (!ctxSheet) return;
    const lastRow = ctxSheet.getLastRow();
    if (lastRow < 2) return;
    const ids = ctxSheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = ids.length - 1; i >= 0; i--) {
      if (String(ids[i][0]).trim() === submissionId) {
        ctxSheet.deleteRow(i + 2);
      }
    }
    cleanupOldAiContextRows(ctxSheet);
  } catch (e) {
    console.warn('Không xóa được ngữ cảnh AI khỏi sheet AI_NguCanh:', e);
  }
}

function readAiGradingFromRow(logSheet, rowIdx, autoMaxScore, essayMaxScore) {
  const row = logSheet.getRange(rowIdx, 1, 1, Math.max(logSheet.getLastColumn(), 16)).getValues()[0];
  const autoScore = Number(row[4]) || 0;
  const colIScore = row[8];
  const colNScore = row[13];
  const colLFeedback = String(row[11] || '').replace(/^'/, '');

  if (colLFeedback.indexOf('[AI gợi ý]') !== 0) {
    return null;
  }

  const feedback = colLFeedback.replace(/^\[AI gợi ý\]\s*\n?/, '').trim();
  const rawAiScore = (colNScore !== '' && colNScore !== null && colNScore !== undefined && isFinite(Number(colNScore)))
    ? colNScore
    : colIScore;
  const essayScore = roundScore(Number(rawAiScore) || 0);
  const parsedQuestions = [];
  let sumMaxFromLines = 0;

  feedback.split('\n').forEach(function (line) {
    const m = line.match(/^Câu\s+(\d+)\s*\(([\d.,]+)\s*\/\s*([\d.,]+)\s*đ\)\s*:\s*(.*)$/);
    if (m) {
      const qMax = Number(m[3].replace(',', '.')) || 0;
      sumMaxFromLines += qMax;
      parsedQuestions.push({
        no: Number(m[1]),
        score: Number(m[2].replace(',', '.')) || 0,
        maxScore: roundScore(qMax),
        comment: m[4].trim()
      });
    }
  });

  const effectiveEssayMax = roundScore(essayMaxScore > 0 ? essayMaxScore : sumMaxFromLines);
  const effectiveAutoMax = roundScore(autoMaxScore > 0 ? autoMaxScore : autoScore);

  return {
    enabled: true,
    status: 'ok',
    essayScore: essayScore,
    essayMaxScore: effectiveEssayMax,
    totalScore: roundScore(autoScore + essayScore),
    totalMaxScore: roundScore(effectiveAutoMax + effectiveEssayMax),
    feedback: feedback,
    questions: parsedQuestions
  };
}

/**
 * Đọc lại ảnh bài làm từ Google Drive dựa trên link/ID đã lưu ở cột H
 */
function loadImagesFromDriveLinks(imageLinksText) {
  const raw = String(imageLinksText || '').trim();
  if (!raw) return [];

  const lines = raw.split(/\r?\n/);
  const result = [];

  for (let i = 0; i < lines.length && result.length < MAX_AI_IMAGES; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const qMatch = line.match(/Câu\s+(\d+)/i);
    const idxMatch = line.match(/ảnh\s+(\d+)/i);
    const idTagMatch = line.match(/\[id:([a-zA-Z0-9_-]+)\]/i);
    const urlPathMatch = line.match(/\/d\/([a-zA-Z0-9_-]+)/);
    const urlQueryMatch = line.match(/[?&]id=([a-zA-Z0-9_-]+)/);

    const fileId = (idTagMatch && idTagMatch[1]) || (urlPathMatch && urlPathMatch[1]) || (urlQueryMatch && urlQueryMatch[1]);
    if (!fileId) continue;

    try {
      const file = DriveApp.getFileById(fileId);
      const blob = file.getBlob();
      const mimeType = blob.getContentType() || 'image/jpeg';
      const base64 = Utilities.base64Encode(blob.getBytes());
      result.push({
        questionNo: qMatch ? Number(qMatch[1]) : 0,
        index: idxMatch ? Number(idxMatch[1]) : (result.length + 1),
        dataUrl: 'data:' + mimeType + ';base64,' + base64
      });
    } catch (err) {
      console.warn('Không đọc được ảnh Drive ID ' + fileId + ':', err);
    }
  }

  return result;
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

function isModelCached404(modelName) {
  try {
    return Boolean(CacheService.getScriptCache().get('gemini_404_' + modelName));
  } catch (e) {
    return false;
  }
}

function markModelCached404(modelName) {
  try {
    CacheService.getScriptCache().put('gemini_404_' + modelName, '1', MODEL_404_CACHE_TTL_SEC);
  } catch (e) {
    // Bỏ qua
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
  const isUni = String(payload.grade) === 'dai-hoc';
  const gradeLabel = isUni ? 'Đại học' : 'Lớp ' + (Number(payload.grade) || 5);

  const promptLines = [
    isUni
      ? 'Bạn là giảng viên Toán đại học tại Việt Nam (Đại học).'
      : `Bạn là giáo viên Toán tiểu học/THCS/THPT tại Việt Nam (${gradeLabel}).`,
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
  const configuredModels = getGeminiModels();
  const activeModels = configuredModels.filter(function (m) { return !isModelCached404(m); });
  const modelsToTry = activeModels.length > 0 ? activeModels : configuredModels;

  let usedModel = '';
  let candidateText = '';
  let lastStatusCode = 0;
  let lastRawResp = '';
  const attemptErrors = [];

  for (let m = 0; m < modelsToTry.length; m++) {
    const modelName = modelsToTry[m];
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
      markModelCached404(modelName);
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
      console.info('AI chấm tự luận thành công với model: ' + usedModel);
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

function formatLogHeaderCell(logSheet, colIndex, title, width) {
  logSheet.getRange(1, colIndex).setValue(title)
    .setFontWeight('bold')
    .setBackground('#1d4ed8')
    .setFontColor('#ffffff')
    .setVerticalAlignment('middle')
    .setWrap(true);
  if (width) {
    logSheet.setColumnWidth(colIndex, width);
  }
}

function ensureExtraLogColumns(logSheet) {
  const prevLastCol = logSheet.getLastColumn();
  if (prevLastCol < 12) {
    formatLogHeaderCell(logSheet, 12, 'Nhận xét (AI / GV)', 320);
  }
  if (prevLastCol < 13) {
    formatLogHeaderCell(logSheet, 13, 'Khối lớp', 95);
  }
  if (prevLastCol < 14) {
    formatLogHeaderCell(logSheet, 14, 'Điểm tự luận AI gợi ý', 135);
  }
  if (prevLastCol < 15) {
    formatLogHeaderCell(logSheet, 15, 'Trạng thái chấm', 145);
  }
  if (prevLastCol < 16) {
    formatLogHeaderCell(logSheet, 16, 'Tên chuẩn hóa (kỹ thuật)', 150);
    if (typeof logSheet.hideColumns === 'function') {
      logSheet.hideColumns(16);
    }
    const lastRow = logSheet.getLastRow();
    if (lastRow >= 2) {
      const names = logSheet.getRange(2, 2, lastRow - 1, 1).getValues();
      const normValues = names.map(function (r) {
        return [normalizeStudentCompareKey(r[0])];
      });
      logSheet.getRange(2, 16, normValues.length, 1).setValues(normValues);
    }
  }
}

/**
 * Khởi tạo và định dạng các sheet: NhatKy_LamBai, TienDo_HocSinh và ThongKe_GiaoVien.
 * Giáo viên chạy hàm này 1 lần đầu tiên trong Apps Script Editor để cấp quyền và tạo bảng.
 */
function setupSheets(options) {
  const opts = options || {};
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
    'Khối lớp',
    'Điểm tự luận AI gợi ý',
    'Trạng thái chấm',
    'Tên chuẩn hóa (kỹ thuật)'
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

  const logWidths = [155, 180, 95, 110, 110, 260, 280, 260, 120, 100, 160, 320, 95, 135, 145, 150];
  logWidths.forEach(function (w, idx) {
    logSheet.setColumnWidth(idx + 1, w);
  });

  // Bật wrap text cho các cột nội dung dài và ẩn cột kỹ thuật K (11), P (16)
  logSheet.getRange('F:H').setWrap(true);
  logSheet.getRange('L:L').setWrap(true);
  if (typeof logSheet.hideColumns === 'function') {
    logSheet.hideColumns(11);
    logSheet.hideColumns(16);
  }

  // --- 2. Sheet TienDo_HocSinh ---
  let progressSheet = ss.getSheetByName(SHEET_PROGRESS);
  if (!progressSheet) {
    progressSheet = ss.insertSheet(SHEET_PROGRESS);
  }

  const progressLastRow = progressSheet.getLastRow();
  const colBHeader = progressSheet.getLastColumn() >= 2
    ? String(progressSheet.getRange(1, 2).getValues()[0][0] || '').trim().toLowerCase()
    : '';

  if (progressLastRow >= 2 && colBHeader !== 'khối lớp') {
    if (!opts.skipStats) {
      rebuildProgressSheet(ss);
    }
  } else {
    formatProgressBaseHeaders(progressSheet);
  }

  // --- 3. Sheet ThongKe_GiaoVien (chỉ chạy khi setup/thống kê thủ công, không chạy trong doPost) ---
  if (!opts.skipStats) {
    setupTeacherStatsSheet(ss);
  }
}

function formatProgressBaseHeaders(progressSheet) {
  const progressBaseHeaders = [
    'Tên học sinh',
    'Khối lớp',
    'Số đề đã hoàn thành',
    'Điểm TB Trắc nghiệm',
    'Điểm TB Tổng'
  ];

  progressSheet.getRange(1, 1, 1, progressBaseHeaders.length).setValues([progressBaseHeaders]);
  progressSheet.setFrozenRows(1);
  if (typeof progressSheet.setFrozenColumns === 'function') {
    progressSheet.setFrozenColumns(2);
  }
  progressSheet.getRange(1, 1, 1, Math.max(progressSheet.getLastColumn(), progressBaseHeaders.length))
    .setFontWeight('bold')
    .setBackground('#0f766e')
    .setFontColor('#ffffff')
    .setVerticalAlignment('middle')
    .setWrap(true);
  progressSheet.setRowHeight(1, 36);

  progressSheet.setColumnWidth(1, 190);
  progressSheet.setColumnWidth(2, 95);
  progressSheet.setColumnWidth(3, 130);
  progressSheet.setColumnWidth(4, 135);
  progressSheet.setColumnWidth(5, 120);
}

/**
 * Tìm số dòng (1-indexed) theo submissionId ở cột K của NhatKy_LamBai (-1 nếu chưa có)
 */
function findSubmissionRowIndex(logSheet, submissionId) {
  const lastRow = logSheet.getLastRow();
  if (lastRow < 2) return -1;

  const idValues = logSheet.getRange(2, 11, lastRow - 1, 1).getValues();
  for (let i = 0; i < idValues.length; i++) {
    if (String(idValues[i][0]).trim() === submissionId) {
      return i + 2;
    }
  }
  return -1;
}

/**
 * Kiểm tra submissionId đã tồn tại ở cột K của NhatKy_LamBai chưa
 */
function isDuplicateSubmission(logSheet, submissionId) {
  return findSubmissionRowIndex(logSheet, submissionId) !== -1;
}

/**
 * Lưu mảng ảnh Base64 lên Google Drive và trả về { links, fileIds }
 */
function saveEssayImagesToDrive(images, examId, studentName, fileTimeStamp) {
  if (!Array.isArray(images) || images.length === 0) {
    return { links: [], fileIds: [] };
  }

  const driveFolderId = extractGoogleId(DRIVE_FOLDER_ID);
  if (!driveFolderId) {
    throw new Error('Chưa cấu hình DRIVE_FOLDER_ID trong Code.gs.');
  }

  const folder = DriveApp.getFolderById(driveFolderId);
  const slugName = toSlug(studentName);
  const safeExam = toSlug(examId);
  const links = [];
  const fileIds = [];

  for (let i = 0; i < images.length; i++) {
    const item = images[i];
    if (!item || !item.dataUrl) continue;

    const match = String(item.dataUrl).match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
    const mimeType = match ? match[1].toLowerCase() : 'image/jpeg';
    const base64Data = (match ? match[2] : String(item.dataUrl).replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '')).replace(/\s+/g, '');
    if (!base64Data) continue;

    let ext = 'jpg';
    if (mimeType.indexOf('png') !== -1) ext = 'png';
    else if (mimeType.indexOf('webp') !== -1) ext = 'webp';
    else if (mimeType.indexOf('gif') !== -1) ext = 'gif';

    const questionNo = item.questionNo || 0;
    const indexInQuestion = item.index || (i + 1);
    const fileName = `${safeExam}_${slugName}_${fileTimeStamp}_cau${questionNo}_${indexInQuestion}.${ext}`;

    const bytes = Utilities.base64Decode(base64Data);
    const blob = Utilities.newBlob(bytes, mimeType, fileName);
    const file = folder.createFile(blob);
    const fileId = file.getId();
    fileIds.push(fileId);
    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (shareErr) {
      console.warn('Không set được quyền chia sẻ link Drive:', shareErr);
    }
    links.push(`Câu ${questionNo} (ảnh ${indexInQuestion}): ${file.getUrl()} [id:${fileId}]`);
  }

  return { links: links, fileIds: fileIds };
}

/**
 * Xóa (chuyển vào thùng rác) các file Drive vừa upload nếu phát hiện bài nộp trùng sau khi giữ khóa
 */
function trashDriveFilesSafe(fileIds) {
  if (!Array.isArray(fileIds) || fileIds.length === 0) return;
  for (let i = 0; i < fileIds.length; i++) {
    const fileId = fileIds[i];
    if (!fileId) continue;
    try {
      DriveApp.getFileById(fileId).setTrashed(true);
    } catch (err) {
      console.warn('Không xóa được ảnh Drive trùng ID ' + fileId + ':', err);
    }
  }
}

function getBoundedLogEndRow(logSheet) {
  const lastRow = logSheet && typeof logSheet.getLastRow === 'function' ? logSheet.getLastRow() : 2;
  const targetEndRow = Math.ceil(Math.max(lastRow + 100, LOG_FORMULA_ROW_CHUNK) / LOG_FORMULA_ROW_CHUNK) * LOG_FORMULA_ROW_CHUNK;
  if (logSheet && typeof logSheet.getMaxRows === 'function' && typeof logSheet.insertRowsAfter === 'function') {
    const maxRows = logSheet.getMaxRows();
    if (maxRows < targetEndRow) {
      try {
        logSheet.insertRowsAfter(maxRows, targetEndRow - maxRows);
      } catch (e) {
        console.warn('Không mở rộng thêm dòng trống trên NhatKy_LamBai:', e);
      }
    }
  }
  return targetEndRow;
}

function escapeFormulaString(str) {
  return String(str || '').replace(/"/g, '""');
}

function hasVietnameseDiacritics(str) {
  const raw = String(str || '');
  return raw !== raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
}

function extractGradeFromFormula(formula) {
  const m = String(formula || '').match(/\$M\$2:\$M\d+[=;,]\s*"([^"]+)"/);
  return m ? m[1] : '';
}

function extractEndRowFromFormula(formula) {
  const m = String(formula || '').match(/\$[A-Z]+\$2:\$[A-Z]+(\d+)/);
  return m ? Number(m[1]) : 0;
}

function buildRowMetaListForProgress(progressSheet, hasGradeCol, lastRow, fallbackGrade) {
  const metas = [];
  if (lastRow < 2) return metas;

  const colCount = hasGradeCol ? 2 : 1;
  const values = progressSheet.getRange(2, 1, lastRow - 1, colCount).getValues();
  let formulaValues = null;
  if (!hasGradeCol) {
    const completedRange = progressSheet.getRange(2, 2, lastRow - 1, 1);
    if (typeof completedRange.getFormulas === 'function') {
      formulaValues = completedRange.getFormulas();
    }
  }

  for (let r = 0; r < values.length; r++) {
    const rowName = String(values[r][0] || '').trim();
    const rowGrade = hasGradeCol
      ? String(values[r][1] || '').trim()
      : (formulaValues ? extractGradeFromFormula(formulaValues[r][0]) : '');
    metas.push({
      rowIndex: r + 2,
      name: rowName,
      normName: normalizeStudentCompareKey(rowName),
      gradeLabel: rowGrade || fallbackGrade || '',
      hasExplicitGrade: Boolean(rowGrade)
    });
  }
  return metas;
}

/**
 * Cập nhật sheet TienDo_HocSinh:
 * - Khóa ghép = khối lớp + tên đã chuẩn hóa (bỏ dấu, hạ chữ thường).
 * - Công thức dùng vùng giới hạn và lọc theo cột Khối lớp (cột M) + tên chuẩn hóa (cột P).
 */
function updateProgressSheet(progressSheet, studentName, examId, gradeLabel, logSheet) {
  const safeGrade = String(gradeLabel || 'Lớp 5').trim();
  const normStudentName = normalizeStudentCompareKey(studentName);
  const targetCompositeKey = buildStudentCompositeKey(safeGrade, studentName);
  const endRow = getBoundedLogEndRow(logSheet);

  let lastRow = progressSheet.getLastRow();
  const headerProbe = progressSheet.getRange(1, 1, 1, Math.max(progressSheet.getLastColumn(), 5)).getValues()[0];
  const hasGradeCol = String(headerProbe[1] || '').trim().toLowerCase() === 'khối lớp';
  const baseColCount = hasGradeCol ? 5 : 4;
  const completedCol = hasGradeCol ? 3 : 2;
  const avgMcqCol = hasGradeCol ? 4 : 3;
  const avgTotalCol = hasGradeCol ? 5 : 4;
  let lastCol = Math.max(progressSheet.getLastColumn(), baseColCount);

  // 1. Tìm hoặc thêm cột mã đề
  const headerValues = progressSheet.getRange(1, 1, 1, lastCol).getValues()[0];
  let examColIndex = -1;
  for (let c = baseColCount; c < headerValues.length; c++) {
    if (String(headerValues[c]).trim().toLowerCase() === String(examId || '').trim().toLowerCase()) {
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

  // 2. Tìm học sinh theo khóa (khối lớp + tên bỏ dấu hạ chữ thường)
  const rowMetas = buildRowMetaListForProgress(progressSheet, hasGradeCol, lastRow, safeGrade);
  let matchedMeta = null;

  for (let i = 0; i < rowMetas.length; i++) {
    const meta = rowMetas[i];
    if (hasGradeCol || meta.hasExplicitGrade) {
      if (buildStudentCompositeKey(meta.gradeLabel, meta.name) === targetCompositeKey) {
        matchedMeta = meta;
        break;
      }
    } else if (meta.normName === normStudentName) {
      // Dòng cũ trước Giai đoạn 3 (chưa có Khối lớp trong công thức)
      matchedMeta = meta;
      break;
    }
  }

  let studentRowIndex = matchedMeta ? matchedMeta.rowIndex : -1;

  // Nếu dòng hiện có đang là tên không dấu mà lần nộp mới có dấu -> giữ tên hiển thị có dấu
  if (matchedMeta && !hasVietnameseDiacritics(matchedMeta.name) && hasVietnameseDiacritics(studentName)) {
    matchedMeta.name = studentName;
    progressSheet.getRange(studentRowIndex, 1).setValue(studentName);
  }

  // Nếu là dòng cũ chưa có lọc Khối lớp/vùng giới hạn, hoặc khi mốc endRow tăng qua bội số 1000 -> cập nhật lại công thức
  if (matchedMeta && (!hasGradeCol && !matchedMeta.hasExplicitGrade)) {
    const gradeCrit = '"' + escapeFormulaString(safeGrade) + '"';
    progressSheet.getRange(studentRowIndex, completedCol).setValue(
      buildCompletedCountFormula(studentRowIndex, gradeCrit, normStudentName, endRow)
    );
    progressSheet.getRange(studentRowIndex, avgMcqCol).setValue(
      buildAvgMcqFormula(studentRowIndex, gradeCrit, normStudentName, endRow)
    );
    progressSheet.getRange(studentRowIndex, avgTotalCol).setValue(
      buildAvgTotalFormula(studentRowIndex, gradeCrit, normStudentName, endRow)
    );
    for (let c = baseColCount + 1; c <= lastCol; c++) {
      const colLetter = columnToLetter(c);
      progressSheet.getRange(studentRowIndex, c).setValue(
        buildExamScoreFormula(studentRowIndex, colLetter, gradeCrit, normStudentName, endRow)
      );
    }
    matchedMeta.gradeLabel = safeGrade;
    matchedMeta.hasExplicitGrade = true;
  }

  // Nếu tổng số dòng NhatKy_LamBai vượt mốc endRow cũ của TienDo_HocSinh -> nâng endRow cho các dòng hiện có
  if (lastRow >= 2 && rowMetas.length > 0) {
    const sampleRange = progressSheet.getRange(2, completedCol, 1, 1);
    const sampleFormula = typeof sampleRange.getFormulas === 'function'
      ? sampleRange.getFormulas()[0][0]
      : String(sampleRange.getValues()[0][0] || '');
    const currentFormulaEndRow = extractEndRowFromFormula(sampleFormula);
    if (currentFormulaEndRow > 0 && currentFormulaEndRow < endRow) {
      refreshProgressFormulaEndRows(progressSheet, rowMetas, hasGradeCol, baseColCount, lastCol, endRow);
    }
  }

  // Nếu là học sinh mới -> thêm dòng mới với đủ công thức
  if (studentRowIndex === -1) {
    studentRowIndex = lastRow + 1;
    lastRow = studentRowIndex;
    const gradeCrit = hasGradeCol ? '$B' + studentRowIndex : '"' + escapeFormulaString(safeGrade) + '"';

    const newRow = hasGradeCol
      ? [
        studentName,
        safeGrade,
        buildCompletedCountFormula(studentRowIndex, gradeCrit, normStudentName, endRow),
        buildAvgMcqFormula(studentRowIndex, gradeCrit, normStudentName, endRow),
        buildAvgTotalFormula(studentRowIndex, gradeCrit, normStudentName, endRow)
      ]
      : [
        studentName,
        buildCompletedCountFormula(studentRowIndex, gradeCrit, normStudentName, endRow),
        buildAvgMcqFormula(studentRowIndex, gradeCrit, normStudentName, endRow),
        buildAvgTotalFormula(studentRowIndex, gradeCrit, normStudentName, endRow)
      ];

    for (let c = baseColCount + 1; c <= lastCol; c++) {
      const colLetter = columnToLetter(c);
      newRow.push(buildExamScoreFormula(studentRowIndex, colLetter, gradeCrit, normStudentName, endRow));
    }

    progressSheet.getRange(studentRowIndex, 1, 1, newRow.length).setValues([newRow]);
    progressSheet.getRange(studentRowIndex, completedCol).setNumberFormat('0');
    progressSheet.getRange(studentRowIndex, avgMcqCol, 1, lastCol - avgMcqCol + 1).setNumberFormat('0.00');

    rowMetas.push({
      rowIndex: studentRowIndex,
      name: studentName,
      normName: normStudentName,
      gradeLabel: safeGrade,
      hasExplicitGrade: true
    });
  }

  // 3. Nếu vừa thêm cột mã đề mới -> điền công thức MAXIFS (vùng giới hạn + lọc Khối lớp M + tên P) cho toàn bộ học sinh
  if (addedNewExamCol && lastRow >= 2) {
    const colLetter = columnToLetter(examColIndex);
    const formulas = [];
    for (let i = 0; i < rowMetas.length; i++) {
      const m = rowMetas[i];
      const gradeCrit = hasGradeCol ? '$B' + m.rowIndex : '"' + escapeFormulaString(m.gradeLabel || safeGrade) + '"';
      formulas.push([buildExamScoreFormula(m.rowIndex, colLetter, gradeCrit, m.normName, endRow)]);
    }
    if (formulas.length > 0) {
      const colRange = progressSheet.getRange(2, examColIndex, formulas.length, 1);
      colRange.setValues(formulas);
      colRange.setNumberFormat('0.00');
    }
  }
}

function refreshProgressFormulaEndRows(progressSheet, rowMetas, hasGradeCol, baseColCount, lastCol, endRow) {
  const completedCol = hasGradeCol ? 3 : 2;
  const width = lastCol - completedCol + 1;
  if (width <= 0 || rowMetas.length === 0) return;

  const matrix = [];
  for (let i = 0; i < rowMetas.length; i++) {
    const m = rowMetas[i];
    const gradeCrit = hasGradeCol ? '$B' + m.rowIndex : '"' + escapeFormulaString(m.gradeLabel) + '"';
    const rowFormulas = [
      buildCompletedCountFormula(m.rowIndex, gradeCrit, m.normName, endRow),
      buildAvgMcqFormula(m.rowIndex, gradeCrit, m.normName, endRow),
      buildAvgTotalFormula(m.rowIndex, gradeCrit, m.normName, endRow)
    ];
    for (let c = baseColCount + 1; c <= lastCol; c++) {
      rowFormulas.push(buildExamScoreFormula(m.rowIndex, columnToLetter(c), gradeCrit, m.normName, endRow));
    }
    matrix.push(rowFormulas);
  }
  progressSheet.getRange(2, completedCol, matrix.length, width).setValues(matrix);
}

function buildCompletedCountFormula(row, gradeCriterion, normStudentName, endRow) {
  const limit = endRow || LOG_FORMULA_ROW_CHUNK;
  const nameCrit = '"' + escapeFormulaString(normStudentName) + '"';
  return `=IF($A${row}="";"";IFERROR(COUNTA(UNIQUE(FILTER(${SHEET_LOG}!$C$2:$C${limit}; ${SHEET_LOG}!$P$2:$P${limit}=${nameCrit}; ${SHEET_LOG}!$M$2:$M${limit}=${gradeCriterion}))); 0))`;
}

function buildAvgMcqFormula(row, gradeCriterion, normStudentName, endRow) {
  const limit = endRow || LOG_FORMULA_ROW_CHUNK;
  const nameCrit = '"' + escapeFormulaString(normStudentName) + '"';
  return `=IF($A${row}="";"";IFERROR(AVERAGEIFS(${SHEET_LOG}!$E$2:$E${limit}; ${SHEET_LOG}!$P$2:$P${limit}; ${nameCrit}; ${SHEET_LOG}!$M$2:$M${limit}; ${gradeCriterion}); ""))`;
}

function buildAvgTotalFormula(row, gradeCriterion, normStudentName, endRow) {
  const limit = endRow || LOG_FORMULA_ROW_CHUNK;
  const nameCrit = '"' + escapeFormulaString(normStudentName) + '"';
  return `=IF($A${row}="";"";IFERROR(AVERAGEIFS(${SHEET_LOG}!$J$2:$J${limit}; ${SHEET_LOG}!$P$2:$P${limit}; ${nameCrit}; ${SHEET_LOG}!$M$2:$M${limit}; ${gradeCriterion}); ""))`;
}

function buildExamScoreFormula(row, colLetter, gradeCriterion, normStudentName, endRow) {
  const limit = endRow || LOG_FORMULA_ROW_CHUNK;
  const nameCrit = '"' + escapeFormulaString(normStudentName) + '"';
  return `=IF($A${row}="";"";IFERROR(MAXIFS(${SHEET_LOG}!$J$2:$J${limit}; ${SHEET_LOG}!$P$2:$P${limit}; ${nameCrit}; ${SHEET_LOG}!$M$2:$M${limit}; ${gradeCriterion}; ${SHEET_LOG}!$C$2:$C${limit}; ${colLetter}$1); ""))`;
}

/**
 * Dựng lại toàn bộ sheet TienDo_HocSinh từ dữ liệu thực tế trong NhatKy_LamBai:
 * - Gộp "Nguyễn An" và "Nguyen An" cùng khối thành 1 dòng.
 * - Tách riêng 2 học sinh trùng tên ở 2 khối lớp khác nhau.
 * - Ghi đầy đủ công thức vùng giới hạn và cột Khối lớp (cột B).
 */
function rebuildProgressSheet(optSs) {
  const ss = optSs || SpreadsheetApp.openById(extractGoogleId(SPREADSHEET_ID));
  const logSheet = ss.getSheetByName(SHEET_LOG);
  let progressSheet = ss.getSheetByName(SHEET_PROGRESS);
  if (!progressSheet) {
    progressSheet = ss.insertSheet(SHEET_PROGRESS);
  }

  if (typeof progressSheet.clearContents === 'function') {
    progressSheet.clearContents();
  }
  formatProgressBaseHeaders(progressSheet);

  if (!logSheet || logSheet.getLastRow() < 2) {
    return { studentCount: 0, examCount: 0 };
  }

  ensureExtraLogColumns(logSheet);
  const logLastRow = logSheet.getLastRow();
  const logRows = logSheet.getRange(2, 1, logLastRow - 1, Math.max(logSheet.getLastColumn(), 16)).getValues();

  const examIds = [];
  const examSeen = {};
  const students = [];
  const studentMap = {};

  for (let i = 0; i < logRows.length; i++) {
    const row = logRows[i];
    const studentName = normalizeName(String(row[1] || '').replace(/^'/, ''));
    const examId = String(row[2] || '').replace(/^'/, '').trim();
    const gradeLabel = String(row[12] || 'Lớp 5').trim() || 'Lớp 5';
    if (!studentName || !examId) continue;

    const examKey = examId.toLowerCase();
    if (!examSeen[examKey]) {
      examSeen[examKey] = true;
      examIds.push(examId);
    }

    const compositeKey = buildStudentCompositeKey(gradeLabel, studentName);
    if (!studentMap[compositeKey]) {
      studentMap[compositeKey] = {
        key: compositeKey,
        displayName: studentName,
        normName: normalizeStudentCompareKey(studentName),
        gradeLabel: gradeLabel
      };
      students.push(studentMap[compositeKey]);
    } else if (!hasVietnameseDiacritics(studentMap[compositeKey].displayName) && hasVietnameseDiacritics(studentName)) {
      studentMap[compositeKey].displayName = studentName;
    }
  }

  // Ghi header các cột mã đề từ cột F (cột 6)
  for (let e = 0; e < examIds.length; e++) {
    const colIdx = 6 + e;
    const headerCell = progressSheet.getRange(1, colIdx);
    headerCell.setValue(examIds[e])
      .setFontWeight('bold')
      .setBackground('#0f766e')
      .setFontColor('#ffffff')
      .setVerticalAlignment('middle')
      .setHorizontalAlignment('center');
    progressSheet.setColumnWidth(colIdx, 95);
  }

  if (students.length === 0) {
    return { studentCount: 0, examCount: examIds.length };
  }

  students.sort(function (a, b) {
    const gCmp = a.gradeLabel.localeCompare(b.gradeLabel, 'vi');
    if (gCmp !== 0) return gCmp;
    return a.displayName.localeCompare(b.displayName, 'vi');
  });

  const endRow = getBoundedLogEndRow(logSheet);
  const totalCols = 5 + examIds.length;
  const matrix = [];

  for (let s = 0; s < students.length; s++) {
    const st = students[s];
    const rowIdx = s + 2;
    const gradeCrit = '$B' + rowIdx;
    const rowArr = [
      st.displayName,
      st.gradeLabel,
      buildCompletedCountFormula(rowIdx, gradeCrit, st.normName, endRow),
      buildAvgMcqFormula(rowIdx, gradeCrit, st.normName, endRow),
      buildAvgTotalFormula(rowIdx, gradeCrit, st.normName, endRow)
    ];
    for (let e = 0; e < examIds.length; e++) {
      const colLetter = columnToLetter(6 + e);
      rowArr.push(buildExamScoreFormula(rowIdx, colLetter, gradeCrit, st.normName, endRow));
    }
    matrix.push(rowArr);
  }

  progressSheet.getRange(2, 1, matrix.length, totalCols).setValues(matrix);
  progressSheet.getRange(2, 3, matrix.length, 1).setNumberFormat('0');
  progressSheet.getRange(2, 4, matrix.length, totalCols - 3).setNumberFormat('0.00');

  return { studentCount: students.length, examCount: examIds.length };
}

/**
 * Hàm di trú chạy tay 1 lần cho Google Sheet cũ (an toàn, chạy nhiều lần vẫn giữ nguyên kết quả):
 * - Chuyển điểm AI cũ (nơi cột L bắt đầu bằng "[AI gợi ý]" và cột N đang trống) từ cột I sang cột N.
 * - Xóa cột I của các dòng AI đó để cột I chỉ dành riêng cho điểm giáo viên chốt.
 * - Cập nhật công thức cột J (= E + I), cột O (Trạng thái chấm), cột P (Tên chuẩn hóa).
 */
function migrateLegacyAiScoresToColumnN(optSs) {
  const ss = optSs || SpreadsheetApp.openById(extractGoogleId(SPREADSHEET_ID));
  const logSheet = ss.getSheetByName(SHEET_LOG);
  if (!logSheet) {
    return { totalRows: 0, migratedAiCount: 0, updatedFormulaCount: 0 };
  }

  ensureExtraLogColumns(logSheet);
  const lastRow = logSheet.getLastRow();
  if (lastRow < 2) {
    return { totalRows: 0, migratedAiCount: 0, updatedFormulaCount: 0 };
  }

  // Đổi tiêu đề cột I thành "Điểm Tự luận (GV chấm)" cho rõ ràng
  formatLogHeaderCell(logSheet, 9, 'Điểm Tự luận (GV chấm)', 120);

  const numRows = lastRow - 1;
  const values = logSheet.getRange(2, 1, numRows, 16).getValues();
  let migratedAiCount = 0;
  let updatedFormulaCount = 0;

  for (let i = 0; i < values.length; i++) {
    const rowIdx = i + 2;
    const row = values[i];
    if (!row[0] && !row[1] && !row[10]) continue;

    const colIScore = row[8];
    const colNScore = row[13];
    const colLFeedback = String(row[11] || '').replace(/^'/, '');

    const hasAiPrefix = colLFeedback.indexOf('[AI gợi ý]') === 0;
    const colNEmpty = colNScore === '' || colNScore === null || colNScore === undefined;
    const colINumeric = colIScore !== '' && colIScore !== null && colIScore !== undefined && isFinite(Number(colIScore));

    if (hasAiPrefix && colNEmpty && colINumeric) {
      logSheet.getRange(rowIdx, 14).setValue(roundScore(Number(colIScore))).setNumberFormat('0.00');
      logSheet.getRange(rowIdx, 9).setValue('').setNumberFormat('0.00');
      migratedAiCount++;
    }

    const totalFormula = `=IF($A${rowIdx}="";"";E${rowIdx}+IF(I${rowIdx}="";0;I${rowIdx}))`;
    const statusFormula = `=IF($A${rowIdx}="";"";IF(I${rowIdx}<>"";"GV đã chấm";IF(OR(N${rowIdx}<>"";G${rowIdx}<>"";H${rowIdx}<>"";ISNUMBER(SEARCH("[AI";L${rowIdx})));"Chưa chấm tự luận";"Chỉ trắc nghiệm")))`;
    logSheet.getRange(rowIdx, 10).setValue(totalFormula).setNumberFormat('0.00');
    logSheet.getRange(rowIdx, 15).setValue(statusFormula);
    logSheet.getRange(rowIdx, 16).setValue(normalizeStudentCompareKey(row[1]));
    updatedFormulaCount++;
  }

  SpreadsheetApp.flush();
  return {
    totalRows: numRows,
    migratedAiCount: migratedAiCount,
    updatedFormulaCount: updatedFormulaCount
  };
}

/**
 * Hàm chạy tay 1 lần để nâng cấp trọn vẹn Google Sheet đang chạy lên Giai đoạn 3:
 * 1) Tách điểm AI sang cột N, giữ cột I cho GV chốt.
 * 2) Dựng lại TienDo_HocSinh với Khối lớp + gộp tên không dấu/có dấu.
 * 3) Tạo và cập nhật sheet ThongKe_GiaoVien.
 */
function migrateStage3Gradebook() {
  const ss = SpreadsheetApp.openById(extractGoogleId(SPREADSHEET_ID));
  const aiResult = migrateLegacyAiScoresToColumnN(ss);
  const progressResult = rebuildProgressSheet(ss);
  const statsResult = refreshTeacherStats(ss);
  const summary = {
    aiMigration: aiResult,
    progressRebuild: progressResult,
    teacherStats: statsResult
  };
  console.log('Hoàn tất nâng cấp Giai đoạn 3:', JSON.stringify(summary));
  return summary;
}

/**
 * Tạo (nếu chưa có) và cập nhật sheet ThongKe_GiaoVien.
 */
function setupTeacherStatsSheet(optSs) {
  return refreshTeacherStats(optSs);
}

/**
 * Tổng hợp thống kê cho giáo viên vào sheet ThongKe_GiaoVien:
 * - Số lượt nộp, số học sinh làm, điểm TB trắc nghiệm & tổng, số bài chưa chấm tự luận theo từng mã đề.
 * - Danh sách học sinh chưa nộp bài trong 7 ngày gần đây.
 * Lưu ý: Hàm này chạy độc lập (chạy tay hoặc qua Time-driven trigger), không chạy trong doPost để giữ an toàn tuyệt đối cho luồng nộp bài.
 */
function refreshTeacherStats(optSs) {
  const ss = optSs || SpreadsheetApp.openById(extractGoogleId(SPREADSHEET_ID));
  const logSheet = ss.getSheetByName(SHEET_LOG);
  let statsSheet = ss.getSheetByName(SHEET_STATS);
  if (!statsSheet) {
    statsSheet = ss.insertSheet(SHEET_STATS);
  }

  if (typeof statsSheet.clearContents === 'function') {
    statsSheet.clearContents();
  }

  const now = new Date();
  const nowMs = now.getTime();
  const nowStr = Utilities.formatDate(now, TIMEZONE, 'dd/MM/yyyy HH:mm:ss');

  statsSheet.getRange(1, 1).setValue('THỐNG KÊ GIÁO VIÊN').setFontWeight('bold');
  statsSheet.getRange(2, 1).setValue('Cập nhật lần cuối: ' + nowStr);

  // Tiêu đề 2 bảng đặt cạnh nhau (cột H để trống làm khoảng cách)
  statsSheet.getRange(4, 1).setValue('THỐNG KÊ THEO MÃ ĐỀ').setFontWeight('bold');
  const examHeaders = ['Mã đề', 'Khối lớp', 'Số lượt nộp', 'Số HS đã làm', 'Điểm TB Trắc nghiệm', 'Điểm TB Tổng', 'Chưa chấm tự luận'];
  statsSheet.getRange(5, 1, 1, examHeaders.length).setValues([examHeaders])
    .setFontWeight('bold')
    .setBackground('#1d4ed8')
    .setFontColor('#ffffff')
    .setVerticalAlignment('middle')
    .setWrap(true);

  statsSheet.getRange(4, 9).setValue('HỌC SINH CHƯA NỘP BÀI TRONG ' + INACTIVE_DAYS_THRESHOLD + ' NGÀY QUA').setFontWeight('bold');
  const inactiveHeaders = ['Tên học sinh', 'Khối lớp', 'Tổng lượt đã nộp', 'Lần nộp gần nhất', 'Số ngày chưa nộp', 'Ghi chú'];
  statsSheet.getRange(5, 9, 1, inactiveHeaders.length).setValues([inactiveHeaders])
    .setFontWeight('bold')
    .setBackground('#b45309')
    .setFontColor('#ffffff')
    .setVerticalAlignment('middle')
    .setWrap(true);

  statsSheet.setFrozenRows(5);
  const colWidths = [130, 95, 105, 105, 130, 115, 125, 28, 180, 95, 120, 155, 120, 190];
  colWidths.forEach(function (w, idx) {
    statsSheet.setColumnWidth(idx + 1, w);
  });

  if (!logSheet || logSheet.getLastRow() < 2) {
    statsSheet.getRange(6, 1).setValue('Chưa có dữ liệu bài nộp.');
    statsSheet.getRange(6, 9).setValue('Chưa có dữ liệu học sinh.');
    return { examCount: 0, inactiveCount: 0, totalSubmissions: 0 };
  }

  const lastRow = logSheet.getLastRow();
  const rows = logSheet.getRange(2, 1, lastRow - 1, Math.max(logSheet.getLastColumn(), 16)).getValues();

  const examMap = {};
  const studentActivityMap = {};
  let totalSubmissions = 0;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const studentName = normalizeName(String(r[1] || '').replace(/^'/, ''));
    const examId = String(r[2] || '').replace(/^'/, '').trim();
    if (!studentName || !examId) continue;

    totalSubmissions++;
    const gradeLabel = String(r[12] || 'Lớp 5').trim() || 'Lớp 5';
    const mcqScore = isFinite(Number(r[4])) ? Number(r[4]) : 0;
    const teacherEssayRaw = r[8];
    const hasTeacherEssay = teacherEssayRaw !== '' && teacherEssayRaw !== null && teacherEssayRaw !== undefined && isFinite(Number(teacherEssayRaw));
    const totalScore = mcqScore + (hasTeacherEssay ? Number(teacherEssayRaw) : 0);

    const hasAiScore = r[13] !== '' && r[13] !== null && r[13] !== undefined;
    const hasEssayWork = Boolean(String(r[6] || '').trim() || String(r[7] || '').trim() || hasAiScore || String(r[11] || '').replace(/^'/, '').indexOf('[AI') === 0);
    const isUngradedEssay = !hasTeacherEssay && hasEssayWork;

    const studentCompositeKey = buildStudentCompositeKey(gradeLabel, studentName);

    // Thống kê theo mã đề
    const examKey = examId.toLowerCase();
    if (!examMap[examKey]) {
      examMap[examKey] = {
        examId: examId,
        gradeLabel: gradeLabel,
        submissions: 0,
        students: {},
        mcqSum: 0,
        totalSum: 0,
        ungradedEssayCount: 0
      };
    }
    const ex = examMap[examKey];
    ex.submissions++;
    ex.students[studentCompositeKey] = true;
    ex.mcqSum += mcqScore;
    ex.totalSum += totalScore;
    if (isUngradedEssay) {
      ex.ungradedEssayCount++;
    }

    // Thống kê lần nộp gần nhất của từng học sinh (theo khối + tên chuẩn hóa)
    const submitDate = parseSheetTimestamp(r[0]);
    const submitMs = submitDate ? submitDate.getTime() : 0;
    if (!studentActivityMap[studentCompositeKey]) {
      studentActivityMap[studentCompositeKey] = {
        displayName: studentName,
        gradeLabel: gradeLabel,
        submissions: 0,
        lastSubmitMs: 0,
        lastSubmitLabel: ''
      };
    }
    const st = studentActivityMap[studentCompositeKey];
    st.submissions++;
    if (!hasVietnameseDiacritics(st.displayName) && hasVietnameseDiacritics(studentName)) {
      st.displayName = studentName;
    }
    if (submitMs >= st.lastSubmitMs) {
      st.lastSubmitMs = submitMs;
      st.lastSubmitLabel = submitDate
        ? Utilities.formatDate(submitDate, TIMEZONE, 'dd/MM/yyyy HH:mm:ss')
        : String(r[0] || '');
    }
  }

  const examStatsRows = Object.keys(examMap)
    .map(function (k) { return examMap[k]; })
    .sort(function (a, b) {
      const gCmp = a.gradeLabel.localeCompare(b.gradeLabel, 'vi');
      if (gCmp !== 0) return gCmp;
      return a.examId.localeCompare(b.examId, 'vi');
    })
    .map(function (ex) {
      const uniqueStudents = Object.keys(ex.students).length;
      return [
        ex.examId,
        ex.gradeLabel,
        ex.submissions,
        uniqueStudents,
        roundScore(ex.mcqSum / ex.submissions),
        roundScore(ex.totalSum / ex.submissions),
        ex.ungradedEssayCount
      ];
    });

  if (examStatsRows.length > 0) {
    statsSheet.getRange(6, 1, examStatsRows.length, examHeaders.length).setValues(examStatsRows);
    statsSheet.getRange(6, 3, examStatsRows.length, 2).setNumberFormat('0');
    statsSheet.getRange(6, 5, examStatsRows.length, 2).setNumberFormat('0.00');
    statsSheet.getRange(6, 7, examStatsRows.length, 1).setNumberFormat('0');
  } else {
    statsSheet.getRange(6, 1).setValue('Chưa có dữ liệu bài nộp.');
  }

  const thresholdMs = INACTIVE_DAYS_THRESHOLD * 24 * 60 * 60 * 1000;
  const inactiveStudents = Object.keys(studentActivityMap)
    .map(function (k) { return studentActivityMap[k]; })
    .filter(function (st) {
      return st.lastSubmitMs > 0 && (nowMs - st.lastSubmitMs) > thresholdMs;
    })
    .sort(function (a, b) {
      return a.lastSubmitMs - b.lastSubmitMs;
    });

  if (inactiveStudents.length > 0) {
    const inactiveRows = inactiveStudents.map(function (st) {
      const daysAgo = Math.floor((nowMs - st.lastSubmitMs) / (24 * 60 * 60 * 1000));
      return [
        st.displayName,
        st.gradeLabel,
        st.submissions,
        st.lastSubmitLabel,
        daysAgo,
        'Cần nhắc ôn tập (> ' + INACTIVE_DAYS_THRESHOLD + ' ngày chưa nộp)'
      ];
    });
    statsSheet.getRange(6, 9, inactiveRows.length, inactiveHeaders.length).setValues(inactiveRows);
    statsSheet.getRange(6, 11, inactiveRows.length, 1).setNumberFormat('0');
    statsSheet.getRange(6, 13, inactiveRows.length, 1).setNumberFormat('0');
  } else {
    statsSheet.getRange(6, 9).setValue('Tất cả học sinh đã nộp bài trong ' + INACTIVE_DAYS_THRESHOLD + ' ngày qua.');
  }

  statsSheet.getRange(3, 1).setValue('Tổng lượt nộp: ' + totalSubmissions + ' | Số mã đề: ' + examStatsRows.length + ' | Học sinh quá ' + INACTIVE_DAYS_THRESHOLD + ' ngày chưa nộp: ' + inactiveStudents.length);
  SpreadsheetApp.flush();

  return {
    examCount: examStatsRows.length,
    inactiveCount: inactiveStudents.length,
    totalSubmissions: totalSubmissions
  };
}

function parseSheetTimestamp(val) {
  if (!val) return null;
  if (val instanceof Date && !isNaN(val.getTime())) {
    return val;
  }
  const str = String(val).trim();
  // Định dạng chuẩn dd/MM/yyyy HH:mm:ss (hoặc dd/MM/yyyy HH:mm)
  const m = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (m) {
    const day = Number(m[1]);
    const month = Number(m[2]) - 1;
    const year = Number(m[3]);
    const hour = Number(m[4] || 0);
    const min = Number(m[5] || 0);
    const sec = Number(m[6] || 0);
    const d = new Date(year, month, day, hour, min, sec);
    return isNaN(d.getTime()) ? null : d;
  }
  const parsed = new Date(str);
  return isNaN(parsed.getTime()) ? null : parsed;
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

function normalizeStudentCompareKey(str) {
  return String(str || '')
    .replace(/^'/, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function normalizeGradeKey(gradeLabel) {
  const raw = String(gradeLabel || '').trim();
  const match = raw.match(/(\d+)/);
  if (match) return 'lop-' + match[1];
  return normalizeStudentCompareKey(raw) || 'lop-5';
}

function buildStudentCompositeKey(gradeLabel, studentName) {
  return normalizeGradeKey(gradeLabel) + '|' + normalizeStudentCompareKey(studentName);
}

function normalizeCompareKey(str) {
  return normalizeStudentCompareKey(str);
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

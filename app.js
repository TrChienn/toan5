"use strict";

/**
 * === CẤU HÌNH TẬP TRUNG DUY NHẤT ===
 * Giáo viên chỉ cần cập nhật GAS_URL và SECRET_TOKEN khớp với file gas/Code.gs.
 */
const CONFIG = {
  GAS_URL:
    "https://script.google.com/macros/s/https://script.google.com/macros/s/AKfycbxWkAjI5YksRBPYXYaLMb_3-wMHstojwOhp413M_eDnGtJqYb2VvnCj0q7tefbym9R3hQ/exec/exec",
  SECRET_TOKEN: "TOAN5_HANOI_2026",
  DEFAULT_DURATION_MIN: 40,
  IMAGE_MAX_SIDE: 1280,
  IMAGE_QUALITY: 0.7,
  MAX_IMAGES_PER_QUESTION: 2,
  MAX_IMAGE_KB_AFTER_COMPRESS: 400,

  // Các ngưỡng kỹ thuật nội bộ (tập trung tại CONFIG, không rải trong code)
  MAX_RAW_IMAGE_MB: 15,
  MAX_TOTAL_PAYLOAD_BYTES: 6 * 1024 * 1024,
  FETCH_TIMEOUT_MS: 45000,
  RETRY_DELAYS_MS: [2000, 5000, 10000],
  DRAFT_DEBOUNCE_MS: 500,
  TIMER_TICK_MS: 300,
  TIMER_WARNING_SEC: 300,
  MIN_IMAGE_QUALITY: 0.4,
  IMAGE_QUALITY_STEP: 0.1,
  MAX_COMPRESS_PASSES: 6,
  DATA_EXAM_LIST_PATH: "data/danh-sach.json",
  DATA_STUDENTS_PATH: "data/hoc-sinh.json",
};

/**
 * === TIỆN ÍCH CHUNG, BẢO MẬT DOM & KATEX ===
 */
const Utils = {
  normalizeStudentName(raw) {
    const cleaned = String(raw || "")
      .replace(/[\u0000-\u001F\u007F]/g, "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 50);
    if (!cleaned) return "";
    return cleaned
      .split(" ")
      .map(
        (word) =>
          word.charAt(0).toLocaleUpperCase("vi-VN") +
          word.slice(1).toLocaleLowerCase("vi-VN"),
      )
      .join(" ");
  },

  removeDiacritics(str) {
    return String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D")
      .toLowerCase()
      .trim();
  },

  generateUUID() {
    if (
      typeof crypto !== "undefined" &&
      typeof crypto.randomUUID === "function"
    ) {
      return crypto.randomUUID();
    }
    // Fallback cho trình duyệt cũ (Zalo in-app browser, iOS Safari cũ)
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  },

  /**
   * Làm sạch HTML từ JSON đề (chỉ cho phép các thẻ định dạng cơ bản: b, i, br, sub, sup, strong, em).
   * Mọi thẻ khác hoặc thuộc tính (onclick, onerror...) đều bị loại bỏ.
   */
  sanitize(htmlStr) {
    const allowedTags = new Set(["B", "I", "BR", "SUB", "SUP", "STRONG", "EM"]);
    const template = document.createElement("template");
    template.innerHTML = String(htmlStr || "").replace(/\n/g, "<br>");

    const walk = (node) => {
      const children = Array.from(node.childNodes);
      for (const child of children) {
        if (child.nodeType === Node.ELEMENT_NODE) {
          if (!allowedTags.has(child.tagName)) {
            // Thay thẻ không hợp lệ bằng text thuần để không mất nội dung công thức
            const textNode = document.createTextNode(child.textContent || "");
            node.replaceChild(textNode, child);
          } else {
            // Xóa toàn bộ thuộc tính khỏi thẻ được phép
            while (child.attributes.length > 0) {
              child.removeAttribute(child.attributes[0].name);
            }
            walk(child);
          }
        }
      }
    };
    walk(template.content);
    return template.innerHTML;
  },

  renderMath(rootElement) {
    if (!rootElement || typeof window.renderMathInElement !== "function") {
      return;
    }
    try {
      window.renderMathInElement(rootElement, {
        delimiters: [
          { left: "$$", right: "$$", display: true },
          { left: "$", right: "$", display: false },
        ],
        throwOnError: false,
      });
    } catch (err) {
      console.warn("KaTeX render cảnh báo:", err);
    }
  },

  formatPoints(num) {
    return Number(num.toFixed(2)).toString().replace(".", ",");
  },

  formatDateVN(isoDate) {
    if (!isoDate) return "";
    const parts = String(isoDate).split("-");
    if (parts.length !== 3) return isoDate;
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  },

  debounce(fn, delay) {
    let timerId = null;
    return (...args) => {
      clearTimeout(timerId);
      timerId = setTimeout(() => fn(...args), delay);
    };
  },

  sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  },
};

/**
 * === QUẢN LÝ LOCALSTORAGE (NHÁP, TÊN GẦN NHẤT, HÀNG ĐỢI GỬI LẠI) ===
 */
const Storage = {
  KEY_LAST_STUDENT: "toan5_last_student",
  KEY_DRAFT_PREFIX: "toan5_draft_",
  KEY_PENDING: "toan5_pending_submissions",

  getLastStudent() {
    try {
      return localStorage.getItem(this.KEY_LAST_STUDENT) || "";
    } catch {
      return "";
    }
  },

  saveLastStudent(name) {
    try {
      localStorage.setItem(this.KEY_LAST_STUDENT, name);
    } catch {
      // Bỏ qua nếu trình duyệt chặn storage (chế độ ẩn danh cũ)
    }
  },

  getDraftKey(examId, studentName) {
    return `${this.KEY_DRAFT_PREFIX}${examId}__${Utils.removeDiacritics(studentName)}`;
  },

  loadDraft(examId, studentName) {
    try {
      const raw = localStorage.getItem(this.getDraftKey(examId, studentName));
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  },

  saveDraft(examId, studentName, draftData) {
    try {
      localStorage.setItem(
        this.getDraftKey(examId, studentName),
        JSON.stringify(draftData),
      );
    } catch (err) {
      console.warn("Không thể lưu nháp vào localStorage:", err);
    }
  },

  clearDraft(examId, studentName) {
    try {
      localStorage.removeItem(this.getDraftKey(examId, studentName));
    } catch {
      // Bỏ qua
    }
  },

  getPendingSubmissions() {
    try {
      const raw = localStorage.getItem(this.KEY_PENDING);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  },

  savePendingSubmission(payload) {
    const list = this.getPendingSubmissions().filter(
      (item) => item.submissionId !== payload.submissionId,
    );
    list.push(payload);

    try {
      localStorage.setItem(this.KEY_PENDING, JSON.stringify(list));
      return { savedWithImages: true };
    } catch {
      // Nếu ảnh vượt quá quota localStorage (~5MB), lưu bản không kèm ảnh và bật cờ imagesMissing
      const lightPayload = {
        ...payload,
        images: [],
        imagesMissing: true,
        essayText: payload.essayText
          ? `${payload.essayText}\n[Lưu ý: Ảnh bài làm chưa gửi được do mất mạng và bộ nhớ tạm đầy]`
          : "[Lưu ý: Ảnh bài làm chưa gửi được do mất mạng và bộ nhớ tạm đầy]",
      };
      const fallbackList = this.getPendingSubmissions().filter(
        (item) => item.submissionId !== payload.submissionId,
      );
      fallbackList.push(lightPayload);
      try {
        localStorage.setItem(this.KEY_PENDING, JSON.stringify(fallbackList));
      } catch (err2) {
        console.error("Bộ nhớ cục bộ đầy, không thể lưu hàng đợi:", err2);
      }
      return { savedWithImages: false };
    }
  },

  removePendingSubmission(submissionId) {
    const list = this.getPendingSubmissions().filter(
      (item) => item.submissionId !== submissionId,
    );
    try {
      localStorage.setItem(this.KEY_PENDING, JSON.stringify(list));
    } catch {
      // Bỏ qua
    }
  },
};

/**
 * === TẢI VÀ KIỂM TRA SCHEMA JSON ===
 */
const ExamLoader = {
  async fetchJson(relativePath) {
    const sep = relativePath.includes("?") ? "&" : "?";
    const url = `${relativePath}${sep}v=${Date.now()}`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) {
      throw new Error(
        `Không tải được tệp "${relativePath}" (mã lỗi ${res.status}).`,
      );
    }
    try {
      return await res.json();
    } catch {
      throw new Error(
        `Tệp "${relativePath}" bị lỗi cú pháp JSON. Giáo viên vui lòng kiểm tra lại dấu phẩy hoặc dấu \\\\.`,
      );
    }
  },

  async loadExamList() {
    const data = await this.fetchJson(CONFIG.DATA_EXAM_LIST_PATH);
    if (!data || !Array.isArray(data.exams)) {
      throw new Error('Tệp danh-sach.json phải có mảng "exams".');
    }
    return data.exams
      .map((item) => ({
        ...item,
        duration:
          Number(item.duration) > 0
            ? Number(item.duration)
            : CONFIG.DEFAULT_DURATION_MIN,
      }))
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  },

  async loadStudentList() {
    try {
      const list = await this.fetchJson(CONFIG.DATA_STUDENTS_PATH);
      if (!Array.isArray(list)) return [];
      return list
        .map((name) => Utils.normalizeStudentName(name))
        .filter(Boolean);
    } catch {
      // Cho phép chạy kể cả khi danh sách học sinh rỗng hoặc chưa tạo
      return [];
    }
  },

  async loadExam(filePath) {
    const exam = await this.fetchJson(filePath);
    const errors = this.validateExam(exam);
    if (errors.length > 0) {
      throw new Error(`Đề thi có lỗi cấu trúc:\n- ${errors.join("\n- ")}`);
    }
    return exam;
  },

  /**
   * Kiểm tra schema file đề ngay-X.json, trả về mảng thông báo lỗi dễ hiểu cho giáo viên
   */
  validateExam(exam) {
    const errors = [];
    if (!exam || typeof exam !== "object") {
      return ["Dữ liệu đề không phải là đối tượng JSON hợp lệ."];
    }
    if (!exam.id) errors.push('Thiếu trường "id" (mã đề).');
    if (!exam.title) errors.push('Thiếu trường "title" (tiêu đề đề).');
    if (typeof exam.total_points !== "number" || exam.total_points <= 0) {
      errors.push('Trường "total_points" phải là số dương.');
    }
    if (!Array.isArray(exam.questions) || exam.questions.length === 0) {
      errors.push('Thiếu mảng "questions" hoặc mảng đang rỗng.');
      return errors;
    }

    let sumPoints = 0;
    const validTypes = ["mcq", "true_false", "essay"];
    const validMcqKeys = ["A", "B", "C", "D"];

    exam.questions.forEach((q, idx) => {
      const label = `Câu ${q && q.no ? q.no : idx + 1}`;
      if (!q || typeof q !== "object") {
        errors.push(`${label}: dữ liệu không hợp lệ.`);
        return;
      }
      if (!validTypes.includes(q.type)) {
        errors.push(`${label}: "type" phải là mcq, true_false hoặc essay.`);
      }
      if (typeof q.points !== "number" || q.points <= 0) {
        errors.push(`${label}: "points" phải là số dương.`);
      } else {
        sumPoints += q.points;
      }
      if (!q.question) {
        errors.push(`${label}: thiếu nội dung "question".`);
      }

      if (q.type === "mcq") {
        if (!q.options || typeof q.options !== "object") {
          errors.push(`${label}: thiếu "options".`);
        } else {
          validMcqKeys.forEach((k) => {
            if (typeof q.options[k] !== "string" || !q.options[k].trim()) {
              errors.push(`${label}: thiếu đáp án ${k}.`);
            }
          });
        }
        if (!validMcqKeys.includes(q.answer)) {
          errors.push(`${label}: "answer" phải là A, B, C hoặc D.`);
        }
      }

      if (q.type === "true_false") {
        if (!Array.isArray(q.sub_items) || q.sub_items.length !== 4) {
          errors.push(
            `${label}: câu Đúng/Sai phải có đúng 4 ý a, b, c, d trong "sub_items".`,
          );
        } else {
          q.sub_items.forEach((sub, sIdx) => {
            if (!sub || !sub.key || !sub.text) {
              errors.push(`${label} ý ${sIdx + 1}: thiếu key hoặc text.`);
            }
            if (typeof sub.answer !== "boolean") {
              errors.push(
                `${label} ý ${sub && sub.key ? sub.key : sIdx + 1}: "answer" phải là true hoặc false.`,
              );
            }
          });
        }
      }

      if (q.type === "essay") {
        if (!q.solution) {
          errors.push(`${label}: thiếu hướng dẫn giải "solution".`);
        }
      }
    });

    if (
      typeof exam.total_points === "number" &&
      Math.abs(sumPoints - exam.total_points) > 0.01
    ) {
      errors.push(
        `Tổng điểm các câu (${sumPoints}) không khớp "total_points" (${exam.total_points}).`,
      );
    }

    return errors;
  },
};

/**
 * === ĐỒNG HỒ ĐẾM NGƯỢC THEO MỐC THỜI GIAN TUYỆT ĐỐI ===
 */
const Timer = {
  startTime: 0,
  endTime: 0,
  intervalId: null,
  warnedFiveMin: false,
  onExpire: null,

  start(startTimeMs, durationMin, onTick, onExpire) {
    this.stop();
    this.startTime = startTimeMs;
    this.endTime = startTimeMs + durationMin * 60 * 1000;
    this.warnedFiveMin = false;
    this.onExpire = onExpire;

    const tick = () => {
      const remainingMs = Math.max(0, this.endTime - Date.now());
      const remainingSec = Math.ceil(remainingMs / 1000);
      const isWarning = remainingSec <= CONFIG.TIMER_WARNING_SEC;
      onTick(remainingSec, isWarning, !this.warnedFiveMin && isWarning);
      if (isWarning) {
        this.warnedFiveMin = true;
      }

      if (remainingMs <= 0) {
        this.stop();
        if (typeof this.onExpire === "function") {
          this.onExpire();
        }
      }
    };

    tick();
    this.intervalId = setInterval(tick, CONFIG.TIMER_TICK_MS);
  },

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  },

  getElapsedMinutes() {
    if (!this.startTime) return 0;
    const elapsedMs = Math.max(
      0,
      Math.min(Date.now(), this.endTime) - this.startTime,
    );
    return Math.round((elapsedMs / 60000) * 10) / 10;
  },

  formatMMSS(totalSec) {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  },
};

/**
 * === NÉN ẢNH CANVAS (XỬ LÝ EXIF, FALLBACK TRÌNH DUYỆT CŨ) ===
 */
const ImageCompressor = {
  async compress(file) {
    if (!file || !file.type || !file.type.startsWith("image/")) {
      throw new Error("Vui lòng chỉ chọn tệp hình ảnh (JPG, PNG, HEIC...).");
    }
    const maxRawBytes = CONFIG.MAX_RAW_IMAGE_MB * 1024 * 1024;
    if (file.size > maxRawBytes) {
      throw new Error(
        `Ảnh quá lớn (vượt quá ${CONFIG.MAX_RAW_IMAGE_MB}MB). Vui lòng chọn ảnh nhẹ hơn.`,
      );
    }

    const loaded = await this.decodeImage(file);
    try {
      let maxSide = CONFIG.IMAGE_MAX_SIDE;
      let quality = CONFIG.IMAGE_QUALITY;
      let dataUrl = "";
      let sizeBytes = 0;
      const targetBytes = CONFIG.MAX_IMAGE_KB_AFTER_COMPRESS * 1024;

      for (let pass = 0; pass < CONFIG.MAX_COMPRESS_PASSES; pass++) {
        dataUrl = this.renderToJpeg(
          loaded.source,
          loaded.width,
          loaded.height,
          maxSide,
          quality,
        );
        sizeBytes = this.estimateBase64Bytes(dataUrl);
        if (sizeBytes <= targetBytes) break;

        if (quality > CONFIG.MIN_IMAGE_QUALITY) {
          quality = Math.max(
            CONFIG.MIN_IMAGE_QUALITY,
            Number((quality - CONFIG.IMAGE_QUALITY_STEP).toFixed(2)),
          );
        } else {
          maxSide = Math.round(maxSide * 0.8);
        }
      }

      return {
        dataUrl,
        sizeKB: Math.round(sizeBytes / 1024),
      };
    } finally {
      loaded.cleanup();
    }
  },

  async decodeImage(file) {
    // Ưu tiên createImageBitmap kèm imageOrientation: 'from-image' để tự xoay đúng ảnh EXIF điện thoại
    if (typeof createImageBitmap === "function") {
      try {
        const bitmap = await createImageBitmap(file, {
          imageOrientation: "from-image",
        });
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => {
            if (typeof bitmap.close === "function") bitmap.close();
          },
        };
      } catch {
        // Fallback xuống Image nếu trình duyệt không hỗ trợ options hoặc định dạng
      }
    }

    return new Promise((resolve, reject) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        resolve({
          source: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          cleanup: () => URL.revokeObjectURL(objectUrl),
        });
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(
          new Error("Không thể đọc ảnh này. Vui lòng chụp hoặc chọn ảnh khác."),
        );
      };
      img.src = objectUrl;
    });
  },

  renderToJpeg(source, origW, origH, maxSide, quality) {
    let targetW = origW;
    let targetH = origH;
    const longest = Math.max(origW, origH);

    if (longest > maxSide) {
      const ratio = maxSide / longest;
      targetW = Math.max(1, Math.round(origW * ratio));
      targetH = Math.max(1, Math.round(origH * ratio));
    }

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;

    const ctx = canvas.getContext("2d");
    // Tô nền trắng để ảnh PNG trong suốt không bị đen khi chuyển sang JPEG
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(source, 0, 0, targetW, targetH);

    return canvas.toDataURL("image/jpeg", quality);
  },

  estimateBase64Bytes(dataUrl) {
    const base64 = dataUrl.split(",")[1] || "";
    return Math.ceil((base64.length * 3) / 4);
  },
};

/**
 * === CHẤM ĐIỂM TỰ ĐỘNG & ĐÓNG GÓI DỮ LIỆU ===
 */
const Grader = {
  grade(exam, answers) {
    let mcqScore = 0;
    let mcqMaxScore = 0;
    const detailParts = [];
    const essayParts = [];
    const perQuestion = [];

    exam.questions.forEach((q) => {
      const ans = answers[q.no];

      if (q.type === "mcq") {
        mcqMaxScore += q.points;
        const chosen = ans || "";
        const isCorrect = chosen === q.answer;
        if (isCorrect) mcqScore += q.points;

        detailParts.push(`C${q.no}:${chosen || "-"}`);
        perQuestion.push({
          question: q,
          chosen,
          isCorrect,
          earned: isCorrect ? q.points : 0,
        });
      } else if (q.type === "true_false") {
        mcqMaxScore += q.points;
        const subAnswers = ans && typeof ans === "object" ? ans : {};
        const pointPerSub = q.points / q.sub_items.length; // 0.25 điểm/ý
        let earned = 0;
        const subSummary = [];
        const subResults = q.sub_items.map((sub) => {
          const chosen = subAnswers[sub.key];
          const isCorrect =
            typeof chosen === "boolean" && chosen === sub.answer;
          if (isCorrect) earned += pointPerSub;

          const label = chosen === true ? "Đ" : chosen === false ? "S" : "-";
          subSummary.push(`${sub.key}=${label}`);
          return { sub, chosen, isCorrect };
        });

        mcqScore += earned;
        detailParts.push(`C${q.no}:${subSummary.join(",")}`);
        perQuestion.push({
          question: q,
          subResults,
          earned: Number(earned.toFixed(2)),
        });
      } else if (q.type === "essay") {
        const text = (ans && ans.text ? ans.text : "").trim();
        essayParts.push(`Câu ${q.no}: ${text || "(Không nhập chữ)"}`);
        perQuestion.push({
          question: q,
          text,
          images: ans && Array.isArray(ans.images) ? ans.images : [],
        });
      }
    });

    return {
      mcqScore: Number(mcqScore.toFixed(2)),
      mcqMaxScore: Number(mcqMaxScore.toFixed(2)),
      mcqDetails: detailParts.join("; "),
      essayText: essayParts.join("\n"),
      perQuestion,
    };
  },
};

/**
 * === GỬI DỮ LIỆU VỀ GOOGLE APPS SCRIPT (CORS, TIMEOUT, RETRY, OFFLINE QUEUE) ===
 */
const Api = {
  isConfigured() {
    return CONFIG.GAS_URL && !CONFIG.GAS_URL.includes("THAY_BANG_");
  },

  calculatePayloadBytes(payload) {
    try {
      return new Blob([JSON.stringify(payload)]).size;
    } catch {
      return JSON.stringify(payload).length;
    }
  },

  /**
   * Gửi POST tới Google Apps Script Web App.
   * Dùng Content-Type: text/plain;charset=utf-8 (không dùng application/json và không thêm header lạ)
   * để trình duyệt xếp vào "simple request", tránh bị chặn bởi CORS preflight OPTIONS trên GAS.
   */
  async postOnce(payload) {
    const bodyStr = JSON.stringify(payload);
    const hasAbort = typeof AbortController === "function";
    const controller = hasAbort ? new AbortController() : null;
    let timeoutId = null;

    const fetchPromise = fetch(CONFIG.GAS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain;charset=utf-8",
      },
      body: bodyStr,
      redirect: "follow",
      signal: controller ? controller.signal : undefined,
    });

    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        if (controller) controller.abort();
        reject(new Error("Hết thời gian chờ máy chủ (45 giây)."));
      }, CONFIG.FETCH_TIMEOUT_MS);
    });

    try {
      const response = await Promise.race([fetchPromise, timeoutPromise]);
      if (!response.ok) {
        throw new Error(`Máy chủ phản hồi lỗi HTTP ${response.status}.`);
      }
      const result = await response.json();
      if (!result || result.ok !== true) {
        throw new Error(
          (result && result.error) || "Máy chủ không xác nhận đã lưu.",
        );
      }
      return result;
    } finally {
      clearTimeout(timeoutId);
    }
  },

  async submitWithRetry(payload, onRetryStatus) {
    if (!this.isConfigured()) {
      throw new Error("Chưa cấu hình GAS_URL trong app.js.");
    }

    let lastError = null;
    const totalAttempts = CONFIG.RETRY_DELAYS_MS.length + 1;

    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
      try {
        return await this.postOnce(payload);
      } catch (err) {
        lastError = err;
        if (attempt < totalAttempts) {
          const waitMs = CONFIG.RETRY_DELAYS_MS[attempt - 1];
          if (typeof onRetryStatus === "function") {
            onRetryStatus(attempt, totalAttempts - 1, waitMs);
          }
          await Utils.sleep(waitMs);
        }
      }
    }

    throw lastError || new Error("Không thể kết nối máy chủ.");
  },
};

/**
 * === RENDER GIAO DIỆN & ĐIỀU PHỐI ỨNG DỤNG ===
 */
const UI = {
  state: {
    exams: [],
    students: [],
    selectedExamMeta: null,
    currentExam: null,
    studentName: "",
    startTime: 0,
    answers: {},
    isExamActive: false,
    isSubmitting: false,
    currentQuestionNo: 1,
    lastSubmittedPayload: null,
  },

  els: {},
  debouncedSaveDraft: null,
  modalResolve: null,

  init() {
    this.cacheElements();
    this.debouncedSaveDraft = Utils.debounce(
      () => this.persistDraft(),
      CONFIG.DRAFT_DEBOUNCE_MS,
    );
    this.bindEvents();
    this.loadInitialData();
    this.refreshPendingBanner();
    this.tryFlushPendingQueue();
  },

  cacheElements() {
    const ids = [
      "screen-home",
      "screen-exam",
      "screen-result",
      "pending-banner",
      "pending-text",
      "btn-retry-pending",
      "student-select",
      "new-student-wrap",
      "student-input",
      "name-suggestion",
      "student-error",
      "btn-reload-exams",
      "exam-list-status",
      "exam-list",
      "btn-start-exam",
      "exam-title-heading",
      "exam-student-label",
      "timer-box",
      "timer-display",
      "timer-sr-alert",
      "question-nav-list",
      "draft-photo-notice",
      "questions-container",
      "btn-open-submit",
      "result-heading",
      "result-meta",
      "result-score",
      "sync-status-box",
      "sync-status-text",
      "btn-resend-current",
      "btn-back-home",
      "btn-scroll-review",
      "review-container",
      "modal-overlay",
      "modal-title",
      "modal-message",
      "modal-btn-cancel",
      "modal-btn-confirm",
    ];
    ids.forEach((id) => {
      this.els[id] = document.getElementById(id);
    });
  },

  bindEvents() {
    this.els["student-select"].addEventListener("change", () =>
      this.onStudentSelectChange(),
    );
    this.els["student-input"].addEventListener("input", () =>
      this.onStudentInputChange(),
    );
    this.els["btn-reload-exams"].addEventListener("click", () =>
      this.loadExams(),
    );
    this.els["btn-start-exam"].addEventListener("click", () =>
      this.handleStartClick(),
    );
    this.els["btn-open-submit"].addEventListener("click", () =>
      this.handleManualSubmitClick(),
    );
    this.els["btn-back-home"].addEventListener("click", () => this.goHome());
    this.els["btn-scroll-review"].addEventListener("click", () => {
      this.els["review-container"].scrollIntoView({ behavior: "smooth" });
    });
    this.els["btn-resend-current"].addEventListener("click", () =>
      this.resendCurrentSubmission(),
    );
    this.els["btn-retry-pending"].addEventListener("click", () =>
      this.tryFlushPendingQueue(true),
    );

    // Modal
    this.els["modal-btn-cancel"].addEventListener("click", () =>
      this.closeModal(false),
    );
    this.els["modal-btn-confirm"].addEventListener("click", () =>
      this.closeModal(true),
    );

    // Cảnh báo rời trang khi đang làm bài
    window.addEventListener("beforeunload", (e) => {
      if (this.state.isExamActive && !this.state.isSubmitting) {
        e.preventDefault();
        e.returnValue = "";
      }
    });

    // Tự gửi lại hàng đợi khi có mạng trở lại
    window.addEventListener("online", () => {
      this.tryFlushPendingQueue();
    });

    // Render lại KaTeX nếu CDN nạp chậm hơn DOM
    window.addEventListener("load", () => {
      Utils.renderMath(document.body);
    });
  },

  async loadInitialData() {
    await Promise.all([this.loadStudents(), this.loadExams()]);
  },

  async loadStudents() {
    const students = await ExamLoader.loadStudentList();
    this.state.students = students;

    const select = this.els["student-select"];
    select.innerHTML = "";

    const defaultOpt = document.createElement("option");
    defaultOpt.value = "";
    defaultOpt.textContent =
      students.length > 0
        ? "-- Chọn tên học sinh --"
        : "-- Nhập tên học sinh --";
    select.appendChild(defaultOpt);

    students.forEach((name) => {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = name;
      select.appendChild(opt);
    });

    const newOpt = document.createElement("option");
    newOpt.value = "__NEW__";
    newOpt.textContent = "+ Nhập tên mới...";
    select.appendChild(newOpt);

    // Khôi phục tên học sinh lần trước
    const lastStudent = Storage.getLastStudent();
    if (lastStudent && students.includes(lastStudent)) {
      select.value = lastStudent;
      this.els["new-student-wrap"].classList.add("hidden");
    } else if (lastStudent || students.length === 0) {
      select.value = "__NEW__";
      this.els["new-student-wrap"].classList.remove("hidden");
      this.els["student-input"].value = lastStudent;
    }

    this.updateStartButtonState();
  },

  onStudentSelectChange() {
    const val = this.els["student-select"].value;
    if (val === "__NEW__") {
      this.els["new-student-wrap"].classList.remove("hidden");
      this.els["student-input"].focus();
    } else {
      this.els["new-student-wrap"].classList.add("hidden");
      this.els["name-suggestion"].classList.add("hidden");
    }
    this.els["student-error"].classList.add("hidden");
    this.updateStartButtonState();
  },

  onStudentInputChange() {
    const raw = this.els["student-input"].value;
    const key = Utils.removeDiacritics(raw);
    const box = this.els["name-suggestion"];

    // Gợi ý tên gần giống trong danh sách lớp để hạn chế gõ sai chính tả
    if (key.length >= 2 && this.state.students.length > 0) {
      const matches = this.state.students
        .filter((s) => Utils.removeDiacritics(s).includes(key))
        .slice(0, 3);

      if (matches.length > 0) {
        box.innerHTML = "";
        const label = document.createElement("span");
        label.textContent = "Có phải con là:";
        box.appendChild(label);

        matches.forEach((name) => {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "suggestion-chip";
          chip.textContent = name;
          chip.addEventListener("click", () => {
            this.els["student-select"].value = name;
            this.els["new-student-wrap"].classList.add("hidden");
            box.classList.add("hidden");
            this.updateStartButtonState();
          });
          box.appendChild(chip);
        });
        box.classList.remove("hidden");
      } else {
        box.classList.add("hidden");
      }
    } else {
      box.classList.add("hidden");
    }

    this.els["student-error"].classList.add("hidden");
    this.updateStartButtonState();
  },

  getSelectedStudentName() {
    const selectVal = this.els["student-select"].value;
    if (selectVal && selectVal !== "__NEW__") {
      return Utils.normalizeStudentName(selectVal);
    }
    if (selectVal === "__NEW__") {
      return Utils.normalizeStudentName(this.els["student-input"].value);
    }
    return "";
  },

  async loadExams() {
    const statusEl = this.els["exam-list-status"];
    const listEl = this.els["exam-list"];
    statusEl.className = "status-box";
    statusEl.textContent = "Đang tải danh sách đề...";
    statusEl.classList.remove("hidden");
    listEl.innerHTML = "";
    this.state.selectedExamMeta = null;
    this.updateStartButtonState();

    try {
      const exams = await ExamLoader.loadExamList();
      this.state.exams = exams;

      if (exams.length === 0) {
        statusEl.textContent = "Chưa có đề ôn tập nào trong danh sách.";
        return;
      }

      statusEl.classList.add("hidden");
      exams.forEach((exam, index) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "exam-card";
        btn.setAttribute("role", "radio");
        btn.setAttribute("aria-checked", "false");

        const titleEl = document.createElement("div");
        titleEl.className = "exam-card-title";
        titleEl.textContent = exam.title;

        const metaEl = document.createElement("div");
        metaEl.className = "exam-card-meta";
        metaEl.textContent = `📅 ${Utils.formatDateVN(exam.date)}  •  ⏱ ${exam.duration} phút  •  Mã: ${exam.id}`;

        btn.appendChild(titleEl);
        btn.appendChild(metaEl);

        btn.addEventListener("click", () => this.selectExam(exam, btn));
        listEl.appendChild(btn);

        // Tự động chọn đề mới nhất ở đầu danh sách để học sinh bấm nhanh
        if (index === 0) {
          this.selectExam(exam, btn);
        }
      });
    } catch (err) {
      statusEl.className = "status-box error";
      statusEl.textContent = err.message || "Không tải được danh sách đề.";
    }
  },

  selectExam(examMeta, cardEl) {
    this.state.selectedExamMeta = examMeta;
    const allCards = this.els["exam-list"].querySelectorAll(".exam-card");
    allCards.forEach((el) => {
      el.classList.remove("selected");
      el.setAttribute("aria-checked", "false");
    });
    cardEl.classList.add("selected");
    cardEl.setAttribute("aria-checked", "true");
    this.updateStartButtonState();
  },

  updateStartButtonState() {
    const name = this.getSelectedStudentName();
    const ready = Boolean(name && this.state.selectedExamMeta);
    this.els["btn-start-exam"].disabled = !ready;
  },

  async handleStartClick() {
    const studentName = this.getSelectedStudentName();
    if (!studentName) {
      this.els["student-error"].textContent =
        "Vui lòng chọn hoặc nhập tên học sinh hợp lệ.";
      this.els["student-error"].classList.remove("hidden");
      return;
    }

    const examMeta = this.state.selectedExamMeta;
    if (!examMeta) return;

    this.els["btn-start-exam"].disabled = true;
    this.els["btn-start-exam"].textContent = "Đang tải đề...";

    try {
      const exam = await ExamLoader.loadExam(examMeta.file);
      // Ưu tiên duration của file đề, fallback sang danh-sach.json và CONFIG
      exam.duration =
        Number(exam.duration) > 0
          ? Number(exam.duration)
          : Number(examMeta.duration) > 0
            ? Number(examMeta.duration)
            : CONFIG.DEFAULT_DURATION_MIN;
      exam.id = exam.id || examMeta.id;

      Storage.saveLastStudent(studentName);

      // Kiểm tra bài làm dở trong localStorage
      const existingDraft = Storage.loadDraft(exam.id, studentName);
      let startTime = Date.now();
      let initialAnswers = {};
      let resumedFromDraft = false;

      if (existingDraft && existingDraft.startTime) {
        const wantResume = await this.openModal(
          "Tiếp tục bài đang làm?",
          `Tìm thấy bài làm dở của ${studentName} cho đề "${exam.title}".\nCon muốn tiếp tục làm tiếp hay làm lại từ đầu?`,
          "Tiếp tục làm",
          "Làm lại từ đầu",
        );

        if (wantResume) {
          startTime = existingDraft.startTime;
          initialAnswers = existingDraft.answers || {};
          resumedFromDraft = true;
        } else {
          Storage.clearDraft(exam.id, studentName);
        }
      }

      this.startExamSession(
        exam,
        studentName,
        startTime,
        initialAnswers,
        resumedFromDraft,
      );
    } catch (err) {
      this.els["exam-list-status"].className = "status-box error";
      this.els["exam-list-status"].textContent =
        err.message || "Không thể mở đề thi.";
      this.els["exam-list-status"].classList.remove("hidden");
    } finally {
      this.els["btn-start-exam"].textContent = "Bắt đầu làm bài";
      this.updateStartButtonState();
    }
  },

  startExamSession(
    exam,
    studentName,
    startTime,
    initialAnswers,
    resumedFromDraft,
  ) {
    this.state.currentExam = exam;
    this.state.studentName = studentName;
    this.state.startTime = startTime;
    this.state.answers = initialAnswers;
    this.state.isExamActive = true;
    this.state.isSubmitting = false;
    this.state.currentQuestionNo = exam.questions[0].no;

    this.els["exam-title-heading"].textContent = exam.title;
    this.els["exam-student-label"].textContent = `Học sinh: ${studentName}`;
    this.els["draft-photo-notice"].classList.toggle(
      "hidden",
      !resumedFromDraft,
    );

    this.renderExamQuestions(exam);
    this.renderQuestionNav(exam);
    this.showScreen("screen-exam");
    this.persistDraft();

    // Khởi động đồng hồ theo mốc tuyệt đối; nếu khôi phục mà đã hết giờ thì tự nộp ngay
    Timer.start(
      startTime,
      exam.duration,
      (remainingSec, isWarning, justEnteredWarning) => {
        this.els["timer-display"].textContent = Timer.formatMMSS(remainingSec);
        this.els["timer-box"].classList.toggle("warning", isWarning);
        if (justEnteredWarning) {
          this.els["timer-sr-alert"].textContent = "Còn dưới 5 phút làm bài.";
        }
      },
      () => {
        if (this.state.isExamActive && !this.state.isSubmitting) {
          this.submitExam(true);
        }
      },
    );
  },

  /**
   * Render danh sách câu hỏi làm bài.
   * QUAN TRỌNG: Tuyệt đối KHÔNG render answer, explanation hay solution vào DOM trước khi nộp.
   */
  renderExamQuestions(exam) {
    const container = this.els["questions-container"];
    container.innerHTML = "";

    exam.questions.forEach((q) => {
      const card = document.createElement("article");
      card.className = "question-card";
      card.id = `question-card-${q.no}`;

      card.addEventListener("click", () => this.setCurrentQuestion(q.no));

      const header = document.createElement("div");
      header.className = "question-header";

      const badge = document.createElement("span");
      badge.className = "question-badge";
      badge.textContent = `Câu ${q.no}`;

      const pts = document.createElement("span");
      pts.className = "question-points";
      const typeLabel =
        q.type === "mcq"
          ? "Trắc nghiệm"
          : q.type === "true_false"
            ? "Đúng / Sai"
            : "Tự luận";
      pts.textContent = `${typeLabel} • ${Utils.formatPoints(q.points)} điểm`;

      header.appendChild(badge);
      header.appendChild(pts);
      card.appendChild(header);

      const qText = document.createElement("div");
      qText.className = "question-text";
      qText.innerHTML = Utils.sanitize(q.question);
      card.appendChild(qText);

      if (q.type === "mcq") {
        card.appendChild(this.buildMcqInput(q));
      } else if (q.type === "true_false") {
        card.appendChild(this.buildTrueFalseInput(q));
      } else if (q.type === "essay") {
        card.appendChild(this.buildEssayInput(q));
      }

      container.appendChild(card);
    });

    Utils.renderMath(container);
  },

  buildMcqInput(q) {
    const wrap = document.createElement("div");
    wrap.className = "mcq-options";
    const currentVal = this.state.answers[q.no] || "";

    ["A", "B", "C", "D"].forEach((key) => {
      const label = document.createElement("label");
      label.className = "mcq-option";

      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = `q-${q.no}`;
      radio.value = key;
      radio.checked = currentVal === key;
      radio.addEventListener("change", () => {
        this.state.answers[q.no] = key;
        this.setCurrentQuestion(q.no);
        this.updateNavItemState(q.no);
        this.debouncedSaveDraft();
      });

      const keySpan = document.createElement("span");
      keySpan.className = "mcq-key";
      keySpan.textContent = `${key}.`;

      const contentSpan = document.createElement("span");
      contentSpan.className = "mcq-content";
      contentSpan.innerHTML = Utils.sanitize(q.options[key]);

      label.appendChild(radio);
      label.appendChild(keySpan);
      label.appendChild(contentSpan);
      wrap.appendChild(label);
    });

    return wrap;
  },

  buildTrueFalseInput(q) {
    const wrap = document.createElement("div");
    wrap.className = "tf-list";
    if (
      !this.state.answers[q.no] ||
      typeof this.state.answers[q.no] !== "object"
    ) {
      this.state.answers[q.no] = {};
    }

    q.sub_items.forEach((sub) => {
      const row = document.createElement("div");
      row.className = "tf-row";

      const textEl = document.createElement("div");
      textEl.className = "tf-text";
      textEl.innerHTML = `<strong>${Utils.sanitize(sub.key)})</strong> ${Utils.sanitize(sub.text)}`;

      const btnGroup = document.createElement("div");
      btnGroup.className = "tf-buttons";

      const btnTrue = document.createElement("button");
      btnTrue.type = "button";
      btnTrue.className = "tf-btn";
      btnTrue.textContent = "Đúng";

      const btnFalse = document.createElement("button");
      btnFalse.type = "button";
      btnFalse.className = "tf-btn";
      btnFalse.textContent = "Sai";

      const syncButtons = () => {
        const val = this.state.answers[q.no][sub.key];
        btnTrue.classList.toggle("selected-true", val === true);
        btnFalse.classList.toggle("selected-false", val === false);
        btnTrue.setAttribute("aria-pressed", String(val === true));
        btnFalse.setAttribute("aria-pressed", String(val === false));
      };

      btnTrue.addEventListener("click", () => {
        this.state.answers[q.no][sub.key] = true;
        syncButtons();
        this.setCurrentQuestion(q.no);
        this.updateNavItemState(q.no);
        this.debouncedSaveDraft();
      });

      btnFalse.addEventListener("click", () => {
        this.state.answers[q.no][sub.key] = false;
        syncButtons();
        this.setCurrentQuestion(q.no);
        this.updateNavItemState(q.no);
        this.debouncedSaveDraft();
      });

      syncButtons();
      btnGroup.appendChild(btnTrue);
      btnGroup.appendChild(btnFalse);
      row.appendChild(textEl);
      row.appendChild(btnGroup);
      wrap.appendChild(row);
    });

    return wrap;
  },

  buildEssayInput(q) {
    if (
      !this.state.answers[q.no] ||
      typeof this.state.answers[q.no] !== "object"
    ) {
      this.state.answers[q.no] = { text: "", images: [] };
    }
    if (!Array.isArray(this.state.answers[q.no].images)) {
      this.state.answers[q.no].images = [];
    }

    const wrap = document.createElement("div");

    if (q.final_answer_hint) {
      const hint = document.createElement("p");
      hint.className = "essay-hint";
      hint.textContent = `Gợi ý: ${q.final_answer_hint}`;
      wrap.appendChild(hint);
    }

    const textarea = document.createElement("textarea");
    textarea.className = "essay-textarea";
    textarea.placeholder = "Nhập đáp số hoặc lời giải tóm tắt tại đây...";
    textarea.value = this.state.answers[q.no].text || "";
    textarea.addEventListener("input", () => {
      this.state.answers[q.no].text = textarea.value;
      this.setCurrentQuestion(q.no);
      this.updateNavItemState(q.no);
      this.debouncedSaveDraft();
    });
    wrap.appendChild(textarea);

    // Khu vực chụp / tải ảnh bài làm
    const uploadArea = document.createElement("div");
    uploadArea.className = "photo-upload-area";

    const inputId = `photo-input-${q.no}`;
    const label = document.createElement("label");
    label.className = "photo-btn-label";
    label.setAttribute("for", inputId);
    label.textContent = `📷 Chụp / Tải ảnh bài làm (tối đa ${CONFIG.MAX_IMAGES_PER_QUESTION} ảnh)`;

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.id = inputId;
    fileInput.className = "photo-input-hidden";
    fileInput.accept = "image/*";
    fileInput.setAttribute("capture", "environment");

    const statusEl = document.createElement("div");
    statusEl.className = "photo-status hidden";

    const previewGrid = document.createElement("div");
    previewGrid.className = "photo-preview-grid";

    const renderPreviews = () => {
      const imgs = this.state.answers[q.no].images;
      previewGrid.innerHTML = "";

      imgs.forEach((imgObj, idx) => {
        const thumb = document.createElement("div");
        thumb.className = "photo-thumb";

        const imgEl = document.createElement("img");
        imgEl.src = imgObj.dataUrl;
        imgEl.alt = `Ảnh bài làm câu ${q.no} - số ${idx + 1}`;

        const meta = document.createElement("div");
        meta.className = "photo-thumb-meta";
        meta.textContent = `${imgObj.sizeKB} KB`;

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "photo-remove-btn";
        delBtn.setAttribute("aria-label", `Xóa ảnh ${idx + 1}`);
        delBtn.textContent = "×";
        delBtn.addEventListener("click", () => {
          this.state.answers[q.no].images.splice(idx, 1);
          renderPreviews();
          this.updateNavItemState(q.no);
        });

        thumb.appendChild(imgEl);
        thumb.appendChild(meta);
        thumb.appendChild(delBtn);
        previewGrid.appendChild(thumb);
      });

      label.classList.toggle(
        "hidden",
        imgs.length >= CONFIG.MAX_IMAGES_PER_QUESTION,
      );
    };

    fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = "";
      if (!file) return;

      const imgs = this.state.answers[q.no].images;
      if (imgs.length >= CONFIG.MAX_IMAGES_PER_QUESTION) {
        statusEl.textContent = `Mỗi câu chỉ được gửi tối đa ${CONFIG.MAX_IMAGES_PER_QUESTION} ảnh.`;
        statusEl.className = "photo-status error";
        return;
      }

      statusEl.textContent = "⏳ Đang xử lý ảnh...";
      statusEl.className = "photo-status";

      try {
        const compressed = await ImageCompressor.compress(file);
        imgs.push(compressed);
        statusEl.classList.add("hidden");
        renderPreviews();
        this.setCurrentQuestion(q.no);
        this.updateNavItemState(q.no);
      } catch (err) {
        statusEl.textContent = err.message || "Không thể xử lý ảnh này.";
        statusEl.className = "photo-status error";
      }
    });

    renderPreviews();
    uploadArea.appendChild(label);
    uploadArea.appendChild(fileInput);
    uploadArea.appendChild(statusEl);
    uploadArea.appendChild(previewGrid);
    wrap.appendChild(uploadArea);

    return wrap;
  },

  renderQuestionNav(exam) {
    const navList = this.els["question-nav-list"];
    navList.innerHTML = "";

    exam.questions.forEach((q) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "nav-item";
      btn.id = `nav-item-${q.no}`;
      btn.textContent = String(q.no);
      btn.setAttribute("aria-label", `Chuyển tới câu ${q.no}`);
      btn.addEventListener("click", () => {
        this.setCurrentQuestion(q.no);
        const card = document.getElementById(`question-card-${q.no}`);
        if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      navList.appendChild(btn);
      this.updateNavItemState(q.no);
    });
  },

  isQuestionAnswered(q) {
    const ans = this.state.answers[q.no];
    if (q.type === "mcq") return Boolean(ans);
    if (q.type === "true_false") {
      return (
        ans &&
        typeof ans === "object" &&
        Object.values(ans).some((v) => typeof v === "boolean")
      );
    }
    if (q.type === "essay") {
      return Boolean(
        ans &&
        ((ans.text && ans.text.trim().length > 0) ||
          (Array.isArray(ans.images) && ans.images.length > 0)),
      );
    }
    return false;
  },

  updateNavItemState(questionNo) {
    const exam = this.state.currentExam;
    if (!exam) return;
    const q = exam.questions.find((item) => item.no === questionNo);
    const btn = document.getElementById(`nav-item-${questionNo}`);
    if (!q || !btn) return;

    btn.classList.toggle("answered", this.isQuestionAnswered(q));
    btn.classList.toggle(
      "current",
      this.state.currentQuestionNo === questionNo,
    );
  },

  setCurrentQuestion(questionNo) {
    const prev = this.state.currentQuestionNo;
    this.state.currentQuestionNo = questionNo;
    if (prev !== questionNo) this.updateNavItemState(prev);
    this.updateNavItemState(questionNo);
  },

  /**
   * Lưu nháp vào localStorage (KHÔNG lưu ảnh Base64 để tránh vượt quota trình duyệt)
   */
  persistDraft() {
    if (!this.state.isExamActive || !this.state.currentExam) return;

    const answersWithoutImages = {};
    this.state.currentExam.questions.forEach((q) => {
      const ans = this.state.answers[q.no];
      if (q.type === "essay") {
        answersWithoutImages[q.no] = {
          text: ans && ans.text ? ans.text : "",
          images: [],
        };
      } else if (ans !== undefined) {
        answersWithoutImages[q.no] = ans;
      }
    });

    Storage.saveDraft(this.state.currentExam.id, this.state.studentName, {
      examId: this.state.currentExam.id,
      studentName: this.state.studentName,
      startTime: this.state.startTime,
      answers: answersWithoutImages,
      updatedAt: Date.now(),
    });
  },

  async handleManualSubmitClick() {
    if (this.state.isSubmitting || !this.state.currentExam) return;

    const unanswered = this.state.currentExam.questions.filter(
      (q) => !this.isQuestionAnswered(q),
    );
    const msg =
      unanswered.length > 0
        ? `Con còn ${unanswered.length} câu chưa làm (Câu ${unanswered.map((q) => q.no).join(", ")}).\nCon có chắc chắn muốn nộp bài không?`
        : "Con đã làm đủ các câu. Con muốn nộp bài ngay bây giờ chứ?";

    const confirmed = await this.openModal(
      "Xác nhận nộp bài",
      msg,
      "Nộp bài ngay",
      "Làm tiếp",
    );
    if (confirmed) {
      this.submitExam(false);
    }
  },

  collectAllImages() {
    const result = [];
    if (!this.state.currentExam) return result;

    this.state.currentExam.questions.forEach((q) => {
      if (q.type === "essay") {
        const ans = this.state.answers[q.no];
        if (ans && Array.isArray(ans.images)) {
          ans.images.forEach((img, idx) => {
            result.push({
              questionNo: q.no,
              index: idx + 1,
              dataUrl: img.dataUrl,
            });
          });
        }
      }
    });
    return result;
  },

  async submitExam(isAutoSubmit) {
    if (this.state.isSubmitting || !this.state.currentExam) return;

    // Kiểm tra tổng dung lượng ảnh trước khi nộp thủ công
    const images = this.collectAllImages();
    const durationUsedMin = Timer.getElapsedMinutes();
    const graded = Grader.grade(this.state.currentExam, this.state.answers);

    const payload = {
      token: CONFIG.SECRET_TOKEN,
      submissionId: Utils.generateUUID(),
      studentName: this.state.studentName,
      examId: this.state.currentExam.id,
      examTitle: this.state.currentExam.title,
      durationUsedMin,
      mcqScore: graded.mcqScore,
      mcqDetails: graded.mcqDetails,
      essayText: graded.essayText,
      images,
    };

    const payloadBytes = Api.calculatePayloadBytes(payload);
    if (!isAutoSubmit && payloadBytes > CONFIG.MAX_TOTAL_PAYLOAD_BYTES) {
      await this.openModal(
        "Tổng dung lượng ảnh hơi lớn",
        "Tổng dung lượng các ảnh vượt quá 6MB. Con hãy xóa bớt ảnh không cần thiết hoặc chụp lại ảnh rõ hơn rồi nộp lại nhé!",
        "Đã hiểu",
        "Đóng",
      );
      return;
    }

    // Chốt nộp bài: khóa trạng thái, dừng đồng hồ, xóa nháp
    this.state.isSubmitting = true;
    this.state.isExamActive = false;
    Timer.stop();
    Storage.clearDraft(this.state.currentExam.id, this.state.studentName);
    this.state.lastSubmittedPayload = payload;

    // Hiển thị điểm và lời giải NGAY LẬP TỨC (không phụ thuộc kết quả mạng)
    this.renderResultScreen(
      this.state.currentExam,
      graded,
      durationUsedMin,
      isAutoSubmit,
    );
    this.showScreen("screen-result");

    // Gửi nền về Google Sheets
    this.sendPayloadToServer(payload);
  },

  renderResultScreen(exam, graded, durationUsedMin, isAutoSubmit) {
    this.els["result-heading"].textContent = isAutoSubmit
      ? "Hết giờ! Bài làm đã được tự động nộp"
      : "Hoàn thành bài làm!";
    this.els["result-meta"].textContent =
      `${this.state.studentName} • ${exam.title} • Thời gian làm: ${durationUsedMin} phút`;
    this.els["result-score"].textContent =
      `${Utils.formatPoints(graded.mcqScore)} / ${Utils.formatPoints(graded.mcqMaxScore)} đ`;

    const reviewContainer = this.els["review-container"];
    reviewContainer.innerHTML = "";

    graded.perQuestion.forEach((item) => {
      const q = item.question;
      const card = document.createElement("article");
      card.className = "question-card";

      const header = document.createElement("div");
      header.className = "question-header";

      const badge = document.createElement("span");
      badge.className = "question-badge";
      badge.textContent = `Câu ${q.no}`;

      const status = document.createElement("span");
      if (q.type === "mcq") {
        status.className = `review-status ${item.isCorrect ? "review-correct" : "review-wrong"}`;
        status.textContent = item.isCorrect
          ? `✅ Đúng (+${Utils.formatPoints(item.earned)} đ)`
          : "❌ Chưa đúng (0 đ)";
      } else if (q.type === "true_false") {
        const fullCorrect = item.earned >= q.points;
        status.className = `review-status ${fullCorrect ? "review-correct" : "review-wrong"}`;
        status.textContent = `${fullCorrect ? "✅" : "📝"} Đạt ${Utils.formatPoints(item.earned)} / ${Utils.formatPoints(q.points)} đ`;
      } else {
        status.className = "review-status review-essay";
        status.textContent = `✍️ Tự luận (${Utils.formatPoints(q.points)} đ - GV chấm)`;
      }

      header.appendChild(badge);
      header.appendChild(status);
      card.appendChild(header);

      const qText = document.createElement("div");
      qText.className = "question-text";
      qText.innerHTML = Utils.sanitize(q.question);
      card.appendChild(qText);

      if (q.type === "mcq") {
        const detail = document.createElement("div");
        detail.innerHTML = `<p><strong>Con chọn:</strong> ${item.chosen ? `${item.chosen}. ${Utils.sanitize(q.options[item.chosen])}` : "<em>Chưa chọn</em>"}</p>
          <p><strong>Đáp án đúng:</strong> ${q.answer}. ${Utils.sanitize(q.options[q.answer])}</p>`;
        card.appendChild(detail);

        if (q.explanation) {
          const exp = document.createElement("div");
          exp.className = "explanation-box";
          exp.innerHTML = `<strong>Giải thích:</strong> ${Utils.sanitize(q.explanation)}`;
          card.appendChild(exp);
        }
      } else if (q.type === "true_false") {
        item.subResults.forEach(({ sub, chosen, isCorrect }) => {
          const row = document.createElement("div");
          row.className = `tf-review-item ${isCorrect ? "is-correct" : "is-wrong"}`;
          const chosenLabel =
            chosen === true ? "Đúng" : chosen === false ? "Sai" : "Chưa chọn";
          const correctLabel = sub.answer ? "Đúng" : "Sai";
          row.innerHTML = `<div><strong>${Utils.sanitize(sub.key)})</strong> ${Utils.sanitize(sub.text)}</div>
            <div style="margin-top:6px;">
              <strong>${isCorrect ? "✅ Đúng" : "❌ Sai"}</strong> — Con chọn: <strong>${chosenLabel}</strong> | Đáp án: <strong>${correctLabel}</strong>
            </div>
            ${sub.explanation ? `<div style="margin-top:4px;font-size:0.92rem;"><em>Giải thích:</em> ${Utils.sanitize(sub.explanation)}</div>` : ""}`;
          card.appendChild(row);
        });
      } else if (q.type === "essay") {
        const studentAns = document.createElement("div");
        const pTitle = document.createElement("p");
        const strong = document.createElement("strong");
        strong.textContent = "Bài làm của con: ";
        pTitle.appendChild(strong);
        const ansSpan = document.createElement("span");
        ansSpan.textContent = item.text || "(Không nhập nội dung chữ)";
        pTitle.appendChild(ansSpan);
        studentAns.appendChild(pTitle);

        if (item.images && item.images.length > 0) {
          const imgNote = document.createElement("p");
          imgNote.textContent = `Đã đính kèm ${item.images.length} ảnh bài làm.`;
          studentAns.appendChild(imgNote);
        }
        card.appendChild(studentAns);

        // Mở khóa Hướng dẫn giải chi tiết sau khi nộp
        const sol = document.createElement("div");
        sol.className = "solution-box";
        sol.innerHTML = `<strong>Hướng dẫn giải chi tiết:</strong><br>${Utils.sanitize(q.solution)}`;
        card.appendChild(sol);
      }

      reviewContainer.appendChild(card);
    });

    Utils.renderMath(reviewContainer);
  },

  async sendPayloadToServer(payload) {
    const box = this.els["sync-status-box"];
    const textEl = this.els["sync-status-text"];
    const resendBtn = this.els["btn-resend-current"];

    box.className = "sync-status sync-loading";
    textEl.textContent = "⏳ Đang lưu kết quả lên hệ thống...";
    resendBtn.classList.add("hidden");

    try {
      await Api.submitWithRetry(payload, (attempt, maxRetries) => {
        box.className = "sync-status sync-warn";
        textEl.textContent = `⚠️ Mạng yếu, đang thử gửi lại lần ${attempt}/${maxRetries}...`;
      });

      Storage.removePendingSubmission(payload.submissionId);
      this.refreshPendingBanner();
      box.className = "sync-status sync-ok";
      textEl.textContent = "✅ Đã lưu kết quả thành công!";
      resendBtn.classList.add("hidden");
    } catch (err) {
      const saveInfo = Storage.savePendingSubmission(payload);
      this.refreshPendingBanner();
      box.className = "sync-status sync-warn";
      textEl.textContent = saveInfo.savedWithImages
        ? `⚠️ Chưa lưu được (${err.message}). Bài đã được lưu tạm trên máy và sẽ tự gửi khi có mạng.`
        : `⚠️ Chưa lưu được (${err.message}). Phần trắc nghiệm & chữ đã lưu tạm; ảnh không lưu tạm được do bộ nhớ đầy.`;
      resendBtn.classList.remove("hidden");
    }
  },

  resendCurrentSubmission() {
    if (this.state.lastSubmittedPayload) {
      this.sendPayloadToServer(this.state.lastSubmittedPayload);
    }
  },

  refreshPendingBanner() {
    const pending = Storage.getPendingSubmissions();
    if (pending.length === 0) {
      this.els["pending-banner"].classList.add("hidden");
      return;
    }
    this.els["pending-text"].textContent =
      `Bạn có ${pending.length} bài làm chưa gửi được do mất mạng.`;
    this.els["pending-banner"].classList.remove("hidden");
  },

  async tryFlushPendingQueue(manualTrigger = false) {
    if (!navigator.onLine || !Api.isConfigured()) return;
    const pending = Storage.getPendingSubmissions();
    if (pending.length === 0) return;

    const btn = this.els["btn-retry-pending"];
    btn.disabled = true;
    btn.textContent = "Đang gửi...";

    for (const payload of pending) {
      try {
        await Api.postOnce(payload);
        Storage.removePendingSubmission(payload.submissionId);
      } catch {
        // Giữ lại trong hàng đợi để thử lại sau
      }
    }

    btn.disabled = false;
    btn.textContent = "Gửi lại ngay";
    this.refreshPendingBanner();

    if (manualTrigger && Storage.getPendingSubmissions().length > 0) {
      this.els["pending-text"].textContent =
        "Vẫn chưa gửi được bài. Vui lòng kiểm tra kết nối mạng và thử lại.";
    }
  },

  goHome() {
    Timer.stop();
    this.state.isExamActive = false;
    this.state.isSubmitting = false;
    this.showScreen("screen-home");
    this.refreshPendingBanner();
  },

  showScreen(screenId) {
    ["screen-home", "screen-exam", "screen-result"].forEach((id) => {
      this.els[id].classList.toggle("hidden", id !== screenId);
    });
    window.scrollTo({ top: 0, behavior: "instant" });
  },

  openModal(title, message, confirmLabel = "Đồng ý", cancelLabel = "Hủy") {
    this.els["modal-title"].textContent = title;
    this.els["modal-message"].textContent = message;
    this.els["modal-btn-confirm"].textContent = confirmLabel;
    this.els["modal-btn-cancel"].textContent = cancelLabel;
    this.els["modal-overlay"].classList.remove("hidden");
    this.els["modal-btn-confirm"].focus();

    return new Promise((resolve) => {
      this.modalResolve = resolve;
    });
  },

  closeModal(result) {
    this.els["modal-overlay"].classList.add("hidden");
    if (typeof this.modalResolve === "function") {
      const fn = this.modalResolve;
      this.modalResolve = null;
      fn(result);
    }
  },
};

document.addEventListener("DOMContentLoaded", () => {
  UI.init();
});

"use strict";

/**
 * === CẤU HÌNH TẬP TRUNG DUY NHẤT ===
 * Giáo viên cập nhật GAS_URL và SECRET_TOKEN khớp với file gas/Code.gs.
 */
const CONFIG = {
  GAS_URL:
    "https://script.google.com/macros/s/AKfycbxWkAjI5YksRBPYXYaLMb_3-wMHstojwOhp413M_eDnGtJqYb2VvnCj0q7tefbym9R3hQ/exec",
  SECRET_TOKEN: "TOAN5_HANOI_2026",
  DATA_GRADES_PATH: "data/grades.json",
  SHOW_DISABLED_GRADES: false,

  DEFAULT_DURATION_MIN: 45,
  IMAGE_MAX_SIDE: 1280,
  IMAGE_QUALITY: 0.7,
  MAX_IMAGES_PER_QUESTION: 2,
  MAX_IMAGE_KB_AFTER_COMPRESS: 400,

  // Các ngưỡng kỹ thuật nội bộ
  MAX_RAW_IMAGE_MB: 15,
  MAX_TOTAL_PAYLOAD_BYTES: 6 * 1024 * 1024,
  FETCH_TIMEOUT_MS: 60000,
  AI_GRADE_TIMEOUT_MS: 120000,
  RETRY_DELAYS_MS: [2000, 5000, 10000],
  DRAFT_DEBOUNCE_MS: 500,
  TIMER_TICK_MS: 300,
  TIMER_WARNING_SEC: 300,
  MIN_IMAGE_QUALITY: 0.4,
  IMAGE_QUALITY_STEP: 0.1,
  MAX_COMPRESS_PASSES: 6,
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

  normalizeShortAnswer(raw) {
    let val = String(raw || "")
      .trim()
      .replace(/[\u2212\u2013\uFF0D]/g, "-")
      .toLowerCase()
      .replace(/\s+/g, "");
    // Chuyển dấu phẩy thập phân thành dấu chấm để so khớp 2,5 và 2.5
    if (/^-?\d+,\d+$/.test(val)) {
      val = val.replace(",", ".");
    }
    // Chuẩn hóa số thập phân kết thúc bằng .0 hoặc số 0 thừa (vd 2.50 -> 2.5)
    if (/^-?\d+\.\d+$/.test(val)) {
      const n = Number(val);
      if (Number.isFinite(n)) val = String(n);
    }
    if (val === "-0") val = "0";
    return val;
  },

  parseNumericAnswer(raw) {
    const cleaned = String(raw || "")
      .trim()
      .replace(/[\u2212\u2013\uFF0D]/g, "-")
      .replace(/\s+/g, "");
    if (!cleaned) return null;

    if (/^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(cleaned)) {
      const num = Number(cleaned.replace(",", "."));
      return Number.isFinite(num) ? num : null;
    }

    const fracMatch = cleaned.match(
      /^([+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+))\/([+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+))$/,
    );
    if (fracMatch) {
      const num = Number(fracMatch[1].replace(",", "."));
      const den = Number(fracMatch[2].replace(",", "."));
      if (Number.isFinite(num) && Number.isFinite(den) && den !== 0) {
        const val = num / den;
        return Number.isFinite(val) ? val : null;
      }
    }
    return null;
  },

  isThousandsGroupedVariant(raw, primaryNumeric) {
    if (primaryNumeric === null || Math.abs(primaryNumeric) < 1000) return false;
    const cleaned = String(raw || "").trim();
    return /^\d{1,3}(?:\.\d{3})+$/.test(cleaned);
  },

  prefersReducedMotion() {
    try {
      return Boolean(
        window.matchMedia &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      );
    } catch {
      return false;
    }
  },

  scrollIntoViewSafe(el, block = "start") {
    if (!el || typeof el.scrollIntoView !== "function") return;
    el.scrollIntoView({
      behavior: this.prefersReducedMotion() ? "auto" : "smooth",
      block,
    });
  },

  generateUUID() {
    if (
      typeof crypto !== "undefined" &&
      typeof crypto.randomUUID === "function"
    ) {
      return crypto.randomUUID();
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  },

  isSafeImagePath(path) {
    const str = String(path || "").trim();
    if (!str) return false;
    if (/^(javascript|vbscript|data):/i.test(str)) return false;
    return /^(assets|data)\/[^\s"'<>]+$/i.test(str) || /^https:\/\/[^\s"'<>]+$/i.test(str);
  },

  /**
   * Làm sạch HTML từ JSON đề.
   * Cho phép định dạng văn bản, danh sách, bảng số liệu; loại bỏ script/event/thuộc tính lạ.
   */
  sanitize(htmlStr) {
    const allowedTags = new Set([
      "B",
      "I",
      "BR",
      "SUB",
      "SUP",
      "STRONG",
      "EM",
      "P",
      "UL",
      "OL",
      "LI",
      "TABLE",
      "THEAD",
      "TBODY",
      "TR",
      "TH",
      "TD",
      "DIV",
      "SPAN",
      "CODE",
      "PRE",
    ]);
    const template = document.createElement("template");
    template.innerHTML = String(htmlStr || "").replace(/\n/g, "<br>");

    const walk = (node) => {
      const children = Array.from(node.childNodes);
      for (const child of children) {
        if (child.nodeType === Node.ELEMENT_NODE) {
          if (!allowedTags.has(child.tagName)) {
            const textNode = document.createTextNode(child.textContent || "");
            node.replaceChild(textNode, child);
          } else {
            const attrs = Array.from(child.attributes);
            for (const attr of attrs) {
              const name = attr.name.toLowerCase();
              const isTableSpan =
                (child.tagName === "TD" || child.tagName === "TH") &&
                (name === "colspan" || name === "rowspan") &&
                /^\d+$/.test(attr.value);
              const isTokenClass =
                child.tagName === "SPAN" &&
                name === "class" &&
                /^tok-(tag|attr|str|blank|sel|prop|val|punct|comment)$/.test(
                  attr.value.trim(),
                );
              if (!isTableSpan && !isTokenClass) {
                child.removeAttribute(attr.name);
              }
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
    const renderOptions = {
      delimiters: [
        { left: "$$", right: "$$", display: true },
        { left: "$", right: "$", display: false },
      ],
      throwOnError: false,
    };
    const renderSingle = (target) => {
      try {
        window.renderMathInElement(target, renderOptions);
      } catch (err) {
        console.warn("KaTeX render cảnh báo:", err);
      }
    };

    const cards =
      typeof rootElement.querySelectorAll === "function"
        ? Array.from(rootElement.querySelectorAll(".question-card"))
        : [];
    if (cards.length > 20 && typeof window.requestAnimationFrame === "function") {
      const chunkSize = 10;
      let idx = 0;
      const runBatch = () => {
        const end = Math.min(idx + chunkSize, cards.length);
        for (; idx < end; idx++) {
          renderSingle(cards[idx]);
        }
        if (idx < cards.length) {
          window.requestAnimationFrame(runBatch);
        }
      };
      window.requestAnimationFrame(runBatch);
      return;
    }

    renderSingle(rootElement);
  },

  formatPoints(num) {
    return Number(Number(num || 0).toFixed(2))
      .toString()
      .replace(".", ",");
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
 * === QUẢN LÝ LOCALSTORAGE (KHỐI LỚP, NHÁP, LỊCH SỬ, HÀNG ĐỢI GỬI LẠI) ===
 */
const Storage = {
  KEY_LAST_GRADE: "toan_k12_last_grade",
  KEY_LAST_STUDENT: "toan_k12_last_student",
  KEY_DRAFT_PREFIX: "toan_k12_draft_",
  KEY_PENDING: "toan_k12_pending_submissions",
  KEY_HISTORY: "toan_k12_history",
  KEY_HISTORY_LOG: "toan_k12_history_log_v1",
  KEY_SAVED_REVIEWS: "toan_k12_saved_reviews_v1",
  MAX_HISTORY_LOGS: 50,
  MAX_SAVED_REVIEWS: 10,

  getLastGrade() {
    try {
      const raw = localStorage.getItem(this.KEY_LAST_GRADE);
      if (!raw) return null;
      const trimmed = String(raw).trim();
      return trimmed || null;
    } catch {
      return null;
    }
  },

  saveLastGrade(grade) {
    try {
      localStorage.setItem(this.KEY_LAST_GRADE, String(grade));
    } catch {
      // Bỏ qua
    }
  },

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
      // Bỏ qua
    }
  },

  getDraftKey(grade, examId, studentName) {
    return `${this.KEY_DRAFT_PREFIX}lop${grade}_${examId}__${Utils.removeDiacritics(studentName)}`;
  },

  loadDraft(grade, examId, studentName) {
    try {
      const raw = localStorage.getItem(
        this.getDraftKey(grade, examId, studentName),
      );
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  },

  saveDraft(grade, examId, studentName, draftData) {
    try {
      localStorage.setItem(
        this.getDraftKey(grade, examId, studentName),
        JSON.stringify(draftData),
      );
    } catch (err) {
      console.warn("Không thể lưu nháp vào localStorage:", err);
    }
  },

  clearDraft(grade, examId, studentName) {
    try {
      localStorage.removeItem(this.getDraftKey(grade, examId, studentName));
    } catch {
      // Bỏ qua
    }
  },

  pruneOldDrafts(maxAgeDays = 30) {
    try {
      if (
        typeof localStorage.length !== "number" ||
        typeof localStorage.key !== "function"
      ) {
        return 0;
      }
      const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
      const toRemove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith(this.KEY_DRAFT_PREFIX)) continue;
        try {
          const parsed = JSON.parse(localStorage.getItem(key) || "null");
          const ts = parsed && Number(parsed.updatedAt || parsed.startTime || 0);
          if (ts > 0 && ts < cutoff) {
            toRemove.push(key);
          }
        } catch {
          toRemove.push(key);
        }
      }
      toRemove.forEach((k) => localStorage.removeItem(k));
      return toRemove.length;
    } catch {
      return 0;
    }
  },

  getHistoryMap() {
    try {
      const raw = localStorage.getItem(this.KEY_HISTORY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  },

  getExamHistory(grade, examId) {
    const map = this.getHistoryMap();
    return map[`lop${grade}__${examId}`] || null;
  },

  saveExamHistory(grade, examId, record) {
    try {
      const map = this.getHistoryMap();
      const key = `lop${grade}__${examId}`;
      const prev = map[key];
      const bestAutoScore = prev
        ? Math.max(Number(prev.bestAutoScore || 0), Number(record.autoScore || 0))
        : Number(record.autoScore || 0);
      map[key] = {
        ...record,
        bestAutoScore,
        attempts: (prev && Number(prev.attempts)) ? prev.attempts + 1 : 1,
        updatedAt: Date.now(),
      };
      localStorage.setItem(this.KEY_HISTORY, JSON.stringify(map));
    } catch {
      // Bỏ qua
    }
  },

  getHistoryLogs() {
    try {
      const raw = localStorage.getItem(this.KEY_HISTORY_LOG);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  },

  addHistoryLog(entry) {
    try {
      const list = this.getHistoryLogs().filter(
        (item) => item && item.submissionId !== entry.submissionId,
      );
      list.unshift({
        ...entry,
        submittedAt: entry.submittedAt || Date.now(),
      });
      const trimmed = list.slice(0, this.MAX_HISTORY_LOGS);
      localStorage.setItem(this.KEY_HISTORY_LOG, JSON.stringify(trimmed));
    } catch {
      // Bỏ qua
    }
  },

  updateHistoryLog(submissionId, patch) {
    if (!submissionId) return;
    try {
      const list = this.getHistoryLogs();
      let changed = false;
      const updated = list.map((item) => {
        if (item && item.submissionId === submissionId) {
          changed = true;
          return { ...item, ...patch };
        }
        return item;
      });
      if (changed) {
        localStorage.setItem(this.KEY_HISTORY_LOG, JSON.stringify(updated));
      }
    } catch {
      // Bỏ qua
    }
  },

  getSavedReviews() {
    try {
      const raw = localStorage.getItem(this.KEY_SAVED_REVIEWS);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  },

  getSavedReview(submissionId) {
    if (!submissionId) return null;
    return (
      this.getSavedReviews().find(
        (item) => item && item.submissionId === submissionId,
      ) || null
    );
  },

  saveReviewRecord(record) {
    if (!record || !record.submissionId) return;
    const list = this.getSavedReviews().filter(
      (item) => item && item.submissionId !== record.submissionId,
    );
    list.unshift(record);
    let trimmed = list.slice(0, this.MAX_SAVED_REVIEWS);
    while (trimmed.length > 0) {
      try {
        localStorage.setItem(this.KEY_SAVED_REVIEWS, JSON.stringify(trimmed));
        return;
      } catch {
        trimmed = trimmed.slice(0, trimmed.length - 1);
      }
    }
  },

  updateSavedReviewAi(submissionId, aiGrading) {
    if (!submissionId || !aiGrading) return;
    try {
      const list = this.getSavedReviews();
      let changed = false;
      const updated = list.map((item) => {
        if (item && item.submissionId === submissionId) {
          changed = true;
          return { ...item, aiGrading };
        }
        return item;
      });
      if (changed) {
        localStorage.setItem(this.KEY_SAVED_REVIEWS, JSON.stringify(updated));
      }
    } catch {
      // Bỏ qua
    }
  },

  clearAllHistory() {
    try {
      localStorage.removeItem(this.KEY_HISTORY_LOG);
      localStorage.removeItem(this.KEY_HISTORY);
      localStorage.removeItem(this.KEY_SAVED_REVIEWS);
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
      const lightPayload = {
        ...payload,
        images: [],
        essayQuestions: Array.isArray(payload.essayQuestions)
          ? payload.essayQuestions.map((q) => ({ ...q, images: [] }))
          : [],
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
  _cache: new Map(),
  _ttlMs: 5 * 60 * 1000,

  clearCache() {
    this._cache.clear();
  },

  async fetchJson(relativePath, forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh) {
      const cached = this._cache.get(relativePath);
      if (cached && now - cached.ts < this._ttlMs) {
        return cached.data;
      }
    }

    const isOffline =
      typeof navigator !== "undefined" && navigator.onLine === false;
    const sep = relativePath.includes("?") ? "&" : "?";
    const url =
      forceRefresh || !isOffline
        ? `${relativePath}${sep}v=${now}`
        : relativePath;

    const res = await fetch(url, {
      cache: forceRefresh ? "no-store" : "default",
    });
    if (!res.ok) {
      throw new Error(
        `Không tải được tệp "${relativePath}" (mã lỗi ${res.status}).`,
      );
    }
    let parsed;
    try {
      parsed = await res.json();
    } catch {
      throw new Error(
        `Tệp "${relativePath}" bị lỗi cú pháp JSON. Giáo viên vui lòng kiểm tra lại dấu phẩy hoặc dấu \\\\.`,
      );
    }
    this._cache.set(relativePath, { ts: now, data: parsed });
    return parsed;
  },

  async loadGradesConfig(forceRefresh = false) {
    const data = await this.fetchJson(CONFIG.DATA_GRADES_PATH, forceRefresh);
    if (!data || !Array.isArray(data.levels) || !Array.isArray(data.grades)) {
      throw new Error('Tệp grades.json phải có mảng "levels" và "grades".');
    }
    return data;
  },

  resolveExamFilePath(examListPath, filePath) {
    const raw = String(filePath || "").trim();
    if (!raw) return "";
    if (
      /^(?:https?:)?\/\//i.test(raw) ||
      raw.startsWith("/") ||
      raw.startsWith("data/")
    ) {
      return raw;
    }
    const baseDir = String(examListPath || "").replace(/\/[^/]*$/, "");
    return baseDir ? `${baseDir}/${raw.replace(/^\.\//, "")}` : raw;
  },

  async loadExamList(gradeConfig, forceRefresh = false) {
    const data = await this.fetchJson(gradeConfig.examListPath, forceRefresh);
    if (!data || !Array.isArray(data.exams)) {
      throw new Error(
        `Tệp "${gradeConfig.examListPath}" phải có mảng "exams".`,
      );
    }
    const list = data.exams
      .map((item) => {
        const isDisabled = Boolean(item.disable_timer) || Number(item.duration) === 0;
        return {
          ...item,
          file: this.resolveExamFilePath(gradeConfig.examListPath, item.file),
          disable_timer: isDisabled,
          duration: isDisabled
            ? 0
            : Number(item.duration) > 0
              ? Number(item.duration)
              : CONFIG.DEFAULT_DURATION_MIN,
        };
      })
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    list.configuredTopics = Array.isArray(data.topics)
      ? data.topics.map((t) => String(t || "").trim()).filter(Boolean)
      : [];
    return list;
  },

  async loadExam(filePath, forceRefresh = false) {
    const exam = await this.fetchJson(filePath, forceRefresh);
    const errors = this.validateExam(exam);
    if (errors.length > 0) {
      throw new Error(`Đề thi có lỗi cấu trúc:\n- ${errors.join("\n- ")}`);
    }
    return exam;
  },

  /**
   * Kiểm tra schema file đề, hỗ trợ mcq, true_false, short_answer và essay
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
    const validTypes = ["mcq", "true_false", "short_answer", "word_form_passage", "essay"];

    exam.questions.forEach((q, idx) => {
      const label = `Câu ${q && q.no ? q.no : idx + 1}`;
      if (!q || typeof q !== "object") {
        errors.push(`${label}: dữ liệu không hợp lệ.`);
        return;
      }
      if (!validTypes.includes(q.type)) {
        errors.push(
          `${label}: "type" phải là mcq, true_false, short_answer, word_form_passage hoặc essay.`,
        );
      }
      if (typeof q.points !== "number" || q.points <= 0) {
        errors.push(`${label}: "points" phải là số dương.`);
      } else {
        sumPoints += q.points;
      }
      if (!q.question) {
        errors.push(`${label}: thiếu nội dung "question".`);
      }

      if (q.image && !Utils.isSafeImagePath(q.image)) {
        errors.push(`${label}: đường dẫn "image" không hợp lệ.`);
      }

      if (q.type === "mcq") {
        if (!q.options || typeof q.options !== "object") {
          errors.push(`${label}: thiếu "options".`);
        } else {
          const keys = Object.keys(q.options);
          if (keys.length < 2 || keys.length > 4) {
            errors.push(`${label}: câu trắc nghiệm cần từ 2 đến 4 đáp án.`);
          }
          keys.forEach((k) => {
            if (typeof q.options[k] !== "string" || !q.options[k].trim()) {
              errors.push(`${label}: thiếu nội dung đáp án ${k}.`);
            }
          });
          if (!keys.includes(q.answer)) {
            errors.push(
              `${label}: "answer" phải khớp một trong các đáp án (${keys.join(", ")}).`,
            );
          }
        }
      }

      if (q.type === "true_false") {
        if (!Array.isArray(q.sub_items) || q.sub_items.length === 0) {
          errors.push(`${label}: câu Đúng/Sai phải có mảng "sub_items".`);
        } else {
          if (q.scoring_mode === "thpt_2025" && q.sub_items.length !== 4) {
            errors.push(
              `${label}: chế độ chấm thpt_2025 yêu cầu đúng 4 ý a, b, c, d.`,
            );
          }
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

      if (q.type === "word_form_passage") {
        if (!Array.isArray(q.sub_items) || q.sub_items.length === 0) {
          errors.push(`${label}: bài điền từ đoạn văn phải có mảng "sub_items".`);
        } else {
          q.sub_items.forEach((sub, sIdx) => {
            const subLabel =
              sub && sub.no !== undefined ? `(${sub.no})` : `ô ${sIdx + 1}`;
            if (!sub || (sub.no === undefined && !sub.key)) {
              errors.push(`${label} ${subLabel}: thiếu số thứ tự "no" hoặc "key".`);
            }
            if (
              !sub ||
              sub.answer === undefined ||
              sub.answer === null ||
              String(sub.answer).trim() === ""
            ) {
              errors.push(`${label} ${subLabel}: thiếu đáp án "answer".`);
            }
          });
        }
      }

      if (q.type === "short_answer") {
        const hasAccepted =
          Array.isArray(q.accepted_answers) && q.accepted_answers.length > 0;
        const hasSingle =
          q.answer !== undefined &&
          q.answer !== null &&
          String(q.answer).trim() !== "";
        if (!hasAccepted && !hasSingle) {
          errors.push(
            `${label}: câu điền đáp án cần có "answer" hoặc "accepted_answers".`,
          );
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
  isPaused: false,
  isUntimed: false,
  pausedRemainingMs: 0,
  pausedElapsedMs: 0,
  onTick: null,
  onExpire: null,

  _runTick() {
    if (this.isPaused || this.isUntimed) return;
    const remainingMs = Math.max(0, this.endTime - Date.now());
    const remainingSec = Math.ceil(remainingMs / 1000);
    const isWarning = remainingSec <= CONFIG.TIMER_WARNING_SEC;
    if (typeof this.onTick === "function") {
      this.onTick(remainingSec, isWarning, !this.warnedFiveMin && isWarning);
    }
    if (isWarning) {
      this.warnedFiveMin = true;
    }

    if (remainingMs <= 0) {
      this.stop();
      if (typeof this.onExpire === "function") {
        this.onExpire();
      }
    }
  },

  start(startTimeMs, durationMin, onTick, onExpire) {
    this.stop();
    this.startTime = startTimeMs;
    this.endTime = startTimeMs + durationMin * 60 * 1000;
    this.warnedFiveMin = false;
    this.isPaused = false;
    this.isUntimed = false;
    this.pausedRemainingMs = 0;
    this.pausedElapsedMs = 0;
    this.onTick = onTick;
    this.onExpire = onExpire;

    this._runTick();
    if (!this.isPaused && this.endTime > Date.now()) {
      this.intervalId = setInterval(() => this._runTick(), CONFIG.TIMER_TICK_MS);
    }
  },

  startUntimed(startTimeMs) {
    this.stop();
    this.startTime = startTimeMs;
    this.endTime = 0;
    this.warnedFiveMin = false;
    this.isPaused = false;
    this.isUntimed = true;
    this.pausedRemainingMs = 0;
    this.pausedElapsedMs = 0;
    this.onTick = null;
    this.onExpire = null;
  },

  pause() {
    if (this.isUntimed || this.isPaused || !this.startTime) return false;
    const now = Date.now();
    this.pausedElapsedMs = Math.max(0, Math.min(now, this.endTime) - this.startTime);
    this.pausedRemainingMs = Math.max(0, this.endTime - now);
    this.isPaused = true;
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    return true;
  },

  resume() {
    if (this.isUntimed || !this.isPaused) return false;
    const now = Date.now();
    this.startTime = now - this.pausedElapsedMs;
    this.endTime = now + this.pausedRemainingMs;
    this.isPaused = false;
    this._runTick();
    if (!this.isPaused && this.endTime > Date.now()) {
      this.intervalId = setInterval(() => this._runTick(), CONFIG.TIMER_TICK_MS);
    }
    return true;
  },

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isPaused = false;
  },

  getElapsedMinutes() {
    if (!this.startTime) return 0;
    let elapsedMs = 0;
    if (this.isPaused) {
      elapsedMs = this.pausedElapsedMs;
    } else if (this.isUntimed || this.endTime <= 0) {
      elapsedMs = Math.max(0, Date.now() - this.startTime);
    } else {
      elapsedMs = Math.max(0, Math.min(Date.now(), this.endTime) - this.startTime);
    }
    return Math.round((elapsedMs / 60000) * 10) / 10;
  },

  formatMMSS(totalSec) {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  },
};

/**
 * === NÉN ẢNH CANVAS ===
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
        // Fallback xuống Image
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
    let autoScore = 0;
    let autoMaxScore = 0;
    let essayMaxScore = 0;
    const detailParts = [];
    const essayParts = [];
    const perQuestion = [];

    const typeMeta = {
      mcq: { key: "mcq", label: "Trắc nghiệm", count: 0, correctCount: 0, earned: 0, maxPoints: 0 },
      true_false: { key: "true_false", label: "Đúng / Sai", count: 0, correctCount: 0, earned: 0, maxPoints: 0 },
      short_answer: { key: "short_answer", label: "Điền đáp án", count: 0, correctCount: 0, earned: 0, maxPoints: 0 },
      word_form_passage: { key: "word_form_passage", label: "Điền từ (Đoạn văn)", count: 0, correctCount: 0, earned: 0, maxPoints: 0 },
    };
    const topicMap = {};
    const counts = {
      correct: 0,
      partial: 0,
      wrong: 0,
      unanswered: 0,
      essay: 0,
    };

    const recordBreakdown = (q, status, earned) => {
      if (typeMeta[q.type]) {
        const bucket = typeMeta[q.type];
        bucket.count += 1;
        bucket.earned += earned;
        bucket.maxPoints += q.points;
        if (status === "correct") bucket.correctCount += 1;
      }
      if (q.topic && typeof q.topic === "string" && q.topic.trim()) {
        const topicName = q.topic.trim();
        if (!topicMap[topicName]) {
          topicMap[topicName] = { label: topicName, count: 0, correctCount: 0, earned: 0, maxPoints: 0 };
        }
        topicMap[topicName].count += 1;
        topicMap[topicName].earned += earned;
        topicMap[topicName].maxPoints += q.points;
        if (status === "correct") topicMap[topicName].correctCount += 1;
      }
      if (status === "correct") counts.correct += 1;
      else if (status === "partial") counts.partial += 1;
      else if (status === "wrong") counts.wrong += 1;
      else if (status === "unanswered") counts.unanswered += 1;
      else if (status === "essay") counts.essay += 1;
    };

    exam.questions.forEach((q) => {
      const ans = answers[q.no];

      if (q.type === "mcq") {
        autoMaxScore += q.points;
        const chosen = ans || "";
        const isUnanswered = !chosen;
        const isCorrect = !isUnanswered && chosen === q.answer;
        const earned = isCorrect ? q.points : 0;
        const status = isCorrect ? "correct" : isUnanswered ? "unanswered" : "wrong";
        if (isCorrect) autoScore += q.points;

        detailParts.push(`C${q.no}:${chosen || "-"}`);
        perQuestion.push({
          question: q,
          chosen,
          isCorrect,
          isUnanswered,
          status,
          earned,
        });
        recordBreakdown(q, status, earned);
      } else if (q.type === "true_false") {
        autoMaxScore += q.points;
        const subAnswers = ans && typeof ans === "object" ? ans : {};
        let correctCount = 0;
        let answeredSubCount = 0;
        const subSummary = [];

        const subResults = q.sub_items.map((sub) => {
          const chosen = subAnswers[sub.key];
          if (typeof chosen === "boolean") answeredSubCount += 1;
          const isCorrect =
            typeof chosen === "boolean" && chosen === sub.answer;
          if (isCorrect) correctCount += 1;

          const label = chosen === true ? "Đ" : chosen === false ? "S" : "-";
          subSummary.push(`${sub.key}=${label}`);
          return { sub, chosen, isCorrect };
        });

        let earned = 0;
        if (q.scoring_mode === "thpt_2025") {
          const thptRatios = [0, 0.1, 0.25, 0.5, 1.0];
          earned = q.points * (thptRatios[correctCount] || 0);
        } else {
          earned = (q.points / q.sub_items.length) * correctCount;
        }
        const earnedRounded = Number(earned.toFixed(2));
        const isUnanswered = answeredSubCount === 0;
        const status =
          earnedRounded >= q.points - 1e-6
            ? "correct"
            : isUnanswered
              ? "unanswered"
              : earnedRounded > 0
                ? "partial"
                : "wrong";

        autoScore += earned;
        detailParts.push(`C${q.no}:${subSummary.join(",")}`);
        perQuestion.push({
          question: q,
          subResults,
          correctCount,
          isUnanswered,
          status,
          earned: earnedRounded,
        });
        recordBreakdown(q, status, earnedRounded);
      } else if (q.type === "short_answer") {
        autoMaxScore += q.points;
        const rawInput = typeof ans === "string" ? ans.trim() : "";
        const isUnanswered = !rawInput;
        const normalizedInput = Utils.normalizeShortAnswer(rawInput);

        const acceptedRaw =
          Array.isArray(q.accepted_answers) && q.accepted_answers.length > 0
            ? q.accepted_answers
            : [q.answer];
        const primarySource =
          q.answer !== undefined && q.answer !== null && String(q.answer).trim() !== ""
            ? q.answer
            : acceptedRaw[0];
        const primaryNumeric = Utils.parseNumericAnswer(primarySource);

        const acceptedNormalized = acceptedRaw.map((item) =>
          Utils.isThousandsGroupedVariant(item, primaryNumeric)
            ? String(item || "").trim().toLowerCase().replace(/\s+/g, "")
            : Utils.normalizeShortAnswer(item),
        );

        const rawCompact = rawInput.trim().toLowerCase().replace(/\s+/g, "");
        const stringMatch =
          Boolean(normalizedInput) &&
          (acceptedNormalized.includes(normalizedInput) ||
            (Utils.isThousandsGroupedVariant(rawInput, primaryNumeric) &&
              acceptedNormalized.includes(rawCompact)));

        let numericMatch = false;

        if (primaryNumeric !== null) {
          const inputNumeric = Utils.parseNumericAnswer(rawInput);
          if (inputNumeric !== null) {
            const numericTargets = [primaryNumeric];
            acceptedRaw.forEach((item) => {
              if (Utils.isThousandsGroupedVariant(item, primaryNumeric)) return;
              const parsed = Utils.parseNumericAnswer(item);
              if (parsed !== null) numericTargets.push(parsed);
            });
            numericMatch = numericTargets.some((target) => {
              const tol = 1e-9 * Math.max(1, Math.abs(inputNumeric), Math.abs(target));
              return Math.abs(inputNumeric - target) <= tol;
            });
          }
        }

        const isCorrect = !isUnanswered && (stringMatch || numericMatch);
        const earned = isCorrect ? q.points : 0;
        const status = isCorrect ? "correct" : isUnanswered ? "unanswered" : "wrong";
        if (isCorrect) autoScore += q.points;

        detailParts.push(`C${q.no}:${rawInput || "-"}`);
        perQuestion.push({
          question: q,
          rawInput,
          acceptedDisplay: String(
            q.display_answer !== undefined ? q.display_answer : acceptedRaw[0],
          ),
          isCorrect,
          isUnanswered,
          status,
          earned,
        });
        recordBreakdown(q, status, earned);
      } else if (q.type === "word_form_passage") {
        autoMaxScore += q.points;
        const ansObj = ans && typeof ans === "object" ? ans : {};
        let correctCount = 0;
        let answeredSubCount = 0;
        let earned = 0;
        const subSummary = [];

        const subResults = (q.sub_items || []).map((sub, sIdx) => {
          const subKey = String(
            sub.no !== undefined ? sub.no : sub.key !== undefined ? sub.key : sIdx + 1,
          );
          const rawInput =
            typeof ansObj[subKey] === "string" ? ansObj[subKey].trim() : "";
          const isSubAnswered = rawInput.length > 0;
          if (isSubAnswered) answeredSubCount += 1;

          const expected = String(sub.answer || "").trim().toLowerCase();
          const isCorrect =
            isSubAnswered && rawInput.toLowerCase() === expected;
          const subPoints =
            typeof sub.points === "number" && sub.points > 0
              ? sub.points
              : q.points / q.sub_items.length;
          const subEarned = isCorrect ? Number(subPoints.toFixed(2)) : 0;
          if (isCorrect) {
            correctCount += 1;
            earned += subEarned;
          }

          subSummary.push(`(${subKey})=${rawInput || "-"}`);
          return { sub, subKey, rawInput, isCorrect, subEarned };
        });

        const earnedRounded = Number(earned.toFixed(2));
        const isUnanswered = answeredSubCount === 0;
        const status =
          earnedRounded >= q.points - 1e-6
            ? "correct"
            : isUnanswered
              ? "unanswered"
              : earnedRounded > 0
                ? "partial"
                : "wrong";

        autoScore += earnedRounded;
        detailParts.push(`C${q.no}:${subSummary.join(",")}`);
        perQuestion.push({
          question: q,
          subResults,
          correctCount,
          isUnanswered,
          status,
          earned: earnedRounded,
        });
        recordBreakdown(q, status, earnedRounded);
      } else if (q.type === "essay") {
        essayMaxScore += q.points;
        const text = (ans && ans.text ? ans.text : "").trim();
        essayParts.push(`Câu ${q.no}: ${text || "(Không nhập chữ)"}`);
        perQuestion.push({
          question: q,
          text,
          status: "essay",
          images: ans && Array.isArray(ans.images) ? ans.images : [],
        });
        recordBreakdown(q, "essay", 0);
      }
    });

    const finalizeBuckets = (arr) =>
      arr
        .filter((b) => b.count > 0 && b.maxPoints > 0)
        .map((b) => ({
          ...b,
          earned: Number(b.earned.toFixed(2)),
          maxPoints: Number(b.maxPoints.toFixed(2)),
          pct: Math.round((b.earned / b.maxPoints) * 100),
        }));

    const byType = finalizeBuckets(Object.values(typeMeta));
    const byTopic = finalizeBuckets(Object.values(topicMap));

    return {
      autoScore: Number(autoScore.toFixed(2)),
      autoMaxScore: Number(autoMaxScore.toFixed(2)),
      essayMaxScore: Number(essayMaxScore.toFixed(2)),
      mcqDetails: detailParts.join("; "),
      essayText: essayParts.join("\n"),
      perQuestion,
      breakdown: {
        counts,
        byType,
        byTopic,
      },
    };
  },
};

/**
 * === GỬI DỮ LIỆU VỀ GOOGLE APPS SCRIPT ===
 */
const Api = {
  isConfigured() {
    return (
      CONFIG.GAS_URL &&
      !CONFIG.GAS_URL.includes("THAY_BANG_") &&
      CONFIG.GAS_URL.startsWith("https://script.google.com/")
    );
  },

  calculatePayloadBytes(payload) {
    try {
      return new Blob([JSON.stringify(payload)]).size;
    } catch {
      return JSON.stringify(payload).length;
    }
  },

  async postOnce(payload, timeoutMs = CONFIG.FETCH_TIMEOUT_MS) {
    const bodyStr = JSON.stringify(payload);
    const hasAbort = typeof AbortController === "function";
    const controller = hasAbort ? new AbortController() : null;
    let timeoutId = null;
    const effectiveTimeout = Number(timeoutMs) > 0 ? Number(timeoutMs) : CONFIG.FETCH_TIMEOUT_MS;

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
        reject(new Error(`Hết thời gian chờ máy chủ (${Math.round(effectiveTimeout / 1000)} giây).`));
      }, effectiveTimeout);
    });

    try {
      const response = await Promise.race([fetchPromise, timeoutPromise]);
      const rawText = await response.text();
      if (!response.ok) {
        throw new Error(`Máy chủ phản hồi lỗi HTTP ${response.status}.`);
      }

      let result = null;
      try {
        result = JSON.parse(rawText);
      } catch {
        const err = new Error(
          "Google Apps Script trả về trang HTML thay vì JSON (kiểm tra quyền truy cập Anyone hoặc bản Deploy).",
        );
        err.noRetry = true;
        throw err;
      }

      if (!result || result.ok !== true) {
        const err = new Error(
          (result && result.error) || "Máy chủ không xác nhận đã lưu.",
        );
        err.noRetry = true;
        throw err;
      }
      return result;
    } finally {
      clearTimeout(timeoutId);
    }
  },

  async submitWithRetry(payload, onRetryStatus) {
    if (!this.isConfigured()) {
      throw new Error("Chưa cấu hình GAS_URL hợp lệ trong app.js.");
    }

    let lastError = null;
    const totalAttempts = CONFIG.RETRY_DELAYS_MS.length + 1;

    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
      try {
        return await this.postOnce(payload);
      } catch (err) {
        lastError = err;
        if (err && err.noRetry) {
          throw err;
        }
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
    gradesConfig: null,
    activeLevelId: "thcs",
    selectedGradeConfig: null,
    exams: [],
    filteredExams: [],
    activeTopicFilter: "all",
    selectedExamMeta: null,
    currentExam: null,
    studentName: "",
    startTime: 0,
    answers: {},
    flaggedQuestions: {},
    isExamActive: false,
    isSubmitting: false,
    currentQuestionNo: 1,
    activeScreen: "screen-home",
    activeHomeTab: "exams",
    isHandlingBackConfirm: false,
    isPracticeMode: false,
    activeReviewFilter: "all",
    lastSubmittedPayload: null,
    lastGradedResult: null,
    lastReviewExam: null,
    lastFlaggedSnapshot: {},
  },

  els: {},
  debouncedSaveDraft: null,
  modalResolve: null,
  lastFocusedBeforeModal: null,

  init() {
    this.cacheElements();
    Storage.pruneOldDrafts();
    const lastStudent = Storage.getLastStudent();
    if (lastStudent && this.els["student-input"] && !this.els["student-input"].value) {
      this.els["student-input"].value = lastStudent;
    }
    this.debouncedSaveDraft = Utils.debounce(
      () => this.persistDraft(),
      CONFIG.DRAFT_DEBOUNCE_MS,
    );
    this.setRouteHash("home", false);
    this.bindEvents();
    this.switchHomeTab("exams", false);
    this.refreshNetworkStatus();
    this.registerServiceWorker();
    this.loadInitialData();
    this.refreshPendingBanner();
    this.tryFlushPendingQueue();
  },

  refreshNetworkStatus() {
    const banner = this.els["offline-banner"];
    if (!banner) return;
    const isOffline =
      typeof navigator !== "undefined" && navigator.onLine === false;
    banner.classList.toggle("hidden", !isOffline);
  },

  registerServiceWorker() {
    try {
      if (
        typeof navigator === "undefined" ||
        !("serviceWorker" in navigator) ||
        typeof window === "undefined" ||
        !window.location
      ) {
        return;
      }
      const proto = window.location.protocol;
      const host = window.location.hostname;
      if (
        proto === "https:" ||
        host === "localhost" ||
        host === "127.0.0.1"
      ) {
        navigator.serviceWorker.register("./sw.js").catch((err) => {
          console.warn("Không đăng ký được Service Worker:", err);
        });
      }
    } catch {
      // Bỏ qua nếu môi trường không hỗ trợ
    }
  },

  setRouteHash(hashName, usePush = false) {
    try {
      const targetHash = `#${String(hashName || "home").replace(/^#/, "")}`;
      const url = new URL(window.location.href);
      if (url.hash === targetHash) return;
      url.hash = targetHash;
      if (usePush) {
        window.history.pushState({ screen: targetHash }, "", url.toString());
      } else {
        window.history.replaceState({ screen: targetHash }, "", url.toString());
      }
    } catch {
      // Bỏ qua nếu môi trường không hỗ trợ
    }
  },

  async handlePopState() {
    if (this.state.isExamActive && !this.state.isSubmitting) {
      this.setRouteHash("exam", true);
      if (!this.state.isHandlingBackConfirm && !this.modalResolve) {
        this.state.isHandlingBackConfirm = true;
        try {
          await this.handleCancelExamClick();
        } finally {
          this.state.isHandlingBackConfirm = false;
        }
      }
      return;
    }

    const currentHash = window.location.hash || "#home";
    if (this.modalResolve) {
      this.closeModal(false);
    }
    if (
      this.state.activeScreen === "screen-result" &&
      (currentHash === "#home" || currentHash === "")
    ) {
      this.goHome({ skipHashUpdate: true });
    }
  },

  cacheElements() {
    const ids = [
      "header-title",
      "header-grade-badge",
      "header-home-actions",
      "header-start-summary",
      "offline-banner",
      "screen-home",
      "screen-exam",
      "screen-result",
      "pending-banner",
      "pending-text",
      "btn-retry-pending",
      "level-tabs",
      "grade-grid",
      "student-input",
      "student-error",
      "home-tabs",
      "tab-btn-exams",
      "tab-btn-history",
      "tab-btn-progress",
      "tab-panel-exams",
      "tab-panel-history",
      "tab-panel-progress",
      "progress-empty",
      "exam-list-heading",
      "btn-reload-exams",
      "exam-filters",
      "exam-search-input",
      "exam-topic-select",
      "exam-list-status",
      "exam-list",
      "btn-start-exam",
      "history-card",
      "history-filter-grade",
      "btn-clear-history",
      "history-stats-summary",
      "history-empty",
      "history-list",
      "exam-title-heading",
      "exam-student-label",
      "timer-box",
      "timer-icon",
      "timer-display",
      "timer-warning-tag",
      "btn-toggle-timer",
      "timer-sr-alert",
      "question-nav-list",
      "draft-photo-notice",
      "practice-mode-notice",
      "questions-container",
      "btn-open-submit-top",
      "btn-exam-more",
      "exam-more-menu",
      "btn-cancel-exam",
      "btn-open-submit",
      "result-heading",
      "result-meta",
      "score-label",
      "result-score",
      "score-note",
      "sync-status-box",
      "sync-status-text",
      "btn-resend-current",
      "btn-retry-ai",
      "btn-back-home",
      "btn-retry-wrong",
      "btn-scroll-review",
      "result-breakdown-card",
      "breakdown-overview",
      "breakdown-advice",
      "breakdown-list",
      "review-filters",
      "review-container",
      "modal-overlay",
      "modal-title",
      "modal-message",
      "modal-actions",
      "modal-btn-extra",
      "modal-btn-cancel",
      "modal-btn-confirm",
      "home-mascot-hero",
      "mascot-greeting-title",
      "mascot-greeting-text",
      "quest-badge-1",
      "quest-badge-2",
      "quest-badge-3",
      "result-mascot-wrap",
      "result-mascot-cheer",
    ];
    ids.forEach((id) => {
      this.els[id] = document.getElementById(id);
    });
  },

  bindEvents() {
    this.els["student-input"].addEventListener("input", () =>
      this.onStudentInputChange(),
    );
    this.els["student-input"].addEventListener("blur", () =>
      this.validateStudentInputInline(),
    );
    this.els["exam-search-input"].addEventListener("input", () =>
      this.applyExamFilters(),
    );
    if (this.els["exam-topic-select"]) {
      this.els["exam-topic-select"].addEventListener("change", () => {
        this.state.activeTopicFilter =
          this.els["exam-topic-select"].value || "all";
        this.applyExamFilters();
      });
    }
    this.els["btn-reload-exams"].addEventListener("click", () => {
      if (this.state.selectedGradeConfig) {
        this.loadExamsForGrade(this.state.selectedGradeConfig, true);
      }
    });
    this.els["btn-start-exam"].addEventListener("click", () =>
      this.handleStartClick(),
    );

    const homeTabs = this.els["home-tabs"];
    if (homeTabs) {
      this.setupRovingRadioGroup(homeTabs, ".home-tab");
      ["exams", "history", "progress"].forEach((tabKey) => {
        const btn = this.els[`tab-btn-${tabKey}`];
        if (btn) {
          btn.addEventListener("click", () => this.switchHomeTab(tabKey, true));
        }
      });
    }

    this.els["history-filter-grade"].addEventListener("change", () =>
      this.renderHistorySection(),
    );
    this.els["btn-clear-history"].addEventListener("click", () =>
      this.handleClearHistory(),
    );
    this.els["btn-toggle-timer"].addEventListener("click", () =>
      this.handleToggleTimer(),
    );
    if (this.els["btn-exam-more"] && this.els["exam-more-menu"]) {
      this.els["btn-exam-more"].addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleExamMoreMenu();
      });
    }
    this.els["btn-cancel-exam"].addEventListener("click", () => {
      this.closeExamMoreMenu();
      this.handleCancelExamClick();
    });
    if (this.els["btn-open-submit-top"]) {
      this.els["btn-open-submit-top"].addEventListener("click", () => {
        this.closeExamMoreMenu();
        this.handleManualSubmitClick();
      });
    }
    this.els["btn-open-submit"].addEventListener("click", () =>
      this.handleManualSubmitClick(),
    );
    this.els["btn-back-home"].addEventListener("click", () => this.goHome());
    if (this.els["btn-retry-wrong"]) {
      this.els["btn-retry-wrong"].addEventListener("click", () =>
        this.startRetryWrongPractice(),
      );
    }
    this.els["btn-scroll-review"].addEventListener("click", () => {
      Utils.scrollIntoViewSafe(this.els["review-container"], "start");
    });
    this.els["btn-resend-current"].addEventListener("click", () =>
      this.resendCurrentSubmission(),
    );
    this.els["btn-retry-ai"].addEventListener("click", () =>
      this.retryAiGrading(),
    );
    this.els["btn-retry-pending"].addEventListener("click", () =>
      this.tryFlushPendingQueue(true),
    );

    if (this.els["modal-btn-extra"]) {
      this.els["modal-btn-extra"].addEventListener("click", () =>
        this.closeModal("extra"),
      );
    }
    this.els["modal-btn-cancel"].addEventListener("click", () =>
      this.closeModal(false),
    );
    this.els["modal-btn-confirm"].addEventListener("click", () =>
      this.closeModal(true),
    );
    this.els["modal-overlay"].addEventListener("click", (e) => {
      if (e.target === this.els["modal-overlay"]) {
        this.closeModal(false);
      }
    });

    document.addEventListener("click", (e) => {
      const menu = this.els["exam-more-menu"];
      const btn = this.els["btn-exam-more"];
      if (
        menu &&
        !menu.classList.contains("hidden") &&
        !menu.contains(e.target) &&
        (!btn || !btn.contains(e.target))
      ) {
        this.closeExamMoreMenu();
      }
    });

    document.addEventListener("keydown", (e) => {
      const overlay = this.els["modal-overlay"];
      if (overlay && !overlay.classList.contains("hidden")) {
        this.handleModalKeydown(e);
        return;
      }
      if (e.key === "Escape") {
        const menu = this.els["exam-more-menu"];
        if (menu && !menu.classList.contains("hidden")) {
          e.preventDefault();
          this.closeExamMoreMenu(true);
        }
      }
    });
    window.addEventListener("popstate", () => this.handlePopState());

    window.addEventListener("beforeunload", (e) => {
      if (this.state.isExamActive && !this.state.isSubmitting) {
        e.preventDefault();
        e.returnValue = "";
      }
    });

    window.addEventListener("online", () => {
      this.refreshNetworkStatus();
      this.tryFlushPendingQueue();
    });

    window.addEventListener("offline", () => {
      this.refreshNetworkStatus();
    });

    window.addEventListener("load", () => {
      Utils.renderMath(document.body);
    });
  },

  switchHomeTab(tabKey, focusTab = false) {
    const keys = ["exams", "history", "progress"];
    const target = keys.includes(tabKey) ? tabKey : "exams";
    this.state.activeHomeTab = target;
    keys.forEach((k) => {
      const btn = this.els[`tab-btn-${k}`];
      const panel = this.els[`tab-panel-${k}`];
      const active = k === target;
      if (btn) {
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-selected", String(active));
        btn.setAttribute("tabindex", active ? "0" : "-1");
        if (active && focusTab && typeof btn.focus === "function") {
          btn.focus();
        }
      }
      if (panel) {
        panel.classList.toggle("hidden", !active);
      }
    });
  },

  toggleExamMoreMenu() {
    const menu = this.els["exam-more-menu"];
    const btn = this.els["btn-exam-more"];
    if (!menu) return;
    const isOpen = !menu.classList.contains("hidden");
    if (isOpen) {
      this.closeExamMoreMenu();
    } else {
      menu.classList.remove("hidden");
      if (btn) btn.setAttribute("aria-expanded", "true");
    }
  },

  closeExamMoreMenu(restoreFocus = false) {
    const menu = this.els["exam-more-menu"];
    const btn = this.els["btn-exam-more"];
    if (menu) menu.classList.add("hidden");
    if (btn) {
      btn.setAttribute("aria-expanded", "false");
      if (restoreFocus && typeof btn.focus === "function") {
        btn.focus();
      }
    }
  },

  handleModalKeydown(e) {
    const overlay = this.els["modal-overlay"];
    if (!overlay || overlay.classList.contains("hidden")) return;

    if (e.key === "Escape") {
      e.preventDefault();
      this.closeModal(false);
      return;
    }

    if (e.key === "Tab") {
      const focusables = [
        this.els["modal-btn-extra"],
        this.els["modal-btn-cancel"],
        this.els["modal-btn-confirm"],
      ].filter(
        (el) => el && !el.classList.contains("hidden") && !el.disabled,
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first || !overlay.contains(document.activeElement)) {
          e.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !overlay.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    }
  },

  setupRovingRadioGroup(container, itemSelector, onActivate) {
    if (!container) return;
    const items = Array.from(container.querySelectorAll(itemSelector)).filter(
      (el) => !el.disabled,
    );
    if (items.length === 0) return;

    const checkedIndex = items.findIndex(
      (el) =>
        el.getAttribute("aria-checked") === "true" ||
        el.getAttribute("aria-selected") === "true",
    );
    const activeIndex = checkedIndex >= 0 ? checkedIndex : 0;
    items.forEach((el, idx) => {
      el.setAttribute("tabindex", idx === activeIndex ? "0" : "-1");
    });

    if (container.dataset.rovingBound === "1") return;
    container.dataset.rovingBound = "1";
    container.addEventListener("keydown", (e) => {
      const key = e.key;
      if (
        !["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(
          key,
        )
      ) {
        return;
      }
      const enabled = Array.from(
        container.querySelectorAll(itemSelector),
      ).filter((el) => !el.disabled);
      if (enabled.length === 0) return;

      const curIdx = enabled.indexOf(document.activeElement);
      let nextIdx = curIdx >= 0 ? curIdx : 0;
      if (key === "ArrowRight" || key === "ArrowDown") {
        nextIdx = (nextIdx + 1) % enabled.length;
      } else if (key === "ArrowLeft" || key === "ArrowUp") {
        nextIdx = (nextIdx - 1 + enabled.length) % enabled.length;
      } else if (key === "Home") {
        nextIdx = 0;
      } else if (key === "End") {
        nextIdx = enabled.length - 1;
      }

      e.preventDefault();
      enabled.forEach((el, i) =>
        el.setAttribute("tabindex", i === nextIdx ? "0" : "-1"),
      );
      const target = enabled[nextIdx];
      target.focus();
      if (typeof onActivate === "function") {
        onActivate(target);
      } else {
        target.click();
      }
    });
  },

  async loadInitialData() {
    try {
      const config = await ExamLoader.loadGradesConfig();
      this.state.gradesConfig = config;

      const enabledGrades = config.grades.filter((g) => g.enabled);
      if (enabledGrades.length === 0) {
        this.els["grade-grid"].innerHTML =
          '<div class="status-box error">Chưa có khối lớp nào được kích hoạt trong data/grades.json.</div>';
        return;
      }

      this.populateHistoryGradeFilter(enabledGrades);
      this.renderHistorySection();

      // Ưu tiên ?lop=X trên URL -> lớp gần nhất trong localStorage -> lớp đầu tiên đang bật
      const urlParams = new URLSearchParams(window.location.search);
      const urlGradeParam = (urlParams.get("lop") || "").trim();
      const lastGradeParam = Storage.getLastGrade();

      const targetGrade =
        (urlGradeParam &&
          enabledGrades.find((g) => String(g.grade) === urlGradeParam)) ||
        (lastGradeParam &&
          enabledGrades.find(
            (g) => String(g.grade) === String(lastGradeParam),
          )) ||
        enabledGrades[0];

      this.state.activeLevelId = targetGrade.level;
      this.renderLevelTabs();
      this.renderGradeButtons();
      await this.selectGrade(targetGrade);
    } catch (err) {
      this.els["grade-grid"].innerHTML = "";
      const box = document.createElement("div");
      box.className = "status-box error";
      box.textContent = err.message || "Không tải được cấu hình khối lớp.";
      this.els["grade-grid"].appendChild(box);
    }
  },

  getGradeLabel(grade) {
    if (
      this.state.gradesConfig &&
      Array.isArray(this.state.gradesConfig.grades)
    ) {
      const found = this.state.gradesConfig.grades.find(
        (g) => String(g.grade) === String(grade),
      );
      if (found && found.name) return found.name;
    }
    if (String(grade) === "dai-hoc") return "Đại học";
    const num = Number(grade);
    if (Number.isInteger(num) && num >= 1 && num <= 12) return `Lớp ${num}`;
    return String(grade || "");
  },

  getVisibleLevels() {
    const { levels, grades } = this.state.gradesConfig;
    if (CONFIG.SHOW_DISABLED_GRADES) return levels;
    return levels.filter((lvl) =>
      grades.some((g) => g.level === lvl.id && g.enabled),
    );
  },

  renderLevelTabs() {
    const visibleLevels = this.getVisibleLevels();
    const tabsEl = this.els["level-tabs"];
    const hadFocus = Boolean(
      document.activeElement && tabsEl.contains(document.activeElement),
    );
    tabsEl.innerHTML = "";

    // Chỉ hiện tab chuyển cấp khi có >= 2 cấp học được bật
    if (visibleLevels.length <= 1) {
      tabsEl.classList.add("hidden");
      return;
    }

    tabsEl.classList.remove("hidden");
    let activeBtn = null;
    visibleLevels.forEach((lvl) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const isActive = lvl.id === this.state.activeLevelId;
      btn.className = `level-tab${isActive ? " active" : ""}`;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(isActive));
      btn.textContent = lvl.name;
      if (isActive) activeBtn = btn;
      btn.addEventListener("click", () => {
        this.state.activeLevelId = lvl.id;
        this.renderLevelTabs();
        this.renderGradeButtons();
        const firstEnabled = this.state.gradesConfig.grades.find(
          (g) => g.level === lvl.id && g.enabled,
        );
        if (firstEnabled) {
          this.selectGrade(firstEnabled);
        }
      });
      tabsEl.appendChild(btn);
    });
    this.setupRovingRadioGroup(tabsEl, ".level-tab");
    if (hadFocus && activeBtn) activeBtn.focus();
  },

  renderGradeButtons() {
    const { grades } = this.state.gradesConfig;

    const gradeGrid = this.els["grade-grid"];
    const hadFocus = Boolean(
      document.activeElement && gradeGrid.contains(document.activeElement),
    );
    gradeGrid.innerHTML = "";

    const levelGrades = grades.filter((g) => {
      if (g.level !== this.state.activeLevelId) return false;
      return CONFIG.SHOW_DISABLED_GRADES ? true : g.enabled;
    });

    let selectedBtn = null;
    levelGrades.forEach((gradeCfg) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "grade-btn";
      btn.dataset.grade = String(gradeCfg.grade);
      btn.setAttribute("role", "radio");
      btn.disabled = !gradeCfg.enabled;

      const isSelected =
        this.state.selectedGradeConfig &&
        this.state.selectedGradeConfig.grade === gradeCfg.grade;
      btn.classList.toggle("selected", Boolean(isSelected));
      btn.setAttribute("aria-checked", String(Boolean(isSelected)));
      if (isSelected) selectedBtn = btn;

      const title = document.createElement("span");
      title.className = "grade-btn-title";
      title.textContent = gradeCfg.name;

      btn.appendChild(title);

      if (gradeCfg.enabled) {
        btn.addEventListener("click", () => this.selectGrade(gradeCfg));
      }
      gradeGrid.appendChild(btn);
    });
    this.setupRovingRadioGroup(gradeGrid, ".grade-btn");
    if (hadFocus && selectedBtn) selectedBtn.focus();
  },

  async selectGrade(gradeCfg) {
    this.state.selectedGradeConfig = gradeCfg;
    this.state.activeLevelId = gradeCfg.level;
    Storage.saveLastGrade(gradeCfg.grade);

    // Cập nhật URL (?lop=X) không reload trang để tiện chia sẻ link đúng lớp
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("lop", String(gradeCfg.grade));
      window.history.replaceState({}, "", url.toString());
    } catch {
      // Bỏ qua nếu trình duyệt không hỗ trợ
    }

    // Cập nhật giao diện theo cấp học & lớp đang chọn (giữ cố định tiêu đề Hệ thống ôn tập MITE)
    document.body.setAttribute("data-level", gradeCfg.level);
    document.title = "Hệ thống ôn tập MITE";
    this.els["header-grade-badge"].textContent = gradeCfg.name;
    this.els["header-grade-badge"].classList.remove("hidden");
    this.els["exam-list-heading"].textContent =
      `Chọn đề luyện tập (${gradeCfg.name})`;

    this.renderGradeButtons();
    await this.loadExamsForGrade(gradeCfg);
  },

  onStudentInputChange() {
    this.els["student-error"].classList.add("hidden");
    this.updateStartButtonState();
  },

  validateStudentInputInline() {
    const raw = Utils.normalizeStudentName(
      this.els["student-input"] ? this.els["student-input"].value : "",
    );
    const errEl = this.els["student-error"];
    if (!errEl) return;
    if (raw && raw.split(/\s+/).filter(Boolean).length < 2) {
      errEl.textContent = "Vui lòng nhập đầy đủ họ và tên (tối thiểu 2 từ).";
      errEl.classList.remove("hidden");
    } else {
      errEl.classList.add("hidden");
    }
  },

  getSelectedStudentName() {
    const input = this.els["student-input"];
    if (!input) return "";
    const normalized = Utils.normalizeStudentName(input.value);
    const words = normalized.split(/\s+/).filter(Boolean);
    return words.length >= 2 ? normalized : "";
  },

  renderExamSkeleton(listEl) {
    listEl.innerHTML = "";
    for (let i = 0; i < 4; i++) {
      const sk = document.createElement("div");
      sk.className = "skeleton-card";
      sk.setAttribute("aria-hidden", "true");
      listEl.appendChild(sk);
    }
  },

  async loadExamsForGrade(gradeCfg, forceRefresh = false) {
    const statusEl = this.els["exam-list-status"];
    const listEl = this.els["exam-list"];
    const filtersEl = this.els["exam-filters"];

    statusEl.className = "status-box hidden";
    statusEl.innerHTML = "";
    this.renderExamSkeleton(listEl);
    filtersEl.classList.add("hidden");
    this.state.selectedExamMeta = null;
    this.updateStartButtonState();

    try {
      const exams = await ExamLoader.loadExamList(gradeCfg, forceRefresh);
      this.state.exams = exams;
      listEl.innerHTML = "";

      const configuredTopics = Array.isArray(exams.configuredTopics)
        ? exams.configuredTopics
        : [];
      this.state.activeTopicFilter = "all";

      if (this.els["exam-search-input"]) {
        this.els["exam-search-input"].value = "";
      }

      if (exams.length === 0 && configuredTopics.length === 0) {
        this.state.filteredExams = [];
        filtersEl.classList.add("hidden");
        this.renderTopicFilterSelect([], gradeCfg, []);
        statusEl.className = "status-box status-empty-friendly";
        statusEl.textContent =
          gradeCfg.grade === "dai-hoc"
            ? "Mục Đại học chưa có đề. Thầy/cô sẽ cập nhật sớm nhé!"
            : "Lớp này chưa có đề. Thầy/cô sẽ cập nhật sớm nhé!";
        statusEl.classList.remove("hidden");
        this.updateStartButtonState();
        return;
      }

      this.renderTopicFilterSelect(exams, gradeCfg, configuredTopics);
      filtersEl.classList.remove("hidden");
      this.applyExamFilters();
    } catch (err) {
      listEl.innerHTML = "";
      filtersEl.classList.add("hidden");
      this.renderTopicFilterSelect([], gradeCfg, []);
      statusEl.className = "status-box error";
      statusEl.innerHTML = "";
      const msg = document.createElement("span");
      msg.textContent = err.message || "Không tải được danh sách đề.";
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "btn btn-sm btn-outline btn-retry-load";
      retryBtn.textContent = "Thử lại";
      retryBtn.addEventListener("click", () =>
        this.loadExamsForGrade(gradeCfg, true),
      );
      statusEl.appendChild(msg);
      statusEl.appendChild(retryBtn);
      statusEl.classList.remove("hidden");
    }
  },

  renderTopicFilterSelect(exams, gradeCfg, configuredTopics = []) {
    const selectEl = this.els["exam-topic-select"];
    if (!selectEl) return;

    const topics = [];
    const seen = new Set();
    (configuredTopics || []).forEach((rawTopic) => {
      const topic = rawTopic ? String(rawTopic).trim() : "";
      if (topic && !seen.has(topic)) {
        seen.add(topic);
        topics.push(topic);
      }
    });
    (exams || []).forEach((exam) => {
      const topic = exam && exam.topic ? String(exam.topic).trim() : "";
      if (topic && !seen.has(topic)) {
        seen.add(topic);
        topics.push(topic);
      }
    });

    const isUni = gradeCfg && gradeCfg.grade === "dai-hoc";
    const shouldShow = topics.length > 1 || (isUni && topics.length >= 1);

    selectEl.innerHTML = "";
    if (!shouldShow) {
      selectEl.classList.add("hidden");
      this.state.activeTopicFilter = "all";
      return;
    }

    if (
      this.state.activeTopicFilter !== "all" &&
      !seen.has(this.state.activeTopicFilter)
    ) {
      this.state.activeTopicFilter = "all";
    }

    const allOpt = document.createElement("option");
    allOpt.value = "all";
    allOpt.textContent = "Tất cả môn học / chủ đề";
    selectEl.appendChild(allOpt);

    topics.forEach((topic) => {
      const opt = document.createElement("option");
      opt.value = topic;
      opt.textContent = topic;
      selectEl.appendChild(opt);
    });

    selectEl.value = this.state.activeTopicFilter || "all";
    selectEl.classList.remove("hidden");
  },

  applyExamFilters() {
    const query = Utils.removeDiacritics(
      this.els["exam-search-input"] ? this.els["exam-search-input"].value : "",
    );
    const activeTopic = this.state.activeTopicFilter || "all";

    const filtered = this.state.exams.filter((exam) => {
      if (activeTopic !== "all") {
        const examTopic = exam && exam.topic ? String(exam.topic).trim() : "";
        if (examTopic !== activeTopic) return false;
      }
      if (query) {
        const haystack = Utils.removeDiacritics(
          `${exam.title || ""} ${exam.topic || ""} ${exam.id || ""}`,
        );
        if (!haystack.includes(query)) return false;
      }
      return true;
    });

    this.state.filteredExams = filtered;
    this.renderExamList(filtered);
  },

  renderExamList(exams) {
    const statusEl = this.els["exam-list-status"];
    const listEl = this.els["exam-list"];
    const prevSelectedId = this.state.selectedExamMeta
      ? this.state.selectedExamMeta.id
      : null;
    listEl.innerHTML = "";
    this.state.selectedExamMeta = null;

    if (exams.length === 0) {
      const activeTopic = this.state.activeTopicFilter || "all";
      const query = this.els["exam-search-input"]
        ? this.els["exam-search-input"].value.trim()
        : "";
      const gradeCfg = this.state.selectedGradeConfig;

      if (activeTopic !== "all" && !query) {
        statusEl.className = "status-box status-empty-friendly";
        statusEl.textContent = `Môn ${activeTopic} chưa có đề. Thầy/cô sẽ cập nhật sớm nhé!`;
      } else if (this.state.exams.length === 0 && !query) {
        statusEl.className = "status-box status-empty-friendly";
        statusEl.textContent =
          gradeCfg && gradeCfg.grade === "dai-hoc"
            ? "Mục Đại học chưa có đề. Thầy/cô sẽ cập nhật sớm nhé!"
            : "Lớp này chưa có đề. Thầy/cô sẽ cập nhật sớm nhé!";
      } else {
        statusEl.className = "status-box";
        statusEl.textContent =
          "Không tìm thấy đề phù hợp với bộ lọc hoặc từ khóa tìm kiếm.";
      }
      statusEl.classList.remove("hidden");
      this.updateStartButtonState();
      return;
    }

    statusEl.classList.add("hidden");
    const gradeNum = this.state.selectedGradeConfig
      ? this.state.selectedGradeConfig.grade
      : 6;
    const studentName = this.getSelectedStudentName();

    exams.forEach((exam) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "exam-card";
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", "false");
      btn.dataset.examId = exam.id;

      const topRow = document.createElement("div");
      topRow.className = "exam-card-top";

      const tagsWrap = document.createElement("div");
      tagsWrap.className = "exam-card-tags";

      if (exam.topic && String(exam.topic).trim()) {
        const topicTag = document.createElement("span");
        topicTag.className = "exam-tag exam-tag-topic";
        topicTag.textContent = `📘 ${String(exam.topic).trim()}`;
        tagsWrap.appendChild(topicTag);
      }

      const history =
        typeof Storage.getExamHistoryForStudent === "function"
          ? Storage.getExamHistoryForStudent(gradeNum, exam.id, studentName)
          : Storage.getExamHistory(gradeNum, exam.id);
      const doneTag = document.createElement("span");
      doneTag.className = "exam-tag exam-tag-done";
      if (history) {
        if (Number(history.autoMaxScore) > 0) {
          const bestPct =
            Number(history.bestAutoScore) / Number(history.autoMaxScore);
          const medal = bestPct >= 0.8 ? "🏆" : "⭐";
          doneTag.textContent = `${medal} Đã làm (${Utils.formatPoints(history.bestAutoScore)}/${Utils.formatPoints(history.autoMaxScore)} đ)`;
        } else {
          doneTag.textContent = "✅ Đã làm";
        }
      } else {
        doneTag.classList.add("hidden");
      }
      tagsWrap.appendChild(doneTag);

      const newTag = document.createElement("span");
      newTag.className = "exam-tag exam-tag-new";
      newTag.textContent = "✨ Mới";
      if (history || !this.isRecentExam(exam)) {
        newTag.classList.add("hidden");
      }
      tagsWrap.appendChild(newTag);

      const draftTag = document.createElement("span");
      draftTag.className = "exam-tag exam-tag-draft";
      draftTag.textContent = "✏️ Đang làm dở";
      if (!this.hasDraftForExam(gradeNum, exam.id, studentName)) {
        draftTag.classList.add("hidden");
      }
      tagsWrap.appendChild(draftTag);

      const checkMark = document.createElement("span");
      checkMark.className = "exam-card-check";
      checkMark.setAttribute("aria-hidden", "true");
      checkMark.textContent = "✓";

      topRow.appendChild(tagsWrap);
      topRow.appendChild(checkMark);
      btn.appendChild(topRow);

      const titleEl = document.createElement("div");
      titleEl.className = "exam-card-title";
      titleEl.textContent = exam.title;

      const metaEl = document.createElement("div");
      metaEl.className = "exam-card-meta";
      const durationText =
        exam.disable_timer || exam.duration === 0
          ? "⏱ Không giới hạn"
          : `⏱ ${exam.duration} phút`;
      const metaParts = [
        durationText,
        exam.topic ? `📘 ${exam.topic}` : "",
        exam.date ? `📅 ${Utils.formatDateVN(exam.date)}` : "",
      ].filter(Boolean);
      metaEl.textContent = metaParts.join("  •  ");

      btn.appendChild(titleEl);
      btn.appendChild(metaEl);

      btn.addEventListener("click", () => this.selectExam(exam, btn));
      listEl.appendChild(btn);

      if (prevSelectedId && exam.id === prevSelectedId) {
        this.selectExam(exam, btn);
      }
    });

    this.setupRovingRadioGroup(listEl, ".exam-card");
    this.updateStartButtonState();
  },

  selectExam(examMeta, cardEl) {
    this.state.selectedExamMeta = examMeta;
    const allCards = this.els["exam-list"].querySelectorAll(".exam-card");
    allCards.forEach((el) => {
      el.classList.remove("selected");
      el.setAttribute("aria-checked", "false");
      el.setAttribute("tabindex", "-1");
    });
    cardEl.classList.add("selected");
    cardEl.setAttribute("aria-checked", "true");
    cardEl.setAttribute("tabindex", "0");
    this.updateStartButtonState();
  },

  updateStartButtonState() {
    const name = this.getSelectedStudentName();
    const ready = Boolean(
      name && this.state.selectedExamMeta && this.state.selectedGradeConfig,
    );
    this.els["btn-start-exam"].disabled = !ready;
    this.updateHomeQuestUi(name);
  },

  // === GIAO DIỆN: huy hiệu bước, lời chào linh vật, huy hiệu thẻ đề ===
  isRecentExam(exam, days = 14) {
    if (!exam || !exam.date) return false;
    const ts = new Date(exam.date).getTime();
    if (!Number.isFinite(ts)) return false;
    const ageMs = Date.now() - ts;
    return ageMs >= -86400000 && ageMs <= days * 86400000;
  },

  hasDraftForExam(gradeNum, examId, studentName) {
    const name =
      studentName !== undefined ? studentName : this.getSelectedStudentName();
    if (!name || !examId) return false;
    return Boolean(Storage.loadDraft(gradeNum, examId, name));
  },

  refreshExamStudentBadges(studentName) {
    const listEl = this.els["exam-list"];
    if (!listEl || typeof listEl.querySelectorAll !== "function") return;
    const gradeNum = this.state.selectedGradeConfig
      ? this.state.selectedGradeConfig.grade
      : 6;
    const examById = new Map(
      (this.state.exams || []).map((ex) => [ex.id, ex]),
    );
    listEl.querySelectorAll(".exam-card").forEach((card) => {
      const examId = card.dataset ? card.dataset.examId : "";
      if (!examId) return;
      const doneTag =
        typeof card.querySelector === "function"
          ? card.querySelector(".exam-tag-done")
          : null;
      const newTag =
        typeof card.querySelector === "function"
          ? card.querySelector(".exam-tag-new")
          : null;
      const draftTag =
        typeof card.querySelector === "function"
          ? card.querySelector(".exam-tag-draft")
          : null;

      const history =
        typeof Storage.getExamHistoryForStudent === "function"
          ? Storage.getExamHistoryForStudent(gradeNum, examId, studentName)
          : Storage.getExamHistory(gradeNum, examId);
      if (doneTag) {
        if (history) {
          if (Number(history.autoMaxScore) > 0) {
            const bestPct =
              Number(history.bestAutoScore) / Number(history.autoMaxScore);
            const medal = bestPct >= 0.8 ? "🏆" : "⭐";
            doneTag.textContent = `${medal} Đã làm (${Utils.formatPoints(history.bestAutoScore)}/${Utils.formatPoints(history.autoMaxScore)} đ)`;
          } else {
            doneTag.textContent = "✅ Đã làm";
          }
          doneTag.classList.remove("hidden");
        } else {
          doneTag.classList.add("hidden");
        }
      }
      if (newTag) {
        const exam = examById.get(examId);
        newTag.classList.toggle(
          "hidden",
          Boolean(history) || !this.isRecentExam(exam),
        );
      }
      if (draftTag) {
        draftTag.classList.toggle(
          "hidden",
          !this.hasDraftForExam(gradeNum, examId, studentName),
        );
      }
    });
  },

  updateHomeQuestUi(studentName) {
    const name = studentName || "";
    const gradeCfg = this.state.selectedGradeConfig;
    const exam = this.state.selectedExamMeta;
    const hasGrade = Boolean(gradeCfg);
    const hasExam = Boolean(exam);
    const steps = [hasGrade, Boolean(name), hasExam];
    steps.forEach((done, idx) => {
      const badge = this.els[`quest-badge-${idx + 1}`];
      if (badge && badge.classList) badge.classList.toggle("is-done", done);
    });

    if (this._questStudentKey !== name) {
      this._questStudentKey = name;
      this.refreshExamStudentBadges(name);
    }

    const summaryEl = this.els["header-start-summary"];
    if (summaryEl) {
      if (hasGrade && name && hasExam) {
        const dur =
          exam.disable_timer || exam.duration === 0
            ? "Không giới hạn"
            : `${exam.duration} phút`;
        summaryEl.textContent = `${gradeCfg.name} · ${name} · ${exam.title} · ${dur}`;
        summaryEl.classList.add("is-ready");
      } else {
        const missing = [];
        if (!hasGrade) missing.push("☐ Chọn lớp");
        if (!name) missing.push("☐ Nhập tên");
        if (!hasExam) missing.push("☐ Chọn đề");
        summaryEl.textContent = `Còn thiếu: ${missing.join("  ")}`;
        summaryEl.classList.remove("is-ready");
      }
    }

    const titleEl = this.els["mascot-greeting-title"];
    const textEl = this.els["mascot-greeting-text"];
    if (!titleEl || !textEl) return;
    const givenName = name ? name.split(/\s+/).filter(Boolean).pop() : "";
    titleEl.textContent = givenName
      ? `Chào ${givenName}! 👋`
      : "Chào bạn! Mình là Cú Toán 🦉";
    let text;
    if (!hasGrade) text = "Bắt đầu bằng việc chọn khối lớp của bạn nhé!";
    else if (!name)
      text = "Nhập đủ họ và tên (tối thiểu 2 từ) để mình lưu tiến bộ nha.";
    else if (!hasExam)
      text = "Chọn một đề bên cạnh, Cú Toán sẽ đồng hành cùng bạn!";
    else text = "Sẵn sàng rồi! Bấm “Bắt đầu làm bài” ở góc trên nha 🚀";
    textEl.textContent = text;
  },

  updateResultMascot(score, maxScore, options = {}) {
    const wrap = this.els["result-mascot-wrap"];
    if (!wrap || !wrap.classList) return;
    const max = Number(maxScore) || 0;
    const pct = max > 0 ? Math.max(0, Number(score) || 0) / max : 0;
    const celebrate = max > 0 && pct >= 0.8 - 1e-9;

    wrap.classList.remove("mood-celebrate", "mood-encourage");
    // Đọc offsetWidth để khởi động lại hiệu ứng pháo giấy khi điểm được cập nhật
    if (celebrate && typeof wrap.offsetWidth === "number") {
      void wrap.offsetWidth;
    }
    wrap.classList.add(celebrate ? "mood-celebrate" : "mood-encourage");
    if (wrap.dataset) wrap.dataset.mood = celebrate ? "celebrate" : "encourage";

    const cheerEl = this.els["result-mascot-cheer"];
    if (!cheerEl) return;
    const pctText = Math.round(pct * 100);
    if (max <= 0) {
      cheerEl.textContent =
        "Bài làm đã được ghi nhận. Cú Toán cùng bạn chờ thầy/cô chấm nhé!";
    } else if (celebrate) {
      cheerEl.textContent = options.isPractice
        ? `Xuất sắc! Lượt luyện lại đạt ${pctText}% số điểm 🎉`
        : `Tuyệt vời! Bạn đạt ${pctText}% số điểm — Cú Toán tự hào về bạn! 🎉`;
    } else if (pct >= 0.5) {
      cheerEl.textContent = `Khá lắm! Bạn đạt ${pctText}%. Ôn thêm chút nữa là chạm mốc 80% rồi 💪`;
    } else {
      cheerEl.textContent = `Bạn đạt ${pctText}%. Đừng nản nhé — mỗi lần luyện là một lần tiến bộ! 🌱`;
    }
  },

  async handleStartClick() {
    const studentName = this.getSelectedStudentName();
    if (!studentName) {
      this.els["student-error"].textContent =
        "Vui lòng nhập đầy đủ họ và tên (tối thiểu 2 từ).";
      this.els["student-error"].classList.remove("hidden");
      if (this.els["student-input"] && typeof this.els["student-input"].focus === "function") {
        this.els["student-input"].focus();
      }
      return;
    }

    const gradeCfg = this.state.selectedGradeConfig;
    const examMeta = this.state.selectedExamMeta;
    if (!gradeCfg || !examMeta) return;

    this.els["btn-start-exam"].disabled = true;
    this.els["btn-start-exam"].textContent = "Đang tải đề...";

    try {
      const exam = await ExamLoader.loadExam(examMeta.file);
      const isTimerDisabled =
        Boolean(exam.disable_timer || examMeta.disable_timer) ||
        Number(exam.duration) === 0 ||
        Number(examMeta.duration) === 0;
      exam.disable_timer = isTimerDisabled;
      exam.duration = isTimerDisabled
        ? 0
        : Number(exam.duration) > 0
          ? Number(exam.duration)
          : Number(examMeta.duration) > 0
            ? Number(examMeta.duration)
            : CONFIG.DEFAULT_DURATION_MIN;
      exam.id = exam.id || examMeta.id;
      exam.grade = exam.grade || gradeCfg.grade;
      exam._file = examMeta.file;

      Storage.saveLastStudent(studentName);

      const existingDraft = Storage.loadDraft(
        exam.grade,
        exam.id,
        studentName,
      );
      let startTime = Date.now();
      let initialAnswers = {};
      let initialFlagged = [];
      let resumedFromDraft = false;

      if (existingDraft && existingDraft.startTime) {
        const wantResume = await this.openModal(
          "Tiếp tục bài đang làm?",
          `Tìm thấy bài làm dở của ${studentName} cho đề "${exam.title}".\nBạn muốn tiếp tục làm tiếp hay làm lại từ đầu?`,
          "Tiếp tục làm",
          "Làm lại từ đầu",
        );

        if (wantResume) {
          const hasPausedRemaining =
            !exam.disable_timer &&
            exam.duration > 0 &&
            existingDraft.isPaused &&
            Number(existingDraft.pausedRemainingMs) > 0;

          if (hasPausedRemaining) {
            const totalMs = exam.duration * 60 * 1000;
            const elapsedMs = Math.max(
              0,
              totalMs - Number(existingDraft.pausedRemainingMs),
            );
            startTime = Date.now() - elapsedMs;
            initialAnswers = existingDraft.answers || {};
            initialFlagged = Array.isArray(existingDraft.flagged)
              ? existingDraft.flagged
              : [];
            resumedFromDraft = true;
          } else if (!exam.disable_timer && exam.duration > 0) {
            const deadlineMs =
              Number(existingDraft.startTime) + exam.duration * 60 * 1000;
            if (deadlineMs <= Date.now()) {
              const submitExpired = await this.openModal(
                "Đề này đã hết giờ",
                `Đề này đã hết giờ làm bài cho "${exam.title}" theo mốc thời gian trước đó.\nBạn muốn nộp bài đã làm hay làm lại từ đầu?`,
                "Nộp bài đã làm",
                "Làm lại từ đầu",
              );
              if (submitExpired) {
                this.state.currentExam = exam;
                this.state.studentName = studentName;
                this.state.startTime = Number(existingDraft.startTime);
                this.state.answers = existingDraft.answers || {};
                this.state.flaggedQuestions = {};
                this.state.isExamActive = false;
                this.state.isSubmitting = false;
                Timer.startTime = Number(existingDraft.startTime);
                Timer.endTime = deadlineMs;
                Timer.isPaused = false;
                Timer.isUntimed = false;
                await this.submitExam(true);
                return;
              }
              Storage.clearDraft(exam.grade, exam.id, studentName);
            } else {
              startTime = existingDraft.startTime;
              initialAnswers = existingDraft.answers || {};
              initialFlagged = Array.isArray(existingDraft.flagged)
                ? existingDraft.flagged
                : [];
              resumedFromDraft = true;
            }
          } else {
            startTime = existingDraft.startTime;
            initialAnswers = existingDraft.answers || {};
            initialFlagged = Array.isArray(existingDraft.flagged)
              ? existingDraft.flagged
              : [];
            resumedFromDraft = true;
          }
        } else {
          Storage.clearDraft(exam.grade, exam.id, studentName);
        }
      }

      this.startExamSession(
        exam,
        gradeCfg,
        studentName,
        startTime,
        initialAnswers,
        resumedFromDraft,
        initialFlagged,
      );
    } catch (err) {
      this.els["exam-list-status"].className = "status-box error";
      this.els["exam-list-status"].textContent =
        err.message || "Không thể mở đề thi.";
      this.els["exam-list-status"].classList.remove("hidden");
    } finally {
      this.els["btn-start-exam"].innerHTML =
        'Bắt đầu<span class="btn-start-ext"> làm bài</span>';
      this.updateStartButtonState();
    }
  },

  startExamSession(
    exam,
    gradeCfg,
    studentName,
    startTime,
    initialAnswers,
    resumedFromDraft,
    initialFlagged = [],
    options = {},
  ) {
    const isPractice = Boolean(options.isPracticeMode);
    this.state.isPracticeMode = isPractice;
    this.state.currentExam = exam;
    this.state.studentName = studentName;
    this.state.startTime = startTime;
    this.state.answers = initialAnswers;
    this.state.flaggedQuestions = {};
    if (Array.isArray(initialFlagged)) {
      initialFlagged.forEach((no) => {
        this.state.flaggedQuestions[Number(no)] = true;
      });
    }
    this.state.isExamActive = true;
    this.state.isSubmitting = false;
    this.state.currentQuestionNo = exam.questions[0].no;

    this.els["exam-title-heading"].textContent = isPractice
      ? `Tự luyện câu chưa đúng • ${exam.title}`
      : exam.title;
    this.els["exam-student-label"].textContent =
      `${gradeCfg ? gradeCfg.name : this.getGradeLabel(exam.grade)} • Học sinh: ${studentName}`;

    const hasEssay = exam.questions.some((q) => q.type === "essay");
    this.els["draft-photo-notice"].classList.toggle(
      "hidden",
      isPractice || !(resumedFromDraft && hasEssay),
    );
    if (this.els["practice-mode-notice"]) {
      this.els["practice-mode-notice"].classList.toggle("hidden", !isPractice);
    }

    this.renderExamQuestions(exam);
    this.renderQuestionNav(exam);
    this.setRouteHash("exam", true);
    this.showScreen("screen-exam");
    if (!isPractice) {
      this.persistDraft();
    }

    const timerDisabled = Boolean(exam.disable_timer || exam.duration <= 0);
    this.els["timer-box"].classList.toggle("hidden", timerDisabled);
    this.els["timer-box"].classList.remove("warning", "is-paused");
    if (this.els["timer-icon"]) this.els["timer-icon"].textContent = "⏱";
    if (this.els["timer-warning-tag"]) {
      this.els["timer-warning-tag"].classList.add("hidden");
    }
    this.els["btn-toggle-timer"].classList.toggle("hidden", timerDisabled);
    this.els["btn-toggle-timer"].textContent = "⏸ Dừng giờ";
    this.els["timer-sr-alert"].textContent = "";

    if (timerDisabled) {
      Timer.startUntimed(startTime);
    } else {
      Timer.start(
        startTime,
        exam.duration,
        (remainingSec, isWarning, justEnteredWarning) => {
          this.els["timer-display"].textContent = Timer.formatMMSS(remainingSec);
          this.els["timer-box"].classList.toggle("warning", isWarning);
          if (this.els["timer-icon"]) {
            this.els["timer-icon"].textContent = isWarning ? "⚠️" : "⏱";
          }
          if (this.els["timer-warning-tag"]) {
            this.els["timer-warning-tag"].classList.toggle("hidden", !isWarning);
          }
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
    }
  },

  appendQuestionFigure(parentEl, q) {
    if (!q.image || !Utils.isSafeImagePath(q.image)) return;
    const figure = document.createElement("figure");
    figure.className = "question-figure";

    const img = document.createElement("img");
    img.src = q.image;
    img.alt = q.image_alt || `Hình minh họa câu ${q.no}`;
    img.loading = "lazy";
    figure.appendChild(img);

    if (q.image_caption) {
      const caption = document.createElement("figcaption");
      caption.textContent = q.image_caption;
      figure.appendChild(caption);
    }

    parentEl.appendChild(figure);
  },

  /**
   * Render danh sách câu hỏi làm bài.
   * Tuyệt đối KHÔNG render đáp án, explanation hay solution vào DOM trước khi nộp.
   */
  renderExamQuestions(exam) {
    const container = this.els["questions-container"];
    container.innerHTML = "";
    const useFragment = typeof document.createDocumentFragment === "function";
    const fragment = useFragment ? document.createDocumentFragment() : container;

    const typeLabels = {
      mcq: "Trắc nghiệm",
      true_false: "Đúng / Sai",
      short_answer: "Điền đáp án",
      word_form_passage: "Điền từ (Đoạn văn)",
      essay: "Tự luận",
    };

    let lastSection = "";

    exam.questions.forEach((q) => {
      const currentSection = q.section ? String(q.section).trim() : "";
      if (currentSection && currentSection !== lastSection) {
        lastSection = currentSection;
        const secEl = document.createElement("div");
        secEl.className = "question-section-heading";
        secEl.textContent = currentSection;
        fragment.appendChild(secEl);
      }

      const card = document.createElement("article");
      card.className = "question-card";
      card.id = `question-card-${q.no}`;
      card.addEventListener("click", () => this.setCurrentQuestion(q.no));

      const header = document.createElement("div");
      header.className = "question-header";

      const headerLeft = document.createElement("div");
      headerLeft.className = "question-header-left";

      const badge = document.createElement("span");
      badge.className = "question-badge";
      badge.textContent = `Câu ${q.no}`;

      const pts = document.createElement("span");
      pts.className = "question-points";
      pts.textContent = `${typeLabels[q.type] || q.type} • ${Utils.formatPoints(q.points)} điểm`;

      headerLeft.appendChild(badge);
      headerLeft.appendChild(pts);

      const flagBtn = document.createElement("button");
      flagBtn.type = "button";
      flagBtn.id = `flag-btn-${q.no}`;
      flagBtn.className = "flag-btn";
      const isFlagged = Boolean(this.state.flaggedQuestions[q.no]);
      flagBtn.classList.toggle("flagged", isFlagged);
      flagBtn.setAttribute("aria-pressed", String(isFlagged));
      flagBtn.setAttribute("aria-label", `Đánh dấu câu ${q.no} để xem lại`);
      flagBtn.textContent = isFlagged ? "🚩 Đã đánh dấu" : "🏳️ Xem lại";
      flagBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleFlagQuestion(q.no);
      });

      header.appendChild(headerLeft);
      header.appendChild(flagBtn);
      card.appendChild(header);

      if (q.type === "word_form_passage" && (q.title || q.instruction)) {
        const metaEl = document.createElement("div");
        metaEl.className = "word-form-passage-meta";
        if (q.title) {
          const titleEl = document.createElement("strong");
          titleEl.textContent = q.title;
          metaEl.appendChild(titleEl);
        }
        if (q.instruction) {
          const instrEl = document.createElement("span");
          instrEl.className = "word-form-passage-instruction";
          instrEl.textContent = q.title ? ` — ${q.instruction}` : q.instruction;
          metaEl.appendChild(instrEl);
        }
        card.appendChild(metaEl);
      }

      const qText = document.createElement("div");
      qText.className = "question-text";
      qText.innerHTML = Utils.sanitize(q.question);
      card.appendChild(qText);

      this.appendQuestionFigure(card, q);

      if (q.type === "mcq") {
        card.appendChild(this.buildMcqInput(q));
      } else if (q.type === "true_false") {
        card.appendChild(this.buildTrueFalseInput(q));
      } else if (q.type === "short_answer") {
        card.appendChild(this.buildShortAnswerInput(q));
      } else if (q.type === "word_form_passage") {
        card.appendChild(this.buildWordFormPassageInput(q));
      } else if (q.type === "essay") {
        card.appendChild(this.buildEssayInput(q));
      }

      fragment.appendChild(card);
    });

    if (useFragment) {
      container.appendChild(fragment);
    }
    Utils.renderMath(container);
  },

  buildMcqInput(q) {
    const wrap = document.createElement("div");
    wrap.className = "mcq-options";
    const currentVal = this.state.answers[q.no] || "";

    Object.keys(q.options).forEach((key) => {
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
      keySpan.textContent = key;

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

  buildShortAnswerInput(q) {
    const wrap = document.createElement("div");
    wrap.className = "short-answer-wrap";

    if (q.hint) {
      const hint = document.createElement("p");
      hint.className = "essay-hint";
      hint.textContent = `Gợi ý định dạng: ${q.hint}`;
      wrap.appendChild(hint);
    }

    const row = document.createElement("div");
    row.className = "short-answer-row";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "short-answer-input";
    input.maxLength = 120;
    input.autocomplete = "off";
    input.inputMode = this.inferShortAnswerInputMode(q);
    input.placeholder = q.placeholder || "Nhập kết quả (ví dụ: 12 hoặc -3/4)";
    input.value =
      typeof this.state.answers[q.no] === "string"
        ? this.state.answers[q.no]
        : "";
    input.setAttribute("aria-label", `Đáp án câu ${q.no}`);

    input.addEventListener("input", () => {
      this.state.answers[q.no] = input.value;
      this.setCurrentQuestion(q.no);
      this.updateNavItemState(q.no);
      this.debouncedSaveDraft();
    });

    row.appendChild(input);

    if (q.unit) {
      const unit = document.createElement("span");
      unit.className = "short-answer-unit";
      unit.textContent = q.unit;
      row.appendChild(unit);
    }

    wrap.appendChild(row);
    return wrap;
  },

  buildWordFormPassageInput(q) {
    if (
      !this.state.answers[q.no] ||
      typeof this.state.answers[q.no] !== "object"
    ) {
      this.state.answers[q.no] = {};
    }

    const wrap = document.createElement("div");
    wrap.className = "word-form-sub-items";

    (q.sub_items || []).forEach((sub, sIdx) => {
      const subKey = String(
        sub.no !== undefined ? sub.no : sub.key !== undefined ? sub.key : sIdx + 1,
      );

      const row = document.createElement("div");
      row.className = "word-form-row";

      const label = document.createElement("label");
      label.className = "word-form-label";
      const inputId = `wf-input-${q.no}-${subKey}`;
      label.setAttribute("for", inputId);
      label.textContent = sub.base_word
        ? `(${subKey}) ${sub.base_word}`
        : `(${subKey})`;

      const input = document.createElement("input");
      input.type = "text";
      input.id = inputId;
      input.className = "short-answer-input word-form-input";
      input.maxLength = 80;
      input.autocomplete = "off";
      input.autocapitalize = "off";
      input.spellcheck = false;
      input.inputMode = "text";
      input.placeholder = "Nhập 1 từ tiếng Anh...";
      input.value =
        typeof this.state.answers[q.no][subKey] === "string"
          ? this.state.answers[q.no][subKey]
          : "";
      input.setAttribute("aria-label", `Ô trống (${subKey}) câu ${q.no}`);

      input.addEventListener("input", () => {
        this.state.answers[q.no][subKey] = input.value;
        this.setCurrentQuestion(q.no);
        this.updateNavItemState(q.no);
        this.debouncedSaveDraft();
      });

      row.appendChild(label);
      row.appendChild(input);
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
    textarea.className = q.code_mode
      ? "essay-textarea essay-textarea-code"
      : "essay-textarea";
    textarea.placeholder = q.code_mode
      ? "Nhập mã nguồn C++ tại đây (hỗ trợ phím Tab để thụt lề)..."
      : "Nhập đáp số hoặc lời giải tóm tắt tại đây...";
    if (q.code_mode) {
      textarea.spellcheck = false;
      textarea.setAttribute("autocomplete", "off");
      textarea.setAttribute("autocorrect", "off");
      textarea.setAttribute("autocapitalize", "off");
      textarea.addEventListener("keydown", (e) => {
        if (e.key === "Tab") {
          e.preventDefault();
          const start = textarea.selectionStart;
          const end = textarea.selectionEnd;
          const val = textarea.value;
          textarea.value = `${val.slice(0, start)}    ${val.slice(end)}`;
          textarea.selectionStart = textarea.selectionEnd = start + 4;
          textarea.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
    }
    textarea.value = this.state.answers[q.no].text || "";
    textarea.addEventListener("input", () => {
      this.state.answers[q.no].text = textarea.value;
      this.setCurrentQuestion(q.no);
      this.updateNavItemState(q.no);
      this.debouncedSaveDraft();
    });
    wrap.appendChild(textarea);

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

  inferShortAnswerInputMode(q) {
    if (q && typeof q.inputmode === "string" && q.inputmode.trim()) {
      return q.inputmode.trim();
    }
    const acceptedRaw =
      Array.isArray(q && q.accepted_answers) && q.accepted_answers.length > 0
        ? q.accepted_answers
        : [q && q.answer];
    const cleanedList = acceptedRaw
      .map((item) => String(item === undefined || item === null ? "" : item).trim())
      .filter(Boolean);
    if (cleanedList.length === 0) return "text";
    if (cleanedList.every((s) => /^\d+$/.test(s))) {
      return "numeric";
    }
    if (
      cleanedList.every((s) => /^\d+(?:[.,]\d+)?$/.test(s)) &&
      !(q && q.hint && /phân số/i.test(q.hint))
    ) {
      return "decimal";
    }
    return "text";
  },

  toggleFlagQuestion(questionNo) {
    const next = !this.state.flaggedQuestions[questionNo];
    if (next) {
      this.state.flaggedQuestions[questionNo] = true;
    } else {
      delete this.state.flaggedQuestions[questionNo];
    }
    const flagBtn = document.getElementById(`flag-btn-${questionNo}`);
    if (flagBtn) {
      flagBtn.classList.toggle("flagged", next);
      flagBtn.setAttribute("aria-pressed", String(next));
      flagBtn.textContent = next ? "🚩 Đã đánh dấu" : "🏳️ Xem lại";
    }
    this.updateNavItemState(questionNo);
    this.debouncedSaveDraft();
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
        Utils.scrollIntoViewSafe(card, "start");
      });
      navList.appendChild(btn);
      this.updateNavItemState(q.no);
    });
    this.updateExamProgress();
  },

  updateExamProgress() {
    const exam = this.state.currentExam;
    if (!exam) return;
    const total = exam.questions.length;
    let answeredCount = 0;
    let flaggedCount = 0;
    exam.questions.forEach((q) => {
      if (this.isQuestionAnswered(q)) answeredCount += 1;
      if (this.state.flaggedQuestions[q.no]) flaggedCount += 1;
    });
    const elAnswered = document.getElementById("exam-progress-answered");
    const elTotal = document.getElementById("exam-progress-total");
    const elFlagged = document.getElementById("exam-progress-flagged");
    const elFill = document.getElementById("exam-progress-fill");
    if (elAnswered) elAnswered.textContent = String(answeredCount);
    if (elTotal) elTotal.textContent = String(total);
    if (elFlagged) elFlagged.textContent = String(flaggedCount);
    if (elFill) {
      const pct = total > 0 ? Math.round((answeredCount / total) * 100) : 0;
      elFill.style.width = `${pct}%`;
    }
  },

  isQuestionAnswered(q) {
    const ans = this.state.answers[q.no];
    if (q.type === "mcq") return Boolean(ans);
    if (q.type === "short_answer") {
      return typeof ans === "string" && ans.trim().length > 0;
    }
    if (q.type === "true_false") {
      return (
        ans &&
        typeof ans === "object" &&
        Object.values(ans).some((v) => typeof v === "boolean")
      );
    }
    if (q.type === "word_form_passage") {
      return (
        ans &&
        typeof ans === "object" &&
        Object.values(ans).some((v) => typeof v === "string" && v.trim().length > 0)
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

    const answered = this.isQuestionAnswered(q);
    const flagged = Boolean(this.state.flaggedQuestions[questionNo]);
    const isCurrent = this.state.currentQuestionNo === questionNo;

    btn.classList.toggle("answered", answered);
    btn.classList.toggle("flagged", flagged);
    btn.classList.toggle("current", isCurrent);

    const tags = [];
    tags.push(answered ? "đã làm" : "chưa làm");
    if (flagged) tags.push("đã đánh dấu xem lại");
    btn.setAttribute("aria-label", `Câu ${questionNo} (${tags.join(", ")})`);
    this.updateExamProgress();
  },

  setCurrentQuestion(questionNo) {
    const prev = this.state.currentQuestionNo;
    this.state.currentQuestionNo = questionNo;
    if (prev !== questionNo) this.updateNavItemState(prev);
    this.updateNavItemState(questionNo);
  },

  persistDraft() {
    if (!this.state.isExamActive || !this.state.currentExam || this.state.isPracticeMode) return;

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

    const flaggedList = Object.keys(this.state.flaggedQuestions)
      .filter((k) => this.state.flaggedQuestions[k])
      .map((k) => Number(k));

    Storage.saveDraft(
      this.state.currentExam.grade,
      this.state.currentExam.id,
      this.state.studentName,
      {
        grade: this.state.currentExam.grade,
        examId: this.state.currentExam.id,
        studentName: this.state.studentName,
        startTime: Timer.startTime || this.state.startTime,
        isPaused: Timer.isPaused,
        pausedRemainingMs: Timer.isPaused ? Timer.pausedRemainingMs : 0,
        answers: answersWithoutImages,
        flagged: flaggedList,
        updatedAt: Date.now(),
      },
    );
  },

  handleToggleTimer() {
    if (!this.state.isExamActive || this.state.isSubmitting || Timer.isUntimed) {
      return;
    }

    if (!Timer.isPaused) {
      if (Timer.pause()) {
        const remSec = Math.ceil(Timer.pausedRemainingMs / 1000);
        this.els["timer-display"].textContent = `${Timer.formatMMSS(remSec)} (Dừng)`;
        this.els["timer-box"].classList.add("is-paused");
        this.els["timer-box"].classList.remove("warning");
        if (this.els["timer-icon"]) this.els["timer-icon"].textContent = "⏸";
        if (this.els["timer-warning-tag"]) {
          this.els["timer-warning-tag"].classList.add("hidden");
        }
        this.els["btn-toggle-timer"].textContent = "▶ Tiếp tục";
        this.els["timer-sr-alert"].textContent = "Đã tạm dừng đồng hồ.";
        this.persistDraft();
      }
    } else if (Timer.resume()) {
      this.state.startTime = Timer.startTime;
      this.els["timer-box"].classList.remove("is-paused");
      this.els["btn-toggle-timer"].textContent = "⏸ Dừng giờ";
      this.els["timer-sr-alert"].textContent = "Đã tiếp tục đếm thời gian.";
      this.persistDraft();
    }
  },

  async handleCancelExamClick() {
    if (this.state.isSubmitting || !this.state.currentExam) return false;

    const isPractice = Boolean(this.state.isPracticeMode);
    const confirmed = await this.openModal(
      isPractice ? "Thoát chế độ tự luyện?" : "Hủy bài đang làm?",
      isPractice
        ? "Bạn muốn thoát lượt tự luyện câu chưa đúng này và quay về trang chọn đề?"
        : "Nếu hủy bây giờ, toàn bộ bài đang làm sẽ bị xóa khỏi bản nháp trên thiết bị này.\nBạn có chắc chắn muốn hủy không?",
      isPractice ? "Thoát tự luyện" : "Xóa bài đang làm",
      "Tiếp tục làm",
    );
    if (confirmed !== true) return false;

    const exam = this.state.currentExam;
    const studentName = this.state.studentName;
    Timer.stop();
    if (!isPractice) {
      Storage.clearDraft(exam.grade, exam.id, studentName);
    }
    this.state.isPracticeMode = false;
    this.state.currentExam = null;
    this.state.answers = {};
    this.state.flaggedQuestions = {};
    this.state.lastSubmittedPayload = null;
    this.state.lastGradedResult = null;
    this.goHome();
    return true;
  },

  async handleManualSubmitClick() {
    if (this.state.isSubmitting || !this.state.currentExam) return;

    const unanswered = this.state.currentExam.questions.filter(
      (q) => !this.isQuestionAnswered(q),
    );
    const flagged = this.state.currentExam.questions.filter((q) =>
      Boolean(this.state.flaggedQuestions[q.no]),
    );

    const lines = [];
    if (unanswered.length > 0) {
      lines.push(
        `• Còn ${unanswered.length} câu chưa làm: Câu ${unanswered.map((q) => q.no).join(", ")}.`,
      );
    }
    if (flagged.length > 0) {
      lines.push(
        `• Có ${flagged.length} câu đang đánh dấu xem lại: Câu ${flagged.map((q) => q.no).join(", ")}.`,
      );
    }
    if (lines.length === 0) {
      lines.push("Bạn đã làm đủ các câu. Bạn muốn nộp bài ngay bây giờ chứ?");
    } else {
      lines.push("Bạn có chắc chắn muốn nộp bài không?");
    }

    const choice = await this.openModal(
      "Xác nhận nộp bài",
      lines.join("\n"),
      "Nộp bài ngay",
      "Làm tiếp",
      unanswered.length > 0 ? "Quay lại câu chưa làm" : "",
    );

    if (choice === "extra" && unanswered.length > 0) {
      const firstNo = unanswered[0].no;
      this.setCurrentQuestion(firstNo);
      const card = document.getElementById(`question-card-${firstNo}`);
      if (card) {
        Utils.scrollIntoViewSafe(card, "start");
        const firstInput = card.querySelector("input, textarea, button");
        if (firstInput && typeof firstInput.focus === "function") {
          firstInput.focus();
        }
      }
      return;
    }

    if (choice === true) {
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

  collectEssayQuestions() {
    const list = [];
    if (!this.state.currentExam) return list;

    this.state.currentExam.questions.forEach((q) => {
      if (q.type === "essay") {
        const ans = this.state.answers[q.no];
        list.push({
          no: q.no,
          points: q.points,
          maxScore: q.points,
          question: q.question,
          solution: q.solution || "",
          studentText: ans && ans.text ? String(ans.text).trim() : "",
          images: [],
        });
      }
    });
    return list;
  },

  buildAnswersWithoutImages(exam, answers) {
    const out = {};
    if (!exam || !Array.isArray(exam.questions)) return out;
    exam.questions.forEach((q) => {
      const ans = answers[q.no];
      if (q.type === "essay") {
        out[q.no] = {
          text: ans && ans.text ? String(ans.text) : "",
          images: [],
        };
      } else if (ans !== undefined) {
        out[q.no] = ans;
      }
    });
    return out;
  },

  async submitExam(isAutoSubmit) {
    if (this.state.isSubmitting || !this.state.currentExam) return;

    const durationUsedMin = Timer.getElapsedMinutes();
    const graded = Grader.grade(this.state.currentExam, this.state.answers);
    const flaggedSnapshot = { ...this.state.flaggedQuestions };
    const flaggedNos = Object.keys(flaggedSnapshot)
      .filter((k) => flaggedSnapshot[k])
      .map((k) => Number(k));

    if (this.state.isPracticeMode) {
      this.state.isPracticeMode = false;
      this.state.isExamActive = false;
      this.state.isSubmitting = false;
      Timer.stop();
      this.state.lastSubmittedPayload = null;
      this.state.lastGradedResult = graded;
      this.state.lastReviewExam = this.state.currentExam;
      this.state.lastFlaggedSnapshot = flaggedSnapshot;

      this.renderResultScreen(
        this.state.currentExam,
        graded,
        durationUsedMin,
        false,
        { isPracticeResult: true, flaggedSnapshot },
      );

      const box = this.els["sync-status-box"];
      const textEl = this.els["sync-status-text"];
      const resendBtn = this.els["btn-resend-current"];
      const retryAiBtn = this.els["btn-retry-ai"];
      if (box && textEl) {
        box.className = "sync-status sync-ok";
        textEl.textContent =
          "🎯 Hoàn thành lượt tự luyện tại chỗ (không ghi lên bảng điểm).";
      }
      if (resendBtn) resendBtn.classList.add("hidden");
      if (retryAiBtn) retryAiBtn.classList.add("hidden");

      this.setRouteHash("result", false);
      this.showScreen("screen-result");
      return;
    }

    const images = this.collectAllImages();
    const essayQuestions = this.collectEssayQuestions();
    const examFile =
      this.state.currentExam._file ||
      (this.state.selectedExamMeta ? this.state.selectedExamMeta.file : "");

    const payload = {
      action: "submit",
      token: CONFIG.SECRET_TOKEN,
      submissionId: Utils.generateUUID(),
      grade: this.state.currentExam.grade,
      studentName: this.state.studentName,
      examId: this.state.currentExam.id,
      examTitle: this.state.currentExam.title,
      durationUsedMin,
      mcqScore: graded.autoScore,
      autoScore: graded.autoScore,
      autoMaxScore: graded.autoMaxScore,
      essayMaxScore: graded.essayMaxScore,
      mcqDetails: graded.mcqDetails,
      essayText: graded.essayText,
      essayQuestions,
      images,
    };

    const payloadBytes = Api.calculatePayloadBytes(payload);
    if (!isAutoSubmit && payloadBytes > CONFIG.MAX_TOTAL_PAYLOAD_BYTES) {
      await this.openModal(
        "Tổng dung lượng ảnh hơi lớn",
        "Tổng dung lượng các ảnh vượt quá 6MB. Bạn hãy xóa bớt ảnh không cần thiết hoặc chụp lại ảnh rõ hơn rồi nộp lại nhé!",
        "Đã hiểu",
        "Đóng",
      );
      return;
    }

    this.state.isSubmitting = true;
    this.state.isExamActive = false;
    Timer.stop();
    Storage.clearDraft(
      this.state.currentExam.grade,
      this.state.currentExam.id,
      this.state.studentName,
    );
    Storage.saveExamHistory(
      this.state.currentExam.grade,
      this.state.currentExam.id,
      {
        autoScore: graded.autoScore,
        autoMaxScore: graded.autoMaxScore,
        essayMaxScore: graded.essayMaxScore,
        studentName: this.state.studentName,
      },
    );
    const submittedAt = Date.now();
    Storage.addHistoryLog({
      submissionId: payload.submissionId,
      submittedAt,
      grade: payload.grade,
      studentName: payload.studentName,
      examId: payload.examId,
      examTitle: payload.examTitle,
      examFile,
      durationUsedMin,
      autoScore: graded.autoScore,
      autoMaxScore: graded.autoMaxScore,
      essayMaxScore: graded.essayMaxScore,
      aiStatus: graded.essayMaxScore > 0 ? "pending" : "none",
      syncStatus: "Đang gửi...",
    });
    Storage.saveReviewRecord({
      submissionId: payload.submissionId,
      submittedAt,
      grade: payload.grade,
      studentName: payload.studentName,
      examId: payload.examId,
      examTitle: payload.examTitle,
      examFile,
      durationUsedMin,
      isAutoSubmit: Boolean(isAutoSubmit),
      autoScore: graded.autoScore,
      autoMaxScore: graded.autoMaxScore,
      essayMaxScore: graded.essayMaxScore,
      flaggedNos,
      answers: this.buildAnswersWithoutImages(
        this.state.currentExam,
        this.state.answers,
      ),
      aiGrading: null,
    });
    this.state.lastSubmittedPayload = payload;
    this.state.lastGradedResult = graded;
    this.state.lastReviewExam = this.state.currentExam;
    this.state.lastFlaggedSnapshot = flaggedSnapshot;

    this.renderResultScreen(
      this.state.currentExam,
      graded,
      durationUsedMin,
      isAutoSubmit,
      { flaggedSnapshot },
    );
    this.setRouteHash("result", false);
    this.showScreen("screen-result");

    this.sendPayloadToServer(payload);
  },

  renderResultScreen(exam, graded, durationUsedMin, isAutoSubmit, options = {}) {
    const isPracticeResult = Boolean(options.isPracticeResult);
    const flaggedMap = options.flaggedSnapshot || this.state.lastFlaggedSnapshot || {};
    this.state.lastReviewExam = exam;
    this.state.activeReviewFilter = "all";

    this.els["result-heading"].textContent = isPracticeResult
      ? "Hoàn thành lượt tự luyện!"
      : isAutoSubmit
        ? "Hết giờ! Bài làm đã được tự động nộp"
        : "Hoàn thành bài làm!";
    this.els["result-meta"].textContent =
      `${this.getGradeLabel(exam.grade)} • ${this.state.studentName} • ${exam.title} • Thời gian làm: ${durationUsedMin} phút`;

    if (graded.essayMaxScore > 0 && graded.autoMaxScore <= 0) {
      this.els["score-label"].textContent =
        `Bài Tự Luận (Tổng ${Utils.formatPoints(graded.essayMaxScore)} điểm)`;
      this.els["result-score"].textContent = "Đang chấm...";
      this.els["score-note"].textContent =
        `Bài làm tự luận (${Utils.formatPoints(graded.essayMaxScore)} điểm) đang được gửi lên hệ thống để AI chấm gợi ý và thầy/cô duyệt lại.`;
      this.els["score-note"].classList.remove("hidden");
    } else if (graded.essayMaxScore > 0) {
      this.els["score-label"].textContent =
        "Điểm Chấm Tự Động (Trắc nghiệm & Điền số)";
      this.els["result-score"].textContent =
        `${Utils.formatPoints(graded.autoScore)} / ${Utils.formatPoints(graded.autoMaxScore)} đ`;
      this.els["score-note"].textContent =
        `Phần Tự luận (${Utils.formatPoints(graded.essayMaxScore)} điểm) đang được gửi lên hệ thống để AI chấm gợi ý và thầy/cô duyệt lại.`;
      this.els["score-note"].classList.remove("hidden");
    } else {
      this.els["score-label"].textContent = isPracticeResult
        ? "Điểm Luyện Lại Các Câu Chưa Đúng"
        : "Tổng Điểm Đạt Được";
      this.els["result-score"].textContent =
        `${Utils.formatPoints(graded.autoScore)} / ${Utils.formatPoints(graded.autoMaxScore)} đ`;
      this.els["score-note"].textContent = isPracticeResult
        ? "Hãy kiểm tra lại từng câu bên dưới để chắc chắn mình đã nắm vững nhé!"
        : "Đề thi được chấm tự động 100%. Xem lời giải chi tiết ở bên dưới.";
      this.els["score-note"].classList.remove("hidden");
    }

    this.renderResultBreakdown(exam, graded);
    this.updateResultMascot(graded.autoScore, graded.autoMaxScore, {
      isPractice: isPracticeResult,
    });

    const reviewContainer = this.els["review-container"];
    reviewContainer.innerHTML = "";
    const useFragment = typeof document.createDocumentFragment === "function";
    const fragment = useFragment ? document.createDocumentFragment() : reviewContainer;

    graded.perQuestion.forEach((item) => {
      const q = item.question;
      const card = document.createElement("article");
      card.className = "question-card review-question-card";
      card.id = `review-card-${q.no}`;
      card.dataset.reviewStatus = item.status || "wrong";
      card.dataset.reviewNeedsWork =
        q.type !== "essay" && item.earned < q.points - 1e-6 ? "1" : "0";

      const header = document.createElement("div");
      header.className = "question-header";

      const headerLeft = document.createElement("div");
      headerLeft.className = "question-header-left";

      const badge = document.createElement("span");
      badge.className = "question-badge";
      badge.textContent = `Câu ${q.no}`;
      headerLeft.appendChild(badge);

      if (q.topic) {
        const topicTag = document.createElement("span");
        topicTag.className = "review-topic-tag";
        topicTag.textContent = q.topic;
        headerLeft.appendChild(topicTag);
      }

      if (flaggedMap[q.no]) {
        const flagTag = document.createElement("span");
        flagTag.className = "review-flag-tag";
        flagTag.textContent = "🚩 Đã đánh dấu lúc làm";
        headerLeft.appendChild(flagTag);
      }

      const status = document.createElement("span");
      status.id = `review-status-${q.no}`;
      if (q.type === "mcq" || q.type === "short_answer") {
        if (item.isCorrect) {
          status.className = "review-status review-correct";
          status.textContent = `✅ Đúng (+${Utils.formatPoints(item.earned)} đ)`;
        } else if (item.isUnanswered) {
          status.className = "review-status review-unanswered";
          status.textContent = "⚪ Chưa làm (0 đ)";
        } else {
          status.className = "review-status review-wrong";
          status.textContent = "❌ Chưa đúng (0 đ)";
        }
      } else if (q.type === "true_false" || q.type === "word_form_passage") {
        const fullCorrect = item.earned >= q.points - 1e-6;
        if (fullCorrect) {
          status.className = "review-status review-correct";
          status.textContent = `✅ Đạt ${Utils.formatPoints(item.earned)} / ${Utils.formatPoints(q.points)} đ`;
        } else if (item.isUnanswered) {
          status.className = "review-status review-unanswered";
          status.textContent = `⚪ Chưa làm (0 / ${Utils.formatPoints(q.points)} đ)`;
        } else {
          status.className = "review-status review-wrong";
          status.textContent = `📝 Đạt ${Utils.formatPoints(item.earned)} / ${Utils.formatPoints(q.points)} đ`;
        }
      } else {
        status.className = "review-status review-essay";
        status.textContent = `✍️ Tự luận (${Utils.formatPoints(q.points)} đ - Đang chấm...)`;
      }

      header.appendChild(headerLeft);
      header.appendChild(status);
      card.appendChild(header);

      const qText = document.createElement("div");
      qText.className = "question-text";
      qText.innerHTML = Utils.sanitize(q.question);
      card.appendChild(qText);

      this.appendQuestionFigure(card, q);

      if (q.type === "mcq") {
        const detail = document.createElement("div");
        detail.innerHTML = `<p><strong>Bạn chọn:</strong> ${item.chosen ? `${item.chosen}. ${Utils.sanitize(q.options[item.chosen])}` : "<em>Chưa chọn</em>"}</p>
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
              <strong>${isCorrect ? "✅ Đúng" : "❌ Sai"}</strong> — Bạn chọn: <strong>${chosenLabel}</strong> | Đáp án: <strong>${correctLabel}</strong>
            </div>
            ${sub.explanation ? `<div style="margin-top:4px;font-size:0.92rem;"><em>Giải thích:</em> ${Utils.sanitize(sub.explanation)}</div>` : ""}`;
          card.appendChild(row);
        });
      } else if (q.type === "word_form_passage") {
        item.subResults.forEach(({ sub, subKey, rawInput, isCorrect, subEarned }) => {
          const row = document.createElement("div");
          row.className = `tf-review-item ${isCorrect ? "is-correct" : "is-wrong"}`;
          const baseLabel = sub.base_word ? ` (${Utils.sanitize(sub.base_word)})` : "";
          row.innerHTML = `<div><strong>Ô (${Utils.sanitize(subKey)})${baseLabel}:</strong> <strong>${isCorrect ? `✅ Đúng (+${Utils.formatPoints(subEarned)} đ)` : "❌ Sai (0 đ)"}</strong></div>
            <div style="margin-top:6px;">
              Bạn điền: <strong>${rawInput ? Utils.sanitize(rawInput) : "<em>Chưa nhập</em>"}</strong> | Đáp án: <strong>${Utils.sanitize(String(sub.answer || ""))}</strong>
            </div>
            ${sub.explanation ? `<div style="margin-top:4px;font-size:0.92rem;"><em>Giải thích:</em> ${Utils.sanitize(sub.explanation)}</div>` : ""}`;
          card.appendChild(row);
        });
      } else if (q.type === "short_answer") {
        const detail = document.createElement("div");
        const p1 = document.createElement("p");
        const b1 = document.createElement("strong");
        b1.textContent = "Bạn điền: ";
        p1.appendChild(b1);
        const s1 = document.createElement("span");
        s1.textContent = item.rawInput || "(Chưa nhập)";
        p1.appendChild(s1);

        const p2 = document.createElement("p");
        const b2 = document.createElement("strong");
        b2.textContent = "Đáp án đúng: ";
        p2.appendChild(b2);
        const s2 = document.createElement("span");
        s2.textContent = `${item.acceptedDisplay}${q.unit ? ` ${q.unit}` : ""}`;
        p2.appendChild(s2);

        detail.appendChild(p1);
        detail.appendChild(p2);
        card.appendChild(detail);

        if (q.explanation || q.solution) {
          const exp = document.createElement("div");
          exp.className = "explanation-box";
          exp.innerHTML = `<strong>Hướng dẫn:</strong> ${Utils.sanitize(q.explanation || q.solution)}`;
          card.appendChild(exp);
        }
      } else if (q.type === "essay") {
        const studentAns = document.createElement("div");
        const pTitle = document.createElement("p");
        const strong = document.createElement("strong");
        strong.textContent = "Bài làm của bạn: ";
        pTitle.appendChild(strong);
        if (q.code_mode && item.text) {
          studentAns.appendChild(pTitle);
          const pre = document.createElement("pre");
          pre.className = "student-code-answer";
          const codeEl = document.createElement("code");
          codeEl.textContent = item.text;
          pre.appendChild(codeEl);
          studentAns.appendChild(pre);
        } else {
          const ansSpan = document.createElement("span");
          ansSpan.textContent = item.text || "(Không nhập nội dung chữ)";
          pTitle.appendChild(ansSpan);
          studentAns.appendChild(pTitle);
        }

        if (item.images && item.images.length > 0) {
          const imgNote = document.createElement("p");
          imgNote.textContent = `Đã đính kèm ${item.images.length} ảnh bài làm.`;
          studentAns.appendChild(imgNote);
        }
        card.appendChild(studentAns);

        const aiBox = document.createElement("div");
        aiBox.id = `ai-essay-review-${q.no}`;
        aiBox.className = "ai-essay-box hidden";
        card.appendChild(aiBox);

        const sol = document.createElement("div");
        sol.className = "solution-box";
        sol.innerHTML = `<strong>Hướng dẫn giải chi tiết:</strong><br>${Utils.sanitize(q.solution)}`;
        card.appendChild(sol);
      }

      fragment.appendChild(card);
    });

    if (useFragment) {
      reviewContainer.appendChild(fragment);
    }
    this.applyReviewFilter("all");
    Utils.renderMath(reviewContainer);
  },

  buildMotivationalAdvice(graded) {
    const bd = graded && graded.breakdown;
    if (!bd || graded.autoMaxScore <= 0) {
      return "Hãy xem kỹ hướng dẫn giải bên dưới để rút kinh nghiệm cho các bài sau nhé!";
    }
    const pct = Math.round((graded.autoScore / graded.autoMaxScore) * 100);
    const buckets = bd.byTopic && bd.byTopic.length > 0 ? bd.byTopic : bd.byType;
    const weakest = buckets
      .filter((b) => b.pct < 80)
      .sort((a, b) => a.pct - b.pct);

    const focusHint =
      weakest.length > 0
        ? ` Bạn nên xem lại phần "${weakest[0].label}" (${weakest[0].pct}% số điểm).`
        : "";

    if (pct === 100) {
      return "Xuất sắc! Bạn đã trả lời đúng 100% các câu chấm tự động. Tiếp tục giữ phong độ nhé!";
    }
    if (pct >= 80) {
      return `Làm tốt lắm (${pct}% phần tự động)!${focusHint || " Hãy kiểm tra lại vài câu còn thiếu sót bên dưới nhé."}`;
    }
    if (pct >= 50) {
      return `Bạn đã hoàn thành ${pct}% phần tự động.${focusHint} Hãy lọc "Cần ôn lại" hoặc bấm "Luyện lại câu chưa đúng" để củng cố ngay nhé!`;
    }
    return `Đừng nản nhé (${pct}% phần tự động)!${focusHint} Hãy đọc kỹ lời giải từng câu chưa đúng rồi luyện lại một lượt để nhớ chắc kiến thức.`;
  },

  renderResultBreakdown(exam, graded) {
    const card = this.els["result-breakdown-card"];
    const overviewEl = this.els["breakdown-overview"];
    const adviceEl = this.els["breakdown-advice"];
    const listEl = this.els["breakdown-list"];
    const filtersEl = this.els["review-filters"];
    const retryWrongBtn = this.els["btn-retry-wrong"];

    if (!card || !overviewEl || !listEl || !filtersEl) return;
    const bd = graded && graded.breakdown;
    if (!bd) {
      card.classList.add("hidden");
      return;
    }

    card.classList.remove("hidden");
    overviewEl.innerHTML = "";

    const { counts } = bd;
    const wrongOrBlankCount = (counts.wrong || 0) + (counts.unanswered || 0);
    const needsWorkCount = wrongOrBlankCount + (counts.partial || 0);

    const chips = [
      { icon: "✅", num: counts.correct, text: "Đúng hết", cls: "breakdown-chip breakdown-chip-correct", show: counts.correct > 0 },
      { icon: "📝", num: counts.partial, text: "Đúng một phần", cls: "breakdown-chip breakdown-chip-partial", show: counts.partial > 0 },
      { icon: "❌", num: counts.wrong, text: "Chưa đúng", cls: "breakdown-chip breakdown-chip-wrong", show: counts.wrong > 0 },
      { icon: "⚪", num: counts.unanswered, text: "Chưa làm", cls: "breakdown-chip", show: counts.unanswered > 0 },
      { icon: "✍️", num: counts.essay, text: "Tự luận", cls: "breakdown-chip breakdown-chip-essay", show: counts.essay > 0 },
    ];
    chips
      .filter((c) => c.show)
      .forEach((c) => {
        const span = document.createElement("span");
        span.className = c.cls;
        const iconEl = document.createElement("span");
        iconEl.className = "breakdown-chip-icon";
        iconEl.setAttribute("aria-hidden", "true");
        iconEl.textContent = c.icon;
        const numEl = document.createElement("strong");
        numEl.className = "breakdown-chip-num";
        numEl.textContent = String(c.num);
        const textEl = document.createElement("span");
        textEl.className = "breakdown-chip-label";
        textEl.textContent = c.text;
        span.appendChild(iconEl);
        span.appendChild(numEl);
        span.appendChild(textEl);
        overviewEl.appendChild(span);
      });

    if (adviceEl) {
      adviceEl.textContent = this.buildMotivationalAdvice(graded);
      adviceEl.classList.remove("hidden");
    }

    listEl.innerHTML = "";
    const buckets = bd.byTopic && bd.byTopic.length > 0 ? bd.byTopic : bd.byType;
    buckets.forEach((b) => {
      const level = b.pct >= 80 ? "is-good" : b.pct >= 50 ? "is-mid" : "is-low";
      const row = document.createElement("div");
      row.className = `breakdown-row ${level}`;

      const top = document.createElement("div");
      top.className = "breakdown-row-top";

      const labelEl = document.createElement("span");
      labelEl.className = "breakdown-row-label";
      const medalEl = document.createElement("span");
      medalEl.className = "breakdown-row-medal";
      medalEl.setAttribute("aria-hidden", "true");
      medalEl.textContent = b.pct >= 80 ? "🏅" : b.pct >= 50 ? "💪" : "📚";
      const labelTextEl = document.createElement("span");
      labelTextEl.textContent = b.label;
      labelEl.appendChild(medalEl);
      labelEl.appendChild(labelTextEl);

      const metaEl = document.createElement("span");
      metaEl.className = "breakdown-row-meta";
      metaEl.textContent = `${b.correctCount}/${b.count} câu đúng hết • ${Utils.formatPoints(b.earned)}/${Utils.formatPoints(b.maxPoints)} đ (${b.pct}%)`;

      top.appendChild(labelEl);
      top.appendChild(metaEl);

      const track = document.createElement("div");
      track.className = "breakdown-bar-track";
      const fill = document.createElement("div");
      fill.className = `breakdown-bar-fill ${level}`;
      fill.style.width = `${Math.max(0, Math.min(100, b.pct))}%`;
      track.appendChild(fill);

      row.appendChild(top);
      row.appendChild(track);
      listEl.appendChild(row);
    });

    // Nút lọc khi xem lại bài
    filtersEl.innerHTML = "";
    const totalCount = graded.perQuestion.length;
    const filterDefs = [
      { key: "all", label: `Tất cả (${totalCount})`, show: true },
      { key: "wrong", label: `Cần ôn lại (${needsWorkCount})`, show: needsWorkCount > 0 },
      { key: "correct", label: `Đã đúng (${counts.correct})`, show: counts.correct > 0 },
      { key: "essay", label: `Tự luận (${counts.essay})`, show: counts.essay > 0 },
    ];
    filterDefs
      .filter((f) => f.show)
      .forEach((f) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "review-filter-btn";
        btn.dataset.filterKey = f.key;
        btn.setAttribute("aria-pressed", String(f.key === "all"));
        btn.textContent = f.label;
        btn.addEventListener("click", () => this.applyReviewFilter(f.key));
        filtersEl.appendChild(btn);
      });

    if (retryWrongBtn) {
      if (needsWorkCount > 0 && exam && Array.isArray(exam.questions)) {
        retryWrongBtn.textContent = `🔄 Luyện lại ${needsWorkCount} câu chưa đúng`;
        retryWrongBtn.classList.remove("hidden");
      } else {
        retryWrongBtn.classList.add("hidden");
      }
    }
  },

  applyReviewFilter(filterKey) {
    const key = filterKey || "all";
    this.state.activeReviewFilter = key;

    const filtersEl = this.els["review-filters"];
    if (filtersEl) {
      filtersEl.querySelectorAll(".review-filter-btn").forEach((btn) => {
        const isActive = btn.dataset.filterKey === key;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", String(isActive));
      });
    }

    const reviewContainer = this.els["review-container"];
    if (!reviewContainer) return;
    reviewContainer.querySelectorAll(".review-question-card").forEach((card) => {
      const status = card.dataset.reviewStatus || "";
      const needsWork = card.dataset.reviewNeedsWork === "1";
      let visible = true;
      if (key === "wrong") visible = needsWork;
      else if (key === "correct") visible = status === "correct";
      else if (key === "essay") visible = status === "essay";
      card.classList.toggle("hidden", !visible);
    });
  },

  startRetryWrongPractice() {
    const sourceExam = this.state.lastReviewExam;
    const graded = this.state.lastGradedResult;
    if (!sourceExam || !graded || !Array.isArray(graded.perQuestion)) return;

    const wrongQuestions = graded.perQuestion
      .filter((item) => {
        const q = item.question;
        return q.type !== "essay" && item.earned < q.points - 1e-6;
      })
      .map((item) => item.question);

    if (wrongQuestions.length === 0) return;

    const totalPracticePoints = wrongQuestions.reduce(
      (sum, q) => sum + Number(q.points || 0),
      0,
    );
    const practiceExam = {
      ...sourceExam,
      disable_timer: true,
      duration: 0,
      total_points: Number(totalPracticePoints.toFixed(2)),
      questions: wrongQuestions,
    };

    const gradeCfg =
      this.state.selectedGradeConfig ||
      (this.state.gradesConfig &&
        Array.isArray(this.state.gradesConfig.grades) &&
        this.state.gradesConfig.grades.find(
          (g) => String(g.grade) === String(practiceExam.grade),
        )) || {
        grade: practiceExam.grade,
        name: this.getGradeLabel(practiceExam.grade),
      };

    this.startExamSession(
      practiceExam,
      gradeCfg,
      this.state.studentName || "Học sinh",
      Date.now(),
      {},
      false,
      [],
      { isPracticeMode: true },
    );
  },

  applyAiGradingResult(aiGrading, payload) {
    if (!payload || !payload.essayMaxScore || payload.essayMaxScore <= 0) return;

    const graded = this.state.lastGradedResult;
    const autoScore = graded ? graded.autoScore : Number(payload.autoScore) || 0;
    const autoMaxScore = graded ? graded.autoMaxScore : Number(payload.autoMaxScore) || 0;

    if (aiGrading && aiGrading.status === "ok") {
      if (autoMaxScore <= 0) {
        this.els["score-label"].textContent = "Điểm Tự Luận Dự Kiến (AI gợi ý)";
        this.els["result-score"].textContent =
          `${Utils.formatPoints(aiGrading.essayScore)} / ${Utils.formatPoints(aiGrading.essayMaxScore)} đ`;
        this.els["score-note"].textContent =
          `Tự luận (AI gợi ý): ${Utils.formatPoints(aiGrading.essayScore)}/${Utils.formatPoints(aiGrading.essayMaxScore)} đ (Thầy/cô sẽ kiểm tra lại trên bảng điểm).`;
      } else {
        this.els["score-label"].textContent =
          "Tổng Điểm Dự Kiến (Tự động + AI chấm tự luận)";
        this.els["result-score"].textContent =
          `${Utils.formatPoints(aiGrading.totalScore)} / ${Utils.formatPoints(aiGrading.totalMaxScore)} đ`;
        this.els["score-note"].textContent =
          `Trắc nghiệm & Điền số: ${Utils.formatPoints(autoScore)}/${Utils.formatPoints(autoMaxScore)} đ • Tự luận (AI gợi ý): ${Utils.formatPoints(aiGrading.essayScore)}/${Utils.formatPoints(aiGrading.essayMaxScore)} đ (Thầy/cô sẽ kiểm tra lại trên bảng điểm).`;
      }
      this.els["score-note"].classList.remove("hidden");
      this.updateResultMascot(aiGrading.totalScore, aiGrading.totalMaxScore);

      if (Array.isArray(aiGrading.questions)) {
        aiGrading.questions.forEach((qRes) => {
          const statusEl = document.getElementById(`review-status-${qRes.no}`);
          if (statusEl) {
            statusEl.textContent = `🤖 AI gợi ý: ${Utils.formatPoints(qRes.score)} / ${Utils.formatPoints(qRes.maxScore)} đ`;
          }

          const aiBox = document.getElementById(`ai-essay-review-${qRes.no}`);
          if (aiBox) {
            aiBox.innerHTML = "";
            const head = document.createElement("div");
            head.className = "ai-essay-box-head";

            const title = document.createElement("strong");
            title.textContent = "🤖 Nhận xét chấm tự luận (AI gợi ý):";
            const pill = document.createElement("span");
            pill.className = "ai-essay-score-pill";
            pill.textContent = `${Utils.formatPoints(qRes.score)} / ${Utils.formatPoints(qRes.maxScore)} đ`;

            head.appendChild(title);
            head.appendChild(pill);

            const body = document.createElement("div");
            body.textContent = qRes.comment || "";

            aiBox.appendChild(head);
            aiBox.appendChild(body);
            aiBox.classList.remove("hidden");
            Utils.renderMath(aiBox);
          }
        });
      }
      return;
    }

    // Nếu chưa cấu hình AI hoặc AI lỗi tạm thời: giữ nguyên điểm tự động và cập nhật trạng thái rõ ràng
    if (autoMaxScore <= 0) {
      this.els["result-score"].textContent = "Chờ GV chấm";
    }
    if (Array.isArray(payload.essayQuestions)) {
      payload.essayQuestions.forEach((q) => {
        const statusEl = document.getElementById(`review-status-${q.no}`);
        if (statusEl) {
          statusEl.textContent = `✍️ Tự luận (${Utils.formatPoints(q.points)} đ - GV chấm)`;
        }
      });
    }

    if (aiGrading && aiGrading.status === "teacher_grade") {
      this.els["score-note"].textContent =
        aiGrading.message || "Bài đã lưu, thầy/cô sẽ chấm phần tự luận.";
    } else if (aiGrading && aiGrading.status === "error") {
      this.els["score-note"].textContent =
        `Phần Tự luận (${Utils.formatPoints(payload.essayMaxScore)} điểm) đã được lưu trên hệ thống để thầy/cô chấm (AI tạm thời chưa chấm được: ${aiGrading.error || "lỗi kết nối"}).`;
    } else {
      this.els["score-note"].textContent =
        `Phần Tự luận (${Utils.formatPoints(payload.essayMaxScore)} điểm) đã được lưu để thầy/cô chấm và cộng vào bảng điểm.`;
    }
  },

  updateHistoryFromAiResult(submissionId, aiGrading) {
    if (aiGrading && aiGrading.status === "ok") {
      Storage.updateHistoryLog(submissionId, {
        syncStatus: "Đã lưu",
        aiStatus: "ok",
        aiEssayScore: aiGrading.essayScore,
        aiTotalScore: aiGrading.totalScore,
        aiTotalMaxScore: aiGrading.totalMaxScore,
        aiFeedback: aiGrading.feedback || "",
        aiError: "",
      });
      Storage.updateSavedReviewAi(submissionId, aiGrading);
    } else {
      Storage.updateHistoryLog(submissionId, {
        syncStatus: "Đã lưu",
        aiStatus: aiGrading && aiGrading.status ? aiGrading.status : "none",
        aiError: aiGrading && aiGrading.error ? aiGrading.error : "",
      });
    }
  },

  async sendPayloadToServer(payload) {
    const box = this.els["sync-status-box"];
    const textEl = this.els["sync-status-text"];
    const resendBtn = this.els["btn-resend-current"];
    const retryAiBtn = this.els["btn-retry-ai"];

    box.className = "sync-status sync-loading";
    textEl.textContent = "⏳ Đang lưu kết quả lên hệ thống...";
    resendBtn.classList.add("hidden");
    if (retryAiBtn) retryAiBtn.classList.add("hidden");

    try {
      const submitBody = { action: "submit", ...payload };
      const result = await Api.submitWithRetry(submitBody, (attempt, maxRetries) => {
        box.className = "sync-status sync-warn";
        textEl.textContent = `⚠️ Mạng yếu, đang thử gửi lại lần ${attempt}/${maxRetries}...`;
      });

      Storage.removePendingSubmission(payload.submissionId);
      this.refreshPendingBanner();

      const existingAi = result && result.aiGrading;
      if (existingAi && existingAi.status) {
        this.applyAiGradingResult(existingAi, payload);
        this.updateHistoryFromAiResult(payload.submissionId, existingAi);
        this.renderHistorySection();
        if (existingAi.status === "ok") {
          box.className = "sync-status sync-ok";
          textEl.textContent =
            "✅ Đã lưu kết quả và chấm gợi ý phần tự luận thành công!";
        } else if (existingAi.status === "error") {
          box.className = "sync-status sync-warn";
          textEl.textContent = `✅ Bài làm đã được lưu thành công! ⚠️ AI tạm thời chưa chấm được (${existingAi.error || "lỗi kết nối"}).`;
        } else {
          box.className = "sync-status sync-ok";
          textEl.textContent = "✅ Đã lưu kết quả thành công!";
        }
        return;
      }

      const needsAi =
        (result && result.needsAi === true) ||
        ((!result || result.needsAi !== false) && Number(payload.essayMaxScore) > 0);

      if (needsAi) {
        Storage.updateHistoryLog(payload.submissionId, {
          syncStatus: "Đã lưu",
          aiStatus: "pending",
        });
        this.renderHistorySection();
        await this.requestAiGrading(payload);
        return;
      }

      this.applyAiGradingResult(existingAi, payload);
      this.updateHistoryFromAiResult(payload.submissionId, existingAi);
      this.renderHistorySection();
      box.className = "sync-status sync-ok";
      textEl.textContent = "✅ Đã lưu kết quả thành công!";
    } catch (err) {
      const saveInfo = Storage.savePendingSubmission(payload);
      Storage.updateHistoryLog(payload.submissionId, {
        syncStatus: "Chờ gửi lại",
      });
      this.renderHistorySection();
      this.refreshPendingBanner();
      box.className = "sync-status sync-warn";
      textEl.textContent = saveInfo.savedWithImages
        ? `⚠️ Chưa lưu được (${err.message}). Bài đã được lưu tạm trên máy và sẽ tự gửi khi có mạng.`
        : `⚠️ Chưa lưu được (${err.message}). Phần điểm & chữ đã lưu tạm; ảnh không lưu tạm được do bộ nhớ đầy.`;
      resendBtn.classList.remove("hidden");
    }
  },

  async requestAiGrading(payload) {
    const box = this.els["sync-status-box"];
    const textEl = this.els["sync-status-text"];
    const resendBtn = this.els["btn-resend-current"];
    const retryAiBtn = this.els["btn-retry-ai"];

    box.className = "sync-status sync-loading";
    textEl.textContent =
      "✅ Đã lưu bài làm lên hệ thống! 🤖 AI đang chấm phần tự luận...";
    resendBtn.classList.add("hidden");
    if (retryAiBtn) {
      retryAiBtn.classList.add("hidden");
      retryAiBtn.disabled = false;
    }

    try {
      let aiRes = null;
      const maxPollAttempts = 4;
      for (let i = 0; i < maxPollAttempts; i++) {
        aiRes = await Api.postOnce(
          {
            action: "gradeEssay",
            token: CONFIG.SECRET_TOKEN,
            submissionId: payload.submissionId,
          },
          CONFIG.AI_GRADE_TIMEOUT_MS,
        );
        if (!aiRes || aiRes.pending !== true) {
          break;
        }
        if (i < maxPollAttempts - 1) {
          await Utils.sleep(3000);
        }
      }

      if (aiRes && aiRes.pending === true) {
        throw new Error("AI đang xử lý hơi lâu, vui lòng bấm thử lại sau vài giây.");
      }

      const aiGrading = aiRes && aiRes.aiGrading;
      this.applyAiGradingResult(aiGrading, payload);
      this.updateHistoryFromAiResult(payload.submissionId, aiGrading);
      this.renderHistorySection();

      if (aiGrading && aiGrading.status === "ok") {
        box.className = "sync-status sync-ok";
        textEl.textContent =
          "✅ Đã lưu kết quả và chấm gợi ý phần tự luận thành công!";
        if (retryAiBtn) retryAiBtn.classList.add("hidden");
      } else if (aiGrading && aiGrading.status === "teacher_grade") {
        box.className = "sync-status sync-ok";
        textEl.textContent = `✅ ${aiGrading.message || "Bài đã lưu, thầy/cô sẽ chấm phần tự luận."}`;
        if (retryAiBtn) retryAiBtn.classList.add("hidden");
      } else if (aiGrading && aiGrading.status === "error") {
        box.className = "sync-status sync-warn";
        textEl.textContent = `✅ Bài làm đã được lưu thành công! ⚠️ AI tạm thời chưa chấm được (${aiGrading.error || "lỗi kết nối"}). Bạn có thể thử lại hoặc chờ thầy/cô chấm.`;
        if (retryAiBtn) retryAiBtn.classList.remove("hidden");
      } else {
        box.className = "sync-status sync-ok";
        textEl.textContent = "✅ Đã lưu kết quả thành công!";
        if (retryAiBtn) retryAiBtn.classList.add("hidden");
      }
    } catch (err) {
      const aiErr = { status: "error", error: err.message };
      this.applyAiGradingResult(aiErr, payload);
      Storage.updateHistoryLog(payload.submissionId, {
        syncStatus: "Đã lưu",
        aiStatus: "error",
        aiError: err.message,
      });
      this.renderHistorySection();
      box.className = "sync-status sync-warn";
      textEl.textContent = `✅ Bài làm đã được lưu thành công! ⚠️ AI chưa chấm được (${err.message}). Bạn vẫn có thể xem lời giải hoặc bấm thử chấm AI lại.`;
      if (retryAiBtn) retryAiBtn.classList.remove("hidden");
    }
  },

  retryAiGrading() {
    if (this.state.lastSubmittedPayload) {
      return this.requestAiGrading(this.state.lastSubmittedPayload);
    }
  },

  resendCurrentSubmission() {
    if (this.state.lastSubmittedPayload) {
      return this.sendPayloadToServer(this.state.lastSubmittedPayload);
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
        const res = await Api.postOnce({ action: "submit", ...payload });
        Storage.removePendingSubmission(payload.submissionId);
        Storage.updateHistoryLog(payload.submissionId, {
          syncStatus: "Đã lưu",
          aiStatus: Number(payload.essayMaxScore) > 0 ? "pending" : "none",
        });

        let finalAi = res && res.aiGrading;
        const hasResolvedAi = Boolean(finalAi && finalAi.status);
        const needsAi =
          !hasResolvedAi &&
          ((res && res.needsAi === true) ||
            ((!res || res.needsAi !== false) && Number(payload.essayMaxScore) > 0));

        if (needsAi) {
          try {
            const aiRes = await Api.postOnce(
              {
                action: "gradeEssay",
                token: CONFIG.SECRET_TOKEN,
                submissionId: payload.submissionId,
              },
              CONFIG.AI_GRADE_TIMEOUT_MS,
            );
            if (aiRes && aiRes.aiGrading) {
              finalAi = aiRes.aiGrading;
            }
          } catch (aiErr) {
            finalAi = { status: "error", error: aiErr.message };
          }
        }

        if (finalAi) {
          this.updateHistoryFromAiResult(payload.submissionId, finalAi);
          if (
            this.state.lastSubmittedPayload &&
            this.state.lastSubmittedPayload.submissionId === payload.submissionId
          ) {
            this.applyAiGradingResult(finalAi, payload);
          }
        }
      } catch {
        // Giữ lại trong hàng đợi nếu Bước 1 chưa lưu được
      }
    }

    btn.disabled = false;
    btn.textContent = "Gửi lại ngay";
    this.refreshPendingBanner();
    this.renderHistorySection();

    if (manualTrigger && Storage.getPendingSubmissions().length > 0) {
      this.els["pending-text"].textContent =
        "Vẫn chưa gửi được bài. Vui lòng kiểm tra kết nối mạng và thử lại.";
    }
  },

  populateHistoryGradeFilter(enabledGrades) {
    const select = this.els["history-filter-grade"];
    if (!select) return;
    const prev = select.value;
    select.innerHTML = "";
    const allOpt = document.createElement("option");
    allOpt.value = "";
    allOpt.textContent = "Tất cả khối lớp";
    select.appendChild(allOpt);

    enabledGrades.forEach((g) => {
      const opt = document.createElement("option");
      opt.value = String(g.grade);
      opt.textContent = g.name;
      select.appendChild(opt);
    });
    select.value = prev;
  },

  formatHistoryTimestamp(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return "";
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
  },

  async resolveExamFileForHistory(grade, examId, hintFile) {
    if (hintFile) return hintFile;
    if (this.state.exams && this.state.selectedGradeConfig && String(this.state.selectedGradeConfig.grade) === String(grade)) {
      const found = this.state.exams.find((e) => e.id === examId);
      if (found && found.file) return found.file;
    }
    if (this.state.gradesConfig && Array.isArray(this.state.gradesConfig.grades)) {
      const gradeCfg = this.state.gradesConfig.grades.find(
        (g) => String(g.grade) === String(grade),
      );
      if (gradeCfg) {
        const list = await ExamLoader.loadExamList(gradeCfg);
        const found = list.find((e) => e.id === examId);
        if (found && found.file) return found.file;
      }
    }
    return "";
  },

  async openHistoryReview(historyItem, savedReview, triggerBtn) {
    if (!savedReview) return;
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = "Đang tải lời giải...";
    }
    try {
      const examFile = await this.resolveExamFileForHistory(
        savedReview.grade || historyItem.grade,
        savedReview.examId || historyItem.examId,
        savedReview.examFile || historyItem.examFile,
      );
      if (!examFile) {
        throw new Error("Không tìm thấy tệp đề thi để dựng lại lời giải.");
      }
      const exam = await ExamLoader.loadExam(examFile);
      exam.id = exam.id || savedReview.examId;
      exam.grade = exam.grade || savedReview.grade || historyItem.grade || 5;

      const graded = Grader.grade(exam, savedReview.answers || {});
      const flaggedSnapshot = {};
      if (Array.isArray(savedReview.flaggedNos)) {
        savedReview.flaggedNos.forEach((no) => {
          flaggedSnapshot[Number(no)] = true;
        });
      }
      this.state.studentName = savedReview.studentName || historyItem.studentName || "";
      this.state.lastGradedResult = graded;
      this.state.lastSubmittedPayload = null;
      this.state.lastReviewExam = exam;
      this.state.lastFlaggedSnapshot = flaggedSnapshot;

      this.renderResultScreen(
        exam,
        graded,
        savedReview.durationUsedMin || historyItem.durationUsedMin || 0,
        Boolean(savedReview.isAutoSubmit),
        { flaggedSnapshot },
      );

      if (savedReview.aiGrading && savedReview.aiGrading.status === "ok") {
        this.applyAiGradingResult(savedReview.aiGrading, {
          autoScore: graded.autoScore,
          autoMaxScore: graded.autoMaxScore,
          essayMaxScore: graded.essayMaxScore,
          essayQuestions: [],
        });
      } else if (graded.essayMaxScore > 0) {
        this.applyAiGradingResult(
          {
            status: historyItem.aiStatus || "teacher_grade",
            error: historyItem.aiError || "",
            message: "Bài đã lưu, thầy/cô sẽ chấm phần tự luận.",
          },
          {
            autoScore: graded.autoScore,
            autoMaxScore: graded.autoMaxScore,
            essayMaxScore: graded.essayMaxScore,
            essayQuestions: exam.questions.filter((q) => q.type === "essay"),
          },
        );
      }

      const box = this.els["sync-status-box"];
      const textEl = this.els["sync-status-text"];
      const resendBtn = this.els["btn-resend-current"];
      const retryAiBtn = this.els["btn-retry-ai"];
      if (box && textEl) {
        box.className = "sync-status sync-ok";
        textEl.textContent = `📖 Đang xem lại bài làm lúc ${this.formatHistoryTimestamp(savedReview.submittedAt || historyItem.submittedAt)}.`;
      }
      if (resendBtn) resendBtn.classList.add("hidden");
      if (retryAiBtn) retryAiBtn.classList.add("hidden");

      this.setRouteHash("result", true);
      this.showScreen("screen-result");
    } catch (err) {
      await this.openModal(
        "Không mở được bài xem lại",
        err.message || "Không thể tải dữ liệu đề thi để xem lại lời giải.",
        "Đã hiểu",
        "Đóng",
      );
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = "Xem lại bài";
      }
    }
  },

  computeHistoryStats(logs) {
    if (!Array.isArray(logs) || logs.length === 0) return null;
    const ratios = logs
      .map((item) => {
        if (item.aiStatus === "ok" && Number(item.aiTotalMaxScore) > 0) {
          return (Number(item.aiTotalScore) || 0) / Number(item.aiTotalMaxScore);
        }
        if (Number(item.autoMaxScore) > 0) {
          return (Number(item.autoScore) || 0) / Number(item.autoMaxScore);
        }
        return null;
      })
      .filter((r) => r !== null && Number.isFinite(r));

    const avgPct =
      ratios.length > 0
        ? Math.round((ratios.reduce((s, r) => s + r, 0) / ratios.length) * 100)
        : null;
    const bestPct =
      ratios.length > 0 ? Math.round(Math.max(...ratios) * 100) : null;

    let trendText = "Mới làm 1 bài";
    if (ratios.length >= 2) {
      const latestPct = Math.round(ratios[0] * 100);
      const prevAvgPct = Math.round(
        (ratios.slice(1).reduce((s, r) => s + r, 0) / (ratios.length - 1)) * 100,
      );
      const diff = latestPct - prevAvgPct;
      if (diff >= 5) trendText = `📈 Tiến bộ +${diff}%`;
      else if (diff <= -5) trendText = `💡 Giảm ${Math.abs(diff)}%`;
      else trendText = "➡️ Ổn định";
    }

    return {
      attempts: logs.length,
      avgPct,
      bestPct,
      trendText,
    };
  },

  renderHistoryStats(logs) {
    const summaryEl = this.els["history-stats-summary"];
    const emptyEl = this.els["progress-empty"];
    if (!summaryEl) return;

    const stats = this.computeHistoryStats(logs);
    if (!stats) {
      summaryEl.innerHTML = "";
      summaryEl.classList.add("hidden");
      if (emptyEl) emptyEl.classList.remove("hidden");
      return;
    }

    if (emptyEl) emptyEl.classList.add("hidden");
    summaryEl.classList.remove("hidden");
    summaryEl.innerHTML = "";
    const trendUp = /Tiến bộ/.test(String(stats.trendText || ""));
    const trendDown = /Giảm|giảm/.test(String(stats.trendText || ""));
    const pills = [
      { icon: "📝", tone: "attempts", label: "Số lượt làm", value: `${stats.attempts} bài` },
      { icon: "📊", tone: "avg", label: "Trung bình đạt", value: stats.avgPct !== null ? `${stats.avgPct}%` : "—" },
      { icon: "🏆", tone: "best", label: "Cao nhất", value: stats.bestPct !== null ? `${stats.bestPct}%` : "—" },
      {
        icon: trendUp ? "🚀" : trendDown ? "🌱" : "📈",
        tone: trendUp ? "trend-up" : trendDown ? "trend-down" : "trend",
        label: "Xu hướng",
        value: stats.trendText,
      },
    ];
    pills.forEach((p) => {
      const card = document.createElement("div");
      card.className = `history-stat-pill stat-${p.tone}`;
      const icon = document.createElement("span");
      icon.className = "history-stat-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = p.icon;
      const textWrap = document.createElement("div");
      textWrap.className = "history-stat-text";
      const lbl = document.createElement("span");
      lbl.className = "history-stat-label";
      lbl.textContent = p.label;
      const val = document.createElement("span");
      val.className = "history-stat-value";
      val.textContent = p.value;
      textWrap.appendChild(lbl);
      textWrap.appendChild(val);
      card.appendChild(icon);
      card.appendChild(textWrap);
      summaryEl.appendChild(card);
    });
  },

  renderHistorySection() {
    const listEl = this.els["history-list"];
    const emptyEl = this.els["history-empty"];
    const filterEl = this.els["history-filter-grade"];
    const clearBtn = this.els["btn-clear-history"];
    if (!listEl || !emptyEl) return;

    const allLogs = Storage.getHistoryLogs();
    const gradeFilter = filterEl ? filterEl.value : "";
    const logs = gradeFilter
      ? allLogs.filter((item) => String(item.grade) === gradeFilter)
      : allLogs;

    if (clearBtn) {
      clearBtn.classList.toggle("hidden", allLogs.length === 0);
    }

    this.renderHistoryStats(logs);

    listEl.innerHTML = "";
    if (logs.length === 0) {
      emptyEl.textContent =
        allLogs.length === 0
          ? "Chưa có lịch sử làm bài nào trên thiết bị này."
          : "Chưa có lịch sử làm bài cho khối lớp đang chọn.";
      emptyEl.classList.remove("hidden");
      return;
    }

    emptyEl.classList.add("hidden");

    logs.forEach((item) => {
      const row = document.createElement("article");
      row.className = "history-item";

      const top = document.createElement("div");
      top.className = "history-item-top";

      const title = document.createElement("div");
      title.className = "history-item-title";
      title.textContent = `${item.examTitle || item.examId}`;

      const scoreEl = document.createElement("div");
      scoreEl.className = "history-item-score";
      if (item.aiStatus === "ok" && item.aiTotalScore !== undefined) {
        scoreEl.textContent = `${Utils.formatPoints(item.aiTotalScore)} / ${Utils.formatPoints(item.aiTotalMaxScore)} đ`;
      } else if (Number(item.autoMaxScore) <= 0 && Number(item.essayMaxScore) > 0) {
        scoreEl.textContent = "Chờ GV chấm";
      } else {
        scoreEl.textContent = `${Utils.formatPoints(item.autoScore)} / ${Utils.formatPoints(item.autoMaxScore)} đ`;
      }

      top.appendChild(title);
      top.appendChild(scoreEl);
      row.appendChild(top);

      const meta = document.createElement("div");
      meta.className = "history-item-meta";
      const metaParts = [
        item.grade ? this.getGradeLabel(item.grade) : "",
        item.studentName || "",
        this.formatHistoryTimestamp(item.submittedAt),
        `⏱ ${item.durationUsedMin || 0} phút`,
        item.syncStatus ? `• ${item.syncStatus}` : "",
      ].filter(Boolean);
      meta.textContent = metaParts.join(" • ");
      row.appendChild(meta);

      if (Number(item.essayMaxScore) > 0) {
        const sub = document.createElement("div");
        sub.className = "history-item-sub";
        const autoPrefix =
          Number(item.autoMaxScore) > 0
            ? `Tự động: ${Utils.formatPoints(item.autoScore)}/${Utils.formatPoints(item.autoMaxScore)} đ • `
            : "";
        if (item.aiStatus === "ok" && item.aiEssayScore !== undefined) {
          sub.textContent = `${autoPrefix}Tự luận (AI gợi ý): ${Utils.formatPoints(item.aiEssayScore)}/${Utils.formatPoints(item.essayMaxScore)} đ`;
        } else if (item.aiStatus === "error" || item.aiStatus === "teacher_grade") {
          sub.textContent = `${autoPrefix}Tự luận (${Utils.formatPoints(item.essayMaxScore)} đ): GV chấm`;
        } else {
          sub.textContent = `${autoPrefix}Tự luận: ${Utils.formatPoints(item.essayMaxScore)} đ`;
        }
        row.appendChild(sub);
      }

      const savedReview = Storage.getSavedReview(item.submissionId);
      if (savedReview) {
        const actions = document.createElement("div");
        actions.className = "history-item-actions";
        const reviewBtn = document.createElement("button");
        reviewBtn.type = "button";
        reviewBtn.className = "btn btn-sm btn-outline";
        reviewBtn.textContent = "Xem lại bài";
        reviewBtn.addEventListener("click", () =>
          this.openHistoryReview(item, savedReview, reviewBtn),
        );
        actions.appendChild(reviewBtn);
        row.appendChild(actions);
      }

      if (item.aiStatus === "ok" && item.aiFeedback) {
        const details = document.createElement("details");
        details.className = "history-ai-details";
        const summary = document.createElement("summary");
        summary.textContent = "Xem nhận xét chấm tự luận (AI gợi ý)";
        const body = document.createElement("div");
        body.className = "history-ai-body";
        body.textContent = item.aiFeedback;
        details.appendChild(summary);
        details.appendChild(body);
        row.appendChild(details);
      }

      listEl.appendChild(row);
    });

    Utils.renderMath(listEl);
  },

  async handleClearHistory() {
    const allLogs = Storage.getHistoryLogs();
    if (allLogs.length === 0) return;
    const confirmed = await this.openModal(
      "Xóa lịch sử làm bài?",
      "Thao tác này chỉ xóa lịch sử lưu tạm trên trình duyệt này (dữ liệu đã nộp trên Google Sheet vẫn được giữ nguyên).",
      "Xóa lịch sử",
      "Giữ lại",
    );
    if (!confirmed) return;

    Storage.clearAllHistory();
    this.renderHistorySection();
    this.applyExamFilters();
  },

  goHome(options = {}) {
    Timer.stop();
    this.closeExamMoreMenu();
    this.state.isExamActive = false;
    this.state.isSubmitting = false;
    this.state.isPracticeMode = false;
    if (!options.skipHashUpdate) {
      this.setRouteHash("home", false);
    }
    this.showScreen("screen-home");
    this.refreshPendingBanner();
    this.renderHistorySection();
    // Cập nhật lại badge "Đã làm" trên danh sách đề
    this.applyExamFilters();
  },

  showScreen(screenId) {
    this.state.activeScreen = screenId;
    ["screen-home", "screen-exam", "screen-result"].forEach((id) => {
      this.els[id].classList.toggle("hidden", id !== screenId);
    });
    if (document.body && typeof document.body.setAttribute === "function") {
      document.body.setAttribute("data-screen", screenId);
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  },

  openModal(
    title,
    message,
    confirmLabel = "Đồng ý",
    cancelLabel = "Hủy",
    extraLabel = "",
  ) {
    this.lastFocusedBeforeModal = document.activeElement;
    this.els["modal-title"].textContent = title;
    this.els["modal-message"].textContent = message;
    this.els["modal-btn-confirm"].textContent = confirmLabel;
    this.els["modal-btn-cancel"].textContent = cancelLabel;

    const extraBtn = this.els["modal-btn-extra"];
    const actionsEl = this.els["modal-actions"];
    if (extraBtn && actionsEl) {
      if (extraLabel) {
        extraBtn.textContent = extraLabel;
        extraBtn.classList.remove("hidden");
        actionsEl.classList.add("has-extra");
      } else {
        extraBtn.classList.add("hidden");
        actionsEl.classList.remove("has-extra");
      }
    }

    if (document.body && document.body.classList) {
      document.body.classList.add("modal-open");
    }
    this.els["modal-overlay"].classList.remove("hidden");
    this.els["modal-btn-confirm"].focus();

    return new Promise((resolve) => {
      this.modalResolve = resolve;
    });
  },

  closeModal(result) {
    this.els["modal-overlay"].classList.add("hidden");
    if (document.body && document.body.classList) {
      document.body.classList.remove("modal-open");
    }
    const prevFocus = this.lastFocusedBeforeModal;
    this.lastFocusedBeforeModal = null;
    if (
      prevFocus &&
      typeof prevFocus.focus === "function" &&
      (!document.contains || document.contains(prevFocus))
    ) {
      prevFocus.focus();
    }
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

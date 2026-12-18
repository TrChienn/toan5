#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
let hasErrors = false;

function fail(msg) {
  console.error(`❌ ${msg}`);
  hasErrors = true;
}

function ok(msg) {
  console.log(`✅ ${msg}`);
}

function readJson(relPath) {
  const fullPath = path.join(ROOT, relPath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Không tìm thấy tệp: ${relPath}`);
  }
  const raw = fs.readFileSync(fullPath, "utf8");
  return JSON.parse(raw);
}

function validateExamData(exam, filePath) {
  const errors = [];
  if (!exam.id) errors.push("Thiếu id");
  if (!exam.title) errors.push("Thiếu title");
  if (typeof exam.total_points !== "number" || exam.total_points <= 0) {
    errors.push("total_points phải là số dương");
  }
  if (!Array.isArray(exam.questions) || exam.questions.length === 0) {
    errors.push("questions phải là mảng không rỗng");
  } else {
    let sum = 0;
    for (const q of exam.questions) {
      const label = `Câu ${q.no}`;
      if (!["mcq", "true_false", "short_answer", "word_form_passage", "essay"].includes(q.type)) {
        errors.push(`${label}: type không hợp lệ (${q.type})`);
      }
      if (typeof q.points !== "number" || q.points <= 0) {
        errors.push(`${label}: points phải là số dương`);
      } else {
        sum += q.points;
      }
      if (!q.question) errors.push(`${label}: thiếu question`);

      if (q.image) {
        const imgPath = path.join(ROOT, q.image);
        if (!fs.existsSync(imgPath)) {
          errors.push(`${label}: không thấy ảnh ${q.image}`);
        }
      }

      if (q.type === "mcq") {
        const keys = q.options ? Object.keys(q.options) : [];
        if (keys.length < 2 || keys.length > 4) {
          errors.push(`${label}: mcq cần 2-4 đáp án`);
        }
        if (!keys.includes(q.answer)) {
          errors.push(`${label}: answer (${q.answer}) không nằm trong options`);
        }
      } else if (q.type === "true_false") {
        if (!Array.isArray(q.sub_items) || q.sub_items.length === 0) {
          errors.push(`${label}: thiếu sub_items`);
        } else if (q.scoring_mode === "thpt_2025" && q.sub_items.length !== 4) {
          errors.push(`${label}: scoring_mode thpt_2025 cần đúng 4 ý`);
        }
      } else if (q.type === "word_form_passage") {
        if (!Array.isArray(q.sub_items) || q.sub_items.length === 0) {
          errors.push(`${label}: word_form_passage thiếu sub_items`);
        } else {
          for (const sub of q.sub_items) {
            if (!sub || (sub.no === undefined && !sub.key) || !sub.answer) {
              errors.push(`${label}: sub_item thiếu no/key hoặc answer`);
            }
          }
        }
      } else if (q.type === "short_answer") {
        const hasArr = Array.isArray(q.accepted_answers) && q.accepted_answers.length > 0;
        const hasAns = q.answer !== undefined && String(q.answer).trim() !== "";
        if (!hasArr && !hasAns) {
          errors.push(`${label}: short_answer thiếu answer / accepted_answers`);
        }
      } else if (q.type === "essay") {
        if (!q.solution) errors.push(`${label}: essay thiếu solution`);
      }
    }

    if (Math.abs(sum - exam.total_points) > 0.01) {
      errors.push(`Tổng điểm câu (${sum}) != total_points (${exam.total_points})`);
    }
  }

  if (errors.length > 0) {
    fail(`${filePath}:\n   - ${errors.join("\n   - ")}`);
  } else {
    ok(`${filePath} (${exam.questions.length} câu, ${exam.total_points}đ)`);
  }
}

try {
  const gradesCfg = readJson("data/grades.json");
  ok(`data/grades.json (${gradesCfg.grades.length} khối lớp cấu hình)`);

  for (const gradeObj of gradesCfg.grades) {
    if (!gradeObj.enabled) continue;

    if (gradeObj.studentsPath) {
      try {
        const students = readJson(gradeObj.studentsPath);
        if (!Array.isArray(students)) {
          fail(`${gradeObj.studentsPath} phải là mảng JSON`);
        } else {
          ok(`${gradeObj.studentsPath} (${students.length} học sinh)`);
        }
      } catch (e) {
        fail(e.message);
      }
    }

    try {
      const list = readJson(gradeObj.examListPath);
      if (!Array.isArray(list.exams)) {
        fail(`${gradeObj.examListPath} phải có mảng exams`);
        continue;
      }
      if (list.topics !== undefined) {
        if (
          !Array.isArray(list.topics) ||
          list.topics.some((t) => typeof t !== "string" || !t.trim())
        ) {
          fail(`${gradeObj.examListPath}: topics phải là mảng chuỗi không rỗng`);
        }
      }
      ok(`${gradeObj.examListPath} (${list.exams.length} đề)`);

      for (const meta of list.exams) {
        try {
          const rawFile = String(meta.file || "").trim();
          const resolvedFile =
            rawFile.startsWith("data/") || rawFile.startsWith("/")
              ? rawFile
              : path.posix.join(
                  path.posix.dirname(gradeObj.examListPath),
                  rawFile.replace(/^\.\//, ""),
                );
          const exam = readJson(resolvedFile);
          validateExamData(exam, resolvedFile);
        } catch (e) {
          fail(e.message);
        }
      }
    } catch (e) {
      fail(e.message);
    }
  }
} catch (err) {
  fail(err.message);
}

if (hasErrors) {
  process.exit(1);
}
console.log("\n🎉 Toàn bộ dữ liệu JSON và tài nguyên đều hợp lệ!");

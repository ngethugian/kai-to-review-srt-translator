// ============================================================================
// KAI TỒ REVIEW AI – CORE SRT PARSER, BATCH TRANSLATOR & STATE MANAGER
// ============================================================================

const DEFAULT_DICTIONARY = [
  { zh: "苏纸柔", vi: "Tô Chỉ Nhu" },
  { zh: "陆云七", vi: "Lục Vân Thất" },
  { zh: "江浩", vi: "Giang Hạo" },
  { zh: "赵雪儿", vi: "Triệu Tuyết Nhi" },
  { zh: "江清瑶", vi: "Giang Thanh Dao" }
];

const SAMPLE_SRT_CONTENT = `1
00:00:01,200 --> 00:00:04,500
苏纸柔，你以为退婚就能摆脱陆家了吗？

2
00:00:04,800 --> 00:00:08,100
陆云七，当年的事我从未后悔过！

3
00:00:08,500 --> 00:00:11,900
（冷笑一声）好，那我们就拭目以待。

4
00:00:12,300 --> 00:00:15,600
江浩已经把所有证据都交给江清瑶了。

5
00:00:16,000 --> 00:00:19,200
赵雪儿在门外偷听，脸色瞬间变得惨白。`;

// State toàn cục
let subtitles = []; // { index, startTime, endTime, rawTime, zhText, viText, timeValid }
let dictionary = [];
let currentFileName = "output_vi.srt";
let isTranslating = false;
let abortFlag = false;
let filterOnlyMissing = false;

const STORAGE_KEY_DATA = "kaito_srt_autosave_v1";
const STORAGE_KEY_DICT = "kaito_srt_dictionary_v1";
const STORAGE_KEY_CFG = "kaito_srt_config_v1";

// DOM Elements
const el = (id) => document.getElementById(id);

// Khởi tạo ứng dụng
document.addEventListener("DOMContentLoaded", () => {
  loadConfig();
  loadDictionary();
  bindEvents();
  checkBackendHealth();
});

function showToast(msg) {
  const toast = el("toast");
  toast.textContent = msg;
  toast.classList.remove("hidden");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => toast.classList.add("hidden"), 3200);
}

// ----------------------------------------------------------------------------
// 1. QUẢN LÝ CẤU HÌNH & TỪ ĐIỂN NHÂN VẬT
// ----------------------------------------------------------------------------
function loadConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY_CFG) || "{}");
    if (saved.engineMode) el("engineMode").value = saved.engineMode;
    if (saved.localEndpoint) el("localEndpoint").value = saved.localEndpoint;
    if (saved.cloudBaseUrl) el("cloudBaseUrl").value = saved.cloudBaseUrl;
    if (saved.cloudModel) el("cloudModel").value = saved.cloudModel;
    if (saved.cloudApiKey) el("cloudApiKey").value = saved.cloudApiKey;
    if (saved.translateStyle) el("translateStyle").value = saved.translateStyle;
    if (saved.batchSize) el("batchSize").value = saved.batchSize;
    toggleEngineInputs();
  } catch (e) {}
}

function saveConfig() {
  const cfg = {
    engineMode: el("engineMode").value,
    localEndpoint: el("localEndpoint").value.trim(),
    cloudBaseUrl: el("cloudBaseUrl").value.trim(),
    cloudModel: el("cloudModel").value.trim(),
    cloudApiKey: el("cloudApiKey").value.trim(),
    translateStyle: el("translateStyle").value,
    batchSize: parseInt(el("batchSize").value, 10) || 15
  };
  localStorage.setItem(STORAGE_KEY_CFG, JSON.stringify(cfg));
}

function toggleEngineInputs() {
  const mode = el("engineMode").value;
  if (mode === "local") {
    el("localConfigBox").classList.remove("hidden");
    el("cloudConfigBox").classList.add("hidden");
  } else {
    el("localConfigBox").classList.add("hidden");
    el("cloudConfigBox").classList.remove("hidden");
  }
}

function loadDictionary() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY_DICT));
    dictionary = Array.isArray(saved) && saved.length ? saved : [...DEFAULT_DICTIONARY];
  } catch (e) {
    dictionary = [...DEFAULT_DICTIONARY];
  }
  renderDictionary();
}

function saveDictionary() {
  localStorage.setItem(STORAGE_KEY_DICT, JSON.stringify(dictionary));
  renderDictionary();
}

function renderDictionary() {
  const list = el("dictList");
  list.innerHTML = "";
  dictionary.forEach((item, idx) => {
    const div = document.createElement("div");
    div.className = "dict-item";
    div.innerHTML = `
      <div class="dict-pair">${escapeHtml(item.zh)} → <span>${escapeHtml(item.vi)}</span></div>
      <button type="button" class="dict-del" data-idx="${idx}" title="Xóa">✕</button>
    `;
    list.appendChild(div);
  });

  list.querySelectorAll(".dict-del").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const idx = Number(e.target.dataset.idx);
      dictionary.splice(idx, 1);
      saveDictionary();
    });
  });
}

// Áp dụng từ điển trước và sau khi dịch để đảm bảo đồng nhất tên nhân vật 100%
function applyDictionaryPreProcess(text) {
  let processed = text;
  // Sắp xếp từ dài đến ngắn để tránh thay thế nhầm tên con
  const sorted = [...dictionary].sort((a, b) => b.zh.length - a.zh.length);
  sorted.forEach((entry) => {
    if (entry.zh && entry.vi) {
      processed = processed.split(entry.zh).join(entry.vi);
    }
  });
  return processed;
}

// ----------------------------------------------------------------------------
// 2. PHÂN TÍCH CẤU TRÚC FILE SRT & KIỂM TRA TIMESTAMP
// ----------------------------------------------------------------------------
const SRT_TIME_REGEX = /^(\d{2}:\d{2}:\d{2},\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2},\d{3})/;

function parseSRT(rawText) {
  // Chuẩn hóa xuống dòng & loại bỏ BOM UTF-8
  const cleanText = rawText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!cleanText) return [];

  const blocks = cleanText.split(/\n{2,}/);
  const parsed = [];

  blocks.forEach((block, idx) => {
    const lines = block.split("\n").map((l) => l.trimEnd());
    if (lines.length < 2) return;

    // Tìm dòng chứa timestamp (đề phòng file SRT có dòng trống hoặc số thứ tự lệch)
    let timeLineIdx = lines.findIndex((l) => SRT_TIME_REGEX.test(l.trim()));
    if (timeLineIdx === -1) return;

    const seqNumber = timeLineIdx > 0 ? lines[timeLineIdx - 1].trim() : String(idx + 1);
    const rawTime = lines[timeLineIdx].trim();
    const match = rawTime.match(SRT_TIME_REGEX);
    const startTime = match ? match[1] : "";
    const endTime = match ? match[2] : "";
    const timeValid = Boolean(match && startTime <= endTime);

    const zhText = lines.slice(timeLineIdx + 1).join("\n").trim();

    parsed.push({
      index: seqNumber,
      startTime,
      endTime,
      rawTime,
      zhText,
      viText: "",
      timeValid
    });
  });

  return parsed;
}

function buildSRTString() {
  return subtitles
    .map((item) => {
      const finalContent = item.viText && item.viText.trim() !== "" ? item.viText.trim() : item.zhText;
      return `${item.index}\n${item.rawTime}\n${finalContent}`;
    })
    .join("\n\n") + "\n";
}

// ----------------------------------------------------------------------------
// 3. KẾT NỐI BACKEND & DỊCH THEO BATCH LỚN
// ----------------------------------------------------------------------------
async function checkBackendHealth() {
  const dot = document.querySelector(".status-dot");
  const txt = el("serverStatusText");
  const mode = el("engineMode").value;

  if (mode !== "local") {
    dot.className = "status-dot online";
    txt.textContent = "Cloud API Mode sẵn sàng";
    return;
  }

  const endpoint = el("localEndpoint").value.trim();
  try {
    const res = await fetch(`${endpoint}/health`, { method: "GET" });
    if (res.ok) {
      const data = await res.json();
      dot.className = "status-dot online";
      txt.textContent = `GPU Online: ${data.model || "HachimiMT-60-zh-vi"}`;
    } else {
      throw new Error("Server error");
    }
  } catch (e) {
    dot.className = "status-dot offline";
    txt.textContent = "Local GPU chưa bật (Xem README)";
  }
}

async function translateBatchWithRetry(items, maxRetries = 3) {
  const mode = el("engineMode").value;
  const style = el("translateStyle").value;

  // Tiền xử lý tên nhân vật từ từ điển trước khi đưa vào mô hình dịch
  const preparedTexts = items.map((item) => {
    if (!item.zhText || !/[\u4e00-\u9fa5]/.test(item.zhText)) {
      return item.zhText; // Không có chữ Hán thì giữ nguyên
    }
    return applyDictionaryPreProcess(item.zhText);
  });

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      if (mode === "local") {
        const endpoint = el("localEndpoint").value.trim();
        const res = await fetch(`${endpoint}/translate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            texts: preparedTexts,
            style: style,
            dictionary: dictionary
          })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!Array.isArray(data.translations) || data.translations.length !== items.length) {
          throw new Error("Số lượng câu trả về không khớp với đầu vào");
        }
        return data.translations;
      } else {
        // Cloud OpenAI-Compatible API
        return await translateViaCloudLLM(preparedTexts, style);
      }
    } catch (err) {
      console.warn(`Lỗi dịch lần ${attempt}/${maxRetries}:`, err);
      if (attempt === maxRetries) throw err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

async function translateViaCloudLLM(texts, style) {
  const baseUrl = el("cloudBaseUrl").value.trim().replace(/\/+$/, "");
  const model = el("cloudModel").value.trim();
  const apiKey = el("cloudApiKey").value.trim();
  if (!apiKey) throw new Error("Vui lòng nhập API Key cho chế độ Cloud API");

  const dictStr = dictionary.map((d) => `${d.zh} = ${d.vi}`).join("; ");
  const styleDesc =
    style === "natural"
      ? "Văn phong tự nhiên, giàu cảm xúc như phim lồng tiếng Việt, đại từ xưng hô chuẩn hoàn cảnh (anh/em, tôi/cô, huynh/muội, bản tọa...)."
      : "Dịch sát nghĩa gốc, rõ ràng, giữ nguyên sắc thái câu.";

  const systemPrompt = `Bạn là chuyên gia dịch phụ đề phim Trung Quốc sang tiếng Việt.
Quy tắc BẮT BUỘC:
1. Dịch đầy đủ 100% từng dòng trong mảng JSON đầu vào, không bỏ sót, không gộp dòng, không tóm tắt.
2. Dịch cả lời thoại, tiếng động và mô tả hành động trong ngoặc.
3. Từ điển tên nhân vật bắt buộc: [${dictStr}]. Ưu tiên tên Hán Việt chuẩn.
4. ${styleDesc}
5. Trả về DUY NHẤT một JSON object dạng {"translations": ["câu 1", "câu 2", ...]} có độ dài mảng bằng CHÍNH XÁC mảng đầu vào.`;

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      temperature: 0.3,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: JSON.stringify({ texts }) }
      ]
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Cloud API lỗi (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const rawContent = data.choices[0].message.content;
  const parsed = JSON.parse(rawContent);
  if (!Array.isArray(parsed.translations) || parsed.translations.length !== texts.length) {
    throw new Error("Cloud API trả về sai số lượng dòng phụ đề");
  }
  return parsed.translations;
}

async function startTranslationProcess() {
  if (isTranslating || subtitles.length === 0) return;
  saveConfig();

  isTranslating = true;
  abortFlag = false;
  el("btnStartTranslate").classList.add("hidden");
  el("btnStopTranslate").classList.remove("hidden");

  const batchSize = Math.max(1, Math.min(50, parseInt(el("batchSize").value, 10) || 15));

  try {
    // Chỉ dịch những câu chưa có bản dịch (hỗ trợ dịch tiếp sau khi tạm dừng hoặc lỗi)
    for (let i = 0; i < subtitles.length; i += batchSize) {
      if (abortFlag) {
        showToast("Đã tạm dừng dịch. Tiến trình đã được lưu tự động.");
        break;
      }

      const sliceIndices = [];
      const sliceItems = [];

      for (let j = i; j < Math.min(i + batchSize, subtitles.length); j++) {
        if (!subtitles[j].viText || subtitles[j].viText.trim() === "") {
          sliceIndices.push(j);
          sliceItems.push(subtitles[j]);
        }
      }

      if (sliceItems.length === 0) {
        updateMetricsAndProgress();
        continue;
      }

      el("progressLabel").textContent = `Đang dịch đoạn ${i + 1} – ${Math.min(i + batchSize, subtitles.length)} / ${subtitles.length}...`;

      const translatedList = await translateBatchWithRetry(sliceItems, 3);

      sliceIndices.forEach((subIdx, k) => {
        // Hậu xử lý đảm bảo tên nhân vật chuẩn từ điển
        subtitles[subIdx].viText = applyDictionaryPreProcess(translatedList[k] || "");
      });

      autoSaveProgress();
      updateMetricsAndProgress();
      renderSubtitles();
    }

    if (!abortFlag) {
      el("progressLabel").textContent = "Hoàn tất dịch 100% phụ đề!";
      showToast("Dịch hoàn tất! Hãy kiểm tra và tải file SRT tiếng Việt.");
    }
  } catch (err) {
    el("progressLabel").textContent = `Dừng do lỗi: ${err.message}`;
    showToast(`Lỗi: ${err.message}. Bạn có thể bấm Bắt đầu dịch để dịch tiếp từ chỗ dừng.`);
  } finally {
    isTranslating = false;
    el("btnStartTranslate").classList.remove("hidden");
    el("btnStopTranslate").classList.add("hidden");
    updateMetricsAndProgress();
  }
}

// ----------------------------------------------------------------------------
// 4. LƯU TIẾN TRÌNH, HIỂN THỊ & XUẤT FILE SRT
// ----------------------------------------------------------------------------
function autoSaveProgress() {
  try {
    localStorage.setItem(
      STORAGE_KEY_DATA,
      JSON.stringify({
        fileName: currentFileName,
        updatedAt: new Date().toISOString(),
        subtitles
      })
    );
  } catch (e) {
    console.warn("Bộ nhớ trình duyệt đầy, bỏ qua autosave:", e);
  }
}

function restoreProgress() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DATA);
    if (!raw) {
      showToast("Không tìm thấy phiên dịch nào được lưu trước đó.");
      return;
    }
    const saved = JSON.parse(raw);
    if (Array.isArray(saved.subtitles) && saved.subtitles.length > 0) {
      subtitles = saved.subtitles;
      currentFileName = saved.fileName || "restored_vi.srt";
      el("fileNameDisplay").textContent = `Đã khôi phục: ${currentFileName}`;
      el("fileMetaDisplay").textContent = `Lưu lúc: ${new Date(saved.updatedAt).toLocaleString("vi-VN")}`;
      el("btnStartTranslate").disabled = false;
      updateMetricsAndProgress();
      renderSubtitles();
      showToast("Khôi phục tiến trình thành công!");
    }
  } catch (e) {
    showToast("Dữ liệu khôi phục bị hỏng.");
  }
}

function updateMetricsAndProgress() {
  const total = subtitles.length;
  const translated = subtitles.filter((s) => s.viText && s.viText.trim() !== "").length;
  const remaining = total - translated;
  const timeErrors = subtitles.filter((s) => !s.timeValid).length;
  const percent = total > 0 ? Math.round((translated / total) * 100) : 0;

  el("statTotal").textContent = total;
  el("statTranslated").textContent = translated;
  el("statRemaining").textContent = remaining;
  el("statTimeErrors").textContent = timeErrors;

  el("progressBar").style.width = `${percent}%`;
  el("progressPercent").textContent = `${percent}%`;

  const hasContent = total > 0;
  el("btnDownloadSrt").disabled = !hasContent;
  el("btnCopySrt").disabled = !hasContent;
}

function renderSubtitles() {
  const container = el("subtitleContainer");
  if (subtitles.length === 0) {
    container.innerHTML = `<div class="empty-state">Chưa có dữ liệu phụ đề. Hãy tải file <strong>.srt</strong> tiếng Trung lên để bắt đầu.</div>`;
    return;
  }

  const fragment = document.createDocumentFragment();

  subtitles.forEach((item, idx) => {
    const isMissing = !item.viText || item.viText.trim() === "";
    if (filterOnlyMissing && !isMissing) return;

    const row = document.createElement("div");
    row.className = `sub-row ${isMissing ? "missing" : ""}`;
    row.innerHTML = `
      <div class="sub-id">#${escapeHtml(item.index)}</div>
      <div class="sub-time" style="${item.timeValid ? "" : "color:#ef4444"}">
        ${escapeHtml(item.rawTime)}
      </div>
      <div class="sub-zh">${escapeHtml(item.zhText)}</div>
      <div>
        <textarea class="sub-vi-edit" data-idx="${idx}" placeholder="Chưa dịch...">${escapeHtml(item.viText)}</textarea>
      </div>
    `;
    fragment.appendChild(row);
  });

  container.innerHTML = "";
  container.appendChild(fragment);

  container.querySelectorAll(".sub-vi-edit").forEach((ta) => {
    ta.addEventListener("input", (e) => {
      const idx = Number(e.target.dataset.idx);
      subtitles[idx].viText = e.target.value;
      autoSaveProgress();
      updateMetricsAndProgress();
    });
  });
}

function handleFileLoaded(text, fileName) {
  const parsed = parseSRT(text);
  if (parsed.length === 0) {
    showToast("Không đọc được nội dung SRT hợp lệ. Hãy kiểm tra định dạng file!");
    return;
  }
  subtitles = parsed;
  currentFileName = fileName.replace(/\.srt$/i, "") + "_VI.srt";
  el("fileNameDisplay").textContent = fileName;
  el("fileMetaDisplay").textContent = `Đã phân tích thành công ${parsed.length} đoạn phụ đề.`;
  el("btnStartTranslate").disabled = false;
  autoSaveProgress();
  updateMetricsAndProgress();
  renderSubtitles();
  showToast(`Đã tải ${parsed.length} câu phụ đề!`);
}

function downloadSRTFile() {
  if (subtitles.length === 0) return;

  const missingCount = subtitles.filter((s) => !s.viText || s.viText.trim() === "").length;
  if (missingCount > 0) {
    const ok = confirm(`Cảnh báo: Còn ${missingCount} đoạn chưa được dịch (sẽ giữ nguyên tiếng Trung). Bạn vẫn muốn xuất file chứ?`);
    if (!ok) return;
  }

  const srtOutput = buildSRTString();
  // Thêm UTF-8 BOM để Windows Notepad, CapCut và Premiere hiển thị tiếng Việt chuẩn 100%
  const blob = new Blob(["\uFEFF" + srtOutput], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = currentFileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`Đã tải xuống ${currentFileName}`);
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ----------------------------------------------------------------------------
// 5. GẮN SỰ KIỆN GIAO DIỆN
// ----------------------------------------------------------------------------
function bindEvents() {
  el("engineMode").addEventListener("change", () => {
    toggleEngineInputs();
    saveConfig();
    checkBackendHealth();
  });

  el("btnPingServer").addEventListener("click", () => {
    saveConfig();
    checkBackendHealth();
  });

  el("btnAddDict").addEventListener("click", () => {
    const zh = el("zhNameInput").value.trim();
    const vi = el("viNameInput").value.trim();
    if (!zh || !vi) return showToast("Vui lòng nhập đủ tên Trung và tên Việt!");
    dictionary.unshift({ zh, vi });
    el("zhNameInput").value = "";
    el("viNameInput").value = "";
    saveDictionary();
    showToast(`Đã thêm: ${zh} → ${vi}`);
  });

  el("btnResetDict").addEventListener("click", () => {
    dictionary = [...DEFAULT_DICTIONARY];
    saveDictionary();
    showToast("Đã khôi phục từ điển nhân vật mặc định.");
  });

  el("btnSelectFile").addEventListener("click", () => el("srtFileInput").click());

  el("srtFileInput").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => handleFileLoaded(ev.target.result, file.name);
    reader.readAsText(file, "UTF-8");
  });

  // Drag & Drop
  const dz = el("dropZone");
  dz.addEventListener("dragover", (e) => {
    e.preventDefault();
    dz.classList.add("dragover");
  });
  dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
  dz.addEventListener("drop", (e) => {
    e.preventDefault();
    dz.classList.remove("dragover");
    const file = e.dataTransfer.files[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (ev) => handleFileLoaded(ev.target.result, file.name);
      reader.readAsText(file, "UTF-8");
    }
  });

  el("btnLoadSample").addEventListener("click", () => {
    handleFileLoaded(SAMPLE_SRT_CONTENT, "sample_phim_ngon_tinh.srt");
  });

  el("btnStartTranslate").addEventListener("click", startTranslationProcess);
  el("btnStopTranslate").addEventListener("click", () => {
    abortFlag = true;
  });

  el("btnResumeStorage").addEventListener("click", restoreProgress);

  el("btnFilterMissing").addEventListener("click", () => {
    filterOnlyMissing = !filterOnlyMissing;
    el("btnFilterMissing").textContent = filterOnlyMissing ? "Hiện tất cả câu" : "Lọc câu chưa dịch";
    renderSubtitles();
  });

  el("btnCopySrt").addEventListener("click", async () => {
    await navigator.clipboard.writeText(buildSRTString());
    showToast("Đã sao chép toàn bộ nội dung SRT vào bộ nhớ tạm!");
  });

  el("btnDownloadSrt").addEventListener("click", downloadSRTFile);
}

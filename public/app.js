/**
 * CloudScholar — Giao diện tra cứu học thuật
 * - Mặc định tối giản cho người dùng cuối (ẩn telemetry kỹ thuật)
 * - Bật Chế độ kỹ thuật qua nút chân trang hoặc ?debug=1
 * - Hỗ trợ Hybrid BYOK: tự gắn Gemini API Key cá nhân (localStorage + X-Gemini-Key)
 */

let currentPapers = [];
let savedBookmarks = [];
let currentPage = 1;
let currentTotal = 0;
let selectedPaperId = null;

const clientAnalysisCache = new Map();
const clientGraphCache = new Map();
let isSearchInFlight = false;
let isAiInFlight = false;

const DEBUG_STORAGE_KEY = "cloudscholar_debug_mode";
const BYOK_STORAGE_KEY = "cloudscholar_gemini_key";

let debugMode =
  new URLSearchParams(window.location.search).get("debug") === "1" ||
  sessionStorage.getItem(DEBUG_STORAGE_KEY) === "1";

// ==================== 1. BẢO MẬT, ĐỊNH DANH & BYOK ====================

function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function safeExternalUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ""));
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : "#";
  } catch (_) {
    return "#";
  }
}

function getOrCreateClientId() {
  const storageKey = "cloudscholar_client_id";
  let clientId = localStorage.getItem(storageKey);
  if (!clientId) {
    clientId = crypto.randomUUID();
    localStorage.setItem(storageKey, clientId);
  }
  return clientId;
}

function getUserGeminiKey() {
  return (localStorage.getItem(BYOK_STORAGE_KEY) || "").trim();
}

function updateByokIndicator() {
  const dot = document.getElementById("byok-indicator");
  if (dot) dot.hidden = !getUserGeminiKey();
}

function applyDebugMode() {
  const drawer = document.getElementById("debug-drawer");
  const pills = document.getElementById("timing-pills");
  const toggleBtn = document.getElementById("btn-toggle-debug");

  if (drawer) drawer.hidden = !debugMode;
  if (pills) pills.hidden = !debugMode;
  if (toggleBtn) {
    toggleBtn.textContent = debugMode ? "Ẩn chế độ kỹ thuật" : "Chế độ kỹ thuật";
  }

  if (debugMode) {
    loadFinOpsStats();
  }
}

function parseServerTimingHeader(headerStr) {
  if (!headerStr) return [];
  return headerStr.split(",").map((part) => {
    const tokens = part.trim().split(";");
    const name = tokens[0] || "metric";
    let dur = "0";
    for (const t of tokens) {
      if (t.startsWith("dur=")) dur = t.replace("dur=", "");
    }
    return { name, dur: Number(dur).toFixed(1) };
  });
}

function renderTimingPills(headerStr, roundtripMs) {
  const pillsEl = document.getElementById("timing-pills");
  if (!pillsEl) return;
  if (!debugMode) {
    pillsEl.hidden = true;
    return;
  }
  pillsEl.hidden = false;
  const metrics = parseServerTimingHeader(headerStr);
  const pillsHtml = metrics
    .map((m) => `<span class="timing-chip">${escapeHtml(m.name)}: ${escapeHtml(m.dur)} ms</span>`)
    .join("");
  pillsEl.innerHTML = `${pillsHtml}<span class="timing-chip">rtt: ${escapeHtml(roundtripMs)} ms</span>`;
}

const CLIENT_ID = getOrCreateClientId();

async function apiFetch(endpoint, options = {}) {
  const t0 = performance.now();
  const headers = {
    "Content-Type": "application/json",
    "X-Client-Id": CLIENT_ID,
    ...(options.headers || {}),
  };

  const userKey = getUserGeminiKey();
  if (userKey && endpoint.includes("/analysis")) {
    headers["X-Gemini-Key"] = userKey;
  }

  const response = await fetch(endpoint, { ...options, headers });
  const roundtripMs = (performance.now() - t0).toFixed(0);
  const serverTiming = response.headers.get("Server-Timing") || `rtt;dur=${roundtripMs}`;

  const latencyEl = document.getElementById("stat-latency");
  if (latencyEl) {
    latencyEl.textContent = `Server-Timing: ${serverTiming} (Tổng: ${roundtripMs} ms)`;
  }
  renderTimingPills(serverTiming, roundtripMs);

  const data = await response.json();
  if (!response.ok) {
    const err = new Error(data?.error?.message || `Lỗi HTTP ${response.status}`);
    err.status = response.status;
    throw err;
  }
  return data;
}

async function loadFinOpsStats() {
  if (!debugMode) return;
  try {
    const stats = await apiFetch("/api/stats");
    const hitPct = ((stats.cache_hit_ratio || 0) * 100).toFixed(1);
    const cacheEl = document.getElementById("stat-cache");
    const budgetEl = document.getElementById("stat-ai-budget");
    if (cacheEl) cacheEl.textContent = `Cache Hit: ${hitPct}%`;
    if (budgetEl) {
      budgetEl.textContent = `Ngân sách AI hôm nay: ${stats.ai_calls_today}/${stats.daily_ai_budget}`;
    }
  } catch (err) {
    console.warn("Không tải được /api/stats:", err.message);
  }
}

// ==================== 2. XUẤT TRÍCH DẪN BIBTEX & IEEE ====================

function formatBibTeX(paper) {
  const firstAuthorLast = ((paper.authors?.[0] || "author").split(" ").pop() || "paper")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const firstWord = (paper.title || "work")
    .split(/\s+/)[0]
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const citeKey = `${firstAuthorLast}${paper.year || "2026"}${firstWord}`;
  const authorStr = (paper.authors || ["Unknown Author"]).join(" and ");

  const lines = [
    `@article{${citeKey},`,
    `  author = {${authorStr}},`,
    `  title = {${paper.title || ""}},`,
    `  journal = {${paper.venue || "OpenAlex Repository"}},`,
    `  year = {${paper.year || "2026"}},`,
  ];
  if (paper.volume) lines.push(`  volume = {${paper.volume}},`);
  if (paper.issue) lines.push(`  number = {${paper.issue}},`);
  if (paper.first_page) {
    const pages = paper.last_page ? `${paper.first_page}--${paper.last_page}` : paper.first_page;
    lines.push(`  pages = {${pages}},`);
  }
  if (paper.doi) lines.push(`  doi = {${paper.doi}},`);
  lines.push(`}`);
  return lines.join("\n");
}

function formatIEEE(paper, index = 1) {
  const authors = (paper.authors || ["Unknown Author"]).join(", ");
  const venue = paper.venue ? ` ${paper.venue},` : "";
  const vol = paper.volume ? ` vol. ${paper.volume},` : "";
  const no = paper.issue ? ` no. ${paper.issue},` : "";
  const pages = paper.first_page
    ? ` pp. ${paper.first_page}${paper.last_page ? "-" + paper.last_page : ""},`
    : "";
  const year = paper.year ? ` ${paper.year}` : "";
  const doi = paper.doi ? `, doi: ${paper.doi.replace("https://doi.org/", "")}.` : ".";

  return `[${index}] ${authors}, "${paper.title},"${venue}${vol}${no}${pages}${year}${doi}`;
}

function downloadTextFile(filename, content) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

async function copyText(text, feedbackEl, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    if (feedbackEl) {
      feedbackEl.textContent = successMsg;
      setTimeout(() => {
        feedbackEl.textContent = "";
      }, 2500);
    }
  } catch (_) {
    alert("Trình duyệt chặn sao chép tự động. Bạn có thể tải tệp .bib hoặc sao chép thủ công.");
  }
}

// ==================== 3. TÌM KIẾM & PHÂN TRANG ====================

async function executeSearch(page = 1) {
  if (isSearchInFlight) return;

  const q = document.getElementById("q-input").value.trim();
  const fromYear = Number(document.getElementById("from-year").value || 2020);
  const toYear = Number(document.getElementById("to-year").value || 2026);
  const minCites = Number(document.getElementById("min-cites").value || 0);
  const sort = document.getElementById("sort-select").value;

  const listEl = document.getElementById("results-list");
  const metaEl = document.getElementById("search-meta");
  const submitBtn = document.querySelector('#search-form button[type="submit"]');

  if (fromYear > toYear) {
    metaEl.innerHTML = `<span style="color:#991b1b;">Năm bắt đầu (${fromYear}) không được lớn hơn năm kết thúc (${toYear}).</span>`;
    return;
  }

  isSearchInFlight = true;
  if (submitBtn) submitBtn.disabled = true;
  currentPage = page;
  listEl.innerHTML = `<p class="state-msg">Đang tìm kiếm bài báo...</p>`;

  try {
    const params = new URLSearchParams({
      q,
      from: String(fromYear),
      to: String(toYear),
      min_cites: String(minCites),
      sort,
      page: String(currentPage),
    });

    const data = await apiFetch(`/api/search?${params.toString()}`);
    currentPapers = data.items || [];
    currentTotal = data.total || 0;

    const debugBadge = debugMode
      ? ` <span class="cache-tag">Cache: ${escapeHtml(data.cache_status || "MISS")}</span>`
      : "";

    metaEl.innerHTML = `Tìm thấy <strong>${currentTotal.toLocaleString("vi-VN")}</strong> kết quả (Trang ${currentPage})${debugBadge}`;

    if (currentPapers.length === 0) {
      listEl.innerHTML = `<p class="state-msg">Không tìm thấy bài báo nào khớp bộ lọc. Hãy thử giảm số trích dẫn tối thiểu hoặc mở rộng khoảng năm.</p>`;
      return;
    }

    const cardsHtml = currentPapers
      .map((p) => {
        const hasAbs = Boolean(p.abstract && p.abstract.trim().length > 20);
        const absTag = hasAbs ? "" : `<span class="no-abstract-tag">Thiếu Abstract</span>`;
        const freshnessCode = escapeHtml(p.freshness?.code || "aging");
        const freshnessLabel = escapeHtml(p.freshness?.label || "");
        const selectedCls = p.paper_id === selectedPaperId ? " selected" : "";

        return `
        <article class="paper-card${selectedCls}" data-id="${escapeHtml(p.paper_id)}">
          <div class="paper-card-top">
            <div>
              ${freshnessLabel ? `<span class="meta-tag meta-tag-${freshnessCode}">${freshnessLabel}</span>` : ""}
              ${absTag}
            </div>
            <span>${escapeHtml(p.year || "N/A")} · <strong>${Number(p.cited_by || 0).toLocaleString("vi-VN")}</strong> trích dẫn</span>
          </div>
          <h3>${escapeHtml(p.title)}</h3>
          <p class="paper-card-meta">
            ${escapeHtml((p.authors || []).slice(0, 4).join(", ")) || "Chưa rõ tác giả"} · ${escapeHtml(p.venue || "OpenAlex")}
          </p>
        </article>`;
      })
      .join("");

    const totalPages = Math.max(1, Math.ceil(currentTotal / 10));
    const paginationHtml = `
      <div class="pagination-bar">
        <button type="button" id="btn-prev-page" class="btn-outline" ${currentPage <= 1 ? "disabled" : ""}>Trang trước</button>
        <span>Trang <strong>${currentPage}</strong> / ${totalPages.toLocaleString("vi-VN")}</span>
        <button type="button" id="btn-next-page" class="btn-outline" ${currentPage >= totalPages ? "disabled" : ""}>Trang tiếp</button>
      </div>`;

    listEl.innerHTML = cardsHtml + paginationHtml;

    listEl.querySelectorAll(".paper-card").forEach((card) => {
      card.addEventListener("click", () => showPaperDetail(card.dataset.id));
    });

    document.getElementById("btn-prev-page")?.addEventListener("click", () => executeSearch(currentPage - 1));
    document.getElementById("btn-next-page")?.addEventListener("click", () => executeSearch(currentPage + 1));

    if (debugMode) loadFinOpsStats();
  } catch (err) {
    listEl.innerHTML = `<p class="state-msg state-msg-error">Không thể tải kết quả: ${escapeHtml(err.message)}</p>`;
  } finally {
    isSearchInFlight = false;
    if (submitBtn) submitBtn.disabled = false;
  }
}

// ==================== 4. PHÂN TÍCH ABSTRACT & TÓM TẮT AI ====================

function renderAnalysisResult(aiData, activeFilter = "all") {
  const abstractBox = document.getElementById("abstract-box");
  const outBox = document.getElementById("ai-output-box");
  if (!abstractBox || !outBox) return;

  const sentencesHtml = (aiData.sentences || [])
    .map((s) => {
      const dim = activeFilter !== "all" && s.label !== activeFilter ? ' style="opacity:0.28;"' : "";
      return `<span class="hl-${escapeHtml(s.label)}"${dim} title="Câu ${s.index + 1}">${escapeHtml(s.text)}</span>`;
    })
    .join(" ");

  abstractBox.innerHTML = `
    <div class="abstract-header">
      <strong>Abstract (${(aiData.sentences || []).length} câu)</strong>
      <span>Chọn nhãn để lọc câu tương ứng</span>
    </div>
    <div class="ai-legend">
      <button type="button" class="legend-item ${activeFilter === "all" ? "active" : ""}" data-filter="all">Tất cả</button>
      <button type="button" class="legend-item hl-background ${activeFilter === "background" ? "active" : ""}" data-filter="background">Bối cảnh</button>
      <button type="button" class="legend-item hl-method ${activeFilter === "method" ? "active" : ""}" data-filter="method">Phương pháp</button>
      <button type="button" class="legend-item hl-result ${activeFilter === "result" ? "active" : ""}" data-filter="result">Kết quả</button>
    </div>
    <p>${sentencesHtml}</p>`;

  abstractBox.querySelectorAll(".legend-item").forEach((btn) => {
    btn.addEventListener("click", () => renderAnalysisResult(aiData, btn.dataset.filter));
  });

  const ideasHtml = (aiData.ideas || [])
    .map((idea) => `<div class="idea-item">${escapeHtml(idea)}</div>`)
    .join("");

  const debugMetaHtml = debugMode
    ? `<div class="ai-debug-meta">Model: <code>${escapeHtml(aiData.model || "Gemini")}</code> · Prompt: <code>${escapeHtml(aiData.prompt_version || "v1")}</code>${aiData.cache_status ? ` · Cache: <code>${escapeHtml(aiData.cache_status)}</code>` : ""}</div>`
    : "";

  outBox.innerHTML = `
    <div class="ai-summary-card">
      <div class="ai-disclaimer">
        Nội dung tóm tắt tiếng Việt và gợi ý hướng nghiên cứu do AI hỗ trợ sinh tự động; vui lòng đối chiếu với bài báo gốc khi trích dẫn.
      </div>
      <h4>Tóm tắt cấu trúc</h4>
      <p><strong>Bối cảnh:</strong> ${escapeHtml(aiData.vi_summary?.background || "")}</p>
      <p><strong>Phương pháp:</strong> ${escapeHtml(aiData.vi_summary?.method || "")}</p>
      <p><strong>Kết quả:</strong> ${escapeHtml(aiData.vi_summary?.result || "")}</p>
      ${ideasHtml ? `<div class="idea-list"><strong>Hướng nghiên cứu gợi ý</strong>${ideasHtml}</div>` : ""}
      ${debugMetaHtml}
    </div>`;
}

async function checkExistingAnalysis(paperId) {
  const btn = document.getElementById("btn-run-ai");

  if (clientAnalysisCache.has(paperId)) {
    renderAnalysisResult(clientAnalysisCache.get(paperId));
    if (btn) {
      btn.textContent = "Đã phân tích";
      btn.disabled = true;
    }
    return;
  }

  try {
    const response = await fetch(`/api/papers/${encodeURIComponent(paperId)}/analysis`, {
      method: "GET",
      headers: { "X-Client-Id": CLIENT_ID },
    });
    if (response.ok) {
      const cachedAiData = await response.json();
      clientAnalysisCache.set(paperId, cachedAiData);
      renderAnalysisResult(cachedAiData);
      if (btn) {
        btn.textContent = "Đã phân tích";
        btn.disabled = true;
      }
    }
  } catch (_) {
    // Chưa có bản phân tích lưu sẵn
  }
}

async function triggerAiAnalysisSafe(paper, buttonEl) {
  if (isAiInFlight) return;
  const outBox = document.getElementById("ai-output-box");
  if (!buttonEl || !outBox) return;

  if (clientAnalysisCache.has(paper.paper_id)) {
    renderAnalysisResult(clientAnalysisCache.get(paper.paper_id));
    buttonEl.textContent = "Đã phân tích";
    buttonEl.disabled = true;
    return;
  }

  isAiInFlight = true;
  const originalText = buttonEl.textContent;
  buttonEl.disabled = true;
  buttonEl.textContent = "Đang phân tích...";
  outBox.innerHTML = `<p class="state-msg">Đang phân tích nội dung Abstract, vui lòng chờ giây lát...</p>`;

  try {
    const aiData = await apiFetch(`/api/papers/${encodeURIComponent(paper.paper_id)}/analysis`, {
      method: "POST",
      body: JSON.stringify({
        title: paper.title,
        abstract: paper.abstract,
      }),
    });
    clientAnalysisCache.set(paper.paper_id, aiData);
    renderAnalysisResult(aiData);
    buttonEl.textContent = "Đã phân tích";
    if (debugMode) await loadFinOpsStats();
  } catch (err) {
    buttonEl.disabled = false;
    buttonEl.textContent = originalText;

    if (err.status === 429) {
      outBox.innerHTML = `
        <div class="quota-box">
          <strong>Đã đạt giới hạn phân tích miễn phí hôm nay.</strong>
          <p>${escapeHtml(err.message)}</p>
          <p>Bạn vẫn có thể tra cứu, đọc các bản phân tích đã lưu, quản lý Bookmark và xuất trích dẫn bình thường — hoặc dùng Gemini API Key cá nhân để tiếp tục không giới hạn.</p>
          <button type="button" id="btn-quota-byok" class="btn-primary">Nhập Gemini API Key cá nhân</button>
        </div>`;
      document.getElementById("btn-quota-byok")?.addEventListener("click", openByokModal);
    } else {
      outBox.innerHTML = `<div class="state-msg state-msg-error">Không thể phân tích bài báo: ${escapeHtml(err.message)}</div>`;
    }
  } finally {
    isAiInFlight = false;
  }
}

// ==================== 5. ĐỒ THỊ TRÍCH DẪN (CYTOSCAPE.JS LAZY LOAD) ====================

async function renderCitationGraph(paperId) {
  const section = document.getElementById("graph-section");
  const container = document.getElementById("cy-graph-container");
  if (!container) return;
  if (section) section.hidden = false;

  container.innerHTML = `<p class="state-msg" style="border:none;">Đang tải đồ thị trích dẫn...</p>`;

  try {
    if (!window.cytoscape) {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://cdnjs.cloudflare.com/ajax/libs/cytoscape/3.30.2/cytoscape.min.js";
        script.onload = resolve;
        script.onerror = () => reject(new Error("Không tải được thư viện vẽ đồ thị."));
        document.head.appendChild(script);
      });
    }

    let graphData = clientGraphCache.get(paperId);
    if (!graphData) {
      const res = await apiFetch(`/api/papers/${encodeURIComponent(paperId)}/graph`);
      graphData = res.graph || { nodes: [], edges: [] };
      clientGraphCache.set(paperId, graphData);
    }

    const { nodes, edges } = graphData;
    if (nodes.length <= 1) {
      container.innerHTML = `<p class="state-msg" style="border:none;">Bài báo này chưa có dữ liệu tài liệu tham khảo trên OpenAlex.</p>`;
      return;
    }

    container.innerHTML = "";
    const cy = window.cytoscape({
      container,
      elements: [...nodes, ...edges],
      style: [
        {
          selector: "node",
          style: {
            label: (ele) => {
              const role = ele.data("role");
              const raw = String(ele.data("label") || "");
              if (role === "root") return "Bài đang xem";
              const year = ele.data("year") || "";
              const words = raw.replace(/\(\d{4}\)/g, "").trim().split(/\s+/).slice(0, 3).join(" ");
              return year ? `${words}\n(${year})` : words;
            },
            "font-size": "9px",
            "text-wrap": "wrap",
            "text-max-width": "84px",
            "text-valign": "bottom",
            "text-margin-y": 4,
            "text-background-color": "#ffffff",
            "text-background-opacity": 0.9,
            "text-background-padding": "2px",
            "text-background-shape": "roundrectangle",
            "background-color": "#64748b",
            "border-width": 1.5,
            "border-color": "#ffffff",
            color: "#1f2937",
            width: 22,
            height: 22,
          },
        },
        {
          selector: 'node[role = "root"]',
          style: {
            "background-color": "#1e3a5f",
            "border-width": 2.5,
            "border-color": "#ffffff",
            width: 34,
            height: 34,
            "font-size": "10px",
            "font-weight": "bold",
            color: "#1e3a5f",
          },
        },
        {
          selector: "node:selected",
          style: {
            "background-color": "#2563eb",
            width: 28,
            height: 28,
          },
        },
        {
          selector: "edge",
          style: {
            width: 1.2,
            "line-color": "#cbd5e1",
            "target-arrow-color": "#cbd5e1",
            "target-arrow-shape": "triangle",
            "arrow-scale": 0.8,
            "curve-style": "bezier",
          },
        },
      ],
      layout: {
        name: "concentric",
        concentric: (node) => (node.data("role") === "root" ? 2 : 1),
        levelWidth: () => 1,
        minNodeSpacing: 64,
        spacingFactor: 1.5,
        avoidOverlap: true,
        padding: 36,
      },
    });

    cy.on("tap mouseover", "node", (evt) => {
      const d = evt.target.data();
      const infoEl = document.getElementById("graph-node-info");
      if (infoEl) {
        infoEl.innerHTML = `<strong>${escapeHtml(d.full_title)}</strong> (${escapeHtml(d.year || "N/A")} · ${Number(d.cited_by || 0)} trích dẫn)`;
      }
    });
  } catch (err) {
    container.innerHTML = `<p class="state-msg state-msg-error" style="border:none;">Lỗi tải đồ thị: ${escapeHtml(err.message)}</p>`;
  }
}

// ==================== 6. BOOKMARKS ====================

async function refreshBookmarks() {
  try {
    const res = await apiFetch("/api/bookmarks");
    savedBookmarks = res.items || [];
    const countEl = document.getElementById("bookmark-count");
    if (countEl) countEl.textContent = String(savedBookmarks.length);
    renderBookmarksTab();
  } catch (err) {
    console.warn("Lỗi tải danh sách Bookmark:", err.message);
  }
}

async function toggleBookmark(paperId, noteText = "") {
  const exists = savedBookmarks.some((b) => b.paper_id === paperId);
  if (exists) {
    await apiFetch(`/api/bookmarks/${encodeURIComponent(paperId)}`, { method: "DELETE" });
  } else {
    await apiFetch(`/api/bookmarks/${encodeURIComponent(paperId)}`, {
      method: "PUT",
      body: JSON.stringify({ note: noteText }),
    });
  }
  await refreshBookmarks();
}

function renderBookmarksTab() {
  const listEl = document.getElementById("bookmarks-list");
  if (!listEl) return;

  if (savedBookmarks.length === 0) {
    listEl.innerHTML = `<p class="state-msg">Chưa có bài báo nào được lưu. Chọn một bài báo ở mục Tìm kiếm rồi bấm Lưu.</p>`;
    return;
  }

  listEl.innerHTML = savedBookmarks
    .map(
      (b) => `
    <article class="paper-card" data-id="${escapeHtml(b.paper_id)}">
      <div class="paper-card-top">
        <span>${escapeHtml(b.year || "N/A")} · <strong>${Number(b.cited_by || 0)}</strong> trích dẫn · ${escapeHtml(b.venue || "OpenAlex")}</span>
        <button type="button" class="btn-outline btn-remove-bm" data-id="${escapeHtml(b.paper_id)}" style="padding:0.18rem 0.5rem; font-size:0.76rem;">Xóa</button>
      </div>
      <h3>${escapeHtml(b.title)}</h3>
      ${b.note ? `<p class="paper-card-note">Ghi chú: ${escapeHtml(b.note)}</p>` : ""}
    </article>`
    )
    .join("");

  listEl.querySelectorAll(".paper-card").forEach((card) => {
    card.addEventListener("click", () => showPaperDetail(card.dataset.id));
  });

  listEl.querySelectorAll(".btn-remove-bm").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      await apiFetch(`/api/bookmarks/${encodeURIComponent(btn.dataset.id)}`, { method: "DELETE" });
      await refreshBookmarks();
    });
  });
}

// ==================== 7. CHI TIẾT BÀI BÁO ====================

async function showPaperDetail(paperId) {
  const paper =
    currentPapers.find((p) => p.paper_id === paperId) ||
    savedBookmarks.find((b) => b.paper_id === paperId);
  if (!paper) return;

  selectedPaperId = paperId;
  document.querySelectorAll(".paper-card").forEach((el) => {
    el.classList.toggle("selected", el.dataset.id === paperId);
  });

  const hasAbs = Boolean(paper.abstract && paper.abstract.trim().length > 20);
  const safeHref = safeExternalUrl(paper.doi || paper.url);
  const existingBm = savedBookmarks.find((b) => b.paper_id === paper.paper_id);
  const isBookmarked = Boolean(existingBm);
  const detailEl = document.getElementById("detail-panel");

  detailEl.innerHTML = `
    <h2 class="detail-title">${escapeHtml(paper.title)}</h2>
    <p class="detail-meta">
      ${escapeHtml((paper.authors || []).join(", ")) || "Chưa rõ tác giả"}<br/>
      ${escapeHtml(paper.venue || "OpenAlex")} · ${escapeHtml(paper.year || "N/A")} · ${Number(paper.cited_by || 0).toLocaleString("vi-VN")} trích dẫn
      · <a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">Xem bài báo gốc</a>
    </p>

    <div class="action-row">
      <button type="button" id="btn-run-ai" class="btn-primary" ${hasAbs ? "" : "disabled"}>
        ${hasAbs ? "Phân tích Abstract" : "Không có Abstract"}
      </button>
      <button type="button" id="btn-toggle-bm" class="btn-outline">
        ${isBookmarked ? "Bỏ lưu" : "Lưu"}
      </button>
      <button type="button" id="btn-copy-ieee" class="btn-outline">Trích dẫn IEEE</button>
      <button type="button" id="btn-dl-bib" class="btn-outline">Tải .bib</button>
      <button type="button" id="btn-show-graph" class="btn-outline">Đồ thị trích dẫn</button>
    </div>
    <div id="copy-feedback" class="copy-feedback"></div>

    <div class="note-box">
      <input type="text" id="bookmark-note-input" placeholder="Ghi chú cá nhân cho bài báo này..." value="${escapeHtml(existingBm?.note || "")}" />
      ${isBookmarked ? `<button type="button" id="btn-save-note" class="btn-outline">Lưu ghi chú</button>` : ""}
    </div>

    <div id="abstract-box" class="abstract-box">
      <div class="abstract-header"><strong>Abstract</strong></div>
      <p>${hasAbs ? escapeHtml(paper.abstract) : "Bài báo này chưa công bố nội dung Abstract trên OpenAlex."}</p>
    </div>

    <div id="ai-output-box"></div>

    <div id="graph-section" class="graph-section" hidden>
      <strong>Đồ thị trích dẫn</strong>
      <div id="cy-graph-container"></div>
      <div id="graph-node-info">Chọn một nút bất kỳ để xem thông tin bài báo.</div>
    </div>`;

  const feedbackEl = document.getElementById("copy-feedback");

  if (hasAbs) {
    const runBtn = document.getElementById("btn-run-ai");
    runBtn?.addEventListener("click", () => triggerAiAnalysisSafe(paper, runBtn));
    checkExistingAnalysis(paper.paper_id);
  }

  document.getElementById("btn-toggle-bm")?.addEventListener("click", async () => {
    const noteText = document.getElementById("bookmark-note-input")?.value.trim() || "";
    try {
      await toggleBookmark(paper.paper_id, noteText);
      showPaperDetail(paper.paper_id);
    } catch (err) {
      alert(`Lỗi cập nhật Bookmark: ${err.message}`);
    }
  });

  document.getElementById("btn-save-note")?.addEventListener("click", async () => {
    const noteText = document.getElementById("bookmark-note-input")?.value.trim() || "";
    try {
      await apiFetch(`/api/bookmarks/${encodeURIComponent(paper.paper_id)}`, {
        method: "PUT",
        body: JSON.stringify({ note: noteText }),
      });
      await refreshBookmarks();
      if (feedbackEl) feedbackEl.textContent = "Đã lưu ghi chú.";
    } catch (err) {
      alert(`Lỗi lưu ghi chú: ${err.message}`);
    }
  });

  document.getElementById("btn-copy-ieee")?.addEventListener("click", () => {
    copyText(formatIEEE(paper, 1), feedbackEl, "Đã sao chép trích dẫn IEEE.");
  });

  document.getElementById("btn-dl-bib")?.addEventListener("click", () => {
    downloadTextFile(`${paper.paper_id || "paper"}.bib`, formatBibTeX(paper));
  });

  document.getElementById("btn-show-graph")?.addEventListener("click", () => {
    renderCitationGraph(paper.paper_id);
  });
}

// ==================== 8. SỔ CÁI TÀI NGUYÊN (CHỈ MỞ TRONG CHẾ ĐỘ KỸ THUẬT) ====================

async function renderFinOpsDashboardModal() {
  const detailEl = document.getElementById("detail-panel");
  detailEl.innerHTML = `<p class="state-msg">Đang tải thông số hệ thống...</p>`;

  try {
    const s = await apiFetch("/api/stats");
    const hitPct = ((s.cache_hit_ratio || 0) * 100).toFixed(1);
    const aiBudgetPct = (((s.ai_calls_today || 0) / (s.daily_ai_budget || 50)) * 100).toFixed(1);

    detailEl.innerHTML = `
      <h2 class="detail-title">Sổ cái tài nguyên (Chế độ kỹ thuật)</h2>
      <p class="detail-meta">Ngày ghi nhận (UTC): <strong>${escapeHtml(s.day)}</strong></p>

      <div class="ledger-grid">
        <div class="ledger-stat">
          <small>Tỷ lệ Cache HIT</small>
          <strong>${hitPct}%</strong>
          <small>${s.cache_hits} HIT / ${s.cache_misses} MISS</small>
        </div>
        <div class="ledger-stat">
          <small>Ngân sách AI trong ngày</small>
          <strong>${s.ai_calls_today} / ${s.daily_ai_budget} (${aiBudgetPct}%)</strong>
          <small>Giới hạn mỗi IP: ${s.per_ip_daily_limit || 5} lượt/ngày</small>
        </div>
      </div>

      <table class="ledger-table">
        <thead>
          <tr>
            <th>Chỉ số</th>
            <th>Giá trị hôm nay</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Số dòng đọc cơ sở dữ liệu</td>
            <td><strong>${(s.d1_rows_read || 0).toLocaleString("vi-VN")}</strong> dòng</td>
          </tr>
          <tr>
            <td>Số dòng ghi cơ sở dữ liệu</td>
            <td><strong>${(s.d1_rows_written || 0).toLocaleString("vi-VN")}</strong> dòng</td>
          </tr>
          <tr>
            <td>Lượt gọi OpenAlex API</td>
            <td><strong>${s.oa_calls_today || 0}</strong> lượt</td>
          </tr>
          <tr>
            <td>Tổng dữ liệu lưu trữ cục bộ</td>
            <td><strong>${s.stored_papers_count || 0}</strong> bài báo / <strong>${s.stored_analyses_count || 0}</strong> bản phân tích AI</td>
          </tr>
        </tbody>
      </table>`;
  } catch (err) {
    detailEl.innerHTML = `<p class="state-msg state-msg-error">Không tải được thông số: ${escapeHtml(err.message)}</p>`;
  }
}

// ==================== 9. BYOK MODAL ====================

function openByokModal() {
  const modal = document.getElementById("byok-modal");
  const input = document.getElementById("byok-key-input");
  const feedback = document.getElementById("byok-feedback");
  if (!modal || !input) return;
  input.value = getUserGeminiKey();
  if (feedback) feedback.textContent = "";
  modal.hidden = false;
  input.focus();
}

function closeByokModal() {
  const modal = document.getElementById("byok-modal");
  if (modal) modal.hidden = true;
}

// ==================== 10. KHỞI TẠO SỰ KIỆN ====================

document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const target = btn.dataset.tab;
    const searchTab = document.getElementById("search-tab");
    const bookmarksTab = document.getElementById("bookmarks-tab");
    if (searchTab) searchTab.hidden = target !== "search-tab";
    if (bookmarksTab) bookmarksTab.hidden = target !== "bookmarks-tab";
    if (target === "bookmarks-tab") refreshBookmarks();
  });
});

document.getElementById("btn-export-all-ieee")?.addEventListener("click", () => {
  if (savedBookmarks.length === 0) return alert("Chưa có bài báo nào đã lưu để xuất.");
  const allIeee = savedBookmarks.map((b, i) => formatIEEE(b, i + 1)).join("\n\n");
  copyText(allIeee, null, "");
  alert(`Đã sao chép ${savedBookmarks.length} trích dẫn IEEE.`);
});

document.getElementById("btn-export-all-bib")?.addEventListener("click", () => {
  if (savedBookmarks.length === 0) return alert("Chưa có bài báo nào đã lưu để xuất.");
  const allBib = savedBookmarks.map((b) => formatBibTeX(b)).join("\n\n");
  downloadTextFile("cloudscholar_bookmarks.bib", allBib);
});

document.getElementById("search-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  executeSearch(1);
});

document.getElementById("btn-toggle-debug")?.addEventListener("click", () => {
  debugMode = !debugMode;
  sessionStorage.setItem(DEBUG_STORAGE_KEY, debugMode ? "1" : "0");
  applyDebugMode();
});

document.getElementById("btn-open-ledger")?.addEventListener("click", renderFinOpsDashboardModal);

document.getElementById("btn-open-byok")?.addEventListener("click", openByokModal);
document.getElementById("btn-close-byok")?.addEventListener("click", closeByokModal);
document.getElementById("byok-modal")?.addEventListener("click", (e) => {
  if (e.target.id === "byok-modal") closeByokModal();
});

document.getElementById("btn-save-byok")?.addEventListener("click", () => {
  const input = document.getElementById("byok-key-input");
  const feedback = document.getElementById("byok-feedback");
  const val = (input?.value || "").trim();
  if (!val) {
    if (feedback) feedback.textContent = "Vui lòng nhập khóa API hợp lệ hoặc bấm Xóa khóa.";
    return;
  }
  localStorage.setItem(BYOK_STORAGE_KEY, val);
  updateByokIndicator();
  if (feedback) feedback.textContent = "Đã lưu khóa API trên trình duyệt này.";
  setTimeout(closeByokModal, 800);
});

document.getElementById("btn-clear-byok")?.addEventListener("click", () => {
  localStorage.removeItem(BYOK_STORAGE_KEY);
  const input = document.getElementById("byok-key-input");
  const feedback = document.getElementById("byok-feedback");
  if (input) input.value = "";
  updateByokIndicator();
  if (feedback) feedback.textContent = "Đã xóa khóa API khỏi trình duyệt.";
});

updateByokIndicator();
applyDebugMode();
refreshBookmarks();
executeSearch(1);

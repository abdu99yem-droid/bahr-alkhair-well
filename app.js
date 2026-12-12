const STORAGE_KEY = "well_accounting_system_v1";
const ROLE_STORAGE_KEY = "well_user_role_v1";
const PARTNER_SESSION_KEY = "well_partner_session_v1";
const AUTH_LOCKOUT_KEY = "well_auth_lockout_v1";
const OPERATOR_PIN = "9988";
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 5 * 60 * 1000;

const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCeJm_8DOxAYgoT2xWoYFEF_AKfj3nwbac",
  authDomain: "bahr-alkhair-well-c4e27.firebaseapp.com",
  databaseURL: "https://bahr-alkhair-well-default-rtdb.firebaseio.com",
  projectId: "bahr-alkhair-well"
};

function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseLocalDateUTC(dateStr) {
  const raw = String(dateStr || "").trim();
  if (!raw) return Date.UTC(1970, 0, 1);

  const parts = raw.split("-");
  const yNum = parts[0] !== undefined && parts[0].trim() !== "" ? Number(parts[0]) : 1970;
  const mNum = parts[1] !== undefined && parts[1].trim() !== "" ? Number(parts[1]) : 1;
  const dNum = parts[2] !== undefined && parts[2].trim() !== "" ? Number(parts[2]) : 1;

  const y = Number.isInteger(yNum) ? yNum : 1970;
  const m = Number.isInteger(mNum) && mNum >= 1 && mNum <= 12 ? mNum : 1;
  const d = Number.isInteger(dNum) && dNum >= 1 && dNum <= 31 ? dNum : 1;

  return Date.UTC(y, m - 1, d);
}

function diffDaysBetweenISO(startStr, targetStr) {
  const msPerDay = 24 * 60 * 60 * 1000;
  return Math.floor((parseLocalDateUTC(targetStr) - parseLocalDateUTC(startStr)) / msPerDay);
}

function roundMoney2(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseHoursInputToDecimal(rawInput) {
  const raw = String(rawInput ?? "").trim();
  if (!raw) return 0;

  if (raw.includes(":")) {
    const [hPart, mPart] = raw.split(":");
    const hh = Number(hPart);
    const mm = Number(mPart);
    const h = Number.isFinite(hh) ? Math.max(0, Math.floor(hh)) : 0;
    const m = Number.isFinite(mm) ? Math.max(0, mm) : 0;
    return roundMoney2(h + m / 60);
  }

  const normalized = raw.replace(/[،٫]/g, ".");
  const num = parseFloat(normalized);
  return !Number.isFinite(num) || num <= 0 ? 0 : roundMoney2(num);
}

function fallbackHashHex(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (
    (h1 >>> 0).toString(16).padStart(8, "0") +
    (h2 >>> 0).toString(16).padStart(8, "0")
  );
}

async function sha256Hex(plainText) {
  const clean = String(plainText || "").trim();
  if (!clean) return "";
  if (window.crypto && window.crypto.subtle) {
    try {
      const encoder = new TextEncoder();
      const data = encoder.encode(clean);
      const hashBuffer = await window.crypto.subtle.digest("SHA-256", data);
      return Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    } catch {
      return fallbackHashHex(clean);
    }
  }
  return fallbackHashHex(clean);
}

const DEFAULT_DATA = {
  settings: {
    wellName: "بئر الخير للمياه",
    currency: "ر.ي",
    profitBasis: "cash",
    reservePct: 10,
    defaultTankerRate: 5000,
    defaultHourRate: 3000,
    dawerStartDate: todayISO(),
    dayShiftStart: "06:00",
    dayShiftEnd: "18:00"
  },
  dawerCycleDays: [],
  oilChangeLogs: [],
  customers: [
    { id: "c-cash", name: "عميل نقدي مباشر", phone: "" }
  ],
  sales: [],
  expenses: [],
  payments: [],
  partners: [],
  payouts: []
};

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function normalizeState(rawData) {
  const base = deepClone(DEFAULT_DATA);
  if (!rawData || typeof rawData !== "object") return base;

  return {
    ...base,
    ...rawData,
    dawerCycleDays: Array.isArray(rawData.dawerCycleDays) ? rawData.dawerCycleDays : [],
    oilChangeLogs: Array.isArray(rawData.oilChangeLogs) ? rawData.oilChangeLogs : [],
    customers:
      Array.isArray(rawData.customers) && rawData.customers.length
        ? rawData.customers
        : base.customers,
    sales: Array.isArray(rawData.sales) ? rawData.sales : [],
    expenses: Array.isArray(rawData.expenses) ? rawData.expenses : [],
    payments: Array.isArray(rawData.payments) ? rawData.payments : [],
    partners: Array.isArray(rawData.partners) ? rawData.partners : [],
    payouts: Array.isArray(rawData.payouts) ? rawData.payouts : [],
    settings: {
      ...base.settings,
      dawerStartDate: todayISO(),
      ...(rawData.settings && typeof rawData.settings === "object" ? rawData.settings : {})
    }
  };
}

let state = loadState();
let activePeriod = "all";
let userRole = localStorage.getItem(ROLE_STORAGE_KEY) || "partner";
let activePartnerId = sessionStorage.getItem(PARTNER_SESSION_KEY) || "";
let dbRef = null;
let isDbListenerAttached = false;
let authService = null;
let recaptchaVerifierInstance = null;
let isApplyingRemoteUpdate = false;
let dawerQuickActionMode = "";
let lastDawerStatsMap = {};
const selectedSubOperations = {};
const activeExclusiveDetails = {};
const sectionPairModes = {};
const singleFocusState = {};

const DAWER_SUBTAB_OPERATIONS = [
  { key: "sales", label: "تسجيل مبيعات الدور", subTab: "sales" },
  { key: "cycle", label: "إعداد الدورة والورديات", subTab: "cycle" },
  { key: "oil", label: "توزيع تكلفة الزيت بالساعة", subTab: "oil" },
  { key: "summary", label: "ملخص وحساب الأدوار", subTab: "summary" }
];

const SECTION_PAIR_CONFIGS = [
  {
    key: "dawer-sales",
    panelId: "sub-dawer-sales",
    formSelector: "#dawerSaleForm, #dawerSaleDate",
    logSelector: "#dawerSalesTableBody, #dawerSalesSearch",
    formLabel: "نموذج تسجيل مبيعات الدور",
    logLabel: "سجل مبيعات الأدوار",
    defaultMode: "form",
    onOpenLog: () => {
      if (typeof renderDawerSalesTable === "function") renderDawerSalesTable();
    }
  },
  {
    key: "dawer-oil",
    panelId: "sub-dawer-oil",
    formSelector: "#oilChangeAmount, #applyOilByHoursBtn",
    logSelector: "#oilChangeLogsBody",
    formLabel: "توزيع تكلفة الزيت بالساعة",
    logLabel: "سجل عمليات تغيير الزيت",
    defaultMode: "form",
    onOpenLog: () => {
      if (typeof renderOilChangeLogs === "function") renderOilChangeLogs();
    }
  },
  {
    key: "sales-main",
    panelId: "sub-sales-form",
    fallbackTabId: "tab-sales",
    formSelector: "#saleForm, #saleTotal",
    logSelector: "#salesTableBody, #salesSearch",
    formLabel: "نموذج تسجيل المبيعات",
    logLabel: "سجل المبيعات",
    defaultMode: "form",
    onOpenLog: () => {
      if (typeof renderSalesTable === "function") renderSalesTable();
    }
  },
  {
    key: "expenses-main",
    panelId: "sub-expenses-form",
    fallbackTabId: "tab-expenses",
    formSelector: "#expenseForm, #expenseAmount",
    logSelector: "#expensesTableBody",
    formLabel: "نموذج تسجيل المصروفات",
    logLabel: "سجل المصروفات",
    defaultMode: "form",
    onOpenLog: () => {
      if (typeof renderExpensesTable === "function") renderExpensesTable();
    }
  },
  {
    key: "customers-payments",
    panelId: "sub-customers-payment",
    formSelector: "#paymentForm, #paymentAmount",
    logSelector: "#paymentsTableBody",
    formLabel: "نموذج تسجيل سندات القبض",
    logLabel: "سجل سندات القبض",
    defaultMode: "form",
    onOpenLog: () => {
      if (typeof renderPaymentsTable === "function") renderPaymentsTable();
    }
  },
  {
    key: "partners-payouts",
    panelId: "sub-partners-payout",
    formSelector: "#payoutForm, #payoutAmount",
    logSelector: "#payoutsTableBody",
    formLabel: "نموذج صرف الأرباح والمسحوبات",
    logLabel: "سجل الصرف والمسحوبات",
    defaultMode: "form",
    onOpenLog: () => {
      if (typeof renderPartnersAndPayouts === "function") renderPartnersAndPayouts();
    }
  }
];

const SINGLE_FOCUS_CONFIGS = [
  {
    key: "dawer-partners-summary",
    scopeId: "sub-dawer-summary",
    containerId: "dawerPartnersSummary",
    itemSelector: ".mini-stat",
    getItemLabel: (el, idx) =>
      el.querySelector("strong")?.textContent?.trim() || `شريك ${idx + 1}`,
    defaultIndex: "all"
  },
  {
    key: "customers-balances",
    scopeId: "sub-customers-list",
    fallbackTabId: "tab-customers",
    containerId: "customersTableBody",
    itemSelector: "tr",
    getItemLabel: (el, idx) =>
      el.querySelector("td strong")?.textContent?.trim() || `عميل ${idx + 1}`,
    defaultIndex: "all"
  },
  {
    key: "customers-payments-list",
    scopeId: "sub-customers-payment",
    fallbackTabId: "tab-customers",
    containerId: "paymentsTableBody",
    itemSelector: "tr",
    getItemLabel: (el, idx) => {
      const cells = el.querySelectorAll("td");
      const custName = cells[1]?.textContent?.trim();
      const dateStr = cells[0]?.textContent?.trim();
      return custName ? `${custName}${dateStr ? " (" + dateStr + ")" : ""}` : `سند قبض ${idx + 1}`;
    },
    defaultIndex: "all"
  },
  {
    key: "partners-payouts-list",
    scopeId: "sub-partners-payout",
    fallbackTabId: "tab-partners",
    containerId: "payoutsTableBody",
    itemSelector: "tr",
    getItemLabel: (el, idx) => {
      const cells = el.querySelectorAll("td");
      const partnerName = cells[1]?.textContent?.trim();
      const dateStr = cells[0]?.textContent?.trim();
      return partnerName ? `${partnerName}${dateStr ? " (" + dateStr + ")" : ""}` : `صرف ${idx + 1}`;
    },
    defaultIndex: "all"
  }
];

function isolateDashboardOnly() {
  const dash = document.getElementById("tab-dashboard");
  if (!dash) return;

  dash
    .querySelectorAll(
      "#dawerSystemContainer, #dawerUnifiedAuthBanner, .dawer-detail-bar, .section-mode-toggle-bar, .sub-nav, .sub-panel"
    )
    .forEach((el) => {
      el.classList.add("hidden");
      el.style.setProperty("display", "none", "important");
    });

  dash
    .querySelectorAll(".period-bar, .kpis-grid, .kpi-grid, .dashboard-kpis, .stats-grid, .table-wrap")
    .forEach((el) => {
      el.classList.remove("hidden");
      el.style.removeProperty("display");
    });
}

function ensureDawerContentVisible() {
  const dawerTab = document.getElementById("tab-dawer");
  if (!dawerTab || !dawerTab.classList.contains("active")) return;

  dawerTab.classList.remove("hidden");
  dawerTab.style.setProperty("display", "block", "important");

  const dawerBox = document.getElementById("dawerSystemContainer");
  if (dawerBox) {
    dawerBox.classList.remove("hidden");
    dawerBox.style.setProperty("display", "block", "important");
  }

  const subNav =
    dawerTab.querySelector('.sub-nav[data-group="dawer"]') ||
    document.querySelector('.sub-nav[data-group="dawer"]');
  if (subNav) {
    subNav.classList.remove("hidden");
    subNav.style.setProperty("display", "grid", "important");
    subNav.style.setProperty("grid-template-columns", "repeat(2, minmax(0, 1fr))", "important");
    subNav.style.setProperty("gap", "8px", "important");
  }

  const panels = getAllSubPanelsInGroup("dawer");
  if (panels.length) {
    const visiblePanel = panels.find(
      (p) => !p.classList.contains("hidden") && p.style.display !== "none"
    );
    const activeBtn = subNav?.querySelector(".sub-tab-btn.active:not(.hidden)");
    const firstAllowedBtn = Array.from(subNav?.querySelectorAll(".sub-tab-btn") || []).find(
      (b) => !b.classList.contains("hidden") && !b.disabled
    );

    const targetSub =
      activeBtn?.dataset.sub ||
      (visiblePanel
        ? visiblePanel.dataset.subPanel || visiblePanel.id.replace(/^sub-dawer-/, "")
        : "") ||
      firstAllowedBtn?.dataset.sub ||
      "summary";

    panels.forEach((p) => {
      const isMatch = p.id === `sub-dawer-${targetSub}` || p.dataset.subPanel === targetSub;
      setSubPanelVisibility(p, isMatch);
    });

    if (subNav) {
      subNav.querySelectorAll(".sub-tab-btn").forEach((b) => {
        const match = b.dataset.sub === targetSub;
        b.classList.toggle("active", match);
        b.setAttribute("aria-pressed", String(match));
      });
    }

    applySubTabOperations("dawer", targetSub);
  }
}

function renderSelectedDawerPartnerDetail(partnerName, statsMap = null) {
  const box = document.getElementById("dawerSelectedPartnerDetail");
  if (!box) return;

  const mapSource = statsMap && typeof statsMap === "object" ? statsMap : lastDawerStatsMap;

  if (!partnerName || partnerName === "__ALL__") {
    box.innerHTML = "";
    box.classList.add("hidden");
    return;
  }

  const info = mapSource[partnerName] || {};
  const sales = Number(info.sales || 0).toLocaleString("en-US");
  const cash = Number(info.cash || 0).toLocaleString("en-US");
  const expenses = Number(info.expenses || 0).toLocaleString("en-US");
  const net = Number(info.net ?? (info.cash || 0) - (info.expenses || 0)).toLocaleString("en-US");

  box.classList.remove("hidden");
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
      <strong>تفاصيل الشريك: ${escapeHtml(partnerName)}</strong>
      <button type="button" class="btn btn-light btn-sm" onclick="renderSelectedDawerPartnerDetail('__ALL__')">إغلاق</button>
    </div>
    <div class="dawer-hours-summary-box" style="margin:0;">
      <div class="dawer-hours-card">
        <span class="dawer-hours-label">المبيعات</span>
        <strong class="dawer-hours-value">${sales}</strong>
      </div>
      <div class="dawer-hours-card">
        <span class="dawer-hours-label">المحصّل</span>
        <strong class="dawer-hours-value text-success">${cash}</strong>
      </div>
      <div class="dawer-hours-card">
        <span class="dawer-hours-label">المصروفات</span>
        <strong class="dawer-hours-value text-danger">${expenses}</strong>
      </div>
      <div class="dawer-hours-card">
        <span class="dawer-hours-label">الصافي</span>
        <strong class="dawer-hours-value text-info">${net}</strong>
      </div>
    </div>
  `;
}

function findNearestCard(el, stopEl) {
  if (!el) return null;
  const card = el.closest(".card, .panel, .box, section");
  if (card && card !== stopEl) return card;
  let curr = el.parentElement;
  while (curr && curr !== stopEl && curr !== document.body) {
    if (curr.tagName === "DIV" && curr.querySelector("table, form, input, select")) {
      return curr;
    }
    curr = curr.parentElement;
  }
  return null;
}

function getPairElements(cfg) {
  const scope =
    document.getElementById(cfg.panelId) ||
    (cfg.fallbackTabId ? document.getElementById(cfg.fallbackTabId) : null);
  if (!scope) return null;

  const formAnchor = scope.querySelector(cfg.formSelector);
  const logAnchor = scope.querySelector(cfg.logSelector);
  if (!logAnchor) return null;

  const formCard = findNearestCard(formAnchor, scope);
  const logCard = findNearestCard(logAnchor, scope);
  if (!logCard || formCard === logCard) return null;

  return { scope, formCard, logCard };
}

function setSectionPairMode(key, mode) {
  const cfg = SECTION_PAIR_CONFIGS.find((c) => c.key === key);
  if (!cfg) return;

  const nextMode = mode === "log" ? "log" : "form";
  sectionPairModes[key] = nextMode;

  const els = getPairElements(cfg);
  if (!els) return;

  if (els.formCard) {
    els.formCard.classList.toggle("hidden", nextMode !== "form");
    els.formCard.style.setProperty("display", nextMode === "form" ? "block" : "none", "important");
  }
  if (els.logCard) {
    els.logCard.classList.toggle("hidden", nextMode !== "log");
    els.logCard.style.setProperty("display", nextMode === "log" ? "block" : "none", "important");
  }

  const bar = document.getElementById(`pair-bar-${key}`);
  if (bar) {
    bar.querySelectorAll("[data-pair-mode]").forEach((btn) => {
      const isActive = btn.dataset.pairMode === nextMode;
      btn.classList.toggle("btn-primary", isActive);
      btn.classList.toggle("btn-light", !isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    });
  }

  if (nextMode === "log" && typeof cfg.onOpenLog === "function") {
    cfg.onOpenLog();
  }
}

function applyAllSectionPairs(resetToDefault = false) {
  SECTION_PAIR_CONFIGS.forEach((cfg) => {
    const els = getPairElements(cfg);
    if (!els) return;

    const barId = `pair-bar-${cfg.key}`;
    let bar = document.getElementById(barId);
    if (!bar) {
      bar = document.createElement("div");
      bar.id = barId;
      bar.className = "section-mode-toggle-bar no-print";
      const anchorTarget = els.formCard || els.logCard;
      anchorTarget.insertAdjacentElement("beforebegin", bar);
    }

    const currentMode =
      resetToDefault || !sectionPairModes[cfg.key]
        ? cfg.defaultMode || "form"
        : sectionPairModes[cfg.key];

    bar.innerHTML = `
      <button
        type="button"
        class="btn ${currentMode === "form" ? "btn-primary" : "btn-light"} btn-sm section-mode-toggle-btn"
        data-allow-partner="true"
        data-pair-mode="form"
        onclick="setSectionPairMode('${cfg.key}', 'form')"
      >${escapeHtml(cfg.formLabel)}</button>
      <button
        type="button"
        class="btn ${currentMode === "log" ? "btn-primary" : "btn-light"} btn-sm section-mode-toggle-btn"
        data-allow-partner="true"
        data-pair-mode="log"
        onclick="setSectionPairMode('${cfg.key}', 'log')"
      >${escapeHtml(cfg.logLabel)}</button>
    `;

    setSectionPairMode(cfg.key, currentMode);
  });
}

function getSingleFocusElements(cfg) {
  const scope =
    document.getElementById(cfg.scopeId) ||
    (cfg.fallbackTabId ? document.getElementById(cfg.fallbackTabId) : null);
  if (!scope) return null;

  const container = document.getElementById(cfg.containerId);
  if (!container) return null;

  const items = Array.from(container.querySelectorAll(cfg.itemSelector)).filter(
    (el) => !el.closest(".no-print")
  );
  if (!items.length) return null;

  return { scope, container, items };
}

function setSingleFocusItem(key, modeOrIndex) {
  const cfg = SINGLE_FOCUS_CONFIGS.find((c) => c.key === key);
  if (!cfg) return;

  const els = getSingleFocusElements(cfg);
  if (!els) return;

  const { items } = els;
  let targetMode = modeOrIndex;

  if (targetMode !== "all") {
    const numIdx = Number(targetMode);
    targetMode =
      !Number.isNaN(numIdx) && numIdx >= 0 && numIdx < items.length ? numIdx : "all";
  }

  singleFocusState[key] = targetMode;

  items.forEach((item, idx) => {
    const isVisible = targetMode === "all" || idx === targetMode;
    item.classList.toggle("hidden", !isVisible);
    if (item.tagName === "TR") {
      item.style.setProperty("display", isVisible ? "table-row" : "none", "important");
    } else {
      item.style.setProperty("display", isVisible ? "flex" : "none", "important");
    }
  });

  const bar = document.getElementById(`single-focus-bar-${key}`);
  if (bar) {
    bar.querySelectorAll("[data-focus-target]").forEach((btn) => {
      const isActive = String(btn.dataset.focusTarget) === String(targetMode);
      btn.classList.toggle("btn-primary", isActive);
      btn.classList.toggle("btn-light", !isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    });
  }
}

function applyAllSingleFocusSections() {
  SINGLE_FOCUS_CONFIGS.forEach((cfg) => {
    const els = getSingleFocusElements(cfg);
    if (!els) return;

    const { container, items } = els;
    const barId = `single-focus-bar-${cfg.key}`;
    let bar = document.getElementById(barId);

    if (!bar) {
      bar = document.createElement("div");
      bar.id = barId;
      bar.className = "section-mode-toggle-bar no-print";
      container.insertAdjacentElement("beforebegin", bar);
    }

    const currentTarget =
      singleFocusState[cfg.key] !== undefined
        ? singleFocusState[cfg.key]
        : cfg.defaultIndex ?? "all";

    const itemButtonsHtml = items
      .map((item, idx) => {
        const label = escapeHtml(cfg.getItemLabel(item, idx));
        const isActive = String(currentTarget) === String(idx);
        return `
          <button
            type="button"
            class="btn ${isActive ? "btn-primary" : "btn-light"} btn-sm section-mode-toggle-btn"
            data-allow-partner="true"
            data-focus-target="${idx}"
            onclick="setSingleFocusItem('${cfg.key}', ${idx})"
          >${label}</button>
        `;
      })
      .join("");

    const allActive = String(currentTarget) === "all";
    bar.innerHTML = `
      ${itemButtonsHtml}
      <button
        type="button"
        class="btn ${allActive ? "btn-primary" : "btn-light"} btn-sm section-mode-toggle-btn"
        data-allow-partner="true"
        data-focus-target="all"
        onclick="setSingleFocusItem('${cfg.key}', 'all')"
      >عرض الكل</button>
    `;

    setSingleFocusItem(cfg.key, currentTarget);
  });
}

function forceDawerSubNavRowLayout() {
  const nav = document.querySelector('#tab-dawer .sub-nav, [data-group="dawer"]');
  if (nav) {
    nav.style.setProperty("display", "grid", "important");
    nav.style.setProperty("grid-template-columns", "repeat(2, minmax(0, 1fr))", "important");
    nav.style.setProperty("gap", "8px", "important");
    nav.style.setProperty("flex-direction", "unset", "important");
    nav.style.setProperty("flex-wrap", "unset", "important");
    nav.style.setProperty("overflow-x", "visible", "important");

    nav.querySelectorAll(".sub-tab-btn").forEach((btn) => {
      btn.style.setProperty("width", "100%", "important");
      btn.style.setProperty("min-width", "0", "important");
      btn.style.setProperty("flex", "none", "important");
      btn.style.setProperty("white-space", "normal", "important");
      btn.style.setProperty("text-align", "center", "important");
    });
  }

  ensureDawerContentVisible();
}

function getDetailScopeRoot(scopeKey = "dawer-summary") {
  if (scopeKey === "dawer-summary") {
    return document.getElementById("sub-dawer-summary") || document.getElementById("tab-dawer");
  }
  return (
    document.getElementById(scopeKey) ||
    document.querySelector(`[data-detail-scope="${scopeKey}"]`) ||
    document
  );
}

function showOnlyDetail(scopeKey, detailKey) {
  const root = getDetailScopeRoot(scopeKey);
  if (!root || !detailKey) return;

  activeExclusiveDetails[scopeKey] = detailKey;

  root.querySelectorAll("[data-detail-trigger]").forEach((btn) => {
    const bScope = btn.dataset.detailScope || scopeKey;
    if (bScope !== scopeKey) return;
    const isMatch = btn.dataset.detailTrigger === detailKey;
    btn.classList.toggle("active", isMatch);
    btn.setAttribute("aria-pressed", String(isMatch));
  });

  root.querySelectorAll("[data-detail-panel]").forEach((panel) => {
    const pScope = panel.dataset.detailScope || scopeKey;
    if (pScope !== scopeKey) return;
    const isMatch = panel.dataset.detailPanel === detailKey;
    panel.classList.toggle("hidden", !isMatch);
    panel.classList.toggle("active", isMatch);
    panel.style.setProperty("display", isMatch ? "block" : "none", "important");
  });

  if (detailKey === "partner-statement") {
    renderDawerPartnerStatement();
  } else if (
    detailKey === "partners-summary" ||
    detailKey === "days-table" ||
    detailKey === "cycle-info"
  ) {
    renderDawerDaysAndSummary();
  }
}

function setupDawerSummaryExclusiveDetails() {
  const summaryPanel = document.getElementById("sub-dawer-summary");
  if (!summaryPanel) return;

  const cycleInfoEl = document.getElementById("dawerRuleInfo");
  const partnersSummaryEl = document.getElementById("dawerPartnersSummary");
  const daysTableEl = document.getElementById("dawerDaysTableBody")?.closest(".table-wrap");
  const partnerStmtEl = document.getElementById("dawerPartnerStatementCard");

  const detailItems = [
    { key: "partners-summary", label: "ملخص الشركاء", el: partnersSummaryEl },
    { key: "days-table", label: "تفصيل الأيام", el: daysTableEl },
    { key: "cycle-info", label: "معلومات الدورة", el: cycleInfoEl },
    { key: "partner-statement", label: "كشف حساب شريك", el: partnerStmtEl }
  ].filter((item) => item.el && item.el !== summaryPanel);

  if (!detailItems.length) return;

  const summaryCard = document.getElementById("dawerSummaryCard");
  let bar = document.getElementById("dawerSummaryDetailBar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "dawerSummaryDetailBar";
    bar.className = "dawer-detail-bar no-print";
    if (summaryCard) {
      summaryCard.insertBefore(bar, summaryCard.firstChild.nextSibling);
    } else {
      summaryPanel.prepend(bar);
    }
  }

  bar.innerHTML = detailItems
    .map(
      (item) => `
      <button
        type="button"
        class="btn btn-light btn-sm dawer-detail-btn"
        data-allow-partner="true"
        data-detail-trigger="${item.key}"
        data-detail-scope="dawer-summary"
        onclick="showOnlyDetail('dawer-summary', '${item.key}')"
      >${escapeHtml(item.label)}</button>
    `
    )
    .join("");

  detailItems.forEach((item) => {
    item.el.dataset.detailPanel = item.key;
    item.el.dataset.detailScope = "dawer-summary";
  });

  const currentKey =
    activeExclusiveDetails["dawer-summary"] &&
    detailItems.some((d) => d.key === activeExclusiveDetails["dawer-summary"])
      ? activeExclusiveDetails["dawer-summary"]
      : "partners-summary";

  showOnlyDetail("dawer-summary", currentKey);
}

function syncTabVisualStates() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    const active = btn.classList.contains("active");
    btn.setAttribute("aria-pressed", String(active));
  });

  document.querySelectorAll(".sub-nav .sub-tab-btn").forEach((btn) => {
    const active = btn.classList.contains("active");
    btn.setAttribute("aria-pressed", String(active));
  });

  forceDawerSubNavRowLayout();
}

function initFirebaseAuthService() {
  if (typeof firebase === "undefined" || !firebase.apps.length || typeof firebase.auth !== "function") {
    return null;
  }
  if (!authService) {
    authService = firebase.auth();
  }
  return authService;
}

function normalizePhoneDigits(phoneStr) {
  return String(phoneStr || "").replace(/\D/g, "");
}

function formatInternationalPhone(rawPhone) {
  const clean = String(rawPhone || "").trim().replace(/\s+/g, "");
  if (!clean) return "";
  if (clean.startsWith("+")) return clean;
  const digits = normalizePhoneDigits(clean);
  if (digits.startsWith("00")) return "+" + digits.slice(2);
  if (digits.startsWith("967")) return "+" + digits;
  if (digits.startsWith("07") && digits.length === 10) return "+967" + digits.slice(1);
  if (digits.startsWith("7") && digits.length === 9) return "+967" + digits;
  return "+" + digits;
}

function getLockoutState() {
  try {
    const raw = localStorage.getItem(AUTH_LOCKOUT_KEY);
    if (!raw) return { failedCount: 0, lockUntil: 0 };
    const parsed = JSON.parse(raw);
    return {
      failedCount: Number(parsed.failedCount) || 0,
      lockUntil: Number(parsed.lockUntil) || 0
    };
  } catch {
    return { failedCount: 0, lockUntil: 0 };
  }
}

function saveLockoutState(st) {
  localStorage.setItem(AUTH_LOCKOUT_KEY, JSON.stringify(st));
}

function checkIsLockedOut() {
  const st = getLockoutState();
  const now = Date.now();
  if (st.lockUntil > now) {
    const remainingSec = Math.ceil((st.lockUntil - now) / 1000);
    showMessage(`تم إيقاف محاولات الدخول مؤقتاً بسبب تكرار الخطأ. حاول بعد ${remainingSec} ثانية.`, "error");
    return true;
  }
  if (st.lockUntil > 0 && st.lockUntil <= now) {
    saveLockoutState({ failedCount: 0, lockUntil: 0 });
  }
  return false;
}

function recordFailedLoginAttempt(customMsg = null) {
  const st = getLockoutState();
  const nextCount = st.failedCount + 1;
  if (nextCount >= MAX_LOGIN_ATTEMPTS) {
    saveLockoutState({
      failedCount: 0,
      lockUntil: Date.now() + LOCKOUT_DURATION_MS
    });
    showMessage("تم تجاوز الحد المسموح للمحاولات؛ تم القفل لمدة 5 دقائق.", "error");
  } else {
    saveLockoutState({ failedCount: nextCount, lockUntil: 0 });
    showMessage(customMsg || `بيانات الدخول غير صحيحة (محاولة ${nextCount} من ${MAX_LOGIN_ATTEMPTS}).`, "error");
  }
}

function clearLoginAttempts() {
  saveLockoutState({ failedCount: 0, lockUntil: 0 });
}

function isOperator() {
  return userRole === "operator";
}

function getScopedPartnerId() {
  if (isOperator()) return "";
  if (activePartnerId && state.partners.some((p) => p.id === activePartnerId)) {
    return activePartnerId;
  }
  return "";
}

function canViewSensitiveAccountingData() {
  return isOperator() || Boolean(getScopedPartnerId());
}

function isDawerModeActive() {
  const dawerTabSec = document.getElementById("tab-dawer");
  const dawerBox = document.getElementById("dawerSystemContainer");
  return Boolean(
    (dawerTabSec && dawerTabSec.classList.contains("active")) ||
    (dawerBox && !dawerBox.classList.contains("hidden"))
  );
}

function toggleDawerProfitDistribution() {
  const inDawer = isDawerModeActive();
  const scopedPartnerId = getScopedPartnerId();

  document
    .querySelectorAll(
      "#dawerProfitDistribution, .dawer-profit-distribution, [data-dawer-profit-share]"
    )
    .forEach((el) => {
      el.classList.toggle("hidden", inDawer);
      el.style.display = inDawer ? "none" : "";
    });

  const summaryBox = document.getElementById("dawerPartnersSummary");
  if (summaryBox && inDawer && !isOperator() && !scopedPartnerId) {
    summaryBox.querySelectorAll(".mini-stat").forEach((card) => {
      card.style.display = "none";
    });
  }
}

function activatePartnerSession(partner, methodLabel = "") {
  clearLoginAttempts();
  userRole = "partner";
  activePartnerId = partner.id;
  localStorage.setItem(ROLE_STORAGE_KEY, "partner");
  sessionStorage.setItem(PARTNER_SESSION_KEY, activePartnerId);
  renderAll();
  showMessage(`تم الدخول إلى حساب الشريك: ${partner.name}${methodLabel ? " (" + methodLabel + ")" : ""}.`);
}

function findPartnerByName(nameInput) {
  const clean = String(nameInput || "").trim().toLowerCase();
  if (!clean) return null;
  return state.partners.find((p) => String(p.name || "").trim().toLowerCase() === clean) || null;
}

async function loginPartnerWithPin() {
  if (checkIsLockedOut()) return;
  const partnerNameInput = prompt("أدخل اسم الشريك كاملاً:");
  if (partnerNameInput === null) return;

  const matchedPartner = findPartnerByName(partnerNameInput);
  if (!matchedPartner || !matchedPartner.pinHash) {
    recordFailedLoginAttempt();
    return;
  }

  const enteredPin = prompt(`أدخل الرمز السري (PIN) الخاص بـ (${matchedPartner.name}):`);
  if (enteredPin === null) return;

  const enteredHash = await sha256Hex(enteredPin);
  if (enteredHash !== matchedPartner.pinHash) {
    recordFailedLoginAttempt();
    return;
  }

  activatePartnerSession(matchedPartner, "رمز PIN");
}

async function loginPartnerWithGoogle() {
  if (checkIsLockedOut()) return;
  const auth = initFirebaseAuthService();
  if (!auth) {
    showMessage("خدمة مصادقة Google غير متاحة حالياً؛ استخدم رمز PIN أو رقم الهاتف.", "error");
    return;
  }

  try {
    const provider = new firebase.auth.GoogleAuthProvider();
    const result = await auth.signInWithPopup(provider);
    const user = result.user;
    const email = String(user?.email || "").trim().toLowerCase();
    const uid = String(user?.uid || "").trim();

    const matchedPartner = state.partners.find((p) => {
      const pEmail = String(p.authEmail || "").trim().toLowerCase();
      const pUid = String(p.googleUid || "").trim();
      return (email && pEmail && pEmail === email) || (uid && pUid && pUid === uid);
    });

    if (!matchedPartner) {
      recordFailedLoginAttempt("حساب Google هذا غير مربوط بأي شريك في النظام.");
      return;
    }

    activatePartnerSession(matchedPartner, "حساب Google");
  } catch {
    showMessage("تعذر تسجيل الدخول عبر Google.", "error");
  }
}

async function loginPartnerWithPhone() {
  if (checkIsLockedOut()) return;
  const auth = initFirebaseAuthService();
  if (!auth) {
    showMessage("خدمة مصادقة الهاتف غير متاحة حالياً؛ استخدم رمز PIN أو حساب Google.", "error");
    return;
  }

  const rawPhone = prompt("أدخل رقم الهاتف المسجل للشريك (مثال: 77xxxxxxx أو +96777xxxxxxx):");
  if (rawPhone === null) return;

  const formattedPhone = formatInternationalPhone(rawPhone);
  const inputDigits = normalizePhoneDigits(formattedPhone);

  const matchedPartner = state.partners.find((p) => {
    const savedDigits = normalizePhoneDigits(p.phone || "");
    return savedDigits && (savedDigits === inputDigits || inputDigits.endsWith(savedDigits) || savedDigits.endsWith(inputDigits));
  });

  if (!matchedPartner) {
    recordFailedLoginAttempt("رقم الهاتف غير مرتبط بأي شريك مسجل.");
    return;
  }

  try {
    let recaptchaContainer = document.getElementById("phoneRecaptchaContainer");
    if (!recaptchaContainer) {
      recaptchaContainer = document.createElement("div");
      recaptchaContainer.id = "phoneRecaptchaContainer";
      recaptchaContainer.style.display = "none";
      document.body.appendChild(recaptchaContainer);
      recaptchaVerifierInstance = null;
    }

    if (!recaptchaVerifierInstance) {
      recaptchaVerifierInstance = new firebase.auth.RecaptchaVerifier("phoneRecaptchaContainer", {
        size: "invisible"
      });
      await recaptchaVerifierInstance.render();
    }

    const confirmationResult = await auth.signInWithPhoneNumber(
      formattedPhone,
      recaptchaVerifierInstance
    );
    const code = prompt(`تم إرسال رمز التحقق إلى (${formattedPhone})، أدخل الرمز هنا:`);
    if (code === null) return;

    await confirmationResult.confirm(code.trim());
    activatePartnerSession(matchedPartner, "رقم الهاتف");
  } catch {
    recaptchaVerifierInstance = null;
    showMessage("تعذر إرسال أو تأكيد رمز التحقق للهاتف.", "error");
  }
}

function promptPartnerLogin() {
  if (checkIsLockedOut()) return;
  if (!state.partners.length) {
    showMessage("لا يوجد شركاء مسجلون في النظام.", "error");
    return;
  }

  const choice = prompt(
    "اختر طريقة الدخول لحساب الشريك (جميعها اختيارية):\n1 - رمز سري (PIN)\n2 - حساب Google\n3 - رقم الهاتف (SMS)",
    "1"
  );
  if (choice === null) return;

  const cleanChoice = choice.trim();
  if (cleanChoice === "2" || cleanChoice.toLowerCase().includes("google")) {
    loginPartnerWithGoogle();
  } else if (cleanChoice === "3" || cleanChoice.includes("هاتف") || cleanChoice.includes("phone")) {
    loginPartnerWithPhone();
  } else {
    loginPartnerWithPin();
  }
}

function logoutPartnerSession() {
  activePartnerId = "";
  sessionStorage.removeItem(PARTNER_SESSION_KEY);
  if (authService && typeof authService.signOut === "function") {
    authService.signOut().catch(() => {});
  }
  if (!isOperator()) {
    userRole = "partner";
    localStorage.setItem(ROLE_STORAGE_KEY, "partner");
  }
  renderAll();
  showMessage("تم إغلاق جلسة الشريك.");
}

async function configurePartnerAuthOptions(partnerId) {
  if (!isOperator()) {
    showMessage("إعداد بيانات الدخول متاح للمشغّل فقط.", "error");
    return;
  }
  const partner = state.partners.find((p) => p.id === partnerId);
  if (!partner) return;

  const choice = prompt(
    `إعداد طرق الدخول الاختيارية للشريك (${partner.name}):\n1 - تعيين أو إلغاء رمز PIN\n2 - ربط بريد حساب Google\n3 - ربط رقم الهاتف`,
    "1"
  );
  if (choice === null) return;

  const sel = choice.trim();
  if (sel === "2") {
    const emailVal = prompt(
      `أدخل بريد حساب Google الخاص بـ (${partner.name}) (اتركه فارغاً لإلغاء الربط):`,
      partner.authEmail || ""
    );
    if (emailVal === null) return;
    partner.authEmail = emailVal.trim().toLowerCase();
    saveState();
    renderAll();
    showMessage(partner.authEmail ? "تم ربط حساب Google للشريك." : "تم إلغاء ربط حساب Google.");
    return;
  }

  if (sel === "3") {
    const phoneVal = prompt(
      `أدخل رقم الهاتف الخاص بـ (${partner.name}) (اتركه فارغاً لإلغاء الربط):`,
      partner.phone || ""
    );
    if (phoneVal === null) return;
    partner.phone = phoneVal.trim();
    saveState();
    renderAll();
    showMessage(partner.phone ? "تم ربط رقم الهاتف للشريك." : "تم إلغاء ربط رقم الهاتف.");
    return;
  }

  const newPin = prompt(
    `أدخل رمزاً سرياً جديداً (PIN) للشريك (${partner.name}) (اتركه فارغاً لإلغائه):`
  );
  if (newPin === null) return;
  const trimmed = newPin.trim();
  if (!trimmed) {
    delete partner.pinHash;
    delete partner.pin;
  } else {
    partner.pinHash = await sha256Hex(trimmed);
    delete partner.pin;
  }
  saveState();
  renderAll();
  showMessage("تم تحديث إعداد رمز PIN للشريك.");
}

function setUserRole(role) {
  if (checkIsLockedOut()) return;

  if (role === "operator") {
    if (isOperator()) {
      renderRoleBadge();
      showMessage("أنت بالفعل في وضع المشغّل.");
      return;
    }
    const pin = prompt("أدخل رمز المشغّل لتفعيل صلاحية الإدخال والتعديل:");
    if (pin === null) return;
    if (pin.trim() !== OPERATOR_PIN) {
      recordFailedLoginAttempt();
      return;
    }
    clearLoginAttempts();
    userRole = "operator";
    activePartnerId = "";
    sessionStorage.removeItem(PARTNER_SESSION_KEY);
    localStorage.setItem(ROLE_STORAGE_KEY, "operator");
    renderAll();
    showMessage("تم تفعيل وضع المشغّل (صلاحية كاملة).");
  } else {
    userRole = "partner";
    activePartnerId = "";
    sessionStorage.removeItem(PARTNER_SESSION_KEY);
    localStorage.setItem(ROLE_STORAGE_KEY, "partner");
    renderAll();
    showMessage("تم التحويل لوضع الشريك؛ اضغط (دخول شريك) واختر طريقة الدخول.");
  }
}

function renderDawerAccessBanner() {
  const dawerBox = document.getElementById("dawerSystemContainer") || document.getElementById("tab-dawer");
  if (!dawerBox) return;

  let banner = document.getElementById("dawerUnifiedAuthBanner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "dawerUnifiedAuthBanner";
    banner.className = "no-print";
    banner.style.cssText =
      "margin:10px 0;padding:10px 14px;border-radius:10px;border:1px solid var(--border,#cbd5e1);background:var(--card-bg,#fff);display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;";
    dawerBox.prepend(banner);
  }

  const scopedId = getScopedPartnerId();
  const currentPartner = state.partners.find((p) => p.id === scopedId);

  if (isOperator()) {
    banner.innerHTML = `
      <div style="font-size:0.88rem;font-weight:700;">نظام الأدوار: وضع المشغّل (إدارة كاملة لجميع التبويبات)</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button type="button" class="btn btn-light btn-sm" data-allow-partner="true" onclick="setUserRole('partner')">تحويل لوضع الشريك</button>
      </div>
    `;
    return;
  }

  if (currentPartner) {
    banner.innerHTML = `
      <div style="font-size:0.88rem;font-weight:700;">حساب الشريك النشط في نظام الأدوار: ${escapeHtml(currentPartner.name)} (${currentPartner.sharePct}%)</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button type="button" class="btn btn-light btn-sm" data-allow-partner="true" onclick="logoutPartnerSession()">خروج من الحساب</button>
        <button type="button" class="btn btn-primary btn-sm" data-allow-partner="true" onclick="setUserRole('operator')">وضع المشغّل</button>
      </div>
    `;
  } else {
    banner.innerHTML = `
      <div style="font-size:0.88rem;font-weight:700;" class="text-warning">نظام الأدوار: الحساب مقفل — سجّل الدخول لعرض بياناتك في جميع تبويبات الأدوار</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button type="button" class="btn btn-primary btn-sm" data-allow-partner="true" onclick="promptPartnerLogin()">دخول شريك</button>
        <button type="button" class="btn btn-light btn-sm" data-allow-partner="true" onclick="setUserRole('operator')">وضع المشغّل</button>
      </div>
    `;
  }
}

function syncOperationSelectOptions(groupName, restrictedValues = []) {
  const selectEl = document.querySelector(`[data-operation-select="${groupName}"]`);
  if (!selectEl) return;

  const operatorMode = isOperator();
  Array.from(selectEl.options).forEach((opt) => {
    const isRestricted = restrictedValues.includes(opt.value);
    opt.hidden = !operatorMode && isRestricted;
    opt.disabled = !operatorMode && isRestricted;
  });

  if (!operatorMode && restrictedValues.includes(selectEl.value)) {
    const firstAllowed = Array.from(selectEl.options).find((o) => !o.hidden && !o.disabled);
    if (firstAllowed) {
      selectEl.value = firstAllowed.value;
    }
  }
}

function applyRolePermissionsUI() {
  const operatorMode = isOperator();
  const scopedPartnerId = getScopedPartnerId();

  document.querySelectorAll("form").forEach((form) => {
    form.querySelectorAll("input, select, button").forEach((el) => {
      if (el.dataset.allowPartner === "true") return;
      el.disabled = !operatorMode;
    });
  });

  const operatorActionKeywords = [
    "حذف",
    "تعديل",
    "دمج",
    "تصفير",
    "إضافة يوم",
    "توليد من النسب",
    "اعتماد وترحيل",
    "طرق الدخول"
  ];

  document.querySelectorAll("button").forEach((btn) => {
    if (btn.dataset.allowPartner === "true") return;
    const txt = (btn.textContent || "").trim();
    const isDestructiveOrEdit = operatorActionKeywords.some((kw) => txt.includes(kw));
    if (isDestructiveOrEdit) {
      btn.disabled = !operatorMode;
      btn.style.opacity = operatorMode ? "1" : "0.5";
    }
  });

  const settingsTabBtn = document.querySelector('.tab-btn[data-tab="settings"]');
  const settingsTabSec = document.getElementById("tab-settings");
  if (settingsTabBtn) settingsTabBtn.classList.toggle("hidden", !operatorMode);
  if (settingsTabSec && !operatorMode && settingsTabSec.classList.contains("active")) {
    switchTab("partners", true, false);
  }

  syncOperationSelectOptions("partners", ["add", "payout", "shares"]);
  ["add", "payout", "shares"].forEach((sub) => {
    const subBtn = document.querySelector(`.sub-nav[data-group="partners"] .sub-tab-btn[data-sub="${sub}"]`);
    const subPanel = getSubPanelElement("partners", sub);
    if (subBtn) subBtn.classList.toggle("hidden", !operatorMode);
    if (subPanel && !operatorMode && subPanel.classList.contains("active")) {
      switchSubTab("partners", "statement", null, false);
    }
  });

  syncOperationSelectOptions("dawer", ["cycle", "oil"]);
  ["cycle", "oil"].forEach((sub) => {
    const subBtn = document.querySelector(`.sub-nav[data-group="dawer"] .sub-tab-btn[data-sub="${sub}"]`);
    const subPanel = getSubPanelElement("dawer", sub);
    if (subBtn) subBtn.classList.toggle("hidden", !operatorMode);
    if (subPanel && !operatorMode && subPanel.classList.contains("active")) {
      switchSubTab("dawer", "summary", null, false);
    }
  });

  const isDawerTabActive = document.getElementById("tab-dawer")?.classList.contains("active");
  syncPartnersAndDawerVisibility(isDawerTabActive ? "dawer" : "shares");

  const stmtSelect = document.getElementById("partnerStatementSelect");
  if (stmtSelect) {
    stmtSelect.classList.toggle("hidden", !operatorMode && Boolean(scopedPartnerId));
  }

  const dawerStmtSelect = document.getElementById("dawerPartnerStatementSelect");
  if (dawerStmtSelect) {
    dawerStmtSelect.classList.toggle("hidden", !operatorMode && Boolean(scopedPartnerId));
  }

  if (document.getElementById("tab-dashboard")?.classList.contains("active")) {
    isolateDashboardOnly();
  } else {
    ensureDawerContentVisible();
  }

  renderRoleBadge();
  renderDawerAccessBanner();
  toggleDawerProfitDistribution();
  syncTabVisualStates();
}

function renderRoleBadge() {
  const statusText = document.getElementById("roleStatusText");
  const statusBar = document.getElementById("roleStatusBar");
  const operatorBtn = document.getElementById("operatorModeBtn");
  const roleToggleBtn = document.getElementById("roleToggleBtn");

  if (statusText) {
    if (isOperator()) {
      statusText.textContent = "الوضع الحالي: مشغّل (إدخال وتعديل)";
    } else {
      const scopedId = getScopedPartnerId();
      const currentPartner = state.partners.find((p) => p.id === scopedId);
      statusText.textContent = currentPartner
        ? `حساب الشريك: ${currentPartner.name} (${currentPartner.sharePct}%)`
        : "وضع الشريك (مقفل)";
    }
  }

  if (operatorBtn) {
    operatorBtn.dataset.allowPartner = "true";
    operatorBtn.classList.toggle("active", isOperator());
    operatorBtn.onclick = () => setUserRole("operator");
  }

  if (roleToggleBtn) {
    roleToggleBtn.dataset.allowPartner = "true";
    if (isOperator()) {
      roleToggleBtn.textContent = "تحويل لوضع الشريك";
      roleToggleBtn.classList.remove("active");
      roleToggleBtn.onclick = () => setUserRole("partner");
    } else {
      const scopedId = getScopedPartnerId();
      roleToggleBtn.textContent = scopedId ? "خروج من الشريك" : "دخول شريك";
      roleToggleBtn.classList.add("active");
      roleToggleBtn.onclick = () => (scopedId ? logoutPartnerSession() : promptPartnerLogin());
    }
  }

  if (statusBar) {
    statusBar.innerHTML = "";
  }
}

function initRealtimeSync() {
  if (typeof firebase === "undefined" || !FIREBASE_CONFIG.databaseURL.includes("http")) {
    return;
  }
  if (!firebase.apps.length) {
    firebase.initializeApp(FIREBASE_CONFIG);
  }
  initFirebaseAuthService();
  if (!dbRef) {
    dbRef = firebase.database().ref("well_accounting_state");
  }
  if (isDbListenerAttached) {
    return;
  }
  isDbListenerAttached = true;

  dbRef.on("value", (snapshot) => {
    const remoteData = snapshot.val();
    if (!remoteData) return;

    isApplyingRemoteUpdate = true;
    state = normalizeState(remoteData);

    if (canViewSensitiveAccountingData()) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      populateSettingsForm();
      renderAll();
    } else {
      renderRoleBadge();
      renderDawerAccessBanner();
      applyRolePermissionsUI();
    }
    isApplyingRemoteUpdate = false;
  });
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return deepClone(DEFAULT_DATA);
    return normalizeState(JSON.parse(raw));
  } catch {
    return deepClone(DEFAULT_DATA);
  }
}

function saveState() {
  if (!isOperator()) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    showMessage("تعذر حفظ البيانات في الذاكرة المحلية.", "error");
  }

  if (dbRef && !isApplyingRemoteUpdate) {
    dbRef.set(state).catch(() => {
      showMessage("تعذر رفع التحديث للسحابة؛ تم الحفظ محلياً.", "error");
    });
  }
}

function showMessage(msg, type = "info") {
  let box = document.getElementById("appToastBox");
  if (!box) {
    box = document.createElement("div");
    box.id = "appToastBox";
    box.style.cssText =
      "position:fixed;bottom:24px;left:16px;right:16px;z-index:9999;padding:12px 14px;border-radius:10px;font-weight:700;text-align:center;box-shadow:0 4px 14px rgba(0,0,0,0.2);";
    document.body.appendChild(box);
  }
  box.textContent = msg;
  box.style.background = type === "error" ? "#fee2e2" : "#dcfce7";
  box.style.color = type === "error" ? "#991b1b" : "#166534";
  box.style.border = type === "error" ? "1px solid #ef4444" : "1px solid #22c55e";
  box.style.display = "block";

  clearTimeout(box._timer);
  box._timer = setTimeout(() => {
    box.style.display = "none";
  }, 3500);
}

function getPartnerName(partnerId) {
  if (!partnerId) return "-";
  return state.partners.find((p) => p.id === partnerId)?.name || "-";
}

function getSuggestedPartnerForDate(dateStr) {
  if (!state.partners.length) return "";
  const refDate = dateStr || todayISO();
  const days = buildDawerSchedule();
  const info = getDawerDayForDate(refDate, days);
  if (info && Array.isArray(info.allocations) && info.allocations.length) {
    if (info.isShared && info.allocations.length > 1 && refDate === todayISO()) {
      const nowTime = new Date().toTimeString().slice(0, 5);
      const isDay = isDayShiftTime(nowTime);
      if (isDay === false) {
        const nightAlloc = info.allocations.find((a) => a.shift === "night");
        if (nightAlloc) return nightAlloc.partnerId;
      }
    }
    return info.allocations[0].partnerId || state.partners[0].id;
  }
  return state.partners[0].id;
}

function populateAccountingPartnerSelects(targetDate = null, forceAuto = false) {
  const selectIds = ["salePartner", "expensePartner", "paymentPartner", "payoutPartner"];
  const dateRef = targetDate || todayISO();
  const suggestedId = getSuggestedPartnerForDate(dateRef);

  const optionsHtml = state.partners.length
    ? `<option value="">-- بدون تحديد شريك --</option>` +
      state.partners.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${p.sharePct}%)</option>`).join("")
    : `<option value="">-- أضف شريكاً أولاً --</option>`;

  selectIds.forEach((id) => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const prevVal = sel.value;
    sel.innerHTML = optionsHtml;
    if (forceAuto || !prevVal) {
      if (suggestedId) sel.value = suggestedId;
    } else if (state.partners.some((p) => p.id === prevVal)) {
      sel.value = prevVal;
    } else if (suggestedId) {
      sel.value = suggestedId;
    }
  });
}

function addDaysToISODate(baseDateStr, offsetDays) {
  const msPerDay = 24 * 60 * 60 * 1000;
  const dt = new Date(parseLocalDateUTC(baseDateStr) + offsetDays * msPerDay);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getDateForCycleDayIndex(dayIndex) {
  const days = getEffectiveCycleDays();
  const cycleLen = days.length || 1;
  const safeIdx = Math.max(0, Math.min(cycleLen - 1, Number(dayIndex) || 0));

  const startStr = state.settings.dawerStartDate || todayISO();
  const diffFromStart = diffDaysBetweenISO(startStr, todayISO());
  const currentCycleNumber = Math.max(1, Math.floor(diffFromStart / cycleLen) + 1);

  const totalOffset = (currentCycleNumber - 1) * cycleLen + safeIdx;
  return addDaysToISODate(startStr, totalOffset);
}

function getCurrentCycleNumber() {
  const days = getEffectiveCycleDays();
  const cycleLen = days.length || 1;
  const startStr = state.settings.dawerStartDate || todayISO();
  const diffDays = diffDaysBetweenISO(startStr, todayISO());
  return Math.max(1, Math.floor(diffDays / cycleLen) + 1);
}

function formatCycleLabel(dayInfo) {
  if (!dayInfo || !dayInfo.cycleNumber || dayInfo.cycleNumber < 1) return "-";
  return `الدورة ${dayInfo.cycleNumber}`;
}

function applyCycleDayDateToForms(dateStr) {
  if (!dateStr) return;
  ["saleDate", "expenseDate", "paymentDate", "payoutDate", "dawerSaleDate"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = dateStr;
  });
  populateAccountingPartnerSelects(dateStr, true);
  const dawerPartnerSel = document.getElementById("dawerSalePartner");
  const suggested = getSuggestedPartnerForDate(dateStr);
  if (dawerPartnerSel && suggested) {
    dawerPartnerSel.value = suggested;
  }
}

function syncPartnersAndDawerVisibility(subName) {
  const isDawerView =
    subName === "dawer" || document.getElementById("tab-dawer")?.classList.contains("active");
  const dawerTabSec = document.getElementById("tab-dawer");
  const dawerBox = document.getElementById("dawerSystemContainer");

  if (dawerTabSec) {
    dawerTabSec.classList.toggle("active", isDawerView);
  }
  if (dawerBox) {
    dawerBox.classList.toggle("hidden", !isDawerView);
    if (isDawerView) {
      dawerBox.style.setProperty("display", "block", "important");
    }
  }
  toggleDawerProfitDistribution();
  forceDawerSubNavRowLayout();
}

function getSubPanelElement(groupName, subName) {
  if (!groupName || !subName) return null;
  return (
    document.getElementById(`sub-${groupName}-${subName}`) ||
    document.querySelector(`[data-group="${groupName}"] [data-sub-panel="${subName}"]`) ||
    document.querySelector(`#tab-${groupName} [data-sub-panel="${subName}"]`)
  );
}

function getAllSubPanelsInGroup(groupName) {
  const byExactId = Array.from(document.querySelectorAll(`[id^="sub-${groupName}-"]`));
  const inTab = Array.from(
    document.querySelectorAll(`#tab-${groupName} .sub-panel, #tab-${groupName} [data-sub-panel]`)
  );
  return Array.from(new Set([...byExactId, ...inTab]));
}

function setSubPanelVisibility(panel, isVisible) {
  if (!panel) return;
  panel.classList.toggle("active", isVisible);
  panel.classList.toggle("hidden", !isVisible);
  panel.style.setProperty("display", isVisible ? "block" : "none", "important");
}

function getOperationContainers(scopeEl) {
  if (!scopeEl) return { opButtons: [], opSections: [] };
  const opButtons = Array.from(
    scopeEl.querySelectorAll("[data-sub-op], .sub-op-btn[data-target]")
  );
  const opSections = Array.from(
    scopeEl.querySelectorAll("[data-op-panel], .sub-op-panel")
  );
  return { opButtons, opSections };
}

function applyOperationsInScope(scopeEl, storeKey, preferredOp = null) {
  if (!scopeEl) return;
  const { opButtons, opSections } = getOperationContainers(scopeEl);
  if (!opButtons.length && !opSections.length) return;

  const availableKeys = [
    ...new Set(
      [
        ...opButtons.map((b) => (b.dataset.subOp || b.dataset.target || "").trim()),
        ...opSections.map((s) => (s.dataset.opPanel || (s.id || "").replace(/^op-/, "")).trim())
      ].filter(Boolean)
    )
  ];

  let chosenOp =
    (preferredOp && String(preferredOp).trim()) ||
    selectedSubOperations[storeKey] ||
    availableKeys[0] ||
    "";

  if (chosenOp && availableKeys.length && !availableKeys.includes(chosenOp)) {
    chosenOp = availableKeys[0];
  }

  if (chosenOp) {
    selectedSubOperations[storeKey] = chosenOp;
  }

  opButtons.forEach((btn) => {
    const btnKey = (btn.dataset.subOp || btn.dataset.target || "").trim();
    const isMatch = Boolean(chosenOp) && btnKey === chosenOp;
    btn.classList.toggle("active", isMatch);
    btn.setAttribute("aria-selected", String(isMatch));
  });

  opSections.forEach((sec) => {
    const secKey = (sec.dataset.opPanel || (sec.id || "").replace(/^op-/, "")).trim();
    const matches = Boolean(chosenOp) && secKey === chosenOp;
    sec.classList.toggle("hidden", !matches);
    sec.classList.toggle("active", matches);
    sec.style.setProperty("display", matches ? "block" : "none", "important");
  });

  syncTabVisualStates();
}

function applySubTabOperations(groupName, subName, preferredOp = null) {
  const panel = getSubPanelElement(groupName, subName);
  if (panel) {
    applyOperationsInScope(panel, `${groupName}:${subName}`, preferredOp);
  }

  const tabSection = document.getElementById(`tab-${groupName}`);
  if (tabSection && !panel) {
    applyOperationsInScope(tabSection, `${groupName}:main`, preferredOp);
  }
}

function selectSubOperation(groupName, subName, opName) {
  const resolvedSub =
    subName ||
    document.querySelector(`.sub-nav[data-group="${groupName}"] .sub-tab-btn.active`)?.dataset.sub ||
    document.querySelector(`.sub-nav[data-group="${groupName}"] .sub-tab-btn`)?.dataset.sub ||
    "main";

  applySubTabOperations(groupName, resolvedSub, opName);

  if (groupName === "dawer" && opName === "sales") {
    populateDawerSaleSelects(true);
    renderDawerSalesTable();
  }
  applyRolePermissionsUI();
}

function switchSubTab(groupName, subName, preferredOp = null, applyPerms = true) {
  if (!groupName || !subName) return;

  const nav = document.querySelector(`.sub-nav[data-group="${groupName}"]`);
  const targetBtn = nav?.querySelector(`.sub-tab-btn[data-sub="${subName}"]`);
  if (targetBtn && (targetBtn.classList.contains("hidden") || targetBtn.disabled)) {
    const fallbackBtn = Array.from(nav.querySelectorAll(".sub-tab-btn")).find(
      (b) => !b.classList.contains("hidden") && !b.disabled
    );
    if (fallbackBtn && fallbackBtn.dataset.sub && fallbackBtn.dataset.sub !== subName) {
      subName = fallbackBtn.dataset.sub;
    }
  }

  const opSelect = document.querySelector(`[data-operation-select="${groupName}"]`);
  if (opSelect && opSelect.value !== subName) {
    const matchingOpt = Array.from(opSelect.options).find(
      (o) => o.value === subName && !o.hidden && !o.disabled
    );
    if (matchingOpt) {
      opSelect.value = subName;
    }
  }

  if (nav) {
    nav.querySelectorAll(".sub-tab-btn").forEach((btn) => {
      const isCurrent = btn.dataset.sub === subName;
      btn.classList.toggle("active", isCurrent);
      btn.setAttribute("aria-pressed", String(isCurrent));
    });
  }

  const allPanels = getAllSubPanelsInGroup(groupName);
  allPanels.forEach((panel) => {
    const expectedId = `sub-${groupName}-${subName}`;
    const isCurrent =
      panel.id === expectedId || panel.dataset.subPanel === subName;
    setSubPanelVisibility(panel, isCurrent);
  });

  applySubTabOperations(groupName, subName, preferredOp);

  if (groupName === "partners") {
    if (subName === "dawer") {
      switchTab("dawer", false, applyPerms);
      return;
    }
    syncPartnersAndDawerVisibility(subName);
    if (subName === "statement") {
      renderPartnerStatement();
    }
  }

  if (groupName === "dawer") {
    syncPartnersAndDawerVisibility("dawer");
    if (subName === "sales") {
      populateDawerSaleSelects(true);
      renderDawerSalesTable();
    } else if (subName === "oil") {
      renderOilHoursDistribution();
      renderOilChangeLogs();
    } else if (subName === "cycle") {
      ensureCycleInitialized();
      loadCycleDayEditor();
      renderCycleDaysTable();
    } else {
      renderDawerSection();
    }
  }

  if (groupName === "expenses" && subName === "form") {
    toggleExpenseOilDistribution();
  }

  const parentSection = document.getElementById(`tab-${groupName}`);
  if (parentSection) {
    parentSection.scrollTop = 0;
  }

  applyAllSectionPairs(false);
  applyAllSingleFocusSections();
  forceDawerSubNavRowLayout();
  if (applyPerms) applyRolePermissionsUI();
}

function ensureSelectivePrintStyle() {
  let styleEl = document.getElementById("selectivePrintOverrideStyle");
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "selectivePrintOverrideStyle";
    document.head.appendChild(styleEl);
  }

  styleEl.textContent = `
    @media print {
      body.printing-selective * {
        visibility: hidden !important;
      }
      body.printing-selective .print-parent-tab,
      body.printing-selective .print-parent-panel,
      body.printing-selective .print-target,
      body.printing-selective .print-target * {
        visibility: visible !important;
      }
      body.printing-selective .print-parent-tab,
      body.printing-selective .print-parent-panel,
      body.printing-selective .print-target {
        display: block !important;
        opacity: 1 !important;
        position: static !important;
        width: 100% !important;
        max-width: 100% !important;
        margin: 0 !important;
        box-shadow: none !important;
      }
      body.printing-selective .print-target .table-wrap {
        overflow: visible !important;
        max-height: none !important;
      }
      body.printing-selective .print-target table {
        width: 100% !important;
        min-width: 0 !important;
        border-collapse: collapse !important;
      }
      body.printing-selective .print-target .no-print,
      body.printing-selective .no-print {
        display: none !important;
        visibility: hidden !important;
      }
    }
  `;
}

function printSection(cardId) {
  const targetCard = document.getElementById(cardId);
  if (!targetCard) return;

  ensureSelectivePrintStyle();

  const printHeader = document.createElement("div");
  printHeader.className = "print-report-header";
  const headingText = targetCard.querySelector("h2")?.textContent || "تقرير";
  printHeader.innerHTML = `
    <div style="border-bottom:2px solid #0b5c8e;padding-bottom:8px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
      <div>
        <div style="font-size:1.15rem;font-weight:800;color:#084266;">${escapeHtml(state.settings.wellName)}</div>
        <div style="font-size:0.9rem;font-weight:700;color:#334155;">${escapeHtml(headingText)}</div>
      </div>
      <div style="font-size:0.8rem;color:#64748b;">تاريخ الطباعة: ${todayISO()}</div>
    </div>
  `;

  targetCard.prepend(printHeader);

  const parentTab = targetCard.closest(".tab-content");
  const parentPanel = targetCard.closest(".sub-panel");
  const hiddenAncestors = [];

  let walker = targetCard.parentElement;
  while (walker && walker !== document.body) {
    if (
      walker.classList.contains("hidden") ||
      getComputedStyle(walker).display === "none"
    ) {
      hiddenAncestors.push({
        el: walker,
        prevDisplay: walker.style.display,
        hadHiddenClass: walker.classList.contains("hidden")
      });
      walker.classList.remove("hidden");
      walker.style.display = "block";
    }
    walker = walker.parentElement;
  }

  document.body.classList.add("printing-selective");
  targetCard.classList.add("print-target");
  if (parentTab) parentTab.classList.add("print-parent-tab");
  if (parentPanel) parentPanel.classList.add("print-parent-panel");

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    printHeader.remove();
    document.body.classList.remove("printing-selective");
    targetCard.classList.remove("print-target");
    if (parentTab) parentTab.classList.remove("print-parent-tab");
    if (parentPanel) parentPanel.classList.remove("print-parent-panel");
    hiddenAncestors.forEach(({ el, prevDisplay, hadHiddenClass }) => {
      if (hadHiddenClass) el.classList.add("hidden");
      el.style.display = prevDisplay;
    });
    window.removeEventListener("afterprint", cleanup);
  };

  window.addEventListener("afterprint", cleanup);

  const isAndroidWebView =
    /Android/i.test(navigator.userAgent || "") && !/Chrome\/\d+/i.test(navigator.userAgent || "");

  setTimeout(() => {
    try {
      if (isAndroidWebView) {
        cleanup();
        openPrintableStatementWindow(targetCard);
        return;
      }
      window.print();
    } catch {
      cleanup();
      openPrintableStatementWindow(targetCard);
    }
    setTimeout(cleanup, 6000);
  }, 180);
}

function openPrintableStatementWindow(targetCard) {
  const win = window.open("", "_blank");
  if (!win) {
    showMessage("تعذر فتح نافذة الطباعة؛ افتح الرابط في المتصفح واسمح بالنوافذ المنبثقة.", "error");
    return;
  }

  const stylesheetHref = new URL("style.css", window.location.href).href;

  win.document.write(`
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>${escapeHtml(state.settings.wellName)} - طباعة التقرير</title>
      <link rel="stylesheet" href="${stylesheetHref}" />
      <style>
        body { background: #fff; padding: 16px; }
        .no-print { display: none !important; }
        .table-wrap { overflow: visible; border: 1px solid #cbd5e1; }
        table { min-width: 100%; border-collapse: collapse; }
      </style>
    </head>
    <body>
      ${targetCard.outerHTML}
      <script>
        window.onload = function () {
          setTimeout(function () { window.print(); }, 250);
        };
      <\/script>
    </body>
    </html>
  `);
  win.document.close();
}

function formatMoney(num) {
  const val = Number(num || 0);
  const sign = val < 0 ? "-" : "";
  const absVal = Math.abs(val);
  const formatted = absVal.toLocaleString("en-US", {
    minimumFractionDigits: absVal % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2
  });
  return `<span class="currency-nowrap">${sign}${formatted} ${escapeHtml(state.settings.currency)}</span>`;
}

function formatHours(num) {
  const val = Math.max(0, Number(num) || 0);
  const totalMinutes = Math.round(val * 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `<span class="currency-nowrap">${hours} ساعة و ${minutes} دقيقة</span>`;
}

function ensureStatementHoursBox(boxId, anchorEl) {
  if (!anchorEl) return null;
  let box = document.getElementById(boxId);
  if (!box) {
    box = document.createElement("div");
    box.id = boxId;
    box.className = "dawer-hours-summary-box";
    anchorEl.insertAdjacentElement("afterend", box);
  }
  return box;
}

function renderStatementHoursCardHtml(totalHours, countLabel, remainingAmountHtml = null) {
  const remainingCardHtml =
    remainingAmountHtml !== null
      ? `
    <div class="dawer-hours-card" style="min-width:0;">
      <span class="dawer-hours-label">إجمالي المبلغ المتبقي</span>
      <strong class="dawer-hours-value">${remainingAmountHtml}</strong>
      <span class="dawer-hours-sub">بعد خصم المصروفات والمسحوبات</span>
    </div>
  `
      : "";

  return `
    <div class="dawer-hours-card" style="min-width:0;">
      <span class="dawer-hours-label">إجمالي عدد الساعات</span>
      <strong class="dawer-hours-value">${formatHours(totalHours)}</strong>
      <span class="dawer-hours-sub">${escapeHtml(countLabel)}</span>
    </div>
    ${remainingCardHtml}
  `;
}

function isInPeriod(dateStr, period) {
  if (period === "all" || !dateStr) return true;
  const today = todayISO();
  if (period === "today") return dateStr === today;
  if (period === "month") {
    const ym = today.slice(0, 7);
    return dateStr.startsWith(ym);
  }
  return true;
}

function switchTab(tabName, shouldRenderAll = true, applyPerms = true) {
  const targetTab = tabName || "dashboard";

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === targetTab);
  });

  document.querySelectorAll(".tab-content").forEach((sec) => {
    const isTarget = sec.id === `tab-${targetTab}`;
    sec.classList.toggle("active", isTarget);
    sec.classList.toggle("hidden", !isTarget);
    sec.style.setProperty("display", isTarget ? "block" : "none", "important");
  });

  const dawerBox = document.getElementById("dawerSystemContainer");
  if (dawerBox && targetTab !== "dawer") {
    dawerBox.classList.add("hidden");
    dawerBox.style.setProperty("display", "none", "important");
  }

  if (targetTab === "dashboard") {
    isolateDashboardOnly();
    if (shouldRenderAll) {
      renderDashboard();
    }
    if (applyPerms) {
      applyRolePermissionsUI();
    }
    isolateDashboardOnly();
    syncTabVisualStates();
    return;
  }

  const nav = document.querySelector(`.sub-nav[data-group="${targetTab}"]`);
  const activeSubBtn = nav?.querySelector(".sub-tab-btn.active:not(.hidden)");
  const firstSubBtn = Array.from(nav?.querySelectorAll(".sub-tab-btn") || []).find(
    (b) => !b.classList.contains("hidden") && !b.disabled
  );
  const activeSubName = activeSubBtn?.dataset.sub || firstSubBtn?.dataset.sub;

  if (activeSubName) {
    const allPanels = getAllSubPanelsInGroup(targetTab);
    allPanels.forEach((panel) => {
      const match =
        panel.id === `sub-${targetTab}-${activeSubName}` ||
        panel.dataset.subPanel === activeSubName;
      setSubPanelVisibility(panel, match);
    });
    applySubTabOperations(targetTab, activeSubName);
  } else {
    applySubTabOperations(targetTab, "main");
  }

  if (targetTab === "dawer") {
    syncPartnersAndDawerVisibility("dawer");
    populateAccountingPartnerSelects(todayISO(), false);
    populateDawerSaleSelects(false);
    renderDawerSection();
    ensureDawerContentVisible();
  }

  if (shouldRenderAll) {
    renderAll();
  } else if (applyPerms) {
    applyRolePermissionsUI();
  }

  applyAllSectionPairs(false);
  applyAllSingleFocusSections();
  forceDawerSubNavRowLayout();
  syncTabVisualStates();
}

function setPeriod(period) {
  activePeriod = period;
  document.querySelectorAll(".chip").forEach((c) => {
    c.classList.toggle("active", c.dataset.period === period);
  });
  renderDashboard();
}

function toggleSaleModeFields() {
  const mode = document.getElementById("saleMode").value;
  const isTanker = mode === "tanker";
  document.getElementById("tankerFields").classList.toggle("hidden", !isTanker);
  document.getElementById("hourFields").classList.toggle("hidden", isTanker);
  document.getElementById("tankerHoursGroup")?.classList.toggle("hidden", !isTanker);

  if (isTanker && !document.getElementById("tankerRate").value) {
    document.getElementById("tankerRate").value = state.settings.defaultTankerRate;
  }
  if (!isTanker && !document.getElementById("hourRate").value) {
    document.getElementById("hourRate").value = state.settings.defaultHourRate;
  }
  calculateSaleTotal();
}

function formatDurationNumeric(totalMinutes) {
  const mins = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(mins / 60);
  const m = String(mins % 60).padStart(2, "0");
  return `${h}:${m}`;
}

function parseMinutesFromTimeAndDuration(startId, endId, hoursInputId) {
  const startVal = document.getElementById(startId)?.value;
  const endVal = document.getElementById(endId)?.value;

  if (startVal && endVal) {
    const [sh, sm] = startVal.split(":").map(Number);
    const [eh, em] = endVal.split(":").map(Number);

    let startMinutes = sh * 60 + sm;
    let endMinutes = eh * 60 + em;

    if (endMinutes <= startMinutes) {
      endMinutes += 24 * 60;
    }
    return endMinutes - startMinutes;
  }

  const raw = (document.getElementById(hoursInputId)?.value || "").trim();
  if (!raw) return 0;

  if (raw.includes(":")) {
    const [hh, mm] = raw.split(":").map(Number);
    return (hh || 0) * 60 + (mm || 0);
  }

  const num = parseFloat(raw);
  return Number.isNaN(num) ? 0 : num * 60;
}

function getExactMinutesFromInputs() {
  return parseMinutesFromTimeAndDuration("timeStart", "timeEnd", "hoursCount");
}

function calcHoursFromTime() {
  const startVal = document.getElementById("timeStart").value;
  const endVal = document.getElementById("timeEnd").value;
  if (!startVal || !endVal) return;

  const exactMinutes = getExactMinutesFromInputs();
  document.getElementById("hoursCount").value = formatDurationNumeric(exactMinutes);
  calculateSaleTotal();
}

function calculateSaleTotal() {
  const mode = document.getElementById("saleMode").value;
  let total = 0;

  if (mode === "tanker") {
    const liters = parseFloat(document.getElementById("tankerCapacityLiters").value) || 0;
    const count = parseFloat(document.getElementById("tankerCount").value) || 0;
    const rate = parseFloat(document.getElementById("tankerRate").value) || 0;
    const pricingMode = document.getElementById("tankerPricingMode")?.value || "per_tanker";

    total = pricingMode === "per_liter" ? liters * count * rate : count * rate;
  } else {
    const exactMinutes = getExactMinutesFromInputs();
    const rate = parseFloat(document.getElementById("hourRate").value) || 0;
    total = (exactMinutes / 60) * rate;
  }

  document.getElementById("saleTotal").value = roundMoney2(total);
}

function togglePaidAmountField() {
  const type = document.getElementById("salePaymentType").value;
  document.getElementById("paidAmountGroup").classList.toggle("hidden", type !== "partial");
}

function handleSaleSubmit(e) {
  e.preventDefault();
  if (!isOperator()) {
    showMessage("صلاحية الإدخال متاحة للمشغّل فقط.", "error");
    return;
  }
  calculateSaleTotal();

  const total = parseFloat(document.getElementById("saleTotal").value) || 0;
  if (total <= 0) {
    showMessage("يرجى إدخال الكمية والسعر بحيث يكون الإجمالي أكبر من صفر.", "error");
    return;
  }

  const mode = document.getElementById("saleMode").value;
  const customerId = document.getElementById("saleCustomer").value;
  const partnerId = document.getElementById("salePartner")?.value || "";
  const paymentType = document.getElementById("salePaymentType").value;

  let paidAmount = 0;
  if (paymentType === "cash") paidAmount = total;
  else if (paymentType === "credit") paidAmount = 0;
  else paidAmount = Math.min(total, Math.max(0, parseFloat(document.getElementById("salePaidAmount").value) || 0));

  const remaining = Math.max(0, roundMoney2(total - paidAmount));
  if (remaining > 0 && customerId === "c-cash") {
    showMessage("لا يمكن تسجيل بيع آجل أو متبقٍ على عميل نقدي مباشر؛ اختر عميلاً محدداً أو أضفه أولاً.", "error");
    return;
  }

  let detailsText = "";
  let timeStartVal = "";
  let hoursWorked = 0;

  if (mode === "tanker") {
    const liters = parseFloat(document.getElementById("tankerCapacityLiters").value) || 0;
    const count = parseFloat(document.getElementById("tankerCount").value) || 0;
    const rate = parseFloat(document.getElementById("tankerRate").value) || 0;
    const pricingMode = document.getElementById("tankerPricingMode")?.value || "per_tanker";
    hoursWorked = parseHoursInputToDecimal(document.getElementById("tankerHoursCount")?.value);

    const capText = liters > 0 ? ` (${liters.toLocaleString("en-US")} لتر)` : "";
    const unitText = pricingMode === "per_liter" ? "للتر" : "للوايت";
    const hrsNote = hoursWorked > 0 ? ` • ساعات: ${hoursWorked}` : "";
    detailsText = `${count} وايت${capText} × ${rate} ${unitText}${hrsNote}`;
  } else {
    const startVal = document.getElementById("timeStart")?.value || "";
    const endVal = document.getElementById("timeEnd")?.value || "";
    timeStartVal = startVal;
    const exactMinutes = getExactMinutesFromInputs();
    hoursWorked = roundMoney2(exactMinutes / 60);
    const durationNum = formatDurationNumeric(exactMinutes);
    const rate = parseFloat(document.getElementById("hourRate").value) || 0;
    const timeInfo = startVal && endVal ? ` [من ${startVal} إلى ${endVal}]` : "";
    detailsText = `${durationNum} × ${rate}${timeInfo}`;
  }

  const nowTime = new Date().toTimeString().slice(0, 5);
  const saleDate = document.getElementById("saleDate").value || todayISO();
  state.sales.unshift({
    id: "s-" + Date.now(),
    date: saleDate,
    time: timeStartVal || nowTime,
    mode,
    hoursWorked,
    customerId,
    partnerId,
    detailsText,
    total,
    paidAmount,
    remaining,
    notes: document.getElementById("saleNotes").value.trim()
  });

  saveState();
  e.target.reset();
  document.getElementById("saleDate").value = todayISO();
  document.getElementById("tankerCount").value = 1;
  document.getElementById("tankerRate").value = state.settings.defaultTankerRate;
  document.getElementById("hourRate").value = state.settings.defaultHourRate;
  const tankerHrsEl = document.getElementById("tankerHoursCount");
  if (tankerHrsEl) tankerHrsEl.value = "";
  toggleSaleModeFields();
  togglePaidAmountField();
  renderAll();
  showMessage("تم حفظ عملية البيع بنجاح.");
}

function editSaleEntry(id) {
  if (!isOperator()) {
    showMessage("التعديل متاح للمشغّل فقط.", "error");
    return;
  }
  const sale = state.sales.find((s) => s.id === id);
  if (!sale) return;

  const newTotalStr = prompt("أدخل إجمالي البيع الجديد:", String(sale.total));
  if (newTotalStr === null) return;
  const newTotal = parseFloat(newTotalStr);
  if (Number.isNaN(newTotal) || newTotal <= 0) {
    showMessage("المبلغ غير صالح.", "error");
    return;
  }

  const currentPaid = Number(sale.paidAmount) || 0;
  const newPaidStr = prompt(
    `أدخل المدفوع نقداً (الإجمالي الجديد: ${newTotal}):`,
    String(Math.min(currentPaid, newTotal))
  );
  if (newPaidStr === null) return;
  const newPaid = parseFloat(newPaidStr);
  if (Number.isNaN(newPaid) || newPaid < 0 || newPaid > newTotal) {
    showMessage("المبلغ المدفوع يجب أن يكون بين 0 والإجمالي.", "error");
    return;
  }

  const newRemaining = Math.max(0, roundMoney2(newTotal - newPaid));
  if (newRemaining > 0 && sale.customerId === "c-cash") {
    showMessage("لا يمكن ترك متبقٍ آجل على عميل نقدي مباشر.", "error");
    return;
  }

  const newDate = prompt("أدخل التاريخ (YYYY-MM-DD):", sale.date || todayISO());
  if (newDate === null) return;

  const currentHours = extractSaleHours(sale);
  const newHoursStr = prompt(
    "أدخل عدد الساعات (مثال: 1.5 أو 1:30، اتركه 0 إذا لا يوجد):",
    currentHours > 0 ? String(currentHours) : "0"
  );
  if (newHoursStr === null) return;
  const newHours = parseHoursInputToDecimal(newHoursStr);

  const newDetails = prompt("أدخل التفاصيل:", sale.detailsText || "");
  if (newDetails === null) return;

  const newNotes = prompt("أدخل الملاحظات:", sale.notes || "");
  if (newNotes === null) return;

  let cleanedDetails = newDetails.trim() || sale.detailsText;
  if (/ساعات\s*:\s*\d+(?:[.,]\d+)?/.test(cleanedDetails)) {
    cleanedDetails =
      newHours > 0
        ? cleanedDetails.replace(/ساعات\s*:\s*\d+(?:[.,]\d+)?/, `ساعات: ${newHours}`)
        : cleanedDetails.replace(/\s*•\s*ساعات\s*:\s*\d+(?:[.,]\d+)?/, "").trim();
  } else if (newHours > 0 && sale.mode === "tanker") {
    cleanedDetails = `${cleanedDetails} • ساعات: ${newHours}`;
  }

  sale.total = roundMoney2(newTotal);
  sale.paidAmount = roundMoney2(newPaid);
  sale.remaining = newRemaining;
  sale.hoursWorked = newHours;
  sale.date = newDate.trim() || sale.date;
  sale.detailsText = cleanedDetails;
  sale.notes = newNotes.trim();

  saveState();
  renderAll();
  showMessage("تم تحديث عملية البيع وعدد الساعات بنجاح.");
}

function deleteSale(id) {
  if (!isOperator()) return;
  if (!confirm("هل تريد حذف عملية البيع هذه؟")) return;
  state.sales = state.sales.filter((s) => s.id !== id);
  saveState();
  renderAll();
  showMessage("تم حذف عملية البيع.");
}

function populateDawerSaleSelects(forceSuggestedPartner = false) {
  const dateEl = document.getElementById("dawerSaleDate");
  const custEl = document.getElementById("dawerSaleCustomer");
  const partnerEl = document.getElementById("dawerSalePartner");
  const tankerRateEl = document.getElementById("dawerTankerRate");
  const hourRateEl = document.getElementById("dawerHourRate");

  if (dateEl && !dateEl.value) {
    dateEl.value = todayISO();
  }
  const refDate = dateEl?.value || todayISO();

  if (custEl) {
    const prevCust = custEl.value;
    custEl.innerHTML = state.customers
      .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
      .join("");
    if (prevCust && state.customers.some((c) => c.id === prevCust)) {
      custEl.value = prevCust;
    }
  }

  if (partnerEl) {
    const prevPartner = partnerEl.value;
    const suggested = getSuggestedPartnerForDate(refDate);
    partnerEl.innerHTML = state.partners.length
      ? `<option value="">-- بدون تحديد شريك --</option>` +
        state.partners.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${p.sharePct}%)</option>`).join("")
      : `<option value="">-- أضف شريكاً أولاً --</option>`;

    if (forceSuggestedPartner || !prevPartner) {
      if (suggested) partnerEl.value = suggested;
    } else if (state.partners.some((p) => p.id === prevPartner)) {
      partnerEl.value = prevPartner;
    } else if (suggested) {
      partnerEl.value = suggested;
    }
  }

  if (tankerRateEl && !tankerRateEl.value) {
    tankerRateEl.value = state.settings.defaultTankerRate;
  }
  if (hourRateEl && !hourRateEl.value) {
    hourRateEl.value = state.settings.defaultHourRate;
  }

  calculateDawerSaleTotal();
}

function syncDawerSalePartnerByDate() {
  const dateVal = document.getElementById("dawerSaleDate")?.value || todayISO();
  const partnerEl = document.getElementById("dawerSalePartner");
  const suggested = getSuggestedPartnerForDate(dateVal);
  if (partnerEl && suggested) {
    partnerEl.value = suggested;
  }
}

function toggleDawerSaleModeFields() {
  const mode = document.getElementById("dawerSaleMode")?.value || "tanker";
  const isTanker = mode === "tanker";
  document.getElementById("dawerTankerFields")?.classList.toggle("hidden", !isTanker);
  document.getElementById("dawerHourFields")?.classList.toggle("hidden", isTanker);
  document.getElementById("dawerTankerHoursGroup")?.classList.toggle("hidden", !isTanker);

  if (isTanker && !document.getElementById("dawerTankerRate")?.value) {
    document.getElementById("dawerTankerRate").value = state.settings.defaultTankerRate;
  }
  if (!isTanker && !document.getElementById("dawerHourRate")?.value) {
    document.getElementById("dawerHourRate").value = state.settings.defaultHourRate;
  }
  calculateDawerSaleTotal();
}

function getDawerExactMinutesFromInputs() {
  return parseMinutesFromTimeAndDuration("dawerTimeStart", "dawerTimeEnd", "dawerHoursCount");
}

function calcDawerHoursFromTime() {
  const startVal = document.getElementById("dawerTimeStart").value;
  const endVal = document.getElementById("dawerTimeEnd").value;
  if (!startVal || !endVal) return;

  const exactMinutes = getDawerExactMinutesFromInputs();
  document.getElementById("dawerHoursCount").value = formatDurationNumeric(exactMinutes);
  calculateDawerSaleTotal();
}

function calculateDawerSaleTotal() {
  const mode = document.getElementById("dawerSaleMode")?.value || "tanker";
  let total = 0;

  if (mode === "tanker") {
    const liters = parseFloat(document.getElementById("dawerTankerCapacityLiters")?.value) || 0;
    const count = parseFloat(document.getElementById("dawerTankerCount")?.value) || 0;
    const rate = parseFloat(document.getElementById("dawerTankerRate")?.value) || 0;
    const pricingMode = document.getElementById("dawerTankerPricingMode")?.value || "per_tanker";
    total = pricingMode === "per_liter" ? liters * count * rate : count * rate;
  } else {
    const exactMinutes = getDawerExactMinutesFromInputs();
    const rate = parseFloat(document.getElementById("dawerHourRate")?.value) || 0;
    total = (exactMinutes / 60) * rate;
  }

  const totalEl = document.getElementById("dawerSaleTotal");
  if (totalEl) {
    totalEl.value = roundMoney2(total);
  }
}

function toggleDawerPaidAmountField() {
  const type = document.getElementById("dawerSalePaymentType")?.value || "cash";
  document.getElementById("dawerPaidAmountGroup")?.classList.toggle("hidden", type !== "partial");
}

function handleDawerSaleSubmit(e) {
  e.preventDefault();
  if (!isOperator()) {
    showMessage("صلاحية الإدخال متاحة للمشغّل فقط.", "error");
    return;
  }
  calculateDawerSaleTotal();

  const total = parseFloat(document.getElementById("dawerSaleTotal")?.value) || 0;
  if (total <= 0) {
    showMessage("يرجى إدخال الكمية والسعر بحيث يكون الإجمالي أكبر من صفر.", "error");
    return;
  }

  const mode = document.getElementById("dawerSaleMode")?.value || "tanker";
  const customerId = document.getElementById("dawerSaleCustomer")?.value || "c-cash";
  const partnerId = document.getElementById("dawerSalePartner")?.value || "";
  const paymentType = document.getElementById("dawerSalePaymentType")?.value || "cash";

  let paidAmount = 0;
  if (paymentType === "cash") paidAmount = total;
  else if (paymentType === "credit") paidAmount = 0;
  else paidAmount = Math.min(total, Math.max(0, parseFloat(document.getElementById("dawerSalePaidAmount")?.value) || 0));

  const remaining = Math.max(0, roundMoney2(total - paidAmount));
  if (remaining > 0 && customerId === "c-cash") {
    showMessage("لا يمكن تسجيل بيع آجل أو متبقٍ على عميل نقدي مباشر؛ اختر عميلاً محدداً أو أضفه أولاً.", "error");
    return;
  }

  let detailsText = "";
  let timeStartVal = "";
  let hoursWorked = 0;

  if (mode === "tanker") {
    const liters = parseFloat(document.getElementById("dawerTankerCapacityLiters")?.value) || 0;
    const count = parseFloat(document.getElementById("dawerTankerCount")?.value) || 0;
    const rate = parseFloat(document.getElementById("dawerTankerRate")?.value) || 0;
    const pricingMode = document.getElementById("dawerTankerPricingMode")?.value || "per_tanker";
    hoursWorked = parseHoursInputToDecimal(document.getElementById("dawerTankerHoursCount")?.value);

    const capText = liters > 0 ? ` (${liters.toLocaleString("en-US")} لتر)` : "";
    const unitText = pricingMode === "per_liter" ? "للتر" : "للوايت";
    const hrsNote = hoursWorked > 0 ? ` • ساعات: ${hoursWorked}` : "";
    detailsText = `${count} وايت${capText} × ${rate} ${unitText}${hrsNote}`;
  } else {
    const startVal = document.getElementById("dawerTimeStart")?.value || "";
    const endVal = document.getElementById("dawerTimeEnd")?.value || "";
    timeStartVal = startVal;
    const exactMinutes = getDawerExactMinutesFromInputs();
    hoursWorked = roundMoney2(exactMinutes / 60);
    const durationNum = formatDurationNumeric(exactMinutes);
    const rate = parseFloat(document.getElementById("dawerHourRate")?.value) || 0;
    const timeInfo = startVal && endVal ? ` [من ${startVal} إلى ${endVal}]` : "";
    detailsText = `${durationNum} × ${rate}${timeInfo}`;
  }

  const nowTime = new Date().toTimeString().slice(0, 5);
  const saleDate = document.getElementById("dawerSaleDate")?.value || todayISO();

  state.sales.unshift({
    id: "s-" + Date.now(),
    date: saleDate,
    time: timeStartVal || nowTime,
    mode,
    hoursWorked,
    customerId,
    partnerId,
    detailsText,
    total,
    paidAmount,
    remaining,
    notes: (document.getElementById("dawerSaleNotes")?.value || "").trim()
  });

  saveState();
  e.target.reset();
  document.getElementById("dawerSaleDate").value = saleDate;
  document.getElementById("dawerTankerCount").value = 1;
  document.getElementById("dawerTankerRate").value = state.settings.defaultTankerRate;
  document.getElementById("dawerHourRate").value = state.settings.defaultHourRate;
  const dawerTankerHrsEl = document.getElementById("dawerTankerHoursCount");
  if (dawerTankerHrsEl) dawerTankerHrsEl.value = "";
  toggleDawerSaleModeFields();
  toggleDawerPaidAmountField();
  populateDawerSaleSelects(true);
  renderAll();
  showMessage("تم حفظ عملية بيع الدور بنجاح.");
}

function renderDawerSalesTable() {
  const tbody = document.getElementById("dawerSalesTableBody");
  if (!tbody) return;

  const q = (document.getElementById("dawerSalesSearch")?.value || "").trim().toLowerCase();
  const scopedPartnerId = getScopedPartnerId();
  const days = buildDawerSchedule();

  const list = state.sales.filter((s) => {
    if (!isOperator() && (!scopedPartnerId || s.partnerId !== scopedPartnerId)) return false;
    const dayInfo = getDawerDayForDate(s.date, days);
    const cycleNumLabel = formatCycleLabel(dayInfo);
    const dayNumLabel = dayInfo ? `اليوم ${dayInfo.dayNumberInCycle}` : "";
    const cust = state.customers.find((c) => c.id === s.customerId);
    const partnerLabel = getPartnerName(s.partnerId);
    const hay = `${s.date || ""} ${cycleNumLabel} ${dayNumLabel} ${cust ? cust.name : ""} ${partnerLabel} ${s.detailsText} ${s.notes || ""}`.toLowerCase();
    return !q || hay.includes(q);
  });

  tbody.innerHTML = list.length
    ? list
        .map((s) => {
          const dayInfo = getDawerDayForDate(s.date, days);
          const cycleNumLabel = formatCycleLabel(dayInfo);
          const dayNumLabel = dayInfo ? `اليوم ${dayInfo.dayNumberInCycle}` : "-";
          const cust = state.customers.find((c) => c.id === s.customerId);
          return `
        <tr>
          <td><span class="currency-nowrap">${escapeHtml(s.date || "-")}</span></td>
          <td>${cycleNumLabel}</td>
          <td>${dayNumLabel}</td>
          <td>${s.mode === "tanker" ? "وايت" : "ساعة"}</td>
          <td>${escapeHtml(cust ? cust.name : "-")}</td>
          <td>${escapeHtml(getPartnerName(s.partnerId))}</td>
          <td>
            <div class="detail-stack">
              <div class="detail-line"><strong>${escapeHtml(s.detailsText)}</strong></div>
              ${s.notes ? `<div class="detail-line">${escapeHtml(s.notes)}</div>` : ""}
            </div>
          </td>
          <td>${formatMoney(s.total)}</td>
          <td class="text-success">${formatMoney(s.paidAmount)}</td>
          <td class="${s.remaining > 0 ? "text-warning" : ""}">${formatMoney(s.remaining)}</td>
          <td class="no-print">
            <div class="row-actions">
              <button class="btn btn-light btn-sm" onclick="editSaleEntry('${s.id}')">تعديل</button>
              <button class="btn btn-danger btn-sm" onclick="deleteSale('${s.id}')">حذف</button>
            </div>
          </td>
        </tr>`;
        })
        .join("")
    : `<tr><td colspan="11">${!isOperator() && !scopedPartnerId ? "الحساب مقفل: اضغط (دخول شريك) لعرض مبيعات أدوارك." : "لا توجد مبيعات أدوار مسجلة."}</td></tr>`;
}

function getLatestOilChangeRecord() {
  const logs = Array.isArray(state.oilChangeLogs) ? state.oilChangeLogs : [];
  if (!logs.length) return null;
  return [...logs].sort((a, b) => {
    const dCmp = (b.date || "").localeCompare(a.date || "");
    if (dCmp !== 0) return dCmp;
    return String(b.id || "").localeCompare(String(a.id || ""));
  })[0];
}

function resolveOilPeriodBounds(modeElId, fromElId, toElId) {
  const mode = document.getElementById(modeElId)?.value || "since_last_oil";
  let fromDate = null;
  let fromHoursOffset = 0;
  let toDate = document.getElementById(toElId)?.value || null;

  if (mode === "custom_range") {
    fromDate = document.getElementById(fromElId)?.value || null;
  } else if (mode === "since_last_oil") {
    const latestOil = getLatestOilChangeRecord();
    if (latestOil) {
      fromDate = latestOil.date || null;
      fromHoursOffset = Math.max(0, Number(latestOil.lastOilHours) || 0);
    }
  }
  return { mode, fromDate, toDate, fromHoursOffset };
}

function getExpenseOilPeriodBounds() {
  return resolveOilPeriodBounds("expenseOilPeriodMode", "expenseOilFrom", "expenseOilTo");
}

function toggleExpenseOilCustomDates() {
  const mode = document.getElementById("expenseOilPeriodMode")?.value || "since_last_oil";
  document.getElementById("expenseOilCustomDatesRow")?.classList.toggle("hidden", mode !== "custom_range");
}

function toggleExpenseOilDistribution() {
  const category = document.getElementById("expenseCategory")?.value || "";
  const isOil = category === "زيوت ومستلزمات";
  const box = document.getElementById("expenseOilBox");
  const detailsArea = document.getElementById("expenseOilDetailsArea");
  const partnerGroup = document.getElementById("expensePartnerGroup");
  const distributeChecked = document.getElementById("expenseDistributeByHours")?.checked;

  if (box) box.classList.toggle("hidden", !isOil);
  if (detailsArea) detailsArea.classList.toggle("hidden", !(isOil && distributeChecked));
  if (partnerGroup) partnerGroup.classList.toggle("hidden", isOil && distributeChecked);

  if (isOil && distributeChecked) {
    renderExpenseOilPreview();
  }
}

function renderOilPreviewTable(
  previewBodyId,
  totalBadgeId,
  rateInfoId,
  amount,
  mode,
  fromDate,
  toDate,
  fromHoursOffset = 0
) {
  const previewBody = document.getElementById(previewBodyId);
  const totalBadge = document.getElementById(totalBadgeId);
  const rateInfo = document.getElementById(rateInfoId);
  if (!previewBody) return;

  if (!state.partners.length) {
    previewBody.innerHTML = `<tr><td colspan="4">أضف الشركاء أولاً لحساب نصيب كل شريك بالساعة.</td></tr>`;
    if (totalBadge) totalBadge.textContent = `إجمالي الساعات: ${formatHours(0)}`;
    return;
  }

  const rawRows = state.partners.map((p) => ({
    partner: p,
    rawHours: calculatePartnerHoursForOil(p.id, fromDate, toDate)
  }));

  const rawTotalHours = Math.round(rawRows.reduce((sum, r) => sum + r.rawHours, 0) * 100) / 100;
  const effectiveOffset =
    mode === "since_last_oil" ? Math.min(rawTotalHours, Math.max(0, Number(fromHoursOffset) || 0)) : 0;

  const rowsData = rawRows.map((r) => {
    const netHours =
      rawTotalHours > 0 && effectiveOffset > 0
        ? Math.max(0, Math.round((r.rawHours - (r.rawHours / rawTotalHours) * effectiveOffset) * 100) / 100)
        : r.rawHours;
    return { partner: r.partner, hours: netHours };
  });

  const totalHours = Math.round(rowsData.reduce((sum, r) => sum + r.hours, 0) * 100) / 100;
  const costPerHour = totalHours > 0 ? amount / totalHours : 0;

  if (totalBadge) {
    totalBadge.innerHTML = `إجمالي الساعات: ${formatHours(totalHours)}`;
  }

  if (rateInfo) {
    const periodLabel =
      mode === "custom_range"
        ? `الفترة (${fromDate || "البداية"} إلى ${toDate || "اليوم"})`
        : mode === "since_last_oil"
          ? fromDate
            ? `منذ آخر تغيير زيت (${fromDate}${effectiveOffset > 0 ? ` • بدءاً من ${formatHours(effectiveOffset).replace(/<[^>]+>/g, "")}` : ""})`
            : "منذ البداية (لا يوجد تغيير زيت سابق)"
          : "كامل سجل الأدوار";
    const costPerHourText = (totalHours > 0 ? costPerHour : 0).toLocaleString("en-US", {
      minimumFractionDigits: (totalHours > 0 ? costPerHour : 0) % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2
    });
    rateInfo.textContent =
      `${periodLabel} • تكلفة الساعة الواحدة من الزيت: ${costPerHourText} ${state.settings.currency}.`;
  }

  previewBody.innerHTML = rowsData
    .map((r) => {
      const pct = totalHours > 0 ? Math.round((r.hours / totalHours) * 10000) / 100 : 0;
      const shareCost = totalHours > 0 ? Math.round(((r.hours / totalHours) * amount) * 100) / 100 : 0;

      return `
        <tr>
          <td><strong>${escapeHtml(r.partner.name)}</strong></td>
          <td>${formatHours(r.hours)}</td>
          <td><span class="currency-nowrap">${pct}%</span></td>
          <td class="text-danger"><strong>${formatMoney(shareCost)}</strong></td>
        </tr>
      `;
    })
    .join("");
}

function renderExpenseOilPreview() {
  const amount = Math.max(0, parseFloat(document.getElementById("expenseAmount")?.value) || 0);
  const { mode, fromDate, toDate, fromHoursOffset } = getExpenseOilPeriodBounds();
  renderOilPreviewTable(
    "expenseOilPreviewBody",
    "expenseOilTotalHoursBadge",
    "expenseOilRateInfo",
    amount,
    mode,
    fromDate,
    toDate,
    fromHoursOffset
  );
}

function distributeOilCostToPartners({
  amount,
  mode,
  fromDate,
  toDate,
  fromHoursOffset = 0,
  oilDate,
  notes,
  chargeTarget,
  source
}) {
  const rawItems = state.partners.map((p) => ({
    partner: p,
    rawHours: calculatePartnerHoursForOil(p.id, fromDate, toDate)
  }));
  const rawTotalHours = Math.round(rawItems.reduce((sum, it) => sum + it.rawHours, 0) * 100) / 100;
  const effectiveOffset =
    mode === "since_last_oil" ? Math.min(rawTotalHours, Math.max(0, Number(fromHoursOffset) || 0)) : 0;

  const items = rawItems.map((it) => {
    const hours =
      rawTotalHours > 0 && effectiveOffset > 0
        ? Math.max(0, Math.round((it.rawHours - (it.rawHours / rawTotalHours) * effectiveOffset) * 100) / 100)
        : it.rawHours;
    return { partner: it.partner, hours };
  });

  const totalHours = Math.round(items.reduce((sum, it) => sum + it.hours, 0) * 100) / 100;

  if (totalHours <= 0) {
    return { ok: false, error: "لا توجد ساعات تشغيل مسجلة للشركاء في الفترة المحددة لتوزيع التكلفة عليها." };
  }

  let lastOilHoursInput = 0;
  if (mode === "since_last_oil" && isOperator()) {
    const plainTotalHours = formatHours(totalHours).replace(/<[^>]+>/g, "");
    const entered = prompt(
      `أدخل رقم ساعة عدّاد تغيير الزيت الحالية (إجمالي الساعات المحتسبة حالياً: ${plainTotalHours}):`,
      String(totalHours)
    );
    if (entered !== null && entered.trim() !== "") {
      const parsed = parseHoursInputToDecimal(entered);
      if (parsed >= 0) {
        lastOilHoursInput = parsed;
      }
    }
  }

  const oilLogId = "oil-" + Date.now();
  const nowTime = new Date().toTimeString().slice(0, 5);
  const costPerHour = Math.round((amount / totalHours) * 100) / 100;
  let distributedSum = 0;

  items.forEach((it, index) => {
    if (it.hours <= 0) return;

    let partnerShare = 0;
    if (index === items.length - 1) {
      partnerShare = Math.max(0, Math.round((amount - distributedSum) * 100) / 100);
    } else {
      partnerShare = Math.round(((it.hours / totalHours) * amount) * 100) / 100;
      distributedSum += partnerShare;
    }

    if (partnerShare <= 0) return;

    const pHrsPlain = formatHours(it.hours).replace(/<[^>]+>/g, "");
    const tHrsPlain = formatHours(totalHours).replace(/<[^>]+>/g, "");
    const desc = `تغيير زيت (${pHrsPlain} من ${tHrsPlain})${notes ? " - " + notes : ""}`;

    if (chargeTarget === "payout_oil") {
      state.payouts.unshift({
        id: "po-oil-" + Date.now() + "-" + index,
        oilLogId,
        partnerId: it.partner.id,
        date: oilDate,
        amount: partnerShare,
        notes: desc
      });
    } else {
      state.expenses.unshift({
        id: "ex-oil-" + Date.now() + "-" + index,
        oilLogId,
        date: oilDate,
        time: nowTime,
        category: "زيوت ومستلزمات",
        partnerId: it.partner.id,
        source: source || "operating",
        amount: partnerShare,
        notes: desc
      });
    }
  });

  const lastOilPlain = formatHours(lastOilHoursInput).replace(/<[^>]+>/g, "");
  const periodDesc =
    mode === "custom_range"
      ? `${fromDate || "البداية"} إلى ${toDate || "اليوم"}`
      : mode === "since_last_oil"
        ? fromDate
          ? `منذ ${fromDate}${lastOilHoursInput > 0 ? ` (${lastOilPlain})` : ""}`
          : "منذ البداية"
        : "كامل السجل";

  state.oilChangeLogs.unshift({
    id: oilLogId,
    date: oilDate,
    periodText: periodDesc,
    totalHours,
    lastOilHours: lastOilHoursInput,
    costPerHour,
    totalAmount: amount,
    chargeTarget,
    notes: notes || "توزيع حسب الساعات"
  });

  return { ok: true };
}

function handleExpenseSubmit(e) {
  e.preventDefault();
  if (!isOperator()) {
    showMessage("صلاحية الإدخال متاحة للمشغّل فقط.", "error");
    return;
  }
  const amount = parseFloat(document.getElementById("expenseAmount").value) || 0;
  if (amount <= 0) {
    showMessage("يرجى إدخال مبلغ مصروف صحيح.", "error");
    return;
  }

  const category = document.getElementById("expenseCategory").value;
  const distributeByHours =
    category === "زيوت ومستلزمات" &&
    document.getElementById("expenseDistributeByHours")?.checked;
  const expDate = document.getElementById("expenseDate").value || todayISO();
  const source = document.getElementById("expenseSource").value;
  const notes = document.getElementById("expenseNotes").value.trim();
  const nowTime = new Date().toTimeString().slice(0, 5);

  if (distributeByHours) {
    const { mode, fromDate, toDate, fromHoursOffset } = getExpenseOilPeriodBounds();
    const chargeTarget = document.getElementById("expenseOilChargeTarget")?.value || "expense_oil";
    const res = distributeOilCostToPartners({
      amount,
      mode,
      fromDate,
      toDate,
      fromHoursOffset,
      oilDate: expDate,
      notes: notes || "توزيع من واجهة المصروفات",
      chargeTarget,
      source
    });

    if (!res.ok) {
      showMessage(res.error, "error");
      return;
    }

    saveState();
    e.target.reset();
    document.getElementById("expenseDate").value = todayISO();
    toggleExpenseOilDistribution();
    renderAll();
    showMessage("تم حفظ مصروف الزيت وتوزيعه تلقائياً على الشركاء بحسب الساعات.");
    return;
  }

  state.expenses.unshift({
    id: "ex-" + Date.now(),
    date: expDate,
    time: nowTime,
    category,
    partnerId: document.getElementById("expensePartner")?.value || "",
    source,
    amount,
    notes
  });

  saveState();
  e.target.reset();
  document.getElementById("expenseDate").value = todayISO();
  toggleExpenseOilDistribution();
  renderAll();
  showMessage("تم تسجيل المصروف بنجاح.");
}

function editExpenseEntry(id) {
  if (!isOperator()) {
    showMessage("التعديل متاح للمشغّل فقط.", "error");
    return;
  }
  const ex = state.expenses.find((item) => item.id === id);
  if (!ex) return;

  const newAmtStr = prompt("أدخل مبلغ المصروف الجديد:", String(ex.amount));
  if (newAmtStr === null) return;
  const newAmt = parseFloat(newAmtStr);
  if (Number.isNaN(newAmt) || newAmt <= 0) {
    showMessage("المبلغ غير صالح.", "error");
    return;
  }

  const newDate = prompt("أدخل التاريخ (YYYY-MM-DD):", ex.date || todayISO());
  if (newDate === null) return;

  const newNotes = prompt("أدخل البيان / الملاحظات:", ex.notes || "");
  if (newNotes === null) return;

  ex.amount = roundMoney2(newAmt);
  ex.date = newDate.trim() || ex.date;
  ex.notes = newNotes.trim();

  saveState();
  renderAll();
  showMessage("تم تحديث المصروف بنجاح.");
}

function deleteExpense(id) {
  if (!isOperator()) return;
  if (!confirm("هل تريد حذف هذا المصروف؟")) return;
  state.expenses = state.expenses.filter((ex) => ex.id !== id);
  saveState();
  renderAll();
  showMessage("تم حذف المصروف.");
}

function handleCustomerSubmit(e) {
  e.preventDefault();
  if (!isOperator()) return;
  const name = document.getElementById("customerName").value.trim();
  if (!name) {
    showMessage("يرجى إدخال اسم العميل.", "error");
    return;
  }

  state.customers.push({
    id: "cu-" + Date.now(),
    name,
    phone: document.getElementById("customerPhone").value.trim()
  });

  saveState();
  e.target.reset();
  renderAll();
  showMessage("تمت إضافة العميل بنجاح.");
}

function handlePaymentSubmit(e) {
  e.preventDefault();
  if (!isOperator()) return;
  const customerId = document.getElementById("paymentCustomer").value;
  const partnerId = document.getElementById("paymentPartner")?.value || "";
  const amount = parseFloat(document.getElementById("paymentAmount").value) || 0;
  if (!customerId || customerId === "c-cash" || amount <= 0) {
    showMessage("يرجى اختيار عميل آجل وإدخال مبلغ سداد صحيح.", "error");
    return;
  }

  state.payments.unshift({
    id: "pm-" + Date.now(),
    customerId,
    partnerId,
    date: document.getElementById("paymentDate").value || todayISO(),
    amount,
    notes: document.getElementById("paymentNotes").value.trim()
  });

  saveState();
  e.target.reset();
  document.getElementById("paymentDate").value = todayISO();
  renderAll();
  showMessage("تم تسجيل السداد بنجاح.");
}

function editPaymentEntry(id) {
  if (!isOperator()) {
    showMessage("التعديل متاح للمشغّل فقط.", "error");
    return;
  }
  const pm = state.payments.find((item) => item.id === id);
  if (!pm) return;

  const newAmtStr = prompt("أدخل مبلغ السند الجديد:", String(pm.amount));
  if (newAmtStr === null) return;
  const newAmt = parseFloat(newAmtStr);
  if (Number.isNaN(newAmt) || newAmt <= 0) {
    showMessage("المبلغ غير صالح.", "error");
    return;
  }

  const newDate = prompt("أدخل التاريخ (YYYY-MM-DD):", pm.date || todayISO());
  if (newDate === null) return;

  const newNotes = prompt("أدخل البيان / الملاحظات:", pm.notes || "");
  if (newNotes === null) return;

  pm.amount = roundMoney2(newAmt);
  pm.date = newDate.trim() || pm.date;
  pm.notes = newNotes.trim();

  saveState();
  renderAll();
  showMessage("تم تحديث سند القبض بنجاح.");
}

function deletePayment(id) {
  if (!isOperator()) return;
  if (!confirm("هل تريد حذف سند القبض هذا؟")) return;
  state.payments = state.payments.filter((p) => p.id !== id);
  saveState();
  renderAll();
  showMessage("تم حذف سند القبض وتحديث الأرصدة.");
}

function renderPaymentsTable() {
  const tbody = document.getElementById("paymentsTableBody");
  if (!tbody) return;

  const scopedPartnerId = getScopedPartnerId();
  const visiblePayments = isOperator()
    ? state.payments
    : scopedPartnerId
      ? state.payments.filter((p) => p.partnerId === scopedPartnerId)
      : [];

  tbody.innerHTML = visiblePayments.length
    ? visiblePayments
        .map((p) => {
          const cust = state.customers.find((c) => c.id === p.customerId);
          return `
        <tr>
          <td>${escapeHtml(p.date)}</td>
          <td>${escapeHtml(cust ? cust.name : "عميل محذوف")}</td>
          <td>${escapeHtml(getPartnerName(p.partnerId))}</td>
          <td>${escapeHtml(p.notes || "-")}</td>
          <td class="text-success">${formatMoney(p.amount)}</td>
          <td class="no-print">
            <div class="row-actions">
              <button class="btn btn-light btn-sm" onclick="editPaymentEntry('${p.id}')">تعديل</button>
              <button class="btn btn-danger btn-sm" onclick="deletePayment('${p.id}')">حذف</button>
            </div>
          </td>
        </tr>`;
        })
        .join("")
    : `<tr><td colspan="6">${!isOperator() && !scopedPartnerId ? "سجّل الدخول كشريك لعرض سنداتك." : "لا توجد سندات قبض مسجلة."}</td></tr>`;

  applyAllSingleFocusSections();
}

function getCustomerSummary(customerId) {
  const scopedPartnerId = getScopedPartnerId();
  const customerSales = state.sales.filter(
    (s) => s.customerId === customerId && (isOperator() || (scopedPartnerId && s.partnerId === scopedPartnerId))
  );
  const customerPayments = state.payments.filter(
    (p) => p.customerId === customerId && (isOperator() || (scopedPartnerId && p.partnerId === scopedPartnerId))
  );

  const totalPurchases = customerSales.reduce((acc, s) => acc + s.total, 0);
  const paidAtSale = customerSales.reduce((acc, s) => acc + s.paidAmount, 0);
  const extraPayments = customerPayments.reduce((acc, p) => acc + p.amount, 0);
  const totalPaid = paidAtSale + extraPayments;
  const remainingDebt = Math.max(0, totalPurchases - totalPaid);

  return { totalPurchases, totalPaid, remainingDebt, customerSales, customerPayments };
}

function openStatement(customerId) {
  const customer = state.customers.find((c) => c.id === customerId);
  if (!customer) return;

  const { totalPurchases, totalPaid, remainingDebt, customerSales, customerPayments } = getCustomerSummary(customerId);
  const rows = [];
  let totalHours = 0;

  customerSales.forEach((s) => {
    const hrs = extractSaleHours(s);
    if (hrs > 0) totalHours = roundMoney2(totalHours + hrs);
    rows.push({
      date: s.date,
      type: `بيع (${s.mode === "tanker" ? "وايت" : "ساعة"})`,
      partnerName: getPartnerName(s.partnerId),
      title: s.detailsText,
      notes: s.notes || "",
      hoursText: hrs > 0 ? formatHours(hrs) : "-",
      credit: s.paidAmount,
      debit: s.total,
      entryType: "sale",
      entryId: s.id
    });
  });

  customerPayments.forEach((p) => {
    rows.push({
      date: p.date,
      type: "سند قبض / سداد",
      partnerName: getPartnerName(p.partnerId),
      title: p.notes || "سداد من حساب عميل",
      notes: "",
      hoursText: "-",
      credit: p.amount,
      debit: 0,
      entryType: "payment",
      entryId: p.id
    });
  });

  rows.sort((a, b) => a.date.localeCompare(b.date));

  const metaEl = document.getElementById("statementMeta");
  const hoursBox = ensureStatementHoursBox("customerStatementHoursBox", metaEl);
  if (hoursBox) {
    hoursBox.innerHTML = renderStatementHoursCardHtml(
      totalHours,
      `عدد الحركات: ${rows.length}`,
      `<span class="${remainingDebt > 0 ? "text-warning" : "text-success"}">${formatMoney(remainingDebt)}</span>`
    );
  }

  document.getElementById("statementTitle").textContent = `كشف حساب: ${customer.name}`;
  if (metaEl) {
    metaEl.innerHTML =
      `${escapeHtml(state.settings.wellName)} • إجمالي المشتريات: ${formatMoney(totalPurchases)} • المدفوع: ${formatMoney(totalPaid)} • المتبقي: ${formatMoney(remainingDebt)}`;
  }

  const statementTable = document.getElementById("statementTableBody")?.closest("table");
  const headerRow = statementTable?.querySelector("thead tr");
  if (headerRow && headerRow.children.length === 7) {
    const thPartner = document.createElement("th");
    thPartner.textContent = "الشريك";
    headerRow.children[1].insertAdjacentElement("afterend", thPartner);
  }

  const tbody = document.getElementById("statementTableBody");
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="8">لا توجد حركات مسجلة لهذا العميل.</td></tr>`;
  } else {
    const rowsHtml = rows
      .map((r) => {
        const actionButtons =
          isOperator() && r.entryType === "sale"
            ? `<div class="row-actions no-print">
                <button type="button" class="btn btn-light btn-sm" onclick="editSaleEntry('${r.entryId}'); openStatement('${customerId}');">تعديل</button>
                <button type="button" class="btn btn-danger btn-sm" onclick="deleteSale('${r.entryId}'); openStatement('${customerId}');">حذف</button>
              </div>`
            : isOperator() && r.entryType === "payment"
              ? `<div class="row-actions no-print">
                  <button type="button" class="btn btn-light btn-sm" onclick="editPaymentEntry('${r.entryId}'); openStatement('${customerId}');">تعديل</button>
                  <button type="button" class="btn btn-danger btn-sm" onclick="deletePayment('${r.entryId}'); openStatement('${customerId}');">حذف</button>
                </div>`
              : "-";

        return `
      <tr>
        <td class="currency-nowrap">${escapeHtml(r.date)}</td>
        <td>${escapeHtml(r.type)}</td>
        <td><strong>${escapeHtml(r.partnerName)}</strong></td>
        <td>
          <div class="detail-stack">
            <div class="detail-line"><strong>${escapeHtml(r.title)}</strong></div>
            ${r.notes ? `<div class="detail-line">${escapeHtml(r.notes)}</div>` : ""}
          </div>
        </td>
        <td>${r.hoursText}</td>
        <td class="text-success">${r.credit ? formatMoney(r.credit) : "-"}</td>
        <td class="text-danger">${r.debit ? formatMoney(r.debit) : "-"}</td>
        <td class="no-print">${actionButtons}</td>
      </tr>`;
      })
      .join("");

    const totalRowHtml = `
      <tr class="statement-total-row">
        <td colspan="4">
          <div class="detail-stack">
            <div class="detail-line"><strong>الإجمالي الكلي</strong></div>
            <div class="detail-line"><strong>إجمالي المتبقي: <span class="${remainingDebt > 0 ? "text-warning" : "text-success"}">${formatMoney(remainingDebt)}</span></strong></div>
          </div>
        </td>
        <td><strong class="text-info">${formatHours(totalHours)}</strong></td>
        <td class="text-success"><strong>${formatMoney(totalPaid)}</strong></td>
        <td class="text-danger"><strong>${formatMoney(totalPurchases)}</strong></td>
        <td class="no-print">-</td>
      </tr>
    `;

    tbody.innerHTML = rowsHtml + totalRowHtml;
  }

  switchSubTab("customers", "statement");
}

function getPartnerMembers(partner) {
  if (!partner) return [];
  if (Array.isArray(partner.members) && partner.members.length > 0) {
    return partner.members.map((m) => ({
      name: String(m.name || "").trim(),
      sharePct: Number(m.sharePct) || 0
    }));
  }
  const rawName = String(partner.name || "").trim();
  const pct = Number(partner.sharePct) || 0;
  if (rawName.includes("+")) {
    const parts = rawName.split("+").map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1) {
      return parts.map((partText, idx) => {
        const matchPct = partText.match(/(\d+(?:\.\d+)?)\s*%/);
        const parsedPct = matchPct ? parseFloat(matchPct[1]) : null;
        return {
          name: partText.replace(/\(?\d+(?:\.\d+)?\s*%\)?/g, "").trim() || partText,
          sharePct:
            parsedPct !== null && !Number.isNaN(parsedPct)
              ? parsedPct
              : idx === 0
                ? pct
                : 0
        };
      });
    }
  }
  return [{ name: rawName, sharePct: pct }];
}

function editMergedMembersShares(partnerId) {
  if (!isOperator()) return;
  const partner = state.partners.find((p) => p.id === partnerId);
  if (!partner) return;

  const members = getPartnerMembers(partner);
  const updated = members.map((m) => {
    const val = prompt(`أدخل نسبة (${m.name}) داخل الحساب المدمج (%):`, String(m.sharePct));
    if (val === null) return null;
    const num = parseFloat(val);
    return {
      name: m.name,
      sharePct: Number.isNaN(num) ? m.sharePct : num
    };
  });

  if (updated.some((item) => item === null)) return;

  partner.members = updated;
  const total = updated.reduce((sum, item) => sum + (Number(item.sharePct) || 0), 0);
  if (total > 0) {
    partner.sharePct = Math.round(total * 100) / 100;
  }

  saveState();
  renderAll();
  showMessage("تم تحديث نسب الأعضاء داخل الحساب المدمج بنجاح.");
}

function handlePartnerSubmit(e) {
  e.preventDefault();
  if (!isOperator()) return;
  const name = document.getElementById("partnerName").value.trim();
  const sharePct = parseFloat(document.getElementById("partnerShare").value) || 0;
  if (!name || sharePct <= 0) {
    showMessage("يرجى إدخال اسم الشريك ونسبة صحيحة.", "error");
    return;
  }

  state.partners.push({
    id: "pa-" + Date.now(),
    name,
    sharePct,
    members: [{ name, sharePct }]
  });

  saveState();
  e.target.reset();
  renderAll();
  showMessage("تمت إضافة الشريك بنجاح.");
}

function editPartnerShare(id) {
  if (!isOperator()) return;
  const partner = state.partners.find((p) => p.id === id);
  if (!partner) return;

  const input = prompt(`أدخل النسبة الجديدة للشريك (${partner.name}):`, String(partner.sharePct));
  if (input === null) return;

  const newPct = parseFloat(input);
  if (Number.isNaN(newPct) || newPct <= 0 || newPct > 100) {
    showMessage("يرجى إدخال نسبة صحيحة بين 0 و 100.", "error");
    return;
  }

  partner.sharePct = newPct;
  if (!Array.isArray(partner.members) || partner.members.length <= 1) {
    partner.members = [{ name: partner.name, sharePct: newPct }];
  }
  saveState();
  renderAll();
  showMessage(`تم تحديث نسبة ${partner.name} إلى ${newPct}%.`);
}

function mergePartnersRecords(source, target) {
  const sourcePct = Number(source.sharePct) || 0;
  const targetPct = Number(target.sharePct) || 0;
  const combinedPct = Math.round((targetPct + sourcePct) * 100) / 100;

  const targetMembers = getPartnerMembers(target);
  const sourceMembers = getPartnerMembers(source);
  target.members = [...targetMembers, ...sourceMembers];
  target.sharePct = combinedPct;

  if (!target.name.includes(source.name)) {
    target.name = `${target.name} + ${source.name}`;
  }

  state.payouts.forEach((po) => {
    if (po.partnerId === source.id) po.partnerId = target.id;
  });
  state.sales.forEach((s) => {
    if (s.partnerId === source.id) s.partnerId = target.id;
  });
  state.expenses.forEach((ex) => {
    if (ex.partnerId === source.id) ex.partnerId = target.id;
  });
  state.payments.forEach((pm) => {
    if (pm.partnerId === source.id) pm.partnerId = target.id;
  });

  state.partners = state.partners.filter((p) => p.id !== source.id);
  saveState();
  renderAll();
  return combinedPct;
}

function mergePartnerWith(targetId) {
  if (!isOperator()) return;
  const target = state.partners.find((p) => p.id === targetId);
  if (!target) return;

  const candidates = state.partners.filter((p) => p.id !== targetId);
  if (!candidates.length) {
    showMessage("لا يوجد شريك آخر لدمجه.", "error");
    return;
  }

  const listText = candidates
    .map((p, idx) => `${idx + 1}. ${p.name} (${p.sharePct}%)`)
    .join("\n");

  const choice = prompt(
    `دمج نسبة (${target.name} - ${target.sharePct}%) مع شريك آخر:\nأدخل رقم الشريك المراد دمجه:\n${listText}`,
    "1"
  );
  if (choice === null) return;

  const idx = parseInt(choice.trim(), 10) - 1;
  const source = candidates[idx];
  if (!source) {
    showMessage("اختيار غير صالح للدمج.", "error");
    return;
  }

  const previewPct =
    Math.round(((Number(target.sharePct) || 0) + (Number(source.sharePct) || 0)) * 100) / 100;
  if (
    !confirm(
      `تأكيد دمج (${source.name} ${source.sharePct}%) في (${target.name} ${target.sharePct}%) لتصبح النسبة ${previewPct}%؟`
    )
  ) {
    return;
  }

  const combinedPct = mergePartnersRecords(source, target);
  showMessage(`تم دمج النسب لتصبح ${target.name} (${combinedPct}%).`);
}

function deletePartner(id) {
  if (!isOperator()) return;
  if (!confirm("هل تريد حذف هذا الشريك؟")) return;
  state.partners = state.partners.filter((p) => p.id !== id);
  saveState();
  renderAll();
  showMessage("تم حذف الشريك.");
}

function buildStatementSubjects() {
  const subjects = [];
  const scopedPartnerId = getScopedPartnerId();
  const visiblePartners = isOperator()
    ? state.partners
    : scopedPartnerId
      ? state.partners.filter((p) => p.id === scopedPartnerId)
      : [];

  visiblePartners.forEach((p) => {
    const members = getPartnerMembers(p);
    const isMergedGroup = members.length > 1 || String(p.name || "").includes("+");

    if (!isMergedGroup) {
      subjects.push({
        key: `partner:${p.id}`,
        label: `${p.name} (${Number(p.sharePct) || 0}%)`,
        titleName: p.name,
        displayPct: Number(p.sharePct) || 0,
        partnerId: p.id,
        memberName: p.name,
        weight: 1,
        fromMerged: false
      });
    } else {
      const totalGroupPct =
        members.reduce((sum, m) => sum + (Number(m.sharePct) || 0), 0) ||
        Number(p.sharePct) ||
        1;

      subjects.push({
        key: `group:${p.id}`,
        label: `حساب مدمج كامل: ${p.name} (${Number(p.sharePct) || 0}%)`,
        titleName: `${p.name} (الحساب المدمج)`,
        displayPct: Number(p.sharePct) || 0,
        partnerId: p.id,
        memberName: null,
        weight: 1,
        fromMerged: false
      });

      members.forEach((m, idx) => {
        const mPct = Number(m.sharePct) || 0;
        const relWeight = mPct > 0 ? mPct / totalGroupPct : 1 / members.length;
        subjects.push({
          key: `member:${p.id}:${idx}`,
          label: `${m.name} (${mPct}% ضمن ${p.name})`,
          titleName: m.name,
          displayPct: mPct,
          partnerId: p.id,
          memberName: m.name,
          weight: relWeight,
          fromMerged: true,
          groupName: p.name
        });
      });
    }
  });

  return subjects;
}

function computePartnerHoursBreakdown(partnerId, { weight = 1, fromDate = null, toDate = null } = {}) {
  const w = Number(weight) || 1;
  const days = buildDawerSchedule();
  const hoursByCycle = {};
  let grandTotalHours = 0;

  const addCycleHours = (dateStr, rawHours) => {
    if (!isDateWithinBounds(dateStr, fromDate, toDate)) return;
    const h = Math.max(0, Number(rawHours) || 0) * w;
    if (h <= 0) return;
    const dayInfo = getDawerDayForDate(dateStr, days);
    const cycleNum = dayInfo && dayInfo.cycleNumber >= 1 ? dayInfo.cycleNumber : 1;
    hoursByCycle[cycleNum] = (hoursByCycle[cycleNum] || 0) + h;
    grandTotalHours += h;
  };

  state.sales.forEach((s) => {
    if (s.partnerId === partnerId) {
      const sHrs = extractSaleHours(s);
      if (sHrs > 0) {
        addCycleHours(s.date, sHrs);
      }
    }
  });

  const cycles = Object.keys(hoursByCycle)
    .map((k) => Number(k))
    .sort((a, b) => a - b)
    .map((cycleNumber) => ({
      cycleNumber,
      hours: Math.round(hoursByCycle[cycleNumber] * 100) / 100
    }));

  return {
    cycles,
    grandTotalHours: Math.round(grandTotalHours * 100) / 100
  };
}

function getSubjectAccountData(subject) {
  const m = computeProfitMetrics("all", true);
  const partnerPool = Math.max(0, m.distributableProfit);
  const shareProfit = (partnerPool * (Number(subject.displayPct) || 0)) / 100;

  const partner = state.partners.find((p) => p.id === subject.partnerId);
  const weight = Number(subject.weight) || 1;
  const pctTag = subject.fromMerged
    ? ` [نسبته ${Math.round(weight * 10000) / 100}% من مدمج ${subject.groupName}]`
    : "";

  const hoursSummary = computePartnerHoursBreakdown(subject.partnerId, { weight });
  const days = buildDawerSchedule();
  const getRowCycleLabel = (dateStr) => formatCycleLabel(getDawerDayForDate(dateStr, days));

  const directSales = state.sales.filter((s) => s.partnerId === subject.partnerId);
  const directPayments = state.payments.filter((pm) => pm.partnerId === subject.partnerId);
  const directExpenses = state.expenses.filter((ex) => ex.partnerId === subject.partnerId);
  const directPayouts = state.payouts.filter((po) => po.partnerId === subject.partnerId);

  const totalSalesValue = roundMoney2(directSales.reduce((a, s) => a + (Number(s.total) || 0) * weight, 0));
  const totalCashCollected = roundMoney2(
    directSales.reduce((a, s) => a + (Number(s.paidAmount) || 0) * weight, 0) +
    directPayments.reduce((a, pm) => a + (Number(pm.amount) || 0) * weight, 0)
  );
  const totalRemainingCredit = Math.max(0, roundMoney2(totalSalesValue - totalCashCollected));
  const totalDirectExpenses = roundMoney2(directExpenses.reduce((a, ex) => a + (Number(ex.amount) || 0) * weight, 0));
  const withdrawn = roundMoney2(directPayouts.reduce((a, po) => a + (Number(po.amount) || 0) * weight, 0));

  const netDirectSales = roundMoney2(totalSalesValue - totalDirectExpenses - withdrawn);
  const netDirectCash = roundMoney2(totalCashCollected - totalDirectExpenses - withdrawn);
  const netProfitDue = roundMoney2(shareProfit - withdrawn);

  const rows = [];

  directSales.forEach((s) => {
    const cust = state.customers.find((c) => c.id === s.customerId);
    const saleTotal = roundMoney2((Number(s.total) || 0) * weight);
    const salePaid = roundMoney2((Number(s.paidAmount) || 0) * weight);
    const saleRem = Math.max(0, roundMoney2(saleTotal - salePaid));
    const saleHours = extractSaleHours(s) * weight;

    const paymentNote =
      saleRem > 0
        ? `إجمالي البيع: ${formatMoney(saleTotal)} • محصّل نقداً: ${formatMoney(salePaid)} • آجل متبقي: ${formatMoney(saleRem)}`
        : "مدفوع نقداً بالكامل";

    rows.push({
      date: s.date,
      cycleLabel: getRowCycleLabel(s.date),
      type: `بيع (${s.mode === "tanker" ? "وايت" : "ساعة"})`,
      title: `${cust ? cust.name + " - " : ""}${s.detailsText}`,
      subLine: `${paymentNote}${s.notes ? " • " + s.notes : ""}${pctTag}`,
      hoursText: saleHours > 0 ? formatHours(saleHours) : "-",
      credit: saleTotal,
      debit: 0,
      entryType: "sale",
      entryId: s.id
    });
  });

  directPayments.forEach((pm) => {
    const cust = state.customers.find((c) => c.id === pm.customerId);
    rows.push({
      date: pm.date,
      cycleLabel: getRowCycleLabel(pm.date),
      type: "سند قبض / سداد عميل",
      title: `${cust ? cust.name + " - " : ""}${pm.notes || "سداد من حساب عميل"}`,
      subLine: pctTag ? pctTag.trim() : "",
      hoursText: "-",
      credit: roundMoney2((Number(pm.amount) || 0) * weight),
      debit: 0,
      entryType: "payment",
      entryId: pm.id
    });
  });

  directExpenses.forEach((ex) => {
    rows.push({
      date: ex.date,
      cycleLabel: getRowCycleLabel(ex.date),
      type: `مصروف (${ex.category})`,
      title: ex.notes || ex.category,
      subLine: `[${ex.source === "reserve" ? "احتياطي الصيانة" : "تشغيلي"}]${pctTag}`,
      hoursText: "-",
      credit: 0,
      debit: roundMoney2((Number(ex.amount) || 0) * weight),
      entryType: "expense",
      entryId: ex.id
    });
  });

  directPayouts.forEach((po) => {
    rows.push({
      date: po.date,
      cycleLabel: getRowCycleLabel(po.date),
      type: "صرف أرباح / مسحوبات",
      title: po.notes || "صرف مستحقات للشريك",
      subLine: pctTag ? pctTag.trim() : "",
      hoursText: "-",
      credit: 0,
      debit: roundMoney2((Number(po.amount) || 0) * weight),
      entryType: "payout",
      entryId: po.id
    });
  });

  rows.sort((a, b) => a.date.localeCompare(b.date));

  return {
    partner,
    totalSalesValue,
    totalCashCollected,
    totalRemainingCredit,
    totalDirectExpenses,
    shareProfit,
    withdrawn,
    netDirectCash,
    netDirectSales,
    netProfitDue,
    totalWorkHours: hoursSummary.grandTotalHours,
    hoursByCycle: hoursSummary.cycles,
    rows
  };
}

function renderPartnerStatement(selectedKeyOrPartnerId = null) {
  const selectEl = document.getElementById("partnerStatementSelect");
  const titleEl = document.getElementById("partnerStatementTitle");
  const metaEl = document.getElementById("partnerStatementMeta");
  const tbody = document.getElementById("partnerStatementTableBody");

  const subjects = buildStatementSubjects();
  const hoursBox = ensureStatementHoursBox("partnerStatementHoursBox", metaEl);

  if (!subjects.length) {
    if (selectEl) selectEl.innerHTML = `<option value="">-- لا يوجد حساب متاح --</option>`;
    if (titleEl) titleEl.textContent = "كشف حساب شريك";
    if (metaEl) {
      metaEl.textContent = !isOperator()
        ? "الحساب مقفل: اضغط على (دخول شريك) في الأعلى لعرض كشف حسابك الخاص فقط."
        : "لا يوجد شركاء مسجلون لعرض كشف حساب.";
    }
    if (hoursBox) hoursBox.innerHTML = "";
    if (tbody) tbody.innerHTML = `<tr><td colspan="8">لا توجد بيانات متاحة.</td></tr>`;
    return;
  }

  let resolvedKey = null;
  if (selectedKeyOrPartnerId) {
    const directMatch = subjects.find((s) => s.key === selectedKeyOrPartnerId);
    if (directMatch) {
      resolvedKey = directMatch.key;
    } else {
      const byPartnerMatch = subjects.find((s) => s.partnerId === selectedKeyOrPartnerId);
      if (byPartnerMatch) resolvedKey = byPartnerMatch.key;
    }
  }

  if (!resolvedKey && selectEl && selectEl.value && subjects.some((s) => s.key === selectEl.value)) {
    resolvedKey = selectEl.value;
  }
  if (!resolvedKey) {
    resolvedKey = subjects[0].key;
  }

  if (selectEl) {
    selectEl.innerHTML = subjects
      .map((s) => `<option value="${s.key}">${escapeHtml(s.label)}</option>`)
      .join("");
    selectEl.value = resolvedKey;
  }

  const subject = subjects.find((s) => s.key === resolvedKey) || subjects[0];
  const data = getSubjectAccountData(subject);

  const cyclesText =
    Array.isArray(data.hoursByCycle) && data.hoursByCycle.length
      ? data.hoursByCycle
          .map((c) => `الدورة ${c.cycleNumber}: ${formatHours(c.hours).replace(/<[^>]+>/g, "")}`)
          .join(" | ")
      : "لا توجد ساعات تشغيل مسجلة";

  const isAccrual = state.settings.profitBasis === "accrual";
  const remainingTotal = roundMoney2(isAccrual ? data.netDirectSales : data.netDirectCash);
  const remainingCls = remainingTotal >= 0 ? "text-success" : "text-danger";

  if (hoursBox) {
    hoursBox.innerHTML = renderStatementHoursCardHtml(
      data.totalWorkHours,
      cyclesText,
      `<span class="${remainingCls}">${formatMoney(remainingTotal)}</span>`
    );
  }

  if (titleEl) {
    titleEl.textContent = `كشف حساب: ${subject.titleName} (${subject.displayPct}%)`;
  }
  if (metaEl) {
    const shareNote = subject.fromMerged
      ? ` (نسبته ${Math.round(subject.weight * 10000) / 100}% من المدمج)`
      : "";

    metaEl.innerHTML =
      `${escapeHtml(state.settings.wellName)}${escapeHtml(shareNote)} • إجمالي مبيعاته: ${formatMoney(data.totalSalesValue)} (محصّل: ${formatMoney(data.totalCashCollected)} | آجل متبقي: ${formatMoney(data.totalRemainingCredit)}) • مصروفاته: ${formatMoney(data.totalDirectExpenses)} • المسحوب: ${formatMoney(data.withdrawn)} • المتبقي النقدي: <strong class="${data.netDirectCash >= 0 ? "text-success" : "text-danger"}">${formatMoney(data.netDirectCash)}</strong> • المتبقي بالمبيعات: <strong class="${data.netDirectSales >= 0 ? "text-info" : "text-danger"}">${formatMoney(data.netDirectSales)}</strong> • حصة الربح (${subject.displayPct}%): ${formatMoney(data.shareProfit)} (المتبقي من الربح: ${formatMoney(data.netProfitDue)})`;
  }

  if (tbody) {
    if (!data.rows.length) {
      tbody.innerHTML = `<tr><td colspan="8">لا توجد حركات مسجلة لهذا الحساب حتى الآن.</td></tr>`;
    } else {
      const totalCredit = roundMoney2(data.rows.reduce((sum, r) => sum + (Number(r.credit) || 0), 0));
      const totalDebit = roundMoney2(data.rows.reduce((sum, r) => sum + (Number(r.debit) || 0), 0));

      const rowsHtml = data.rows
        .map((r) => {
          const actionBtns =
            isOperator() && r.entryType === "sale"
              ? `<div class="row-actions no-print">
                  <button type="button" class="btn btn-light btn-sm" onclick="editSaleEntry('${r.entryId}'); renderPartnerStatement('${resolvedKey}');">تعديل</button>
                  <button type="button" class="btn btn-danger btn-sm" onclick="deleteSale('${r.entryId}'); renderPartnerStatement('${resolvedKey}');">حذف</button>
                </div>`
              : isOperator() && r.entryType === "expense"
                ? `<div class="row-actions no-print">
                    <button type="button" class="btn btn-light btn-sm" onclick="editExpenseEntry('${r.entryId}'); renderPartnerStatement('${resolvedKey}');">تعديل</button>
                    <button type="button" class="btn btn-danger btn-sm" onclick="deleteExpense('${r.entryId}'); renderPartnerStatement('${resolvedKey}');">حذف</button>
                  </div>`
                : isOperator() && r.entryType === "payment"
                  ? `<div class="row-actions no-print">
                      <button type="button" class="btn btn-light btn-sm" onclick="editPaymentEntry('${r.entryId}'); renderPartnerStatement('${resolvedKey}');">تعديل</button>
                      <button type="button" class="btn btn-danger btn-sm" onclick="deletePayment('${r.entryId}'); renderPartnerStatement('${resolvedKey}');">حذف</button>
                    </div>`
                  : isOperator() && r.entryType === "payout"
                    ? `<div class="row-actions no-print">
                        <button type="button" class="btn btn-light btn-sm" onclick="editPayoutEntry('${r.entryId}'); renderPartnerStatement('${resolvedKey}');">تعديل</button>
                        <button type="button" class="btn btn-danger btn-sm" onclick="deletePayout('${r.entryId}'); renderPartnerStatement('${resolvedKey}');">حذف</button>
                      </div>`
                    : "-";

          return `
      <tr>
        <td class="currency-nowrap">${escapeHtml(r.date)}</td>
        <td>${escapeHtml(r.cycleLabel || "-")}</td>
        <td>${escapeHtml(r.type)}</td>
        <td>
          <div class="detail-stack">
            <div class="detail-line"><strong>${escapeHtml(r.title)}</strong></div>
            ${r.subLine ? `<div class="detail-line">${escapeHtml(r.subLine)}</div>` : ""}
          </div>
        </td>
        <td><strong>${r.hoursText || "-"}</strong></td>
        <td class="text-success">${r.credit ? formatMoney(r.credit) : "-"}</td>
        <td class="text-danger">${r.debit ? formatMoney(r.debit) : "-"}</td>
        <td class="no-print">${actionBtns}</td>
      </tr>`;
        })
        .join("");

      const totalRowHtml = `
        <tr class="statement-total-row">
          <td colspan="4">
            <div class="detail-stack">
              <div class="detail-line"><strong>الإجمالي الكلي</strong></div>
              <div class="detail-line"><strong>إجمالي المبلغ المتبقي (${isAccrual ? "بالمبيعات" : "نقداً"}): <span class="${remainingCls}">${formatMoney(remainingTotal)}</span></strong></div>
            </div>
          </td>
          <td><strong class="text-info">${formatHours(data.totalWorkHours)}</strong></td>
          <td class="text-success"><strong>${formatMoney(totalCredit)}</strong></td>
          <td class="text-danger"><strong>${formatMoney(totalDebit)}</strong></td>
          <td class="no-print">-</td>
        </tr>
      `;

      tbody.innerHTML = rowsHtml + totalRowHtml;
    }
  }
}

function openPartnerStatement(partnerIdOrKey) {
  renderPartnerStatement(partnerIdOrKey);
  switchSubTab("partners", "statement");
}

function handlePayoutSubmit(e) {
  e.preventDefault();
  if (!isOperator()) return;
  const partnerId = document.getElementById("payoutPartner").value;
  const amount = parseFloat(document.getElementById("payoutAmount").value) || 0;
  if (!partnerId || amount <= 0) {
    showMessage("يرجى اختيار الشريك وإدخال مبلغ صحيح.", "error");
    return;
  }

  state.payouts.unshift({
    id: "po-" + Date.now(),
    partnerId,
    date: document.getElementById("payoutDate").value || todayISO(),
    amount,
    notes: document.getElementById("payoutNotes").value.trim()
  });

  saveState();
  e.target.reset();
  document.getElementById("payoutDate").value = todayISO();
  renderAll();
  showMessage("تم تسجيل الصرف بنجاح.");
}

function editPayoutEntry(id) {
  if (!isOperator()) {
    showMessage("التعديل متاح للمشغّل فقط.", "error");
    return;
  }
  const po = state.payouts.find((item) => item.id === id);
  if (!po) return;

  const newAmtStr = prompt("أدخل مبلغ الصرف / السحب الجديد:", String(po.amount));
  if (newAmtStr === null) return;
  const newAmt = parseFloat(newAmtStr);
  if (Number.isNaN(newAmt) || newAmt <= 0) {
    showMessage("المبلغ غير صالح.", "error");
    return;
  }

  const newDate = prompt("أدخل التاريخ (YYYY-MM-DD):", po.date || todayISO());
  if (newDate === null) return;

  const newNotes = prompt("أدخل البيان / الملاحظات:", po.notes || "");
  if (newNotes === null) return;

  po.amount = roundMoney2(newAmt);
  po.date = newDate.trim() || po.date;
  po.notes = newNotes.trim();

  saveState();
  renderAll();
  showMessage("تم تحديث عملية الصرف بنجاح.");
}

function deletePayout(id) {
  if (!isOperator()) return;
  if (!confirm("هل تريد حذف عملية الصرف هذه؟")) return;
  state.payouts = state.payouts.filter((p) => p.id !== id);
  saveState();
  renderAll();
  showMessage("تم حذف عملية الصرف.");
}

function updateDawerStartDate(newDate) {
  if (!isOperator() || !newDate) return;
  state.settings.dawerStartDate = newDate;
  saveState();
  renderDawerSection();
}

function updateShiftHours() {
  if (!isOperator()) return;
  const startVal = document.getElementById("dayShiftStart")?.value;
  const endVal = document.getElementById("dayShiftEnd")?.value;
  if (startVal) state.settings.dayShiftStart = startVal;
  if (endVal) state.settings.dayShiftEnd = endVal;
  saveState();
  renderDawerSection();
}

function isDayShiftTime(timeStr) {
  if (!timeStr || !timeStr.includes(":")) return null;
  const [h, m] = timeStr.split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  const mins = h * 60 + m;

  const [sh, sm] = (state.settings.dayShiftStart || "06:00").split(":").map(Number);
  const [eh, em] = (state.settings.dayShiftEnd || "18:00").split(":").map(Number);
  const startMins = (sh || 6) * 60 + (sm || 0);
  const endMins = (eh || 18) * 60 + (em || 0);

  if (startMins < endMins) {
    return mins >= startMins && mins < endMins;
  }
  return mins >= startMins || mins < endMins;
}

function buildDefaultCycleFromShares() {
  if (!Array.isArray(state.partners) || state.partners.length === 0) {
    return [];
  }

  const validPartners = state.partners.filter((p) => (Number(p.sharePct) || 0) > 0);
  const pool = validPartners.length ? validPartners : state.partners;

  const totalPct = pool.reduce((sum, p) => sum + (Number(p.sharePct) || 0), 0);
  const totalCycleDays = 10;

  const allocations = pool.map((p) => {
    const pct = Number(p.sharePct) || 0;
    const exactDays = totalPct > 0 ? (pct / totalPct) * totalCycleDays : 0;
    const fullDays = Math.floor(exactDays);
    const fractionalDays = exactDays - fullDays;
    const halfUnitsFromFrac = Math.round(fractionalDays * 2);
    return {
      partnerId: p.id,
      fullDays,
      halfUnits: halfUnitsFromFrac,
      remainder: exactDays - (fullDays + halfUnitsFromFrac * 0.5)
    };
  });

  const calcTotalHalfs = () =>
    allocations.reduce((sum, a) => sum + a.fullDays * 2 + a.halfUnits, 0);

  let currentHalfs = calcTotalHalfs();
  const sortedByRem = [...allocations].sort((a, b) => b.remainder - a.remainder);

  let cursor = 0;
  while (currentHalfs < 20 && sortedByRem.length > 0) {
    sortedByRem[cursor % sortedByRem.length].halfUnits += 1;
    currentHalfs += 1;
    cursor += 1;
  }

  cursor = sortedByRem.length - 1;
  while (currentHalfs > 20 && allocations.length > 0) {
    const target = allocations.find((a) => a.halfUnits > 0) || allocations.find((a) => a.fullDays > 0);
    if (!target) break;
    if (target.halfUnits > 0) {
      target.halfUnits -= 1;
    } else if (target.fullDays > 0) {
      target.fullDays -= 1;
      target.halfUnits += 1;
    }
    currentHalfs = calcTotalHalfs();
    cursor -= 1;
  }

  const days = [];

  allocations.forEach((a) => {
    for (let i = 0; i < a.fullDays; i++) {
      if (days.length < totalCycleDays) {
        days.push({
          type: "full",
          dayPartnerId: a.partnerId,
          nightPartnerId: null
        });
      }
    }
  });

  const halfQueue = [];
  allocations.forEach((a) => {
    for (let i = 0; i < a.halfUnits; i++) {
      halfQueue.push(a.partnerId);
    }
  });

  while (halfQueue.length >= 2 && days.length < totalCycleDays) {
    const dId = halfQueue.shift();
    const nId = halfQueue.shift();
    if (dId === nId) {
      days.push({
        type: "full",
        dayPartnerId: dId,
        nightPartnerId: null
      });
    } else {
      days.push({
        type: "half",
        dayPartnerId: dId,
        nightPartnerId: nId
      });
    }
  }

  if (halfQueue.length === 1 && days.length < totalCycleDays) {
    const soloId = halfQueue.shift();
    days.push({
      type: "full",
      dayPartnerId: soloId,
      nightPartnerId: null
    });
  }

  while (days.length < totalCycleDays) {
    const fallback = pool[days.length % pool.length];
    days.push({
      type: "full",
      dayPartnerId: fallback.id,
      nightPartnerId: null
    });
  }

  return days.slice(0, totalCycleDays);
}

function getEffectiveCycleDays() {
  if (Array.isArray(state.dawerCycleDays) && state.dawerCycleDays.length > 0) {
    return state.dawerCycleDays.slice(0, 10);
  }
  return buildDefaultCycleFromShares();
}

function ensureCycleInitialized() {
  if (!Array.isArray(state.dawerCycleDays) || state.dawerCycleDays.length === 0) {
    state.dawerCycleDays = buildDefaultCycleFromShares();
  }
}

function resetDawerCycleFromShares() {
  if (!isOperator()) {
    showMessage("توليد الدورة متاح للمشغّل فقط.", "error");
    return;
  }

  if (!Array.isArray(state.partners) || state.partners.length === 0) {
    showMessage("أضف الشركاء ونسبهم أولاً قبل توليد الدورة.", "error");
    return;
  }

  state.dawerCycleDays = buildDefaultCycleFromShares();
  saveState();
  renderDawerSection();

  const sel = document.getElementById("cycleDaySelect");
  if (sel && state.dawerCycleDays.length > 0) {
    sel.value = "0";
    loadCycleDayEditor();
  }

  showMessage(`تم توليد ${state.dawerCycleDays.length} أيام للدورة من نسب الشركاء بتنسيق منظم.`);
}

function addDawerCycleDay() {
  if (!isOperator()) return;
  ensureCycleInitialized();
  const firstId = state.partners[0]?.id || "";
  const secondId = state.partners[1]?.id || firstId;
  state.dawerCycleDays.push({
    type: state.partners.length > 1 ? "half" : "full",
    dayPartnerId: firstId,
    nightPartnerId: secondId
  });
  saveState();
  const newIndex = state.dawerCycleDays.length - 1;
  renderDawerSection();
  const sel = document.getElementById("cycleDaySelect");
  if (sel) {
    sel.value = String(newIndex);
    loadCycleDayEditor();
  }
}

function removeSelectedCycleDay() {
  if (!isOperator()) return;
  ensureCycleInitialized();
  if (state.dawerCycleDays.length <= 1) {
    showMessage("يجب أن تحتوي الدورة على يوم واحد على الأقل.", "error");
    return;
  }
  const idx = parseInt(document.getElementById("cycleDaySelect")?.value || "0", 10);
  if (Number.isNaN(idx) || !state.dawerCycleDays[idx]) return;
  state.dawerCycleDays.splice(idx, 1);
  saveState();
  renderDawerSection();
  showMessage("تم حذف اليوم من الدورة.");
}

function moveDawerCycleDay(index, delta) {
  if (!isOperator()) return;
  ensureCycleInitialized();
  const targetIndex = index + delta;
  if (index < 0 || index >= state.dawerCycleDays.length) return;
  if (targetIndex < 0 || targetIndex >= state.dawerCycleDays.length) return;

  const temp = state.dawerCycleDays[targetIndex];
  state.dawerCycleDays[targetIndex] = state.dawerCycleDays[index];
  state.dawerCycleDays[index] = temp;

  saveState();
  renderDawerSection();
  const sel = document.getElementById("cycleDaySelect");
  if (sel) {
    sel.value = String(targetIndex);
    loadCycleDayEditor();
  }
}

function moveDawerCycleDayUp(index) {
  moveDawerCycleDay(index, -1);
}

function moveDawerCycleDayDown(index) {
  moveDawerCycleDay(index, 1);
}

function selectCycleDayForEdit(index) {
  const sel = document.getElementById("cycleDaySelect");
  if (!sel) return;
  sel.value = String(index);
  loadCycleDayEditor();
}

function toggleCycleDayTypeFields() {
  const type = document.getElementById("cycleDayType")?.value || "full";
  document.getElementById("cycleNightPartnerGroup")?.classList.toggle("hidden", type !== "half");
  saveCycleDayRole();
}

function loadCycleDayEditor() {
  ensureCycleInitialized();
  const sel = document.getElementById("cycleDaySelect");
  const typeSel = document.getElementById("cycleDayType");
  const daySel = document.getElementById("cycleDayPartner");
  const nightSel = document.getElementById("cycleNightPartner");
  const summaryEl = document.getElementById("cycleDaySummaryText");
  if (!sel || !typeSel || !daySel || !nightSel) return;

  const idx = Math.max(0, Math.min(state.dawerCycleDays.length - 1, parseInt(sel.value || "0", 10)));
  sel.value = String(idx);
  const item = state.dawerCycleDays[idx];
  if (!item) return;

  typeSel.value = item.type || "full";
  if (item.dayPartnerId) daySel.value = item.dayPartnerId;
  if (item.nightPartnerId) nightSel.value = item.nightPartnerId;
  document.getElementById("cycleNightPartnerGroup")?.classList.toggle("hidden", typeSel.value !== "half");

  const mappedDate = getDateForCycleDayIndex(idx);
  applyCycleDayDateToForms(mappedDate);

  const dName = state.partners.find((p) => p.id === item.dayPartnerId)?.name || "-";
  const nName = state.partners.find((p) => p.id === item.nightPartnerId)?.name || "-";
  if (summaryEl) {
    summaryEl.textContent =
      item.type === "half"
        ? `اليوم ${idx + 1} (${mappedDate}): نهار (${dName}) • ليل (${nName})`
        : `اليوم ${idx + 1} (${mappedDate}): يوم كامل (${dName})`;
  }
}

function saveCycleDayRole() {
  if (!isOperator()) return;
  ensureCycleInitialized();
  const idx = parseInt(document.getElementById("cycleDaySelect")?.value || "0", 10);
  const type = document.getElementById("cycleDayType")?.value || "full";
  const dayPartnerId = document.getElementById("cycleDayPartner")?.value || "";
  const nightPartnerId = document.getElementById("cycleNightPartner")?.value || "";

  if (Number.isNaN(idx) || !state.dawerCycleDays[idx] || !dayPartnerId) return;

  state.dawerCycleDays[idx] = {
    type,
    dayPartnerId,
    nightPartnerId: type === "half" ? nightPartnerId : null
  };

  saveState();
  loadCycleDayEditor();
  renderCycleDaysTable();
  renderDawerDaysAndSummary();
  renderDawerPartnerStatement();
}

function renderCycleDaysTable() {
  const tbody = document.getElementById("dawerCycleDaysListBody");
  if (!tbody) return;
  const days = getEffectiveCycleDays();
  if (!days.length) {
    tbody.innerHTML = `<tr><td colspan="3">لا توجد أيام في الدورة.</td></tr>`;
    return;
  }

  const currentCycleNumber = getCurrentCycleNumber();
  const isEvenCycle = currentCycleNumber % 2 === 0;

  tbody.innerHTML = days
    .map((d, idx) => {
      const pDay = state.partners.find((p) => p.id === d.dayPartnerId);
      const pNight = state.partners.find((p) => p.id === d.nightPartnerId);
      const mappedDate = getDateForCycleDayIndex(idx);

      const dayPerson = isEvenCycle ? (pNight || pDay) : pDay;
      const nightPerson = isEvenCycle ? pDay : pNight;

      const desc =
        d.type === "half" && dayPerson && nightPerson
          ? `<div class="detail-stack"><div class="detail-line">نهار: <strong>${escapeHtml(dayPerson.name)}</strong> <span class="currency-nowrap">(0.5)</span></div><div class="detail-line">ليل: <strong>${escapeHtml(nightPerson.name)}</strong> <span class="currency-nowrap">(0.5)</span></div></div>`
          : `يوم كامل: <strong>${escapeHtml(dayPerson ? dayPerson.name : "-")}</strong> <span class="currency-nowrap">(1.0)</span>`;

      const isFirst = idx === 0;
      const isLast = idx === days.length - 1;

      return `
        <tr>
          <td><strong>اليوم ${idx + 1}</strong> <span class="kpi-sub currency-nowrap">(${mappedDate})</span></td>
          <td>${desc}</td>
          <td class="no-print">
            <div class="row-actions">
              <button type="button" class="btn btn-light btn-sm" ${isFirst ? "disabled" : ""} onclick="moveDawerCycleDayUp(${idx})" title="تحريك لأعلى">▲</button>
              <button type="button" class="btn btn-light btn-sm" ${isLast ? "disabled" : ""} onclick="moveDawerCycleDayDown(${idx})" title="تحريك لأسفل">▼</button>
              <button type="button" class="btn btn-light btn-sm" onclick="selectCycleDayForEdit(${idx})">تعديل</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

function buildDawerSchedule() {
  const rawDays = getEffectiveCycleDays();
  return rawDays.map((d) => {
    const pDay = state.partners.find((p) => p.id === d.dayPartnerId);
    const pNight = state.partners.find((p) => p.id === d.nightPartnerId);

    if (d.type === "half" && pDay && pNight) {
      return {
        isShared: true,
        labelOdd: `${pDay.name} / ${pNight.name}`,
        labelEven: `${pNight.name} / ${pDay.name}`,
        allocationsOdd: [
          { partnerId: pDay.id, shift: "day", weight: 0.5 },
          { partnerId: pNight.id, shift: "night", weight: 0.5 }
        ],
        allocationsEven: [
          { partnerId: pNight.id, shift: "day", weight: 0.5 },
          { partnerId: pDay.id, shift: "night", weight: 0.5 }
        ]
      };
    }

    const solo = pDay || pNight || state.partners[0];
    const soloName = solo ? solo.name : "-";
    const soloId = solo ? solo.id : "";
    return {
      isShared: false,
      labelOdd: soloName,
      labelEven: soloName,
      allocationsOdd: [{ partnerId: soloId, shift: "all", weight: 1 }],
      allocationsEven: [{ partnerId: soloId, shift: "all", weight: 1 }]
    };
  });
}

function getDawerDayForDate(dateStr, days) {
  if (!days.length) return null;
  const startStr = state.settings.dawerStartDate || todayISO();
  const diffDays = diffDaysBetweenISO(startStr, dateStr || todayISO());
  const cycleLen = days.length;
  const normalizedOffset = ((diffDays % cycleLen) + cycleLen) % cycleLen;
  const cycleNumber = Math.floor(diffDays / cycleLen) + 1;

  const isOddCycle = cycleNumber % 2 !== 0;
  const base = days[normalizedOffset];

  return {
    ...base,
    label: isOddCycle ? base.labelOdd : base.labelEven,
    allocations: isOddCycle ? base.allocationsOdd : base.allocationsEven,
    dayNumberInCycle: normalizedOffset + 1,
    cycleLen,
    cycleNumber
  };
}

function formatCompactPartnerDisplay(partnerId) {
  const fullName = getPartnerName(partnerId);
  if (!fullName || fullName === "-") return "-";
  return fullName.split("+")[0].trim() || fullName;
}

function resolveIntendedPartnerForDay(d, dayInfo, daySales, dayExpenses) {
  if (dayInfo && dayInfo.isShared && Array.isArray(dayInfo.allocations) && dayInfo.allocations.length > 1) {
    const dayAlloc = dayInfo.allocations.find((a) => a.shift === "day");
    const nightAlloc = dayInfo.allocations.find((a) => a.shift === "night");
    const dayName = dayAlloc ? escapeHtml(formatCompactPartnerDisplay(dayAlloc.partnerId)) : "-";
    const nightName = nightAlloc ? escapeHtml(formatCompactPartnerDisplay(nightAlloc.partnerId)) : "-";
    return `<div class="detail-stack"><div class="detail-line">نهار: ${dayName}</div><div class="detail-line">ليل: ${nightName}</div></div>`;
  }

  if (dayInfo && Array.isArray(dayInfo.allocations) && dayInfo.allocations.length === 1) {
    return escapeHtml(formatCompactPartnerDisplay(dayInfo.allocations[0].partnerId));
  }

  const activePartnerIds = [];
  [...daySales, ...dayExpenses].forEach((it) => {
    if (
      it.partnerId &&
      state.partners.some((p) => p.id === it.partnerId) &&
      !activePartnerIds.includes(it.partnerId)
    ) {
      activePartnerIds.push(it.partnerId);
    }
  });

  if (activePartnerIds.length > 1) {
    return escapeHtml(activePartnerIds.map((id) => formatCompactPartnerDisplay(id)).join(" / "));
  }

  if (activePartnerIds.length === 1) {
    return escapeHtml(formatCompactPartnerDisplay(activePartnerIds[0]));
  }

  return escapeHtml(dayInfo?.label ? formatCompactPartnerDisplay(dayInfo.allocations?.[0]?.partnerId) || dayInfo.label : "-");
}

function extractSaleHours(sale) {
  if (!sale) return 0;
  if (typeof sale.hoursWorked === "number" && !Number.isNaN(sale.hoursWorked) && sale.hoursWorked > 0) {
    return sale.hoursWorked;
  }
  const txt = String(sale.detailsText || "");
  const explicitHrsMatch = txt.match(/ساعات\s*:\s*(\d+(?:[.,]\d+)?)/);
  if (explicitHrsMatch) {
    return parseHoursInputToDecimal(explicitHrsMatch[1]);
  }
  if (sale.mode === "hour") {
    const colonMatch = txt.match(/(\d+):(\d{2})/);
    if (colonMatch) {
      const h = parseInt(colonMatch[1], 10) || 0;
      const m = parseInt(colonMatch[2], 10) || 0;
      return h + m / 60;
    }
    const numMatch = txt.match(/(\d+(?:\.\d+)?)\s*(?:ساعة|×)?/);
    if (numMatch) {
      const val = parseFloat(numMatch[1]);
      if (!Number.isNaN(val)) return val;
    }
    if (state.settings.defaultHourRate > 0 && sale.total > 0) {
      return sale.total / state.settings.defaultHourRate;
    }
  }
  return 0;
}

function getOilPeriodBounds() {
  return resolveOilPeriodBounds("oilPeriodMode", "oilPeriodFrom", "oilPeriodTo");
}

function isDateWithinBounds(dateStr, fromDate, toDate) {
  if (!dateStr) return false;
  if (fromDate && dateStr < fromDate) return false;
  if (toDate && dateStr > toDate) return false;
  return true;
}

function calculatePartnerHoursForOil(partnerId, fromDate, toDate) {
  return computePartnerHoursBreakdown(partnerId, { weight: 1, fromDate, toDate }).grandTotalHours;
}

function toggleOilCustomDates() {
  const mode = document.getElementById("oilPeriodMode")?.value || "since_last_oil";
  document.getElementById("oilCustomDatesRow")?.classList.toggle("hidden", mode !== "custom_range");
}

function renderOilHoursDistribution() {
  const amount = Math.max(0, parseFloat(document.getElementById("oilChangeAmount")?.value) || 0);
  const { mode, fromDate, toDate, fromHoursOffset } = getOilPeriodBounds();
  renderOilPreviewTable(
    "oilHoursPreviewBody",
    "oilTotalHoursBadge",
    "oilHoursRateInfo",
    amount,
    mode,
    fromDate,
    toDate,
    fromHoursOffset
  );
}

function applyOilCostByHours() {
  if (!isOperator()) {
    showMessage("صلاحية الترحيل متاحة للمشغّل فقط.", "error");
    return;
  }

  const amount = Math.max(0, parseFloat(document.getElementById("oilChangeAmount")?.value) || 0);
  if (amount <= 0) {
    showMessage("يرجى إدخال إجمالي تكلفة تغيير الزيت أولاً.", "error");
    return;
  }

  const { mode, fromDate, toDate, fromHoursOffset } = getOilPeriodBounds();
  const oilDate = document.getElementById("oilChangeDate")?.value || todayISO();
  const notes = (document.getElementById("oilChangeNotes")?.value || "").trim();
  const chargeTarget = document.getElementById("oilChargeTarget")?.value || "expense_oil";

  const res = distributeOilCostToPartners({
    amount,
    mode,
    fromDate,
    toDate,
    fromHoursOffset,
    oilDate,
    notes: notes || "توزيع حسب الساعات",
    chargeTarget,
    source: "operating"
  });

  if (!res.ok) {
    showMessage(res.error, "error");
    return;
  }

  saveState();
  document.getElementById("oilChangeAmount").value = "";
  document.getElementById("oilChangeNotes").value = "";
  renderAll();
  showMessage("تم توزيع تكلفة تغيير الزيت على الشركاء بحسب ساعات تشغيلهم وترحيلها بنجاح.");
}

function deleteOilChangeLog(oilLogId) {
  if (!isOperator()) {
    showMessage("الحذف متاح للمشغّل فقط.", "error");
    return;
  }
  const log = (state.oilChangeLogs || []).find((l) => l.id === oilLogId);
  if (!log) return;

  if (!confirm("هل تريد حذف سجل عملية تغيير الزيت هذه؟")) return;

  const removeLinked = confirm("هل تريد أيضاً حذف قيود المصروفات / الخصومات المرتبطة بهذا التوزيع تلقائياً؟");

  state.oilChangeLogs = (state.oilChangeLogs || []).filter((l) => l.id !== oilLogId);

  if (removeLinked) {
    state.expenses = state.expenses.filter((ex) => ex.oilLogId !== oilLogId);
    state.payouts = state.payouts.filter((po) => po.oilLogId !== oilLogId);
  }

  saveState();
  renderAll();
  showMessage("تم حذف سجل عملية تغيير الزيت.");
}

function renderOilChangeLogs() {
  const tbody = document.getElementById("oilChangeLogsBody");
  if (!tbody) return;

  const logs = Array.isArray(state.oilChangeLogs) ? state.oilChangeLogs : [];
  if (!logs.length) {
    tbody.innerHTML = `<tr><td colspan="7">لا توجد عمليات تغيير زيت مسجلة بعد.</td></tr>`;
    return;
  }

  tbody.innerHTML = logs
    .map(
      (l) => `
      <tr>
        <td class="currency-nowrap">${escapeHtml(l.date)}</td>
        <td>${escapeHtml(l.periodText || "-")}</td>
        <td>${formatHours(l.totalHours)}</td>
        <td>${formatMoney(l.costPerHour)}</td>
        <td class="text-danger">${formatMoney(l.totalAmount)}</td>
        <td>${escapeHtml(l.notes || "-")}</td>
        <td class="no-print">
          <div class="row-actions">
            <button type="button" class="btn btn-danger btn-sm" onclick="deleteOilChangeLog('${l.id}')">حذف</button>
          </div>
        </td>
      </tr>
    `
    )
    .join("");
}

function getDawerPartnerStatementData(partnerId) {
  const days = buildDawerSchedule();
  const partner = state.partners.find((p) => p.id === partnerId);
  if (!partner) {
    return {
      partner: null,
      salesSum: 0,
      cashSum: 0,
      creditSum: 0,
      expensesSum: 0,
      payoutsSum: 0,
      netCash: 0,
      netSales: 0,
      totalHours: 0,
      rows: []
    };
  }

  const datesSet = new Set();
  state.sales.forEach((s) => s.date && datesSet.add(s.date));
  state.expenses.forEach((ex) => ex.date && datesSet.add(ex.date));
  state.payments.forEach((pm) => pm.date && datesSet.add(pm.date));
  state.payouts.forEach((po) => po.date && datesSet.add(po.date));

  const sortedDates = Array.from(datesSet).sort();
  const rows = [];

  let salesSum = 0;
  let cashSum = 0;
  let expensesSum = 0;
  let payoutsSum = 0;
  let totalHours = 0;

  sortedDates.forEach((d) => {
    const dayInfo = getDawerDayForDate(d, days);
    const cycleNumLabel = formatCycleLabel(dayInfo);
    const dayNumLabel = dayInfo ? `اليوم ${dayInfo.dayNumberInCycle}` : "-";

    const alloc = Array.isArray(dayInfo?.allocations)
      ? dayInfo.allocations.find((a) => a.partnerId === partnerId)
      : null;

    const daySales = state.sales.filter((s) => s.date === d);
    const dayExpenses = state.expenses.filter((ex) => ex.date === d);
    const dayPayments = state.payments.filter((pm) => pm.date === d && pm.partnerId === partnerId);

    const explicitSales = daySales.filter((s) => s.partnerId === partnerId);
    const unassignedSales = daySales.filter((s) => !s.partnerId);

    const explicitExp = dayExpenses.filter((ex) => ex.partnerId === partnerId);
    const unassignedExp = dayExpenses.filter((ex) => !ex.partnerId);

    let partnerDaySales = explicitSales.reduce((a, s) => a + (Number(s.total) || 0), 0);
    let partnerDayCash = explicitSales.reduce((a, s) => a + (Number(s.paidAmount) || 0), 0);
    let partnerDayExp = explicitExp.reduce((a, ex) => a + (Number(ex.amount) || 0), 0);
    let dayHours = explicitSales.reduce((acc, s) => acc + extractSaleHours(s), 0);

    if (dayInfo && !dayInfo.isShared && alloc) {
      partnerDaySales += unassignedSales.reduce((a, s) => a + (Number(s.total) || 0), 0);
      partnerDayCash += unassignedSales.reduce((a, s) => a + (Number(s.paidAmount) || 0), 0);
      partnerDayExp += unassignedExp.reduce((a, ex) => a + (Number(ex.amount) || 0), 0);
      dayHours += unassignedSales.reduce((acc, s) => acc + extractSaleHours(s), 0);
    } else if (dayInfo && dayInfo.isShared && alloc) {
      const splitVal = (items, getVal) => {
        let dayVal = 0;
        let nightVal = 0;
        let unshiftedVal = 0;
        items.forEach((it) => {
          const val = getVal(it);
          const flag = isDayShiftTime(it.time);
          if (flag === true) dayVal += val;
          else if (flag === false) nightVal += val;
          else unshiftedVal += val;
        });
        return alloc.shift === "night"
          ? nightVal + unshiftedVal * 0.5
          : dayVal + unshiftedVal * 0.5;
      };

      partnerDaySales += splitVal(unassignedSales, (s) => Number(s.total) || 0);
      partnerDayCash += splitVal(unassignedSales, (s) => Number(s.paidAmount) || 0);
      partnerDayExp += splitVal(unassignedExp, (ex) => Number(ex.amount) || 0);
      dayHours += splitVal(unassignedSales, (s) => extractSaleHours(s));
    }

    const dayPaymentCash = dayPayments.reduce((a, pm) => a + (Number(pm.amount) || 0), 0);
    partnerDayCash = roundMoney2(partnerDayCash + dayPaymentCash);
    partnerDaySales = roundMoney2(partnerDaySales);
    partnerDayExp = roundMoney2(partnerDayExp);
    dayHours = Math.round(dayHours * 100) / 100;

    if (partnerDaySales > 0 || partnerDayCash > 0 || partnerDayExp > 0 || dayHours > 0) {
      salesSum = roundMoney2(salesSum + partnerDaySales);
      cashSum = roundMoney2(cashSum + partnerDayCash);
      expensesSum = roundMoney2(expensesSum + partnerDayExp);
      totalHours = Math.round((totalHours + dayHours) * 100) / 100;

      const shiftNote = alloc
        ? alloc.shift === "day"
          ? "نهار (0.5)"
          : alloc.shift === "night"
            ? "ليل (0.5)"
            : "يوم كامل (1.0)"
        : "مسجل للشريك";

      const isAccrual = state.settings.profitBasis === "accrual";
      const dayNet = roundMoney2((isAccrual ? partnerDaySales : partnerDayCash) - partnerDayExp);
      const dayCreditBalance = Math.max(0, roundMoney2(partnerDaySales - partnerDayCash));

      const directSaleForDay = explicitSales[0];
      const directExpForDay = explicitExp[0];
      const actionMeta = directSaleForDay
        ? { entryType: "sale", entryId: directSaleForDay.id }
        : directExpForDay
          ? { entryType: "expense", entryId: directExpForDay.id }
          : { entryType: null, entryId: null };

      rows.push({
        date: d,
        cycleNumLabel,
        dayNumLabel,
        type: "حركة دور",
        shiftNote,
        partnerDaySales,
        partnerDayCash,
        dayCreditBalance,
        partnerDayExp,
        dayNetCash: dayNet,
        hours: dayHours,
        hoursText: dayHours > 0 ? formatHours(dayHours) : "-",
        credit: isAccrual ? partnerDaySales : partnerDayCash,
        debit: partnerDayExp,
        ...actionMeta
      });
    }

    const dayPayouts = state.payouts.filter((po) => po.date === d && po.partnerId === partnerId);
    dayPayouts.forEach((po) => {
      const amt = roundMoney2(po.amount);
      payoutsSum = roundMoney2(payoutsSum + amt);
      rows.push({
        date: d,
        cycleNumLabel,
        dayNumLabel,
        type: "صرف",
        shiftNote: "",
        payoutNotes: po.notes || "صرف مستحقات للشريك",
        hours: 0,
        hoursText: "-",
        credit: 0,
        debit: amt,
        entryType: "payout",
        entryId: po.id
      });
    });
  });

  const creditSum = Math.max(0, roundMoney2(salesSum - cashSum));
  const netCash = roundMoney2(cashSum - expensesSum - payoutsSum);
  const netSales = roundMoney2(salesSum - expensesSum - payoutsSum);

  return {
    partner,
    salesSum,
    cashSum,
    creditSum,
    expensesSum,
    payoutsSum,
    netCash,
    netSales,
    totalHours,
    rows
  };
}

function openDawerPartnerAccount(partnerId) {
  if (!partnerId) return;
  dawerQuickActionMode = "";
  showOnlyDetail("dawer-summary", "partner-statement");
  renderDawerPartnerStatement(partnerId);
  const selectEl = document.getElementById("dawerPartnerStatementSelect");
  if (selectEl) {
    selectEl.value = partnerId;
  }
  const statementCard =
    document.getElementById("dawerPartnerStatementCard") ||
    document.getElementById("dawerPartnerStatementTitle")?.closest(".card, section, div");
  if (statementCard) {
    statementCard.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function openDawerQuickAction(mode, partnerId) {
  if (!isOperator()) {
    showMessage("إضافة أو تعديل العمليات متاح للمشغّل فقط.", "error");
    return;
  }
  dawerQuickActionMode = dawerQuickActionMode === mode ? "" : mode;
  renderDawerPartnerStatement(partnerId);
}

function submitDawerQuickAction(e, partnerId) {
  e.preventDefault();
  if (!isOperator() || !partnerId) return;

  const dateVal = document.getElementById("dawerQuickDate")?.value || todayISO();
  const amountVal = parseFloat(document.getElementById("dawerQuickAmount")?.value) || 0;
  const notesVal = (document.getElementById("dawerQuickNotes")?.value || "").trim();

  if (amountVal <= 0) {
    showMessage("يرجى إدخال مبلغ صحيح أكبر من صفر.", "error");
    return;
  }

  if (dawerQuickActionMode === "sale") {
    const modeVal = document.getElementById("dawerQuickSaleMode")?.value || "tanker";
    const custVal = document.getElementById("dawerQuickCustomer")?.value || "c-cash";
    const payType = document.getElementById("dawerQuickPayType")?.value || "cash";
    const paidAmount = payType === "cash" ? amountVal : payType === "credit" ? 0 : amountVal;
    const remaining = Math.max(0, roundMoney2(amountVal - paidAmount));

    if (remaining > 0 && custVal === "c-cash") {
      showMessage("لا يمكن تسجيل بيع آجل على عميل نقدي مباشر.", "error");
      return;
    }

    state.sales.unshift({
      id: "s-" + Date.now(),
      date: dateVal,
      time: new Date().toTimeString().slice(0, 5),
      mode: modeVal,
      hoursWorked: modeVal === "hour" ? 1 : 0,
      customerId: custVal,
      partnerId,
      detailsText: notesVal || (modeVal === "tanker" ? "بيع وايت من كشف الدور" : "بيع بالساعة من كشف الدور"),
      total: amountVal,
      paidAmount,
      remaining,
      notes: notesVal
    });
    showMessage("تمت إضافة عملية البيع لحساب الشريك.");
  } else if (dawerQuickActionMode === "expense") {
    const catVal = document.getElementById("dawerQuickCategory")?.value || "تشغيلي";
    state.expenses.unshift({
      id: "ex-" + Date.now(),
      date: dateVal,
      time: new Date().toTimeString().slice(0, 5),
      category: catVal,
      partnerId,
      source: "operating",
      amount: amountVal,
      notes: notesVal || catVal
    });
    showMessage("تمت إضافة المصروف لحساب الشريك.");
  } else if (dawerQuickActionMode === "payout") {
    state.payouts.unshift({
      id: "po-" + Date.now(),
      partnerId,
      date: dateVal,
      amount: amountVal,
      notes: notesVal || "صرف / مسحوبات من كشف الدور"
    });
    showMessage("تم تسجيل الصرف لحساب الشريك.");
  }

  dawerQuickActionMode = "";
  saveState();
  renderAll();
  renderDawerPartnerStatement(partnerId);
}

function editDawerEntry(entryType, entryId, partnerId) {
  if (!isOperator()) {
    showMessage("التعديل متاح للمشغّل فقط.", "error");
    return;
  }

  let item = null;
  if (entryType === "sale") item = state.sales.find((s) => s.id === entryId);
  else if (entryType === "expense") item = state.expenses.find((ex) => ex.id === entryId);
  else if (entryType === "payout") item = state.payouts.find((po) => po.id === entryId);

  if (!item) return;

  const currentAmt = entryType === "sale" ? item.total : item.amount;
  const newAmtStr = prompt("أدخل المبلغ الجديد:", String(currentAmt));
  if (newAmtStr === null) return;
  const newAmt = parseFloat(newAmtStr);
  if (Number.isNaN(newAmt) || newAmt <= 0) {
    showMessage("المبلغ غير صالح.", "error");
    return;
  }

  const newDate = prompt("أدخل التاريخ (YYYY-MM-DD):", item.date || todayISO());
  if (newDate === null) return;

  const newNotes = prompt("أدخل البيان / الملاحظات:", item.notes || item.detailsText || "");
  if (newNotes === null) return;

  item.date = newDate.trim() || item.date;
  item.notes = newNotes.trim();

  if (entryType === "sale") {
    const ratio = currentAmt > 0 ? newAmt / currentAmt : 1;
    item.total = roundMoney2(newAmt);
    item.paidAmount = roundMoney2(Math.min(item.total, (Number(item.paidAmount) || 0) * ratio));
    item.remaining = Math.max(0, roundMoney2(item.total - item.paidAmount));
    if (!item.notes) item.detailsText = item.detailsText || "عملية بيع معدّلة";
  } else {
    item.amount = roundMoney2(newAmt);
  }

  saveState();
  renderAll();
  renderDawerPartnerStatement(partnerId);
  showMessage("تم تحديث العملية بنجاح.");
}

function deleteDawerEntry(entryType, entryId, partnerId) {
  if (!isOperator()) {
    showMessage("الحذف متاح للمشغّل فقط.", "error");
    return;
  }
  if (!confirm("هل تريد حذف هذه العملية نهائياً؟")) return;

  if (entryType === "sale") {
    state.sales = state.sales.filter((s) => s.id !== entryId);
  } else if (entryType === "expense") {
    state.expenses = state.expenses.filter((ex) => ex.id !== entryId);
  } else if (entryType === "payout") {
    state.payouts = state.payouts.filter((po) => po.id !== entryId);
  }

  saveState();
  renderAll();
  renderDawerPartnerStatement(partnerId);
  showMessage("تم حذف العملية وتحديث الحساب.");
}

function renderDawerPartnerStatement(selectedPartnerId = null) {
  const selectEl = document.getElementById("dawerPartnerStatementSelect");
  const titleEl = document.getElementById("dawerPartnerStatementTitle");
  const metaEl = document.getElementById("dawerPartnerStatementMeta");
  const tbody = document.getElementById("dawerPartnerStatementTableBody");
  if (!titleEl || !metaEl || !tbody) return;

  const scopedPartnerId = getScopedPartnerId();
  const visiblePartners = isOperator()
    ? state.partners
    : scopedPartnerId
      ? state.partners.filter((p) => p.id === scopedPartnerId)
      : [];

  const totalBox = ensureStatementHoursBox("dawerTotalHoursBox", metaEl);

  if (!visiblePartners.length) {
    if (selectEl) selectEl.innerHTML = `<option value="">-- لا يوجد شريك متاح --</option>`;
    titleEl.textContent = "كشف حساب شريك";
    metaEl.textContent = !isOperator()
      ? "الحساب مقفل: سجّل الدخول كشريك لعرض كشف أدوارك الخاص."
      : "لا يوجد شركاء مسجلون.";
    if (totalBox) totalBox.innerHTML = "";
    tbody.innerHTML = `<tr><td colspan="12">لا توجد بيانات متاحة.</td></tr>`;
    return;
  }

  let resolvedId = selectedPartnerId;
  if (!resolvedId && selectEl && selectEl.value && visiblePartners.some((p) => p.id === selectEl.value)) {
    resolvedId = selectEl.value;
  }
  if (!resolvedId || !visiblePartners.some((p) => p.id === resolvedId)) {
    resolvedId = visiblePartners[0].id;
  }

  if (selectEl) {
    selectEl.innerHTML = visiblePartners
      .map((p) => `<option value="${p.id}">الدخول إلى حساب: ${escapeHtml(p.name)}</option>`)
      .join("");
    selectEl.value = resolvedId;
    selectEl.classList.toggle("hidden", !isOperator() && Boolean(scopedPartnerId));
  }

  const data = getDawerPartnerStatementData(resolvedId);
  if (!data.partner) return;

  const rowsHoursSum = roundMoney2(
    data.rows.reduce((sum, r) => sum + (Number(r.hours) || 0), 0)
  );
  const displayedTotalHours = Math.max(data.totalHours || 0, rowsHoursSum);
  const isAccrual = state.settings.profitBasis === "accrual";
  const remainingAmount = roundMoney2(isAccrual ? data.netSales : data.netCash);
  const remainingCls = remainingAmount >= 0 ? "text-success" : "text-danger";
  const pendingCredit = roundMoney2(data.creditSum);

  titleEl.textContent = `كشف حساب الأدوار: ${data.partner.name}`;
  metaEl.innerHTML =
    `مبيعات الأدوار: ${formatMoney(data.salesSum)} • المحصّل: ${formatMoney(data.cashSum)} • آجل غير محصّل: <strong class="text-warning">${formatMoney(pendingCredit)}</strong> • المصروفات: ${formatMoney(data.expensesSum)} • المسحوبات: ${formatMoney(data.payoutsSum)} • المتبقي النقدي: <strong class="${data.netCash >= 0 ? "text-success" : "text-danger"}">${formatMoney(data.netCash)}</strong>`;

  if (totalBox) {
    totalBox.style.minWidth = "0";
    totalBox.innerHTML = `
      ${renderStatementHoursCardHtml(
        displayedTotalHours,
        `عدد الحركات: ${data.rows.length}`,
        `<span class="${remainingCls}">${formatMoney(remainingAmount)}</span>`
      )}
      <div class="dawer-hours-card" style="min-width:0;">
        <span class="dawer-hours-label">آجل غير محصّل (ذمم)</span>
        <strong class="dawer-hours-value text-warning">${formatMoney(pendingCredit)}</strong>
        <span class="dawer-hours-sub">${isAccrual ? "مدرج ضمن الاستحقاق" : "يُضاف عند سند القبض"}</span>
      </div>
    `;
  }

  let quickBox = document.getElementById("dawerPartnerQuickBox");
  if (!quickBox) {
    quickBox = document.createElement("div");
    quickBox.id = "dawerPartnerQuickBox";
    quickBox.className = "no-print";
    quickBox.style.margin = "10px 0";
    (totalBox || metaEl).insertAdjacentElement("afterend", quickBox);
  }

  const customerOpts = state.customers
    .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
    .join("");

  let formHtml = "";
  if (isOperator() && dawerQuickActionMode) {
    const modeTitle =
      dawerQuickActionMode === "sale"
        ? `إضافة بيع لحساب (${data.partner.name})`
        : dawerQuickActionMode === "expense"
          ? `إضافة مصروف لحساب (${data.partner.name})`
          : `تسجيل صرف / سحب لحساب (${data.partner.name})`;

    formHtml = `
      <form onsubmit="submitDawerQuickAction(event, '${resolvedId}')" style="margin-top:10px;padding:12px;border-radius:10px;border:1px solid var(--border,#cbd5e1);background:var(--card-bg,#fff);display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;align-items:end;">
        <div style="grid-column:1/-1;font-weight:700;">${escapeHtml(modeTitle)}</div>
        <div>
          <label style="font-size:0.8rem;">التاريخ</label>
          <input id="dawerQuickDate" type="date" value="${todayISO()}" required />
        </div>
        <div>
          <label style="font-size:0.8rem;">المبلغ (${escapeHtml(state.settings.currency)})</label>
          <input id="dawerQuickAmount" type="number" step="0.01" min="0.01" placeholder="0" required />
        </div>
        ${
          dawerQuickActionMode === "sale"
            ? `<div>
                <label style="font-size:0.8rem;">النوع</label>
                <select id="dawerQuickSaleMode">
                  <option value="tanker">وايت</option>
                  <option value="hour">ساعة</option>
                </select>
              </div>
              <div>
                <label style="font-size:0.8rem;">العميل</label>
                <select id="dawerQuickCustomer">${customerOpts}</select>
              </div>
              <div>
                <label style="font-size:0.8rem;">الدفع</label>
                <select id="dawerQuickPayType">
                  <option value="cash">نقدي</option>
                  <option value="credit">آجل</option>
                </select>
              </div>`
            : dawerQuickActionMode === "expense"
              ? `<div>
                  <label style="font-size:0.8rem;">البند</label>
                  <select id="dawerQuickCategory">
                    <option value="تشغيلي">تشغيلي</option>
                    <option value="زيوت ومستلزمات">زيوت ومستلزمات</option>
                    <option value="صيانة">صيانة</option>
                    <option value="أخرى">أخرى</option>
                  </select>
                </div>`
              : ""
        }
        <div style="grid-column:1/-2;">
          <label style="font-size:0.8rem;">البيان / الملاحظات</label>
          <input id="dawerQuickNotes" type="text" placeholder="تفاصيل العملية..." />
        </div>
        <div style="display:flex;gap:6px;">
          <button type="submit" class="btn btn-primary btn-sm">حفظ</button>
          <button type="button" class="btn btn-light btn-sm" onclick="openDawerQuickAction('', '${resolvedId}')">إلغاء</button>
        </div>
      </form>
    `;
  }

  quickBox.innerHTML = `
    ${
      isOperator()
        ? `<div class="actions-grid">
            <button type="button" class="btn btn-primary btn-sm" onclick="openDawerQuickAction('sale', '${resolvedId}')">+ بيع للشريك</button>
            <button type="button" class="btn btn-light btn-sm" onclick="openDawerQuickAction('expense', '${resolvedId}')">+ مصروف للشريك</button>
            <button type="button" class="btn btn-light btn-sm" onclick="openDawerQuickAction('payout', '${resolvedId}')">+ صرف / سحب للشريك</button>
          </div>`
        : ""
    }
    ${formHtml}
  `;

  if (!data.rows.length) {
    tbody.innerHTML = `<tr><td colspan="12">واقف</td></tr>`;
    return;
  }

  const rowsHtml = data.rows
    .map((r) => {
      const isCycleRow = r.type === "حركة دور";
      const rowSales = isCycleRow ? Number(r.partnerDaySales || 0) : 0;
      const rowCash = isCycleRow ? Number(r.partnerDayCash || 0) : 0;
      const rowCredit = isCycleRow ? Number(r.dayCreditBalance || 0) : 0;
      const rowExp = isCycleRow ? Number(r.partnerDayExp || 0) : Number(r.debit || 0);
      const rowNet = isCycleRow ? Number(r.dayNetCash || 0) : -Number(r.debit || 0);
      const netCls = rowNet < 0 ? "text-danger" : "text-success";
      const statementLabel = isCycleRow ? r.shiftNote : (r.payoutNotes || "-");

      return `
    <tr>
      <td class="currency-nowrap">${escapeHtml(r.date)}</td>
      <td>${escapeHtml(r.cycleNumLabel)}</td>
      <td>${escapeHtml(r.dayNumLabel)}</td>
      <td>${escapeHtml(r.type)}</td>
      <td>${escapeHtml(statementLabel)}</td>
      <td><strong>${r.hoursText || "-"}</strong></td>
      <td>${isCycleRow ? formatMoney(rowSales) : "-"}</td>
      <td class="text-success">${isCycleRow ? formatMoney(rowCash) : "-"}</td>
      <td class="${rowCredit > 0 ? "text-warning" : ""}">${isCycleRow ? formatMoney(rowCredit) : "-"}</td>
      <td class="text-danger">${rowExp > 0 ? formatMoney(rowExp) : formatMoney(0)}</td>
      <td class="${netCls}"><strong>${formatMoney(rowNet)}</strong></td>
      <td class="no-print">
        ${
          isOperator() && r.entryType && r.entryId
            ? `<div class="row-actions">
                <button type="button" class="btn btn-light btn-sm" onclick="editDawerEntry('${r.entryType}', '${r.entryId}', '${resolvedId}')">تعديل</button>
                <button type="button" class="btn btn-danger btn-sm" onclick="deleteDawerEntry('${r.entryType}', '${r.entryId}', '${resolvedId}')">حذف</button>
              </div>`
            : "-"
        }
      </td>
    </tr>`;
    })
    .join("");

  const totalRowHtml = `
    <tr class="statement-total-row">
      <td colspan="5"><strong>الإجمالي الكلي</strong></td>
      <td><strong class="text-info">${formatHours(displayedTotalHours)}</strong></td>
      <td><strong>${formatMoney(data.salesSum)}</strong></td>
      <td class="text-success"><strong>${formatMoney(data.cashSum)}</strong></td>
      <td class="text-warning"><strong>${formatMoney(pendingCredit)}</strong></td>
      <td class="text-danger"><strong>${formatMoney(roundMoney2(data.expensesSum + data.payoutsSum))}</strong></td>
      <td class="${remainingCls}"><strong>${formatMoney(remainingAmount)}</strong></td>
      <td class="no-print">-</td>
    </tr>
  `;

  tbody.innerHTML = rowsHtml + totalRowHtml;
}

function renderDawerDaysAndSummary() {
  const days = buildDawerSchedule();
  const ruleInfo = document.getElementById("dawerRuleInfo");
  const summaryBox = document.getElementById("dawerPartnersSummary");
  const tbody = document.getElementById("dawerDaysTableBody");
  const scopedPartnerId = getScopedPartnerId();

  if (!isOperator() && !scopedPartnerId) {
    if (ruleInfo) ruleInfo.textContent = "الحساب مقفل: سجّل الدخول كشريك لعرض جدول أدوارك الخاص فقط.";
    if (summaryBox) summaryBox.innerHTML = "";
    lastDawerStatsMap = {};
    renderSelectedDawerPartnerDetail("__ALL__");
    if (tbody) tbody.innerHTML = `<tr><td colspan="8">يرجى تسجيل الدخول كشريك.</td></tr>`;
    return;
  }

  if (!state.partners.length) {
    if (ruleInfo) ruleInfo.textContent = "أضف الشركاء أولاً من تبويب (الشركاء والأرباح) لتوزيع أيام الدورة.";
    if (summaryBox) summaryBox.innerHTML = "";
    lastDawerStatsMap = {};
    renderSelectedDawerPartnerDetail("__ALL__");
    if (tbody) tbody.innerHTML = `<tr><td colspan="8">لا يوجد شركاء مسجلون.</td></tr>`;
    return;
  }

  const totalCycleDays = days.length || 1;
  const currentCycleNumber = getCurrentCycleNumber();
  const cycleTypeLabel = currentCycleNumber % 2 === 0 ? "زوجية" : "فردية";

  if (ruleInfo) {
    ruleInfo.textContent =
      `بداية الأدوار: ${state.settings.dawerStartDate || todayISO()} • الدورة: ${totalCycleDays} أيام • الدورة الحالية: ${currentCycleNumber} (${cycleTypeLabel})`;
  }

  const startStr = state.settings.dawerStartDate || todayISO();
  const datesSet = new Set([startStr, todayISO()]);
  state.sales.forEach((s) => s.date && datesSet.add(s.date));
  state.expenses.forEach((ex) => ex.date && datesSet.add(ex.date));

  const fullVisibleDaysCount = currentCycleNumber * totalCycleDays;
  for (let i = 0; i < fullVisibleDaysCount; i++) {
    datesSet.add(addDaysToISODate(startStr, i));
  }

  const sortedDates = Array.from(datesSet).sort();
  const basis = document.getElementById("dawerBasis")?.value || "cash";

  const partnerTotals = {};
  state.partners.forEach((p) => {
    const pct = Number(p.sharePct) || 0;
    const withdrawn = state.payouts
      .filter((po) => po.partnerId === p.id)
      .reduce((acc, po) => acc + (Number(po.amount) || 0), 0);

    partnerTotals[p.id] = {
      id: p.id,
      name: p.name,
      sharePct: pct,
      daysCount: pct / 10,
      salesTotal: 0,
      cashTotal: 0,
      revenueTotal: 0,
      expensesTotal: 0,
      withdrawnTotal: withdrawn,
      netSales: 0,
      netCash: 0,
      dueTotal: 0,
      netDays: 0,
      hasActivity: false
    };
  });

  const dayRows = [];
  sortedDates.forEach((d) => {
    const dayInfo = getDawerDayForDate(d, days);
    const daySales = state.sales.filter((s) => s.date === d);
    const dayExpenses = state.expenses.filter((ex) => ex.date === d);

    const salesSum = daySales.reduce((a, s) => a + s.total, 0);
    const cashSum = daySales.reduce((a, s) => a + s.paidAmount, 0);
    const expSum = dayExpenses.reduce((a, ex) => a + ex.amount, 0);
    const netDay = (basis === "total" ? salesSum : cashSum) - expSum;
    const hasDayEntries = daySales.length > 0 || dayExpenses.length > 0;

    if (dayInfo && Array.isArray(dayInfo.allocations)) {
      dayInfo.allocations.forEach((alloc) => {
        if (alloc.partnerId && partnerTotals[alloc.partnerId]) {
          partnerTotals[alloc.partnerId].netDays += Number(alloc.weight) || 0;
          if (hasDayEntries) {
            partnerTotals[alloc.partnerId].hasActivity = true;
          }
        }
      });
    }

    const explicitSalesByPartner = {};
    const explicitCashByPartner = {};
    const explicitExpByPartner = {};

    daySales.forEach((s) => {
      if (s.partnerId && partnerTotals[s.partnerId]) {
        explicitSalesByPartner[s.partnerId] = (explicitSalesByPartner[s.partnerId] || 0) + (Number(s.total) || 0);
        explicitCashByPartner[s.partnerId] = (explicitCashByPartner[s.partnerId] || 0) + (Number(s.paidAmount) || 0);
        partnerTotals[s.partnerId].hasActivity = true;
      }
    });

    dayExpenses.forEach((ex) => {
      if (ex.partnerId && partnerTotals[ex.partnerId]) {
        explicitExpByPartner[ex.partnerId] = (explicitExpByPartner[ex.partnerId] || 0) + (Number(ex.amount) || 0);
        partnerTotals[ex.partnerId].hasActivity = true;
      }
    });

    Object.keys(partnerTotals).forEach((pid) => {
      const pSales = explicitSalesByPartner[pid] || 0;
      const pCash = explicitCashByPartner[pid] || 0;
      const pExp = explicitExpByPartner[pid] || 0;
      partnerTotals[pid].salesTotal += pSales;
      partnerTotals[pid].cashTotal += pCash;
      partnerTotals[pid].revenueTotal += basis === "total" ? pSales : pCash;
      partnerTotals[pid].expensesTotal += pExp;
    });

    const unassignedSalesList = daySales.filter((s) => !s.partnerId || !partnerTotals[s.partnerId]);
    const unassignedExpensesList = dayExpenses.filter((ex) => !ex.partnerId || !partnerTotals[ex.partnerId]);
    const unassignedSalesSum = unassignedSalesList.reduce((a, s) => a + (Number(s.total) || 0), 0);
    const unassignedCashSum = unassignedSalesList.reduce((a, s) => a + (Number(s.paidAmount) || 0), 0);
    const unassignedExpSum = unassignedExpensesList.reduce((a, ex) => a + (Number(ex.amount) || 0), 0);

    if (dayInfo && Array.isArray(dayInfo.allocations)) {
      if (!dayInfo.isShared) {
        const only = dayInfo.allocations[0];
        if (only && partnerTotals[only.partnerId]) {
          const uRev = basis === "total" ? unassignedSalesSum : unassignedCashSum;
          partnerTotals[only.partnerId].salesTotal += unassignedSalesSum;
          partnerTotals[only.partnerId].cashTotal += unassignedCashSum;
          partnerTotals[only.partnerId].revenueTotal += uRev;
          partnerTotals[only.partnerId].expensesTotal += unassignedExpSum;
        }
      } else {
        const dayAlloc = dayInfo.allocations.find((a) => a.shift === "day");
        const nightAlloc = dayInfo.allocations.find((a) => a.shift === "night");

        const splitByShift = (items, getVal) => {
          let dayVal = 0;
          let nightVal = 0;
          let unshiftedVal = 0;

          items.forEach((it) => {
            const val = getVal(it);
            const flag = isDayShiftTime(it.time);
            if (flag === true) dayVal += val;
            else if (flag === false) nightVal += val;
            else unshiftedVal += val;
          });

          return {
            forDay: dayVal + unshiftedVal * 0.5,
            forNight: nightVal + unshiftedVal * 0.5
          };
        };

        const salesSplit = splitByShift(unassignedSalesList, (s) => s.total);
        const cashSplit = splitByShift(unassignedSalesList, (s) => s.paidAmount);
        const expSplit = splitByShift(unassignedExpensesList, (ex) => ex.amount);

        if (dayAlloc && partnerTotals[dayAlloc.partnerId]) {
          const dRev = basis === "total" ? salesSplit.forDay : cashSplit.forDay;
          partnerTotals[dayAlloc.partnerId].salesTotal += salesSplit.forDay;
          partnerTotals[dayAlloc.partnerId].cashTotal += cashSplit.forDay;
          partnerTotals[dayAlloc.partnerId].revenueTotal += dRev;
          partnerTotals[dayAlloc.partnerId].expensesTotal += expSplit.forDay;
        }
        if (nightAlloc && partnerTotals[nightAlloc.partnerId]) {
          const nRev = basis === "total" ? salesSplit.forNight : cashSplit.forNight;
          partnerTotals[nightAlloc.partnerId].salesTotal += salesSplit.forNight;
          partnerTotals[nightAlloc.partnerId].cashTotal += cashSplit.forNight;
          partnerTotals[nightAlloc.partnerId].revenueTotal += nRev;
          partnerTotals[nightAlloc.partnerId].expensesTotal += expSplit.forNight;
        }
      }
    }

    const cycleNumBadge = formatCycleLabel(dayInfo);
    const dayNumBadge = dayInfo ? `اليوم ${dayInfo.dayNumberInCycle}` : "-";

    if (!isOperator() && scopedPartnerId) {
      const pSales = daySales.filter((s) => s.partnerId === scopedPartnerId);
      const pExpenses = dayExpenses.filter((ex) => ex.partnerId === scopedPartnerId);
      const isPartnerScheduled = (dayInfo?.allocations || []).some((a) => a.partnerId === scopedPartnerId);
      const pSalesSum = pSales.reduce((a, s) => a + s.total, 0);
      const pCashSum = pSales.reduce((a, s) => a + s.paidAmount, 0);
      const pExpSum = pExpenses.reduce((a, ex) => a + ex.amount, 0);
      const pNet = (basis === "total" ? pSalesSum : pCashSum) - pExpSum;
      const isStopped = pSales.length === 0 && pExpenses.length === 0 && (!isPartnerScheduled || d > todayISO());

      dayRows.push(`
        <tr>
          <td class="currency-nowrap">${escapeHtml(d)}</td>
          <td>${cycleNumBadge}</td>
          <td>${dayNumBadge}</td>
          <td><strong>${escapeHtml(getPartnerName(scopedPartnerId))}</strong> ${isStopped ? '<span class="text-warning">(واقف)</span>' : ""}</td>
          <td>${isStopped ? '<span class="text-warning">واقف</span>' : formatMoney(pSalesSum)}</td>
          <td class="${isStopped ? "text-warning" : "text-success"}">${isStopped ? "واقف" : formatMoney(pCashSum)}</td>
          <td class="${isStopped ? "text-warning" : "text-danger"}">${isStopped ? "واقف" : formatMoney(pExpSum)}</td>
          <td class="${isStopped ? "text-warning" : pNet >= 0 ? "text-info" : "text-danger"}">${isStopped ? "واقف" : formatMoney(pNet)}</td>
        </tr>
      `);
      return;
    }

    const ownerLabel = !hasDayEntries
      ? `${resolveIntendedPartnerForDay(d, dayInfo, daySales, dayExpenses)} <span class="text-warning">(واقف)</span>`
      : resolveIntendedPartnerForDay(d, dayInfo, daySales, dayExpenses);

    dayRows.push(`
      <tr>
        <td class="currency-nowrap">${escapeHtml(d)}</td>
        <td>${cycleNumBadge}</td>
        <td>${dayNumBadge}</td>
        <td><strong>${ownerLabel}</strong></td>
        <td>${!hasDayEntries ? '<span class="text-warning">واقف</span>' : formatMoney(salesSum)}</td>
        <td class="${!hasDayEntries ? "text-warning" : "text-success"}">${!hasDayEntries ? "واقف" : formatMoney(cashSum)}</td>
        <td class="${!hasDayEntries ? "text-warning" : "text-danger"}">${!hasDayEntries ? "واقف" : formatMoney(expSum)}</td>
        <td class="${!hasDayEntries ? "text-warning" : netDay >= 0 ? "text-info" : "text-danger"}">${!hasDayEntries ? "واقف" : formatMoney(netDay)}</td>
      </tr>
    `);
  });

  const statsMap = {};
  Object.values(partnerTotals).forEach((pt) => {
    const extraPayments = state.payments
      .filter((pm) => pm.partnerId === pt.id)
      .reduce((acc, pm) => acc + (Number(pm.amount) || 0), 0);
    pt.cashTotal = roundMoney2(pt.cashTotal + extraPayments);
    const netSales = roundMoney2(pt.salesTotal - pt.expensesTotal - pt.withdrawnTotal);
    const netCash = roundMoney2(pt.cashTotal - pt.expensesTotal - pt.withdrawnTotal);
    pt.netSales = netSales;
    pt.netCash = netCash;
    pt.dueTotal = basis === "total" ? netSales : netCash;

    statsMap[pt.name] = {
      sales: pt.salesTotal,
      cash: pt.cashTotal,
      expenses: pt.expensesTotal,
      net: pt.dueTotal
    };
  });

  lastDawerStatsMap = statsMap;

  const summaryList = isOperator()
    ? Object.values(partnerTotals)
    : scopedPartnerId
      ? Object.values(partnerTotals).filter((pt) => pt.id === scopedPartnerId)
      : [];

  if (summaryBox) {
    summaryBox.style.display = "grid";
    summaryBox.style.gridTemplateColumns = "repeat(auto-fit, minmax(220px, 1fr))";
    summaryBox.style.gap = "10px";

    summaryBox.innerHTML = summaryList.length
      ? summaryList
          .map((pt) => {
            const isPartnerStopped =
              !pt.hasActivity &&
              pt.salesTotal === 0 &&
              pt.cashTotal === 0 &&
              pt.expensesTotal === 0 &&
              pt.withdrawnTotal === 0;
            const creditRem = Math.max(0, roundMoney2(pt.salesTotal - pt.cashTotal));
            const safeName = String(pt.name || "").replace(/'/g, "\\'");

            return `
          <div class="mini-stat" style="display:flex;flex-direction:column;justify-content:space-between;gap:8px;padding:12px;border-radius:10px;border:1px solid var(--border,#cbd5e1);background:var(--card-bg,#fff);">
            <div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
                <button type="button" class="btn btn-light btn-sm" data-allow-partner="true" onclick="renderSelectedDawerPartnerDetail('${safeName}')">
                  <strong>${escapeHtml(pt.name)}</strong>
                </button>
                <span class="badge"><span class="currency-nowrap">${pt.netDays}</span> يوم</span>
              </div>
              ${
                isPartnerStopped
                  ? `<div class="text-warning" style="font-weight:700;padding:8px 0;">واقف</div>`
                  : `
              <div style="font-size:0.85rem;line-height:1.65;">
                <div>المبيعات: <strong>${formatMoney(pt.salesTotal)}</strong></div>
                <div>المحصّل: <strong class="text-success">${formatMoney(pt.cashTotal)}</strong></div>
                <div>آجل متبقي: <strong class="text-warning">${formatMoney(creditRem)}</strong></div>
                <div>المصاريف: <strong class="text-danger">${formatMoney(pt.expensesTotal)}</strong></div>
                <div>المسحوب: <strong class="text-warning">${formatMoney(pt.withdrawnTotal)}</strong></div>
                <div>صافي الدور (بالمحصّل): <strong class="${pt.netCash >= 0 ? "text-info" : "text-danger"}">${formatMoney(pt.netCash)}</strong></div>
              </div>`
              }
            </div>
            <div style="border-top:1px dashed var(--border,#cbd5e1);padding-top:8px;display:flex;justify-content:flex-end;align-items:center;gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-sm no-print" data-allow-partner="true" onclick="openDawerPartnerAccount('${pt.id}')">دخول للحساب</button>
            </div>
          </div>
        `;
          })
          .join("")
      : "";
  }

  if (tbody) {
    tbody.innerHTML = dayRows.length
      ? dayRows.reverse().join("")
      : `<tr><td colspan="8">واقف</td></tr>`;
  }

  applyAllSingleFocusSections();
}

function renderDawerSection() {
  renderDawerAccessBanner();

  const startInput = document.getElementById("dawerStartDate");
  if (startInput) {
    startInput.value = state.settings.dawerStartDate || todayISO();
  }
  const shiftStartInput = document.getElementById("dayShiftStart");
  const shiftEndInput = document.getElementById("dayShiftEnd");
  if (shiftStartInput) shiftStartInput.value = state.settings.dayShiftStart || "06:00";
  if (shiftEndInput) shiftEndInput.value = state.settings.dayShiftEnd || "18:00";

  const oilDateInput = document.getElementById("oilChangeDate");
  if (oilDateInput && !oilDateInput.value) {
    oilDateInput.value = todayISO();
  }

  ensureCycleInitialized();

  const daySel = document.getElementById("cycleDaySelect");
  const dayPartnerSel = document.getElementById("cycleDayPartner");
  const nightPartnerSel = document.getElementById("cycleNightPartner");

  const partnerOptions = state.partners.length
    ? state.partners.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${p.sharePct}%)</option>`).join("")
    : `<option value="">أضف شريكاً أولاً</option>`;

  if (dayPartnerSel) {
    const prevD = dayPartnerSel.value;
    dayPartnerSel.innerHTML = partnerOptions;
    if (prevD) dayPartnerSel.value = prevD;
  }
  if (nightPartnerSel) {
    const prevN = nightPartnerSel.value;
    nightPartnerSel.innerHTML = partnerOptions;
    if (prevN) nightPartnerSel.value = prevN;
  }

  if (daySel) {
    const prevIdx = Math.max(0, Math.min(state.dawerCycleDays.length - 1, parseInt(daySel.value || "0", 10)));
    daySel.innerHTML = state.dawerCycleDays
      .map((_, idx) => `<option value="${idx}">اليوم ${idx + 1} من ${state.dawerCycleDays.length}</option>`)
      .join("");
    daySel.value = String(prevIdx);
  }

  loadCycleDayEditor();
  renderCycleDaysTable();
  renderOilHoursDistribution();
  renderOilChangeLogs();
  populateDawerSaleSelects(false);
  renderDawerSalesTable();
  renderDawerDaysAndSummary();
  renderDawerPartnerStatement();
  toggleDawerProfitDistribution();
  setupDawerSummaryExclusiveDetails();
  applyAllSectionPairs(false);
  applyAllSingleFocusSections();
  forceDawerSubNavRowLayout();
  ensureDawerContentVisible();
}

function computeProfitMetrics(period = "all", forceGlobal = false) {
  const scopedPartnerId = forceGlobal ? "" : getScopedPartnerId();
  const useScoped = !isOperator() && !forceGlobal;

  const salesInPeriod = state.sales.filter(
    (s) => isInPeriod(s.date, period) && (!useScoped || (scopedPartnerId && s.partnerId === scopedPartnerId))
  );
  const paymentsInPeriod = state.payments.filter(
    (p) => isInPeriod(p.date, period) && (!useScoped || (scopedPartnerId && p.partnerId === scopedPartnerId))
  );
  const expensesInPeriod = state.expenses.filter(
    (ex) => isInPeriod(ex.date, period) && (!useScoped || (scopedPartnerId && ex.partnerId === scopedPartnerId))
  );

  const totalSales = salesInPeriod.reduce((a, s) => a + s.total, 0);
  const tankerSales = salesInPeriod.filter((s) => s.mode === "tanker").reduce((a, s) => a + s.total, 0);
  const hourSales = salesInPeriod.filter((s) => s.mode === "hour").reduce((a, s) => a + s.total, 0);

  const cashFromSales = salesInPeriod.reduce((a, s) => a + s.paidAmount, 0);
  const cashFromPayments = paymentsInPeriod.reduce((a, p) => a + p.amount, 0);
  const cashCollected = cashFromSales + cashFromPayments;

  const operatingExpenses = expensesInPeriod
    .filter((ex) => ex.source !== "reserve")
    .reduce((a, ex) => a + ex.amount, 0);
  const reserveExpenses = expensesInPeriod
    .filter((ex) => ex.source === "reserve")
    .reduce((a, ex) => a + ex.amount, 0);
  const totalExpenses = operatingExpenses + reserveExpenses;

  const grossProfit =
    state.settings.profitBasis === "accrual"
      ? totalSales - operatingExpenses
      : cashCollected - operatingExpenses;

  const reservePct = Math.max(0, Math.min(90, parseFloat(state.settings.reservePct) || 0));
  const reserveAllocation = grossProfit > 0 ? (grossProfit * reservePct) / 100 : 0;
  let distributableProfit = grossProfit - reserveAllocation;

  if (useScoped && scopedPartnerId) {
    const globalMetrics = computeProfitMetrics(period, true);
    const partnerObj = state.partners.find((p) => p.id === scopedPartnerId);
    const pct = Number(partnerObj?.sharePct) || 0;
    distributableProfit = (Math.max(0, globalMetrics.distributableProfit) * pct) / 100;
  }

  const allReserveAllocations = (() => {
    const allSalesCash = state.sales
      .filter((s) => !useScoped || (scopedPartnerId && s.partnerId === scopedPartnerId))
      .reduce((a, s) => a + s.paidAmount, 0);
    const allPaymentsCash = state.payments
      .filter((p) => !useScoped || (scopedPartnerId && p.partnerId === scopedPartnerId))
      .reduce((a, p) => a + p.amount, 0);
    const allSalesTotal = state.sales
      .filter((s) => !useScoped || (scopedPartnerId && s.partnerId === scopedPartnerId))
      .reduce((a, s) => a + s.total, 0);
    const allOpExp = state.expenses
      .filter((ex) => ex.source !== "reserve" && (!useScoped || (scopedPartnerId && ex.partnerId === scopedPartnerId)))
      .reduce((a, ex) => a + ex.amount, 0);
    const allBase = state.settings.profitBasis === "accrual" ? allSalesTotal : allSalesCash + allPaymentsCash;
    const allGross = allBase - allOpExp;
    return allGross > 0 ? (allGross * reservePct) / 100 : 0;
  })();

  const allReserveUsed = state.expenses
    .filter((ex) => ex.source === "reserve" && (!useScoped || (scopedPartnerId && ex.partnerId === scopedPartnerId)))
    .reduce((a, ex) => a + ex.amount, 0);
  const reserveBalance = allReserveAllocations - allReserveUsed;

  const totalDebts = state.customers.reduce((sum, c) => sum + getCustomerSummary(c.id).remainingDebt, 0);

  return {
    totalSales,
    tankerSales,
    hourSales,
    cashCollected,
    operatingExpenses,
    reserveExpenses,
    totalExpenses,
    reserveAllocation,
    distributableProfit,
    reserveBalance,
    totalDebts
  };
}

function renderDashboard() {
  isolateDashboardOnly();

  const scopedPartnerId = getScopedPartnerId();
  if (!isOperator() && !scopedPartnerId) {
    document.getElementById("kpiTotalSales").textContent = "مقفل";
    document.getElementById("kpiSalesBreakdown").textContent = "سجّل الدخول كشريك لعرض بياناتك";
    document.getElementById("kpiCashCollected").textContent = "مقفل";
    document.getElementById("kpiExpenses").textContent = "مقفل";
    document.getElementById("kpiDistributableProfit").textContent = "مقفل";
    document.getElementById("kpiReserveInfo").textContent = "مقفل";
    document.getElementById("kpiReserveBalance").textContent = "مقفل";
    document.getElementById("kpiTotalDebts").textContent = "مقفل";
    document.getElementById("recentActivityBody").innerHTML =
      `<tr><td colspan="6">الحساب مقفل: اضغط على (دخول شريك) في الأعلى لعرض أحدث عملياتك.</td></tr>`;
    isolateDashboardOnly();
    return;
  }

  const m = computeProfitMetrics(activePeriod);
  const profitLabelEl = document.getElementById("kpiProfitLabel");
  if (profitLabelEl) {
    profitLabelEl.textContent =
      !isOperator() && scopedPartnerId ? "نصيبك من صافي الربح" : "صافي الربح القابل للتوزيع";
  }

  document.getElementById("kpiTotalSales").innerHTML = formatMoney(m.totalSales);
  document.getElementById("kpiSalesBreakdown").innerHTML =
    `وايت: ${formatMoney(m.tankerSales)} | ساعة: ${formatMoney(m.hourSales)}`;
  document.getElementById("kpiCashCollected").innerHTML = formatMoney(m.cashCollected);
  document.getElementById("kpiExpenses").innerHTML = formatMoney(m.totalExpenses);
  document.getElementById("kpiDistributableProfit").innerHTML = formatMoney(m.distributableProfit);
  document.getElementById("kpiReserveInfo").innerHTML =
    `احتياطي الصيانة (${state.settings.reservePct}%): ${formatMoney(m.reserveAllocation)}`;
  document.getElementById("kpiReserveBalance").innerHTML = formatMoney(m.reserveBalance);
  document.getElementById("kpiTotalDebts").innerHTML = formatMoney(m.totalDebts);

  const activities = [];
  const canSeeSale = (s) => isOperator() || (scopedPartnerId && s.partnerId === scopedPartnerId);
  const canSeeExp = (ex) => isOperator() || (scopedPartnerId && ex.partnerId === scopedPartnerId);
  const canSeePay = (pm) => isOperator() || (scopedPartnerId && pm.partnerId === scopedPartnerId);

  state.sales.filter((s) => isInPeriod(s.date, activePeriod) && canSeeSale(s)).forEach((s) => {
    const cust = state.customers.find((c) => c.id === s.customerId);
    const hrs = extractSaleHours(s);
    activities.push({
      date: s.date,
      type: `بيع (${s.mode === "tanker" ? "وايت" : "ساعة"})`,
      desc: `${cust ? cust.name : ""} - ${s.detailsText}${s.notes ? " • " + s.notes : ""}`,
      partnerName: getPartnerName(s.partnerId),
      hoursText: hrs > 0 ? formatHours(hrs) : "-",
      amountHtml: `<span class="text-success">+${formatMoney(s.total)}</span>`
    });
  });

  state.expenses.filter((ex) => isInPeriod(ex.date, activePeriod) && canSeeExp(ex)).forEach((ex) => {
    activities.push({
      date: ex.date,
      type: `مصروف (${ex.category})`,
      desc: `${ex.notes || ex.category} [${ex.source === "reserve" ? "احتياطي" : "تشغيلي"}]`,
      partnerName: getPartnerName(ex.partnerId),
      hoursText: "-",
      amountHtml: `<span class="text-danger">-${formatMoney(ex.amount)}</span>`
    });
  });

  state.payments.filter((pm) => isInPeriod(pm.date, activePeriod) && canSeePay(pm)).forEach((pm) => {
    const cust = state.customers.find((c) => c.id === pm.customerId);
    activities.push({
      date: pm.date,
      type: "سند قبض",
      desc: `${cust ? cust.name : ""} - ${pm.notes || "سداد دين"}`,
      partnerName: getPartnerName(pm.partnerId),
      hoursText: "-",
      amountHtml: `<span class="text-success">+${formatMoney(pm.amount)}</span>`
    });
  });

  activities.sort((a, b) => b.date.localeCompare(a.date));
  const tbody = document.getElementById("recentActivityBody");
  tbody.innerHTML = activities.length
    ? activities
        .slice(0, 12)
        .map(
          (a) => `
        <tr>
          <td>${escapeHtml(a.date)}</td>
          <td>${escapeHtml(a.type)}</td>
          <td>${escapeHtml(a.desc)}</td>
          <td>${escapeHtml(a.partnerName)}</td>
          <td>${a.hoursText}</td>
          <td>${a.amountHtml}</td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="6">لا توجد حركات في هذه الفترة.</td></tr>`;

  isolateDashboardOnly();
}

function renderSalesTable() {
  const q = (document.getElementById("salesSearch")?.value || "").trim().toLowerCase();
  const tbody = document.getElementById("salesTableBody");
  const scopedPartnerId = getScopedPartnerId();

  if (!isOperator() && !scopedPartnerId) {
    tbody.innerHTML = `<tr><td colspan="9">الحساب مقفل: اضغط على (دخول شريك) في الأعلى لعرض مبيعاتك فقط.</td></tr>`;
    return;
  }

  const filtered = state.sales.filter((s) => {
    if (!isOperator() && s.partnerId !== scopedPartnerId) return false;
    const cust = state.customers.find((c) => c.id === s.customerId);
    const partnerLabel = getPartnerName(s.partnerId);
    const hay = `${s.date} ${cust ? cust.name : ""} ${partnerLabel} ${s.detailsText} ${s.notes || ""}`.toLowerCase();
    return !q || hay.includes(q);
  });

  tbody.innerHTML = filtered.length
    ? filtered
        .map((s) => {
          const cust = state.customers.find((c) => c.id === s.customerId);
          return `
        <tr>
          <td>${escapeHtml(s.date)}</td>
          <td>${s.mode === "tanker" ? "وايت" : "ساعة"}</td>
          <td>${escapeHtml(cust ? cust.name : "-")}</td>
          <td>${escapeHtml(getPartnerName(s.partnerId))}</td>
          <td>
            <div class="detail-stack">
              <div class="detail-line"><strong>${escapeHtml(s.detailsText)}</strong></div>
              ${s.notes ? `<div class="detail-line">${escapeHtml(s.notes)}</div>` : ""}
            </div>
          </td>
          <td>${formatMoney(s.total)}</td>
          <td class="text-success">${formatMoney(s.paidAmount)}</td>
          <td class="${s.remaining > 0 ? "text-warning" : ""}">${formatMoney(s.remaining)}</td>
          <td class="no-print">
            <div class="row-actions">
              <button class="btn btn-light btn-sm" onclick="editSaleEntry('${s.id}')">تعديل</button>
              <button class="btn btn-danger btn-sm" onclick="deleteSale('${s.id}')">حذف</button>
            </div>
          </td>
        </tr>`;
        })
        .join("")
    : `<tr><td colspan="9">لا توجد مبيعات مطابقة.</td></tr>`;
}

function renderExpensesTable() {
  const tbody = document.getElementById("expensesTableBody");
  const scopedPartnerId = getScopedPartnerId();

  if (!isOperator() && !scopedPartnerId) {
    tbody.innerHTML = `<tr><td colspan="7">الحساب مقفل: اضغط على (دخول شريك) في الأعلى لعرض مصروفاتك فقط.</td></tr>`;
    return;
  }

  const visibleExpenses = isOperator()
    ? state.expenses
    : state.expenses.filter((ex) => ex.partnerId === scopedPartnerId);

  tbody.innerHTML = visibleExpenses.length
    ? visibleExpenses
        .map(
          (ex) => `
        <tr>
          <td>${escapeHtml(ex.date)}</td>
          <td>${escapeHtml(ex.category)}</td>
          <td>${escapeHtml(getPartnerName(ex.partnerId))}</td>
          <td>${ex.source === "reserve" ? "احتياطي الصيانة" : "تشغيلي"}</td>
          <td>${escapeHtml(ex.notes || "-")}</td>
          <td class="text-danger">${formatMoney(ex.amount)}</td>
          <td class="no-print">
            <div class="row-actions">
              <button class="btn btn-light btn-sm" onclick="editExpenseEntry('${ex.id}')">تعديل</button>
              <button class="btn btn-danger btn-sm" onclick="deleteExpense('${ex.id}')">حذف</button>
            </div>
          </td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="7">لا توجد مصروفات مسجلة.</td></tr>`;
}

function renderCustomersAndPayments() {
  const scopedPartnerId = getScopedPartnerId();
  const visibleCustomers = isOperator()
    ? state.customers
    : scopedPartnerId
      ? state.customers.filter((c) => c.id !== "c-cash" && getCustomerSummary(c.id).customerSales.length > 0)
      : [];

  const selectHtml = visibleCustomers.length
    ? visibleCustomers
        .filter((c) => c.id !== "c-cash")
        .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
        .join("")
    : `<option value="">-- لا يوجد عملاء متاحون --</option>`;

  const saleCust = document.getElementById("saleCustomer");
  if (saleCust) {
    const allCustOpts = (isOperator() ? state.customers : visibleCustomers)
      .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
      .join("");
    saleCust.innerHTML = allCustOpts || `<option value="c-cash">عميل نقدي مباشر</option>`;
  }

  const payCust = document.getElementById("paymentCustomer");
  if (payCust) {
    payCust.innerHTML = selectHtml || `<option value="">-- أضف عميلاً آجلاً أولاً --</option>`;
  }

  const tbody = document.getElementById("customersTableBody");
  if (!isOperator() && !scopedPartnerId) {
    tbody.innerHTML = `<tr><td colspan="6">الحساب مقفل: اضغط على (دخول شريك) في الأعلى لعرض عملائك وديونك.</td></tr>`;
  } else {
    const listToShow = isOperator() ? state.customers : visibleCustomers;
    tbody.innerHTML = listToShow.length
      ? listToShow
          .map((c) => {
            const sum = getCustomerSummary(c.id);
            return `
          <tr>
            <td><strong>${escapeHtml(c.name)}</strong></td>
            <td>${escapeHtml(c.phone || "-")}</td>
            <td>${formatMoney(sum.totalPurchases)}</td>
            <td class="text-success">${formatMoney(sum.totalPaid)}</td>
            <td class="${sum.remainingDebt > 0 ? "text-warning" : "text-success"}"><strong>${formatMoney(sum.remainingDebt)}</strong></td>
            <td class="no-print"><button class="btn btn-light btn-sm" onclick="openStatement('${c.id}')">كشف حساب</button></td>
          </tr>`;
          })
          .join("")
      : `<tr><td colspan="6">لا توجد سجلات عملاء مرتبطة بحسابك حالياً.</td></tr>`;
  }

  renderPaymentsTable();
  applyAllSingleFocusSections();
}

function renderPartnersAndPayouts() {
  const m = computeProfitMetrics("all", true);
  const partnerPool = Math.max(0, m.distributableProfit);
  const totalPct = state.partners.reduce((a, p) => a + p.sharePct, 0);
  const isValidPct = Math.abs(totalPct - 100) < 0.01;
  const scopedPartnerId = getScopedPartnerId();

  const statusBadge = document.getElementById("sharesStatusBadge");
  if (statusBadge) {
    statusBadge.textContent = `مجموع النسب: ${totalPct}%`;
    statusBadge.className = `badge ${isValidPct ? "badge-ok" : "badge-warn"}`;
  }

  const hintEl = document.getElementById("profitDistributionHint");
  if (hintEl) {
    hintEl.innerHTML = !isOperator() && !scopedPartnerId
      ? "الحساب مقفل: اضغط على (دخول شريك) لعرض حصتك وأرباحك."
      : `صافي الربح القابل للتوزيع: <strong>${formatMoney(partnerPool)}</strong> (بعد خصم المصروفات التشغيلية واحتياطي الصيانة ${state.settings.reservePct}%).`;
  }

  const payoutSelect = document.getElementById("payoutPartner");
  if (payoutSelect) {
    payoutSelect.innerHTML = state.partners.length
      ? state.partners.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${p.sharePct}%)</option>`).join("")
      : `<option value="">-- أضف شريكاً أولاً --</option>`;
  }

  const tbody = document.getElementById("partnersTableBody");
  const visiblePartners = isOperator()
    ? state.partners
    : scopedPartnerId
      ? state.partners.filter((p) => p.id === scopedPartnerId)
      : [];

  if (!isOperator() && !scopedPartnerId) {
    tbody.innerHTML = `<tr><td colspan="7">الحساب مقفل: اضغط على (دخول شريك) في الأعلى لعرض بياناتك فقط.</td></tr>`;
  } else {
    tbody.innerHTML = visiblePartners.length
      ? visiblePartners
          .map((p) => {
            const shareProfit = (partnerPool * p.sharePct) / 100;
            const withdrawn = state.payouts
              .filter((po) => po.partnerId === p.id)
              .reduce((a, po) => a + po.amount, 0);
            const remaining = shareProfit - withdrawn;

            const directSales = state.sales.filter((s) => s.partnerId === p.id);
            const directPayments = state.payments.filter((pm) => pm.partnerId === p.id);
            const directExpenses = state.expenses.filter((ex) => ex.partnerId === p.id);

            const partnerSalesTotal = directSales.reduce((a, s) => a + (Number(s.total) || 0), 0);
            const partnerCashCollected =
              directSales.reduce((a, s) => a + (Number(s.paidAmount) || 0), 0) +
              directPayments.reduce((a, pm) => a + (Number(pm.amount) || 0), 0);
            const partnerCreditRemaining = Math.max(0, partnerSalesTotal - partnerCashCollected);
            const partnerDirectExpenses = directExpenses.reduce((a, ex) => a + (Number(ex.amount) || 0), 0);
            const partnerNetSales = partnerSalesTotal - partnerDirectExpenses - withdrawn;
            const partnerNetCash = partnerCashCollected - partnerDirectExpenses - withdrawn;

            const members = getPartnerMembers(p);
            const isMerged = members.length > 1 || String(p.name || "").includes("+");
            const membersBreakdownHtml = isMerged
              ? `<div class="detail-stack" style="margin-top:4px;">${members
                  .map((mem) => {
                    const mPct = Number(mem.sharePct) || 0;
                    const mProfit = (partnerPool * mPct) / 100;
                    return `<div class="detail-line">• <strong>${escapeHtml(mem.name)}</strong>: ${mPct}% <span class="text-info">(${formatMoney(mProfit)})</span></div>`;
                  })
                  .join("")}</div>`
              : "";

            return `
          <tr>
            <td>
              <strong>${escapeHtml(p.name)}</strong>
              ${membersBreakdownHtml}
            </td>
            <td>${p.sharePct}%</td>
            <td>
              <div class="detail-stack">
                <div class="detail-line">المبيعات: <strong>${formatMoney(partnerSalesTotal)}</strong> (محصّل: <span class="text-success">${formatMoney(partnerCashCollected)}</span> | آجل: <span class="text-warning">${formatMoney(partnerCreditRemaining)}</span>)</div>
                <div class="detail-line">مصروفاته: <strong class="text-danger">${formatMoney(partnerDirectExpenses)}</strong> • المسحوب: <strong class="text-warning">${formatMoney(withdrawn)}</strong></div>
                <div class="detail-line">المتبقي النقدي: <strong class="${partnerNetCash >= 0 ? "text-success" : "text-danger"}">${formatMoney(partnerNetCash)}</strong> • المتبقي بالمبيعات: <strong class="${partnerNetSales >= 0 ? "text-info" : "text-danger"}">${formatMoney(partnerNetSales)}</strong></div>
              </div>
            </td>
            <td>${formatMoney(shareProfit)}</td>
            <td class="text-warning">${formatMoney(withdrawn)}</td>
            <td class="${remaining >= 0 ? "text-success" : "text-danger"}"><strong>${formatMoney(remaining)}</strong></td>
            <td class="no-print">
              <div class="row-actions">
                <button class="btn btn-light btn-sm" onclick="openPartnerStatement('${p.id}')">كشف حساب</button>
                <button class="btn btn-light btn-sm" onclick="editPartnerShare('${p.id}')">تعديل النسبة</button>
                ${isMerged ? `<button class="btn btn-light btn-sm" onclick="editMergedMembersShares('${p.id}')">نسب الأعضاء</button>` : ""}
                <button class="btn btn-light btn-sm" onclick="mergePartnerWith('${p.id}')">دمج نسبة</button>
                <button class="btn btn-light btn-sm" onclick="configurePartnerAuthOptions('${p.id}')">طرق الدخول</button>
                <button class="btn btn-danger btn-sm" onclick="deletePartner('${p.id}')">حذف</button>
              </div>
            </td>
          </tr>`;
          })
          .join("")
      : `<tr><td colspan="7">لا يوجد شركاء مضافون بعد.</td></tr>`;
  }

  const payBody = document.getElementById("payoutsTableBody");
  const visiblePayouts = isOperator()
    ? state.payouts
    : scopedPartnerId
      ? state.payouts.filter((po) => po.partnerId === scopedPartnerId)
      : [];

  if (!isOperator() && !scopedPartnerId) {
    payBody.innerHTML = `<tr><td colspan="5">الحساب مقفل: اضغط على (دخول شريك) في الأعلى لعرض مسحوباتك فقط.</td></tr>`;
  } else {
    payBody.innerHTML = visiblePayouts.length
      ? visiblePayouts
          .map((po) => {
            const p = state.partners.find((x) => x.id === po.partnerId);
            return `
          <tr>
            <td>${escapeHtml(po.date)}</td>
            <td>${escapeHtml(p ? p.name : "شريك محذوف")}</td>
            <td>${escapeHtml(po.notes || "-")}</td>
            <td class="text-warning">${formatMoney(po.amount)}</td>
            <td class="no-print">
              <div class="row-actions">
                <button class="btn btn-light btn-sm" onclick="editPayoutEntry('${po.id}')">تعديل</button>
                <button class="btn btn-danger btn-sm" onclick="deletePayout('${po.id}')">حذف</button>
              </div>
            </td>
          </tr>`;
          })
          .join("")
      : `<tr><td colspan="5">لا توجد عمليات صرف مسجلة.</td></tr>`;
  }

  renderPartnerStatement();
  applyAllSingleFocusSections();
}

function populateSettingsForm() {
  document.getElementById("wellName").value = state.settings.wellName;
  document.getElementById("currency").value = state.settings.currency;
  document.getElementById("profitBasis").value = state.settings.profitBasis;
  document.getElementById("reservePct").value = state.settings.reservePct;
  document.getElementById("defaultTankerRate").value = state.settings.defaultTankerRate;
  document.getElementById("defaultHourRate").value = state.settings.defaultHourRate;
  const startDateEl = document.getElementById("dawerStartDate");
  if (startDateEl) startDateEl.value = state.settings.dawerStartDate || todayISO();
  const shiftStartEl = document.getElementById("dayShiftStart");
  const shiftEndEl = document.getElementById("dayShiftEnd");
  if (shiftStartEl) shiftStartEl.value = state.settings.dayShiftStart || "06:00";
  if (shiftEndEl) shiftEndEl.value = state.settings.dayShiftEnd || "18:00";
}

function handleSettingsSubmit(e) {
  e.preventDefault();
  if (!isOperator()) {
    showMessage("تعديل الإعدادات متاح للمشغّل فقط.", "error");
    return;
  }
  state.settings = {
    ...state.settings,
    wellName: document.getElementById("wellName").value.trim() || "بئر الخير للمياه",
    currency: document.getElementById("currency").value.trim() || "ر.ي",
    profitBasis: document.getElementById("profitBasis").value,
    reservePct: Math.max(0, Math.min(90, parseFloat(document.getElementById("reservePct").value) || 0)),
    defaultTankerRate: Math.max(0, parseFloat(document.getElementById("defaultTankerRate").value) || 0),
    defaultHourRate: Math.max(0, parseFloat(document.getElementById("defaultHourRate").value) || 0),
    dawerStartDate:
      document.getElementById("dawerStartDate")?.value || state.settings.dawerStartDate || todayISO(),
    dayShiftStart:
      document.getElementById("dayShiftStart")?.value || state.settings.dayShiftStart || "06:00",
    dayShiftEnd:
      document.getElementById("dayShiftEnd")?.value || state.settings.dayShiftEnd || "18:00"
  };

  saveState();
  renderAll();
  showMessage("تم حفظ الإعدادات بنجاح.");
}

function exportBackup() {
  if (!isOperator()) {
    showMessage("تصدير النسخة الاحتياطية متاح للمشغّل فقط.", "error");
    return;
  }
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `well-accounting-backup-${todayISO()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showMessage("تم تصدير النسخة الاحتياطية.");
}

function importBackup(e) {
  if (!isOperator()) {
    showMessage("استيراد النسخة الاحتياطية متاح للمشغّل فقط.", "error");
    e.target.value = "";
    return;
  }
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || ""));
      state = normalizeState(parsed);
      saveState();
      populateSettingsForm();
      renderAll();
      showMessage("تم استيراد النسخة الاحتياطية بنجاح.");
    } catch {
      showMessage("ملف النسخة الاحتياطية غير صالح.", "error");
    }
  };
  reader.readAsText(file);
  e.target.value = "";
}

function resetAllData() {
  if (!isOperator()) {
    showMessage("تصفير البيانات متاح للمشغّل فقط.", "error");
    return;
  }
  if (!confirm("تحذير: سيتم حذف جميع المبيعات والمصروفات والعملاء والشركاء نهائياً. هل أنت متأكد؟")) {
    return;
  }
  state = deepClone(DEFAULT_DATA);
  saveState();
  populateSettingsForm();
  renderAll();
  showMessage("تم تصفير جميع البيانات.");
}

function renderHeaderBrand() {
  document.getElementById("headerWellName").textContent = state.settings.wellName;
  document.title = `${state.settings.wellName} - نظام المحاسبة والمبيعات`;
}

function renderAll() {
  renderHeaderBrand();
  populateAccountingPartnerSelects(todayISO(), false);
  renderDashboard();
  renderCustomersAndPayments();
  renderSalesTable();
  renderExpensesTable();
  renderPartnersAndPayouts();
  renderDawerSection();
  applyAllSectionPairs(false);
  applyAllSingleFocusSections();
  forceDawerSubNavRowLayout();
  ensureDawerContentVisible();
  applyRolePermissionsUI();
}

function bindEvents() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll(".sub-nav .sub-tab-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const group =
        btn.dataset.group ||
        btn.closest(".sub-nav")?.dataset.group ||
        btn.closest(".tab-content")?.id?.replace(/^tab-/, "");
      const sub = btn.dataset.sub;
      if (group && sub) {
        switchSubTab(group, sub);
      }
    });
  });

  document.querySelectorAll("[data-sub-op], .sub-op-btn[data-target]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const opKey = (btn.dataset.subOp || btn.dataset.target || "").trim();
      const group =
        btn.dataset.group ||
        btn.closest(".sub-nav")?.dataset.group ||
        btn.closest(".tab-content")?.id?.replace(/^tab-/, "") ||
        "dawer";
      const sub =
        btn.dataset.sub ||
        btn.closest(".sub-panel")?.dataset.subPanel ||
        btn.closest(".sub-panel")?.id?.replace(new RegExp(`^sub-${group}-`), "") ||
        document.querySelector(`.sub-nav[data-group="${group}"] .sub-tab-btn.active`)?.dataset.sub ||
        "main";
      if (opKey) {
        selectSubOperation(group, sub, opKey);
      }
    });
  });

  document.querySelectorAll("[data-operation-select]").forEach((selectEl) => {
    selectEl.addEventListener("change", () => {
      const groupName = selectEl.dataset.operationSelect;
      if (groupName && selectEl.value) {
        switchSubTab(groupName, selectEl.value);
      }
    });
  });

  document.querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => setPeriod(chip.dataset.period));
  });

  document.getElementById("saleMode")?.addEventListener("change", toggleSaleModeFields);
  ["tankerCapacityLiters", "tankerCount", "tankerRate", "tankerPricingMode", "timeStart", "timeEnd", "hoursCount", "hourRate"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", () => {
      if (id === "timeStart" || id === "timeEnd") calcHoursFromTime();
      else calculateSaleTotal();
    });
    document.getElementById(id)?.addEventListener("change", () => {
      if (id === "timeStart" || id === "timeEnd") calcHoursFromTime();
      else calculateSaleTotal();
    });
  });

  document.getElementById("salePaymentType")?.addEventListener("change", togglePaidAmountField);
  document.getElementById("saleForm")?.addEventListener("submit", handleSaleSubmit);
  document.getElementById("salesSearch")?.addEventListener("input", renderSalesTable);

  document.getElementById("dawerSaleDate")?.addEventListener("change", syncDawerSalePartnerByDate);
  document.getElementById("dawerSaleMode")?.addEventListener("change", toggleDawerSaleModeFields);
  [
    "dawerTankerCapacityLiters",
    "dawerTankerCount",
    "dawerTankerRate",
    "dawerTankerPricingMode",
    "dawerTimeStart",
    "dawerTimeEnd",
    "dawerHoursCount",
    "dawerHourRate"
  ].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", () => {
      if (id === "dawerTimeStart" || id === "dawerTimeEnd") calcDawerHoursFromTime();
      else calculateDawerSaleTotal();
    });
    document.getElementById(id)?.addEventListener("change", () => {
      if (id === "dawerTimeStart" || id === "dawerTimeEnd") calcDawerHoursFromTime();
      else calculateDawerSaleTotal();
    });
  });
  document.getElementById("dawerSalePaymentType")?.addEventListener("change", toggleDawerPaidAmountField);
  document.getElementById("dawerSaleForm")?.addEventListener("submit", handleDawerSaleSubmit);
  document.getElementById("dawerSalesSearch")?.addEventListener("input", renderDawerSalesTable);

  document.getElementById("expenseCategory")?.addEventListener("change", toggleExpenseOilDistribution);
  document.getElementById("expenseDistributeByHours")?.addEventListener("change", toggleExpenseOilDistribution);
  document.getElementById("expenseOilPeriodMode")?.addEventListener("change", () => {
    toggleExpenseOilCustomDates();
    renderExpenseOilPreview();
  });
  ["expenseAmount", "expenseOilFrom", "expenseOilTo"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", renderExpenseOilPreview);
    document.getElementById(id)?.addEventListener("change", renderExpenseOilPreview);
  });
  document.getElementById("expenseForm")?.addEventListener("submit", handleExpenseSubmit);

  document.getElementById("customerForm")?.addEventListener("submit", handleCustomerSubmit);
  document.getElementById("paymentForm")?.addEventListener("submit", handlePaymentSubmit);
  document.getElementById("partnerForm")?.addEventListener("submit", handlePartnerSubmit);
  document.getElementById("payoutForm")?.addEventListener("submit", handlePayoutSubmit);
  document.getElementById("partnerStatementSelect")?.addEventListener("change", (e) => {
    renderPartnerStatement(e.target.value);
  });

  document.getElementById("dawerStartDate")?.addEventListener("change", (e) => {
    updateDawerStartDate(e.target.value);
  });
  ["dayShiftStart", "dayShiftEnd"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", updateShiftHours);
  });
  document.getElementById("cycleDaySelect")?.addEventListener("change", loadCycleDayEditor);
  document.getElementById("cycleDayType")?.addEventListener("change", toggleCycleDayTypeFields);
  document.getElementById("cycleDayPartner")?.addEventListener("change", saveCycleDayRole);
  document.getElementById("cycleNightPartner")?.addEventListener("change", saveCycleDayRole);

  document.getElementById("dawerBasis")?.addEventListener("change", renderDawerDaysAndSummary);
  document.getElementById("dawerPartnerStatementSelect")?.addEventListener("change", (e) => {
    dawerQuickActionMode = "";
    renderDawerPartnerStatement(e.target.value);
  });

  document.getElementById("oilPeriodMode")?.addEventListener("change", () => {
    toggleOilCustomDates();
    renderOilHoursDistribution();
  });
  ["oilChangeAmount", "oilPeriodFrom", "oilPeriodTo"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", renderOilHoursDistribution);
    document.getElementById(id)?.addEventListener("change", renderOilHoursDistribution);
  });

  document.getElementById("settingsForm")?.addEventListener("submit", handleSettingsSubmit);
  document.getElementById("exportBackupBtn")?.addEventListener("click", exportBackup);
  document.getElementById("importBackupInput")?.addEventListener("change", importBackup);
  document.getElementById("resetDataBtn")?.addEventListener("click", resetAllData);
}

function init() {
  document.getElementById("saleDate").value = todayISO();
  document.getElementById("expenseDate").value = todayISO();
  document.getElementById("paymentDate").value = todayISO();
  document.getElementById("payoutDate").value = todayISO();
  const dawerSaleDateEl = document.getElementById("dawerSaleDate");
  if (dawerSaleDateEl) dawerSaleDateEl.value = todayISO();
  const oilChangeDateEl = document.getElementById("oilChangeDate");
  if (oilChangeDateEl) oilChangeDateEl.value = todayISO();

  document.getElementById("tankerRate").value = state.settings.defaultTankerRate;
  document.getElementById("hourRate").value = state.settings.defaultHourRate;
  const dawerTankerRateEl = document.getElementById("dawerTankerRate");
  if (dawerTankerRateEl) dawerTankerRateEl.value = state.settings.defaultTankerRate;
  const dawerHourRateEl = document.getElementById("dawerHourRate");
  if (dawerHourRateEl) dawerHourRateEl.value = state.settings.defaultHourRate;

  populateSettingsForm();
  bindEvents();

  const activeTabBtn = document.querySelector(".tab-btn.active");
  const initialTab = activeTabBtn?.dataset.tab || "dashboard";
  switchTab(initialTab, false, false);

  renderAll();
  applyAllSectionPairs(true);
  applyAllSingleFocusSections();
  forceDawerSubNavRowLayout();
  ensureDawerContentVisible();
  syncTabVisualStates();
  initRealtimeSync();
}

document.addEventListener("DOMContentLoaded", init);

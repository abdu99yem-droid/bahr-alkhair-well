const STORAGE_KEY = "well_accounting_system_v1";
const ROLE_STORAGE_KEY = "well_user_role_v1";
const OPERATOR_PIN = "9988";

const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCeJm_8DOxAYgoT2xWoYFEF_AKfj3nwbac",
  authDomain: "bahr-alkhair-well-c4e27.firebaseapp.com",
  databaseURL: "https://bahr-alkhair-well-c4e27-default-rtdb.firebaseio.com",
  projectId: "bahr-alkhair-well-c4e27"
};

function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseLocalDateUTC(dateStr) {
  const [y, m, d] = String(dateStr || todayISO()).split("-").map(Number);
  return Date.UTC(y || 1970, (m || 1) - 1, d || 1);
}

function diffDaysBetweenISO(startStr, targetStr) {
  const msPerDay = 24 * 60 * 60 * 1000;
  return Math.floor((parseLocalDateUTC(targetStr) - parseLocalDateUTC(startStr)) / msPerDay);
}

const DEFAULT_DATA = {
  settings: {
    wellName: "بئر الخير للمياه",
    currency: "ر.ي",
    profitBasis: "cash", // "cash" المحصل فعلياً | "accrual" الاستحقاق الكامل
    reservePct: 10, // نسبة احتياطي الصيانة %
    defaultTankerRate: 5000,
    defaultHourRate: 3000,
    dawerStartDate: todayISO(),
    dayShiftStart: "06:00",
    dayShiftEnd: "18:00"
  },
  dawerCycleDays: [],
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

let state = loadState();
let activePeriod = "all";
let userRole = localStorage.getItem(ROLE_STORAGE_KEY) || "partner"; // "operator" أو "partner"
let dbRef = null;
let isApplyingRemoteUpdate = false;

function isOperator() {
  return userRole === "operator";
}

function setUserRole(role) {
  if (role === "operator") {
    const pin = prompt("أدخل رمز المشغّل لتفعيل صلاحية الإدخال والتعديل:");
    if (pin === null) return;
    if (pin.trim() !== OPERATOR_PIN) {
      showMessage("رمز المشغّل غير صحيح.", "error");
      return;
    }
    userRole = "operator";
    localStorage.setItem(ROLE_STORAGE_KEY, "operator");
    showMessage("تم تفعيل وضع المشغّل (صلاحية كاملة).");
  } else {
    userRole = "partner";
    localStorage.setItem(ROLE_STORAGE_KEY, "partner");
    showMessage("تم التبديل إلى وضع الشريك (عرض ومتابعة فورية).");
  }
  applyRolePermissionsUI();
}

function applyRolePermissionsUI() {
  const operatorMode = isOperator();

  document.querySelectorAll("form").forEach((form) => {
    form.querySelectorAll("input, select, button").forEach((el) => {
      el.disabled = !operatorMode;
    });
  });

  document.querySelectorAll("button").forEach((btn) => {
    const txt = btn.textContent || "";
    const isDestructiveOrEdit =
      txt.includes("حذف") ||
      txt.includes("تعديل") ||
      txt.includes("دمج") ||
      txt.includes("تصفير") ||
      txt.includes("إضافة يوم") ||
      txt.includes("توليد من النسب");
    if (isDestructiveOrEdit) {
      btn.disabled = !operatorMode;
      btn.style.opacity = operatorMode ? "1" : "0.5";
    }
  });

  renderRoleBadge();
}

function renderRoleBadge() {
  let badge = document.getElementById("roleStatusBar");
  const headerInner = document.querySelector(".header-inner");
  if (!headerInner) return;

  if (!badge) {
    badge = document.createElement("div");
    badge.id = "roleStatusBar";
    badge.className = "no-print";
    badge.style.cssText =
      "display:flex;gap:8px;align-items:center;flex-wrap:wrap;background:rgba(255,255,255,0.12);padding:6px 10px;border-radius:10px;";
    headerInner.appendChild(badge);
  }

  const label = isOperator() ? "الوضع الحالي: مشغّل (إدخال وتعديل)" : "الوضع الحالي: شريك (عرض فوري)";
  const actionBtn = isOperator()
    ? `<button type="button" class="btn btn-light btn-sm" onclick="setUserRole('partner')">تحويل لوضع الشريك</button>`
    : `<button type="button" class="btn btn-primary btn-sm" onclick="setUserRole('operator')">دخول المشغّل</button>`;

  badge.innerHTML = `<span style="font-size:0.8rem;font-weight:700;">${label}</span>${actionBtn}`;
}

function initRealtimeSync() {
  if (typeof firebase === "undefined" || !FIREBASE_CONFIG.databaseURL.includes("http")) {
    return;
  }
  if (!firebase.apps.length) {
    firebase.initializeApp(FIREBASE_CONFIG);
  }
  dbRef = firebase.database().ref("well_accounting_state");

  dbRef.on("value", (snapshot) => {
    const remoteData = snapshot.val();
    if (!remoteData) return;

    isApplyingRemoteUpdate = true;
    state = {
      ...deepClone(DEFAULT_DATA),
      ...remoteData,
      dawerCycleDays: Array.isArray(remoteData.dawerCycleDays) ? remoteData.dawerCycleDays : [],
      customers: Array.isArray(remoteData.customers) ? remoteData.customers : deepClone(DEFAULT_DATA.customers),
      sales: Array.isArray(remoteData.sales) ? remoteData.sales : [],
      expenses: Array.isArray(remoteData.expenses) ? remoteData.expenses : [],
      payments: Array.isArray(remoteData.payments) ? remoteData.payments : [],
      partners: Array.isArray(remoteData.partners) ? remoteData.partners : [],
      payouts: Array.isArray(remoteData.payouts) ? remoteData.payouts : [],
      settings: {
        ...deepClone(DEFAULT_DATA.settings),
        ...(remoteData.settings || {})
      }
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    populateSettingsForm();
    renderAll();
    applyRolePermissionsUI();
    isApplyingRemoteUpdate = false;
  });
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return deepClone(DEFAULT_DATA);
    const parsed = JSON.parse(raw);
    return {
      ...deepClone(DEFAULT_DATA),
      ...parsed,
      dawerCycleDays: Array.isArray(parsed.dawerCycleDays) ? parsed.dawerCycleDays : [],
      settings: {
        ...deepClone(DEFAULT_DATA.settings),
        dawerStartDate: todayISO(),
        ...(parsed.settings || {})
      }
    };
  } catch (e) {
    return deepClone(DEFAULT_DATA);
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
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
      "position:fixed;bottom:16px;left:16px;right:16px;z-index:9999;padding:12px 14px;border-radius:10px;font-weight:700;text-align:center;box-shadow:0 4px 14px rgba(0,0,0,0.2);";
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
  const days = buildDawerSchedule();
  const info = getDawerDayForDate(dateStr || todayISO(), days);
  if (info && Array.isArray(info.allocations) && info.allocations.length) {
    if (info.isShared && info.allocations.length > 1) {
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
      state.partners.map((p) => `<option value="${p.id}">${p.name} (${p.sharePct}%)</option>`).join("")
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

function applyCycleDayDateToForms(dateStr) {
  if (!dateStr) return;
  ["saleDate", "expenseDate", "paymentDate", "payoutDate"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = dateStr;
  });
  populateAccountingPartnerSelects(dateStr, true);
}

function switchSubTab(groupName, subName) {
  const nav = document.querySelector(`.sub-nav[data-group="${groupName}"]`);
  if (nav) {
    nav.querySelectorAll(".sub-tab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.sub === subName);
    });
  }
  document.querySelectorAll(`[id^="sub-${groupName}-"]`).forEach((panel) => {
    panel.classList.toggle("active", panel.id === `sub-${groupName}-${subName}`);
  });
  if (groupName === "partners" && subName === "dawer") {
    populateAccountingPartnerSelects(todayISO(), false);
    renderDawerSection();
  }
  if (groupName === "partners" && subName === "statement") {
    renderPartnerStatement();
  }
  applyRolePermissionsUI();
}

function printSection(cardId) {
  const targetCard = document.getElementById(cardId);
  if (!targetCard) return;

  const printHeader = document.createElement("div");
  printHeader.className = "print-report-header";
  const headingText = targetCard.querySelector("h2")?.textContent || "تقرير";
  printHeader.innerHTML = `
    <div style="border-bottom:2px solid #0b5c8e;padding-bottom:8px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
      <div>
        <div style="font-size:1.15rem;font-weight:800;color:#084266;">${state.settings.wellName}</div>
        <div style="font-size:0.9rem;font-weight:700;color:#334155;">${headingText}</div>
      </div>
      <div style="font-size:0.8rem;color:#64748b;">تاريخ الطباعة: ${todayISO()}</div>
    </div>
  `;

  targetCard.prepend(printHeader);

  const parentTab = targetCard.closest(".tab-content");
  const parentPanel = targetCard.closest(".sub-panel");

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
    window.removeEventListener("afterprint", cleanup);
  };

  window.addEventListener("afterprint", cleanup);

  setTimeout(() => {
    try {
      window.print();
    } catch (err) {
      cleanup();
      openPrintableStatementWindow(targetCard);
    }
    setTimeout(cleanup, 8000);
  }, 150);
}

function openPrintableStatementWindow(targetCard) {
  const win = window.open("", "_blank");
  if (!win) {
    showMessage("تعذر فتح نافذة الطباعة؛ افتح الرابط في المتصفح واسمح بالنوافذ المنبثقة.", "error");
    return;
  }

  win.document.write(`
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>${state.settings.wellName} - طباعة التقرير</title>
      <link rel="stylesheet" href="style.css" />
      <style>
        body { background: #fff; padding: 16px; }
        .no-print { display: none !important; }
        .table-wrap { overflow: visible; border: 1px solid #cbd5e1; }
        table { min-width: 100%; }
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
  const formatted = val.toLocaleString("en-US", {
    minimumFractionDigits: val % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2
  });
  return `${formatted} ${state.settings.currency}`;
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

function switchTab(tabName) {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-content").forEach((sec) => {
    sec.classList.toggle("active", sec.id === `tab-${tabName}`);
  });
  renderAll();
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
  document.getElementById("tankerFields").classList.toggle("hidden", mode !== "tanker");
  document.getElementById("hourFields").classList.toggle("hidden", mode !== "hour");

  if (mode === "tanker" && !document.getElementById("tankerRate").value) {
    document.getElementById("tankerRate").value = state.settings.defaultTankerRate;
  }
  if (mode === "hour" && !document.getElementById("hourRate").value) {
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

function getExactMinutesFromInputs() {
  const startVal = document.getElementById("timeStart")?.value;
  const endVal = document.getElementById("timeEnd")?.value;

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

  const raw = (document.getElementById("hoursCount")?.value || "").trim();
  if (!raw) return 0;

  if (raw.includes(":")) {
    const [hh, mm] = raw.split(":").map(Number);
    return (hh || 0) * 60 + (mm || 0);
  }

  const num = parseFloat(raw);
  return Number.isNaN(num) ? 0 : num * 60;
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

  document.getElementById("saleTotal").value = Math.round(total * 100) / 100;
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

  const remaining = Math.max(0, Math.round((total - paidAmount) * 100) / 100);
  if (remaining > 0 && customerId === "c-cash") {
    showMessage("لا يمكن تسجيل بيع آجل أو متبقٍ على عميل نقدي مباشر؛ اختر عميلاً محدداً أو أضفه أولاً.", "error");
    return;
  }

  let detailsText = "";
  let timeStartVal = "";
  if (mode === "tanker") {
    const liters = parseFloat(document.getElementById("tankerCapacityLiters").value) || 0;
    const count = parseFloat(document.getElementById("tankerCount").value) || 0;
    const rate = parseFloat(document.getElementById("tankerRate").value) || 0;
    const pricingMode = document.getElementById("tankerPricingMode")?.value || "per_tanker";
    const capText = liters > 0 ? ` (${liters.toLocaleString("en-US")} لتر)` : "";
    const unitText = pricingMode === "per_liter" ? "للتر" : "للوايت";
    detailsText = `${count} وايت${capText} × ${rate} ${unitText}`;
  } else {
    const startVal = document.getElementById("timeStart")?.value || "";
    const endVal = document.getElementById("timeEnd")?.value || "";
    timeStartVal = startVal;
    const exactMinutes = getExactMinutesFromInputs();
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
  toggleSaleModeFields();
  togglePaidAmountField();
  renderAll();
  showMessage("تم حفظ عملية البيع بنجاح.");
}

function deleteSale(id) {
  if (!isOperator()) return;
  if (!confirm("هل تريد حذف عملية البيع هذه؟")) return;
  state.sales = state.sales.filter((s) => s.id !== id);
  saveState();
  renderAll();
  showMessage("تم حذف عملية البيع.");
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

  const nowTime = new Date().toTimeString().slice(0, 5);
  state.expenses.unshift({
    id: "ex-" + Date.now(),
    date: document.getElementById("expenseDate").value || todayISO(),
    time: nowTime,
    category: document.getElementById("expenseCategory").value,
    partnerId: document.getElementById("expensePartner")?.value || "",
    source: document.getElementById("expenseSource").value,
    amount,
    notes: document.getElementById("expenseNotes").value.trim()
  });

  saveState();
  e.target.reset();
  document.getElementById("expenseDate").value = todayISO();
  renderAll();
  showMessage("تم تسجيل المصروف بنجاح.");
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
  if (!customerId || amount <= 0) {
    showMessage("يرجى اختيار العميل وإدخال مبلغ سداد صحيح.", "error");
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

  tbody.innerHTML = state.payments.length
    ? state.payments
        .map((p) => {
          const cust = state.customers.find((c) => c.id === p.customerId);
          return `
        <tr>
          <td>${p.date}</td>
          <td>${cust ? cust.name : "عميل محذوف"}</td>
          <td>${getPartnerName(p.partnerId)}</td>
          <td>${p.notes || "-"}</td>
          <td class="text-success">${formatMoney(p.amount)}</td>
          <td class="no-print"><button class="btn btn-danger btn-sm" onclick="deletePayment('${p.id}')">حذف</button></td>
        </tr>`;
        })
        .join("")
    : `<tr><td colspan="6">لا توجد سندات قبض مسجلة.</td></tr>`;
}

function getCustomerSummary(customerId) {
  const customerSales = state.sales.filter((s) => s.customerId === customerId);
  const customerPayments = state.payments.filter((p) => p.customerId === customerId);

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

  customerSales.forEach((s) => {
    rows.push({
      date: s.date,
      type: `بيع (${s.mode === "tanker" ? "وايت" : "ساعة"})`,
      details: `${s.detailsText} ${s.notes ? "- " + s.notes : ""}`,
      credit: s.paidAmount,
      debit: s.total
    });
  });

  customerPayments.forEach((p) => {
    rows.push({
      date: p.date,
      type: "سند قبض / سداد",
      details: p.notes || "سداد من الحساب",
      credit: p.amount,
      debit: 0
    });
  });

  rows.sort((a, b) => a.date.localeCompare(b.date));

  document.getElementById("statementTitle").textContent = `كشف حساب: ${customer.name}`;
  document.getElementById("statementMeta").textContent =
    `${state.settings.wellName} • إجمالي المشتريات: ${formatMoney(totalPurchases)} • المدفوع: ${formatMoney(totalPaid)} • المتبقي: ${formatMoney(remainingDebt)}`;

  const tbody = document.getElementById("statementTableBody");
  tbody.innerHTML = rows.length
    ? rows
        .map(
          (r) => `
      <tr>
        <td>${r.date}</td>
        <td>${r.type}</td>
        <td>${r.details}</td>
        <td class="text-success">${r.credit ? formatMoney(r.credit) : "-"}</td>
        <td class="text-danger">${r.debit ? formatMoney(r.debit) : "-"}</td>
      </tr>`
        )
        .join("")
    : `<tr><td colspan="5">لا توجد حركات مسجلة لهذا العميل.</td></tr>`;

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

function mergeSadiqShareOneIntoFourPercent() {
  if (!isOperator()) return;
  const sadiqShareOne = state.partners.find(
    (p) => p.name.trim() === "صادق الورافي سهم واحد" && Number(p.sharePct) === 1
  );
  const target = state.partners.find(
    (p) => p.id !== sadiqShareOne?.id && Number(p.sharePct) === 4
  );

  if (!sadiqShareOne || !target) {
    showMessage(
      "لم يتم العثور على (صادق الورافي سهم واحد - 1%) أو شريك بنسبة (4%) لدمجهما.",
      "error"
    );
    return;
  }

  const baseTargetName = target.name.split(" + ")[0];
  const combinedPct = mergePartnersRecords(sadiqShareOne, target);
  showMessage(
    `تم دمج (${sadiqShareOne.name} 1%) مع (${baseTargetName} 4%) ليصبح المجموع ${combinedPct}%.`
  );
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

  state.partners.forEach((p) => {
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

function getSubjectAccountData(subject) {
  const m = computeProfitMetrics("all");
  const partnerPool = Math.max(0, m.distributableProfit);
  const shareProfit = (partnerPool * (Number(subject.displayPct) || 0)) / 100;

  const partner = state.partners.find((p) => p.id === subject.partnerId);
  const weight = Number(subject.weight) || 1;
  const pctTag = subject.fromMerged
    ? ` [نسبته ${Math.round(weight * 10000) / 100}% من مدمج ${subject.groupName}]`
    : "";

  const directSales = state.sales.filter((s) => s.partnerId === subject.partnerId);
  const directPayments = state.payments.filter((pm) => pm.partnerId === subject.partnerId);
  const directExpenses = state.expenses.filter((ex) => ex.partnerId === subject.partnerId);
  const directPayouts = state.payouts.filter((po) => po.partnerId === subject.partnerId);

  const withdrawn = directPayouts.reduce((a, po) => a + (Number(po.amount) || 0) * weight, 0);
  const netDue = shareProfit - withdrawn;

  const rows = [];

  directSales.forEach((s) => {
    const cust = state.customers.find((c) => c.id === s.customerId);
    rows.push({
      date: s.date,
      type: `بيع (${s.mode === "tanker" ? "وايت" : "ساعة"})`,
      details: `${cust ? cust.name + " - " : ""}${s.detailsText}${s.notes ? " - " + s.notes : ""}${pctTag}`,
      credit: (Number(s.paidAmount) || 0) * weight,
      debit: 0
    });
  });

  directPayments.forEach((pm) => {
    const cust = state.customers.find((c) => c.id === pm.customerId);
    rows.push({
      date: pm.date,
      type: "سند قبض / سداد عميل",
      details: `${cust ? cust.name + " - " : ""}${pm.notes || "سداد من حساب عميل"}${pctTag}`,
      credit: (Number(pm.amount) || 0) * weight,
      debit: 0
    });
  });

  directExpenses.forEach((ex) => {
    rows.push({
      date: ex.date,
      type: `مصروف (${ex.category})`,
      details: `${ex.notes || ex.category} [${ex.source === "reserve" ? "احتياطي الصيانة" : "تشغيلي"}]${pctTag}`,
      credit: 0,
      debit: (Number(ex.amount) || 0) * weight
    });
  });

  directPayouts.forEach((po) => {
    rows.push({
      date: po.date,
      type: "صرف أرباح / مسحوبات",
      details: `${po.notes || "صرف مستحقات للشريك"}${pctTag}`,
      credit: 0,
      debit: (Number(po.amount) || 0) * weight
    });
  });

  rows.sort((a, b) => a.date.localeCompare(b.date));

  return {
    partner,
    shareProfit,
    withdrawn,
    netDue,
    rows
  };
}

function renderPartnerStatement(selectedKeyOrPartnerId = null) {
  const selectEl = document.getElementById("partnerStatementSelect");
  const titleEl = document.getElementById("partnerStatementTitle");
  const metaEl = document.getElementById("partnerStatementMeta");
  const tbody = document.getElementById("partnerStatementTableBody");

  const subjects = buildStatementSubjects();

  if (!subjects.length) {
    if (selectEl) selectEl.innerHTML = `<option value="">-- أضف شريكاً أولاً --</option>`;
    if (titleEl) titleEl.textContent = "كشف حساب شريك";
    if (metaEl) metaEl.textContent = "لا يوجد شركاء مسجلون لعرض كشف حساب.";
    if (tbody) tbody.innerHTML = `<tr><td colspan="5">لا توجد بيانات متاحة.</td></tr>`;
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
      .map((s) => `<option value="${s.key}">${s.label}</option>`)
      .join("");
    selectEl.value = resolvedKey;
  }

  const subject = subjects.find((s) => s.key === resolvedKey) || subjects[0];
  const data = getSubjectAccountData(subject);

  if (titleEl) {
    titleEl.textContent = `كشف حساب: ${subject.titleName} (${subject.displayPct}%)`;
  }
  if (metaEl) {
    const shareNote = subject.fromMerged
      ? ` (نسبته ${Math.round(subject.weight * 10000) / 100}% من المدمج)`
      : "";
    metaEl.textContent =
      `${state.settings.wellName}${shareNote} • حصة الربح المقدرة (${subject.displayPct}%): ${formatMoney(data.shareProfit)} • المسحوب/المصروف: ${formatMoney(data.withdrawn)} • المتبقي المستحق: ${formatMoney(data.netDue)}`;
  }

  if (tbody) {
    tbody.innerHTML = data.rows.length
      ? data.rows
          .map(
            (r) => `
      <tr>
        <td>${r.date}</td>
        <td>${r.type}</td>
        <td>${r.details}</td>
        <td class="text-success">${r.credit ? formatMoney(r.credit) : "-"}</td>
        <td class="text-danger">${r.debit ? formatMoney(r.debit) : "-"}</td>
      </tr>`
          )
          .join("")
      : `<tr><td colspan="5">لا توجد حركات مسجلة لهذا الحساب حتى الآن.</td></tr>`;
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
  const halfDayUnits = [];
  state.partners.forEach((p) => {
    const pct = Number(p.sharePct) || 0;
    const units = Math.max(0, Math.round(pct / 5));
    for (let i = 0; i < units; i++) {
      halfDayUnits.push({
        partnerId: p.id,
        partnerName: p.name,
        sharePct: pct
      });
    }
  });

  const days = [];
  for (let i = 0; i < halfDayUnits.length; i += 2) {
    const first = halfDayUnits[i];
    const second = halfDayUnits[i + 1] || null;

    if (!second || first.partnerId === second.partnerId) {
      days.push({
        type: "full",
        dayPartnerId: first.partnerId,
        nightPartnerId: null
      });
    } else {
      days.push({
        type: "half",
        dayPartnerId: first.partnerId,
        nightPartnerId: second.partnerId
      });
    }
  }
  return days;
}

function getEffectiveCycleDays() {
  if (Array.isArray(state.dawerCycleDays) && state.dawerCycleDays.length > 0) {
    return state.dawerCycleDays;
  }
  return buildDefaultCycleFromShares();
}

function ensureCycleInitialized() {
  if (!Array.isArray(state.dawerCycleDays) || state.dawerCycleDays.length === 0) {
    state.dawerCycleDays = buildDefaultCycleFromShares();
  }
}

function resetDawerCycleFromShares() {
  if (!isOperator()) return;
  state.dawerCycleDays = buildDefaultCycleFromShares();
  saveState();
  renderDawerSection();
  showMessage("تم توليد أيام الدورة من نسب الشركاء.");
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

function moveDawerCycleDayUp(index) {
  if (!isOperator()) return;
  ensureCycleInitialized();
  if (index <= 0 || index >= state.dawerCycleDays.length) return;

  const temp = state.dawerCycleDays[index - 1];
  state.dawerCycleDays[index - 1] = state.dawerCycleDays[index];
  state.dawerCycleDays[index] = temp;

  saveState();
  renderDawerSection();
  const sel = document.getElementById("cycleDaySelect");
  if (sel) {
    sel.value = String(index - 1);
    loadCycleDayEditor();
  }
}

function moveDawerCycleDayDown(index) {
  if (!isOperator()) return;
  ensureCycleInitialized();
  if (index < 0 || index >= state.dawerCycleDays.length - 1) return;

  const temp = state.dawerCycleDays[index + 1];
  state.dawerCycleDays[index + 1] = state.dawerCycleDays[index];
  state.dawerCycleDays[index] = temp;

  saveState();
  renderDawerSection();
  const sel = document.getElementById("cycleDaySelect");
  if (sel) {
    sel.value = String(index + 1);
    loadCycleDayEditor();
  }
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
        ? `اليوم ${idx + 1} (${mappedDate}): نهار (${dName} - 0.5 يوم) + ليل (${nName} - 0.5 يوم)`
        : `اليوم ${idx + 1} (${mappedDate}): يوم كامل (${dName} - 1.0 يوم)`;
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
}

function renderCycleDaysTable() {
  const tbody = document.getElementById("dawerCycleDaysListBody");
  if (!tbody) return;
  const days = getEffectiveCycleDays();
  if (!days.length) {
    tbody.innerHTML = `<tr><td colspan="3">لا توجد أيام في الدورة.</td></tr>`;
    return;
  }

  tbody.innerHTML = days
    .map((d, idx) => {
      const pDay = state.partners.find((p) => p.id === d.dayPartnerId);
      const pNight = state.partners.find((p) => p.id === d.nightPartnerId);
      const mappedDate = getDateForCycleDayIndex(idx);
      const desc =
        d.type === "half"
          ? `نهار: ${pDay ? pDay.name : "-"} (0.5) | ليل: ${pNight ? pNight.name : "-"} (0.5)`
          : `يوم كامل: ${pDay ? pDay.name : "-"} (1.0)`;
      const isFirst = idx === 0;
      const isLast = idx === days.length - 1;

      return `
        <tr>
          <td><strong>اليوم ${idx + 1}</strong> <small class="kpi-sub">(${mappedDate})</small></td>
          <td>${desc}</td>
          <td class="no-print">
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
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
        labelOdd: pDay.name,
        labelEven: pNight.name,
        allocationsOdd: [
          { partnerId: pDay.id, shift: "day", weight: 0.5 },
          { partnerId: pNight.id, shift: "night", weight: 0.5 }
        ],
        allocationsEven: [
          { partnerId: pDay.id, shift: "night", weight: 0.5 },
          { partnerId: pNight.id, shift: "day", weight: 0.5 }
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

function resolveIntendedPartnerForDay(d, dayInfo, daySales, dayExpenses) {
  const latestItem = [...daySales, ...dayExpenses].find(
    (it) => it.partnerId && state.partners.some((p) => p.id === it.partnerId)
  );
  if (latestItem) {
    return getPartnerName(latestItem.partnerId);
  }

  if (dayInfo && Array.isArray(dayInfo.allocations) && dayInfo.allocations.length) {
    if (dayInfo.isShared && dayInfo.allocations.length > 1) {
      const nowTime = new Date().toTimeString().slice(0, 5);
      const isDay = isDayShiftTime(nowTime);
      if (isDay === false) {
        const nightAlloc = dayInfo.allocations.find((a) => a.shift === "night");
        if (nightAlloc) return getPartnerName(nightAlloc.partnerId);
      }
      const dayAlloc = dayInfo.allocations.find((a) => a.shift === "day");
      if (dayAlloc) return getPartnerName(dayAlloc.partnerId);
    }
    return getPartnerName(dayInfo.allocations[0].partnerId);
  }

  return dayInfo?.label || "-";
}

function renderDawerDaysAndSummary() {
  const days = buildDawerSchedule();
  const ruleInfo = document.getElementById("dawerRuleInfo");
  const summaryBox = document.getElementById("dawerPartnersSummary");
  const tbody = document.getElementById("dawerDaysTableBody");

  if (!state.partners.length) {
    if (ruleInfo) ruleInfo.textContent = "أضف الشركاء أولاً من تبويب (إضافة شريك) لتوزيع أيام الدورة.";
    if (summaryBox) summaryBox.innerHTML = "";
    if (tbody) tbody.innerHTML = `<tr><td colspan="7">لا يوجد شركاء مسجلون.</td></tr>`;
    return;
  }

  const totalCycleDays = days.length || 1;
  if (ruleInfo) {
    ruleInfo.textContent =
      `بداية الأدوار: ${state.settings.dawerStartDate || todayISO()} • إجمالي أيام الدورة: ${totalCycleDays} يوم (يرجع تلقائياً إلى اليوم 1 بعد انتهاء آخر يوم) • النهار (${state.settings.dayShiftStart || "06:00"} - ${state.settings.dayShiftEnd || "18:00"}).`;
  }

  const datesSet = new Set([state.settings.dawerStartDate || todayISO()]);
  state.sales.forEach((s) => s.date && datesSet.add(s.date));
  state.expenses.forEach((ex) => ex.date && datesSet.add(ex.date));

  const sortedDates = Array.from(datesSet).sort();
  const basis = document.getElementById("dawerBasis")?.value || "cash";

  const partnerTotals = {};
  state.partners.forEach((p) => {
    const pct = Number(p.sharePct) || 0;
    partnerTotals[p.id] = {
      name: p.name,
      sharePct: pct,
      daysCount: pct / 10,
      salesTotal: 0,
      cashTotal: 0,
      expensesTotal: 0,
      netTotal: 0,
      netDays: 0
    };
  });

  const dayRows = sortedDates.map((d) => {
    const dayInfo = getDawerDayForDate(d, days);
    const daySales = state.sales.filter((s) => s.date === d);
    const dayExpenses = state.expenses.filter((ex) => ex.date === d);

    const salesSum = daySales.reduce((a, s) => a + s.total, 0);
    const cashSum = daySales.reduce((a, s) => a + s.paidAmount, 0);
    const expSum = dayExpenses.reduce((a, ex) => a + ex.amount, 0);
    const netDay = salesSum - cashSum - expSum;

    if (dayInfo && Array.isArray(dayInfo.allocations)) {
      dayInfo.allocations.forEach((alloc) => {
        if (alloc.partnerId && partnerTotals[alloc.partnerId]) {
          partnerTotals[alloc.partnerId].netDays += Number(alloc.weight) || 0;
        }
      });
    }

    const partnerDirectExp = {};
    let unassignedExpSum = 0;

    dayExpenses.forEach((ex) => {
      const amt = Number(ex.amount) || 0;
      if (ex.partnerId && partnerTotals[ex.partnerId]) {
        partnerDirectExp[ex.partnerId] = (partnerDirectExp[ex.partnerId] || 0) + amt;
      } else {
        unassignedExpSum += amt;
      }
    });

    if (dayInfo && Array.isArray(dayInfo.allocations)) {
      if (!dayInfo.isShared) {
        const only = dayInfo.allocations[0];
        if (only && partnerTotals[only.partnerId]) {
          const totalPartnerExp = unassignedExpSum + (partnerDirectExp[only.partnerId] || 0);
          const pNet = (basis === "total" ? salesSum : cashSum) - totalPartnerExp;
          partnerTotals[only.partnerId].salesTotal += salesSum;
          partnerTotals[only.partnerId].cashTotal += cashSum;
          partnerTotals[only.partnerId].expensesTotal += totalPartnerExp;
          partnerTotals[only.partnerId].netTotal += pNet;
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

        const unassignedExpensesList = dayExpenses.filter((ex) => !ex.partnerId || !partnerTotals[ex.partnerId]);
        const salesSplit = splitByShift(daySales, (s) => s.total);
        const cashSplit = splitByShift(daySales, (s) => s.paidAmount);
        const expSplit = splitByShift(unassignedExpensesList, (ex) => ex.amount);

        if (dayAlloc && partnerTotals[dayAlloc.partnerId]) {
          const dExp = expSplit.forDay + (partnerDirectExp[dayAlloc.partnerId] || 0);
          const dayNet = (basis === "total" ? salesSplit.forDay : cashSplit.forDay) - dExp;
          partnerTotals[dayAlloc.partnerId].salesTotal += salesSplit.forDay;
          partnerTotals[dayAlloc.partnerId].cashTotal += cashSplit.forDay;
          partnerTotals[dayAlloc.partnerId].expensesTotal += dExp;
          partnerTotals[dayAlloc.partnerId].netTotal += dayNet;
        }
        if (nightAlloc && partnerTotals[nightAlloc.partnerId]) {
          const nExp = expSplit.forNight + (partnerDirectExp[nightAlloc.partnerId] || 0);
          const nightNet = (basis === "total" ? salesSplit.forNight : cashSplit.forNight) - nExp;
          partnerTotals[nightAlloc.partnerId].salesTotal += salesSplit.forNight;
          partnerTotals[nightAlloc.partnerId].cashTotal += cashSplit.forNight;
          partnerTotals[nightAlloc.partnerId].expensesTotal += nExp;
          partnerTotals[nightAlloc.partnerId].netTotal += nightNet;
        }
      }
    }

    const cycleBadge = dayInfo ? `اليوم ${dayInfo.dayNumberInCycle}/${dayInfo.cycleLen} (دورة ${dayInfo.cycleNumber})` : "-";
    const ownerLabel = resolveIntendedPartnerForDay(d, dayInfo, daySales, dayExpenses);

    return `
      <tr>
        <td>${d}</td>
        <td>${cycleBadge}</td>
        <td><strong>${ownerLabel}</strong></td>
        <td>${formatMoney(salesSum)}</td>
        <td class="text-success">${formatMoney(cashSum)}</td>
        <td class="text-danger">${formatMoney(expSum)}</td>
        <td class="${netDay >= 0 ? "text-info" : "text-danger"}">${formatMoney(netDay)}</td>
      </tr>
    `;
  });

  if (summaryBox) {
    summaryBox.innerHTML = Object.values(partnerTotals)
      .map(
        (pt) => `
      <div class="mini-stat" style="display:flex;flex-direction:column;gap:6px;padding:12px;border-radius:10px;border:1px solid var(--border,#cbd5e1);background:var(--card-bg,#fff);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong style="font-size:0.95rem;">${pt.name}</strong>
          <span class="badge">${pt.sharePct}% • ${pt.daysCount} يوم/دورة</span>
        </div>
        <div style="font-size:0.85rem;line-height:1.6;">
          <div>المبيعات: <strong>${formatMoney(pt.salesTotal)}</strong></div>
          <div>المحصّل: <strong class="text-success">${formatMoney(pt.cashTotal)}</strong></div>
          <div>المصاريف: <strong class="text-danger">${formatMoney(pt.expensesTotal)}</strong></div>
        </div>
        <div style="border-top:1px dashed var(--border,#cbd5e1);padding-top:6px;">
          <span>صافي أيامه: </span>
          <strong>${pt.netDays} يوم</strong>
        </div>
      </div>
    `
      )
      .join("");
  }

  if (tbody) {
    tbody.innerHTML = dayRows.reverse().join("");
  }
}

function renderDawerSection() {
  const startInput = document.getElementById("dawerStartDate");
  if (startInput) {
    startInput.value = state.settings.dawerStartDate || todayISO();
  }
  const shiftStartInput = document.getElementById("dayShiftStart");
  const shiftEndInput = document.getElementById("dayShiftEnd");
  if (shiftStartInput) shiftStartInput.value = state.settings.dayShiftStart || "06:00";
  if (shiftEndInput) shiftEndInput.value = state.settings.dayShiftEnd || "18:00";

  ensureCycleInitialized();

  const daySel = document.getElementById("cycleDaySelect");
  const dayPartnerSel = document.getElementById("cycleDayPartner");
  const nightPartnerSel = document.getElementById("cycleNightPartner");

  const partnerOptions = state.partners.length
    ? state.partners.map((p) => `<option value="${p.id}">${p.name} (${p.sharePct}%)</option>`).join("")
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
  renderDawerDaysAndSummary();
}

function computeProfitMetrics(period = "all") {
  const salesInPeriod = state.sales.filter((s) => isInPeriod(s.date, period));
  const paymentsInPeriod = state.payments.filter((p) => isInPeriod(p.date, period));
  const expensesInPeriod = state.expenses.filter((ex) => isInPeriod(ex.date, period));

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
  const distributableProfit = grossProfit - reserveAllocation;

  const allGrossCash =
    state.sales.reduce((a, s) => a + s.paidAmount, 0) +
    state.payments.reduce((a, p) => a + p.amount, 0) -
    state.expenses.filter((ex) => ex.source !== "reserve").reduce((a, ex) => a + ex.amount, 0);
  const allReserveAllocated = allGrossCash > 0 ? (allGrossCash * reservePct) / 100 : 0;
  const allReserveSpent = state.expenses
    .filter((ex) => ex.source === "reserve")
    .reduce((a, ex) => a + ex.amount, 0);
  const reserveBalance = allReserveAllocated - allReserveSpent;

  const totalDebts = state.customers.reduce(
    (sum, c) => sum + getCustomerSummary(c.id).remainingDebt,
    0
  );

  return {
    totalSales,
    tankerSales,
    hourSales,
    cashCollected,
    totalExpenses,
    grossProfit,
    reserveAllocation,
    distributableProfit,
    reserveBalance,
    totalDebts
  };
}

function handleSettingsSubmit(e) {
  e.preventDefault();
  if (!isOperator()) return;
  state.settings.wellName = document.getElementById("settingWellName").value.trim() || "بئر الخير للمياه";
  state.settings.currency = document.getElementById("settingCurrency").value.trim() || "ر.ي";
  state.settings.profitBasis = document.getElementById("settingProfitBasis").value;
  state.settings.reservePct = parseFloat(document.getElementById("settingReservePct").value) || 0;
  state.settings.defaultTankerRate = parseFloat(document.getElementById("settingDefaultTankerRate").value) || 0;
  state.settings.defaultHourRate = parseFloat(document.getElementById("settingDefaultHourRate").value) || 0;

  saveState();
  renderAll();
  showMessage("تم حفظ الإعدادات بنجاح.");
}

function exportBackup() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `well_backup_${todayISO()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showMessage("تم تصدير النسخة الاحتياطية.");
}

function importBackup(event) {
  if (!isOperator()) return;
  const file = event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const imported = JSON.parse(e.target.result);
      if (!imported || !Array.isArray(imported.sales)) {
        showMessage("ملف النسخة الاحتياطية غير صالح.", "error");
        return;
      }
      state = {
        ...deepClone(DEFAULT_DATA),
        ...imported,
        dawerCycleDays: Array.isArray(imported.dawerCycleDays) ? imported.dawerCycleDays : [],
        settings: {
          ...deepClone(DEFAULT_DATA.settings),
          dawerStartDate: todayISO(),
          ...(imported.settings || {})
        }
      };
      saveState();
      populateSettingsForm();
      renderAll();
      showMessage("تم استعادة النسخة الاحتياطية بنجاح.");
    } catch {
      showMessage("تعذر قراءة الملف.", "error");
    }
  };
  reader.readAsText(file);
  event.target.value = "";
}

function resetAllData() {
  if (!isOperator()) return;
  if (!confirm("تحذير: سيتم مسح جميع العمليات والعملاء والشركاء نهائياً. هل أنت متأكد؟")) return;
  state = deepClone(DEFAULT_DATA);
  saveState();
  populateSettingsForm();
  renderAll();
  showMessage("تم تصفير جميع البيانات.");
}

function renderDashboard() {
  const m = computeProfitMetrics(activePeriod);
  document.getElementById("kpiTotalSales").textContent = formatMoney(m.totalSales);
  document.getElementById("kpiSalesBreakdown").textContent =
    `وايت: ${formatMoney(m.tankerSales)} | ساعة: ${formatMoney(m.hourSales)}`;
  document.getElementById("kpiCashCollected").textContent = formatMoney(m.cashCollected);
  document.getElementById("kpiExpenses").textContent = formatMoney(m.totalExpenses);
  document.getElementById("kpiDistributableProfit").textContent = formatMoney(m.distributableProfit);
  document.getElementById("kpiReserveInfo").textContent =
    `احتياطي الصيانة (${state.settings.reservePct}%): ${formatMoney(m.reserveAllocation)}`;
  document.getElementById("kpiReserveBalance").textContent = formatMoney(m.reserveBalance);
  document.getElementById("kpiTotalDebts").textContent = formatMoney(m.totalDebts);

  const feed = [];
  state.sales.filter((s) => isInPeriod(s.date, activePeriod)).forEach((s) => {
    const cust = state.customers.find((c) => c.id === s.customerId);
    feed.push({
      date: s.date,
      type: `بيع (${s.mode === "tanker" ? "وايت" : "ساعة"})`,
      desc: `${cust ? cust.name : ""} - ${s.detailsText}`,
      partner: getPartnerName(s.partnerId),
      pay: s.remaining > 0 ? `مدفوع ${formatMoney(s.paidAmount)} / متبقي ${formatMoney(s.remaining)}` : "نقدي",
      amount: s.total,
      cls: "text-success"
    });
  });

  state.expenses.filter((ex) => isInPeriod(ex.date, activePeriod)).forEach((ex) => {
    feed.push({
      date: ex.date,
      type: `مصروف (${ex.category})`,
      desc: ex.notes || ex.category,
      partner: getPartnerName(ex.partnerId),
      pay: ex.source === "reserve" ? "احتياطي الصيانة" : "تشغيلي",
      amount: -ex.amount,
      cls: "text-danger"
    });
  });

  feed.sort((a, b) => b.date.localeCompare(a.date));
  document.getElementById("recentActivityBody").innerHTML = feed.slice(0, 10).length
    ? feed
        .slice(0, 10)
        .map(
          (item) => `
      <tr>
        <td>${item.date}</td>
        <td>${item.type}</td>
        <td>${item.desc}</td>
        <td>${item.partner}</td>
        <td>${item.pay}</td>
        <td class="${item.cls}">${formatMoney(item.amount)}</td>
      </tr>`
        )
        .join("")
    : `<tr><td colspan="6">لا توجد عمليات مسجلة بعد.</td></tr>`;
}

function renderSalesTable() {
  const q = (document.getElementById("salesSearch")?.value || "").trim().toLowerCase();
  const list = state.sales.filter((s) => {
    const cust = state.customers.find((c) => c.id === s.customerId);
    const partnerLabel = getPartnerName(s.partnerId);
    const hay = `${cust ? cust.name : ""} ${partnerLabel} ${s.detailsText} ${s.notes}`.toLowerCase();
    return !q || hay.includes(q);
  });

  document.getElementById("salesTableBody").innerHTML = list.length
    ? list
        .map((s) => {
          const cust = state.customers.find((c) => c.id === s.customerId);
          return `
        <tr>
          <td>${s.date}</td>
          <td>${s.mode === "tanker" ? "وايت" : "ساعة"}</td>
          <td>${cust ? cust.name : "-"}</td>
          <td>${getPartnerName(s.partnerId)}</td>
          <td>${s.detailsText}</td>
          <td>${formatMoney(s.total)}</td>
          <td class="text-success">${formatMoney(s.paidAmount)}</td>
          <td class="${s.remaining > 0 ? "text-warning" : ""}">${formatMoney(s.remaining)}</td>
          <td class="no-print"><button class="btn btn-danger btn-sm" onclick="deleteSale('${s.id}')">حذف</button></td>
        </tr>`;
        })
        .join("")
    : `<tr><td colspan="9">لا توجد مبيعات مسجلة.</td></tr>`;
}

function renderExpensesTable() {
  document.getElementById("expensesTableBody").innerHTML = state.expenses.length
    ? state.expenses
        .map(
          (ex) => `
      <tr>
        <td>${ex.date}</td>
        <td>${ex.category}</td>
        <td>${getPartnerName(ex.partnerId)}</td>
        <td>${ex.source === "reserve" ? "احتياطي الصيانة" : "تشغيلي"}</td>
        <td>${ex.notes || "-"}</td>
        <td class="text-danger">${formatMoney(ex.amount)}</td>
        <td class="no-print"><button class="btn btn-danger btn-sm" onclick="deleteExpense('${ex.id}')">حذف</button></td>
      </tr>`
        )
        .join("")
    : `<tr><td colspan="7">لا توجد مصروفات مسجلة.</td></tr>`;
}

function renderCustomersAndSelects() {
  const saleSelect = document.getElementById("saleCustomer");
  const paySelect = document.getElementById("paymentCustomer");

  saleSelect.innerHTML = state.customers
    .map((c) => `<option value="${c.id}">${c.name}</option>`)
    .join("");

  const creditCustomers = state.customers.filter((c) => c.id !== "c-cash");
  paySelect.innerHTML = creditCustomers.length
    ? creditCustomers.map((c) => `<option value="${c.id}">${c.name}</option>`).join("")
    : `<option value="">أضف عميلاً أولاً</option>`;

  document.getElementById("customersTableBody").innerHTML = state.customers
    .map((c) => {
      const sum = getCustomerSummary(c.id);
      return `
      <tr>
        <td>${c.name}</td>
        <td>${c.phone || "-"}</td>
        <td>${formatMoney(sum.totalPurchases)}</td>
        <td class="text-success">${formatMoney(sum.totalPaid)}</td>
        <td class="${sum.remainingDebt > 0 ? "text-danger" : ""}">${formatMoney(sum.remainingDebt)}</td>
        <td class="no-print"><button class="btn btn-light btn-sm" onclick="openStatement('${c.id}')">كشف حساب</button></td>
      </tr>`;
    })
    .join("");

  renderPaymentsTable();
}

function renderPartnersSection() {
  const sumPct = state.partners.reduce((a, p) => a + (Number(p.sharePct) || 0), 0);
  const badge = document.getElementById("sharesSumBadge");
  badge.textContent = `مجموع النسب: ${sumPct}%`;
  badge.style.background = sumPct === 100 ? "var(--success-soft)" : "var(--warning-soft)";
  badge.style.color = sumPct === 100 ? "var(--success)" : "var(--warning)";

  const hasQuickMergePair =
    state.partners.some((p) => p.name.trim() === "صادق الورافي سهم واحد" && Number(p.sharePct) === 1) &&
    state.partners.some((p) => p.name.trim() !== "صادق الورافي سهم واحد" && Number(p.sharePct) === 4);

  const existingQuickBtn = document.getElementById("quickMergeSadiqBtn");
  if (hasQuickMergePair) {
    if (!existingQuickBtn && badge.parentElement) {
      const btn = document.createElement("button");
      btn.id = "quickMergeSadiqBtn";
      btn.type = "button";
      btn.className = "btn btn-light btn-sm no-print";
      btn.textContent = "دمج صادق الورافي سهم واحد (1%) مع 4%";
      btn.onclick = mergeSadiqShareOneIntoFourPercent;
      badge.insertAdjacentElement("afterend", btn);
    }
  } else if (existingQuickBtn) {
    existingQuickBtn.remove();
  }

  const basisLabel =
    state.settings.profitBasis === "accrual"
      ? "الاستحقاق الكامل (إجمالي المبيعات - المصروفات التشغيلية)"
      : "المحصّل فعلياً (النقد الداخل - المصروفات التشغيلية)";
  document.getElementById("profitRuleSummary").textContent =
    `القاعدة النشطة: ${basisLabel} • نسبة احتياطي الصيانة المخصومة قبل التوزيع: ${state.settings.reservePct}%.`;

  const m = computeProfitMetrics("all");
  const partnerPool = Math.max(0, m.distributableProfit);

  populateAccountingPartnerSelects(todayISO(), false);

  document.getElementById("partnersTableBody").innerHTML = state.partners.length
    ? state.partners
        .map((p) => {
          const pct = Number(p.sharePct) || 0;
          const shareProfit = (partnerPool * pct) / 100;
          const withdrawn = state.payouts
            .filter((po) => po.partnerId === p.id)
            .reduce((a, po) => a + (Number(po.amount) || 0), 0);
          const netDue = shareProfit - withdrawn;
          const canMerge = state.partners.length > 1;
          const members = getPartnerMembers(p);
          const isMerged = members.length > 1 || String(p.name || "").includes("+");

          const memberButtons = isMerged
            ? members
                .map(
                  (mem, idx) =>
                    `<button class="btn btn-light btn-sm" onclick="openPartnerStatement('member:${p.id}:${idx}')">كشف ${mem.name} (${mem.sharePct}%)</button>`
                )
                .join("")
            : "";

          return `
        <tr>
          <td>${p.name}</td>
          <td>${pct}%</td>
          <td class="text-success">${formatMoney(shareProfit)}</td>
          <td class="text-warning">${formatMoney(withdrawn)}</td>
          <td class="${netDue >= 0 ? "text-info" : "text-danger"}">${formatMoney(netDue)}</td>
          <td class="no-print">
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button class="btn btn-light btn-sm" onclick="openPartnerStatement('${p.id}')">كشف حساب</button>
              ${memberButtons}
              ${isMerged ? `<button class="btn btn-light btn-sm" onclick="editMergedMembersShares('${p.id}')">تعديل نسب المدمج</button>` : ""}
              <button class="btn btn-light btn-sm" onclick="editPartnerShare('${p.id}')">تعديل</button>
              ${canMerge ? `<button class="btn btn-light btn-sm" onclick="mergePartnerWith('${p.id}')">دمج</button>` : ""}
              <button class="btn btn-danger btn-sm" onclick="deletePartner('${p.id}')">حذف</button>
            </div>
          </td>
        </tr>`;
        })
        .join("")
    : `<tr><td colspan="6">لم تتم إضافة شركاء بعد.</td></tr>`;

  document.getElementById("payoutsTableBody").innerHTML = state.payouts.length
    ? state.payouts
        .map((po) => {
          const partner = state.partners.find((p) => p.id === po.partnerId);
          return `
        <tr>
          <td>${po.date}</td>
          <td>${partner ? partner.name : "شريك محذوف"}</td>
          <td>${po.notes || "-"}</td>
          <td class="text-warning">${formatMoney(po.amount)}</td>
          <td class="no-print"><button class="btn btn-danger btn-sm" onclick="deletePayout('${po.id}')">حذف</button></td>
        </tr>`;
        })
        .join("")
    : `<tr><td colspan="5">لا توجد عمليات صرف أرباح مسجلة.</td></tr>`;

  renderPartnerStatement();
  renderDawerSection();
}

function populateSettingsForm() {
  document.getElementById("settingWellName").value = state.settings.wellName;
  document.getElementById("settingCurrency").value = state.settings.currency;
  document.getElementById("settingProfitBasis").value = state.settings.profitBasis;
  document.getElementById("settingReservePct").value = state.settings.reservePct;
  document.getElementById("settingDefaultTankerRate").value = state.settings.defaultTankerRate;
  document.getElementById("settingDefaultHourRate").value = state.settings.defaultHourRate;
}

function renderAll() {
  document.getElementById("appWellName").textContent = state.settings.wellName;
  document.title = state.settings.wellName;
  renderDashboard();
  renderSalesTable();
  renderExpensesTable();
  renderCustomersAndSelects();
  renderPartnersSection();
  applyRolePermissionsUI();
}

document.addEventListener("DOMContentLoaded", () => {
  const today = todayISO();
  ["saleDate", "expenseDate", "paymentDate", "payoutDate"].forEach((id) => {
    const el = document.getElementById(id);
    if (el && !el.value) el.value = today;
  });
  document.getElementById("tankerRate").value = state.settings.defaultTankerRate;
  document.getElementById("hourRate").value = state.settings.defaultHourRate;
  calculateSaleTotal();
  populateSettingsForm();
  renderAll();
  populateAccountingPartnerSelects(today, true);
  applyRolePermissionsUI();
  initRealtimeSync();
});

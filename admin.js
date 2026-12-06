import { firebaseConfig } from "./firebase-config.js";
import { initializeAnalytics } from "./modules/analytics.js";
import { renderMarkdown, setupMarkdownEditor } from "./modules/markdown.js";
import { formatDate, getWeekStart, dateKeyInJst, shiftDate } from "./modules/date-utils.js";
import { hydrateStudyRecords } from "./modules/study-records.js";

const FIREBASE_VERSION = "11.10.0";
const status = document.querySelector("#admin-status");
const content = document.querySelector("#admin-content");
const userLabel = document.querySelector("#admin-user");
const signOutButton = document.querySelector("#admin-sign-out");
const realtimeIndicator = document.querySelector("#admin-realtime-indicator");
const realtimeLabel = document.querySelector("#admin-realtime-label");
const announcementForm = document.querySelector("#announcement-form");
const templateForm = document.querySelector("#template-form");
const systemForm = document.querySelector("#system-form");
const announcementList = document.querySelector("#announcement-list");
const templateList = document.querySelector("#template-list");
const inquiryList = document.querySelector("#inquiry-list");
const inquiryCategoryFilter = document.querySelector("#inquiry-category-filter");
const userSummary = document.querySelector("#admin-user-summary");
const userList = document.querySelector("#admin-user-list");

let analysisState = { events: [], goals: [], quizzes: [], pools: [], tasks: [], studyTimer: null, settings: { subjects: [] } };
const openUserAnalytics = initializeAnalytics({
  getState: () => analysisState,
  getToday: () => dateKeyInJst(new Date()),
  getAllSubjects: () => {
    const subjects = new Set(analysisState.settings?.subjects || []);
    [...analysisState.goals, ...analysisState.quizzes, ...analysisState.pools, ...analysisState.tasks]
      .forEach((item) => { if (item.subject) subjects.add(item.subject); });
    return [...subjects];
  },
  getTaskSubject: (task) => analysisState.pools.find((pool) => pool.id === task.poolId)?.subject || task.subject || "",
  getTaskEventId: (task) => {
    const pool = analysisState.pools.find((item) => item.id === task.poolId);
    const goalId = pool?.goalId || pool?.sourceGoalId || task.sourceGoalId;
    const goal = analysisState.goals.find((item) => item.id === goalId);
    if (goal) return goal.eventId || "";
    const quizId = task.quizId || pool?.sourceQuizId;
    const quiz = analysisState.quizzes.find((item) => item.id === quizId);
    return quiz?.eventId || pool?.eventId || "";
  },
  getTaskStudyRecordOnDate: (task, date) => {
    const logs = task.studyLogs || [];
    const amountFromLogs = logs.reduce((total, log) => total + log.amount, 0);
    const amountOnDate = logs.filter((log) => log.date === date)
      .reduce((total, log) => total + log.amount, 0);
    const taskSeconds = task.date === date ? Number(task.studySeconds || 0) : 0;
    const runningSeconds = (task.dailyTodo || task.date === date)
      && analysisState.studyTimer?.taskId === task.id
      && analysisState.studyTimer.startedAt
      ? Math.max(0, Math.floor((Date.now() - analysisState.studyTimer.startedAt) / 1000))
      : 0;
    const loggedSeconds = logs.filter((log) => log.date === date)
      .reduce((total, log) => total + log.seconds, 0);
    const legacyAmount = task.date === date
      ? Math.max(0, Number(task.actual || 0) - amountFromLogs)
      : 0;
    return { seconds: taskSeconds + runningSeconds + loggedSeconds, amount: legacyAmount + amountOnDate };
  },
  getStudyTaskGroupKey: (task) => task.poolId || task.quizId || task.sourceGoalId || task.id,
  formatDate,
  formatDuration: formatAnalyticsDuration,
  formatCalendarDuration: formatAnalyticsCalendarDuration,
  getWeekStart,
  shiftDate,
  escapeHtml,
});

let authApi;
let firestoreApi;
let firebaseAuth;
let db;
let currentUser = null;
let adminDataGeneration = 0;
let adminDataUnsubscribers = [];
let adminDataSnapshots = new Map();
let adminDataErrors = new Set();
let adminDataSourceCount = 0;
let inquiries = [];
const allowedCategories = new Set(["info", "update", "maintenance"]);
const inquiryCategories = {
  bug: "不具合報告",
  feature: "追加機能要望",
  other: "その他",
};

function navigateToApp() {
  window.location.replace(new URL("./", window.location.href));
}

function formatAnalyticsDuration(seconds) {
  const total = Number.isFinite(Number(seconds)) ? Math.max(0, Math.floor(Number(seconds))) : 0;
  return [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60]
    .map((part) => String(part).padStart(2, "0")).join(":");
}

function formatAnalyticsCalendarDuration(seconds) {
  const total = Number.isFinite(Number(seconds)) ? Math.max(0, Math.floor(Number(seconds) / 60) * 60) : 0;
  return formatAnalyticsDuration(total);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function showStatus(message, isError = false) {
  status.textContent = message;
  status.classList.toggle("error", isError);
  status.hidden = false;
}

function updateRealtimeStatus() {
  const allSnapshotsFromServer = adminDataSourceCount > 0
    && adminDataSnapshots.size === adminDataSourceCount
    && [...adminDataSnapshots.values()].every((snapshot) => !snapshot.metadata.fromCache);
  const isLive = navigator.onLine !== false && allSnapshotsFromServer && adminDataErrors.size === 0;
  const label = navigator.onLine === false
    ? "オフライン"
    : adminDataErrors.size > 0
      ? "接続エラー"
      : isLive
        ? "リアルタイム更新中"
        : "接続確認中";

  realtimeIndicator.classList.toggle("is-live", isLive);
  realtimeIndicator.classList.toggle("is-offline", !isLive);
  realtimeLabel.textContent = label;
}

function getErrorMessage(error) {
  console.error("管理画面の処理に失敗しました。", error);
  if (error?.code === "permission-denied") {
    return "権限がありません。管理者ロールとFirestoreルールを確認してください。";
  }
  if (error?.code === "unavailable") return "Firestoreに接続できません。通信状態を確認してください。";
  return "処理に失敗しました。入力内容とFirebaseの設定を確認してください。";
}

function resetForm(form) {
  form.reset();
  form.elements.id.value = "";
  if (form === templateForm) {
    form.elements.durationDays.value = "7";
    form.elements.tasks.value = '[{"title":"例：英単語を学習","dayOffset":0}]';
  }
}

function setFormValues(form, values) {
  for (const [name, value] of Object.entries(values)) {
    const field = form.elements.namedItem(name);
    if (!field) continue;
    if (field.type === "checkbox") field.checked = Boolean(value);
    else if (name === "tasks") field.value = JSON.stringify(value, null, 2);
    else field.value = value ?? "";
  }
}

function isValidTemplateTasks(tasks, durationDays) {
  return Array.isArray(tasks)
    && tasks.length <= 100
    && tasks.every((task) => (
      task
      && typeof task.title === "string"
      && task.title.trim().length > 0
      && task.title.length <= 200
      && Number.isInteger(task.dayOffset)
      && task.dayOffset >= 0
      && task.dayOffset < durationDays
    ));
}

function renderDocuments(container, documents, type, announcementReadCounts = new Map(), totalUsers = 0) {
  if (documents.length === 0) {
    container.innerHTML = '<p class="muted-empty">登録された項目はありません。</p>';
    return;
  }
  container.innerHTML = documents.map(({ id, data }) => {
    const title = escapeHtml(data.title || "（タイトルなし）");
    const details = type === "announcement"
      ? `${escapeHtml(data.category || "info")} ・ ${data.isPublished ? "公開中" : "下書き"} ・ 既読 ${announcementReadCounts.get(id) ?? 0}/${totalUsers}人`
      : `${escapeHtml(data.durationDays ?? "未設定")}日 ・ ${data.tasks?.length ?? 0}タスク ・ ${data.isPublished ? "公開中" : "下書き"}`;
    return `<article class="admin-list-item">
      <div><strong>${title}</strong><span>${details}</span></div>
      <div class="admin-list-actions">
        <button class="button button-secondary button-small" type="button" data-edit-${type}="${escapeHtml(id)}">編集</button>
        <button class="button button-quiet button-small delete-button" type="button" data-delete-${type}="${escapeHtml(id)}">削除</button>
      </div>
    </article>`;
  }).join("");
}

function renderInquiries() {
  const category = inquiryCategoryFilter.value;
  const filtered = category === "all"
    ? inquiries
    : inquiries.filter((inquiry) => inquiry.data.category === category);
  if (!filtered.length) {
    inquiryList.innerHTML = '<p class="muted-empty">該当するお問い合わせはありません。</p>';
    return;
  }
  inquiryList.innerHTML = filtered.map(({ id, data }) => {
    const categoryLabel = inquiryCategories[data.category] || "その他";
    const createdAt = data.createdAt?.toDate
      ? new Intl.DateTimeFormat("ja-JP", {
        year: "numeric",
        month: "long",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }).format(data.createdAt.toDate())
      : "日時不明";
    return `<article class="admin-list-item inquiry-list-item" data-inquiry-id="${escapeHtml(id)}">
      <div>
        <strong>${escapeHtml(categoryLabel)} ・ ${escapeHtml(createdAt)}</strong>
        <div class="inquiry-message markdown-content">${renderMarkdown(data.message || "")}</div>
      </div>
    </article>`;
  }).join("");
}

function formatTimestamp(value) {
  const date = value?.toDate ? value.toDate() : value instanceof Date ? value : null;
  return date
    ? new Intl.DateTimeFormat("ja-JP", {
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date)
    : "記録なし";
}

function formatStudySeconds(seconds) {
  const total = Number.isSafeInteger(Number(seconds)) ? Math.max(0, Number(seconds)) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return `${hours}時間${minutes}分`;
  return `${minutes}分`;
}

function getUidFromSnapshot(snapshot) {
  const parts = snapshot.ref?.path?.split("/") || [];
  return parts[0] === "users" ? parts[1] : null;
}

function renderUserUsage(directorySnapshots, stateSnapshots, studyLogSnapshots) {
  const stateByUid = new Map();
  stateSnapshots.forEach((snapshot) => {
    const uid = getUidFromSnapshot(snapshot);
    if (uid) stateByUid.set(uid, snapshot.data());
  });

  const studySecondsByUid = new Map();
  studyLogSnapshots.forEach((snapshot) => {
    const uid = getUidFromSnapshot(snapshot);
    if (!uid) return;
    const seconds = Number(snapshot.data().seconds || 0);
    studySecondsByUid.set(uid, (studySecondsByUid.get(uid) || 0) + (Number.isSafeInteger(seconds) ? seconds : 0));
  });

  const users = directorySnapshots
    .map((snapshot) => ({ uid: snapshot.id, data: snapshot.data() }))
    .sort((a, b) => {
      const aTime = a.data.lastSeenAt?.toMillis?.() || a.data.lastSeenAt?.seconds * 1000 || 0;
      const bTime = b.data.lastSeenAt?.toMillis?.() || b.data.lastSeenAt?.seconds * 1000 || 0;
      return bTime - aTime;
    });

  const activeUsers = users.filter(({ data }) => (
    data.lastSeenAt?.toMillis?.() || data.lastActivityAt?.toMillis?.()
  )).length;
  userSummary.innerHTML = `<strong>${users.length}人</strong><span>登録済みユーザー ・ 利用記録あり ${activeUsers}人</span>`;

  if (!users.length) {
    userList.innerHTML = '<tr><td colspan="7" class="muted-empty">ログインユーザーはまだありません。</td></tr>';
    return;
  }

  userList.innerHTML = users.map(({ uid, data }) => {
    const remote = stateByUid.get(uid)?.state || {};
    const tasks = Array.isArray(remote.tasks) ? remote.tasks : [];
    const taskCount = Number.isSafeInteger(Number(data.taskCount)) ? Number(data.taskCount) : tasks.length;
    const completedCount = Number.isSafeInteger(Number(data.completedTaskCount))
      ? Number(data.completedTaskCount)
      : tasks.filter((task) => task.completed).length;
    const studySeconds = studySecondsByUid.has(uid)
      ? studySecondsByUid.get(uid)
      : (Number.isSafeInteger(Number(data.studySeconds)) ? Number(data.studySeconds) : 0);
    return `<tr>
      <td data-label="アカウント名">${escapeHtml(data.displayName || "（未設定）")}</td>
      <td data-label="メールアドレス">${escapeHtml(data.email || "（未登録）")}</td>
      <td data-label="最終ログイン">${escapeHtml(formatTimestamp(data.lastSeenAt))}</td>
      <td data-label="最終操作">${escapeHtml(formatTimestamp(data.lastActivityAt || data.updatedAt))}</td>
      <td data-label="タスク">${taskCount}件</td>
      <td data-label="完了">${completedCount}件</td>
      <td data-label="勉強時間"><button class="admin-user-analytics-button" type="button" data-open-user-analytics="${escapeHtml(uid)}" aria-label="${escapeHtml(data.displayName || data.email || "ユーザー")}の学習分析を開く">${escapeHtml(formatStudySeconds(studySeconds))}</button></td>
    </tr>`;
  }).join("");
}

function renderAdminData() {
  const announcementSnapshot = adminDataSnapshots.get("announcements");
  const templateSnapshot = adminDataSnapshots.get("templates");
  const configSnapshot = adminDataSnapshots.get("config");
  const announcementReadsSnapshot = adminDataSnapshots.get("announcementReads");
  const userDirectorySnapshot = adminDataSnapshots.get("userDirectory");
  const inquirySnapshot = adminDataSnapshots.get("inquiries");
  const stateSnapshot = adminDataSnapshots.get("state");
  const studyLogSnapshot = adminDataSnapshots.get("studyLogs");
  const announcements = announcementSnapshot.docs
    .map((snapshot) => ({ id: snapshot.id, data: snapshot.data() }))
    .sort((a, b) => String(a.data.title || "").localeCompare(String(b.data.title || ""), "ja"));
  const templates = templateSnapshot.docs
    .map((snapshot) => ({ id: snapshot.id, data: snapshot.data() }))
    .sort((a, b) => String(a.data.title || "").localeCompare(String(b.data.title || ""), "ja"));
  const announcementReadCounts = new Map();
  announcementReadsSnapshot.docs.forEach((snapshot) => {
    announcementReadCounts.set(snapshot.id, (announcementReadCounts.get(snapshot.id) || 0) + 1);
  });
  const totalUsers = userDirectorySnapshot.size;
  inquiries = inquirySnapshot.docs
    .map((snapshot) => ({ id: snapshot.id, data: snapshot.data() }))
    .sort((a, b) => {
      const aTime = a.data.createdAt?.toMillis?.() ?? 0;
      const bTime = b.data.createdAt?.toMillis?.() ?? 0;
      return bTime - aTime;
    });

  renderDocuments(announcementList, announcements, "announcement", announcementReadCounts, totalUsers);
  renderDocuments(templateList, templates, "template");
  renderInquiries();
  renderUserUsage(userDirectorySnapshot.docs, stateSnapshot.docs, studyLogSnapshot.docs);

  const config = configSnapshot.exists() ? configSnapshot.data() : {};
  systemForm.elements.maintenanceMode.checked = config.maintenanceMode === true;
  systemForm.elements.maintenanceMessage.value = typeof config.maintenanceMessage === "string"
    ? config.maintenanceMessage
    : "";
  systemForm.querySelector("[data-system-updated]").textContent = config.updatedAt?.toDate
    ? `最終更新: ${config.updatedAt.toDate().toLocaleString("ja-JP")}`
    : "未設定";
}

function stopAdminDataListeners() {
  adminDataGeneration += 1;
  adminDataUnsubscribers.forEach((unsubscribe) => unsubscribe());
  adminDataUnsubscribers = [];
  adminDataSnapshots.clear();
  adminDataErrors.clear();
  adminDataSourceCount = 0;
  updateRealtimeStatus();
}

function startAdminDataListeners() {
  stopAdminDataListeners();
  const generation = adminDataGeneration;
  const sources = [
    ["announcements", firestoreApi.collection(db, "announcements")],
    ["templates", firestoreApi.collection(db, "planTemplates")],
    ["config", firestoreApi.doc(db, "system", "config")],
    ["announcementReads", firestoreApi.collectionGroup(db, "announcementReads")],
    ["userDirectory", firestoreApi.collection(db, "userDirectory")],
    ["inquiries", firestoreApi.collection(db, "inquiries")],
    ["state", firestoreApi.collectionGroup(db, "planner")],
    ["studyLogs", firestoreApi.collectionGroup(db, "studyLogs")],
  ];
  adminDataSourceCount = sources.length;
  let initialDataRendered = false;
  showStatus("管理データをリアルタイムで読み込んでいます。");
  updateRealtimeStatus();

  sources.forEach(([key, reference]) => {
    const unsubscribe = firestoreApi.onSnapshot(reference, { includeMetadataChanges: true }, (snapshot) => {
      if (generation !== adminDataGeneration || !currentUser) return;
      adminDataSnapshots.set(key, snapshot);
      adminDataErrors.delete(key);
      updateRealtimeStatus();
      if (adminDataSnapshots.size !== sources.length) return;
      renderAdminData();
      if (!initialDataRendered) {
        showStatus("管理画面を読み込みました。リアルタイム更新中です。");
        initialDataRendered = true;
      }
    }, (error) => {
      if (generation === adminDataGeneration && currentUser) {
        adminDataErrors.add(key);
        updateRealtimeStatus();
        showStatus(getErrorMessage(error), true);
      }
    });
    adminDataUnsubscribers.push(unsubscribe);
  });
}

window.addEventListener("online", updateRealtimeStatus);
window.addEventListener("offline", updateRealtimeStatus);

inquiryCategoryFilter.addEventListener("change", renderInquiries);

async function verifyAdmin(user) {
  const token = await user.getIdTokenResult();
  return token.claims.role === "admin";
}

async function initialize() {
  try {
    const [appApi, loadedAuthApi, loadedFirestoreApi] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-auth.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-firestore.js`),
    ]);
    authApi = loadedAuthApi;
    firestoreApi = loadedFirestoreApi;
    const app = appApi.initializeApp(firebaseConfig);
    firebaseAuth = authApi.getAuth(app);
    db = firestoreApi.initializeFirestore(app, { experimentalAutoDetectLongPolling: true });

    authApi.onAuthStateChanged(firebaseAuth, async (user) => {
      stopAdminDataListeners();
      currentUser = user;
      if (!user) {
        navigateToApp();
        return;
      }
      userLabel.textContent = user.email || user.displayName || user.uid;
      userLabel.hidden = false;
      signOutButton.hidden = false;
      try {
        if (!(await verifyAdmin(user))) {
          navigateToApp();
          return;
        }
        if (currentUser?.uid !== user.uid) return;
        await firestoreApi.setDoc(
          firestoreApi.doc(db, "userDirectory", user.uid),
          {
            registered: true,
            email: user.email || "",
            displayName: user.displayName || "",
            lastSeenAt: firestoreApi.serverTimestamp(),
            updatedAt: firestoreApi.serverTimestamp(),
          },
          { merge: true },
        );
        if (currentUser?.uid !== user.uid) return;
        content.hidden = false;
        startAdminDataListeners();
      } catch (error) {
        showStatus(getErrorMessage(error), true);
      }
    }, (error) => {
      showStatus(getErrorMessage(error), true);
    });
  } catch (error) {
    showStatus(getErrorMessage(error), true);
  }
}

systemForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submitButton = systemForm.querySelector('[type="submit"]');
  submitButton.disabled = true;
  try {
    await firestoreApi.setDoc(firestoreApi.doc(db, "system", "config"), {
      maintenanceMode: systemForm.elements.maintenanceMode.checked,
      maintenanceMessage: systemForm.elements.maintenanceMessage.value.trim(),
      updatedAt: firestoreApi.serverTimestamp(),
    }, { merge: true });
    showStatus("システム設定を保存しました。");
  } catch (error) {
    showStatus(getErrorMessage(error), true);
  } finally {
    submitButton.disabled = false;
  }
});

setupMarkdownEditor(announcementForm.elements.body);

announcementForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submitButton = announcementForm.querySelector('[type="submit"]');
  submitButton.disabled = true;
  const id = announcementForm.elements.id.value;
  const isPublished = announcementForm.elements.isPublished.checked;
  try {
    if (!allowedCategories.has(announcementForm.elements.category.value)) {
      throw new Error("お知らせのカテゴリが不正です。");
    }
    const data = {
      title: announcementForm.elements.title.value.trim(),
      body: announcementForm.elements.body.value.trim(),
      category: announcementForm.elements.category.value,
      isPublished,
      updatedAt: firestoreApi.serverTimestamp(),
    };
    if (!data.title || !data.body) throw new Error("タイトルと本文を入力してください。");
    if (isPublished) data.publishedAt = firestoreApi.serverTimestamp();
    else data.publishedAt = null;

    if (id) await firestoreApi.updateDoc(firestoreApi.doc(db, "announcements", id), data);
    else await firestoreApi.addDoc(firestoreApi.collection(db, "announcements"), data);
    resetForm(announcementForm);
    showStatus("お知らせを保存しました。");
  } catch (error) {
    showStatus(error.message === "お知らせのカテゴリが不正です。"
      || error.message === "タイトルと本文を入力してください。"
      ? error.message
      : getErrorMessage(error), true);
  } finally {
    submitButton.disabled = false;
  }
});

templateForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submitButton = templateForm.querySelector('[type="submit"]');
  submitButton.disabled = true;
  try {
    const durationDays = Number(templateForm.elements.durationDays.value);
    let tasks;
    try {
      tasks = JSON.parse(templateForm.elements.tasks.value);
    } catch {
      throw new Error("タスク欄は正しいJSON配列で入力してください。");
    }
    if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
      throw new Error("期間は1〜3650日の整数で入力してください。");
    }
    if (!isValidTemplateTasks(tasks, durationDays)) {
      throw new Error("タスクは最大100件です。タイトルと期間内の整数dayOffsetを指定してください。");
    }
    const data = {
      title: templateForm.elements.title.value.trim(),
      description: templateForm.elements.description.value.trim(),
      durationDays,
      tasks: tasks.map((task) => ({ title: task.title.trim(), dayOffset: task.dayOffset })),
      isPublished: templateForm.elements.isPublished.checked,
      updatedAt: firestoreApi.serverTimestamp(),
    };
    if (!data.title) throw new Error("タイトルを入力してください。");
    const id = templateForm.elements.id.value;
    if (id) await firestoreApi.updateDoc(firestoreApi.doc(db, "planTemplates", id), data);
    else await firestoreApi.addDoc(firestoreApi.collection(db, "planTemplates"), data);
    resetForm(templateForm);
    showStatus("テンプレートを保存しました。");
  } catch (error) {
    const validationMessages = [
      "タスク欄は正しいJSON配列で入力してください。",
      "期間は1〜3650日の整数で入力してください。",
      "タスクは最大100件です。タイトルと期間内の整数dayOffsetを指定してください。",
      "タイトルを入力してください。",
    ];
    showStatus(validationMessages.includes(error.message) ? error.message : getErrorMessage(error), true);
  } finally {
    submitButton.disabled = false;
  }
});

document.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.hasAttribute("data-open-user-analytics")) {
    const uid = button.dataset.openUserAnalytics;
    const stateSnapshot = adminDataSnapshots.get("state")?.docs
      .find((snapshot) => getUidFromSnapshot(snapshot) === uid);
    if (!stateSnapshot?.exists()) {
      showStatus("このユーザーの学習データを読み込めませんでした。", true);
      return;
    }
    const storedState = stateSnapshot.data().state || {};
    analysisState = {
      ...storedState,
      events: Array.isArray(storedState.events) ? storedState.events : [],
      goals: Array.isArray(storedState.goals) ? storedState.goals : [],
      quizzes: Array.isArray(storedState.quizzes) ? storedState.quizzes : [],
      pools: Array.isArray(storedState.pools) ? storedState.pools : [],
      tasks: Array.isArray(storedState.tasks) ? storedState.tasks : [],
      studyTimer: storedState.studyTimer || null,
      settings: storedState.settings || { subjects: [] },
    };
    const records = (adminDataSnapshots.get("studyLogs")?.docs || [])
      .filter((snapshot) => getUidFromSnapshot(snapshot) === uid)
      .map((snapshot) => snapshot.data());
    if (stateSnapshot.data().studyRecordsVersion === 1) {
      hydrateStudyRecords(analysisState, records);
    }
    openUserAnalytics();
    return;
  }
  if (button.dataset.resetForm) {
    const form = document.getElementById(button.dataset.resetForm);
    if (form) resetForm(form);
    return;
  }
  const actions = [
    { type: "announcement", collection: "announcements", form: announcementForm },
    { type: "template", collection: "planTemplates", form: templateForm },
  ];
  const action = actions.find(({ type }) => (
    button.hasAttribute(`data-edit-${type}`) || button.hasAttribute(`data-delete-${type}`)
  ));
  if (!action) return;
  button.disabled = true;
  try {
    const id = button.dataset[`edit${action.type[0].toUpperCase()}${action.type.slice(1)}`]
      || button.dataset[`delete${action.type[0].toUpperCase()}${action.type.slice(1)}`];
    if (button.hasAttribute(`data-delete-${action.type}`)) {
      if (!window.confirm("この項目を削除しますか？")) return;
      await firestoreApi.deleteDoc(firestoreApi.doc(db, action.collection, id));
      showStatus("項目を削除しました。");
      return;
    }
    const snapshot = await firestoreApi.getDoc(firestoreApi.doc(db, action.collection, id));
    if (!snapshot.exists()) throw new Error("編集する項目が見つかりません。");
    setFormValues(action.form, snapshot.data());
    action.form.elements.id.value = id;
    action.form.scrollIntoView({ behavior: "smooth", block: "start" });
    action.form.elements.title.focus();
  } catch (error) {
    showStatus(getErrorMessage(error), true);
  } finally {
    button.disabled = false;
  }
});

signOutButton.addEventListener("click", async () => {
  signOutButton.disabled = true;
  try {
    await authApi.signOut(firebaseAuth);
    navigateToApp();
  } catch (error) {
    showStatus(getErrorMessage(error), true);
  } finally {
    signOutButton.disabled = false;
  }
});

initialize();

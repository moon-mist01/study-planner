import { firebaseConfig } from "./firebase-config.js";
import { initializeAnalytics } from "./modules/analytics.js";
import { renderMarkdown, setupMarkdownEditor } from "./modules/markdown.js";
import { deleteFirestoreAccountData } from "./modules/account-data.js";
import {
  addMonths,
  dateKey,
  dateKeyInJst,
  formatDate,
  formatSubmissionDate,
  getWeekStart,
  getWeekday,
  shiftDate,
} from "./modules/date-utils.js";
import {
  emptyState,
  MAX_PERIOD_COUNT,
  MAX_SUBJECT_LENGTH,
  MAX_SUBJECTS,
  isOverdueUnsubmittedSubmission,
  isSubmissionTask,
  isTaskCompletedOnDate,
  isTaskMinimumAchieved,
  mergeGuestState,
  normalizeState,
  reconcileInPeriodStatuses,
  restoreBackup,
  shouldShowTaskInPast,
  shouldShowTaskInToday,
  getLapProgress,
} from "./modules/state-model.js";
import {
  commitStudyRecordChanges,
  getStudyRecordDocuments,
  hydrateStudyRecords,
  syncStudyRecordDocuments,
  stripStudyRecords,
} from "./modules/study-records.js";
import { getDurationSeconds } from "./modules/study-time.js";

const LEGACY_STORAGE_KEY = "study-agile-state-v1";
const STORAGE_KEY_PREFIX = "study-agile-state-v1:";
const PENDING_WRITE_PREFIX = "study-agile-pending-write-v1:";
const GUEST_STORAGE_KEY = "study-planner-guest-state-v1";
const GUEST_MIGRATION_KEY = "study-planner-guest-migration-pending-v1";
const FIREBASE_VERSION = "11.10.0";
function svgIcon(paths) {
  return `<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths}</svg>`;
}

async function initializeSystemConfigAccess(user) {
  try {
    const token = await user.getIdTokenResult();
    if (currentUser?.uid !== user.uid) return;
    currentUserIsAdmin = token.claims.role === "admin";
    systemConfigUnsubscribe?.();
    systemConfigUnsubscribe = null;
    systemMaintenanceEnabled = false;
    systemMaintenanceMessage = "";
    if (currentUserIsAdmin) {
      setAuthenticatedView(authenticatedViewReady);
      return;
    }

    systemConfigUnsubscribe = firestoreApi.onSnapshot(
      firestoreApi.doc(firestoreDb, "system", "config"),
      (snapshot) => {
        const config = snapshot.exists() ? snapshot.data() : {};
        systemMaintenanceEnabled = config.maintenanceMode === true;
        systemMaintenanceMessage = typeof config.maintenanceMessage === "string"
          ? config.maintenanceMessage.trim()
          : "";
        setAuthenticatedView(authenticatedViewReady);
      },
      (error) => {
        console.error("システム設定を取得できませんでした。", error);
        const detail = error?.code === "permission-denied"
          ? "Firestoreの最新ルールをデプロイしてください。"
          : "通信状態を確認してください。";
        setAuthMessage(`メンテナンス設定を確認できませんでした。${detail}${error?.code ? ` (${error.code})` : ""}`, true);
      },
    );
  } catch (error) {
    console.error("ユーザーの管理者ロールを確認できませんでした。", error);
    if (currentUser?.uid === user.uid) {
      setAuthMessage("アカウント権限を確認できませんでした。再読み込みしてください。", true);
    }
  }
}

function updateAnnouncementUnreadUI() {
  const unreadCount = announcements.filter((announcement) => !readAnnouncementIds.has(announcement.id)).length;
  const hasUnread = Boolean(currentUser) && unreadCount > 0;
  elements.announcementsBadge.hidden = !hasUnread;
  elements.menuUnreadBadge.hidden = !hasUnread;
  elements.announcementsNavButton.setAttribute(
    "aria-label",
    hasUnread ? `お知らせ、未読${unreadCount}件` : "お知らせ",
  );
}

function renderAnnouncements() {
  const unreadCount = announcements.filter((announcement) => !readAnnouncementIds.has(announcement.id)).length;
  elements.announcementsList.innerHTML = announcements.map((announcement) => {
    const isRead = readAnnouncementIds.has(announcement.id);
    const isExpanded = expandedAnnouncementIds.has(announcement.id);
    const titleId = `announcement-title-${escapeHtml(announcement.id)}`;
    const bodyId = `announcement-body-${escapeHtml(announcement.id)}`;
    const categoryLabels = { info: "お知らせ", update: "アップデート", maintenance: "メンテナンス" };
    const category = categoryLabels[announcement.category] || categoryLabels.info;
    const publishedDate = announcement.publishedAt?.toDate
      ? new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "long", day: "numeric" })
        .format(announcement.publishedAt.toDate())
      : "";
    return `<article class="announcement-card${isRead ? " is-read" : ""}">
      <button class="announcement-toggle" type="button" data-toggle-announcement="${escapeHtml(announcement.id)}"
        aria-expanded="${isExpanded}" aria-controls="${bodyId}" aria-labelledby="${titleId}">
        <span class="announcement-unread-dot" aria-hidden="true"></span>
        <span class="announcement-heading">
          <strong id="${titleId}">${escapeHtml(announcement.title || "（タイトルなし）")}</strong>
          <span class="announcement-meta"><span class="announcement-category">${category}</span>${publishedDate ? `<time>${escapeHtml(publishedDate)}</time>` : ""}</span>
        </span>
        <span class="announcement-chevron" aria-hidden="true">⌄</span>
      </button>
      <div class="announcement-body markdown-content" id="${bodyId}"${isExpanded ? "" : " hidden"}>${renderMarkdown(announcement.body || "")}</div>
    </article>`;
  }).join("");
  elements.announcementsEmpty.hidden = isGuest || announcements.length > 0;
  if (isGuest) {
    elements.announcementsStatus.textContent = "Googleアカウントでログインするとお知らせを確認できます。";
    elements.announcementsStatus.classList.remove("error");
  } else if (announcementLoadError) {
    elements.announcementsStatus.textContent = announcementLoadError;
    elements.announcementsStatus.classList.add("error");
  } else if (announcementsLoading) {
    elements.announcementsStatus.textContent = "お知らせを読み込んでいます。";
    elements.announcementsStatus.classList.remove("error");
  } else if (announcements.length === 0) {
    elements.announcementsStatus.textContent = "";
    elements.announcementsStatus.classList.remove("error");
  } else {
    elements.announcementsStatus.textContent = unreadCount ? `未読のお知らせ ${unreadCount} 件` : "すべて既読です";
    elements.announcementsStatus.classList.remove("error");
  }
  updateAnnouncementUnreadUI();
}

function initializeAnnouncements(user) {
  announcementsUnsubscribe?.();
  announcementsUnsubscribe = null;
  const generation = ++announcementsGeneration;
  announcements = [];
  readAnnouncementIds = new Set();
  expandedAnnouncementIds = new Set();
  announcementLoadError = "";
  announcementsLoading = Boolean(user);
  renderAnnouncements();
  if (!user) return;

  const announcementsQuery = firestoreApi.query(
    firestoreApi.collection(firestoreDb, "announcements"),
    firestoreApi.where("isPublished", "==", true),
  );
  const userStateRef = firestoreApi.doc(firestoreDb, "users", user.uid, "planner", "state");
  const readsCollection = firestoreApi.collection(userStateRef, "announcementReads");
  const unsubscribeAnnouncements = firestoreApi.onSnapshot(announcementsQuery, (snapshot) => {
    if (generation !== announcementsGeneration || currentUser?.uid !== user.uid) return;
    announcements = snapshot.docs.map((announcementDoc) => ({
      id: announcementDoc.id,
      ...announcementDoc.data(),
    })).sort((left, right) => {
      const leftTime = left.publishedAt?.toMillis?.() || 0;
      const rightTime = right.publishedAt?.toMillis?.() || 0;
      return rightTime - leftTime || String(left.title || "").localeCompare(String(right.title || ""), "ja");
    });
    announcementsLoading = false;
    announcementLoadError = "";
    renderAnnouncements();
  }, (error) => {
    if (generation !== announcementsGeneration) return;
    console.error("公開お知らせを読み込めませんでした。", error);
    announcementsLoading = false;
    announcementLoadError = error.code === "permission-denied"
      ? "お知らせの読み取りが拒否されました。Firestoreルールをデプロイしてください。"
      : "お知らせを読み込めませんでした。通信状態を確認してください。";
    renderAnnouncements();
  });
  const unsubscribeReads = firestoreApi.onSnapshot(readsCollection, (snapshot) => {
    if (generation !== announcementsGeneration || currentUser?.uid !== user.uid) return;
    readAnnouncementIds = new Set(snapshot.docs.map((readDoc) => readDoc.id));
    renderAnnouncements();
  }, (error) => {
    if (generation !== announcementsGeneration) return;
    console.error("お知らせの既読状態を読み込めませんでした。", error);
    announcementLoadError = "お知らせの既読状態を読み込めませんでした。";
    renderAnnouncements();
  });
  announcementsUnsubscribe = () => {
    unsubscribeAnnouncements();
    unsubscribeReads();
  };
}

async function markAnnouncementRead(announcementId) {
  const user = currentUser;
  if (!user || readAnnouncementIds.has(announcementId)) return;
  try {
    const userStateRef = firestoreApi.doc(firestoreDb, "users", user.uid, "planner", "state");
    await firestoreApi.setDoc(
      firestoreApi.doc(userStateRef, "announcementReads", announcementId),
      { readAt: firestoreApi.serverTimestamp() },
    );
  } catch (error) {
    console.error("お知らせを既読にできませんでした。", error);
    announcementLoadError = "お知らせを既読にできませんでした。通信状態を確認してください。";
    renderAnnouncements();
  }
}

const ICONS = {
  edit: svgIcon('<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1Z"/><path d="M14.5 6.5l3 3"/>'),
  trash: svgIcon('<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5"/>'),
  back: svgIcon('<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'),
  copy: svgIcon('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'),
  check: svgIcon('<path d="M5 12.5l4.5 4.5L19 7"/>'),
  arrowRight: svgIcon('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  arrowUp: svgIcon('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  arrowDown: svgIcon('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  minus: svgIcon('<path d="M6 12h12"/>'),
  drag: svgIcon('<path d="M4 7h16M4 12h16M4 17h16"/>'),
};

const elements = {
  authScreen: document.querySelector("#auth-screen"),
  maintenanceScreen: document.querySelector("#maintenance-screen"),
  maintenanceMessage: document.querySelector("#maintenance-message"),
  authMessage: document.querySelector("#auth-message"),
  authUser: document.querySelector("#auth-user"),
  syncStatus: document.querySelector("#sync-status"),
  termsConsentCheckbox: document.querySelector("[data-accept-terms]"),
  privacyConsentCheckbox: document.querySelector("[data-accept-privacy]"),
  signUpConsent: document.querySelector("[data-sign-up-consent]"),
  guestLinkPrivacyDialog: document.querySelector("#guest-link-privacy-dialog"),
  guestLinkPrivacyCheckbox: document.querySelector("[data-guest-link-privacy-consent]"),
  guestLinkPrivacyAcceptButton: document.querySelector("[data-guest-link-accept]"),
  guestLinkPrivacyCancelButton: document.querySelector("[data-guest-link-cancel]"),
  loginButtons: document.querySelectorAll("[data-google-login]"),
  signUpButton: document.querySelector("[data-google-sign-up]"),
  guestSignInButton: document.querySelector("[data-guest-sign-in]"),
  guestSignInHint: document.querySelector("[data-guest-sign-in-hint]"),
  signOutButton: document.querySelector("#google-sign-out"),
  retryButton: document.querySelector("[data-auth-retry]"),
  dashboard: document.querySelector("#dashboard"),
  guestWarning: document.querySelector("#guest-warning"),
  guestWarningSignInButton: document.querySelector("[data-guest-warning-sign-in]"),
  guestWarningDismissButton: document.querySelector("[data-guest-warning-dismiss]"),
  guestWarningStatus: document.querySelector("[data-guest-warning-status]"),
  syncError: document.querySelector("#sync-error"),
  syncErrorMessage: document.querySelector("#sync-error-message"),
  retrySyncButton: document.querySelector("#retry-sync"),
  dateLabel: document.querySelector("#today-label"),
  summary: document.querySelector("#today-summary"),
  tasks: document.querySelector("#today-list"),
  tasksEmpty: document.querySelector("#today-empty"),
  dailyTasks: document.querySelector("#daily-todo-list"),
  dailyTasksEmpty: document.querySelector("#daily-todo-empty"),
  dailyTaskFields: document.querySelector("#task-daily-fields"),
  carryOverdueTasks: document.querySelector("#carry-overdue-tasks"),
  pastTasks: document.querySelector("#past-task-list"),
  pastTasksEmpty: document.querySelector("#past-task-empty"),
  events: document.querySelector("#event-list"),
  eventsEmpty: document.querySelector("#event-empty"),
  futureEvents: document.querySelector("#future-event-list"),
  futureEventsEmpty: document.querySelector("#future-event-empty"),
  pastEvents: document.querySelector("#past-event-list"),
  pastEventsEmpty: document.querySelector("#past-event-empty"),
  eventDialog: document.querySelector("#event-dialog"),
  quizzes: document.querySelector("#quiz-list"),
  quizzesEmpty: document.querySelector("#quiz-empty"),
  quizDialog: document.querySelector("#quiz-dialog"),
  pools: document.querySelector("#pool-list"),
  poolsEmpty: document.querySelector("#pool-empty"),
  pastPoolsSection: document.querySelector("#past-pools"),
  pastPools: document.querySelector("#past-pool-list"),
  goalDialog: document.querySelector("#goal-dialog"),
  poolDialog: document.querySelector("#pool-dialog"),
  taskDialog: document.querySelector("#task-dialog"),
  taskDetailsDialog: document.querySelector("#task-details-dialog"),
  returnTaskDialog: document.querySelector("#return-task-dialog"),
  completeDialog: document.querySelector("#complete-dialog"),
  dailyCompleteDialog: document.querySelector("#daily-complete-dialog"),
  carryPoolDialog: document.querySelector("#carry-pool-dialog"),
  carryOverdueDialog: document.querySelector("#carry-overdue-dialog"),
  studyLogDialog: document.querySelector("#study-log-dialog"),
  settingsView: document.querySelector("#settings-view"),
  announcementsView: document.querySelector("#announcements-view"),
  announcementsList: document.querySelector("#announcement-list"),
  announcementsStatus: document.querySelector("#announcements-status"),
  announcementsEmpty: document.querySelector("#announcements-empty"),
  announcementsBadge: document.querySelector("[data-announcements-badge]"),
  menuUnreadBadge: document.querySelector("[data-menu-unread-badge]"),
  announcementsNavButton: document.querySelector(".announcements-nav-item"),
  settingsDialog: document.querySelector("#settings-view"),
  settingsSubjects: document.querySelector("#settings-subject-list"),
  guestConnectSection: document.querySelector("[data-guest-connect]"),
  googleConnected: document.querySelector("[data-google-connected]"),
  connectGoogleButton: document.querySelector("[data-connect-google]"),
  connectGoogleStatus: document.querySelector("[data-connect-google-status]"),
  accountDeleteSection: document.querySelector("[data-account-delete-section]"),
  menuDialog: document.querySelector("#menu-dialog"),
  contactDialog: document.querySelector("#contact-dialog"),
  adminPageLink: document.querySelector("[data-admin-page-link]"),
  bottomNav: document.querySelector(".bottom-nav"),
  calendarView: document.querySelector("#calendar-view"),
  recordingView: document.querySelector("#recording-view"),
  recordingTaskSelect: document.querySelector("#recording-task-select"),
  recordingTaskList: document.querySelector("#recording-task-list"),
  recordingTaskEmpty: document.querySelector("#recording-task-empty"),
  recordingSession: document.querySelector("#recording-session"),
  recordingTaskTitle: document.querySelector("#recording-task-title"),
  recordingElapsed: document.querySelector("#recording-elapsed"),
  recordingClock: document.querySelector("#recording-clock"),
  recordingStart: document.querySelector("#recording-start"),
  recordingPause: document.querySelector("#recording-pause"),
  recordingEnd: document.querySelector("#recording-end"),
  calendarMonth: document.querySelector("#calendar-month"),
  calendarGrid: document.querySelector("#calendar-grid"),
  miniCalendarMonth: document.querySelector("#mini-calendar-month"),
  miniCalendarGrid: document.querySelector("#mini-calendar-grid"),
  miniCalendarPopover: document.querySelector("#mini-calendar-popover"),
  miniCalendarAgendaTitle: document.querySelector("#mini-calendar-agenda-title"),
  miniCalendarAgenda: document.querySelector("#mini-calendar-agenda"),
  miniCalendarAgendaEmpty: document.querySelector("#mini-calendar-agenda-empty"),
  calendarAgendaTitle: document.querySelector("#calendar-agenda-title"),
  calendarAgenda: document.querySelector("#calendar-agenda-list"),
  calendarAgendaEmpty: document.querySelector("#calendar-agenda-empty"),
  calendarStudyTotal: document.querySelector("#calendar-study-total"),
  calendarStudyList: document.querySelector("#calendar-study-list"),
  calendarStudyEmpty: document.querySelector("#calendar-study-empty"),
  calendarArchiveTotal: document.querySelector("#calendar-archive-total"),
  calendarArchiveMonthList: document.querySelector("#calendar-archive-month-list"),
  calendarArchiveEmpty: document.querySelector("#calendar-archive-empty"),
};

let today = dateKeyInJst(new Date());
let calendarMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let selectedCalendarDate = today;
let miniCalendarSelectedDate = "";
let calendarRenderedMinute = -1;
const openArchiveMonths = new Set();
const subjectFilters = new Map([
  ["today", new Set()],
  ["events", new Set()],
  ["quizzes", new Set()],
  ["pools", new Set()],
  ["past", new Set()],
  ["calendar", new Set()],
]);
let state = emptyState();
let selectingRecordingTask = false;
let recordingEndTaskId = null;
let currentUser = null;
let isGuest = false;
let guestWarningDismissed = false;
let firebaseAuth = null;
let firebaseAuthApi = null;
let firestoreDb = null;
let firestoreStateRef = null;
let firestoreApi = null;
let systemConfigUnsubscribe = null;
let announcementsUnsubscribe = null;
let systemMaintenanceEnabled = false;
let currentUserIsAdmin = false;
let authenticatedViewReady = false;
let announcements = [];
let readAnnouncementIds = new Set();
let expandedAnnouncementIds = new Set();
let announcementsLoading = false;
let announcementLoadError = "";
let announcementsGeneration = 0;
let saveQueue = Promise.resolve();
const cloudStudyRecordsByUser = new Map();
let legacyDataPendingMigration = false;
let authLoadGeneration = 0;
let accountDeletionInProgress = false;
let systemMaintenanceMessage = "";
let authSignInInProgress = false;
let googleAuthAttemptInProgress = false;
let deferredGoogleAuthUser = null;
let rejectedGoogleAuthUserId = "";
function createId() {
  return crypto.randomUUID();
}

function readLocalState(key) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? null : normalizeState(JSON.parse(value), createId);
  } catch (error) {
    console.error("保存データを読み込めませんでした。", error);
    throw new Error("このブラウザに保存されたデータを読み込めませんでした。", { cause: error });
  }
}

function saveState({ deferRender = false } = {}) {
  if (accountDeletionInProgress || (!isGuest && (!currentUser || !firestoreStateRef))) {
    console.error("ログイン状態を確認できないため、データを保存できません。");
    return false;
  }
  if (state.studyTimer && !state.tasks.some((task) => task.id === state.studyTimer.taskId)) {
    state.studyTimer = null;
  }
  const updatedAt = Date.now();
  if (isGuest) {
    try {
      localStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(state));
    } catch (error) {
      console.error("ゲストデータをこのブラウザに保存できませんでした。", error);
      setAuthMessage("このブラウザにデータを保存できませんでした。空き容量とブラウザの設定を確認してください。", true);
      return false;
    }
    if (!deferRender) render();
    setAuthMessage("ゲスト利用中・このブラウザに保存");
    return true;
  }
  try {
    localStorage.setItem(`${STORAGE_KEY_PREFIX}${currentUser.uid}`, JSON.stringify(state));
    localStorage.setItem(`${PENDING_WRITE_PREFIX}${currentUser.uid}`, String(updatedAt));
  } catch (error) {
    console.error("データを保存できませんでした。", error);
    setAuthMessage("この端末の一時保存に失敗しました。クラウドへの保存を試みています。", true);
  }
  if (!deferRender) render();
  const user = currentUser;
  const stateRef = firestoreStateRef;
  const snapshot = JSON.parse(JSON.stringify(state));
  queueCloudWrite(user, stateRef, snapshot, updatedAt);
  return true;
}

function queueCloudWrite(user, stateRef, data, updatedAt) {
  saveQueue = saveQueue
    .then(() => writeCloudState(stateRef, data, updatedAt, user.uid))
    .then(() => {
      clearPendingWrite(user.uid, updatedAt);
      if (currentUser?.uid === user.uid) setAuthMessage("同期済み");
      if (legacyDataPendingMigration) {
        removeLegacyData();
        legacyDataPendingMigration = false;
      }
    })
    .catch((error) => {
      console.error("Firestoreへのデータ保存に失敗しました。", error);
      if (currentUser?.uid === user.uid) {
        setAuthMessage("同期に失敗しました。通信状態を確認して再同期してください。", true);
      }
    });
  return saveQueue;
}

async function writeCloudState(stateRef, data, updatedAt = Date.now(), uid) {
  await writeCloudStudyRecords(stateRef, data, uid);
  await firestoreApi.setDoc(stateRef, {
    state: stripStudyRecords(data),
    studyRecordsVersion: 1,
    clientUpdatedAt: updatedAt,
    updatedAt: firestoreApi.serverTimestamp(),
  });
  await firestoreApi.setDoc(
    firestoreApi.doc(firestoreDb, "userDirectory", uid),
    {
      registered: true,
      email: currentUser?.email || "",
      displayName: currentUser?.displayName || "",
      lastActivityAt: firestoreApi.serverTimestamp(),
      updatedAt: firestoreApi.serverTimestamp(),
      clientUpdatedAt: updatedAt,
      taskCount: Array.isArray(data.tasks) ? data.tasks.length : 0,
      completedTaskCount: Array.isArray(data.tasks) ? data.tasks.filter((task) => task.completed).length : 0,
      studySeconds: [...getStudyRecordDocuments(data).values()]
        .reduce((total, record) => total + record.seconds, 0),
    },
    { merge: true },
  );
}

async function writeCloudStudyRecords(stateRef, data, uid) {
  const collectionRef = firestoreApi.collection(stateRef, "studyLogs");
  const existing = cloudStudyRecordsByUser.get(uid) || new Map();
  const desired = getStudyRecordDocuments(data);
  const synced = await syncStudyRecordDocuments(existing, desired, (writes) => (
    commitStudyRecordChanges(writes, {
      createBatch: () => firestoreApi.writeBatch(firestoreDb),
      getRecordRef: (id) => firestoreApi.doc(collectionRef, id),
    })
  ));
  cloudStudyRecordsByUser.set(uid, synced);
}

function clearPendingWrite(uid, updatedAt) {
  const key = `${PENDING_WRITE_PREFIX}${uid}`;
  try {
    if (Number(localStorage.getItem(key)) === updatedAt) localStorage.removeItem(key);
  } catch (error) {
    console.error("同期済み状態を更新できませんでした。", error);
  }
}

function removeLegacyData() {
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch (error) {
    console.error("移行済みデータをブラウザから削除できませんでした。", error);
  }
}

function setAuthMessage(message, isError = false) {
  if (isError) setLoader("hidden");
  elements.authMessage.style.whiteSpace = "pre-line";
  elements.authMessage.textContent = message;
  elements.authMessage.classList.toggle("error", isError);
  elements.syncStatus.textContent = message;
  elements.syncStatus.classList.toggle("error", isError);
  elements.syncErrorMessage.textContent = message;
  elements.syncError.hidden = !isError || !currentUser || elements.dashboard.hidden;
}

function updateAuthConsentControls() {
  const hasAcceptedTerms = elements.termsConsentCheckbox.checked;
  const hasAcceptedPrivacy = elements.privacyConsentCheckbox.checked;
  const canAuthenticate = Boolean(firebaseAuth && firebaseAuthApi && firestoreDb && firestoreApi)
    && !currentUser
    && !firebaseAuth.currentUser
    && !authSignInInProgress;
  elements.loginButtons.forEach((button) => { button.disabled = !canAuthenticate; });
  elements.signUpButton.disabled = !canAuthenticate || !hasAcceptedTerms || !hasAcceptedPrivacy;
  elements.guestSignInButton.disabled = !hasAcceptedTerms || Boolean(currentUser) || authSignInInProgress;
}

elements.termsConsentCheckbox.addEventListener("change", updateAuthConsentControls);
elements.privacyConsentCheckbox.addEventListener("change", updateAuthConsentControls);
elements.guestLinkPrivacyCheckbox.addEventListener("change", () => {
  elements.guestLinkPrivacyAcceptButton.disabled = !elements.guestLinkPrivacyCheckbox.checked;
});
elements.guestLinkPrivacyCancelButton.addEventListener("click", () => {
  elements.guestLinkPrivacyDialog.close("cancel");
});
elements.guestLinkPrivacyAcceptButton.addEventListener("click", () => {
  if (!elements.guestLinkPrivacyCheckbox.checked) return;
  elements.guestLinkPrivacyDialog.close("accept");
});

function requestGuestPrivacyConsent() {
  elements.guestLinkPrivacyCheckbox.checked = false;
  elements.guestLinkPrivacyAcceptButton.disabled = true;
  elements.guestLinkPrivacyDialog.returnValue = "cancel";
  return new Promise((resolve) => {
    elements.guestLinkPrivacyDialog.addEventListener("close", () => {
      resolve(elements.guestLinkPrivacyDialog.returnValue === "accept"
        && elements.guestLinkPrivacyCheckbox.checked);
    }, { once: true });
    elements.guestLinkPrivacyDialog.showModal();
  });
}

function setAuthenticatedView(isReady) {
  authenticatedViewReady = isReady;
  elements.adminPageLink.hidden = !currentUser || !currentUserIsAdmin;
  updateAnnouncementUnreadUI();
  const showMaintenance = isReady && currentUser && !currentUserIsAdmin && systemMaintenanceEnabled;
  elements.authScreen.hidden = isReady || showMaintenance;
  elements.dashboard.hidden = !isReady || showMaintenance;
  elements.maintenanceScreen.hidden = !showMaintenance;
  if (showMaintenance) {
    elements.maintenanceMessage.textContent = systemMaintenanceMessage
      || "しばらくしてから再度アクセスしてください。";
  }
  elements.recordingView.hidden = true;
  elements.settingsView.hidden = true;
  document.body.classList.remove("recording-fullscreen");
  if (showMaintenance) elements.announcementsView.hidden = true;
  elements.guestWarning.hidden = !isGuest || guestWarningDismissed;
  elements.authUser.hidden = !currentUser && !isGuest;
  elements.authUser.textContent = isGuest ? "ゲスト" : currentUser?.displayName || currentUser?.email || "";
  elements.authUser.title = currentUser?.email || "";
  elements.syncStatus.hidden = !currentUser && !isGuest;
  elements.signOutButton.hidden = !currentUser;
  elements.guestConnectSection.hidden = !isGuest;
  elements.googleConnected.hidden = !currentUser;
  elements.accountDeleteSection.hidden = !currentUser;
  elements.loginButtons.forEach((button) => {
    button.hidden = Boolean(currentUser) || isGuest;
  });
  elements.signUpButton.hidden = Boolean(currentUser) || isGuest;
  elements.signUpConsent.hidden = elements.signUpButton.hidden;
  const canSignIn = [...elements.loginButtons].some((button) => !button.hidden);
  elements.guestSignInButton.hidden = !canSignIn;
  updateAuthConsentControls();
  elements.guestSignInHint.hidden = !canSignIn;
  elements.retryButton.hidden = (!currentUser && !isGuest) || isReady;
}
const authLoader = document.createElement("div");
authLoader.className = "auth-loader";
authLoader.setAttribute("aria-hidden", "true");
authLoader.innerHTML = `<svg viewBox="0 0 48 48">
  <circle class="auth-loader-track" cx="24" cy="24" r="20" />
  <circle class="auth-loader-ring" cx="24" cy="24" r="20" pathLength="100" />
  <path class="auth-loader-check" d="M15 24.5l6 6L33.5 18" pathLength="100" />
</svg>`;
elements.authMessage.before(authLoader);

function setLoader(status) {
  authLoader.hidden = status === "hidden";
  authLoader.classList.toggle("is-done", status === "done");
}

function isFirebaseConfigured() {
  return ["apiKey", "authDomain", "projectId", "appId"].every((key) => (
    typeof firebaseConfig[key] === "string" && firebaseConfig[key].trim().length > 0
  ));
}

function getAccountLoadErrorMessage(error) {
  if (error?.code === "permission-denied") {
    return "Firestoreへのアクセスが拒否されました。Firebase ConsoleでプロジェクトとFirestoreルールの公開状態を確認してください。 (permission-denied)";
  }
  if (error?.code === "unavailable") {
    return "Firestoreに接続できません。通信状態を確認して再読み込みしてください。 (unavailable)";
  }
  if (error?.code === "failed-precondition") {
    return "Firestoreの設定を確認できませんでした。Firebase ConsoleでFirestore Databaseが作成済みか確認してください。 (failed-precondition)";
  }
  const errorCode = typeof error?.code === "string" ? ` (${error.code})` : "";
  return `データを読み込めませんでした。通信状態を確認し、再読み込みしてください。${errorCode}`;
}

function getGoogleSignInErrorMessage(error) {
  const messages = {
    "auth/unauthorized-domain": "このサイトのドメインがFirebase Authenticationで許可されていません。Firebase ConsoleのAuthentication → Settings → Authorized domainsに現在のドメインを追加してください。",
    "auth/operation-not-allowed": "Firebase ConsoleでAuthenticationのGoogleログインを有効にしてください。",
    "auth/popup-blocked": "ブラウザがログイン用ポップアップをブロックしました。ポップアップを許可して再試行してください。",
    "auth/popup-closed-by-user": "ログイン画面が閉じられました。もう一度お試しください。",
    "auth/cancelled-popup-request": "別のログイン画面が開かれたため、この操作はキャンセルされました。",
    "auth/network-request-failed": "Firebaseに接続できません。通信状態や広告・トラッキング防止機能を確認してください。",
    "auth/invalid-api-key": "FirebaseのWeb APIキーが無効です。firebase-config.jsとGoogle CloudのAPIキー設定を確認してください。",
    "auth/invalid-credential": "Google認証情報を確認できませんでした。Firebase ConsoleのGoogleログイン設定とOAuth設定を確認してください。",
    "auth/unauthorized-continue-uri": "ログイン後の遷移先ドメインが許可されていません。Firebase Authenticationの承認済みドメインを確認してください。",
    "auth/too-many-requests": "試行回数が多すぎます。しばらく待ってから再試行してください。",
  };
  const code = typeof error?.code === "string" ? error.code : "";
  const detail = code ? ` (${code})` : "";
  return `${messages[code] || "Googleログインに失敗しました。Firebaseの設定とブラウザのコンソールを確認してください。"}${detail}`;
}

async function loadUserState(user) {
  const generation = ++authLoadGeneration;
  let loadStage = "Firestoreのドキュメント参照を作成";
  let taskProgressReconciled = false;
  let guestState = null;
  currentUser = user;
  isGuest = false;
  firestoreStateRef = null;
  state = emptyState();
  setAuthenticatedView(false);
  setLoader("loading");
  setAuthMessage("アカウントのデータを読み込んでいます。");
  try {
    guestState = localStorage.getItem(GUEST_MIGRATION_KEY) === "true"
      ? readLocalState(GUEST_STORAGE_KEY)
      : null;
    const stateRef = firestoreApi.doc(firestoreDb, "users", user.uid, "planner", "state");
    loadStage = "ユーザー情報とFirestoreデータを並列取得";
    const [, remoteSnapshot, recordSnapshot] = await Promise.all([
      firestoreApi.setDoc(
        firestoreApi.doc(firestoreDb, "userDirectory", user.uid),
        {
          registered: true,
          email: user.email || "",
          displayName: user.displayName || "",
          lastSeenAt: firestoreApi.serverTimestamp(),
          updatedAt: firestoreApi.serverTimestamp(),
        },
        { merge: true },
      ),
      firestoreApi.getDoc(stateRef),
      firestoreApi.getDocs(firestoreApi.collection(stateRef, "studyLogs")),
    ]);
    if (generation !== authLoadGeneration) return;
    const remoteStudyRecords = new Map(recordSnapshot.docs.map((recordDoc) => [recordDoc.id, recordDoc.data()]));
    cloudStudyRecordsByUser.set(user.uid, remoteStudyRecords);

    loadStage = "Firestoreのユーザーデータを処理";
    let shouldSeedCloud = false;
    let cloudWriteAt = Date.now();
    if (remoteSnapshot.exists()) {
      const remoteData = remoteSnapshot.data();
      loadStage = "端末に保存された同期状態を確認";
      const pendingAt = Number(localStorage.getItem(`${PENDING_WRITE_PREFIX}${user.uid}`) || 0);
      const remoteUpdatedAt = Number(remoteData.clientUpdatedAt || 0);
      const cachedState = pendingAt > remoteUpdatedAt
        ? readLocalState(`${STORAGE_KEY_PREFIX}${user.uid}`)
        : null;
      if (cachedState) {
        state = cachedState;
        shouldSeedCloud = true;
        cloudWriteAt = pendingAt;
      } else {
        state = normalizeState(remoteData.state, createId);
        if (remoteData.studyRecordsVersion === 1) {
          hydrateStudyRecords(state, remoteStudyRecords.values());
        } else {
          shouldSeedCloud = true;
        }
      }
    } else {
      loadStage = "端末に保存されたユーザーデータを確認";
      const cachedState = readLocalState(`${STORAGE_KEY_PREFIX}${user.uid}`);
      if (cachedState) {
        state = cachedState;
        shouldSeedCloud = true;
      } else {
        const legacyState = readLocalState(LEGACY_STORAGE_KEY);
        if (legacyState) {
          state = legacyState;
          legacyDataPendingMigration = true;
          shouldSeedCloud = true;
        }
      }
    }
    if (guestState) {
      state = mergeGuestState(state, guestState, createId);
      shouldSeedCloud = true;
    }
    taskProgressReconciled = state.pools.reduce(
      (changed, pool) => syncTaskProgress(pool.id) || changed,
      false,
    );
    taskProgressReconciled = reconcileInPeriodStatuses(state.pools, state.tasks, today) || taskProgressReconciled;
    loadStage = "端末にユーザーデータを一時保存";
    firestoreStateRef = stateRef;
    try {
      localStorage.setItem(`${STORAGE_KEY_PREFIX}${user.uid}`, JSON.stringify(state));
    } catch (error) {
      console.error("データの一時保存に失敗しました。", error);
    }

    if (shouldSeedCloud) {
      loadStage = "初回データをFirestoreに保存";
      await writeCloudState(stateRef, state, cloudWriteAt, user.uid);
      clearPendingWrite(user.uid, cloudWriteAt);
      taskProgressReconciled = false;
      if (legacyDataPendingMigration) {
        removeLegacyData();
        legacyDataPendingMigration = false;
      }
      if (guestState) {
        try {
          localStorage.removeItem(GUEST_STORAGE_KEY);
          localStorage.removeItem(GUEST_MIGRATION_KEY);
        } catch (error) {
          console.error("Google連携後の移行状態をブラウザから削除できませんでした。", error);
          elements.googleConnected.textContent = "Googleアカウントと連携済みです。クラウドへの移行は完了しましたが、ブラウザ内のゲストデータを削除できませんでした。";
        }
      }
    }
  } catch (error) {
    console.error("アカウントのデータを読み込めませんでした。", {
      stage: loadStage,
      name: error?.name,
      message: error?.message,
      code: error?.code,
      stack: error?.stack,
      error,
    });
    if (generation !== authLoadGeneration) return;
    setAuthenticatedView(false);
    setLoader("hidden");
    setAuthMessage(`${getAccountLoadErrorMessage(error)} [処理: ${loadStage}]`, true);
    return;
  }
  if (generation !== authLoadGeneration) return;
  setLoader("hidden");
  elements.retryButton.hidden = true;
  setAuthenticatedView(true);
  setAuthMessage("同期済み");
  const schedulesMoved = moveDueSchedulesToPools();
  const pastTasksCompleted = completeAchievedPastTasks();
  if (schedulesMoved || taskProgressReconciled || pastTasksCompleted) saveState();
  else render();
}

function handleAuthStateChange(user) {
  if (user?.uid === rejectedGoogleAuthUserId) return;
  if (!user) rejectedGoogleAuthUserId = "";
  if (user) {
    initializeAnnouncements(user);
    void initializeSystemConfigAccess(user);
    loadUserState(user);
    return;
  }

  initializeAnnouncements(null);
  announcementsUnsubscribe?.();
  announcementsUnsubscribe = null;
  announcementsGeneration += 1;
  announcements = [];
  readAnnouncementIds = new Set();
  expandedAnnouncementIds = new Set();
  announcementsLoading = false;
  announcementLoadError = "";
  renderAnnouncements();
  systemConfigUnsubscribe?.();
  systemConfigUnsubscribe = null;
  systemMaintenanceEnabled = false;
  systemMaintenanceMessage = "";
  currentUserIsAdmin = false;
  if (isGuest) return;
  setLoader("hidden");
  authLoadGeneration += 1;
  currentUser = null;
  isGuest = false;
  firestoreStateRef = null;
  cloudStudyRecordsByUser.clear();
  state = emptyState();
  legacyDataPendingMigration = false;
  elements.calendarView.hidden = true;
  elements.announcementsView.hidden = true;
  setAuthenticatedView(false);
  setAuthMessage(`Googleアカウントでログインしてください。
新規登録には利用規約とプライバシーポリシーへの同意が必要です。`);
}

async function initializeAuth() {
  if (!isFirebaseConfigured()) {
    setAuthMessage("GoogleログインにはFirebaseの設定が必要です。ゲストとしての利用は可能です。", true);
    return;
  }
  try {
    const [appApi, authApi, dbApi] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-auth.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-firestore.js`),
    ]);
    const app = appApi.initializeApp(firebaseConfig);
    firebaseAuth = authApi.getAuth(app);
    firebaseAuthApi = authApi;
    firestoreDb = dbApi.initializeFirestore(app, {
      experimentalAutoDetectLongPolling: true,
    });
    firestoreApi = dbApi;
    updateAuthConsentControls();
    setAuthMessage(`既存のGoogleアカウントでログインしてください。
新規登録には利用規約とプライバシーポリシーへの同意が必要です。ゲスト利用もできます。`);
    authApi.onAuthStateChanged(firebaseAuth, (user) => {
      if (googleAuthAttemptInProgress && user) {
        deferredGoogleAuthUser = user;
        return;
      }
      handleAuthStateChange(user);
    });
  } catch (error) {
    console.error("Firebaseを初期化できませんでした。", error);
    setAuthMessage("Firebaseを初期化できませんでした。設定とネットワークを確認してください。", true);
  }
}

async function rejectGoogleAuthResult(user, { removeAccount, message }) {
  googleAuthAttemptInProgress = false;
  deferredGoogleAuthUser = null;
  rejectedGoogleAuthUserId = user.uid;
  try {
    if (removeAccount) {
      await firebaseAuthApi.deleteUser(user);
    } else {
      await firebaseAuthApi.signOut(firebaseAuth);
    }
    setAuthMessage(message);
  } catch (error) {
    console.error("Google認証の後処理に失敗しました。", error);
    if (firebaseAuth.currentUser?.uid === user.uid) {
      try {
        await firebaseAuthApi.signOut(firebaseAuth);
      } catch (signOutError) {
        console.error("Googleアカウントからログアウトできませんでした。", signOutError);
      }
    }
    const remainsSignedIn = firebaseAuth.currentUser?.uid === user.uid;
    setAuthMessage(
      `${message} ${remainsSignedIn
        ? "アカウントの削除またはログアウトを完了できませんでした。再読み込みして状態を確認してください。"
        : "アカウントを削除できなかったため、ログアウトしました。必要であれば新規登録からやり直してください。"}`,
      true,
    );
  }
}

async function authenticateWithGoogle(action) {
  if (!firebaseAuth || !firebaseAuthApi || authSignInInProgress || firebaseAuth.currentUser) return;
  const isSignUp = action === "sign-up";
  if (isSignUp
    && (!elements.termsConsentCheckbox.checked || !elements.privacyConsentCheckbox.checked)) return;

  authSignInInProgress = true;
  googleAuthAttemptInProgress = true;
  deferredGoogleAuthUser = null;
  updateAuthConsentControls();
  setAuthMessage(isSignUp
    ? "Googleアカウントで新規登録しています。"
    : "Googleアカウントでログインしています。");
  try {
    const result = await firebaseAuthApi.signInWithPopup(
      firebaseAuth,
      new firebaseAuthApi.GoogleAuthProvider(),
    );
    const additionalUserInfo = firebaseAuthApi.getAdditionalUserInfo(result);
    if (!additionalUserInfo) {
      await rejectGoogleAuthResult(result.user, {
        removeAccount: false,
        message: "Googleアカウントの登録状態を確認できないため、認証を完了できませんでした。",
      });
      return;
    }
    if (!isSignUp && additionalUserInfo.isNewUser) {
      await rejectGoogleAuthResult(result.user, {
        removeAccount: true,
        message: "このGoogleアカウントは未登録です。利用規約とプライバシーポリシーに同意して、新規登録からお進みください。",
      });
      return;
    }
    if (isSignUp && !additionalUserInfo.isNewUser) {
      await rejectGoogleAuthResult(result.user, {
        removeAccount: false,
        message: "このGoogleアカウントは登録済みです。ログインボタンからお進みください。",
      });
      return;
    }

    googleAuthAttemptInProgress = false;
    const deferredUser = deferredGoogleAuthUser;
    deferredGoogleAuthUser = null;
    if (deferredUser?.uid === result.user.uid) handleAuthStateChange(deferredUser);
  } catch (error) {
    const authenticatedUser = deferredGoogleAuthUser || firebaseAuth.currentUser;
    googleAuthAttemptInProgress = false;
    deferredGoogleAuthUser = null;
    if (authenticatedUser) {
      rejectedGoogleAuthUserId = authenticatedUser.uid;
      try {
        await firebaseAuthApi.signOut(firebaseAuth);
      } catch (signOutError) {
        console.error("Googleアカウントからログアウトできませんでした。", signOutError);
      }
    }
    console.error("Google認証に失敗しました。", error);
    setAuthMessage(getGoogleSignInErrorMessage(error), true);
  } finally {
    authSignInInProgress = false;
    updateAuthConsentControls();
  }
}

elements.loginButtons.forEach((button) => {
  button.addEventListener("click", () => authenticateWithGoogle("login"));
});
elements.signUpButton.addEventListener("click", () => authenticateWithGoogle("sign-up"));

elements.guestSignInButton.addEventListener("click", () => {
  if (!elements.termsConsentCheckbox.checked) return;
  try {
    state = readLocalState(GUEST_STORAGE_KEY) || emptyState();
    currentUser = null;
    firestoreStateRef = null;
    isGuest = true;
    guestWarningDismissed = false;
    initializeAnnouncements(null);
    setAuthenticatedView(true);
    setAuthMessage("ゲスト利用中・このブラウザに保存");
    const schedulesMoved = moveDueSchedulesToPools();
    const pastTasksCompleted = completeAchievedPastTasks();
    if (schedulesMoved || pastTasksCompleted) saveState();
    else render();
  } catch (error) {
    console.error("ゲストデータを読み込めませんでした。", error);
    setAuthMessage("ゲストデータを読み込めませんでした。このブラウザの保存状態を確認してください。", true);
  }
});

async function connectGuestToGoogle(statusElement) {
  if (!firebaseAuth || !firebaseAuthApi) {
    statusElement.textContent = "Google連携にはFirebaseの設定が必要です。READMEの設定手順を確認してください。";
    return;
  }
  elements.connectGoogleButton.disabled = true;
  elements.guestWarningSignInButton.disabled = true;
  try {
    const hasAcceptedPrivacy = await requestGuestPrivacyConsent();
    if (!hasAcceptedPrivacy) {
      statusElement.textContent = "プライバシーポリシーへの同意が確認できないため、連携を中止しました。";
      return;
    }
    statusElement.textContent = "Googleアカウントに接続しています。";
    localStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(state));
    localStorage.setItem(GUEST_MIGRATION_KEY, "true");
    await firebaseAuthApi.signInWithPopup(firebaseAuth, new firebaseAuthApi.GoogleAuthProvider());
  } catch (error) {
    console.error("Googleアカウントとの連携に失敗しました。", error);
    statusElement.textContent = `${getGoogleSignInErrorMessage(error)} ゲストデータはこのブラウザに保存されています。`;
  } finally {
    elements.connectGoogleButton.disabled = false;
    elements.guestWarningSignInButton.disabled = false;
  }
}

elements.connectGoogleButton.addEventListener("click", () => connectGuestToGoogle(elements.connectGoogleStatus));
elements.guestWarningSignInButton.addEventListener("click", () => connectGuestToGoogle(elements.guestWarningStatus));
elements.guestWarningDismissButton.addEventListener("click", () => {
  guestWarningDismissed = true;
  elements.guestWarning.hidden = true;
});

elements.signOutButton.addEventListener("click", async () => {
  if (!firebaseAuth || !firebaseAuthApi) return;
  elements.signOutButton.disabled = true;
  try {
    await firebaseAuthApi.signOut(firebaseAuth);
  } catch (error) {
    console.error("ログアウトに失敗しました。", error);
    setAuthMessage("ログアウトに失敗しました。もう一度お試しください。", true);
  } finally {
    elements.signOutButton.disabled = false;
  }
});

document.querySelector("[data-delete-account]").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const status = document.querySelector("[data-account-delete-status]");
  const user = currentUser;
  if (!user || !firebaseAuthApi || !firestoreApi || accountDeletionInProgress) return;
  const confirmed = window.confirm(
    "FirebaseアカウントとFirestore上の計画・学習記録を削除します。この操作は取り消せません。先にJSONバックアップを保存しましたか？",
  );
  if (!confirmed) return;

  accountDeletionInProgress = true;
  button.disabled = true;
  status.textContent = "Googleアカウントを再確認しています。";
  try {
    await firebaseAuthApi.reauthenticateWithPopup(user, new firebaseAuthApi.GoogleAuthProvider());
    await saveQueue;
    await deleteFirestoreAccountData(firestoreApi, firestoreDb, user.uid);
    await firebaseAuthApi.deleteUser(user);
    try {
      localStorage.removeItem(`${STORAGE_KEY_PREFIX}${user.uid}`);
      localStorage.removeItem(`${PENDING_WRITE_PREFIX}${user.uid}`);
      status.textContent = "アカウントとクラウドデータを削除しました。";
    } catch (error) {
      console.error("この端末のアカウントキャッシュを削除できませんでした。", error);
      status.textContent = "アカウントとクラウドデータを削除しましたが、この端末のキャッシュを削除できませんでした。";
    }
  } catch (error) {
    console.error("アカウントの削除に失敗しました。", error);
    status.textContent = "削除を完了できませんでした。データが一部削除済みの可能性があります。再試行するか、サポートにお問い合わせください。";
  } finally {
    accountDeletionInProgress = false;
    button.disabled = false;
  }
});

elements.retryButton.addEventListener("click", () => {
  if (currentUser) loadUserState(currentUser);
});

elements.retrySyncButton.addEventListener("click", () => {
  if (!currentUser || !firestoreStateRef) return;
  const user = currentUser;
  const updatedAt = Date.now();
  try {
    localStorage.setItem(`${PENDING_WRITE_PREFIX}${user.uid}`, String(updatedAt));
  } catch (error) {
    console.error("再同期状態を一時保存できませんでした。", error);
  }
  queueCloudWrite(user, firestoreStateRef, JSON.parse(JSON.stringify(state)), updatedAt);
});

elements.carryOverdueTasks?.addEventListener("click", () => {
  openCarryOverdueDialog();
});

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function getTaskLapProgress(task) {
  if (task.dailyTodo) {
    return getLapProgress(Number(task.actual || 0), task.total);
  }
  const pool = state.pools.find((item) => item.id === task.poolId);
  const goalId = pool?.goalId || task.sourceGoalId;
  const goal = state.goals.find((item) => item.id === goalId);
  if (!goal) return null;
  return getLapProgress(Number(task.actual || 0), goal.total);
}

function goalProgress(goal) {
  const completed = Number(goal.completed);
  return Math.min(goal.total * goal.laps, Number.isFinite(completed) ? Math.max(0, completed) : 0);
}

function getAllSubjects() {
  const subjects = new Set(state.settings.subjects);
  [...state.goals, ...state.quizzes, ...state.pools, ...state.tasks]
    .forEach((item) => {
      if (item.subject) subjects.add(item.subject);
    });
  return [...subjects];
}

function matchesSubjectFilter(section, subject) {
  const selected = subjectFilters.get(section);
  return !selected?.size || (subject ? selected.has(subject) : false);
}

function getTaskSubject(task) {
  const pool = state.pools.find((item) => item.id === task.poolId);
  return pool?.subject || task.subject || "";
}

function getEventSubjects(event) {
  const subjects = new Set();
  state.goals
    .filter((goal) => goal.eventId === event.id)
    .forEach((goal) => { if (goal.subject) subjects.add(goal.subject); });
  state.pools
    .filter((pool) => pool.eventId === event.id
      || state.goals.some((goal) => goal.eventId === event.id && goal.id === pool.goalId))
    .forEach((pool) => { if (pool.subject) subjects.add(pool.subject); });
  state.quizzes
    .filter((quiz) => quiz.eventId === event.id)
    .forEach((quiz) => { if (quiz.subject) subjects.add(quiz.subject); });
  return subjects;
}

function renderSubjectFilters() {
  const subjects = getAllSubjects();
  document.querySelectorAll("[data-subject-filter]").forEach((container) => {
    const section = container.dataset.subjectFilter;
    const selected = subjectFilters.get(section) || new Set();
    const count = selected.size;
    const isOpen = Boolean(container.querySelector("details")?.open);
    container.innerHTML = `<details${isOpen ? " open" : ""}><summary>${count ? `${count}科目選択中` : "すべての科目"}</summary>
      <div class="subject-filter-options">
        <label><input type="checkbox" data-subject-filter-all="${escapeHtml(section)}" ${count ? "" : "checked"} />すべて</label>
        ${subjects.map((subject) => `<label><input type="checkbox" data-subject-filter-section="${escapeHtml(section)}" value="${escapeHtml(subject)}" ${selected.has(subject) ? "checked" : ""} />${escapeHtml(subject)}</label>`).join("")}
      </div>
    </details>`;
  });
}

function render() {
  reconcileInPeriodStatuses(state.pools, state.tasks, today);
  renderSubjectFilters();
  elements.dateLabel.textContent = formatDate(today, { month: "long", day: "numeric", weekday: "short" });
  renderSubjectOptions();
  renderEventOptions();
  renderPeriodOptions();
  renderTasks();
  renderEvents();
  renderQuizzes();
  renderMiniCalendar();
  renderPools();
  renderSummary();
  renderPoolOptions();
  renderRecording();
  if (!elements.calendarView.hidden) renderCalendar();
}

function formatDuration(seconds) {
  const numericSeconds = Number(seconds);
  const total = Number.isFinite(numericSeconds) ? Math.max(0, Math.floor(numericSeconds)) : 0;
  const hours = String(Math.floor(total / 3600)).padStart(2, "0");
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const remainingSeconds = String(total % 60).padStart(2, "0");
  return `${hours}:${minutes}:${remainingSeconds}`;
}

function getRecordingTask() {
  return state.tasks.find((task) => task.id === state.studyTimer?.taskId);
}

function getRecordingElapsedSeconds() {
  const timer = state.studyTimer;
  if (!timer) return 0;
  const runningSeconds = timer.startedAt ? Math.floor((Date.now() - timer.startedAt) / 1000) : 0;
  return timer.elapsedSeconds + Math.max(0, runningSeconds);
}

function getTaskStudySeconds(task) {
  const activeSeconds = state.studyTimer?.taskId === task.id && state.studyTimer.startedAt
    ? Math.max(0, Math.floor((Date.now() - state.studyTimer.startedAt) / 1000))
    : 0;
  const loggedSeconds = (task.studyLogs || []).reduce((total, log) => total + log.seconds, 0);
  return (task.studySeconds || 0) + loggedSeconds + activeSeconds;
}

function getTaskStudySecondsOnDate(task, date) {
  const taskDateSeconds = task.date === date ? (task.studySeconds || 0) : 0;
  const activeSeconds = (task.dailyTodo || task.date === date)
    && state.studyTimer?.taskId === task.id && state.studyTimer.startedAt
    ? Math.max(0, Math.floor((Date.now() - state.studyTimer.startedAt) / 1000))
    : 0;
  const loggedSeconds = (task.studyLogs || [])
    .filter((log) => log.date === date)
    .reduce((total, log) => total + log.seconds, 0);
  return taskDateSeconds + activeSeconds + loggedSeconds;
}

function getStudySecondsForDate(date) {
  return state.tasks
    .reduce((total, task) => total + getTaskStudySecondsOnDate(task, date), 0);
}

function getFilteredStudySecondsForDate(date, subjectSection = "calendar") {
  return state.tasks
    .filter((task) => matchesSubjectFilter(subjectSection, getTaskSubject(task)))
    .reduce((total, task) => total + getTaskStudySecondsOnDate(task, date), 0);
}

function hasRecordedAmountForDate(date) {
  return state.tasks.some((task) => isTaskMinimumAchieved(task, getTaskStudyRecordOnDate(task, date).amount));
}

function studyHeatLevel(seconds) {
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return 0;
  if (minutes < 30) return 1;
  if (minutes < 60) return 2;
  if (minutes < 120) return 3;
  if (minutes < 180) return 4;
  return 5;
}

function formatCalendarDuration(seconds) {
  return formatDuration(Math.floor(seconds / 60) * 60);
}

function renderRecordingClock() {
  const now = new Date();
  elements.recordingClock.textContent = `${new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(now)} JST`;
}

function renderRecording() {
  const task = getRecordingTask();
  const showingTaskSelect = selectingRecordingTask || !task;
  elements.recordingTaskSelect.hidden = !showingTaskSelect;
  elements.recordingSession.hidden = showingTaskSelect;
  const todayTasks = state.tasks
    .filter((item) => item.dailyTodo || item.date === today)
    .sort(compareTasksByDeadlineAndSubject);
  elements.recordingTaskList.innerHTML = todayTasks.map((item) => {
    const pool = state.pools.find((poolItem) => poolItem.id === item.poolId);
    const title = pool?.title || item.title;
    const subject = pool?.subject || item.subject || "科目未設定";
    return `<button class="recording-task-option" type="button" data-record-task="${escapeHtml(item.id)}">
      <span class="recording-option-title">${escapeHtml(title)}</span>
      <span class="recording-option-detail">${escapeHtml(subject)} ・ 累計 ${escapeHtml(item.actual || 0)} ${escapeHtml(pool?.unit || item.unit || "")}</span>
    </button>`;
  }).join("");
  elements.recordingTaskEmpty.hidden = todayTasks.length > 0;
  if (!task || showingTaskSelect) {
    renderRecordingClock();
    return;
  }
  const pool = state.pools.find((item) => item.id === task.poolId);
  const title = pool?.title || task.title;
  elements.recordingTaskTitle.innerHTML = `<button class="recording-task-title-button" type="button" data-recording-task-details="${escapeHtml(task.id)}" aria-label="${escapeHtml(title)}の詳細を表示">${escapeHtml(title)}</button>`;
  elements.recordingElapsed.textContent = formatDuration(getRecordingElapsedSeconds());
  elements.recordingStart.hidden = Boolean(state.studyTimer.startedAt);
  elements.recordingStart.textContent = state.studyTimer.elapsedSeconds ? "記録を再開" : "記録開始";
  elements.recordingPause.hidden = !state.studyTimer.startedAt;
  elements.recordingEnd.hidden = !state.studyTimer.hasStarted;
  renderRecordingClock();
}

function closeMenuDialog() {
  if (elements.menuDialog.open) elements.menuDialog.close();
}

function openSettingsView() {
  closeMenuDialog();
  renderSettingsForm();
  elements.dashboard.hidden = true;
  elements.calendarView.hidden = true;
  elements.recordingView.hidden = true;
  elements.announcementsView.hidden = true;
  elements.settingsView.hidden = false;
  document.body.classList.remove("recording-fullscreen");
  window.scrollTo({ top: 0 });
}

function openSettingsHome() {
  elements.settingsView.hidden = true;
  elements.calendarView.hidden = true;
  elements.recordingView.hidden = true;
  elements.announcementsView.hidden = true;
  elements.dashboard.hidden = !elements.authScreen.hidden;
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function openAnnouncementsView() {
  closeMenuDialog();
  renderAnnouncements();
  elements.dashboard.hidden = true;
  elements.calendarView.hidden = true;
  elements.recordingView.hidden = true;
  elements.settingsView.hidden = true;
  elements.announcementsView.hidden = false;
  document.body.classList.remove("recording-fullscreen");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function openRecordingView() {
  selectingRecordingTask = !getRecordingTask();
  closeMenuDialog();
  elements.dashboard.hidden = true;
  elements.calendarView.hidden = true;
  elements.settingsView.hidden = true;
  elements.announcementsView.hidden = true;
  elements.recordingView.hidden = false;
  document.body.classList.add("recording-fullscreen");
  renderRecording();
  window.scrollTo({ top: 0 });
}

function addRunningTimeToTask(timer, now = Date.now()) {
  if (!timer?.startedAt) return;
  const task = state.tasks.find((item) => item.id === timer.taskId);
  const elapsed = Math.max(0, Math.floor((now - timer.startedAt) / 1000));
  if (task?.dailyTodo) {
    task.studyLogs ||= [];
    task.studyLogs.push({ date: today, seconds: elapsed, amount: 0 });
  } else if (task) {
    task.studySeconds = (task.studySeconds || 0) + elapsed;
  }
  timer.elapsedSeconds += elapsed;
  timer.startedAt = null;
}

function renderSubjectOptions() {
  const options = `<option value="" selected disabled>科目を選択してください</option>${state.settings.subjects
    .map((subject) => `<option value="${escapeHtml(subject)}">${escapeHtml(subject)}</option>`)
    .join("")}`;
  document.querySelectorAll('#quiz-form [name="subject"], #goal-form [name="subject"]').forEach((select) => {
    const selected = select.value;
    select.innerHTML = options;
    if (state.settings.subjects.includes(selected)) select.value = selected;
  });
  const dailySubject = document.querySelector('#task-form [name="subject"]');
  const selectedDailySubject = dailySubject.value;
  dailySubject.innerHTML = `<option value="" selected disabled>科目を選択してください</option>${state.settings.subjects
    .map((subject) => `<option value="${escapeHtml(subject)}">${escapeHtml(subject)}</option>`)
    .join("")}`;
  if (state.settings.subjects.includes(selectedDailySubject)) dailySubject.value = selectedDailySubject;
}

function setDailyTaskFields(form, enabled) {
  elements.dailyTaskFields.hidden = !enabled;
  form.elements.title.required = enabled;
  form.elements.subject.required = enabled;
  form.elements.total.required = enabled;
  document.querySelector("#task-minimum-field").hidden = enabled;
  form.elements.minimum.required = !enabled;
  if (enabled) form.dataset.dailyTodo = "true";
  else delete form.dataset.dailyTodo;
}

function renderEventOptions() {
  const select = document.querySelector('#quiz-form [name="eventId"]');
  const selected = select.value;
  select.innerHTML = `<option value="">イベントに所属しない</option>${state.events
    .map((event) => `<option value="${escapeHtml(event.id)}">${escapeHtml(event.title)}</option>`)
    .join("")}`;
  if (state.events.some((event) => event.id === selected)) select.value = selected;
}

function renderPeriodOptions(selectedValue) {
  const select = document.querySelector('#quiz-form [name="period"]');
  const selected = selectedValue ?? select.value;
  const options = ['<option value="" selected disabled>校時を選択してください</option>'];
  for (let period = 1; period <= state.settings.periodCount; period += 1) {
    options.push(`<option value="${period}">${period}校時</option>`);
  }
  const selectedPeriod = Number(selected);
  if (Number.isSafeInteger(selectedPeriod) && selectedPeriod > state.settings.periodCount) {
    options.push(`<option value="${selectedPeriod}">${selectedPeriod}校時（登録済み）</option>`);
  }
  select.innerHTML = options.join("");
  if (selected) select.value = String(selected);
}

function settingsSubjectRow(subject = "", originalSubject = "") {
  return `<div class="settings-subject-row" data-original-subject="${escapeHtml(originalSubject)}">
    <button class="subject-delete" type="button" data-remove-setting-subject aria-label="${escapeHtml(subject || "科目")}を削除">${ICONS.minus}</button>
    <input type="text" name="subject" value="${escapeHtml(subject)}" maxlength="${MAX_SUBJECT_LENGTH}" aria-label="科目名" required />
    <button class="subject-drag" type="button" data-drag-subject aria-label="${escapeHtml(subject || "科目")}を並べ替え（上下キーでも移動できます）">${ICONS.drag}</button>
  </div>`;
}

function renderSettingsForm() {
  const form = elements.settingsDialog.querySelector("form");
  form.elements.periodCount.value = state.settings.periodCount;
  elements.settingsSubjects.innerHTML = state.settings.subjects
    .map((subject) => settingsSubjectRow(subject, subject))
    .join("");
  form.querySelector("[data-add-setting-subject]").disabled = state.settings.subjects.length >= MAX_SUBJECTS;
  updateSettingsSubjectMoveButtons();
  setSubjectEditMode(false);
  settingsSnapshot = getSettingsSnapshot();
}

function exportBackup() {
  const status = document.querySelector("[data-backup-status]");
  try {
    const backup = {
      format: "study-planner-backup",
      version: 1,
      exportedAt: new Date().toISOString(),
      state,
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `study-planner-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = "バックアップを書き出しました。安全な場所に保管してください。";
  } catch (error) {
    console.error("バックアップを書き出せませんでした。", error);
    status.textContent = "バックアップを書き出せませんでした。もう一度お試しください。";
  }
}

async function importBackup(file) {
  const status = document.querySelector("[data-backup-status]");
  try {
    const backup = JSON.parse(await file.text());
    const restoredState = restoreBackup(backup, createId);
    if (!window.confirm("現在の計画と学習記録を、このバックアップの内容で置き換えます。この操作は取り消せません。続行しますか？")) return;

    const previousState = state;
    state = restoredState;
    if (!saveState()) {
      state = previousState;
      render();
      status.textContent = "バックアップを保存できませんでした。";
      return;
    }
    status.textContent = "バックアップを読み込みました。データを保存・同期しています。";
  } catch (error) {
    console.error("バックアップを読み込めませんでした。", error);
    status.textContent = "バックアップを読み込めませんでした。JSONファイルと形式を確認してください。";
  }
}

document.querySelector("[data-backup-file]").addEventListener("change", (event) => {
  const input = event.currentTarget;
  const file = input.files[0];
  input.value = "";
  if (file) void importBackup(file);
});

function updateSettingsSubjectMoveButtons() {
  // 並べ替えはドラッグで行う
}

function getTaskSubjectOrder(task) {
  const pool = state.pools.find((item) => item.id === task.poolId);
  const subject = pool?.subject || task.subject;
  return getSubjectOrder(subject);
}

function getSubjectOrder(subject) {
  const index = state.settings.subjects.indexOf(subject);
  return index < 0 ? state.settings.subjects.length : index;
}

function compareTasksByDeadlineAndSubject(a, b) {
  return b.date.localeCompare(a.date) || getTaskSubjectOrder(a) - getTaskSubjectOrder(b);
}

function compareGoalsByDeadlineAndSubject(a, b) {
  const dateA = a.deadline || a.submissionDate || "9999-12-31";
  const dateB = b.deadline || b.submissionDate || "9999-12-31";
  return dateA.localeCompare(dateB) || getSubjectOrder(a.subject) - getSubjectOrder(b.subject);
}

function renderSummary() {
  const todaysTasks = state.tasks
    .filter((task) => !task.dailyTodo && task.date === today)
    .filter((task) => shouldShowTaskInToday(task, state, today))
    .filter((task) => matchesSubjectFilter("today", getTaskSubject(task)));
  const completed = todaysTasks.filter((task) => isTaskCompletedOnDate(task, today)).length;
  elements.summary.innerHTML = `<span class="stat-number">${completed}<span style="font-size:13px;color:#93a099"> / ${todaysTasks.length}</span></span><span class="stat-caption">今日の完了</span>`;
}

function renderTasks() {
  const visibleDailyTasks = state.tasks
    .filter((task) => task.dailyTodo && shouldShowTaskInToday(task, state, today))
    .filter((task) => matchesSubjectFilter("today", getTaskSubject(task)))
    .sort((a, b) => Number(isTaskCompletedOnDate(a, today)) - Number(isTaskCompletedOnDate(b, today))
      || b.date.localeCompare(a.date)
      || getTaskSubjectOrder(a) - getTaskSubjectOrder(b));
  const visibleTasks = state.tasks
    .filter((task) => !task.dailyTodo)
    .filter((task) => shouldShowTaskInToday(task, state, today))
    .filter((task) => matchesSubjectFilter("today", getTaskSubject(task)))
    .sort((a, b) => Number(a.completed) - Number(b.completed)
      || b.date.localeCompare(a.date)
      || getTaskSubjectOrder(a) - getTaskSubjectOrder(b));
  const pastTasks = state.tasks
    .filter((task) => shouldShowTaskInPast(task, state, today))
    .filter((task) => matchesSubjectFilter("past", getTaskSubject(task)))
    .sort(compareTasksByDeadlineAndSubject);
  const overdueTasks = visibleTasks.filter((task) => task.date < today);
  elements.tasksEmpty.hidden = visibleTasks.length > 0 || visibleDailyTasks.length > 0;
  if (!elements.tasksEmpty.hidden) {
    if (!state.pools.some((pool) => (!pool.end || pool.end >= today))) {
      elements.tasksEmpty.innerHTML = state.events.length === 0
        ? '<p class="empty-title">計画の登録から始めましょう</p><p>イベントと長期計画を登録すると、週間プールから今日のToDoを作成できます。</p><button class="text-link" type="button" data-open-dialog="event-dialog">イベントを追加</button>'
        : '<p class="empty-title">長期計画から始めましょう</p><p>イベントの中に長期計画を登録し、週間プールへ追加してください。</p><a class="text-link" href="#events-long-term">イベント・長期計画を見る <span aria-hidden="true">↓</span></a>';
    } else {
      elements.tasksEmpty.innerHTML = '<p class="empty-title">今日の予定はまだありません</p><p>週間プールから、今日取り組むものを選びましょう。</p><a class="text-link" href="#weekly-pools">週間プールを見る <span aria-hidden="true">↓</span></a>';
    }
  }
  elements.dailyTasksEmpty.hidden = visibleDailyTasks.length > 0;
  elements.tasks.innerHTML = visibleTasks.map((task) => renderTaskCard(task)).join("");
  elements.dailyTasks.innerHTML = visibleDailyTasks.map((task) => renderTaskCard(task)).join("");
  elements.pastTasksEmpty.hidden = pastTasks.length > 0;
  elements.pastTasks.innerHTML = pastTasks.map((task) => renderTaskCard(task)).join("");
}

function renderTaskCard(task) {
  const pool = state.pools.find((item) => item.id === task.poolId);
  const unit = pool?.unit || task.unit;
  const title = pool?.title || task.title;
  const subject = pool?.subject || task.subject || "科目未設定";
  const canReturn = task.status !== "closed" && canReturnTaskToPool(task);
  const returnButton = canReturn
    ? `<button class="text-button icon-action" type="button" data-return-task="${escapeHtml(task.id)}" aria-label="週間プールへ戻す" title="${hasTaskProgress(task) ? "実績や勉強記録があるToDoは戻せません" : "週間プールへ戻す"}"${hasTaskProgress(task) ? " disabled" : ""}>${ICONS.back}</button>`
    : "";
  const completed = isTaskCompletedOnDate(task, today);
  const completeLabel = completed ? "記録済み" : "実績を記録";
  const submission = isSubmissionTask(task, state);
  const overdueSubmission = isOverdueUnsubmittedSubmission(task, state, today);
  const isToday = task.dailyTodo || task.date === today;
  const recorded = isToday ? getTaskStudyRecordOnDate(task, today).amount : task.actual || 0;
  const completionLabel = isToday ? "今日の実施量" : "累計";
  const lapProgress = getTaskLapProgress(task);
  const lapProgressMarkup = lapProgress
    ? `<div class="task-lap-progress">
      <div class="task-lap-meta"><span>${lapProgress.lap}周目</span><strong>${lapProgress.lapCompleted} / ${lapProgress.lapSize} ${escapeHtml(unit)}</strong></div>
      <div class="progress-track" role="progressbar" aria-label="${escapeHtml(title)}の周回進捗" aria-valuenow="${lapProgress.percent}" aria-valuemin="0" aria-valuemax="100"><div class="progress-fill" style="width:${lapProgress.percent}%"></div></div>
    </div>`
    : "";
  const surplus = completed && recorded > 0
    ? `<span class="surplus">今日 ${recorded} ${escapeHtml(unit)} 記録済み</span>`
    : "";
  const shortfall = "";
  const taskState = task.submitted
    ? "提出済み"
    : completed
      ? "完了"
      : task.carriedToDate
        ? "繰り越し済み"
        : task.status === "closed"
          ? "終了"
          : recorded > 0
              ? "記録あり"
              : "未着手";
  const isPast = !task.dailyTodo && task.date < today;
  const date = isPast ? `${formatDate(task.date, { month: "numeric", day: "numeric", weekday: "short" })} ・ ` : "";
  const carryButtons = isPast && !task.completed && !task.carriedToDate
    ? isExpiredPoolTask(task)
      ? `<button class="text-button" type="button" data-carry-weekly-task="${escapeHtml(task.id)}">残りを繰り越す</button><button class="text-button" type="button" data-decline-weekly-task="${escapeHtml(task.id)}">繰り越さない</button>`
      : task.status !== "closed"
        ? `<button class="text-button" type="button" data-carry-overdue-task="${escapeHtml(task.id)}">今日に繰り越す</button>`
        : ""
    : "";
  const submissionButton = submission && completed && !task.submitted
    ? `<button class="task-complete" type="button" data-mark-task-submitted="${escapeHtml(task.id)}">提出済みにする</button>`
    : "";
  const deleteDailyTaskButton = task.dailyTodo
    ? `<button class="text-button icon-action delete-button" type="button" data-delete-daily-task="${escapeHtml(task.id)}" aria-label="日々のToDoを削除" title="削除">${ICONS.trash}</button>`
    : "";
  const achieved = task.dailyTodo
    ? true
    : recorded >= Number(task.minimum || 0);
  const directCompleteButton = !completed && task.status !== "closed" && achieved
    ? `<button class="task-complete task-complete-direct" type="button" data-mark-task-complete="${escapeHtml(task.id)}">完了</button>`
    : "";
  const taskActions = `${task.status === "closed" ? "" : `<button class="text-button icon-action" type="button" data-edit-task="${escapeHtml(task.id)}" aria-label="タスクを編集" title="編集">${ICONS.edit}</button>`}${deleteDailyTaskButton}${carryButtons}${submissionButton}${directCompleteButton}${completed || task.status === "closed" ? "" : `<button class="task-complete" type="button" data-complete-task="${escapeHtml(task.id)}">${completeLabel}</button>`}`;
  return `<article class="task-card${completed ? " done" : ""}${isPast && !completed && task.status !== "closed" ? " past-uncompleted" : ""}${overdueSubmission ? " submission-overdue" : ""}">
    <div class="task-card-summary">
      <div class="task-main">
        <button class="card-title detail-title" type="button" data-task-details="${escapeHtml(task.id)}" aria-label="${escapeHtml(title)}の詳細を表示">${escapeHtml(title)}</button>
        <p class="task-detail">${date}${escapeHtml(subject)} ・ ${taskState} ・ 累計 ${task.actual || 0} ${escapeHtml(unit)} ・ 勉強 ${formatDuration(isToday ? getTaskStudySecondsOnDate(task, today) : getTaskStudySeconds(task))}</p>
        ${lapProgressMarkup}
      </div>
      ${(surplus || shortfall) ? `<div class="task-remainder">${surplus}${shortfall}</div>` : ""}
    </div>
    <div class="task-card-footer">
      <div class="task-actions">${returnButton}${taskActions}</div>
    </div>
  </article>`;
}

function renderEvents() {
  const futureThreshold = dateKey(addMonths(new Date(), 2));
  const pastEvents = state.events
    .filter((event) => event.end && event.end < today)
    .filter((event) => {
      const subjects = getEventSubjects(event);
      return !subjectFilters.get("past")?.size
        || [...subjects].some((subject) => matchesSubjectFilter("past", subject));
    })
    .sort((a, b) => b.end.localeCompare(a.end));
  const upcomingEvents = state.events.filter((event) => !event.end || event.end >= today);
  const compareUpcomingEvents = (a, b) => (a.start || "9999-12-31").localeCompare(b.start || "9999-12-31")
    || (a.end || "9999-12-31").localeCompare(b.end || "9999-12-31");
  const currentEvents = upcomingEvents
    .filter((event) => event.pinnedAt || event.alwaysShow || !event.start || event.start < futureThreshold)
    .filter((event) => {
      const subjects = getEventSubjects(event);
      return !subjectFilters.get("events")?.size
        || [...subjects].some((subject) => matchesSubjectFilter("events", subject));
    })
    .sort((a, b) => (b.pinnedAt || 0) - (a.pinnedAt || 0) || compareUpcomingEvents(a, b));
  const futureEvents = upcomingEvents
    .filter((event) => !event.pinnedAt && !event.alwaysShow && event.start && event.start >= futureThreshold)
    .filter((event) => {
      const subjects = getEventSubjects(event);
      return !subjectFilters.get("events")?.size
        || [...subjects].some((subject) => matchesSubjectFilter("events", subject));
    })
    .sort(compareUpcomingEvents);
  elements.eventsEmpty.hidden = currentEvents.length > 0;
  elements.futureEventsEmpty.hidden = futureEvents.length > 0;
  elements.pastEventsEmpty.hidden = pastEvents.length > 0;
  elements.events.innerHTML = currentEvents.map((event) => renderEventCard(event)).join("");
  elements.futureEvents.innerHTML = futureEvents.map((event) => renderEventCard(event, true)).join("");
  elements.pastEvents.innerHTML = pastEvents.map((event) => renderEventCard(event, false, "past")).join("");
  renderPastSection();
}

function scheduleEventRefresh() {
  const now = new Date();
  const nextDay = new Date(`${shiftDate(dateKeyInJst(now), 1)}T00:00:00+09:00`);
  window.setTimeout(() => {
    const previousToday = today;
    const currentDate = dateKeyInJst(new Date());
    today = currentDate;
    if (selectedCalendarDate === previousToday) {
      selectedCalendarDate = currentDate;
      calendarMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    }
    const schedulesMoved = moveDueSchedulesToPools();
    const pastTasksCompleted = completeAchievedPastTasks();
    const statusesReconciled = reconcileInPeriodStatuses(state.pools, state.tasks, today);
    if (schedulesMoved || pastTasksCompleted || statusesReconciled) saveState();
    else render();
    renderCalendar();
    scheduleEventRefresh();
  }, nextDay.getTime() - now.getTime() + 50);
}

function getSchedulePoolStart(dueDate) {
  const weekday = getWeekday(dueDate);
  return shiftDate(getWeekStart(dueDate), weekday <= 2 ? -7 : 0);
}

function findSchedulePool(schedule) {
  const pools = state.pools.filter((pool) => schedule.sourceGoalId
    ? pool.sourceGoalId === schedule.sourceGoalId
    : pool.sourceQuizId === schedule.id);
  return pools.find((pool) => pool.status === "active") || pools[0];
}

function isScheduleComplete(schedule) {
  const pool = findSchedulePool(schedule);
  return state.tasks.some((task) => task.completed
    && (schedule.sourceGoalId
      ? task.sourceGoalId === schedule.sourceGoalId || (pool && task.poolId === pool.id)
      : task.quizId === schedule.id || (pool && task.poolId === pool.id)));
}

function hasScheduleTaskToday(schedule) {
  const pool = findSchedulePool(schedule);
  return state.tasks.some((task) => task.date === today
    && (schedule.sourceGoalId
      ? task.sourceGoalId === schedule.sourceGoalId || (pool && task.poolId === pool.id)
      : task.quizId === schedule.id || (pool && task.poolId === pool.id)));
}

function createSchedulePool(schedule) {
  if (findSchedulePool(schedule)) return false;
  const goal = schedule.sourceGoalId
    ? state.goals.find((item) => item.id === schedule.sourceGoalId)
    : null;
  const start = getSchedulePoolStart(schedule.date);
  const title = schedule.title || (schedule.kind === "submission" ? "提出物" : "小テスト");
  const pool = {
    id: createId(),
    ...(schedule.sourceGoalId ? { sourceGoalId: schedule.sourceGoalId } : { sourceQuizId: schedule.id }),
    kind: schedule.kind,
    eventId: schedule.eventId || goal?.eventId || "",
    goalId: goal?.id || "",
    goalTitle: goal?.title || "小テスト・提出物予定",
    title,
    subject: schedule.subject || goal?.subject || "",
    unit: goal?.unit || (schedule.kind === "submission" ? (schedule.unit || "件") : "回"),
    scope: schedule.scope || "",
    scopeUnit: schedule.unit || "",
    deadline: schedule.date,
    start,
    end: shiftDate(start, 6),
    target: goal
      ? Math.max(1, goal.total * goal.laps - goalProgress(goal))
      : schedule.kind === "submission" ? Math.max(1, Number(schedule.amount) || 1) : 1,
    completed: 0,
    status: "active",
    memo: "",
  };
  state.pools.push(pool);
  state.tasks.filter((task) => !task.poolId && (schedule.sourceGoalId
    ? task.sourceGoalId === schedule.sourceGoalId
    : task.quizId === schedule.id)).forEach((task) => {
    task.poolId = pool.id;
  });
  syncTaskProgress(pool.id);
  return true;
}

function moveDueSchedulesToPools() {
  let changed = false;
  getScheduledQuizzes().forEach((schedule) => {
    if (schedule.kind !== "submission" || today < getSchedulePoolStart(schedule.date) || findSchedulePool(schedule)) return;
    if (isScheduleComplete(schedule)) return;
    changed = createSchedulePool(schedule) || changed;
  });
  return changed;
}

function renderEventCard(event, isInFutureList = false, subjectSection = "events") {
  const eventGoals = state.goals
    .filter((goal) => goal.eventId === event.id)
    .filter((goal) => matchesSubjectFilter(subjectSection, goal.subject))
    .sort(compareGoalsByDeadlineAndSubject);
  const typeLabel = getEventTypeLabel(event.type);
  const eventDates = event.start && event.end
    ? `${formatDate(event.start)} — ${formatDate(event.end)}`
    : "日程未設定";
  const isPastEvent = event.end && event.end < today;
  const topPinButton = `<button class="button button-quiet button-small event-always-show" type="button" data-toggle-event-top-pin="${escapeHtml(event.id)}" aria-pressed="${Boolean(event.pinnedAt)}" aria-label="${event.pinnedAt ? "上部固定を解除" : "上部に固定"}" title="${event.pinnedAt ? "上部固定を解除" : "上部に固定"}">${event.pinnedAt ? "上部固定中" : "上部に固定"}</button>`;
  const visibilityActions = isPastEvent ? "" : event.alwaysShow
    ? `${topPinButton}<button class="text-button event-unshow" type="button" data-toggle-event-always-show="${escapeHtml(event.id)}">常に表示を解除</button>`
    : isInFutureList
      ? `<button class="button button-quiet button-small event-always-show" type="button" data-toggle-event-always-show="${escapeHtml(event.id)}" aria-label="イベントと長期計画を常に表示" title="イベントと長期計画を常に表示">常に表示</button>`
      : topPinButton;
  return `<article class="event-card">
    <div class="event-heading">
      <div class="card-top"><div><button class="card-title detail-title" type="button" data-event-details="${escapeHtml(event.id)}" aria-label="${escapeHtml(event.title)}の詳細を表示">${escapeHtml(event.title)}</button><p class="card-subtitle">${eventDates}</p></div>
        <span class="badge">${typeLabel}</span>
      </div>
      <div class="event-actions">${visibilityActions}<button class="text-button icon-action" type="button" data-edit-event="${escapeHtml(event.id)}" aria-label="イベントを編集" title="編集">${ICONS.edit}</button><button class="text-button icon-action delete-button" type="button" data-delete-event="${escapeHtml(event.id)}" aria-label="イベントを削除" title="削除">${ICONS.trash}</button><button class="button button-secondary button-small" type="button" data-add-goal="${escapeHtml(event.id)}">＋ 長期計画を追加</button></div>
    </div>
    <div class="event-goals">${eventGoals.length
      ? eventGoals.map((goal) => renderGoalCard(goal)).join("")
      : `<p class="muted-empty">このイベントの長期計画はまだありません。</p>`}
    </div>
  </article>`;
}

function getEventTypeLabel(type) {
  return {
    holiday: "長期休暇",
    regular_exam: "定期試験",
    mock_exam: "模擬試験",
    other: "その他",
  }[type] || "その他";
}

function renderGoalCard(goal) {
  const total = goal.total * goal.laps;
  const completed = goalProgress(goal);
  const percent = total ? Math.round((completed / total) * 100) : 0;
  const lap = Math.min(goal.laps, Math.floor(completed / goal.total) + 1);
  const status = completed >= total ? "完了" : `${lap}周目 / ${goal.laps}周`;
  const datesMatch = goal.deadline && goal.deadline === goal.submissionDate;
  const deadline = datesMatch
    ? `提出期限 ${formatDate(goal.deadline)}`
    : goal.deadline ? `期限 ${formatDate(goal.deadline)}` : "期限なし";
  const submissionDate = goal.submissionDate && !datesMatch ? `提出 ${formatDate(goal.submissionDate)}` : "";
  const poolButton = state.pools.some((pool) => pool.goalId === goal.id && pool.status === "active")
    ? ""
    : `<button class="text-button" type="button" data-add-pool="${escapeHtml(goal.id)}">＋ 週間プールに追加</button>`;
      return `<article class="goal-card">
    <div class="goal-card-summary">
      <div class="card-top"><div><button class="card-title detail-title" type="button" data-goal-details="${escapeHtml(goal.id)}" aria-label="${escapeHtml(goal.title)}の詳細を表示">${escapeHtml(goal.title)}</button></div>
        <span class="badge${percent === 100 ? " complete" : ""}">${status}</span>
      </div>
      <div class="goal-meta-row">
        <p class="card-subtitle">${escapeHtml(goal.subject || "科目未設定")} ・ ${escapeHtml(goal.total)} ${escapeHtml(goal.unit)} × ${escapeHtml(goal.laps)}周</p>
        <p class="card-subtitle goal-date-meta">${escapeHtml(deadline)}${submissionDate ? ` ・ ${escapeHtml(submissionDate)}` : ""}</p>
      </div>
      <div class="progress-track" role="progressbar" aria-label="${escapeHtml(goal.title)}の進捗" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"><div class="progress-fill" style="width:${percent}%"></div></div>
      <div class="progress-meta"><span>${completed} / ${total} ${escapeHtml(goal.unit)}</span><span>${percent}%</span></div>
    </div>
    <div class="goal-card-footer">
      <div class="goal-actions"><button class="text-button icon-action" type="button" data-edit-goal="${escapeHtml(goal.id)}" aria-label="長期計画を編集" title="編集">${ICONS.edit}</button><button class="text-button icon-action delete-button" type="button" data-delete-goal="${escapeHtml(goal.id)}" aria-label="長期計画を削除" title="削除">${ICONS.trash}</button>${poolButton}</div>
    </div>
  </article>`;
}

function getScheduledQuizzes() {
  const goalSubmissions = state.goals
    .filter((goal) => goal.submissionDate)
    .map((goal) => ({
      sourceGoalId: goal.id,
      kind: "submission",
      title: goal.title,
      subject: goal.subject,
      date: goal.submissionDate,
      scope: formatSubmissionDate(goal.submissionDate),
      period: null,
      eventId: goal.eventId,
    }));
  return [...state.quizzes, ...goalSubmissions]
    .sort((a, b) => a.date.localeCompare(b.date) || (a.period || 99) - (b.period || 99));
}

function renderQuizzes() {
  const quizzes = getScheduledQuizzes()
    .filter((quiz) => matchesSubjectFilter("quizzes", quiz.subject));
  elements.quizzesEmpty.hidden = quizzes.length > 0;
  elements.quizzes.innerHTML = quizzes.map((quiz) => {
    const event = state.events.find((item) => item.id === quiz.eventId);
    const matchingPool = findSchedulePool(quiz);
    const completedTask = isScheduleComplete(quiz);
    const hasTodayTask = hasScheduleTaskToday(quiz);
    const submissionProgress = renderSubmissionProgress(quiz, matchingPool);
    const poolButton = quiz.kind !== "submission"
      ? ""
      : matchingPool
        ? ""
        : completedTask
          ? ""
          : `<button class="text-button" type="button" data-add-schedule-pool="${escapeHtml(quiz.sourceGoalId || quiz.id)}" data-schedule-source="${quiz.sourceGoalId ? "goal" : "quiz"}">週間プールへ</button>`;
    const actions = quiz.sourceGoalId
      ? `${poolButton}<button class="text-button icon-action" type="button" data-edit-goal="${escapeHtml(quiz.sourceGoalId)}" aria-label="長期計画を編集" title="編集">${ICONS.edit}</button>`
      : `<button class="text-button icon-action" type="button" data-edit-quiz="${escapeHtml(quiz.id)}" aria-label="予定を編集" title="編集">${ICONS.edit}</button>
         ${poolButton}
         ${quiz.kind === "submission" || completedTask || hasTodayTask ? "" : `<button class="text-button" type="button" data-add-quiz-task="${escapeHtml(quiz.id)}">今日のToDoへ</button>`}
         <button class="text-button icon-action" type="button" data-duplicate-quiz="${escapeHtml(quiz.id)}" aria-label="予定を複製" title="複製">${ICONS.copy}</button>
         <button class="text-button icon-action delete-button" type="button" data-delete-quiz="${escapeHtml(quiz.id)}" aria-label="予定を削除" title="削除">${ICONS.trash}</button>`;
        return `<article class="quiz-card${completedTask ? " completed" : ""}">
      <div class="quiz-card-summary">
        <div class="quiz-info">
          <button class="card-title detail-title" type="button" data-quiz-details="${escapeHtml(quiz.sourceGoalId || quiz.id)}" data-quiz-source="${quiz.sourceGoalId ? "goal" : "quiz"}" aria-label="${escapeHtml(quiz.title || "小テスト・提出物")}の詳細を表示">${escapeHtml(quiz.title || "小テスト・提出物")}</button>
          <div class="quiz-meta"><span>${formatDate(quiz.date, { month: "numeric", day: "numeric", weekday: "short" })}</span>${quiz.period ? `<strong>${quiz.period}<span>校時</span></strong>` : ""}<span class="badge">${escapeHtml(quiz.subject)}</span><span class="badge">${quiz.kind === "submission" ? "提出物" : "小テスト"}</span>${event ? `<span class="badge">${escapeHtml(event.title)}</span>` : ""}</div>
        </div>
      </div>
      ${submissionProgress}
      <div class="quiz-card-footer">
        <div class="quiz-actions">${actions}</div>
      </div>
    </article>`;
  }).join("");
}

function renderSubmissionProgress(quiz, pool) {
  if (quiz.kind !== "submission") return "";
  const goal = quiz.sourceGoalId ? state.goals.find((item) => item.id === quiz.sourceGoalId) : null;
  const target = goal ? goal.total * goal.laps : Math.max(1, Number(quiz.amount || pool?.target) || 1);
  const recorded = goal
    ? goalProgress(goal)
    : pool
      ? Number(pool.completed || 0)
      : state.tasks
        .filter((task) => task.quizId === quiz.id)
        .reduce((total, task) => total + Math.max(0, Number(task.actual || 0)), 0);
  const completed = Math.min(target, Math.max(0, recorded));
  const percent = Math.min(100, Math.round(completed / target * 100));
  const unit = goal?.unit || quiz.unit || pool?.unit || "件";
  const title = quiz.title || "提出物";
  return `<div class="submission-progress">
      <div class="progress-track" role="progressbar" aria-label="${escapeHtml(title)}の進捗" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"><div class="progress-fill" style="width:${percent}%"></div></div>
      <div class="progress-meta"><span>${completed} / ${target} ${escapeHtml(unit)} 完了</span><span>${percent}%</span></div>
    </div>`;
}

function getSchedulesForDate(date, subjectSection = "calendar") {
  const events = state.events
    .filter((event) => event.start && event.end && event.start <= date && event.end >= date)
    .filter((event) => {
      const subjects = getEventSubjects(event);
      return !subjectFilters.get(subjectSection)?.size
        || [...subjects].some((subject) => matchesSubjectFilter(subjectSection, subject));
    })
    .map((event) => ({ kind: "event", event }));
  const quizzes = getScheduledQuizzes()
    .filter((quiz) => quiz.date === date)
    .filter((quiz) => matchesSubjectFilter(subjectSection, quiz.subject))
    .map((quiz) => ({ kind: "quiz", quiz }));
  return [...events, ...quizzes];
}

function renderMiniCalendar() {
  const year = calendarMonth.getFullYear();
  const month = calendarMonth.getMonth();
  elements.miniCalendarMonth.textContent = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "long" }).format(calendarMonth);
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthStart = dateKey(new Date(year, month, 1));
  const monthEnd = dateKey(new Date(year, month, daysInMonth));
  const weekCount = Math.ceil((firstWeekday + daysInMonth) / 7);
  const weeks = [];
  for (let weekIndex = 0; weekIndex < weekCount; weekIndex += 1) {
    const weekStart = shiftDate(monthStart, weekIndex * 7 - firstWeekday);
    const weekEnd = shiftDate(weekStart, 6);
    const cells = [];
    for (let weekday = 0; weekday < 7; weekday += 1) {
      const date = shiftDate(weekStart, weekday);
      if (date < monthStart || date > monthEnd) {
        cells.push('<span class="mini-calendar-cell mini-calendar-cell-empty" role="presentation"></span>');
        continue;
      }
      const isToday = date === today;
      const selected = date === miniCalendarSelectedDate;
      const hasRecord = hasRecordedAmountForDate(date);
      cells.push(`<button class="mini-calendar-cell${isToday ? " is-today" : ""}${selected ? " is-selected" : ""}${hasRecord ? " is-over-minimum" : ""}" type="button" role="gridcell" data-mini-calendar-date="${date}" aria-label="${formatDate(date, { year: "numeric", month: "long", day: "numeric", weekday: "long" })}${hasRecord ? "、実施量の記録あり" : ""}" aria-pressed="${selected}">
        <span>${Number(date.slice(-2))}</span>
      </button>`);
    }

    const overlappingEvents = state.events
      .filter((item) => item.start && item.end && item.start <= weekEnd && item.end >= weekStart && item.start <= monthEnd && item.end >= monthStart)
      .filter((item) => {
        const subjects = getEventSubjects(item);
        return !subjectFilters.get("quizzes")?.size
          || [...subjects].some((subject) => matchesSubjectFilter("quizzes", subject));
      })
      .map((item) => ({
        event: item,
        start: item.start > weekStart ? item.start : weekStart,
        end: item.end < weekEnd ? item.end : weekEnd,
      }))
      .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.event.title.localeCompare(b.event.title));
    const laneEnds = [];
    const bands = overlappingEvents.map(({ event: item, start, end }) => {
      let lane = laneEnds.findIndex((laneEnd) => laneEnd < start);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = end;
      const startColumn = new Date(`${start}T00:00:00`).getDay() + 1;
      const endColumn = new Date(`${end}T00:00:00`).getDay() + 2;
      const classes = [
        "calendar-event-band",
        item.start === start ? "is-event-start" : "",
        item.end === end ? "is-event-end" : "",
      ].filter(Boolean).join(" ");
      return `<span class="${classes}" style="grid-column:${startColumn}/${endColumn};grid-row:${lane + 1}" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</span>`;
    });
    const submissionDates = new Set(getScheduledQuizzes()
      .filter((quiz) => quiz.kind === "submission" && quiz.date >= weekStart && quiz.date <= weekEnd && quiz.date >= monthStart && quiz.date <= monthEnd)
      .filter((quiz) => matchesSubjectFilter("quizzes", quiz.subject))
      .map((quiz) => quiz.date));
    const submissionBands = [...submissionDates].map((date) => {
      const column = new Date(`${date}T00:00:00`).getDay() + 1;
      return `<span class="mini-calendar-submission-band" style="grid-column:${column};grid-row:${laneEnds.length + 1}" title="提出物あり"></span>`;
    });
    weeks.push(`<section class="mini-calendar-week" style="--mini-event-space:${(laneEnds.length + (submissionDates.size ? 1 : 0)) * 13}px">
      <div class="mini-calendar-days">${cells.join("")}</div>
      <div class="mini-calendar-event-layer" aria-hidden="true">${bands.join("")}${submissionBands.join("")}</div>
    </section>`);
  }
  elements.miniCalendarGrid.innerHTML = weeks.join("");
  elements.miniCalendarPopover.hidden = !miniCalendarSelectedDate;
  if (miniCalendarSelectedDate) {
    elements.miniCalendarAgendaTitle.textContent = formatDate(miniCalendarSelectedDate, { year: "numeric", month: "long", day: "numeric", weekday: "long" });
    const schedules = getSchedulesForDate(miniCalendarSelectedDate, "quizzes");
    elements.miniCalendarAgenda.innerHTML = renderCalendarAgendaItems(schedules);
    elements.miniCalendarAgendaEmpty.hidden = schedules.length > 0;
  }
}

function renderCalendar() {
  calendarRenderedMinute = Math.floor(Date.now() / 60000);
  const year = calendarMonth.getFullYear();
  const month = calendarMonth.getMonth();
  elements.calendarMonth.textContent = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "long" }).format(calendarMonth);
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthStart = dateKey(new Date(year, month, 1));
  const monthEnd = dateKey(new Date(year, month, daysInMonth));
  const weekCount = Math.ceil((firstWeekday + daysInMonth) / 7);
  const weeks = [];
  let maxLanes = 0;
  for (let weekIndex = 0; weekIndex < weekCount; weekIndex += 1) {
    const weekStart = shiftDate(monthStart, weekIndex * 7 - firstWeekday);
    const weekEnd = shiftDate(weekStart, 6);
    const cells = [];
    for (let weekday = 0; weekday < 7; weekday += 1) {
      const date = shiftDate(weekStart, weekday);
      if (date < monthStart || date > monthEnd) {
        cells.push('<span class="calendar-cell calendar-cell-empty" role="presentation"></span>');
        continue;
      }
      const schedules = getSchedulesForDate(date, "calendar");
      const quizzes = schedules.filter((schedule) => schedule.kind === "quiz").map((schedule) => schedule.quiz);
      const isToday = date === today;
      const selected = date === selectedCalendarDate;
      const scheduleCount = schedules.length;
      const studySeconds = getStudySecondsForDate(date);
      const studyMinutes = Math.floor(studySeconds / 60);
      const heatLevel = studyHeatLevel(studySeconds);
      const hasRecord = hasRecordedAmountForDate(date);
      cells.push(`<button class="calendar-cell${isToday ? " is-today" : ""}${selected ? " is-selected" : ""}${heatLevel ? ` study-level-${heatLevel}` : ""}${hasRecord ? " is-over-minimum" : ""}" type="button" role="gridcell" data-calendar-date="${date}" aria-label="${formatDate(date, { year: "numeric", month: "long", day: "numeric", weekday: "long" })}${scheduleCount ? `、予定${scheduleCount}件` : ""}${studySeconds ? `、勉強時間${formatDuration(studySeconds)}` : ""}${hasRecord ? "、実施量の記録あり" : ""}" aria-pressed="${selected}">
        <span class="calendar-day-number">${Number(date.slice(-2))}</span>
        ${quizzes.slice(0, 1).map((quiz) => `<span class="calendar-marker quiz">${escapeHtml(quiz.subject)}${quiz.period ? ` ${quiz.period}校時` : ""} ${quiz.kind === "submission" ? `提出物${quiz.title ? ` ${escapeHtml(quiz.title)}` : ""}` : "小テスト"}</span>`).join("")}
        ${quizzes.length > 1 ? `<span class="calendar-marker-more">+${quizzes.length - 1}件</span>` : ""}
        ${studyMinutes ? `<span class="calendar-study-time" title="勉強時間 ${formatDuration(studySeconds)}">${formatCalendarDuration(studySeconds)}</span>` : ""}
      </button>`);
    }

    const overlappingEvents = state.events
      .filter((item) => item.start && item.end && item.start <= weekEnd && item.end >= weekStart && item.start <= monthEnd && item.end >= monthStart)
      .filter((item) => {
        const subjects = getEventSubjects(item);
        return !subjectFilters.get("calendar")?.size
          || [...subjects].some((subject) => matchesSubjectFilter("calendar", subject));
      })
      .map((item) => {
        const start = item.start > weekStart ? item.start : weekStart;
        const end = item.end < weekEnd ? item.end : weekEnd;
        return {
          event: item,
          start: start < monthStart ? monthStart : start,
          end: end > monthEnd ? monthEnd : end,
        };
      })
      .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.event.title.localeCompare(b.event.title));
    const laneEnds = [];
    const bands = overlappingEvents.map(({ event: item, start, end }) => {
      let lane = laneEnds.findIndex((laneEnd) => laneEnd < start);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = end;
      const startColumn = new Date(`${start}T00:00:00`).getDay() + 1;
      const endColumn = new Date(`${end}T00:00:00`).getDay() + 2;
      const classes = [
        "calendar-event-band",
        item.start === start ? "is-event-start" : "",
        item.end === end ? "is-event-end" : "",
      ].filter(Boolean).join(" ");
      return `<span class="${classes}" style="grid-column:${startColumn}/${endColumn};grid-row:${lane + 1}" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</span>`;
    }).join("");
    maxLanes = Math.max(maxLanes, laneEnds.length);
    weeks.push(`<section class="calendar-week">
    <div class="calendar-days">${cells.join("")}</div>
      <div class="calendar-event-layer" aria-hidden="true">${bands}</div>
    </section>`);
  }
  elements.calendarGrid.style.setProperty("--event-space", `${36 + maxLanes * 18}px`);
  elements.calendarGrid.innerHTML = weeks.join("");
  renderCalendarAgenda();
  renderStudyArchive();
}

function renderSubjectBreakdown(subjects, totalSeconds) {
  const longestSubject = Math.max(0, ...subjects.values());
  return [...subjects]
    .sort((a, b) => b[1] - a[1] || getSubjectOrder(a[0]) - getSubjectOrder(b[0]))
    .map(([subject, seconds]) => `<li>
      <span>${escapeHtml(subject)}</span>
      <span>${Math.round((seconds / totalSeconds) * 100)}%</span>
      <time>${formatDuration(seconds)}</time>
      <span class="calendar-archive-bar-track calendar-subject-bar-track" aria-hidden="true"><span class="calendar-archive-bar" style="width:${(seconds / longestSubject) * 100}%"></span></span>
    </li>`)
    .join("");
}

function renderStudyArchive() {
  // 月 → (科目 → 秒数)
  const monthlySubjects = new Map();
  const addStudyTime = (date, subject, seconds) => {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const recordedSeconds = Number(seconds);
    if (!Number.isFinite(recordedSeconds) || recordedSeconds <= 0) return;
    const month = date.slice(0, 7);
    const subjects = monthlySubjects.get(month) || new Map();
    subjects.set(subject, (subjects.get(subject) || 0) + recordedSeconds);
    monthlySubjects.set(month, subjects);
  };

  state.tasks.forEach((task) => {
    const taskSubject = getTaskSubject(task);
    if (!matchesSubjectFilter("calendar", taskSubject)) return;
    const subject = taskSubject || "科目未設定";
    addStudyTime(task.date, subject, task.studySeconds);
    (task.studyLogs || []).forEach((log) => addStudyTime(log.date, subject, log.seconds));
    if (state.studyTimer?.taskId === task.id && state.studyTimer.startedAt) {
      addStudyTime(task.date, subject, Math.max(0, Math.floor((Date.now() - state.studyTimer.startedAt) / 1000)));
    }
  });

  const months = [...monthlySubjects]
    .map(([month, subjects]) => ({
      month,
      subjects,
      seconds: [...subjects.values()].reduce((total, value) => total + value, 0),
    }))
    .sort((a, b) => a.month.localeCompare(b.month));
  const totalSeconds = months.reduce((total, item) => total + item.seconds, 0);
  const longestMonth = Math.max(0, ...months.map((item) => item.seconds));
    const allSubjects = new Map();
  months.forEach(({ subjects }) => {
    subjects.forEach((seconds, subject) => {
      allSubjects.set(subject, (allSubjects.get(subject) || 0) + seconds);
    });
  });

  let totalList = document.querySelector("#calendar-archive-total-subjects");
  if (!totalList) {
    totalList = document.createElement("ul");
    totalList.id = "calendar-archive-total-subjects";
    totalList.className = "calendar-archive-subjects";
    elements.calendarArchiveTotal.insertAdjacentElement("afterend", totalList);
  }
  const isTotalOpen = openArchiveMonths.has("all");
  if (months.length) {
    elements.calendarArchiveTotal.innerHTML = `<button class="calendar-archive-total-button" type="button" data-archive-month="all" aria-expanded="${isTotalOpen}">${formatDuration(totalSeconds)}</button>`;
  } else {
    elements.calendarArchiveTotal.textContent = formatDuration(0);
  }
  totalList.innerHTML = renderSubjectBreakdown(allSubjects, totalSeconds);
  totalList.hidden = !months.length || !isTotalOpen;
  elements.calendarArchiveEmpty.hidden = months.length > 0;
  elements.calendarArchiveMonthList.innerHTML = months.map(({ month, subjects, seconds }) => {
    const [year, monthNumber] = month.split("-").map(Number);
    const label = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "long" })
      .format(new Date(year, monthNumber - 1, 1));
    const barWidth = Math.max(3, (seconds / longestMonth) * 100);
    const isOpen = openArchiveMonths.has(month);
        const subjectRows = renderSubjectBreakdown(subjects, seconds);
    return `<li>
      <button class="calendar-archive-month" type="button" data-archive-month="${month}" aria-expanded="${isOpen}">
        <span class="calendar-archive-month-label">${label}</span>
        <span class="calendar-archive-bar-track" aria-hidden="true"><span class="calendar-archive-bar" style="width:${barWidth}%"></span></span>
        <time>${formatDuration(seconds)}</time>
      </button>
      <ul class="calendar-archive-subjects"${isOpen ? "" : " hidden"}>${subjectRows}</ul>
    </li>`;
  }).join("");
}

function renderCalendarAgenda() {
  const date = selectedCalendarDate;
  const schedules = getSchedulesForDate(date, "calendar");
  elements.calendarAgendaTitle.textContent = formatDate(date, { year: "numeric", month: "long", day: "numeric", weekday: "long" });
  elements.calendarAgendaEmpty.hidden = schedules.length > 0;
  elements.calendarAgenda.innerHTML = renderCalendarAgendaItems(schedules, true);
  const groupedStudyTasks = new Map();
  state.tasks.forEach((task) => {
    if (!matchesSubjectFilter("calendar", getTaskSubject(task))) return;
    const { seconds, amount } = getTaskStudyRecordOnDate(task, date);
    if (seconds === 0 && amount === 0) return;
    const key = getStudyTaskGroupKey(task);
    const group = groupedStudyTasks.get(key) || { task, tasks: [], seconds: 0, amount: 0 };
    group.tasks.push(task);
    group.seconds += seconds;
    group.amount += amount;
    groupedStudyTasks.set(key, group);
  });
  const studyTasks = [...groupedStudyTasks.values()]
    .sort((a, b) => b.seconds - a.seconds || a.task.title.localeCompare(b.task.title));
  const totalSeconds = studyTasks.reduce((total, group) => total + group.seconds, 0);
  elements.calendarStudyTotal.textContent = `合計 ${formatDuration(totalSeconds)}`;
  elements.calendarStudyEmpty.hidden = studyTasks.length > 0;
  elements.calendarStudyList.innerHTML = studyTasks.map(({ task, tasks, seconds, amount }) => {
    const pool = state.pools.find((item) => item.id === task.poolId);
    const title = pool?.title || task.title;
    const subject = pool?.subject || task.subject || "科目未設定";
    const recordedAmount = amount > 0 ? `実績 ${amount} ${pool?.unit || task.unit || ""}` : "実績なし";
    const recording = tasks.some((item) => item.date === date && state.studyTimer?.taskId === item.id && state.studyTimer.startedAt);
    return `<article class="calendar-study-item"><div><strong>${escapeHtml(title)}</strong><span>${escapeHtml(subject)} ・ ${escapeHtml(recordedAmount)}</span></div><div class="calendar-study-actions"><button class="text-button icon-action" type="button" data-edit-study-record="${escapeHtml(task.id)}" aria-label="${escapeHtml(title)}の勉強記録を編集" title="${recording ? "計測中は編集できません" : "編集"}"${recording ? " disabled" : ""}>${ICONS.edit}</button><time>${formatDuration(seconds)}</time><button class="text-button icon-action delete-button" type="button" data-delete-study-record="${escapeHtml(task.id)}" aria-label="${escapeHtml(title)}の勉強記録を削除" title="${recording ? "計測中は削除できません" : "削除"}"${recording ? " disabled" : ""}>${ICONS.trash}</button></div></article>`;
  }).join("");
}

function renderCalendarAgendaItems(schedules, includeScope = false) {
  return schedules.map((schedule) => {
    if (schedule.kind === "event") {
      return `<article class="agenda-item agenda-event"><span class="agenda-kind">イベント</span><strong>${escapeHtml(schedule.event.title)}</strong></article>`;
    }
    const quiz = schedule.quiz;
    const scope = includeScope
      ? (quiz.scope ? `範囲: ${escapeHtml(quiz.scope)}${quiz.unit ? ` ${escapeHtml(quiz.unit)}` : ""}` : "範囲未設定")
      : "";
    const kind = quiz.kind === "submission" ? "提出物" : "小テスト";
    const period = quiz.period ? ` ・ ${quiz.period}校時` : "";
    const event = state.events.find((item) => item.id === quiz.eventId);
    return `<article class="agenda-item agenda-quiz"><span class="agenda-kind">${kind}</span><p>${escapeHtml(quiz.subject)}${period} ・ ${escapeHtml(quiz.title || kind)}${scope ? ` ・ ${scope}` : ""}${event ? ` ・ ${escapeHtml(event.title)}` : ""}</p></article>`;
  }).join("");
}

function getTaskStudyRecordOnDate(task, date) {
  const logs = task.studyLogs || [];
  const amountFromLogs = logs.reduce((total, log) => total + log.amount, 0);
  const amountOnDate = logs
    .filter((log) => log.date === date)
    .reduce((total, log) => total + log.amount, 0);
  const legacyAmount = task.date === date
    ? Math.max(0, Number(task.actual || 0) - amountFromLogs)
    : 0;
  return {
    seconds: getTaskStudySecondsOnDate(task, date),
    amount: legacyAmount + amountOnDate,
  };
}

function getStudyTaskGroupKey(task) {
  return task.poolId || task.quizId || task.sourceGoalId || task.id;
}

function hasTaskProgress(task) {
  return task.completed || Number(task.actual || 0) > 0 || Number(task.studySeconds || 0) > 0
    || (task.studyLogs || []).length > 0
    || (state.studyTimer?.taskId === task.id
      && (state.studyTimer.hasStarted || state.studyTimer.startedAt || Number(state.studyTimer.elapsedSeconds || 0) > 0));
}

function canReturnTaskToPool(task) {
  if (task.status === "closed") return false;
  if (task.poolId) {
    const pool = state.pools.find((item) => item.id === task.poolId);
    return pool?.status === "active";
  }
  const quiz = getScheduledQuizzes().find((item) => task.sourceGoalId
    ? item.sourceGoalId === task.sourceGoalId
    : item.id === task.quizId);
  if (!quiz) return false;
  const pool = findSchedulePool(quiz);
  return !pool || pool.status === "active";
}

function isExpiredPoolTask(task) {
  const pool = state.pools.find((item) => item.id === task.poolId);
  return Boolean(pool?.end && pool.end < today);
}

function getPoolTasks(pool) {
  return state.tasks.filter((task) => task.poolId === pool.id);
}

function getPoolReturnDestination(pool) {
  if (pool.sourceQuizId) {
    return state.quizzes.some((quiz) => quiz.id === pool.sourceQuizId) ? "予定" : "";
  }
  return state.goals.some((goal) => goal.id === pool.goalId) ? "長期計画" : "";
}

function renderPools() {
  const pastPoolThreshold = shiftDate(today, -7);
  const currentPools = state.pools.filter((pool) => pool.status !== "closed" && (!pool.end || pool.end >= today))
    .filter((pool) => matchesSubjectFilter("pools", pool.subject))
    .sort((a, b) => a.start.localeCompare(b.start));
  const recentlyExpiredPools = state.pools.filter((pool) => pool.status !== "closed" && pool.end && pool.end < today && pool.end >= pastPoolThreshold)
    .filter((pool) => matchesSubjectFilter("pools", pool.subject))
    .sort((a, b) => a.start.localeCompare(b.start));
  const pastPools = state.pools.filter((pool) => pool.status !== "closed" && pool.end && pool.end < pastPoolThreshold)
    .filter((pool) => matchesSubjectFilter("pools", pool.subject))
    .sort((a, b) => a.start.localeCompare(b.start));
  const pools = [...currentPools, ...recentlyExpiredPools];
  elements.poolsEmpty.hidden = pools.length > 0;
  if (!elements.poolsEmpty.hidden) {
    const hasAnyUnfilteredPool = state.pools.some((pool) => pool.status !== "closed" && (!pool.end || pool.end >= today));
    if (hasAnyUnfilteredPool) {
      elements.poolsEmpty.innerHTML = '<p class="empty-title">表示中の科目の週間プールはありません</p><p>科目フィルターを変更すると、ほかの週間プールを表示できます。</p>';
    } else if (state.events.length === 0) {
      elements.poolsEmpty.innerHTML = '<p class="empty-title">計画の登録から始めましょう</p><p>まずイベントと長期計画を登録し、週間プールを作成してください。</p><button class="text-link" type="button" data-open-dialog="event-dialog">イベントを追加</button>';
    } else if (state.goals.length === 0) {
      elements.poolsEmpty.innerHTML = '<p class="empty-title">長期計画を登録しましょう</p><p>イベントの中に教材や目標を登録して、週間プールへ追加してください。</p><a class="text-link" href="#events-long-term">イベント・長期計画を見る <span aria-hidden="true">↓</span></a>';
    } else {
      elements.poolsEmpty.innerHTML = '<p class="empty-title">週間プールを作成しましょう</p><p>登録済みの長期計画から、今週取り組む範囲を選んで追加してください。</p><a class="text-link" href="#events-long-term">長期計画を見る <span aria-hidden="true">↓</span></a>';
    }
  }
  elements.pools.innerHTML = pools.map((pool) => renderPoolCard(pool)).join("");
  elements.pastPoolsSection.hidden = pastPools.length === 0;
  elements.pastPools.innerHTML = pastPools.map((pool) => renderPoolCard(pool)).join("");
}

function renderPoolCard(pool) {
  const remaining = Math.max(0, pool.target - pool.completed);
  const percent = pool.target ? Math.min(100, Math.round(pool.completed / pool.target * 100)) : 0;
  const active = pool.status === "active";
  const expired = Boolean(pool.end && pool.end < today);
  const overdueUncompleted = expired && remaining > 0;
  const returnDestination = getPoolReturnDestination(pool);
  const poolTasks = getPoolTasks(pool);
  const hasProgress = Number(pool.completed || 0) > 0 || poolTasks.some(hasTaskProgress);
  const returnButton = active && returnDestination
    ? `<button class="text-button icon-action" type="button" data-return-pool="${escapeHtml(pool.id)}" aria-label="${returnDestination}へ戻す" title="${hasProgress ? "実績や勉強記録がある週間プールは戻せません" : `${returnDestination}へ戻す`}"${hasProgress ? " disabled" : ""}>${ICONS.back}</button>`
    : "";
  const hasTodayTask = state.tasks.some((task) => task.date === today
    && (task.poolId === pool.id || (pool.sourceQuizId && task.quizId === pool.sourceQuizId)));
  const buttons = active
    ? `${hasTodayTask ? "" : `<button class="text-button" type="button" data-add-task="${escapeHtml(pool.id)}">＋ 今日のToDoへ</button>`}
      ${overdueUncompleted ? `<button class="text-button" type="button" data-carry-pool="${escapeHtml(pool.id)}">残りを繰り越す</button><button class="text-button" type="button" data-decline-pool="${escapeHtml(pool.id)}">繰り越さない</button>` : ""}`
    : `<span class="badge">終了</span>`;
  const poolDescription = `${escapeHtml(pool.goalTitle || "長期計画")}から`;
  const deadline = pool.deadline ? ` ・ 提出 ${formatDate(pool.deadline)}` : "";
  return `<article class="pool-card${overdueUncompleted ? " expired-uncompleted" : ""}">
      <div class="card-top"><div><button class="card-title detail-title" type="button" data-pool-details="${escapeHtml(pool.id)}" aria-label="${escapeHtml(pool.title)}の詳細を表示">${escapeHtml(pool.title)}</button><p class="card-subtitle">${escapeHtml(pool.subject || "科目未設定")} ・ ${poolDescription}${deadline}</p></div>
        <span class="badge${remaining === 0 ? " complete" : ""}">${remaining === 0 ? "達成" : `残り ${remaining} ${escapeHtml(pool.unit)}`}</span>
      </div>
      <div class="progress-track" role="progressbar" aria-label="${escapeHtml(pool.title)}の進捗" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"><div class="progress-fill" style="width:${percent}%"></div></div>
      <div class="progress-meta"><span>${pool.completed} / ${pool.target} ${escapeHtml(pool.unit)} 完了</span><span>${percent}%</span></div>
      <div class="card-footer"><span class="date-range">${formatDate(pool.start)} — ${formatDate(pool.end)}</span><div class="pool-actions">${returnButton}<button class="text-button icon-action" type="button" data-edit-pool="${escapeHtml(pool.id)}" aria-label="週間プールを編集" title="編集">${ICONS.edit}</button>${buttons}</div></div>
    </article>`;
}

function renderPoolOptions() {
  const select = elements.poolDialog.querySelector('[name="goalId"]');
  const goals = state.goals;
  select.innerHTML = `<option value="" disabled selected>${goals.length ? "長期目標を選択してください" : "先に長期計画を追加してください"}</option>${goals
    .map((goal) => {
      const event = state.events.find((item) => item.id === goal.eventId);
      return `<option value="${escapeHtml(goal.id)}">${escapeHtml(event?.title || "イベント未設定")} — ${escapeHtml(goal.subject || "科目未設定")} / ${escapeHtml(goal.title)}</option>`;
    }).join("")}`;
  elements.poolDialog.querySelector('[type="submit"]').disabled = goals.length === 0;
}

function showError(form, message) {
  const element = form.querySelector(".form-error");
  element.textContent = message;
  element.classList.toggle("visible", Boolean(message));
}

function saveStateAndClose(dialog, form) {
  if (!saveState({ deferRender: true })) {
    showError(form, "ログイン状態を確認できません。再読み込みしてから、もう一度お試しください。");
    return false;
  }
  if (dialog === elements.settingsDialog) {
    openSettingsHome();
  } else {
    dialog.close();
  }
  render();
  return true;
}

function deleteEvent(eventId) {
  const event = state.events.find((item) => item.id === eventId);
  if (!event) return;
  const goalIds = new Set(state.goals.filter((goal) => goal.eventId === eventId).map((goal) => goal.id));
  const poolIds = new Set(state.pools.filter((pool) => pool.eventId === eventId || goalIds.has(pool.goalId)).map((pool) => pool.id));
  if (!window.confirm(`「${event.title}」と、その長期計画・週間プール・関連する今日のToDoを削除し、提出物との関連付けを解除します。この操作は取り消せません。`)) return;
  state.events = state.events.filter((item) => item.id !== eventId);
  state.goals = state.goals.filter((goal) => !goalIds.has(goal.id));
  state.quizzes.forEach((quiz) => {
    if (quiz.eventId === eventId) quiz.eventId = "";
  });
  state.pools = state.pools.filter((pool) => !poolIds.has(pool.id));
  state.tasks = state.tasks.filter((task) => !poolIds.has(task.poolId) && !goalIds.has(task.sourceGoalId));
  saveState();
}

function deleteGoal(goalId) {
  const goal = state.goals.find((item) => item.id === goalId);
  if (!goal) return;
  const poolIds = new Set(state.pools.filter((pool) => pool.goalId === goalId).map((pool) => pool.id));
  if (!window.confirm(`「${goal.title}」と、その週間プール・関連する今日のToDoを削除します。この操作は取り消せません。`)) return;
  state.goals = state.goals.filter((item) => item.id !== goalId);
  state.pools = state.pools.filter((pool) => !poolIds.has(pool.id));
  state.tasks = state.tasks.filter((task) => task.sourceGoalId !== goalId && !poolIds.has(task.poolId));
  saveState();
}

function deleteStudyRecord(taskId, date) {
  const selectedTask = state.tasks.find((task) => task.id === taskId);
  if (!selectedTask) return;
  const groupKey = getStudyTaskGroupKey(selectedTask);
  const tasks = state.tasks.filter((task) => getStudyTaskGroupKey(task) === groupKey
    && (getTaskStudyRecordOnDate(task, date).seconds > 0 || getTaskStudyRecordOnDate(task, date).amount > 0));
  if (!tasks.length) return;
  if (tasks.some((task) => (task.dailyTodo || task.date === date)
    && state.studyTimer?.taskId === task.id && state.studyTimer.startedAt)) {
    window.alert("計測中の記録は削除できません。先に計測を終了してください。");
    return;
  }
  const title = state.pools.find((pool) => pool.id === selectedTask.poolId)?.title || selectedTask.title;
  if (!window.confirm(`「${title}」の${formatDate(date, { year: "numeric", month: "long", day: "numeric" })}の勉強記録を削除します。この日の勉強時間と実施量が削除され、週間プール・長期目標の進捗も戻ります。この操作は取り消せません。`)) return;

  const affectedPoolIds = new Set();
  tasks.forEach((task) => {
    const logs = task.studyLogs || [];
    const loggedAmount = logs
      .filter((log) => log.date === date)
      .reduce((total, log) => total + log.amount, 0);
    const legacyAmount = task.date === date
      ? Math.max(0, Number(task.actual || 0) - logs.reduce((total, log) => total + log.amount, 0))
      : 0;
    const amountToRemove = loggedAmount + legacyAmount;
    task.studyLogs = logs.filter((log) => log.date !== date);
    if (task.dailyTodo) {
      task.dailyTodoCompletedDates = (task.dailyTodoCompletedDates || []).filter((completedDate) => completedDate !== date);
    }
    if (task.date === date) task.studySeconds = 0;
    if (amountToRemove > 0) {
      task.actual = Math.max(0, Number(task.actual || 0) - amountToRemove);
      const pool = getTaskPool(task);
      if (pool) affectedPoolIds.add(pool.id);
    }
    if (state.studyTimer?.taskId === task.id && !state.studyTimer.startedAt) {
      state.studyTimer.elapsedSeconds = 0;
      state.studyTimer.hasStarted = false;
    }
  });
  affectedPoolIds.forEach(syncTaskProgress);
  saveState();
}

function deleteQuiz(quizId) {
  const quiz = state.quizzes.find((item) => item.id === quizId);
  if (!quiz) return;
  if (!window.confirm(`「${quiz.title || "小テスト・提出物"}」と、そこから作成した週間プール・今日のToDoを削除します。この操作は取り消せません。`)) return;
  const poolIds = new Set(state.pools.filter((pool) => pool.sourceQuizId === quizId).map((pool) => pool.id));
  state.quizzes = state.quizzes.filter((item) => item.id !== quizId);
  state.pools = state.pools.filter((pool) => !poolIds.has(pool.id));
  state.tasks = state.tasks.filter((task) => task.quizId !== quizId && !poolIds.has(task.poolId));
  saveState();
}

document.addEventListener("change", (event) => {
  const allFilter = event.target.closest("[data-subject-filter-all]");
  if (allFilter) {
    if (allFilter.checked) {
      subjectFilters.get(allFilter.dataset.subjectFilterAll)?.clear();
      render();
    }
    return;
  }
  const subjectFilter = event.target.closest("[data-subject-filter-section]");
  if (subjectFilter) {
    const section = subjectFilters.get(subjectFilter.dataset.subjectFilterSection);
    if (!section) return;
    if (subjectFilter.checked) section.add(subjectFilter.value);
    else section.delete(subjectFilter.value);
    render();
  }
});

function keepDeletedSubject(form, subject) {
  if (!subject || state.settings.subjects.includes(subject)) return;
  const select = form.elements.subject;
  const option = new Option(`${subject}（削除済み）`, subject);
  option.dataset.deletedSubject = "";
  select.add(option);
  select.value = subject;
}

function openDialog(dialog) {
  dialog.querySelectorAll("option[data-deleted-subject]").forEach((option) => option.remove());
  const form = dialog.querySelector("form");
  if (form) {
    form.reset();
    delete form.dataset.editId;
    if (dialog === elements.taskDialog) setDailyTaskFields(form, false);
    const heading = form.querySelector(".modal-heading h2");
    const submit = form.querySelector('[type="submit"]');
    if (heading) {
      heading.dataset.defaultText ||= heading.textContent;
      heading.textContent = heading.dataset.defaultText;
    }
    if (submit) {
      submit.dataset.defaultText ||= submit.textContent;
      submit.textContent = submit.dataset.defaultText;
    }
    if (dialog === elements.goalDialog) delete form.dataset.deadlineAutoFilled;
  }
  if (form) showError(form, "");
  if (dialog === elements.contactDialog) {
    dialog.querySelector("[data-contact-status]").textContent = "";
  }
  if (dialog === elements.completeDialog) {
    document.querySelector("#task-record-inputs").hidden = false;
    document.querySelector("#task-record-actions").hidden = false;
    document.querySelector("#task-record-minutes-field").hidden = false;
  }
  if (dialog === elements.studyLogDialog) {
    const taskSelect = form.elements.taskId;
    const studyTasks = state.tasks
      .filter((task) => task.status !== "closed")
      .sort((a, b) => compareTasksByDeadlineAndSubject(a, b) || a.title.localeCompare(b.title));
    taskSelect.innerHTML = `<option value="" selected disabled>${studyTasks.length ? "タスクを選択してください" : "記録できるタスクがありません"}</option>${studyTasks
      .map((task) => {
        const pool = state.pools.find((item) => item.id === task.poolId);
        const title = pool?.title || task.title;
        const subject = pool?.subject || task.subject || "科目未設定";
        const date = formatDate(task.date, { month: "numeric", day: "numeric" });
        const status = task.completed ? "完了" : "未完了";
        return `<option value="${escapeHtml(task.id)}">${escapeHtml(`${date} ・ ${subject} ・ ${title} ・ ${status}`)}</option>`;
      }).join("")}`;
    form.elements.hours.value = "0";
    form.elements.minutes.value = "0";
    form.elements.amount.value = "0";
    document.querySelector("#study-log-date").textContent = `${formatDate(selectedCalendarDate, { year: "numeric", month: "long", day: "numeric" })}の記録`;
    document.querySelector("#study-log-unit").textContent = "タスクの単位に合わせて入力してください。";
    form.querySelector('[type="submit"]').disabled = studyTasks.length === 0;
  }
  if (dialog === elements.poolDialog) {
    form.elements.goalId.disabled = false;
    form.elements.goalId.required = true;
    const start = getWeekStart(today);
    form.elements.start.value = start;
    form.elements.end.value = shiftDate(start, 6);
  }
  if (dialog === elements.eventDialog) {
    form.elements.start.value = today;
    form.elements.end.value = today;
  }
  if (dialog === elements.quizDialog) {
    form.elements.date.value = today;
    setScheduleType(form, "quiz");
    form.elements.period.value = "";
    document.querySelector("#quiz-dialog-title").textContent = "予定を追加";
  }
  if (dialog === elements.settingsDialog) {
    renderSettingsForm();
    return;
  }
  dialog.showModal();
}

function openEditDialog(dialog, record, heading, submitLabel) {
  openDialog(dialog);
  const form = dialog.querySelector("form");
  form.dataset.editId = record.id;
  form.querySelector(".modal-heading h2").textContent = heading;
  form.querySelector('[type="submit"]').textContent = submitLabel;
  return form;
}

function setScheduleType(form, kind, selectedPeriod = form.elements.period.value) {
  form.elements.kind.value = kind;
  const isQuiz = kind === "quiz";
  const period = form.elements.period;
  const submissionAmount = form.querySelector("#submission-amount-field");
  renderPeriodOptions(selectedPeriod);
  period.required = isQuiz;
  period.disabled = !isQuiz;
  document.querySelector("#period-field").hidden = !isQuiz;
  document.querySelector("#schedule-event-field").hidden = isQuiz;
  submissionAmount.hidden = isQuiz;
  form.elements.amount.required = !isQuiz;
  if (isQuiz) form.elements.eventId.value = "";
  form.querySelectorAll("[data-schedule-type]").forEach((button) => {
    const selected = button.dataset.scheduleType === kind;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
}

document.addEventListener("click", (event) => {
  const carryAddButton = event.target.closest("[data-carry-add]");
  if (carryAddButton) {
    const row = carryAddButton.closest(".carry-overdue-row");
    const input = row?.querySelector("[data-carry-task]");
    if (input) {
      const minimum = Number(input.min || 1);
      input.value = Math.max(minimum, Number(input.value || 0) + Number(carryAddButton.dataset.carryAdd));
    }
    return;
  }
  if (event.target.closest(".brand")) {
    event.preventDefault();
    elements.calendarView.hidden = true;
    elements.recordingView.hidden = true;
    elements.settingsView.hidden = true;
    elements.announcementsView.hidden = true;
    document.body.classList.remove("recording-fullscreen");
    elements.dashboard.hidden = !elements.authScreen.hidden;
    miniCalendarSelectedDate = "";
    renderMiniCalendar();
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  if (event.target.closest(".menu-button")) {
    elements.menuDialog.showModal();
    return;
  }
  if (event.target.closest("[data-menu-record]")) {
    openRecordingView();
    return;
  }
  if (event.target.closest("[data-menu-settings]")) {
    openSettingsView();
    return;
  }
  if (event.target.closest("[data-menu-announcements]")) {
    openAnnouncementsView();
    return;
  }
  const announcementToggle = event.target.closest("[data-toggle-announcement]");
  if (announcementToggle) {
    const announcementId = announcementToggle.dataset.toggleAnnouncement;
    if (expandedAnnouncementIds.has(announcementId)) expandedAnnouncementIds.delete(announcementId);
    else {
      expandedAnnouncementIds.add(announcementId);
      void markAnnouncementRead(announcementId);
    }
    renderAnnouncements();
    return;
  }
  if (event.target.closest("[data-announcements-home]")) {
    elements.announcementsView.hidden = true;
    elements.dashboard.hidden = !elements.authScreen.hidden;
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  if (event.target.closest("[data-settings-home]")) {
    openSettingsHome();
    return;
  }
  if (event.target.closest("[data-export-backup]")) {
    exportBackup();
    return;
  }
  if (event.target.closest("[data-import-backup]")) {
    document.querySelector("[data-backup-file]").click();
    return;
  }
  if (event.target.closest("[data-record-home]")) {
    selectingRecordingTask = false;
    elements.recordingView.hidden = true;
    elements.settingsView.hidden = true;
    elements.announcementsView.hidden = true;
    document.body.classList.remove("recording-fullscreen");
    elements.dashboard.hidden = false;
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  if (event.target.closest("[data-record-start]")) {
    if (getRecordingTask() && state.studyTimer && !state.studyTimer.startedAt) {
      state.studyTimer.startedAt = Date.now();
      state.studyTimer.hasStarted = true;
      saveState();
    }
    return;
  }
  if (event.target.closest("[data-record-pause]")) {
    addRunningTimeToTask(state.studyTimer);
    saveState();
    return;
  }
  if (event.target.closest("[data-record-change]")) {
    addRunningTimeToTask(state.studyTimer);
    saveState();
    selectingRecordingTask = true;
    renderRecording();
    return;
  }
  if (event.target.closest("[data-record-end]")) {
    const task = getRecordingTask();
    const timer = state.studyTimer;
    if (!task || !timer?.hasStarted) return;
    addRunningTimeToTask(timer);
    const elapsedSeconds = timer.elapsedSeconds;
    state.studyTimer = null;
    recordingEndTaskId = task.id;
    selectingRecordingTask = false;
    elements.recordingView.hidden = true;
    document.body.classList.remove("recording-fullscreen");
    elements.dashboard.hidden = false;
    saveState();
    const form = elements.completeDialog.querySelector("form");
    openDialog(elements.completeDialog);
    form.elements.taskId.value = task.id;
    const recordedToday = getTaskStudyRecordOnDate(task, today).amount;
    form.elements.actual.value = isTaskCompletedOnDate(task, today) ? 0 : 0;
    form.elements.memo.value = task.memo || "";
    form.elements.hours.value = "0";
    form.elements.minutes.value = "0";
    document.querySelector("#task-record-minutes-field").hidden = true;
    const pool = state.pools.find((item) => item.id === task.poolId);
    const title = pool?.title || task.title;
    document.querySelector("#complete-task-title").textContent = `${title} — 計測 ${formatDuration(elapsedSeconds)} ・ 実施量を記録`;
    elements.completeDialog.querySelector(".modal-heading h2").textContent = "勉強記録を終了";
    return;
  }
  const recordingDetailsButton = event.target.closest("[data-recording-task-details]");
  if (recordingDetailsButton) {
    const task = state.tasks.find((item) => item.id === recordingDetailsButton.dataset.recordingTaskDetails);
    if (task) openTaskDetails(task);
    return;
  }
  const recordingTaskButton = event.target.closest("[data-record-task]");
  if (recordingTaskButton) {
    const task = state.tasks.find((item) => item.id === recordingTaskButton.dataset.recordTask
      && (item.dailyTodo || item.date === today));
    if (!task) return;
    if (state.studyTimer?.taskId !== task.id) {
      addRunningTimeToTask(state.studyTimer);
      state.studyTimer = { taskId: task.id, elapsedSeconds: 0, startedAt: null, hasStarted: false };
    }
    selectingRecordingTask = false;
    saveState();
    return;
  }
  if (event.target.closest("[data-menu-calendar]")) {
    closeMenuDialog();
    calendarMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    selectedCalendarDate = today;
    renderCalendar();
    elements.dashboard.hidden = true;
    elements.recordingView.hidden = true;
    elements.settingsView.hidden = true;
    elements.announcementsView.hidden = true;
    document.body.classList.remove("recording-fullscreen");
    elements.calendarView.hidden = false;
    window.scrollTo({ top: 0 });
    return;
  }
  if (event.target.closest("[data-menu-home]")) {
    closeMenuDialog();
    elements.calendarView.hidden = true;
    elements.recordingView.hidden = true;
    elements.settingsView.hidden = true;
    elements.announcementsView.hidden = true;
    document.body.classList.remove("recording-fullscreen");
    elements.dashboard.hidden = false;
    miniCalendarSelectedDate = "";
    renderMiniCalendar();
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  if (event.target.closest("[data-calendar-home]")) {
    elements.calendarView.hidden = true;
    elements.recordingView.hidden = true;
    elements.settingsView.hidden = true;
    elements.announcementsView.hidden = true;
    document.body.classList.remove("recording-fullscreen");
    elements.dashboard.hidden = false;
    miniCalendarSelectedDate = "";
    renderMiniCalendar();
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  if (event.target.closest("[data-open-mini-calendar]")) {
    selectedCalendarDate = miniCalendarSelectedDate
      || dateKey(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1));
    renderCalendar();
    elements.dashboard.hidden = true;
    elements.recordingView.hidden = true;
    elements.settingsView.hidden = true;
    elements.announcementsView.hidden = true;
    document.body.classList.remove("recording-fullscreen");
    elements.calendarView.hidden = false;
    window.scrollTo({ top: 0 });
    return;
  }
  const miniCalendarShift = event.target.closest("[data-mini-calendar-shift]");
  if (miniCalendarShift) {
    calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + Number(miniCalendarShift.dataset.miniCalendarShift), 1);
    miniCalendarSelectedDate = "";
    renderMiniCalendar();
    return;
  }
  if (event.target.closest("[data-mini-calendar-close]")) {
    miniCalendarSelectedDate = "";
    renderMiniCalendar();
    return;
  }
  const miniCalendarDay = event.target.closest("[data-mini-calendar-date]");
  if (miniCalendarDay) {
    miniCalendarSelectedDate = miniCalendarDay.dataset.miniCalendarDate;
    renderMiniCalendar();
    return;
  }
  const calendarShift = event.target.closest("[data-calendar-shift]");
  if (calendarShift) {
    calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + Number(calendarShift.dataset.calendarShift), 1);
    selectedCalendarDate = dateKey(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1));
    renderCalendar();
    return;
  }
  if (event.target.closest("[data-calendar-today]")) {
    calendarMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    selectedCalendarDate = today;
    renderCalendar();
    return;
  }
  const archiveMonthButton = event.target.closest("[data-archive-month]");
  if (archiveMonthButton) {
    const month = archiveMonthButton.dataset.archiveMonth;
    if (openArchiveMonths.has(month)) openArchiveMonths.delete(month);
    else openArchiveMonths.add(month);
    renderStudyArchive();
    return;
  }
  const calendarDay = event.target.closest("[data-calendar-date]");
  if (calendarDay) {
    selectedCalendarDate = calendarDay.dataset.calendarDate;
    renderCalendar();
    return;
  }
  if (event.target.closest("[data-add-study-log]")) {
    openDialog(elements.studyLogDialog);
    return;
  }
  const deleteStudyRecordButton = event.target.closest("[data-delete-study-record]");
  if (deleteStudyRecordButton) {
    deleteStudyRecord(deleteStudyRecordButton.dataset.deleteStudyRecord, selectedCalendarDate);
    return;
  }
  const addSettingSubject = event.target.closest("[data-add-setting-subject]");
  if (addSettingSubject) {
    const rows = elements.settingsSubjects.querySelectorAll(".settings-subject-row");
    if (rows.length >= MAX_SUBJECTS) return;
    elements.settingsSubjects.insertAdjacentHTML("beforeend", settingsSubjectRow());
    elements.settingsDialog.querySelector("[data-add-setting-subject]").disabled = rows.length + 1 >= MAX_SUBJECTS;
    updateSettingsSubjectMoveButtons();
    elements.settingsSubjects.querySelector(".settings-subject-row:last-child input").focus();
    return;
  }
  const moveSettingSubject = event.target.closest("[data-move-setting-subject]");
  if (moveSettingSubject) {
    const rows = [...elements.settingsSubjects.querySelectorAll(".settings-subject-row")];
    const row = moveSettingSubject.closest(".settings-subject-row");
    const index = rows.indexOf(row);
    const targetIndex = index + Number(moveSettingSubject.dataset.moveSettingSubject);
    if (targetIndex < 0 || targetIndex >= rows.length) return;
    if (targetIndex < index) elements.settingsSubjects.insertBefore(row, rows[targetIndex]);
    else elements.settingsSubjects.insertBefore(rows[targetIndex], row);
    updateSettingsSubjectMoveButtons();
    return;
  }
  const removeSettingSubject = event.target.closest("[data-remove-setting-subject]");
  if (removeSettingSubject) {
    removeSettingSubject.closest(".settings-subject-row").remove();
    elements.settingsDialog.querySelector("[data-add-setting-subject]").disabled = false;
    updateSettingsSubjectMoveButtons();
    return;
  }
  const openButton = event.target.closest("[data-open-dialog]");
  if (openButton) {
    const dialog = document.getElementById(openButton.dataset.openDialog);
    if (elements.menuDialog.open) elements.menuDialog.close();
    openDialog(dialog);
    return;
  }
  if (event.target.closest("[data-close-dialog]")) {
    event.target.closest("dialog").close();
    return;
  }
  const editEventButton = event.target.closest("[data-edit-event]");
  const toggleEventVisibilityButton = event.target.closest("[data-toggle-event-always-show]");
  if (toggleEventVisibilityButton) {
    const item = state.events.find((eventItem) => eventItem.id === toggleEventVisibilityButton.dataset.toggleEventAlwaysShow);
    if (!item) return;
    item.alwaysShow = !item.alwaysShow;
    if (!item.alwaysShow) item.pinnedAt = 0;
    saveState();
    return;
  }
  const toggleEventTopPinButton = event.target.closest("[data-toggle-event-top-pin]");
  if (toggleEventTopPinButton) {
    const item = state.events.find((eventItem) => eventItem.id === toggleEventTopPinButton.dataset.toggleEventTopPin);
    if (!item) return;
    if (item.pinnedAt) {
      item.pinnedAt = 0;
    } else {
      const latestPinnedAt = Math.max(0, ...state.events.map((eventItem) => eventItem.pinnedAt || 0));
      item.pinnedAt = Math.max(Date.now(), latestPinnedAt + 1);
    }
    saveState();
    return;
  }
  if (editEventButton) {
    const item = state.events.find((eventItem) => eventItem.id === editEventButton.dataset.editEvent);
    if (!item) return;
    const form = openEditDialog(elements.eventDialog, item, "イベントを編集", "変更を保存");
    form.elements.title.value = item.title;
    form.elements.type.value = item.type;
    form.elements.start.value = item.start;
    form.elements.end.value = item.end;
    form.elements.memo.value = item.memo || "";
    return;
  }
  const eventDetailsButton = event.target.closest("[data-event-details]");
  if (eventDetailsButton) {
    const item = state.events.find((eventItem) => eventItem.id === eventDetailsButton.dataset.eventDetails);
    if (item) openEventDetails(item);
    return;
  }
  const editGoalButton = event.target.closest("[data-edit-goal]");
  if (editGoalButton) {
    const item = state.goals.find((goal) => goal.id === editGoalButton.dataset.editGoal);
    if (!item) return;
    const form = openEditDialog(elements.goalDialog, item, "長期目標を編集", "変更を保存");
    form.elements.eventId.value = item.eventId;
    form.elements.subject.value = item.subject;
      keepDeletedSubject(form, item.subject);
    form.elements.title.value = item.title;
    form.elements.scope.value = item.scope || "";
    form.elements.unit.value = item.unit;
    form.elements.total.value = item.total;
    form.elements.laps.value = item.laps;
    form.elements.deadline.value = item.deadline || "";
    form.elements.submissionDate.value = item.submissionDate || "";
    form.elements.memo.value = item.memo || "";
    const parentEvent = state.events.find((eventItem) => eventItem.id === item.eventId);
    document.querySelector("#goal-event-title").textContent = `${parentEvent?.title || "イベント未設定"} の長期計画`;
    return;
  }
  const goalDetailsButton = event.target.closest("[data-goal-details]");
  if (goalDetailsButton) {
    const item = state.goals.find((goal) => goal.id === goalDetailsButton.dataset.goalDetails);
    if (item) openGoalDetails(item);
    return;
  }
  const quizDetailsButton = event.target.closest("[data-quiz-details]");
  if (quizDetailsButton) {
    if (quizDetailsButton.dataset.quizSource === "goal") {
      const goal = state.goals.find((item) => item.id === quizDetailsButton.dataset.quizDetails);
      if (goal) openGoalDetails(goal);
    } else {
      const quiz = state.quizzes.find((item) => item.id === quizDetailsButton.dataset.quizDetails);
      if (quiz) openQuizDetails(quiz);
    }
    return;
  }
  const addPoolButton = event.target.closest("[data-add-pool]");
  if (addPoolButton) {
    const goal = state.goals.find((item) => item.id === addPoolButton.dataset.addPool);
    if (!goal) return;
    openDialog(elements.poolDialog);
    elements.poolDialog.querySelector('[name="goalId"]').value = goal.id;
    return;
  }
  const editQuizButton = event.target.closest("[data-edit-quiz]");
  if (editQuizButton) {
    const item = state.quizzes.find((quiz) => quiz.id === editQuizButton.dataset.editQuiz);
    if (!item) return;
    const form = openEditDialog(elements.quizDialog, item, "予定を編集", "変更を保存");
    setScheduleType(form, item.kind === "submission" ? "submission" : "quiz", item.period ? String(item.period) : "");
    form.elements.title.value = item.title || "";
    form.elements.subject.value = item.subject;
       keepDeletedSubject(form, item.subject);
    form.elements.date.value = item.date;
    form.elements.scope.value = item.scope || "";
    form.elements.unit.value = item.unit || "";
    form.elements.amount.value = item.amount || 1;
    form.elements.period.value = item.period ? String(item.period) : "";
    form.elements.eventId.value = item.eventId || "";
    return;
  }
  const editPoolButton = event.target.closest("[data-edit-pool]");
  if (editPoolButton) {
    const item = state.pools.find((pool) => pool.id === editPoolButton.dataset.editPool);
    if (!item) return;
    const form = openEditDialog(elements.poolDialog, item, "週間プールを編集", "変更を保存");
    form.querySelector('[type="submit"]').disabled = false;
    form.elements.goalId.value = item.goalId || "";
    form.elements.goalId.disabled = true;
    form.elements.goalId.required = false;
    form.elements.target.value = item.target;
    form.elements.start.value = item.start;
    form.elements.end.value = item.end;
    form.elements.memo.value = item.memo || "";
    return;
  }
  const taskDetailsButton = event.target.closest("[data-task-details]");
  if (taskDetailsButton) {
    const task = state.tasks.find((item) => item.id === taskDetailsButton.dataset.taskDetails);
    if (task) openTaskDetails(task);
    return;
  }
  const poolDetailsButton = event.target.closest("[data-pool-details]");
  if (poolDetailsButton) {
    const pool = state.pools.find((item) => item.id === poolDetailsButton.dataset.poolDetails);
    if (pool) openPoolDetails(pool);
    return;
  }
  const editTaskButton = event.target.closest("[data-edit-task]");
  if (editTaskButton) {
    const item = state.tasks.find((task) => task.id === editTaskButton.dataset.editTask);
    if (!item || item.status === "closed") return;
    const form = openEditDialog(elements.taskDialog, item, "今日のToDoを編集", "変更を保存");
    setDailyTaskFields(form, Boolean(item.dailyTodo));
    form.elements.poolId.value = item.poolId || "";
    form.elements.minimum.value = item.minimum || 1;
    form.elements.memo.value = item.memo || "";
    const pool = state.pools.find((poolItem) => poolItem.id === item.poolId);
    if (item.dailyTodo) {
      form.elements.title.value = item.title;
      keepDeletedSubject(form, item.subject);
      form.elements.subject.value = item.subject || "";
      form.elements.unit.value = item.unit || "";
      form.elements.total.value = item.total || "";
      form.querySelector(".modal-heading h2").textContent = "日々のToDoを編集";
      document.querySelector("#task-pool-title").textContent = "週間プールとは別に、今日のタスクを設定します。";
    } else {
      document.querySelector("#task-pool-title").textContent = pool ? `${pool.title}（${pool.unit}）` : item.title;
    }
    return;
  }
  const deleteEventButton = event.target.closest("[data-delete-event]");
  if (deleteEventButton) {
    deleteEvent(deleteEventButton.dataset.deleteEvent);
    return;
  }
  const deleteGoalButton = event.target.closest("[data-delete-goal]");
  if (deleteGoalButton) {
    deleteGoal(deleteGoalButton.dataset.deleteGoal);
    return;
  }
  const deleteQuizButton = event.target.closest("[data-delete-quiz]");
  if (deleteQuizButton) {
    deleteQuiz(deleteQuizButton.dataset.deleteQuiz);
    return;
  }
  const scheduleTypeButton = event.target.closest("[data-schedule-type]");
  if (scheduleTypeButton) {
    setScheduleType(scheduleTypeButton.closest("form"), scheduleTypeButton.dataset.scheduleType);
    return;
  }
  const addQuizTaskButton = event.target.closest("[data-add-quiz-task]");
  if (addQuizTaskButton) {
    const quiz = state.quizzes.find((item) => item.id === addQuizTaskButton.dataset.addQuizTask);
    if (!quiz || hasScheduleTaskToday(quiz)) return;
    const pool = findSchedulePool(quiz);
    state.tasks.push({
      id: createId(),
      quizId: quiz.id,
      kind: quiz.kind || "quiz",
      ...(pool?.status === "active" ? { poolId: pool.id } : {}),
      title: quiz.title || (quiz.kind === "submission" ? "提出物" : "小テスト"),
      subject: quiz.subject,
      scope: quiz.scope || pool?.scope || "",
      scopeUnit: quiz.unit || pool?.scopeUnit || "",
      unit: pool?.unit || (quiz.kind === "submission" ? (quiz.unit || "件") : "回"),
      memo: "",
      minimum: 0,
      actual: 0,
      date: today,
      completed: false,
    });
    saveState();
    return;
  }
  const addSchedulePoolButton = event.target.closest("[data-add-schedule-pool]");
  if (addSchedulePoolButton) {
    const sourceId = addSchedulePoolButton.dataset.addSchedulePool;
    const schedule = getScheduledQuizzes().find((item) => addSchedulePoolButton.dataset.scheduleSource === "goal"
      ? item.sourceGoalId === sourceId
      : item.id === sourceId);
    if (!schedule) return;
    if (isScheduleComplete(schedule)) return;
    if (createSchedulePool(schedule)) saveState();
    return;
  }
  const duplicateQuizButton = event.target.closest("[data-duplicate-quiz]");
  if (duplicateQuizButton) {
    const quiz = state.quizzes.find((item) => item.id === duplicateQuizButton.dataset.duplicateQuiz);
    if (!quiz) return;
    openDialog(elements.quizDialog);
    const form = elements.quizDialog.querySelector("form");
    setScheduleType(form, quiz.kind === "submission" ? "submission" : "quiz");
    form.elements.title.value = quiz.title || "";
    form.elements.subject.value = quiz.subject;
    form.elements.date.value = quiz.date;
    form.elements.scope.value = quiz.scope || "";
    form.elements.unit.value = quiz.unit || "";
    form.elements.amount.value = quiz.amount || 1;
    form.elements.period.value = quiz.period ? String(quiz.period) : "";
    form.elements.eventId.value = quiz.eventId || "";
    document.querySelector("#quiz-dialog-title").textContent = "予定を複製";
    return;
  }
  const addGoalButton = event.target.closest("[data-add-goal]");
  if (addGoalButton) {
    const goalForm = document.querySelector("#goal-form");
    const parentEvent = state.events.find((item) => item.id === addGoalButton.dataset.addGoal);
    if (!parentEvent) return;
    openDialog(elements.goalDialog);
    goalForm.elements.eventId.value = parentEvent.id;
    document.querySelector("#goal-event-title").textContent = `${parentEvent.title} の長期計画`;
    return;
  }
  const taskButton = event.target.closest("[data-add-task]");
  if (taskButton) {
    const pool = state.pools.find((item) => item.id === taskButton.dataset.addTask);
    if (!pool || pool.status !== "active") return;
    const form = document.querySelector("#task-form");
    setDailyTaskFields(form, false);
    form.elements.poolId.value = pool.id;
    document.querySelector("#task-pool-title").textContent = `${pool.title}（${pool.unit}）`;
    openDialog(elements.taskDialog);
    form.elements.poolId.value = pool.id;
    form.elements.memo.value = pool.memo || "";
    form.elements.minimum.value = 1;
    return;
  }
  if (event.target.closest("[data-add-daily-todo]")) {
    openDialog(elements.taskDialog);
    const form = document.querySelector("#task-form");
    setDailyTaskFields(form, true);
    document.querySelector("#task-pool-title").textContent = "週間プールとは別に、今日のタスクを設定します。";
    form.querySelector(".modal-heading h2").textContent = "日々のToDoを追加";
    form.elements.title.value = "";
    form.elements.subject.value = "";
    form.elements.unit.value = "";
    form.elements.total.value = "";
    form.elements.memo.value = "";
    form.elements.minimum.value = "1";
    return;
  }
  const deleteDailyTaskButton = event.target.closest("[data-delete-daily-task]");
  if (deleteDailyTaskButton) {
    const task = state.tasks.find((item) => item.id === deleteDailyTaskButton.dataset.deleteDailyTask);
    if (!task?.dailyTodo) return;
    if (!window.confirm(`「${task.title}」を日々のToDoから削除します。この操作は取り消せません。`)) return;
    state.tasks = state.tasks.filter((item) => item.id !== task.id);
    saveState();
    return;
  }
  const carryOverdueTaskButton = event.target.closest("[data-carry-overdue-task]");
  if (carryOverdueTaskButton) {
    openCarryOverdueDialog([carryOverdueTaskButton.dataset.carryOverdueTask]);
    return;
  }
  const carryWeeklyTaskButton = event.target.closest("[data-carry-weekly-task]");
  if (carryWeeklyTaskButton) {
    const task = state.tasks.find((item) => item.id === carryWeeklyTaskButton.dataset.carryWeeklyTask);
    if (!task || task.completed || task.date >= today || !isExpiredPoolTask(task)) return;
    openCarryOverdueDialog([task.id], { includeClosed: true });
    return;
  }
  const declineWeeklyTaskButton = event.target.closest("[data-decline-weekly-task]");
  if (declineWeeklyTaskButton) {
    const task = state.tasks.find((item) => item.id === declineWeeklyTaskButton.dataset.declineWeeklyTask);
    if (!task || task.completed || task.date >= today || !isExpiredPoolTask(task)) return;
    task.status = "closed";
    saveState();
    return;
  }
  const completeButton = event.target.closest("[data-complete-task]");
  if (completeButton) {
    const task = state.tasks.find((item) => item.id === completeButton.dataset.completeTask);
    if (!task || isTaskCompletedOnDate(task, today) || task.status === "closed") return;
    const pool = state.pools.find((item) => item.id === task.poolId);
    const form = document.querySelector("#complete-form");
    openDialog(elements.completeDialog);
    form.elements.taskId.value = task.id;
    const recordedToday = task.dailyTodo ? getTaskStudyRecordOnDate(task, today).amount : task.actual || 0;
    form.elements.actual.value = 0;
    form.elements.memo.value = task.memo || "";
    form.elements.hours.value = "0";
    form.elements.minutes.value = "0";
    document.querySelector("#task-record-minutes-field").hidden = false;
    document.querySelector("#complete-task-title").textContent = `${task.title} — 実施量と勉強時間を記録`;
    elements.completeDialog.querySelector(".modal-heading h2").textContent = "実績を記録";
    return;
  }
  const markTaskCompleteButton = event.target.closest("[data-mark-task-complete]");
  if (markTaskCompleteButton) {
    const task = state.tasks.find((item) => item.id === markTaskCompleteButton.dataset.markTaskComplete);
    if (!task || isTaskCompletedOnDate(task, today) || task.status === "closed") return;
    if (task.dailyTodo) {
      openDialog(elements.dailyCompleteDialog);
      document.querySelector("#daily-complete-task-title").textContent = task.title;
      elements.dailyCompleteDialog.dataset.taskId = task.id;
      return;
    }
    if (!task.dailyTodo) {
      const recordedToday = task.actual || 0;
      if (recordedToday < Number(task.minimum || 0)) return;
    }
    task.completed = true;
    saveState();
    return;
  }
  const dailyCompleteChoice = event.target.closest("[data-daily-complete-choice]");
  if (dailyCompleteChoice) {
    const taskId = elements.dailyCompleteDialog.dataset.taskId;
    const task = state.tasks.find((item) => item.id === taskId);
    if (!task || isTaskCompletedOnDate(task, today) || task.status === "closed") {
      elements.dailyCompleteDialog.close();
      return;
    }
    if (dailyCompleteChoice.dataset.dailyCompleteChoice === "complete") {
      task.dailyTodoCompletedDates ||= [];
      if (!task.dailyTodoCompletedDates.includes(today)) task.dailyTodoCompletedDates.push(today);
      saveState();
    }
    elements.dailyCompleteDialog.close();
    return;
  }
  const markTaskSubmittedButton = event.target.closest("[data-mark-task-submitted]");
  if (markTaskSubmittedButton) {
    const task = state.tasks.find((item) => item.id === markTaskSubmittedButton.dataset.markTaskSubmitted);
    if (!task || !task.completed || task.submitted || !isSubmissionTask(task, state)) return;
    task.submitted = true;
    saveState();
    return;
  }
  const carryButton = event.target.closest("[data-carry-pool]");
  if (carryButton) {
    carryPool(carryButton.dataset.carryPool);
    return;
  }
  const declinePoolButton = event.target.closest("[data-decline-pool]");
  if (declinePoolButton) {
    const pool = state.pools.find((item) => item.id === declinePoolButton.dataset.declinePool);
    if (!pool || pool.status !== "active" || !pool.end || pool.end >= today) return;
    pool.status = "closed";
    getPoolTasks(pool).forEach((task) => { task.status = "closed"; });
    saveState();
    return;
  }
  const returnTaskButton = event.target.closest("[data-return-task]");
  if (returnTaskButton) {
    returnTaskToPool(returnTaskButton.dataset.returnTask);
    return;
  }
  const returnPoolButton = event.target.closest("[data-return-pool]");
  if (returnPoolButton) returnPoolToSource(returnPoolButton.dataset.returnPool);
});

document.querySelectorAll(".quick-amounts").forEach((group) => {
  group.addEventListener("click", (event) => {
    const button = event.target.closest("[data-add]");
    if (!button) return;
    const input = group.closest("form").elements[group.dataset.target];
    const minimum = Number(input.min || 0);
    input.value = Math.max(minimum, Number(input.value || 0) + Number(button.dataset.add));
    input.focus();
  });
});

document.querySelector("#study-log-form").elements.taskId.addEventListener("change", (event) => {
  const task = state.tasks.find((item) => item.id === event.currentTarget.value);
  const pool = task && state.pools.find((item) => item.id === task.poolId);
  const unit = pool?.unit || task?.unit;
  document.querySelector("#study-log-unit").textContent = unit
    ? `実施量の単位: ${unit}`
    : "タスクの単位に合わせて入力してください。";
});

setupMarkdownEditor(document.querySelector("#contact-form textarea[name='message']"));

document.querySelector("#contact-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const submitButton = form.querySelector('[type="submit"]');
  const category = form.elements.category.value;
  const message = form.elements.message.value.trim();
  if (!currentUser || !firestoreApi || !firestoreDb) {
    showError(form, "ログイン状態を確認できません。再読み込みしてから、もう一度お試しください。");
    return;
  }
  if (!["bug", "feature", "other"].includes(category) || !message) {
    showError(form, "ジャンルとお問い合わせ内容を入力してください。");
    return;
  }

  submitButton.disabled = true;
  showError(form, "");
  try {
    await firestoreApi.addDoc(firestoreApi.collection(firestoreDb, "inquiries"), {
      category,
      message,
      createdAt: firestoreApi.serverTimestamp(),
    });
    form.reset();
    form.querySelector("[data-contact-status]").textContent = "お問い合わせを送信しました。ご連絡ありがとうございます。";
  } catch (error) {
    console.error("お問い合わせを送信できませんでした。", error);
    const detail = error?.code === "permission-denied"
      ? "Firestoreの最新ルールが適用されているか確認してください。"
      : "通信状態を確認して、もう一度お試しください。";
    showError(form, `送信に失敗しました。${detail}`);
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelector("#settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const rows = [...elements.settingsSubjects.querySelectorAll(".settings-subject-row")];
  const subjects = rows.map((row) => row.querySelector('[name="subject"]').value.trim());
  const periodCount = Number(form.elements.periodCount.value);
  const uniqueSubjects = new Set(subjects.map((subject) => subject.toLocaleLowerCase()));
  if (!Number.isSafeInteger(periodCount) || periodCount < 1 || periodCount > MAX_PERIOD_COUNT
    || subjects.length < 1 || subjects.length > MAX_SUBJECTS
    || subjects.some((subject) => !subject || subject.length > MAX_SUBJECT_LENGTH)
    || uniqueSubjects.size !== subjects.length) {
    showError(form, `科目は重複のない1〜${MAX_SUBJECTS}件、校時数は1〜${MAX_PERIOD_COUNT}で入力してください。`);
    return;
  }

  const keptSubjects = new Set(rows.map((row) => row.dataset.originalSubject).filter(Boolean));
  const subjectRecords = [...state.goals, ...state.quizzes, ...state.pools, ...state.tasks];

  const renamedSubjects = new Map(rows
    .filter((row) => row.dataset.originalSubject)
    .map((row) => [row.dataset.originalSubject, row.querySelector('[name="subject"]').value.trim()]));
  const previousSettings = state.settings;
  const previousRecordSubjects = subjectRecords.map((record) => record.subject);
  state.settings = { subjects, periodCount };
  subjectRecords.forEach((record) => {
    if (renamedSubjects.has(record.subject)) record.subject = renamedSubjects.get(record.subject);
  });
  if (!saveStateAndClose(elements.settingsDialog, form)) {
    state.settings = previousSettings;
    subjectRecords.forEach((record, index) => { record.subject = previousRecordSubjects[index]; });
  }
});

const goalForm = document.querySelector("#goal-form");
goalForm.elements.submissionDate.addEventListener("input", () => {
  const submissionDate = goalForm.elements.submissionDate.value;
  const deadline = goalForm.elements.deadline;
  if (submissionDate && (!deadline.value || goalForm.dataset.deadlineAutoFilled === "true")) {
    deadline.value = submissionDate;
    goalForm.dataset.deadlineAutoFilled = "true";
  } else if (!submissionDate && goalForm.dataset.deadlineAutoFilled === "true") {
    deadline.value = "";
    delete goalForm.dataset.deadlineAutoFilled;
  }
});
goalForm.elements.deadline.addEventListener("input", () => {
  delete goalForm.dataset.deadlineAutoFilled;
});

document.querySelector("#quiz-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const data = new FormData(form);
  const kind = String(data.get("kind"));
  const title = String(data.get("title")).trim();
  const subject = String(data.get("subject"));
  const date = String(data.get("date"));
  const scope = String(data.get("scope")).trim();
  const unit = String(data.get("unit")).trim();
  const amount = Number(data.get("amount"));
  const eventId = kind === "submission" ? String(data.get("eventId") || "") : "";
  const associatedEvent = state.events.find((item) => item.id === eventId);
  const rawPeriod = String(data.get("period") || "");
  const period = rawPeriod ? Number(rawPeriod) : null;
  const editingQuiz = state.quizzes.find((quiz) => quiz.id === form.dataset.editId);
  const periodIsValid = period === null
    || (Number.isSafeInteger(period) && period >= 1 && (period <= state.settings.periodCount || period === editingQuiz?.period));
  if (!["quiz", "submission"].includes(kind) || !title || (!state.settings.subjects.includes(subject) && subject !== editingQuiz?.subject) || !date || !scope || (kind === "submission" && (!Number.isSafeInteger(amount) || amount < 1)) || (eventId && !associatedEvent) || (kind === "quiz" && period === null) || !periodIsValid) {
    showError(form, `タイトル・範囲・科目・日付を正しく入力してください。小テストは1〜${state.settings.periodCount}校時を指定してください。`);
    return;
  }
  const updatedQuiz = {
    id: form.dataset.editId || createId(), kind, title, subject, date, scope, unit, period, eventId: associatedEvent?.id || "",
    ...(kind === "submission" ? { amount } : {}),
  };
  if (form.dataset.editId) {
    const index = state.quizzes.findIndex((quiz) => quiz.id === form.dataset.editId);
    if (index < 0) {
      showError(form, "編集する予定が見つかりません。");
      return;
    }
    state.quizzes[index] = updatedQuiz;
    const schedulePool = state.pools.find((pool) => pool.sourceQuizId === updatedQuiz.id);
    if (schedulePool) {
      const start = getSchedulePoolStart(updatedQuiz.date);
      Object.assign(schedulePool, {
        title: updatedQuiz.title,
        subject: updatedQuiz.subject,
        scope: updatedQuiz.scope,
        scopeUnit: updatedQuiz.unit,
        unit: updatedQuiz.kind === "submission" ? (updatedQuiz.unit || "件") : "回",
        target: updatedQuiz.kind === "submission" ? updatedQuiz.amount : schedulePool.target,
        deadline: updatedQuiz.date,
        start,
        end: shiftDate(start, 6),
      });
    }
    state.tasks.filter((task) => task.quizId === updatedQuiz.id).forEach((task) => {
      task.title = title;
      task.subject = subject;
      task.scope = scope;
      task.scopeUnit = unit;
      task.unit = kind === "submission" ? (unit || "件") : "回";
    });
  } else {
    state.quizzes.push(updatedQuiz);
  }
  moveDueSchedulesToPools();
  saveStateAndClose(elements.quizDialog, form);
});

const eventForm = document.querySelector("#event-form");
eventForm.elements.start.addEventListener("input", () => {
  const { start, end } = eventForm.elements;
  if (start.value && (!end.value || end.value <= start.value)) {
    end.value = shiftDate(start.value, 1);
  }
});

const poolForm = document.querySelector("#pool-form");
poolForm.elements.start.addEventListener("input", () => {
  const { start, end } = poolForm.elements;
  if (start.value) end.value = shiftDate(start.value, 6);
});

eventForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const data = new FormData(form);
  const title = String(data.get("title")).trim();
  const start = String(data.get("start"));
  const end = String(data.get("end"));
  const existingEvent = state.events.find((item) => item.id === form.dataset.editId);
  if (!title || start > end) {
    showError(form, "イベント名と期間を正しく入力してください。");
    return;
  }
  if (form.dataset.editId && !existingEvent) {
    showError(form, "編集するイベントが見つかりません。");
    return;
  }
  const updatedEvent = {
    id: form.dataset.editId || createId(),
    title,
    type: String(data.get("type")),
    start,
    end,
    memo: String(data.get("memo") || "").trim(),
    alwaysShow: Boolean(existingEvent?.alwaysShow),
    pinnedAt: existingEvent?.pinnedAt || 0,
  };
  if (form.dataset.editId) {
    const index = state.events.findIndex((item) => item.id === form.dataset.editId);
    state.events[index] = updatedEvent;
  } else {
    state.events.push(updatedEvent);
  }
  saveStateAndClose(elements.eventDialog, form);
});

goalForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const data = new FormData(form);
  const parentEvent = state.events.find((item) => item.id === data.get("eventId"));
  const goal = {
    id: form.dataset.editId || createId(),
    eventId: parentEvent?.id,
    subject: String(data.get("subject")),
    title: String(data.get("title")).trim(),
    scope: String(data.get("scope") || "").trim(),
    unit: String(data.get("unit")).trim(),
    total: Number(data.get("total")),
    laps: Number(data.get("laps")),
    completed: 0,
    deadline: String(data.get("deadline") || ""),
    submissionDate: String(data.get("submissionDate") || ""),
    memo: String(data.get("memo") || "").trim(),
  };
  const originalSubject = form.dataset.editId
    ? state.goals.find((item) => item.id === form.dataset.editId)?.subject
    : undefined;
  if (!parentEvent || (!state.settings.subjects.includes(goal.subject) && goal.subject !== originalSubject) || !goal.title || !goal.unit || !Number.isSafeInteger(goal.total) || goal.total < 1 || !Number.isSafeInteger(goal.laps) || goal.laps < 1) {
    showError(form, "イベント・科目を選択し、教材名・単位・量を正しく入力してください。");
    return;
  }
  if (form.dataset.editId) {
    const index = state.goals.findIndex((item) => item.id === form.dataset.editId);
    if (index < 0) {
      showError(form, "編集する長期目標が見つかりません。");
      return;
    }
    goal.completed = state.goals[index].completed || 0;
    state.goals[index] = goal;
    state.pools.filter((pool) => pool.goalId === goal.id).forEach((pool) => {
      pool.goalTitle = goal.title;
      pool.title = goal.title;
      pool.subject = goal.subject;
      pool.unit = goal.unit;
      if (!pool.sourceGoalId) pool.scope = goal.scope;
    });
    const submissionPool = state.pools.find((pool) => pool.sourceGoalId === goal.id);
    if (submissionPool && goal.submissionDate) {
      const start = getSchedulePoolStart(goal.submissionDate);
      submissionPool.scope = formatSubmissionDate(goal.submissionDate);
      submissionPool.deadline = goal.submissionDate;
      submissionPool.start = start;
      submissionPool.end = shiftDate(start, 6);
    }
  } else {
    state.goals.push(goal);
  }
  moveDueSchedulesToPools();
  saveStateAndClose(elements.goalDialog, form);
});

document.querySelector("#pool-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const data = new FormData(form);
  const editingPool = form.dataset.editId
    ? state.pools.find((item) => item.id === form.dataset.editId)
    : null;
  const goal = state.goals.find((item) => item.id === data.get("goalId"));
  const target = Number(data.get("target"));
  const start = String(data.get("start"));
  const end = String(data.get("end"));
  if (form.dataset.editId && !editingPool) {
    showError(form, "編集する週間プールが見つかりません。");
    return;
  }
  if (!form.dataset.editId && !goal) {
    showError(form, "有効な長期目標を選択してください。");
    return;
  }
  if (!Number.isSafeInteger(target) || target < 1 || start > end) {
    showError(form, "目標量と期間を正しく入力してください。");
    return;
  }
  if (editingPool) {
    editingPool.target = target;
    editingPool.start = start;
    editingPool.end = end;
    editingPool.memo = String(data.get("memo") || "").trim();
  } else {
    state.pools.push({
      id: createId(), eventId: goal.eventId, goalId: goal.id, goalTitle: goal.title, title: goal.title, subject: goal.subject,
      unit: goal.unit, scope: goal.scope, start, end, target, completed: 0, status: "active",
      ...(goal.submissionDate ? { kind: "submission", deadline: goal.submissionDate } : {}),
      memo: String(data.get("memo") || "").trim(),
    });
  }
  saveStateAndClose(elements.poolDialog, form);
});

document.querySelector("#task-details-memo-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const task = state.tasks.find((item) => item.id === form.elements.taskId.value);
  if (!task) {
    showError(form, "タスクを読み込めませんでした。");
    return;
  }
  task.memo = form.elements.memo.value.trim();
  saveStateAndClose(elements.taskDetailsDialog, form);
});

document.querySelector("#task-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const editingTask = form.dataset.editId
    ? state.tasks.find((item) => item.id === form.dataset.editId)
    : null;
  const isDailyTodo = form.dataset.dailyTodo === "true";
  const pool = state.pools.find((item) => item.id === form.elements.poolId.value);
  const title = form.elements.title.value.trim();
  const total = Number(form.elements.total.value);
  const minimum = Number(form.elements.minimum.value);
  if ((form.dataset.editId && !editingTask)
    || (!editingTask && !isDailyTodo && (!pool || pool.status !== "active"))
    || (isDailyTodo && (!title || !form.elements.subject.value
      || !Number.isSafeInteger(total) || total < 1))
    || (!isDailyTodo && (!Number.isSafeInteger(minimum) || minimum < 1))) {
    showError(form, "タスク名、科目、全体量を正しく入力してください。");
    return;
  }
  if (editingTask) {
    editingTask.memo = form.elements.memo.value.trim();
    if (editingTask.dailyTodo) {
      editingTask.title = title;
      editingTask.subject = form.elements.subject.value;
      editingTask.unit = form.elements.unit.value.trim();
      editingTask.total = total;
      editingTask.minimum = editingTask.dailyTodo ? 0 : minimum;
    }
  } else if (isDailyTodo) {
    state.tasks.push({
      id: createId(),
      dailyTodo: true,
      title,
      subject: form.elements.subject.value,
      unit: form.elements.unit.value.trim(),
      total,
      minimum: 0,
      actual: 0,
      date: today,
      completed: false,
      status: "active",
      memo: form.elements.memo.value.trim(),
    });
  } else {
    state.tasks.push({
      id: createId(), poolId: pool.id, ...(pool.sourceQuizId ? { quizId: pool.sourceQuizId } : {}),
      ...(pool.kind === "submission" ? { kind: "submission" } : {}),
      title: pool.title, subject: pool.subject, unit: pool.unit,
      scope: pool.scope || "", scopeUnit: pool.scopeUnit || "", minimum, date: today, completed: false,
      status: "active",
      memo: form.elements.memo.value.trim(),
    });
  }
  saveStateAndClose(elements.taskDialog, form);
});

document.querySelector("#complete-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const task = state.tasks.find((item) => item.id === form.elements.taskId.value);
  const pool = task && state.pools.find((item) => item.id === task.poolId);
  const actual = Number(form.elements.actual.value);
  const hours = Number(form.elements.hours.value);
  const minutes = Number(form.elements.minutes.value);
  const studySeconds = getDurationSeconds(hours, minutes);
  const endingStudy = task && recordingEndTaskId === task.id;
  const completedToday = task && isTaskCompletedOnDate(task, today);
  if (!task || (completedToday && !endingStudy) || !Number.isSafeInteger(actual) || actual < 0
    || studySeconds === null) {
    showError(form, "実績量は0以上の整数、勉強時間は0以上の時間と0〜59分で入力してください。");
    return;
  }
  task.memo = form.elements.memo.value.trim();
  if (completedToday) {
    addTaskActual(task, actual);
    if (task.dailyTodo && actual > 0) {
      task.studyLogs ||= [];
      task.studyLogs.push({ date: today, seconds: 0, amount: actual });
    }
    if (studySeconds > 0 && endingStudy) addTaskStudyTime(task, studySeconds);
    recordingEndTaskId = null;
    saveStateAndClose(elements.completeDialog, form);
    return;
  }
  if (task.dailyTodo) {
    task.memo = form.elements.memo.value.trim();
    commitTaskRecord(task.id, actual, false);
    if (studySeconds > 0) addTaskStudyTime(task, studySeconds);
    recordingEndTaskId = null;
    saveStateAndClose(elements.completeDialog, form);
    return;
  }
  commitTaskRecord(task.id, actual, true);
  if (studySeconds > 0) addTaskStudyTime(task, studySeconds);
  recordingEndTaskId = null;
  saveStateAndClose(elements.completeDialog, form);
});

document.querySelector("#study-log-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const task = state.tasks.find((item) => item.id === form.elements.taskId.value);
  const hours = Number(form.elements.hours.value);
  const minutes = Number(form.elements.minutes.value);
  const amount = Number(form.elements.amount.value);
  const seconds = getDurationSeconds(hours, minutes);
  if (!task || seconds === null || !Number.isSafeInteger(amount) || amount < 0
    || (seconds === 0 && amount === 0)) {
    showError(form, "タスクを選択し、勉強時間または実施量を1以上入力してください。");
    return;
  }
  task.studyLogs ||= [];
  task.studyLogs.push({ date: selectedCalendarDate, seconds, amount });
  if (amount > 0) addTaskActual(task, amount);
  saveStateAndClose(elements.studyLogDialog, form);
});

function addTaskActual(task, amount) {
  task.actual = (task.actual || 0) + amount;
  const pool = getTaskPool(task);
  if (pool) syncTaskProgress(pool.id);
}

function getTaskPool(task) {
  if (task.poolId) return state.pools.find((item) => item.id === task.poolId);
  return state.pools.find((pool) => (task.quizId && pool.sourceQuizId === task.quizId)
    || (task.sourceGoalId && pool.sourceGoalId === task.sourceGoalId));
}

function syncTaskProgress(poolId) {
  const pool = state.pools.find((item) => item.id === poolId);
  if (!pool) return false;
  const goal = state.goals.find((item) => item.id === pool.goalId);
  const relatedPools = goal
    ? state.pools.filter((item) => item.goalId === goal.id)
    : [pool];
  let changed = false;
  relatedPools.forEach((item) => {
    const completed = state.tasks
      .filter((task) => task.poolId === item.id || (!task.poolId && (
        (item.sourceQuizId && task.quizId === item.sourceQuizId)
        || (item.sourceGoalId && task.sourceGoalId === item.sourceGoalId)
      )))
      .reduce((total, task) => total + Number(task.actual || 0), 0);
    if (item.completed !== completed) changed = true;
    item.completed = completed;
  });
  if (goal) {
    const goalCompleted = relatedPools
      .reduce((total, item) => total + Number(item.completed || 0), 0);
    const cappedGoalCompleted = Math.min(goal.total * goal.laps, goalCompleted);
    if (goal.completed !== cappedGoalCompleted) changed = true;
    goal.completed = cappedGoalCompleted;
  }
  return changed;
}

function commitTaskRecord(taskId, amount, complete) {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task || isTaskCompletedOnDate(task, today) || task.status === "closed") return;
  addTaskActual(task, amount);
  if (task.dailyTodo) {
    if (amount > 0) {
      task.studyLogs ||= [];
      task.studyLogs.push({ date: today, seconds: 0, amount });
    }
  } else {
    task.completed = complete;
  }
}

function addTaskStudyTime(task, seconds) {
  task.studyLogs ||= [];
  task.studyLogs.push({
    date: task.dailyTodo ? today : task.date,
    seconds,
    amount: 0,
  });
}

function completeAchievedPastTasks() {
  return false;
}

elements.completeDialog.addEventListener("close", () => {
  recordingEndTaskId = null;
});

function openCarryOverdueDialog(taskIds, { includeClosed = false } = {}) {
  const overdueTasks = state.tasks.filter((task) =>
    !task.completed
    && (includeClosed || task.status !== "closed")
    && task.date < today
    && (!taskIds || taskIds.includes(task.id)));
  if (!overdueTasks.length) return;

  const list = document.querySelector("#carry-overdue-list");
  list.innerHTML = overdueTasks.map((task) => {
    const pool = state.pools.find((item) => item.id === task.poolId);
    const unit = pool?.unit || task.unit || "";
    const title = pool?.title || task.title || "タスク";
    const defaultAmount = 1;
    return `<div class="carry-overdue-row">
      <span><strong>${escapeHtml(title)}</strong><small>繰り越し量を設定</small></span>
      <span class="carry-overdue-amount">
        <input type="number" name="carry-${escapeHtml(task.id)}" data-carry-task="${escapeHtml(task.id)}" data-carry-closed="${includeClosed && task.status === "closed"}" min="1" step="1" value="${defaultAmount}" required />
        <span class="quick-amounts carry-overdue-quick">
          <button type="button" class="quick-minus" data-carry-add="-1">−1</button>
          <button type="button" data-carry-add="1">＋1</button>
          <button type="button" data-carry-add="5">＋5</button>
          <button type="button" data-carry-add="10">＋10</button>
        </span>
        <label class="carry-memo-field">メモ<textarea data-carry-memo="${escapeHtml(task.id)}" maxlength="2000">${escapeHtml(task.memo || "")}</textarea></label>
      </span>
    </div>`;
  }).join("");
  openDialog(elements.carryOverdueDialog);
}

function archiveTaskRecord(task) {
  task.studyLogs ||= [];
  const loggedAmount = task.studyLogs.reduce((total, log) => total + Number(log.amount || 0), 0);
  const legacyAmount = Math.max(0, Number(task.actual || 0) - loggedAmount);
  if ((task.studySeconds || 0) > 0 || legacyAmount > 0) {
    task.studyLogs.push({
      date: task.date,
      seconds: task.studySeconds || 0,
      amount: legacyAmount,
    });
  }
  task.studySeconds = 0;
}

function carryOverdueTasksToToday() {
  const form = document.querySelector("#carry-overdue-form");
  const inputs = [...form.querySelectorAll("[data-carry-task]")];
  if (!inputs.length) return;

  for (const input of inputs) {
    const carryAmount = Number(input.value);
    if (!Number.isSafeInteger(carryAmount) || carryAmount < 1) {
      showError(form, "繰り越し量を1以上の整数で入力してください。");
      return;
    }
  }

  inputs.forEach((input) => {
    const task = state.tasks.find((item) => item.id === input.dataset.carryTask);
    if (!task || task.completed || (task.status === "closed" && input.dataset.carryClosed !== "true") || task.date >= today) return;
    if (state.studyTimer?.taskId === task.id) {
      addRunningTimeToTask(state.studyTimer, Date.now());
      state.studyTimer = null;
    }
    archiveTaskRecord(task);
    const carryAmount = Number(input.value);
    const memo = form.querySelector(`[data-carry-memo="${CSS.escape(input.dataset.carryTask)}"]`)?.value.trim() || "";
    task.status = "closed";
    task.carriedToDate = today;
    const existingTodayTask = state.tasks.find((item) =>
      item.id !== task.id
      && item.date === today
      && !item.completed
      && item.status !== "closed"
      && (task.poolId ? item.poolId === task.poolId : task.quizId && item.quizId === task.quizId));

    if (existingTodayTask) {
      existingTodayTask.status = "active";
      existingTodayTask.memo = [existingTodayTask.memo, memo].filter((value, index, values) => value && values.indexOf(value) === index).join("\n");
      existingTodayTask.actual = (existingTodayTask.actual || 0) + carryAmount;
      return;
    }

    state.tasks.push({
      ...task,
      id: createId(),
      date: today,
      minimum: 0,
      actual: 0,
      studySeconds: 0,
      studyLogs: [],
      completed: false,
      status: "active",
      carriedToDate: "",
      memo,
    });
  });
  saveStateAndClose(elements.carryOverdueDialog, form);
}

document.querySelector("#carry-overdue-form").addEventListener("submit", (event) => {
  event.preventDefault();
  carryOverdueTasksToToday();
});

function carryPool(poolId) {
  const pool = state.pools.find((item) => item.id === poolId);
  if (!pool || pool.status !== "active") return;
  const remaining = Math.max(0, pool.target - pool.completed);
  if (!remaining) return;
  const form = elements.carryPoolDialog.querySelector("form");
  openDialog(elements.carryPoolDialog);
  form.elements.poolId.value = pool.id;
  form.elements.memo.value = pool.memo || "";
}

document.querySelector("#carry-pool-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const pool = state.pools.find((item) => item.id === form.elements.poolId.value);
  if (!pool || pool.status !== "active") {
    showError(form, "繰り越す週間プールが見つかりません。");
    return;
  }
  const remaining = Math.max(0, pool.target - pool.completed);
  if (!remaining) {
    showError(form, "繰り越せる残り量がありません。");
    return;
  }
  const nextStart = getWeekStart(today);
  getPoolTasks(pool).forEach((task) => {
    if (state.studyTimer?.taskId === task.id) {
      addRunningTimeToTask(state.studyTimer, Date.now());
      state.studyTimer = null;
    }
    archiveTaskRecord(task);
    task.status = "closed";
    task.carriedToDate = today;
  });
  pool.status = "closed";
  state.pools.push({
    ...pool,
    id: createId(),
    start: nextStart,
    end: shiftDate(nextStart, 6),
    target: remaining,
    completed: 0,
    status: "active",
    memo: form.elements.memo.value.trim(),
  });
  saveStateAndClose(elements.carryPoolDialog, form);
});

function formatDetailDate(value) {
  return value ? formatDate(value, { year: "numeric", month: "long", day: "numeric" }) : "";
}

function formatDetailDateRange(start, end) {
  const formattedStart = formatDetailDate(start);
  const formattedEnd = formatDetailDate(end);
  if (formattedStart && formattedEnd) return `${formattedStart} 〜 ${formattedEnd}`;
  return formattedStart || formattedEnd;
}

function formatDetailDuration(seconds) {
  return formatDuration(seconds);
}

function openTaskDetails(task) {
  const pool = state.pools.find((item) => item.id === task.poolId);
  const recorded = Number(task.actual || 0);
  const unit = pool?.unit || task.unit || "";
  const status = task.completed
    ? "完了"
    : task.carriedToDate
      ? "繰り越し済み"
      : task.status === "closed"
        ? "終了"
        : recorded > 0
            ? "記録あり"
            : "未着手";
  const studyLogs = (task.studyLogs || []).map((log) =>
    `${formatDetailDate(log.date)}：勉強 ${formatDetailDuration(log.seconds)}、実施量 ${log.amount} ${unit}`.trim());
  const details = [
    { label: "タスク名", value: pool?.title || task.title || "" },
    { label: "科目", value: pool?.subject || task.subject || "" },
    { label: "取り組む日", value: formatDetailDate(task.date) },
    { label: "状態", value: status },
    { label: "実績量", value: `${recorded} ${unit}`.trim() },
  ];
  const scope = task.scope || pool?.scope;
  const scopeUnit = task.scopeUnit || pool?.scopeUnit;
  if (scope) details.push({ label: "範囲", value: `${scope}${scopeUnit ? `（${scopeUnit}）` : ""}` });
  if (pool?.goalTitle) details.push({ label: "長期計画", value: pool.goalTitle });
  details.push(
    { label: "勉強時間", value: formatDetailDuration(getTaskStudySeconds(task)) },
  );
  if (studyLogs.length) details.push({ label: "勉強記録の内訳", value: studyLogs.join("\n") });
  openRecordDetails("タスクの詳細", details);
  const memoForm = document.querySelector("#task-details-memo-form");
  memoForm.hidden = false;
  memoForm.elements.taskId.value = task.id;
  memoForm.elements.memo.value = task.memo || "";
}

function openPoolDetails(pool) {
  const completed = Number(pool.completed || 0);
  const remaining = Math.max(0, Number(pool.target || 0) - completed);
  const hasTarget = pool.target !== undefined && pool.target !== null;
  const details = [
    { label: "タスク名", value: pool.title || "" },
    { label: "科目", value: pool.subject || "" },
    { label: "範囲", value: pool.scope || pool.goalTitle || "" },
    { label: "期間", value: formatDetailDateRange(pool.start, pool.end) },
    { label: "進捗", value: hasTarget ? `${completed} / ${pool.target} ${pool.unit || ""}`.trim() : "" },
    { label: "残り", value: hasTarget ? `${remaining} ${pool.unit || ""}`.trim() : "" },
    { label: "状態", value: pool.status ? (pool.status === "active" ? "進行中" : "終了") : "" },
  ];
  if (pool.deadline) details.push({ label: "提出日", value: formatDetailDate(pool.deadline) });
  details.push({ label: "メモ", value: pool.memo || "" });
  openRecordDetails("週間プールの詳細", details);
}

function openEventDetails(event) {
  const goals = state.goals.filter((goal) => goal.eventId === event.id);
  openRecordDetails("イベントの詳細", [
    { label: "イベント名", value: event.title || "" },
    { label: "種類", value: event.type ? getEventTypeLabel(event.type) : "" },
    { label: "期間", value: formatDetailDateRange(event.start, event.end) },
    { label: "長期計画", value: goals.map((goal) => goal.title).filter(Boolean).join("\n") },
    { label: "メモ", value: event.memo || "" },
  ]);
}

function openQuizDetails(quiz) {
  const event = state.events.find((item) => item.id === quiz.eventId);
  openRecordDetails("予定の詳細", [
    { label: "タイトル", value: quiz.title || "" },
    { label: "科目", value: quiz.subject || "" },
    { label: "種類", value: quiz.kind === "submission" ? "提出物" : "小テスト" },
    { label: "日付", value: formatDetailDate(quiz.date) },
    { label: "校時", value: quiz.period ? `${quiz.period}校時` : "" },
    { label: "範囲", value: quiz.scope || "" },
    { label: "単位", value: quiz.unit || "" },
    { label: "イベント", value: event?.title || "" },
  ]);
}

function openGoalDetails(goal) {
  const event = state.events.find((item) => item.id === goal.eventId);
  const completed = goalProgress(goal);
  const total = goal.total * goal.laps;
  const deadlineLabel = goal.deadline && goal.deadline === goal.submissionDate ? "提出期限" : "期限";
  const hasTotal = goal.total != null && goal.laps != null && Number.isFinite(total);
  const details = [
    { label: "計画名", value: goal.title || "" },
    { label: "イベント", value: event?.title || "" },
    { label: "科目", value: goal.subject || "" },
    { label: "範囲", value: goal.scope || "" },
    { label: "単位", value: goal.unit || "" },
    { label: "1周あたり", value: goal.total == null ? "" : `${goal.total} ${goal.unit || ""}`.trim() },
    { label: "目標周回数", value: goal.laps == null ? "" : `${goal.laps} 周` },
    { label: "全体の目標量", value: hasTotal ? `${total} ${goal.unit || ""}`.trim() : "" },
    { label: "進捗", value: hasTotal ? `${completed} / ${total} ${goal.unit || ""}`.trim() : "" },
    { label: deadlineLabel, value: formatDetailDate(goal.deadline) },
  ];
  if (goal.submissionDate && goal.submissionDate !== goal.deadline) {
    details.push({ label: "提出日", value: formatDetailDate(goal.submissionDate) });
  }
  details.push({ label: "メモ", value: goal.memo || "" });
  openRecordDetails("長期計画の詳細", details);
}

function openRecordDetails(title, details) {
  document.querySelector("#task-details-title").textContent = title;
  document.querySelector("#task-details-content").innerHTML = details
    .filter(({ value }) => value !== "" && value !== null && value !== undefined)
    .map(({ label, value }) => `<div class="record-detail-row"><dt>${escapeHtml(label)}</dt><dd><pre>${escapeHtml(value)}</pre></dd></div>`)
    .join("");
  document.querySelector("#task-details-memo-form").hidden = true;
  elements.taskDetailsDialog.showModal();
}

function returnTaskToPool(taskId) {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task || hasTaskProgress(task)) return;
  const pool = task.poolId ? state.pools.find((item) => item.id === task.poolId) : null;
  const schedule = !pool && (task.quizId || task.sourceGoalId)
    ? getScheduledQuizzes().find((item) => task.sourceGoalId
      ? item.sourceGoalId === task.sourceGoalId
      : item.id === task.quizId)
    : null;
  if (task.poolId) {
    if (!pool || pool.status !== "active") return;
  } else if (task.quizId || task.sourceGoalId) {
    if (!schedule) return;
    const schedulePool = findSchedulePool(schedule);
    if (schedulePool && schedulePool.status !== "active") return;
  } else {
    return;
  }
  const form = elements.returnTaskDialog.querySelector("form");
  openDialog(elements.returnTaskDialog);
  form.elements.taskId.value = task.id;
  form.elements.memo.value = task.memo || "";
  document.querySelector("#return-task-title").textContent = `「${task.title}」を週間プールへ戻します。ToDoは削除されます。`;
}

document.querySelector("#return-task-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const task = state.tasks.find((item) => item.id === form.elements.taskId.value);
  if (!task || hasTaskProgress(task)) {
    showError(form, "実績や勉強記録のあるタスクは週間プールへ戻せません。");
    return;
  }
  let pool = task.poolId ? state.pools.find((item) => item.id === task.poolId) : null;
  if (pool && pool.status !== "active") {
    showError(form, "戻し先の週間プールが見つかりません。");
    return;
  }
  if (!pool && (task.quizId || task.sourceGoalId)) {
    const schedule = getScheduledQuizzes().find((item) => task.sourceGoalId
      ? item.sourceGoalId === task.sourceGoalId
      : item.id === task.quizId);
    if (!schedule) {
      showError(form, "戻し先の予定が見つかりません。");
      return;
    }
    pool = findSchedulePool(schedule);
    if (pool && pool.status !== "active") {
      showError(form, "戻し先の週間プールが終了しています。");
      return;
    }
    if (!pool) {
      if (!createSchedulePool(schedule)) {
        showError(form, "週間プールを作成できませんでした。");
        return;
      }
      pool = findSchedulePool(schedule);
    }
  }
  if (!pool) {
    showError(form, "戻し先の週間プールが見つかりません。");
    return;
  }
  pool.memo = form.elements.memo.value.trim();
  if (state.studyTimer?.taskId === task.id) state.studyTimer = null;
  state.tasks = state.tasks.filter((item) => item.id !== task.id);
  saveStateAndClose(elements.returnTaskDialog, form);
});

function returnPoolToSource(poolId) {
  const pool = state.pools.find((item) => item.id === poolId);
  const returnDestination = pool && getPoolReturnDestination(pool);
  if (!pool || pool.status !== "active" || !returnDestination) return;
  const poolTasks = state.tasks.filter((task) => task.poolId === pool.id);
  if (Number(pool.completed || 0) > 0 || poolTasks.some(hasTaskProgress)) return;
  if (!window.confirm(`「${pool.title}」を週間プールから${returnDestination}へ戻します。関連する実績のないToDoも削除されます。よろしいですか？`)) return;
  if (poolTasks.some((task) => task.id === state.studyTimer?.taskId)) state.studyTimer = null;
  state.tasks = state.tasks.filter((task) => task.poolId !== pool.id);
  state.pools = state.pools.filter((item) => item.id !== pool.id);
  saveState();
}

document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
});

const bottomNavDesktop = window.matchMedia("(min-width: 701px)");
const bottomNavScrollPositions = new WeakMap();
let bottomNavShowTimer = null;
let bottomNavTouchStart = null;

function showBottomNav() {
  elements.bottomNav.classList.remove("is-hidden");
}

function hideBottomNav() {
  if (bottomNavDesktop.matches) {
    showBottomNav();
    return;
  }
  elements.bottomNav.classList.add("is-hidden");
}

function scheduleBottomNavShow() {
  window.clearTimeout(bottomNavShowTimer);
  if (bottomNavDesktop.matches) return;
  bottomNavShowTimer = window.setTimeout(showBottomNav, 500);
}

function handleBottomNavScroll(scrollTarget) {
  if (bottomNavDesktop.matches) {
    window.clearTimeout(bottomNavShowTimer);
    showBottomNav();
    return;
  }
  const currentY = scrollTarget === window ? window.scrollY : scrollTarget.scrollTop;
  const previousY = bottomNavScrollPositions.get(scrollTarget) ?? currentY;
  const delta = currentY - previousY;
  bottomNavScrollPositions.set(scrollTarget, currentY);
  if (currentY <= 0 || delta < 0) showBottomNav();
  else if (delta > 0) hideBottomNav();
  scheduleBottomNavShow();
}

window.addEventListener("scroll", () => handleBottomNavScroll(window), { passive: true });
elements.recordingView.addEventListener("scroll", () => handleBottomNavScroll(elements.recordingView), { passive: true });
document.addEventListener("touchstart", (event) => {
  if (bottomNavDesktop.matches || event.touches.length !== 1) {
    bottomNavTouchStart = null;
    return;
  }
  const touch = event.touches[0];
  bottomNavTouchStart = { x: touch.clientX, y: touch.clientY };
}, { passive: true });
document.addEventListener("touchmove", (event) => {
  if (!bottomNavTouchStart || event.touches.length !== 1) return;
  const touch = event.touches[0];
  const deltaX = touch.clientX - bottomNavTouchStart.x;
  const deltaY = touch.clientY - bottomNavTouchStart.y;
  if (Math.abs(deltaY) < 8 || Math.abs(deltaY) <= Math.abs(deltaX)) return;
  if (deltaY < 0) hideBottomNav();
  else showBottomNav();
}, { passive: true });
document.addEventListener("touchend", () => {
  bottomNavTouchStart = null;
  scheduleBottomNavShow();
}, { passive: true });
document.addEventListener("touchcancel", () => {
  bottomNavTouchStart = null;
  scheduleBottomNavShow();
}, { passive: true });
window.addEventListener("resize", () => {
  if (bottomNavDesktop.matches) {
    window.clearTimeout(bottomNavShowTimer);
    showBottomNav();
  }
}, { passive: true });

setAuthenticatedView(false);
initializeAuth();
scheduleEventRefresh();
window.setInterval(() => {
  if (!elements.recordingView.hidden) renderRecording();
  if (!elements.calendarView.hidden && state.studyTimer?.startedAt
    && calendarRenderedMinute !== Math.floor(Date.now() / 60000)) renderCalendar();
}, 1000);

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" })
      .then((registration) => {
        registration.update();
        document.addEventListener("visibilitychange", () => {
          if (!document.hidden) registration.update();
        });
      })
      .catch((error) => {
        console.error("オフライン機能を有効にできませんでした。", error);
      });

    let refreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!refreshing) {
        refreshing = true;
        window.location.reload();
      }
    });
  });
}

// ===== 学習分析 =====
function getTaskEventId(task) {
  const pool = state.pools.find((item) => item.id === task.poolId);
  const goalId = pool?.goalId || pool?.sourceGoalId || task.sourceGoalId;
  const goal = state.goals.find((item) => item.id === goalId);
  if (goal) return goal.eventId || "";
  const quizId = task.quizId || pool?.sourceQuizId;
  const quiz = state.quizzes.find((item) => item.id === quizId);
  if (quiz) return quiz.eventId || "";
  return pool?.eventId || "";
}

initializeAnalytics({
  getState: () => state,
  getToday: () => today,
  getAllSubjects,
  getTaskSubject,
  getTaskEventId,
  getTaskStudyRecordOnDate,
  getStudyTaskGroupKey,
  formatDate,
  formatDuration,
  formatCalendarDuration,
  getWeekStart,
  shiftDate,
  escapeHtml,
  calendarArchiveTotal: elements.calendarArchiveTotal,
});

// ===== 勉強記録の編集 =====
const recordEditDialog = document.createElement("dialog");
recordEditDialog.className = "modal";
recordEditDialog.innerHTML = `
  <form novalidate>
    <div class="modal-heading">
      <h2>勉強記録を編集</h2>
      <button class="icon-button" type="button" data-close-dialog aria-label="閉じる">×</button>
    </div>
    <p class="modal-description" data-record-edit-title></p>
    <div class="form-row">
      <label>勉強時間（時）<input name="hours" type="number" min="0" step="1" inputmode="numeric" required></label>
      <label>勉強時間（分）<input name="minutes" type="number" min="0" max="59" step="1" inputmode="numeric" required></label>
    </div>
    <div class="form-row">
      <label>秒<input name="seconds" type="number" min="0" max="59" step="1" inputmode="numeric" required></label>
      <label><span data-record-edit-unit>実施量</span><input name="amount" type="number" min="0" step="1" inputmode="numeric" required></label>
    </div>
    <p class="form-error" role="alert"></p>
    <div class="modal-actions">
      <button class="button button-quiet" type="button" data-close-dialog>キャンセル</button>
      <button class="button button-primary" type="submit">変更を保存</button>
    </div>
  </form>`;
document.body.append(recordEditDialog);
let editingRecord = null;

function getStudyRecordGroup(taskId, date) {
  const selected = state.tasks.find((task) => task.id === taskId);
  if (!selected) return [];
  const key = getStudyTaskGroupKey(selected);
  return state.tasks
    .filter((task) => getStudyTaskGroupKey(task) === key)
    .map((task) => ({ task, ...getTaskStudyRecordOnDate(task, date) }))
    .filter((item) => item.seconds > 0 || item.amount > 0);
}

// 増えた分は最初の記録に足し、減った分は順に差し引く
function distributeTotal(values, newTotal) {
  let difference = newTotal - values.reduce((total, value) => total + value, 0);
  return values.map((value, index) => {
    if (difference > 0 && index === 0) return value + difference;
    if (difference >= 0) return value;
    const reduction = Math.min(value, -difference);
    difference += reduction;
    return value - reduction;
  });
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-edit-study-record]");
  if (!button) return;
  const taskId = button.dataset.editStudyRecord;
  const date = selectedCalendarDate;
  const group = getStudyRecordGroup(taskId, date);
  if (!group.length) return;
  const seconds = group.reduce((total, item) => total + item.seconds, 0);
  const amount = group.reduce((total, item) => total + item.amount, 0);
  const task = group[0].task;
  const pool = state.pools.find((item) => item.id === task.poolId);
  const form = recordEditDialog.querySelector("form");
  editingRecord = { taskId, date };
  form.elements.hours.value = Math.floor(seconds / 3600);
  form.elements.minutes.value = Math.floor((seconds % 3600) / 60);
  form.elements.seconds.value = seconds % 60;
  form.elements.amount.value = amount;
  recordEditDialog.querySelector("[data-record-edit-title]").textContent =
    `${formatDate(date, { year: "numeric", month: "long", day: "numeric" })} ・ ${pool?.title || task.title}`;
  recordEditDialog.querySelector("[data-record-edit-unit]").textContent =
    `実施量（${pool?.unit || task.unit || "単位なし"}）`;
  showError(form, "");
  recordEditDialog.showModal();
});

recordEditDialog.querySelector("form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!editingRecord) return;
  const values = ["hours", "minutes", "seconds", "amount"].map((name) => (
    form.elements[name].value === "" ? NaN : Number(form.elements[name].value)
  ));
  const [hours, minutes, extraSeconds, newAmount] = values;
  const newSeconds = getDurationSeconds(hours, minutes, extraSeconds);
  if (!values.every((value) => Number.isSafeInteger(value) && value >= 0)
    || newSeconds === null) {
    showError(form, "時間と実施量は0以上の整数、分と秒は0〜59で入力してください。");
    return;
  }
  if (newSeconds === 0 && newAmount === 0) {
    showError(form, "記録を消す場合は、削除ボタンを使ってください。");
    return;
  }
  const { taskId, date } = editingRecord;
  const group = getStudyRecordGroup(taskId, date);
  if (!group.length) {
    showError(form, "編集する記録が見つかりません。");
    return;
  }
  if (group.some(({ task }) => task.date === date
    && state.studyTimer?.taskId === task.id && state.studyTimer.startedAt)) {
    showError(form, "計測中の記録は編集できません。");
    return;
  }
  const secondsList = distributeTotal(group.map((item) => item.seconds), newSeconds);
  const amountList = distributeTotal(group.map((item) => item.amount), newAmount);
  const affectedPoolIds = new Set();

  group.forEach((item, index) => {
    const { task } = item;
    const seconds = secondsList[index];
    const amount = amountList[index];
    if (seconds === item.seconds && amount === item.amount) return;
    task.studyLogs = (task.studyLogs || []).filter((log) => log.date !== date);
    if (seconds > 0 || amount > 0) task.studyLogs.push({ date, seconds, amount });
    if (task.date === date) task.studySeconds = 0;
    if (amount !== item.amount) {
      task.actual = Math.max(0, Number(task.actual || 0) - item.amount + amount);
      if (amount < item.amount) task.completed = false;
      const pool = getTaskPool(task);
      if (pool) affectedPoolIds.add(pool.id);
    }
    if (seconds !== item.seconds && task.date === date
      && state.studyTimer?.taskId === task.id) {
      state.studyTimer.elapsedSeconds = 0;
      state.studyTimer.hasStarted = false;
    }
  });

  affectedPoolIds.forEach(syncTaskProgress);
  if (!saveState()) {
    showError(form, "保存できませんでした。ログイン状態を確認してください。");
    return;
  }
  editingRecord = null;
  recordEditDialog.close();
});

// ===== 過去セクション =====
const openPastGroups = new Set();

// 単独のタスク一覧と見出しを画面から外す
let pastTaskHeading = elements.pastTasks.previousElementSibling;
while (pastTaskHeading && !pastTaskHeading.matches(".past-list-heading")) {
  pastTaskHeading = pastTaskHeading.previousElementSibling;
}
pastTaskHeading?.remove();
elements.pastTasks.remove();
elements.pastTasksEmpty.remove();

// 過去のイベント見出しと一覧を折りたたみ可能にする
let pastEventHeading = elements.pastEvents.previousElementSibling;
while (pastEventHeading && !pastEventHeading.matches(".past-list-heading")) {
  pastEventHeading = pastEventHeading.previousElementSibling;
}
const pastEventsContainer = document.createElement("details");
pastEventsContainer.className = "past-events-container";
pastEventsContainer.dataset.pastGroup = "past-events";
pastEventsContainer.open = openPastGroups.has("past-events");
const pastEventsSummary = document.createElement("summary");
pastEventsSummary.className = "past-schedule-summary";
const pastEventsTitle = document.createElement("h3");
pastEventsTitle.className = "past-list-heading";
pastEventsTitle.textContent = "イベント";
pastEventsSummary.append(pastEventsTitle);
const pastEventsBody = document.createElement("div");
pastEventsBody.className = "past-event-body";
pastEventsBody.append(elements.pastEvents, elements.pastEventsEmpty);
pastEventsContainer.append(pastEventsSummary, pastEventsBody);
pastEventHeading?.replaceWith(pastEventsContainer);

// 小テスト・提出物の欄は、イベント欄の後ろに置く
const pastScheduleContainer = document.createElement("div");
pastScheduleContainer.className = "past-schedules";
const pastDailyContainer = document.createElement("div");
pastDailyContainer.className = "past-daily-todos";
pastEventsContainer.after(pastDailyContainer, pastScheduleContainer);

function isScheduleTask(task) {
  const pool = state.pools.find((item) => item.id === task.poolId);
  return Boolean(task.quizId || task.sourceGoalId || pool?.sourceQuizId || pool?.sourceGoalId);
}

function renderPastGroup(key, title, subtitle, content) {
  return `<details class="past-group" data-past-group="${escapeHtml(key)}"${openPastGroups.has(key) ? " open" : ""}>
    <summary><strong>${escapeHtml(title)}</strong><span>${escapeHtml(subtitle)}</span></summary>
    <div class="past-group-body">${content}</div>
  </details>`;
}

function renderPastSection() {
  const pastTasks = state.tasks
    .filter((task) => shouldShowTaskInPast(task, state, today))
    .filter((task) => matchesSubjectFilter("past", getTaskSubject(task)))
    .sort(compareTasksByDeadlineAndSubject);
  const dailyTasks = pastTasks.filter((task) => task.dailyTodo);
  const scheduleTasks = pastTasks.filter((task) => !task.dailyTodo && isScheduleTask(task));
  const eventTasks = pastTasks.filter((task) => !task.dailyTodo && !isScheduleTask(task));
  const filtering = subjectFilters.get("past").size > 0;

  const groups = state.events
    .map((event) => ({
      event,
      tasks: eventTasks.filter((task) => getTaskEventId(task) === event.id),
      ended: Boolean(event.end && event.end < today),
    }))
    .filter(({ event, tasks, ended }) => tasks.length > 0 || (ended
      && (!filtering || [...getEventSubjects(event)]
        .some((subject) => matchesSubjectFilter("past", subject)))))
    .sort((a, b) => (b.event.end || "").localeCompare(a.event.end || ""));

  elements.pastEventsEmpty.hidden = groups.length > 0;
  elements.pastEvents.innerHTML = groups.map(({ event, tasks }) => {
    const dates = event.start && event.end
      ? `${formatDate(event.start)} — ${formatDate(event.end)}`
      : "日程未設定";
    return renderPastGroup(
      `event:${event.id}`,
      event.title,
      `${dates} ・ タスク${tasks.length}件`,
      `${renderEventCard(event, false, "past")}${tasks.map(renderTaskCard).join("")}`,
    );
  }).join("");

    pastDailyContainer.innerHTML = `<details data-past-group="daily-todos"${openPastGroups.has("daily-todos") ? " open" : ""}>
    <summary class="past-schedule-summary">
      <h3 class="past-list-heading">日々のToDo</h3>
    </summary>
    <div class="past-schedule-body">${dailyTasks.length
      ? dailyTasks.map(renderTaskCard).join("")
      : '<p class="muted-empty">過去の日々のToDoはありません。</p>'}</div>
  </details>`;

    pastScheduleContainer.innerHTML = `<details data-past-group="schedules"${openPastGroups.has("schedules") ? " open" : ""}>
    <summary class="past-schedule-summary">
      <h3 class="past-list-heading">小テスト・提出物</h3>
    </summary>
    <div class="past-schedule-body">${scheduleTasks.length
      ? scheduleTasks.map(renderTaskCard).join("")
      : '<p class="muted-empty">過去の小テスト・提出物のタスクはありません。</p>'}</div>
  </details>`;
}

// toggleは親に伝わらないため、captureで受け取る
document.addEventListener("toggle", (event) => {
  const group = event.target;
  if (!group.matches?.("[data-past-group]")) return;
  if (group.open) openPastGroups.add(group.dataset.pastGroup);
  else openPastGroups.delete(group.dataset.pastGroup);
}, true);

// メニューの矢印をアイコンにする
elements.menuDialog.querySelectorAll(".menu-item").forEach((item) => {
  item.innerHTML = item.innerHTML.replace("→", ICONS.arrowRight);
});

// ===== 科目の編集モード =====
const subjectEditButton = document.createElement("button");
subjectEditButton.type = "button";
subjectEditButton.className = "text-button subject-edit-toggle";
elements.settingsSubjects.before(subjectEditButton);

function setSubjectEditMode(editing) {
  elements.settingsSubjects.classList.toggle("is-editing", editing);
  elements.settingsSubjects.querySelectorAll('input[name="subject"]')
    .forEach((input) => { input.readOnly = editing; });
  subjectEditButton.textContent = editing ? "完了" : "編集";
  subjectEditButton.setAttribute("aria-pressed", String(editing));
}
setSubjectEditMode(false);

subjectEditButton.addEventListener("click", () => {
  setSubjectEditMode(!elements.settingsSubjects.classList.contains("is-editing"));
});

// 科目を追加するときは、名前を入力できる通常表示に戻す
elements.settingsDialog.querySelector("[data-add-setting-subject]")
  .addEventListener("click", () => setSubjectEditMode(false));

let subjectDrag = null;

elements.settingsSubjects.addEventListener("pointerdown", (event) => {
  const handle = event.target.closest("[data-drag-subject]");
  if (!handle || subjectDrag || event.button !== 0) return;
  event.preventDefault();
  const row = handle.closest(".settings-subject-row");
  subjectDrag = { row, pointerId: event.pointerId, startY: event.clientY };
  handle.setPointerCapture(event.pointerId);
  row.classList.add("is-dragging");
});

document.addEventListener("pointermove", (event) => {
  if (!subjectDrag || event.pointerId !== subjectDrag.pointerId) return;
  const { row } = subjectDrag;
  // 画面の端では自動でスクロールする（指を動かしている間）
  const direction = event.clientY < 100 ? -1 : event.clientY > window.innerHeight - 100 ? 1 : 0;
  if (direction) {
    const before = window.scrollY;
    window.scrollBy({ top: direction * 8, behavior: "instant" });
    subjectDrag.startY -= window.scrollY - before;
  }
  // 掴んでいる行は残し、隣の行を入れ替える
  let next = row.nextElementSibling;
  while (next && event.clientY - subjectDrag.startY > next.offsetHeight / 2) {
    subjectDrag.startY += next.offsetHeight;
    row.before(next);
    next = row.nextElementSibling;
  }
  let previous = row.previousElementSibling;
  while (previous && event.clientY - subjectDrag.startY < -previous.offsetHeight / 2) {
    subjectDrag.startY -= previous.offsetHeight;
    row.after(previous);
    previous = row.previousElementSibling;
  }
  row.style.transform = `translateY(${event.clientY - subjectDrag.startY}px)`;
});

function endSubjectDrag(event) {
  if (!subjectDrag || event.pointerId !== subjectDrag.pointerId) return;
  subjectDrag.row.style.transform = "";
  subjectDrag.row.classList.remove("is-dragging");
  subjectDrag = null;
}
document.addEventListener("pointerup", endSubjectDrag);
document.addEventListener("pointercancel", endSubjectDrag);

elements.settingsSubjects.addEventListener("keydown", (event) => {
  const handle = event.target.closest("[data-drag-subject]");
  if (!handle || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
  event.preventDefault();
  const row = handle.closest(".settings-subject-row");
  if (event.key === "ArrowUp" && row.previousElementSibling) row.after(row.previousElementSibling);
  if (event.key === "ArrowDown" && row.nextElementSibling) row.before(row.nextElementSibling);
});

// ===== 設定の未保存確認 =====
let settingsSnapshot = "";
let settingsDestination = null;

function getSettingsSnapshot() {
  const form = elements.settingsDialog.querySelector("form");
  return JSON.stringify({
    periodCount: form.elements.periodCount.value,
    subjects: [...elements.settingsSubjects.querySelectorAll(".settings-subject-row")]
      .map((row) => [row.dataset.originalSubject, row.querySelector('[name="subject"]').value]),
  });
}

const unsavedDialog = document.createElement("dialog");
unsavedDialog.className = "modal";
unsavedDialog.innerHTML = `
  <div class="modal-heading"><h2>変更が保存されていません</h2></div>
  <p>設定の変更を保存しますか？</p>
  <div class="modal-actions unsaved-actions">
    <button class="button button-quiet" type="button" data-unsaved="cancel">キャンセル</button>
    <button class="button button-quiet" type="button" data-unsaved="discard">保存しない</button>
    <button class="button button-primary" type="button" data-unsaved="save">保存する</button>
  </div>`;
document.body.append(unsavedDialog);

// 画面が切り替わる前に確認するため、captureで受け取る
document.addEventListener("click", (event) => {
  const destination = event.target.closest(
    "[data-settings-home], [data-menu-home], [data-menu-calendar], [data-menu-record], [data-menu-settings], [data-calendar-home], .brand",
  );
  if (!destination || elements.settingsView.hidden
    || getSettingsSnapshot() === settingsSnapshot) return;
  event.preventDefault();
  event.stopPropagation();
  closeMenuDialog();
  settingsDestination = destination;
  unsavedDialog.showModal();
}, true);

unsavedDialog.addEventListener("click", (event) => {
  const button = event.target.closest("[data-unsaved]");
  if (!button) return;
  const choice = button.dataset.unsaved;
  const destination = settingsDestination;
  settingsDestination = null;
  unsavedDialog.close();
  if (choice === "cancel" || !destination) return;
  if (choice === "save") {
    elements.settingsDialog.querySelector("form").requestSubmit();
    // 保存に成功すると設定画面が閉じる
    if (!elements.settingsView.hidden) return;
  } else {
    settingsSnapshot = getSettingsSnapshot();
  }
  destination.click(); // 選んでいた画面へ移動
});

// ===== ポップアップ中の背景スクロールを防ぐ =====
let lockTouchX = 0;
let lockTouchY = 0;

document.addEventListener("touchstart", (event) => {
  lockTouchX = event.touches[0].clientX;
  lockTouchY = event.touches[0].clientY;
}, { passive: true });

document.addEventListener("touchmove", (event) => {
  if (!document.querySelector("dialog[open]") || event.touches.length > 1) return;

  const touch = event.touches[0];
  const moveX = touch.clientX - lockTouchX;
  const moveY = touch.clientY - lockTouchY;
  lockTouchX = touch.clientX;
  lockTouchY = touch.clientY;

  const target = event.target instanceof Element ? event.target : event.target.parentElement;
  const dialog = target?.closest("dialog[open]");
  if (dialog) {
    // 暗い背景を触った場合は、dialogの外側かどうかで判定する
    const rect = dialog.getBoundingClientRect();
    const inside = touch.clientX >= rect.left && touch.clientX <= rect.right
      && touch.clientY >= rect.top && touch.clientY <= rect.bottom;
    const horizontal = Math.abs(moveX) > Math.abs(moveY);
    const move = horizontal ? moveX : moveY;

    // 触った場所からdialogまで、スクロールできる要素を探す
    for (let element = target; inside && element; element = element.parentElement) {
      const style = getComputedStyle(element);
      const overflow = horizontal ? style.overflowX : style.overflowY;
      const position = horizontal ? element.scrollLeft : element.scrollTop;
      const max = horizontal
        ? element.scrollWidth - element.clientWidth
        : element.scrollHeight - element.clientHeight;
      const scrollable = (overflow === "auto" || overflow === "scroll"
        || element.tagName === "TEXTAREA") && max > 1;
      if (scrollable && ((move > 0 && position > 0) || (move < 0 && position < max - 1))) return;
      if (element === dialog) break;
    }
  }
  if (event.cancelable) event.preventDefault();
}, { passive: false });
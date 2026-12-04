import { firebaseConfig } from "./firebase-config.js";

const FIREBASE_VERSION = "11.10.0";
const status = document.querySelector("#admin-status");
const content = document.querySelector("#admin-content");
const userLabel = document.querySelector("#admin-user");
const signOutButton = document.querySelector("#admin-sign-out");
const announcementForm = document.querySelector("#announcement-form");
const templateForm = document.querySelector("#template-form");
const systemForm = document.querySelector("#system-form");
const announcementList = document.querySelector("#announcement-list");
const templateList = document.querySelector("#template-list");

let authApi;
let firestoreApi;
let firebaseAuth;
let db;
let currentUser = null;
let loadGeneration = 0;
const allowedCategories = new Set(["info", "update", "maintenance"]);

function navigateToApp() {
  window.location.replace(new URL("./", window.location.href));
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

function renderDocuments(container, documents, type) {
  if (documents.length === 0) {
    container.innerHTML = '<p class="muted-empty">登録された項目はありません。</p>';
    return;
  }
  container.innerHTML = documents.map(({ id, data }) => {
    const title = escapeHtml(data.title || "（タイトルなし）");
    const details = type === "announcement"
      ? `${escapeHtml(data.category || "info")} ・ ${data.isPublished ? "公開中" : "下書き"}`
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

async function loadAdminData() {
  const generation = ++loadGeneration;
  showStatus("管理データを読み込んでいます。");
  const [announcementSnapshot, templateSnapshot, configSnapshot] = await Promise.all([
    firestoreApi.getDocs(firestoreApi.collection(db, "announcements")),
    firestoreApi.getDocs(firestoreApi.collection(db, "planTemplates")),
    firestoreApi.getDoc(firestoreApi.doc(db, "system", "config")),
  ]);
  if (generation !== loadGeneration || !currentUser) return;

  const announcements = announcementSnapshot.docs
    .map((snapshot) => ({ id: snapshot.id, data: snapshot.data() }))
    .sort((a, b) => String(a.data.title || "").localeCompare(String(b.data.title || ""), "ja"));
  const templates = templateSnapshot.docs
    .map((snapshot) => ({ id: snapshot.id, data: snapshot.data() }))
    .sort((a, b) => String(a.data.title || "").localeCompare(String(b.data.title || ""), "ja"));

  renderDocuments(announcementList, announcements, "announcement");
  renderDocuments(templateList, templates, "template");

  const config = configSnapshot.exists() ? configSnapshot.data() : {};
  systemForm.elements.maintenanceMode.checked = config.maintenanceMode === true;
  systemForm.elements.maintenanceMessage.value = typeof config.maintenanceMessage === "string"
    ? config.maintenanceMessage
    : "";
  systemForm.querySelector("[data-system-updated]").textContent = config.updatedAt?.toDate
    ? `最終更新: ${config.updatedAt.toDate().toLocaleString("ja-JP")}`
    : "未設定";
  showStatus("管理画面を読み込みました。");
}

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
        content.hidden = false;
        await loadAdminData();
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
    await loadAdminData();
  } catch (error) {
    showStatus(getErrorMessage(error), true);
  } finally {
    submitButton.disabled = false;
  }
});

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
    await loadAdminData();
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
    await loadAdminData();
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
      await loadAdminData();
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

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  collectionGroup,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
} from "firebase/firestore";

let testEnvironment;

before(async () => {
  testEnvironment = await initializeTestEnvironment({
    projectId: "study-planner-rules-test",
    firestore: {
      rules: await readFile(new URL("../firestore.rules", import.meta.url), "utf8"),
    },
  });
});

after(async () => {
  await testEnvironment?.cleanup();
});

test("authenticated users can access their planner state and study records", async () => {
  const firestore = testEnvironment.authenticatedContext("user-1").firestore();
  const stateRef = doc(firestore, "users/user-1/planner/state");
  const recordRef = doc(firestore, "users/user-1/planner/state/studyLogs/task-1_2026-12-01");

  await assertSucceeds(setDoc(stateRef, { state: { tasks: [] } }));
  await assertSucceeds(getDoc(stateRef));
  await assertSucceeds(setDoc(recordRef, {
    taskId: "task-1",
    date: "2026-12-01",
    seconds: 60,
    amount: 1,
  }));
  await assertSucceeds(getDoc(recordRef));
});

test("admins can read all users' planner usage data", async () => {
  await testEnvironment.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await setDoc(doc(firestore, "users/usage-user/planner/state"), {
      state: { tasks: [{ id: "task-1", completed: true }] },
      clientUpdatedAt: Date.now(),
    });
    await setDoc(doc(firestore, "users/usage-user/planner/state/studyLogs/task-1_2026-12-01"), {
      taskId: "task-1",
      date: "2026-12-01",
      seconds: 60,
      amount: 1,
    });
  });

  const adminFirestore = testEnvironment.authenticatedContext("usage-admin", { role: "admin" }).firestore();
  await assertSucceeds(getDoc(doc(adminFirestore, "users/usage-user/planner/state")));
  await assertSucceeds(getDoc(doc(
    adminFirestore,
    "users/usage-user/planner/state/studyLogs/task-1_2026-12-01",
  )));
  assert.equal((await assertSucceeds(getDocs(collectionGroup(adminFirestore, "planner")))).size, 2);
  assert.equal((await assertSucceeds(getDocs(collectionGroup(adminFirestore, "studyLogs")))).size, 2);

  const regularFirestore = testEnvironment.authenticatedContext("usage-reader").firestore();
  await assertFails(getDoc(doc(regularFirestore, "users/usage-user/planner/state")));
  await assertFails(getDoc(doc(
    regularFirestore,
    "users/usage-user/planner/state/studyLogs/task-1_2026-12-01",
  )));
  await assertFails(getDocs(collectionGroup(regularFirestore, "planner")));
  await assertFails(getDocs(collectionGroup(regularFirestore, "studyLogs")));
});

test("authenticated users cannot access another user's planner data", async () => {
  const firestore = testEnvironment.authenticatedContext("user-1").firestore();
  const otherStateRef = doc(firestore, "users/user-2/planner/state");
  const otherRecordRef = doc(firestore, "users/user-2/planner/state/studyLogs/task-1_2026-12-01");

  await assertFails(getDoc(otherStateRef));
  await assertFails(setDoc(otherStateRef, { state: { tasks: [] } }));
  await assertFails(getDoc(otherRecordRef));
  await assertFails(setDoc(otherRecordRef, { taskId: "task-1" }));
});

test("unauthenticated users cannot access planner data", async () => {
  const firestore = testEnvironment.unauthenticatedContext().firestore();
  const stateRef = doc(firestore, "users/user-1/planner/state");
  const recordRef = doc(firestore, "users/user-1/planner/state/studyLogs/task-1_2026-12-01");

  await assertFails(getDoc(stateRef));
  await assertFails(setDoc(stateRef, { state: { tasks: [] } }));
  await assertFails(getDoc(recordRef));
  await assertFails(setDoc(recordRef, { taskId: "task-1" }));
});

test("admin users can manage admin collections and system config", async () => {
  const firestore = testEnvironment.authenticatedContext("admin-1", { role: "admin" }).firestore();
  const announcementRef = doc(firestore, "announcements", "notice-1");
  const templateRef = doc(firestore, "planTemplates", "template-1");
  const configRef = doc(firestore, "system", "config");

  await assertSucceeds(setDoc(announcementRef, { title: "お知らせ", isPublished: false }));
  await assertSucceeds(setDoc(templateRef, { title: "テンプレート", isPublished: false }));
  await assertSucceeds(setDoc(configRef, { maintenanceMode: true }));
  await assertSucceeds(getDocs(collection(firestore, "announcements")));
  await assertSucceeds(getDoc(templateRef));
  await assertSucceeds(getDoc(configRef));
});

test("regular users can read only published admin content and cannot change it", async () => {
  const adminFirestore = testEnvironment.authenticatedContext("admin-2", { role: "admin" }).firestore();
  await setDoc(doc(adminFirestore, "announcements", "published"), { isPublished: true });
  await setDoc(doc(adminFirestore, "announcements", "draft"), { isPublished: false });
  await setDoc(doc(adminFirestore, "planTemplates", "published"), { isPublished: true });
  await setDoc(doc(adminFirestore, "planTemplates", "draft"), { isPublished: false });

  const firestore = testEnvironment.authenticatedContext("user-3").firestore();
  await assertSucceeds(getDoc(doc(firestore, "announcements", "published")));
  await assertFails(getDoc(doc(firestore, "announcements", "draft")));
  await assertSucceeds(getDoc(doc(firestore, "planTemplates", "published")));
  await assertFails(getDoc(doc(firestore, "planTemplates", "draft")));
  await assertSucceeds(getDocs(query(
    collection(firestore, "announcements"),
    where("isPublished", "==", true),
  )));
  await assertFails(getDocs(collection(firestore, "announcements")));
  await assertSucceeds(getDoc(doc(firestore, "system", "config")));
  await assertFails(setDoc(doc(firestore, "system", "config"), { maintenanceMode: true }));
  await assertFails(setDoc(doc(firestore, "announcements", "injected"), { isPublished: true }));
});

test("unauthenticated users cannot access admin collections or system config", async () => {
  const firestore = testEnvironment.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(firestore, "announcements", "published")));
  await assertFails(setDoc(doc(firestore, "planTemplates", "injected"), { isPublished: true }));
  await assertFails(setDoc(doc(firestore, "inquiries", "unauthenticated"), {
    category: "other",
    message: "送信できません。",
    createdAt: new Date(),
  }));
  await assertFails(getDoc(doc(firestore, "system", "config")));
});

test("users can manage their own announcement read markers only", async () => {
  const ownerFirestore = testEnvironment.authenticatedContext("reader-1").firestore();
  const ownReadRef = doc(ownerFirestore, "users/reader-1/planner/state/announcementReads/notice-1");

  await assertSucceeds(setDoc(ownReadRef, { readAt: new Date() }));
  await assertSucceeds(getDoc(ownReadRef));
  await assertSucceeds(deleteDoc(ownReadRef));

  const otherUserReadRef = doc(ownerFirestore, "users/reader-2/planner/state/announcementReads/notice-1");
  await assertFails(getDoc(otherUserReadRef));
  await assertFails(setDoc(otherUserReadRef, { readAt: new Date() }));
});

test("admins can read announcement markers across users but cannot write them", async () => {
  await testEnvironment.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await setDoc(doc(firestore, "users/reader-1/planner/state/announcementReads/notice-1"), { readAt: new Date() });
    await setDoc(doc(firestore, "users/reader-2/planner/state/announcementReads/notice-1"), { readAt: new Date() });
  });

  const adminFirestore = testEnvironment.authenticatedContext("admin-3", { role: "admin" }).firestore();
  const readSnapshot = await assertSucceeds(getDocs(collectionGroup(adminFirestore, "announcementReads")));
  assert.equal(readSnapshot.size, 2);
  await assertFails(setDoc(
    doc(adminFirestore, "users/reader-1/planner/state/announcementReads/notice-1"),
    { readAt: new Date() },
  ));

  const regularFirestore = testEnvironment.authenticatedContext("reader-3").firestore();
  await assertFails(getDocs(collectionGroup(regularFirestore, "announcementReads")));
});

test("users can register their own directory entry and admins can count entries", async () => {
  const userFirestore = testEnvironment.authenticatedContext("directory-user-1").firestore();
  await assertSucceeds(setDoc(doc(userFirestore, "userDirectory/directory-user-1"), { registered: true }));
  await assertSucceeds(setDoc(doc(userFirestore, "userDirectory/directory-user-1"), {
    registered: true,
    email: "student@example.com",
    displayName: "学習者",
    lastSeenAt: new Date(),
    lastActivityAt: new Date(),
    taskCount: 12,
    completedTaskCount: 8,
    studySeconds: 3600,
  }, { merge: true }));
  await assertFails(setDoc(doc(userFirestore, "userDirectory/another-user"), { registered: true }));
  await assertFails(getDocs(collection(userFirestore, "userDirectory")));

  const adminFirestore = testEnvironment.authenticatedContext("admin-4", { role: "admin" }).firestore();
  const directorySnapshot = await assertSucceeds(getDocs(collection(adminFirestore, "userDirectory")));
  assert.equal(directorySnapshot.size, 1);

  await assertSucceeds(deleteDoc(doc(userFirestore, "userDirectory/directory-user-1")));
});

test("authenticated users can submit inquiries and only admins can read them", async () => {
  const userFirestore = testEnvironment.authenticatedContext("inquiry-user-1").firestore();
  const inquiryRef = doc(userFirestore, "inquiries", "inquiry-1");
  const inquiry = {
    category: "bug",
    message: "画面が表示されません。",
    createdAt: new Date(),
  };
  await assertSucceeds(setDoc(inquiryRef, inquiry));
  await assertFails(getDoc(inquiryRef));
  await assertFails(setDoc(doc(userFirestore, "inquiries", "invalid-category"), {
    ...inquiry,
    category: "support",
  }));
  await assertFails(setDoc(doc(userFirestore, "inquiries", "extra-field"), {
    ...inquiry,
    isAdmin: true,
  }));
  await assertFails(setDoc(doc(userFirestore, "inquiries", "too-long"), {
    ...inquiry,
    message: "あ".repeat(5001),
  }));

  const adminFirestore = testEnvironment.authenticatedContext("inquiry-admin", { role: "admin" }).firestore();
  const snapshot = await assertSucceeds(getDocs(collection(adminFirestore, "inquiries")));
  assert.equal(snapshot.size, 1);
});

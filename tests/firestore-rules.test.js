import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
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

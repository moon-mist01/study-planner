import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc } from "firebase/firestore";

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

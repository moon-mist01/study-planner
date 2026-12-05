import assert from "node:assert/strict";
import test from "node:test";
import {
  ACCOUNT_DELETE_BATCH_SIZE,
  deleteFirestoreAccountData,
} from "../modules/account-data.js";

test("deletes study records and announcement read markers before the state document", async () => {
  const operations = [];
  const recordDocs = Array.from({ length: 449 }, (_, index) => ({
    ref: `record-${index}`,
  }));
  const readDocs = Array.from({ length: 2 }, (_, index) => ({
    ref: `announcement-read-${index}`,
  }));
  const firestoreApi = {
    doc: (_db, ...path) => path.join("/"),
    collection: (stateRef, name) => `${stateRef}/${name}`,
    getDocs: async (collectionRef) => {
      if (collectionRef.endsWith("/studyLogs")) return { docs: recordDocs };
      assert.equal(collectionRef, "users/user-1/planner/state/announcementReads");
      return { docs: readDocs };
    },
    writeBatch: () => {
      const batchOperations = [];
      return {
        delete(ref) {
          batchOperations.push(ref);
        },
        async commit() {
          operations.push({ type: "batch", refs: batchOperations });
        },
      };
    },
    deleteDoc: async (ref) => operations.push({
      type: ref === "userDirectory/user-1" ? "directory" : "state",
      ref,
    }),
  };

  await deleteFirestoreAccountData(firestoreApi, {}, "user-1");

  assert.deepEqual(operations.map((operation) => operation.refs?.length || 0), [
    ACCOUNT_DELETE_BATCH_SIZE,
    1,
    0,
    0,
  ]);
  assert.deepEqual(operations.slice(-2), [
    { type: "state", ref: "users/user-1/planner/state" },
    { type: "directory", ref: "userDirectory/user-1" },
  ]);
});

test("does not delete the state document when deleting study record batches fails", async () => {
  let stateDeleted = false;
  const firestoreApi = {
    doc: (_db, ...path) => path.join("/"),
    collection: (stateRef, name) => `${stateRef}/${name}`,
    getDocs: async (collectionRef) => ({
      docs: collectionRef.endsWith("/studyLogs") ? [{ ref: "record-1" }] : [],
    }),
    writeBatch: () => ({
      delete() {},
      async commit() {
        throw new Error("Firestore write failed");
      },
    }),
    deleteDoc: async () => {
      stateDeleted = true;
    },
  };

  await assert.rejects(
    deleteFirestoreAccountData(firestoreApi, {}, "user-1"),
    /Firestore write failed/,
  );
  assert.equal(stateDeleted, false);
});

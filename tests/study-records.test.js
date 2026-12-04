import assert from "node:assert/strict";
import test from "node:test";
import {
  commitStudyRecordChanges,
  getStudyRecordChanges,
  getStudyRecordDocumentId,
  getStudyRecordDocuments,
  hydrateStudyRecords,
  syncStudyRecordDocuments,
  stripStudyRecords,
} from "../modules/study-records.js";

test("groups timer and log data into one record per task and date", () => {
  const state = {
    tasks: [{
      id: "task-1",
      date: "2026-12-01",
      studySeconds: 120,
      studyLogs: [
        { date: "2026-12-01", seconds: 60, amount: 3 },
        { date: "2026-11-30", seconds: 30, amount: 2 },
      ],
    }],
  };

  assert.deepEqual([...getStudyRecordDocuments(state)], [
    ["task-1_2026-12-01", { taskId: "task-1", date: "2026-12-01", seconds: 180, amount: 3 }],
    ["task-1_2026-11-30", { taskId: "task-1", date: "2026-11-30", seconds: 30, amount: 2 }],
  ]);
});

test("adds multiple logs for the same task and date", () => {
  const records = getStudyRecordDocuments({
    tasks: [{
      id: "task-1",
      studyLogs: [
        { date: "2026-12-01", seconds: 30, amount: 2 },
        { date: "2026-12-01", seconds: 45, amount: 3 },
      ],
    }],
  });

  assert.deepEqual([...records], [
    ["task-1_2026-12-01", { taskId: "task-1", date: "2026-12-01", seconds: 75, amount: 5 }],
  ]);
});

test("uses a Firestore-safe document ID for task IDs containing slashes", () => {
  const taskId = "course/lesson";
  const records = getStudyRecordDocuments({
    tasks: [{
      id: taskId,
      studyLogs: [{ date: "2026-12-01", seconds: 60, amount: 1 }],
    }],
  });

  assert.equal(getStudyRecordDocumentId(taskId, "2026-12-01"), "course%2Flesson_2026-12-01");
  assert.equal([...records.keys()][0].includes("/"), false);
  assert.notEqual(
    getStudyRecordDocumentId("a/b", "2026-12-01"),
    getStudyRecordDocumentId("a_b", "2026-12-01"),
  );
  assert.equal([...records.values()][0].taskId, taskId);
});

test("keeps Firestore document IDs within the 1,500-byte limit", () => {
  const maxTaskId = "a".repeat(1_500 - "_2026-12-01".length);
  const tooLongTaskId = `${maxTaskId}a`;

  assert.equal(getStudyRecordDocumentId(maxTaskId, "2026-12-01").length, 1_500);
  assert.throws(
    () => getStudyRecordDocumentId(tooLongTaskId, "2026-12-01"),
    RangeError,
  );
  assert.throws(
    () => getStudyRecordDocuments({
      tasks: [{
        id: tooLongTaskId,
        studyLogs: [{ date: "2026-12-01", seconds: 60, amount: 1 }],
      }],
    }),
    RangeError,
  );
});

test("ignores invalid and empty values when creating study record documents", () => {
  const invalidLogs = [
    { date: "2026-12-01", seconds: NaN, amount: 1 },
    { date: "2026-12-01", seconds: -1, amount: 1 },
    { date: "2026-12-01", seconds: "60", amount: 1 },
    { date: "2026-12-01", seconds: 1, amount: NaN },
    { date: "2026-12-01", seconds: 1, amount: -1 },
    { date: "2026-12-01", seconds: 1, amount: 1.5 },
    { date: "2026-12-01", seconds: 1, amount: "2" },
    { date: "2026-12-01", seconds: 0, amount: 0 },
  ];
  const validLog = { date: "2026-12-01", seconds: 0, amount: 2 };

  assert.deepEqual([...getStudyRecordDocuments({
    tasks: [{ id: "task-1", studyLogs: [
      ...invalidLogs,
      validLog,
    ] }],
  })], [
    ["task-1_2026-12-01", { taskId: "task-1", date: "2026-12-01", seconds: 0, amount: 2 }],
  ]);

  const state = { tasks: [{ id: "task-1" }] };
  hydrateStudyRecords(state, [
    ...invalidLogs.map((log) => ({ taskId: "task-1", ...log })),
    { taskId: "task-1", ...validLog },
  ]);
  assert.deepEqual(state.tasks[0].studyLogs, [validLog]);
});

test("floors fractional timer seconds after aggregating logs and rejects fractional study amounts", () => {
  const records = getStudyRecordDocuments({
    tasks: [{
      id: "task-1",
      studyLogs: [
        { date: "2026-12-01", seconds: 0.6, amount: 1 },
        { date: "2026-12-01", seconds: 0.6, amount: 1 },
        { date: "2026-12-02", seconds: 12, amount: 1.5 },
      ],
    }],
  });

  assert.deepEqual([...records], [
    ["task-1_2026-12-01", { taskId: "task-1", date: "2026-12-01", seconds: 1, amount: 2 }],
  ]);
});

test("hydrates only valid records for tasks present in the state", () => {
  const state = { tasks: [{ id: "task-1" }] };
  hydrateStudyRecords(state, [
    { taskId: "task-1", date: "2026-12-01", seconds: 60, amount: 4 },
    { taskId: "deleted-task", date: "2026-12-01", seconds: 30, amount: 2 },
    { taskId: "task-1", date: "invalid", seconds: 30, amount: 2 },
  ]);

  assert.deepEqual(state.tasks[0].studyLogs, [
    { date: "2026-12-01", seconds: 60, amount: 4 },
  ]);
  assert.equal(state.tasks[0].studySeconds, 0);
});

test("hydrating records repeatedly replaces old logs rather than duplicating them", () => {
  const state = {
    tasks: [{
      id: "task-1",
      studyLogs: [{ date: "2026-12-01", seconds: 10, amount: 1 }],
    }],
  };
  const records = [
    { taskId: "task-1", date: "2026-12-01", seconds: 60, amount: 4 },
  ];

  hydrateStudyRecords(state, records);
  hydrateStudyRecords(state, records);

  assert.deepEqual(state.tasks[0].studyLogs, [
    { date: "2026-12-01", seconds: 60, amount: 4 },
  ]);
});

test("calculates deleted and changed records without rewriting unchanged documents", () => {
  const unchanged = { taskId: "task-1", date: "2026-12-01", seconds: 60, amount: 2 };
  const previous = { taskId: "task-1", date: "2026-12-02", seconds: 30, amount: 1 };
  const changed = { ...previous, seconds: 45 };
  const added = { taskId: "task-1", date: "2026-12-03", seconds: 20, amount: 1 };

  assert.deepEqual(getStudyRecordChanges(
    new Map([
      ["task-1_2026-12-01", unchanged],
      ["task-1_2026-12-02", previous],
      ["task-1_2026-12-04", { taskId: "task-1", date: "2026-12-04", seconds: 10, amount: 1 }],
    ]),
    new Map([
      ["task-1_2026-12-01", unchanged],
      ["task-1_2026-12-02", changed],
      ["task-1_2026-12-03", added],
    ]),
  ), [
    { id: "task-1_2026-12-04", record: null },
    { id: "task-1_2026-12-02", record: changed },
    { id: "task-1_2026-12-03", record: added },
  ]);
});

test("only deletes records in the last synchronized snapshot", () => {
  const previouslySynced = new Map([
    ["task-1_2026-12-01", { taskId: "task-1", date: "2026-12-01", seconds: 60, amount: 2 }],
  ]);
  const currentRecords = new Map();
  const changes = getStudyRecordChanges(previouslySynced, currentRecords);

  assert.deepEqual(changes, [{ id: "task-1_2026-12-01", record: null }]);
  assert.equal(changes.some(({ id }) => id === "other-device_2026-12-01"), false);
});

test("commits large record migrations in batches of no more than 500 writes", async () => {
  const changes = Array.from({ length: 1_001 }, (_, index) => ({
    id: `task-${index}`,
    record: { taskId: `task-${index}`, date: "2026-12-01", seconds: 1, amount: 1 },
  }));
  const batchSizes = [];
  let pendingWrites = 0;

  await commitStudyRecordChanges(changes, {
    createBatch: () => ({
      set() {
        pendingWrites += 1;
      },
      delete() {
        pendingWrites += 1;
      },
      async commit() {
        batchSizes.push(pendingWrites);
        pendingWrites = 0;
      },
    }),
    getRecordRef: (id) => id,
  });

  assert.equal(batchSizes.reduce((total, size) => total + size, 0), changes.length);
  assert.ok(batchSizes.every((size) => size <= 500));
  assert.ok(batchSizes.length > 1);
});

test("does not mark a migration synchronized after a partial batch failure and retries safely", async () => {
  const initialRecords = new Map();
  const desired = new Map(Array.from({ length: 451 }, (_, index) => {
    const id = `task-${index}_2026-12-01`;
    return [id, { taskId: `task-${index}`, date: "2026-12-01", seconds: 1, amount: 1 }];
  }));
  const documents = new Map();
  let migrationVersion = 0;
  let failSecondBatch = true;

  const commit = async (changes) => commitStudyRecordChanges(changes, {
    createBatch: () => {
      const operations = [];
      return {
        set(ref, record) {
          operations.push(() => documents.set(ref, record));
        },
        delete(ref) {
          operations.push(() => documents.delete(ref));
        },
        async commit() {
          if (failSecondBatch && documents.size >= 450) {
            failSecondBatch = false;
            throw new Error("simulated second batch failure");
          }
          operations.forEach((operation) => operation());
        },
      };
    },
    getRecordRef: (id) => id,
  });
  const migrate = async () => {
    const synced = await syncStudyRecordDocuments(initialRecords, desired, commit);
    migrationVersion = 1;
    return synced;
  };

  await assert.rejects(migrate, /simulated second batch failure/);
  assert.equal(migrationVersion, 0);
  assert.equal(documents.size, 450);

  const syncedRecords = await migrate();
  assert.equal(migrationVersion, 1);
  assert.equal(documents.size, desired.size);
  assert.equal(syncedRecords, desired);
});

test("removes study records from the cloud state without mutating local state", () => {
  const state = {
    tasks: [{ id: "task-1", title: "Math", studySeconds: 12, studyLogs: [{ date: "2026-12-01", seconds: 12, amount: 1 }] }],
  };

  assert.deepEqual(stripStudyRecords(state), { tasks: [{ id: "task-1", title: "Math" }] });
  assert.equal(state.tasks[0].studyLogs.length, 1);
});

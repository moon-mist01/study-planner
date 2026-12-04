export const STUDY_RECORD_BATCH_SIZE = 450;
export const FIRESTORE_DOCUMENT_ID_MAX_BYTES = 1_500;

export function getStudyRecordDocumentId(taskId, date) {
  const id = `${encodeURIComponent(taskId)}_${date}`;
  if (id.length > FIRESTORE_DOCUMENT_ID_MAX_BYTES) {
    throw new RangeError("勉強記録のドキュメントIDがFirestoreの上限を超えています。");
  }
  return id;
}

export function getStudyRecordDocuments(state) {
  const records = new Map();
  const add = (taskId, date, seconds, amount) => {
    if (typeof taskId !== "string" || !taskId || typeof date !== "string"
      || !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0
      || !Number.isSafeInteger(Math.floor(seconds))
      || !Number.isSafeInteger(amount) || amount < 0
      || (seconds === 0 && amount === 0)) return;
    const id = getStudyRecordDocumentId(taskId, date);
    const record = records.get(id) || { taskId, date, seconds: 0, amount: 0 };
    if (!Number.isSafeInteger(Math.floor(record.seconds + seconds))
      || !Number.isSafeInteger(record.amount + amount)) return;
    records.set(id, {
      ...record,
      seconds: record.seconds + seconds,
      amount: record.amount + amount,
    });
  };
  state.tasks.forEach((task) => {
    if (task.date && task.studySeconds > 0) {
      add(task.id, task.date, task.studySeconds, 0);
    }
    (task.studyLogs || []).forEach((log) => {
      add(task.id, log.date, log.seconds, log.amount);
    });
  });
  records.forEach((record, id) => {
    record.seconds = Math.floor(record.seconds);
    if (record.seconds === 0 && record.amount === 0) records.delete(id);
  });
  return records;
}

export function getStudyRecordChanges(existing, desired) {
  const changes = [];
  existing.forEach((record, id) => {
    if (!desired.has(id)) changes.push({ id, record: null });
  });
  desired.forEach((record, id) => {
    const previous = existing.get(id);
    if (!previous || previous.taskId !== record.taskId || previous.date !== record.date
      || previous.seconds !== record.seconds || previous.amount !== record.amount) {
      changes.push({ id, record });
    }
  });
  return changes;
}

export async function syncStudyRecordDocuments(existing, desired, commitChanges) {
  await commitChanges(getStudyRecordChanges(existing, desired));
  return desired;
}

export async function commitStudyRecordChanges(changes, {
  createBatch,
  getRecordRef,
  batchSize = STUDY_RECORD_BATCH_SIZE,
}) {
  for (let offset = 0; offset < changes.length; offset += batchSize) {
    const batch = createBatch();
    changes.slice(offset, offset + batchSize).forEach(({ id, record }) => {
      const recordRef = getRecordRef(id);
      if (record) batch.set(recordRef, record);
      else batch.delete(recordRef);
    });
    await batch.commit();
  }
}

export function hydrateStudyRecords(state, records) {
  const tasksById = new Map(state.tasks.map((task) => [task.id, task]));
  state.tasks.forEach((task) => {
    task.studySeconds = 0;
    task.studyLogs = [];
  });
  for (const record of records) {
    const task = tasksById.get(record.taskId);
    if (!task || typeof record.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(record.date)
      || !Number.isSafeInteger(record.seconds) || record.seconds < 0
      || !Number.isSafeInteger(record.amount) || record.amount < 0
      || (record.seconds === 0 && record.amount === 0)) continue;
    task.studyLogs.push({ date: record.date, seconds: record.seconds, amount: record.amount });
  }
}

export function stripStudyRecords(state) {
  return {
    ...state,
    tasks: state.tasks.map((task) => {
      const { studySeconds, studyLogs, ...persistedTask } = task;
      return persistedTask;
    }),
  };
}

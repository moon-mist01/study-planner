export const ACCOUNT_DELETE_BATCH_SIZE = 450;

export async function deleteFirestoreAccountData(firestoreApi, firestoreDb, uid) {
  const stateRef = firestoreApi.doc(firestoreDb, "users", uid, "planner", "state");
  const records = await firestoreApi.getDocs(firestoreApi.collection(stateRef, "studyLogs"));

  for (let offset = 0; offset < records.docs.length; offset += ACCOUNT_DELETE_BATCH_SIZE) {
    const batch = firestoreApi.writeBatch(firestoreDb);
    records.docs.slice(offset, offset + ACCOUNT_DELETE_BATCH_SIZE)
      .forEach((record) => batch.delete(record.ref));
    await batch.commit();
  }

  await firestoreApi.deleteDoc(stateRef);
}

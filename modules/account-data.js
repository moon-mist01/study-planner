export const ACCOUNT_DELETE_BATCH_SIZE = 450;

export async function deleteFirestoreAccountData(firestoreApi, firestoreDb, uid) {
  const stateRef = firestoreApi.doc(firestoreDb, "users", uid, "planner", "state");
  const [records, announcementReads] = await Promise.all([
    firestoreApi.getDocs(firestoreApi.collection(stateRef, "studyLogs")),
    firestoreApi.getDocs(firestoreApi.collection(stateRef, "announcementReads")),
  ]);
  const childDocuments = [...records.docs, ...announcementReads.docs];

  for (let offset = 0; offset < childDocuments.length; offset += ACCOUNT_DELETE_BATCH_SIZE) {
    const batch = firestoreApi.writeBatch(firestoreDb);
    childDocuments.slice(offset, offset + ACCOUNT_DELETE_BATCH_SIZE)
      .forEach((document) => batch.delete(document.ref));
    await batch.commit();
  }

  await firestoreApi.deleteDoc(stateRef);
  await firestoreApi.deleteDoc(firestoreApi.doc(firestoreDb, "userDirectory", uid));
}

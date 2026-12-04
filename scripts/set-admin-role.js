import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { firebaseConfig } from "../firebase-config.js";

const [action, uid, ...extraArguments] = process.argv.slice(2);
if (!["grant", "revoke"].includes(action) || !uid || uid.trim() !== uid || /\s/.test(uid) || extraArguments.length > 0) {
  console.error("使い方: npm run set-admin-role -- <grant|revoke> <firebase-auth-uid>");
  process.exitCode = 1;
} else {
  try {
    const app = initializeApp({
      credential: applicationDefault(),
      projectId: firebaseConfig.projectId,
    });
    const auth = getAuth(app);
    const user = await auth.getUser(uid);
    const customClaims = { ...(user.customClaims || {}) };

    if (action === "grant") customClaims.role = "admin";
    else delete customClaims.role;

    await auth.setCustomUserClaims(uid, Object.keys(customClaims).length ? customClaims : null);
    console.log(`管理者ロールを${action === "grant" ? "付与" : "解除"}しました: ${uid}`);
    console.log("変更を反映するには対象アカウントで再ログインするかIDトークンを更新してください。");
  } catch (error) {
    console.error("管理者ロールを更新できませんでした。", error);
    process.exitCode = 1;
  }
}


import {
  auth,
  db,
  onAuthStateChanged,
  doc,
  getDoc
} from "../firebase.js";

const ADMIN_UID = "fttLm2oUiSQWBZbBMh5I3oMJXBQ2";

const toolId = location.pathname
  .split("/")
  .pop()
  .replace(".html", "");

document.documentElement.style.visibility = "hidden";

function showMessage(message, linkText, linkUrl) {
  document.documentElement.style.visibility = "visible";

  document.body.replaceChildren();

  const main = document.createElement("main");
  main.style.cssText = `
    min-height:100vh;
    display:flex;
    align-items:center;
    justify-content:center;
    padding:25px;
    background:#090909;
    color:#f5f1e8;
    font-family:Arial,sans-serif;
    text-align:center;
    direction:rtl;
  `;

  const section = document.createElement("section");
  section.style.cssText = `
    max-width:450px;
    width:100%;
    padding:30px 20px;
    background:#15130f;
    border:1px solid #80632e;
    border-radius:18px;
  `;

  const heading = document.createElement("h2");
  heading.textContent = "ALOSTORA TOOLS";
  heading.style.color = "#e5c16b";

  const paragraph = document.createElement("p");
  paragraph.textContent = message;
  paragraph.style.cssText = "line-height:2;color:#ddd";

  const action = document.createElement("a");
  action.textContent = linkText;
  action.href = linkUrl;
  action.style.cssText = `
    display:block;
    margin-top:22px;
    padding:14px;
    background:#d9b45b;
    color:#17120a;
    border-radius:9px;
    font-weight:bold;
    text-decoration:none;
  `;

  const home = document.createElement("a");
  home.textContent = "العودة للرئيسية";
  home.href = "../index.html";
  home.style.cssText = `
    display:block;
    margin-top:18px;
    color:#d9b45b;
    text-decoration:none;
  `;

  section.append(heading, paragraph, action, home);
  main.appendChild(section);
  document.body.appendChild(main);
}

async function checkTool(user) {
  if (!user) {
    showMessage(
      "يجب تسجيل الدخول قبل استخدام الأدوات.",
      "الذهاب إلى تسجيل الدخول",
      "../account.html"
    );
    return;
  }

  try {
    const [toolSnapshot, userSnapshot, siteSnapshot] =
      await Promise.all([
        getDoc(doc(db, "tools", toolId)),
        getDoc(doc(db, "users", user.uid)),
        getDoc(doc(db, "settings", "site"))
      ]);

    if (!toolSnapshot.exists()) {
      showMessage(
        "هذه الأداة غير مسجلة في النظام.",
        "العودة للرئيسية",
        "../index.html"
      );
      return;
    }

    if (user.uid !== ADMIN_UID) {
      if (!userSnapshot.exists()) {
        showMessage(
          "بيانات حسابك غير مكتملة. تواصل مع الدعم.",
          "الذهاب إلى حسابي",
          "../account.html"
        );
        return;
      }

      const account = userSnapshot.data();

      if (account.blocked === true) {
        showMessage(
          "تم إيقاف حسابك. تواصل مع الإدارة.",
          "الذهاب إلى حسابي",
          "../account.html"
        );
        return;
      }

      if (
        siteSnapshot.exists() &&
        siteSnapshot.data().siteEnabled === false
      ) {
        const settings = siteSnapshot.data();

        showMessage(
          settings.closedMessage ||
            "الموقع مغلق حاليًا. حاول لاحقًا.",
          "العودة للرئيسية",
          "../index.html"
        );
        return;
      }
    }

    const tool = toolSnapshot.data();

    if (tool.enabled !== true) {
      showMessage(
        "هذه الأداة متوقفة حاليًا من الإدارة.",
        "العودة للرئيسية",
        "../index.html"
      );
      return;
    }

    document.documentElement.style.visibility = "visible";

  } catch (error) {
    console.error("Tool access error:", error);

    showMessage(
      "تعذر التحقق من الأداة. تحقق من اتصال الإنترنت وحاول مرة أخرى.",
      "إعادة المحاولة",
      location.href
    );
  }
}

onAuthStateChanged(auth, checkTool);

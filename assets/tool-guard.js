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

  document.body.innerHTML = `
    <main style="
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
    ">
      <section style="
        max-width:450px;
        width:100%;
        padding:30px 20px;
        background:#15130f;
        border:1px solid #80632e;
        border-radius:18px;
      ">
        <div style="font-size:42px;color:#d9b45b">✦</div>

        <h2 style="color:#e5c16b">
          ALOSTORA TOOLS
        </h2>

        <p style="line-height:2;color:#ddd">
          ${message}
        </p>

        <a href="${linkUrl}" style="
          display:block;
          margin-top:22px;
          padding:14px;
          background:#d9b45b;
          color:#17120a;
          border-radius:9px;
          font-weight:bold;
          text-decoration:none;
        ">
          ${linkText}
        </a>

        <a href="../index.html" style="
          display:block;
          margin-top:18px;
          color:#d9b45b;
          text-decoration:none;
        ">
          العودة للرئيسية
        </a>
      </section>
    </main>
  `;
}

function getExpiryInfo(value) {
  if (value === undefined || value === null || value === "") {
    return {
      isSet: false,
      date: null
    };
  }

  const date = typeof value.toDate === "function"
    ? value.toDate()
    : new Date(value);

  if (
    !(date instanceof Date) ||
    Number.isNaN(date.getTime())
  ) {
    return {
      isSet: true,
      date: null
    };
  }

  return {
    isSet: true,
    date
  };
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

  if (user.uid === ADMIN_UID) {
    document.documentElement.style.visibility = "visible";
    return;
  }

  try {
    const [toolSnapshot, userSnapshot] = await Promise.all([
      getDoc(doc(db, "tools", toolId)),
      getDoc(doc(db, "users", user.uid))
    ]);

    if (!toolSnapshot.exists()) {
      showMessage(
        "هذه الأداة غير مسجلة في النظام.",
        "العودة للرئيسية",
        "../index.html"
      );
      return;
    }

    if (!userSnapshot.exists()) {
      showMessage(
        "بيانات حسابك غير مكتملة. تواصل مع الدعم.",
        "الذهاب إلى حسابي",
        "../account.html"
      );
      return;
    }

    const tool = toolSnapshot.data();
    const account = userSnapshot.data();

    if (account.blocked === true) {
      showMessage(
        "تم إيقاف حسابك. تواصل مع الإدارة.",
        "الذهاب إلى حسابي",
        "../account.html"
      );
      return;
    }

    if (tool.enabled !== true) {
      showMessage(
        "هذه الأداة متوقفة حاليًا من الإدارة.",
        "العودة للرئيسية",
        "../index.html"
      );
      return;
    }

    if (tool.isPaid === true) {
      const expiry = getExpiryInfo(
        account.subscriptionExpiresAt
      );

      const subscriptionActive =
        account.subscriptionStatus === "active" &&
        (
          !expiry.isSet ||
          (
            expiry.date !== null &&
            expiry.date.getTime() > Date.now()
          )
        );

      if (!subscriptionActive) {
        showMessage(
          "هذه الأداة مدفوعة. اشترك في إحدى الباقات ليتم تفعيل استخدامها.",
          "عرض الباقات",
          "../pricing.html"
        );
        return;
      }

      const credits = Number(account.credits || 0);

      if (
        !Number.isSafeInteger(credits) ||
        credits <= 0
      ) {
        showMessage(
          "رصيد استخدامك انتهى. اشترك أو جدد باقتك.",
          "عرض الباقات",
          "../pricing.html"
        );
        return;
      }

    } else {
      const toolUsage =
        account.toolUsage &&
        typeof account.toolUsage === "object" &&
        !Array.isArray(account.toolUsage)
          ? account.toolUsage
          : {};

      const used = Number(toolUsage[toolId] || 0);

      const configuredLimit =
        tool.freeUsageLimit !== undefined
          ? Number(tool.freeUsageLimit)
          : Number(account.freeUsageLimit ?? 5);

      const limit =
        Number.isSafeInteger(configuredLimit) &&
        configuredLimit >= 0
          ? configuredLimit
          : 5;

      if (
        !Number.isSafeInteger(used) ||
        used < 0 ||
        used >= limit
      ) {
        showMessage(
          "لقد وصلت إلى الحد المجاني المسموح به لهذه الأداة.",
          "عرض الباقات",
          "../pricing.html"
        );
        return;
      }
    }

    document.documentElement.style.visibility = "visible";

  } catch (error) {
    console.error("Tool access error:", error);

    showMessage(
      "تعذر التأكد من صلاحية استخدام الأداة. تحقق من اتصال الإنترنت وحاول مرة أخرى.",
      "إعادة المحاولة",
      location.href
    );
  }
}

onAuthStateChanged(auth, checkTool);

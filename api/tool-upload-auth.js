
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");

    return res.status(405).json({
      success: false,
      error: "طريقة الطلب غير مسموحة."
    });
  }

  return res.status(410).json({
    success: false,
    error: "طريقة رفع الملفات القديمة متوقفة. استخدم نظام الرفع الحالي."
  });
};

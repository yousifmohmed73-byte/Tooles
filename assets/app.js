// البحث عن الأدوات
function filterTools() {
  const searchInput = document.getElementById("search");

  if (!searchInput) return;

  const query = searchInput.value.trim().toLowerCase();

  document.querySelectorAll(".tool-card, #tools .tool").forEach(card => {
    const text = card.innerText.toLowerCase();

    card.style.display = text.includes(query) ? "" : "none";
  });
}

// تغيير السنة تلقائياً
document.addEventListener("DOMContentLoaded", () => {
  const year = document.querySelector("[data-year]");

  if (year) {
    year.textContent = new Date().getFullYear();
  }
});

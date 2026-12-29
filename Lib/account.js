const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const resetToken = params.get("reset");
// Only allow returning to one of this site's own pages (e.g. index.html), never an outside link.
const nextPage = /^[a-z-]+\.html$/.test(params.get("next") || "") ? params.get("next") : null;
const naira = amount => new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(amount);
const FORMS = ["loginForm", "signupForm", "forgotForm", "resetForm"];
$("#gateNote").hidden = nextPage !== "index.html";

async function api(path, { method = "GET", body } = {}) {
  const response = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, data };
}

function showPanel(name) {
  $("#authPanel").hidden = name !== "auth";
  $("#accountPanel").hidden = name !== "account";
}

function showForm(id) {
  FORMS.forEach(name => { document.getElementById(name).hidden = name !== id; });
  $("#authMessage").textContent = "";
}

function afterSignIn() {
  if (nextPage) location.href = nextPage;
  else init();
}

async function loadWishlist() {
  const list = $("#wishlist");
  list.replaceChildren();
  const { ok, data } = await api("/api/account/wishlist");
  if (!ok) { list.textContent = data.message || "Could not load your wishlist."; return; }
  if (data.items.length === 0) {
    list.textContent = "Nothing saved yet. Tap the ♡ on any product in the shop to save it here.";
    return;
  }
  for (const item of data.items) {
    const row = document.createElement("div");
    row.className = "wish-line";
    const info = document.createElement("span");
    const stock = item.available === 0 ? "Sold out"
      : item.available !== null && item.available <= 5 ? `Only ${item.available} left`
      : "In stock";
    info.textContent = `${item.name}${item.color ? ` (${item.color})` : ""} · ${naira(item.price)} · ${stock}`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary";
    remove.textContent = "Remove";
    remove.addEventListener("click", async () => {
      await api(`/api/account/wishlist?productId=${item.productId}&color=${encodeURIComponent(item.color)}`, { method: "DELETE" });
      loadWishlist();
    });
    row.append(info, remove);
    list.append(row);
  }
}

async function init() {
  if (resetToken) { showPanel("auth"); showForm("resetForm"); return; }
  const me = await api("/api/account/me");
  if (me.ok) {
    showPanel("account");
    $("#accountName").textContent = me.data.name;
    $("#remindersToggle").checked = Boolean(me.data.reminders);
    loadWishlist();
    return;
  }
  showPanel("auth");
  showForm("loginForm");
}

document.querySelectorAll("[data-show]").forEach(button => button.addEventListener("click", () => showForm(button.dataset.show)));

$("#loginForm").addEventListener("submit", async event => {
  event.preventDefault();
  const { ok, data } = await api("/api/account/login", { method: "POST", body: { email: $("#loginEmail").value, password: $("#loginPassword").value } });
  if (!ok) { $("#authMessage").textContent = data.message; return; }
  afterSignIn();
});

$("#signupForm").addEventListener("submit", async event => {
  event.preventDefault();
  const { ok, data } = await api("/api/account/signup", {
    method: "POST",
    body: { name: $("#signupName").value, email: $("#signupEmail").value, password: $("#signupPassword").value, reminders: $("#signupReminders").checked },
  });
  if (!ok) { $("#authMessage").textContent = data.message; return; }
  afterSignIn();
});

$("#forgotForm").addEventListener("submit", async event => {
  event.preventDefault();
  const { data } = await api("/api/account/forgot", { method: "POST", body: { email: $("#forgotEmail").value } });
  $("#authMessage").textContent = data.message;
});

$("#resetForm").addEventListener("submit", async event => {
  event.preventDefault();
  const { ok, data } = await api("/api/account/reset", { method: "POST", body: { token: resetToken, password: $("#resetPassword").value } });
  if (!ok) { $("#authMessage").textContent = data.message; return; }
  history.replaceState(null, "", "account.html");
  showForm("loginForm");
  $("#authMessage").textContent = data.message;
});

$("#remindersToggle").addEventListener("change", event => {
  api("/api/account/preferences", { method: "PUT", body: { reminders: event.target.checked } });
});

$("#logoutButton").addEventListener("click", async () => {
  await api("/api/account/logout", { method: "POST" });
  location.href = "account.html";
});

init();

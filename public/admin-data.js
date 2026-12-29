const TOKEN_KEY = "lushlynAdminToken";
const $ = selector => document.querySelector(selector);
const naira = amount => new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(amount);
const token = sessionStorage.getItem(TOKEN_KEY);

async function api(path) {
  const response = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 401) throw new Error("Your admin session has ended. Please sign in on the admin page again.");
  if (!response.ok) throw new Error("Could not load this data. Please try again.");
  return response;
}

// Builds a table from text values only (never from HTML), so customer details can't inject markup.
function makeTable(headers, rows) {
  const table = document.createElement("table");
  const head = table.createTHead().insertRow();
  headers.forEach(text => { const th = document.createElement("th"); th.textContent = text; head.append(th); });
  const body = table.createTBody();
  rows.forEach(values => {
    const row = body.insertRow();
    values.forEach(text => { row.insertCell().textContent = text; });
  });
  return table;
}

async function loadOrders() {
  const box = $("#orders");
  try {
    const orders = await (await api("/api/admin/orders")).json();
    if (orders.length === 0) { box.textContent = "No orders yet."; return; }
    box.replaceChildren(makeTable(
      ["Date", "Reference", "Customer", "Items", "Total", "Status"],
      orders.map(order => [
        new Date(order.created_at).toLocaleString("en-NG"),
        order.reference,
        [order.customer.name, order.customer.phone, order.customer.email, order.customer.address].join(" · "),
        order.items.map(item => `${item.quantity} × ${item.name}${item.color ? ` (${item.color})` : ""}`).join(", "),
        naira(order.amount),
        order.status + (order.stock_shortfall ? " · STOCK SHORTFALL, check" : ""),
      ])
    ));
  } catch (error) { box.textContent = error.message; }
}

async function loadCustomers() {
  const box = $("#customers");
  try {
    const customers = await (await api("/api/admin/customers")).json();
    if (customers.length === 0) { box.textContent = "No customer accounts yet."; return; }
    box.replaceChildren(makeTable(
      ["Name", "Email", "Reminders", "Wishlist items", "Joined"],
      customers.map(customer => [
        customer.name, customer.email, customer.reminders ? "On" : "Off",
        String(customer.wishlistItems), new Date(customer.createdAt).toLocaleDateString("en-NG"),
      ])
    ));
  } catch (error) { box.textContent = error.message; }
}

$("#backupButton").addEventListener("click", async () => {
  const message = $("#backupMessage");
  message.textContent = "Preparing backup…";
  try {
    const blob = await (await api("/api/admin/backup")).blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "lushlyn-backup.sqlite";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    message.textContent = "Backup downloaded. Keep it somewhere safe.";
  } catch (error) { message.textContent = error.message; }
});

if (!token) {
  $("#signInNotice").hidden = false;
} else {
  $("#dataPanel").hidden = false;
  loadOrders();
  loadCustomers();
}

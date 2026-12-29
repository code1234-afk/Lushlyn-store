const CATS = { beauty: "Beauty", bottles: "Water bottles", essentials: "Ladies’ essentials" };
const $ = selector => document.querySelector(selector);
const TOKEN_KEY = "lushlynAdminToken";

async function request(path, { method = "GET", body } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const token = sessionStorage.getItem(TOKEN_KEY);
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

async function call(path, options) {
  const { response, data } = await request(path, options);
  if (response.status === 401 && !path.endsWith("/login")) {
    sessionStorage.removeItem(TOKEN_KEY);
    showLogin("Your session ended. Please sign in again.");
    throw new Error("signed out");
  }
  if (!response.ok) throw new Error(data.message || "Something went wrong.");
  return data;
}

function showLogin(message = "") {
  $("#loginPanel").hidden = false;
  $("#adminPanel").hidden = true;
  $("#loginMessage").textContent = message;
}

function flash(text, isError = false) {
  const el = $("#message");
  el.textContent = text;
  el.className = isError ? "message error" : "message";
}

async function uploadPhoto(file) {
  const token = sessionStorage.getItem(TOKEN_KEY);
  const response = await fetch("/api/admin/upload", {
    method: "POST",
    headers: { "Content-Type": file.type, Authorization: `Bearer ${token}` },
    body: file,
  });
  if (response.status === 413) throw new Error("That photo is over 5 MB. Please choose a smaller one.");
  if (response.status === 401) { showLogin("Your session ended. Please sign in again."); throw new Error("signed out"); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "Photo upload failed.");
  return data;
}

function field(label, control) {
  const wrapper = document.createElement("label");
  wrapper.textContent = label;
  wrapper.append(control);
  return wrapper;
}

// "12:9500, 6:5000" -> [{size:12,price:9500}, {size:6,price:5000}]
function parseBundles(text) {
  return text.split(",").map(part => part.trim()).filter(Boolean).map(part => {
    const match = part.match(/^(\d+)\s*:\s*(\d+)$/);
    if (!match) throw new Error(`Bundle deal "${part}" should look like 12:9500.`);
    return { size: Number(match[1]), price: Number(match[2]) };
  });
}

// "3:800" -> {minQty:3, unitPrice:800}; blank -> no bulk deal
function parseBulk(text) {
  const value = text.trim();
  if (!value) return null;
  const match = value.match(/^(\d+)\s*:\s*(\d+)$/);
  if (!match) throw new Error("The bulk deal should look like 3:800.");
  return { minQty: Number(match[1]), unitPrice: Number(match[2]) };
}

function productForm(product) {
  const form = document.createElement("form");
  form.className = "admin-card";

  const name = document.createElement("input");
  name.value = product?.name ?? "";
  name.required = true;

  const category = document.createElement("select");
  for (const [key, label] of Object.entries(CATS)) category.append(new Option(label, key));
  category.value = product?.category ?? "beauty";

  const price = document.createElement("input");
  price.type = "number";
  price.min = "1";
  price.step = "1";
  price.required = true;
  price.value = product?.price ?? "";

  const stock = document.createElement("input");
  stock.type = "number";
  stock.min = "0";
  stock.step = "1";
  stock.value = product?.stock ?? "";

  const bundles = document.createElement("input");
  bundles.placeholder = "e.g. 12:9500, 6:5000";
  bundles.value = (product?.pricing?.bundles || []).map(deal => `${deal.size}:${deal.price}`).join(", ");

  const bulk = document.createElement("input");
  bulk.placeholder = "e.g. 3:800 (3 or more at ₦800 each)";
  bulk.value = product?.pricing?.bulk ? `${product.pricing.bulk.minQty}:${product.pricing.bulk.unitPrice}` : "";

  const tag = document.createElement("input");
  tag.value = product?.tag ?? "";

  const description = document.createElement("textarea");
  description.value = product?.description ?? "";

  const image = document.createElement("input");
  image.value = product?.image ?? "";
  image.placeholder = "https://… or paste a photo link";

  const preview = document.createElement("img");
  preview.alt = "";
  preview.style.cssText = "width:120px;height:120px;object-fit:cover;border-radius:8px;background:#f2e4df";
  const showPreview = () => { preview.hidden = !image.value; if(image.value) preview.src = image.value; };
  showPreview();
  image.addEventListener("input", showPreview);

  const photoFile = document.createElement("input");
  photoFile.type = "file";
  photoFile.accept = "image/jpeg,image/png,image/webp";
  photoFile.addEventListener("change", async () => {
    const file = photoFile.files[0];
    if(!file) return;
    flash("Uploading photo…");
    try {
      const data = await uploadPhoto(file);
      image.value = data.image;
      showPreview();
      flash(product ? "Photo uploaded. Click Save changes to keep it." : "Photo uploaded. Click Add product to save it.");
    } catch(error) {
      flash(error.message, true);
    }
  });

  const bg = document.createElement("input");
  bg.type = "color";
  bg.value = product?.bg ?? "#f2e4df";

  const colorEditor = document.createElement("div");
  colorEditor.className = "color-editor";
  const colorRows = document.createElement("div");
  colorRows.className = "color-rows";
  // Stock is only typed in when the product has no colour options; with colours, the colour quantities are used.
  const syncStockRequired = () => { stock.required = colorRows.querySelectorAll(".color-row").length === 0; };
  const addColor = document.createElement("button");
  addColor.type = "button";
  addColor.className = "secondary";
  addColor.textContent = "+ Add available colour";
  const addColorRow = (color = { name: "", hex: "#000000", stock: 0 }) => {
    const row = document.createElement("div");
    row.className = "color-row";
    const colorName = document.createElement("input");
    colorName.placeholder = "Colour name (e.g. Blue)";
    colorName.maxLength = 32;
    colorName.value = color.name || "";
    colorName.setAttribute("aria-label", "Colour name");
    const colorStock = document.createElement("input");
    colorStock.type = "number";
    colorStock.min = "0";
    colorStock.step = "1";
    colorStock.max = "100000";
    colorStock.value = Number.isInteger(color.stock) && color.stock >= 0 ? color.stock : 0;
    colorStock.placeholder = "Quantity";
    colorStock.setAttribute("aria-label", `Stock quantity for ${color.name || "colour"}`);
    const colorHex = document.createElement("input");
    colorHex.type = "color";
    colorHex.value = /^#[0-9a-f]{6}$/i.test(color.hex || "") ? color.hex : "#000000";
    colorHex.setAttribute("aria-label", "Colour swatch");
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => { row.remove(); syncStockRequired(); });
    row.append(colorName, colorHex, field("Qty", colorStock), remove);
    colorRows.append(row);
    syncStockRequired();
  };
  (Array.isArray(product?.colors) ? product.colors : []).forEach(addColorRow);
  syncStockRequired();
  addColor.addEventListener("click", () => addColorRow());
  colorEditor.append(colorRows, addColor);

  const save = document.createElement("button");
  save.type = "submit";
  save.textContent = product ? "Save changes" : "Add product";
  form.append(
    field("Name", name),
    field("Category", category),
    field("Price (₦)", price),
    field("Items left in stock (for products without colour options)", stock),
    field("Bundle deals: quantity:total price, comma separated (leave blank for none)", bundles),
    field("Bulk deal: minimum quantity:price per item (leave blank for none)", bulk),
    field("Tag (small label on the card)", tag),
    field("Description", description),
    field("Photo", photoFile),
    preview,
    field("Or paste a photo link", image),
    field("Background colour (shown if no photo)", bg),
    field("Available colours and individual stock (customers can only order colours with stock)", colorEditor),
    save
  );

  if (product) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger";
    remove.textContent = "Delete product";
    remove.addEventListener("click", async () => {
      if (!confirm(`Delete "${product.name}"? This can't be undone.`)) return;
      try {
        await call(`/api/admin/products/${product.id}`, { method: "DELETE" });
        flash(`"${product.name}" was deleted.`);
        await loadList();
      } catch (error) {
        flash(error.message, true);
      }
    });
    form.append(remove);
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    let pricing;
    try {
      pricing = { bundles: parseBundles(bundles.value), bulk: parseBulk(bulk.value) };
    } catch (error) {
      flash(error.message, true);
      return;
    }
    const body = {
      pricing,
      name: name.value,
      category: category.value,
      price: price.value,
      stock: stock.value,
      tag: tag.value,
      description: description.value,
      image: image.value,
      bg: bg.value,
      colors: [...colorRows.querySelectorAll(".color-row")].map(row => ({
        name: row.querySelector('input[type="text"], input:not([type])').value.trim(),
        hex: row.querySelector('input[type="color"]').value,
        stock: Number(row.querySelector('input[type="number"]').value),
      })),
    };
    try {
      if (product) {
        await call(`/api/admin/products/${product.id}`, { method: "PUT", body });
        flash(`"${body.name}" was saved.`);
      } else {
        await call("/api/admin/products", { method: "POST", body });
        flash(`"${body.name}" was added.`);
        $("#newProduct").replaceChildren(productForm(null));
      }
      await loadList();
    } catch (error) {
      flash(error.message, true);
    }
  });

  return form;
}

async function loadList() {
  const products = await call("/api/products");
  $("#productList").replaceChildren(...products.map(productForm));
}

async function openAdmin() {
  await call("/api/admin/check");
  $("#loginPanel").hidden = true;
  $("#adminPanel").hidden = false;
  $("#newProduct").replaceChildren(productForm(null));
  await loadList();
}

$("#loginForm").addEventListener("submit", async event => {
  event.preventDefault();
  $("#loginMessage").textContent = "";
  try {
    const data = await call("/api/admin/login", { method: "POST", body: { password: $("#password").value } });
    sessionStorage.setItem(TOKEN_KEY, data.token);
    $("#password").value = "";
    await openAdmin();
  } catch (error) {
    $("#loginMessage").textContent = error.message;
  }
});

$("#logout").addEventListener("click", () => {
  sessionStorage.removeItem(TOKEN_KEY);
  showLogin("You have signed out.");
});

(async () => {
  if (!sessionStorage.getItem(TOKEN_KEY)) return showLogin();
  try {
    await openAdmin();
  } catch {
    showLogin();
  }
})();

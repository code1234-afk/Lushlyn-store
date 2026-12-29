/* LUSHL YN STORE CONFIGURATION
   1. Replace WHATSAPP_NUMBER with the store's WhatsApp number in international format,
      without +, spaces or dashes (example for Nigeria: 2348012345678).
   2. Replace the sample products below with Lushlyn's real items, descriptions and prices.
*/
const WHATSAPP_NUMBER = "2349025471562"; // Replace this before accepting orders.

let products = []; // loaded from the server (see loadProducts below)
let catalogueLoaded = false; // checkout stays off until the product list has loaded
let wishlistKeys = new Set(); // "id" or "id::colour" for each saved item
let signedIn = false;

const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
const safeImage = value => /^(https:\/\/|images\/|uploads\/)[^\s"'<>]+$/.test(String(value || "")) ? escapeHTML(value) : "";
const money = amount => new Intl.NumberFormat("en-NG", {style:"currency",currency:"NGN",maximumFractionDigits:0}).format(amount);
const artMarkup = type => {
  const labels = {skincare:"daily<br>glow",cream:"cloud<br>nine",balm:"soft<br>touch",bottle:"LUSH<br>LYN",tumbler:"sip<br>pretty",glass:"fresh<br>start",scrunchie:"",pouch:"lushlyn",tote:"lovely"};
  // Only known art types get a class; products without one (e.g. new admin products) show a plain block.
  const known = Object.prototype.hasOwnProperty.call(labels, type);
  return `<div class="product-art${known ? ` art-${type}` : ""}">${known ? labels[type] : ""}</div>`;
};
const state = {filter:"all",search:"",sort:"featured",cart:loadCart(),selectedColors:{}};
const $ = selector => document.querySelector(selector);
const productGrid = $("#productGrid");

function loadCart(){
  try {
    const saved = JSON.parse(localStorage.getItem("lushlynCart") || "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved).filter(([key, qty]) => /^(\d+)(::.*)?$/.test(key) && Number.isInteger(qty) && qty > 0 && qty <= 20));
  } catch { return {}; }
}
function saveCart(){ localStorage.setItem("lushlynCart", JSON.stringify(state.cart)); }
function cartParts(key){ const [rawId, rawColor] = String(key).split("::"); let color=""; try { color=rawColor ? decodeURIComponent(rawColor) : ""; } catch {} return { id: Number(rawId), color }; }
function cartKey(id, color=""){ return color ? `${Number(id)}::${encodeURIComponent(color)}` : String(Number(id)); }
function getProduct(id){ return products.find(product => product.id === Number(id)); }
function productCartQuantity(id){ return Object.entries(state.cart).reduce((sum,[key,qty])=>sum+(cartParts(key).id===Number(id)?qty:0),0); }
function colorCartQuantity(id,color){ const key=cartKey(id,color); return state.cart[key] || 0; }
function stockForColor(product,color=""){ const options=Array.isArray(product.colors)?product.colors:[]; if(options.length){ const option=options.find(entry=>entry.name.toLowerCase()===String(color).toLowerCase()); return option && Number.isInteger(option.stock) ? option.stock : 0; } return typeof product.stock === "number" ? product.stock : null; }
function cartQuantity(){ return Object.values(state.cart).reduce((sum,qty)=>sum+qty,0); }
function lineTotal(key, qty){
  const {id}=cartParts(key); const product=getProduct(id); if(!product) return 0;
  return lushlynPricing.lineTotal(product, qty); // deals come from the product record, shared with the server
}
function cartTotal(){ return Object.entries(state.cart).reduce((sum,[key,qty])=>sum+lineTotal(key,qty),0); }

function visibleProducts(){
  let list = products.filter(product => (state.filter === "all" || product.category === state.filter) && `${product.name} ${product.description} ${product.categoryLabel}`.toLowerCase().includes(state.search));
  if(state.sort === "low") list.sort((a,b)=>a.price-b.price);
  if(state.sort === "high") list.sort((a,b)=>b.price-a.price);
  if(state.sort === "az") list.sort((a,b)=>a.name.localeCompare(b.name));
  return list;
}
function renderProducts(){
  const list = visibleProducts();
  productGrid.innerHTML = list.map(product => {
    const colors = Array.isArray(product.colors) ? product.colors : [];
    if(colors.length && !colors.some(c=>c.name===state.selectedColors[product.id])) state.selectedColors[product.id]=(colors.find(c=>Number(c.stock)>0)||colors[0]).name;
    const selected = state.selectedColors[product.id] || "";
    const wished = wishlistKeys.has(cartKey(product.id, selected));
    const colorPicker = colors.length ? `<div class="product-colors"><span class="color-label">Choose colour: <strong>${escapeHTML(selected)}</strong></span><div class="color-swatches" role="group" aria-label="Available colours for ${escapeHTML(product.name)}">${colors.map(color=>`<button type="button" class="color-swatch ${selected===color.name?'selected':''}" data-color-product="${product.id}" data-color-name="${escapeHTML(color.name)}" title="${escapeHTML(color.name)} — ${Number(color.stock)||0} left" aria-label="${escapeHTML(color.name)}, ${Number(color.stock)||0} in stock" aria-pressed="${selected===color.name}" style="--swatch:${/^#[0-9a-f]{6}$/i.test(color.hex||'')?color.hex:'#cccccc'}" ${Number(color.stock)<=0?"disabled":""}></button>`).join("")}</div><span class="stock-note">${stockNote(product,selected)}</span></div>` : "";
    return `<article class="product-card">
      <div class="product-visual" style="--visual-bg:${/^#[0-9a-f]{6}$/i.test(product.bg || "") ? product.bg : "#f2e4df"}">
        <span class="visual-tag">${escapeHTML(product.tag)}</span>
        ${safeImage(product.image) ? `<img class="product-photo" src="${safeImage(product.image)}" alt="${escapeHTML(product.name)}" loading="lazy">` : artMarkup(product.art)}
      </div>
      <div class="product-meta">
        <p class="product-category">${escapeHTML(product.categoryLabel)}</p>
        <h3>${escapeHTML(product.name)}</h3>
        <p class="product-description">${escapeHTML(product.description)}</p>
        ${colorPicker}
        <div class="price-row"><span class="price">${money(product.price)}</span>${colors.length?"":`<span class="stock-note">${stockNote(product)}</span>`}<button type="button" class="wish-button${wished ? " on" : ""}" data-wish="${product.id}" aria-pressed="${wished}" aria-label="${wished ? "Remove from wishlist" : "Save to wishlist"}" title="${wished ? "Saved to your wishlist" : "Save to wishlist"}">${wished ? "♥" : "♡"}</button><button class="mini-add" data-add="${product.id}" aria-label="Add ${escapeHTML(product.name)} to bag" ${stockAvailable(product,selected) ? "" : "disabled"}>＋</button></div>
        ${stockAvailable(product,selected) ? `<button class="quick-add" data-add="${product.id}">Add to bag +</button>` : `<span class="quick-add sold-out">Sold out</span>`}
      </div>
    </article>`;
  }).join("");
  $("#emptyState").hidden = list.length !== 0;
}
const stockAvailable = (product,color="") => { const available=stockForColor(product,color); return available === null || available > 0; };
const stockNote = (product,color="") => { const available=stockForColor(product,color); return available === 0 ? "Sold out" : (typeof available === "number" && available <= 5 ? `Only ${available} left` : (typeof available === "number" ? `${available} in stock` : "")); };
function addToCart(id){
  const product = getProduct(id); if(!product) return;
  const colors = Array.isArray(product.colors) ? product.colors : [];
  const color = state.selectedColors[id] || "";
  if(colors.length && !colors.some(option=>option.name===color)) { alert("Please choose an available colour first."); return; }
  const key = cartKey(id,color);
  const available=stockForColor(product,color);
  if(available !== null && colorCartQuantity(id,color) >= available){
    alert(available > 0 ? `Only ${available} ${color} left.` : `${color || product.name} is sold out.`);
    return;
  }
  state.cart[key] = (state.cart[key] || 0) + 1;
  saveCart(); renderCart();
  const button = document.querySelector(`[data-add="${id}"]`);
  if(button){ const old = button.textContent; button.textContent = "Added ✓"; setTimeout(()=>button.textContent=old,850); }
}
function changeQuantity(key,delta){
  const {id}=cartParts(key); const product=getProduct(id);
  const {color}=cartParts(key); const available=product?stockForColor(product,color):null;
  if(delta > 0 && available !== null && colorCartQuantity(id,color) >= available) return;
  state.cart[key] = (state.cart[key] || 0) + delta;
  if(state.cart[key] <= 0) delete state.cart[key];
  saveCart(); renderCart();
}
function renderCart(){
  const count = cartQuantity();
  $("#cartCount").textContent = count;
  $("#drawerCount").textContent = `(${count})`;
  $("#cartSubtotal").textContent = money(cartTotal());
  $("#cartEmpty").hidden = count !== 0;
  $("#drawerFooter").hidden = count === 0;
  $("#cartItems").innerHTML = Object.entries(state.cart).map(([key,qty])=>{
    const {id,color}=cartParts(key); const p = getProduct(id); if(!p) return "";
    const safeKey=escapeHTML(key);
    return `<div class="cart-line">
      <div class="cart-thumb" style="--visual-bg:${/^#[0-9a-f]{6}$/i.test(p.bg || "") ? p.bg : "#f2e4df"}">${safeImage(p.image) ? `<img class="cart-photo" src="${safeImage(p.image)}" alt="${escapeHTML(p.name)}">` : artMarkup(p.art)}</div>
      <div><h4>${escapeHTML(p.name)}</h4><p>${money(p.price)} each${color?` · Colour: ${escapeHTML(color)}`:""}</p><div class="quantity-control"><button data-qty="${safeKey}" data-delta="-1" aria-label="Remove one ${escapeHTML(p.name)}">−</button><span>${qty}</span><button data-qty="${safeKey}" data-delta="1" aria-label="Add one ${escapeHTML(p.name)}">+</button><button class="remove-line" data-remove="${safeKey}">Remove</button></div></div>
      <span class="line-price">${money(lineTotal(key,qty))}</span>
    </div>`;
  }).join("");
}

function setFilter(filter){
  state.filter = filter;
  document.querySelectorAll(".filter-tab").forEach(tab=>tab.classList.toggle("selected",tab.dataset.filter===filter));
  document.querySelectorAll(".main-nav a").forEach(link=>link.classList.toggle("active",link.dataset.navCategory===filter));
  renderProducts();
}
function openCart(){
  $("#overlay").classList.add("visible");
  $("#cartDrawer").classList.add("open");
  $("#cartDrawer").setAttribute("aria-hidden","false");
  document.body.style.overflow="hidden";
}
function closeCart(){
  $("#cartDrawer").classList.remove("open");
  $("#cartDrawer").setAttribute("aria-hidden","true");
  if(!$("#checkoutModal").classList.contains("open")){
    $("#overlay").classList.remove("visible");document.body.style.overflow="";
  }
}
function openCheckout(){
  closeCart();
  $("#overlay").classList.add("visible");
  $("#checkoutModal").classList.add("open");
  $("#checkoutModal").setAttribute("aria-hidden","false");
  document.body.style.overflow="hidden";
  $("#formMessage").textContent="";
}
function closeCheckout(){
  $("#checkoutModal").classList.remove("open");
  $("#checkoutModal").setAttribute("aria-hidden","true");
  $("#overlay").classList.remove("visible");document.body.style.overflow="";
}

productGrid.addEventListener("click",event=>{
  const wishButton=event.target.closest("[data-wish]");
  if(wishButton){ toggleWishlist(Number(wishButton.dataset.wish)); return; }
  const colorButton=event.target.closest("[data-color-product]");
  if(colorButton){
    state.selectedColors[colorButton.dataset.colorProduct]=colorButton.dataset.colorName;
    renderProducts();
    return;
  }
  const addButton=event.target.closest("[data-add]");if(addButton)addToCart(addButton.dataset.add);
});
$("#cartItems").addEventListener("click",event=>{
  const qtyButton=event.target.closest("[data-qty]");
  const removeButton=event.target.closest("[data-remove]");
  if(qtyButton)changeQuantity(qtyButton.dataset.qty,Number(qtyButton.dataset.delta));
  if(removeButton){delete state.cart[removeButton.dataset.remove];saveCart();renderCart();}
});
document.querySelectorAll(".filter-tab").forEach(button=>button.addEventListener("click",()=>setFilter(button.dataset.filter)));
document.querySelectorAll(".category-tile").forEach(button=>button.addEventListener("click",()=>{setFilter(button.dataset.category);$("#shop").scrollIntoView({behavior:"smooth"});}));
document.querySelectorAll("[data-nav-category]").forEach(link=>link.addEventListener("click",()=>{setFilter(link.dataset.navCategory);$("#menuToggle").setAttribute("aria-expanded","false");}));
document.querySelectorAll("[data-footer-filter]").forEach(link=>link.addEventListener("click",()=>setFilter(link.dataset.footerFilter)));
$("#searchInput").addEventListener("input",event=>{state.search=event.target.value.trim().toLowerCase();renderProducts();});
$("#sortSelect").addEventListener("change",event=>{state.sort=event.target.value;renderProducts();});
$("#resetFilters").addEventListener("click",()=>{state.search="";$("#searchInput").value="";$("#sortSelect").value="featured";state.sort="featured";setFilter("all");});
$("#openCart").addEventListener("click",openCart);
$("#closeCart").addEventListener("click",closeCart);
$("#continueShopping").addEventListener("click",()=>{closeCart();$("#shop").scrollIntoView({behavior:"smooth"});});
$("#checkoutButton").addEventListener("click",openCheckout);
$("#closeCheckout").addEventListener("click",closeCheckout);
$("#overlay").addEventListener("click",()=>{closeCart();closeCheckout();});
$("#menuToggle").addEventListener("click",()=>{
  const nav=document.querySelector(".main-nav");const open=nav.style.display==="flex";
  nav.style.display=open?"none":"flex";$("#menuToggle").setAttribute("aria-expanded",String(!open));
});
$(".search-toggle").addEventListener("click",()=>{$("#searchInput").focus();$("#shop").scrollIntoView({behavior:"smooth"});});
$("#checkoutForm").addEventListener("submit",async event=>{
  event.preventDefault();
  if(!catalogueLoaded){$("#formMessage").textContent="Products have not loaded yet. Please refresh the page and try again.";return;}
  if(cartQuantity()===0){$("#formMessage").textContent="Your bag is empty. Add an item before placing an order.";return;}
  const data=new FormData(event.currentTarget);
  const name=String(data.get("customerName")).trim();
  const phone=String(data.get("phone")).trim();
  const email=String(data.get("email")).trim();
  const address=String(data.get("address")).trim();
  const note=String(data.get("note")).trim();
  const paymentMethod=String(data.get("paymentMethod"));
  const items=Object.entries(state.cart).map(([key,qty])=>{const part=cartParts(key);return {id:part.id,quantity:qty,color:part.color};});
  const orderLines=Object.entries(state.cart).map(([key,qty])=>{const part=cartParts(key);const p=getProduct(part.id);if(!p)return null;return `• ${p.name}${part.color?` (${part.color})`:""} × ${qty} — ${money(lineTotal(key,qty))}`;}).filter(Boolean).join("\n");
  const message=`Hello Lushlyn! I would like to place an order.\n\n${orderLines}\n\nSubtotal: ${money(cartTotal())}\n\nName: ${name}\nCustomer phone: ${phone}\nEmail: ${email}\nDelivery address: ${address}${note?`\nNote: ${note}`:""}`;
  if(paymentMethod === "paystack"){
    const button=$("#placeOrderButton");
    button.disabled=true; button.textContent="Connecting to secure checkout…";
    try {
      const response=await fetch("/api/payments/initialize",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email,name,phone,address,note,items})});
      const result=await response.json();
      if(!response.ok || !result.authorization_url) throw new Error(result.message || "Could not start payment. Please try again.");
      window.location.href=result.authorization_url;
    } catch(error) {
      $("#formMessage").textContent=error.message || "Online checkout is not available right now. Please choose WhatsApp ordering.";
      button.disabled=false; button.innerHTML='Continue <span>↗</span>';
    }
    return;
  }
  if(!/^234\d{10}$/.test(WHATSAPP_NUMBER) || WHATSAPP_NUMBER === "2340000000000"){
    $("#formMessage").textContent="Your order details are ready, but Lushlyn’s WhatsApp number has not been set yet. Please update WHATSAPP_NUMBER in app.js before launch.";
    return;
  }
  window.open(`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`,"_blank","noopener,noreferrer");
  $("#formMessage").textContent="Your order message has been prepared. Please send it in WhatsApp to complete your request.";
});

document.addEventListener("keydown",event=>{if(event.key==="Escape"){closeCart();closeCheckout();}});
$("#year").textContent=new Date().getFullYear();
async function loadWishlist(){
  try {
    const response = await fetch("/api/account/wishlist");
    if(!response.ok){ signedIn=false; wishlistKeys=new Set(); renderProducts(); return; }
    const data = await response.json();
    signedIn = true;
    wishlistKeys = new Set(data.items.map(item => cartKey(item.productId, item.color)));
    renderProducts();
  } catch { signedIn=false; }
}
async function toggleWishlist(id){
  if(!signedIn){ window.location.href="account.html?next=index.html"; return; }
  const color = state.selectedColors[id] || "";
  const key = cartKey(id, color);
  const saved = wishlistKeys.has(key);
  const response = saved
    ? await fetch(`/api/account/wishlist?productId=${id}&color=${encodeURIComponent(color)}`, {method:"DELETE"})
    : await fetch("/api/account/wishlist", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({productId:id, color})});
  if(response.status === 401){ signedIn=false; window.location.href="account.html?next=index.html"; return; }
  if(!response.ok){ const data=await response.json().catch(()=>({})); alert(data.message || "Could not update your wishlist."); return; }
  if(saved) wishlistKeys.delete(key); else wishlistKeys.add(key);
  renderProducts();
}

async function loadProducts(){
  try {
    const response = await fetch("/api/products");
    if(!response.ok) throw new Error("products unavailable");
    products = await response.json();
  } catch {
    productGrid.innerHTML = '<p>Products could not be loaded. Please refresh the page.</p>';
    $("#checkoutButton").disabled = true;
    return;
  }
  catalogueLoaded = true;
  // If stock dropped since the bag was saved, bring the bag back within what is left.
  for(const key of Object.keys(state.cart)){
    const {id,color}=cartParts(key);
    const product = getProduct(id);
    if(!product){ delete state.cart[key]; continue; }
    const options=Array.isArray(product.colors)?product.colors:[];
    if((options.length && !color) || (color && !options.some(option=>option.name===color)) || (!options.length && color)){ delete state.cart[key]; continue; }
  }
  for(const product of products){
    const options=Array.isArray(product.colors)?product.colors:[];
    if(options.length){
      for(const option of options){ const key=cartKey(product.id,option.name); const available=Number(option.stock)||0; if(state.cart[key]>available){ if(available>0) state.cart[key]=available; else delete state.cart[key]; } }
    } else if(typeof product.stock === "number") {
      const key=cartKey(product.id); if(state.cart[key]>product.stock){ if(product.stock>0) state.cart[key]=product.stock; else delete state.cart[key]; }
    }
  }
  saveCart();
  renderProducts();
  renderCart();
  loadWishlist();
}
loadProducts();

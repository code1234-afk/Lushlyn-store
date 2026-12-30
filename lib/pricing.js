
// Line-total pricing, driven by each product's own pricing data.
export function lineTotal(product, quantity) {
  const pricing = product.pricing || {};
  const unit = Number(product.price);
  if (pricing.bulk && quantity >= pricing.bulk.minQty) return quantity * pricing.bulk.unitPrice;
  let remaining = quantity;
  let total = 0;
  const bundles = [...(pricing.bundles || [])].sort((a, b) => b.size - a.size);
  for (const bundle of bundles) {
    const packs = Math.floor(remaining / bundle.size);
    total += packs * bundle.price;
    remaining -= packs * bundle.size;
  }
  return total + remaining * unit;
}

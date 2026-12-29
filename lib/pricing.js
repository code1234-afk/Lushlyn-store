/* Line-total pricing. Same logic as lib/pricing.js on the server; both read product.pricing. */
(function (root) {
  function lineTotal(product, quantity) {
    var pricing = product.pricing || {};
    var unit = Number(product.price);
    if (pricing.bulk && quantity >= pricing.bulk.minQty) return quantity * pricing.bulk.unitPrice;
    var remaining = quantity;
    var total = 0;
    var bundles = (pricing.bundles || []).slice().sort(function (a, b) { return b.size - a.size; });
    for (var i = 0; i < bundles.length; i++) {
      var packs = Math.floor(remaining / bundles[i].size);
      total += packs * bundles[i].price;
      remaining -= packs * bundles[i].size;
    }
    return total + remaining * unit;
  }
  root.lushlynPricing = { lineTotal: lineTotal };
})(typeof self !== "undefined" ? self : globalThis);

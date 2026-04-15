const fs = require('fs');
let html = fs.readFileSync('./apex-store.html', 'utf8');
const vm = require('vm');

const scriptStart = html.lastIndexOf('<script>') + 8;
const scriptEnd   = html.lastIndexOf('</script>');
let script = html.slice(scriptStart, scriptEnd);

// The API + PRODUCTS block to inject at the very top of the script
const apiBlock = `
'use strict';

// ── API & DATA ────────────────────────────────────────────────────────────────
const API = 'http://localhost:3001/api';

// Products are fetched live from the backend — never hardcoded here.
let PRODUCTS = [];

async function fetchProducts() {
  try {
    const res = await fetch(API + '/products');
    if (!res.ok) throw new Error('Server returned ' + res.status);
    const data = await res.json();
    PRODUCTS = (data.products || []).map(p => ({
      ...p,
      original:   p.original_price || p.original || null,
      in_stock:   p.in_stock   === 1 || p.in_stock   === true,
      featured:   p.featured   === 1 || p.featured   === true,
      bestseller: p.bestseller === 1 || p.bestseller === true,
      imgs:  Array.isArray(p.imgs)  ? p.imgs  : (p.img ? [p.img] : ['https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=600&q=80']),
      sizes: Array.isArray(p.sizes) ? p.sizes : (p.sizes ? p.sizes.split(',').map(s => s.trim()) : ['One Size']),
      tags:  Array.isArray(p.tags)  ? p.tags  : []
    }));
    console.log('[APEX] Loaded', PRODUCTS.length, 'products from backend');
  } catch (e) {
    console.error('[APEX] fetchProducts failed:', e);
  }
}

`;

// Remove any existing 'use strict'; from the script (we add it in apiBlock)
script = script.replace(/^\s*'use strict';\s*/m, '');

// Prepend the API block
const newScript = apiBlock + script;

// Validate
try {
  new vm.Script(newScript);
  console.log('✅ Script valid');
  const newHtml = html.slice(0, scriptStart) + newScript + html.slice(scriptEnd);
  fs.writeFileSync('./apex-store.html', newHtml);
  console.log('✅ File saved —', Buffer.byteLength(newHtml), 'bytes');

  // Quick verification
  console.log('  fetchProducts:', newScript.includes('async function fetchProducts'));
  console.log('  async placeOrder:', newScript.includes('async function placeOrder'));
  console.log('  async init:', newScript.includes('async function init'));
  console.log('  await fetchProducts:', newScript.includes('await fetchProducts()'));
  console.log('  No old PRODUCTS=[:', !newScript.includes('const PRODUCTS = ['));
} catch(e) {
  console.log('❌ Syntax error:', e.message);
}

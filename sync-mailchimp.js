// Chic-chic.bg -> Mailchimp E-commerce (products sync)
// Usage:
//   SHARETRIBE_CLIENT_ID=... SHARETRIBE_CLIENT_SECRET=... \
//   MAILCHIMP_API_KEY=xxxxxxxx-us21 MAILCHIMP_LIST_ID=... \
//   node sync-mailchimp.js
const sdkLib = require('sharetribe-flex-integration-sdk');

const CONFIG = {
  clientId: process.env.SHARETRIBE_CLIENT_ID,
  clientSecret: process.env.SHARETRIBE_CLIENT_SECRET,
  mcApiKey: process.env.MAILCHIMP_API_KEY,
  mcListId: process.env.MAILCHIMP_LIST_ID,
  storeId: 'chic-chic-bg',
  storeName: 'Chic-Chic.bg',
  domain: 'chic-chic.bg',
  currency: 'EUR',
  siteUrl: 'https://chic-chic.bg',
  slug: 'obyava',
  fallbackBrand: 'Chic-Chic',
  imageVariant: 'w:1080;h:1080;fit:scale',
  concurrency: 5
};

const dc = (CONFIG.mcApiKey || '').split('-')[1];
const MC = `https://${dc}.api.mailchimp.com/3.0`;
const auth = 'Basic ' + Buffer.from('any:' + CONFIG.mcApiKey).toString('base64');

async function mc(method, path, body, attempt = 1) {
  const res = await fetch(MC + path, {
    method,
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  if (res.status === 429 && attempt < 5) {
    await new Promise(r => setTimeout(r, 2000 * attempt));
    return mc(method, path, body, attempt + 1);
  }
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const err = new Error(`${method} ${path} -> ${res.status} ${json.detail || json.title || text}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

const titleCase = s =>
  String(s).replace(/[-_]+/g, ' ').replace(/\b\p{L}/gu, c => c.toUpperCase());

async function ensureStore() {
  try {
    await mc('GET', `/ecommerce/stores/${CONFIG.storeId}?fields=id`);
  } catch (e) {
    if (e.status !== 404) throw e;
    await mc('POST', '/ecommerce/stores', {
      id: CONFIG.storeId,
      list_id: CONFIG.mcListId,
      name: CONFIG.storeName,
      domain: CONFIG.domain,
      currency_code: CONFIG.currency,
      platform: 'Sharetribe'
    });
    console.log('Created Mailchimp store', CONFIG.storeId);
  }
}

async function fetchAll(sdk) {
  const listings = [];
  const included = new Map();
  let page = 1;
  let totalPages = 1;
  do {
    const res = await sdk.listings.query({
      states: 'published',
      include: ['images', 'currentStock'],
      'fields.image': ['variants.feed'],
      'imageVariant.feed': CONFIG.imageVariant,
      perPage: 100,
      page
    });
    listings.push(...res.data.data);
    (res.data.included || []).forEach(r => included.set(`${r.type}:${r.id.uuid}`, r));
    totalPages = res.data.meta.totalPages;
    page += 1;
  } while (page <= totalPages);
  return { listings, included };
}

function toProduct(l, included) {
  const a = l.attributes;
  const pd = a.publicData || {};
  const rel = l.relationships || {};
  const imgs = ((rel.images && rel.images.data) || [])
    .map(i => included.get(`image:${i.id.uuid}`))
    .map(i => i && i.attributes.variants && i.attributes.variants.feed && i.attributes.variants.feed.url)
    .filter(Boolean);
  if (!imgs.length || !a.price) return null;

  let qty = 1;
  const stockRef = rel.currentStock && rel.currentStock.data;
  if (stockRef) {
    const st = included.get(`stock:${stockRef.id.uuid}`);
    if (st) qty = Math.max(0, st.attributes.quantity);
  }

  const id = l.id.uuid;
  const title = (a.title || '').trim().slice(0, 200) || 'Chic-Chic';
  const brandCode = pd.marki || pd.dizaierski_marki || pd.marki_chanti;
  const url = `${CONFIG.siteUrl}/l/${CONFIG.slug}/${id}`;
  const price = a.price.amount / 100;

  return {
    id,
    title,
    url,
    description: (a.description || title).slice(0, 4000),
    image_url: imgs[0],
    vendor: brandCode ? titleCase(brandCode) : CONFIG.fallbackBrand,
    type: pd.categoryLevel2 ? titleCase(pd.categoryLevel2) : '',
    variants: [{
      id,
      title,
      url,
      sku: id,
      price,
      inventory_quantity: qty,
      image_url: imgs[0]
    }]
  };
}

async function runPool(items, worker, size) {
  let i = 0;
  const results = { ok: 0, failed: 0 };
  const run = async () => {
    while (i < items.length) {
      const item = items[i++];
      try {
        await worker(item);
        results.ok += 1;
      } catch (e) {
        results.failed += 1;
        console.error('FAILED', e.message);
      }
    }
  };
  await Promise.all(Array.from({ length: size }, run));
  return results;
}

async function listStoreProducts() {
  const out = [];
  const count = 500;
  let offset = 0;
  for (;;) {
    const r = await mc(
      'GET',
      `/ecommerce/stores/${CONFIG.storeId}/products?count=${count}&offset=${offset}` +
      '&fields=products.id,products.variants.id,products.variants.title,products.variants.inventory_quantity,total_items'
    );
    out.push(...(r.products || []));
    offset += count;
    if (offset >= r.total_items) break;
  }
  return out;
}

(async () => {
  for (const k of ['clientId', 'clientSecret', 'mcApiKey', 'mcListId']) {
    if (!CONFIG[k]) throw new Error('Missing env var for ' + k);
  }
  if (!dc) throw new Error('MAILCHIMP_API_KEY must look like xxxxxxxx-us21');

  const sdk = sdkLib.createInstance({
    clientId: CONFIG.clientId,
    clientSecret: CONFIG.clientSecret
  });

  await ensureStore();

  const { listings, included } = await fetchAll(sdk);
  const products = listings.map(l => toProduct(l, included)).filter(Boolean);
  const liveIds = new Set(products.map(p => p.id));

  const up = await runPool(
    products,
    p => mc('PUT', `/ecommerce/stores/${CONFIG.storeId}/products/${p.id}`, p),
    CONFIG.concurrency
  );

  const existing = await listStoreProducts();
  const stale = [];
  existing.forEach(p => {
    if (liveIds.has(p.id)) return;
    (p.variants || []).forEach(v => {
      if (v.inventory_quantity > 0) stale.push({ pid: p.id, v });
    });
  });
  const zero = await runPool(
    stale,
    ({ pid, v }) => mc(
      'PUT',
      `/ecommerce/stores/${CONFIG.storeId}/products/${pid}/variants/${v.id}`,
      { id: v.id, title: v.title || pid, inventory_quantity: 0 }
    ),
    CONFIG.concurrency
  );

  console.log(`Published: ${listings.length}, synced: ${up.ok}, failed: ${up.failed}, skipped (no image/price): ${listings.length - products.length}`);
  console.log(`Set to out of stock: ${zero.ok}, failed: ${zero.failed}`);
})().catch(e => { console.error(e.message || e); process.exit(1); });
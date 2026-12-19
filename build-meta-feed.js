// Chic-chic.bg -> Meta catalog feed (CSV, UTF-8 with BOM)
// Usage:
//   npm install sharetribe-flex-integration-sdk
//   SHARETRIBE_CLIENT_ID=... SHARETRIBE_CLIENT_SECRET=... node build-meta-feed.js
const fs = require('fs');
const sdkLib = require('sharetribe-flex-integration-sdk');

const CONFIG = {
  clientId: process.env.SHARETRIBE_CLIENT_ID,
  clientSecret: process.env.SHARETRIBE_CLIENT_SECRET,
  siteUrl: 'https://chic-chic.bg',
  slug: 'obyava',
  fallbackBrand: 'Chic-Chic',
  outFile: 'meta-catalog.csv',
  missingFile: 'missing-labels.txt',
  imageVariant: 'w:1080;h:1080;fit:scale',
  utm: '' // e.g. '?utm_source=meta&utm_medium=catalog'
};

// Add or fix Bulgarian labels here. Unknown codes are listed in missing-labels.txt.
const LABELS = {
  condition: {
    'nov-etiketi': 'Нов с етикет',
    'novo-bez-etiketi': 'Ново без етикет',
    'mnogo-dobro': 'Много добро състояние',
    'dobro': 'Добро състояние',
    'zadovolitelno': 'Задоволително състояние'
  },
  category: {
    jeni: 'Жени', drehi: 'Дрехи', yaketa: 'Якета',
    aksesoari: 'Аксесоари', apreski: 'Апрески', belerinki: 'Балерини',
    bluzi: 'Блузи', boti: 'Боти', botushi: 'Ботуши', chanti: 'Чанти',
    chanti_doktorska: 'Чанти докторска', chanti_prez_ramo: 'Чанти през рамо',
    chanti_verijka: 'Чанти с верижка', clutch_chanti: 'Клъч чанти',
    dynki: 'Дънки', eleci: 'Елеци', elegantni_obuvki: 'Елегантни обувки',
    hobo_chanti: 'Хобо чанти', klasicheski_obuvki: 'Класически обувки',
    klinove: 'Клинове', kostiumi: 'Костюми', maje: 'Мъже',
    maratonki: 'Маратонки', mini_chanti: 'Мини чанти', obuvki: 'Обувки',
    obuvki_loafer: 'Обувки лоуфъри', obuvki_platforma: 'Обувки на платформа',
    obuvki_shirok_krak: 'Обувки с широк крак',
    oficialni_damski_chanti: 'Официални дамски чанти', palta: 'Палта',
    pantaloni: 'Панталони', patni_chanti: 'Пътни чанти', ploski: 'Плоски обувки',
    poli: 'Поли', puloveri: 'Пуловери', ranici: 'Раници', rizi: 'Ризи',
    rokli: 'Рокли', saka: 'Сака', sandali: 'Сандали', teniski: 'Тениски',
    tokcheta: 'Обувки на токчета', tote_chanti: 'Тоут чанти',
    'trench-shliferi': 'Шлифери'
  },
  color: {
    cheren: 'Черен', bejov: 'Бежов', bordo: 'Бордо', byal: 'Бял',
    champagne: 'Шампанско', cherven: 'Червен', ekru: 'Екрю', indigo: 'Индиго',
    jylt: 'Жълт', kafyav: 'Кафяв', kesteniav: 'Кестеняв', khaki: 'Каки',
    lilav: 'Лилав', meden: 'Меден', mnogo_cveten: 'Многоцветен',
    orange: 'Оранжев', pyasachen: 'Пясъчен', rozov: 'Розов', sin: 'Син',
    siv: 'Сив', srebyren: 'Сребрист', tymnosin: 'Тъмносин', zelen: 'Зелен',
    zlaten: 'Златист'
  }
};
const NEW_CONDITIONS = new Set(['nov-etiketi', 'novo-bez-etiketi']);

const missing = new Set();
const label = (group, code) => {
  if (!code) return '';
  const v = LABELS[group] && LABELS[group][code];
  if (v) return v;
  missing.add(`${group}: ${code}`);
  return String(code).replace(/[-_]+/g, ' ');
};
const titleCase = s =>
  String(s).replace(/[-_]+/g, ' ').replace(/\b\p{L}/gu, c => c.toUpperCase());

const csvCell = v => {
  const s = v == null ? '' : String(v).replace(/\r?\n+/g, ' ').trim();
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const COLUMNS = [
  'id', 'title', 'description', 'availability', 'condition', 'price',
  'link', 'image_link', 'additional_image_link', 'brand',
  'product_type', 'color', 'size'
];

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

function toRow(l, included) {
  const a = l.attributes;
  const pd = a.publicData || {};
  const rel = l.relationships || {};

  const imgs = ((rel.images && rel.images.data) || [])
    .map(i => included.get(`image:${i.id.uuid}`))
    .map(i => i && i.attributes.variants && i.attributes.variants.feed && i.attributes.variants.feed.url)
    .filter(Boolean);
  if (!imgs.length || !a.price) return null;

  let availability = 'in stock';
  const stockRef = rel.currentStock && rel.currentStock.data;
  if (stockRef) {
    const st = included.get(`stock:${stockRef.id.uuid}`);
    if (st && st.attributes.quantity <= 0) availability = 'out of stock';
  }

  const brandCode = pd.marki || pd.dizaierski_marki || pd.marki_chanti;
  const brand = brandCode ? titleCase(brandCode) : CONFIG.fallbackBrand;
  const title = (a.title || '').trim().slice(0, 200);
  const price = `${(a.price.amount / 100).toFixed(2)} ${a.price.currency}`;
  const category = [pd.categoryLevel1, pd.categoryLevel2, pd.categoryLevel3]
    .filter(Boolean).map(c => label('category', c)).join(' > ');

  return {
    id: l.id.uuid,
    title,
    description: `Състояние: ${label('condition', pd.condition)}. ${a.description || title}`.slice(0, 9999),
    availability,
    condition: NEW_CONDITIONS.has(pd.condition) ? 'new' : 'used',
    price,
    link: `${CONFIG.siteUrl}/l/${CONFIG.slug}/${l.id.uuid}${CONFIG.utm}`,
    image_link: imgs[0],
    additional_image_link: imgs.slice(1, 11).join(','),
    brand,
    product_type: category,
    color: pd.cvetove ? label('color', pd.cvetove) : '',
    size: pd.razmer ? String(pd.razmer).toUpperCase() : (pd.razmer_obuvki || '')
  };
}

(async () => {
  if (!CONFIG.clientId || !CONFIG.clientSecret) {
    throw new Error('Set SHARETRIBE_CLIENT_ID and SHARETRIBE_CLIENT_SECRET');
  }
  const sdk = sdkLib.createInstance({
    clientId: CONFIG.clientId,
    clientSecret: CONFIG.clientSecret
  });
  const { listings, included } = await fetchAll(sdk);
  const rows = listings.map(l => toRow(l, included)).filter(Boolean);

  const lines = [COLUMNS.join(',')].concat(
    rows.map(r => COLUMNS.map(c => csvCell(r[c])).join(','))
  );
  fs.writeFileSync(CONFIG.outFile, '\uFEFF' + lines.join('\r\n'), 'utf8');
  fs.writeFileSync(CONFIG.missingFile, [...missing].sort().join('\n'), 'utf8');
  console.log(`Published: ${listings.length}, written: ${rows.length}, skipped (no image/price): ${listings.length - rows.length}`);
  console.log(`Labels to translate: ${missing.size} (see ${CONFIG.missingFile})`);
})().catch(e => { console.error(e.message || e); process.exit(1); });

// aiboom-studio browser app. No frameworks, no build step; DOM is built with createElement/textContent only.

const SESSION = document.querySelector('meta[name="studio-session"]')?.content || '';
const SIGNUP_URL = 'https://aiboom.ai/?utm_source=github&utm_campaign=aiboom_studio';
const POLL_MS = 4000;

const I18N = {
  en: {
    btn_key: 'API Key & Gateway',
    theme_toggle: 'Toggle light or dark theme',
    theme_dark: 'Dark',
    theme_light: 'Light',
    cat_video: 'Video',
    cat_photo: 'Photo',
    cat_music: 'Music',
    cat_tools: 'Tools',
    search_label: 'Search models',
    search_ph: 'Search models',
    byok_title: 'Open provider standard',
    byok_desc: 'By default one aiboom.ai key unlocks 56+ models, with 45 free starter credits after sign-in and no card. You can also plug in your own BYOK adapter.',
    stage_title: 'Local studio',
    empty_title: 'Your renders will appear here',
    empty_step1: 'Get a free aiboom.ai key: 45 starter credits after sign-in, no card required.',
    empty_step2: 'Paste it in API Key & Gateway. It is stored only on this computer.',
    empty_step3: 'Pick a model, get a server quote, then confirm to generate. Files are saved to the local renders folder.',
    empty_signup: 'Get a free key',
    empty_connect: 'Connect key',
    empty_ready_title: 'Ready to generate',
    empty_ready_step: 'Pick a model on the left, describe the shot, get a server quote and confirm. Finished files are saved locally and play right here.',
    prompt_label: 'Prompt',
    prompt_ph: 'Describe the shot: subject, setting, light, camera movement',
    prompt_ph_tool: 'Optional notes for this tool',
    refs_label: 'Reference image URLs (https, one per line)',
    refs_label_required: 'Source image URL (https, required)',
    audio_label: 'Audio URL (https)',
    duration: 'Duration',
    resolution: 'Resolution',
    quote_head: 'Pre-run server quote',
    k_model: 'Model',
    k_params: 'Parameters',
    k_route: 'Gateway',
    k_cost: 'Exact price',
    btn_quote: 'Get server quote',
    btn_quoting: 'Requesting quote...',
    btn_confirm: 'Confirm & generate',
    btn_starting: 'Starting...',
    safety_title: 'Balance protection.',
    safety_body: 'Nothing is generated without a fresh server quote that you confirm. Changing the model or any parameter cancels the quote. The job status shows refunds reported by the provider.',
    m_title: 'Connect a generation gateway',
    m_desc: 'The studio stores keys on this computer with file permissions 0600. Each key is sent only to its configured gateway.',
    m_tab_aiboom: 'aiboom.ai',
    m_tab_custom: 'Custom BYOK',
    m_bonus_title: '45 free starter credits.',
    m_bonus_body: 'Sign in at aiboom.ai to get 45 credits with no card required. That covers about one short 720p video and one photo. One key unlocks 56+ video, photo, music and 4K upscale models.',
    m_signup: 'Open aiboom.ai and copy your MCP key',
    m_token_label: 'aiboom MCP token',
    m_verify_save: 'Verify & Save',
    m_disconnect: 'Disconnect',
    m_close: 'Close',
    m_byok_txt: 'Point the studio at a service that implements GET /catalog, POST /quote, POST /start and GET /status/:id, using public HTTPS or a loopback address for a local service.',
    m_endpoint: 'Endpoint URL',
    m_bearer: 'Bearer token (optional)',
    m_use_aiboom: 'Switch back to aiboom.ai',
    m_saved_key: 'Saved key: {hint}. Paste a new one to replace it.',
    m_no_key: 'No key saved yet.',
    m_saved_custom: 'Saved token: {hint}. Leave empty to keep it for the same endpoint.',
    m_verifying: 'Verifying...',
    toast_connected: 'aiboom.ai connected. Live catalog loaded.',
    toast_custom: 'Custom provider connected.',
    toast_disconnected: 'Key removed from this computer.',
    toast_switched: 'Switched to aiboom.ai.',
    toast_copied: 'Prompt copied.',
    toast_deleted: 'Render deleted.',
    toast_started: 'Generation started. It will appear in the gallery.',
    toast_done: 'Render finished and saved locally.',
    toast_failed: 'Generation failed.',
    local: 'Local',
    prov_preview: 'Preview catalog',
    prov_aiboom: 'aiboom.ai/mcp · {n} models',
    prov_custom: 'Custom BYOK · {n} models',
    prov_error: 'Gateway unavailable',
    preview_note: 'Preview catalog. Connect your aiboom.ai key to load the live catalog of 56+ models and exact prices.',
    no_models: 'No models match.',
    cr: 'cr',
    per5s: '/5s',
    unavailable: 'Unavailable',
    tracks: '{n} tracks',
    refs_up_to: 'up to {n} refs',
    refs_up_to_one: 'up to 1 ref',
    needs_image: 'needs a source image',
    seconds_short: 's',
    need_key: 'Connect an aiboom.ai key to get a real server quote.',
    need_model: 'Pick a model first.',
    need_prompt: 'Enter a prompt or add a reference image.',
    need_image: 'This tool needs a source image URL.',
    bad_url: 'Reference and audio URLs must start with https://',
    quote_valid: 'Quote valid for {t}',
    quote_ready: 'Quote ready. Confirm to generate.',
    quote_expired: 'Quote expired. Request a new one.',
    quote_invalidated: 'Parameters changed. Request a new quote.',
    quote_credits: '{n} cr',
    st_queued: 'Queued',
    st_processing: 'Processing',
    st_done: 'Done',
    st_failed: 'Failed',
    refunded: 'Credits refunded.',
    refund_pending: 'Refund pending.',
    download_failed: 'Saved remotely only: {msg}',
    open_source: 'Open result',
    act_copy: 'Copy prompt',
    act_download: 'Download',
    act_delete: 'Delete',
    act_retry: 'Retry download',
    confirm_delete: 'Delete this render and its local files?',
    no_prompt: 'No prompt',
    poll_error: 'Status check failed, retrying...',
  },
  ru: {
    btn_key: 'Ключ и шлюз',
    theme_toggle: 'Переключить светлую или тёмную тему',
    theme_dark: 'Тёмная',
    theme_light: 'Светлая',
    cat_video: 'Видео',
    cat_photo: 'Фото',
    cat_music: 'Музыка',
    cat_tools: 'Утилиты',
    search_label: 'Поиск моделей',
    search_ph: 'Поиск моделей',
    byok_title: 'Открытый стандарт провайдеров',
    byok_desc: 'По умолчанию один ключ aiboom.ai открывает 56+ моделей и 45 бесплатных стартовых кредитов после входа, без карты. Можно подключить свой BYOK-адаптер.',
    stage_title: 'Локальная студия',
    empty_title: 'Здесь появятся ваши работы',
    empty_step1: 'Получите бесплатный ключ aiboom.ai: 45 стартовых кредитов после входа, карта не нужна.',
    empty_step2: 'Вставьте его в «Ключ и шлюз». Он хранится только на этом компьютере.',
    empty_step3: 'Выберите модель, получите смету сервера и подтвердите запуск. Файлы сохраняются в локальную папку renders.',
    empty_signup: 'Получить ключ бесплатно',
    empty_connect: 'Подключить ключ',
    empty_ready_title: 'Всё готово к генерации',
    empty_ready_step: 'Выберите модель слева, опишите кадр, получите смету и подтвердите. Готовые файлы сохраняются локально и играют прямо здесь.',
    prompt_label: 'Промпт',
    prompt_ph: 'Опишите кадр: объект, место, свет, движение камеры',
    prompt_ph_tool: 'Необязательные пожелания для инструмента',
    refs_label: 'Ссылки на фото-референсы (https, по одной в строке)',
    refs_label_required: 'Ссылка на исходное фото (https, обязательно)',
    audio_label: 'Ссылка на аудио (https)',
    duration: 'Длительность',
    resolution: 'Разрешение',
    quote_head: 'Смета сервера перед запуском',
    k_model: 'Модель',
    k_params: 'Параметры',
    k_route: 'Шлюз',
    k_cost: 'Точная цена',
    btn_quote: 'Получить смету',
    btn_quoting: 'Запрашиваю смету...',
    btn_confirm: 'Подтвердить и запустить',
    btn_starting: 'Запускаю...',
    safety_title: 'Защита баланса.',
    safety_body: 'Без свежей сметы сервера, которую вы подтвердили, генерация не запускается. Смена модели или любого параметра отменяет смету. Статус работы показывает возвраты, подтверждённые провайдером.',
    m_title: 'Подключение шлюза генерации',
    m_desc: 'Студия хранит ключи на этом компьютере с правами 0600. Каждый ключ передаётся только настроенному для него шлюзу.',
    m_tab_aiboom: 'aiboom.ai',
    m_tab_custom: 'Свой BYOK',
    m_bonus_title: '45 бесплатных стартовых кредитов.',
    m_bonus_body: 'Войдите на aiboom.ai и получите 45 кредитов без привязки карты. Этого хватает примерно на одно короткое видео 720p и одно фото. Один ключ открывает 56+ моделей видео, фото, музыки и апскейла 4K.',
    m_signup: 'Открыть aiboom.ai и скопировать MCP-ключ',
    m_token_label: 'MCP-токен aiboom',
    m_verify_save: 'Проверить и сохранить',
    m_disconnect: 'Отключить',
    m_close: 'Закрыть',
    m_byok_txt: 'Подключите сервис с методами GET /catalog, POST /quote, POST /start и GET /status/:id, по публичному HTTPS-адресу или адресу loopback для локального сервиса.',
    m_endpoint: 'Адрес (endpoint)',
    m_bearer: 'Bearer-токен (необязательно)',
    m_use_aiboom: 'Вернуться на aiboom.ai',
    m_saved_key: 'Сохранён ключ: {hint}. Вставьте новый, чтобы заменить.',
    m_no_key: 'Ключ ещё не сохранён.',
    m_saved_custom: 'Сохранён токен: {hint}. Оставьте поле пустым, чтобы сохранить ключ для того же адреса.',
    m_verifying: 'Проверяю...',
    toast_connected: 'aiboom.ai подключён, живой каталог загружен.',
    toast_custom: 'Свой провайдер подключён.',
    toast_disconnected: 'Ключ удалён с этого компьютера.',
    toast_switched: 'Переключено на aiboom.ai.',
    toast_copied: 'Промпт скопирован.',
    toast_deleted: 'Работа удалена.',
    toast_started: 'Генерация запущена и появится в галерее.',
    toast_done: 'Готово, файл сохранён локально.',
    toast_failed: 'Генерация не удалась.',
    local: 'Локально',
    prov_preview: 'Предпросмотр каталога',
    prov_aiboom: 'aiboom.ai/mcp · {n} моделей',
    prov_custom: 'Свой BYOK · {n} моделей',
    prov_error: 'Шлюз недоступен',
    preview_note: 'Предпросмотр каталога. Подключите ключ aiboom.ai, чтобы загрузить живой каталог 56+ моделей и точные цены.',
    no_models: 'Ничего не найдено.',
    cr: 'кр.',
    per5s: '/5с',
    unavailable: 'Недоступна',
    tracks: '{n} трека',
    refs_up_to: 'до {n} реф.',
    refs_up_to_one: 'до 1 реф.',
    needs_image: 'нужно исходное фото',
    seconds_short: 'с',
    need_key: 'Подключите ключ aiboom.ai, чтобы получить реальную смету сервера.',
    need_model: 'Сначала выберите модель.',
    need_prompt: 'Введите промпт или добавьте фото-референс.',
    need_image: 'Этому инструменту нужна ссылка на исходное фото.',
    bad_url: 'Ссылки на референсы и аудио должны начинаться с https://',
    quote_valid: 'Смета действует ещё {t}',
    quote_ready: 'Смета готова. Подтвердите запуск.',
    quote_expired: 'Смета истекла. Запросите новую.',
    quote_invalidated: 'Параметры изменились. Запросите новую смету.',
    quote_credits: '{n} кр.',
    st_queued: 'В очереди',
    st_processing: 'Генерируется',
    st_done: 'Готово',
    st_failed: 'Ошибка',
    refunded: 'Кредиты возвращены.',
    refund_pending: 'Возврат в обработке.',
    download_failed: 'Сохранено только на сервере: {msg}',
    open_source: 'Открыть результат',
    act_copy: 'Копировать промпт',
    act_download: 'Скачать',
    act_delete: 'Удалить',
    act_retry: 'Скачать снова',
    confirm_delete: 'Удалить эту работу и её локальные файлы?',
    no_prompt: 'Без промпта',
    poll_error: 'Не удалось проверить статус, повторяю...',
  },
};

// ----------------------------------------------------------------- helpers

const $ = (id) => document.getElementById(id);

function storageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storageSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private mode: ignore
  }
}

function detectLang() {
  const saved = storageGet('aiboom-studio.lang');
  if (saved === 'en' || saved === 'ru') return saved;
  return (navigator.language || '').toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

function detectTheme() {
  const saved = storageGet('aiboom-studio.theme');
  return saved === 'dark' ? 'dark' : 'light';
}

const state = {
  lang: detectLang(),
  theme: detectTheme(),
  config: null,
  catalog: null,
  catalogError: null,
  preview: true,
  category: 'video',
  search: '',
  model: null,
  aspect: null,
  seconds: null,
  resolution: null,
  quote: null,
  quoteTimer: null,
  quoting: false,
  starting: false,
  history: [],
  polls: new Map(),
  modalTab: 'aiboom',
};

function t(key, vars) {
  let s = I18N[state.lang]?.[key] ?? I18N.en[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

/** Element factory that never interprets strings as HTML. */
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

let toastTimer = null;
function toast(message) {
  const node = $('toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 2800);
}

function setMsg(id, message, kind = '') {
  const node = $(id);
  node.textContent = message || '';
  node.className = `quote-msg${kind ? ` ${kind}` : ''}`;
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'X-Studio-Session': SESSION };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    credentials: 'same-origin',
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error(data?.error?.message || `HTTP ${res.status}`);
    err.code = data?.error?.code;
    err.status = res.status;
    throw err;
  }
  return data;
}

function isHttpsUrl(value) {
  try {
    const url = new URL(value);
    return typeof value === 'string' && url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function parseUrlLines(text) {
  return String(text || '')
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// -------------------------------------------------------------- i18n/theme

function applyI18n() {
  document.documentElement.lang = state.lang;
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) node.placeholder = t(node.dataset.i18nPlaceholder);
  for (const node of document.querySelectorAll('[data-i18n-aria]')) node.setAttribute('aria-label', t(node.dataset.i18nAria));
  for (const btn of document.querySelectorAll('#langToggle .seg-btn')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.lang === state.lang));
  }
  $('themeLabel').textContent = state.theme === 'dark' ? t('theme_light') : t('theme_dark');
}

function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  $('themeLabel').textContent = state.theme === 'dark' ? t('theme_light') : t('theme_dark');
}

function rerenderAll() {
  applyI18n();
  renderHeader();
  renderModelList();
  renderComposer();
  renderInspector();
  renderGallery();
}

// ------------------------------------------------------------------ models

function modelsFor(category) {
  const m = state.catalog?.models || {};
  const all = Array.isArray(m.all) ? m.all : [];
  const tools = [...(m.tools || []), ...(m.dubbing || []).map((d) => ({ ...d, isDubbing: true }))];
  const toolIds = new Set(tools.map((x) => x.id));
  let list;
  if (category === 'tools') {
    const seen = new Set();
    list = tools.filter((x) => (seen.has(x.id) ? false : seen.add(x.id)));
  } else {
    const kind = { video: 'video', photo: 'image', music: 'audio' }[category];
    list = all.filter((x) => x.kind === kind && !x.needsImage && !toolIds.has(x.id));
  }
  const q = state.search.trim().toLowerCase();
  if (q) list = list.filter((x) => `${x.name || ''} ${x.id}`.toLowerCase().includes(q));
  return list;
}

function findModel(id) {
  const m = state.catalog?.models || {};
  for (const list of [m.all, m.tools, m.dubbing]) {
    const found = (list || []).find((x) => x.id === id);
    if (found) return found;
  }
  return null;
}

function modelCredits(model, resolution) {
  if (!model) return null;
  if (model.kind === 'video') {
    const res = resolution || model.defaultResolution;
    const rc = model.resolutionCredits && res ? model.resolutionCredits[res] : undefined;
    return Number.isFinite(rc) ? rc : Number.isFinite(model.creditsPer5s) ? model.creditsPer5s : null;
  }
  return Number.isFinite(model.credits) ? model.credits : null;
}

function creditBadge(model) {
  const n = modelCredits(model);
  if (n === null) return null;
  return model.kind === 'video' ? `${n} ${t('cr')}${t('per5s')}` : `${n} ${t('cr')}`;
}

function durationOptions(model) {
  if (!model) return [];
  const r = model.durationRange;
  if (r && Number.isFinite(r.min) && Number.isFinite(r.max) && r.max >= r.min) {
    const step = Number.isFinite(r.step) && r.step > 0 ? r.step : 1;
    const out = [];
    for (let s = r.min; s <= r.max && out.length < 60; s += step) out.push(Math.round(s));
    return out;
  }
  return Array.isArray(model.durations) ? model.durations.filter((d) => Number.isFinite(d)) : [];
}

function supportsAudio(model) {
  return Boolean(model && (
    /^seedance[_-]?2\.?5/i.test(model.id) || model.maxAudioRefs > 0 || model.audioRefs === true ||
    model.supportsAudio === true || model.acceptsAudio === true || model.isDubbing
  ));
}

function supportsImages(model) {
  return Boolean(model && (model.needsImage || model.maxRefs > 0));
}

function modelSub(model) {
  const parts = [];
  if (model.available === false) return t('unavailable');
  if (model.kind === 'video') {
    if (Array.isArray(model.resolutions) && model.resolutions.length) parts.push(model.resolutions.join(' / '));
    const d = durationOptions(model);
    if (d.length) parts.push(d.length > 2 ? `${d[0]}-${d[d.length - 1]}${t('seconds_short')}` : d.map((x) => `${x}${t('seconds_short')}`).join(' / '));
  } else if (model.kind === 'audio') {
    if (Number.isFinite(model.tracksPerRun)) parts.push(t('tracks', { n: model.tracksPerRun }));
    if (model.badge) parts.push(String(model.badge));
  } else {
    if (model.quality) parts.push(String(model.quality).toUpperCase());
    if (Array.isArray(model.aspects) && model.aspects.length) parts.push(model.aspects.slice(0, 3).join(' '));
  }
  if (model.needsImage) parts.push(t('needs_image'));
  else if (model.maxRefs > 0 && model.kind !== 'audio') {
    parts.push(model.maxRefs === 1 ? t('refs_up_to_one') : t('refs_up_to', { n: model.maxRefs }));
  }
  return parts.join(' · ');
}

function selectModel(model) {
  state.model = model;
  state.aspect = Array.isArray(model?.aspects) && model.aspects.length ? model.aspects[0] : null;
  const durations = durationOptions(model);
  state.seconds = model?.kind === 'video' && durations.length ? durations[0] : null;
  const resolutions = Array.isArray(model?.resolutions) ? model.resolutions : [];
  state.resolution = model?.defaultResolution && resolutions.includes(model.defaultResolution) ? model.defaultResolution : resolutions[0] || null;
  invalidateQuote(false);
  renderModelList();
  renderComposer();
  renderInspector();
}

function ensureSelection() {
  const list = modelsFor(state.category);
  if (state.model && list.some((m) => m.id === state.model.id)) {
    state.model = findModel(state.model.id) || state.model;
    return;
  }
  const first = list.find((m) => m.available !== false) || null;
  if (first) selectModel(first);
  else {
    state.model = null;
    invalidateQuote(false);
  }
}

// ------------------------------------------------------------------ render

function renderHeader() {
  const host = location.host;
  $('localLabel').textContent = `${t('local')} · ${host}`;
  $('brandTag').textContent = `MIT · ${host}`;
  const dot = $('providerDot');
  const label = $('providerLabel');
  const counts = state.catalog?.models?.counts;
  const n = counts ? counts.available ?? 0 : 0;
  if (state.catalogError) {
    dot.className = 'dot dot-rec';
    label.textContent = t('prov_error');
  } else if (state.config?.provider === 'custom') {
    dot.className = 'dot dot-ok';
    label.textContent = t('prov_custom', { n });
  } else if (state.preview) {
    dot.className = 'dot dot-idle';
    label.textContent = t('prov_preview');
  } else {
    dot.className = 'dot dot-ok';
    label.textContent = t('prov_aiboom', { n });
  }
  $('qRoute').textContent = state.config?.provider === 'custom' ? 'Custom BYOK' : 'aiboom.ai/mcp';
  if (state.config?.rendersDir) $('rendersPath').textContent = state.config.rendersDir;
}

function renderModelList() {
  for (const tab of document.querySelectorAll('#catTabs .tab')) {
    const active = tab.dataset.cat === state.category;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  }
  const note = $('previewNote');
  if (state.catalogError) {
    note.hidden = false;
    note.textContent = state.catalogError;
  } else if (state.preview) {
    note.hidden = false;
    note.textContent = t('preview_note');
  } else {
    note.hidden = true;
  }

  const list = modelsFor(state.category);
  const container = $('modelList');
  container.replaceChildren();
  if (list.length === 0) {
    container.append(el('p', { class: 'model-empty', text: t('no_models') }));
    return;
  }
  for (const model of list) {
    const badge = creditBadge(model);
    const btn = el(
      'button',
      {
        type: 'button',
        class: `model${state.model?.id === model.id ? ' active' : ''}`,
        'aria-pressed': String(state.model?.id === model.id),
        disabled: model.available === false,
        onclick: () => selectModel(model),
      },
      [
        el('div', { class: 'model-row' }, [
          el('span', { class: 'model-name', text: model.name || model.id, title: model.name || model.id }),
          badge ? el('span', { class: 'model-price tabular', text: badge }) : null,
        ]),
        el('div', { class: 'model-sub', text: modelSub(model) }),
      ],
    );
    container.append(btn);
  }
}

function renderComposer() {
  const model = state.model;
  const chips = $('aspectChips');
  chips.replaceChildren();
  for (const aspect of Array.isArray(model?.aspects) ? model.aspects : []) {
    chips.append(
      el('button', {
        type: 'button',
        class: 'chip',
        'aria-pressed': String(state.aspect === aspect),
        text: aspect,
        onclick: () => {
          if (state.aspect === aspect) return;
          state.aspect = aspect;
          invalidateQuote(true);
          renderComposer();
          renderInspector();
        },
      }),
    );
  }

  const durations = model?.kind === 'video' ? durationOptions(model) : [];
  const durationSel = $('duration');
  $('durationWrap').hidden = durations.length === 0;
  durationSel.replaceChildren(...durations.map((d) => el('option', { value: String(d), text: `${d}${t('seconds_short')}` })));
  if (state.seconds !== null) durationSel.value = String(state.seconds);

  const resolutions = Array.isArray(model?.resolutions) ? model.resolutions : [];
  const resSel = $('resolution');
  $('resolutionWrap').hidden = resolutions.length === 0;
  resSel.replaceChildren(
    ...resolutions.map((r) => {
      const c = model?.resolutionCredits?.[r];
      return el('option', { value: r, text: Number.isFinite(c) ? `${r} · ${c} ${t('cr')}` : r });
    }),
  );
  if (state.resolution) resSel.value = state.resolution;

  $('refsBox').hidden = !supportsImages(model);
  $('refsLabel').textContent = model?.needsImage ? t('refs_label_required') : t('refs_label');
  $('audioBox').hidden = !supportsAudio(model);
  $('prompt').placeholder = model?.needsImage ? t('prompt_ph_tool') : t('prompt_ph');

  const label = model ? [model.id, state.resolution, state.seconds ? `${state.seconds}s` : null, state.aspect].filter(Boolean).join(' · ') : '';
  $('selectedLabel').textContent = label;
}

function paramsText() {
  const parts = [state.resolution, state.seconds ? `${state.seconds}${t('seconds_short')}` : null, state.aspect].filter(Boolean);
  return parts.length ? parts.join(' · ') : '-';
}

function renderInspector() {
  const model = state.model;
  $('qModel').textContent = model ? model.name || model.id : '-';
  $('qParams').textContent = model ? paramsText() : '-';
  const quote = state.quote;
  if (quote) {
    $('qCost').textContent = t('quote_credits', { n: quote.credits });
  } else {
    const est = modelCredits(model, state.resolution);
    $('qCost').textContent = '-';
    $('qCost').title = est !== null ? `~${est}` : '';
  }
  const btnQuote = $('btnQuote');
  btnQuote.disabled = !model || state.quoting || model.available === false;
  btnQuote.textContent = state.quoting ? t('btn_quoting') : t('btn_quote');
  const btnStart = $('btnStart');
  btnStart.disabled = !quote || state.starting;
  btnStart.querySelector('[data-i18n]').textContent = state.starting ? t('btn_starting') : t('btn_confirm');
  updateExpiry();
}

function statusLabel(status) {
  return t(`st_${status}`) || status;
}

function renderFiles(entry) {
  if (!Array.isArray(entry.files)) return [];
  return entry.files.filter((file) => typeof file?.filename === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}\.(mp4|webm|png|jpe?g|webp|mp3|wav)$/.test(file.filename));
}

function renderMedia(entry, files) {
  const kind = files[0]?.kind || (entry.kind === 'audio' ? 'audio' : entry.kind === 'image' ? 'image' : 'video');
  const box = el('div', { class: `tile-media kind-${kind}` });
  const badgeParts = [entry.modelName || entry.modelId || '', entry.resolution, entry.seconds ? `${entry.seconds}${t('seconds_short')}` : null];
  if (entry.status !== 'done') badgeParts.push(statusLabel(entry.status));
  box.append(el('span', { class: 'tile-badge', text: badgeParts.filter(Boolean).join(' · ') }));

  if (entry.status === 'done' && files.length) {
    if (kind === 'video') {
      box.append(el('video', { src: '/renders/' + files[0].filename, controls: true, preload: 'metadata', playsinline: true }));
    } else if (kind === 'image') {
      box.append(el('img', { src: '/renders/' + files[0].filename, alt: entry.prompt || entry.modelId || '', loading: 'lazy' }));
    } else {
      files.forEach((f, i) => {
        const title = entry.tracks?.[i]?.title;
        if (title) box.append(el('span', { class: 'track-title', text: title }));
        box.append(el('audio', { src: '/renders/' + f.filename, controls: true, preload: 'none' }));
      });
    }
    return box;
  }

  const status = el('div', { class: 'tile-status' });
  if (entry.status === 'queued' || entry.status === 'processing') {
    status.append(el('span', { class: 'spinner', 'aria-hidden': 'true' }));
    status.append(el('span', { text: statusLabel(entry.status) }));
    if (entry.stage) status.append(el('small', { text: entry.stage }));
    if (entry.pollError) status.append(el('small', { text: t('poll_error') }));
  } else if (entry.status === 'failed') {
    status.append(el('span', { text: statusLabel('failed') }));
    if (entry.error) status.append(el('small', { text: entry.error }));
    if (entry.refunded) status.append(el('small', { text: t('refunded') }));
    else if (entry.refundPending) status.append(el('small', { text: t('refund_pending') }));
  } else if (entry.status === 'done') {
    status.append(el('span', { text: statusLabel('done') }));
    if (entry.downloadError) status.append(el('small', { text: t('download_failed', { msg: entry.downloadError }) }));
    const remote = Array.isArray(entry.remoteUrls) && entry.remoteUrls.find(isHttpsUrl);
    if (remote) status.append(el('a', { href: remote, target: '_blank', rel: 'noopener noreferrer', text: t('open_source') }));
  }
  box.append(status);
  return box;
}

function renderTile(entry) {
  const files = renderFiles(entry);
  const actions = el('div', { class: 'tile-actions' });
  if (entry.prompt) {
    actions.append(
      el('button', {
        type: 'button',
        class: 'tile-btn',
        text: t('act_copy'),
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(entry.prompt);
            toast(t('toast_copied'));
          } catch {
            toast(entry.prompt.slice(0, 120));
          }
        },
      }),
    );
  }
  for (const f of files) {
    actions.append(el('a', { class: 'tile-btn', href: '/renders/' + f.filename, download: f.filename, text: files.length > 1 ? `${t('act_download')} ${files.indexOf(f) + 1}` : t('act_download') }));
  }
  if (entry.status === 'done' && files.length === 0) {
    actions.append(el('button', { type: 'button', class: 'tile-btn', text: t('act_retry'), onclick: () => pollJob(entry.jobId, true) }));
  }
  actions.append(
    el('button', {
      type: 'button',
      class: 'tile-btn danger',
      text: t('act_delete'),
      onclick: () => deleteEntry(entry.jobId),
    }),
  );
  return el('article', { class: 'tile', dataset: { job: entry.jobId } }, [
    renderMedia(entry, files),
    el('div', { class: 'tile-meta' }, [
      el('p', { class: 'tile-caption', text: entry.prompt || t('no_prompt'), title: entry.prompt || '' }),
      actions,
    ]),
  ]);
}

function renderGallery() {
  const gallery = $('gallery');
  gallery.replaceChildren(...state.history.map(renderTile));
  const empty = $('emptyState');
  empty.hidden = state.history.length > 0;
  const connected = state.config && (state.config.provider === 'custom' ? Boolean(state.config.customEndpoint) : state.config.hasAiboomToken);
  if (!empty.hidden) {
    empty.querySelector('.empty-title').textContent = connected ? t('empty_ready_title') : t('empty_title');
    const steps = empty.querySelector('.empty-steps');
    if (connected) steps.replaceChildren(el('li', { text: t('empty_ready_step') }));
    else steps.replaceChildren(el('li', { text: t('empty_step1') }), el('li', { text: t('empty_step2') }), el('li', { text: t('empty_step3') }));
    empty.querySelector('.empty-actions').hidden = Boolean(connected);
  }
}

// ------------------------------------------------------------------- quote

function paramsSignature() {
  return JSON.stringify({
    provider: state.config?.provider,
    modelId: state.model?.id ?? null,
    seconds: state.seconds,
    aspect: state.aspect,
    resolution: state.resolution,
    imageUrls: supportsImages(state.model) ? parseUrlLines($('imageUrls').value) : [],
    audioUrl: supportsAudio(state.model) ? $('audioUrl').value.trim() : '',
  });
}

function invalidateQuote(showNotice) {
  const had = Boolean(state.quote);
  state.quote = null;
  clearInterval(state.quoteTimer);
  state.quoteTimer = null;
  if (had && showNotice) setMsg('qMsg', t('quote_invalidated'));
  else if (!showNotice) setMsg('qMsg', '');
  renderInspector();
}

function formatRemaining(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function updateExpiry() {
  const node = $('qExpiry');
  const quote = state.quote;
  if (!quote || !quote.expiresAt) {
    node.textContent = '';
    return;
  }
  const left = quote.expiresAt - Date.now();
  if (left <= 0) {
    state.quote = null;
    clearInterval(state.quoteTimer);
    state.quoteTimer = null;
    node.textContent = '';
    setMsg('qMsg', t('quote_expired'), 'error');
    renderInspector();
    return;
  }
  node.textContent = t('quote_valid', { t: formatRemaining(left) });
}

function isConnected() {
  if (!state.config) return false;
  if (state.config.provider === 'custom') return Boolean(state.config.customEndpoint);
  return Boolean(state.config.hasAiboomToken) && !state.preview;
}

async function requestQuote() {
  const model = state.model;
  if (!model) return setMsg('qMsg', t('need_model'), 'error');
  if (!isConnected()) {
    setMsg('qMsg', t('need_key'), 'error');
    openModal('aiboom');
    return;
  }
  const params = { modelId: model.id };
  if (state.seconds !== null && model.kind === 'video') params.seconds = state.seconds;
  if (state.aspect) params.aspect = state.aspect;
  if (state.resolution) params.resolution = state.resolution;
  const sig = paramsSignature();
  state.quoting = true;
  setMsg('qMsg', '');
  renderInspector();
  try {
    const q = await api('/api/quote', { method: 'POST', body: params });
    if (sig !== paramsSignature()) return;
    if (!q || typeof q.quoteToken !== 'string' || !q.quoteToken) throw new Error('The server did not return a quote token');
    const expiresInSec = Number(q.expiresInSec);
    state.quote = {
      ...q,
      sig,
      expiresAt: Number.isFinite(expiresInSec) && expiresInSec > 0 ? Date.now() + expiresInSec * 1000 : null,
    };
    clearInterval(state.quoteTimer);
    if (state.quote.expiresAt) state.quoteTimer = setInterval(updateExpiry, 1000);
    setMsg('qMsg', t('quote_ready'), 'ok');
  } catch (err) {
    setMsg('qMsg', err.message, 'error');
  } finally {
    state.quoting = false;
    renderInspector();
  }
}

async function startGeneration() {
  const quote = state.quote;
  const model = state.model;
  if (!quote || !model) return;
  if (quote.sig !== paramsSignature() || (quote.expiresAt && quote.expiresAt <= Date.now())) {
    invalidateQuote(true);
    return;
  }
  const prompt = $('prompt').value.trim();
  const imageUrls = supportsImages(model) ? parseUrlLines($('imageUrls').value) : [];
  const audio = supportsAudio(model) ? $('audioUrl').value.trim() : '';
  const audioUrls = audio ? [audio] : [];
  if ([...imageUrls, ...audioUrls].some((u) => !isHttpsUrl(u))) return setMsg('qMsg', t('bad_url'), 'error');
  if (model.needsImage && imageUrls.length === 0) return setMsg('qMsg', t('need_image'), 'error');
  if (!prompt && imageUrls.length === 0) return setMsg('qMsg', t('need_prompt'), 'error');

  // A quote token is single-use: drop it before the request so it cannot be replayed from the UI.
  state.quote = null;
  clearInterval(state.quoteTimer);
  state.starting = true;
  renderInspector();
  try {
    const result = await api('/api/start', {
      method: 'POST',
      body: {
        quoteToken: quote.quoteToken,
        prompt,
        imageUrls,
        audioUrls,
        meta: {
          modelId: model.id,
          modelName: quote.name || model.name,
          kind: quote.kind || model.kind,
          aspect: quote.aspect || state.aspect || undefined,
          seconds: Number.isFinite(quote.seconds) ? quote.seconds : state.seconds ?? undefined,
          resolution: quote.resolution || state.resolution || undefined,
        },
      },
    });
    upsertLocal(result.entry);
    renderGallery();
    setMsg('qMsg', '');
    toast(t('toast_started'));
    schedulePoll(result.entry.jobId, 1500);
  } catch (err) {
    setMsg('qMsg', err.message, 'error');
  } finally {
    state.starting = false;
    renderInspector();
  }
}

// ----------------------------------------------------------------- polling

function upsertLocal(entry) {
  if (!entry?.jobId) return;
  const idx = state.history.findIndex((e) => e.jobId === entry.jobId);
  if (idx >= 0) state.history[idx] = { ...state.history[idx], ...entry };
  else state.history.unshift(entry);
}

function schedulePoll(jobId, delay = POLL_MS) {
  clearTimeout(state.polls.get(jobId)?.timer);
  const info = state.polls.get(jobId) || { errors: 0 };
  info.timer = setTimeout(() => pollJob(jobId), delay);
  state.polls.set(jobId, info);
}

async function pollJob(jobId, manual = false) {
  const info = state.polls.get(jobId) || { errors: 0 };
  try {
    const data = await api(`/api/jobs/${encodeURIComponent(jobId)}`);
    info.errors = 0;
    const entry = { ...data.entry, pollError: false };
    upsertLocal(entry);
    renderGallery();
    if (entry.status === 'done' && entry.files?.length) {
      state.polls.delete(jobId);
      toast(t('toast_done'));
      return;
    }
    if (entry.status === 'failed') {
      state.polls.delete(jobId);
      toast(entry.error ? `${t('toast_failed')} ${entry.error}` : t('toast_failed'));
      return;
    }
    if (entry.status === 'done' && !manual) {
      state.polls.delete(jobId);
      return;
    }
    if (entry.status !== 'done') {
      state.polls.set(jobId, info);
      schedulePoll(jobId);
    }
  } catch (err) {
    info.errors += 1;
    const existing = state.history.find((e) => e.jobId === jobId);
    if (existing) {
      existing.pollError = true;
      renderGallery();
    }
    if (err.status === 400 || err.status === 401 || info.errors > 20) {
      state.polls.delete(jobId);
      if (manual || info.errors > 20) toast(err.message);
      return;
    }
    state.polls.set(jobId, info);
    schedulePoll(jobId, Math.min(POLL_MS * 2 ** Math.min(info.errors, 4), 60000));
  }
}

async function loadHistory() {
  try {
    const data = await api('/api/history');
    state.history = Array.isArray(data.items) ? data.items : [];
  } catch {
    state.history = [];
  }
  renderGallery();
  for (const entry of state.history) {
    if ((entry.status === 'queued' || entry.status === 'processing') && !state.polls.has(entry.jobId)) {
      schedulePoll(entry.jobId, 500);
    }
  }
}

async function deleteEntry(jobId) {
  if (!window.confirm(t('confirm_delete'))) return;
  try {
    await api(`/api/history/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
    clearTimeout(state.polls.get(jobId)?.timer);
    state.polls.delete(jobId);
    state.history = state.history.filter((e) => e.jobId !== jobId);
    renderGallery();
    toast(t('toast_deleted'));
  } catch (err) {
    toast(err.message);
  }
}

// ------------------------------------------------------------ config/modal

async function loadConfig() {
  const data = await api('/api/config');
  state.config = data.config;
}

async function loadCatalog() {
  try {
    const data = await api('/api/catalog');
    state.catalog = data;
    state.preview = Boolean(data.preview);
    state.catalogError = null;
  } catch (err) {
    state.catalog = { models: { all: [], tools: [], dubbing: [], recommended: [], counts: {} } };
    state.preview = false;
    state.catalogError = err.message;
  }
  ensureSelection();
}

async function refreshAll() {
  await loadConfig();
  await loadCatalog();
  rerenderAll();
}

let lastFocus = null;
function openModal(tab) {
  lastFocus = document.activeElement;
  setModalTab(tab || (state.config?.provider === 'custom' ? 'custom' : 'aiboom'));
  const cfg = state.config || {};
  $('aiboomToken').value = '';
  $('aiboomHint').textContent = cfg.hasAiboomToken ? t('m_saved_key', { hint: cfg.aiboomTokenHint || '••••' }) : t('m_no_key');
  $('disconnectAiboom').hidden = !cfg.hasAiboomToken;
  $('customEndpoint').value = cfg.customEndpoint || '';
  $('customToken').value = '';
  $('customHint').textContent = cfg.hasCustomToken ? t('m_saved_custom', { hint: cfg.customTokenHint || '••••' }) : '';
  $('useAiboom').hidden = cfg.provider !== 'custom';
  setMsg('mMsg', '');
  $('keyModal').hidden = false;
  (state.modalTab === 'custom' ? $('customEndpoint') : $('aiboomToken')).focus();
}

function closeModal() {
  $('keyModal').hidden = true;
  if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
}

function setModalTab(tab) {
  state.modalTab = tab === 'custom' ? 'custom' : 'aiboom';
  for (const btn of document.querySelectorAll('.modal-tab')) {
    const active = btn.dataset.tab === state.modalTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  $('paneAiboom').hidden = state.modalTab !== 'aiboom';
  $('paneCustom').hidden = state.modalTab !== 'custom';
}

async function withBusy(button, fn) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = t('m_verifying');
  try {
    await fn();
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

async function saveAiboom() {
  const token = $('aiboomToken').value.trim();
  const body = { provider: 'aiboom' };
  if (token) body.aiboomToken = token;
  await withBusy($('saveAiboom'), async () => {
    try {
      await api('/api/config', { method: 'POST', body });
      $('aiboomToken').value = '';
      invalidateQuote(false);
      await refreshAll();
      closeModal();
      toast(t('toast_connected'));
    } catch (err) {
      setMsg('mMsg', err.message, 'error');
    }
  });
}

async function disconnectAiboom() {
  try {
    await api('/api/config/token', { method: 'DELETE' });
    invalidateQuote(false);
    await refreshAll();
    closeModal();
    toast(t('toast_disconnected'));
  } catch (err) {
    setMsg('mMsg', err.message, 'error');
  }
}

async function saveCustom() {
  const endpoint = $('customEndpoint').value.trim();
  const token = $('customToken').value.trim();
  const body = { provider: 'custom', customEndpoint: endpoint };
  if (token) body.customToken = token;
  await withBusy($('saveCustom'), async () => {
    try {
      await api('/api/config', { method: 'POST', body });
      $('customToken').value = '';
      invalidateQuote(false);
      await refreshAll();
      closeModal();
      toast(t('toast_custom'));
    } catch (err) {
      setMsg('mMsg', err.message, 'error');
    }
  });
}

async function useAiboom() {
  try {
    await api('/api/config', { method: 'POST', body: { provider: 'aiboom', verify: false } });
    invalidateQuote(false);
    await refreshAll();
    closeModal();
    toast(t('toast_switched'));
  } catch (err) {
    setMsg('mMsg', err.message, 'error');
  }
}

// ------------------------------------------------------------------ events

function bindEvents() {
  for (const btn of document.querySelectorAll('#langToggle .seg-btn')) {
    btn.addEventListener('click', () => {
      state.lang = btn.dataset.lang === 'ru' ? 'ru' : 'en';
      storageSet('aiboom-studio.lang', state.lang);
      rerenderAll();
    });
  }
  $('themeToggle').addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    storageSet('aiboom-studio.theme', state.theme);
    applyTheme();
  });
  for (const tab of document.querySelectorAll('#catTabs .tab')) {
    tab.addEventListener('click', () => {
      if (state.category === tab.dataset.cat) return;
      state.category = tab.dataset.cat;
      ensureSelection();
      renderModelList();
      renderComposer();
      renderInspector();
    });
  }
  $('search').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderModelList();
  });
  $('duration').addEventListener('change', (e) => {
    state.seconds = Number(e.target.value);
    invalidateQuote(true);
    renderComposer();
    renderInspector();
  });
  $('resolution').addEventListener('change', (e) => {
    state.resolution = e.target.value;
    invalidateQuote(true);
    renderComposer();
    renderInspector();
  });
  for (const id of ['imageUrls', 'audioUrl']) {
    $(id).addEventListener('input', () => {
      if (state.quote) invalidateQuote(true);
    });
  }
  $('composer').addEventListener('submit', (e) => e.preventDefault());
  $('prompt').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (state.quote) startGeneration();
      else requestQuote();
    }
  });
  $('btnQuote').addEventListener('click', requestQuote);
  $('btnStart').addEventListener('click', startGeneration);

  $('openKey').addEventListener('click', () => openModal());
  $('emptyConnect').addEventListener('click', () => openModal('aiboom'));
  $('mClose').addEventListener('click', closeModal);
  $('keyModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('keyModal').hidden) closeModal();
  });
  for (const btn of document.querySelectorAll('.modal-tab')) btn.addEventListener('click', () => setModalTab(btn.dataset.tab));
  $('saveAiboom').addEventListener('click', saveAiboom);
  $('disconnectAiboom').addEventListener('click', disconnectAiboom);
  $('saveCustom').addEventListener('click', saveCustom);
  $('useAiboom').addEventListener('click', useAiboom);
  for (const link of document.querySelectorAll('a[href^="https://aiboom.ai"]')) link.href = SIGNUP_URL;
}

async function boot() {
  applyTheme();
  applyI18n();
  bindEvents();
  try {
    await refreshAll();
  } catch (err) {
    state.catalogError = err.message;
    rerenderAll();
  }
  await loadHistory();
}

document.addEventListener('DOMContentLoaded', boot, { once: true });

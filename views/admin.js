import { adminDestination, adminHome, adminPage } from './admin-routes.mjs';
import { setupPasswordVisibility } from './password-visibility.mjs';
import { countryFlag, voiceRegion } from './country-flag.mjs';

const $ = (id) => document.getElementById(id);
const parameters = new URLSearchParams(location.search);
const currentPath = adminDestination(location.pathname + location.search);
const date = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short' });
const number = new Intl.NumberFormat('vi-VN');
const regions = new Intl.DisplayNames('vi', { type: 'region' });
const languages = new Intl.DisplayNames('vi', { type: 'language' });
const formats = { mp4: 'MP4', 'mp4-clean': 'MP4 thường', 'mp4-captioned': 'MP4 có phụ đề', srt: 'SRT', trace: 'JSON đối chiếu' };
const roles = { owner: 'Chủ admin', admin: 'Quản trị viên', user: 'Người dùng' };
const accountStates = { active: 'Hoạt động', locked: 'Đã khóa', archived: 'Đã lưu trữ' };
const statuses = {
  queued: 'Đang chờ', running: 'Đang xử lý', review: 'Chờ duyệt', done: 'Hoàn thành',
  failed: 'Lỗi', cancelling: 'Đang hủy', cancelled: 'Đã hủy', deleting: 'Đang xóa',
};
const platforms = { upload: 'Tệp từ máy', youtube: 'YouTube', tiktok: 'TikTok', facebook: 'Facebook', web: 'Liên kết ngoài' };
const actions = { set_owner: 'Thiết lập Chủ admin', grant_admin: 'Cấp quyền admin', revoke_admin: 'Thu hồi quyền admin',
  change_role: 'Đổi vai trò', create_user: 'Tạo tài khoản', edit_user: 'Sửa họ tên',
  set_user_country: 'Đặt quốc gia tài khoản', lock_user: 'Khóa tài khoản',
  activate_user: 'Mở lại tài khoản', archive_user: 'Lưu trữ tài khoản', change_user_state: 'Đổi trạng thái tài khoản',
  revoke_sessions: 'Thu hồi phiên đăng nhập', edit_job: 'Sửa tiêu đề tác vụ', cancel_job: 'Hủy tác vụ',
  request_delete_job: 'Yêu cầu xóa tác vụ', delete_job: 'Xóa tác vụ và tệp', retry_job: 'Chạy lại tác vụ',
  purge_job_files: 'Xóa tệp kết quả', delete_storage_file: 'Xóa tệp trong bộ nhớ',
  finish_interrupted_delete: 'Hoàn tất xóa sau khi khởi động' };
const headings = {
  overview: ['Tổng quan', 'Theo dõi người dùng, hàng đợi và hoạt động xử lý video.'],
  users: ['Người dùng', 'Tìm tài khoản theo họ tên, email hoặc quốc gia.'],
  user: ['Chi tiết người dùng', 'Xem thông tin tài khoản, quyền và số tác vụ.'],
  jobs: ['Tác vụ video', 'Kiểm tra trạng thái và tìm tác vụ theo người tạo hoặc ngày tạo.'],
  storage: ['Bộ nhớ', 'Theo dõi dung lượng máy chủ và quản lý các tệp video đã lưu.'],
  downloads: ['Lượt tải', 'Tệp đã tải từ Studio, kèm ngôn ngữ đầu ra và quốc gia ước tính theo IP lúc tải.'],
  audit: ['Nhật ký quản trị', 'Lịch sử thao tác quản trị và kết quả.'],
};

let admin;
let pendingPage = 0;
let noticeTimer;
let editor;
let editorBusy = false;

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function link(label, href, className) {
  const node = element('a', className, label);
  node.href = href;
  return node;
}

function chip(label, type) {
  return element('span', `admin-chip ${type}`, label);
}

function stacked(primary, secondary) {
  const node = element('div');
  node.append(element('strong', '', primary));
  if (secondary) node.append(element('span', 'admin-secondary', secondary));
  return node;
}

function countryLabel(code) {
  return code ? regions.of(code) : 'Chưa xác định';
}

function countryMark(code) {
  if (!/^[A-Z]{2}$/.test(code || '')) {
    const globe = element('i', 'admin-country-globe');
    globe.dataset.lucide = 'globe';
    globe.setAttribute('aria-hidden', 'true');
    return globe;
  }
  return countryFlag(code);
}

function countryBadge(code) {
  const badge = element('span', code ? 'admin-country' : 'admin-country admin-unknown-country');
  badge.append(countryMark(code), element('span', '', countryLabel(code)));
  return badge;
}

function accountLink(userId, name, back) {
  const query = back ? `?${new URLSearchParams({ back })}` : '';
  return link(name, `/admin/users/${encodeURIComponent(userId)}${query}`);
}

async function api(path, options) {
  const response = await fetch(`/api${path}`, options).catch(() => {
    throw new Error('Không kết nối được với VidFlow. Hãy thử lại.');
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => { throw new Error('Không đọc được phản hồi từ VidFlow.'); });
  if (!response.ok) throw Object.assign(new Error(data.error || 'Yêu cầu không thành công.'), { status: response.status });
  return data;
}

function json(method, body) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function notice(message) {
  clearTimeout(noticeTimer);
  $('admin-notice').textContent = message;
  $('admin-notice').hidden = false;
  noticeTimer = setTimeout(() => { $('admin-notice').hidden = true; }, 6500);
}

function refreshIcons() {
  window.lucide?.createIcons({ attrs: { 'aria-hidden': 'true' } });
}

function metrics(items) {
  const group = element('div', 'metrics');
  for (const [label, value, href] of items) {
    const card = href ? link('', href, 'panel metric admin-metric-link') : element('div', 'panel metric');
    card.append(element('p', '', label), element('strong', '', number.format(value)));
    group.append(card);
  }
  return group;
}

function table(columns, rows, empty) {
  if (!rows.length) return element('p', 'admin-state', empty);
  const wrap = element('div', 'admin-table-wrap');
  const grid = element('table', 'admin-table');
  grid.setAttribute('role', 'table');
  const head = grid.createTHead().insertRow();
  for (const title of columns) {
    const header = element('th', '', title);
    header.scope = 'col';
    head.append(header);
  }
  const body = grid.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    row.setAttribute('role', 'row');
    values.forEach((value, index) => {
      const cell = row.insertCell();
      cell.setAttribute('role', 'cell');
      cell.dataset.label = columns[index];
      cell.append(value);
    });
  }
  wrap.append(grid);
  return wrap;
}

function pagination({ page, pages, total }) {
  const footer = element('div', 'admin-pagination');
  footer.append(element('span', '', `${number.format(total)} kết quả · Trang ${page}/${pages}`));
  const navigation = element('nav');
  navigation.setAttribute('aria-label', 'Phân trang');
  for (const [label, target] of [['Trang trước', page - 1], ['Trang sau', page + 1]]) {
    if (target < 1 || target > pages) continue;
    const search = new URLSearchParams(parameters);
    search.set('page', target);
    navigation.append(link(label, `${location.pathname}?${search}`, 'button button-outline'));
  }
  if (navigation.childElementCount) footer.append(navigation);
  return footer;
}

function listPanel(columns, rows, empty, paging) {
  const panel = element('div', 'panel');
  panel.append(table(columns, rows, empty));
  if (paging) panel.append(pagination(paging));
  return panel;
}

function formField(label, name, type, choices) {
  const field = element('label', '', label);
  const input = element(choices ? 'select' : 'input');
  input.name = name;
  if (choices) input.append(...choices.map(([value, text]) => new Option(text, value)));
  else {
    input.type = type;
    if (type === 'search') input.maxLength = 120;
  }
  input.value = parameters.get(name) ?? '';
  field.append(input);
  return field;
}

function updateCountryMarker(select) {
  select.previousElementSibling.replaceChildren(countryMark(select.value));
}

function countryField() {
  const field = formField('Quốc gia', 'country', '', [['', 'Tất cả quốc gia'], ['unknown', 'Chưa xác định']]);
  const select = field.querySelector('select');
  const control = element('span', 'admin-country-select');
  const marker = element('span', 'admin-country-select-mark');
  marker.setAttribute('aria-hidden', 'true');
  field.append(control);
  control.append(marker, select);
  select.addEventListener('change', () => {
    updateCountryMarker(select);
    refreshIcons();
  });
  marker.append(countryMark(select.value));
  return field;
}

function renderFilters(page) {
  if (!['users', 'jobs', 'audit', 'downloads'].includes(page)) return;
  const form = element('form', 'panel admin-filters');
  form.action = location.pathname;
  if (page === 'users') form.append(
    formField('Họ tên hoặc email', 'q', 'search'),
    formField('Vai trò', 'role', '', [['', 'Tất cả vai trò'], ...Object.entries(roles)]),
    formField('Trạng thái', 'state', '', [['', 'Tất cả trạng thái'], ...Object.entries(accountStates)]),
    countryField(),
  );
  if (page === 'jobs') form.append(
    formField('Người tạo', 'creator', 'search'),
    formField('Trạng thái', 'status', '', [['', 'Tất cả'], ...Object.entries(statuses)]),
  );
  if (page === 'audit') form.append(
    formField('Email người thực hiện hoặc mã đối tượng', 'q', 'search'),
    formField('Hành động', 'action', '', [['', 'Tất cả'], ...Object.entries(actions)]),
    formField('Kết quả', 'outcome', '', [['', 'Tất cả'], ['success', 'Thành công'], ['failure', 'Thất bại']]),
  );
  if (page === 'downloads') form.append(
    formField('Tài khoản hoặc tiêu đề', 'q', 'search'),
    countryField(),
    formField('Loại tệp', 'format', '', [['', 'Tất cả loại tệp'], ...Object.entries(formats)]),
  );
  if (page !== 'users') form.append(formField('Từ ngày', 'from', 'date'), formField('Đến ngày', 'to', 'date'));
  if (['jobs', 'downloads'].includes(page) && parameters.has('userId')) {
    const scope = element('input');
    scope.type = 'hidden';
    scope.name = 'userId';
    scope.value = parameters.get('userId');
    form.append(scope);
  }
  const buttons = element('div', 'admin-filter-actions');
  const submit = element('button', 'button button-primary', page === 'users' ? 'Tìm kiếm' : 'Áp dụng bộ lọc');
  submit.type = 'submit';
  buttons.append(submit, link('Đặt lại', location.pathname, 'button button-outline'));
  form.append(buttons);
  $('admin-filters').append(form);
}

function updateCountryChoices(countries) {
  const select = $('admin-filters').querySelector('select[name="country"]');
  if (!select) return;
  const selected = select.value || parameters.get('country') || '';
  const entries = countries.map((code) => [code, countryLabel(code)])
    .sort((a, b) => a[1].localeCompare(b[1], 'vi'));
  select.replaceChildren(new Option('Tất cả quốc gia', ''), ...entries.map(([code, label]) => new Option(label, code)),
    new Option('Chưa xác định', 'unknown'));
  if (selected && !Array.from(select.options).some((option) => option.value === selected) && /^[A-Z]{2}$/.test(selected)) {
    select.add(new Option(countryLabel(selected), selected));
  }
  select.value = selected;
  updateCountryMarker(select);
}

function statusChip(job) {
  const label = statuses[job.status] || job.status;
  return chip(job.status === 'running' ? `${label} · ${job.progress}%` : label, job.status);
}

function jobTitle(job, subtitle) {
  const title = stacked(job.title, subtitle);
  if (!job.targetLanguage) return title;
  const output = element('span', 'admin-secondary admin-job-language');
  const region = voiceRegion(job.outputVoice);
  if (region) output.append(countryFlag(region, `Vùng giọng đọc · ${countryLabel(region)}`));
  output.append(languages.of(job.targetLanguage));
  title.append(output);
  return title;
}

function renderOverview(data) {
  const group = metrics([
    ['Người dùng', data.users], ['Tổng tác vụ', Object.values(data.counts).reduce((sum, count) => sum + count, 0)],
    ['Lượt tải tệp', data.downloads.total, '/admin/downloads'], ['Tài khoản đã tải', data.downloads.accounts],
    ['Quốc gia đã xác định', data.knownCountries, '/admin/users'],
  ]);
  group.classList.add('admin-overview-metrics');
  const section = element('section', 'panel admin-activity');
  const heading = element('header', 'admin-section-heading');
  heading.append(element('h2', '', 'Hoạt động video gần đây'), link('Xem tác vụ', '/admin/jobs', 'text-button'));
  const rows = data.jobs.map((job) => [jobTitle(job, job.email), statusChip(job), date.format(job.updatedAt)]);
  const jobTotals = element('div', 'admin-status-totals');
  for (const [status, label] of Object.entries(statuses)) {
    const count = data.counts[status] ?? 0;
    if (count) jobTotals.append(link(`${label} · ${number.format(count)}`, `/admin/jobs?status=${status}`, `admin-chip ${status}`));
  }
  section.append(heading);
  if (jobTotals.childElementCount) section.append(jobTotals);
  section.append(table(['Tác vụ', 'Trạng thái', 'Cập nhật'], rows, 'Chưa có hoạt động video.'));

  const geography = element('section', 'panel admin-activity');
  const geographyHeading = element('header', 'admin-section-heading');
  geographyHeading.append(element('h2', '', 'Quốc gia người dùng'), link('Xem người dùng', '/admin/users', 'text-button'));
  const countryRows = data.countries.map(({ country, accounts }) => {
    const countryLink = link('', `/admin/users?${new URLSearchParams({ country })}`);
    countryLink.append(countryBadge(country));
    return [countryLink, number.format(accounts)];
  });
  geography.append(geographyHeading, table(['Quốc gia', 'Tài khoản'], countryRows, 'Chưa có quốc gia cho các tài khoản.'));
  const panels = element('div', 'admin-overview-panels');
  panels.append(section, geography);
  return [group, panels];
}

function renderUsers(data) {
  const rows = data.users.map((user) => {
    const name = accountLink(user.id, user.name, currentPath);
    name.classList.add('admin-country');
    name.prepend(countryMark(user.country));
    const country = element('span', user.country ? '' : 'admin-unknown-country', countryLabel(user.country));
    return [name, user.email, country, chip(roles[user.role], user.role),
      chip(accountStates[user.state], user.state), date.format(user.createdAt)];
  });
  return [listPanel(['Họ và tên', 'Email', 'Quốc gia', 'Vai trò', 'Trạng thái', 'Ngày tạo'],
    rows, 'Không tìm thấy người dùng phù hợp.', data.pagination)];
}

function actionButton(label, confirmation, request, success, style = 'button-outline') {
  const button = element('button', `button ${style}`, label);
  button.type = 'button';
  button.addEventListener('click', async () => {
    if (!window.confirm(confirmation)) return;
    button.disabled = true;
    try {
      const result = await request();
      notice(typeof success === 'function' ? success(result) : success);
      await loadPage();
      $('admin-title').focus();
    } catch (error) {
      if (error.status === 401) location.replace('/');
      else notice(error.message);
    } finally { button.disabled = false; }
  });
  return button;
}

function editorField(name, labelText, options) {
  const field = element('div', 'admin-editor-field');
  const { choices, ...attributes } = options;
  const input = element(choices ? 'select' : 'input');
  if (choices) input.append(...choices.map(([value, label]) => new Option(label, value)));
  input.id = `admin-editor-input-${name}`;
  input.name = name;
  input.required = !choices;
  Object.assign(input, attributes);
  const label = element('label', '', labelText);
  label.htmlFor = input.id;
  field.append(label);
  if (input.type !== 'password') {
    field.append(input);
    return field;
  }
  const wrap = element('div', 'password-field');
  const toggle = element('button', 'password-toggle');
  toggle.type = 'button';
  toggle.title = 'Hiện mật khẩu';
  toggle.setAttribute('aria-label', 'Hiện mật khẩu');
  toggle.setAttribute('aria-controls', input.id);
  toggle.setAttribute('aria-pressed', 'false');
  for (const [name, style] of [['eye', 'password-hidden-icon'], ['eye-off', 'password-visible-icon']]) {
    const icon = element('i', style);
    icon.dataset.lucide = name;
    toggle.append(icon);
  }
  wrap.append(input, toggle);
  field.append(wrap);
  return field;
}

function editorButton(label, config, style = 'button-outline') {
  const button = element('button', `button ${style}`, label);
  button.type = 'button';
  button.addEventListener('click', () => {
    editor = config;
    $('admin-editor-title').textContent = config.title ?? label;
    $('admin-editor-error').hidden = true;
    const fields = $('admin-editor-fields');
    fields.replaceChildren(...config.fields.map((field) => editorField(...field)));
    const toggle = fields.querySelector('.password-toggle');
    if (toggle) setupPasswordVisibility(toggle);
    refreshIcons();
    $('admin-editor').showModal();
    fields.querySelector('input, select').focus();
  });
  return button;
}

$('admin-editor-close').addEventListener('click', () => $('admin-editor').close());
$('admin-editor').addEventListener('cancel', (event) => { if (editorBusy) event.preventDefault(); });
$('admin-editor').addEventListener('close', () => {
  $('admin-editor-fields').replaceChildren();
  editor = undefined;
});
$('admin-editor-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (editorBusy || !editor) return;
  const { path, method, success } = editor;
  const error = $('admin-editor-error');
  const data = Object.fromEntries(new FormData(event.currentTarget));
  error.hidden = true;
  editorBusy = true;
  $('admin-editor-close').disabled = $('admin-editor-save').disabled = true;
  try {
    await api(path, json(method, data));
    $('admin-editor').close();
    notice(success);
    await loadPage();
    $('admin-title').focus();
  } catch (failure) {
    if (failure.status === 401) location.replace('/');
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    editorBusy = false;
    $('admin-editor-close').disabled = $('admin-editor-save').disabled = false;
  }
});

function renderUser({ user, counts, countryChoices }) {
  const panel = element('section', 'panel admin-user-card');
  if (user.id === admin.id) $('admin-signed-in').textContent = `${user.name} · ${roles[user.role]}`;
  const details = element('dl');
  const jobCount = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const country = element('div');
  country.append(countryBadge(user.country));
  if (user.countryOverride) country.append(element('span', 'admin-secondary', 'Đặt thủ công'));
  else if (user.countrySeenAt) country.append(element('span', 'admin-secondary', `Theo IP · ${date.format(user.countrySeenAt)}`));
  for (const [label, value] of [
    ['Email', user.email], ['Vai trò', chip(roles[user.role], user.role)],
    ['Trạng thái', chip(accountStates[user.state], user.state)], ['Ngày tạo', date.format(user.createdAt)],
    ['Quốc gia', country],
    ['Tổng tác vụ', number.format(jobCount)],
  ]) {
    const pair = element('div');
    const detail = element('dd');
    detail.append(value);
    pair.append(element('dt', '', label), detail);
    details.append(pair);
  }
  const buttons = element('div', 'admin-user-actions');
  const back = adminDestination(parameters.get('back'));
  const path = `/admin/users/${encodeURIComponent(user.id)}`;
  buttons.append(link('Danh sách người dùng', back.split('?')[0] === '/admin/users' ? back : '/admin/users', 'button button-outline'),
    link('Xem tác vụ', `/admin/jobs?${new URLSearchParams({ userId: user.id })}`, 'button button-outline'),
    link('Xem lượt tải', `/admin/downloads?${new URLSearchParams({ userId: user.id })}`, 'button button-outline'));
  if (admin.role === 'owner') {
    buttons.append(editorButton('Sửa họ tên', {
      path, method: 'PATCH', success: 'Đã cập nhật họ tên.',
      fields: [['name', 'Họ và tên', { value: user.name, minLength: 2, maxLength: 64, autocomplete: 'name' }]],
    }));
    const options = countryChoices.map((code) => [code, countryLabel(code)])
      .sort((a, b) => a[1].localeCompare(b[1], 'vi'));
    buttons.append(editorButton('Đặt quốc gia', {
      path: `${path}/country`, method: 'PATCH', success: 'Đã cập nhật quốc gia.',
      fields: [['country', 'Quốc gia', { value: user.countryOverride ?? '',
        choices: [['', 'Tự động theo IP'], ...options] }]],
    }));
  }
  if (admin.role === 'owner' && user.role !== 'owner' && (user.state === 'active' || user.role === 'admin')) {
    const role = user.role === 'admin' ? 'user' : 'admin';
    const label = role === 'admin' ? 'Cấp quyền admin' : 'Thu hồi quyền admin';
    buttons.append(actionButton(label, `${label} cho ${user.email}?`,
      () => api(`${path}/role`, json('PATCH', { role })),
      `Đã cập nhật quyền của ${user.email}.`));
  }
  if (admin.role === 'owner' && user.role !== 'owner') {
    const active = user.state === 'active';
    if (active) {
      buttons.append(actionButton('Thu hồi phiên', `Đăng xuất ${user.email} khỏi tất cả phiên hiện tại?`,
        () => api(`${path}/revoke-sessions`, { method: 'POST' }),
        ({ sessionsRevoked }) => `Đã thu hồi ${number.format(sessionsRevoked)} phiên đăng nhập.`));
    }
    buttons.append(actionButton(active ? 'Khóa tài khoản' : 'Mở lại tài khoản',
      active ? `Khóa ${user.email} và thu hồi tất cả phiên?` : `Cho phép ${user.email} đăng nhập trở lại?`,
      () => api(`${path}/state`, json('PATCH', { state: active ? 'locked' : 'active' })),
      active ? 'Đã khóa tài khoản.' : 'Đã mở lại tài khoản.'));
    if (user.state !== 'archived') {
      buttons.append(actionButton('Lưu trữ tài khoản', `Lưu trữ ${user.email} và thu hồi phiên? Tác vụ của tài khoản vẫn được lưu.`,
        () => api(path, { method: 'DELETE' }), 'Đã lưu trữ tài khoản.', 'button-cancel'));
    }
  }
  panel.append(element('h2', '', user.name), details, buttons);
  return [panel, metrics(Object.entries(statuses).map(([status, label]) => [label, counts[status] ?? 0]))];
}

function jobActions(job) {
  if (job.status === 'deleting') return 'Đang dọn tệp';
  const path = `/admin/jobs/${encodeURIComponent(job.id)}`;
  const menu = element('details', 'admin-job-actions');
  const summary = element('summary', 'text-button', 'Thao tác');
  summary.setAttribute('aria-label', `Thao tác cho ${job.title}`);
  const items = element('div');
  items.append(editorButton('Sửa tiêu đề', {
    path, method: 'PATCH', success: 'Đã đổi tiêu đề tác vụ.',
    fields: [['title', 'Tiêu đề', { value: job.title, minLength: 1, maxLength: 160 }]],
  }));
  if (job.canRetry) {
    items.append(actionButton('Chạy lại', `Chạy lại tác vụ “${job.title}”?`,
      () => api(`${path}/retry`, json('POST', { retryCount: job.retryCount })), 'Đã đưa tác vụ trở lại hàng đợi.'));
  } else if (job.status === 'failed') {
    items.append(element('span', 'admin-secondary', job.sourceType === 'upload' ? 'Cần tải lại tệp gốc.' : 'Cần tạo tác vụ mới từ liên kết.'));
  }
  if (['queued', 'running'].includes(job.status)) {
    items.append(actionButton('Hủy tác vụ', `Dừng “${job.title}” và dọn các tệp tạm?`,
      () => api(`${path}/cancel`, { method: 'POST' }), 'Đã yêu cầu hủy tác vụ.', 'button-cancel'));
  }
  if (admin.role === 'owner' && ['done', 'failed', 'review', 'cancelled'].includes(job.status)) {
    items.append(actionButton('Xóa tác vụ và tệp',
      `Xóa vĩnh viễn “${job.title}” khỏi lịch sử của người tạo và dọn toàn bộ tệp còn lưu của tác vụ này?`,
      () => api(path, { method: 'DELETE' }), 'Đã xóa tác vụ và các tệp liên quan.', 'button-cancel'));
  }
  menu.append(summary, items);
  return menu;
}

function renderJobs(data) {
  const rows = data.jobs.map((job) => [jobTitle(job, platforms[job.sourceType] || job.sourceType),
    stacked(job.name, job.email), statusChip(job), stacked(date.format(job.createdAt), `Cập nhật ${date.format(job.updatedAt)}`),
    job.error || '—', jobActions(job)]);
  const panel = listPanel(['Tác vụ', 'Người tạo', 'Trạng thái', 'Thời gian', 'Thông báo', 'Thao tác'],
    rows, 'Không tìm thấy tác vụ phù hợp.', data.pagination);
  return data.account
    ? [element('p', 'panel admin-scope', `Tài khoản ${data.account.name} · ${data.account.email}`), panel] : [panel];
}

function sizeLabel(bytes) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: unit ? 1 : 0 }).format(bytes)} ${units[unit]}`;
}

function storageFolderLink(path) {
  const query = new URLSearchParams({ view: 'folders' });
  if (path) query.set('path', path);
  return `/admin/storage?${query}`;
}

function storageTabs(folders) {
  const nav = element('nav', 'admin-storage-tabs');
  nav.setAttribute('aria-label', 'Mục bộ nhớ');
  const video = link('Tệp tác vụ', '/admin/storage', 'button button-outline');
  const directories = link('Thư mục .data', storageFolderLink(''), 'button button-outline');
  (folders ? directories : video).setAttribute('aria-current', 'page');
  nav.append(video, directories);
  return nav;
}

function storageFileActions(path, name, remove) {
  const row = element('div', 'admin-storage-actions');
  if (/\.(mp4|webm|mp3|wav|ogg|m4a)$/i.test(name)) {
    const preview = link('Xem', path);
    preview.target = '_blank';
    preview.rel = 'noopener';
    preview.setAttribute('aria-label', `Xem ${name} trong thẻ mới`);
    row.append(preview);
  }
  const download = link('Tải', `${path}${path.includes('?') ? '&' : '?'}download=1`);
  download.setAttribute('aria-label', `Tải ${name}`);
  row.append(download);
  if (remove) row.append(actionButton('Xóa', `Xóa tệp “${name}” khỏi máy chủ?`, remove,
    'Đã xóa tệp khỏi máy chủ.', 'button-danger'));
  return row;
}

function renderStorage({ usage, jobs, pagination }) {
  const cards = element('div', 'metrics admin-storage-metrics');
  for (const [label, bytes] of [['Dung lượng thư mục .data', usage.dataBytes], ['Tệp trong vùng tác vụ', usage.jobBytes],
    ['Còn trống trên ổ lưu video', usage.freeBytes]]) {
    const card = element('div', 'panel metric');
    card.append(element('p', '', label), element('strong', '', sizeLabel(bytes)));
    cards.append(card);
  }
  const rows = jobs.map((job) => {
    const endpoint = `/admin/storage/jobs/${encodeURIComponent(job.id)}/files`;
    const saved = element('div');
    if (job.files.length) {
      const details = element('details', 'admin-storage-files');
      details.append(element('summary', '', `${job.files.length} tệp`));
      const files = element('ul');
      for (const file of job.files) {
        const item = element('li');
        item.append(stacked(file.name, sizeLabel(file.bytes)),
          storageFileActions(`/api${endpoint}/${encodeURIComponent(file.name)}`, file.name));
        files.append(item);
      }
      details.append(files);
      saved.append(details);
    } else saved.append('—');
    const expiry = job.expiresAt ? date.format(job.expiresAt) : '—';
    const remove = job.canRemove ? actionButton('Xóa tệp',
      `Xóa tất cả tệp kết quả của “${job.title}”? Tác vụ vẫn còn trong lịch sử.`,
      () => api(endpoint, { method: 'DELETE' }), 'Đã xóa tệp kết quả.', 'button-danger') : '—';
    return [stacked(job.title, job.name), statusChip(job), sizeLabel(job.bytes), expiry, saved, remove];
  });
  return [cards, storageTabs(false), listPanel(['Tác vụ', 'Trạng thái', 'Dung lượng', 'Hết hạn', 'Tệp', 'Thao tác'],
    rows, 'Chưa có tệp tác vụ trong vùng lưu trữ.', pagination)];
}

function renderStorageFolders({ path, entries, pagination }) {
  const crumbs = element('nav', 'admin-storage-crumbs');
  crumbs.setAttribute('aria-label', 'Đường dẫn thư mục');
  const parts = path ? path.split('/') : [];
  const labels = ['.data', ...parts];
  labels.forEach((label, index) => {
    if (index) crumbs.append(element('span', 'admin-storage-divider', '/'));
    if (index === labels.length - 1) crumbs.append(element('strong', '', label));
    else crumbs.append(link(label, storageFolderLink(parts.slice(0, index).join('/'))));
  });
  const rows = entries.map((entry) => {
    const endpoint = `/admin/storage/file?${new URLSearchParams({ path: entry.path })}`;
    const title = entry.browsable ? link(entry.name, storageFolderLink(entry.path)) : element('span', '', entry.name);
    const type = entry.browsable ? 'Thư mục' : entry.canOpen ? 'Tệp media' : 'Dữ liệu hệ thống';
    const actions = entry.canOpen ? storageFileActions(`/api${endpoint}`, entry.name,
      () => api(endpoint, { method: 'DELETE' })) : '—';
    return [title, type, sizeLabel(entry.bytes), date.format(entry.modifiedAt), actions];
  });
  return [storageTabs(true), crumbs, listPanel(['Tên', 'Loại', 'Dung lượng', 'Cập nhật', 'Thao tác'],
    rows, 'Thư mục này chưa có tệp media hoặc thư mục con có thể xem.', pagination)];
}

function renderAudit(data) {
  const targets = { user: 'Tài khoản', job: 'Tác vụ', storage: 'Tệp lưu trữ' };
  const rows = data.entries.map((entry) => [date.format(entry.createdAt), entry.actor ?? 'Lệnh nội bộ',
    actions[entry.action] ?? entry.action, stacked(targets[entry.targetType] ?? entry.targetType, entry.targetId),
    chip(entry.outcome === 'success' ? 'Thành công' : `Thất bại · ${entry.statusCode}`, entry.outcome)]);
  const panel = listPanel(['Thời gian', 'Người thực hiện', 'Hành động', 'Đối tượng', 'Kết quả'],
    rows, 'Không có nhật ký phù hợp với bộ lọc.', data.pagination);
  const header = element('header', 'admin-section-heading');
  header.append(element('h2', '', 'Lịch sử thao tác'),
    link('Xuất JSON theo bộ lọc', `/api/admin/audit/export${apiQuery('audit', false)}`, 'button button-outline'));
  panel.prepend(header);
  return [panel];
}

function renderDownloads(data) {
  const rows = data.downloads.map((entry) => {
    const account = element('div');
    account.append(accountLink(entry.userId, entry.name), element('span', 'admin-secondary', entry.email));
    return [date.format(entry.createdAt), stacked(entry.title, languages.of(entry.language)), account,
      countryBadge(entry.country), chip(formats[entry.format], '')];
  });
  const panel = listPanel(['Thời gian', 'Video', 'Tài khoản', 'Quốc gia', 'Loại tệp'],
    rows, 'Không có lượt tải phù hợp với bộ lọc.', data.pagination);
  return data.account
    ? [element('p', 'panel admin-scope', `Tài khoản ${data.account.name} · ${data.account.email}`), panel] : [panel];
}

function apiQuery(page, paginate = true) {
  const query = new URLSearchParams();
  const filters = {
    users: ['q', 'role', 'state', 'country'], jobs: ['status', 'creator', 'userId'], audit: ['q', 'action', 'outcome'],
    downloads: ['q', 'country', 'format', 'userId'],
    storage: [], storageFolders: ['path'],
  }[page];
  for (const key of paginate ? ['page', ...filters] : filters) {
    const value = parameters.get(key);
    if (value) query.set(key, value);
  }
  if (['jobs', 'audit', 'downloads'].includes(page)) {
    for (const key of ['from', 'to']) {
      const value = parameters.get(key);
      if (!value) continue;
      const bound = new Date(`${value}T00:00:00`);
      if (!Number.isFinite(bound.valueOf())) throw new Error('Khoảng ngày không hợp lệ.');
      if (key === 'to') bound.setDate(bound.getDate() + 1);
      query.set(key, bound.getTime());
    }
  }
  return query.size ? `?${query}` : '';
}

const readers = {
  overview: () => ['/admin', renderOverview],
  users: () => [`/admin/users${apiQuery('users')}`, renderUsers],
  user: () => [location.pathname, renderUser],
  jobs: () => [`/admin/jobs${apiQuery('jobs')}`, renderJobs],
  storage: () => parameters.get('view') === 'folders'
    ? [`/admin/storage/browse${apiQuery('storageFolders')}`, renderStorageFolders]
    : [`/admin/storage${apiQuery('storage')}`, renderStorage],
  downloads: () => [`/admin/downloads${apiQuery('downloads')}`, renderDownloads],
  audit: () => [`/admin/audit${apiQuery('audit')}`, renderAudit],
};

async function loadPage() {
  const page = adminPage(location.pathname);
  const request = ++pendingPage;
  $('refresh-admin').disabled = true;
  $('admin-loading').hidden = false;
  $('admin-data-error').hidden = true;
  $('admin-data').replaceChildren();
  $('admin-data').setAttribute('aria-busy', 'true');
  try {
    const [path, render] = readers[page]();
    const data = await api(path);
    if (request === pendingPage) {
      if (page === 'users' || page === 'downloads') updateCountryChoices(data.countries);
      $('admin-data').replaceChildren(...render(data));
      refreshIcons();
    }
  } catch (error) {
    if (request !== pendingPage) return;
    if (error.status === 401 || error.status === 403) {
      location.replace('/');
      return;
    }
    $('admin-data-message').textContent = error.message;
    $('admin-data-error').hidden = false;
  } finally {
    if (request === pendingPage) {
      $('refresh-admin').disabled = false;
      $('admin-loading').hidden = true;
      $('admin-data').setAttribute('aria-busy', 'false');
    }
  }
}

for (const button of document.querySelectorAll('[data-admin-logout]')) {
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await api('/logout', { method: 'POST' });
      location.replace('/');
    } catch (error) { notice(error.message); }
    finally { button.disabled = false; }
  });
}
$('admin-open-retry').addEventListener('click', () => location.reload());
$('refresh-admin').addEventListener('click', loadPage);
$('admin-data-retry').addEventListener('click', loadPage);
window.addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });

async function init() {
  refreshIcons();
  const page = adminPage(location.pathname);
  if (!page) return location.replace(adminHome);
  try {
    const { user } = await api('/session');
    if (!user?.adminPath) return location.replace('/');
    admin = user;
    const [title, description] = headings[page];
    document.title = `${title} · Quản trị VidFlow`;
    $('admin-title').textContent = title;
    $('admin-description').textContent = description;
    $('admin-signed-in').textContent = `${user.name} · ${roles[user.role]}`;
    if (page === 'users' && user.role === 'owner') {
      $('admin-heading-actions').prepend(editorButton('Tạo tài khoản', {
        path: '/admin/users', method: 'POST', success: 'Đã tạo tài khoản người dùng.',
        fields: [
          ['name', 'Họ và tên', { minLength: 2, maxLength: 64, autocomplete: 'name' }],
          ['email', 'Email', { type: 'email', maxLength: 254, autocomplete: 'username' }],
          ['password', 'Mật khẩu ban đầu', { type: 'password', minLength: 8, maxLength: 128, autocomplete: 'new-password' }],
        ],
      }, 'button-primary'));
    }
    document.querySelector(`[data-admin-nav="${page === 'user' ? 'users' : page}"]`).setAttribute('aria-current', 'page');
    renderFilters(page);
    $('admin-access').hidden = true;
    $('admin-layout').hidden = false;
    await loadPage();
  } catch (error) {
    $('admin-open-message').textContent = error.message;
    $('admin-opening').hidden = true;
    $('admin-open-error').hidden = false;
  }
}

void init();

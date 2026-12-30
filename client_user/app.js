import { setupPasswordVisibility } from './password-visibility.mjs';
import { uncoveredSpeech } from './speech-coverage.mjs';
import { countryFlag, voiceRegion } from './country-flag.mjs';

const $ = (id) => document.getElementById(id);
const pages = { studio: 'Studio lồng tiếng', history: 'Lịch sử video', guide: 'Hướng dẫn' };
const roleLabels = { owner: 'Chủ admin', admin: 'Quản trị viên', user: 'Người dùng' };
const statuses = {
  queued: 'Đang chờ', running: 'Đang xử lý', review: 'Chờ duyệt',
  done: 'Hoàn thành', failed: 'Lỗi', cancelling: 'Đang hủy', cancelled: 'Đã hủy',
};
const stages = {
  queued: 'Đang chờ trong hàng đợi', downloading: 'Đang tải video',
  preparing: 'Đang tách âm thanh', transcribing: 'Đang nhận diện lời thoại',
  translating: 'Đang biên soạn lời dẫn', proofreading: 'AI đang soát chính tả và cách đọc',
  quality_review: 'Đang đối chiếu nghĩa và sửa đoạn có vấn đề',
  loading_voice: 'Đang tải giọng đọc lần đầu', synthesizing: 'Đang tạo giọng đọc', exporting: 'Đang xuất MP4',
  checking_audio: 'Đang kiểm tra âm thanh bản xuất',
};
const videoPlatforms = { youtube: 'YouTube', tiktok: 'TikTok', facebook: 'Facebook', web: 'Liên kết ngoài' };
const demoFormPresets = {
  storytelling: (topic) => [
    `Nhiều bạn hỏi để hoàn thiện ${topic} như thế này thì bắt đầu từ đâu, cùng mình xem hết quá trình nhé.`,
    'Lúc mới bắt tay vào làm, mọi thứ nhìn còn rất đơn giản nhưng khâu chuẩn bị luôn cần sự kỹ lưỡng nhất.',
    'Từng công đoạn nhỏ đều được chăm chút chậm rãi, nhìn vậy thôi chứ phải tập trung cao độ ở từng chi tiết.',
    'Khúc này là lúc hình hài bắt đầu hiện rõ dần, càng làm càng thấy cuốn theo từng đường nét.',
    'Và đây là thành quả sau bao tâm huyết, mọi người chấm mấy điểm cho màn hoàn thiện này?',
  ],
  showcase: (topic) => [
    `Cùng theo dõi toàn bộ quá trình biến đổi ấn tượng của ${topic} chỉ trong ít phút ngắn ngủi.`,
    'Bước đầu tiên là định hình bố cục tổng thể để đảm bảo mọi tỷ lệ đều cân đối và chuẩn xác.',
    'Tiếp theo là triển khai các lớp chi tiết chính với kỹ thuật xử lý gọn gàng và đồng đều.',
    'Công đoạn hoàn thiện cuối cùng giúp tổng thể đạt độ chỉn chu và có chiều sâu hơn hẳn.',
    'Thành quả hoàn chỉnh đã sẵn sàng, hãy để lại nhận xét nếu bạn muốn tham khảo thêm mẫu tương tự nhé.',
  ],
  review: (topic) => [
    `Hôm nay cùng mình xem thực tế ${topic} có gì đặc biệt mà được nhiều người quan tâm đến vậy.`,
    'Ấn tượng đầu tiên ngay khi quan sát là cách bố trí rất gọn gàng và tạo cảm giác chỉn chu.',
    'Đi sâu vào chi tiết mới thấy độ hoàn thiện thực tế nhìn bên ngoài còn ưng ý hơn trên ảnh.',
    'Tổng thể khi ghép mọi yếu tố lại với nhau mang đến trải nghiệm rất trọn vẹn và thuyết phục.',
    'Theo bạn thì kết quả thực tế như thế này đã đủ ấn tượng chưa, bình luận chia sẻ cảm nhận nhé.',
  ],
  educational: (topic) => [
    `Để thực hiện ${topic} đạt hiệu quả tốt nhất, chúng ta cần đi theo một quy trình rõ ràng từng bước.`,
    'Trước hết, hãy chuẩn bị nền tảng thật chuẩn xác để các bước xử lý phía sau không bị lệch bố cục.',
    'Ở giai đoạn tiếp theo, ưu tiên xử lý các mảng chính trước rồi mới đi dần vào chi tiết nhỏ.',
    'Bước kiểm tra cuối cùng giúp rà soát và cân chỉnh lại các chi tiết chưa đồng đều.',
    'Chỉ cần nắm vững đúng trình tự này, thành quả cuối cùng sẽ rất sắc nét và đúng ý muốn.',
  ],
  humorous: (topic) => [
    `Khúc đầu nhìn tưởng đơn giản, ai ngờ bắt tay vào làm ${topic} mới thấy thử thách lòng kiên nhẫn cỡ nào.`,
    'Ban đầu nhìn còn hơi trống trải một chút, nhưng đừng vội lướt qua kẻo bỏ lỡ màn lột xác phía sau nha.',
    'Đoạn này nhìn tua nhanh mượt vậy thôi chứ ở ngoài là nín thở căn từng chút một luôn đó.',
    'Thêm vài đường nét tỉ mỉ nữa là nhìn khác hẳn ngay so với lúc mới bắt đầu.',
    'Màn biến hình hoàn tất rồi nè, uy tín luôn chứ không làm mọi người thất vọng đúng không!',
  ],
};
const flow = [
  ['preparing', 'Chuẩn bị video'],
  ['transcribing', 'Nhận diện lời thoại'],
  ['translating', 'Biên soạn lời dẫn'],
  ['synthesizing', 'Tạo giọng đọc'],
  ['exporting', 'Xuất video và phụ đề'],
];
const date = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short' });
const languageNames = new Intl.DisplayNames(['vi'], { type: 'language' });
const regionNames = new Intl.DisplayNames(['vi'], { type: 'region' });

let user = null;
let ready = false;
let outputLanguages = new Map();
let durationModes;
let retentionHours;
let downloadOptions = false;
let jobs = [];
let page = 'studio';
let currentJobId;
let cancellingJobId;
let resultSignature;
let source = 'link';
let narrationMode = 'translate';
let selectedFile;
let selectedDuration;
let pendingReviewId;
let authMode = 'login';
let authPending = false;
let resetToken;
let resumeSubmission = false;
let refreshPending = false;
let toastTimer;
let review;
let previewAudio = null;
let previewAbort = null;
let previewActiveKey = '';
const previewBlobCache = new Map();
const previewInflight = new Map();
const rowsPerPage = 6;

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function icon(name) {
  const node = element('i');
  node.dataset.lucide = name;
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function refreshIcons() {
  window.lucide?.createIcons({ attrs: { 'aria-hidden': 'true' } });
}

function languageName(code) {
  return outputLanguages.get(code)?.name || languageNames.of(code);
}

function voiceFlag(voice) {
  const region = voiceRegion(voice);
  return region ? countryFlag(region, `Vùng giọng đọc · ${regionNames.of(region)}`) : null;
}

function loadVoicePreviewBlob(language, voice) {
  if (!ready || !language || !voice) return null;
  const key = `${language}:${voice}`;
  if (previewBlobCache.has(key)) return Promise.resolve(previewBlobCache.get(key));
  if (previewInflight.has(key)) return previewInflight.get(key);
  const query = new URLSearchParams({ language, voice });
  const pending = fetch(`/api/voice-preview?${query}`).then(async (response) => {
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'Không phát được mẫu giọng đọc.');
    }
    const blobUrl = URL.createObjectURL(await response.blob());
    previewBlobCache.set(key, blobUrl);
    return blobUrl;
  }).finally(() => previewInflight.delete(key));
  previewInflight.set(key, pending);
  return pending;
}

function preloadSelectedVoice() {
  const language = $('target-language').value;
  const voice = $('output-voice').value;
  loadVoicePreviewBlob(language, voice)?.catch(() => {});
  setTimeout(() => {
    if ($('target-language').value !== language) return;
    for (const option of $('output-voice').options) {
      if (option.value && option.value !== voice) loadVoicePreviewBlob(language, option.value)?.catch(() => {});
    }
  }, 180);
}

function stopVoicePreview() {
  previewAbort?.abort();
  previewAbort = null;
  if (previewAudio) {
    previewAudio.pause();
    previewAudio.removeAttribute('src');
    previewAudio = null;
  }
  previewActiveKey = '';
  const btn = $('preview-voice');
  if (btn) {
    btn.classList.remove('playing');
    btn.disabled = !ready || !$('output-voice').options.length;
    btn.replaceChildren(icon('volume-2'), element('span', '', 'Nghe thử'));
    refreshIcons();
  }
}

async function toggleVoicePreview() {
  const language = $('target-language').value;
  const voice = $('output-voice').value;
  const key = `${language}:${voice}`;
  if (previewActiveKey === key && (previewAudio || previewAbort)) {
    stopVoicePreview();
    return;
  }
  stopVoicePreview();
  if (!ready) {
    toast('Cần cài đặt mô hình trước khi nghe thử giọng đọc.');
    return;
  }
  previewActiveKey = key;
  const btn = $('preview-voice');
  const controller = new AbortController();
  previewAbort = controller;
  btn.classList.add('playing');
  if (!previewBlobCache.has(key)) {
    btn.replaceChildren(icon('loader'), element('span', '', 'Đang tải…'));
    refreshIcons();
  }
  try {
    const blobUrl = await loadVoicePreviewBlob(language, voice);
    if (controller.signal.aborted) return;
    const audio = new Audio(blobUrl);
    previewAudio = audio;
    previewAbort = null;
    btn.replaceChildren(icon('square'), element('span', '', 'Dừng'));
    refreshIcons();
    audio.addEventListener('ended', () => { if (previewAudio === audio) stopVoicePreview(); }, { once: true });
    audio.addEventListener('error', () => {
      if (previewAudio === audio) {
        previewBlobCache.delete(key);
        stopVoicePreview();
        toast('Trình duyệt không phát được âm thanh nghe thử.');
      }
    }, { once: true });
    await audio.play();
  } catch (error) {
    if (controller.signal.aborted) return;
    stopVoicePreview();
    toast(error.message || 'Không nghe thử được giọng đọc.');
  }
}

function updateVoiceMark() {
  stopVoicePreview();
  const flag = voiceFlag($('output-voice').value);
  $('voice-mark').replaceChildren(flag || icon('mic'));
  $('preview-voice').disabled = !ready || !$('output-voice').value;
  if (!flag) refreshIcons();
  preloadSelectedVoice();
}

function updateVoiceChoices() {
  const selected = outputLanguages.get($('target-language').value);
  const voices = Object.entries(selected?.voices ?? {});
  const select = $('output-voice');
  select.replaceChildren(...voices.map(([value, label]) => new Option(label, value)));
  select.disabled = voices.length < 2;
  updateVoiceMark();
}

async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, options);
  if (response.status === 204) return null;
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(payload.error || 'Yêu cầu không thành công.');
    error.status = response.status;
    error.reviewJobId = payload.reviewJobId;
    throw error;
  }
  return payload;
}

function setError(id, message = '') {
  $(id).textContent = message;
  $(id).hidden = !message;
  if (id === 'form-error') $('form-open-review').hidden = true;
}

function toast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4800);
}

function updateAdminLink(path) {
  const current = $('admin-link');
  if (!path) {
    current?.remove();
    return;
  }
  if (current) return;
  const link = element('a');
  link.id = 'admin-link';
  link.href = path;
  link.setAttribute('aria-label', 'Quản trị');
  link.append(icon('shield-check'), element('span', '', 'Quản trị'));
  document.querySelector('.navigation a[href="#guide"]').before(link);
  refreshIcons();
}

function updateSession(account, modes, nextRetentionHours) {
  if (user?.id !== account?.id) {
    jobs = [];
    currentJobId = undefined;
  }
  user = account;
  updateAdminLink(user?.adminPath);
  if (modes && Object.keys(modes).length) applyDurationModes(modes, nextRetentionHours);
  else if (!user && durationModes) {
    const firstKey = Object.keys(durationModes)[0];
    if (firstKey) applyDurationModes({ [firstKey]: durationModes[firstKey] }, 2);
  }
  $('open-auth').hidden = Boolean(user);
  $('account-menu').hidden = !user;
  $('account-menu').open = false;
  $('account-name').textContent = user?.name || '';
  $('account-email').textContent = user?.email || '';
  $('account-role').textContent = roleLabels[user?.role] || '';
  $('account-initial').textContent = user?.name[0].toUpperCase() || 'V';
}

const authViews = {
  login: ['Đăng nhập', 'Truy cập lịch sử và video lồng tiếng của bạn.', 'Đăng nhập', 'Bạn chưa có tài khoản?', 'Đăng ký'],
  register: ['Đăng ký', 'Tạo tài khoản VidFlow trên máy này.', 'Đăng ký', 'Bạn đã có tài khoản?', 'Đăng nhập'],
  forgot: ['Quên mật khẩu', 'Nhập email đã đăng ký với VidFlow để nhận liên kết đặt lại mật khẩu.', 'Gửi liên kết đặt lại', '', 'Quay lại đăng nhập'],
  reset: ['Đặt lại mật khẩu', 'Chọn mật khẩu mới từ 8 đến 128 ký tự.', 'Lưu mật khẩu mới', '', 'Quay lại đăng nhập'],
};
const hidePassword = setupPasswordVisibility($('auth-password-toggle'));
const hideConfirmation = setupPasswordVisibility($('auth-confirm-toggle'));

function clearPasswords() {
  $('auth-password').value = '';
  $('auth-confirm').value = '';
  hidePassword();
  hideConfirmation();
}

function setAuthMode(mode) {
  authMode = mode;
  if (mode !== 'reset') resetToken = undefined;
  const [title, description, submit, prompt, switchLabel] = authViews[mode];
  $('auth-title').textContent = title;
  $('auth-description').textContent = description;
  $('auth-submit').textContent = submit;
  $('switch-prompt').textContent = prompt;
  $('switch-auth').textContent = switchLabel;
  $('forgot-auth').hidden = mode !== 'login' && mode !== 'reset';
  $('forgot-auth').textContent = mode === 'reset' ? 'Yêu cầu liên kết mới' : 'Quên mật khẩu?';
  for (const [field, visible] of Object.entries({
    name: mode === 'register', email: mode !== 'reset', password: mode !== 'forgot', confirm: mode === 'reset',
  })) {
    $(`${field}-field`).hidden = !visible;
    $(`auth-${field}`).disabled = !visible;
  }
  $('auth-password-label').textContent = mode === 'reset' ? 'Mật khẩu mới' : 'Mật khẩu';
  $('auth-password').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  $('auth-password').minLength = mode === 'login' ? 1 : 8;
  clearPasswords();
  setError('auth-error');
  setError('auth-message');
  if ($('auth-dialog').open) $(mode === 'reset' ? 'auth-password' : 'auth-email').focus();
}

function openAuth(resume = false, mode = 'login') {
  resumeSubmission = resume;
  if (!$('auth-dialog').open) $('auth-dialog').showModal();
  setAuthMode(mode);
}

function setNarrationMode(mode) {
  narrationMode = mode;
  const voiceover = mode === 'voiceover';
  $('mode-translate').classList.toggle('active', !voiceover);
  $('mode-translate').setAttribute('aria-pressed', !voiceover);
  $('mode-voiceover').classList.toggle('active', voiceover);
  $('mode-voiceover').setAttribute('aria-pressed', voiceover);
  $('source-language-group').hidden = voiceover;
  $('story-style-group').hidden = !voiceover;
  $('voiceover-panel').hidden = !voiceover;
  $('source-captions-group').hidden = voiceover;
  $('advanced-narration-summary').textContent = voiceover
    ? 'Tiêu đề và thuật ngữ riêng (tùy chọn)'
    : 'Chủ đề, thuật ngữ và phụ đề nguồn';
  $('review-enabled-label').textContent = voiceover
    ? 'Xem bản nội dung Demo / AI và chỉnh sửa trước khi xuất'
    : 'Duyệt lời dịch trước khi xuất';
  $('review-enabled-note').textContent = voiceover
    ? 'Bạn sẽ xem trước kịch bản khớp từng mốc cảnh, tự do sửa chữ, thêm/tách đoạn hoặc đổi mẫu Demo rồi mới xuất MP4.'
    : 'Trong bản duyệt, bạn có thể sửa lời dịch và nghe lại những đoạn AI đánh dấu.';
  if (voiceover) $('review-enabled').checked = true;
  $('submit-job').querySelector('span').textContent = voiceover ? 'Tạo kịch bản & lồng tiếng AI' : 'Bắt đầu lồng tiếng';
  setError('form-error');
}

function fillFormDemoScript() {
  const style = $('story-style').value || 'storytelling';
  const rawIdea = $('story-prompt').value.trim() || $('narration-topic').value.trim()
    || (source === 'upload' && selectedFile ? selectedFile.name.replace(/\.[^.]+$/, '') : '');
  const topic = rawIdea || 'tác phẩm tâm huyết này';
  const builder = demoFormPresets[style] || demoFormPresets.storytelling;
  $('story-script').value = builder(topic).join('\n');
  toast('Đã tạo bản nội dung mẫu Demo. Bạn có thể chỉnh sửa trực tiếp hoặc gửi để căn theo cảnh video.');
  $('story-script').focus();
}

function setSource(type) {
  source = type;
  for (const option of ['link', 'upload']) {
    const active = option === source;
    $(`${option}-tab`).classList.toggle('active', active);
    $(`${option}-tab`).setAttribute('aria-pressed', active);
    $(`${option}-input-group`).hidden = !active;
  }
  $('video-url').disabled = source !== 'link';
  setError('form-error');
}

function selectFile(file) {
  selectedFile = file;
  selectedDuration = undefined;
  $('filename').textContent = file?.name || 'Chọn hoặc kéo thả video';
  setError('form-error');
  if (!file) return;
  const url = URL.createObjectURL(file);
  const metadata = document.createElement('video');
  const release = () => {
    clearTimeout(timeout);
    metadata.onloadedmetadata = metadata.onerror = null;
    metadata.removeAttribute('src');
    metadata.load();
    URL.revokeObjectURL(url);
  };
  const timeout = setTimeout(release, 5000);
  metadata.preload = 'metadata';
  metadata.onloadedmetadata = () => {
    if (selectedFile === file && Number.isFinite(metadata.duration)) {
      selectedDuration = metadata.duration;
      if (source === 'upload' && $('form-error').hidden) setError('form-error', uploadLimitError());
    }
    release();
  };
  metadata.onerror = release;
  metadata.src = url;
}

function formatRetentionText(hours) {
  if (!Number.isFinite(hours) || hours <= 0) return '';
  return hours >= 24 && hours % 24 === 0 ? `${hours / 24} ngày` : `${hours} giờ`;
}

function formatMegabytesText(megabytes) {
  if (megabytes >= 1024 && megabytes % 1024 === 0) return `${megabytes / 1024} GiB`;
  if (megabytes >= 1024 && megabytes % 256 === 0) {
    return `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(megabytes / 1024)} GiB`;
  }
  return `${new Intl.NumberFormat('vi-VN').format(megabytes)} MiB`;
}

function fallbackModeLabel(info) {
  if (info.minutes == null) return 'Không giới hạn thời lượng';
  if (info.minutes >= 60 && info.minutes % 60 === 0) return `Tối đa ${info.minutes / 60} tiếng`;
  if (info.minutes > 60) return `Tối đa ${Math.floor(info.minutes / 60)} tiếng ${info.minutes % 60} phút`;
  return `Tối đa ${info.minutes} phút`;
}

function updateSourceLimit() {
  const current = durationModes?.[$('duration-mode').value];
  if (!current) return;
  const size = formatMegabytesText(current.megabytes);
  const hold = user && retentionHours ? ` · Giữ tệp tải ${formatRetentionText(retentionHours)}` : '';
  $('source-limit').textContent = `Tệp nguồn tối đa ${size}${hold}`;
}

function uploadLimitError() {
  const mode = durationModes?.[$('duration-mode').value];
  if (!selectedFile || !mode) return '';
  if (selectedFile.size > mode.megabytes * 1024 * 1024) {
    return `Video vượt quá ${formatMegabytesText(mode.megabytes)}.`;
  }
  if (mode.minutes != null && selectedDuration > mode.minutes * 60 + .25) {
    return `Video dài ${videoTime(Math.ceil(selectedDuration))}. Mốc đã chọn (${mode.label || fallbackModeLabel(mode)}) cho phép tối đa ${mode.minutes} phút.`;
  }
  return '';
}

function applyDurationModes(modes, nextRetentionHours = retentionHours) {
  if (!modes || !Object.keys(modes).length) return;
  durationModes = modes;
  retentionHours = nextRetentionHours;
  const select = $('duration-mode');
  const previous = select.value;
  select.replaceChildren(...Object.entries(modes).map(([mode, info]) =>
    new Option(info.label || fallbackModeLabel(info), mode)));
  const keys = Object.keys(modes);
  select.value = Object.hasOwn(modes, previous) ? previous : keys[0];
  select.disabled = false;
  updateSourceLimit();
  if (source === 'upload' && selectedFile) setError('form-error', uploadLimitError());
}

function route() {
  const address = new URL(location.href);
  let target = address.hash.slice(1);
  if (target.startsWith('reset-password=')) {
    const token = target.slice('reset-password='.length);
    address.hash = '';
    address.searchParams.delete('auth');
    history.replaceState(null, '', address);
    target = '';
    if (!authPending) {
      if (/^[a-f0-9]{64}$/.test(token)) {
        resetToken = token;
        openAuth(false, 'reset');
      } else {
        openAuth(false, 'forgot');
        setError('auth-error', 'Liên kết đặt lại mật khẩu không hợp lệ. Hãy yêu cầu liên kết mới.');
      }
    }
  } else if (address.searchParams.get('auth') === 'forgot') {
    address.searchParams.delete('auth');
    history.replaceState(null, '', address);
    if (!authPending) openAuth(false, 'forgot');
  }
  const adminLink = $('admin-link');
  if (target === 'admin' && adminLink) return location.replace(adminLink.href);
  page = Object.hasOwn(pages, target) ? target : 'studio';
  for (const name of Object.keys(pages)) {
    $(`${name}-page`).hidden = name !== page;
    const link = document.querySelector(`.navigation a[href="#${name}"]`);
    if (name === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  $('page-name').textContent = pages[page];
  renderWorkspace();
}

function badge(job) {
  return element('span', `job-status ${job.status}`, job.status === 'running' ? `${job.progress}%` : statuses[job.status]);
}

function videoTime(seconds) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(Math.floor(seconds) % 60).padStart(2, '0')}`;
}

function fileLink(job, type, title, primary) {
  const link = element('a', `button ${primary ? 'button-primary' : 'button-outline'}`);
  link.href = `/api/jobs/${job.id}/files/${type}`;
  link.append(icon(type === 'srt' ? 'captions' : 'download'), document.createTextNode(title));
  return link;
}

function addMp4Download(job, actions, message) {
  if (!downloadOptions || job.burnCaptions) {
    actions.append(fileLink(job, 'mp4', 'Tải MP4', true));
    if (job.burnCaptions) message.textContent = 'Bản MP4 này đã gắn phụ đề vào hình.';
    return;
  }
  const check = element('input');
  check.type = 'checkbox';
  const choice = element('label', 'review-toggle download-choice');
  choice.append(check, document.createTextNode('Có phụ đề'));
  const button = element('button', 'button button-primary');
  button.type = 'button';
  button.append(icon('download'), document.createTextNode('Tải MP4'));
  button.addEventListener('click', async () => {
    const type = check.checked ? 'mp4-captioned' : 'mp4-clean';
    const path = `/jobs/${job.id}/download/${type}`;
    button.disabled = true;
    check.disabled = true;
    message.classList.remove('error-text');
    message.textContent = 'Đang chuẩn bị MP4…';
    try {
      let result = await api(path, { method: 'POST' });
      while (result.preparing) {
        message.textContent = result.queued ? 'Đang chờ lượt xuất MP4…' : 'Đang chuẩn bị MP4…';
        await new Promise((resolve) => setTimeout(resolve, 2000));
        result = await api(path);
      }
      const link = fileLink(job, type, 'Tải MP4', true);
      link.hidden = true;
      link.download = '';
      document.body.append(link);
      link.click();
      link.remove();
      message.textContent = '';
    } catch (error) {
      message.classList.add('error-text');
      message.textContent = error.message;
    } finally {
      button.disabled = false;
      check.disabled = false;
    }
  });
  actions.append(choice, button);
}

function sourceLink(job) {
  if (!job.sourceUrl) return null;
  let url;
  try { url = new URL(job.sourceUrl); }
  catch { return null; }
  if (url.protocol !== 'https:') return null;
  const link = element('a', 'button button-outline', 'Mở video nguồn');
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

async function removeOutput(job, button) {
  if (!confirm('Xóa MP4, phụ đề và tệp đối chiếu trên máy chủ? Mục lịch sử vẫn dùng được.')) return;
  const accountId = user?.id;
  button.disabled = true;
  try {
    const { job: updated, pendingDeletion } = await api(`/jobs/${job.id}/files`, { method: 'DELETE' });
    if (user?.id !== accountId) return;
    jobs = jobs.map((item) => item.id === job.id ? updated : item);
    renderWorkspace();
    toast(pendingDeletion ? 'Đã khóa tải. Tệp sẽ được dọn sau khi lượt tải hoặc xuất đang chạy kết thúc.'
      : 'Đã xóa tệp trên máy chủ.');
  } catch (error) {
    toast(error.message);
    void refreshJobs();
  } finally {
    button.disabled = false;
  }
}

function renderResult() {
  const selected = currentJobId === null ? null : jobs.find((item) => item.id === currentJobId) || jobs[0];
  const job = selected && !['cancelling', 'cancelled'].includes(selected.status) ? selected : null;
  const cancelling = job?.id === cancellingJobId;
  const signature = job ? JSON.stringify([job, cancelling]) : 'empty';
  if (signature === resultSignature) return;
  resultSignature = signature;
  const box = $('result-body');
  if (!job) {
    const empty = element('div', 'result-empty');
    const mark = element('span', 'empty-icon');
    mark.append(icon('clapperboard'));
    empty.append(mark, element('h3', '', 'Chưa có video'), element('p', '', 'Video lồng tiếng và phụ đề sẽ xuất hiện tại đây.'));
    box.replaceChildren(empty);
    return;
  }
  const header = element('div', 'result-heading-row');
  const title = element('div');
  const target = job.targetLanguage || 'vi';
  const detected = job.detectedLanguage ? languageName(job.detectedLanguage) : null;
  const platform = videoPlatforms[job.sourceType];
  const output = languageName(target);
  const details = [platform ?? 'Tệp từ máy', job.duration && videoTime(job.duration),
    detected && `Nguồn ${detected}`].filter(Boolean);
  const meta = element('p', 'result-meta', `${details.join(' · ')} · `);
  const flag = voiceFlag(job.outputVoice);
  if (flag) meta.append(flag, ' ');
  meta.append(`Đầu ra ${output}`);
  title.append(element('h3', 'result-title', job.title), meta);
  header.append(title, badge(job));
  box.replaceChildren(header);
  if (job.status === 'review') {
    if (job.reviewExpired) {
      box.append(element('p', 'result-meta', 'Bản duyệt đã hết hạn lưu.'));
      return;
    }
    const note = element('p', 'result-meta', 'Đối chiếu lời nguồn, chỉnh lời dẫn và cách đọc trước khi tạo giọng.');
    const open = element('button', 'button button-primary review-open', 'Mở bản duyệt');
    open.type = 'button';
    open.addEventListener('click', () => openReview(job));
    box.append(note, open);
    if (job.filesExpiresAt != null) {
      box.append(element('p', 'result-meta download-status', `Duyệt trước ${date.format(job.filesExpiresAt)}.`));
    }
    if (job.error) box.append(element('p', 'error-text', job.error));
    return;
  }
  if (job.status === 'done') {
    if (!job.filesAvailable) {
      box.append(element('p', 'result-meta', 'Tệp kết quả đã hết hạn hoặc đã được xóa.'));
      const link = sourceLink(job);
      if (link) {
        const actions = element('div', 'result-actions');
        actions.append(link);
        box.append(actions);
      }
      return;
    }
    const video = element('video', 'result-video');
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = `/api/jobs/${job.id}/files/preview`;
    video.setAttribute('aria-label', `Xem video lồng tiếng bằng ${output}`);
    if (!job.burnCaptions) {
      const captions = element('track');
      captions.kind = 'subtitles';
      captions.srclang = target;
      captions.label = outputLanguages.get(target)?.native || output;
      captions.src = `/api/jobs/${job.id}/files/captions`;
      captions.default = true;
      video.append(captions);
      video.addEventListener('loadedmetadata', () => {
        if (captions.track && captions.track.mode === 'disabled') captions.track.mode = 'showing';
      }, { once: true });
    }
    const actions = element('div', 'result-actions');
    const message = element('p', 'result-meta download-status');
    message.setAttribute('role', 'status');
    addMp4Download(job, actions, message);
    actions.append(fileLink(job, 'srt', 'Tải phụ đề SRT', false));
    if (job.hasTrace) actions.append(fileLink(job, 'trace', 'Tải đối chiếu', false));
    const remove = element('button', 'button button-outline', 'Xóa tệp trên máy chủ');
    remove.type = 'button';
    remove.addEventListener('click', () => void removeOutput(job, remove));
    actions.append(remove);
    box.append(video, actions);
    if (job.filesExpiresAt != null) {
      box.append(element('p', 'result-meta download-status', `Tải được đến ${date.format(job.filesExpiresAt)}.`));
    }
    box.append(message);
    return;
  }
  if (job.status === 'failed') {
    box.append(element('p', 'error-text', job.error || 'Không xử lý được video.'));
    return;
  }
  if (!['queued', 'running'].includes(job.status)) return;
  const progressLabel = element('div', 'result-progress');
  const statusText = job.stage === 'downloading' && platform ? `Đang tải video từ ${platform}` : stages[job.stage] || stages.queued;
  progressLabel.append(element('span', '', statusText), element('strong', '', `${job.progress}%`));
  const progress = element('progress');
  progress.max = 100;
  progress.value = job.progress;
  progress.setAttribute('aria-label', 'Tiến độ xử lý');
  const steps = element('ol', 'steps');
  const flowStage = { proofreading: 'translating', quality_review: 'translating', loading_voice: 'synthesizing',
    checking_audio: 'exporting' }[job.stage] ?? job.stage;
  const current = flow.findIndex(([step]) => step === flowStage);
  for (let index = 0; index < flow.length; index++) {
    const state = index < current ? 'step-done' : index === current ? 'step-active' : '';
    const item = element('li', state);
    item.append(icon(index < current ? 'circle-check' : index === current ? 'circle-dot' : 'circle'), document.createTextNode(flow[index][1]));
    steps.append(item);
  }
  const actions = element('div', 'result-cancel');
  const cancel = element('button', 'button button-cancel', cancelling ? 'Đang hủy…' : 'Hủy');
  cancel.type = 'button';
  cancel.disabled = cancelling;
  cancel.addEventListener('click', () => cancelJob(job));
  actions.append(cancel);
  box.append(progressLabel, progress, steps, actions);
}

async function cancelJob(job) {
  if (cancellingJobId) return;
  const accountId = user?.id;
  cancellingJobId = job.id;
  renderResult();
  try {
    const { job: updated } = await api(`/jobs/${job.id}/cancel`, { method: 'POST' });
    if (user?.id !== accountId) return;
    jobs = jobs.map((item) => item.id === job.id ? updated : item);
    if (currentJobId === job.id || currentJobId === undefined) currentJobId = null;
  } catch (error) {
    toast(error.message);
  } finally {
    cancellingJobId = undefined;
    renderWorkspace();
    void refreshJobs();
  }
}

function renderList(id, list) {
  const parent = $(id);
  parent.replaceChildren();
  if (!list.length) {
    const empty = element('p', 'empty-list');
    empty.append(icon('film'), document.createTextNode(user ? 'Chưa có tác vụ video.' : 'Đăng nhập để xem video của bạn.'));
    if (!user) {
      const button = element('button', 'text-button', 'Đăng nhập');
      button.addEventListener('click', () => openAuth());
      empty.append(button);
    }
    parent.append(empty);
    return;
  }
  for (const job of list) {
    const row = element('div', 'job-row');
    const item = element('button', 'job-item');
    const mark = element('span', 'job-icon');
    mark.append(icon(job.sourceType === 'upload' ? 'film' : 'play'));
    const label = element('span', 'job-text');
    const meta = element('span', 'job-meta', `${date.format(job.createdAt)} · `);
    const flag = voiceFlag(job.outputVoice);
    if (flag) meta.append(flag, ' ');
    meta.append(languageName(job.targetLanguage || 'vi'));
    if (job.status === 'done' && !job.filesAvailable) meta.append(' · Tệp đã hết hạn hoặc đã xóa');
    label.append(element('span', 'job-title', job.title), meta);
    label.title = `${job.title} — ${meta.textContent}`;
    item.append(mark, label);
    item.type = 'button';
    item.addEventListener('click', () => {
      currentJobId = job.id;
      if (page !== 'studio') location.hash = 'studio';
      else renderWorkspace();
      requestAnimationFrame(() => $('result-heading').scrollIntoView({ block: 'nearest' }));
    });
    row.append(item, badge(job));
    if (id === 'history-list' && ['done', 'failed', 'review', 'cancelled'].includes(job.status)) {
      const remove = element('button', 'icon-button');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Xóa ${job.title}`);
      remove.title = 'Xóa tác vụ';
      remove.append(icon('trash-2'));
      remove.addEventListener('click', async () => {
        if (!confirm(`Xóa tác vụ “${job.title}” và các tệp kết quả?`)) return;
        try {
          await api(`/jobs/${job.id}`, { method: 'DELETE' });
          jobs = jobs.filter((item) => item.id !== job.id);
          if (currentJobId === job.id) currentJobId = undefined;
          renderWorkspace();
          toast('Đã xóa tác vụ.');
        } catch (error) { toast(error.message); }
      });
      row.append(remove);
    }
    parent.append(row);
  }
}

function renderWorkspace() {
  renderResult();
  renderList('recent-list', jobs.slice(0, 5));
  renderList('history-list', jobs);
  refreshIcons();
}

async function refreshJobs() {
  if (!user || refreshPending) return;
  const userId = user.id;
  refreshPending = true;
  try {
    const { jobs: updated, adminPath, durationModes: nextModes, retentionHours: nextRetention } = await api('/jobs');
    if (user?.id !== userId) return;
    updateAdminLink(adminPath);
    if (nextModes && (JSON.stringify(nextModes) !== JSON.stringify(durationModes) || nextRetention !== retentionHours)) {
      applyDurationModes(nextModes, nextRetention);
    }
    if (JSON.stringify(updated) !== JSON.stringify(jobs)) {
      jobs = updated;
      renderWorkspace();
    }
  } catch (error) {
    if (error.status === 401 && user?.id === userId) {
      updateSession(null);
      route();
    }
  } finally { refreshPending = false; }
}

async function openReview(job) {
  try {
    if (!job.audioMode) ({ job } = await api(`/jobs/${job.id}`));
    const draft = await api(`/jobs/${job.id}/draft`);
    review = { job, draft, rows: draft.rows, page: 0 };
    const isVoiceover = draft.narrationMode === 'voiceover';
    $('review-title').textContent = isVoiceover
      ? `Chỉnh sửa kịch bản thuyết minh AI · ${languageName(draft.targetLanguage)}`
      : `Duyệt lời dẫn · ${languageName(draft.targetLanguage)}`;
    $('review-topic').textContent = draft.topic;
    $('review-help').textContent = isVoiceover
      ? 'Bấm vào mốc thời gian để xem phân cảnh video. Bạn có thể sửa tự do từng câu, tách/xóa đoạn hoặc đổi bản mẫu Demo trước khi xuất MP4.'
      : 'Bấm vào mốc thời gian để nghe tiếng gốc. Cách đọc chỉ dùng cho giọng lồng tiếng.';
    const translation = $('review-translation');
    if (isVoiceover) {
      translation.hidden = false;
      const methodLabels = {
        ai_vision: `AI đã xem ${draft.translationSummary?.visionFrames || ''} khung hình video & viết kịch bản (${draft.translationSummary?.models?.join(', ') || 'Gemini'})`,
        ai_script: `AI đã biên soạn kịch bản (${draft.translationSummary?.models?.join(', ') || 'LLM'})`,
        user_script: 'Đã căn nhịp theo kịch bản bạn nhập · Hãy kiểm tra và tinh chỉnh nếu cần',
        demo_template: 'Bản nội dung mẫu Demo theo phân cảnh · Hãy chỉnh sửa nội dung cho khớp video của bạn',
      };
      translation.textContent = `${methodLabels[draft.sourceMethod] || methodLabels.demo_template} · Phong cách: ${draft.storyStyleLabel || 'Kể chuyện'}`;
    } else {
      translation.hidden = draft.sourceLanguage === draft.targetLanguage;
      const summary = draft.translationSummary;
      if (summary) {
        const parts = [];
        if (summary.llmRows) parts.push(`${summary.models.join(', ')} · ${summary.llmRows} đoạn`);
        if (summary.localRows) parts.push(`M2M100 dự phòng · ${summary.localRows} đoạn`);
        if (summary.error) parts.push(summary.error);
        translation.textContent = parts.join(' | ');
      } else translation.textContent = 'Dịch cục bộ bằng M2M100';
    }
    const demoTools = $('review-demo-tools');
    const templates = draft.demoTemplates ? Object.entries(draft.demoTemplates) : [];
    demoTools.hidden = !isVoiceover || !templates.length;
    if (isVoiceover && templates.length) {
      const demoSelect = $('review-demo-select');
      demoSelect.replaceChildren(...templates.map(([key, item]) => new Option(item.label, key)));
      if (draft.storyStyle && draft.demoTemplates[draft.storyStyle]) demoSelect.value = draft.storyStyle;
    }
    const proof = draft.proofreading;
    const proofreading = $('review-proofreading');
    proofreading.hidden = !proof;
    if (proof) {
      proofreading.textContent = `AI soát lời ${proof.checkedRows}/${proof.totalRows} đoạn · ${proof.correctedRows} đoạn được sửa · ${proof.pronunciationRows} đoạn có gợi ý cách đọc`;
      if (proof.reviewedRows !== undefined) {
        proofreading.textContent += ` · Đối chiếu nghĩa ${proof.reviewedRows}/${proof.totalRows} · ${proof.repairedRows} đoạn hiệu chỉnh`;
      }
    }
    $('review-preview').src = `/api/jobs/${job.id}/source`;
    $('review-import').value = '';
    $('review-filter').checked = false;
    $('review-gap-action').value = draft.gapAction ?? '';
    setError('review-error');
    renderReview();
    $('review-dialog').showModal();
  } catch (error) { toast(error.message); }
}

function reviewField(row, key, label, { number = false, max = 800 } = {}) {
  const field = element('label', 'review-field', label);
  const input = element(number ? 'input' : 'textarea');
  input.value = row[key] ?? '';
  if (number) {
    input.type = 'number';
    input.step = '0.001';
    input.min = '0';
    input.max = review.draft.duration;
  } else {
    input.rows = key === 'text' ? 2 : 1;
    input.maxLength = max;
    input.dir = 'auto';
    input.lang = review.draft.targetLanguage;
  }
  input.addEventListener('input', () => {
    row[key] = number ? (input.value ? Number(input.value) : null) : input.value;
    if (key === 'text' && row.suggestedShort) {
      row.suggestedShort = '';
      input.closest('.review-card').querySelector('.review-short-hint')?.remove();
    }
  });
  field.append(input);
  return field;
}

function needsReview(row) {
  return Boolean(row.warnings?.length || row.blockers?.length);
}

function playReviewSource(start) {
  const preview = $('review-preview');
  preview.currentTime = Number(start);
  void preview.play().catch(() => {});
}

function reviewEntries() {
  const gaps = uncoveredSpeech(review.draft.quality?.speechReview ?? [], review.rows);
  const entries = [
    ...gaps.map((gap) => ({ gap, start: gap.start, flagged: true })),
    ...review.rows.map((row) => ({ row, start: row.start, flagged: needsReview(row) })),
  ].sort((first, second) => first.start - second.start);
  return { entries, gaps };
}

function renderReview(focusRow) {
  const { entries, gaps } = reviewEntries();
  const flagged = entries.filter((entry) => entry.flagged);
  const recovered = review.draft.asrRetry?.recovered ?? 0;
  const coverage = $('review-coverage');
  const keepSource = review.job.audioMode === 'mix';
  coverage.hidden = !recovered && !gaps.length;
  coverage.textContent = [recovered ? `AI đã tìm lại ${recovered} cụm lời thoại` : '',
    gaps.length ? `${gaps.length} khoảng chưa có lời lồng${keepSource ? ', sẽ giữ tiếng gốc khi xuất' : ''}` : '']
    .filter(Boolean).join(' · ');
  $('review-gap-option').hidden = keepSource || !gaps.length;
  $('review-filter-label').hidden = !flagged.length;
  const visible = flagged.length && $('review-filter').checked ? flagged : entries;
  const count = Math.max(1, Math.ceil(visible.length / rowsPerPage));
  const focusIndex = visible.findIndex(({ row }) => focusRow && row === focusRow);
  review.page = focusIndex >= 0 ? Math.floor(focusIndex / rowsPerPage) : Math.min(review.page, count - 1);
  $('review-page').textContent = `${review.page + 1} / ${count}`;
  $('review-prev').disabled = review.page === 0;
  $('review-next').disabled = review.page + 1 >= count;
  const start = review.page * rowsPerPage;
  let focusInput;
  const isVoiceover = review.draft.narrationMode === 'voiceover';
  const cards = visible.slice(start, start + rowsPerPage).map(({ row, gap }) => {
    const card = element('section', 'review-card');
    const { start, end } = row ?? gap;
    const timeLabel = isVoiceover ? `${videoTime(start)}–${videoTime(end)} · Xem phân cảnh` : `${videoTime(start)}–${videoTime(end)} · Nghe tiếng gốc`;
    const time = element('button', 'text-button review-time', timeLabel);
    time.type = 'button';
    time.addEventListener('click', () => playReviewSource(start));
    if (gap) {
      const add = element('button', 'button button-outline', 'Thêm lời dẫn');
      add.type = 'button';
      add.addEventListener('click', () => {
        const entry = { start, end, text: '', warnings: ['Nhập lời dẫn sau khi nghe tiếng gốc.'] };
        const index = review.rows.findIndex((item) => item.start > start);
        review.rows.splice(index < 0 ? review.rows.length : index, 0, entry);
        renderReview(entry);
      });
      card.append(time, element('p', 'review-warning', 'AI phát hiện tiếng nói nhưng chưa nhận diện đủ rõ.'), add);
      return card;
    }
    const source = row.source || review.draft.sourceCues
      .filter((cue) => row.start < cue.end && row.end > cue.start).map((cue) => cue.text).join(' ');
    const extra = element('details', 'review-extra');
    const times = element('div', 'review-times');
    times.append(reviewField(row, 'start', 'Bắt đầu (giây)', { number: true }), reviewField(row, 'end', 'Kết thúc (giây)', { number: true }));
    extra.append(element('summary', '', 'Chỉnh mốc, nhịp và cách đọc'), times,
      reviewField(row, 'short', 'Lời ngắn hơn khi thiếu thời gian'),
      reviewField(row, 'spoken', 'Cách đọc tùy chỉnh cho cả đoạn', { max: 880 }));
    const head = element('div', 'review-card-head');
    head.append(time);
    if (isVoiceover) {
      const rowActions = element('div', 'review-row-actions');
      if (end - start >= 1.6) {
        const splitBtn = element('button', 'text-button', 'Tách đôi cảnh');
        splitBtn.type = 'button';
        splitBtn.addEventListener('click', () => {
          const mid = Number(((row.start + row.end) / 2).toFixed(3));
          const originalEnd = row.end;
          row.end = Number(Math.max(row.start + 0.3, mid - 0.1).toFixed(3));
          const nextEntry = {
            start: mid, end: originalEnd, source: 'Phân cảnh tách thêm',
            text: '', short: '', spoken: '', label: '',
          };
          const idx = review.rows.indexOf(row);
          review.rows.splice(idx + 1, 0, nextEntry);
          renderReview(nextEntry);
        });
        rowActions.append(splitBtn);
      }
      if (review.rows.length > 1) {
        const delBtn = element('button', 'text-button review-delete-btn', 'Xóa đoạn');
        delBtn.type = 'button';
        delBtn.addEventListener('click', () => {
          review.rows = review.rows.filter((item) => item !== row);
          renderReview();
        });
        rowActions.append(delBtn);
      }
      head.append(rowActions);
    }
    const sourceLine = element('p', 'review-source', source);
    sourceLine.dir = 'auto';
    sourceLine.lang = review.draft.sourceLanguage;
    card.append(head, sourceLine);
    if (row.rawSource && row.rawSource !== source) card.append(element('p', 'review-source', `Nhận diện gốc (trước AI chuẩn hóa) · ${row.rawSource}`));
    if (row.translation && row.translation !== row.text) card.append(element('p', 'review-source', `Bản dịch máy · ${row.translation}`));
    for (const warning of row.warnings ?? []) card.append(element('p', 'review-warning', warning));
    const issues = Array.isArray(row.qualityReview) ? row.qualityReview : [row.qualityReview];
    for (const issue of issues) {
      if (!issue?.sourceQuote) continue;
      const evidence = element('p', 'review-source',
        `${issue.repaired ? 'Nguồn đối chiếu cho đoạn AI đã sửa' : 'Trích lời nguồn cần đối chiếu'} · ${issue.sourceQuote}`);
      evidence.dir = 'auto';
      card.append(evidence);
    }
    const narrationField = reviewField(row, 'text', 'Lời dẫn');
    if (row === focusRow) focusInput = narrationField.querySelector('textarea');
    card.append(narrationField, reviewField(row, 'label', 'Nhãn dưới video', { max: 82 }));
    if (row.suggestedShort) {
      const suggestion = element('p', 'review-source review-short-hint', `Khi thiếu thời gian, AI có thể đọc · ${row.suggestedShort} `);
      const discard = element('button', 'text-button', 'Bỏ gợi ý');
      discard.type = 'button';
      discard.addEventListener('click', () => { row.suggestedShort = ''; suggestion.remove(); });
      suggestion.append(discard);
      card.append(suggestion);
    }
    if (row.pronunciations?.length) {
      const hints = row.pronunciations.map(({ term, reading }) => `${term} → ${reading}`).join(' · ');
      const note = element('p', 'review-source', `Cách đọc AI gợi ý · ${hints}`);
      note.dir = 'auto';
      card.append(note);
    }
    card.append(extra);
    return card;
  });
  $('review-rows').replaceChildren(...cards);
  $('review-rows').scrollTop = 0;
  focusInput?.focus();
}

$('close-review').addEventListener('click', () => $('review-dialog').close());
$('review-dialog').addEventListener('close', () => {
  $('review-preview').removeAttribute('src');
  $('review-preview').load();
});
for (const [id, offset] of [['review-prev', -1], ['review-next', 1]]) {
  $(id).addEventListener('click', () => { review.page += offset; renderReview(); });
}
$('review-filter').addEventListener('change', () => { review.page = 0; renderReview(); });
$('review-apply-demo').addEventListener('click', () => {
  const key = $('review-demo-select').value;
  const preset = review?.draft?.demoTemplates?.[key];
  if (!preset?.rows?.length) return;
  review.rows = preset.rows.map((item) => ({
    start: item.start, end: item.end, source: item.sceneNote,
    text: item.text, short: item.short || '', spoken: '', label: '',
  }));
  review.page = 0;
  setError('review-error');
  renderReview();
  toast(`Đã áp dụng mẫu Demo: ${preset.label}. Bạn có thể chỉnh sửa lại trước khi xuất.`);
});
$('review-add-row').addEventListener('click', () => {
  if (!review) return;
  const duration = review.draft.duration;
  const ordered = [...review.rows].sort((a, b) => a.start - b.start);
  const last = ordered.at(-1);
  let start = last ? Number(Math.min(duration - 0.5, last.end + 0.15).toFixed(3)) : 0;
  let end = Number(Math.min(duration, start + 3.5).toFixed(3));
  if (end - start < 0.3 && last && last.end - last.start >= 1.2) {
    const mid = Number(((last.start + last.end) / 2).toFixed(3));
    const prevEnd = last.end;
    last.end = Number(Math.max(last.start + 0.3, mid - 0.1).toFixed(3));
    start = mid;
    end = prevEnd;
  }
  if (end - start < 0.2) return setError('review-error', 'Cuối video không còn khoảng trống. Hãy tách đôi một phân cảnh đang có.');
  const entry = { start, end, source: 'Phân đoạn mới bạn thêm', text: '', short: '', spoken: '', label: '' };
  review.rows.push(entry);
  review.rows.sort((a, b) => a.start - b.start);
  setError('review-error');
  renderReview(entry);
});
$('review-import').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (file.size > 384 * 1024) throw new Error('Tệp bản duyệt quá lớn.');
    const imported = JSON.parse(await file.text());
    if (!Array.isArray(imported.rows) || !imported.rows.length || imported.rows.some((row) =>
      !row || typeof row.text !== 'string' || !Number.isFinite(row.start) || !Number.isFinite(row.end))) {
      throw new Error('Tệp cần có danh sách rows với start, end và text.');
    }
    review.rows = imported.rows.map(({ start, end, text, short, spoken, label }) => ({ start, end, text, short, spoken, label }));
    review.page = 0;
    setError('review-error');
    renderReview();
  } catch (error) { setError('review-error', error.message); }
});
$('review-approve').addEventListener('click', async () => {
  const button = $('review-approve');
  button.disabled = true;
  setError('review-error');
  try {
    const rows = review.rows.map(({ start, end, text, short, suggestedShort, spoken, label }) =>
      ({ start, end, text, short: short || suggestedShort, spoken, label }));
    const gapAction = $('review-gap-action').value;
    if (review.job.audioMode === 'replace' && !gapAction && reviewEntries().gaps.length) {
      renderReview();
      $('review-gap-action').focus();
      return setError('review-error', 'Thêm lời dẫn hoặc chọn cách xử lý các khoảng chưa có lời lồng.');
    }
    const { job } = await api(`/jobs/${review.job.id}/approve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows, gapAction }),
    });
    jobs = jobs.map((previous) => previous.id === job.id ? job : previous);
    $('review-dialog').close();
    if (pendingReviewId === job.id) {
      pendingReviewId = undefined;
      setError('form-error');
    }
    renderWorkspace();
    void refreshJobs();
  } catch (error) { setError('review-error', error.message); }
  finally { button.disabled = false; }
});

for (const item of ['link', 'upload']) $(`${item}-tab`).addEventListener('click', () => setSource(item));
$('mode-translate').addEventListener('click', () => setNarrationMode('translate'));
$('mode-voiceover').addEventListener('click', () => setNarrationMode('voiceover'));
$('fill-demo-script').addEventListener('click', fillFormDemoScript);
$('duration-mode').addEventListener('change', () => {
  updateSourceLimit();
  setError('form-error', source === 'upload' ? uploadLimitError() : '');
});
$('video-file').addEventListener('change', (event) => selectFile(event.target.files[0]));
for (const name of ['dragenter', 'dragover']) $('dropzone').addEventListener(name, (event) => {
  event.preventDefault();
  $('dropzone').classList.add('dragging');
});
for (const name of ['dragleave', 'drop']) $('dropzone').addEventListener(name, (event) => {
  event.preventDefault();
  $('dropzone').classList.remove('dragging');
  if (name === 'drop' && event.dataTransfer.files[0]) selectFile(event.dataTransfer.files[0]);
});

$('paste').addEventListener('click', async () => {
  try {
    $('video-url').value = (await navigator.clipboard.readText()).trim();
    setError('form-error');
  } catch {
    toast('Dán liên kết bằng Ctrl+V hoặc menu của trình duyệt.');
  }
  $('video-url').focus();
});

$('target-language').addEventListener('change', updateVoiceChoices);
$('output-voice').addEventListener('change', updateVoiceMark);
$('preview-voice').addEventListener('click', () => void toggleVoicePreview());
$('form-open-review').addEventListener('click', () => {
  if (pendingReviewId) void openReview({ id: pendingReviewId });
});
$('job-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  stopVoicePreview();
  setError('form-error');
  const url = $('video-url').value.trim();
  if (source === 'link' && !url) return setError('form-error', 'Hãy dán liên kết video công khai (YouTube, TikTok, Facebook hoặc web ngoài).');
  if (source === 'upload' && !selectedFile) return setError('form-error', 'Hãy chọn một tệp video.');
  const durationMode = $('duration-mode').value;
  const limitError = source === 'upload' && uploadLimitError();
  if (limitError) return setError('form-error', limitError);
  if (!user) return openAuth(true);
  if (!ready) return setError('form-error', 'Mô hình chưa sẵn sàng. Kiểm tra hướng dẫn cài đặt phía trên.');
  const form = new FormData(event.currentTarget);
  form.set('sourceType', source);
  if (narrationMode === 'voiceover') form.set('sourceLanguage', 'auto');
  if (source === 'upload') form.set('video', selectedFile);
  else form.set('url', url);
  const glossaryLines = $('narration-glossary').value.split('\n').map((line) => line.trim()).filter(Boolean);
  const glossary = glossaryLines.map((line) => {
    const pivot = line.indexOf('=');
    return pivot < 0 ? { source: '', target: '' } : { source: line.slice(0, pivot).trim(), target: line.slice(pivot + 1).trim() };
  });
  if (glossary.length > 20 || glossary.some((entry) => !entry.source || !entry.target)) {
    return setError('form-error', 'Nhập tối đa 20 thuật ngữ, mỗi dòng theo mẫu thuật ngữ nguồn = thuật ngữ đầu ra.');
  }
  const narrationPayload = {
    review: $('review-enabled').checked, topic: $('narration-topic').value.trim(), glossary,
    target: $('target-language').value, voice: $('output-voice').value,
  };
  if (narrationMode === 'voiceover') {
    Object.assign(narrationPayload, {
      narrationMode: 'voiceover',
      storyStyle: $('story-style').value,
      storyPrompt: $('story-prompt').value.trim(),
      storyScript: $('story-script').value.trim(),
      aiPolish: $('story-ai-polish').checked,
    });
  }
  form.set('narration', JSON.stringify(narrationPayload));
  const captions = narrationMode === 'voiceover' ? null : $('source-captions').files[0];
  if (captions) {
    if ($('source-language').value === 'auto') return setError('form-error', 'Hãy chọn ngôn ngữ của tệp phụ đề.');
    form.set('sourceCaptions', captions);
  }
  const button = $('submit-job');
  const label = button.querySelector('span');
  button.disabled = true;
  label.textContent = source === 'upload' ? 'Đang gửi video…' : 'Đang tạo tác vụ…';
  try {
    const { job } = await api('/jobs', { method: 'POST', headers: { 'X-VidFlow-Duration-Mode': durationMode }, body: form });
    currentJobId = job.id;
    jobs = [job, ...jobs.filter((item) => item.id !== job.id)];
    renderWorkspace();
    void refreshJobs();
  } catch (error) {
    if (error.status === 401) {
      updateSession(null);
      renderWorkspace();
      openAuth(true);
    } else {
      setError('form-error', error.message);
      pendingReviewId = error.reviewJobId;
      $('form-open-review').hidden = !pendingReviewId;
    }
  } finally {
    button.disabled = false;
    label.textContent = narrationMode === 'voiceover' ? 'Tạo kịch bản & lồng tiếng AI' : 'Bắt đầu lồng tiếng';
  }
});

$('open-auth').addEventListener('click', () => openAuth());
$('close-auth').addEventListener('click', () => $('auth-dialog').close());
$('auth-dialog').addEventListener('cancel', (event) => { if (authPending) event.preventDefault(); });
$('auth-dialog').addEventListener('close', () => {
  resumeSubmission = false;
  resetToken = undefined;
  clearPasswords();
});
$('switch-auth').addEventListener('click', () => setAuthMode(authMode === 'login' ? 'register' : 'login'));
$('forgot-auth').addEventListener('click', () => setAuthMode('forgot'));
$('auth-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (authPending) return;
  setError('auth-error');
  setError('auth-message');
  const payload = Object.fromEntries(new FormData(event.currentTarget));
  if (authMode === 'reset') {
    if (payload.password !== $('auth-confirm').value) {
      setError('auth-error', 'Hai ô mật khẩu chưa khớp.');
      $('auth-confirm').focus();
      return;
    }
    payload.token = resetToken;
  }
  authPending = true;
  const actions = ['auth-submit', 'switch-auth', 'forgot-auth', 'close-auth'];
  for (const id of actions) $(id).disabled = true;
  hidePassword();
  hideConfirmation();
  const endpoint = { login: '/login', register: '/register', forgot: '/forgot-password', reset: '/reset-password' }[authMode];
  try {
    const result = await api(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (authMode === 'forgot') {
      setError('auth-message', result.message);
      return;
    }
    if (authMode === 'reset') {
      updateSession(null);
      setAuthMode('login');
      setError('auth-message', 'Đã đặt lại mật khẩu. Hãy đăng nhập bằng mật khẩu mới.');
      route();
      return;
    }
    const resume = resumeSubmission;
    updateSession(result.user, result.durationModes, result.retentionHours);
    $('auth-dialog').close();
    $('auth-password').value = '';
    route();
    void refreshJobs();
    if (resume) $('job-form').requestSubmit();
  } catch (error) { setError('auth-error', error.message); }
  finally {
    authPending = false;
    for (const id of actions) $(id).disabled = false;
  }
});

$('logout').addEventListener('click', async () => {
  try {
    await api('/logout', { method: 'POST' });
    const session = await api('/session').catch(() => null);
    updateSession(null, session?.limits?.durationModes, session?.limits?.retentionHours);
    route();
    toast('Đã đăng xuất.');
  } catch (error) { toast(error.message); }
});

async function syncLiveSessionLimits() {
  if (document.visibilityState === 'hidden') return;
  try {
    const session = await api('/session');
    if ((session.user?.id ?? null) === (user?.id ?? null)) {
      const nextModes = session.limits?.durationModes;
      const nextRetention = session.limits?.retentionHours;
      if (nextModes && (JSON.stringify(nextModes) !== JSON.stringify(durationModes) || nextRetention !== retentionHours)) {
        applyDurationModes(nextModes, nextRetention);
      }
    }
  } catch { /* Ignore background sync errors */ }
}

window.addEventListener('focus', () => { void syncLiveSessionLimits(); });
document.addEventListener('visibilitychange', () => { void syncLiveSessionLimits(); });
window.addEventListener('hashchange', route);
window.addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });

async function init() {
  setSource('link');
  refreshIcons();
  try {
    const session = await api('/session');
    ready = session.ready;
    outputLanguages = new Map((session.outputLanguages ?? []).map((entry) => [entry.code, entry]));
    if (outputLanguages.size) {
      const choices = [...outputLanguages.values()];
      $('source-language').append(...choices.map(({ code, name }) => new Option(name, code)));
      const target = $('target-language');
      target.replaceChildren(...choices.filter(({ voices }) => voices).map(({ code, name, native }) =>
        new Option(native === name ? name : `${name} · ${native}`, code)));
      target.value = 'vi';
      target.disabled = false;
      updateVoiceChoices();
    }
    downloadOptions = session.downloadOptions === true;
    $('engine-dot').classList.toggle('ready', ready);
    $('engine-label').textContent = ready ? 'Studio sẵn sàng' : 'Cần cài mô hình';
    $('setup-banner').hidden = ready;
    updateSession(session.user, session.limits.durationModes, session.limits.retentionHours);
  } catch {
    $('engine-label').textContent = 'Mất kết nối';
    toast('Không kết nối được với VidFlow Studio. Hãy tải lại trang.');
  }
  route();
  void refreshJobs();
  setInterval(refreshJobs, 2200);
}

void init();

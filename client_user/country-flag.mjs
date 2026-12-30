export function voiceRegion(voice) {
  return /^[a-z]{2,3}\/[a-z]{2,3}_([A-Z]{2})\//.exec(voice || '')?.[1];
}

export function countryFlag(code, label = '') {
  const flag = document.createElement('img');
  flag.className = 'country-flag';
  flag.width = 22;
  flag.height = 22;
  flag.alt = label;
  if (label) flag.title = label;
  flag.addEventListener('error', () => { flag.hidden = true; }, { once: true });
  flag.src = `/assets/flags/${encodeURIComponent(code)}.png`;
  return flag;
}

export function setupPasswordVisibility(button) {
  const input = document.getElementById(button.getAttribute('aria-controls'));
  function showPassword(visible) {
    input.type = visible ? 'text' : 'password';
    button.setAttribute('aria-pressed', String(visible));
    button.title = visible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu';
  }
  button.addEventListener('click', () => showPassword(input.type === 'password'));
  return () => showPassword(false);
}

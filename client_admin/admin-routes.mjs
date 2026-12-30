export const adminHome = '/admin';

export function adminPage(path) {
  if (['/admin', '/admin/', '/admin/overview'].includes(path)) return 'overview';
  if (path === '/admin/users') return 'users';
  if (path === '/admin/limits') return 'limits';
  if (path === '/admin/jobs') return 'jobs';
  if (path === '/admin/storage') return 'storage';
  if (path === '/admin/downloads') return 'downloads';
  if (path === '/admin/audit') return 'audit';
  if (/^\/admin\/users\/[a-z0-9_-]{1,64}$/i.test(path)) return 'user';
  return null;
}

export function adminDestination(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\\#\u0000-\u001f\u007f]/.test(value)) return adminHome;
  const path = value.split('?', 1)[0];
  return adminPage(path) ? value : adminHome;
}


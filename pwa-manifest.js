// Select one manifest before the browser checks the installed application.
// Both layouts retain the same application ID, scope and start URL.
{
  // An installed Windows app can open narrower than the mobile breakpoint.
  // Resizing its window must not switch a PDF draft to the mobile TXT flow.
  const windowsApp = matchMedia('(display-mode: standalone)').matches
    && (navigator.userAgentData?.platform === 'Windows' || /Windows NT/u.test(navigator.userAgent));
  if (windowsApp) {
    document.documentElement.classList.add('desktop-pwa');
    for (const icon of document.querySelectorAll('link[rel=icon]')) {
      icon.media = icon.media.includes('min-width') ? 'all' : 'not all';
    }
  }
  const link = document.createElement('link');
  link.rel = 'manifest';
  link.href = !windowsApp && matchMedia('(max-width: 860px)').matches
    ? './manifest-mobile.webmanifest' : './manifest.webmanifest';
  document.head.append(link);
}

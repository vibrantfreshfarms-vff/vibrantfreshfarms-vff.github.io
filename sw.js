const BASE=new URL('.',self.location.href);
const CACHE='vff-shell-v26-local-first-offline';
const SHELL=[
  new URL('./',BASE).pathname,
  new URL('./index.html',BASE).pathname,
  new URL('./manifest.webmanifest',BASE).pathname,
  new URL('./icon.svg',BASE).pathname,
  new URL('./assets/vibrant-mark.png',BASE).pathname,
  new URL('./assets/vibrant-fresh-farms-logo.png',BASE).pathname,
  new URL('./assets/mobile-login-art.png',BASE).pathname
];
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
  const u=new URL(event.request.url);
  if(u.origin!==location.origin||u.pathname.includes('/api/')) return; // Never cache API or private farm data.
  if(event.request.method!=='GET') return;
  event.respondWith(fetch(event.request).then(res=>{if(res.ok){const copy=res.clone();caches.open(CACHE).then(c=>c.put(event.request,copy));}return res;}).catch(()=>caches.match(event.request).then(r=>r||caches.match(new URL('./index.html',BASE).pathname))));
});

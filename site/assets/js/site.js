/* ==========================================================================
   Lia Subs — site vitrine : routeur par onglets, animations, compte Discord
   ========================================================================== */
(() => {
  'use strict';

  const CFG = window.LIASUBS_SITE_CONFIG || {};
  const ROUTES = ['accueil', 'fonctionnalites', 'montage-ia', 'reels', 'telechargement', 'compte', 'faq'];
  const TITLES = {
    accueil: 'Lia Subs — Sous-titres, clips et montage IA, 100 % local',
    fonctionnalites: 'Fonctionnalités — Lia Subs',
    'montage-ia': 'Montage IA — Lia Subs',
    reels: 'Style Reels — Lia Subs',
    telechargement: 'Téléchargement — Lia Subs',
    compte: 'Compte Discord — Lia Subs',
    faq: 'FAQ — Lia Subs',
  };
  const DISCORD = {
    authorizeUrl: 'https://discord.com/oauth2/authorize',
    apiBase: 'https://discord.com/api',
    cdnBase: 'https://cdn.discordapp.com',
  };
  const LS_CLIENT = 'liasubs.site.clientId';
  const LS_ENDPOINTS = 'liasubs.site.endpoints';
  const SS_STATE = 'liasubs.site.oauthState';
  const SS_TOKEN = 'liasubs.site.token';
  const SS_PROFILE = 'liasubs.site.profile';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }
  function storageGet(store, key) {
    try { return store.getItem(key); } catch { return null; }
  }
  function storageSet(store, key, value) {
    try { store.setItem(key, value); return true; } catch { return false; }
  }
  function storageRemove(store, key) {
    try { store.removeItem(key); } catch { /* ignoré */ }
  }
  function jsonGet(store, key) {
    try { const raw = store.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
  }
  function formatSize(mb) {
    const n = Number(mb);
    if (!Number.isFinite(n) || n <= 0) return '—';
    return n.toFixed(1).replace('.', ',');
  }

  /* --------------------------------- Toasts -------------------------------- */

  const toastRoot = $('#toast-root');
  function toast(message, kind = 'ok') {
    if (!toastRoot) return;
    const el = document.createElement('div');
    el.className = `toast${kind === 'error' ? ' is-error' : ''}`;
    el.innerHTML = `<svg><use href="#${kind === 'error' ? 'i-alert' : 'i-check'}"/></svg><span>${escapeHtml(message)}</span>`;
    toastRoot.appendChild(el);
    window.setTimeout(() => {
      el.classList.add('is-out');
      window.setTimeout(() => el.remove(), 320);
    }, 2600);
  }

  /* -------------------------- Configuration & liens ------------------------ */

  function applyConfig() {
    const version = CFG.version || '1.0.0';
    $$('[data-version]').forEach((el) => { el.textContent = version; });
    $$('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });
    for (const kind of ['setup', 'portable']) {
      const f = (CFG.files && CFG.files[kind]) || null;
      if (!f) continue;
      const base = CFG.downloadBase || 'downloads/';
      const href = /^(https?:|\/)/.test(f.name) ? f.name : `${base}${f.name}`;
      const link = $(`[data-dl="${kind}"]`);
      if (link) {
        link.setAttribute('href', href);
        link.setAttribute('download', f.name);
      }
      $$(`[data-file-name="${kind}"]`).forEach((el) => { el.textContent = f.name; });
      $$(`[data-file-size="${kind}"]`).forEach((el) => { el.textContent = formatSize(f.sizeMB); });
      $$(`[data-file-sha="${kind}"]`).forEach((el) => { el.textContent = f.sha256 || '—'; });
      $$(`[data-file-sha-full="${kind}"]`).forEach((el) => { el.textContent = f.sha256 || '—'; });
      // Remplace le nom de fichier dans la commande PowerShell si présent
      $$('code').forEach((code) => {
        if (code.textContent && code.textContent.includes('Lia-Subs-Setup-')) {
          code.textContent = code.textContent.replace(/Lia-Subs-Setup-[^\s]+\.exe/, (CFG.files.setup && CFG.files.setup.name) || 'Lia-Subs-Setup.exe');
        }
      });
    }
  }

  /* ------------------------------- Routeur SPA ------------------------------ */

  const header = $('#site-header');
  const nav = $('#main-nav');
  const navToggle = $('#nav-toggle');
  let currentRoute = null;

  function closeMobileNav() {
    if (!nav) return;
    nav.classList.remove('is-open');
    if (navToggle) navToggle.setAttribute('aria-expanded', 'false');
  }

  function routeFromHash() {
    const raw = (location.hash || '').replace(/^#\/?/, '').split('?')[0].trim();
    return ROUTES.includes(raw) ? raw : 'accueil';
  }

  const revealObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-in');
            revealObserver.unobserve(entry.target);
            if (entry.target.hasAttribute('data-count-host') || entry.target.querySelector('[data-count]')) animateCounters(entry.target);
          }
        }
      }, { threshold: 0.1, rootMargin: '0px 0px -6% 0px' })
    : null;

  function primeReveals(page) {
    const items = $$('[data-reveal]', page);
    if (!revealObserver) {
      items.forEach((el) => el.classList.add('is-in'));
      animateCounters(page);
      return;
    }
    items.forEach((el) => {
      el.classList.remove('is-in');
      revealObserver.unobserve(el);
      revealObserver.observe(el);
    });
    // Filet de sécurité : si l'observateur ne se déclenche pas, on révèle au moins ce qui est déjà à l'écran.
    window.setTimeout(() => {
      if (!page.classList.contains('is-active')) return;
      items.forEach((el) => {
        if (el.classList.contains('is-in')) return;
        const rect = el.getBoundingClientRect();
        if (rect.top < window.innerHeight + 80 && rect.bottom > -80) el.classList.add('is-in');
      });
    }, 1500);
  }

  const animateCounters = (root) => {
    $$('[data-count]', root).forEach((el) => {
      if (el.dataset.counted === '1') return;
      el.dataset.counted = '1';
      const target = Number(el.dataset.count || '0');
      if (!Number.isFinite(target) || target === 0 || reduceMotion) {
        el.textContent = target.toLocaleString('fr-FR');
        return;
      }
      const start = performance.now();
      const duration = 1100;
      const tick = (now) => {
        const p = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - p, 3);
        el.textContent = Math.round(target * eased).toLocaleString('fr-FR');
        if (p < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  };

  function navigate(route, opts = {}) {
    const next = ROUTES.includes(route) ? route : 'accueil';
    currentRoute = next;
    $$('.page').forEach((page) => page.classList.toggle('is-active', page.dataset.page === next));
    $$('.nav-link').forEach((link) => {
      const active = link.dataset.route === next;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
    });
    document.title = TITLES[next] || TITLES.accueil;
    closeMobileNav();
    if (!opts.keepScroll) window.scrollTo({ top: 0, behavior: 'auto' });
    const page = $(`#page-${next}`);
    if (page) primeReveals(page);
    // Vidéos : seule la page visible joue
    $$('.page video').forEach((video) => {
      const inActive = !!video.closest(`#page-${next}`);
      if (!inActive) {
        try { video.pause(); } catch { /* ignoré */ }
      } else if (video.dataset.autoplay === '1') {
        try { const p = video.play(); if (p && p.catch) p.catch(() => undefined); } catch { /* ignoré */ }
      }
    });
    if (next === 'compte') {
      void refreshAccountSession().then(renderAccount);
    }
    window.dispatchEvent(new CustomEvent('lia:route', { detail: { route: next } }));
  }

  window.addEventListener('hashchange', () => navigate(routeFromHash()));

  if (navToggle && nav) {
    navToggle.addEventListener('click', () => {
      const open = nav.classList.toggle('is-open');
      navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.addEventListener('click', (event) => {
      if (!nav.classList.contains('is-open')) return;
      if (event.target.closest('#main-nav') || event.target.closest('#nav-toggle')) return;
      closeMobileNav();
    });
  }

  window.addEventListener('scroll', () => {
    if (header) header.classList.toggle('is-scrolled', window.scrollY > 8);
  }, { passive: true });

  /* ------------------------------- Effets visuels --------------------------- */

  // Bandeau de chiffres et compteurs
  function setupCounters() {
    const home = $('#page-accueil');
    if (home) $$('[data-count]', home).forEach((el) => el.dataset.counted = '0');
  }

  // Inclinaison de la fenêtre d'aperçu dans le hero
  const heroVisual = $('#hero-tilt');
  const heroWindow = $('#hero-window');
  if (heroVisual && heroWindow) {
    heroVisual.addEventListener('pointermove', (event) => {
      if (reduceMotion) return;
      const rect = heroVisual.getBoundingClientRect();
      const px = (event.clientX - rect.left) / rect.width;
      const py = (event.clientY - rect.top) / rect.height;
      const ry = (0.5 - px) * 12 - 4;
      const rx = (py - 0.5) * 8 + 1;
      heroWindow.style.transform = `rotateY(${ry.toFixed(2)}deg) rotateX(${rx.toFixed(2)}deg) translateZ(0)`;
      const win = heroWindow.querySelector('.mock-spot');
      if (win) {
        const wr = heroWindow.getBoundingClientRect();
        win.style.setProperty('--mx', `${((event.clientX - wr.left) / wr.width * 100).toFixed(1)}%`);
        win.style.setProperty('--my', `${((event.clientY - wr.top) / wr.height * 100).toFixed(1)}%`);
      }
    });
    heroVisual.addEventListener('pointerleave', () => {
      heroWindow.style.transform = '';
    });
  }

  // Halo qui suit le curseur sur les cartes
  $$('.bento-card').forEach((card) => {
    card.addEventListener('pointermove', (event) => {
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${((event.clientX - rect.left) / rect.width * 100).toFixed(1)}%`);
      card.style.setProperty('--my', `${((event.clientY - rect.top) / rect.height * 100).toFixed(1)}%`);
    });
  });

  // Fond : particules reliées (glacier / ember)
  function setupCanvas() {
    const canvas = $('#bg-canvas');
    if (!canvas || reduceMotion) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let width = 0, height = 0, dpr = 1;
    let particles = [];
    const pointer = { x: -9999, y: -9999 };
    const COUNT = () => Math.max(28, Math.min(64, Math.round((width * height) / 30000)));
    function resize() {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const wanted = COUNT();
      if (particles.length < wanted) {
        while (particles.length < wanted) particles.push(makeParticle());
      } else {
        particles.length = wanted;
      }
    }
    function makeParticle() {
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.22,
        vy: (Math.random() - 0.5) * 0.22,
        r: 1 + Math.random() * 1.6,
        warm: Math.random() < 0.22,
      };
    }
    function step() {
      ctx.clearRect(0, 0, width, height);
      const linkDist = 132;
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < -10) p.x = width + 10; else if (p.x > width + 10) p.x = -10;
        if (p.y < -10) p.y = height + 10; else if (p.y > height + 10) p.y = -10;
        // légère attraction vers le curseur
        const dxm = pointer.x - p.x, dym = pointer.y - p.y;
        const dm = Math.hypot(dxm, dym);
        if (dm < 160 && dm > 1) {
          p.x += (dxm / dm) * 0.25;
          p.y += (dym / dm) * 0.25;
        }
        for (let j = i + 1; j < particles.length; j++) {
          const q = particles[j];
          const dx = p.x - q.x, dy = p.y - q.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < linkDist * linkDist) {
            const a = (1 - Math.sqrt(d2) / linkDist) * 0.16;
            ctx.strokeStyle = `rgba(143, 193, 255, ${a.toFixed(3)})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.stroke();
          }
        }
        ctx.beginPath();
        ctx.fillStyle = p.warm ? 'rgba(255, 160, 110, 0.5)' : 'rgba(170, 205, 255, 0.55)';
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      requestAnimationFrame(step);
    }
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', (event) => { pointer.x = event.clientX; pointer.y = event.clientY; }, { passive: true });
    window.addEventListener('pointerleave', () => { pointer.x = -9999; pointer.y = -9999; });
    resize();
    requestAnimationFrame(step);
  }

  /* ---------------------------------- FAQ ---------------------------------- */

  $$('.faq-item').forEach((item) => {
    const btn = $('.faq-q', item);
    if (!btn) return;
    btn.addEventListener('click', () => {
      const isOpen = item.classList.contains('is-open');
      $$('.faq-item.is-open').forEach((other) => {
        other.classList.remove('is-open');
        const b = $('.faq-q', other);
        if (b) b.setAttribute('aria-expanded', 'false');
      });
      if (!isOpen) {
        item.classList.add('is-open');
        btn.setAttribute('aria-expanded', 'true');
      }
    });
  });

  /* ---------------------------------- Vidéo -------------------------------- */

  const inlineVideo = $('#presentation-video');
  const inlineOverlay = $('#presentation-play');
  const dialog = $('#video-dialog');
  const dialogVideo = $('#dialog-video');
  const dialogClose = $('#video-dialog-close');

  if (inlineVideo && inlineOverlay) {
    inlineVideo.controls = false;
    const hideOverlay = () => inlineOverlay.classList.add('is-hidden');
    const showOverlay = () => inlineOverlay.classList.remove('is-hidden');
    inlineOverlay.addEventListener('click', () => {
      inlineVideo.controls = true;
      if (inlineVideo.ended) inlineVideo.currentTime = 0;
      const p = inlineVideo.play();
      if (p && p.catch) p.catch(() => undefined);
    });
    inlineVideo.addEventListener('play', hideOverlay);
    inlineVideo.addEventListener('ended', () => { showOverlay(); inlineVideo.controls = false; });
    inlineVideo.addEventListener('click', () => {
      if (!inlineVideo.controls) {
        inlineOverlay.click();
      } else if (!inlineVideo.paused) {
        inlineVideo.pause();
      }
    });
  }

  function closeVideoDialog() {
    if (!dialog) return;
    if (dialogVideo) { try { dialogVideo.pause(); } catch { /* ignoré */ } }
    if (dialog.open) dialog.close();
  }
  $$('[data-open-video]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!dialog) return;
      if (inlineVideo && !inlineVideo.paused) inlineVideo.pause();
      if (dialogVideo) {
        try { dialogVideo.currentTime = 0; } catch { /* ignoré */ }
        const p = dialogVideo.play();
        if (p && p.catch) p.catch(() => undefined);
      }
      if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
    });
  });
  if (dialogClose) dialogClose.addEventListener('click', closeVideoDialog);
  if (dialog) {
    dialog.addEventListener('close', () => { if (dialogVideo) { try { dialogVideo.pause(); } catch { /* ignoré */ } } });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closeVideoDialog();
    });
  }

  /* ------------------------- Compte Lia Subs × Discord --------------------- */

  const acctPanel = $('#acct-panel');
  const acctError = $('#acct-error');
  const acctErrorText = $('#acct-error-text');
  const acct = {
    busy: '',          // '' | 'connecting'
    editing: false,
    error: '',
    profile: null,
    token: null,
    loaded: false,
    fetchedFor: '',
    copied: false,
  };

  function endpoints() {
    const custom = jsonGet(localStorage, LS_ENDPOINTS);
    return {
      authorizeUrl: (custom && custom.authorizeUrl) || DISCORD.authorizeUrl,
      apiBase: String((custom && custom.apiBase) || DISCORD.apiBase).replace(/\/+$/, ''),
      cdnBase: String((custom && custom.cdnBase) || DISCORD.cdnBase).replace(/\/+$/, ''),
      redirectUri: custom && custom.redirectUri ? String(custom.redirectUri) : '',
    };
  }
  function configuredClientId() {
    if (CFG.discordClientId && /^\d{15,25}$/.test(String(CFG.discordClientId))) return String(CFG.discordClientId);
    return '';
  }
  function localClientId() {
    const v = (storageGet(localStorage, LS_CLIENT) || '').trim();
    return /^\d{15,25}$/.test(v) ? v : '';
  }
  function effectiveClientId() {
    return configuredClientId() || localClientId();
  }
  function redirectUri() {
    const custom = endpoints().redirectUri;
    if (custom) return custom;
    if (CFG.redirectUri) return String(CFG.redirectUri);
    if (location.protocol === 'http:' || location.protocol === 'https:') return `${location.origin}${location.pathname}${location.search}`;
    return location.href.split('#')[0];
  }
  function setError(message) {
    acct.error = message || '';
    renderAccountError();
  }
  function renderAccountError() {
    if (!acctError || !acctErrorText) return;
    if (acct.error) {
      acctErrorText.textContent = acct.error;
      acctError.hidden = false;
    } else {
      acctErrorText.textContent = '';
      acctError.hidden = true;
    }
  }
  function clearSession() {
    storageRemove(sessionStorage, SS_TOKEN);
    storageRemove(sessionStorage, SS_PROFILE);
    storageRemove(sessionStorage, SS_STATE);
    acct.token = null;
    acct.profile = null;
    acct.fetchedFor = '';
  }
  function loadSession() {
    acct.token = jsonGet(sessionStorage, SS_TOKEN);
    acct.profile = jsonGet(sessionStorage, SS_PROFILE);
    if (!acct.token || !acct.token.accessToken) {
      clearSession();
      return;
    }
    if (acct.token.expiresAt && Date.now() > acct.token.expiresAt) {
      clearSession();
      acct.error = 'Votre session Discord a expiré. Reconnectez-vous pour afficher votre profil.';
    }
  }

  function randomState() {
    const bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function cleanHashToCompte() {
    const target = `${location.pathname}${location.search}#compte`;
    try { history.replaceState(null, '', target); } catch { location.hash = '#compte'; }
  }

  // Réception du fragment OAuth2 implicite : #access_token=…&state=…
  function captureOAuthFragment() {
    const raw = location.hash || '';
    if (!/access_token=|error=/.test(raw)) return false;
    const params = new URLSearchParams(raw.replace(/^#/, ''));
    const expected = storageGet(sessionStorage, SS_STATE);
    const gotState = params.get('state') || '';
    const error = params.get('error');
    storageRemove(sessionStorage, SS_STATE);
    if (error) {
      acct.error = error === 'access_denied' ? 'Autorisation refusée sur Discord.' : `Discord a renvoyé une erreur : ${error}`;
      cleanHashToCompte();
      return true;
    }
    const token = params.get('access_token');
    if (!token) {
      acct.error = 'Réponse d’autorisation Discord invalide (jeton manquant).';
      cleanHashToCompte();
      return true;
    }
    if (!expected || gotState !== expected) {
      acct.error = 'Réponse d’autorisation invalide (paramètre de sécurité incorrect). Relancez la connexion.';
      cleanHashToCompte();
      return true;
    }
    const expiresIn = Number(params.get('expires_in') || 0);
    const session = {
      accessToken: token,
      tokenType: params.get('token_type') || 'Bearer',
      scope: params.get('scope') || 'identify',
      expiresAt: expiresIn > 0 ? Date.now() + expiresIn * 1000 : 0,
    };
    storageSet(sessionStorage, SS_TOKEN, JSON.stringify(session));
    storageRemove(sessionStorage, SS_PROFILE);
    acct.token = session;
    acct.profile = null;
    acct.error = '';
    acct.fetchedFor = '';
    acct.busy = '';
    cleanHashToCompte();
    return true;
  }

  async function fetchProfile(token) {
    const { apiBase } = endpoints();
    const res = await fetch(`${apiBase}/users/@me`, {
      headers: { Authorization: `${token.tokenType || 'Bearer'} ${token.accessToken}`, Accept: 'application/json' },
    });
    if (res.status === 401) {
      clearSession();
      throw new Error('Votre session Discord a expiré ou a été révoquée. Reconnectez-vous.');
    }
    if (!res.ok) throw new Error(`Profil Discord indisponible (${res.status}).`);
    const user = await res.json();
    const id = String(user.id || '');
    if (!id) throw new Error('Profil Discord incomplet (identifiant manquant).');
    const username = typeof user.username === 'string' && user.username ? user.username : 'discord';
    const displayName = (typeof user.global_name === 'string' && user.global_name.trim()) ? user.global_name.trim() : username;
    const discriminator = typeof user.discriminator === 'string' && user.discriminator ? user.discriminator : '0';
    let avatarUrl = null;
    const { cdnBase } = endpoints();
    try {
      if (typeof user.avatar === 'string' && user.avatar) {
        avatarUrl = `${cdnBase}/avatars/${encodeURIComponent(id)}/${encodeURIComponent(user.avatar)}.png?size=128`;
      } else {
        let index = 0;
        try { index = Number((BigInt(id) >> 22n) % 6n); } catch { index = 0; }
        avatarUrl = `${cdnBase}/embed/avatars/${index}.png`;
      }
    } catch { avatarUrl = null; }
    return {
      id,
      username,
      displayName,
      discriminator,
      avatarUrl,
      email: typeof user.email === 'string' && user.email ? user.email : null,
      linkedAt: Date.now(),
    };
  }

  async function refreshAccountSession() {
    loadSession();
    if (!acct.token) { acct.loaded = true; return; }
    if (acct.profile) { acct.loaded = true; return; }
    if (acct.fetchedFor === acct.token.accessToken) { acct.loaded = true; return; }
    acct.fetchedFor = acct.token.accessToken;
    acct.busy = acct.busy || '';
    try {
      const profile = await fetchProfile(acct.token);
      acct.profile = profile;
      storageSet(sessionStorage, SS_PROFILE, JSON.stringify(profile));
    } catch (err) {
      acct.error = err && err.message ? err.message : String(err);
      acct.fetchedFor = '';
    }
    acct.loaded = true;
  }

  function icon(name) { return `<svg><use href="#${name}"/></svg>`; }

  function accountState() {
    if (acct.busy === 'connecting') return 'connecting';
    if (acct.profile) return 'signed';
    return effectiveClientId() && !acct.editing ? 'ready' : 'setup';
  }

  function redirectLine() {
    return `<div class="redirect-line"><code>${escapeHtml(redirectUri())}</code><button class="icon-btn" type="button" data-acct-action="copy-redirect" title="Copier l'URL de redirection" aria-label="Copier l'URL de redirection">${icon(acct.copied ? 'i-check' : 'i-copy')}</button></div>`;
  }

  function renderAccount() {
    if (!acctPanel) return;
    renderAccountError();
    const state = accountState();
    acctPanel.dataset.state = state;
    const clientId = effectiveClientId();

    if (state === 'signed') {
      const p = acct.profile;
      const linked = p.linkedAt ? new Date(p.linkedAt).toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' }) : '—';
      acctPanel.innerHTML = `
        <div class="acct-signed">
          <div class="acct-profile">
            <div class="acct-avatar-wrap">
              ${p.avatarUrl
                ? `<img class="acct-avatar" src="${escapeHtml(p.avatarUrl)}" alt="" referrerpolicy="no-referrer" draggable="false" />`
                : `<span class="acct-avatar acct-avatar-fallback">${icon('i-user')}</span>`}
              <span class="acct-online" title="Connecté"></span>
            </div>
            <div class="acct-identity">
              <strong class="acct-name">${escapeHtml(p.displayName)}</strong>
              <span class="acct-username">@${escapeHtml(p.username)}${p.discriminator && p.discriminator !== '0' ? ` · #${escapeHtml(p.discriminator)}` : ''}</span>
              <div class="acct-badges">
                <span class="site-badge is-ok"><i></i> Connecté à Discord</span>
                <span class="site-badge">${icon('i-lock')} Session locale (sessionStorage)</span>
              </div>
            </div>
          </div>
          <div class="acct-kv">
            <div><span>Identifiant Discord</span><code>${escapeHtml(p.id)}</code></div>
            <div><span>Portée autorisée</span><strong>${escapeHtml(acct.token?.scope || 'identify')}</strong></div>
            <div><span>Connexion</span><strong>${escapeHtml(linked)}</strong></div>
          </div>
          <p class="acct-note">${icon('i-shield')} Votre profil est récupéré directement auprès de Discord. Le jeton reste dans cet onglet et disparaît à la déconnexion ou à la fermeture.</p>
          <div class="acct-actions" style="justify-content:flex-end">
            <button class="btn btn-ghost" type="button" data-acct-action="logout"><svg class="ic"><use href="#i-x"/></svg> Se déconnecter</button>
          </div>
        </div>`;
      return;
    }

    if (state === 'connecting') {
      acctPanel.innerHTML = `
        <div class="acct-connecting">
          <div class="acct-orb"><span class="btn-spinner"></span></div>
          <strong>Redirection vers Discord…</strong>
          <p>Autorisez l'application dans la fenêtre Discord qui s'ouvre (ou qui vient de s'ouvrir). Vous serez ramené ici automatiquement avec votre profil.</p>
          <button class="btn btn-ghost btn-sm" type="button" data-acct-action="cancel">Annuler la connexion</button>
        </div>`;
      return;
    }

    if (state === 'ready') {
      acctPanel.innerHTML = `
        <div class="acct-hero">
          <span class="acct-hero-ico">${icon('i-discord')}</span>
          <div>
            <strong>Se connecter avec Discord</strong>
            <p>Lia Subs utilise le flux OAuth2 officiel de Discord. Vos identifiants Discord ne transitent jamais par ce site.</p>
          </div>
        </div>
        <div class="acct-ready">
          <div class="acct-ready-head">
            <div>
              <strong>Application Discord configurée</strong>
              <small>Client ID · ${escapeHtml(clientId)}${configuredClientId() && !localClientId() ? ' (configuré dans config.js)' : ''}</small>
            </div>
            <span class="pill-ok">${icon('i-check')} Prête</span>
          </div>
          <div class="acct-redirect"><span>URL de redirection à déclarer dans Discord → OAuth2 → Redirects</span>${redirectLine()}</div>
          <div class="acct-actions">
            <button class="btn btn-discord acct-connect-btn" type="button" data-acct-action="connect">${icon('i-discord')} Se connecter avec Discord</button>
            <button class="btn btn-ghost btn-sm" type="button" data-acct-action="edit">Modifier l'identifiant</button>
          </div>
        </div>
        <p class="acct-note">${icon('i-lock')} Connexion sécurisée : le jeton d'accès reste en mémoire de l'onglet et peut être supprimé à tout moment en vous déconnectant.</p>`;
      return;
    }

    // Déconnecté, non configuré (ou édition)
    acctPanel.innerHTML = `
      <div class="acct-hero">
        <span class="acct-hero-ico">${icon('i-discord')}</span>
        <div>
          <strong>Se connecter avec Discord</strong>
          <p>Pour activer la connexion sur ce site, créez une application Discord (gratuit) et collez son « Application ID ». Le formulaire vous guide, étape par étape.</p>
        </div>
      </div>
      <div class="acct-steps">
        <div class="acct-step">
          <span class="acct-step-num">1</span>
          <div class="acct-step-body">
            <strong>Créez une application Discord</strong>
            <p>Sur le portail développeur, cliquez sur <b>New Application</b>, donnez-lui un nom (par exemple « Lia Subs »), puis copiez son <b>Application ID</b>.</p>
            <button class="btn btn-ghost btn-sm" type="button" data-acct-action="portal"><svg class="ic"><use href="#i-external"/></svg> Ouvrir le portail développeur</button>
          </div>
        </div>
        <div class="acct-step">
          <span class="acct-step-num">2</span>
          <div class="acct-step-body">
            <strong>Ajoutez l'URL de redirection</strong>
            <p>Dans <b>OAuth2 → Redirects</b>, ajoutez cette adresse exacte (sans ancre), puis enregistrez.</p>
            ${redirectLine()}
          </div>
        </div>
        <div class="acct-step">
          <span class="acct-step-num">3</span>
          <div class="acct-step-body">
            <strong>Collez l'Application ID</strong>
            <p>Il est conservé uniquement dans ce navigateur (localStorage).</p>
          </div>
        </div>
      </div>
      <div class="client-form">
        <label for="site-client-id">Identifiant de l'application Discord (Client ID)</label>
        <div class="client-controls">
          <input class="input" id="site-client-id" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="Ex. 123456789012345678" maxlength="25" value="${escapeHtml(localClientId() || '')}" aria-label="Client ID Discord" />
          <button class="btn btn-primary" type="button" data-acct-action="save-client" id="site-client-save" disabled>${icon('i-check')} Enregistrer</button>
        </div>
        <span class="hint">17 à 20 chiffres — visible dans General Information de votre application Discord.</span>
      </div>
      ${acct.editing && clientId ? `<button class="btn btn-ghost btn-sm" type="button" data-acct-action="cancel-edit" style="align-self:flex-start">Annuler la modification</button>` : ''}
      <p class="acct-note">${icon('i-shield')} Ce site ne peut pas garder de secret : il utilise le flux implicite, sans clé secrète. Dans l'application de bureau, Lia Subs utilise le flux encore plus sûr « code + PKCE » avec le même callback <code>/callback</code>, relayé vers son serveur local éphémère.</p>`;
    syncClientSaveButton();
  }

  function syncClientSaveButton() {
    const input = $('#site-client-id');
    const btn = $('#site-client-save');
    if (!input || !btn) return;
    btn.disabled = !/^\d{15,25}$/.test(input.value.trim());
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; }
    } catch { /* repli */ }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch { return false; }
  }

  async function handleAccountAction(action) {
    if (!action) return;
    if (action === 'portal') {
      window.open('https://discord.com/developers/applications', '_blank', 'noopener');
      return;
    }
    if (action === 'copy-redirect') {
      const ok = await copyText(redirectUri());
      acct.copied = ok;
      toast(ok ? 'URL de redirection copiée' : 'Copie impossible', ok ? 'ok' : 'error');
      renderAccount();
      window.setTimeout(() => { acct.copied = false; if (accountState() === 'setup' || accountState() === 'ready') renderAccount(); }, 1800);
      return;
    }
    if (action === 'save-client') {
      const value = ($('#site-client-id')?.value || '').trim();
      if (!/^\d{15,25}$/.test(value)) {
        setError('Identifiant Discord invalide : collez l’« Application ID » (17 à 20 chiffres) de votre application Discord.');
        return;
      }
      storageSet(localStorage, LS_CLIENT, value);
      acct.editing = false;
      setError('');
      renderAccount();
      toast('Application Discord enregistrée');
      return;
    }
    if (action === 'edit') {
      acct.editing = true;
      setError('');
      renderAccount();
      const input = $('#site-client-id');
      if (input) input.focus();
      return;
    }
    if (action === 'cancel-edit') {
      acct.editing = false;
      setError('');
      renderAccount();
      return;
    }
    if (action === 'cancel') {
      storageRemove(sessionStorage, SS_STATE);
      acct.busy = '';
      setError('Connexion annulée.');
      renderAccount();
      return;
    }
    if (action === 'logout') {
      clearSession();
      acct.busy = '';
      acct.editing = false;
      setError('');
      renderAccount();
      toast('Compte Discord déconnecté');
      return;
    }
    if (action === 'connect') {
      const clientId = effectiveClientId();
      if (!clientId) { setError('Renseignez d’abord l’identifiant de votre application Discord.'); return; }
      const redirect = redirectUri();
      try {
        const target = new URL(redirect);
        const here = location.origin;
        if ((location.protocol === 'http:' || location.protocol === 'https:') && (target.protocol === 'http:' || target.protocol === 'https:') && target.origin !== here) {
          // Le state OAuth est stocké en sessionStorage : si le callback vit sur
          // une autre origine (Vercel) que la page courante (GitHub Pages), on
          // démarre le flux directement sur l'origine du callback.
          const basePath = target.pathname.replace(/callback(?:\.html)?\/?$/, '') || '/';
          const handoff = new URL(basePath.endsWith('/') ? basePath : `${basePath}/`, target.origin);
          handoff.searchParams.set('oauth', 'start');
          if (!configuredClientId()) handoff.searchParams.set('client_id', clientId);
          handoff.hash = 'compte';
          location.href = handoff.toString();
          return;
        }
      } catch { /* URL de redirection personnalisée : flux local */ }
      const state = randomState();
      storageSet(sessionStorage, SS_STATE, state);
      const { authorizeUrl } = endpoints();
      const params = new URLSearchParams({
        client_id: clientId,
        response_type: 'token',
        redirect_uri: redirect,
        scope: 'identify',
        state,
        prompt: 'consent',
      });
      setError('');
      acct.busy = 'connecting';
      renderAccount();
      // Laisse le temps à l'état « Redirection… » de s'afficher avant de quitter la page.
      window.setTimeout(() => { location.href = `${authorizeUrl}?${params.toString()}`; }, 180);
      return;
    }
  }

  if (acctPanel) {
    acctPanel.addEventListener('click', (event) => {
      const target = event.target.closest('[data-acct-action]');
      if (!target) return;
      void handleAccountAction(target.getAttribute('data-acct-action'));
    });
    acctPanel.addEventListener('input', (event) => {
      if (event.target && event.target.id === 'site-client-id') syncClientSaveButton();
    });
    acctPanel.addEventListener('keydown', (event) => {
      if (event.target && event.target.id === 'site-client-id' && event.key === 'Enter') {
        event.preventDefault();
        void handleAccountAction('save-client');
      }
    });
  }

  /* --------------------------------- Démarrage ------------------------------ */

  applyConfig();
  setupCounters();
  setupCanvas();

  // Marque les vidéos d'accueil / Reels comme à jouer automatiquement sur leur page
  $$('.page video[autoplay]').forEach((v) => { v.dataset.autoplay = '1'; });

  const hadOAuthFragment = captureOAuthFragment();
  const bootParams = new URLSearchParams(location.search);
  const autoStartOAuth = bootParams.get('oauth') === 'start';
  const carriedClient = (bootParams.get('client_id') || '').trim();
  if (autoStartOAuth && !configuredClientId() && /^\d{15,25}$/.test(carriedClient)) {
    storageSet(localStorage, LS_CLIENT, carriedClient);
  }
  const initialRoute = hadOAuthFragment ? 'compte' : routeFromHash();
  if (!location.hash || hadOAuthFragment || autoStartOAuth) {
    // Normalise l'URL (évite les fragments OAuth résiduels et les paramètres de raccordement)
    try { history.replaceState(null, '', `${location.pathname}#${initialRoute}`); } catch { /* ignoré */ }
  }
  loadSession();
  renderAccountError();
  if (initialRoute === 'compte') renderAccount();
  navigate(initialRoute);
  if (autoStartOAuth) {
    // Connexion lancée depuis une autre origine (ex. GitHub Pages) : le state
    // est créé ici, sur l'origine du callback, pour pouvoir être vérifié au retour.
    navigate('compte');
    window.setTimeout(() => { void handleAccountAction('connect'); }, 80);
  }

  // API minimale pour les tests automatisés
  window.__liasubsSite = {
    get route() { return currentRoute; },
    get accountState() { return accountState(); },
    get account() { return { state: accountState(), profile: acct.profile, error: acct.error, token: acct.token ? { scope: acct.token.scope, hasAccessToken: !!acct.token.accessToken, expiresAt: acct.token.expiresAt } : null }; },
    endpoints,
    redirectUri,
    renderAccount,
    navigate,
  };
})();

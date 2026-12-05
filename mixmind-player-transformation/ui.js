/* MixMind presentation adapter. It only rearranges presentation and reuses
 * the player functions and preference keys already supplied by the app. */
(function () {
  'use strict';

  const root = document.documentElement;
  root.classList.add('mm-redesign');

  function wrapAction(name, after) {
    const original = window[name];
    if (typeof original !== 'function' || original.__mmPresentationWrapped) return;
    const wrapped = function () {
      const result = original.apply(this, arguments);
      try { after.apply(this, arguments); } catch (_) { /* A visual update must not interrupt playback. */ }
      return result;
    };
    wrapped.__mmPresentationWrapped = true;
    window[name] = wrapped;
  }

  function syncMiniPlayer() {
    const mini = document.getElementById('miniPlayer');
    if (!mini) return;
    let track = null;
    try { track = typeof window.currentTrackObject === 'function' ? window.currentTrackObject() : null; } catch (_) {}
    const active = !!track;
    mini.hidden = !active;
    mini.style.display = active ? 'flex' : 'none';
    document.body.classList.toggle('mm-has-track', active);
    if (active) {
      mini.setAttribute('aria-label', (mini.classList.contains('is-playing') ? 'Playing' : 'Paused') + ': ' +
        (track.title || 'Untitled') + ' by ' + (track.artist || 'Unknown artist') +
        '. Tap the song details to expand the player.');
    }
  }

  function updateFilterSemantics() {
    document.querySelectorAll('#libraryTabs .tab').forEach((tab) => {
      tab.setAttribute('aria-pressed', tab.classList.contains('active') ? 'true' : 'false');
    });
  }

  function addSettingsGroup(parent, label, nodes) {
    if (!parent || !nodes.length) return;
    const section = document.createElement('section');
    section.className = 'mm-settings-group';
    const heading = document.createElement('h3');
    heading.textContent = label;
    section.appendChild(heading);
    nodes.filter(Boolean).forEach((node) => section.appendChild(node));
    parent.appendChild(section);
  }

  /* The settings panel is put into groups.  The groups are found by what
   * each part of the panel is, and not by where it happens to stand, so
   * that a control which is added to the panel later is not quietly left
   * out of it. */
  function holds(node, selector) {
    if (!node) return false;
    try {
      if (node.matches && node.matches(selector)) return true;
      return !!node.querySelector(selector);
    } catch (_) { return false; }
  }

  const SETTINGS_GROUP_RULES = [
    { title: 'Appearance', test: (node) => holds(node, '#themeChoices') },
    { title: 'Listening and transitions', test: (node) => holds(node,
      '#autoTransitionToggle, #transitionLogToggle, #transitionDuration, #guardToggle, #strictFallbackToggle, #alwaysRecommendToggle, #shuffleOrderChoices') },
    { title: 'Sound', test: (node) => holds(node,
      '#normalizationToggle, #normalizationOptions, #maxDurationToggle, #maxDurationOptions') },
    { title: 'Your library', test: (node) => holds(node,
      '#foldersSection, #folderChoices, #videoFolderChoices, #folderShowMore, #folderSearch') },
    { title: 'Coming later', test: (node) => node.matches && node.matches('.setting[style*="opacity"]') },
  ];

  function arrangeSettings() {
    const content = document.querySelector('#settingsModal .modal > div');
    if (!content || content.dataset.mmGroupsReady === '1') return;
    const body = content.children[1];
    if (!body || body.children.length < 9) return;
    // The parts of the panel are the children of the body of the panel and
    // any part that stands beside the body.
    const parts = Array.from(body.children);
    for (const node of Array.from(content.children)) {
      if (node === body || node === content.firstElementChild) continue;
      if (!parts.includes(node)) parts.push(node);
    }
    const folders = content.querySelector('#foldersSection');
    if (!folders) return;

    const groups = new Map(SETTINGS_GROUP_RULES.map((rule) => [rule.title, []]));
    const leftovers = [];
    for (const part of parts) {
      const rule = SETTINGS_GROUP_RULES.find((candidate) => {
        try { return candidate.test(part); } catch (_) { return false; }
      });
      if (rule) groups.get(rule.title).push(part);
      else leftovers.push(part);
    }
    // The folders belong with the library, whatever else stands near them.
    if (!groups.get('Your library').includes(folders)) groups.get('Your library').unshift(folders);

    const header = content.firstElementChild;
    Array.from(content.children).slice(1).forEach((node) => node.remove());
    for (const rule of SETTINGS_GROUP_RULES) {
      const nodes = groups.get(rule.title);
      if (nodes.length) addSettingsGroup(content, rule.title, nodes);
    }
    if (leftovers.length) addSettingsGroup(content, 'More', leftovers);
    content.dataset.mmGroupsReady = '1';
  }

  function arrangeNavigation() {
    const list = document.querySelector('.nav-links');
    const library = document.getElementById('navLibrary');
    if (list && library && list.firstElementChild !== library) list.insertBefore(library, list.firstElementChild);
    const logo = document.querySelector('.nav-logo');
    if (logo && !logo.dataset.mmBrandReady) {
      logo.innerHTML = '<span class="mm-brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M4 14V9m4 9V6m4 13V4m4 12V8m4 8v-5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></span><span class="mm-brand-copy">MixMind<small>LOCAL MUSIC PLAYER</small></span>';
      logo.dataset.mmBrandReady = '1';
    }
    const settings = document.querySelector('.nav-actions .profile-btn');
    if (settings) settings.setAttribute('aria-label', 'Open settings');
  }

  function prepareSemantics() {
    const main = document.querySelector('.wrap');
    if (main && !main.hasAttribute('role')) main.setAttribute('role', 'main');
    const labels = {
      home: 'Queue and Flow', library: 'Music library', playlists: 'Playlists',
      liked: 'Liked songs and most played', mixes: 'Saved mixes and listening history',
    };
    Object.keys(labels).forEach((name) => {
      const view = document.getElementById('view-' + name);
      if (view && !view.hasAttribute('aria-label')) view.setAttribute('aria-label', labels[name]);
    });
    document.querySelectorAll('.nav-links [data-view]').forEach((item) => {
      item.setAttribute('role', 'button');
      item.setAttribute('tabindex', '0');
    });
  }

  arrangeNavigation();
  arrangeSettings();
  prepareSemantics();
  updateFilterSemantics();
  syncMiniPlayer();

  wrapAction('syncMiniPlayerVisibility', syncMiniPlayer);
  wrapAction('renderLibrary', syncMiniPlayer);
  wrapAction('renderQueue', syncMiniPlayer);
  wrapAction('playAtIndex', syncMiniPlayer);
  wrapAction('clearPlayerForEmptyQueue', syncMiniPlayer);
  wrapAction('setNowPlayingText', syncMiniPlayer);
  wrapAction('switchView', function () { syncMiniPlayer(); updateFilterSemantics(); });
  wrapAction('filterLibrary', updateFilterSemantics);
  wrapAction('openSettings', function () {
    arrangeSettings();
    window.setTimeout(() => document.getElementById('settingsClose')?.focus(), 0);
  });
  wrapAction('closeSettings', function () {
    window.setTimeout(() => document.querySelector('.nav-actions .profile-btn')?.focus(), 0);
  });

  const settingsBackdrop = document.getElementById('settingsModal');
  if (settingsBackdrop) settingsBackdrop.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      try { window.closeSettings(); } catch (_) {}
    }
  });

  window.addEventListener('pageshow', syncMiniPlayer);
  window.addEventListener('resize', updateFilterSemantics, { passive: true });
})();

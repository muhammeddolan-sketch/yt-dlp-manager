// UniGet arayüzü: solda liste, sağda seçili video. Metinler i18n.js'te, kararlar DESIGN.md'de.
(() => {
    const $ = (id) => document.getElementById(id);
    const bridge = window.unigetAPI || null;
    const FIREFOX_ADDON = 'https://addons.mozilla.org/tr/firefox/addon/yt-dlm-web-helper/';

    let items = {};
    let selectedId = null;
    let query = '';
    let localSeq = 0;
    const finishedAt = {};
    const FINISH_MS = 1100;
    const notified = new Set();

    // ── Yardımcılar ───────────────────────────────────────────────
    const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const fill = (key, vars) => t(key).replace(/\{(\w+)\}/g, (_, name) => vars[name]);
    const lower = (value) => String(value || '').toLocaleLowerCase(currentLang);

    async function api(path, body) {
        const res = await fetch(path, body === undefined ? {} : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-UniGet-Client': 'desktop' },
            body: JSON.stringify(body)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
        return data;
    }

    let toastTimer = null;
    function toast(message) {
        $('toast').textContent = message;
        $('toast').hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2600);
    }
    const act = (promise, done) => promise.then(() => done && toast(done)).catch((e) => toast(e.message));

    function openExternal(url) {
        if (!bridge || !bridge.openExternal(url)) window.open(url, '_blank');
    }

    function parseUrls(text) {
        return String(text || '').split(/\s+/).filter((part) => {
            try { return /^https?:$/.test(new URL(part).protocol); } catch { return false; }
        });
    }

    // ── Kayıtların okunur hâli ────────────────────────────────────
    function kindOf(dl) {
        const status = String(dl.status || '');
        if (status === 'completed' || status === 'paused' || status === 'scheduled' || status === 'reading' || status === 'queued') return status;
        if (status === 'failed' || status.startsWith('error:')) return 'error';
        return 'active';
    }

    // Dosya adından gelen başlıklar kimlik eki ve tam genişlikte noktalama taşır.
    function nameOf(dl) {
        if (dl.status === 'reading') return { title: t('reading'), who: '' };
        const clean = String(dl.title || '')
            .replace(/\s*\[[^\]\s]{6,}\]\s*$/, '')
            .replace(/：/g, ':').replace(/⧸/g, '/').replace(/？/g, '?').replace(/｜/g, '|').replace(/＂/g, '"')
            .trim();
        const split = clean.match(/^([^-\n]{2,42}?)\s+-\s+(.+)$/);
        const who = split ? split[1].trim() : '';
        const title = split ? split[2].trim() : clean;
        if (!title || title === 'processed' || /^https?:\/\/\S*$/.test(title)) {
            return { title: who ? fill('clip_of', { who }) : t('untitled'), who: '' };
        }
        return { title, who };
    }

    function sourceOf(dl) {
        try {
            const host = new URL(dl.url).hostname.replace(/^(www|m|mobile)\./, '');
            const known = { 'youtube.com': 'YouTube', 'youtu.be': 'YouTube', 'x.com': 'X', 'twitter.com': 'X', 'tiktok.com': 'TikTok', 'instagram.com': 'Instagram', 'twitch.tv': 'Twitch' };
            return known[host] || host;
        } catch {
            return /\[\d{15,20}\]$/.test(String(dl.title || '').trim()) ? 'X' : '';
        }
    }

    function formatSize(bytes) {
        const mb = Number(bytes) / 1048576;
        if (!mb) return '';
        const [value, unit] = mb >= 1024 ? [mb / 1024, 'GB'] : [mb, 'MB'];
        return `${value.toLocaleString(currentLang, { maximumFractionDigits: value < 10 ? 1 : 0 })} ${unit}`;
    }

    function formatDuration(sec) {
        if (!sec) return '';
        const pad = (n) => String(n).padStart(2, '0');
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        return h ? `${h}:${pad(m)}:${pad(sec % 60)}` : `${m}:${pad(sec % 60)}`;
    }

    const formatDate = (value) => new Date(value).toLocaleDateString(currentLang, { day: 'numeric', month: 'long', year: 'numeric' });
    const percentText = (dl) => (percent(dl) / 100).toLocaleString(currentLang, { style: 'percent' });
    const percent = (dl) => Math.max(0, Math.min(100, Math.floor(Number(dl.progress) || 0)));
    const known = (value) => value && !/unknown|n\/a|loading|^0 KiB|--/i.test(value);

    function statusLine(dl) {
        switch (kindOf(dl)) {
            case 'reading': return sourceOf(dl);
            case 'queued': return t('queued');
            case 'paused': return `${t('paused_status')}, ${percentText(dl)}`;
            case 'scheduled': return fill('starts_at', { time: new Date(dl.scheduledAt).toLocaleString(currentLang, { dateStyle: 'medium', timeStyle: 'short' }) });
            case 'error': return dl.errorDetail || String(dl.status).replace(/^(error:|failed$)/, '') || t('error');
            case 'active': {
                const parts = [];
                if (known(dl.eta)) parts.push(fill('time_left', { time: dl.eta }));
                if (known(dl.speed)) parts.push(dl.speed.replace('iB/s', 'B/s'));
                return parts.join(', ') || t('starting');
            }
            default: {
                const { who } = nameOf(dl);
                return [who, sourceOf(dl)].filter(Boolean).join(', ') || formatSize(dl.fileSize);
            }
        }
    }

    function metaLine(dl) {
        const { who } = nameOf(dl);
        const media = dl.media || {};
        const facts = [formatDuration(media.sec), media.w ? `${media.w}×${media.h}` : '', formatSize(dl.fileSize)].filter(Boolean).join(', ');
        return [[who, sourceOf(dl)].filter(Boolean).join(', '), facts, dl.completedAt ? formatDate(dl.completedAt) : ''].filter(Boolean).join('. ');
    }

    // Simgeler tek elden: 20'lik ızgara, dolu ve köşeleri yumuşak biçimler.
    const icon = (body) => `<svg class="icon" viewBox="0 0 20 20" aria-hidden="true">${body}</svg>`;
    const ICON = {
        play: icon('<path d="M6 4.2v11.6L15.4 10z"/>'),
        pause: icon('<path d="M6.2 4.5v11M13.8 4.5v11" class="bar"/>'),
        sound: icon('<path d="M3 8v4h3l4 3.4V4.6L6 8z"/><path d="M13.6 7.4a4 4 0 0 1 0 5.2M16 5a7.4 7.4 0 0 1 0 10" class="line"/>'),
        muted: icon('<path d="M3 8v4h3l4 3.4V4.6L6 8z"/><path d="M13.6 7.8l4 4.4M17.6 7.8l-4 4.4" class="line"/>'),
        expand: icon('<path d="M11.5 3.5h5v5M8.5 16.5h-5v-5M16 4l-4.6 4.6M4 16l4.6-4.6" class="line"/>'),
        shrink: icon('<path d="M16.5 8.5h-5v-5M3.5 11.5h5v5M12 8l4.6-4.6M8 12l-4.6 4.6" class="line"/>'),
        download: icon('<g class="arrow"><path d="M10 3v8M6.6 8L10 11.4 13.4 8" class="line"/></g><path d="M3.5 13v3.5h13V13" class="line"/>')
    };

    // ── Liste ─────────────────────────────────────────────────────
    function coverUrl(dl) {
        if (dl.media && dl.media.thumb) return `/api/thumb/${encodeURIComponent(dl.id)}`;
        return /^https:/.test(dl.thumbnail || '') ? dl.thumbnail : '';
    }

    const isAudio = (dl) => dl.quality === 'audio' || /\.(mp3|m4a|aac|wav|flac|ogg)$/i.test(dl.filePath || '');

    function visibleItems() {
        const all = Object.values(items).reverse();
        const pending = all.filter((dl) => kindOf(dl) !== 'completed');
        const done = all.filter((dl) => kindOf(dl) === 'completed')
            .sort((a, b) => String(b.completedAt || '').localeCompare(String(a.completedAt || '')));
        const needle = lower(query);
        return [...pending, ...done].filter((dl) => !needle || lower(`${dl.title} ${nameOf(dl).title} ${sourceOf(dl)}`).includes(needle));
    }

    function rowHtml(dl) {
        const kind = kindOf(dl);
        const cover = coverUrl(dl);
        const side = kind === 'active' ? percentText(dl) : kind === 'completed' ? formatDuration(dl.media && dl.media.sec) : '';
        const busy = /reading|active|paused/.test(kind);
        const state = kind === 'error' ? ' is-error' : busy ? ` is-${kind}` : '';
        const since = Date.now() - (finishedAt[dl.id] || 0);
        const fill = busy ? `<i class="fill" style="transform:scaleX(${percent(dl) / 100})"></i>`
            : since < FINISH_MS ? `<i class="fill is-finishing" style="animation-delay:-${since}ms"></i>` : '';
        return `<button type="button" class="row${state}" data-id="${esc(dl.id)}" aria-current="${dl.id === selectedId}">${fill}
            <span class="cover">${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" decoding="async">` : isAudio(dl) ? 'MP3' : busy ? ICON.download : ''}</span>
            <span class="row-text"><span class="row-title">${esc(nameOf(dl).title)}</span><span class="row-sub num">${esc(statusLine(dl))}</span></span>
            <span class="row-side num">${esc(side)}</span>
        </button>`;
    }

    function render() {
        const list = visibleItems();
        if (!items[selectedId]) selectedId = (list.find((dl) => /active|completed/.test(kindOf(dl))) || list[0] || {}).id || null;
        const focused = document.activeElement && document.activeElement.closest('.row');
        const focusId = focused && focused.dataset.id;
        $('list').innerHTML = list.map(rowHtml).join('')
            || `<p class="list-empty">${esc(t(query ? 'no_results' : 'no_downloads'))}</p>`;
        if (focusId) rowOf(focusId)?.focus();
        const total = Object.keys(items).length;
        $('listCount').textContent = query ? `${list.length} / ${total}` : total || '';
        renderViewer();
    }

    const rowOf = (id) => $('list').querySelector(`.row[data-id="${CSS.escape(id)}"]`);

    function select(id, open) {
        selectedId = id;
        $('list').querySelectorAll('.row').forEach((row) => row.setAttribute('aria-current', String(row.dataset.id === id)));
        if (open) $('shell').classList.add('is-viewing');
        renderViewer();
    }

    // Kapak yüklenemezse kutu boş kalır, kırık görsel simgesi çıkmaz.
    document.addEventListener('error', (e) => {
        if (e.target.tagName === 'IMG') e.target.remove();
    }, true);

    $('list').addEventListener('click', (e) => {
        const row = e.target.closest('.row');
        if (row) select(row.dataset.id, true);
    });
    $('list').addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        const row = document.activeElement.closest('.row');
        const next = row && (e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling);
        if (!next) return;
        e.preventDefault();
        next.focus();
        select(next.dataset.id);
    });
    $('searchInput').addEventListener('input', () => {
        query = $('searchInput').value.trim();
        render();
    });

    // ── Sağ taraf ─────────────────────────────────────────────────
    const button = (action, key, cls = 'link') => `<button type="button" class="${cls}" data-action="${action}">${esc(t(key))}</button>`;

    let viewerKey = '';
    function renderViewer(force) {
        const dl = items[selectedId];
        const kind = dl ? kindOf(dl) : 'none';
        const key = `${selectedId}|${kind}|${currentLang}`;
        // Oynayan video, arka plandaki güncellemelerde baştan kurulmaz.
        if (key === viewerKey && !force) return updateViewer(dl, kind);
        viewerKey = key;

        if (!dl) {
            $('shell').classList.remove('is-viewing');
            $('viewer').classList.remove('is-bare');
            $('viewer').innerHTML = `<div class="welcome"><h2>${esc(t('welcome_title'))}</h2><p>${esc(t('welcome_text'))}</p></div>`;
            return;
        }

        const cover = coverUrl(dl);
        const glyph = isAudio(dl) ? '<span class="glyph">MP3</span>' : '';
        let stage = '';
        let controls = '';
        let actions;
        if (/reading|active|paused|queued|scheduled/.test(kind)) {
            // Kapak gri başlar, indikçe soldan sağa renklenir.
            const img = cover ? `<img src="${esc(cover)}" alt=""><img class="color" src="${esc(cover)}" alt="">` : '';
            stage = `<div class="develop is-${kind}"><i class="fill"></i>${ICON.download}${img}<i class="edge"></i></div>`;
        }
        if (kind === 'completed') {
            stage = `${glyph}<video preload="metadata" src="/api/media/${encodeURIComponent(dl.id)}"${cover ? ` poster="${esc(cover)}"` : ''}></video>
                <button type="button" class="play" tabindex="-1" aria-hidden="true">${ICON.play}</button>`;
            controls = playerControls();
            actions = button('copy-file', 'copy_file', 'solid') + button('open', 'open_player') + button('reveal', 'reveal')
                + (dl.url ? button('copy-link', 'copy_link') : '') + button('remove', 'remove', 'link push');
        } else if (kind === 'error') {
            actions = button('retry', 'retry', 'solid') + button('copy-error', 'copy_error') + button('remove', 'remove', 'link push');
        } else if (kind === 'paused') {
            actions = button('resume', 'resume', 'solid') + button('remove', 'cancel');
        } else {
            actions = (kind === 'active' ? button('pause', 'pause') : '') + (kind === 'reading' ? '' : button('remove', 'cancel'));
        }
        $('viewer').classList.toggle('is-bare', !stage);
        $('viewer').innerHTML = `<button type="button" class="link back" data-action="back">${esc(t('back_to_list'))}</button>
            <div class="player"><div class="stage">${stage}</div>${controls}</div>
            <h2></h2>
            <p class="meta num${kind === 'error' ? ' error' : ''}"></p>
            <div class="actions">${actions}</div>`;
        const frame = $('viewer').querySelector('.develop');
        const image = frame && frame.querySelector('img');
        if (image) image.addEventListener('load', () => frame.style.setProperty('--ratio', image.naturalWidth / image.naturalHeight));
        if (controls) wirePlayer();
        updateViewer(dl, kind);
    }

    function updateViewer(dl, kind) {
        if (!dl) return;
        const root = $('viewer');
        const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
        setText(root.querySelector('h2'), nameOf(dl).title);
        setText(root.querySelector('.meta'), kind === 'completed' ? metaLine(dl)
            : kind === 'reading' ? dl.url
            : kind === 'active' ? `${percentText(dl)}. ${statusLine(dl)}` : statusLine(dl));
        const frame = root.querySelector('.develop');
        if (frame) frame.style.setProperty('--done', percent(dl) / 100);
    }

    // ── Oynatıcı ──────────────────────────────────────────────────
    const SPEEDS = [1, 1.5, 2, 0.5];

    function playerControls() {
        const control = (name, key, body) => `<button type="button" class="control" data-player="${name}" aria-label="${esc(t(key))}" title="${esc(t(key))}">${body}</button>`;
        return `<div class="controls">
            ${control('toggle', 'play', ICON.play)}
            <span class="time num"></span>
            <input type="range" class="slider seek" min="0" max="1000" value="0" aria-label="${esc(t('seek'))}">
            ${control('speed', 'speed_label', '1×')}
            ${control('mute', 'mute', ICON.sound)}
            <input type="range" class="slider volume" min="0" max="100" aria-label="${esc(t('volume'))}">
            ${control('full', 'fullscreen', ICON.expand)}
        </div>`;
    }

    function wirePlayer() {
        const root = $('viewer').querySelector('.player');
        const video = root.querySelector('video');
        const seek = root.querySelector('.seek');
        const volume = root.querySelector('.volume');
        const time = root.querySelector('.time');
        const part = (name) => root.querySelector(`[data-player="${name}"]`);
        const setIcon = (name, body, key) => {
            part(name).innerHTML = body;
            part(name).title = t(key);
            part(name).setAttribute('aria-label', t(key));
        };
        const paint = (slider, ratio) => {
            slider.value = ratio * slider.max;
            slider.style.setProperty('--value', ratio);
        };

        const drawTime = () => {
            const total = video.duration || 0;
            paint(seek, total ? video.currentTime / total : 0);
            const text = `${formatDuration(Math.floor(video.currentTime)) || '0:00'} / ${formatDuration(Math.round(total)) || '0:00'}`;
            time.textContent = text;
            seek.setAttribute('aria-valuetext', text);
        };
        const loop = () => {
            if (!video.isConnected) return;
            drawTime();
            if (!video.paused) requestAnimationFrame(loop);
        };
        const toggle = () => (video.paused ? video.play().catch(() => {}) : video.pause());
        const jump = (sec) => { video.currentTime = Math.max(0, Math.min(video.duration || 0, video.currentTime + sec)); };
        const full = () => (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen().catch(() => {}));

        video.volume = Number(localStorage.getItem('uniget_volume') ?? 1);
        const drawVolume = () => {
            const silent = video.muted || video.volume === 0;
            paint(volume, silent ? 0 : video.volume);
            setIcon('mute', silent ? ICON.muted : ICON.sound, silent ? 'unmute' : 'mute');
        };
        const mute = () => {
            if (video.volume === 0) video.volume = 1;
            else video.muted = !video.muted;
        };
        drawVolume();
        drawTime();

        video.addEventListener('loadedmetadata', drawTime);
        video.addEventListener('seeked', drawTime);
        video.addEventListener('play', () => { root.classList.add('is-started'); setIcon('toggle', ICON.pause, 'pause_video'); loop(); });
        video.addEventListener('pause', () => setIcon('toggle', ICON.play, 'play'));
        video.addEventListener('ended', () => root.classList.remove('is-started'));
        video.addEventListener('volumechange', () => {
            drawVolume();
            localStorage.setItem('uniget_volume', String(video.volume));
        });
        video.addEventListener('error', () => {
            root.querySelector('.controls').remove();
            root.querySelector('.play').remove();
            toast(t('cannot_play'));
        }, { once: true });

        seek.addEventListener('input', () => {
            video.currentTime = (seek.value / seek.max) * (video.duration || 0);
            drawTime();
        });
        volume.addEventListener('input', () => {
            video.muted = false;
            video.volume = volume.value / volume.max;
        });
        root.querySelector('.stage').addEventListener('click', toggle);
        root.querySelector('.stage').addEventListener('dblclick', full);
        root.querySelector('.controls').addEventListener('click', (e) => {
            const name = e.target.closest('[data-player]')?.dataset.player;
            if (name === 'toggle') toggle();
            if (name === 'mute') mute();
            if (name === 'full') full();
            if (name === 'speed') {
                video.playbackRate = SPEEDS[(SPEEDS.indexOf(video.playbackRate) + 1) % SPEEDS.length];
                part('speed').textContent = `${video.playbackRate.toLocaleString(currentLang)}×`;
            }
        });
        root.addEventListener('keydown', (e) => {
            if (e.ctrlKey || e.altKey || e.metaKey) return;
            const slider = e.target.matches('input');
            const run = { k: toggle, m: mute, f: full, ArrowLeft: !slider && (() => jump(-5)), ArrowRight: !slider && (() => jump(5)) }[e.key];
            if (!run) return;
            e.preventDefault();
            run();
        });
        root.addEventListener('fullscreenchange', () => {
            const on = !!document.fullscreenElement;
            setIcon('full', on ? ICON.shrink : ICON.expand, on ? 'exit_fullscreen' : 'fullscreen');
        });
        // Tam ekranda denetimler fare durunca çekilir.
        let idleTimer = null;
        root.addEventListener('mousemove', () => {
            root.classList.remove('is-idle');
            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => root.classList.add('is-idle'), 2000);
        });
    }

    async function copyText(text, done) {
        try {
            await navigator.clipboard.writeText(text);
            toast(done);
        } catch (e) {
            toast(e.message);
        }
    }

    $('viewer').addEventListener('click', (e) => {
        const target = e.target.closest('[data-action]');
        const dl = items[selectedId];
        if (!target || !dl) return;
        const id = dl.id;
        switch (target.dataset.action) {
            case 'back':
                $('viewer').querySelector('video')?.pause();
                $('shell').classList.remove('is-viewing');
                rowOf(id)?.focus();
                break;
            case 'copy-file':
                target.disabled = true;
                act(api('/api/copy-file', { id }), t('file_copied')).finally(() => { target.disabled = false; });
                break;
            case 'open': act(api('/api/open-file', { id })); break;
            case 'reveal': act(api('/api/reveal-file', { id })); break;
            case 'copy-link': copyText(dl.url, t('link_copied')); break;
            case 'copy-error': copyText(`${dl.title}\n${dl.url || ''}\n${dl.errorDetail || dl.status}`, t('error_copied')); break;
            case 'pause': act(api('/api/action', { id, action: 'pause' })); break;
            case 'resume': act(api('/api/action', { id, action: 'resume' })); break;
            case 'retry':
                if (dl.local) { delete items[id]; start(dl.url, dl.options); }
                else act(api('/api/action', { id, action: 'resume' }));
                break;
            case 'remove':
                if (dl.local) drop(id);
                else act(api('/api/action', { id, action: 'cancel' }));
                break;
        }
    });

    // Tepsiye inen pencerede ses çalmaya devam etmesin.
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) $('viewer').querySelector('video')?.pause();
    });

    // Silinen kaydın yerine listedeki komşusu seçilir.
    function drop(id) {
        if (id === selectedId) {
            const ids = visibleItems().map((dl) => dl.id);
            const at = ids.indexOf(id);
            selectedId = ids[at + 1] || ids[at - 1] || null;
        }
        delete items[id];
        render();
    }

    // ── İndirme başlatma ──────────────────────────────────────────
    async function onBattery() {
        const battery = navigator.getBattery ? await navigator.getBattery().catch(() => null) : null;
        return battery ? !battery.charging : false;
    }

    // Satır hemen görünür; başlık ve kapak okununca gerçek kayda dönüşür.
    async function start(url, options = {}) {
        const localId = `local-${++localSeq}`;
        items[localId] = { id: localId, url, options, title: url, status: 'reading', local: true, quality: options.quality };
        selectedId = localId;
        render();
        try {
            let info = { title: t('playlist') };
            if (!options.isPlaylist) {
                info = await api('/api/info', { url });
                if (info.downloadable === false) throw new Error(t('not_a_video'));
            }
            const { download } = await api('/api/download', {
                quality: $('qualitySelect').value,
                ...options,
                url,
                title: info.title,
                thumbnail: info.thumbnail || null,
                isOnBattery: await onBattery(),
                profile: 'custom'
            });
            const wasSelected = selectedId === localId;
            delete items[localId];
            items[download.id] = { ...download, ...items[download.id] };
            if (wasSelected) selectedId = download.id;
        } catch (e) {
            if (!items[localId]) return;
            items[localId].status = 'failed';
            items[localId].errorDetail = e.message;
        }
        render();
    }

    function submitUrls(text) {
        const urls = parseUrls(text);
        $('urlError').hidden = urls.length > 0;
        if (!urls.length) {
            $('urlError').textContent = t('invalid_url');
            $('urlInput').focus();
            return;
        }
        $('urlInput').value = '';
        urls.forEach((url) => start(url));
    }

    $('captureForm').addEventListener('submit', (e) => {
        e.preventDefault();
        submitUrls($('urlInput').value);
    });
    $('urlInput').addEventListener('input', () => { $('urlError').hidden = true; });
    // Tek satırlık kutu satır sonlarını yutar; birden çok bağlantı doğrudan sıraya girer.
    $('urlInput').addEventListener('paste', (e) => {
        const text = e.clipboardData.getData('text');
        if (parseUrls(text).length < 2) return;
        e.preventDefault();
        submitUrls(text);
    });

    // Kopyalanmış video bağlantısı kutuya hazır gelir, indirmeyi kullanıcı başlatır.
    let lastClipboard = '';
    async function offerClipboard() {
        if (!bridge || $('urlInput').value || document.querySelector('dialog[open]')) return;
        const text = String(await bridge.readClipboardText().catch(() => '')).trim();
        if (!text || text === lastClipboard) return;
        lastClipboard = text;
        if (!/^https?:\/\/([\w-]+\.)*(youtube\.com|youtu\.be|x\.com|twitter\.com|tiktok\.com|instagram\.com|vimeo\.com|twitch\.tv)\/\S+$/i.test(text)) return;
        if (Object.values(items).some((dl) => dl.url === text)) return;
        $('urlInput').value = text;
    }
    window.addEventListener('focus', offerClipboard);

    // Sürükle bırak
    let dragDepth = 0;
    const showDrop = (on) => { $('dropOverlay').hidden = !on; };
    document.addEventListener('dragenter', (e) => { e.preventDefault(); if (++dragDepth === 1) showDrop(true); });
    document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; showDrop(false); } });
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => {
        e.preventDefault();
        dragDepth = 0;
        showDrop(false);
        submitUrls(e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain'));
    });

    // ── Seçenekler ────────────────────────────────────────────────
    function fillQualities() {
        const options = [['best', t('best')], ['2160', '2160p (4K)'], ['1440', '1440p'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['audio', t('audio')]];
        for (const el of [$('qualitySelect'), $('optQuality')]) {
            const value = el.value || localStorage.getItem('uniget_last_quality') || '1080';
            el.innerHTML = options.map(([v, label]) => `<option value="${v}">${esc(label)}</option>`).join('');
            el.value = value;
            if (!el.value) el.value = '1080';
        }
    }
    $('qualitySelect').addEventListener('change', () => localStorage.setItem('uniget_last_quality', $('qualitySelect').value));

    $('optionsBtn').addEventListener('click', () => {
        $('optionsForm').reset();
        $('subtitleFields').hidden = true;
        $('optError').hidden = true;
        $('optUrl').value = $('urlInput').value;
        $('optQuality').value = $('qualitySelect').value;
        $('optAutoOpen').checked = localStorage.getItem('uniget_auto_open') === 'true';
        $('optionsDialog').showModal();
        $('optUrl').focus();
    });
    $('optSubtitles').addEventListener('change', () => { $('subtitleFields').hidden = !$('optSubtitles').checked; });
    $('optionsForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const [url] = parseUrls($('optUrl').value);
        const badTime = [$('optStart'), $('optEnd')].find((el) => el.value.trim() && !/^\d{1,2}(:[0-5]\d){1,2}$/.test(el.value.trim()));
        const error = !url ? t('invalid_url') : badTime ? t('invalid_time') : '';
        $('optError').textContent = error;
        $('optError').hidden = !error;
        if (error) return (badTime && url ? badTime : $('optUrl')).focus();
        localStorage.setItem('uniget_auto_open', String($('optAutoOpen').checked));
        $('optionsDialog').close();
        $('urlInput').value = '';
        start(url, {
            quality: $('optQuality').value,
            isPlaylist: $('optPlaylist').checked,
            autoOpen: $('optAutoOpen').checked,
            subtitles: $('optSubtitles').checked,
            subtitleLangs: $('optSubLang').value,
            subtitleFormat: $('optSubFormat').value,
            startTime: $('optStart').value.trim() || null,
            endTime: $('optEnd').value.trim() || null,
            scheduleAt: $('optSchedule').value ? new Date($('optSchedule').value).toISOString() : null
        });
    });

    document.querySelectorAll('dialog').forEach((dialog) => {
        dialog.addEventListener('click', (e) => {
            if (e.target === dialog || e.target.closest('[data-close]')) dialog.close();
        });
    });

    // ── Ayarlar ───────────────────────────────────────────────────
    const tabs = [...document.querySelectorAll('[data-tab]')];
    function showTab(name) {
        tabs.forEach((tab) => {
            const on = tab.dataset.tab === name;
            tab.setAttribute('aria-selected', String(on));
            tab.tabIndex = on ? 0 : -1;
        });
        document.querySelectorAll('[data-panel]').forEach((panel) => { panel.hidden = panel.dataset.panel !== name; });
    }
    tabs.forEach((tab, i) => {
        tab.addEventListener('click', () => showTab(tab.dataset.tab));
        tab.addEventListener('keydown', (e) => {
            const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
            if (!step) return;
            e.preventDefault();
            const next = tabs[(i + step + tabs.length) % tabs.length];
            next.focus();
            showTab(next.dataset.tab);
        });
    });
    showTab('general');

    $('openSettingsBtn').addEventListener('click', () => {
        $('settingsDialog').showModal();
        refreshTools();
        refreshExtension();
    });

    // Her ayar değiştiği anda kaydedilir; reddedilen değer eski hâline döner.
    const settingInputs = [...document.querySelectorAll('[data-setting]')];
    let config = {};
    function showConfig(next) {
        config = next;
        settingInputs.forEach((el) => {
            const value = config[el.dataset.setting];
            if (el.type === 'checkbox') el.checked = value === true;
            else el.value = value ?? '';
        });
    }
    settingInputs.forEach((el) => el.addEventListener('change', async () => {
        const name = el.dataset.setting;
        const value = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value || 0) : el.value.trim();
        try {
            if (name === 'globalHotkey' && bridge) {
                const result = await bridge.setHotkey(value);
                if (!result.success) {
                    await bridge.setHotkey(config.globalHotkey);
                    throw new Error('Bu kısayol kullanılamıyor, başka bir tuş dene.');
                }
            }
            showConfig((await api('/api/settings', { [name]: value })).config);
            toast('Kaydedildi');
        } catch (e) {
            showConfig(config);
            toast(e.message);
        }
    }));
    $('selectDirBtn').addEventListener('click', async () => {
        const dir = bridge && await bridge.selectFolder();
        if (!dir) return;
        $('downloadDirInput').value = dir;
        $('downloadDirInput').dispatchEvent(new Event('change'));
    });
    $('selectDirBtn').hidden = !bridge;

    // Windows'ta otomatik başlatma Electron'dan, Linux'ta sunucudan yönetilir.
    const readAutostart = () => (bridge ? bridge.getAutostart() : api('/api/autostart/status'));
    readAutostart().then((state) => {
        $('autostartCheck').checked = !!state.enabled;
        $('autostartRow').hidden = state.supported === false;
    }).catch(() => { $('autostartRow').hidden = true; });
    $('autostartCheck').addEventListener('change', () => {
        const enabled = $('autostartCheck').checked;
        act(bridge ? bridge.setAutostart(enabled) : api('/api/autostart', { enabled }), 'Kaydedildi');
    });

    const pinned = $('alwaysOnTopCheck');
    pinned.closest('.switch').hidden = !bridge;
    pinned.addEventListener('change', () => bridge.setAlwaysOnTop(pinned.checked));

    const systemDark = matchMedia('(prefers-color-scheme: dark)');
    function applyTheme() {
        const choice = localStorage.getItem('uniget_theme') || 'system';
        const dark = choice === 'dark' || (choice === 'system' && systemDark.matches);
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        $('themeSelect').value = choice;
        if (bridge) bridge.setTitleBar(dark ? '#eceef4' : '#161a24');
    }
    $('themeSelect').addEventListener('change', () => {
        localStorage.setItem('uniget_theme', $('themeSelect').value);
        applyTheme();
    });
    systemDark.addEventListener('change', applyTheme);
    applyTheme();

    $('langSelect').value = currentLang;
    $('langSelect').addEventListener('change', () => setLanguage($('langSelect').value));
    window.onLangChange = (lang) => {
        if (bridge) bridge.changeLang(lang);
        fillQualities();
        render();
    };

    $('openFolderBtn').addEventListener('click', () => act(api('/api/open-folder', {})));
    $('donateBtn').addEventListener('click', () => openExternal('https://donate.bynogame.com/muhammeddolan'));
    $('clearListBtn').addEventListener('click', () => act(api('/api/clear-completed', {}), 'Liste temizlendi'));
    $('exportListBtn').addEventListener('click', () => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' }));
        link.download = `uniget-liste-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });

    // ── Tarayıcı eklentisi ────────────────────────────────────────
    async function refreshExtension() {
        try {
            const state = await api('/api/extension/status');
            const running = document.body.dataset.unigetExtensionVersion;
            const outdated = state.updateAvailable || (running && running !== state.latestVersion);
            $('extensionVersion').textContent = state.installedVersion ? `v${state.installedVersion}` : '';
            $('extensionStatusText').textContent = t(!state.installedVersion ? 'extension_not_installed' : outdated ? 'extension_update_ready' : 'extension_folder_ready');
        } catch (e) {
            $('extensionStatusText').textContent = e.message;
        }
    }
    $('firefoxAddonBtn').addEventListener('click', () => openExternal(FIREFOX_ADDON));
    $('chromePackageBtn').addEventListener('click', () => openExternal(`${location.origin}/extension/chrome-package`));
    $('userscriptBtn').addEventListener('click', () => openExternal(`${location.origin}/uniget-extension.user.js`));
    $('openExtensionFolderBtn').addEventListener('click', () => act(api('/api/extension/open-folder', {})));

    // ── Güncelleme ve araçlar ─────────────────────────────────────
    function showUpdate(state) {
        const version = state.latestVersion ? ` v${state.latestVersion}` : '';
        const text = {
            checking: 'Kontrol ediliyor',
            available: `Yeni sürüm${version} indiriliyor`,
            downloading: `Yeni sürüm indiriliyor, %${state.percent || 0}`,
            downloaded: `Yeni sürüm${version} hazır.`,
            'up-to-date': 'UniGet güncel.',
            disabled: 'Güncelleme yalnızca kurulu uygulamada çalışır.',
            error: `Güncelleme kontrol edilemedi: ${String(state.error || '').slice(0, 200)}`
        }[state.status];
        if (text) $('updateStatus').textContent = text;
        $('installUpdateBtn').hidden = state.status !== 'downloaded';
    }
    if (bridge) {
        bridge.getUpdateStatus().then(showUpdate).catch(() => {});
        bridge.onUpdateStatus(showUpdate);
    }
    $('checkUpdatesBtn').addEventListener('click', async () => {
        $('checkUpdatesBtn').disabled = true;
        showUpdate({ status: 'checking' });
        try {
            if (bridge) {
                showUpdate(await bridge.checkForUpdates());
            } else {
                const data = await api('/api/update-check');
                if (data.hasUpdate) openExternal(data.url);
                showUpdate({ status: data.hasUpdate ? 'available' : 'up-to-date', latestVersion: data.latestVersion });
            }
        } catch (e) {
            showUpdate({ status: 'error', error: e.message });
        } finally {
            $('checkUpdatesBtn').disabled = false;
        }
    });
    $('installUpdateBtn').addEventListener('click', async () => {
        const result = await bridge.installUpdate();
        if (result.success === false) toast(result.error);
    });

    async function refreshTools() {
        try {
            const data = await api('/api/tools');
            $('appVersion').textContent = `v${data.appVersion}`;
            $('toolStatus').textContent = `yt-dlp ${data.ytDlp.version || 'bulunamadı'}, FFmpeg ${data.ffmpeg.available ? 'hazır' : 'yok (kapaklar ve yüksek kalite çalışmaz)'}`;
            $('installFfmpegBtn').hidden = data.ffmpeg.available;
            $('updateYtDlpBtn').hidden = !data.ytDlp.updatable;
            return data;
        } catch (e) {
            $('toolStatus').textContent = `Araç durumu okunamadı: ${e.message}`;
            return null;
        }
    }

    async function runTool(btn, busyText, job) {
        btn.disabled = true;
        $('toolStatus').textContent = busyText;
        try {
            const message = await job();
            await refreshTools();
            toast(message);
        } catch (e) {
            $('toolStatus').textContent = e.message;
        } finally {
            btn.disabled = false;
        }
    }
    $('updateYtDlpBtn').addEventListener('click', () => runTool($('updateYtDlpBtn'), 'yt-dlp indiriliyor', async () => {
        const data = await api('/api/tools/update-ytdlp', {});
        return data.updated ? `yt-dlp güncellendi: ${data.version}` : 'yt-dlp zaten güncel';
    }));
    $('installFfmpegBtn').addEventListener('click', () => runTool($('installFfmpegBtn'), 'FFmpeg indiriliyor, birkaç dakika sürebilir', async () => {
        await api('/api/tools/install-ffmpeg', {});
        return 'FFmpeg kuruldu';
    }));

    // Eksik araç bildirimi ve tek tıkla onarım
    let repairDismissed = false;
    function showRepair(descKey = 'repair_desc', detail = '') {
        if (repairDismissed) return;
        $('repairTitle').textContent = t('repair_title');
        $('repairDesc').textContent = `${t(descKey)} ${detail}`.trim();
        $('repairBanner').hidden = false;
    }
    const toolMissing = (dl) => dl.status === 'error:yt-dlp-not-found';

    async function repairTools(btn) {
        btn.disabled = true;
        $('repairDesc').textContent = $('toolStatus').textContent = t('repair_running');
        try {
            await api('/api/tools/update-ytdlp', {});
            let tools = await refreshTools();
            // FFmpeg isteğe bağlıdır: kurulamazsa yt-dlp yine çalışır.
            if (tools && !tools.ffmpeg.available) {
                await api('/api/tools/install-ffmpeg', {}).catch((e) => toast(e.message));
                tools = await refreshTools();
            }
            if (!tools || !tools.ytDlp.version) throw new Error('yt-dlp');
            Object.values(items).filter(toolMissing).forEach((dl) => api('/api/action', { id: dl.id, action: 'resume' }).catch(() => {}));
            $('repairBanner').hidden = true;
            toast(t('repair_done'));
        } catch (e) {
            $('toolStatus').textContent = `${t('repair_failed')} ${e.message}`;
            showRepair('repair_failed', e.message);
        } finally {
            btn.disabled = false;
        }
    }
    $('repairToolsBtn').addEventListener('click', () => repairTools($('repairToolsBtn')));
    $('repairToolsSettingsBtn').addEventListener('click', () => repairTools($('repairToolsSettingsBtn')));
    $('repairDismissBtn').addEventListener('click', () => {
        repairDismissed = true;
        $('repairBanner').hidden = true;
    });

    // ── Kısayollar ────────────────────────────────────────────────
    document.addEventListener('keydown', (e) => {
        if (document.querySelector('dialog[open]')) return;
        const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault();
            $('shell').classList.remove('is-viewing');
            $('urlInput').select();
        } else if (e.key === '/' && !typing) {
            e.preventDefault();
            $('shell').classList.remove('is-viewing');
            $('searchInput').select();
        } else if (e.key === 'Escape' && document.activeElement === $('searchInput')) {
            $('searchInput').value = query = '';
            render();
        }
    });

    // ── Sunucudan gelen durum ─────────────────────────────────────
    const signature = (map) => Object.values(map).map((dl) => `${dl.id}:${dl.status}:${!!dl.media}:${dl.fileSize || 0}`).join('|');
    let lastSignature = null;

    function replaceItems(data) {
        const local = Object.values(items).filter((dl) => dl.local);
        items = { ...data };
        local.forEach((dl) => { items[dl.id] = dl; });
        const next = signature(items);
        if (next === lastSignature) return;
        lastSignature = next;
        if (Object.values(items).some(toolMissing)) showRepair();
        render();
    }

    const refresh = () => api('/api/downloads').then(replaceItems).catch(() => {});

    function notify(dl) {
        const kind = kindOf(dl);
        if (kind !== 'completed' && kind !== 'error') return;
        const key = `${dl.id}:${dl.status}`;
        if (notified.has(key) || config.lowNoiseNotifications === false) return;
        notified.add(key);
        if (!('Notification' in window) || Notification.permission === 'denied') return;
        const note = new Notification(t(kind === 'completed' ? 'completed_status' : 'error'), { body: nameOf(dl).title });
        note.onclick = () => {
            select(dl.id, true);
            if (bridge) bridge.focusWindow();
            else window.focus();
        };
    }

    const socket = io({ transports: ['websocket', 'polling'] });
    socket.on('connect_error', refresh);
    socket.on('initial-state', replaceItems);
    socket.on('download-cancelled', ({ id }) => { if (items[id]) drop(id); });
    socket.on('progress', (data) => {
        const before = items[data.id];
        // Bilinmeyen kaydın eksik ilerleme paketi boş satır oluşturmasın.
        if (!before && data.title === undefined) return;
        const dl = items[data.id] = { ...before, ...data };
        const changed = !before || kindOf(before) !== kindOf(dl);

        // Görüntü ve ses ayrı iner; ikinci dosyada yüzde sıfırdan başlar, çubuk geri kaçmasın.
        if (!changed && kindOf(dl) === 'active') dl.progress = Math.max(percent(before), percent(dl));
        if (changed && before && kindOf(dl) === 'completed') {
            finishedAt[dl.id] = Date.now();
            setTimeout(() => {
                delete finishedAt[dl.id];
                rowOf(dl.id)?.querySelector('.fill')?.remove();
            }, FINISH_MS);
        }

        if (changed) {
            render();
            if (before) notify(dl);
            if (toolMissing(dl)) showRepair();
            return;
        }
        const row = rowOf(dl.id);
        if (row) {
            // Satır yerinde güncellenir; yeniden çizilseydi yeşil dolgu akmaz, sıçrardı.
            const holder = document.createElement('template');
            holder.innerHTML = rowHtml(dl);
            for (const part of ['.cover', '.row-title', '.row-sub', '.row-side']) {
                const [old, fresh] = [row, holder.content].map((el) => el.querySelector(part));
                if (old.innerHTML !== fresh.innerHTML) old.innerHTML = fresh.innerHTML;
            }
            const fill = row.querySelector('.fill:not(.is-finishing)');
            if (fill) fill.style.transform = `scaleX(${percent(dl) / 100})`;
        }
        if (dl.id === selectedId) updateViewer(dl, kindOf(dl));
    });

    // Klasöre dışarıdan eklenen veya silinen dosyalar için seyrek yoklama
    setInterval(refresh, 15000);

    // ── Açılış ────────────────────────────────────────────────────
    updateUI();
    api('/api/settings').then(showConfig).catch((e) => toast(e.message));
    refreshTools().then((tools) => { if (tools && !tools.ytDlp.version) showRepair(); });
    setTimeout(offerClipboard, 800);
})();
